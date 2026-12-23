import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {setImmediate as yieldTurn} from 'node:timers/promises'
import {open,invoke,simulatedResearch} from './support.mjs'
import {mountVoice} from '../src/realtime.mjs'

const reminder='温度偏低，请注意保暖。'
const rule={name:'低温提醒',description:'主驾低温提醒',kind:'event',
  trigger:{type:'vehicle_temperature',field:'acTemp',max:19},reminder}

class Wire extends EventEmitter {
  sent=[]
  calls=[]
  async open(config){this.context=config}
  async update(config){
    if(this.offline)throw Error('context_unavailable')
    this.context=config
  }
  facts(){
    const line=this.context.chat.split('\n').find(s=>s.includes('"待转达的消息":'))
    return line?JSON.parse(line.slice(line.indexOf('{'))).待转达的消息:[]
  }
  announce(text,notice){
    this.sent.push({text,notice})
    return true
  }
  results(items){this.calls.push(...items)}
  event(type,fields){this.emit('event',{type,...fields})}
  reply(response_id,text){
    this.event('response.created',{response:{id:response_id}})
    this.event('response.text.done',{response_id,text})
    this.event('response.output_audio.delta',{response_id,delta:'PAtWDA=='})
    this.event('response.output_audio.done',{response_id})
    this.event('response.done',{response_id})
  }
  mute(){}
  cancel(){}
  close(){this.emit('disconnect')}
}

async function fixture(t){
  const ride=await open(t,{planRun:simulatedResearch})
  const voice=await mountVoice(ride,{makeLink:()=>new Wire(),reconnect:false})
  let now=0
  voice.environment.now=()=>now
  const events=[],frames=[]
  voice.on('frame',frame=>frames.push(frame))
  ride.on('notice',(notice,event)=>{if(event)events.push({notice,event})})
  assert.ok((await invoke(ride,'custom_skill_create',rule,'创建低温提醒')).ok)
  const set=temperature=>invoke(ride,'vehicle_temperature_control',{action:'set',temperature},'调温','tap')
  const silent=()=>{
    assert.deepEqual(voice.link.sent,[])
    assert.ok(!voice.pendingNotice)
    assert.ok(!frames.some(f=>f.type==='audio'||f.type==='announcement'||f.announcement))
    assert.ok(!ride.journal.events.some(e=>['notice.sent','notice.confirmed','playback.audible','asr.final'].includes(e.type)))
  }
  return {ride,voice,events,set,frames,silent,advance:ms=>{now+=ms}}
}

test('Confirmed crossings retain their service ID. Duplicates before and after reconnect are silent',async t=>{
  const {ride,voice,events,set,silent}=await fixture(t)
  await set(19)
  await set(18)
  assert.equal(events.length,1)
  const {notice,event}=events[0]
  assert.ok(notice.eventId)
  assert.equal(notice.eventId,event.event_id)
  assert.equal(event.data.cockpitId,ride.owner)
  assert.equal(event.data.temperature,19)
  assert.equal(event.data.previousTemperature,25)
  assert.doesNotMatch(JSON.stringify(notice),/cockpitId|trigger|previousTemperature/)
  voice.enqueue(notice,event)
  assert.equal(voice.environment.pending.size,1)
  await voice.connect()
  await yieldTurn()
  assert.deepEqual(voice.link.facts(),[{提醒:reminder}])
  silent()
  voice.link.emit('disconnect')
  voice.enqueue(notice,event)
  await voice.connect()
  assert.deepEqual(voice.link.facts(),[{提醒:reminder}])
  silent()
  const {link}=voice
  link.event('input_audio_buffer.speech_started',{item_id:'driver'})
  link.event('conversation.item.input_audio_transcription.completed',{item_id:'driver',transcript:'车里多少度？'})
  const text='现在十八度，温度有点低，注意保暖。'
  link.reply('answer',text)
  for(const phase of ['start','audible','finish'])assert.ok(voice.playback('answer',phase))
  await voice.updating
  assert.deepEqual(link.facts(),[])
  voice.enqueue(notice,event)
  assert.deepEqual(link.facts(),[])
  assert.deepEqual(link.sent,[])
  await set(21)
  await set(19)
  assert.equal(events.length,2)
  assert.notEqual(events[1].event.event_id,notice.eventId)
  await yieldTurn()
  assert.deepEqual(link.facts(),[{提醒:reminder}])
  assert.deepEqual(link.sent,[])
  const ids=type=>ride.journal.events.filter(e=>e.type===type).map(e=>e.eventId)
  assert.deepEqual(ids('notice.deferred'),ids('skill.triggered'))
  assert.deepEqual(ids('notice.sent'),[])
  assert.deepEqual(ride.journal.events.filter(e=>e.type==='playback.audible').map(e=>e.id),['answer'])
})

