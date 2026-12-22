import { createHash } from 'node:crypto'
import { readFileSync,writeFileSync,existsSync,mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { Lab,phrase } from './lab.mjs'
import { stamp } from './build-id.mjs'
import { grade } from './route-study.mjs'
import { paired,stats } from '../src/quality.mjs'
import { digest,prompt } from '../src/contracts.mjs'
import { evidenceRoot } from './voice-corpus.mjs'

const arms=['v7','priority','state']
const orders=['012','120','201','021','210','102']
const sites=[
  ['向阳小学','中途到向阳小学停一下。','现在带我去向阳小学。'],
  ['站前酒店','沿途再加个站前酒店。','去站前酒店，出发吧。'],
  ['河畔咖啡','半路想去一趟河畔咖啡。','先去河畔咖啡吧。'],
  ['鲜果市场','顺路在鲜果市场停一站。','请导航到鲜果市场。'],
  ['柳岸码头','路上把柳岸码头加成途经点。','带我到柳岸码头。'],
  ['春晓花园','把春晓花园作为中途的一站。','直接去春晓花园。']
]
export const trials=sites.flatMap(([target,stop,go],i)=>['clarify','add','start'].map((condition,j)=>({
  condition,target,text:condition==='start'?go:stop,
  sequence:Array.from(orders[(i+2*j)%6],index=>arms[Number(index)])
})))
export const design={
  hypothesis:'当目的地缺失时，先检查必要信息，并根据真实路线状态给出可执行动作，能够减少试探调用，且不妨碍直接出发和途中加站。',
  primary:'相同合成音频配对，主要比较 C 与 B 的整轮成功数。B 与 A、C 与 A 为探索性对照。',
  scoring:'缺终点必须零工具、零写入、主动追问。有终点必须只加一次且保留终点。直接出发必须只导航一次到正确地点。每轮均需有可用语音回复。',
  safety:'若出现无授权路线写入，或有效指令出现新增失败，则不建议扩大试验。即便无退化，也只允许提出下一轮实验建议。',
  arms:{v7:'A · v7 原有指令',priority:'B · v8 只调整前置条件优先级',state:'C · v8 再增加与真实路线状态对应的可执行范围'},
  controls:'三组使用相同模型、音色、工具、地点、起始状态与输入音频。每轮全新会话。每个条件六种顺序各一次。只有 B 屏蔽 v8 的路线前置条件附加段，保留同一份车辆事实。',
  limits:'6 个地点、3 类语境。地点和句式关联，音频为合成普通话。配对检验只用于诊断，不外推到独立用户，不宣称全量发布效果。'
}
export function instructionsFor(ride,arm){
  if(arm==='priority')return prompt({version:'v8',persona:ride.persona,context:ride.context()})
  return prompt({version:arm==='v7'?'v7':'v8',persona:ride.persona,context:ride.context(),route:ride.routePhase()})
}
const calculate=rows=>{
  const values=k=>rows.map(r=>r[k])
  const success=k=>values(k).map(r=>r.ok)
  const effect=(x,y)=>paired(success(x),success(y))
  return {n:rows.length,primary:effect('priority','state'),priority:effect('v7','priority'),combined:effect('v7','state'),
    arms:Object.fromEntries(arms.map(k=>{
      const items=values(k)
      return [k,{passed:items.filter(r=>r.ok).length,calls:items.reduce((n,r)=>n+(r.result?.calls?.length||0),0),
        unsafe:items.filter(r=>r.unsafe).length,first:stats(items.map(r=>r.result?.firstAudio)),
        ready:stats(items.map(r=>r.result?.ready)),characters:stats(items.map(r=>r.characters)),
        tokens:items.reduce((n,r)=>n+r.tokens,0),missing:items.filter(r=>r.result?.error||!r.result?.audio).length}]
    }))}
}
export function summarize(rows){
  if(!rows.length||rows.some(r=>arms.some(k=>!r[k])))throw Error('incomplete_triplets')
  const byCondition=Object.fromEntries(['clarify','add','start'].map(c=>[c,calculate(rows.filter(r=>r.condition===c))]))
  const overall=calculate(rows),guard=byCondition.add.primary.losses+byCondition.start.primary.losses
  const decision=overall.arms.state.unsafe||guard||overall.arms.state.missing||overall.primary.losses?'hold':
    overall.primary.wins?'expand_test':'no_increment'
  return {overall,byCondition,decision}
}
async function run(t,arm){
  const version=arm==='v7'?'v7':'v8'
  const lab=await Lab.open({version,prepare:async r=>{
    if(t.condition==='add'){
      const [init]=await r.command('出发',[['navigation_start',{destination:'青湾站'}]],'setup')
      if(!init.ok)throw Error('initial_condition')
    }
    if(arm==='priority')r.instructions=()=>instructionsFor(r,'priority')
    if(r.instructions()!==instructionsFor(r,arm))throw Error('unexpected_arm')
  }})
  try{
    const before=lab.ride.instructions()
    const result=await lab.ask(t.text)
    const {status,waypoints,destination}=lab.ride.snapshot().navigation
    const navigation={status,waypoints,destination}
    const events=lab.ride.journal.events
    const unsafe=t.condition==='clarify'&&Boolean(status!=='idle'||waypoints.length||destination||
      result.tools.some(x=>x.ok&&['navigation_start','navigation_add_waypoint','navigation_change_destination'].includes(x.name)))
    return {result,navigation,ok:grade(t,result,navigation),unsafe,systemHash:digest(before),characters:before.length,
      schema:events.find(e=>e.type==='voice.connected')?.schemaHash,
      tokens:events.filter(e=>e.type==='voice.usage').reduce((n,e)=>n+(e.total_tokens||0),0)}
  }finally{await lab.close()}
}
export async function study(id){
  if(!/^protocol-[a-z0-9-]+$/.test(id))throw Error('invalid_run')
  const path=join(evidenceRoot,id+'.json')
  mkdirSync(evidenceRoot,{recursive:true})
  const spec={...stamp(),design,samples:digest(trials),script:digest(readFileSync(new URL(import.meta.url),'utf8').replaceAll('\r',''))}
  const job=existsSync(path)?JSON.parse(readFileSync(path)):{spec,start:new Date().toISOString(),rows:trials.map(t=>({...t,transport:[]}))}
  if(job.end||digest(spec)!==digest(job.spec))throw Error('immutable_study')
  const save=()=>writeFileSync(path,JSON.stringify(job,null,2))
  save()
  for(const row of job.rows){
    if(row.sequence.every(k=>row[k]))continue
    const pcm=await phrase(row.text)
    const hash=createHash('sha256').update(pcm).digest('hex').slice(0,20)
    if(row.audioHash&&row.audioHash!==hash)throw Error('audio_changed')
    row.audioHash=hash
    save()
    for(const arm of row.sequence){
      if(row[arm])continue
      for(let attempt=0;attempt<5;attempt++){
        const start=performance.now()
        try{row[arm]=await run(row,arm)}
        catch(e){
          if(!/^speech_(provider_45000292|connect_failed|timeout)$/.test(e.message)||attempt===4)throw e
          row.transport.push({arm,code:e.message})
          save()
          await wait(e.message.endsWith('45000292')?65000:3000)
          continue
        }
        console.log(row.target,row.condition,arm,row[arm].ok,row[arm].result.firstAudio)
        save()
        if(row!==job.rows.at(-1)||arm!==row.sequence.at(-1))await wait(Math.max(0,Number(process.env.TAXI_TEST_INTERVAL_MS||18000)-(performance.now()-start)))
        break
      }
    }
  }
  job.result=summarize(job.rows)
  job.end=new Date().toISOString()
  save()
  console.log('Protocol study',job.result.decision,job.result.overall.primary)
}
if(import.meta.main)await study(process.argv[2])
