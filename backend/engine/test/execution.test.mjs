import test from 'node:test'
import assert from 'node:assert/strict'
import {WorkQueue} from '../queue.mjs'
import {scoreTrace} from '../../bench/score.mjs'

test('retries share a single job and queued updates precede worker start',async()=>{
  const received=[]
  const queue=new WorkQueue({async submit(task){received.push(task.objective);return {content:'ok'}}})
  const submit=()=>queue.submit({objective:'查店',submissionKey:'order-1'},{turnId:1})
  const job=submit()
  assert.equal(submit().id,job.id)
  queue.update({taskId:job.id,instruction:'查药店'})
  assert.equal(await queue.wait(job.id),'completed')
  assert.deepEqual(received,['查药店'])
  assert.equal(queue.get(job.id).result,'ok')
})
test('cancelling a queued job skips its worker and releases the next slot',async()=>{
  const first=Promise.withResolvers()
  const started=[]
  const queue=new WorkQueue({async submit({objective}){
    started.push(objective)
    if(objective==='a')await first.promise
    return {content:objective}
  }},1)
  const [a,b,c]=['a','b','c'].map((objective,i)=>queue.submit({objective},{turnId:i}))
  await queue.cancel(b.id)
  assert.deepEqual(started,['a'])
  first.resolve()
  assert.deepEqual(await Promise.all([a,b,c].map(t=>queue.wait(t.id))),['completed','cancelled','completed'])
  assert.deepEqual(started,['a','c'])
  assert.deepEqual(queue.list(null,{active:true}),[])
})
test('a cancelled in-flight task never publishes a late successful result',async()=>{
  const pending=Promise.withResolvers()
  const started=Promise.withResolvers()
  const queue=new WorkQueue({submit(job,{signal}){started.resolve(signal);return pending.promise},cancel(){}})
  const states=[]
  const unsubscribe=queue.subscribe(e=>states.push(e.type))
  const job=queue.submit({objective:'查营业时间'},{turnId:1})
  const signal=await started.promise
  assert.equal(await queue.cancel(job.id),true)
  assert.equal(signal.aborted,true)
  pending.resolve({content:'无效结果'})
  await pending.promise
  assert.equal(job.result,undefined)
  assert.deepEqual(states,['task.queued','task.running','task.cancelled'])
  assert.equal(await queue.cancel(job.id),false)
  unsubscribe()
})
test('a failed job can be revised without reusing the failed completion',async()=>{
  const queue=new WorkQueue({async submit({objective}){
    if(objective==='first')throw Error('offline')
    return {content:objective}
  }})
  const job=queue.submit({objective:'first'},{turnId:1})
  assert.equal(await queue.wait(job.id),'failed')
  queue.update({taskId:job.id,instruction:'second'})
  assert.equal(await queue.wait(job.id),'completed')
  assert.equal(job.result,'second')
  assert.equal(job.error,null)
})
const first={turn_index:1,name:'weather',arguments:{city:'上海'},path:'frontend'}
const second={...first,arguments:{city:'杭州'}}
const example={turns:[{expect_no_tool:true},{}],expected_calls:[first,second],
  state_checkpoints:[{turn_index:0,expected_state:{'stops[0]':'码头'}}],
  expected_final_state:{'weather.city':'杭州市'}}
const sample=()=>structuredClone({calls:[first,second],state_snapshots:[{turn_index:0,state:{stops:['码头']}}],
  final_state:{weather:{city:'杭州市'}}})
test('same-tool batches align by arguments and accept serialized arguments',()=>{
  const trace=sample()
  trace.calls.reverse()
  trace.calls[0].arguments=JSON.stringify(trace.calls[0].arguments)
  assert.equal(scoreTrace(example,trace).passed,true)
})
for(const [problem,change] of [
  ['missing call',t=>t.calls.pop()],
  ['extra call',t=>t.calls.push(first)],
  ['path mismatch',t=>t.calls[1].path='background'],
  ['wrong parameter type',t=>t.calls[0].arguments.city=['上海']],
  ['invalid JSON',t=>t.calls[0].arguments='{'],
  ['silent turn',t=>t.calls[1].turn_index=0],
  ['missing checkpoint',t=>t.state_snapshots=[]],
  ['wrong checkpoint',t=>t.state_snapshots[0].state.stops=['车库']],
  ['wrong final state',t=>t.final_state.weather.city='上海市']
]){
  test('scoring rejects '+problem,()=>{
    const trace=sample()
    change(trace)
    assert.equal(scoreTrace(example,trace).passed,false)
  })
}
