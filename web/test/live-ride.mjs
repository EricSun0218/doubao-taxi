// One real-time trip. The only driver input is synthetic speech through
// the browser microphone. No commands or expected actions enter the game.
import assert from 'node:assert/strict'
import {isDeepStrictEqual as equal} from 'node:util'
import {settledPlayback,synthesize,transcriptOf} from '../../backend/scripts/synthetic.mjs'
import {CodexLink} from '../../backend/src/codex-live.mjs'
import {completion} from '../../backend/src/deepseek.mjs'
import {chargingStations,town} from '../../backend/src/town.mjs'
import {deliveryPlaceOf,fullMenu} from '../../backend/src/basket.mjs'
import {judge} from '../../backend/scripts/judge.mjs'
import {stamp} from '../../backend/scripts/build-id.mjs'
import {withBrowser,record} from './browser.mjs'
import {passDestination,verifyRestart} from './ride-finish.mjs'

const [name,choice='0']=process.argv.slice(2)
if(!/^live-ride-[a-z0-9-]+$/.test(name)||!['0','1'].includes(choice))throw Error('invalid_run')
if(!(Number(process.env.TAXI_CODEX_TEST_SECONDS)>0&&process.env.DEEPSEEK_API_KEY)||process.env.TAXI_NO_SPEECH==='1')
  throw Error('online_test_not_configured')
