import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { Lab,phrase } from './lab.mjs'
import { corpus,surfaces,prepare,timing } from './corpus.mjs'
import { scoreTrace } from '../vendor/qaa/examples/smart-cockpit/bench/evaluator/score.mjs'
import { projection } from '../src/trace.mjs'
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
      const item=await lab.ask(t.user,{speaker:options.speaker})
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
export async function campaign({name='trial',cases=corpus,parallel=1,version=productionVersion,speaker,voice='juniper',inheritZone=true}) {
  if(!/^[\w-]{1,80}$/.test(name))throw Error('invalid_run_id')
  if(cases.length!==1||parallel!==1||cases[0].turns.length>3)throw Error('use_offline_suites')
  const dir=join(evidenceRoot,name)
  mkdirSync(dir,{recursive:true})
  const job={...stamp(version),voice,inheritZone,speaker:speaker||'windows-sapi-zh-CN-16k',dataset:digest(cases),cases:cases.map(c=>c.id)}
  const manifest=join(dir,'manifest.json')
  if(existsSync(manifest)&&digest(JSON.parse(readFileSync(manifest)))!==digest(job))throw Error('run_id_in_use')
  writeFileSync(manifest,JSON.stringify(job,null,2))
  const queue=cases.slice(),rows=[]
  // Use a shared admission clock so parallel workers cannot exhaust the speech TPM budget.
  let next=0
  async function admit(){
    while(Date.now()<next)await wait(next-Date.now())
    next=Date.now()+Number(process.env.TAXI_TEST_INTERVAL_MS||12500)
  }
  async function worker(){
    while(queue.length){
      const c=queue.shift()
      const path=join(dir,c.id+'.json')
      let row=existsSync(path)?JSON.parse(readFileSync(path)):null
      if(!row || row.error){
        const transport=[]
        for(let attempt=0;attempt<1;attempt++){
          await admit()
          try{
            row=await one(c,{version,speaker,voice,inheritZone})
            if(!row.audio.some(x=>x.error==='speech_provider_45000292'))break
            transport.push({attempt:attempt+1,stage:'audio',code:'speech_provider_45000292',completed:row.audio.length})
            next=Date.now()+65000
          }catch(e){
            row={id:c.id,error:/^(speech_|disconnected|TTS )/.test(e.message)?e.message.slice(0,60):e.name}
            transport.push({attempt:attempt+1,stage:'open',code:row.error})
            if(row.error==='speech_provider_45000292')next=Date.now()+65000
            await wait(2000*(attempt+1))
          }
        }
        row.transport=transport
        writeFileSync(path,JSON.stringify(row))
        console.log(c.id,row.error||[row.score.strict,row.score.state,row.score.speech].join('/'))
      }
      rows.push(row)
      writeFileSync(join(dir,'summary.json'),JSON.stringify(report(rows),null,2))
    }
  }
  await Promise.all(Array.from({length:parallel},worker))
  return report(rows)
}
if(import.meta.main){
  const [name='trial',match='.',parallel='1',version=productionVersion]=process.argv.slice(2)
  const all=name.startsWith('surface')?surfaces.map(c=>({...c,expected_calls:c.explicit_calls.map(x=>({...x,turn_index:0,path:'frontend'}))})):corpus
  const cases=all.filter(c=>new RegExp(match).test(c.id))
  if(!cases.length)throw Error('empty_suite')
  console.log(await campaign({name,cases,parallel:Number(parallel),version}))
}
