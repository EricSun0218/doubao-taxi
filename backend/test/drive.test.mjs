import test from 'node:test'
import { inspect } from '../src/inspection.mjs'
import assert from 'node:assert/strict'
import { Shift,passengers,trip } from '../src/fares.mjs'
import { laneFor,measure,AutoDrive } from '../src/drive.mjs'
import { town,townForecast,pathBetween } from '../src/town.mjs'
import { simulatedResearch,open,invoke } from './support.mjs'

const navStart=(r,destination,waypoints=[])=>invoke(r,'navigation_start',{destination,waypoints},'去'+destination)
const temp=(temperature,zone)=>['vehicle_temperature_control',{action:'set',temperature,...(zone?{zone}:{})}]
const vol=volume=>['music_volume_control',{action:'set',volume}]
test('Questions, live instructions and trip status all sample this ride at the time of use',async t=>{
  const shift=await Shift.open()
  t.after(()=>shift.close())
  const {ride,drive}=shift
  shift.start()
  shift.tick(0.1)
  const first=ride.cockpit().场景
  for(let i=0;i<60;i++)shift.tick(.1)
  const {kmh,remaining,odometer}=drive.frame()
  const current=ride.cockpit().场景
  assert.ok(current.本趟已行米数>first.本趟已行米数)
  assert.equal(current.车速公里每小时,kmh)
  assert.equal(current.本趟已行米数,Math.round(odometer))
  assert.equal(current.导航剩余米数,Math.round(remaining))
  assert.ok(ride.instructions().includes(JSON.stringify(current)))
  assert.deepEqual(ride.scene(),current)
  const {content}=await invoke(ride,'trip_status',{},'这趟走了多远了？')
  assert.ok(content.includes('时速'+kmh+'公里'))
  assert.ok(content.includes('已行'+Math.round(odometer)+'米'))
  assert.ok(content.includes('剩余'+Math.round(remaining)+'米'))
  assert.doesNotMatch(JSON.stringify(current),/乘客|林小姐|周阿姨|陈先生|curb|waypoint|申请|简历/)
})
function withinRoad([x,z]){
  return town.roads.some(({fromXZ:[x1,z1],toXZ:[x2,z2]})=>{
    const dx=Math.max(Math.min(x1,x2)-x,0,x-Math.max(x1,x2))
    const dz=Math.max(Math.min(z1,z2)-z,0,z-Math.max(z1,z2))
    return Math.hypot(dx,dz)<=4.02
  })
}
test('Every town lane and turn fits the drivable surface and has continuous distance',()=>{
  let n=0
  for(const a of town.places)for(const b of town.places){
    if(a===b)continue
    const lane=laneFor(pathBetween(a.node,b.node).path),path=measure(lane)
    for(let d=0;d<path.length;d+=1.2){
      const {x,z,yaw}=path.sample(d)
      assert.ok(Number.isFinite(yaw)&&withinRoad([x,z]),a.name+'→'+b.name+' '+x+' '+z)
      n++
    }
  }
  assert.ok(n>50000)
})
test('Cruising is independent of taps, commands and idle time',async t=>{
  const s=await Shift.open()
  t.after(()=>s.close())
  const r=s.ride
  s.start()
  const moving=s.tick(180)
  assert.ok(!moving.parked&&s.started&&r.driving&&moving.odometer>500)
  await r.command('点屏幕',[temp(22),vol(6)],'tap')
  await r.command('查一下车况',[['vehicle_state_query',{part:'temperature'}]])
  assert.equal(r.snapshot().vehicle.acTemp,22)
  assert.equal(r.snapshot().music.volume,6)
  await r.command('副驾车窗通风，大灯打开',[
    ['vehicle_window_control',{action:'vent',window:'windowFR'}],['vehicle_light_control',{action:'open'}]])
  assert.equal(r.snapshot().vehicle.windowFR,15)
  await r.command('音量6，主驾22度',[vol(6),temp(22)])
  assert.equal(r.snapshot().vehicle.acTemp,22)
  await r.command('青湾镇天气，切换不走高速',[['weather'],['navigation_set_route_strategy',{strategy:5}]])
  await r.command('关闭副驾车窗，暂停音乐',[['vehicle_window_control',{action:'close',window:'windowFR'}],['music_pause']])
  assert.equal(r.snapshot().vehicle.windowFR,0)
  const before=s.drive.odometer
  assert.ok(s.tick(90).odometer>before+250)
  assert.equal(r.snapshot().navigation.status,'navigating')
  assert.equal(r.snapshot().navigation.destination,s.fare.destination)
  const log=inspect(r.journal.export())
  assert.ok(!log.ambient.some(row=>row.to==='arrived'))
  assert.ok(log.turns.at(-1).changes.some(row=>row.field==='playing'&&row.to===false))
  await invoke(r,'navigation_stop')
  assert.equal(s.drive.destination,null)
  assert.equal(s.tick(10).parked,false)
})
test('Replanning from a straight or inside a turn preserves position, follows an actual road and never turns on the spot',async t=>{
  const r=await open(t)
  const drive=new AutoDrive(r)
  t.after(()=>drive.close())
  await navStart(r,'青湾站')
  for(let i=0;i<90;i++){
    const before=drive.advance([4.2,.35,8.8,13.6,5][i%5])
    const destination=town.places[(i*7+3)%town.places.length].name
    const result=await navStart(r,destination)
    assert.ok(result.ok)
    const after=drive.frame()
    assert.ok(Math.hypot(after.x-before.x,after.z-before.z)<.03,'jump '+i)
    if(before.speed>.3&&after.remaining>1){
      assert.ok(Math.cos(after.yaw-before.yaw)>.96,'yaw '+i)
    }
    for(let d=0;d<drive.path.length;d+=1.5){
      const p=drive.path.sample(d)
      assert.ok(withinRoad([p.x,p.z]),[i,p.x,p.z].join())
    }
  }
})
test('A model promise cannot change the cabin. Replan mid-drive and visit the exact stop.',async t=>{
  const s=await Shift.open({planRun:simulatedResearch})
  t.after(()=>s.close())
  const r=s.ride
  assert.doesNotMatch(r.instructions(),/后排空调调到24度，音乐小两格|去赶晚班车|林小姐/)
  assert.equal(s.tick(10).distance,0)
  s.start()
  s.tick(4)
  assert.ok(s.drive.meters>0)
  const beforeTalk=r.snapshot().vehicle
  await r.command('我已帮你调好了',[])
  assert.deepEqual(r.snapshot().vehicle,beforeTalk)
  await r.command('请调到二十四度',[temp(24,'rear')])
  assert.equal(r.snapshot().vehicle.rearTemp,24)
  await r.command('音乐小两格',[['music_volume_control',{action:'decrease',delta:2}]])
  assert.equal(r.snapshot().vehicle.rearTemp,24)
  await r.command('再低一度',[['vehicle_temperature_control',{action:'decrease',delta:1,zone:'rear'}]])
  assert.equal(r.snapshot().vehicle.rearTemp,23)
  s.tick(30)
  const request='沿途比较两家咖啡店，绕路5分钟以内，有车位，到店营业，先别加'
  const plan=await invoke(r,'spawn_thinking',{objective:request},request)
  await r.plans.manager.wait(plan.taskId)
  const selected=r.plans.status(plan.taskId).items[1].name
  const before=s.drive.frame()
  assert.equal(r.snapshot().navigation.waypoints.length,0)
  const choice=await invoke(r,'choose_stop',{index:2},'第二家加入途经点')
  assert.equal(choice.ok,true,choice.content)
  assert.ok(s.started&&r.driving)
  const after=s.drive.frame()
  assert.ok(Math.hypot(before.x-after.x,before.z-after.z)<1.1)
  assert.equal(r.snapshot().navigation.waypoints[0],selected)
  for(let i=0;i<2000&&!s.drive.visited.length;i++){
    const p=s.tick(.1)
    assert.ok(withinRoad([p.x,p.z]))
  }
  assert.ok(s.started&&r.driving)
  assert.equal(s.drive.visited[0].name,selected)
  assert.equal(r.snapshot().navigation.destination,'青湾站')
  assert.deepEqual(r.snapshot().navigation.waypoints,[])
})
test('A new simulation starts with the station as its sole destination and needs no commands to keep moving',async t=>{
  const shift=await Shift.open()
  t.after(()=>shift.close())
  const {ride}=shift
  const nav=ride.snapshot().navigation
  assert.equal(nav.destination,'青湾站')
  assert.deepEqual(nav.waypoints,[])
  assert.deepEqual(Object.keys(shift.fare).sort(),['destination','id','title'])
  assert.equal(shift.tick(20).odometer,0)
  shift.start()
  const first=shift.tick(240)
  assert.ok(shift.tick(300).odometer>first.odometer+500)
  assert.equal(ride.snapshot().navigation.destination,nav.destination)
  assert.equal(ride.journal.events.filter(e=>e.type==='turn'&&e.source==='setup').length,1)
  assert.ok(ride.driving)
})
test('A port can be opened in the simulation, but a moving car cannot charge away from a station',async t=>{
  const ride=await open(t)
  const drive=new AutoDrive(ride)
  t.after(()=>drive.close())
  const port=action=>invoke(ride,'vehicle_closure_control',{target:'charge_port',action},action==='open'?'打开充电口':'关上充电口')
  assert.ok((await port('open')).ok)
  await navStart(ride,'青湾站')
  assert.ok(drive.advance(12).odometer>30)
  assert.equal(ride.driving,true)
  assert.equal(ride.snapshot().vehicle.chargePort,1)
  assert.ok((await port('close')).ok)
  assert.ok(drive.advance(6).odometer>5)
  assert.equal(ride.driving,true)
  const before=drive.odometer
  assert.ok((await port('open')).simulation)
  const start=await invoke(ride,'vehicle_charging_control',{action:'start'},'开始充电')
  assert.equal(start.code,'not_at_station')
  assert.equal(ride.snapshot().vehicle.charging,0)
  assert.ok(drive.advance(6).odometer>before+5)
  assert.equal(ride.journal.events.filter(e=>e.type==='safety.simulation').length,1)
})
test('Trip state keeps moving through all 5 legs, including U-turns. Ending navigation preserves continuous driving.',async t=>{
  const ride=await open(t)
  const drive=new AutoDrive(ride)
  t.after(()=>drive.close())
  const waypoints=['河畔咖啡','月湖公园','风车广场','青湾图书馆']
  await navStart(ride,'青湾站',waypoints)
  drive.advance(570)
  assert.equal(drive.parked,false)
  assert.deepEqual(drive.visited.map(s=>s.name),waypoints)
  assert.ok(drive.odometer>1600)
  await navStart(ride,'镇医院')
  drive.advance(10)
  await invoke(ride,'navigation_stop')
  const old=drive.odometer
  drive.advance(40)
  assert.ok(drive.odometer>old+80)
  assert.equal(ride.driving,true)
  assert.equal(passengers.length,3)
})

