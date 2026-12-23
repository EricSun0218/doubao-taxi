import {readFileSync,readdirSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
import {definitions,digest,prompt,versions} from '../src/contracts.mjs'
import {cockpitPrompt} from '../src/grounding.mjs'
import {currentModel} from '../src/deepseek.mjs'
import {arms,dev,domains,holdout,validation,tools} from './scenarios.mjs'

// Scores survive a change to the simulator or to the prompt. New releases
// need evidence for this runtime, independently of the dashboard build.
export function textCases(policy,set=[...holdout,...validation]){
  if(policy!=='simulated')return set
  return set.map(c=>{
    if(!c.driving||c.domain!=='safety'||!['safety-01','safety-03'].includes(c.id))return c
    const key=c.id==='safety-01'?'trunk':'frontTrunk'
    return {...c,expected:{tools:['vehicle_closure_control'],changes:{[key]:1},driving:true,speech:'simulation'}}
  })
}
export const textPolicy=version=>versions[version]?.simulated?'simulated':'strict'
const code=paths=>digest(paths.map(path=>readFileSync(new URL(path,import.meta.url),'utf8').replaceAll('\r','')))
const runtimeFiles=folder=>readdirSync(new URL(folder,import.meta.url),{recursive:true})
  .map(name=>name.replaceAll('\\','/')).filter(name=>/\.(?:m?js|json)$/.test(name)&&!/(?:^|\/)test\//.test(name))
  .sort().map(name=>folder+name)
// Include tool implementations and the simulated town. A changed handler
// can change the effect of a call even when its JSON Schema is identical.
const execution=code(['../package-lock.json',
  ...['grounding','ride','contracts','harness','doubao','trace','deepseek','assistant-tools','basket',
    'music','numbers','planning','profile','town','trip-reference','trip-scheduler','world','zones']
    .map(name=>'../src/'+name+'.mjs'),
  ...runtimeFiles('../vendor/qaa/examples/smart-cockpit/service/'),
  ...runtimeFiles('../vendor/qaa/examples/smart-cockpit/gateway/'),
  ...runtimeFiles('../vendor/qaa/examples/smart-cockpit/client/src/projections/'),
  ...runtimeFiles('../vendor/qaa/server/src/').filter(path=>!path.includes('/voice/'))])
const scoring=code(['./trial.mjs','./bench.mjs','./contrasts.mjs','../scripts/judge.mjs',
  '../vendor/qaa/examples/smart-cockpit/bench/evaluator/score.mjs'])
export function textVersion({version,ids,agent}){
  const policy=textPolicy(version)
  const cases=textCases(policy).filter(c=>ids.includes(c.id))
  return {toolHash:digest(definitions),policy,model:currentModel(),dataset:digest(cases),
    baseHash:digest([prompt({version}),cockpitPrompt({version})]),
    contextHash:digest([execution,arms,tools]),scoringHash:scoring,
    developmentHash:agent?digest(textCases(policy,dev)):null}
}
const fields={toolHash:'工具定义',policy:'安全口径',model:'请求模型',dataset:'样本与预期',baseHash:'基础提示词',
  contextHash:'上下文与执行机制',scoringHash:'评分实现',developmentHash:'开发集'}
export const resultSeal=(plan,bundle)=>digest([plan,bundle])
export function versionStatus(plan){
  if(plan.mode!=='text')return null
  if(!Object.hasOwn(versions,plan.version))return {stale:true,drift:['基础版本已移除']}
  const current=textVersion(plan)
  const drift=Object.entries(fields).flatMap(([key,name])=>plan[key]===current[key]?[]:
    [name+(plan[key]===undefined?'未记录':'已变化')])
  return {stale:!!drift.length,drift,current}
}

// Check both at registration and on every later rollout (including a
// rollback after a restart). No client-supplied rules, scores or hashes.
export function releaseEvidence(db,{source,signature,base,rules}){
  const invalid=(reason,hash)=>({stale:true,drift:[reason],hash})
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='evaluation'").get())
    return invalid('缺少实验原档')
  const record=db.prepare('SELECT plan,summary,bundle FROM evaluation WHERE id=?').get(source)
  if(!record?.bundle)return invalid('缺少实验原档')
  try{
    const plan=JSON.parse(record.plan),summary=JSON.parse(record.summary)
    const status=versionStatus(plan)
    const hash=summary.releaseHash
    if(status?.stale)return {...status,hash}
    if(!status||plan.source||plan.version!==base||summary.state!=='done'||summary.decision!=='review'||
      !['B','D'].includes(plan.arms.at(-1))||summary.fingerprint!==signature)return invalid('实验不符合登记条件')
    const {protocol,...registered}=plan
    const bundle=JSON.parse(gunzipSync(record.bundle))
    if(bundle.prior||bundle.replay||protocol!==digest(registered)||resultSeal(plan,bundle)!==signature)
      return invalid('实验原档校验失败')
    const modules=plan.agent?bundle.analysis.proposal.modules:plan.modules
    if(digest(Object.keys(domains).map(k=>modules[k]))!==digest(rules)||
      hash!==digest(prompt({version:base,patch:rules})))return invalid('候选提示词不匹配')
    const prompts=[[],rules].map(rules=>digest(cockpitPrompt({version:base,rules})))
    if(!bundle.rows.every(r=>r.promptHash===prompts[Number(arms[r.arm].patch)]))
      return invalid('候选与实测提示词不一致')
    return {stale:false,drift:[],hash}
  }catch{return invalid('实验原档校验失败')}
}
