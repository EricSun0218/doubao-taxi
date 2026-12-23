import test from 'node:test'
import assert from 'node:assert/strict'
import { once,EventEmitter } from 'node:events'
import WebSocket from 'ws'
import { setTimeout as wait } from 'node:timers/promises'
import { serve } from '../src/server.mjs'

class Link extends EventEmitter {
  async open(options){this.options=options}
  results(items){this.emit('tool',items)}
  announce(message){this.emit('notice',message)}
  mute(v){this.muted=v}
  cancel(){}
  audio(b){this.bytes=(this.bytes||0)+b.length;return true}
  async update(context){this.options={...this.options,...context}}
  close(){this.emit('disconnect')}
}
async function start(t){
  const server=await serve({port:0,persistent:false,ttl:120,voiceOptions:{makeLink:()=>new Link()}})
  t.after(()=>server.close())
  return server
}
async function client(server,options={}){
  const ws=new WebSocket(server.url.replace('http','ws')+'/ride',{origin:server.url})
  const frames=[]
  ws.on('message',packet=>frames.push(JSON.parse(packet)))
  await once(ws,'open')
  const send=msg=>ws.send(JSON.stringify(msg))
  send({type:'hello',...options})
  async function take(type,predicate=()=>true) {
    const limit=Date.now()+3500
    while(Date.now()<limit) {
      const index=frames.findIndex(e=>e.type===type&&predicate(e))
      if(index!==-1)return frames.splice(index,1)[0]
      await wait(5)
    }
    throw Error('Missing expected packet '+type)
  }
  return {ws,send,take,frames}
}

