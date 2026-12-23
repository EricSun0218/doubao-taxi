// A local build check, never a substitute for a current live-model campaign.
// Drop inherited service configuration before starting workers or browsers.
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {existsSync,mkdirSync,readFileSync,readdirSync,writeFileSync} from 'node:fs'
import {stamp} from './build-id.mjs'
import {suite} from './verify.mjs'
import {replayCorpus,surfaces} from './corpus.mjs'
import {experiment} from './experiment.mjs'
import {evidenceRoot} from './voice-corpus.mjs'
import {definitions} from '../src/contracts.mjs'
import {COCKPIT_TOOL_DEFINITIONS} from '../vendor/qaa/examples/smart-cockpit/service/tools/registry.mjs'
import {clientBuild} from '../../web/revision.mjs'

const web=fileURLToPath(new URL('../../web/',import.meta.url))
const records=join(web,'..','内部验收','浏览器')
const load=name=>JSON.parse(readFileSync(join(records,name+'.json'),'utf8'))

function run(entry,id,...args){
  const result=spawnSync(process.execPath,[entry,...(id?[id,...args]:[])],{cwd:web,encoding:'utf8',
    windowsHide:true,timeout:entry==='test/continuous.mjs'?600000:240000,maxBuffer:2*1024*1024,stdio:['ignore','inherit','inherit']})
  if(result.status!==0)throw Error('command_failed: '+entry)
  return id?load(id):true
}

// Read only numeric timings from archived, explicitly synthetic trials.
// A non-result remains missing. Never guess what the operator heard.
function samples(){
  if(!existsSync(records))return []
  const rows=[]
  for(const name of readdirSync(records).filter(n=>/^stream-\d{2}\.json$/.test(n)).sort()){
    let r
    try{r=load(name.slice(0,-5))}catch{continue}
    if(r.synthetic!==true)continue
    const num=x=>Number.isFinite(x)?x:null
    rows.push({id:name.slice(0,-5),version:r.version,build:r.build,clientBuild:r.clientBuild,at:r.at,
      ok:r.passed===true,hold:num(r.firstPacketHoldMs),start:num(r.timing?.['playback.start']),
      sample:num(r.timing?.['playback.audible']),receipt:num(r.timing?.['tools.ack']),fromSpeech:num(r.sink?.firstReplyMs)})
  }
  return rows
}
const summary=({cases,passed,turns,noTool,calls,checkpoints,dispatchMs,failures})=>({
  count:cases,passed,turns,noTool,calls,checkpoints,dispatchMs,failed:failures.map(f=>f.id)
})

export async function verifyLocal({runtimeOnly=false}={}){
  const output=runtimeOnly?'runtime-check':'local-check'
  process.env.TAXI_NO_SPEECH='1'
  for(const key of ['VOLCENGINE_TTS_API_KEY','DEEPSEEK_API_KEY','OPENAI_API_KEY','TAXI_CODEX_TEST_SECONDS'])delete process.env[key]
  const id=new Date().toISOString().replace(/\D/g,'')
  const {version,build,promptHash,toolHash}=stamp()
  const report={id,version,build,runtimeOnly,promptHash,toolHash,at:new Date().toISOString(),liveRun:false,ok:false,
    tools:definitions.length,services:COCKPIT_TOOL_DEFINITIONS.length}
  mkdirSync(evidenceRoot,{recursive:true})
  try{
    run('build.mjs')
    report.clientBuild=clientBuild()
    report.backend=suite(['test/*.test.mjs'])
    report.client=suite(['test/*.test.mjs'],web)
    report.vendor=suite(['vendor/qaa/server/test/*.test.mjs','vendor/qaa/examples/smart-cockpit/service/test/*.test.mjs','vendor/qaa/examples/smart-cockpit/client/test/*.test.mjs','vendor/qaa/examples/smart-cockpit/agent/test/*.test.mjs'])
    report.execution=summary(await replayCorpus())
    report.direct=summary(await replayCorpus(surfaces))
    const {outcome}=await experiment()
    report.paired={n:outcome.b.n,baseline:outcome.a.passes,variant:outcome.b.passes,wins:outcome.wins,losses:outcome.losses}
    console.log('Local checks',JSON.stringify({backend:report.backend,client:report.client,vendor:report.vendor,
      execution:report.execution,direct:report.direct,paired:report.paired}))
    const {backend,client,vendor,execution,direct,paired}=report
    const runtimePassed=backend.ok&&client.ok&&vendor.ok&&vendor.count>=167&&
      execution.count===96&&execution.passed===96&&execution.turns===611&&execution.checkpoints===40&&
      direct.count===46&&direct.passed===46&&paired.variant===64&&paired.losses===0
    if(runtimeOnly){
      report.ok=runtimePassed
      return report
    }
    report.peer=run('test/peer.mjs')
    const uplink=run('test/uplink.mjs','uplink-'+id)
    const game=run('test/continuous.mjs','continuous-'+id,'0')
    const alt=run('test/continuous.mjs','continuous-'+id+'-alt','1')
    const cabin=run('test/experience.mjs','dialogue-'+id)
    const chat=run('test/initiative.mjs','initiative-'+id)
    report.cabin={ok:cabin.passed,views:cabin.shots.length,sizes:cabin.viewports.length}
    report.conversation={ok:chat.passed&&chat.wallClock,busyMail:chat.busyMail,idleMail:chat.idleMail,
      quietWindowMs:chat.quietWindowMs,mail:chat.mail}
    report.media={ok:uplink.passed,openingFrames:uplink.openingFrames,sent:uplink.toneFrames,during:uplink.receivedDuringBlock,
      blockMs:uplink.blockMs,rendered:uplink.output['playback.audible'],finished:uplink.output['playback.finish'],
      playoutBlockMs:uplink.playoutBlockMs,muted:uplink.muted}
    const runs=[game,alt]
    report.game={ok:runs.every(g=>g.passed&&g.activity.departed===1&&g.activity.started===1&&g.restart.departed&&
        g.destination.afterMeters>g.destination.stationMeters&&!g.destination.parked)&&new Set(runs.map(g=>g.tool)).size===2,
      runs:runs.length,variants:new Set(runs.map(g=>g.variant)).size,departed:runs.every(g=>g.activity.departed===1),
      erased:runs.every(g=>g.memoryErased&&g.summariesErased)}
    report.ok=runtimePassed&&report.media.ok&&report.game.ok&&report.game.erased&&report.game.runs===2&&
      report.game.variants===2&&report.cabin.ok&&report.conversation.ok&&
      [uplink,...runs,cabin,chat].every(s=>s.build===build&&s.clientBuild===report.clientBuild)
    return report
  }finally{
    if(!runtimeOnly)report.samples=samples()
    const json=JSON.stringify(report,null,2)
    writeFileSync(join(evidenceRoot,output+'-'+id+'.json'),json,{flag:'wx'})
    writeFileSync(join(evidenceRoot,output+'.json'),json)
    console.log(output,id,report.ok?'passed':'failed','live services disabled')
  }
}
if(import.meta.main){
  if(!(await verifyLocal({runtimeOnly:process.argv.includes('--runtime-only')})).ok)process.exitCode=1
}