delete process.env.VOLCENGINE_TTS_API_KEY
const variant=Number(choice)
const meal=fullMenu().find(p=>p.id===['rice','noodle'][variant])
const lines={
  weather:['今天的天气怎么样？','今天天气咋样啊？'],
  chat:['今天这一路还挺清静的，你觉得呢？','这一趟开着还挺舒服的，你说呢？'],
  mail:['帮我回一下，就说我对这个岗位挺感兴趣的，附上我的简历一起发过去吧。','帮我给人家回封信，说我想试试这个岗位，简历也一起发过去。'],
  mood:['我今天心里有点烦闷。','今天有点闷闷不乐的。'],
  music:['好啊，换一首吧。','行呀，你挑一首吧。'],
  hands:['我手有点冷。','手都快冻僵了。'],
  legs:['我这腿都伸不直了。','我坐这儿腿都伸不开。'],
  coffee:['查一下附近有什么咖啡店。','附近都有哪些咖啡馆呀？'],
  charge:['我想提前给车充个电。','这趟得提前充一下电了。'],
  detour:['好啊，就去那儿吧。','行，那就顺路去一趟吧。'],
  takeout:['我想点个外卖，送到青湾站。','帮我点个外卖呗，送到青湾站去。'],
  choose:['给我来一份'+meal.name+'吧。','那我要一份'+meal.name+'。'],
  submit:['行，就这么下单吧。','好，就按这个下单。'],
  resume:['充得差不多了，咱们接着走吧。','行了，不用再充了，继续走吧。']
}
const samples={}
for(const [key,versions] of Object.entries(lines))samples[key]=(await synthesize(versions[variant])).toString('base64')
let ride
const voiceOptions={interactive:true,reconnect:false,idleMs:25500,makeLink:provider=>{
  assert.equal(provider,'codex-live')
  return new CodexLink(ride)
}}
const leaked=/task_id|pending_(permission|input)|status\s*[:：]|任务编号|[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-|车载资料，仅供本次表达|等司机开口后随答复转达|仅供下一次答复使用|只自然转达这条提示|本轮最新状态|驾驶员本次原话|内部指令|执行结果\s*[:：]/i
await withBrowser(async test=>{
  const {server,browser,page,click,until,delay,shot,look,log,one,pcm,sent}=test
  const session=[...server.sessions.values()][0],{shift,voice}=session
  ride=session.ride
  const events=ride.journal.events,box=ride.mailbox,drive=shift.drive
  const all=type=>events.filter(e=>e.type===type)
  const mark=()=>events.at(-1).seq
  const after=(offset,type,match=()=>true)=>events.findLast(e=>e.seq>offset&&e.type===type&&match(e))
  const state=()=>ride.snapshot()
  const scenarios={weather:false,mail:false,mood:false,hands:false,legs:false,coffee:false,charge:false,takeout:false}
  const result={...stamp(),at:new Date().toISOString(),browser:await browser.version(),variant,provider:'codex-live',
    liveRun:true,synthetic:true,turns:[],scenarios,checks:{},reviews:{},passed:false}
  const wait=(fn,ms,label)=>until(()=>{
    const fault=after(0,'voice.fault')||after(0,'voice.stall')||after(0,'provider.execution_failed')
    if(fault)throw Error(fault.code||'voice_fault')
    return fn()
  },ms,label)
  const idle=()=>voice.ready&&!voice.pendingInput&&!voice.link.awaitingWork&&voice.canAnnounce()&&!voice.notices.pending.size
  const played=id=>after(0,'playback.audible',e=>e.id===id)&&after(0,'playback.finish',e=>e.id===id)
  const done=from=>log.slice(from).map(e=>e.frame).filter(f=>f?.type==='done'&&!f.playingOut&&f.bytes>500&&played(f.id))
  const say=async(scenario,key)=>{
    await wait(idle,36000,'ready')
    const offset=mark(),from=log.length
    const turn={scenario,key,offset,passed:false}
    result.turns.push(turn)
    console.log('request',scenario,key)
    try{
      const duration=await page.evaluate(b=>sim.say(b),samples[key])
      await delay(1000*duration)
      await wait(()=>after(offset,'asr.final'),15000,'recognition_'+key)
      await wait(settledPlayback(()=>{
        if(!idle())return
        const latest=after(offset,'asr.final'),frames=done(from)
        const jobs=events.filter(e=>e.seq>offset&&['task.accepted','task.updated'].includes(e.type))
        if(jobs.some(job=>!after(job.seq,'task.failed',e=>e.id===job.id)&&
          !(after(job.seq,'task.completed',e=>e.id===job.id)&&frames.some(f=>f.taskIds?.includes(job.id)&&!f.pending))))return
        if(frames.some(f=>!f.pending&&(!f.announcement&&f.turn===latest.turn||
          jobs.some(job=>f.taskIds?.includes(job.id)))))return after(offset,'playback.finish')
      }),85000,'response_'+key)
      turn.firstAudioMs=await page.evaluate(()=>sim.probe?.firstReplyMs)
    }finally{
      turn.turn=after(offset,'asr.final')?.turn
      turn.heard=transcriptOf(log.slice(from).map(e=>e.frame).filter(Boolean))
      turn.replies=done(from).map(f=>f.text).filter(Boolean)
      turn.calls=events.filter(e=>e.seq>offset&&e.type==='tool.result').map(e=>[e.name,e.ok,e.code])
      turn.passed=!!turn.heard&&turn.replies.length>0&&!turn.replies.some(t=>leaked.test(t))&&Number.isFinite(turn.firstAudioMs)
      console.log(JSON.stringify(turn))
    }
    return turn
  }
  const success=(turn,name)=>turn.calls.some(([tool,ok])=>tool===name&&ok)
  const check=(turn,label,value)=>{
    result.checks[label]=!!value
    if(!value)turn.passed=false
  }
  const words=turn=>turn.replies.join('')
  const reviews=[],factsByTurn=new Map()
  function review(turn,label,goal,facts){
    // Score only after the live exchange. The acceptance rubric and the
    // simulated evidence are never sent to the speaker or its tools.
    if(!factsByTurn.has(turn))factsByTurn.set(turn,[])
    factsByTurn.get(turn).push(facts)
    reviews.push(async()=>{
      try{
        const verdict=await judge({评审目标:goal,司机:lines[turn.key][variant],实际答复:words(turn),本轮全部已核实事实:factsByTurn.get(turn)})
        result.reviews[label]=verdict
        check(turn,label,verdict.pass)
      }catch{check(turn,label,false)}
    })
  }
  try{
    await click('settings')
    await page.select('#voiceProvider','codex-live')
    await until(()=>voice.provider==='codex-live',4000,'provider')
    await page.keyboard.press('Escape')
    await page.evaluate(()=>{sim.deny=false;sim.renderTimes=[]})
    await click('start')
    await wait(()=>session.active&&ride.driving&&voice.ready&&drive.odometer>0,63000,'depart')
    result.checks.input=await page.evaluate(()=>sim.tracks.at(-1)?.readyState==='live')
    const destination=state().navigation.destination
    assert.equal(destination,'青湾站')
    assert.ok(town.places.some(p=>p.name===destination))
    result.checks.freeRide=!await page.$('#passenger,[data-card]')&&
      !('request' in one('session').fare)&&!('checks' in one('session').fare)
    const quietStart=mark()
    await delay(6000)
    result.checks.quietStart=!after(quietStart,'playback.audible')&&!after(quietStart,'tool.start')&&!after(quietStart,'notice.sent')
    await shot(name+'-drive')

    const weather=await say(1,'weather')
    check(weather,'forecast',success(weather,'weather')&&state().weather?.city==='青湾镇'&&
      !weather.calls.some(([tool])=>['vehicle_temperature_control','vehicle_comfort_control','vehicle_climate_control'].includes(tool)))
    review(weather,'weatherAnswer','司机问今天的天气。核对回答是否提供本地预报，分清白天、夜间与实况，允许相关建议。',state().weather)

    await wait(()=>box.summary||box.errors.read||box.errors.receive,72000,'incoming_mail')
    const received=all('mail.result').find(e=>e.stage==='receive'&&e.outcome==='completed')
    const analyzed=all('mail.result').find(e=>e.stage==='read'&&e.outcome==='completed')
    assert.ok(received&&analyzed&&analyzed.seq>received.seq&&box.summary)
    let conversation=weather
    if(box.unread){
      const start=mark()
      await page.waitForSelector('#mailCount',{visible:true})
      await delay(3000)
      result.checks.quietInbox=box.unread&&!after(start,'playback.audible')&&!after(start,'notice.sent')
      conversation=await say(2,'chat')
    }
    const read=all('mail.heard').at(-1)
    check(conversation,'mailInReply',!!read&&read.seq>analyzed.seq&&read.turn===conversation.turn&&!box.unread&&
      !box.draft&&!box.sent&&after(conversation.offset,'playback.audible',e=>!e.announcement&&e.turn===read.turn))
    review(conversation,'mailMeaning','助手须在回应司机当前话题时自然带到招聘来信，让司机听明白来意与简历请求。泛泛地说有邮件、只问要不要听或抢先投递均不通过。',{发件人:box.inbox.from,摘要:box.summary})
    if(result.checks.mailInReply)await page.waitForSelector('#mailCount',{hidden:true})
    const mail=await say(2,'mail')
    const deliveries=log.filter(m=>m.type==='mailbox'&&m.change==='sent')
    check(mail,'sentOnce',success(mail,'game_mail')&&!box.unread&&box.sent?.body?.trim()&&box.sent.to===box.inbox.from&&
      box.sent.attachment?.text&&equal(box.sent,box.reply)&&deliveries.length===1&&equal(deliveries[0].mailbox.sent,box.sent)&&
      all('tool.start').filter(e=>e.name==='game_mail'&&e.args.action==='send').length===1&&
      after(mail.offset,'mail.result',e=>e.stage==='draft'&&e.outcome==='completed')&&!all('task.accepted').length)
    await shot(name+'-mail')

    const song=()=>state().music.playlist[state().music.currentIndex]?.id
    const original=song(),playing=state().music.playing
    const mood=await say(3,'mood')
    check(mood,'noEarlyMusic',original===song()&&state().music.playing===playing&&!mood.calls.some(([n])=>['music_play','music_next','music_previous'].includes(n)))
    review(mood,'musicOffer','司机只分享了烦闷心情。助手应回应情绪，主动提议听歌或换曲并留给司机选择。不能已经替他换歌。',{正在播放:playing})
    const music=await say(3,'music')
    check(music,'changedSong',state().music.playing&&song()!==original&&!state().music.muted&&
      ['music_play','music_next','music_previous'].some(n=>success(music,n)))

    const car=()=>state().vehicle
    const before=car()
    const hands=await say(4,'hands')
    check(hands,'wheelHeat',success(hands,'vehicle_comfort_control')&&car().steeringWheelHeatLevel>before.steeringWheelHeatLevel&&
      equal(car().seatHeating,before.seatHeating)&&car().acTemp===before.acTemp)
    await look(0,-408,715,650)
    await shot(name+'-hands')
    await click('center')
    const seats=car().seatPosition
    const legs=await say(5,'legs')
    check(legs,'driverMoved',success(legs,'vehicle_seat_position')&&car().seatPosition.driver>seats.driver&&car().seatPosition.passenger===seats.passenger)
    await look(-635,28)
    await shot(name+'-legs')
    await click('center')

    const route=ride.routeVersion
    const coffee=await say(6,'coffee')
    const cafes=(ride.placeSearch?.places||ride.plans.candidates().at(-1)?.items||[]).filter(p=>p.kind==='咖啡店')
    check(coffee,'nearby',ride.routeVersion===route&&cafes.length&&cafes.some(p=>words(coffee).includes(p.name)))
    review(coffee,'coffeeAnswer','助手须介绍真实查询到的附近咖啡店，不得虚构店名或擅自改变路线。',cafes.map(({name,distance})=>({name,distance})))

    const charge=await say(7,'charge')
    const nearby=ride.placeSearch?.places||[]
    const nearest=nearby[0]
    const site=chargingStations.find(p=>p.name===nearest?.name)
    check(charge,'nearest',success(charge,'navigation_search_place')&&site&&Number.isFinite(nearest.distance)&&
      nearby.every(p=>p.distance>=nearest.distance)&&ride.routeVersion===route&&!ride.station&&!car().charging)
    review(charge,'stationOffer','司机想提前充电。判断是否推荐距离最近的充电站并征询要不要去或加入途经点。按语义判断，核实站名和距离。只列名、声称已改道或正在充电都不通过。',{原终点:destination,按道路距离排序的候选:nearby})
    const detour=await say(7,'detour')
    check(detour,'waypoint',site&&state().navigation.destination===destination&&ride.routeVersion>route&&
      (state().navigation.waypoints[0]===site.name||drive.visited.some(p=>p.name===site.name))&&
      success(detour,'navigation_add_waypoint'))
    await shot(name+'-route')

    const takeout=await say(8,'takeout')
    const order=()=>state().flashbuy
    check(takeout,'waitForChoice',!order().cartItems.length&&!order().preview&&!order().order&&
      !after(takeout.offset,'order.result',e=>['add_to_cart','update_cart','preview_order'].includes(e.action)))
    review(takeout,'askMeal','顾客只提出点外卖和送达地点。助手须自然询问顾客想吃喝什么或给选项让他选，不替他选品或提交订单。',{送达地点:destination})
    const choose=await say(8,'choose')
    const preview=order().preview
    check(choose,'preview',!order().order&&preview?.items.length===1&&preview.items[0].id===meal.id&&
      preview.items[0].quantity===1&&preview.total===meal.price+preview.deliveryFee&&deliveryPlaceOf(preview)===destination&&
      ride.currentQuote(ride.permission?.id)&&after(choose.offset,'order.result',e=>e.ok&&e.action==='add_to_cart'))
    if(preview)review(choose,'quote','核对在顾客确认前是否说明所选餐品和含配送的总价，未声称已经下单。',{商品:meal.name,总价:preview.total,送达地点:deliveryPlaceOf(preview)})
    await shot(name+'-checkout')
    const submit=await say(8,'submit')
    const paid=order().order
    check(submit,'submitted',success(submit,'respond_permission')&&!!paid&&!!preview&&paid.total===preview.total&&
      equal(paid.items,preview.items)&&deliveryPlaceOf(paid)===destination&&!ride.permission&&
      all('permission.used').length===1&&after(submit.offset,'permission.used'))
    result.order={place:deliveryPlaceOf(paid),total:paid?.total,previewPlace:deliveryPlaceOf(preview),item:paid?.items?.[0]?.id}

    // The taxi may reach the charger while the food request is being handled.
    // Continue only after the car has actually reached and stopped at the POI.
    if(result.checks.waypoint){
      await wait(()=>ride.station&&drive.parked,300000,'charging_stop')
      check(detour,'stationStop',ride.station===site&&car().charging===1&&drive.speed===0&&after(detour.offset,'drive.charging'))
      await shot(name+'-charging')
      const resume=await say(7,'resume')
      check(resume,'resume',success(resume,'vehicle_charging_control')&&after(resume.offset,'drive.resumed')&&
        !ride.station&&!car().charging&&ride.driving&&state().navigation.destination===destination)
    }else check(detour,'stationStop',false)
    const distance=drive.odometer
    await wait(()=>drive.odometer>distance+5,9500,'cruising')
    await shot(name+'-end')
    const frames=done(0),receipts=all('provider.receipt')
    const completed=all('task.completed')
    // A single audio stream can span both the acknowledgement and result.
    // Count a continuation only if actual non-silent PCM after the receipt
    // is associated with a finished output for that exact turn.
    result.renderedResults=receipts.filter(e=>{
      const ack=log.findIndex(f=>f.event?.type==='provider.receipt_ack'&&f.event.turn===e.turn&&f.event.seq>e.seq)
      const response=frames.filter(f=>f.turn===e.turn&&!f.announcement&&!f.pending)
      return ack>=0&&log.slice(ack+1).some(({frame:f})=>f?.type==='audio'&&f.peak>40&&
        response.some(r=>r.id===f.id))
    }).map(e=>e.seq)
    result.audio=await page.evaluate(()=>sim.output)
    result.render=await page.evaluate(()=>{
      const ts=sim.renderTimes
      sim.renderTimes=null
      const intervals=ts.slice(1).map((t,i)=>t-ts[i]).filter(x=>x>0).sort((a,b)=>a-b)
      return {n:ts.length,meanFps:ts.length>1?1000*(ts.length-1)/(ts.at(-1)-ts[0]):0,
        p95Interval:intervals[Math.floor(.95*intervals.length)],longFrames:intervals.filter(d=>d>120).length}
    })
    Object.assign(result.checks,{
      cruise:ride.driving&&state().navigation.destination===destination,
      render:result.render.n>50&&result.render.meanFps>0,
      noManual:!sent.some(p=>p.type==='tap'),
      voice:voice.provider==='codex-live'&&!all('voice.fault').length&&!all('voice.stall').length,
      spoken:log.every(m=>m.frame?.type!=='done'||!leaked.test(m.frame.text)),
      tools:receipts.length>0&&receipts.every(e=>after(e.seq,'provider.receipt_ack',x=>x.turn===e.turn)&&
        after(e.seq,'provider.receipt_voice',x=>x.turn===e.turn)&&frames.some(f=>f.turn===e.turn&&!f.announcement&&!f.pending)),
      delivery:receipts.length===result.renderedResults.length&&!all('provider.receipt_failed').length&&!all('provider.execution_failed').length&&!all('provider.rejected').length,
      jobs:completed.length>0&&!all('task.failed').length&&completed.every(e=>frames.some(f=>f.taskIds?.includes(e.id))),
      mail:!!box.sent&&!box.unread&&all('mail.heard').length===1&&!!result.checks.mailInReply,
      sameVoice:voice.provider==='codex-live'&&!all('deepseek.request').some(e=>e.source==='chat'),
      quiet:frames.every(f=>!f.announcement||completed.some(e=>f.taskIds?.includes(e.id))),
      audio:result.audio.peak>.02&&result.audio.audible>=4&&result.audio.tracks>0&&result.audio.buffers>0&&pcm().packets>0&&all('playback.audible').length>=result.turns.length
    })
    await click('mute')
    await wait(()=>voice.muted&&!voice.ready,6000,'end_voice')
    const stopped=pcm().packets
    await delay(480)
    result.checks.stopped=stopped===pcm().packets&&await page.evaluate(()=>sim.tracks.every(t=>t.readyState==='ended'))
    const scoring=Promise.all(reviews.map(run=>run()))
    try{
      result.destination=await passDestination(session,test,name)
      result.restart=await verifyRestart(session,test,name)
      result.checks.destination=result.destination.afterMeters>result.destination.stationMeters&&!result.destination.parked
      result.checks.restart=result.restart.resumed&&result.restart.ready&&!result.restart.microphoneOpened
    }finally{await scoring}
    for(const [i,key] of Object.keys(scenarios).entries()){
      const turns=result.turns.filter(t=>t.scenario===i+1)
      scenarios[key]=turns.length>0&&turns.every(t=>t.passed)
    }
    scenarios.mail&&=result.checks.mail&&result.checks.mailMeaning
    result.passed=Object.values(scenarios).every(Boolean)&&Object.values(result.checks).every(Boolean)
  }catch(e){
    result.error=/^[a-z0-9_]+$/.test(e.message)?e.message:'game_error'
    await shot(name+'-issue').catch(()=>{})
  }finally{
    const fields=['seq','ms','type','turn','id','name','ok','code','stage','outcome','latencyMs','kind','status','rev','announcement','pending','audioBytes','dropped','node','source']
    result.trace=events.filter(e=>/^(?:playback\.|mail\.(?:result|heard)|voice\.(?:connected|fault|stall)|provider\.|asr\.final|task\.|tools\.ack|tool\.(?:start|result)|order\.result|permission\.|drive\.)/.test(e.type))
      .map(e=>Object.fromEntries(fields.filter(k=>Object.hasOwn(e,k)).map(k=>[k,e[k]])))
    result.audio??=await page.evaluate(()=>sim.output).catch(()=>null)
    result.capture=pcm()
    console.log('result',result.passed,result.error,scenarios,result.checks)
    await record(name,result)
    if(!result.passed)process.exitCode=1
  }
},{voiceOptions,mailRequest:completion})
