// No provider, login or hardware. Drive the browser's MediaStream by an
// oscillator. Deliberately block only the game thread for one second.
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {withBrowser,record} from './browser.mjs'
import {CodexLink} from '../../backend/src/codex-live.mjs'
import {stamp} from '../../backend/scripts/build-id.mjs'

const name=process.argv[2]||'uplink'
if(!/^uplink(?:-\d+)?$/.test(name))throw Error('invalid_record')
await withBrowser(async({server,page,browser,until,delay,click})=>{
  const [session]=server.sessions.values()
  const packets=[]
  const channel=new EventEmitter()
  channel.open=async()=>{channel.connected=true}
  channel.close=async()=>{channel.connected=false}
  channel.executor={cancel(){}}
  channel.peer={send:async pcm=>{
    let peak=0
    for(let i=0;i<pcm.length;i+=2)peak=Math.max(peak,Math.abs(pcm.readInt16LE(i)))
    packets.push({at:Date.now(),peak,size:pcm.length})
  }}
  session.voice.makeLink=()=>new CodexLink(session.ride,{channel,quietMs:180})
  await page.evaluate(()=>sim.deny=false)
  await click('start')
  await until(()=>packets.length>=10,10000,'audio_worklet')
  const times=await page.evaluate(()=>{
    const tone=sim.ctx.createOscillator()
    tone.connect(sim.sink)
    tone.start(sim.ctx.currentTime+.1)
    tone.stop(sim.ctx.currentTime+.9)
    const start=Date.now(),end=performance.now()+1000
    while(performance.now()<end){}
    return {start,finish:Date.now()}
  })
  await delay(500)
  const heard=packets.filter(p=>p.peak>200)
  const during=heard.filter(p=>p.at>=times.start&&p.at<times.finish)
  const span=during.at(-1)?.at-during[0]?.at
  // A separate interruption of the UI, this time during the reply. The
  // worklet must both render a non-silent sample and finish before it ends.
  const rendered={}
  session.ride.journal.on('event',e=>{
    if(e.type.startsWith('playback.'))rendered[e.type]=Date.now()
  })
  await page.exposeFunction('scheduleTestTone',()=>{
    setTimeout(()=>{
      channel.emit('packet',{type:'input_transcript.added',item:{id:'user',text:'你好'},start_ms:100,end_ms:300})
      channel.emit('packet',{type:'output_transcript.added',item:{id:'reply',text:'你好'},start_ms:500,end_ms:700})
      const pcm=Buffer.alloc(4800)
      for(let i=0;i<pcm.length/2;i++)pcm.writeInt16LE(Math.round(8000*Math.sin(i*Math.PI/30)),i*2)
      channel.emit('audio',{data:pcm.toString('base64')})
    },160)
  })
  const screen=await page.evaluate(async()=>{
    const control=document.querySelector('[data-action="mute"]')
    await window.scheduleTestTone()
    const start=Date.now(),end=performance.now()+1000
    while(performance.now()<end){}
    return {start,finish:Date.now(),sameButton:document.body.contains(control)}
  })
  await until(()=>rendered['playback.finish'],4000,'playout')
  const output=Object.fromEntries(Object.entries(rendered).map(([k,v])=>[k,v-screen.start]))
  console.log('Output rendered during second block',output)
  await click('mute')
  await until(()=>!channel.connected,5000,'close_media')
  const total=packets.length
  await delay(350)
  assert.equal(packets.length,total)
  assert.equal(await page.evaluate(()=>sim.tracks.every(t=>t.readyState==='ended')),true)
  const result={...stamp(),at:new Date().toISOString(),browser:browser.version(),network:'offline',
    blockMs:times.finish-times.start,toneFrames:heard.length,receivedDuringBlock:during.length,spanMs:span,muted:true,output,playoutBlockMs:screen.finish-screen.start}
  result.passed=screen.sameButton&&output['playback.start']>=0&&output['playback.audible']>=output['playback.start']&&
    output['playback.finish']>=output['playback.audible']+70&&output['playback.finish']<result.playoutBlockMs&&
    during.length>=25&&span>=500&&heard.length>=33&&heard.length<=47&&packets.every(p=>p.size%640===0)
  await record(name,result)
  console.log('Audio during blocked game thread',during.length,'of',heard.length,'tone packets across',span,'ms, closed at mute')
  assert.ok(result.passed)
})
