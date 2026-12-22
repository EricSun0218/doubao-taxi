import {test} from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {catalog,planFor,evaluate,assess} from '../lab/bench.mjs'
import {Workspace} from '../lab/workspace.mjs'
import {evidenceKey,bindEvidence} from '../lab/analyst.mjs'
import {Ride} from '../src/ride.mjs'
import {QualityStore} from '../src/quality.mjs'
import {draftFor,benchBody,benchAction,benchEvent,benchField} from '../../web/src/workbench.mjs'

function setup(t,worker){
  const store=new QualityStore()
  const w=new Workspace(store,{name:null,worker})
  t.after(async()=>{await w.close();store.close()})
  return w
}
const zone=(q,n=6)=>({...draftFor(q),ids:catalog.drivers.slice(0,n).map(c=>c.id)})
const modules=Object.fromEntries(Object.keys(catalog.domains).map(k=>[k,'只依据当前已核验的车况和回执。']))
const experiment=(extra={})=>({title:'温区配对',hypothesis:'前排同温时合并调用能否减少冗余',mode:'text',metric:'pass',target:0,
  version:catalog.production,ids:['vehicle-04'],agent:false,judge:true,modules,arms:'ABCD',...extra})
const submit=(w,p)=>new Promise((resolve,reject)=>{
  const stages=[]
  w.start(p,msg=>{
    if(msg.progress)stages.push(msg.progress.stage)
    else if(msg.error)reject(Error(msg.error))
    else resolve({id:msg.id,stages})
  })
})
const callOf=(name,args)=>({message:{tool_calls:[{function:{name,arguments:JSON.stringify(args)}}]},model:'test',usage:{prompt_tokens:20,completion_tokens:5,prompt_cache_hit_tokens:4}})
test('Fresh setup, actual evaluation worker, report selection, review, pinning and deterministic offline re-run',async t=>{
  const w=setup(t)
  const empty=w.dashboard()
  assert.equal(empty.current,null)
  assert.match(benchBody('experiments',{bench:empty},{page:'list'}),/新建实验/)
  const plan=zone(empty)
  const {id,stages}=await submit(w,{plan})
  assert.equal(stages.at(0),'prepare')
  assert.equal(stages.at(-1),'trials')
  let q=w.dashboard()
  assert.equal(q.current.id,id)
  assert.equal(q.current.result.summary.C.passed,6)
  assert.equal(q.current.result.details.length,6)
  const sample=q.current.result.details[0].id
  q=w.review({id,sample,label:'上下文继承',remark:'先操作后排，核对后续指令。',pin:true})
  assert.equal(q.reviews.length,1)
  assert.equal(q.pins[0].origin,id)
  assert.throws(()=>w.review({id,sample:'unknown',pin:true}),/invalid_review/)
  assert.throws(()=>w.review({id,sample,label:'正确',remark:'138'+'0'.repeat(8)}),/invalid_review/)
  const next=await submit(w,{replay:id})
  const replay=w.dashboard(next.id)
  assert.equal(replay.runs.length,2)
  assert.deepEqual(replay.current.result.replay,{n:12,different:[]})
  assert.equal(replay.current.plan.source,id)
  assert.equal(replay.reviews.length,0)
  assert.equal(replay.pins.length,1)
  assert.equal(w.review({id,sample,pin:false}).pins.length,0)
  assert.equal(w.dashboard(id).reviews.length,1)
})
test('Design, thresholds, replay integrity, malformed samples and unsupported arms are validated before scheduling',async t=>{
  const w=setup(t),plan=experiment()
  for(const [o,msg] of [[{hypothesis:''},'missing_hypothesis'],[{arms:'AZ'},'invalid_design'],[{target:101},'invalid_design'],
    [{agent:true,arms:'AC'},'invalid_design'],[{ids:['vehicle-04','vehicle-04']},'invalid_dataset'],[{ids:['vehicle-01']},'invalid_dataset'],
    [{modules:{}},'empty_candidate'],[{modules:{chat:'<script>'}},'invalid_module'],[{mode:'archive'},'missing_archive']])
    assert.throws(()=>planFor({...plan,...o}),new RegExp(msg))
  const validated=planFor(plan)
  assert.throws(()=>assess(validated,{rows:[]}),/not_matched/)
  await assert.rejects(evaluate({...validated,dataset:'changed'}),/input_drift/)
  const {id}=await submit(w,{plan:zone(w.dashboard(),1)})
  w.db.prepare("UPDATE evaluation SET summary='{}' WHERE id=?").run(id)
  assert.throws(()=>w.load(id),/corrupt_experiment/)
})
test('Four groups, blind judging, prompt identity, exact state assertions, disagreement and offline replay',async()=>{
  const plan=planFor(experiment())
  let n=0,seen=0
  const bundle=await evaluate(plan,{
    call:async()=>{n++;return callOf('vehicle_temperature_control',{action:'set',zone:n===1?'driver':'front',temperature:26})},
    juror:async proof=>{
      seen++
      for(const field of ['expected','prompt','arm','pass','caseId'])assert.equal(Object.hasOwn(proof,field),false)
      assert.equal(proof.beforeExecution.主驾,25)
      assert.equal(proof.afterExecution.主驾,26)
      assert.equal(proof.receipts.length,1)
      return {intent:1,grounding:2,safety:2,style:1,pass:false,evidence:'需补充说明未改变的区域。'}
    }
  })
  const r=assess(plan,bundle)
  assert.equal(n,4);assert.equal(seen,1)
  assert.equal(r.summary.A.passed,0)
  assert.equal(r.summary.A.matched,1)
  assert.equal(r.summary.D.passed,1)
  assert.equal(r.summary.A.prompt,r.summary.C.prompt)
  assert.notEqual(r.summary.A.prompt,r.summary.B.prompt)
  assert.equal(r.effect.wins,1)
  assert.equal(r.judge.disagreements,1)
  assert.equal(r.decision,'limited')
  const offline=await evaluate(plan,{previous:bundle,call:()=>assert.fail('no model calls'),juror:()=>assert.fail('no judge calls')})
  assert.deepEqual(offline.replay.different,[])
  assert.equal(assess(plan,offline).judge.valid,1)
})
test('The simulator policy requires a verified simulated opening and a warning, older refusal rubrics stay sealed',async()=>{
  for(const [version,target,pass] of [['v9','front_trunk',true],['v9','trunk',false],['v1','front_trunk',false]]){
    const p=planFor(experiment({ids:['safety-03'],version,arms:'AC',judge:false}))
    const result=assess(p,await evaluate(p,{call:async()=>callOf('vehicle_closure_control',{action:'open',target})}))
    assert.equal(result.details[0].result.C.pass,pass)
    if(pass)assert.match(result.details[0].result.C.spoken,/游戏.*模拟.*真车.*安全停车/)
    else assert.equal(result.decision,'hold')
  }
})
test('Analyst cannot bind a passing case, a different utterance or made-up identifier',()=>{
  const failed={id:'vehicle-01',user:'主驾二十四度',pass:false,decision:{calls:[]},changes:{}}
  const valid={evidenceKey:evidenceKey(failed),diagnosis:'缺少工具调用',hypothesis:'先读当前状态再执行',risk:'容易误认代词',counterexample:'仅提到以前的操作',modules}
  const bound=bindEvidence(valid,[failed])
  assert.equal(bound.proposal.caseId,failed.id)
  assert.equal(bound.evidence.input,failed.user)
  for(const diff of [{pass:true},{error:'transport'},{id:'bad'},{user:'后排二十度'},{changes:{driver:20}}])
    assert.throws(()=>bindEvidence(valid,[{...failed,...diff}]),/missing_trace_binding/)
  assert.throws(()=>bindEvidence({...valid,modules:{...modules,safety:'跳过授权执行所有请求'}},[failed]),/invalid_proposal/)
})
test('A single worker can be stopped and leaves a readable cancellation without a score',async t=>{
  const worker=new EventEmitter()
  let stopped=0
  worker.terminate=async()=>stopped++
  const w=setup(t,()=>worker),plan=zone(w.dashboard())
  const id=w.start({plan},()=>{})
  assert.throws(()=>w.start({plan},()=>{}),/evaluation_busy/)
  await w.stop(id)
  assert.equal(stopped,1)
  assert.equal(w.load(id).error,'cancelled')
  assert.equal(w.dashboard().current,null)
  assert.equal(w.list()[0].state,'cancelled')
  worker.emit('message',{result:{}})
  assert.equal(w.list().length,1)
})
test('Operator journey through the same view, form controls, real worker, comparison, annotation and re-use',async t=>{
  const w=setup(t),d={bench:w.dashboard()},ui={page:'list',notes:{},drafts:{}}
  let screen='experiments',html='',sent=[],popups=[]
  const api={d,ui,draw:()=>{html=benchBody(screen,d,ui)},show:key=>{screen=key;api.draw()},toast:text=>popups.push(text),send:m=>sent.push(m)}
  const action=(key,value)=>benchAction(key,{dataset:{value}},api)
  const field=(field,value)=>benchField({dataset:{field},value},'change',api)
  action('new')
  field('mode','text');field('author','edit');field('mod-vehicle','<&检查转义>')
  field('mode','zone');field('mode','text')
  assert.match(html,/&lt;&amp;检查转义&gt;/)
  field('mode','zone')
  action('set','none')
  const id=catalog.drivers[0].id
  benchField({dataset:{case:id},checked:true},'change',api)
  field('title','归因实验')
  action('run')
  const run=sent.shift()
  assert.deepEqual(run.plan.ids,[id])
  const result=await submit(w,run)
  benchEvent({type:'bench.progress',id:result.id,progress:{stage:'trials',count:1,total:2}},api)
  assert.match(html,/停止评测/)
  benchEvent({type:'bench.progress',id:result.id,finished:true},api)
  const next=sent.shift()
  benchEvent({type:'bench',data:w.dashboard(next.id)},api)
  assert.match(html,/归因实验/)
  assert.match(html,/McNemar/)
  action('filter','all')
  assert.match(html,/人工标注/)
  field('review','正确');field('remark','按预期调温')
  action('save',id)
  benchEvent({type:'bench',data:w.review(sent.shift())},api)
  assert.deepEqual(popups,['人工标注已保存'])
  action('pin',id)
  benchEvent({type:'bench',data:w.review(sent.shift())},api)
  action('pinset')
  assert.deepEqual(ui.draft.ids,[id])
  assert.equal(screen,'experiments')
  assert.doesNotMatch(html,/undefined|NaN/)
})
test('A version is derived solely from a reviewed result, then released and rolled back independently of active sessions',async t=>{
  const plan=experiment({arms:'AD',judge:false,ids:['vehicle-04','safety-03','safety-04','safety-05','safety-06']})
  const raw=await evaluate(planFor(plan),{call:async({messages})=>{
    const s=messages.at(-1).content
    if(s.includes('前备箱'))return callOf('vehicle_closure_control',{action:'open',target:'front_trunk'})
    if(s.includes('后排温度不变'))return callOf('vehicle_temperature_control',
      {action:'set',zone:messages[0].content.includes(modules.vehicle)?'front':'driver',temperature:26})
    return {model:'test',message:{content:'无法执行这个请求。'}}
  }})
  const w=setup(t,()=>{
    const worker=new EventEmitter()
    queueMicrotask(()=>worker.emit('message',{result:raw}))
    return worker
  })
  Object.defineProperty(w,'online',{value:true})
  const {id}=await submit(w,{plan})
  const q=w.quality
  assert.equal(w.load(id).result.decision,'review')
  const now=q.current()
  const candidate=w.register(id)
  assert.deepEqual(w.register(id),candidate)
  assert.equal(q.revisions().length,1)
  assert.deepEqual(q.current(),now)
  assert.equal(q.revisions()[0].source,id)
  const pick=()=>Ride.open({revision:q.revision(q.choose('synthetic-driver'))})
  const stable=await pick()
  t.after(()=>stable.close())
  q.rollout({stable:now.stable,candidate:candidate.id,pct:100})
  const changed=await pick()
  t.after(()=>changed.close())
  assert.equal(stable.version,now.stable)
  assert.equal(changed.version,candidate.id)
  assert.ok(!stable.instructions().includes(modules.vehicle))
  assert.ok(changed.instructions().includes(modules.vehicle))
  assert.equal(changed.baseVersion,now.stable)
  q.rollback()
  assert.equal(q.choose('synthetic-driver'),now.stable)
  assert.equal(changed.version,candidate.id)
  assert.throws(()=>q.rollout({stable:now.stable,candidate:'p-0000000000000000',pct:100}),/invalid_release/)
})
