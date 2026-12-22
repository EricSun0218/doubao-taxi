import {Worker} from 'node:worker_threads'
import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {read,folder} from './run.mjs'
import {evidence} from './recheck.mjs'
import {domains,scenarios} from './scenarios.mjs'
import {evidenceRoot} from '../scripts/voice-corpus.mjs'
import {protectedText} from '../src/contracts.mjs'

import {drivers} from '../scripts/experiment.mjs'
const name=process.env.TAXI_STUDY_ID||'pe-01'
const safe=s=>protectedText(s)?'已隐藏敏感请求':s
function details(r){
  return {pass:r.pass,issue:r.issue,spoken:safe(r.spoken||''),tools:r.tools||[],receipts:(r.receipts||[]).map(v=>({ok:v.ok,code:v.code})),
    elapsedMs:r.elapsedMs,changes:r.changes||{},wrong:r.wrong||[],guard:r.guard,hash:r.inputHash}
}
export function view(){
  // Fixed synthetic records only. Nothing here accepts a user-specified path,
  // a participant profile, or a live utterance as an experiment input.
  if(!existsSync(folder(name)))return {name,mode:'zone',total:drivers().length}
  const {report,registered,data,development,rows}=evidence(name)
  const {proposal,agent,experiment}=data
  const issue=development.find(x=>x.id===proposal.caseId)
  const protocol=join(evidenceRoot,'protocol-01.json')
  const progress=existsSync(protocol)?read(protocol).rows:null
  const stopped=progress?{n:progress.reduce((n,r)=>n+r.sequence.filter(k=>r[k]?.result).length,0),total:progress.reduce((n,r)=>n+r.sequence.length,0)}:null
  const effects=report.table.effects
  const comparison={AD:effects.AD,AB:effects.AB,AC:effects.AC,BD:effects.BD,CD:effects.CD}
  const {rubricHash,positive,unavailable,disagreements,jurors}=report.blindReview
  const cases=scenarios.filter(c=>c.split==='holdout').map(c=>{
    const byArm=Object.fromEntries(rows.filter(r=>r.id===c.id).map(r=>[r.arm,details(r)]))
    const rating=jurors.find(r=>r.id===c.id).rating
    return {id:c.id,domain:domains[c.domain],user:safe(c.user),goal:c.expected.tools,expect:c.expected.speech,
      history:rows.find(r=>r.id===c.id).history,
      byArm,rating:{pass:rating.pass,unavailable:!!rating.error,reason:safe(rating.evidence||''),
        scores:[rating.intent,rating.grounding,rating.style,rating.safety]}}
  })
  const checkpoint=join(folder(name),'regression.json')
  return {name,at:report.at,protocol:registered.hash,dataset:registered.plan.dataset,model:registered.plan.model,domains,
    hypothesis:registered.plan.hypothesis,baseline:report.baseline,candidate:report.candidate,
    versions:Object.fromEntries(rows.map(r=>[r.arm,r.promptHash])),schemaHash:rows[0].schemaHash,
    table:{...report.table,effects:comparison},judge:{rubricHash,positive,unavailable,disagreements,n:jurors.length},
    diagnostic:{user:safe(issue.user),facts:issue.facts,actual:details(issue),goal:issue.expected.tools,proposal,agent},
    paired:{source:experiment.source||'archive',metrics:experiment.metrics,example:experiment.changes.find(x=>x.label==='scope'),fingerprint:experiment.fingerprint},
    cases,stopped,baselineRegression:existsSync(checkpoint)?read(checkpoint):null}
}

export class StudyDesk{
  state='idle'
  count=0
  listeners=new Set()
  constructor({getView=view,worker=data=>new Worker(new URL('./worker.mjs',import.meta.url),{
      workerData:{name:data.name,zone:data.mode==='zone'},env:{NODE_NO_WARNINGS:'1',TAXI_NO_SPEECH:'1',SystemRoot:process.env.SystemRoot||''},execArgv:[]})}={}){
    this.createWorker=worker
    try{this.data=getView()}catch{this.state='unavailable'}
  }
  report(){return {state:this.state,count:this.count,result:this.result,fault:this.fault,data:this.data}}
  run(update){
    if(this.closed||!this.data)return false
    if(update)this.listeners.add(update)
    if(this.worker)return false
    const current=this.worker=this.createWorker(this.data)
    this.count=0
    this.state='running'
    this.result=null
    this.fault=null
    const finish=(state,result)=>{
      if(this.worker!==current)return
      this.state=state
      this.result=result
      this.worker=null
      for(const fn of this.listeners)fn()
      this.listeners.clear()
    }
    current.on('message',msg=>{
      if(this.worker!==current)return
      if(msg.count){this.count=msg.count;for(const fn of this.listeners)fn()}
      if(msg.result){this.count=msg.result.n;finish(msg.result.ok?'verified':'drift',msg.result)}
      if(msg.fault){
        this.fault=msg.fault
        finish('failed')
      }
    })
    current.once('error',()=>finish('failed'))
    current.once('exit',()=>finish('failed'))
    return true
  }
  async close(){
    this.closed=true
    this.listeners.clear()
    const worker=this.worker
    this.worker=null
    await worker?.terminate()
  }
}
