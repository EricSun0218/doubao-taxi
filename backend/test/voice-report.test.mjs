import test from 'node:test'
import assert from 'node:assert/strict'
import {summarizeTrip} from '../lab/voice-report.mjs'

const sample=()=>{
  const run={time:'2026-12-21T09:00:00Z',build:'1234567812345678',synthetic:true,checks:[{ok:true}],
    turns:[{inputEnd:1000,input:'hidden_speech',replies:['hidden_answer','result'],calls:[[],[]]}],
    trace:[],receipts:[]}
  const add=(type,ms,fields={})=>run.trace.push({type,turn:5,seq:run.trace.length+1,ms,clientMs:ms+1000,...fields})
  add('voice.connected',0,{provider:'codex-live'})
  add('asr.final',200)
  add('playback.start',260,{id:'first'})
  add('tool.start',890)
  add('tool.result',900)
  add('tools.ack',918)
  add('tool.start',930)
  add('fare.satisfied',942,{index:1})
  add('tool.result',948)
  add('provider.receipt',1050)
  add('provider.receipt_ack',1300)
  add('provider.receipt_voice',1490)
  add('playback.start',1530,{id:'reply'})
  for(const [id,firstMs,pending] of [['first',1260,true],['reply',2530,false]])
    run.receipts.push({id,turn:5,firstMs,pending,peak:3000,bytes:4200})
  return run
}

test('Synthetic journey reports separate early speech, tool timeline, fulfillment and delivered speech',()=>{
  const x=sample(),v=summarizeTrip(x,x.build)
  assert.deepEqual([v.first.p50,v.latency.p50,v.toolStart.p50,v.toolFinish.p95,v.satisfied.p50,v.result.p95],
    [260,60,930,948,942,1530])
  assert.equal(v.confirmed,1)
  assert.equal(v.before,1)
  assert.doesNotMatch(JSON.stringify(v),/hidden_/)
  assert.equal(summarizeTrip({...x,synthetic:false},x.build),null)
})
test('Unanswered, failed, out-of-turn and unmeasured audio cannot pass as a result',()=>{
  const x=sample()
  x.trace.find(e=>e.type==='provider.receipt_voice').turn=7
  x.trace.push({type:'provider.receipt_failed',turn:5})
  const v=summarizeTrip(x,x.build)
  assert.equal(v.confirmed,0)
  assert.equal(v.failed,1)
  assert.equal(v.result.count,0)
  assert.equal(v.before,1)
  x.receipts[1].announcement=true
  assert.equal(summarizeTrip(x,x.build).result.p50,null)
  x.receipts[1].kind='咖啡店'
  x.trace.push({type:'notice.sent',kind:'咖啡店',seq:x.trace.find(e=>e.id==='reply').seq-1})
  assert.equal(summarizeTrip(x,x.build).result.p50,1530)
  x.turns[0].inputEnd=null
  const old=summarizeTrip(x,x.build)
  assert.equal(old.toolFinish.count,0)
  assert.equal(old.first.p50,null)
  assert.equal(old.result.p50,null)
  assert.equal(old.latency.p50,60)
})
