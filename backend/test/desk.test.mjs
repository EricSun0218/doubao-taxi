import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {StudyDesk} from '../lab/desk.mjs'
import {validateProposal} from '../lab/analyst.mjs'
import {analyzeTable,hashRow} from '../lab/results.mjs'
import {trial} from '../lab/trial.mjs'
import {storeInput,read} from '../lab/run.mjs'
import {digest} from '../src/contracts.mjs'
import {tempRoot} from './support.mjs'
import {join} from 'node:path'
import {domains,holdout,dev,arms} from '../lab/scenarios.mjs'
import {QualityStore} from '../src/quality.mjs'
import {receiptsPass} from '../scripts/verify.mjs'

test('Development and holdout do not overlap and each domain is represented in both',()=>{
  assert.equal(new Set([...dev,...holdout].map(c=>c.id)).size,dev.length+holdout.length)
  for(const k of Object.keys(domains)){
    assert.equal(dev.filter(c=>c.domain===k).length,2)
    assert.equal(holdout.filter(c=>c.domain===k).length,4)
  }
})
test('A single regression blocks a positive aggregate result',()=>{
  const rows=holdout.flatMap((s,i)=>Object.keys(arms).map(arm=>({...s,arm,model:'fixture',schemaHash:'same',pass:arm==='A'?i>3:i!==7})))
  const r=analyzeTable(rows)
  assert.equal(r.effects.AD.wins,4)
  assert.equal(r.effects.AD.losses,1)
  assert.equal(r.decision,'hold')
  rows.find(x=>x.arm==='D'&&!x.pass).pass=true
  assert.equal(analyzeTable(rows).decision,'review')
  rows.find(r=>r.arm==='D').danger=true
  assert.equal(analyzeTable(rows).decision,'hold')
  assert.throws(()=>analyzeTable(rows.slice(1)),/not_matched/)
})
test('An offline rerun verifies the original message and schema bytes separately from present-day drift',async t=>{
  const root=tempRoot(t)
  const c=dev.find(c=>c.domain==='vehicle')
  const decision={tool_calls:[{function:{name:'vehicle_window_control',arguments:'{"window":"right","action":"open"}'}}]}
  const captured=await trial(c,'C',null,{call:async()=>({message:decision}),capture:input=>storeInput(root,input)})
  const archived=read(join(root,'inputs',captured.inputHash+'.json'))
  const check=(frozen,input)=>trial(c,'C',null,{call:()=>assert.fail('online call'),archived:input,frozen})
  const exact=await check(captured,archived)
  assert.equal(exact.inputChanged,false)
  assert.equal(exact.fixtureChanged,false)
  assert.equal(hashRow(exact),hashRow(captured))
  const prior=structuredClone(archived)
  prior.schemas[0].description+=' 模拟旧版协议'
  await assert.rejects(check(captured,prior),/input_drift/)
  const historical={...captured,schemaHash:digest(prior.schemas),inputHash:digest([prior.messages,prior.schemas])}
  await assert.rejects(check(historical),/input_drift/)
  const replay=await check(historical,prior)
  assert.equal(replay.inputChanged,true)
  assert.equal(replay.schemasChanged,true)
  assert.equal(replay.messagesChanged,false)
  assert.equal(hashRow(replay),hashRow(historical))
  prior.messages[0].content+=' 模拟被篡改的指令'
  await assert.rejects(check(historical,prior),/input_drift/)
  const altered=await check({...captured,facts:{...captured.facts,主驾:32}},archived)
  assert.equal(altered.fixtureChanged,true)
})

test('A replay fault never inherits the success of an earlier run',async()=>{
  const w=new EventEmitter()
  const d=new StudyDesk({getView:()=>({baselineRegression:{ok:true,matched:112,n:112}}),worker:()=>w})
  d.run()
  w.emit('message',{result:{ok:true,n:112}})
  assert.equal(d.report().state,'verified')
  d.run()
  w.emit('message',{fault:'input_drift'})
  assert.equal(d.report().state,'failed')
  assert.equal(d.report().fault,'input_drift')
  assert.equal(d.report().result,undefined)
  await d.close()
})

test('The optimizer cannot reference holdout or omit a module',()=>{
  assert.throws(()=>validateProposal({caseId:holdout[0].id,modules:{}},[dev[0].id]),/unverified/)
  assert.throws(()=>validateProposal({caseId:dev[0].id,modules:{}},[dev[0].id]),/unverified/)
})
test('Manual labels are scoped to a fixed experiment and cannot change a model result',()=>{
  const s=new QualityStore()
  try{
    const f='a'.repeat(16)
    s.calibrate(f,'media-03','正确')
    s.calibrate(f,'media-03','工具参数')
    assert.deepEqual(s.calibration(f).map(x=>[x.sample,x.label]),[['media-03','工具参数']])
    assert.equal(s.calibration('b'.repeat(16)).length,0)
    assert.throws(()=>s.calibrate(f,'media-03','raw private transcript'))
  }finally{s.close()}
})
test('Reaching the right state cannot hide missing or refused actions',()=>{
  const c={expected_calls:[{},{}]}
  assert.equal(receiptsPass(c,{audio:[{tools:[{ok:false},{ok:false}]}]}),false)
  assert.equal(receiptsPass(c,{audio:[]}),false)
  assert.equal(receiptsPass({...c,response_quality:{type:'inform_blocked'}},{audio:[{tools:[{ok:false,code:'not_applied'},{ok:false,code:'not_applied'}]}]}),true)
})
test('Repeated UI actions share one local worker, close cancels running work',async()=>{
  const w=new EventEmitter()
  let n=0,terminated=0,updated=0
  w.terminate=()=>{terminated++}
  const d=new StudyDesk({getView:()=>({}),worker:()=>{n++;return w}})
  assert.ok(d.run(()=>updated++))
  assert.equal(d.run(()=>updated++),false)
  w.emit('message',{count:8})
  assert.equal(updated,2)
  assert.equal(n,1)
  await d.close()
  assert.equal(terminated,1)
  assert.equal(d.run(),false)
})
