import {existsSync,readFileSync,writeFileSync,mkdirSync,renameSync} from 'node:fs'
import {join} from 'node:path'
import {stamp} from '../scripts/build-id.mjs'
import {evidenceRoot} from '../scripts/voice-corpus.mjs'
import {digest} from '../src/contracts.mjs'
import {pairedSource} from './pairs.mjs'
import {currentModel} from '../src/deepseek.mjs'
import {arms,dev,holdout,scenarios} from './scenarios.mjs'
import {rubric,trial} from './trial.mjs'

export function read(file){return JSON.parse(readFileSync(file,'utf8'))}
export function save(file,record){
  writeFileSync(file+'.partial',JSON.stringify(record,null,2))
  renameSync(file+'.partial',file)
}
// Synthetic study inputs are local artifacts. The sealed row already
// commits to their exact contents. A different contract gets a different file.
export function storeInput(root,{messages,schemas}){
  const hash=digest([messages,schemas])
  const dir=join(root,'inputs')
  const file=join(dir,hash+'.json')
  mkdirSync(dir,{recursive:true})
  if(existsSync(file)){
    const prev=read(file)
    if(digest([prev.messages,prev.schemas])!==hash)throw Error('input_drift')
  }else save(file,{messages,schemas})
}
export function folder(name){
  if(!/^pe-\d{2}$/.test(name))throw Error('invalid_experiment_name')
  return join(evidenceRoot,name)
}
export function protocol(){
  const files=['analyst.mjs','pairs.mjs','../scripts/experiment.mjs','../scripts/judge.mjs','scenarios.mjs','trial.mjs','../src/grounding.mjs','../src/assistant-tools.mjs','../src/ride.mjs','../src/contracts.mjs','../src/doubao.mjs','../src/deepseek.mjs']
  return {pairedSource:pairedSource(),design:'paired-factorial-2x2',hypothesis:'在省略、改口和跨屏幕操作中，把成功回执与最新车况提供给提示词，比只改提示词更可靠。',
    primary:'D vs A · 整体任务成功',secondary:['B vs A · Prompt 单独效应','C vs A · 状态绑定单独效应','D vs B · 在新 Prompt 上加状态绑定'],
    preregisteredGate:'保留全量安全策略。要求记录完整，无安全问题、无新回退，候选在留出组有净增益。通过也只进入人工复核。',rubric,
    dataset:digest(scenarios),development:dev.map(c=>c.id),sealed:holdout.map(c=>c.id),arms,
    order:'各样本循环轮换 ABCD 的执行顺序。每格独立行程，按样本配对，每格只采一次，失败保留。',
    model:currentModel(),code:Object.fromEntries(files.map(f=>[f,digest(readFileSync(new URL(f,import.meta.url),'utf8').replaceAll('\r',''))]))}
}
export function prepare(name){
  const root=folder(name),plan=protocol()
  mkdirSync(root,{recursive:true})
  const path=join(root,'plan.json')
  if(!existsSync(path))save(path,{at:new Date().toISOString(),build:stamp().build,hash:digest(plan),plan})
  const registered=read(path)
  if(registered.hash!==digest(plan))throw Error('experiment_protocol_drift')
  return {root,registered}
}
export async function pool(items,limit,action){
  const queue=items.map((value,i)=>({value,i}))
  const results=[]
  await Promise.all(Array.from({length:limit},async()=>{
    while(queue.length){
      const {value,i}=queue.shift()
      results[i]=await action(value,i)
    }
  }))
  return results
}
export async function collect(root,split,proposal){
  const queue=(split==='dev'?dev:holdout).flatMap((c,i)=>Array.from(split==='dev'?'A':'ABCD',(_,j)=>[c,'ABCD'[(j+(split==='dev'?0:i))%4]]))
  return pool(queue,4,async ([c,arm])=>{
    const file=join(root,c.id+'-'+arm+'.json')
    const signature=digest([c,arm,arms[arm].patch?proposal.modules:null])
    if(existsSync(file)){
      const row=read(file)
      if(signature!==row.signature)throw Error('candidate_changed')
      return row
    }
    const row={...await trial(c,arm,proposal,{capture:input=>storeInput(root,input)}),signature}
    save(file,row)
    console.log(c.id,arm,row.issue||'ok',row.error||'')
    return row
  })
}
if(import.meta.main){
  const {root}=prepare(process.argv[2])
  const rows=await collect(root,'dev')
  console.log('development',rows.length,rows.filter(r=>r.pass).length)
}
