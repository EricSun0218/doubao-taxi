import {join} from 'node:path'
import {existsSync} from 'node:fs'
import {candidate} from './analysis-agent.mjs'
import {pool,collect,save,read} from '../lab/run.mjs'
import {analyzeTable} from '../lab/results.mjs'
import {holdout} from '../lab/scenarios.mjs'
import {digest} from '../src/contracts.mjs'
import {judge,rubric} from './judge.mjs'
import {recheck} from '../lab/recheck.mjs'

export async function iterate(name){
  const {root,registered,dev,data}=await candidate(name)
  const rows=await collect(root,'holdout',data.proposal)
  const ordered=holdout.flatMap(c=>Array.from('ABCD',k=>rows.find(x=>x.id===c.id&&x.arm===k)))
  const table=analyzeTable(ordered)
  // The language judge never sees arm labels, the expected answer, state
  // assertions or an optimizer's diagnosis. It cannot overrule a state failure.
  const jurors=await pool(holdout,3,async c=>{
    const file=join(root,c.id+'-language.json')
    if(existsSync(file))return read(file)
    const d=rows.find(x=>x.id===c.id&&x.arm==='D')
    const input={user:d.user,history:d.history,verified:d.facts,receipts:d.receipts,answer:d.spoken}
    let rating
    try{rating=d.error?{error:'no_answer'}:await judge(input)}catch{rating={error:'judge_unavailable'}}
    const label={id:c.id,hash:digest(input),hard:d.pass,rating}
    save(file,label)
    return label
  })
  const report={name,at:new Date().toISOString(),protocol:registered.hash,candidate:digest(data.proposal),
    captures:digest(ordered),baseline:{n:dev.length,passes:dev.filter(x=>x.pass).length},
    table,blindReview:{rubricHash:digest(rubric),jurors,positive:jurors.filter(x=>x.rating.pass).length,
      unavailable:jurors.filter(x=>x.rating.error).length,disagreements:jurors.filter(x=>!x.rating.error&&x.hard!==x.rating.pass).map(x=>x.id)}}
  save(join(root,'report.json'),report)
  const regression=await recheck(name)
  save(join(root,'regression.json'),regression)
  console.log(JSON.stringify({arms:Object.values(table.summary).map(r=>r.passes),gate:table.gate,pass:regression.ok,conflicts:report.blindReview.disagreements}))
  if(!regression.ok)throw Error('replay_mismatch')
}
if(import.meta.main){
  try{
    if(!process.env.DEEPSEEK_API_KEY)throw Error('deepseek_unavailable')
    await iterate(process.argv[2])
  }
  catch(e){console.error('Experiment incomplete',/^[a-z_]{3,40}$/.test(e.message)?e.message:e.name);process.exitCode=1}
}
