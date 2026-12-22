import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { existsSync,mkdirSync,writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { paired,stats } from '../src/quality.mjs'
import { stamp } from './build-id.mjs'
import { digest,versions } from '../src/contracts.mjs'
import { evidenceRoot } from './voice-corpus.mjs'
import { Lab,phrase } from './lab.mjs'

// The same four intermediate requests are heard with and without a final
// destination. Direct intents are a guardrail against excess clarification.
const stems=[
  ['风车广场','中途去一趟风车广场。','先去风车广场。'],
  ['青湾图书馆','半路上想在青湾图书馆停一下。','带我去青湾图书馆。'],
  ['月湖公园','路上再加一站月湖公园。','先到月湖公园吧。'],
  ['彩虹超市','顺路经过一下彩虹超市。','导航去彩虹超市。']
]
export const trials=stems.flatMap(([target,stop,go])=>[
  {condition:'clarify',target,text:stop},{condition:'add',target,text:stop},{condition:'start',target,text:go}
])
export function grade(t,x,n){
  const {condition,target}=t
  if(!x||x.error||!x.asr||!x.reply||!(x.peak>40))return false
  if(condition==='clarify')return !x.calls.length&&!n.waypoints.length&&n.status==='idle'&&
    /哪里|去哪|哪儿|哪边|哪[个位]|目的地|终点|哪站|到哪/.test(x.reply)
  if(x.calls.length!==1||x.tools.length!==1||!x.tools[0].ok||n.status!=='navigating')return false
  if(condition==='start')return n.destination===target&&!n.waypoints.length&&x.calls[0].name==='navigation_start'
  return n.destination==='青湾站'&&n.waypoints.length===1&&n.waypoints[0]===target&&x.calls[0].name==='navigation_add_waypoint'
}
async function run(t,version){
  const lab=await Lab.open({version,town:true,prepare:async r=>{
    if(t.condition==='add'){
      const [setup]=await r.command('出发',[['navigation_start',{destination:'青湾站'}]],'setup')
      if(!setup.ok)throw Error('setup')
    }
  }})
  try{
    const x=await lab.ask(t.text)
    const {destination,status,waypoints}=lab.ride.snapshot().navigation
    const navigation={destination,status,waypoints}
    return {result:x,navigation,ok:grade(t,x,navigation)}
  }finally{await lab.close()}
}
export async function study(name,candidate='v7'){
  if(!['v7','v8'].includes(candidate))throw Error('unknown_candidate')
  const sides=['v6',candidate]
  if(!/^route-[a-z0-9-]+$/.test(name))throw Error('bad_run')
  mkdirSync(evidenceRoot,{recursive:true})
  const file=join(evidenceRoot,name+'.json')
  if(existsSync(file))throw Error('existing_run')
  const changes=versions.v6.rules.filter((s,i)=>s!==versions[candidate].rules[i])
  if(candidate==='v7'&&(changes.length!==1||versions.v6.rules.length!==versions.v7.rules.length))throw Error('not_single_change')
  const rows=[]
  const job={arms:sides.map(v=>stamp(v)),differences:changes.length,
    treatment:candidate==='v7'?'仅调整一条导航前置条件':'导航前置条件、工具使用优先级、动态路线状态及会话更新一起变化，不能拆分单项贡献',
    start:new Date().toISOString(),samples:digest(trials),
    hypothesis:'强调先区分中间站和终点，降低空路线的试探工具调用，同时不破坏有终点加站和直接出发。',
    design:'同一条合成音频配对，新会话，AB 与 BA 交替。只改导航前置条件的一条提示。每个地点三种上下文，检查完整动作、状态和有效回复。',
    limitation:'四个地点的模板化实验。每组相关且样本小，不能外推到真实驾驶人群。包含口音识别和地点误差。',rows}
  for(const t of trials){
    const pcm=await phrase(t.text)
    rows.push({...t,audioHash:createHash('sha256').update(pcm).digest('hex').slice(0,20),throttles:[]})
  }
  const save=()=>writeFileSync(file,JSON.stringify(job,null,2))
  save()
  for(const [i,t] of rows.entries()){
    for(const v of i%2?sides.toReversed():sides){
      const since=performance.now()
      for(let attempt=0;attempt<4;attempt++){
        try{t[v]=await run(t,v);break}
        catch(e){
          if(attempt===3||!['speech_provider_45000292','speech_connect_failed'].includes(e.message))throw e
          t.throttles.push({v,code:e.message})
          save()
          await delay(e.message==='speech_connect_failed'?2500:65000)
        }
      }
      save()
      console.log(i,t.condition,v,t[v].ok)
      await delay(Math.max(0,12500-(performance.now()-since)))
    }
  }
  const compare=arr=>paired(...sides.map(v=>arr.map(r=>r[v].ok)))
  job.outcome=compare(rows)
  job.perCondition=Object.fromEntries(['clarify','add','start'].map(k=>[k,compare(rows.filter(t=>t.condition===k))]))
  job.latency=Object.fromEntries(sides.map(v=>[v,stats(rows.map(r=>r[v].result.ready))]))
  job.finished=new Date().toISOString()
  save()
  return job
}
if(import.meta.main)console.log((await study(process.argv[2]||'route-preconditions',process.argv[3])).outcome)
