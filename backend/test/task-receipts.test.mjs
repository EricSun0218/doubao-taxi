import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter,once} from 'node:events'
import {setImmediate as tick} from 'node:timers/promises'
import {DoubaoLink} from '../src/doubao.mjs'
import {mountVoice} from '../src/realtime.mjs'
import {backgroundSpeechWaitMs} from '../src/contracts.mjs'
import {open,simulatedResearch} from './support.mjs'

// Keep the service packet boundaries visible. Only the network and the
// research model are simulated, including which search returns first.
class DuplexSocket extends EventEmitter{
  readyState=1
  out=[]
  constructor(){super();queueMicrotask(()=>this.emit('open'))}
  packet(type,fields={}){this.emit('message',Buffer.from(JSON.stringify({type,...fields})))}
  send(raw){
    const packet=JSON.parse(raw)
    this.out.push(packet)
    if(packet.type==='session.create')this.packet('session.created')
    if(packet.type==='session.update')this.packet('session.updated')
    if(packet.type==='session.close')this.packet('session.closed')
  }
  close(){this.readyState=3}
  get batches(){return this.out.filter(p=>p.type==='conversation.item.create')}
  calls(response_id,items){this.packet('response.function_call_arguments.done',{response_id,items})}
  say(item_id,transcript){
    this.packet('conversation.item.input_audio_transcription.started',{item_id})
    this.packet('conversation.item.input_audio_transcription.completed',{item_id,transcript})
  }
  speak(response_id,text){
    this.packet('response.output_text.delta',{response_id,delta:text})
    const delta=Buffer.from(new Float32Array([.5,-.5]).buffer).toString('base64')
    this.packet('response.output_audio.delta',{response_id,delta})
    this.packet('response.output_text.done',{response_id,text})
    this.packet('response.output_audio.done',{response_id})
  }
}

const news='找一条科技新闻',coffee='比较两家沿途咖啡店'
const call=(call_id,name,args)=>({call_id,name,arguments:JSON.stringify(args)})
const spawn=(id,objective)=>call(id,'spawn_thinking',{objective})

async function session(t){
  const running=new Map()
  const ride=await open(t,{driving:true,planRun:async input=>{
    const gate=Promise.withResolvers()
    running.set(input.objective,gate)
    input.signal.addEventListener('abort',gate.resolve,{once:true})
    await gate.promise
    input.signal.throwIfAborted()
    return simulatedResearch(input)
  }})
  const voice=await mountVoice(ride,{interactive:true,reconnect:false,
    makeLink:()=>new DoubaoLink({Socket:DuplexSocket,key:'fixture'})})
  t.after(()=>voice.close())
  const frames=[]
  voice.on('frame',f=>frames.push(f))
  await voice.connect()
  const ws=voice.link.ws
  const confirmed=()=>ride.journal.events.filter(e=>e.type==='notice.confirmed').reduce((count,e)=>count+e.count,0)
  const hear=id=>{
    for(const phase of ['start','audible','finish'])assert.ok(voice.playback(id,phase),phase+' '+id)
  }
  async function request(id,items){
    const committed=once(ride,'committed',{signal:AbortSignal.timeout(backgroundSpeechWaitMs+2500)})
    ws.calls(id,items)
    await committed
    await tick()
  }
  async function submit(input,items){
    ws.say('driver',input)
    ws.speak('work','我帮你查查。')
    const pending=request('work',items)
    hear('work')
    await pending
    assert.equal(ride.turn,1)
    assert.deepEqual(ws.batches,[])
  }
  async function complete(objective,{failed=false}={}){
    const task=[...ride.plans.goals].find(([,job])=>job.objective===objective)
    assert.ok(task&&running.has(objective))
    const [id]=task
    assert.equal(ride.plans.status(id).status,'running')
    if(failed)running.get(objective).reject(Error('offline_failure'))
    else running.get(objective).resolve()
    await ride.plans.manager.wait(id)
    await tick()
    const job=ride.plans.status(id)
    assert.equal(job.status,failed?'failed':'completed')
    assert.equal(job.items.length>0,!failed)
    return job
  }
  return {ws,voice,ride,frames,confirmed,hear,submit,request,complete}
}

function results(ws,calls){
  assert.equal(ws.batches.length,1)
  const [{items}]=ws.batches
  assert.deepEqual(items.map(i=>i.call_id),calls.map(c=>c.call_id))
  return items.map(i=>{
    assert.equal(i.role,'tool')
    assert.equal(i.content.length,1)
    assert.equal(i.content[0].type,'input_text')
    return JSON.parse(i.content[0].text)
  })
}

function receipt(result,job){
  assert.equal(result.ok,job.status==='completed')
  assert.equal(result.status,job.status)
  assert.equal(result.taskId,job.id)
  const work=result.facts.已完成的工作
  assert.equal(work.length,1)
  assert.equal(work[0].结果,job.content)
}

