import { readFileSync,existsSync } from 'node:fs'
import {voiceHistory} from '../lab/voice-report.mjs'
import {stamp} from '../scripts/build-id.mjs'
import {clientBuild} from '../../web/revision.mjs'
import { join } from 'node:path'
import { privateRoot } from './profile.mjs'
import { replay } from './trace.mjs'
import { digest,prompt,versions } from './contracts.mjs'

const select=(source,keys)=>Object.fromEntries(keys.filter(k=>source?.[k]!==undefined).map(k=>[k,source[k]]))
const count=s=>select(s,['count','passed','checks'])
const group=g=>select(g,['n','passes','rate','ci95'])
const pair=x=>x?{a:group(x.a),b:group(x.b),...select(x,['wins','losses','delta','mcnemarExactP'])}:null
const breakdown=summary=>{
  const group=k=>select(k,['n','raw','effective','selection','missing','extra','arguments','noAudio'])
  return {all:group(summary.all),short:group(summary.short),long:group(summary.long),
    tool:group(summary.tool),silent:group(summary.silent),retries:summary.retries,
    edits:summary.edits.slice(0,12).map(row=>select(row,['id','n']))}
}
const bench=r=>select(r,['count','turns','asr','replied','silent','passed','effective','state','speech','firstAudio','firstText','release'])
export const releases=()=>Object.entries(versions).map(([id,v])=>({id,description:v.delta,hash:digest(prompt({version:id}))}))

let running
function localReport(r){
  if(!r||r.liveRun!==false||!r.build)return null
  // Compare the two sides of the build separately. A prompt label can stay
  // unchanged while the audio worklet, simulator or tool schemas change.
  running??={...stamp(),clientBuild:clientBuild()}
  const matches=x=>x.build===running.build&&x.clientBuild===running.clientBuild
  const sampleKeys=['id','version','build','clientBuild','at','ok','hold','start','sample','receipt','fromSpeech']
  return {current:matches(r)&&r.version===running.version&&r.toolHash===running.toolHash&&r.promptHash===running.promptHash,
    ...select(r,['id','at','version','build','clientBuild','ok','tools','services']),
    backend:count(r.backend),client:count(r.client),vendor:count(r.vendor),
    execution:select(r.execution,['count','passed','turns','calls','noTool','checkpoints']),
    direct:count(r.direct),paired:select(r.paired,['n','baseline','variant','wins','losses']),
    media:select(r.media,['ok','openingFrames','sent','during','blockMs','rendered','finished','playoutBlockMs','muted']),
    cabin:select(r.cabin,['ok','views','sizes']),
    conversation:select(r.conversation,['ok','busyMail','idleMail','quietWindowMs']),
    game:select(r.game,['runs','variants','departed','erased','ok']),
    samples:(Array.isArray(r.samples)?r.samples:[]).map(s=>({...select(s,sampleKeys),current:matches(s)}))}
}

// Serve only aggregate, synthetic-test measurements. Raw conversations, task
// inputs, skill bodies, file paths, and private settings never cross this API.
export function evidenceReport(root=join(privateRoot,'..','evidence')){
  const read=file=>{
    const path=join(root,file+'.json')
    if(!existsSync(path))return null
    try{return JSON.parse(readFileSync(path))}catch{return null}
  }
  const g=read('audit')||read('gate')
  const local=localReport(read('local-check'))
  const runtime=localReport(read('runtime-check'))
  const liveTrips=voiceHistory(root,stamp().build)
  if(!g?.jd?.rows||!g.live?.groupSummary)return local||runtime||liveTrips.length?{local,liveTrips,runtime}:null
  const speech=read('speech-terms')?.result
  const route=read('route-phase')
  const terms=read('route-preconditions')
  return {
    local,liveTrips,runtime,...select(g,['at','status','gates','version','build','promptHash','toolHash','voiceModel','model']),
    tests:count(g.tests),vendor:count(g.vendor),
    execution:select(g.execution,['cases','passed','turns','noTool','calls','checkpoints','dispatchMs']),
    direct:select(g.direct,['cases','passed']),trips:count(g.trips),zones:count(g.zones),
    jd:{...count(g.jd),rows:g.jd.rows.map(row=>select(row,['id','passed','checks','bargeMs'])),
      metrics:select(g.jd.metrics,['firstAudio','firstText','ready','toolMs','calls','voiceTokens','planInput','planOutput','barge'])},
    intervention:pair(g.mechanism.outcome),
    routes:route?.outcome?{candidate:pair(terms?.outcome),outcome:pair(route.outcome),
      latency:select(route.latency,['v6','v8']),clarify:pair(route.perCondition?.clarify)}:null,
    paired:g.paired.map(p=>({group:p.group,strict:pair(p.strict),state:pair(p.state)})),
    judge:select(g.panel,['count','positive','unavailable','hard','rubricHash','model']),
    live:{original:bench(g.live.original),latest:bench(g.live.latest),
      byTurn:g.live.byTurn?{first:breakdown(g.live.byTurn.original),latest:breakdown(g.live.byTurn.latest)}:null,
      recovered:g.live.recovered.length,remaining:g.live.unresolved.length,
      groups:g.live.groupSummary.map(s=>({...select(s,['group','version','build','planned']),...bench(s)}))},
    speech:speech?{term:pair(speech.term),a:speech.a.ready,b:speech.b.ready}:null
  }
}

