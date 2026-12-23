import { setTimeout as wait } from 'node:timers/promises'
import { settledPlayback,synthesize,transcriptOf } from './synthetic.mjs'
import { mountVoice } from '../src/realtime.mjs'
import { Ride } from '../src/ride.mjs'

const cache=new Map()
export async function phrase(text,speaker) {
  const key=[speaker,text].join(':')
  if(!cache.has(key))cache.set(key,synthesize(text,speaker).catch(e=>{cache.delete(key);throw e}))
  return cache.get(key)
}

// Synthetic driver. One simulation tick is an actual 20ms PCM frame. Playback
// receipts exercise the binding but are explicitly marked as a test sink.
export class Lab {
  frames=[]
  calls=[]
  effective=[]
  position=0
  pcm=null
  static async open({voice='juniper',prepare,makeLink,...options}={}) {
    const lab=new Lab()
    lab.ride=await Ride.open(options)
    try{
      if(prepare)await prepare(lab.ride)
      const v=lab.voice=await mountVoice(lab.ride,{voice,reconnect:false,makeLink})
      v.on('rawCalls',({turn,calls})=>lab.calls.push(...calls.map(c=>{
        let args={}
        try{args=typeof c.arguments==='string'?JSON.parse(c.arguments):c.arguments}catch{}
        return {turn,name:c.name,arguments:args,batch:lab.calls.length}
      })))
      v.on('effectiveCalls',({turn,calls})=>lab.effective.push(...calls.map(c=>{
        let args={}
        try{args=typeof c.arguments==='string'?JSON.parse(c.arguments):c.arguments}catch{}
        return {turn,name:c.name,arguments:args}
      })))
      const sinks=new Map()
      v.on('frame',e=>{
        if(e.type==='audio') {
          if(!sinks.has(e.id)) {
            sinks.set(e.id,{bytes:0,peak:0})
            v.playback(e.id,'start')
          }
          const sink=sinks.get(e.id)
          sink.bytes+=e.pcm.length
          for(let j=0;j<e.pcm.length;j+=2)sink.peak=Math.max(sink.peak,Math.abs(e.pcm.readInt16LE(j)))
          return
        }
        if(e.type==='done'){
          const sink=sinks.get(e.id)
          if(sink){
            e.peak=sink.peak
            if(sink.peak>40)v.playback(e.id,'audible')
            v.playback(e.id,'finish')
            sinks.delete(e.id)
          }
        }
        if(e.type==='fault')lab.providerFault=e.code
        if(e.type==='clear')sinks.clear()
        if(e.type!=='partial')lab.frames.push(e)
      })
      await v.connect()
      const quiet=Buffer.alloc(640)
      // Schedule against the sample clock. Windows can round a 20 ms
      // interval up, stretching speech with silence at a native RTC source.
      let next=performance.now()
      function tick(){
        if(lab.pcm&&lab.position<lab.pcm.length){
          const chunk=lab.pcm.subarray(lab.position,lab.position+640)
          lab.position+=640
          v.audio(chunk.length===640?chunk:Buffer.concat([chunk,Buffer.alloc(640-chunk.length)]))
          if(lab.position>=lab.pcm.length){lab.pcm=null;lab.sentAt=performance.now()}
        } else v.audio(quiet)
        const now=performance.now()
        next+=20
        lab.timer=setTimeout(tick,Math.max(1,Math.round(next-now)))
      }
      tick()
      return lab
    } catch(e){ await lab.close(); throw e }
  }
  async until(test,timeout=22000) {
    const until=performance.now()+timeout
    while(performance.now()<until) {
      if(this.providerFault)throw Error(this.providerFault)
      if(!this.voice.ready)throw Error('disconnected')
      const hit=test()
      if(hit)return hit
      await wait(25)
    }
    throw Error('voice_timeout')
  }
  async speak(text,speaker){
    const pcm=await phrase(text,speaker)
    if(this.pcm)throw Error('audio_overlapping')
    this.pcm=pcm
    this.position=0
    this.sentAt=null
    await this.until(()=>!this.pcm,pcm.length/32*1.8+1500)
  }
  async ask(text,{timeout=48000,speaker}={}) {
    const start=this.frames.length,seq=this.ride.journal.seq,callIndex=this.calls.length,effectiveIndex=this.effective.length
    const afterTurn=this.ride.turn
    const isReply=e=>e.type==='done'&&e.turn>afterTurn&&!e.announcement
    await this.speak(text,speaker)
    let fault=null
    const sample=()=>this.frames.slice(start)
    // Keep streaming silence for the endpoint detector before settling
    // the turn. Deliberate interruptions use speak() directly.
    const finished=settledPlayback(()=>performance.now()-this.sentAt>=2200&&
      !this.voice.pendingInput&&!this.voice.currentResponse&&!this.voice.link?.awaitingWork&&
      sample().some(isReply)&&this.frames.at(-1))
    try {
      await this.until(()=>sample().some(e=>e.type==='fault')||finished(),timeout)
    }catch(e){fault=e.message}
    const frames=sample()
    const asr=transcriptOf(frames.filter(e=>e.turn>afterTurn))
    const replies=frames.filter(isReply)
    const done=replies.length?{text:replies.map(r=>r.text).join(''),bytes:replies.reduce((b,r)=>b+r.bytes,0),peak:Math.max(...replies.map(r=>r.peak||0))}:null
    const trace=this.ride.journal.events.filter(e=>e.seq>seq)
    const latency=type=>trace.find(e=>e.type===type)?.latencyMs
    return {text,asr,reply:done?.text,audio:done?.bytes,peak:done?.peak,
      error:fault||frames.find(e=>e.type==='fault')?.code,
      calls:this.calls.slice(callIndex).map(({turn,...call})=>call),
      effective:this.effective.slice(effectiveIndex).map(({turn,...call})=>call),
      tools:trace.filter(e=>e.type==='tool.result').map(e=>({name:e.name,ok:e.ok,code:e.code})),
      batches:trace.filter(e=>e.type==='tools.ack').map(e=>e.count),firstAudio:latency('response.first_audio'),
      firstText:latency('response.first_text'),ready:latency('audio.ready')}
  }
  async close(){
    clearInterval(this.timer)
    await this.voice?.close()
    await this.ride?.close()
  }
}

if(import.meta.main){
  const phrases=process.argv.slice(2)
  if(!phrases.length)phrases.push('后排调到二十四度，音乐音量降低两格。','再低一度。')
  const lab=await Lab.open()
  try {
    for (const p of phrases) {
      const outcome=await lab.ask(p)
      console.log(JSON.stringify(outcome))
      if(outcome.error)console.log(lab.frames.slice(-6))
    }
    console.log(lab.ride.context())
  }finally{await lab.close()}
}