test('Work waits for the spoken lead-in and returns directly on its original call',async t=>{
  const {ws,voice,ride,request,complete,frames,confirmed}=await session(t)
  ws.say('driver',news)
  const start=spawn('start',news)
  const pending=request('work',[start])
  await tick()
  assert.equal(ride.plans.goals.size,0)
  ws.packet('response.output_text.delta',{response_id:'work',delta:'我去找找。'})
  ws.packet('response.output_audio.delta',{response_id:'work',delta:Buffer.from(new Float32Array([.6,-.6]).buffer).toString('base64')})
  assert.ok(voice.playback('work','start'))
  assert.ok(voice.playback('work','audible'))
  await pending
  assert.equal(ride.journal.events.filter(e=>e.type==='task.accepted').length,1)
  assert.equal(ws.batches.length,0)
  const job=await complete(news)
  assert.ok(!frames.some(f=>f.type==='audio.end'||f.type==='done'))
  receipt(results(ws,[start])[0],job)
  ws.speak('work',job.content)
  ws.packet('response.done',{response_id:'work'})
  assert.equal(confirmed(),0)
  assert.ok(voice.playback('work','finish'))
  assert.equal(confirmed(),1)
  assert.equal(ride.turn,1)
  assert.equal(frames.filter(f=>f.type==='audio').length,2)
  assert.equal(frames.filter(f=>f.type==='audio.end').length,1)
  assert.ok(ws.out.every(p=>!p.type.startsWith('speech_text_buffer')))
})

for(const split of [false,true])test('A silent provider still receives the original results of independent tasks, split packets '+split,async t=>{
  const {ws,ride,request,complete,frames,hear,confirmed}=await session(t)
  ws.say('driver',news+'，'+coffee+'，后排22度。')
  const tasks=[spawn('a',news),spawn('b',coffee)]
  const action=call('set','vehicle_temperature_control',{zone:'rear',action:'set',temperature:22})
  if(split){
    await request('work',tasks.slice(0,1))
    await request('work',[tasks[1],action])
  }else await request('work',[...tasks,action])
  assert.equal(ride.snapshot().vehicle.rearTemp,22)
  assert.equal(ws.batches.length,0)
  const second=await complete(coffee)
  assert.equal(ws.batches.length,0)
  const first=await complete(news)
  const [one,two,control]=results(ws,[...tasks,action])
  assert.ok(control.ok)
  receipt(one,first)
  receipt(two,second)
  assert.ok(!frames.some(f=>f.type==='done'||f.type==='audio'))
  assert.equal(confirmed(),0)
  ws.speak('work',first.content+'，'+second.content)
  ws.packet('response.done',{response_id:'work'})
  hear('work')
  assert.equal(confirmed(),2)
  assert.equal(ride.turn,1)
})

test('When the provider ends the preamble, the original call still delivers the result',async t=>{
  const {ws,request,hear,complete,confirmed,frames}=await session(t)
  ws.say('driver',news)
  const start=spawn('a',news)
  const pending=request('work',[start])
  ws.speak('work','我去查一下。')
  ws.packet('response.done',{response_id:'work'})
  hear('work')
  await pending
  const job=await complete(news)
  assert.equal(confirmed(),0)
  receipt(results(ws,[start])[0],job)
  ws.speak('work',job.content)
  ws.packet('response.done',{response_id:'work'})
  hear(frames.findLast(f=>f.type==='audio').id)
  assert.equal(confirmed(),1)
})

for(const first of ['provider','playback'])test('A reused response ID needs both completions when '+first+' finishes first',async t=>{
  const {ws,voice,ride,frames,confirmed,submit,complete}=await session(t)
  const calls=[spawn('headlines',news)]
  await submit(news,calls)
  const job=await complete(news)
  receipt(results(ws,calls)[0],job)
  assert.equal(confirmed(),0)
  const text=job.items[0].fact
  assert.ok(text&&job.content.includes(text))
  ws.speak('work',text)
  const audio=frames.filter(f=>f.type==='audio')
  assert.equal(audio.length,2)
  const id=audio[1].id
  assert.notEqual(audio[0].id,id)
  assert.ok(voice.playback(id,'start'))
  assert.equal(confirmed(),0,'playback has only started')
  assert.ok(voice.playback(id,'audible'))
  assert.equal(confirmed(),0,'an audible fragment is not the whole result')
  const finish={
    provider:()=>ws.packet('response.done',{response_id:'work'}),
    playback:()=>assert.ok(voice.playback(id,'finish'))
  }
  finish[first]()
  assert.equal(confirmed(),0)
  finish[first==='provider'?'playback':'provider']()
  assert.equal(frames.find(f=>f.type==='done'&&f.id===id).text,text)
  assert.equal(voice.playback(id,'finish'),false)
  assert.equal(confirmed(),1)
  assert.equal(ride.turn,1)
  assert.equal(voice.notices.pending.size,0)
  assert.equal(ws.batches.length,1)
})