test('Preview and guidance draw only the requested itinerary, independent of the extended steering lane',async t=>{
  const {dashboard}=await import('../src/server.mjs')
  const ride=await open(t)
  const drive=new AutoDrive(ride)
  t.after(()=>drive.close())
  const route=()=>dashboard(ride.snapshot()).navigation
  const preview=()=>invoke(ride,'navigation_route_query',{destination:'青湾图书馆'},'先看看去青湾图书馆的路线')
  assert.ok((await preview()).ok)
  assert.equal(route().status,'preview')
  assert.ok(route().points.length>1)
  const saved=route().points
  assert.ok((await navStart(ride,'青湾站')).ok)
  const actual=route().points
  assert.ok(actual.length>1)
  assert.notDeepEqual(actual,saved)
  assert.notDeepEqual(actual.at(-1),drive.lane.at(-1))
  assert.ok((await preview()).ok)
  assert.deepEqual(route().points,actual)
  const alt=ride.preview
  assert.equal(alt.destination,'青湾图书馆')
  drive.advance(270)
  assert.ok(drive.generation>1)
  assert.deepEqual(ride.preview,alt)
  assert.equal(drive.parked,false)
  assert.ok((await invoke(ride,'navigation_stop',{},'停止导航')).ok)
  assert.equal(ride.preview,null)
  assert.deepEqual(route().points,[])
  assert.ok(drive.lane.length>2)
  assert.ok(drive.advance(2).speed>0)
})

