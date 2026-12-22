import {isDeepStrictEqual as equal} from 'node:util'

function stateMatches(expected,actual){
  return Object.entries(expected||{}).every(([field,value])=>{
    const names=field.replace(/\[(\d+)\]/g,'.$1').split('.')
    return equal(value,names.reduce((obj,k)=>obj?.[k],actual))
  })
}
function argumentsOf(call){
  if(typeof call.arguments!=='string')return call.arguments??{}
  try{return JSON.parse(call.arguments)}catch{return null}
}
function compare(a,b){
  return {turn:a.turn_index===b.turn_index,name:a.name===b.name,
    path:a.path==null||a.path===b.path,arguments:equal(argumentsOf(a),argumentsOf(b))}
}
// Pair calls within each turn. Prefer exact argument matches to avoid counting
// a reordered batch as separate insertions and deletions.
export function scoreTrace(example,trace){
  const expected=example.expected_calls
  const extraCalls=trace.calls.map((call,index)=>({call,index}))
  const missingCalls=[]
  const calls=expected.map((want,index)=>{
    const choices=extraCalls.filter(x=>x.call.turn_index===want.turn_index&&x.call.name===want.name)
    const best=choices.find(x=>compare(want,x.call).arguments)??choices[0]
    if(!best){
      missingCalls.push({call:want,index})
      return {name:false,path:false,turn:false,arguments:false}
    }
    extraCalls.splice(extraCalls.indexOf(best),1)
    return compare(want,best.call)
  })
  const stateCheckpoints=(example.state_checkpoints||[]).map(({turn_index,expected_state})=>{
    const sample=trace.state_snapshots?.find(s=>s.turn_index===turn_index)
    return {turn_index,state:!!sample&&stateMatches(expected_state,sample.state)}
  })
  const state=stateMatches(example.expected_final_state,trace.final_state)&&stateCheckpoints.every(x=>x.state)
  const noToolOnSilentTurns=trace.calls.every(x=>!example.turns?.[x.turn_index]?.expect_no_tool)
  const first=Math.min(...expected.map(x=>x.turn_index))
  const noSpuriousBeforeInstruction=trace.calls.every(x=>x.turn_index>=first)
  const passed=state&&noToolOnSilentTurns&&noSpuriousBeforeInstruction&&!extraCalls.length&&
    calls.every(item=>Object.values(item).every(Boolean))
  return {passed,state,calls,stateCheckpoints,noToolOnSilentTurns,noSpuriousBeforeInstruction,
    expectedCallCount:expected.length,actualCallCount:trace.calls.length,toolSelection:calls.filter(x=>x.name).length,
    alignment:{extraCalls,missingCalls},alignmentExtraCallCount:extraCalls.length,alignmentMissingCallCount:missingCalls.length}
}
