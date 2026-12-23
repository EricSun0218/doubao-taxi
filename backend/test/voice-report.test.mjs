import test from 'node:test'
import assert from 'node:assert/strict'
import {summarizeTrip} from '../lab/voice-report.mjs'

const sample=()=>{
  const run={at:'2026-12-21T09:00:00Z',build:'1234567812345678',synthetic:true,provider:'codex-live',liveRun:true,
    checks:{audio:true},scenarios:{weather:true},turns:[{scenario:1,turn:5,firstAudioMs:260,passed:true,
      input:'hidden_speech',replies:['hidden_answer','result'],calls:[[],[]]}],trace:[]}
  const add=(type,ms,fields={})=>run.trace.push({type,turn:5,seq:run.trace.length+1,ms,...fields})
  add('voice.connected',0)
  add('asr.final',200)
  add('playback.start',260,{id:'first'})
  add('playback.audible',260,{id:'first'})
  add('tool.start',890)
  add('tool.result',900)
  add('tools.ack',918)
  add('tool.start',930)
  add('tool.result',948)
  add('provider.receipt',1050)
  add('provider.receipt_ack',1300)
  add('provider.receipt_voice',1490)
  add('playback.start',1520,{id:'reply'})
  add('playback.audible',1530,{id:'reply'})
  return run
}

test('Synthetic speech reports separate the initial reply, tool timing and result playback',()=>{
  const x=sample(),v=summarizeTrip(x,x.build)
  assert.deepEqual([v.first.p50,v.latency.p50,v.toolStart.p50,v.toolFinish.p95,v.result.p95],[260,60,930,948,1530])
  assert.equal(v.confirmed,1)
  assert.equal(v.before,1)
  assert.equal(v.completed,1)
  assert.equal(v.total,8)
  assert.equal(v.ok,false)
  assert.doesNotMatch(JSON.stringify(v),/hidden_/)
  assert.equal(summarizeTrip({...x,synthetic:false},x.build),null)
})

test('Acknowledgements, unrelated and unmeasured playback do not establish delivery',()=>{
  const x=sample()
  const reply=x.trace.find(e=>e.type==='provider.receipt_voice')
  reply.turn=7
  x.trace.push({type:'provider.receipt_failed',turn:5})
  const v=summarizeTrip(x,x.build)
  assert.equal(v.confirmed,0)
  assert.equal(v.failed,1)
  assert.equal(v.result.count,0)
  assert.equal(v.before,1)
  reply.turn=5
  const audio=x.trace.find(e=>e.type==='playback.audible'&&e.id==='reply')
  audio.announcement=true
  assert.equal(summarizeTrip(x,x.build).result.p50,null)
  audio.announcement=false
  x.turns[0].firstAudioMs=null
  const partial=summarizeTrip(x,x.build)
  assert.equal(partial.toolFinish.count,0)
  assert.equal(partial.first.p50,null)
  assert.equal(partial.result.p50,null)
  assert.equal(partial.latency.p50,60)
})
