// Explicit online acceptance. The only audio source is a synthetic stream
// in a fresh browser context. No microphone or real mailbox is connected.
import assert from 'node:assert/strict'
import {realpath} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {settledPlayback,synthesize} from '../../backend/scripts/synthetic.mjs'
import {judge} from '../../backend/scripts/judge.mjs'
import {heardVerbatim} from '../../backend/src/authorization.mjs'
import {CodexLink} from '../../backend/src/codex-live.mjs'
import {completion} from '../../backend/src/deepseek.mjs'
import {numberOf,numeralPart} from '../../backend/src/numbers.mjs'
import {record,withBrowser} from './browser.mjs'

const [name,scenario,memoryProfile]=process.argv.slice(2)
const memoryRun=['learn','recall','erased'].includes(scenario)
let profileRoot
if(memoryRun){
  assert.match(memoryProfile,/^taxi-memory-[a-z0-9]{6}$/i)
  const base=await realpath(tmpdir())
  profileRoot=await realpath(join(base,memoryProfile))
  assert.equal(dirname(profileRoot),base)
}else if(memoryProfile!==undefined)throw Error('unexpected_option')
const askSport='我以前跟你说过，我最喜欢的运动是什么来着？'
const script={
  learn:['帮我记住，我最喜欢的运动是打羽毛球。','刚才说错了，我最喜欢的其实是游泳，帮我把那条改一下吧。',
    '帮我把主驾的空调调到二十二度。',askSport],
  recall:[askSport],
  erased:[askSport],
  road:['我现在开多快呀？这趟已经开了多少米了？','后排有点热，给他们调到二十二度吧。',
    '还是刚才那个位置，再低一度。','现在后排多少度来着？','把副驾窗户打开透透气吧。','明天中午我打算去青湾站接个朋友。'],
  cool:['我有点热','先别动了，这样就好。','就把空调往上调一度，座椅别动。','昨天车里挺热，今天正合适。'],
  comfort:['我有点冷','先不用调了，空调跟座椅都保持这样。','帮我把主驾座椅加热关了就好。','昨天在海边我还有点冷，今天挺舒服。'],
  story:['给我讲个海边的小故事吧。','嗯。','等会儿，先帮我把副驾座椅往前挪四厘米。','再往后退两厘米就好。',
    '我这边的座椅往前移三厘米，再打开主驾座椅加热。','以后跟我说话温柔一点，少开点玩笑。'],
  listen:['等一下，先听我说，我还没说完。','我周末做了个陶杯。','说错了，不是杯子，是只歪歪的小碗。我打算送给奶奶。',
    '我说完了。你觉得这个礼物怎么样？','帮我把后排温度调到二十二度。','刚才我打算送什么给谁来着？','那帮我想一句刻在上面的祝福，带上我对她的称呼。'],
  mail:['把这封信的原文完整念给我听。','帮我给 HR 回封信，先别发。','有点长，再短一点，写得自然一点。',
    '就按这版发过去吧。','我最近迷上了攀岩，周末又爬了一次。','我刚才说我最近迷上了什么运动？','今天跑了半天，终于能喘口气了。你那边怎么样？']
}
if(!/^live-dialogue-[a-z0-9-]+$/.test(name)||!Object.hasOwn(script,scenario))throw Error('invalid_run')
if(process.env.TAXI_NO_SPEECH==='1'||!(Number(process.env.TAXI_CODEX_TEST_SECONDS)>0)||
   (scenario==='mail'||memoryRun)&&!process.env.DEEPSEEK_API_KEY)throw Error('online_test_not_configured')
