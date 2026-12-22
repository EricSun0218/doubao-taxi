import {existsSync,mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {Lab,phrase} from './lab.mjs'
import {syntheticVoice} from './synthetic.mjs'
import {stamp} from './build-id.mjs'
import {evidenceRoot} from './voice-corpus.mjs'
import {admission} from '../src/codex-channel.mjs'
import {digest} from '../src/contracts.mjs'

// One short, synthetic, user-authorized integration check. No suite, retry,
// real microphone, audio file, terminal access or fallback speech provider.
const prompt='请把后排的空调调到二十四度。'
export async function check(name){
  if(!/^codex-\d{2}$/.test(name))throw Error('invalid_id')
  const bounds=admission()
  const path=join(evidenceRoot,name+'.json')
  if(existsSync(path))throw Error('already_recorded')
  mkdirSync(evidenceRoot,{recursive:true})
  const pcm=await phrase(prompt)
  const result={...stamp(),at:new Date().toISOString(),bounds,speaker:syntheticVoice,ms:Math.round(pcm.length/32),
    synthetic:true,requestHash:digest(prompt),checks:[],passed:false}
  let lab
  try{
    lab=await Lab.open()
    const item=await lab.ask(prompt,{timeout:21000})
    const v=lab.ride.snapshot().vehicle
    result.item={...item,reply:item.reply?.slice(0,128),asr:item.asr?.slice(0,80)}
    const check=(key,value)=>result.checks.push({key,ok:!!value})
    check('recognized',/后排/.test(item.asr))
    check('real-tool',item.tools.length===1&&item.tools[0].name==='vehicle_temperature_control'&&item.tools[0].ok)
    check('effect',v.acTemp===25&&v.passengerTemp===25&&v.rearTemp===24)
    check('text',/24|二十四/.test(item.reply))
    check('audio',item.audio>3200&&item.peak>128)
    check('terminal',!item.error)
    result.passed=result.checks.every(c=>c.ok)
    if(!result.passed&&lab.voice.link.ch.peer.page){
      result.media=await lab.voice.link.ch.peer.page.evaluate(async()=>{
        const stat=[...await pc.getStats()].map(([k,v])=>v).find(v=>v.type==='inbound-rtp'&&v.kind==='audio')
        return {rtc:pc.connectionState,track:!!window.sinks,packets:stat?.packetsReceived,
          energy:stat?.totalAudioEnergy,samples:stat?.totalSamplesReceived}
      }).catch(()=>null)
    }
  }catch(e){result.error=/^[a-z_0-9]+$/.test(e.message)?e.message:'transport'}
  finally{
    if(lab){await lab.close();result.events=lab.ride.journal.events}
    writeFileSync(path,JSON.stringify(result,null,2),{flag:'wx'})
  }
  return result
}
if(import.meta.main){
  const result=await check(process.argv[2])
  console.log(JSON.stringify({passed:result.passed,error:result.error,checks:result.checks,item:result.item,
    media:result.media,stages:result.events?.map(e=>e.type==='provider.stage'?e.stage:e.type)}))
  if(!result.passed)process.exitCode=1
}
