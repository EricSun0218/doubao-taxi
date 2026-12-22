import test from 'node:test'
import assert from 'node:assert/strict'
import {DuplexStream,pcm16} from '../duplex.mjs'
import {Playout,SpeechTurns,Alerts,Redial} from '../dialogue.mjs'
import {SeatBatch} from '../zones.mjs'

const asr='conversation.item.input_audio_transcription.'
const floats=(...values)=>{
  const buffer=Buffer.alloc(4*values.length)
  values.forEach((n,i)=>buffer.writeFloatLE(n,i*4))
  return buffer.toString('base64')
}
test('PCM float conversion clips peaks without corrupting neighbouring samples',()=>{
  const bytes=Buffer.from(pcm16(floats(-2,-1,-.5,0,.5,1,2)),'base64')
  assert.equal(bytes.length,14)
  assert.deepEqual(Array.from({length:7},(_,i)=>bytes.readInt16LE(2*i)),[-32768,-32768,-16384,0,16384,32767,32767])
})
test('truncated or non-finite sound cannot become a partial voice packet',()=>{
  assert.throws(()=>pcm16(Buffer.alloc(5).toString('base64')),/incomplete_sample/)
  assert.throws(()=>pcm16(floats(.25,NaN)),/invalid_sample/)
  assert.throws(()=>pcm16(floats(Infinity)),/invalid_sample/)
})
test('unidentified input packets share a generated ID until completion',()=>{
  const d=new DuplexStream()
  const begin=d.normalizeIncoming({type:asr+'started'})
  assert.ok(begin.item_id)
  d.normalizeIncoming({type:asr+'delta',delta:'去'})
  d.normalizeIncoming({type:asr+'delta',delta:'书店'})
  const result=d.normalizeIncoming({type:asr+'completed'})
  assert.equal(begin.item_id,result.item_id)
  assert.equal(result.transcript,'去书店')
  assert.notEqual(d.normalizeIncoming({type:asr+'started'}).item_id,result.item_id)
})
test('a final transcript supersedes partial hypotheses',()=>{
  const d=new DuplexStream()
  const accept=(phase,data={})=>d.normalizeIncoming({type:asr+phase,item_id:'x',...data})
  accept('started')
  assert.equal(accept('delta',{delta:'低'}).stash,'低')
  assert.equal(accept('delta',{stash:'调低两度'}).stash,'调低两度')
  assert.equal(accept('completed',{transcript:'调高两度'}).transcript,'调高两度')
  assert.equal(accept('completed',{transcript:'重复'}),null)
})
test('recognition failure cannot promote an unconfirmed fragment into a command',()=>{
  const d=new DuplexStream()
  d.normalizeIncoming({type:asr+'started',item_id:'x'})
  d.normalizeIncoming({type:asr+'delta',delta:'打开前备箱'})
  assert.equal(d.normalizeIncoming({type:asr+'failed',text:'打开前备箱'}).transcript,'')
  assert.equal(d.normalizeIncoming({type:asr+'completed',item_id:'x'}),null)
})
test('late ASR fragments cannot join the next input',()=>{
  const d=new DuplexStream()
  d.normalizeIncoming({type:asr+'started',item_id:'a'})
  d.normalizeIncoming({type:asr+'started',item_id:'b'})
  d.normalizeIncoming({type:asr+'delta',item_id:'b',delta:'别开'})
  d.normalizeIncoming({type:asr+'delta',item_id:'a',delta:'打开天窗'})
  assert.equal(d.normalizeIncoming({type:asr+'completed',item_id:'a'}),null)
  assert.equal(d.normalizeIncoming({type:asr+'completed',item_id:'b'}).transcript,'别开')
})
test('provider batches share one response and retain each tool call ID',()=>{
  const d=new DuplexStream()
  const items=[{call_id:'c1',name:'weather',arguments:'{}'},{call_id:'c2',name:'vehicle_state_query'}]
  const events=d.normalizeIncoming({type:'response.function_call_arguments.done',items})
  const id=events[0].response.id
  assert.equal(events[0].type,'response.created')
  assert.deepEqual(events.slice(1).map(e=>[e.response_id,e.call_id,e.name,e.arguments]),
    [[id,'c1','weather','{}'],[id,'c2','vehicle_state_query','{}']])
  const [reply]=d.normalizeIncoming({type:'response.output_text.delta',delta:'晴'})
  assert.equal(reply.type,'response.text.delta')
  assert.equal(reply.response_id,id)
  const [done]=d.normalizeIncoming({type:'response.done',usage:{total_tokens:11}})
  assert.equal(done.response.usage.total_tokens,11)
  assert.equal(done.response_id,id)
})
test('a cancelled reply releases the current response ID',()=>{
  const d=new DuplexStream()
  const [first]=d.normalizeIncoming({type:'response.output_text.delta',response_id:'first',delta:'好'})
  const [end]=d.normalizeIncoming({type:'response.canceled'})
  assert.equal(end.response.status,'cancelled')
  assert.equal(end.response_id,first.response.id)
  const [next,frame]=d.normalizeIncoming({type:'response.output_audio.delta',delta:floats(.5)})
  assert.notEqual(next.response.id,first.response.id)
  assert.equal(Buffer.from(frame.delta,'base64').readInt16LE(),16384)
})
test('barge-in and explicit interruption both invalidate tool ownership',()=>{
  const turns=new SpeechTurns()
  turns.start('a')
  const initial=turns.current()
  turns.endSpeech()
  assert.equal(turns.isStale(initial),false)
  turns.start('b')
  assert.ok(turns.isStale(initial))
  assert.ok(turns.isInputInvalid('a'))
  const second=turns.current()
  turns.advanceBoundary()
  assert.ok(turns.isStale(second))
  assert.equal(turns.userSpeaking,false)
})
test('speaker drains even when provider finishes before the local device',()=>{
  const p=new Playout()
  p.beginTurn('request')
  p.endSpeech()
  p.responseDone({turnId:'old'})
  assert.equal(p.isBlocked(),true)
  p.playing.add('answer')
  p.responseDone({turnId:'request'})
  assert.equal(p.isBlocked(),true)
  p.playing.delete('answer')
  assert.equal(p.isBlocked(),false)
})
test('pending alerts honor readiness, backpressure, expiration and deduplication',()=>{
  const alerts=new Alerts()
  let now=0
  alerts.now=()=>now
  alerts.enqueue({event_id:'old',message:'已过期'})
  now=30000
  alerts.enqueue({event_id:'recent',message:'结果一'})
  alerts.enqueue({event_id:'recent',message:'更正'})
  const messages=[]
  alerts.flush(()=>{throw Error('blocked')},()=>false)
  alerts.flush(()=>false,()=>true)
  alerts.flush(e=>messages.push(e.message),()=>true)
  alerts.flush(e=>messages.push(e.message),()=>true)
  assert.deepEqual(messages,['更正'])
})
test('reconnection uses bounded backoff and resets on a healthy connection',()=>{
  const retry=new Redial()
  assert.deepEqual(Array.from({length:6},()=>retry.next()),[500,1000,2000,4000,8000,8000])
  retry.reset()
  assert.equal(retry.next(),500)
})
function seats(t){
  const sent=[],events=[],recording=[]
  const group=new SeatBatch({mergeMs:500,timeoutMs:2000,collect:s=>recording.push(s),
    publish:r=>events.push(r),submit:rows=>sent.push(...rows)})
  t.after(()=>group.close())
  return {group,sent,events,recording}
}
test('out-of-order seat completions preserve the start order and final wording',t=>{
  const {group,sent,recording}=seats(t)
  group.start('passenger','1')
  group.partial('passenger','1','去')
  group.start('rearRight','2')
  group.final('rearRight','2','关窗')
  group.final('passenger','1','去车站')
  group.flush()
  assert.deepEqual(recording,[true,false])
  assert.deepEqual(sent,[{text:'【副驾】去车站\n【右后】关窗',status:'submitted'}])
})
test('an incomplete seat batch never submits its successful subset',t=>{
  const {group,sent,events}=seats(t)
  group.start('driver','a')
  group.start('rearLeft','b')
  group.final('driver','a','开窗')
  group.discard()
  group.final('rearLeft','b','关窗')
  assert.equal(events[0].status,'failed')
  assert.deepEqual(sent,[])
})
