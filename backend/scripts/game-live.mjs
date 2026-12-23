// Run the same browser and synthetic audio path for local QA and release.
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {evidenceRoot} from './voice-corpus.mjs'
import {stamp} from './build-id.mjs'
import {clientBuild} from '../../web/revision.mjs'
import {summarizeTrip} from '../lab/voice-report.mjs'

export const journeys=['station','station-alt']

export function completeJourney(record,id){
  const summary=summarizeTrip(record,stamp().build)
  return !!(summary?.ok&&summary.current&&record.clientBuild===clientBuild()&&
    journeys[record.variant]===id&&summary.submitted&&summary.confirmed===summary.submitted&&
    record.checks.destination&&record.checks.restart&&record.checks.audio&&record.checks.delivery&&
    record.checks.jobs&&record.checks.mail&&record.checks.freeRide&&record.order?.place===record.destination?.destination)
}

if(import.meta.main){
  const group=process.argv[2]||'game-codex-'+Date.now()
  if(!/^game-[a-z0-9-]+$/.test(group))throw Error('invalid_run')
  const root=fileURLToPath(new URL('../../',import.meta.url))
  const output=join(evidenceRoot,group)
  mkdirSync(evidenceRoot,{recursive:true})
  mkdirSync(output)
  const summary=[]
  for(const [variant,id] of journeys.entries()){
    const name='live-ride-'+group+'-'+variant
    const file=join(root,'内部验收','浏览器',name+'.json')
    if(existsSync(file))throw Error('run_id_in_use')
    const run=spawnSync(process.execPath,['web/test/live-ride.mjs',name,String(variant)],
      {cwd:root,windowsHide:true,stdio:'inherit'})
    if(run.error)throw run.error
    if(!existsSync(file))throw Error('missing_journey')
    const bytes=readFileSync(file),record=JSON.parse(bytes)
    writeFileSync(join(output,id+'.json'),bytes,{flag:'wx'})
    const failed=Object.entries({...record.checks,...record.scenarios}).filter(([,ok])=>!ok).map(([k])=>k)
    const passed=run.status===0&&completeJourney(record,id)
    summary.push({id,passed,failed,error:record.error})
    console.log(id,passed?'passed':'failed',failed)
    if(!passed)process.exitCode=1
  }
  writeFileSync(join(output,'summary.json'),JSON.stringify(summary,null,2),{flag:'wx'})
}
