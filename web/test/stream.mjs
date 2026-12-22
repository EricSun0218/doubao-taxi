import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {withBrowser,record} from './browser.mjs'
import {admission} from '../../backend/src/codex-channel.mjs'
import {phrase} from '../../backend/scripts/lab.mjs'
import {stamp} from '../../backend/scripts/build-id.mjs'

// One explicit, timed Codex session. The browser fixture replaces the microphone
// and observes actual voice samples on the audio rendering clock. No PCM is stored.
const name=process.argv[2]
if(!/^stream-\d{2}$/.test(name)||existsSync(new URL('../../.local/浏览器/'+name+'.json',import.meta.url)))throw Error('new_test_id_required')
const budget=admission()
const prompt='请把后排的空调调到二十四度。'
const audio=await phrase(prompt)
await withBrowser(async({page,log,click,until,one,browser})=>{
  const data={...stamp(),at:new Date().toISOString(),browser:browser.version(),budget,synthetic:true}
  const trace=()=>log.flatMap(x=>x.event?[x.event]:[])
  const event=type=>trace().find(e=>e.type===type)
  const fault=()=>log.find(x=>x.frame?.type==='fault'||x.type==='error')
  const frame=type=>log.find(x=>x.frame?.type===type)?.frame
  try{
    await page.evaluate(()=>window.sim.deny=false)
    await click('start')
    await until(()=>one('started')||fault(),45000,'connection')
    if(fault())throw Error(fault().frame?.code||fault().code)
    await page.waitForSelector('#passenger[data-card="1"] p',{timeout:26000})
    await page.evaluate(pcm=>{
      sim.renderTimes=[]
      sim.micButton=document.querySelector('[data-action="mute"]')
      return sim.say(pcm)
    },audio.toString('base64'))
    await until(()=>event('playback.finish')||fault(),30000,'speech_end')
    if(fault())throw Error(fault().frame?.code||fault().code)
    const origin=event('asr.final')?.ms
    const names=['provider.handoff','response.first_text','response.first_audio','audio.ready','playback.start','playback.audible',
      'tool.start','tools.ack','instrument.ready','provider.finished','response.done','playback.finish']
    data.timing=Object.fromEntries(names.map(type=>[type,event(type)?event(type).ms-(event(type).precommitMs||0)-origin:null]))
    await page.waitForFunction(()=>sim.output.buffers>0&&Number.isFinite(sim.probe.firstReplyMs))
    data.sink=await page.evaluate(()=>({buffers:sim.output.buffers,firstReplyMs:sim.probe.firstReplyMs}))
    data.recognized=frame('transcript')?.text
    data.reply=frame('done')?.text
    data.tools=trace().filter(e=>e.type==='tool.result').map(e=>({name:e.name,ok:e.ok}))
    const start=data.timing['playback.start'],ack=data.timing['tools.ack']
    assert.ok(Number.isFinite(start)&&Number.isFinite(ack))
    data.playedBeforeReceipt=start<ack
    data.audibleBeforeReceipt=Number.isFinite(data.timing['playback.audible'])&&data.timing['playback.audible']<ack
    data.firstPacketHoldMs=data.timing['audio.ready']-data.timing['response.first_audio']
    data.playbackLeadMs=ack-start
    assert.ok(data.tools.some(t=>t.ok&&t.name==='vehicle_temperature_control'))
    assert.equal(one('state').state.vehicle.rearTemp,24)
    assert.equal(one('state').state.vehicle.acTemp,25)
    assert.ok(event('audio.ready')&&event('playback.start')&&event('playback.audible')&&event('response.done'))
    assert.ok(data.sink.buffers>0&&Number.isFinite(data.sink.firstReplyMs))
    assert.ok(data.timing['playback.start']<data.timing['response.done'])
    data.passed=true
  }catch(error){
    data.failure=fault()?.frame?.code||fault()?.code||(/^timeout_[a-z_]+$/.test(error.message)?error.message:error.name)
    throw error
  }finally{
    data.stages=trace().filter(e=>e.type.startsWith('provider.')||['voice.fault','voice.cancel_sent','voice.mute','asr.start','asr.final','output.blocked','tool.start','tool.result','response.first_audio','playback.start','playback.audible','playback.finish','response.done'].includes(e.type))
      .map(({type,ms,stage,origin,code,delay,frames,reason,characters,ok})=>({type,ms,stage,origin,code,delay,frames,reason,characters,ok}))
    data.transcripts=log.flatMap(x=>x.frame?.type==='transcript'?[x.frame.text]:[])
    data.renderer=await page.evaluate(()=>{
      const times=sim.renderTimes||[]
      const maxFrameMs=Math.round(times.reduce((max,n,i)=>i?Math.max(max,n-times[i-1]):0,0))
      const mic=document.querySelector('[data-action="mute"]')
      const stable=!!mic&&sim.micButton===mic
      mic?.click()
      return {frames:times.length,maxFrameMs,stable}
    }).catch(()=>null)
    if(!data.passed)console.warn('stream diagnostics',data.failure,JSON.stringify(data.stages))
    data.passed=!!data.passed
    await record(name,data)
    console.log(JSON.stringify({passed:data.passed,received:data.recognized,reply:data.reply,timing:data.timing,
      sink:data.sink,tools:data.tools,early:data.playedBeforeReceipt,renderer:data.renderer,transcripts:data.transcripts}))
  }
})