test('Loopback-only, same-origin transport, isolated data and protected material',async t=>{
  const server=await start(t)
  const res=await fetch(server.url+'/health')
  assert.equal(res.status,200)
  assert.match(res.headers.get('x-qingwan-build'),/^[a-f0-9]{16}$/)
  const data=await res.json()
  assert.deepEqual(Object.keys(data).sort(),['model','planning','speech','status','voiceProvider'])
  assert.equal(data.voiceProvider,'codex-live')
  for(const path of ['/src/server.mjs','/.local/driver/driver.sqlite','/.env','/../../package.json'])
    assert.equal((await fetch(server.url+path)).status,404)
  const ws=new WebSocket(server.url.replace('http','ws')+'/ride',{origin:'https://example.invalid'})
  const [err]=await once(ws,'error')
  assert.match(err.message,/403/)
})
test('Game protocol preserves one owner, streams audio, distinguishes screen and speech, supports review and reconnect',async t=>{
  const s=await start(t)
  const first=await client(s)
  const greeting=await first.take('session')
  assert.equal(greeting.active,false)
  assert.deepEqual(greeting.fare,{id:'station',title:'三人同行',destination:'青湾站'})
  const local=s.sessions.get(greeting.resume)
  first.ws.send(Buffer.alloc(640))
  first.send({type:'start'})
  await first.take('voice',e=>e.frame.type==='ready')
  await first.take('started')
  assert.equal(first.frames.some(e=>e.frame?.type==='input.ready'),false)
  assert.doesNotMatch(local.voice.link.options.instructions,/林小姐|去赶晚班车|小两格|五分钟以内/)
  first.ws.send(Buffer.alloc(640))
  await first.take('voice',e=>e.frame.type==='input.ready')
  await first.take('drive')
  assert.equal(local.voice.link.bytes,640)
  first.send({type:'tap',kind:'temperature',zone:'rear',value:24})
  assert.equal((await first.take('tap.result')).ok,true)
  first.send({type:'tap',kind:'volume',value:3})
  assert.equal((await first.take('tap.result')).ok,true)
  assert.equal(local.ride.snapshot().vehicle.rearTemp,24)
  first.send({type:'tap',kind:'shell'})
  assert.equal((await first.take('error')).code,'unsupported_control')
  first.send({type:'tool',name:'vehicle_temperature_control',temperature:30})
  assert.equal((await first.take('error')).code,'unknown_action')
  const l=local.voice.link
  l.emit('event',{type:'input_audio_buffer.speech_started',item_id:'1'})
  l.emit('event',{type:'conversation.item.input_audio_transcription.completed',item_id:'1',transcript:'后排温度设为24度，音量设为3'})
  l.emit('event',{type:'response.created',response:{id:'r'}})
  l.emit('calls',[{call_id:'t',name:'vehicle_temperature_control',arguments:'{"action":"set","zone":"rear","temperature":24}',response_id:'r'},
    {call_id:'m',name:'music_volume_control',arguments:'{"action":"set","volume":3}',response_id:'r'}])
  await first.take('trace',e=>e.event.type==='tools.ack'&&e.event.turn===local.ride.turn)
  assert.ok(!first.frames.some(e=>e.type==='fare'))
  first.send({type:'review',turn:local.ride.turn,label:'正确'})
  const report=await first.take('report',e=>e.feedback?.length===1)
  assert.equal(report.feedback[0].n,1)
  first.send({type:'trace'})
  const trace=await first.take('inspection')
  assert.equal(trace.final.rear,24)
  assert.doesNotMatch(JSON.stringify(trace),/温度设为24度|查证完成|promptText|driver\.sqlite|privateRoot/)
  first.ws.close()
  await once(first.ws,'close')
  const later=await client(s,{resume:greeting.resume})
  const again=await later.take('session')
  assert.equal(again.resumed,true)
  assert.deepEqual(again.fare,greeting.fare)
  assert.equal(again.muted,true)
  assert.equal(again.state.vehicle.rearTemp,24)
  later.send({type:'leave'})
  await once(later.ws,'close')
  assert.equal(s.sessions.size,0)
})
test('Stale resume is rejected. A new session sees no old authorization, live plan or previous driver utterance.',async t=>{
  const s=await start(t)
  const first=await client(s)
  const {resume}=await first.take('session')
  first.ws.close()
  await once(first.ws,'close')
  await wait(210)
  assert.equal(s.sessions.size,0)
  const expired=await client(s,{resume})
  await expired.take('expired')
  const fresh=await client(s,{fare:'hotel'})
  const greeting=await fresh.take('session')
  assert.equal(greeting.fare.destination,'青湾站')
  assert.equal(greeting.fare.request,undefined)
  assert.equal(greeting.fares,undefined)
  assert.deepEqual(greeting.passengers.map(p=>p.name),['林小姐','周阿姨','陈先生'])
  assert.deepEqual(greeting.jobs,[])
  assert.equal(greeting.state.order.preview,null)
  fresh.ws.close()
})

test('Before departure a voice change is free. An initial network fault retries once without admitting old audio',async t=>{
  let opened=0
  class FirstFails extends Link {
    async open(config){
      if(++opened===1){
        this.emit('fault','speech_network')
        this.emit('disconnect')
        throw Error('speech_connect_failed')
      }
      await super.open(config)
    }
  }
  const server=await serve({port:0,persistent:false,voiceOptions:{makeLink:()=>new FirstFails()}})
  t.after(()=>server.close())
  const first=await client(server)
  const {resume}=await first.take('session')
  const session=server.sessions.get(resume)
  first.send({type:'config',voice:'cove',persona:'healer'})
  assert.equal((await first.take('voice',e=>e.frame.type==='profile')).frame.voice,'cove')
  assert.equal(opened,0)
  first.send({type:'start'})
  const retry=await first.take('voice',e=>e.frame.type==='retry')
  assert.equal(retry.frame.stage,'handshake')
  first.ws.send(Buffer.alloc(640))
  await first.take('started')
  assert.equal(opened,2)
  assert.equal(session.voice.link.bytes,undefined)
  assert.equal(session.voice.link.options.voice,'cove')
  assert.equal(session.ride.persona,'healer')
  assert.equal(first.frames.some(f=>['disconnected','fault'].includes(f.frame?.type)),false)
  first.send({type:'tap',kind:'volume',value:4})
  assert.equal((await first.take('tap.result')).ok,true)
  first.send({type:'leave'})
  await once(first.ws,'close')
})