for(const timing of ['before','after'])test('A driver interruption '+timing+' provider completion dismisses unfinished playback',async t=>{
  const {ws,voice,ride,frames,confirmed,hear,submit,complete}=await session(t)
  const calls=[spawn('headlines',news)]
  await submit(news,calls)
  const job=await complete(news)
  receipt(results(ws,calls)[0],job)
  ws.speak('work',job.items[0].fact)
  const id=frames.findLast(f=>f.type==='audio').id
  assert.ok(voice.playback(id,'start'))
  assert.ok(voice.playback(id,'audible'))
  if(timing==='after')ws.packet('response.done',{response_id:'work'})
  ws.say('cut','等一下。')
  if(timing==='before')ws.packet('response.canceled',{response_id:'work'})
  assert.equal(voice.playback(id,'finish'),false)
  ws.speak('next','好的。')
  ws.packet('response.done',{response_id:'next'})
  hear('next')
  await tick()
  await voice.updating
  assert.equal(ride.turn,2)
  assert.equal(confirmed(),0)
  assert.equal(ws.batches.length,1)
  assert.equal(voice.notices.pending.size,0)
  assert.equal(voice.deferred.size,0)
  assert.ok(!ws.out.some(p=>p.type==='session.update'&&p.session.instructions.includes(JSON.stringify(job.content))))
})

test('Out-of-order work and an immediate cockpit operation keep their original call IDs in one batch',async t=>{
  const {ws,voice,ride,frames,confirmed,hear,submit,complete}=await session(t)
  const calls=[spawn('cafes',coffee),call('cool','vehicle_temperature_control',{action:'set',zone:'rear',temperature:22}),
    spawn('news',news)]
  await submit(coffee+'，后排调到22度，再'+news+'。',calls)
  assert.equal(ride.snapshot().vehicle.rearTemp,22)
  const second=await complete(news)
  const replay=async()=>{
    ws.calls('work',calls)
    await tick()
  }
  await replay()
  assert.deepEqual(ws.batches,[])
  assert.equal(confirmed(),0)
  const first=await complete(coffee)
  assert.notEqual(first.id,second.id)
  const [a,control,b]=results(ws,calls)
  receipt(a,first)
  receipt(b,second)
  assert.equal(control.ok,true)
  assert.ok(!control.taskId)
  await replay()
  assert.equal(ws.batches.length,1,'a retried call cannot consume the resumable response')
  ws.speak('work',first.items[0].name+'，还有'+second.items[0].fact)
  ws.packet('response.done',{response_id:'work'})
  assert.equal(confirmed(),0)
  hear(frames.findLast(f=>f.type==='audio').id)
  await replay()
  assert.equal(confirmed(),2)
  assert.equal(voice.notices.pending.size,0)
  assert.equal(ws.batches.length,1)
})

test('One failed lookup keeps its own status and cannot erase another result in the same batch',async t=>{
  const {ws,submit,complete}=await session(t)
  const calls=[spawn('brief',news),spawn('route',coffee)]
  await submit(news+'，还要'+coffee,calls)
  const unavailable=await complete(news,{failed:true})
  assert.deepEqual(ws.batches,[])
  const stops=await complete(coffee)
  const [a,b]=results(ws,calls)
  receipt(a,unavailable)
  receipt(b,stops)
  assert.ok(!JSON.stringify(a).includes('offline_failure'))
})

test('A new driver turn retires the old call but the research still reaches the regular delivery queue',async t=>{
  const {ws,voice,ride,confirmed,hear,submit,request,complete}=await session(t)
  await submit(news,[spawn('interrupted',news)])
  ws.say('next','先告诉我现在几点了。')
  const next=[call('clock','get_current_time',{})]
  await request('reply',next)
  const [clock]=results(ws,next)
  assert.equal(clock.ok,true)
  ws.speak('reply',clock.content)
  ws.packet('response.done',{response_id:'reply'})
  hear('reply')
  assert.equal(ride.turn,2)
  const job=await complete(news)
  await voice.updating
  assert.deepEqual(results(ws,next),[clock])
  assert.equal(confirmed(),0)
  const updates=ws.out.filter(p=>p.type==='session.update')
  assert.ok(updates.some(({session})=>session.instructions.includes('已完成的工作')&&
    session.instructions.includes(JSON.stringify(job.content))))
  assert.equal(ride.journal.events.filter(e=>e.type==='notice.deferred').length,1)
  assert.equal(ride.turn,2)
})
