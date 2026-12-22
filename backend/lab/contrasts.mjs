import {paired} from '../src/quality.mjs'
import {digest} from '../src/contracts.mjs'
import {scoreTrace} from '../vendor/qaa/examples/smart-cockpit/bench/evaluator/score.mjs'

// Each observation is one scenario, regardless of the number of tool calls.
// The registered primary comparison and its release criteria stay separate.
const contrasts=['AB','AC','CD','BD','AD']
const same=xs=>new Set(xs).size===1
const hit=(r,metric)=>!r.error&&r[metric]===true

// One model decision per fixture. Parallel siblings have no required order.
// Use the upstream aligner on the same multiset tested by the selection rubric.
// Arguments are checked by state and receipt assertions, not inferred here.
const calls=names=>names.toSorted().map(name=>({name,turn_index:0}))
export function toolDiagnostics(keys,details){
  const groups={}
  for(const k of keys){
    const stats=groups[k]={n:0,expected:0,actual:0,missing:0,extra:0,noTool:0,silent:0,state:0}
    for(const c of details){
      const r=c.result[k]
      if(r.error)continue
      const expected=c.expected.tools
      const names=(r.original??r.tools).map(t=>t.name)
      const result=scoreTrace({id:c.id,turns:[{expect_no_tool:!expected.length}],expected_calls:calls(expected)},
        {calls:calls(names)})
      stats.n++
      stats.expected+=result.expectedCallCount
      stats.actual+=result.actualCallCount
      stats.missing+=result.alignmentMissingCallCount
      stats.extra+=result.alignmentExtraCallCount
      if(!expected.length){
        stats.noTool++
        if(result.noToolOnSilentTurns)stats.silent++
      }
      if(!r.wrong.length)stats.state++
      const name=entry=>entry.call.name
      r.alignment={missing:result.alignment.missingCalls.map(name),extra:result.alignment.extraCalls.map(name)}
    }
  }
  return groups
}

function audit(samples,keys,plan,bundle){
  const reasons=new Set()
  const all=samples.flatMap(({rows})=>keys.map(k=>rows[k]))
  if(all.some(r=>r.error||typeof r[plan.metric]!=='boolean'))reasons.add('missing')
  if(all.some(r=>r.inputChanged||r.fixtureChanged)||bundle.replay?.different?.length)reasons.add('drift')
  if(plan.mode!=='zone'){
    if(!same(all.map(r=>r.model))||!all[0].model)reasons.add('model')
    if(!same(all.map(r=>r.schemaHash))||!all[0].schemaHash)reasons.add('schema')
    for(const {rows} of samples){
      const cells=keys.map(k=>rows[k])
      if(cells.some(r=>!r.facts||!r.inputHash||!r.user||!r.promptHash)||
        !same(cells.map(r=>digest([r.domain,r.user,r.history,r.facts,r.expected]))))reasons.add('fixture')
      if(bundle.inputs&&cells.some(r=>{
        const input=bundle.inputs[r.inputHash]
        return !input||digest([input.messages,input.schemas])!==r.inputHash||digest(input.schemas)!==r.schemaHash
      }))reasons.add('drift')
      if(rows.C&&rows.A.promptHash!==rows.C.promptHash||rows.D&&rows.B&&rows.B.promptHash!==rows.D.promptHash||
        (rows.B||rows.D)&&rows.A.promptHash===(rows.B||rows.D).promptHash)reasons.add('prompt')
    }
    if(keys.some(k=>!same(samples.map(s=>s.rows[k].promptHash))))reasons.add('prompt')
  }
  return [...reasons]
}

// Holm step-down over the pre-specified pairwise comparisons. The interaction
// is a descriptive contrast on the probability scale, not another binary test.
function adjust(tests){
  let running=0
  const ordered=Object.values(tests).sort((a,b)=>a.mcnemarExactP-b.mcnemarExactP)
  ordered.forEach((test,i)=>{
    running=Math.max(running,(ordered.length-i)*test.mcnemarExactP)
    test.holmP=Math.min(1,running)
  })
}

export function attribution(plan,bundle,items,byId){
  const keys=[...plan.arms]
  const samples=items.map(({id,domain})=>({id,domain,rows:Object.fromEntries(keys.map(k=>[k,byId.get(id+'#'+k)]))}))
  const reasons=audit(samples,keys,plan,bundle)
  const base={metric:plan.metric,n:items.length,reasons,primary:'A'+keys.at(-1),version:1}
  // Do not quietly delete incomplete cases, or award an improvement against
  // an unavailable baseline. The operational report still shows every error.
  if(reasons.length)return {...base,available:false}
  const scores=Object.fromEntries(keys.map(k=>[k,samples.map(s=>hit(s.rows[k],plan.metric))]))
  const pairs={}
  const ids=fn=>samples.filter((s,i)=>fn(i)).map(s=>s.id)
  for(const key of contrasts){
    const [l,r]=key,a=scores[l],b=scores[r]
    if(!a||!b)continue
    const stats=paired(a,b)
    pairs[key]={...stats,improved:ids(i=>!a[i]&&b[i]),regressed:ids(i=>a[i]&&!b[i]),
      unchanged:a.length-stats.wins-stats.losses}
  }
  adjust(pairs)
  const domains=Object.entries(Object.groupBy(samples,s=>s.domain)).map(([domain,rows])=>({
    domain,n:rows.length,hits:Object.fromEntries(keys.map(k=>[k,rows.filter(s=>hit(s.rows[k],plan.metric)).length]))
  }))
  const analysis={...base,available:true,pairs,domains}
  if(keys.length===4){
    const {A,B,C,D}=scores
    const changes=A.map((a,i)=>(D[i]-C[i])-(B[i]-a))
    analysis.interaction={delta:changes.reduce((sum,v)=>sum+v,0)/changes.length,
      positive:ids(i=>changes[i]>0),negative:ids(i=>changes[i]<0)}
  }
  return {...analysis,fingerprint:digest(analysis)}
}
