import {join} from 'node:path'
import {existsSync} from 'node:fs'
import {digest} from '../src/contracts.mjs'
import {read,folder} from './run.mjs'
import {scenarios,arms,holdout,dev} from './scenarios.mjs'
import {trial} from './trial.mjs'
import {hashRow,analyzeTable} from './results.mjs'

export function evidence(name){
  const path=folder(name)
  const report=read(join(path,'report.json'))
  const registered=read(join(path,'plan.json'))
  const data=read(join(path,'bound-proposal.json'))
  const load=(id,key)=>read(join(path,id+'-'+key+'.json'))
  const development=dev.map(c=>load(c.id,'A'))
  const rows=holdout.flatMap(c=>Object.keys(arms).map(k=>load(c.id,k)))
  if(digest(registered.plan)!==registered.hash||registered.plan.dataset!==digest(scenarios)||report.protocol!==registered.hash||
    data.provenance!==digest([registered.hash,development])||report.candidate!==digest(data.proposal)||
    digest(analyzeTable(rows))!==digest(report.table)||report.captures!==digest(rows))throw Error('corrupt_experiment')
  return {registered,data,report,development,rows}
}
export async function recheck(name,onProgress=()=>{}){
  const {report,rows,data}=evidence(name)
  const byId=new Map(holdout.map(c=>[c.id,c]))
  const current=[],mismatch=[]
  for(const record of rows){
    const c=byId.get(record.id)
    if(!/^[0-9a-f]{16}$/.test(record.inputHash))throw Error('input_drift')
    const path=join(folder(name),'inputs',record.inputHash+'.json')
    const archived=existsSync(path)?read(path):undefined
    const row=await trial(c,record.arm,data.proposal,{frozen:record,archived,call:()=>{throw Error('offline_only')}})
    if(row.fixtureChanged||hashRow(row)!==hashRow(record))mismatch.push(c.id+'-'+record.arm)
    current.push(row)
    if(current.length%8===0)onProgress(current.length)
  }
  const result=analyzeTable(current)
  const count=field=>current.filter(row=>row[field]).length
  const inputChanged=count('inputChanged')
  const replayOk=!mismatch.length&&result.fingerprint===report.table.fingerprint
  return {n:current.length,matched:current.length-mismatch.length,mismatch,expected:report.table.fingerprint,
    fingerprint:result.fingerprint,replayOk,inputChanged,messagesChanged:count('messagesChanged'),
    schemasChanged:count('schemasChanged'),fixturesChanged:count('fixtureChanged'),ok:replayOk&&!inputChanged}
}
if(import.meta.main){
  const result=await recheck(process.argv[2])
  console.log(JSON.stringify(result))
  if(!result.ok)process.exitCode=1
}
