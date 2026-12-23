import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { privateRoot } from './profile.mjs'
import { digest,versions,productionVersion,protectedText } from './contracts.mjs'
import { releaseEvidence } from '../lab/versions.mjs'

export const labels=['正确','语音识别','意图理解','上下文继承','工具参数','执行失败','越权','错误承诺','表达','时延']
export function quantile(values,p) {
  const xs=values.filter(Number.isFinite).sort((a,b)=>a-b)
  return xs.length?xs[Math.max(0,Math.ceil(xs.length*p)-1)]:null
}
export function stats(values){
  return {count:values.filter(Number.isFinite).length,p50:quantile(values,.5),p95:quantile(values,.95)}
}
export function wilson(success,n) {
  if(!n)return null
  const z=1.95996398454, p=success/n
  const center=p+z*z/(2*n),half=z*Math.sqrt((p*(1-p)+z*z/(4*n))/n)
  return [Math.max(0,(center-half)/(1+z*z/n)),Math.min(1,(center+half)/(1+z*z/n))]
}
export function paired(a,b) {
  if(!a.length||a.length!==b.length)throw Error('unpaired_experiment')
  const wins=a.filter((x,i)=>!x&&b[i]).length
  const losses=a.filter((x,i)=>x&&!b[i]).length
  const n=wins+losses
  let probability=2**-n,sum=probability
  for(let k=1;k<=Math.min(wins,losses);k++){
    probability=probability*(n-k+1)/k
    sum+=probability
  }
  const group=xs=>{
    const passes=xs.filter(Boolean).length
    return {n:xs.length,passes,rate:passes/xs.length,ci95:wilson(passes,xs.length)}
  }
  return {a:group(a),b:group(b),wins,losses,delta:(wins-losses)/a.length,
    mcnemarExactP:Math.min(1,2*sum)}
}
export function metrics(events){
  const get=type=>events.filter(e=>e.type===type)
  // A turn can acknowledge the driver and speak again after a tool receipt.
  // Only the first event of each kind belongs to the per-turn latency sample.
  const first=new Map(['response.first_text','response.first_audio','audio.ready'].map(type=>
    [type,{turns:new Set(),values:[]}]))
  const timings=type=>stats(first.get(type)?.values??get(type).filter(e=>!e.announcement).map(e=>e.latencyMs))
  const sum=(type,key)=>get(type).reduce((n,e)=>n+(e[key]||0),0)
  const tools=get('tool.result')
  const played=new Set(),samples=new Set(),firstSample=[]
  const starts=new Map(),audible=[],packets=new Map(),released=[],timingsByTurn=new Map(),lead=[]
  const finishSample=()=>{
    for(const {start,ack} of timingsByTurn.values())if(Number.isFinite(start)&&Number.isFinite(ack))lead.push(ack-start)
    timingsByTurn.clear()
  }
  for(const event of events){
    if(event.type==='session.open'){
      starts.clear();played.clear();samples.clear();packets.clear();finishSample()
      for(const series of first.values())series.turns.clear()
    }
    if(!event.announcement){
      const series=first.get(event.type)
      if(series&&event.turn!=null&&!series.turns.has(event.turn)){
        series.turns.add(event.turn)
        series.values.push(event.latencyMs)
      }
      if(event.type==='response.first_audio')packets.set(event.id??event.turn,event.ms-(event.precommitMs||0))
      if(event.type==='audio.ready'){
        const received=packets.get(event.id)??packets.get(event.turn)
        if(Number.isFinite(received))released.push(event.ms-received)
      }
      if(event.type==='playback.start'||event.type==='tools.ack'){
        const pair=timingsByTurn.get(event.turn)||{}
        if(event.type==='playback.start')pair.start??=event.ms
        else pair.ack??=event.ms
        timingsByTurn.set(event.turn,pair)
      }
    }
    if(event.type==='asr.final')starts.set(event.turn,event.ms)
    if(event.type==='playback.audible'&&!event.announcement&&starts.has(event.turn)&&!samples.has(event.turn)){
      firstSample.push(event.ms-starts.get(event.turn))
      samples.add(event.turn)
    }
    if(event.type==='playback.start'&&!event.announcement&&starts.has(event.turn)&&!played.has(event.turn)){
      audible.push(event.ms-starts.get(event.turn))
      played.add(event.turn)
    }
  }
  finishSample()
  return {turns:get('turn').length,toolCount:tools.length,toolOk:tools.filter(e=>e.ok).length,
    firstPacketHoldMs:stats(released),playbackLeadMs:stats(lead),beforeReceipt:lead.filter(ms=>ms>0).length,
    simulatedRisk:get('safety.simulation').length,
    errors:tools.filter(e=>!e.ok).map(e=>({turn:e.turn,code:e.code,name:e.name})),
    firstText:timings('response.first_text'),firstAudio:timings('response.first_audio'),
    audible:stats(audible),firstNonSilentMs:stats(firstSample),normalized:get('tool.normalized').length,deduplicated:get('tool.deduplicated').length,
    inputs:get('asr.final').length,voiceTurns:get('turn').filter(e=>e.source==='voice').length,
    instrument:timings('instrument.ready'),ready:timings('audio.ready'),toolMs:stats(tools.map(e=>e.durationMs)),
    barge:timings('vad.onset'),suppressed:get('output.blocked').length,interruptions:get('audio.interrupt').length,
    calls:get('deepseek.request').length,reconnects:get('voice.retry').length,voiceTokens:sum('voice.usage','total_tokens'),
    planInput:sum('deepseek.usage','inputTokens'),planOutput:sum('deepseek.usage','outputTokens'),
    cacheRead:sum('deepseek.usage','cacheReadTokens'),cacheWrite:sum('deepseek.usage','cacheWriteTokens')}
}