test('Each pickup starts at the northbound curb, with a continuous drivable departure and local weather',async t=>{
  {
    const s=await Shift.open()
    t.after(()=>s.close())
    const p=s.drive.frame()
    assert.equal(s.ride.snapshot().weather.city,'青湾镇')
    assert.ok(Math.abs(p.x-town.laneOffset)<.05&&Math.abs(p.z)<.05&&Math.abs(p.yaw)<.06)
    s.start()
    let previous=p
    for(let i=0;i<200;i++){
      const next=s.tick(.05)
      assert.ok(withinRoad([next.x,next.z]))
      assert.ok(Math.hypot(next.x-previous.x,next.z-previous.z)<.25)
      previous=next
    }
    assert.ok(previous.odometer>10)
  }
})

test('Relative requests use live temperature and volume',async t=>{
  const s=await Shift.open()
  t.after(()=>s.close())
  const r=s.ride
  await r.command('屏幕调整',[vol(8),temp(21,'passenger')],'tap')
  s.start()
  await r.command('后排24度，音量小两格',[temp(24,'rear'),['music_volume_control',{action:'decrease',delta:2}]])
  assert.equal(r.snapshot().vehicle.rearTemp,24)
  await r.command('再低一度',[['vehicle_temperature_control',{action:'decrease',delta:1,zone:'rear'}]])
  assert.equal(r.snapshot().vehicle.passengerTemp,21)
  assert.equal(r.snapshot().music.volume,6)
  assert.equal(r.snapshot().vehicle.rearTemp,23)
})