test('Interactive games default to Doubao and only open the speech link when the player starts',async t=>{
  const opened=[]
  class Channel extends Link {
    constructor(provider){super();this.provider=provider}
    async open(options){opened.push([this.provider,options.voice]);await super.open(options)}
  }
  const server=await serve({port:0,persistent:false,voiceOptions:{interactive:true,makeLink:p=>new Channel(p),reconnect:false}})
  t.after(()=>server.close())
  const info=await (await fetch(server.url+'/health')).json()
  assert.equal(info.voiceProvider,'doubao-seeduplex')
  const c=await client(server)
  const greeting=await c.take('session')
  assert.equal(greeting.provider,info.voiceProvider)
  assert.equal(greeting.voice,'vivi')
  assert.equal(greeting.active,false)
  assert.equal(greeting.state.music.playing,true)
  assert.equal(greeting.state.music.muted,false)
  assert.ok(greeting.state.music.volume>0&&greeting.state.music.track?.id)
  assert.deepEqual(opened,[])
  c.send({type:'start'})
  await c.take('started')
  assert.deepEqual(opened,[['doubao-seeduplex','vivi']])
  c.send({type:'leave'})
  await once(c.ws,'close')
})

test('Manual provider selection only opens a microphone on start, hot-swaps in order and retains one trip',async t=>{
  const changes=[]
  class Channel extends Link{
    constructor(provider){super();this.provider=provider}
    async open(options){changes.push(['open',this.provider,options.voice]);await super.open(options)}
    async close(){changes.push(['close',this.provider]);super.close()}
  }
  const server=await serve({port:0,persistent:false,voiceOptions:{makeLink:provider=>new Channel(provider),reconnect:false}})
  t.after(()=>server.close())
  const first=await client(server,{provider:'doubao-seeduplex'})
  const greeting=await first.take('session')
  const s=server.sessions.get(greeting.resume)
  assert.equal(greeting.provider,'codex-live')
  const choose=async(provider,voice)=>{
    first.send({type:'config',provider,voice})
    const {frame}=await first.take('voice',e=>e.frame.type==='profile')
    assert.equal(frame.provider,provider)
    return frame.voice
  }
  assert.equal(await choose('doubao-seeduplex'),'vivi')
  assert.equal(await choose('doubao-seeduplex','yunzhou'),'yunzhou')
  first.send({type:'config',provider:'other'})
  assert.equal((await first.take('error')).code,'invalid_voice_provider')
  assert.equal(changes.length,0)
  first.send({type:'start'})
  await first.take('started')
  const firstLink=s.voice.link
  const id=s.ride.journal.id
  first.send({type:'tap',kind:'volume',value:4})
  assert.ok((await first.take('tap.result')).ok)
  const before=s.shift.fare
  assert.equal(await choose('codex-live','vivi'),'juniper')
  await first.take('voice',e=>e.frame.type==='ready'&&e.frame.provider==='codex-live')
  firstLink.emit('event',{type:'input_audio_buffer.speech_started',item_id:'stale'})
  assert.equal(s.voice.turns.userSpeaking,false)
  assert.equal(s.ride.snapshot().music.volume,4)
  assert.equal(s.ride.journal.id,id)
  assert.equal(s.shift.fare,before)
  assert.ok(s.shift.started)
  assert.equal(await choose('doubao-seeduplex'),'vivi')
  await first.take('voice',e=>e.frame.type==='ready'&&e.frame.voice==='vivi')
  first.send({type:'mute',value:true})
  await first.take('voice',e=>e.frame.type==='muted'&&e.frame.muted)
  assert.equal(s.voice.ready,false)
  assert.equal(s.voice.audio(Buffer.alloc(640)),false)
  await choose('codex-live')
  assert.deepEqual(changes,[['open','doubao-seeduplex','yunzhou'],['close','doubao-seeduplex'],['open','codex-live','juniper'],
    ['close','codex-live'],['open','doubao-seeduplex','vivi'],['close','doubao-seeduplex']])
  assert.equal(first.frames.filter(e=>e.type==='started').length,0)
  assert.doesNotMatch(JSON.stringify(first.frames),/VOLCENGINE|X-Api-Key|DEEPSEEK_API_KEY/)
  first.send({type:'leave'})
  await once(first.ws,'close')
})

