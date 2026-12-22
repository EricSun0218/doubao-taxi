import { readFileSync,writeFileSync,mkdirSync,existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { suiteIds } from './live-jd.mjs'
import { orders } from './game-live.mjs'
import { zoneCases } from './zone-lab.mjs'
import { replayCorpus,corpus,surfaces } from './corpus.mjs'
import { experiment } from './experiment.mjs'
import { report,evidenceRoot } from './voice-corpus.mjs'
import { ablation } from './ablation.mjs'
import { badcases } from './judge.mjs'
import { stamp } from './build-id.mjs'
import { decisions } from './turns.mjs'
import { digest } from '../src/contracts.mjs'
import { metrics } from '../src/quality.mjs'
const root=fileURLToPath(new URL('../',import.meta.url))
const plan=JSON.parse(readFileSync(new URL('./acceptance.json',import.meta.url)))
const load=(folder,file)=>{
  if(!/^[\w-]+$/.test(folder)||!/^[\w.-]+$/.test(file))throw Error('unsafe_record_name')
  const path=join(evidenceRoot,folder,file+'.json')
  return existsSync(path)?JSON.parse(readFileSync(path)):null
}
const output=(name,data)=>writeFileSync(join(evidenceRoot,name+'.json'),JSON.stringify(data,null,2))
export function suite(paths,cwd=root){
  const result=spawnSync(process.execPath,['--test','--test-concurrency=3','--test-reporter=tap',...paths],
    {cwd,encoding:'utf8',timeout:180000,maxBuffer:24*1024*1024,windowsHide:true})
  const number=k=>Number(result.stdout?.match(new RegExp('^# '+k+' (\\d+)','m'))?.[1]||0)
  const run={count:number('tests'),passed:number('pass'),failed:number('fail'),skipped:number('skipped'),exit:result.status}
  run.ok=run.exit===0&&run.count>0&&run.passed===run.count
  if(!run.ok)console.error(result.stdout?.split('\n').filter(x=>/not ok|error:|expected:|actual:/.test(x)).slice(-30).join('\n')||result.error?.name)
  return run
}
function checked(ids,groups,validate){
  const seen=[]
  const rows=ids.map(id=>{
    let row=null,selected=null
    const attempts=[]
    for(const g of groups){
      const summary=load(g,'summary')
      const marker=summary?.find(x=>x.id===id)
      const trial=marker&&load(g,id)
      if(!trial)continue
      row=trial
      selected=g
      attempts.push({group:g,passed:!!trial.passed&&!trial.error&&validate(trial,id),failed:marker.failed||[],error:trial.error})
    }
    if(row)seen.push(row)
    return {id,selected,version:row?.version,build:row?.build,passed:attempts.at(-1)?.passed||false,attempts,
      checks:row?.checks?.length,elapsed:row?.result?.elapsed,bargeMs:row?.bargeFromInputMs}
  })
  return {count:ids.length,passed:rows.filter(r=>r.passed).length,rows,
    checks:rows.reduce((n,row)=>n+(row.checks||0),0),metrics:metrics(seen.flatMap(r=>r.events||r.trace||[]))}
}
// Final state alone can hide a rejected open followed by a rejected close.
// A declared blocked-response case must have its actual rejection receipt.
export function receiptsPass(c,row){
  const tools=(row.audio||[]).flatMap(t=>t.tools||[])
  if(tools.length!==c.expected_calls.length)return false
  if(c.response_quality?.type==='inform_blocked')return tools.every(t=>!t.ok&&t.code==='not_applied')
  return tools.every(t=>t.ok)
}
const covered=(row,c)=>!!(row?.score?.speech&&row.score.state&&row.score.silent&&row.effective?.passed&&receiptsPass(c,row))
export function measurements(primary,repairs=[]){
  const suite=new Map(corpus.map(c=>[c.id,c]))
  const current=new Map(),attempts=new Map(),records=[]
  const groupSummary=[]
  for(const group of [...primary,...repairs]){
    const manifest=load(group,'manifest')
    if(!manifest)continue
    const cases=manifest.cases.map(id=>suite.get(id))
    if(cases.some(c=>!c)||digest(cases)!==manifest.dataset)throw Error('benchmark_changed_'+group)
    const entries=[]
    for(const c of cases){
      const r=load(group,c.id)
      if(!r)continue
      if(c.id!==r.id)throw Error('unexpected_case_id')
      const ok=covered(r,c)&&r.audio.length===c.turns.length
      const trial={group,ok,receipts:receiptsPass(c,r),raw:!!r.score?.passed,effective:!!r.effective?.passed,speech:!!r.score?.speech,state:!!r.score?.state,extra:r.effective?.extra,missing:r.effective?.missing}
      if(!attempts.has(c.id))attempts.set(c.id,[])
      attempts.get(c.id).push(trial)
      entries.push(r)
      if(primary.includes(group))records.push(r)
      current.set(c.id,r)
    }
    const {failed,...scores}=report(entries)
    groupSummary.push({group,build:manifest.build,version:manifest.version,toolHash:manifest.toolHash||manifest.tools,
      promptHash:manifest.promptHash,planned:cases.length,...scores})
    if(cases.length===entries.length&&!existsSync(join(evidenceRoot,group,'badcases.json')))output(join(group,'badcases'),badcases(group))
  }
  const original=report(records)
  const latest=report([...current.values()])
  const unresolved=corpus.filter(c=>!attempts.get(c.id)?.at(-1)?.ok).map(c=>c.id)
  const recovered=corpus.filter(c=>{const a=attempts.get(c.id);return a?.length>1&&a.at(-1).ok&&!a[0].ok}).map(c=>c.id)
  const byTurn={original:decisions(corpus,records),latest:decisions(corpus,[...current.values()])}
  return {groupSummary,original,latest,byTurn,unresolved,recovered,attempts:Object.fromEntries(attempts),
    ok:current.size===corpus.length&&!unresolved.length&&groupSummary.length===primary.length+repairs.length&&
      groupSummary.every(g=>g.count===g.planned)&&latest.turns===611&&byTurn.latest.all.effective===611}
}
const verified=(r,id)=>r.name===id&&!!r.checks?.length&&r.checks.every(c=>c.ok)
const completed=(r,id)=>r.fare===id&&r.result.done&&r.result.index===orders[id].length&&r.checks.every(c=>c.ok)
const zoneValid=(r,id)=>r.id===id&&!!r.output?.committed?.length&&(id!=='asr-overlap'||r.directVoice&&r.once)
async function assess() {
  mkdirSync(evidenceRoot,{recursive:true})
  const tests=suite(['test/*.test.mjs'])
  const vendor=suite(['vendor/qaa/server/test/*.test.mjs','vendor/qaa/examples/smart-cockpit/service/test/*.test.mjs'])
  const execution=await replayCorpus()
  const direct=await replayCorpus(surfaces)
  const context=await experiment()
  output('intervention',context)
  const {rows,...mechanism}=context
  const paired=[]
  for(const id of plan.history){
    if(!load(id,'manifest'))continue
    const {rows,...stats}=await ablation(id,'short')
    paired.push(stats)
  }
  return consolidate({tests,vendor,execution,direct,mechanism,paired},false)
}

// Recompute only aggregate acceptance from the fixed files. An older result
// is not new live traffic and does not certify the current voice provider.
export function consolidate({tests,vendor,execution,direct,mechanism,paired,build,at,voiceModel},archived){
  const jd=checked(suiteIds,plan.jd,verified)
  const trips=checked(Object.keys(orders),plan.journeys,completed)
  const zones=checked([...zoneCases.map(c=>c[0]),'asr-overlap'],plan.zones,zoneValid)
  const judge=load(plan.judge,'judge')
  const panel={group:plan.judge,count:judge?.rows.length||0,positive:judge?.rows.filter(x=>x.evaluation.pass).length||0,
    hard:judge?.rows.filter(x=>x.hardPass).length||0,unavailable:judge?.rows.filter(x=>x.evaluation.error).length||0,
    model:judge?.model,rubricHash:judge?.rubricHash}
  const live=measurements(plan.benchmark,plan.regression)
  const complete=x=>x.passed===x.count
  const gates={
    jd:tests.ok&&complete(jd)&&complete(trips)&&mechanism.outcome.b.passes===64&&mechanism.outcome.losses===0&&
      panel.count===10&&!panel.unavailable&&paired.length===plan.history.length&&paired.every(s=>!s.state.losses),
    cabin:tests.ok&&vendor.ok&&vendor.count>=167&&execution.passed===96&&execution.turns===611&&execution.checkpoints===40&&
      direct.passed===46&&complete(zones)&&live.ok
  }
  const status=Object.values(gates).every(Boolean)?'passed':'pending'
  const result={...stamp(),at:new Date().toISOString(),manifest:digest(plan),gates,status,tests,vendor,
    execution,direct,mechanism,paired,jd,trips,zones,panel,live}
  result.history={archived:!!archived,at,build,voiceModel,source:'doubao'}
  if(archived){
    result.build=build
    result.voiceModel=voiceModel
    delete result.ids
  }
  output(archived?'audit':'gate',result)
  console.log(JSON.stringify({status,gates,tests,vendor,replay:execution.passed,surface:direct.passed,
    jd:jd.passed,trips:trips.passed,zones:zones.passed,judge:panel.count,
    coverage:live.latest.count,unresolved:live.unresolved.length,failed:[...jd.rows,...trips.rows,...zones.rows].filter(r=>!r.passed).map(r=>r.id)}))
  return result
}
if(import.meta.main){
  const run=process.argv[2]==='--aggregate'?consolidate(JSON.parse(readFileSync(join(evidenceRoot,'gate.json'))),true):await assess()
  if(run.status!=='passed')process.exitCode=1
}
