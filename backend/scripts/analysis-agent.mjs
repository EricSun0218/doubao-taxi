import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {analyze} from '../lab/analyst.mjs'
import {prepare,collect,read,save} from '../lab/run.mjs'
import {digest} from '../src/contracts.mjs'

export async function candidate(name){
  const {root,registered}=prepare(name)
  const dev=await collect(root,'dev')
  const file=join(root,'bound-proposal.json')
  const provenance=digest([registered.hash,dev])
  if(!existsSync(file))save(file,{...await analyze(dev),provenance})
  const data=read(file)
  if(provenance!==data.provenance)throw Error('evidence_changed')
  return {root,registered,dev,data}
}
if(import.meta.main){
  try{
    const {data}=await candidate(process.argv[2])
    console.log(JSON.stringify({agent:data.agent,proposal:data.proposal}))
  }catch(e){console.error('Analysis failed',/^[a-z_]{3,40}$/.test(e.message)?e.message:e.name);process.exitCode=1}
}
