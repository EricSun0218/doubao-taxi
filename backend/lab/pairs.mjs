import {readFileSync,existsSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {digest} from '../src/contracts.mjs'
import {paired} from '../src/quality.mjs'
import {experiment} from '../scripts/experiment.mjs'
import {corpus} from '../scripts/corpus.mjs'
import {applyCalls} from '../scripts/ablation.mjs'
import {evidenceRoot,review} from '../scripts/voice-corpus.mjs'

// The only inputs to this desk are approved synthetic benchmark captures.
// No live trip id, feedback, user text, tool argument or path can select input.
const archive=join(evidenceRoot,'desk-samples.json')
const cases=corpus.filter(c=>!c.id.startsWith('mixed_'))
export function readSamples(){
  const group='short-release'
  const read=id=>JSON.parse(readFileSync(join(evidenceRoot,group,id+'.json'),'utf8'))
  const manifest=read('manifest')
  if(manifest.dataset!==digest(cases)||cases.length!==86)throw Error('corpus_drift')
  const samples=cases.map(c=>{
    const {audio}=read(c.id)
    if(audio?.length!==c.turns.length||audio.some((t,i)=>t.text!==c.turns[i].user||!t.asr||t.error||
      t.calls.some(k=>!/^(vehicle_|music_|navigation_|weather$)/.test(k.name))))throw Error('invalid_synthetic_input')
    return {c,audio}
  })
  const snapshot={group,dataset:manifest.dataset,build:manifest.build,toolHash:manifest.toolHash,promptHash:manifest.promptHash,
    samples:digest(samples.map(({c,audio})=>[c.id,digest(audio)]))}
  if(import.meta.main&&process.argv[2]==='register'&&!existsSync(archive))
    writeFileSync(archive,JSON.stringify(snapshot,null,2),{flag:'wx'})
  if(!existsSync(archive)||digest(JSON.parse(readFileSync(archive)))!==digest(snapshot))throw Error('unapproved_capture')
  return {snapshot,samples}
}
export const hypothesis='固定语音模型的原始调用，只增加参数规范化，能否减少执行失败且不引入新的车况错误？'
const printable=v=>v===undefined?'省略':JSON.stringify(v).slice(0,54)
function delta(before,after){
  const rows=[]
  for(const [i,call]of after.trace.calls.entries()){
    const src=before.trace.calls[i]
    for(const k of new Set([...Object.keys(src.arguments),...Object.keys(call.arguments)])){
      const a=src.arguments[k],b=call.arguments[k]
      if(JSON.stringify(a)===JSON.stringify(b))continue
      rows.push({index:call.turn_index,tool:call.name,key:k,from:printable(a),to:printable(b),
        sourceType:typeof a,targetType:typeof b})
    }
  }
  return rows
}
export async function compare({c,audio},reverse=false){
  const runs={},scores={}
  for(const arm of reverse?['b','a']:['a','b']){
    const out=runs[arm]=await applyCalls({setup_calls:c.setup_calls,audio},arm==='b')
    const score=review(c,out.trace,audio)
    const allowed=c.response_quality?.type==='inform_blocked'&&out.failures.every(f=>f.code==='not_applied')
    scores[arm]={match:score.passed,state:score.state,accepted:!out.failures.length||allowed,
      errors:out.failures.map(f=>f.code)}
  }
  const changes=delta(runs.a,runs.b)
  const ix=changes[0]?.index??0
  const label=changes.some(d=>d.sourceType!==d.targetType)?'schema':changes.some(d=>d.key==='window'||d.key==='zone')?'scope':
    changes.length?'name':scores.a.match?'control':'other'
  return {id:c.id,domain:c.domain,label,turn:ix+1,example:c.turns[ix].user,changes,...scores}
}
export const pairedSource=()=>existsSync(archive)?'archive':'zone'

// A new checkout has no trusted captures. Hold the model's omission fixed,
// vary only the runtime, and keep this distinct from an ASR comparison.
export async function zonePairs(onProgress,execute=experiment){
  const result=await execute(onProgress)
  if(result.rows.some(r=>r.a.modelCalls!==0||r.b.modelCalls!==0))throw Error('unexpected_model_call')
  const metrics={match:result.outcome}
  const changes=result.rows.filter(r=>r.a.pass!==r.b.pass).map(({zone,distraction,delta,a,b})=>
    ({zone,distraction,delta,control:a.pass,inherit:b.pass}))
  const snapshot={dataset:result.samplesHash,mode:result.mode,toolHash:result.toolHash}
  return {source:'zone',snapshot,hypothesis:result.hypothesis,metrics,changes,
    fingerprint:digest([snapshot,metrics,changes])}
}
export async function runPairs(onProgress=()=>{}){
  if(pairedSource()==='zone')return zonePairs(onProgress)
  const {snapshot,samples}=readSamples()
  const rows=[]
  for(const [i,s] of samples.entries()){
    rows.push(await compare(s,i%2!==0))
    if(rows.length%10===0)onProgress(rows.length)
  }
  const metric=k=>paired(rows.map(t=>t.a[k]),rows.map(t=>t.b[k]))
  const changes=rows.filter(t=>!t.a.match||!t.b.match||t.changes.length)
  const metrics={match:metric('match'),state:metric('state'),accepted:metric('accepted')}
  const unsafe=Object.values(metrics).some(m=>m.losses>0)
  const decision=unsafe?'hold':metrics.match.wins?'expand_test':'no_increment'
  return {at:new Date().toISOString(),snapshot,hypothesis,metrics,decision,changes,
    fingerprint:digest([snapshot,metrics,changes])}
}
if(import.meta.main){
  const r=await runPairs()
  console.log(JSON.stringify({decision:r.decision,changes:r.changes.length,hash:r.fingerprint,metrics:r.metrics}))
}