// State is projected from authoritative deltas. A successful lookup has no
// write diff and cannot become a vehicle change just because an agent spoke.
export function inspect(trace,to=Infinity){
  const last=Number.isSafeInteger(to)&&to>0?to:Infinity
  const {state:final}=replay(trace,last)
  const events=[],turns=[],ambient=[],state={},byTurn=new Map(),jobs=new Map()
  let current=null
  for(const e of trace.events){
    if(e.seq>last)break
    events.push(e)
    if(e.type==='turn'){
      current={turn:e.turn,seq:e.seq,source:e.source,ms:e.ms,private:e.private,characters:e.characters,
        tools:[],changes:[],timeline:[],normalize:[],blocking:[],tasks:[]}
      turns.push(current)
      byTurn.set(e.turn,current)
    }
    const turn=e.type==='state'?byTurn.get(e.turn):byTurn.get(e.turn)||jobs.get(e.id)||current
    if(e.type==='state'){
      for(const [field,value] of Object.entries(e.delta)){
        if(current&&state[field]!==value){
          const diff={field,from:state[field],to:value,seq:e.seq}
          if(turn){
            turn.changes.push(diff)
            const operation=turn.tools.at(-1)
            if(operation&&operation.ok===undefined)operation.changes.push(diff)
          }else ambient.push(diff)
        }
        state[field]=value
      }
    }
    if(!turn)continue
    const seq=e.seq
    if(e.type==='tool.start'){
      turn.tools.push({name:e.name,args:e.args,batch:e.batch,seq,changes:[]})
    }else if(e.type==='tool.result'){
      let op=turn.tools.find(s=>s.name===e.name&&s.batch===e.batch&&s.ok===undefined)
      if(!op){op={name:e.name,batch:e.batch,seq,changes:[]};turn.tools.push(op)}
      Object.assign(op,select(e,['ok','code','durationMs','version']))
    }else if(e.type==='asr.final'){
      turn.recognized=e.ms
    }else if(e.type==='tool.normalized'){
      turn.normalize.push(select(e,['seq','name','fields','from','to','types','reason']))
    }else if(e.type==='output.blocked'){
      turn.blocking.push({seq,reason:e.reason})
    }else if(e.type==='task.accepted'||e.type==='task.updated'){
      jobs.set(e.id,turn)
      turn.tasks.push({id:e.id,rev:e.rev,kind:e.goal?.kind})
    }
    if(!e.announcement&&e.type==='playback.start'&&turn.recognized!=null&&turn.playbackMs===undefined)
      turn.playbackMs=e.ms-turn.recognized
    if(!e.announcement&&e.type==='playback.audible'&&turn.recognized!=null&&turn.sampleMs===undefined)
      turn.sampleMs=e.ms-turn.recognized
    if(!e.announcement&&['response.first_text','response.first_audio','instrument.ready','audio.ready','playback.start','playback.audible','playback.finish','provider.segment','provider.coalesced','provider.handoff','provider.accepted','provider.revised','privacy.request','provider.receipt','provider.receipt_ack','provider.receipt_voice','provider.receipt_failed','provider.execution_failed','provider.delayed','provider.waiting','provider.bound','provider.rejected','provider.finished','tool.start','tools.ack','audio.interrupt','output.blocked','safety.simulation','task.completed','task.failed'].includes(e.type))
      turn.timeline.push({seq,type:e.type,ms:e.ms-(e.precommitMs||0)-(turn.recognized??turn.ms),
        ...e.type==='provider.segment'?select(e,['matched','startMs','endMs','offsetMs']):
          e.type==='provider.receipt_ack'||e.type==='provider.receipt_voice'?select(e,['latencyMs']):
          ['provider.rejected','provider.receipt_failed','provider.execution_failed'].includes(e.type)?select(e,['reason','name','code']):e.type==='provider.bound'?select(e,['from','mode','queryOnly']):{}})
  }
  return {id:trace.id,events,turns,ambient,final}
}
