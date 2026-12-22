import {Worker} from 'node:worker_threads'
import {randomUUID} from 'node:crypto'
import {gzipSync,gunzipSync} from 'node:zlib'
import {archiveData,assess,catalog,planFor} from './bench.mjs'
import {labels} from '../src/quality.mjs'
import {digest,protectedText} from '../src/contracts.mjs'
import {versionStatus} from './versions.mjs'

const packed=v=>gzipSync(JSON.stringify(v))
const unpacked=v=>JSON.parse(gunzipSync(v).toString('utf8'))
const runWorker=task=>{
  const env={TAXI_NO_SPEECH:'1',NODE_NO_WARNINGS:'1',SystemRoot:process.env.SystemRoot||''}
  // Only fresh text trials need provider access. Replays receive no secrets.
  if(task.plan.mode==='text'&&!task.previous){
    env.DEEPSEEK_MODEL=task.plan.model
    env.DEEPSEEK_API_KEY=process.env.DEEPSEEK_API_KEY
  }
  return new Worker(new URL('./bench-worker.mjs',import.meta.url),{workerData:task,env,execArgv:[]})
}
export class Workspace{
  constructor(quality,{worker=runWorker,name=process.env.TAXI_STUDY_ID||'pe-01'}={}){
    this.quality=quality
    this.db=quality.db
    this.worker=worker
    this.name=name
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS evaluation (id TEXT PRIMARY KEY, at TEXT, plan TEXT, summary TEXT, bundle BLOB);
      CREATE TABLE IF NOT EXISTS diagnosis (run TEXT,sample TEXT,label TEXT,remark TEXT,stamp INTEGER,PRIMARY KEY(run,sample));
      CREATE TABLE IF NOT EXISTS regression_set (sample TEXT PRIMARY KEY,origin TEXT,stamp INTEGER);
    `)
    try{this.archive=archiveData(name)}
    catch{this.archiveError=true}
    if(this.archive)this.archive.result=assess(this.archive.plan,this.archive.bundle)
  }
  get online(){return Boolean(process.env.DEEPSEEK_API_KEY)}
  list(){
    const rows=this.db.prepare('SELECT id,at,plan,summary FROM evaluation ORDER BY at DESC').all()
      .map(r=>({id:r.id,at:r.at,plan:JSON.parse(r.plan),...JSON.parse(r.summary)}))
    if(this.archive){
      const {id,at,plan,result}=this.archive
      rows.push({id,at,plan,...this.summary(result),archive:true})
    }
    return rows.map(({plan,...r})=>({...r,title:plan.title,mode:plan.mode,n:plan.ids.length,arms:plan.arms,metric:plan.metric,
      replay:!!plan.source,stale:versionStatus(plan)?.stale,kind:plan.lineage?.kind}))
  }
  summary(result){
    const {effect,regressions,missing,decision,fingerprint,releaseHash}=result
    return {state:'done',baseline:effect.a.passes,candidate:effect.b.passes,regressions,missing,decision,fingerprint,releaseHash}
  }
  load(id){
    if(!id||typeof id!=='string')throw Error('missing_experiment')
    if(id===this.archive?.id)return this.archive
    const record=this.db.prepare('SELECT * FROM evaluation WHERE id=?').get(id)
    if(!record)throw Error('missing_experiment')
    let plan,bundle,summary
    try{
      plan=JSON.parse(record.plan)
      bundle=record.bundle&&unpacked(record.bundle)
      summary=JSON.parse(record.summary)
    }catch{throw Error('corrupt_experiment')}
    if(bundle){
      const result=assess(plan,bundle)
      if(summary?.state!=='done'||summary.fingerprint!==result.fingerprint)throw Error('corrupt_experiment')
      // The active base prompt may differ from the historical one. Only
      // expose the actual release hash captured when this job finished.
      result.releaseHash=summary.releaseHash
      return {id,at:record.at,plan,bundle,result}
    }
    if(!['failed','cancelled'].includes(summary?.state)||!summary.error)throw Error('corrupt_experiment')
    return {id,at:record.at,plan,error:summary.error}
  }
  dashboard(id){
    const runs=this.list()
    const selected=id||runs.find(r=>r.state==='done')?.id
    const current=selected?this.load(selected):null
    const reviews=selected?this.db.prepare('SELECT sample,label,remark FROM diagnosis WHERE run=?').all(selected):[]
    if(this.archive&&selected===this.archive.id){
      const fingerprint=this.archive.bundle.calibration
      if(fingerprint)reviews.push(...this.db.prepare('SELECT sample,label FROM calibration WHERE fingerprint=?').all(fingerprint).filter(x=>!reviews.some(r=>r.sample===x.sample)))
    }
    const pins=this.db.prepare('SELECT sample,origin FROM regression_set ORDER BY stamp DESC').all()
    const templates=this.archive?.bundle.analysis.proposal.modules
    const active=this.active&&{id:this.active.id,progress:this.active.progress}
    return {runs,active,online:this.online,archive:this.archive?.id,archiveError:this.archiveError,
      catalog,templates,pins,reviews,current:current&&{id:current.id,at:current.at,plan:current.plan,result:current.result,error:current.error,
        version:versionStatus(current.plan)}}
  }
  register(id){
    // Only use the sealed experiment. No prompt text from the click is trusted.
    // Registering a revision leaves the driver's rollout and active session alone.
    const {plan,result}=this.load(id)
    if(!result||plan.mode!=='text'||result.prior||result.decision!=='review'||!['B','D'].includes(plan.arms.at(-1)))throw Error('no_prompt_candidate')
    if(versionStatus(plan).stale)throw Error('stale_experiment')
    const modules=result.analysis?.proposal?.modules||plan.modules
    const rules=Object.keys(catalog.domains).map(k=>modules[k])
    const saved=this.quality.register({base:plan.version,rules,source:id,signature:result.fingerprint,note:plan.title})
    return {id:saved.id,source:id}
  }
  review({id,sample,label,remark='',pin}){
    const {result}=this.load(id)
    if(!result?.details.some(d=>d.id===sample)||label!=null&&!labels.includes(label)||
      typeof remark!=='string'||remark.length>300||protectedText(remark)||pin!=null&&typeof pin!=='boolean')throw Error('invalid_review')
    if(label)this.db.prepare('INSERT OR REPLACE INTO diagnosis VALUES(?,?,?,?,?)').run(id,sample,label,remark,Date.now())
    if(pin===true)this.db.prepare('INSERT OR REPLACE INTO regression_set VALUES(?,?,?)').run(sample,id,Date.now())
    if(pin===false)this.db.prepare('DELETE FROM regression_set WHERE sample=?').run(sample)
    return this.dashboard(id)
  }
  lineage(input){
    const template=!input.copiedFrom&&input.mode==='text'&&!input.agent&&input.arms!=='AC'&&
      input.templateFrom&&input.templateFrom===this.archive?.id
    const origin=input.copiedFrom?this.load(input.copiedFrom):template?this.archive:null
    if(origin&&!template&&origin.plan.mode!==input.mode)throw Error('invalid_design')
    const used=new Set()
    for(const row of this.db.prepare("SELECT plan FROM evaluation WHERE bundle IS NOT NULL").all()){
      const p=JSON.parse(row.plan)
      if(p.mode===input.mode||input.mode==='text'&&p.mode==='archive')for(const id of p.ids)used.add(id)
    }
    if(this.archive&&input.mode==='text')for(const id of this.archive.plan.ids)used.add(id)
    const reused=input.ids.filter(id=>used.has(id))
    const pins=input.targeted?this.db.prepare('SELECT sample,origin FROM regression_set ORDER BY sample').all()
      .filter(pin=>input.ids.includes(pin.sample)):[]
    const previous=origin?.result?.analysis?.proposal?.modules||origin?.plan.modules
    const retest=input.retest&&origin?.result&&!input.agent&&input.version===catalog.production&&
      ['arms','metric','target','judge'].every(k=>origin.plan[k]===input[k])&&
      input.ids.length===origin.plan.ids.length&&input.ids.every(id=>origin.plan.ids.includes(id))&&
      (input.arms==='AC'||Object.keys(catalog.domains).every(k=>(previous?.[k]??'')===(input.modules?.[k]??'')))
    const kind=input.targeted?'regression':retest?'retest':template?'template':origin?'revision':'new'
    return {kind,reused,pins,...origin&&{source:origin.id,fingerprint:origin.result?.fingerprint,
      overlap:input.ids.filter(id=>origin.plan.ids.includes(id))}}
  }
  start({plan:input,replay},notify){
    if(this.closed||this.active)throw Error('evaluation_busy')
    const origin=replay?this.load(replay):null
    if(origin&&!origin.bundle)throw Error('missing_experiment')
    const design=origin?{...origin.plan,title:('复验 · '+origin.plan.title).slice(0,60),
      ...(origin.plan.mode==='archive'?{agent:false,judge:false}:{})}:input
    const lineage=!origin&&Array.isArray(input?.ids)&&(input.mode==='text'||input.copiedFrom||input.targeted)?
      this.lineage(input):undefined
    const plan=planFor(design,{archive:!!this.archive,replayPolicy:origin?(origin.plan.policy??'strict'):undefined,lineage})
    if(origin){
      plan.source=origin.id
      plan.sourceFingerprint=origin.result.fingerprint
      plan.protocol=digest([plan.protocol,origin.result.fingerprint])
    }
    if(!origin&&plan.mode==='text'&&!this.online)throw Error('deepseek_unavailable')
    if(!origin&&plan.mode==='archive'){
      plan.source=this.archive.id
      plan.sourceFingerprint=this.archive.result.fingerprint
      plan.protocol=digest([plan.protocol,plan.sourceFingerprint])
    }
    const id='run-'+randomUUID().slice(0,12),at=new Date().toISOString()
    const stage={stage:'prepare',count:0,total:plan.ids.length*plan.arms.length}
    const worker=this.worker({plan,name:this.name,previous:origin?.bundle})
    const job=this.active={id,worker,plan,at,notify,progress:stage}
    const finish=(error,bundle)=>{
      if(this.active!==job)return
      this.active=null
      try{
        if(bundle)bundle.source=origin?.id||plan.source
        const summary=error?{state:error==='cancelled'?'cancelled':'failed',error}:this.summary(assess(plan,bundle))
        this.db.prepare('INSERT INTO evaluation VALUES(?,?,?,?,?)').run(id,at,JSON.stringify(plan),JSON.stringify(summary),bundle?packed(bundle):null)
        notify({id,finished:true})
      }catch{notify({id,error:'report_failed'})}
    }
    job.stop=()=>finish('cancelled')
    worker.on('message',m=>{
      if(this.active!==job)return
      if(m.progress){job.progress=m.progress;notify({id,progress:m.progress})}
      else finish(m.error,m.result)
    })
    worker.once('error',()=>finish('evaluation_failed'))
    worker.once('exit',()=>finish('evaluation_failed'))
    notify({id,progress:stage})
    return id
  }
  async stop(id){
    if(!this.active||this.active.id!==id)throw Error('missing_experiment')
    const job=this.active
    job.stop()
    await job.worker.terminate()
  }
  async close(){
    this.closed=true
    if(this.active)await this.stop(this.active.id)
  }
}