test('Three passengers share each cruise, route extensions keep the vehicle on the road and moving',async t=>{
  const fare=trip
  {
    const shift=await Shift.open()
    t.after(()=>shift.close())
    const {ride,drive}=shift
    shift.start()
    let previous=shift.tick(.1)
    const visited=new Set()
    for(let i=0;i<9000;i++){
      const pose=shift.tick(.2)
      const delta=Math.hypot(pose.x-previous.x,pose.z-previous.z)
      assert.ok(pose.odometer>previous.odometer&&pose.speed>0&&ride.driving)
      assert.ok(delta<=drive.cruise*.2+.02,'discontinuous lane '+fare.id+' '+delta)
      assert.ok(withinRoad([pose.x,pose.z]),'off road '+fare.id+' '+i)
      assert.equal(pose.parked,false)
      visited.add(pose.node)
      previous=pose
    }
    assert.ok(drive.generation>8&&visited.size>=10&&drive.odometer>5500)
    assert.equal(shift.fare,trip)
    assert.equal(ride.snapshot().navigation.destination,fare.destination)
    assert.equal(ride.snapshot().navigation.status,'navigating')
    assert.ok((await invoke(ride,'navigation_stop',{},'停止导航')).ok)
    assert.equal(ride.snapshot().navigation.status,'idle')
    assert.ok(shift.tick(120).odometer>previous.odometer+300)
    assert.ok((await navStart(ride,fare.destination)).ok)
    assert.ok(shift.tick(30).speed>0)
    assert.equal(ride.snapshot().navigation.destination,fare.destination)
    assert.deepEqual(passengers.map(p=>p.seat),[0,1,2])
    assert.doesNotMatch(ride.instructions(),/周阿姨|林小姐|陈先生/)
  }
})

test('A new ride, the local forecast and the weather query use the same cold day without operating the cabin',async t=>{
  const shift=await Shift.open()
  t.after(()=>shift.close())
  const r=shift.ride,initial=r.snapshot()
  assert.deepEqual(initial.weather,townForecast)
  assert.ok(Number(townForecast.daytemp)<10&&Number(townForecast.nighttemp)<Number(townForecast.daytemp))
  const result=await invoke(r,'weather',{},'今天天气怎么样？')
  assert.ok(result.ok)
  assert.deepEqual(r.snapshot().weather,initial.weather)
  assert.deepEqual(r.snapshot().vehicle,initial.vehicle)
  const forecast=r.scene().青湾预报
  assert.deepEqual(JSON.parse(result.content),initial.weather)
  for(const [label,field] of [['白天','daytemp'],['夜间','nighttemp']]){
    assert.ok(forecast[label].includes(townForecast[field]+'度'))
  }
})

test('Weather reports measurements only for every city in the simulation',async t=>{
  const r=await open(t)
  for(const city of ['青湾镇','杭州','深圳','上海','北京']){
    const result=await invoke(r,'weather',{city},'最近天气呢？')
    assert.ok(result.ok)
    const forecast=r.snapshot().weather
    assert.deepEqual(JSON.parse(result.content),forecast)
    assert.deepEqual(Object.keys(forecast).sort(),['city','daypower','daytemp','dayweather','daywind','nighttemp'])
  }
})