test('A stale temperature notice expires without dropping a trip reminder or an active search result',async t=>{
  const {ride,voice,events,set,advance}=await fixture(t)
  await voice.connect()
  voice.link.emit('disconnect')
  await set(19)
  const {notice,event}=events[0]
  advance(29_999)
  voice.enqueue(notice,event)
  advance(2)
  assert.ok((await invoke(ride,'schedule_reminder',{action:'create',afterSeconds:3,text:'喝水'},'三秒后提醒我喝水')).ok)
  ride.assistant.tick(3)
  const {taskId}=await invoke(ride,'spawn_thinking',{objective:'比较两家咖啡店'},'比较两家咖啡店')
  await ride.plans.manager.wait(taskId)
  const search=ride.plans.status(taskId)
  assert.equal(search.status,'completed')
  await voice.connect()
  assert.equal(voice.link.sent.length,1)
  assert.deepEqual(voice.link.facts(),[{提醒:'行程提醒，喝水。'}])
  const [{text,notice:work}]=voice.link.sent
  assert.equal(text,search.content)
  assert.deepEqual(work.entries.map(e=>e.id),[taskId])
  assert.equal(voice.pendingNotice.id,taskId)
  assert.ok(!text.includes(reminder)&&!text.includes('喝水'))
  voice.interrupt()
  voice.pump()
  await yieldTurn()
  assert.equal(voice.environment.pending.size,0)
  assert.deepEqual(voice.link.facts(),[{提醒:'行程提醒，喝水。'}])
  assert.deepEqual(voice.link.sent.map(entry=>entry.text),[search.content])
  assert.ok(!ride.journal.events.some(e=>e.type==='notice.deferred'&&e.eventId===notice.eventId))
})

test('A failed context update never falls back to speech and the pending fact survives reconnect',async t=>{
  const {voice,ride,set,silent}=await fixture(t)
  await voice.connect()
  voice.window.beginTurn('driver')
  await set(19)
  assert.equal(voice.environment.pending.size,1)
  assert.deepEqual(voice.link.facts(),[])
  silent()
  voice.link.offline=true
  voice.window.endSpeech()
  voice.window.responseDone({turnId:'driver'})
  voice.pump()
  await yieldTurn()
  assert.ok(ride.journal.events.some(e=>e.type==='voice.fault'&&e.code==='status_sync_failed'))
  assert.deepEqual(voice.link.facts(),[])
  silent()
  voice.link.emit('disconnect')
  await voice.connect()
  assert.equal(voice.environment.pending.size,0)
  assert.deepEqual(voice.link.facts(),[{提醒:reminder}])
  assert.equal(ride.journal.events.filter(e=>e.type==='notice.deferred').length,1)
  silent()
})

test('A muted session resumes a fresh crossing exactly once and a closed session discards the rest',async t=>{
  const {voice,set,silent}=await fixture(t)
  await voice.connect()
  voice.setMuted(true)
  await set(19)
  assert.deepEqual(voice.link.facts(),[])
  silent()
  voice.setMuted(false)
  await yieldTurn()
  assert.deepEqual(voice.link.facts(),[{提醒:reminder}])
  silent()
  voice.setMuted(true)
  await set(20)
  await set(18)
  assert.equal(voice.environment.pending.size,1)
  await voice.close()
  assert.equal(voice.environment.pending.size,0)
  assert.deepEqual(voice.link.facts(),[{提醒:reminder}])
  silent()
})

test('A timer cannot authorize unsolicited provider audio or a tool call without a driver turn',async t=>{
  const {voice,ride,frames,silent}=await fixture(t)
  await voice.connect()
  assert.ok((await invoke(ride,'schedule_reminder',{action:'create',afterSeconds:3,text:'喝水'},'三秒后提醒我喝水')).ok)
  ride.assistant.tick(3)
  await voice.updating
  const {link}=voice
  const before=ride.snapshot().music.volume
  assert.deepEqual(link.facts(),[{提醒:'行程提醒，喝水。'}])
  const turn=ride.turn
  link.reply('unsolicited','该喝水了。')
  link.emit('calls',[{response_id:'unsolicited',name:'music_volume_control',call_id:'stray',arguments:'{"action":"decrease","delta":1}'}])
  await yieldTurn()
  assert.equal(link.calls.find(c=>c.callId==='stray').value.code,'stale')
  assert.equal(ride.snapshot().music.volume,before)
  assert.equal(voice.playback('unsolicited','start'),false)
  assert.ok(!frames.some(f=>f.text||f.type==='done'))
  assert.equal(ride.turn,turn)
  assert.deepEqual(link.facts(),[{提醒:'行程提醒，喝水。'}])
  silent()
})

test('A scheduled lookup without an open call contributes verified facts, never a separate result utterance',async t=>{
  const {ride,voice,silent}=await fixture(t)
  await voice.connect()
  const schedule=await invoke(ride,'schedule_reminder',
    {action:'create',type:'task',text:'查一条科技新闻',afterSeconds:4},'四秒后帮我查条科技新闻。')
  assert.ok(schedule.ok)
  ride.assistant.tick(3)
  assert.deepEqual(voice.link.facts(),[])
  ride.assistant.tick(4)
  const job=ride.journal.events.find(e=>e.type==='reminder.dispatched'&&e.number===schedule.number)
  assert.ok(job?.id)
  await ride.plans.manager.wait(job.id)
  await voice.updating
  const result=ride.plans.status(job.id)
  assert.equal(result.status,'completed')
  assert.ok(result.content.includes(result.items[0].fact))
  const facts=voice.link.facts()
  assert.equal(facts.length,1)
  assert.deepEqual(facts[0].已完成的工作.map(row=>row.结果),[result.content])
  silent()
  voice.link.emit('disconnect')
  await voice.connect()
  assert.deepEqual(voice.link.facts(),facts)
  silent()
})
