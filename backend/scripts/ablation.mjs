import { readFileSync,writeFileSync,existsSync } from 'node:fs'
import { join } from 'node:path'
import { digest } from '../src/contracts.mjs'
import { normalizeBatch } from '../src/doubao.mjs'
import { Ride } from '../src/ride.mjs'
import { paired } from '../src/quality.mjs'
import { corpus,prepare } from './corpus.mjs'
import { evidenceRoot,review } from './voice-corpus.mjs'
import { stamp } from './build-id.mjs'

// Fixed upstream predictions in both arms. Never create new model decisions
// from the reference answer. Evaluate predictions only after closing the ride.
export async function applyCalls({setup_calls,audio},normalize) {
  const ride=await Ride.open({town:false})
  const trace={calls:[],state_snapshots:[]}, edits=[], failures=[]
  try {
    await prepare(ride,{setup_calls})
    for(const [i,t] of audio.entries()){
      const turn=ride.startTurn(t.asr||'')
      const groups=Map.groupBy(t.calls,c=>c.batch)
      let pos=0
      const priorNames=[]
      for(const items of groups.values()){
        const raw=items.map(({name,arguments:args})=>({name,call_id:'t'+i+'-c'+(++pos),arguments:JSON.stringify(args)}))
        const calls=normalize?normalizeBatch(ride,raw,turn.utterance,priorNames):raw
        priorNames.push(...raw.map(c=>c.name))
        const receipts=await ride.batch(calls,turn)
        for(const [k,c] of calls.entries()){
          const args=JSON.parse(c.arguments)
          if(c.edits)edits.push({turn:i,name:c.name,fields:c.edits})
          if(!receipts[k].value.ok)failures.push({turn:i,name:c.name,code:receipts[k].value.code})
          trace.calls.push({turn_index:i,path:'frontend',name:c.name,arguments:args})
        }
      }
      trace.state_snapshots.push({turn_index:i,state:ride.snapshot()})
    }
    trace.final_state=ride.snapshot()
    return {trace,edits,failures}
  }finally{await ride.close()}
}
export async function ablation(group,scope='short') {
  if(!/^(?:real|short|long)-[a-z0-9-]+$/.test(group)||!['short','long','all'].includes(scope))throw Error('not_a_synthetic_run')
  const root=join(evidenceRoot,group)
  const manifest=JSON.parse(readFileSync(join(root,'manifest.json')))
  const rows=[]
  for(const c of corpus.filter(c=>manifest.cases.includes(c.id)&&(scope==='all'||(scope==='long')===c.id.startsWith('mixed_')))){
    const path=join(root,c.id+'.json')
    if(!existsSync(path))throw Error('missing_case_'+c.id)
    const {audio}=JSON.parse(readFileSync(path))
    const row={id:c.id,domain:c.domain,hash:digest(audio)}
    for(const enable of rows.length%2?[true,false]:[false,true]){
      const {trace,edits,failures}=await applyCalls({setup_calls:c.setup_calls,audio:audio||[]},enable)
      const score=review(c,trace,audio||[])
      row[enable?'b':'a']={strict:score.passed,state:score.state&&score.speech,speech:score.speech,edits,failures}
    }
    rows.push(row)
  }
  const compare=k=>paired(rows.map(r=>r.a[k]),rows.map(r=>r.b[k]))
  const result={...stamp(),group,scope,analysisHash:digest(readFileSync(new URL(import.meta.url),'utf8').replaceAll('\r','')),baselineHash:digest(manifest),sampleHash:digest(rows.map(r=>[r.id,r.hash])),
    hypothesis:'在相同语音模型决策下，类型与指代规范化能改善调用匹配和最终状态，且不增加错误操作。',
    design:'对同一合成语音记录固定 ASR、模型原始函数与批次。两组各自启动干净的 DSH 行程，仅 B 组开启参数规范化。',
    limitation:'固定后续模型决策，包含原始重试。无法还原修正回执后模型可能改变的决策，不能用于推断线上用户成功率。',
    strict:compare('strict'),state:compare('state'),rows}
  const target=join(root,'ablation-'+scope+'.json')
  if(existsSync(target)){
    const previous=JSON.parse(readFileSync(target))
    if(previous.build!==result.build||previous.analysisHash!==result.analysisHash){
      const archive=join(root,'ablation-'+scope+'-'+previous.build+'-'+(previous.analysisHash||'initial')+'.json')
      if(!existsSync(archive))writeFileSync(archive,JSON.stringify(previous,null,2))
    }
  }
  writeFileSync(target,JSON.stringify(result,null,2))
  return result
}
if(import.meta.main){
  const result=await ablation(process.argv[2]||'real-v2',process.argv[3]||'short')
  console.log('paired cases',result.rows.length,'strict',result.strict,'state',result.state)
}
