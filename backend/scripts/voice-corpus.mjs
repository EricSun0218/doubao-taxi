import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { admission } from '../src/codex-channel.mjs'
import { Lab,phrase } from './lab.mjs'
import { benchmarkCases,corpus,surfaces,prepare,timing } from './corpus.mjs'
import { scoreTrace } from '../vendor/qaa/examples/smart-cockpit/bench/evaluator/score.mjs'
import { projection } from '../src/trace.mjs'
import { facts } from '../src/grounding.mjs'
import { digest,productionVersion } from '../src/contracts.mjs'
import { stamp } from './build-id.mjs'
import { privateRoot } from '../src/profile.mjs'

// Only case turns and setup reach the driver; gold expectations enter after the ride closes.
async function drive({turns,setup_calls},options={}){
  const trace={calls:[],state_snapshots:[]}, audio=[]
  await phrase(turns[0].user,options.speaker)
  const lab=await Lab.open({town:false,prepare:r=>prepare(r,{setup_calls}),...options})
  try{
    for(const [i,t]of turns.entries()){
      if(turns[i+1])void phrase(turns[i+1].user,options.speaker).catch(()=>{})
      const before=facts(lab.ride)
      const item=await lab.ask(t.user,{speaker:options.speaker})
      item.before=before
      // The quality judge needs the same facts the speaker received.
      // A successful search status alone cannot ground a spoken distance.
      // Attach only matched receipts in this isolated synthetic run.
      const owner=lab.voice.active
      const receipts=owner?.receipts
      if(!owner?.private&&owner?.turn===lab.ride.current&&receipts?.length===item.tools.length&&
        item.tools.every((t,i)=>t.name===receipts[i].tool&&t.ok===receipts[i].ok)){
        item.tools=item.tools.map((t,i)=>({...t,content:receipts[i].content,places:receipts[i].places}))
      }
      audio.push(item)
      for(const raw of item.calls)trace.calls.push({...raw,path:'frontend',turn_index:i})
      trace.state_snapshots.push({turn_index:i,state:lab.ride.snapshot()})
      if(item.error)break
    }
    trace.final_state=lab.ride.snapshot()
    return {trace,audio,events:lab.ride.journal.events}
  }finally{await lab.close()}
}
export function review(c,trace,audio) {
  const score=scoreTrace(c,trace)
  const n=c.turns.length
  const badCalls=score.calls.map((e,i)=>e.name&&e.path&&e.turn&&e.arguments?null:i).filter(i=>i!=null)
  const speech=audio.length===n && audio.every(r=>r.asr&&r.audio>0&&r.peak>40&&!r.error)
  return {strict:score.passed,state:score.state,speech,passed:score.passed&&speech,
    silent:score.noToolOnSilentTurns&&score.noSpuriousBeforeInstruction,badCalls,
    extra:score.alignmentExtraCallCount,missing:score.alignmentMissingCallCount,
    mismatchedChecks:score.stateCheckpoints.filter(c=>!c.state).map(c=>c.turn_index)}
}
export async function one(c,options) {
  const {trace,audio,events}=await drive({turns:c.turns.map(({user})=>({user})),setup_calls:c.setup_calls},options)
  const score=review(c,trace,audio)
  const effectiveCalls=audio.flatMap((t,i)=>t.effective.map(e=>({...e,path:'frontend',turn_index:i})))
  const effective=review(c,{...trace,calls:effectiveCalls},audio)
  return {id:c.id,score,effective,audio,state:projection(trace.final_state),events}
}
export function report(rows){
  const audio=rows.flatMap(s=>s.audio||[])
  const latency=key=>timing(audio.map(r=>r[key]).filter(Number.isFinite))
  const counts=key=>rows.filter(r=>r.score?.[key]).length
  return {count:rows.length,turns:audio.length,asr:audio.filter(a=>a.asr).length,replied:audio.filter(a=>a.peak>40).length,
    passed:counts('passed'),effective:rows.filter(r=>r.effective?.passed).length,state:counts('state'),strict:counts('strict'),silent:counts('silent'),speech:counts('speech'),
    firstAudio:latency('firstAudio'),firstText:latency('firstText'),release:latency('ready'),
    failed:rows.filter(s=>!s.score?.passed).map(s=>s.id)}
}
export const evidenceRoot=join(privateRoot,'..','evidence')
// A custom probe is short. For the fixed benchmark, select one exact case
// from the original dataset. Each process still owns only one timed call;
// a long example keeps all its turns in that same conversation.
export function selectCase(id,suite) {
  if(suite&&!['short','long'].includes(suite))throw Error('invalid_suite')
  const cases=suite?benchmarkCases(suite):corpus
  const selected=cases.find(c=>c.id===id)
  if(!selected)throw Error('unknown_case')
  return {selected,cases:suite?cases:[selected]}
}

export async function campaign({cases=corpus,parallel=1,...options}={}) {
  if(cases.length!==1||parallel!==1||cases[0].turns.length>3)throw Error('use_offline_suites')
  return recordCase({...options,selected:cases[0],cases})
}

async function recordCase({name='trial',selected:c,cases,version=productionVersion,speaker,voice='juniper'}) {
  if(!/^[\w-]{1,80}$/.test(name)||!/^[\w-]+$/.test(c.id))throw Error('invalid_run_id')
  admission()
  const dir=join(evidenceRoot,name)
  mkdirSync(dir,{recursive:true})
  const job={...stamp(version),voice,speaker:speaker||'windows-sapi-zh-CN-16k',dataset:digest(cases),cases:cases.map(item=>item.id)}
  const manifest=join(dir,'manifest.json')
  if(existsSync(manifest)){
    if(digest(JSON.parse(readFileSync(manifest)))!==digest(job))throw Error('run_id_in_use')
  }else writeFileSync(manifest,JSON.stringify(job,null,2),{flag:'wx'})
  const path=id=>join(dir,id+'.json')
  if(existsSync(path(c.id)))throw Error('case_already_recorded')
  let row
  try{
    row=await one(c,{version,speaker,voice})
  }catch(e){
    const error=/^(speech_|disconnected|codex_|TTS )/.test(e.message)?e.message.slice(0,60):e.name
    row={id:c.id,error,transport:[{attempt:1,stage:'open',code:error}]}
  }
  writeFileSync(path(c.id),JSON.stringify(row),{flag:'wx'})
  const results=job.cases.filter(id=>existsSync(path(id))).map(id=>JSON.parse(readFileSync(path(id))))
  writeFileSync(join(dir,'summary.json'),JSON.stringify(report(results),null,2))
  return report([row])
}
if(import.meta.main){
  const args=process.argv.slice(2)
  if(args[0]==='--case'){
    const [,name,id,suite]=args
    const result=await recordCase({name,...selectCase(id,suite)})
    console.log(id,result.turns,result.strict,result.effective,result.speech)
    if(!result.speech)process.exitCode=2
    else if(!result.effective)process.exitCode=1
  }else{
    const [name='trial',match='.',parallel='1',version=productionVersion]=args
    const all=name.startsWith('surface')?surfaces.map(c=>({...c,expected_calls:c.explicit_calls.map(x=>({...x,turn_index:0,path:'frontend'}))})):corpus
    const cases=all.filter(c=>new RegExp(match).test(c.id))
    if(!cases.length)throw Error('empty_suite')
    console.log(await campaign({name,cases,parallel:Number(parallel),version}))
  }
}
