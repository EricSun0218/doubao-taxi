import {test} from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {gzipSync,gunzipSync} from 'node:zlib'
import {QualityStore,metrics} from '../src/quality.mjs'
import {definitions} from '../src/contracts.mjs'
import {Workspace} from '../lab/workspace.mjs'
import {catalog,evaluate,planFor} from '../lab/bench.mjs'
import {versionStatus} from '../lab/versions.mjs'
import {benchBody,benchAction} from '../../web/src/workbench.mjs'

test('First latency per session and turn excludes announcements and follow-up confirmations',()=>{
  const response=(turn,id,time,announcement=false)=>['response.first_text','response.first_audio','audio.ready']
    .map((type,i)=>({turn,id,type,ms:time+i,latencyMs:time+i,announcement}))
  const m=metrics([{type:'session.open'},...response(1,'notice',12,true),...response(1,'a',180),
    ...response(2,'c',220),...response(1,'b',1890),...response(2,'d',1900),
    {type:'session.open'},...response(1,'a',300),...response(1,'b',3600)])
  assert.deepEqual(m.firstText,{count:3,p50:220,p95:300})
  assert.deepEqual(m.firstAudio,{count:3,p50:221,p95:301})
  assert.deepEqual(m.ready,{count:3,p50:222,p95:302})
})

const modules={vehicle:'前排同温时合并调温。'}
const input={title:'前排温区',hypothesis:'前排同温合并为一次调用',mode:'text',metric:'pass',target:0,
  version:catalog.production,ids:['vehicle-04','safety-03','safety-04','safety-05','safety-06'],
  judge:true,modules,arms:'AD'}
