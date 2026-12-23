// Drive the production WebSocket, synthetic microphone, voice adapter,
// rendered cabin and media sink together without provider credentials.
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {record,withBrowser} from './browser.mjs'
import {waitForText} from './chrome.mjs'
import {CodexLink} from '../../backend/src/codex-live.mjs'
import {LocalChannel} from '../../backend/test/trip-inputs.mjs'
import {mailFixture} from '../../backend/test/mail-fixture.mjs'
import {chargingStations} from '../../backend/src/town.mjs'
import {laneFor,measure} from '../../backend/src/drive.mjs'

const name=process.argv[2]||'experience'
if(!/^[a-z0-9-]+$/.test(name))throw Error('invalid_record')
const web=fileURLToPath(new URL('../',import.meta.url))

// Read rendered transforms at the end of a frame. No camera, animation,
// input, shader, material or production code path is replaced by the probe.
function observe(cab,models,cam,pose,T,headlamp,data,renderer){
  const get=id=>cab.getObjectByName(id)
  const local=o=>cab.worldToLocal(o.getWorldPosition(new T.Vector3()))
  const wheel=get('Steering'),axis=new T.Vector3(...wheel.userData.axis).normalize()
  const top=new T.Vector3(0,axis.z,-axis.y).applyQuaternion(wheel.quaternion)
  const seat=get('Seat_Passenger'),rider=get('Passenger_Traveler')
  const {calls,triangles}=renderer.info.render
  return {yaw:pose.yaw,rim:top.x,angle:Math.atan2(top.x,axis.z*top.y-axis.y*top.z)*180/Math.PI,
    render:{revision:T.REVISION,calls,triangles,...renderer.info.memory,dpr:renderer.getPixelRatio(),
      shadow:headlamp.castShadow,width:renderer.domElement.width,height:renderer.domElement.height,
      time:performance.now(),camera:cam.matrixWorld.toArray()},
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
          return {loader:'js',contents:code.replace(line,line+'\nwindow.cabinFrame=('+observe+')(cab,models,cam,pose,T,headlamp,data,renderer)')}
        })
      }}]})
  await page.setRequestInterception(true)
  page.on('request',request=>new URL(request.url()).pathname==='/taxi.js'?
    request.respond({body:client.outputFiles[0].contents,contentType:'text/javascript'}):request.continue())
}
let ride,channel
const smallTalk='跑了一上午，终于有空歇一会儿了。'
const spokenMail='那就先喘口气吧。对了，青湾出行的人事来信，想收你应聘智能座舱产品经理的简历。'
const voiceOptions={interactive:true,reconnect:false,makeLink:provider=>{
  assert.equal(provider,'codex-live')
  channel=new LocalChannel()
  return new CodexLink(ride,{channel,quietMs:60,timingOverrides:{delegationSettleMs:8,delegationWaitMs:200}})
}}
const near=(a,b,eps=.003)=>assert.ok(Math.abs(a-b)<eps,a+' vs '+b)
const results={synthetic:true,provider:'local',shots:[],frames:{},viewports:[]}
const mailCalls=[]
const model=mailFixture(mailCalls)
let invalidDraft=false,firstAttempt=true
const resumeInbox=Promise.withResolvers()
const mailRequest=async request=>{
  if(firstAttempt){
    firstAttempt=false
    throw Error('deepseek_http_503')
  }
  await resumeInbox.promise
  return invalidDraft?{message:{content:'{}'}}:model(request)
}
await withBrowser(async({server,page,log,sent,click,shot,look,until,delay,one,pcm,browser})=>{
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
  const envelope=async status=>{
    const button=await page.$eval('#mailButton',el=>({title:el.title,label:el.getAttribute('aria-label'),
      svg:el.querySelector('svg').outerHTML}))
    assert.equal(button.title,'模拟邮箱，'+status)
    assert.equal(button.label,button.title)
    return button.svg
  }
  const empty=await envelope('暂无来信')
  await page.waitForSelector('#mailCount',{hidden:true})
  const cleanBar=async()=>{
    assert.doesNotMatch(await page.$eval('#voice',el=>el.innerText),/DeepSeek|闲聊文字|共享闲聊|联网查公开资料/)
    assert.equal(await page.$('#voice [aria-describedby], #voice p, #voice small'),null)
    assert.ok(await page.$eval('#soundbar',bar=>[...bar.childNodes].every(node=>
      node.nodeName==='BUTTON'||node.classList?.contains('live')&&[...node.children].every(el=>
        el.nodeName==='BUTTON'||el.id==='wave'))))
  }
  for(const [width,height] of [[1366,768],[601,375],[390,844],[320,690]]){
    await page.setViewport({width,height})
    await delay(100)
    await cleanBar()
    assert.ok(await page.$eval('button[data-action=start]',el=>{
      const r=el.getBoundingClientRect()
      return r.width>0&&r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight&&el.innerText.includes('开启语音出发')
    }))
    await capture('start-'+width)
  }
  await page.setViewport({width:1366,height:768})
  await click('settings')
  await page.select('#voiceProvider','codex-live')
  await until(()=>voice.provider==='codex-live',3500,'voice selection')
  await cleanBar()
  const settings=async()=>{
    assert.deepEqual(await page.$$eval('#panel select',nodes=>nodes.map(n=>n.id)),['voiceProvider','speaker','persona'])
    assert.doesNotMatch(await page.$eval('#panel',el=>el.textContent),/主动聊天|仅事件|定时聊天|共享闲聊|闲聊记录/)
  }
  await settings()
  await page.setViewport({width:320,height:690})
  const summary='::-p-text(语音和本机数据)'
  await page.locator(summary).click()
  const privacy=await page.$eval(summary,el=>{
    const details=el.closest('details')
    details.scrollIntoView({block:'nearest'})
    return details.innerText
  })
  assert.match(privacy,/只有你要求查询时.*公开资料/)
  assert.match(privacy,/DeepSeek 按量计费.*不接收录音.*委托.*补充要求.*任务记录.*座舱场景.*长期偏好/)
  assert.match(privacy,/你开口后.*回答中顺带提到.*新邮件和到期提醒.*直接让助手读信.*任务.*原请求返回结果/)
  assert.match(privacy,/DeepSeek 会生成模拟来信.*提炼要点.*实时助手.*发件人和来信要点.*打开来信.*听到来信内容.*已读.*虚构来信.*虚构简历.*草稿.*读写要求/)
  assert.ok(await page.$eval('#panel',el=>el.scrollWidth<=el.clientWidth+1))
  assert.equal(pcm().packets,0)
  await capture('privacy-320')
  await close()
  await page.setViewport({width:1366,height:768})
  await page.evaluate(()=>{sim.deny=false})
  await click('start')
  await until(()=>session.active&&channel?.received,5000,'live microphone')
  await cleanBar()
  // Observe the HUD and its separate toast surface throughout playback,
  // including text that would disappear before the next screenshot.
  await page.evaluate(()=>{
    const seen=sim.drivingText=new Set()
    const observe=new MutationObserver(records=>{
      for(const record of records)for(const node of record.addedNodes)if(node.textContent)seen.add(node.textContent)
    })
    for(const id of ['game','toast'])observe.observe(document.getElementById(id),{childList:true,subtree:true})
    sim.stopWatching=()=>{observe.disconnect();return [...seen].join('\n')}
  })
  for(const type of ['partial','reply','announcement'])
    session.push('voice',{frame:{type,text:'测试中的语音片段',kind:'新闻'}})
  for(const kind of ['skill','提醒'])session.push('evidence',{notice:{kind,content:'不应弹出的播报内容'}})
  assert.equal(shift.started,false)
  assert.equal(shift.drive.odometer,0)
  channel.input('车还没开，你听得到吗？')
  channel.respond('听得到，你说。')
  await until(()=>event('playback.audible'),4200,'pickup reply')
  await cleanBar()
  assert.equal(shift.started,false)
  assert.ok(await page.$$eval('#game.boarding',nodes=>nodes.length))
  assert.equal(await page.$('#passenger'),null)
  results.pickup={received:channel.received,odometer:shift.drive.odometer,started:shift.started,audible:event('playback.audible').seq}
  await capture('pickup')
  await until(()=>event('drive.departed')&&shift.drive.odometer>0,30000,'departure')
  assert.equal(await page.$('#passenger'),null)
  assert.ok(results.pickup.audible<event('drive.departed').seq)
  assert.equal(ride.snapshot().navigation.destination,shift.fare.destination)
  await until(()=>event('playback.finish'),5000,'pickup sink')
  clearInterval(session.timer)
  const baseline=await capture('seated',400)
  assert.ok(baseline.attached)
  assert.ok(!baseline.warm&&!baseline.cool)
  const before=ride.turn
  await ride.mailbox.tick(21)
  await page.waitForSelector('#mailCount',{visible:true})
  assert.equal(await page.$eval('#mailCount',el=>el.textContent),'!')
  await envelope('收信失败，可重试')
  assert.ok(!ride.mailbox.inbox&&!event('mail.heard'))
  await click('mailbox')
  await click('retryMail')
  await until(()=>ride.mailbox.running.has('receive'),3500,'inbox retry')
  await close()
  resumeInbox.resolve()
  await until(()=>ride.mailbox.summary,3500,'analyzed')
  await page.waitForSelector('#mailCount',{visible:true})
  assert.equal(await page.$eval('#mailCount',el=>el.textContent),'1')
  const received=ride.journal.events.find(e=>e.type==='mail.result'&&e.stage==='receive'&&e.outcome==='completed')
  const analyzed=ride.journal.events.find(e=>e.type==='mail.result'&&e.stage==='read'&&e.outcome==='completed')
  assert.ok(received&&analyzed&&received.seq<analyzed.seq)
  assert.ok(!ride.journal.events.some(e=>e.type==='deepseek.request'&&e.source==='chat'))
  const facts=await until(()=>channel.sent.findLast(e=>e.text.includes(ride.mailbox.summary)),2500,'mail facts')
  assert.ok(!facts.speak&&facts.text.includes(ride.mailbox.inbox.from)&&!facts.text.includes(ride.mailbox.inbox.body))
  assert.equal(await envelope('1 封未读'),empty)
  assert.ok(ride.mailbox.unread&&!event('mail.heard')&&!channel.sent.some(e=>e.speak))
  assert.equal(ride.turn,before)
  await capture('mail-notice')
  channel.input(smallTalk)
  channel.respond(spokenMail)
  for(let i=0;i<9;i++)channel.sound()
  assert.ok(ride.mailbox.unread)
  const heard=await until(()=>event('mail.heard'),2500,'mail heard in reply')
  assert.equal(heard.turn,before+1)
  const audible=event('playback.audible')
  assert.ok(!ride.mailbox.unread&&audible.turn===heard.turn&&!audible.announcement)
  await page.waitForSelector('#mailCount',{hidden:true})
  const opened=await envelope('已读')
  assert.notEqual(opened,empty)
  await until(()=>event('playback.finish')?.id===audible.id,4500,'mail speech')
  assert.equal(ride.turn,before+1)
  const notification=log.findLast(e=>e.frame?.id===audible.id&&e.frame.type==='done')?.frame
  assert.equal(notification.text,spokenMail)
  assert.ok(!ride.mailbox.unread&&!ride.mailbox.draft&&!ride.mailbox.sent)
  assert.equal(log.filter(e=>e.type==='mailbox'&&e.change==='read').length,1)
  const during=await page.evaluate(()=>sim.stopWatching()+'\n'+document.body.innerText)
  assert.ok(!during.includes(smallTalk)&&!during.includes(ride.mailbox.summary)&&!during.includes(notification.text))
  assert.doesNotMatch(during,/车还没开|听得到|邮件了|测试中的语音片段|不应弹出的播报内容/)
  assert.equal(await page.$('.chat-log'),null)
  await cleanBar()
  results.noCaptions=true
  await capture('mail-read')
  await click('chat')
  assert.deepEqual(await page.$$eval('.chat-log p',nodes=>nodes.map(n=>n.textContent)),['车还没开，你听得到吗？','听得到，你说。',smallTalk,notification.text])
  await capture('chat')
  await close()
  assert.equal(await page.$('.chat-log'),null)
  assert.ok(!(await page.$eval('body',el=>el.innerText)).includes(notification.text))
  assert.equal(await envelope('已读'),opened)
  await click('mailbox')
  await waitForText(page,'#panel h2 .pill','已读')
  await waitForText(page,'#panel *','青湾出行 HR')
  await waitForText(page,'.mail-brief p',ride.mailbox.summary)
  await capture('inbox')
  await click('mailReply')
  await until(()=>!!ride.mailbox.draft,3500,'mail draft')
  await page.waitForFunction(text=>document.getElementById('mailBody')?.value===text,{},ride.mailbox.draft)
  await capture('draft')
  const firstDraft=ride.mailbox.draft
  await click('redraft')
  await until(()=>!!ride.mailbox.draft&&ride.mailbox.draft!==firstDraft,3500,'revised draft')
  await page.waitForFunction(text=>document.getElementById('mailBody')?.value===text,{},ride.mailbox.draft)
  const body='您好，我也有兴趣。附件请查收。'
  await page.locator('#mailBody').fill(body)
  await until(()=>ride.mailbox.manual,3500,'manual draft')
  await click('redraft')
  assert.equal(await page.$eval('#mailBody',el=>el.value),body)
  assert.equal(mailCalls.length,4)
  // If the confirmed rewrite is unusable the editor must become available
  // again with the driver's unsent text intact.
  invalidDraft=true
  await click('redraft')
  await until(()=>ride.mailbox.errors.draft,3500,'failed rewrite')
  await waitForText(page,'#panel *',ride.mailbox.errors.draft)
  assert.ok(await page.$eval('#mailBody',el=>!el.disabled))
  assert.equal(await page.$eval('#mailBody',el=>el.value),body)
  assert.ok(!ride.mailbox.sent&&ride.mailbox.manual)
  invalidDraft=false
  await close()
  assert.equal(await envelope('已读'),opened)
  await click('mailbox')
  await waitForText(page,'#panel h2 .pill','已读')
  assert.equal(sent.filter(e=>e.type==='mail.read').length,0)
  results.mailRead=true
  await click('mailReply')
  assert.equal(await page.$eval('#mailBody',el=>el.value),body)
  await capture('resume')
  await page.setViewport({width:360,height:720})
  await capture('mobile-resume')
  assert.ok(await page.$eval('#panel',el=>el.scrollWidth<=el.clientWidth+1))
  await click('sendResume')
  await waitForText(page,'#panel *',body)
  assert.equal(ride.mailbox.sent.to,ride.mailbox.inbox.from)
  assert.equal(ride.mailbox.sent.body,body)
  results.mail=mailCalls.map(c=>c.stage)
  assert.deepEqual(results.mail,['receive','read','draft','draft'])
  assert.ok(!JSON.stringify(mailCalls).includes(body))
  assert.ok(ride.mailbox.sent.attachment)
  assert.equal(ride.snapshot().navigation.destination,shift.fare.destination)
  assert.equal(session.jobs.size,0)
  assert.ok(!JSON.stringify(ride.journal.events).includes(body))
  await page.setViewport({width:1366,height:768})
  await capture('sent')
  await close()
  await click('settings')
  for(const persona of ['curious','healer','action','sharp']){
    await page.select('#persona',persona)
    await until(()=>ride.persona===persona,3000,'persona')
  }
  await settings()
  await capture('settings')
  await close()
  await click('mute')
  await page.waitForSelector('#soundbar button[aria-label="打开麦克风"]',{visible:true})
  await cleanBar()
  await click('start')
  await until(()=>voice.ready&&!voice.muted,5000,'microphone restored')
  await cleanBar()
  await click('controls')
  await click('slideSeat','[data-seat="driver"][data-move="forward"]')
  await until(()=>ride.snapshot().vehicle.seatPosition.driver===-2,3000,'driver tap')
  await page.select('select[data-comfort="seatHeat"][data-seat="passenger"]','3')
  await until(()=>ride.snapshot().vehicle.seatHeating.passenger===3,3000,'heater tap')
  await click('slideSeat','[data-seat="passenger"][data-move="backward"]')
  await until(()=>ride.snapshot().vehicle.seatPosition.passenger===2,3000,'passenger tap')
  await capture('controls')
  await close()
  const slide=(seat,action,distance)=>['vehicle_seat_position',{seat,action,distance}]
  const comfort=(seat,target,level)=>['vehicle_comfort_control',{target,seat,action:'set',level}]
  await turn('主驾和副驾都往前挪六厘米',[slide('driver','forward',6),slide('passenger','forward',6)])
  await page.waitForFunction(z=>Math.abs(cabinFrame.camera-z)<.002,{},baseline.camera-.08)
  const moved=await capture('rails')
  for(const k of ['driver','player','camera'])near(moved[k]-baseline[k],-.08)
  for(const k of ['passenger','rider'])near(moved[k]-baseline[k],-.04)
  assert.ok(moved.warm&&moved.color[0]>.4)
  await look(-635,28)
  await capture('closed')
  await turn('主驾加热二档，右后座椅通风，副驾车窗开条缝',[
    comfort('driver','seat_heater',2),comfort('rearRight','seat_cooler',2),
    ['vehicle_window_control',{window:'windowFR',action:'vent'}]])
  await page.waitForFunction(y=>cabinFrame.glass<y-.09,{},baseline.glass)
  const heat=await capture('heat',500)
  assert.ok(heat.warm&&!heat.cool)
  near(heat.rear,baseline.rear)
  await turn('关掉副驾加热，通风开到三档，窗再开大一点',[
    comfort('passenger','seat_heater',0),comfort('passenger','seat_cooler',3),
    ['vehicle_window_control',{window:'windowFR',action:'set',level:65}]])
  await page.waitForFunction(y=>cabinFrame.glass<y-.41,{},baseline.glass)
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
  await page.waitForFunction(y=>cabinFrame.rear<y-.324&&cabinFrame.roof<-.108,{},baseline.rear)
  const reset=await capture('reset',440)
  for(const k of ['driver','player','camera','passenger','rider'])near(reset[k],baseline[k])
  assert.equal(ride.snapshot().navigation.destination,shift.fare.destination)

  await look(0,610,825,118)
  await capture('roof')
  const sunroof=action=>['vehicle_sunroof_control',{action}]
  await turn('打开天窗',[sunroof('open')])
  await page.waitForFunction(z=>cabinFrame.roofZ>z+.05,{},baseline.roofZ)
  await turn('天窗先停在这儿',[sunroof('stop')])
  await delay(200)
  const stopped=await page.evaluate(()=>cabinFrame.roofZ)
  const half=await capture('stop',350)
  near(stopped,half.roofZ)
  assert.ok(stopped>baseline.roofZ+.04&&stopped<baseline.roofZ+.64)
  await turn('天窗关上',[sunroof('close')])
  await page.waitForFunction(z=>Math.abs(cabinFrame.roofZ-z)<.004&&Math.abs(cabinFrame.roof)<.01,{},baseline.roofZ)
  await capture('roof-closed')
  await click('center')
  const light=action=>['vehicle_light_control',{action}]
  const hatch=(target,action)=>['vehicle_closure_control',{target,action}]
  const locate=['vehicle_sound_control',{action:'boombox',soundId:'locate'}]
  await turn('打开大灯，给方向盘加热，空调换暖风',[
    light('open'),['vehicle_comfort_control',{target:'steering_wheel_heater',action:'open'}],
    ['vehicle_climate_control',{action:'set_mode',mode:'heat'}]])
  await page.waitForFunction(()=>cabinFrame.lamp===47&&cabinFrame.wheel[0]>.48&&cabinFrame.vent[0]>.9)
  const [station]=chargingStations
  const destination=ride.snapshot().navigation.destination
  await turn('顺路去一趟充电站',[['navigation_add_waypoint',{waypoint:station.name}]])
  assert.equal(ride.snapshot().vehicle.charging,0)
  for(let i=0;i<600&&!ride.station;i++)shift.tick(1)
  assert.equal(ride.station?.name,station.name)
  assert.equal(shift.drive.parked,true)
  assert.equal(ride.snapshot().vehicle.charging,1)
  await waitForText(page,'#route','正在充电',false)
  await capture('charging')
  await turn('打开前备箱、打开尾门',[hatch('front_trunk','open'),hatch('trunk','open')])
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
  await click('controls')
  await click('stopCharging')
  await until(()=>!ride.station&&ride.driving,3000,'resume route after charging')
  assert.equal(ride.snapshot().navigation.destination,destination)
  assert.equal(ride.snapshot().vehicle.charging,0)
  await close()
  await turn('关上前备箱、关上尾门，关大灯和方向盘加热',[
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
    assert.match(await page.$eval('#route',el=>el.innerText),side<0?/左转/:/右转/)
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
    await page.setViewport({width,height})
    await delay(110)
    const layout=await page.evaluate(()=>{
      const ids=['route','actions','voice']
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
      await page.waitForSelector('.chat-log',{visible:true})
      assert.equal(await page.$$eval('.chat-log p',nodes=>nodes.length),4)
      assert.ok(await page.$eval('.chat-log',el=>el.scrollWidth<=el.clientWidth+1))
      if(width===390)await capture('mobile-chat')
      await close()
    }
    results.viewports.push(layout)
    if(width===390||width===360||layout.overlaps.length)await capture('width-'+width,0)
  }
  const bad=results.viewports.filter(v=>v.overlaps.length)
  assert.deepEqual(bad,[])
  assert.ok(sent.some(m=>m.type==='mail.send'))
  for(const message of sent.filter(m=>m.type==='config'))
    assert.ok(Object.keys(message).every(key=>['type','provider','voice','persona'].includes(key)))
  assert.equal(ride.journal.events.filter(e=>e.type==='mail.heard').length,1)
  assert.ok(!log.some(e=>e.frame?.announcement))
  assert.ok(!log.some(e=>e.type==='error'||e.frame?.type==='fault'))
  results.browser=await browser.version()
  results.passed=true
  await record(name,results)
  console.log('Cabin and conversation passed',results.shots.length,'views',results.viewports.length,'sizes')
},{voiceOptions,mailRequest,beforeLoad:inspect})
