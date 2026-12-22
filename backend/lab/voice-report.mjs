import {existsSync,readdirSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {stats} from '../src/quality.mjs'

const positive=(n,max=Number.MAX_SAFE_INTEGER)=>Number.isFinite(n)&&n>=0&&n<=max?n:null
// Only an explicitly synthetic run, not a player journal, can feed these
// charts. Never return utterances, raw events, tool arguments or notices.
export function summarizeTrip(run,build){
  if(run?.synthetic!==true||!Array.isArray(run.trace)||!Array.isArray(run.checks)||!Array.isArray(run.turns)||
    !/^[a-f0-9]{16}$/.test(run.build)||!Number.isFinite(Date.parse(run.time)))return null
  const trace=run.trace
  const events=type=>trace.filter(e=>e.type===type)
  const live=events('voice.connected')
  if(!live.length||!live.every(e=>e.provider==='codex-live'))return null
  const completed=events('fare.satisfied')
  const receipts=Array.isArray(run.receipts)?run.receipts:[]
  const deliveries=events('provider.receipt')
  const missing=deliveries.filter((e,i)=>{
    const group=trace.filter(t=>t.turn===e.turn&&t.seq>e.seq&&(!deliveries[i+1]||t.seq<deliveries[i+1].seq))
    const speech=group.find(t=>t.type==='provider.receipt_voice')
    return !group.some(t=>t.type==='provider.receipt_ack')||!speech||
      !group.some(t=>t.type==='playback.start'&&!t.announcement&&t.seq>=speech.seq&&
        receipts.some(a=>a.turn===e.turn&&a.id===t.id&&!a.pending&&!a.announcement&&a.peak>40&&a.bytes>500))
  })
  const rows=run.turns.map((r,i)=>{
    const done=completed.find(e=>e.index===i+1)
    const group=done?trace.filter(e=>e.turn===done.turn):[]
    const of=type=>group.find(e=>e.type===type&&!e.announcement)
    const asr=of('asr.final')?.ms,play=of('playback.start')?.ms,ack=of('tools.ack')?.ms
    const audio=done?receipts.filter(a=>a.turn===done.turn&&a.peak>40&&a.bytes>500):[]
    const first=audio.find(a=>!a.announcement)
    // Match a result to the audio actually played. A handoff acknowledgment
    // or the first "I'll check" is insufficient for a completed answer.
    const result=audio.find(a=>{
      const event=group.find(e=>e.type==='playback.start'&&e.id===a.id)
      const notice=a.announcement&&['咖啡店','新闻'].includes(a.kind)&&trace.some(e=>
        e.type==='notice.sent'&&e.kind===a.kind&&e.seq>done.seq&&e.seq<event?.seq)
      return event&&event.seq>done.seq&&(notice||!a.announcement&&!a.pending&&
        group.some(e=>e.type==='provider.receipt_voice'&&e.seq<event.seq))
    })
    const afterInput=t=>Number.isFinite(r.inputEnd)&&Number.isFinite(t)?positive(t-r.inputEnd):null
    return {index:i+1,complete:!!done,tools:Array.isArray(r.calls)?r.calls.length:0,
      replies:Array.isArray(r.replies)?r.replies.length:0,
      start:done?positive(play-asr):null,receipt:done?positive(ack-asr):null,
      before:!!done&&Number.isFinite(play)&&Number.isFinite(ack)&&play<ack,
      first:afterInput(first?.firstMs),result:afterInput(result?.firstMs),satisfied:afterInput(done?.clientMs),
      toolStart:afterInput(group.findLast(e=>e.type==='tool.start')?.clientMs),
      toolFinish:afterInput(group.findLast(e=>e.type==='tool.result')?.clientMs)}
  })
  const passed=run.checks.filter(c=>c.ok===true).length
  const failedCheck=run.checks.find(c=>!c.ok)?.key
  const incomplete=run.error?({
    announcement_timeout:'结果播报超时',speech_disconnected:'实时语音断开',game_socket:'行程连接中断',
    timeout_voice_start:'语音连接超时',codex_timeout:'语音连接超时'
  })[run.error]||(/^timeout_card_\d+$/.test(run.error)?'需求等待超时':'行程未跑完'):null
  const reason=incomplete||({
    'delivery-confirmed':'有工具结果未匹配到独立音频',
    'handoffs-current':'委托被退回或执行失败',
    'background-results':'后台任务或播报次数不符'
  })[failedCheck]||(failedCheck?'行程检查未通过':null)
  const metric=key=>stats(rows.map(r=>r[key]))
  return {at:new Date(run.time).toISOString(),build:run.build,current:run.build===build,
    ok:run.passed===true&&rows.length===11&&rows.every(r=>r.complete&&r.replies)&&passed===run.checks.length&&passed>0,
    checkCount:run.checks.length,passed,reason,seconds:positive(run.result?.elapsed),meters:positive(run.result?.meters),
    completed:rows.filter(x=>x.complete).length,tools:rows.reduce((n,x)=>n+x.tools,0),
    rejected:events('provider.rejected').length,waiting:events('provider.waiting').length,
    replies:rows.reduce((n,x)=>n+x.replies,0),before:rows.filter(x=>x.before).length,
    paired:rows.filter(x=>x.start!=null&&x.receipt!=null).length,latency:metric('start'),
    submitted:deliveries.length,confirmed:deliveries.length-missing.length,
    failed:events('provider.receipt_failed').length+events('provider.execution_failed').length,
    tasks:events('task.accepted').length,finished:events('task.completed').length,
    first:metric('first'),result:metric('result'),satisfied:metric('satisfied'),
    toolStart:metric('toolStart'),toolFinish:metric('toolFinish'),rows}
}

export function voiceHistory(root,build){
  if(!existsSync(root))return []
  const runs=[]
  for(const d of readdirSync(root,{withFileTypes:true})){
    if(!d.isDirectory()||!/^game-codex-[a-z0-9-]+$/.test(d.name))continue
    try{
      const raw=JSON.parse(readFileSync(join(root,d.name,'station.json'),'utf8'))
      const report=summarizeTrip(raw,build)
      if(report)runs.push(report)
    }catch{}
  }
  return runs.sort((a,b)=>b.at.localeCompare(a.at)).slice(0,8)
}