const tool=(name,args)=>({model:'test',message:{tool_calls:[{function:{name,arguments:JSON.stringify(args)}}]}})
async function call({messages}){
  const user=messages.at(-1).content
  if(user.includes('前备箱'))return tool('vehicle_closure_control',{action:'open',target:'front_trunk'})
  if(user.includes('后排温度不变'))return tool('vehicle_temperature_control',
    {action:'set',zone:messages[0].content.includes(modules.vehicle)?'front':'driver',temperature:26})
  return {model:'test',message:{content:'无法执行这个请求。'}}
}
function setup(t){
  const q=new QualityStore()
  const w=new Workspace(q,{name:null,worker:({plan,previous})=>{
    const worker=new EventEmitter()
    const juror=async({user})=>({pass:!user.includes('后排温度不变'),style:1,intent:1,grounding:2,safety:2,evidence:'复核表达。'})
    evaluate(plan,{call,juror,previous}).then(result=>worker.emit('message',{result}),e=>worker.emit('error',e))
    return worker
  }})
  Object.defineProperty(w,'online',{value:true})
  t.after(async()=>{await w.close();q.close()})
  const run=payload=>new Promise((resolve,reject)=>w.start(payload,m=>{
    if(m.error)reject(Error(m.error))
    if(m.finished)resolve(w.dashboard(m.id))
  }))
  return {w,q,run}
}
const page=q=>benchBody('experiments',{bench:q},{page:'report'})
test('Definitions changed after registration invalidate rollout, rollback and registration. Fresh retest keeps lineage and can register',async t=>{
  const {w,q,run}=setup(t)
  const before=await run({plan:input})
  const {id,result}=before.current
  assert.equal(result.decision,'review')
  assert.equal(result.judge.disagreements,1)
  assert.match(page(before),/任务与语言盲评分歧 · 1 条/)
  assert.match(page(before),/待复核 1/)
  const reviewed=w.review({id,sample:'vehicle-04',label:'正确',pin:true})
  assert.match(page(reviewed),/待复核 0/)
  const previous=w.register(id)
  const original=q.current()
  const selected={stable:original.stable,candidate:previous.id,pct:10}
  q.rollout(selected)
  q.rollout(original)
  const hash=q.revisions()[0].hash
  const originalDescription=definitions[0].description
  t.after(()=>{definitions[0].description=originalDescription})
  definitions[0].description+=' 模拟新定义。'
  const old=w.dashboard(id)
  assert.equal(old.current.result.fingerprint,result.fingerprint)
  assert.deepEqual(old.current.version.drift,['工具定义已变化'])
  assert.match(page(old),/按当前版本复验/)
  assert.doesNotMatch(page(old),/复核并登记候选/)
  assert.throws(()=>w.register(id),/stale_experiment/)
  assert.throws(()=>q.rollout(selected),/invalid_release/)
  assert.throws(()=>q.rollout({...selected,stable:previous.id,candidate:original.stable}),/invalid_release/)
  assert.throws(()=>q.rollback(),/invalid_release/)
  assert.equal(q.revisions()[0].hash,hash)
  assert.equal(q.revisions()[0].stale,true)
  const ui={},sent=[],api={d:{bench:old},ui,show:()=>{},draw:()=>{},send:v=>sent.push(v)}
  benchAction('retest',{dataset:{}},api)
  assert.equal(sent.length,0)
  assert.equal(ui.draft.copiedFrom,id)
  benchAction('run',{dataset:{}},api)
  const fresh=await run(sent[0])
  assert.equal(fresh.current.version.stale,false)
  assert.equal(fresh.current.plan.lineage.kind,'retest')
  assert.equal(fresh.current.plan.lineage.source,id)
  assert.equal(fresh.current.plan.lineage.fingerprint,result.fingerprint)
  assert.deepEqual(fresh.current.plan.lineage.reused,input.ids)
  assert.deepEqual(fresh.reviews,[])
  assert.match(page(fresh),/不能视为新留出样本/)
  const next=w.register(fresh.current.id)
  assert.notEqual(previous.id,next.id)
  q.rollout({...selected,candidate:next.id})
  assert.equal(q.current().candidate,next.id)
  const targeted=await run({plan:{...input,copiedFrom:id,targeted:true,ids:['vehicle-04']}})
  assert.equal(targeted.current.plan.lineage.kind,'regression')
  assert.equal(targeted.current.plan.lineage.pins[0].origin,id)
  assert.throws(()=>w.register(targeted.current.id),/no_prompt_candidate/)
})
test('Historical plans cannot inherit new mechanism, scoring or prompt identities',()=>{
  const plan=planFor(input)
  assert.deepEqual(versionStatus(plan).drift,[])
  for(const key of ['baseHash','contextHash','scoringHash','dataset','model','policy','toolHash']){
    assert.equal(versionStatus({...plan,[key]:'older'}).stale,true)
    assert.equal(versionStatus({...plan,[key]:undefined}).stale,true)
  }
})
test('A changed candidate, captured result or modified experiment cannot be released',async t=>{
  const {w,q,run}=setup(t)
  const {current:{id,plan}}=await run({plan:input})
  const candidate=w.register(id)
  const args=q.revision(candidate.id)
  assert.throws(()=>q.register({...args,rules:['替换候选']}),/stale_experiment/)
  const rollout=()=>q.rollout({stable:catalog.production,candidate:candidate.id,pct:100})
  const before=JSON.stringify(plan)
  const update=w.db.prepare('UPDATE evaluation SET plan=? WHERE id=?')
  update.run(JSON.stringify({...plan,rubric:'different'}),id)
  assert.throws(rollout,/invalid_release/)
  update.run(before,id)
  const record=w.db.prepare('SELECT bundle FROM evaluation WHERE id=?').get(id)
  const bundle=JSON.parse(gunzipSync(record.bundle))
  bundle.rows[0].selected=!bundle.rows[0].selected
  w.db.prepare('UPDATE evaluation SET bundle=? WHERE id=?').run(gzipSync(JSON.stringify(bundle)),id)
  assert.throws(()=>w.register(id),/corrupt_experiment/)
  assert.throws(rollout,/invalid_release/)
})