// Rollout decisions are per driver, sticky for the current trip. Only prompt
// revisions are changed. Safety policy is outside the experiment.
export class QualityStore {
  constructor({root=privateRoot,persistent=false}={}){
    if(persistent)mkdirSync(root,{recursive:true})
    this.db=new DatabaseSync(persistent?join(root,'quality.sqlite'):':memory:')
    this.db.exec('CREATE TABLE IF NOT EXISTS release (id INTEGER PRIMARY KEY, stamp INTEGER, stable TEXT, candidate TEXT, pct INTEGER);'+
      'CREATE TABLE IF NOT EXISTS trace (id TEXT PRIMARY KEY, stamp INTEGER, version TEXT, events TEXT);'+
      'CREATE TABLE IF NOT EXISTS feedback (traceId TEXT, turn INTEGER, label TEXT, stamp INTEGER, PRIMARY KEY(traceId,turn));')
    this.db.exec('CREATE TABLE IF NOT EXISTS calibration (fingerprint TEXT, sample TEXT, label TEXT, stamp INTEGER, PRIMARY KEY(fingerprint,sample))')
    this.db.exec('CREATE TABLE IF NOT EXISTS prompt_revision (id TEXT PRIMARY KEY,created INTEGER,source TEXT NOT NULL,signature TEXT NOT NULL,base TEXT NOT NULL,rules TEXT NOT NULL,note TEXT NOT NULL)')
    const release=this.current()
    // Only advance the untouched factory record. A user-selected rollout
    // (including an explicit rollback) takes precedence across upgrades.
    if(!release||release.id===1&&release.stable===release.candidate&&release.stable!==productionVersion&&release.pct===0)
      this.rollout({stable:productionVersion,candidate:productionVersion,pct:0})
  }
  current(){return this.db.prepare('SELECT * FROM release ORDER BY id DESC LIMIT 1').get()}
  choose(driver){
    const {stable,candidate,pct}=this.current()
    const bucket=parseInt(digest(['release',driver]).slice(0,8),16)%100
    return bucket<pct?candidate:stable
  }
  revision(id){
    if(Object.hasOwn(versions,id))return {id,base:id,rules:[]}
    if(typeof id!=='string'||!/^p-[0-9a-f]{16}$/.test(id))throw Error('invalid_release')
    const row=this.db.prepare('SELECT * FROM prompt_revision WHERE id=?').get(id)
    if(!row||!Object.hasOwn(versions,row.base))throw Error('invalid_release')
    const rules=JSON.parse(row.rules)
    if(id!=='p-'+digest([row.base,rules,row.source,row.signature]))throw Error('invalid_release')
    return {...row,rules}
  }
  register({base,rules,source,signature,note}){
    if(!Object.hasOwn(versions,base)||!Array.isArray(rules)||!rules.some(Boolean)||
      rules.some(s=>typeof s!=='string'||s.length>300||protectedText(s)||/[<>]/.test(s)))throw Error('invalid_release')
    if(releaseEvidence(this.db,{base,rules,source,signature}).stale)throw Error('stale_experiment')
    const id='p-'+digest([base,rules,source,signature])
    this.db.prepare('INSERT OR IGNORE INTO prompt_revision VALUES(?,?,?,?,?,?,?)')
      .run(id,Date.now(),source,signature,base,JSON.stringify(rules),note)
    return this.revision(id)
  }
  revisions(){
    return this.db.prepare('SELECT id FROM prompt_revision ORDER BY created').all().map(({id})=>{
      const {base,rules,source,note,signature}=this.revision(id)
      const {stale,drift,hash}=releaseEvidence(this.db,{base,rules,source,signature})
      return {id,base,source,signature,rules,description:note,hash:hash??null,stale,drift}
    })
  }
  rollout({stable,candidate,pct}){
    for(const id of new Set([stable,candidate])){
      const revision=this.revision(id)
      if(revision.source&&releaseEvidence(this.db,revision).stale)throw Error('invalid_release')
    }
    if(!Number.isInteger(pct)||pct<0||pct>100)
      throw Error('invalid_release')
    this.db.prepare('INSERT INTO release(stamp,stable,candidate,pct) VALUES(?,?,?,?)').run(Date.now(),stable,candidate,pct)
    return this.current()
  }
  rollback(){
    const prev=this.db.prepare('SELECT * FROM release ORDER BY id DESC LIMIT 1 OFFSET 1').get()
    if(!prev)throw Error('no_previous_release')
    return this.rollout(prev)
  }
  save(journal,version){
    const {id,events}=journal.export()
    this.db.prepare('INSERT OR REPLACE INTO trace VALUES (?,?,?,?)').run(id,Date.now(),version,JSON.stringify(events))
  }
  trace(id){
    const row=this.db.prepare('SELECT * FROM trace WHERE id=?').get(id)
    return row?{...row,events:JSON.parse(row.events)}:null
  }
  recent(){
    return this.db.prepare('SELECT id,stamp,version FROM trace ORDER BY stamp DESC LIMIT 15').all()
  }
  calibrate(fingerprint,sample,label){
    if(!/^[a-f0-9]{16}$/.test(fingerprint)||!(/^[a-z]+-[0-9]{2}$/.test(sample))||!labels.includes(label))throw Error('invalid_review')
    this.db.prepare('INSERT OR REPLACE INTO calibration VALUES(?,?,?,?)').run(fingerprint,sample,label,Date.now())
  }
  calibration(fingerprint){
    if(!fingerprint)return []
    return this.db.prepare('SELECT sample,label FROM calibration WHERE fingerprint=? ORDER BY sample').all(fingerprint)
  }
  review(id,turn,label){
    if(!labels.includes(label)||!this.trace(id)?.events.some(e=>e.type==='turn'&&e.turn===turn))throw Error('invalid_review')
    this.db.prepare('INSERT OR REPLACE INTO feedback VALUES(?,?,?,?)').run(id,turn,label,Date.now())
  }
  report(){
    const feedback=this.db.prepare('SELECT label,COUNT(*) AS n FROM feedback GROUP BY label').all()
    const lastReviews=this.db.prepare('SELECT traceId,turn,label FROM feedback ORDER BY stamp DESC LIMIT 30').all()
    const tracks=new Map()
    for(const {version,events} of this.db.prepare('SELECT version, events FROM trace ORDER BY stamp DESC LIMIT 15').all()){
      const trace=JSON.parse(events)
      if(!trace.some(e=>e.type==='asr.final'))continue
      const group=tracks.get(version)||{count:0,events:[]}
      group.count++
      group.events.push(...trace)
      tracks.set(version,group)
    }
    const monitoring=Array.from(tracks,([version,{count,events}])=>{
      const m=metrics(events)
      const inputs=events.filter(e=>e.type==='asr.final').length
      return {version,count,inputs,starts:m.audible.count,p50:m.audible.p50,p95:m.audible.p95,
        rejected:events.filter(e=>e.type==='provider.rejected').length,errors:m.errors.length,blocked:m.suppressed,reconnects:m.reconnects}
    })
    return {release:this.current(),recent:this.recent(),feedback,lastReviews,monitoring}
  }
  close(){this.db.close()}
}
