import { setTimeout as delay } from 'node:timers/promises'
import { writeFileSync,mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { ZoneBench } from '../src/zones.mjs'
import { Ride } from '../src/ride.mjs'
import { Lab,phrase } from './lab.mjs'
import { stamp } from './build-id.mjs'
import { evidenceRoot } from './voice-corpus.mjs'

export const zoneCases=[
  ['independent',[['driver','打开车窗'],['passenger','温度调整到24度']],{windowFL:1,windowFR:0,passengerTemp:24,acTemp:25}],
  ['me-too',[['driver','打开车窗'],['passenger','我也要']],{windowFL:1,windowFR:1,windowRL:0,windowRR:0}],
  ['one-zone',[['rearLeft','打开我的车窗']],{windowRL:1,windowRR:0,windowFL:0,windowFR:0}],
  ['four-zone',[['driver','打开我的车窗'],['passenger','温度调整到24度'],['rearLeft','打开我的座椅加热'],['rearRight','我也要']],
    {windowFL:1,windowFR:0,passengerTemp:24,acTemp:25,'seatHeating.rearLeft':3,'seatHeating.rearRight':3}],
  ['shared-conflict',[['driver','打开车窗'],['passenger','我也要'],['rearLeft','调到22度'],['rearRight','请给我调到28度']],
    {windowFL:1,windowFR:1,rearTemp:25}],
  ['explicit-target',[['rearRight','请打开主驾车窗']],{windowFL:1,windowRR:0}],
  ['cross-turn',[['passenger','我也要']],{windowFL:1,windowFR:1,windowRL:0,windowRR:0}],
  ['all',[['driver','全车车窗都打开']],{windowFL:1,windowFR:1,windowRL:1,windowRR:1}],
]
const result=(ride,expected)=>Object.entries(expected).every(([key,value])=>
  key.split('.').reduce((obj,k)=>obj?.[k],ride.snapshot().vehicle)===value)
async function runCase([id,rows,expected]){
  const ride=await Ride.open()
  const b=new ZoneBench(ride)
  const q=b.coordinator
  try{
    if(id==='cross-turn'){
      q.text([{zone:'driver',text:'打开我的车窗'}])
      await q.flush()
      await b.queue
    }
    const before=ride.turn
    q.text(rows.map(([zone,text])=>({zone,text})))
    await q.flush()
    const output=await b.queue
    const status=id==='shared-conflict'?'clarify':'complete'
    const passed=result(ride,expected)&&output.status===status&&ride.turn===before+1&&
      (id!=='cross-turn'||output.committed.length===1)
    return {id,output,passed,input:q.history.at(0).text,events:ride.journal.events}
  }finally{b.close();await ride.close()}
}

// The lab models overlapping participants only. No passenger card or extra
// speaker is connected to a normal ride.
export async function overlap(){
  const command='请打开我这边的车窗。'
  await phrase(command)
  const lab=await Lab.open()
  const {voice,ride}=lab
  const b=new ZoneBench(ride)
  const q=b.coordinator
  let gathering=false
  const driver=f=>{
    if(f.type==='listening'&&gathering)q.start('driver','synthetic')
    if(f.type==='transcript'&&gathering){
      voice.interrupt()
      q.end('driver','synthetic')
      q.final('driver','synthetic',f.text)
    }
  }
  voice.on('frame',driver)
  try{
    const direct=await lab.ask('主驾驶的空调调到二十三度。')
    if(direct.error)throw Error(direct.error)
    await delay(550)
    gathering=true
    await Promise.all([lab.speak(command),(async()=>{
      await lab.until(()=>q.batch||lab.frames.find(f=>f.type==='fault'),10000)
      const error=lab.frames.find(f=>f.type==='fault')
      if(error)throw Error(error.code)
      q.text([{zone:'passenger',text:'我也要'}])
    })()])
    await lab.until(()=>q.history.length,15000)
    const output=await b.queue
    const input=q.history.at(0).text
    await delay(300)
    const directVoice=direct.audio>0&&direct.peak>40&&ride.snapshot().vehicle.acTemp===23
    const once=ride.journal.events.filter(e=>e.type==='tool.result'&&e.name==='vehicle_window_control').length===2
    const passed=directVoice&&once&&output.status==='complete'&&/【主驾】.*车窗/.test(input)&&/【副驾】我也要/.test(input)
      &&result(ride,{windowFL:1,windowFR:1,windowRL:0,windowRR:0})
    return {id:'asr-overlap',passed,input,output,directVoice,once,events:ride.journal.events}
  }catch(e){
    return {id:'asr-overlap',passed:false,error:/^(voice_|speech_|disconnected|deepseek_)/.test(e.message)?e.message:e.name,
      events:ride.journal.events,coordinator:q.snapshot().history}
  }finally{
    voice.off('frame',driver)
    b.close()
    await lab.close()
  }
}
if(import.meta.main){
  const [name='zones-v4',filter='.']=process.argv.slice(2)
  if(!/^zones-[a-z0-9-]+$/.test(name))throw Error('bad_run_name')
  const root=join(evidenceRoot,name)
  mkdirSync(root,{recursive:true})
  const results=[]
  for(const [id,...rest] of [...zoneCases,['asr-overlap']].filter(([id])=>new RegExp(filter).test(id))){
    const row=await (id==='asr-overlap'?overlap():runCase([id,...rest])).catch(e=>({id,passed:false,error:/^(voice_|speech_|deepseek_)/.test(e.message)?e.message:e.name}))
    writeFileSync(join(root,id+'.json'),JSON.stringify({...stamp(),...row}))
    results.push({id,passed:row.passed,error:row.error,failed:row.passed?[]:[row.output?.status||'no result']})
    writeFileSync(join(root,'summary.json'),JSON.stringify(results,null,2))
    console.log(id,row.passed,row.output?.committed,row.error)
  }
  if(!results.length||!results.every(r=>r.passed))process.exitCode=1
}
