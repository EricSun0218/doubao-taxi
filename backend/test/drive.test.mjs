import test from 'node:test'
import { inspect } from '../src/inspection.mjs'
import assert from 'node:assert/strict'
import { Shift,passengers,trip } from '../src/fares.mjs'
import { laneFor,measure,AutoDrive } from '../src/drive.mjs'
import { town,pathBetween } from '../src/town.mjs'
import { simulatedResearch,open,invoke } from './support.mjs'
import {normalizeBatch} from '../src/doubao.mjs'

const navStart=(r,destination,waypoints=[])=>invoke(r,'navigation_start',{destination,waypoints},'去'+destination)
const temp=(temperature,zone)=>['vehicle_temperature_control',{action:'set',temperature,...(zone?{zone}:{})}]
const vol=volume=>['music_volume_control',{action:'set',volume}]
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
test('The same ride cruises between requests. Taps and unrelated questions do not satisfy a card',async t=>{
  const s=await Shift.open()
  s.index=trip.cards.indexOf('windows')
  t.after(()=>s.close())
  const r=s.ride
  s.start()
  const moving=s.tick(180)
  assert.ok(!moving.parked&&!s.done&&r.driving&&moving.odometer>500)
  await r.command('点屏幕',[temp(22),vol(6)],'tap')
  await r.command('查一下车况',[['vehicle_state_query',{part:'temperature'}]])
  assert.equal(s.index,4)
  assert.equal(s.snapshot().checks.filter(c=>c.ok).length,0)
  await r.command('副驾车窗通风，大灯打开',[
    ['vehicle_window_control',{action:'vent',window:'windowFR'}],['vehicle_light_control',{action:'open'}]])
  assert.equal(s.index,4)
  await r.command('音量6，主驾22度',[vol(6),temp(22)])
  assert.equal(s.index,5)
  await r.command('青湾镇天气，切换不走高速',[['weather'],['navigation_set_route_strategy',{strategy:5}]])
  await r.command('关闭副驾车窗，暂停音乐',[['vehicle_window_control',{action:'close',window:'windowFR'}],['music_pause']])
  assert.equal(s.index,7)
  assert.equal(s.card.key,'seat')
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
test('The single trip cannot auto-solve and cannot pass from a model promise. Replan mid-drive and visit the exact stop.',async t=>{
  const s=await Shift.open({planRun:simulatedResearch})
  t.after(()=>s.close())
  const r=s.ride
  assert.doesNotMatch(r.instructions(),/后排空调调到24度，音乐小两格|去赶晚班车|林小姐/)
  assert.equal(s.tick(10).distance,0)
  s.start()
  s.tick(4)
  assert.ok(s.drive.meters>0)
  assert.equal(s.index,0)
  await r.command('我已帮你调好了',[])
  assert.equal(s.index,0)
  await r.command('请调到二十四度',[temp(24,'rear')])
  assert.equal(s.index,0)
  await r.command('音乐小两格',[['music_volume_control',{action:'decrease',delta:2}]])
  assert.equal(s.index,1)
  await r.command('再低一度',[['vehicle_temperature_control',{action:'decrease',delta:1}]])
  assert.equal(s.index,2)
  s.tick(30)
  const request='沿途比较两家咖啡店，绕路5分钟以内，有车位，到店营业，先别加'
  const plan=await invoke(r,'plan_trip',{request},request)
  await r.plans.manager.wait(plan.taskId)
  assert.equal(s.index,3)
  const before=s.drive.frame()
  assert.equal(r.snapshot().navigation.waypoints.length,0)
  const choice=await invoke(r,'choose_stop',{index:2},'第二家加入途经点')
  assert.equal(choice.ok,true,choice.content)
  assert.equal(s.index,4)
  const after=s.drive.frame()
  assert.ok(Math.hypot(before.x-after.x,before.z-after.z)<1.1)
  assert.equal(s.done,false)
  assert.equal(s.card.key,'windows')
  for(let i=0;i<2000&&!s.drive.visited.length;i++){
    const p=s.tick(.1)
    assert.ok(withinRoad([p.x,p.z]))
  }
  assert.equal(s.index,4)
  assert.equal(s.drive.visited[0].name,s.comparison.items[1].name)
  assert.equal(r.snapshot().navigation.destination,'青湾站')
  assert.deepEqual(r.snapshot().navigation.waypoints,[])
})
for(const variant of [0,1])test('One pickup and one destination across eleven requests, wording '+variant,async t=>{
  const s=await Shift.open({variant,planRun:simulatedResearch})
  t.after(()=>s.close())
  const r=s.ride
  const commands=[
    [temp(24,'rear'),['music_volume_control',{action:'decrease',delta:2}]],
    [['vehicle_temperature_control',{action:'decrease',delta:1}]],
    [['plan_trip']], [['choose_stop',{index:2}]],
    [['vehicle_window_control',{action:'vent',window:'windowFR'}],['vehicle_light_control',{action:'open'}],vol(6),temp(22)],
    [['weather'],['navigation_set_route_strategy',{strategy:5}]],
    [['vehicle_window_control',{action:'close',window:'windowFR'}],['music_pause']],
    [['vehicle_comfort_control',{action:'open',seat:'passenger',target:'seat_cooler'}],temp(23,'rear')],
    [['plan_trip']],[['music_source_control',{source:'radio'}],vol(4)],
    [['navigation_add_waypoint',{waypoint:'风车广场',insertPosition:'before_destination'}]]
  ]
  const people=['周阿姨','陈先生','林小姐','林小姐','林小姐','周阿姨','陈先生','陈先生','林小姐','周阿姨','陈先生']
  assert.equal(s.snapshot().started,false)
  const session=r.journal.id
  s.start()
  for(const [index,batch] of commands.entries()){
    const before=s.drive.odometer
    assert.ok(s.tick(2).odometer>before)
    const {name,model,total,requester,request}=s.snapshot()
    assert.deepEqual([name,model,total],['林小姐','Traveler',11])
    assert.equal(requester.name,people[index])
    assert.deepEqual(requester,passengers[requester.seat])
    assert.equal(s.index,index)
    if(index===4)assert.equal(r.snapshot().navigation.waypoints[0],s.comparison.items[1].name)
    if(index===7)assert.equal(r.snapshot().music.playing,false)
    const turn=r.startTurn(request)
    const calls=batch.map(([name,args],i)=>({call_id:'request-'+turn.id+'-'+i,name,arguments:name==='plan_trip'?{request}:args||{}}))
    const results=await r.batch(normalizeBatch(r,calls,request),turn)
    for(const {value:result} of results){
      assert.ok(result.ok,result.content)
      if(result.taskId)await r.plans.manager.wait(result.taskId)
    }
    assert.equal(s.index,index+1,request)
    assert.equal(r.journal.id,session)
    assert.equal(r.snapshot().navigation.destination,'青湾站')
    assert.equal(r.snapshot().vehicle.rearTemp,index?23:24)
    if(index>=5)assert.equal(r.snapshot().navigation.strategy,5)
  }
  assert.ok(s.done)
  assert.equal(s.snapshot().requester,null)
  assert.deepEqual(s.completed.map(c=>c.id),trip.cards)
  assert.equal(r.journal.events.filter(e=>e.type==='turn'&&e.source==='setup').length,1)
  assert.ok(s.news.every(n=>n.source&&n.at))
  const before=s.drive.odometer
  assert.ok(s.tick(360).odometer>before+500)
  assert.ok(s.done&&r.driving)
  assert.deepEqual(s.drive.visited.map(p=>p.name),[s.comparison.items[1].name,'风车广场'])
})

test('Simulated controls never suspend cruising. Sensitive writes are identified in the trace',async t=>{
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
  assert.ok(start.simulation)
  assert.ok(drive.advance(6).odometer>before+5)
  assert.equal(ride.journal.events.filter(e=>e.type==='safety.simulation').length,2)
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
  for(const variant of [0,1]){
    const s=await Shift.open({variant})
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

test('Relative requests use real baselines, not factory presets or an unrelated previous search',async t=>{
  const s=await Shift.open()
  t.after(()=>s.close())
  const r=s.ride
  await r.command('屏幕调整',[vol(8),temp(21,'passenger')],'tap')
  s.start()
  r.emit('notice',{kind:'咖啡店',items:[{name:'甲'},{name:'乙'}]})
  assert.equal(s.comparison,undefined)
  await r.command('后排24度，音量小两格',[temp(24,'rear'),['music_volume_control',{action:'decrease',delta:2}]])
  assert.equal(s.index,1)
  await r.command('再低一度',[['vehicle_temperature_control',{action:'decrease',delta:1}]])
  assert.equal(s.index,2)
  assert.equal(r.snapshot().vehicle.passengerTemp,21)
  assert.equal(r.snapshot().music.volume,6)
  assert.equal(r.snapshot().vehicle.rearTemp,23)
})

test('Three passengers share each cruise, lengthy route extensions never teleport, park or complete an unsolved card',async t=>{
  const fare=trip
  for(const variant of [0,1]){
    const shift=await Shift.open({variant})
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
    assert.equal(shift.index,0)
    assert.equal(ride.snapshot().navigation.destination,fare.destination)
    assert.equal(ride.snapshot().navigation.status,'navigating')
    assert.ok((await invoke(ride,'navigation_stop',{},'停止导航')).ok)
    assert.equal(ride.snapshot().navigation.status,'idle')
    assert.ok(shift.tick(120).odometer>previous.odometer+300)
    assert.ok((await navStart(ride,fare.destination)).ok)
    assert.ok(shift.tick(30).speed>0)
    assert.equal(ride.snapshot().navigation.destination,fare.destination)
    const authors=new Set()
    for(let card=0;card<fare.cards.length;card++){
      shift.index=card
      const f=shift.snapshot()
      assert.equal(f.name,passengers[0].name)
      assert.equal(f.requester.name,passengers[f.requester.seat].name)
      authors.add(f.requester.name)
      assert.doesNotMatch(ride.instructions(),/周阿姨|林小姐|陈先生/)
    }
    assert.equal(authors.size,3)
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