test('Weather accepts known map landmarks, preserves explicit outside cities, and never guesses unknown places',async t=>{
  const r=await open(t)
  for(const city of ['青湾站','青湾镇月湖公园','风车广场','青湾镇']){
    const result=await invoke(r,'weather',{city},'查一下'+city+'天气')
    assert.equal(result.ok,true,city)
    assert.equal(r.snapshot().weather.city,'青湾镇')
  }
  assert.equal((await invoke(r,'weather',{city:'杭州'},'杭州天气')).ok,true)
  assert.equal(r.snapshot().weather.city,'杭州市')
  assert.equal((await invoke(r,'weather',{city:'青湾镇虚构站'},'虚构站天气')).ok,false)
  assert.equal(r.snapshot().weather.city,'杭州市')
})

const site=town.places.find(p=>p.kind==='充电站')
test('Charging searches and detour estimates share only real map sites and their road distances',async t=>{
  const shift=await Shift.open({planRun:simulatedResearch})
  t.after(()=>shift.close())
  const {ride}=shift
  const stations=town.places.filter(p=>p.kind==='充电站')
    .map(p=>({name:p.name,distance:pathBetween(ride.node,p.node).distance})).sort((a,b)=>a.distance-b.distance)
  for(const query of ['充电站','快充站','充电桩','快充桩',site.name]){
    const result=await invoke(ride,'navigation_search_place',{query,nearby:true},'看看附近有哪些'+query)
    assert.ok(result.ok,result.content)
    assert.deepEqual(result.places.map(({name,distance})=>({name,distance})),query===site.name?stations.filter(p=>p.name===query):stations)
  }
  assert.equal((await invoke(ride,'navigation_search_place',{query:'充电站',nearby:true,radius:stations[0].distance-1})).code,'no_results')
  shift.start()
  const objective='比较沿途两家充电站'
  const {taskId}=await invoke(ride,'spawn_thinking',{objective},objective)
  await ride.plans.manager.wait(taskId)
  assert.deepEqual(ride.plans.status(taskId).items.map(p=>p.name),stations.map(p=>p.name))
  assert.equal(ride.station,null)
  assert.deepEqual(ride.snapshot().navigation.waypoints,[])
})

test('A charging waypoint brakes at the curb and resumes through the remaining stops only after unplugging',async t=>{
  const shift=await Shift.open()
  t.after(()=>shift.close())
  const {ride,drive}=shift
  shift.start()
  shift.tick(6)
  const destination=ride.snapshot().navigation.destination
  for(const waypoint of ['风车广场',site.name]){
    const added=await invoke(ride,'navigation_add_waypoint',{waypoint},'先去'+waypoint)
    assert.ok(added.ok,added.content)
  }
  assert.deepEqual(ride.snapshot().navigation.waypoints,[site.name,'风车广场'])
  let near=false,braking=false,previous=drive.frame()
  for(let i=0;i<6000&&!ride.station;i++){
    const current=shift.tick(.1)
    assert.ok(Math.hypot(current.x-previous.x,current.z-previous.z)<=drive.cruise*.1+.01)
    if(current.node===site.node&&!near){
      near=true
      assert.equal(ride.station,null)
      assert.equal(ride.snapshot().vehicle.charging,0)
      const search=await invoke(ride,'navigation_search_place',{query:'充电站',nearby:true})
      assert.ok(search.places[0].distance>0)
    }
    if(near&&current.speed>0&&current.speed<previous.speed)braking=true
    previous=current
  }
  assert.ok(near&&braking)
  assert.equal(ride.station,site)
  assert.ok(Math.hypot(previous.x-site.curb[0],previous.z-site.curb[1])<town.laneOffset)
  assert.equal(previous.speed,0)
  assert.equal(previous.parked,true)
  assert.equal(ride.driving,false)
  assert.equal(ride.snapshot().vehicle.charging,1)
  assert.deepEqual(ride.snapshot().navigation.waypoints,['风车广场'])
  assert.equal(shift.tick(50).odometer,previous.odometer)
  assert.ok((await invoke(ride,'vehicle_charging_control',{action:'stop'},'结束充电，接着走')).ok)
  assert.equal(ride.station,null)
  assert.equal(ride.snapshot().vehicle.charging,0)
  assert.equal(ride.snapshot().vehicle.chargePort,0)
  assert.ok(shift.tick(.1).odometer>previous.odometer)
  assert.ok(shift.tick(450).speed>0)
  assert.deepEqual(drive.visited.map(p=>p.name),[site.name,'风车广场'])
  assert.equal(ride.snapshot().navigation.destination,destination)
  assert.equal(shift.fare,trip)
})

