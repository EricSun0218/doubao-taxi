import {scoreTrace} from '../vendor/qaa/examples/smart-cockpit/bench/evaluator/score.mjs'

// Score isolated decisions with the same comparison function as the
// whole-case evaluator. State assertions still belong to the whole case.
const counter=()=>({n:0,raw:0,effective:0,selection:0,missing:0,extra:0,arguments:0,noAudio:0})
export function decisions(cases,rows){
  const measurements={all:counter(),short:counter(),long:counter(),silent:counter(),tool:counter()}
  const index=new Map(rows.map(r=>[r.id,r]))
  const changes=new Map()
  let retries=0
  for(const c of cases){
    const r=index.get(c.id)
    retries+=r?.transport?.length||0
    for(const event of r?.events||[]){
      if(event.type!=='tool.normalized')continue
      for(const field of new Set(event.fields)){
        const id=event.name+'.'+field
        changes.set(id,(changes.get(id)||0)+1)
      }
    }
    for(const [i] of c.turns.entries()){
      const expected=c.expected_calls.filter(r=>r.turn_index===i)
      const a=r?.audio?.[i]
      const score=calls=>scoreTrace({id:c.id,expected_calls:expected},{calls:calls.map(x=>({...x,turn_index:i,path:'frontend'}))})
      const raw=score(a?.calls||[]),eff=score(a?.effective||[])
      for(const name of ['all',c.turns.length===50?'long':'short',expected.length?'tool':'silent']){
        const k=measurements[name]
        k.n++
        if(!a||a.error||!a.asr||!a.audio||a.peak<=40){k.noAudio++;continue}
        if(raw.passed)k.raw++
        if(eff.passed)k.effective++
        if(raw.alignmentMissingCallCount)k.missing++
        else if(raw.alignmentExtraCallCount)k.extra++
        else if(raw.toolSelection!==expected.length)k.selection++
        else if(!raw.passed)k.arguments++
      }
    }
  }
  return {...measurements,retries,edits:[...changes].map(([id,n])=>({id,n})).sort((a,b)=>b.n-a.n)}
}
