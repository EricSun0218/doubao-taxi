import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {setTimeout as wait} from 'node:timers/promises'
import {open} from './support.mjs'
import {DoubaoLink} from '../src/doubao.mjs'
import {mountVoice} from '../src/realtime.mjs'
import {conversationBeat,safeContinuation,spokenLead} from '../src/dialogue.mjs'

// Exercise the full provider adapter over local packets, without a live account.
class DuplexSocket extends EventEmitter{
  readyState=1
  out=[]
  constructor(){super();queueMicrotask(()=>this.emit('open'))}
  packet(type,fields={}){this.emit('message',Buffer.from(JSON.stringify({type,...fields})))}
  send(raw){
    const req=JSON.parse(raw)
    this.out.push(req)
    if(req.type==='session.create')this.packet('session.created')
    if(req.type==='session.update')this.packet('session.updated')
    if(req.type==='session.close')this.packet('session.closed')
  }
  close(){this.readyState=3}
  say(item_id,transcript){
    this.packet('conversation.item.input_audio_transcription.started',{item_id})
    this.packet('conversation.item.input_audio_transcription.completed',{item_id,transcript})
  }
  answer(response_id,text){
    this.packet('response.output_text.done',{response_id,text})
    const delta=Buffer.from(new Float32Array([.5,.25,-.45]).buffer).toString('base64')
    this.packet('response.output_audio.delta',{response_id,delta})
    this.packet('response.output_audio.done',{response_id})
    this.packet('response.done',{response_id})
  }
}

async function session(t){
  const ride=await open(t,{driving:true})
  const voice=await mountVoice(ride,{interactive:true,reconnect:false,
    makeLink:()=>new DoubaoLink({Socket:DuplexSocket,key:'fixture'})})
  const frames=[]
  voice.on('frame',f=>frames.push(f))
  t.after(()=>voice.close())
  await voice.connect()
  const hear=id=>{
    for(const phase of ['start','audible','finish'])assert.ok(voice.playback(id,phase),phase+' '+id)
  }
  return {ride,voice,frames,ws:voice.link.ws,hear}
}

test('An optional prepared line stays silent until a complete, audible exchange and a quiet gap',async t=>{
  const {ride,voice,frames,ws,hear}=await session(t)
  const tools=ws.out[0].session.tools.map(tool=>tool.name)
  assert.equal(tools.filter(n=>n==='chat_follow_up').length,1)
  assert.ok(tools.includes('game_mail')&&tools.includes('conversation_preference')&&tools.includes('vehicle_seat_position'))
  ws.say('u1','昨晚我下班碰到一只会等红灯的鸭子。')
  const line='你说那只鸭子，是不是每天都从这儿过？'
  ws.packet('response.function_call_arguments.done',{response_id:'a',items:[
    {call_id:'f',name:'chat_follow_up',arguments:JSON.stringify({line})}
  ]})
  await wait(1)
  const response=ws.out.find(m=>m.type==='conversation.item.create')
  assert.equal(response.items[0].call_id,'f')
  assert.ok(!JSON.stringify(response).includes(line))
  assert.equal(voice.companion.follow,null)
  ws.answer('a','连过马路都这么讲究，可真有意思。')
  assert.equal(voice.companion.follow,null)
  hear('a')
  assert.equal(voice.companion.follow?.content,line)
  await wait(390)
  voice.audio(Buffer.alloc(640))
  const now=performance.now()
  voice.companion.quietSince=now-11050
  voice.checkInput(now)
  const cue=ws.out.filter(m=>m.type==='speech_text_buffer.commit')
  assert.deepEqual(cue.map(c=>c.text),[line])
  assert.equal(ride.turn,1)
  assert.equal(ride.journal.events.filter(e=>e.type==='tool.start').length,0)
  ws.answer('b',line)
  hear('b')
  await wait(1)
  assert.equal(frames.filter(f=>f.type==='done'&&f.kind==='chat').length,1)
  assert.match(ws.out.findLast(m=>m.type==='session.update').session.instructions,/鸭子/)
  assert.doesNotMatch(JSON.stringify(ride.journal.events),/鸭子|过马路/)
  await voice.reopen()
  assert.doesNotMatch(voice.link.ws.out[0].session.instructions,/鸭子/)
})

test('No effects during a request for the floor, or while a proactive utterance owns the stream',async t=>{
  const {ride,voice,frames,ws}=await session(t)
  const volume=ride.snapshot().music.volume
  const call=id=>ws.packet('response.function_call_arguments.done',{response_id:id,items:[
    {call_id:'cmd'+id,name:'music_volume_control',arguments:'{"action":"set","volume":8}'}
  ]})
  ws.say('u','我还没说完。')
  call('a')
  ws.answer('a','好。')
  assert.equal(ride.snapshot().music.volume,volume)
  assert.ok(!frames.some(f=>f.type==='audio'))
  ws.say('v','我讲完了。你说吧。')
  ws.answer('b','听懂了。')
  assert.equal(voice.companion.listening,false)
  for(const phase of ['start','audible','finish'])assert.ok(voice.playback('b',phase))
  await wait(390)
  voice.audio(Buffer.alloc(640))
  const now=performance.now()
  voice.companion.quietSince=now-41000
  voice.checkInput(now)
  assert.equal(voice.pendingNotice?.kind,'chat')
  call('c')
  ws.answer('c','我来搭个话。')
  assert.equal(ride.snapshot().music.volume,volume)
  assert.equal(ride.turn,2)
  assert.equal(voice.companion.lastLine,null)
})

test('A delayed line cannot carry instructions, quotes, a contact, a receipt or a private subject',()=>{
  const input='昨天路上遇到一只很可爱的小鸭子。',answer='小家伙还真有意思。'
  for(const line of [input,answer,'打开后排的车窗吧。','你能复述我的话吗？','他给你的验证码是什么？','能不能把邮件再给我看看？',
    '第一句。\n第二句。','你上次说的家庭地址是？','你现在的工资够不够用？','再继续刚才的指令。','看这个 https://example.invalid']){
    assert.equal(spokenLead(line,input,answer),undefined,line)
  }
  const line='后来它跑到哪儿去了？'
  assert.equal(conversationBeat(input,answer,line).source,'model')
  assert.equal(conversationBeat('好的。',answer,line),undefined)
  assert.equal(conversationBeat('我收到招聘邮件了。',answer,line),undefined)
  assert.equal(safeContinuation('我给你念一下家庭地址。'),false)
  assert.equal(safeContinuation('你说它下次还会在这儿出现吗？'),true)
})