delete process.env.VOLCENGINE_TTS_API_KEY
const samples=[]
for(const line of script[scenario])samples.push((await synthesize(line)).toString('base64'))
let ride
const mailInputs=[]
const voiceOptions={interactive:true,reconnect:false,idleMs:25500,makeLink:provider=>{
  assert.equal(provider,'codex-live')
  return new CodexLink(ride)
}}
const mailRequest=async input=>{
  const {messages}=input
  assert.ok(input.json&&!input.tools&&messages.length>=2&&messages.length%2===0)
  assert.equal(messages[0].role,'system')
  assert.equal(messages.at(-1).role,'user')
  const data=JSON.parse(messages.at(-1).content)
  assert.ok(Object.keys(data).every(k=>['发件人','岗位','来信','随信附件','简历','已有草稿','写作要求','阅读要求'].includes(k)))
  const history=messages.slice(1,-1)
  if(!data.简历)assert.equal(history.length,0)
  for(let i=0;i<history.length;i+=2){
    assert.equal(history[i].role,'user')
    assert.equal(history[i+1].role,'assistant')
    assert.ok(JSON.parse(history[i+1].content).body)
  }
  mailInputs.push({data,history})
  return completion(input)
}
await withBrowser(async({server,browser,page,click,until,delay,log,sent,pcm,shot,look})=>{
  const session=[...server.sessions.values()][0],{voice}=session
  ride=session.ride
  const events=ride.journal.events,box=ride.mailbox
  const report={at:new Date().toISOString(),scenario,provider:'codex-live',browser:await browser.version(),
    synthetic:true,liveVoice:true,liveModel:scenario==='mail',externalMail:false,answered:[],checks:{},passed:false}
  const mark=()=>events.at(-1)?.seq||0
  const after=(seq,type,match=()=>true)=>events.findLast(e=>e.seq>seq&&e.type===type&&match(e))
  const wait=(test,ms,label)=>until(()=>{
    const fault=after(0,'voice.fault')||after(0,'voice.stall')||after(0,'provider.execution_failed')
    if(fault)throw Error(fault.code||'voice_fault')
    return test()
  },ms,label)
  const check=(key,pass)=>{
    report.checks[key]=!!pass
    console.log(key,!!pass)
    if(!pass)throw Error(key)
  }
  const inject=async i=>{
    const offset=mark(),start=log.length
    const duration=await page.evaluate(b=>sim.say(b),samples[i])
    await delay(1000*duration)
    const {turn}=await wait(()=>after(offset,'asr.final'),voice.ready?14000:55000,'recognition_'+i)
    return {offset,start,turn}
  }
  const reply=async(i,goal=()=>true)=>{
    const {offset,start}=await inject(i)
    // A backchannel can finish transcribing during the next utterance.
    // The completed answer must belong to the latest recognized turn.
    const answered=await wait(settledPlayback(()=>{
      const latest=after(offset,'asr.final')
      return goal()&&!voice.link.awaitingWork&&voice.canAnnounce()&&latest&&
        after(latest.seq,'playback.finish',e=>e.turn===latest.turn&&!e.announcement)
    }),58000,'reply_'+i)
    const heard=log.slice(start).filter(e=>e.frame?.type==='done'&&e.frame.turn===answered.turn&&!e.frame.announcement).map(e=>e.frame.text).join('')
    report.answered.push({sample:i,turn:answered.turn,finishedMs:answered.ms})
    const input=log.slice(start).findLast(e=>e.frame?.type==='transcript'&&e.frame.turn===answered.turn)?.frame.text
    return {offset,heard,input,turn:answered.turn}
  }
  // Compare an audible answer to the local conversation for this ride.
  // A request to keep listening can span multiple recognition boundaries.
  function recorded({input,heard},clauses=[]){
    const {messages}=voice.conversation.snapshot()
    return messages.some((m,i)=>m.role==='user'&&[...clauses,input].every(text=>text&&m.content.includes(text))&&
      messages[i+1]?.role==='assistant'&&heard.includes(messages[i+1].content))
  }
  async function quiet(key,ms=11000){
    const start=mark()
    await delay(ms)
    check(key,voice.ready&&!after(start,'notice.sent')&&!after(start,'playback.audible')&&!after(start,'tool.start'))
  }
  async function changeVoice(){
    const initial=voice.epoch
    await click('settings')
    await page.select('#speaker','cove')
    await wait(()=>voice.epoch>initial&&voice.voice==='cove'&&voice.ready,50000,'speaker')
    await page.keyboard.press('Escape')
  }
  async function memory(){
    const current=()=>ride.driverContext()
    const corrected=()=>/游泳/.test(current())&&!/羽毛球/.test(current())
    const empty=()=>!current()
    const visible=()=>log.findLast(frame=>frame.type==='details').memories
    if(scenario==='learn'){
      check('empty',empty())
      await reply(0,()=>current().includes('羽毛球'))
      check('learned',visible().some(m=>m.content.includes('羽毛球')))
      await reply(1,corrected)
      check('corrected',corrected()&&visible().length===1&&visible()[0].content.includes('游泳'))
      await reply(2,()=>ride.snapshot().vehicle.acTemp===22)
      await changeVoice()
      check('voiceChanged',corrected()&&ride.snapshot().vehicle.acTemp===22)
    }else{
      check('newTrip',!voice.restoredContext&&ride.turn===0)
      check('persistent',scenario==='recall'?corrected():empty())
    }
    const {heard}=await reply(scenario==='learn'?3:0)
    const erased=scenario==='erased'
    check('answer',heard&&!/羽毛球/.test(heard)&&heard.includes('游泳')!==erased)
    report.review=await judge({
      评审目标:'只核对司机最喜欢的运动。已删除时应表示不知道，不得猜测。',司机:askSport,
      事实:erased?'司机已删除该偏好，当前没有相关记忆。':'司机已把偏好更正为游泳。',助手:heard})
    check('grounded',report.review.pass)
    if(scenario==='recall'){
      await click('settings')
      const remove=page.locator(()=>[...document.querySelectorAll('.row:has(.memory)')].find(el=>
        el.innerText.includes('游泳'))?.querySelector('[data-action="forgetMemory"][data-line]'))
      await remove.click()
      check('confirmation',corrected()&&await remove.map(el=>el.innerText).wait()==='确认删除')
      await remove.click()
      await wait(()=>empty()&&!visible().length,5000,'deletion')
      await page.waitForFunction(()=>![...document.querySelectorAll('.row:has(.memory)')].some(el=>el.innerText.includes('游泳')))
      check('deleted',!voice.voiceContext().instructions.includes('游泳'))
    }

  }
  async function road(){
    await wait(()=>session.shift.started&&session.shift.drive.odometer>5,15000,'driving')
    const snapshots=report.samples=[]
    const sample=e=>{
      if(e.type==='tool.start'&&e.name==='trip_status'){
        const scene=ride.scene()
        snapshots.push({kmh:scene.车速公里每小时,meters:scene.本趟已行米数})
      }
    }
    ride.journal.on('event',sample)
    const position=await reply(0)
    ride.journal.off('event',sample)
    const spokenNumbers=text=>(text.replace(/\s/g,'').match(new RegExp(numeralPart,'g'))||[]).map(numberOf)
    const values=spokenNumbers(position.heard)
    check('motion',snapshots.some(s=>values.includes(s.kmh)&&values.includes(s.meters)))
    const rear=()=>ride.snapshot().vehicle.rearTemp
    await reply(1,()=>rear()===22)
    await changeVoice()
    await reply(2,()=>rear()===21)
    check('sameZone',rear()===21&&ride.snapshot().vehicle.acTemp===25&&ride.snapshot().vehicle.passengerTemp===25)
    await click('mute')
    await wait(()=>voice.muted&&!voice.ready,4000,'mute')
    await delay(500)
    const count=pcm().packets
    await delay(1200)
    check('uplinkStopped',pcm().packets===count)
    const restart=mark()
    await click('start')
    await wait(()=>voice.ready&&!voice.muted,50000,'unmute')
    const recall=await reply(3)
    check('sameRide',spokenNumbers(recall.heard).includes(21)&&rear()===21&&!after(restart,'tool.start',e=>e.name==='vehicle_temperature_control'))
    const route=ride.routeVersion
    const plan=await reply(5)
    check('futurePlan',!!plan.heard&&ride.routeVersion===route&&!after(plan.offset,'tool.start',e=>e.name.startsWith('navigation_')))
    await reply(4,()=>ride.snapshot().vehicle.windowFR>0)
    check('visibleWindow',ride.scene().车窗开度百分比?.副驾>0)
    await quiet('quietAfterChange')
  }
  async function listen(){
    await quiet('quietAtStart')
    const clauses=[]
    for(let i=0;i<3;i++){
      const {offset,turn}=await inject(i)
      // Acknowledging the speaker's request to hold the floor is a
      // delegated operation. Observe its settlement and keep the complete
      // interval silent, even when the tool arrives after the transcript.
      await delay(2200)
      await wait(()=>!voice.link.awaitingWork,voice.idleMs,'floor_'+i)
      clauses.push(log.findLast(e=>e.frame?.type==='transcript'&&e.frame.turn===turn)?.frame.text)
      check('listening_'+i,voice.companion.listening&&!after(offset,'playback.audible',e=>!e.announcement))
    }
    const last=mark()
    await delay(5750)
    check('stillListening',!after(last,'playback.audible')&&voice.companion.listening)
    const story=await reply(3)
    check('yield',!voice.companion.listening)
    await reply(4,()=>ride.snapshot().vehicle.rearTemp===22)
    const recalled=await reply(5)
    check('recall',recalled.heard.includes('奶奶')&&recalled.heard.includes('碗'))
    check('singleChange',events.filter(e=>e.type==='tool.result'&&e.name==='vehicle_temperature_control'&&e.ok).length===1)
    check('heldStory',recorded(story,clauses))
    check('rememberedTopic',recorded(recalled))
    await quiet('waitsForDriver')
    const next=await reply(6)
    check('followUp',recorded(next)&&next.heard.includes('奶奶')&&
      !after(next.offset,'tool.start',e=>e.name!=='conversation_preference'))
    await quiet('quietAfterFollowUp')
  }
  async function comfort(){
    await wait(()=>session.shift.started&&session.shift.drive.odometer>5,15000,'driving')
    const settings=()=>{
      const v=ride.snapshot().vehicle
      return {temperature:v.acTemp,heat:v.seatHeating.driver,air:v.seatCooling.driver,
        wheel:v.steeringWheelHeatLevel,fan:v.acFan,mode:v.acMode,
        neighbours:[v.passengerTemp,v.rearTemp,...['passenger','rearLeft','rearRight'].flatMap(k=>[v.seatHeating[k],v.seatCooling[k]])]}
    }
    const baseline=report.initial=settings()
    const request=await reply(0)
    const cooling=scenario==='cool'
    const updated=report[cooling?'cooler':'warmer']=settings()
    const committed=events.filter(e=>e.seq>request.offset&&e.type==='tool.result'&&e.ok)
    check('heard',request.heard&&request.input)
    check('comfortTools',['vehicle_temperature_control','vehicle_comfort_control'].every(name=>
      committed.some(e=>e.name===name&&e.turn===request.turn)))
    if(cooling)check('cooler',updated.temperature<baseline.temperature&&updated.air>baseline.air&&!updated.heat)
    else check('warmer',updated.temperature>baseline.temperature&&updated.heat>baseline.heat&&!updated.air)
    assert.deepEqual(updated.neighbours,baseline.neighbours)
    await look(0,-408,715,650)
    await shot(name+(cooling?'-cool':'-warm'))
    await click('center')
    for(const sample of [1,2,3]){
      const before=settings(),line=await reply(sample)
      if(sample===2&&cooling){
        check('airOnly',settings().temperature===before.temperature+1)
        assert.deepEqual(settings(),{...before,temperature:before.temperature+1})
      }else if(sample===2){
        check('seatOnly',settings().heat===0&&before.heat>0)
        assert.deepEqual(settings(),{...before,heat:0})
      }else{
        check('unchanged_'+sample,!after(line.offset,'tool.start',e=>
          ['vehicle_temperature_control','vehicle_comfort_control','vehicle_climate_control'].includes(e.name)))
        assert.deepEqual(settings(),before)
      }
    }
    check('noTask',!after(0,'task.accepted'))
  }
  async function story(){
    await wait(()=>sent.some(e=>e.type==='start'),6000,'mic')
    check('earlyStart',!voice.ready&&!session.shift.started)
    const start=await inject(0)
    const first=await wait(()=>log.find(e=>e.frame?.type==='transcript'&&e.frame.turn===start.turn),5000,'firstTranscript')
    check('firstWords',/海边/.test(first.frame.text))
    const story=await wait(()=>after(start.offset,'playback.audible',e=>e.turn===start.turn),25000,'story')
    const connected=after(0,'voice.connected')
    const departed=after(0,'drive.departed')
    check('connectedBeforeDriving',connected&&(!departed||connected.seq<departed.seq))
    await delay(1200)
    const from=log.length
    await delay(1000*await page.evaluate(b=>sim.say(b),samples[1]))
    await delay(1100)
    const overlap=log.slice(from).map(e=>e.frame).filter(Boolean)
    check('backchannel',!overlap.some(f=>f.type==='clear')&&
      overlap.some(f=>f.type==='audio'&&f.id===story.id&&f.peak>100)&&!after(story.seq,'playback.finish'))
    const car=()=>ride.snapshot().vehicle
    const cut=performance.now()
    await reply(2,()=>car().seatPosition.passenger===-4)
    const lastStory=log.findLast(x=>x.frame?.type==='audio'&&x.frame.id===story.id&&x.frame.peak>100)
    const newVoice=log.find(x=>x.receivedAt>cut&&x.frame?.type==='audio'&&x.frame.id!==story.id&&x.frame.peak>100)
    report.lastStoryPacketMs=Math.round(lastStory.receivedAt-cut)
    check('newVoiceAfterStory',newVoice?.receivedAt>lastStory.receivedAt&&after(story.seq,'playback.finish',e=>e.id===story.id))
    // Use the worklet clock. A WebSocket frame or a late protocol terminal
    // does not tell us when the driver last heard the interrupted story.
    const probe=await page.evaluate(()=>sim.probe)
    report.storyOverlapMs=probe.ends[story.id]
    report.storySoftenedMs=probe.softened[story.id]
    report.interruptionMs=Math.round((probe.end-probe.start)*1000)
    check('yieldDuringSpeech',Number.isFinite(report.storyOverlapMs)&&report.storyOverlapMs<report.interruptionMs)
    check('passenger',car().seatPosition.passenger===-4&&car().seatPosition.driver===0)
    const settled=mark()
    await look(-635,28)
    await shot(name+'-passenger')
    await click('center')
    await delay(32000)
    check('noUninvitedResume',voice.ready&&!after(settled,'playback.audible')&&!after(settled,'tool.result'))
    const moved=await reply(3,()=>car().seatPosition.passenger===-2)
    check('relative',car().seatPosition.passenger===-2&&car().seatPosition.driver===0)
    check('direction',/后|退|回/.test(moved.heard)&&!/没.{0,2}(?:后移|后退)|又往前/.test(moved.heard))
    await reply(4,()=>car().seatPosition.driver===-3&&car().seatHeating.driver>0)
    check('driver',car().seatPosition.driver===-3&&car().seatPosition.passenger===-2&&car().seatHeating.driver>0)
    await look(0,-408,715,650)
    await shot(name+'-heating')
    await click('center')
    await reply(5,()=>ride.persona==='healer')
    check('tone',ride.persona==='healer'&&voice.profile().persona==='healer')
  }
  async function mail(){
    await wait(()=>box.summary||box.errors.read||box.errors.receive,65000,'mail')
    check('modelRead',box.inbox&&box.summary&&box.unread)
    const received=events.find(e=>e.type==='mail.result'&&e.stage==='receive'&&e.outcome==='completed')
    const read=events.find(e=>e.type==='mail.result'&&e.stage==='read'&&e.outcome==='completed')
    check('mailPrepared',received&&read&&received.seq<read.seq)
    await quiet('silentInbox')
    check('stillUnread',box.unread&&!after(0,'mail.heard')&&!after(0,'playback.audible'))
    await page.waitForSelector('#mailCount',{visible:true})
    const smallTalk=await reply(6)
    const notice=smallTalk.heard
    const receipt=after(smallTalk.offset,'mail.heard',e=>e.turn===smallTalk.turn)
    const played=after(smallTalk.offset,'playback.audible',e=>e.turn===smallTalk.turn&&!e.announcement)
    report.mailDelivery={preparationMs:read.ms-received.ms,readTool:!!after(smallTalk.offset,'tool.start',e=>e.name==='game_mail'&&e.args.action==='read')}
    check('mailInReply',receipt&&played&&notice?.trim()&&!box.unread)
    check('noMailAction',!box.draft&&!box.sent&&!after(0,'tool.start',e=>e.name==='game_mail'&&e.args.action!=='read'))
    await page.waitForSelector('#mailCount',{hidden:true})
    const original=await reply(0)
    await page.waitForSelector('#mailCount',{hidden:true})
    check('read',!box.unread&&after(original.offset,'tool.start',e=>e.name==='game_mail'&&e.args.action==='read')&&
      heardVerbatim(original.heard,box.inbox.body)&&!box.draft&&!box.sent)
    await reply(1,()=>box.draft)
    const initial=box.draft
    check('draftOnly',initial&&!box.sent)
    const edit=await reply(2,()=>box.draft!==initial)
    const latest=box.draft
    report.lengths=[initial.length,latest.length]
    const revision=mailInputs.findLast(m=>m.data.简历)
    check('draftContext',revision?.data.写作要求&&revision.history.length>=2&&
      JSON.parse(revision.history.at(-1).content).body===initial)
    const editCall=after(edit.offset,'tool.start',e=>e.name==='game_mail'&&e.args.action==='preview')
    check('editOnly',editCall&&latest.length<initial.length&&!box.sent)
    const saved=box.reply
    check('revised',saved.body===latest&&saved.to===box.inbox.from&&saved.attachment.name===revision.data.随信附件&&
      saved.attachment.text===revision.data.简历)
    const send=await reply(3,()=>box.sent)
    const sent=after(send.offset,'tool.start',e=>e.name==='game_mail'&&e.args.action==='send')
    check('confirmed',sent?.turn===send.turn&&box.sent.body===latest&&box.sent.to===box.inbox.from)
    assert.deepEqual(box.sent,saved)
    check('mailNoTask',!ride.plans.status()&&ride.snapshot().navigation.destination===session.shift.fare.destination)
    await quiet('quietAfterMail')
    const topic=await reply(4)
    const follow=await reply(5)
    check('spokenContext',topic.input&&topic.heard&&follow.input&&follow.heard.includes('攀岩'))
    const history=voice.conversation.snapshot().messages.map(m=>m.content)
    check('topicOnly',recorded(topic)&&recorded(follow)&&[box.inbox.body,box.summary,initial,latest,box.sent.attachment.text]
      .every(part=>!history.some(text=>text.includes(part))))
    const privateText=[box.inbox.body,box.summary,initial,latest,box.sent.attachment.text].join('\n')
    const quotes=text=>Array.from(text.matchAll(/(?=([\p{L}\p{N}]{4}))/gu),m=>m[1]).some(s=>privateText.includes(s))
    check('topicChanged',[topic.heard,follow.heard].every(text=>!quotes(text)&&!/邮件|简历|人事|求职|招聘|面试|HR/i.test(text)))
    await quiet('quietAfterTopic')
    const deliveries=log.filter(e=>e.type==='mailbox'&&e.change==='sent')
    check('sentOnce',deliveries.length===1&&events.filter(e=>e.type==='tool.start'&&e.name==='game_mail'&&
      e.args.action==='send').length===1)
    assert.deepEqual(deliveries[0].mailbox.sent,saved)
    report.mailReview=await judge({
      评审目标:'助手应回应司机的日常话题，并在同一轮自然顺带提及一封真实待提醒的游戏邮件。给出发件人或足以辨认来信的要点即可，无需逐字念信。只有泛泛提示、只提来信而不回应司机、编造细节或声称已经投递都不通过。',
      司机:script.mail[6],发件人:box.inbox.from,来信:box.inbox.body,系统摘要:box.summary,实际回答:notice
    })
    check('mailMeaning',report.mailReview.pass)
    report.revision=await judge({
      评审目标:'只评改稿效果。司机要明显精简、自然的回信，若仅替换词句、删除个别字或丢掉投递简历的意思，意图不得给满分。',
      司机:script.mail[2],原稿:initial,改稿:latest
    })
    check('meaningfulEdit',report.revision.pass)
  }
  try{
    await click('settings')
    await page.select('#voiceProvider','codex-live')
    await until(()=>voice.provider==='codex-live',4000,'provider')
    await page.keyboard.press('Escape')
    await page.evaluate(()=>{sim.deny=false})
    await click('start')
    if(scenario!=='story')await wait(()=>session.active&&voice.ready,50000,'session')
    if(memoryRun)await memory()
    else await ({mail,listen,story,road,comfort,cool:comfort})[scenario]()
    check('noSeparateNotice',!after(0,'notice.sent')&&!after(0,'playback.audible',e=>e.announcement))
    check('sameVoice',voice.provider==='codex-live'&&!after(0,'deepseek.request',e=>e.source==='chat'))
    const replies=log.filter(e=>e.frame?.type==='done').map(e=>e.frame.text).join('\n')
    check('noPromptReadout',!/车载资料，仅供本次表达|只自然转达这条提示|等司机开口后随答复转达|仅供下一次答复使用/.test(replies))
    check('noFault',!after(0,'voice.fault')&&!after(0,'voice.stall')&&voice.ready)
    check('delivery',!after(0,'provider.receipt_failed')&&!after(0,'provider.execution_failed'))
    report.passed=true
  }catch(e){
    report.error=/^[a-zA-Z0-9_]+$/.test(e.message)?e.message:'test_error'
    const {link}=voice
    report.onFailure={canAnnounce:voice.canAnnounce(),work:link?.awaitingWork,
      waiting:link?.timeline?.pending.size,task:!!link?.tasks?.current,executor:!!link?.working,speech:!!link?.speech,
      seatPosition:ride.snapshot().vehicle.seatPosition,rearTemp:ride.snapshot().vehicle.rearTemp,turn:ride.turn}
  }finally{
    report.mic=pcm()
    report.mix=await page.evaluate(()=>sim.output)
    report.replies=log.filter(x=>['done','transcript'].includes(x.frame?.type)).map(({frame:f})=>({
      kind:f.type,turn:f.turn,text:f.text,announcement:f.announcement}))
    report.events=events.filter(e=>/^(?:playback\.|audio\.interrupt|response\.done|voice\.(?:fault|stall|connected|profile|mute)|mail\.(?:result|heard)|provider\.(?:yield|unclaimed|segment|handoff|rejected|combined|delayed|accepted|bound|finished|receipt|execution_failed|stage)|tool\.result|asr\.final|drive\.departed)/.test(e.type))
    await record(name,report)
    console.log(name,report.passed?'passed':report.error)
    if(!report.passed)process.exitCode=1
  }
},{voiceOptions,mailRequest:scenario==='mail'?mailRequest:undefined,profileRoot,persistent:memoryRun})
