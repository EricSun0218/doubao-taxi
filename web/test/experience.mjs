// Drive the production WebSocket, synthetic microphone, voice adapter,
// rendered cabin and media sink together without provider credentials.
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {record,withBrowser} from './browser.mjs'
import {CodexLink} from '../../backend/src/codex-live.mjs'
import {LocalChannel} from '../../backend/test/trip-inputs.mjs'
import {laneFor,measure} from '../../backend/src/drive.mjs'

const name=process.argv[2]||'experience'
if(!/^[a-z0-9-]+$/.test(name))throw Error('invalid_record')
const web=fileURLToPath(new URL('../',import.meta.url))

// Read rendered transforms at the end of a frame. No camera, animation,
// input, shader, material or production code path is replaced by the probe.
function observe(cab,models,cam,pose,T,headlamp,data){
  const get=id=>cab.getObjectByName(id)
  const local=o=>cab.worldToLocal(o.getWorldPosition(new T.Vector3()))
  const wheel=get('Steering'),axis=new T.Vector3(...wheel.userData.axis).normalize()
  const top=new T.Vector3(0,axis.z,-axis.y).applyQuaternion(wheel.quaternion)
  const seat=get('Seat_Passenger'),rider=get('Passenger_Traveler')
  return {yaw:pose.yaw,rim:top.x,angle:Math.atan2(top.x,axis.z*top.y-axis.y*top.z)*180/Math.PI,
    driver:local(get('Seat_Driver')).z,player:local(models.Player).z,camera:local(cam).z,
    passenger:local(seat).z,rider:rider&&local(rider).z,attached:rider?.parent===seat,
    warm:seat.getObjectByName('SeatHeat').visible,cool:seat.getObjectByName('SeatAir').visible,
    driverHeat:get('Seat_Driver').getObjectByName('SeatHeat').geometry.drawRange.count,
    rearCool:get('Seat_RearRight').getObjectByName('SeatAir').visible,
    rearLeft:get('Passenger_Aunt')?.parent?.name,rearRight:get('Passenger_Office')?.parent?.name,
    color:seat.material.emissive.toArray(),glass:local(get('Window_Right')).y,
    rear:local(get('Window_RearRight')).y,roof:get('Sunroof').rotation.x,roofZ:get('Sunroof').position.z,
    wheel:wheel.children.find(n=>n.material.name==='Paint').material.emissive.toArray(),
    lamp:headlamp.intensity,sounding:performance.now()<data.soundUntil,
    vent:get('Grille_Passenger').material.emissive.toArray(),
    trunk:Array.from(get('Screen_Horizon').material.map.image.getContext('2d').getImageData(1870,95,1,1).data)}
}
const inspect=async page=>{
  const client=await build({entryPoints:['src/main.mjs'],absWorkingDir:web,nodePaths:[join(web,'node_modules')],
    bundle:true,write:false,format:'esm',charset:'utf8',target:'chrome120',plugins:[{
      name:'read-rendered-frame',setup(builder){
        builder.onLoad({filter:/[\\/]scene\.mjs$/},async({path})=>{
          const code=await readFile(path,'utf8')
          const line='renderer.render(world,cam)'
          assert.ok(code.includes(line))
          return {loader:'js',contents:code.replace(line,line+'\nwindow.cabinFrame=('+observe+')(cab,models,cam,pose,T,headlamp,data)')}
        })
      }}]})
  await page.route('**/taxi.js',route=>route.fulfill({body:Buffer.from(client.outputFiles[0].contents),contentType:'text/javascript'}))
}
let ride,channel
const voiceOptions={interactive:true,reconnect:false,makeLink:provider=>{
  assert.equal(provider,'codex-live')
  channel=new LocalChannel()
  return new CodexLink(ride,{channel,quietMs:60,timingOverrides:{delegationSettleMs:8,delegationWaitMs:200}})
}}
const near=(a,b,eps=.003)=>assert.ok(Math.abs(a-b)<eps,a+' vs '+b)
const results={synthetic:true,provider:'local',shots:[],frames:{},viewports:[]}
await withBrowser(async({server,page,log,sent,click,shot,until,delay,one,pcm,browser})=>{
  const session=[...server.sessions.values()][0]
  const {shift,voice}=session
  ride=session.ride
  const capture=async(label,ms=100)=>{
    await shot(name+'-'+label,ms)
    results.shots.push(label)
    const frame=await page.evaluate(()=>window.cabinFrame)
    results.frames[label]=frame
    return frame
  }
  const event=type=>ride.journal.events.findLast(e=>e.type===type)
  const close=()=>page.keyboard.press('Escape')
  const turn=async(text,commands)=>{
    const replies=await ride.command(text,commands)
    for(const r of replies)assert.ok(r.ok,r.content)
    await until(()=>one('state').state.version===ride.snapshot().version,3000,'render state')
  }
  assert.equal(pcm().packets,0)
  assert.equal(one('session').persona,'sharp')
  await click('settings')
  await page.selectOption('#voiceProvider','codex-live')
  await until(()=>voice.provider==='codex-live',3500,'voice selection')
  assert.equal(await page.inputValue('#chatMode'),'both')
  await close()
  await page.evaluate(()=>{sim.deny=false})
  await click('start')
  await until(()=>session.active&&channel?.received,5000,'live microphone')
  assert.equal(shift.started,false)
  assert.equal(shift.drive.odometer,0)
  channel.input('车还没开，你听得到吗？')
  channel.respond('听得到，你说。')
  await until(()=>event('playback.audible'),4200,'pickup reply')
  assert.equal(shift.started,false)
  assert.ok(await page.locator('#game.boarding').count())
  assert.ok(await page.locator('#passenger').isHidden())
  results.pickup={received:channel.received,odometer:shift.drive.odometer,started:shift.started,audible:event('playback.audible').seq}
  await capture('pickup')
  await until(()=>event('drive.departed')&&shift.drive.odometer>0,30000,'departure')
  await page.locator('#passenger').waitFor()
  assert.ok(results.pickup.audible<event('drive.departed').seq)
  assert.equal(shift.index,0)
  await until(()=>event('playback.finish'),5000,'pickup sink')
  clearInterval(session.timer)
  const baseline=await capture('seated',400)
  assert.ok(baseline.attached)
  assert.ok(!baseline.warm&&!baseline.cool)
  const before=ride.turn
  ride.mailbox.tick(21)
  await page.waitForSelector('#mailCount:visible')
  voice.companion.quietSince=performance.now()-9000
  await until(()=>{voice.checkInput(performance.now());return event('chat.prompt')},4000,'mail event')
  assert.equal(event('chat.prompt').source,'mail')
  await until(()=>event('playback.finish')?.announcement,4500,'mail speech')
  assert.equal(ride.turn,before)
  const notification=log.findLast(e=>e.frame?.kind==='chat'&&e.frame.type==='done')?.frame
  assert.match(notification.text,/邮件/)
  assert.doesNotMatch(notification.text,/简历|应聘|HR/)
  assert.doesNotMatch(await page.locator('#game').innerText(),/车还没开|听得到|邮件了/)
  await capture('mail-notice')
  await click('chat')
  const history=page.locator('.chat-log')
  assert.deepEqual(await history.locator('p').allTextContents(),['车还没开，你听得到吗？','听得到，你说。',notification.text])
  await capture('chat')
  await close()
  assert.equal(await history.count(),0)
  await click('mailbox')
  await until(()=>!ride.mailbox.unread,3500,'mark read')
  await page.getByText('青湾出行 HR',{exact:true}).waitFor()
  await capture('inbox')
  await click('mailReply')
  const body='您好，我也有兴趣。附件请查收。'
  await page.fill('#mailBody',body)
  await close()
  await click('mailbox')
  await click('mailReply')
  assert.equal(await page.inputValue('#mailBody'),body)
  await capture('resume')
  await click('sendResume')
  await page.getByText(body,{exact:true}).waitFor()
  assert.equal(ride.mailbox.sent.to,ride.mailbox.inbox.from)
  assert.ok(ride.mailbox.sent.attachment)
  assert.equal(shift.index,0)
  assert.equal(session.jobs.size,0)
  assert.ok(!JSON.stringify(ride.journal.events).includes(body))
  await capture('sent')
  await close()
  await click('settings')
  for(const persona of ['curious','healer','action','sharp']){
    await page.selectOption('#persona',persona)
    await until(()=>ride.persona===persona,3000,'persona')
  }
  await page.selectOption('#chatMode','timer')
  await until(()=>voice.companion.mode==='timer',3000,'timer mode')
  await capture('settings')
  await close()
  await click('controls')
  await click('slideSeat','[data-seat="driver"][data-move="forward"]')
  await until(()=>ride.snapshot().vehicle.seatPosition.driver===-2,3000,'driver tap')
  await page.selectOption('select[data-comfort="seatHeat"][data-seat="passenger"]','3')
  await until(()=>ride.snapshot().vehicle.seatHeating.passenger===3,3000,'heater tap')
  await click('slideSeat','[data-seat="passenger"][data-move="backward"]')
  await until(()=>ride.snapshot().vehicle.seatPosition.passenger===2,3000,'passenger tap')
  await capture('controls')
  await close()
  const slide=(seat,action,distance)=>['vehicle_seat_position',{seat,action,distance}]
  const comfort=(seat,target,level)=>['vehicle_comfort_control',{target,seat,action:'set',level}]
  await turn('主驾和副驾都往前挪六厘米',[slide('driver','forward',6),slide('passenger','forward',6)])
  await page.waitForFunction(z=>Math.abs(cabinFrame.camera-z)<.002,baseline.camera-.08)
  const moved=await capture('rails')
  for(const k of ['driver','player','camera'])near(moved[k]-baseline[k],-.08)
  for(const k of ['passenger','rider'])near(moved[k]-baseline[k],-.04)
  assert.ok(moved.warm&&moved.color[0]>.4)
  const look=async(dx,dy,x=976,y=460)=>{
    await page.mouse.move(x,y)
    await page.mouse.down()
    await page.mouse.move(x+dx,y+dy,{steps:5})
    await page.mouse.up()
    await delay(600)
  }
  await look(-635,28)
  await capture('closed')
  await turn('主驾加热二档，右后座椅通风，副驾车窗开条缝',[
    comfort('driver','seat_heater',2),comfort('rearRight','seat_cooler',2),
    ['vehicle_window_control',{window:'windowFR',action:'vent'}]])
  await page.waitForFunction(y=>cabinFrame.glass<y-.09,baseline.glass)
  const heat=await capture('heat',500)
  assert.ok(heat.warm&&!heat.cool)
  near(heat.rear,baseline.rear)
  await turn('关掉副驾加热，通风开到三档，窗再开大一点',[
    comfort('passenger','seat_heater',0),comfort('passenger','seat_cooler',3),
    ['vehicle_window_control',{window:'windowFR',action:'set',level:65}]])
  await page.waitForFunction(y=>cabinFrame.glass<y-.41,baseline.glass)
  const cool=await capture('cool',280)
  assert.ok(cool.cool&&!cool.warm&&cool.color[2]>.35)
  await look(-752,-60)
  const back=await capture('rear',360)
  assert.equal(back.rearLeft,'Seat_RearLeft')
  assert.equal(back.rearRight,'Seat_RearRight')
  assert.ok(back.rearCool)
  await click('center')
  await look(0,-408,715,650)
  const driver=await capture('driver-heat',260)
  assert.equal(driver.driverHeat,240)
  await click('center')
  await turn('两张座椅都复位，右后窗开一半，天窗翘起',[
    slide('driver','reset'),slide('passenger','reset'),
    ['vehicle_window_control',{window:'windowRR',action:'set',level:50}],
    ['vehicle_sunroof_control',{action:'tilt'}]])
  await page.waitForFunction(y=>cabinFrame.rear<y-.324&&cabinFrame.roof<-.108,baseline.rear)
  const reset=await capture('reset',440)
  for(const k of ['driver','player','camera','passenger','rider'])near(reset[k],baseline[k])
  assert.equal(shift.index,0)

  await look(0,610,825,118)
  await capture('roof')
  const sunroof=action=>['vehicle_sunroof_control',{action}]
  await turn('打开天窗',[sunroof('open')])
  await page.waitForFunction(z=>cabinFrame.roofZ>z+.05,baseline.roofZ)
  await turn('天窗先停在这儿',[sunroof('stop')])
  await delay(200)
  const stopped=await page.evaluate(()=>cabinFrame.roofZ)
  const half=await capture('stop',350)
  near(stopped,half.roofZ)
  assert.ok(stopped>baseline.roofZ+.04&&stopped<baseline.roofZ+.64)
  await turn('天窗关上',[sunroof('close')])
  await page.waitForFunction(z=>Math.abs(cabinFrame.roofZ-z)<.004&&Math.abs(cabinFrame.roof)<.01,baseline.roofZ)
  await capture('roof-closed')
  await click('center')
  const light=action=>['vehicle_light_control',{action}]
  const hatch=(target,action)=>['vehicle_closure_control',{target,action}]
  const locate=['vehicle_sound_control',{action:'boombox',soundId:'locate'}]
  await turn('打开大灯，给方向盘加热，空调换暖风',[
    light('open'),['vehicle_comfort_control',{target:'steering_wheel_heater',action:'open'}],
    ['vehicle_climate_control',{action:'set_mode',mode:'heat'}]])
  await page.waitForFunction(()=>cabinFrame.lamp===47&&cabinFrame.wheel[0]>.48&&cabinFrame.vent[0]>.9)
  await turn('打开前备箱、打开尾门、打开充电口、开始充电',[
    hatch('front_trunk','open'),hatch('trunk','open'),hatch('charge_port','open'),
    ['vehicle_charging_control',{action:'start'}]])
  await turn('按一下喇叭，闪两下灯',[['vehicle_sound_control',{action:'honk'}],light('flash')])
  await page.waitForFunction(()=>cabinFrame.lamp>100&&cabinFrame.sounding)
  const lamps=await capture('lamps',0)
  assert.ok(lamps.trunk[0]>200)
  await page.waitForFunction(()=>!cabinFrame.sounding&&cabinFrame.lamp===47)
  for(let i=0;i<2;i++){
    await turn('响一声定位提示音',[locate])
    await page.waitForFunction(()=>cabinFrame.sounding)
    await page.waitForFunction(()=>!cabinFrame.sounding)
  }
  assert.equal(log.filter(e=>e.type==='vehicle.sound'&&e.action==='boombox').length,2)
  await turn('停止充电，关上充电口、关上前备箱、关上尾门，关大灯和方向盘加热',[
    ['vehicle_charging_control',{action:'stop'}],hatch('charge_port','close'),
    hatch('front_trunk','close'),hatch('trunk','close'),light('close'),
    ['vehicle_comfort_control',{target:'steering_wheel_heater',action:'close'}]])
  await page.waitForFunction(()=>cabinFrame.wheel[0]<.01&&cabinFrame.lamp===0&&cabinFrame.trunk[0]<100)
  // Use real lane geometry and timed drive packets in both directions, then
  // keep driving straight. Check the actual screen-facing rim, not a sign
  // convention from the component under test.
  const drive=async(side,label)=>{
    const lane=laneFor([[0,-96],[0,-120],[side*32,-120]])
    const path=measure(lane)
    const middle=(path.segments[1].at+path.segments.at(-1).at)/2
    const push=distance=>{
      const pose={...shift.drive.frame(),...path.sample(distance),speed:5,kmh:18,parked:false,
        distance,odometer:distance+120,elapsed:distance/5+10,total:path.length,remaining:path.length-distance}
      if(distance===4)session.push('route',{lane,pose})
      else session.push('drive',{pose})
    }
    push(4)
    await delay(950)
    assert.match(await page.locator('#route').innerText(),side<0?/左转/:/右转/)
    for(let step=-13;step<=0;step++){
      push(middle+step*.45)
      await delay(88)
    }
    const curve=await capture(label,0)
    assert.ok(curve.rim*side>.2,JSON.stringify(curve))
    assert.ok(curve.yaw*side>0)
    push(path.length-4)
    await page.waitForFunction(()=>Math.abs(cabinFrame.rim)<.012&&Math.abs(cabinFrame.yaw)>1.54)
    const straight=await capture(label+'-center',200)
    near(straight.rim,0,.02)
  }
  await drive(-1,'left')
  await drive(1,'right')
  await turn('把副驾座椅加热调到二档',[comfort('passenger','seat_heater',2)])
  for(const [width,height] of [[1366,768],[960,640],[840,550],[720,650],[676,690],[601,375],[390,844],[360,720],[320,690]]){
    await page.setViewportSize({width,height})
    await delay(110)
    const layout=await page.evaluate(()=>{
      const ids=['route','actions','passenger','voice']
      const boxes=Object.fromEntries(ids.map(k=>{
        const r=document.getElementById(k).getBoundingClientRect()
        return [k,[r.left,r.top,r.right,r.bottom].map(Math.round)]
      }))
      const overlaps=[]
      ids.forEach((k,i)=>{
        const [l,t,r,b]=boxes[k]
        if(l<0||t<0||r>innerWidth||b>innerHeight)overlaps.push(k+'-outside')
        for(const other of ids.slice(i+1)){
          const [x,y,u,v]=boxes[other]
          if(Math.min(r,u)>Math.max(l,x)+1&&Math.min(b,v)>Math.max(t,y)+1)overlaps.push(k+'-'+other)
        }
      })
      return {width:innerWidth,height:innerHeight,boxes,overlaps}
    })
    if(width===390||width===320){
      await click('chat')
      await history.waitFor()
      assert.equal(await history.locator('p').count(),3)
      assert.ok(await history.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
      if(width===390)await capture('mobile-chat')
      await close()
    }
    results.viewports.push(layout)
    if(width===390||width===360||layout.overlaps.length)await capture('width-'+width,0)
  }
  const bad=results.viewports.filter(v=>v.overlaps.length)
  assert.deepEqual(bad,[])
  assert.ok(sent.some(m=>m.type==='mail.send'))
  assert.ok(!log.some(e=>e.type==='error'||e.frame?.type==='fault'))
  results.browser=browser.version()
  results.passed=true
  await record(name,results)
  console.log('Cabin and conversation passed',results.shots.length,'views',results.viewports.length,'sizes')
},{voiceOptions,beforeLoad:inspect,pickWording:()=>0})
