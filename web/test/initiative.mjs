// Real-time browser run. Voice, mail and microphone input are synthetic.
// One simulated live assistant receives facts and returns its own lines.
// The scheduler, drive clock, speech adapter, playback worklet and receipts
// all run at normal speed, without backdating any quiet periods.
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {DoubaoLink} from '../../backend/src/doubao.mjs'
import {simulatedResearch} from '../../backend/test/support.mjs'
import {presentation} from '../../backend/src/presentation.mjs'
import {mailFixture} from '../../backend/test/mail-fixture.mjs'
import {record,withBrowser} from './browser.mjs'

const name=process.argv[2]||'initiative'
if(process.argv.length>3)throw Error('unexpected_option')
const tone=Float32Array.from({length:4800},(_,i)=>.12*Math.sin(2*Math.PI*440*i/24000))
const delta=Buffer.from(tone.buffer).toString('base64')
let wire
class VoiceWire extends EventEmitter{
  readyState=1
  answers=new Map()
  prompts=[]
  constructor(){super();wire=this;queueMicrotask(()=>this.emit('open'))}
  packet(type,fields={}){this.emit('message',Buffer.from(JSON.stringify({type,...fields})))}
  send(raw){
    const message=JSON.parse(raw)
    if(message.type==='session.create')this.packet('session.created')
    if(message.type==='session.update'){
      this.context=message.session.instructions
      this.packet('session.updated')
    }
    if(message.type==='session.close')this.packet('session.closed')
    if(message.type==='conversation.item.create')for(const item of message.items){
      assert.equal(item.role,'tool','an announcement cannot create a driver utterance')
      assert.ok(item.call_id&&!this.answers.has(item.call_id))
      this.answers.set(item.call_id,JSON.parse(item.content[0].text))
    }
    assert.notEqual(message.type,'speech_text_buffer.commit','the live assistant owns the wording')
  }
  close(){this.readyState=3}
  say(item_id,transcript){
    this.packet('conversation.item.input_audio_transcription.started',{item_id})
    this.packet('conversation.item.input_audio_transcription.completed',{item_id,transcript})
  }
  answer(response_id,text,count=3){
    if(text!==undefined)this.packet('response.output_text.done',{response_id,text})
    for(let i=0;i<count;i++)this.packet('response.output_audio.delta',{response_id,delta})
    this.packet('response.output_audio.done',{response_id})
    this.packet('response.done',{response_id})
  }
}
const mailLine='听得清。对了，青湾出行的人事想请你给智能座舱产品经理这个岗位投份简历，还想听听你对车载助手的看法。'
class LiveAssistant extends DoubaoLink{
  announce(text,notice){
    const {facts}=presentation(text,notice)
    this.ws.prompts.push({source:notice.kind,facts:structuredClone(facts)})
    queueMicrotask(()=>this.ws.answer('work',notice.content,8))
    return true
  }
}
const voiceOptions={interactive:true,reconnect:false,makeLink:provider=>{
  assert.equal(provider,'doubao-seeduplex')
  return new LiveAssistant({Socket:VoiceWire,key:'fixture'})
}}
// The game starts the actual receive operation on its normal timer.
// Hold the synthetic mail transport, never the voice or playback clock.
function incomingLetter(){
  const calls=[],fixture=mailFixture(calls),arrival=Promise.withResolvers(),analysis=Promise.withResolvers()
  return {calls,deliver:arrival.resolve,release:analysis.resolve,request:async request=>{
    const result=await fixture(request)
    if(calls[0].request===request)await arrival.promise
    if(calls[1]?.request===request)await analysis.promise
    return result
  }}
}
async function setup({page,click,until,delay,server},letter){
  const {voice,ride,shift}=Array.from(server.sessions.values())[0]
  const event=(type,test=()=>true)=>ride.journal.events.find(e=>e.type===type&&test(e))
  ride.plans.run=simulatedResearch
  await page.evaluate(()=>{sim.deny=false})
  await click('start')
  await until(()=>event('drive.departed'),32000,'depart')
  const ready=async()=>{
    await until(()=>letter.calls[0]?.stage==='receive',30000,'letter_requested')
    await until(()=>voice.ready&&voice.input?.frames&&voice.canAnnounce()&&!voice.updating,5000,'free_floor')
    assert.ok(!ride.mailbox.unread&&!event('mail.heard'))
    letter.deliver()
    await until(()=>ride.mailbox.unread&&ride.mailbox.running.has('read'),2500,'analysis_started')
    await page.waitForSelector('#mailCount',{visible:true})
    await delay(600)
    assert.ok(!ride.mailbox.summary&&!event('mail.heard')&&!wire.prompts.length)
    assert.ok(event('mail.result',e=>e.stage==='receive'&&e.outcome==='completed'))
  }
  return {ride,voice,shift,event,ready}
}
const analyzed=e=>e.stage==='read'&&e.outcome==='completed'
const internal=/车载系统资料|车载资料，仅供本次表达|等司机开口后随答复转达|仅供下一次答复使用|只自然转达这条提示|只输出 JSON|[{"].*(刚才的对话|当前场景|新邮件)/
async function checkHistory({click,page,log},expected){
  const spoken=log.find(e=>e.frame?.type==='done'&&e.frame.text===expected)?.frame
  assert.ok(spoken&&!spoken.announcement&&log.some(({frame:f})=>f?.type==='audio'&&f.id===spoken.id&&f.peak>100))
  await click('chat')
  await page.waitForSelector('.chat-log',{visible:true})
  assert.doesNotMatch(await page.$eval('body',el=>el.innerText),internal)
  assert.equal(await page.$$eval('input:not([type]),input[type=text],textarea,[contenteditable=true],[role=textbox]',
    entries=>entries.filter(el=>el.checkVisibility({visibilityProperty:true})).length),0)
  const messages=await page.$$eval('.chat-log li:not(.mine) p',lines=>lines.map(p=>p.textContent))
  const responses=log.map(e=>e.frame).filter(f=>f?.type==='done'&&!f.playingOut&&f.text)
  assert.deepEqual(messages,responses.map(f=>f.text))
  assert.doesNotMatch(messages.join('\n'),internal)
  assert.equal(messages.filter(text=>text===expected).length,1)
  await page.keyboard.press('Escape')
}
async function summarize({ride,voice,event},browser){
  const {until,delay}=browser
  const analyzedAt=await until(()=>event('mail.result',analyzed),2500,'mail_analysis')
  const box=ride.mailbox
  await until(()=>wire.context?.includes(box.summary)&&box.summary,3000,'silent_context')
  const data={contextMs:Math.round(performance.now()-ride.journal.start-analyzedAt.ms)}
  assert.ok(wire.context.includes(box.inbox.from)&&!wire.context.includes(box.inbox.body))
  await delay(11500)
  assert.ok(box.unread&&!box.sent&&!box.draft&&!wire.prompts.length&&!event('mail.heard'))
  assert.ok(!event('playback.audible',e=>e.seq>analyzedAt.seq))
  assert.ok(voice.ready)
  return {...data,quietUnread:true}
}
async function readInReply(browser,state,key){
  const {ride,event}=state
  wire.say(key,'这边现在说话听得清吗？')
  wire.packet('response.function_call_arguments.done',{response_id:key,items:[
    {call_id:key,name:'game_mail',arguments:JSON.stringify({action:'read'})}
  ]})
  const result=await browser.until(()=>wire.answers.get(key),3500,'read_summary')
  assert.ok(result.ok&&result.content.includes(ride.mailbox.summary))
  assert.ok(ride.mailbox.unread&&!event('playback.audible',e=>e.id===key))
}
let busyMail
{
  const busy=incomingLetter()
  await withBrowser(async browser=>{
    const state=await setup(browser,busy)
    const {voice,ride,event,ready}=state
    const {until}=browser
    await ready()
    wire.say('driver','我这边能听清吗？')
    wire.answer('speaking','听得清，我在这儿。',12)
    const ongoing=await until(()=>event('playback.audible',e=>e.id==='speaking'),4000,'reply_started')
    busy.release()
    const read=await until(()=>event('mail.result',analyzed),2500,'busy_mail')
    assert.ok(ride.mailbox.unread&&!voice.canAnnounce()&&read.seq>ongoing.seq)
    busyMail=await summarize(state,browser)
    const finish=event('playback.finish',e=>e.id==='speaking')
    assert.ok(finish.seq>read.seq)
    busyMail.blockedMs=finish.ms-read.ms
    await readInReply(browser,state,'unheard')
    wire.packet('response.canceled',{response_id:'unheard'})
    await browser.delay(500)
    assert.ok(ride.mailbox.unread&&!event('mail.heard'))
    await browser.page.waitForSelector('#mailCount',{visible:true})
    await readInReply(browser,state,'heard')
    wire.answer('heard',mailLine,12)
    const audible=await until(()=>event('playback.audible',e=>e.id==='heard'),4000,'heard_mail')
    assert.ok(!ride.mailbox.unread&&!audible.announcement&&event('mail.heard')?.turn===audible.turn)
    await browser.page.waitForSelector('#mailCount',{hidden:true})
    const played=await until(()=>event('playback.finish',e=>e.id==='heard'),5000,'finished_reply')
    busyMail.audibleMs=played.ms-audible.ms
    assert.ok(busyMail.audibleMs>350&&!ride.mailbox.draft&&!ride.mailbox.sent)
    await checkHistory(browser,mailLine)
  },{voiceOptions,mailRequest:busy.request})
}
const idle=incomingLetter(),{calls}=idle
let timing
await withBrowser(async context=>{
  const {page,click,until,delay,pcm,browser}=context
  const state=await setup(context,idle)
  const {ride,voice,shift,event,ready}=state
  const events=ride.journal.events
  timing=()=>events.filter(e=>['mail.heard','notice.deferred','playback.finish','playback.audible'].includes(e.type))
    .map(({ms,type,kind,turn,announcement})=>({ms,type,kind,turn,announcement}))
  const initialTurn=ride.turn
  let id=0
  async function turn(text,tool,args,answer){
    const key='turn'+(++id)
    wire.say('input'+id,text)
    let result
    if(tool){
      wire.packet('response.function_call_arguments.done',{response_id:key,items:[
        {call_id:key,name:tool,arguments:JSON.stringify(args)}
      ]})
      result=await until(()=>wire.answers.get(key),3500,tool)
      assert.ok(result.ok,result.content)
    }
    wire.answer(key,answer||result.content)
    await until(()=>event('playback.finish',e=>e.id===key),5000,'played_'+key)
    return result
  }
  await turn('现在能听到我吗？',null,null,'能听见。')
  await ready()
  idle.release()
  const idleMail=await summarize(state,context)
  const box=ride.mailbox
  await readInReply(context,state,'combined')
  id++
  wire.answer('combined',mailLine,12)
  const audible=await until(()=>event('playback.audible',e=>e.id==='combined'),4000,'mail_audio')
  assert.ok(!box.unread&&!audible.announcement&&event('mail.heard')?.turn===audible.turn)
  await page.waitForSelector('#mailCount',{hidden:true})
  await delay(155)
  const original=await turn('把这封信的原文念给我听。','game_mail',{action:'read',format:'original'})
  assert.ok(original.content.includes(box.inbox.body))
  assert.ok(!box.unread&&!event('playback.finish',e=>e.id==='combined'))
  idleMail.interrupted=!!event('audio.interrupt',e=>e.seq>audible.seq)
  assert.ok(idleMail.interrupted)
  const first=await turn('你帮我回一下，先别发。','game_mail',{action:'preview'})
  const initial=box.draft
  assert.ok(initial&&first.content.includes(initial)&&!box.sent)
  const second=await turn('短一点','game_mail',{action:'preview',direction:'精简邮件'})
  const saved=box.reply
  assert.ok(saved.body&&saved.body.length<initial.length&&second.content.includes(saved.body)&&!box.sent)
  assert.ok(saved.to===box.inbox.from&&saved.attachment.name===calls[3].input.随信附件&&saved.attachment.text===calls[3].input.简历)
  await turn('就按这版发过去吧。','game_mail',{action:'send'})
  assert.deepEqual(box.sent,saved)
  assert.equal(shift.ride.snapshot().navigation.destination,shift.fare.destination)
  assert.deepEqual(calls.map(c=>c.stage),['receive','read','draft','draft'])
  for(const {request,input,history} of calls){
    assert.deepEqual(request.messages.map(m=>m.role),['system',...history.map(m=>m.role),'user'])
    assert.ok(Object.keys(input).every(k=>['发件人','岗位','来信','随信附件','简历','已有草稿','写作要求','阅读要求'].includes(k)))
    assert.doesNotMatch(JSON.stringify(request.messages),/现在能听到|攀岩|陶艺/)
  }
  assert.deepEqual(calls[3].history.map(m=>m.role),['user','assistant'])
  assert.ok(first.content.includes(JSON.parse(calls[3].history[1].content).body))
  assert.equal(calls[3].input.写作要求,'精简邮件')
  const applied=await turn('后排调到二十四度','vehicle_temperature_control',{action:'set',temperature:24,zone:'rear'},'后排二十四度。')
  assert.equal(applied.appliedZone,'rear')
  await turn('再降一度','vehicle_temperature_control',{action:'decrease',delta:1,zone:applied.appliedZone},'现在二十三度。')
  assert.equal(ride.snapshot().vehicle.rearTemp,23)
  assert.equal(ride.plans.status(),null)
  const quiet=async ms=>{
    const seq=events.at(-1).seq
    await delay(ms)
    assert.ok(voice.ready&&!events.some(e=>e.seq>seq&&['notice.sent','playback.audible','tool.start'].includes(e.type)))
  }
  // Long silence and a new scene must not start a conversation.
  const quietWindowMs=63000
  await quiet(quietWindowMs)
  await turn('我最近迷上了攀岩。',null,null,'攀岩挺考验平衡的。')
  await quiet(11000)
  await turn('周末我还在学做陶艺。',null,null,'你想捏个什么？')
  await quiet(11000)
  await turn('想捏一只小碗。',null,null,'手捏的小碗，每一只形状都不一样。')
  assert.equal(wire.prompts.length,0)
  const local=voice.conversation.snapshot().messages
  assert.ok(local.some(m=>m.role==='user'&&m.content.includes('攀岩')))
  assert.ok(local.some(m=>m.role==='assistant'&&m.content.includes('小碗')))
  for(const {content} of local)for(const part of [box.inbox.body,box.summary,initial,saved.body])assert.ok(!content.includes(part))
  // Let the real trip clock fire a reminder and a scheduled lookup.
  await turn('五秒后提醒我喝水。','schedule_reminder',{action:'create',text:'喝水',afterSeconds:5})
  const due=await until(()=>event('reminder.fired'),9000,'reminder_due')
  const reminder=await until(()=>event('notice.deferred',e=>e.kind==='reminder'),4000,'deferred_reminder')
  await until(()=>wire.context?.includes('喝水'),4000,'silent_reminder')
  assert.ok(reminder.seq>due.seq)
  await quiet(11000)
  assert.equal(wire.prompts.length,0)
  await turn('有点渴了，附近能停一下吗？',null,null,'可以找地方停一下。刚好也到你提醒自己喝水的时间了。')
  assert.ok(events.some(e=>e.type==='playback.finish'&&e.seq>due.seq&&!e.announcement))
  await turn('五秒后帮我查一条科技新闻。','schedule_reminder',{action:'create',type:'task',text:'查一条科技新闻',afterSeconds:5})
  const job=await until(()=>event('reminder.dispatched'),9000,'lookup_due')
  const scheduled=await until(()=>event('task.completed',e=>e.id===job.id),5000,'lookup_done')
  const bulletin=ride.plans.status(job.id).items[0].fact
  await until(()=>event('notice.deferred',e=>e.seq>scheduled.seq)&&wire.context?.includes(bulletin),4000,'silent_lookup')
  await quiet(11000)
  assert.equal(wire.prompts.length,0)
  await turn('这会儿有什么新鲜事吗？',null,null,bulletin)
  const direct=await turn('再帮我查一条本地新闻。','spawn_thinking',{objective:'再查一条本地新闻'})
  const finished=await until(()=>event('task.completed',e=>e.id===direct.taskId),5000,'direct_done')
  const delivered=await until(()=>event('playback.finish',e=>e.id==='work'),6000,'lookup_audio')
  const resultFacts=ride.plans.status(direct.taskId)
  assert.ok(delivered.seq>finished.seq&&delivered.announcement)
  assert.equal(wire.prompts[0].facts.已完成的工作[0].结果,resultFacts.content)
  assert.ok(resultFacts.content.includes(resultFacts.items[0].fact))
  assert.equal(events.filter(e=>e.type==='notice.confirmed').reduce((n,e)=>n+e.count,0),1)
  await quiet(11000)
  assert.equal(ride.turn,initialTurn+id)
  assert.deepEqual(events.filter(e=>e.type==='tool.start'&&e.name==='game_mail').map(e=>e.args.action),
    ['read','read','preview','preview','send'])
  assert.deepEqual(context.log.filter(e=>e.type==='mailbox'&&e.change==='sent').map(e=>e.mailbox.sent),[saved])
  assert.deepEqual(wire.prompts.map(p=>p.source),['新闻'])
  assert.ok(!event('deepseek.request',e=>e.source==='chat'))
  assert.equal(events.filter(e=>e.type==='mail.heard').length,1)
  assert.equal(events.filter(e=>e.type==='notice.deferred').length,2)
  assert.equal(ride.snapshot().vehicle.rearTemp,23)
  const scene=ride.scene()
  assert.ok(scene.所在区域&&scene.本趟已行米数>0&&scene.游戏时间&&scene.青湾预报)
  assert.equal(scene.空调设定温度.后排,23)
  assert.doesNotMatch(JSON.stringify(scene),/乘客|需求|任务|坐标|"来信":|简历|陶艺|攀岩/)
  for(const {facts} of wire.prompts){
    const data=JSON.stringify(facts)
    assert.doesNotMatch(data,/现在能听到|帮我回一下|HR|简历|青湾出行|再降一度|攀岩|陶艺/)
    assert.ok(!data.includes(box.sent.body))
  }
  assert.ok(!events.some(e=>e.type==='voice.fault'||e.type==='voice.stall'))
  assert.doesNotMatch(JSON.stringify(events),/攀岩|从驾驶位|简历已附|帮我回一下/)
  await checkHistory(context,mailLine)
  await click('experiments')
  await click('lab')
  const summary='::-p-text(消息提醒与邮件)'
  await page.locator(summary).click()
  const trace=await page.$eval(summary,el=>el.closest('details').innerText)
  for(const value of ['收信','读信','拟稿','已听到来信','已加入对话上下文','任务结果'])
    assert.ok(trace.includes(value),value)
  const result={passed:true,synthetic:true,liveVoice:false,wallClock:true,browser:await browser.version(),capture:pcm(),
    mail:calls.map(c=>c.stage),quietWindowMs,busyMail,checkedHistory:true,
    idleMail,reminderInContext:true,scheduledInContext:true,workDelivered:true}
  await record(name,result)
  console.log(JSON.stringify(result))
},{voiceOptions,mailRequest:idle.request}).catch(async error=>{
  if(timing)await record('timing-'+name,{passed:false,synthetic:true,liveVoice:false,events:timing()})
  throw error
})