test('A capacity wait can be abandoned immediately. Never start a ghost ride or unmute after detach.',async t=>{
  let opened=0
  class Busy extends Link {
    async open(config){
      if(++opened===1)throw Error('speech_provider_45000292')
      await super.open(config)
    }
  }
  const server=await serve({port:0,persistent:false,voiceOptions:{makeLink:()=>new Busy()}})
  t.after(()=>server.close())
  const first=await client(server)
  const {resume}=await first.take('session')
  first.send({type:'start'})
  assert.equal((await first.take('voice',e=>e.frame.type==='retry')).frame.delay,65000)
  first.ws.close()
  await once(first.ws,'close')
  await wait(15)
  const later=await client(server,{resume})
  const e=await later.take('session')
  assert.equal(e.active,false)
  assert.equal(e.muted,true)
  assert.equal(opened,1)
  later.send({type:'start'})
  await later.take('started')
  assert.equal(opened,2)
  later.send({type:'leave'})
  await once(later.ws,'close')
})

test('History preserves real pre-drive interactions and skips untouched sessions',async t=>{
  const s=await start(t)
  const idle=await client(s)
  await idle.take('session')
  idle.send({type:'leave'})
  await once(idle.ws,'close')
  assert.deepEqual(s.quality.recent(),[])
  const a=await client(s)
  const {id}=await a.take('session')
  a.send({type:'tap',kind:'temperature',zone:'rear',value:22})
  await a.take('tap.result')
  a.send({type:'leave'})
  await once(a.ws,'close')
  const b=await client(s)
  assert.equal((await b.take('report')).recent[0].id,id)
  b.send({type:'trace',id})
  const view=await b.take('inspection')
  assert.equal(view.final.rear,22)
  assert.equal(view.turns.at(-1).source,'tap')
  b.send({type:'review',id:'not_a_trip',turn:2,label:'正确'})
  assert.equal((await b.take('error')).code,'invalid_review')
  b.send({type:'leave'})
  await once(b.ws,'close')
})
test('The in-game lab runs, examines, labels, replays and checks a real worker result over the ride socket without voice',async t=>{
  const s=await start(t),c=await client(s)
  const greeting=await c.take('session')
  assert.equal(greeting.active,false)
  c.send({type:'bench'})
  const initial=(await c.take('bench')).data
  const ids=initial.catalog.drivers.slice(0,2).map(x=>x.id)
  const config={title:'本机回归',hypothesis:'上次成功温区应帮助追问',mode:'zone',metric:'pass',version:initial.catalog.production,
    target:0,arms:'AC',ids}
  c.send({type:'bench.start',plan:config})
  const first=await c.take('bench.progress',p=>p.progress?.stage==='prepare')
  const complete=await c.take('bench.progress',p=>p.finished)
  assert.equal(first.id,complete.id)
  c.send({type:'bench',id:first.id})
  const run=(await c.take('bench')).data
  assert.equal(run.current.result.details.length,2)
  c.send({type:'bench.review',id:first.id,sample:ids[0],label:'正确',pin:true})
  const feedback=(await c.take('bench')).data
  assert.equal(feedback.reviews[0].label,'正确')
  assert.equal(feedback.pins[0].origin,first.id)
  c.send({type:'bench.register',id:first.id})
  assert.equal((await c.take('bench.error')).code,'no_prompt_candidate')
  c.send({type:'bench.start',replay:first.id})
  const next=await c.take('bench.progress',p=>p.finished)
  c.send({type:'bench',id:next.id})
  assert.deepEqual((await c.take('bench')).data.current.result.replay.different,[])
  assert.equal(s.sessions.get(greeting.resume).voice.ready,false)
  assert.equal(s.sessions.get(greeting.resume).shift.fare.destination,greeting.fare.destination)
  c.ws.close()
})