test('A station preview stays silent, a real destination docks, strategy edits stay parked and a new route departs',async t=>{
  const shift=await Shift.open()
  t.after(()=>shift.close())
  const {ride}=shift
  shift.start()
  assert.ok((await invoke(ride,'navigation_route_query',{destination:site.name},'查去充电站的路线')).ok)
  assert.ok(shift.tick(230).speed>0)
  assert.equal(ride.station,null)
  assert.ok((await navStart(ride,site.name)).ok)
  const parked=shift.tick(500)
  assert.equal(ride.station,site)
  assert.equal(parked.parked,true)
  assert.equal(parked.remaining,0)
  assert.equal(ride.scene().导航剩余米数,0)
  assert.ok((await invoke(ride,'navigation_set_route_strategy',{strategy:5})).ok)
  assert.equal(shift.tick(10).odometer,parked.odometer)
  assert.equal(shift.drive.frame().remaining,0)
  assert.equal(ride.station,site)
  assert.ok((await navStart(ride,trip.destination)).ok)
  assert.equal(ride.station,null)
  assert.equal(ride.snapshot().vehicle.charging,0)
  assert.ok(shift.tick(2).speed>0)
})

test('Passing the charger on the way to a different POI at its graph node does not stop the car',async t=>{
  const shift=await Shift.open()
  t.after(()=>shift.close())
  const {ride}=shift
  shift.start()
  assert.ok((await navStart(ride,site.name)).ok)
  for(let i=0;i<500&&ride.node!==site.node;i++)shift.tick(1)
  assert.equal(ride.node,site.node)
  assert.equal(ride.station,null)
  const favoriteType='custom'
  assert.ok((await invoke(ride,'navigation_set_favorite',{favoriteType,useCurrentLocation:true})).ok)
  assert.ok((await invoke(ride,'navigation_to_favorite',{favoriteType})).ok)
  const nav=ride.snapshot().navigation
  assert.equal(nav.route.legs.at(-1).path.at(-1),site.node)
  assert.notEqual(nav.destination,site.name)
  let closest=Infinity
  for(let i=0;i<160;i++){
    const p=shift.tick(.1)
    closest=Math.min(closest,Math.hypot(p.x-site.road[0],p.z-site.road[1]))
    assert.ok(p.speed>0&&!p.parked&&ride.driving)
  }
  assert.ok(closest<town.laneOffset+.1)
  assert.equal(ride.station,null)
  assert.equal(ride.snapshot().vehicle.charging,0)
})

test('A through route approaching from the far lane turns into the station even after a last-junction replan',async t=>{
  const shift=await Shift.open()
  t.after(()=>shift.close())
  const {ride}=shift
  shift.start()
  const destination='河畔咖啡'
  assert.ok((await navStart(ride,destination,[site.name])).ok)
  for(let i=0;i<500&&ride.node!==site.node;i++)shift.tick(1)
  assert.equal(ride.node,site.node)
  assert.ok((await invoke(ride,'navigation_set_route_strategy',{strategy:5})).ok)
  let p=shift.drive.frame()
  for(let i=0;i<400&&!p.parked;i++){
    const next=shift.tick(.1)
    assert.ok(withinRoad([next.x,next.z]))
    assert.ok(Math.hypot(next.x-p.x,next.z-p.z)<.45)
    p=next
  }
  assert.equal(ride.station,site)
  assert.ok(Math.hypot(p.x-site.curb[0],p.z-site.curb[1])<town.laneOffset)
  assert.ok(p.remaining>0)
  assert.ok((await invoke(ride,'vehicle_charging_control',{action:'stop'})).ok)
  assert.ok(shift.tick(120).speed>0)
  assert.equal(ride.station,null)
  assert.equal(ride.snapshot().navigation.destination,destination)
})
