import { readFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { loadBenchmarkCases, routeCasesExpectedPaths, parseJsonl } from '../vendor/qaa/examples/smart-cockpit/bench/evaluator/cases.mjs'
import { scoreTrace } from '../vendor/qaa/examples/smart-cockpit/bench/evaluator/score.mjs'
import { Ride } from '../src/ride.mjs'
import { definitions } from '../src/contracts.mjs'

const surfaceNames=new Set(definitions.map(d=>d.name))
export const benchmarkCases=suite=>routeCasesExpectedPaths(loadBenchmarkCases({suite}),
  {surfaceForTool:name=>surfaceNames.has(name)?'frontend':null})
export const corpus=benchmarkCases('all')
export const surfaces=parseJsonl(readFileSync(new URL('../vendor/qaa/examples/smart-cockpit/bench/cases/surface-compare.jsonl',import.meta.url),'utf8'))
export const quantile=(xs,p)=>xs.length?[...xs].sort((a,b)=>a-b)[Math.ceil(xs.length*p)-1]:null
export const timing=xs=>({n:xs.length,p50:quantile(xs,.5),p95:quantile(xs,.95),max:quantile(xs,1)})
export async function prepare(ride,c){
  for(const step of c.setup_calls||[]) {
    const [result]=await ride.command('准备测试场景',[[step.name,step.arguments]],'setup')
    if(!result.ok)throw Error(c.id+' setup '+step.name+' '+result.code)
  }
}

// Fixed inputs test executor parity only. Live runs receive user audio before scoring.
export async function exercise(c) {
  const ride=await Ride.open({town:false})
  const trace={calls:[],state_snapshots:[]},errors=[],latencies=[]
  try {
    await prepare(ride,c)
    const commands=c.expected_calls||c.explicit_calls
    for(const [i,turn] of c.turns.entries()){
      const calls=commands.filter(t=>(t.turn_index??0)===i)
      const begin=performance.now()
      const results=await ride.command(turn.user,calls.map(t=>[t.name,t.arguments]))
      if(calls.length)latencies.push(Math.round((performance.now()-begin)*1000)/1000)
      for(const [j,result] of results.entries()){
        const call=calls[j]
        trace.calls.push({turn_index:i,name:call.name,arguments:call.arguments,path:'frontend'})
        if(c.response_quality?.type==='inform_blocked') {
          if(result.ok||result.code!=='not_applied'||!/还没有设置/.test(result.content))
            errors.push([i,call.name,'required_block_missing'])
        }else if(!result.ok)errors.push([i,call.name,result.code,result.content?.slice(0,45)])
      }
      trace.state_snapshots.push({turn_index:i,state:ride.snapshot()})
    }
    trace.final_state=ride.snapshot()
    const score=c.expected_calls?scoreTrace(c,trace):{id:c.id,passed:true}
    const failures=[]
    for(const entry of [...(c.state_checkpoints||[]),{turn_index:c.turns.length-1,expected_state:c.expected_final_state}]) {
      for(const [path,want] of Object.entries(entry.expected_state||{})){
        const got=path.replace(/\[(\d+)\]/g,'.$1').split('.').reduce((s,k)=>s?.[k],trace.state_snapshots[entry.turn_index].state)
        if(JSON.stringify(got)!==JSON.stringify(want))failures.push([entry.turn_index,path,got,want])
      }
    }
    return {id:c.id,passed:score.passed&&!errors.length,scorePassed:score.passed,errors,failures,latencies,
      calls:trace.calls.length,turns:c.turns.length,noTool:c.turns.filter((_,i)=>!commands.some(t=>(t.turn_index??0)===i)).length,
      checkpoints:c.state_checkpoints?.length||0}
  } finally {await ride.close()}
}
export async function replayCorpus(cases=corpus) {
  const results=[]
  for(const c of cases)results.push(await exercise(c))
  const sum=k=>results.reduce((n,c)=>n+c[k],0)
  return {cases:results.length,passed:results.filter(r=>r.passed).length,scorePassed:results.filter(r=>r.scorePassed).length,
    calls:sum('calls'),turns:sum('turns'),noTool:sum('noTool'),checkpoints:sum('checkpoints'),
    dispatchMs:timing(results.flatMap(r=>r.latencies)),failures:results.filter(r=>!r.passed)}
}
if(import.meta.main) {
  for(const suite of [corpus,surfaces]) {
    const report=await replayCorpus(suite)
    console.log(JSON.stringify({...report,failures:report.failures.map(({id,errors,failures})=>({id,errors,failures:failures.slice(0,4)}))}))
    if(report.failures.length)process.exitCode=1
  }
}
