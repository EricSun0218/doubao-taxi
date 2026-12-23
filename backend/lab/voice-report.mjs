import {existsSync,readdirSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {stats} from '../src/quality.mjs'

// The checklist belongs to the test bench. A real trip has no targets.
export const scenarios=['weather','mail','mood','hands','legs','coffee','charge','takeout']
const delta=(later,earlier)=>Number.isFinite(later)&&Number.isFinite(earlier)&&later>=earlier?later-earlier:null
const number=x=>Number.isFinite(x)?x:null

// The public view receives numeric measurements, never speech, addresses,
// transcripts, message contents, tool arguments or arbitrary trace fields.
export function summarizeTrip(run,build){
  if(run?.synthetic!==true||run.liveRun!==true||run.provider!=='codex-live'||!run.scenarios||
    !Array.isArray(run.trace)||!run.checks||!Array.isArray(run.turns)||
    !/^[a-f0-9]{16}$/.test(run.build)||!Number.isFinite(Date.parse(run.at)))return null
  const events=type=>run.trace.filter(e=>e.type===type)
  if(!events('voice.connected').length)return null
  const reports=events('provider.receipt')
  function response(report){
    const next=reports.find(e=>e.seq>report.seq&&e.turn===report.turn)
    const group=run.trace.filter(e=>e.turn===report.turn&&e.seq>report.seq&&(!next||e.seq<next.seq))
    const ack=group.find(e=>e.type==='provider.receipt_ack')
    const voice=group.find(e=>e.type==='provider.receipt_voice')
    if(!ack||!voice)return
    const played=group.find(e=>e.type==='playback.audible'&&!e.announcement&&e.seq>=voice.seq)
    if(played)return played
    if(run.renderedResults?.includes(report.seq)&&group.some(e=>e.type==='playback.finish'&&!e.announcement&&e.seq>voice.seq))return {continuous:true}
  }
  const rows=run.turns.map((r,i)=>{
    const group=Number.isInteger(r.turn)?run.trace.filter(e=>e.turn===r.turn):[]
    const of=type=>group.find(e=>e.type===type&&!e.announcement)
    const asr=of('asr.final')?.ms,play=of('playback.start')?.ms,ack=of('tools.ack')?.ms
    const audible=of('playback.audible')?.ms
    const result=reports.filter(e=>e.turn===r.turn).map(response).filter(Boolean).at(-1)
    // firstAudioMs is measured by the audio worklet against the end of
    // synthetic speech. Use only offsets within the same monotonic clock.
    const first=number(r.firstAudioMs)
    const relative=e=>first!==null&&Number.isFinite(audible)&&Number.isFinite(e?.ms)?first+e.ms-audible:null
    return {index:i+1,scenario:Number.isInteger(r.scenario)?r.scenario:null,
      complete:r.passed===true&&Number.isFinite(audible),tools:r.calls?.length||0,replies:r.replies?.length||0,
      start:delta(play,asr),receipt:delta(ack,asr),before:Number.isFinite(play)&&play<ack,
      first,result:relative(result),toolStart:relative(group.findLast(e=>e.type==='tool.start')),
      toolFinish:relative(group.findLast(e=>e.type==='tool.result'))}
  })
  const checks=Object.values(run.checks)
  const passed=checks.filter(v=>v===true).length
  const completed=scenarios.filter((name,i)=>run.scenarios[name]===true&&rows.some(r=>r.scenario===i+1&&r.complete)).length
  const ok=run.passed===true&&!run.error&&completed===scenarios.length&&checks.length>0&&passed===checks.length&&
    rows.every(r=>r.complete&&r.replies&&r.first!==null)
  const metric=key=>stats(rows.map(r=>r[key]))
  return {at:new Date(run.at).toISOString(),build:run.build,current:run.build===build,ok,
    checkCount:checks.length,passed,reason:ok?null:run.error?'行程中断':'行程检查未通过',
    seconds:Number.isFinite(run.trace.at(-1)?.ms)?run.trace.at(-1).ms/1000:null,meters:number(run.destination?.afterMeters),
    completed,total:scenarios.length,tools:rows.reduce((n,x)=>n+x.tools,0),
    rejected:events('provider.rejected').length,waiting:events('provider.waiting').length,
    replies:rows.reduce((n,x)=>n+x.replies,0),before:rows.filter(x=>x.before).length,
    paired:rows.filter(x=>x.start!=null&&x.receipt!=null).length,latency:metric('start'),
    submitted:reports.length,confirmed:reports.filter(response).length,
    failed:events('provider.receipt_failed').length+events('provider.execution_failed').length,
    tasks:events('task.accepted').length,finished:events('task.completed').length,
    first:metric('first'),result:metric('result'),toolStart:metric('toolStart'),toolFinish:metric('toolFinish'),rows}
}

export function voiceHistory(root,build){
  if(!existsSync(root))return []
  const runs=[]
  for(const d of readdirSync(root,{withFileTypes:true})){
    if(!d.isDirectory()||!/^game-[a-z0-9-]+$/.test(d.name))continue
    for(const file of ['station.json','station-alt.json']){
      try{
        const report=summarizeTrip(JSON.parse(readFileSync(join(root,d.name,file),'utf8')),build)
        if(report)runs.push(report)
      }catch{}
    }
  }
  return runs.sort((a,b)=>b.at.localeCompare(a.at)).slice(0,8)
}
