import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter,once} from 'node:events'
import {setTimeout as pause} from 'node:timers/promises'
import {open,invoke,simulatedResearch} from './support.mjs'
import {mountVoice} from '../src/realtime.mjs'
import {CodexLink} from '../src/codex-live.mjs'
import {LocalChannel} from './trip-inputs.mjs'

class Wire extends EventEmitter{
  async open(config){this.config=config}
  async update(config){Object.assign(this.config,config)}
  close(){this.emit('disconnect')}
  cancel(){}
  mute(){}
  announce(){}
  results(){}
  say(input,reply,{id='answer',finish=true,pending=false}={}){
    this.emit('event',{type:'input_audio_buffer.speech_started',item_id:'u'+id})
    this.emit('event',{type:'conversation.item.input_audio_transcription.completed',item_id:'u'+id,transcript:input})
    this.emit('event',{type:'response.created',response:{id}})
    this.emit('event',{type:'response.text.done',response_id:id,text:reply})
    if(finish)this.emit('event',{type:'response.done',response_id:id,pending})
  }
}
async function session(t){
  const ride=await open(t,{planRun:simulatedResearch})
  const voice=await mountVoice(ride,{makeLink:()=>new Wire()})
  await voice.connect()
  return {ride,voice}
}

test('Provider switch restores a finished answer only, without replay, speech or cross-ride leakage',async t=>{
  const {voice,ride}=await session(t)
  voice.link.say('我在游戏里想问一下是哪座站','青湾站就是镇上的火车站。')
  const turn=ride.turn
  await voice.configure({voice:'cove'})
  assert.match(voice.link.config.instructions,/青湾站就是镇上的火车站/)
  assert.doesNotMatch(voice.link.config.instructions,/我在游戏里想问一下/)
  assert.equal(ride.turn,turn)
  assert.equal(ride.journal.events.filter(e=>e.type==='tool.start'||e.type==='notice.sent').length,0)
  assert.doesNotMatch(JSON.stringify(ride.journal.events),/青湾站就是镇上|我在游戏里想问/)
  voice.link.say('还可以看什么','湖边还有座灯塔。')
  await voice.reopen()
  assert.match(voice.link.config.restoredContext,/青湾站.*灯塔/)
  const other=await session(t)
  assert.equal(other.voice.link.config.restoredContext,'')
  await voice.close()
  assert.equal(voice.conversation.history.sessions.size,0)
})

test('Private, uncommitted, pending and canceled speech cannot seed a reconnect',async t=>{
  const {voice}=await session(t)
  voice.link.say('我的验证码是五月黄昏','代号是五月黄昏。',{id:'private'})
  voice.link.say('说点事情','我的密码是青黄山。',{id:'answer-private'})
  voice.link.say('还在忙吗','仍在处理。',{id:'pending',pending:true})
  voice.link.say('再说说','被中断的叙述。',{id:'incomplete',finish:false})
  await voice.reopen()
  assert.equal(voice.link.config.restoredContext,'')
})

test('Published nearby places and a current itinerary survive reconnect in order, canceled or replaced plans do not',async t=>{
  const {voice,ride}=await session(t)
  const found=await invoke(ride,'navigation_search_place',{query:'咖啡'},'查一下咖啡')
  assert.ok(found.places.length>1)
  await voice.reopen()
  assert.ok(voice.link.config.restoredContext.includes(found.places.map(p=>p.name).join('、')))
  assert.ok((await invoke(ride,'navigation_start',{destination:'青湾站'},'去青湾站')).ok)
  const text='沿路找两家咖啡店'
  const done=once(ride,'notice',{signal:AbortSignal.timeout(3000)})
  const plan=await invoke(ride,'plan_trip',{request:text},text)
  assert.ok(plan.ok)
  const [notice]=await done
  assert.equal(notice.items.length,2)
  await voice.reopen()
  assert.ok(voice.link.config.restoredContext.includes(notice.items.map(p=>p.name).join('、')))
  assert.ok(!voice.link.config.restoredContext.includes(plan.taskId))
  assert.doesNotMatch(voice.link.config.restoredContext,/地点搜索候选|沿路找两家|绕行/)
  const snapshot=ride.snapshot().navigation
  assert.ok((await invoke(ride,'cancel_plan',{taskId:plan.taskId},'取消查咖啡店')).ok)
  await voice.reopen()
  assert.doesNotMatch(voice.link.config.restoredContext,/沿途查询候选/)
  assert.deepEqual(ride.snapshot().navigation,snapshot)
})

test('Codex role and executor get the same quiet history on a new channel',async t=>{
  const ride=await open(t)
  const links=[]
  const voice=await mountVoice(ride,{makeLink:()=>{
    const channel=new LocalChannel()
    links.push(channel)
    return new CodexLink(ride,{channel,quietMs:28})
  },reconnect:false})
  await voice.connect()
  links[0].input('讲一个地方')
  links[0].respond('旧港有一座蓝色钟楼。')
  for(let i=0;i<100&&!ride.journal.events.some(e=>e.type==='response.done');i++)await pause(8)
  await voice.reopen()
  assert.match(links[1].opts.role,/蓝色钟楼/)
  assert.match(links[1].opts.instructions,/蓝色钟楼/)
  assert.equal(links[1].started.length,0)
  assert.equal(links[1].sent.length,0)
})
