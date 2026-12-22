import {readFileSync} from 'node:fs'
import {createServer} from 'node:net'
import {fileURLToPath} from 'node:url'
import {once} from 'node:events'
import {spawnSync} from 'node:child_process'
import assert from 'node:assert/strict'
import {record} from './browser.mjs'
import {stamp} from '../../backend/scripts/build-id.mjs'
import {tracks} from '../../backend/src/music.mjs'

const name=process.argv[2]
if(!/^launch-[a-z0-9-]+$/.test(name))throw Error('invalid_run')
const cwd=fileURLToPath(new URL('../../backend/',import.meta.url))
const find=createServer()
find.listen(0,'127.0.0.1')
await once(find,'listening')
const port=find.address().port
await new Promise(r=>find.close(r))
const env={...process.env,TAXI_PORT:String(port)}
for(const flag of ['-Check','-NoOpen']){
  const run=spawnSync('pwsh.exe',['-NoLogo','-NoProfile','-NonInteractive','-File','scripts/local.ps1',flag],
    {cwd,env,encoding:'utf8',timeout:35000,windowsHide:true})
  if(run.status!==0)throw Error('launch_failed_'+flag)
}
const files=new Map([
  ['/health',null],['/town',null],['/','../public/index.html'],['/credits','../public/credits.txt'],
  ...['assistant.png','capture.js','playout.js','ride-worker.js','taxi.js','taxi.css','favicon.svg'].map(n=>['/'+n,'../public/'+n]),
  ...['Town','Cockpit','Player','Office','Aunt','Traveler','Crossover','Compact','Sedan','Van'].map(n=>
    ['/models/'+n+'.glb','../../美术/模型/'+n+'.glb']),
  ...tracks.map(({id})=>['/music/'+id+'.ogg','../../backend/assets/audio/'+id+'.ogg'])
])
const checks=[],build=stamp()
const base='http://127.0.0.1:'+port
for(const [path,target]of files){
  const response=await fetch(base+path,{redirect:'error',signal:AbortSignal.timeout(8000)})
  assert.equal(response.status,200)
  const bytes=Buffer.from(await response.arrayBuffer())
  if(path==='/health'){
    const info=JSON.parse(bytes)
    assert.equal(response.headers.get('x-qingwan-app'),'taxi-voice')
    assert.equal(response.headers.get('x-qingwan-build'),build.build)
    assert.equal(info.voiceProvider,'doubao-seeduplex')
    assert.ok(info.planning&&info.speech&&info.status==='ok')
    assert.equal(info.model,build.model)
  }else if(path==='/town'){
    const town=JSON.parse(bytes)
    assert.ok(town.places.length&&town.roads.length&&town.traffic.length)
  }else{
    assert.ok(bytes.equals(readFileSync(new URL(target,import.meta.url))),path)
  }
  checks.push({path,bytes:bytes.length,ok:true})
}
await record(name,{...build,at:new Date().toISOString(),port,checks,success:true})
console.log('Local launch',port,checks.length,'checks',build.build)
