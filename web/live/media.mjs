import rtc from '@roamhq/wrtc'

const {RTCAudioSource,RTCAudioSink}=rtc.nonstandard

// Remote audio arrives in 10 ms blocks. Mix and integrate channel samples
// over the exact output intervals so 8, 16, 32 and 48 kHz all yield 24 kHz.
function decoded({samples,sampleRate,channelCount},frame,offset){
  const step=sampleRate/24000
  for(let i=0;i<240;i++){
    const a=i*step,b=(i+1)*step
    let sum=0
    for(let j=Math.floor(a);j<Math.ceil(b);j++){
      const weight=Math.min(j+1,b)-Math.max(j,a)
      for(let c=0;c<channelCount;c++)sum+=samples[j*channelCount+c]*weight
    }
    frame[offset+i]=Math.round(sum/(channelCount*step))
  }
}

// No physical device is opened. The parent owns the Codex login, this
// process receives just the WebRTC answer and the driver's mono PCM.
export class MediaBridge{
  constructor(send){
    this.send=send
    this.pending=[]
    this.offset=0
    this.pc=new rtc.RTCPeerConnection({iceServers:[]})
    this.source=new RTCAudioSource()
    this.track=this.source.createTrack()
    this.pc.addTrack(this.track)
    this.pc.ontrack=({track})=>{if(!this.closed&&track.kind==='audio')this.listen(track)}
    this.pc.onconnectionstatechange=()=>send('connection',this.pc.connectionState)
  }
  listen(track){
    this.sink?.stop()
    const sink=this.sink=new RTCAudioSink(track)
    let frame=new Int16Array(480),offset=0
    sink.ondata=part=>{
      if(this.closed||part.numberOfFrames!==part.sampleRate/100)return
      decoded(part,frame,offset)
      if(!offset){offset=240;return}
      let peak=0
      for(const x of frame)peak=Math.max(peak,Math.abs(x))
      const packet={data:Buffer.from(frame.buffer).toString('base64'),peak,sentAt:Date.now()}
      offset=0
      // Let the provider protocol apply its own speech-energy threshold
      // and retain silent pauses within the response.
      this.send('audio',packet)
    }
  }
  async offer(){
    const channel=this.channel=this.pc.createDataChannel('oai-events')
    channel.onopen=()=>this.send('channel','open')
    channel.onmessage=({data})=>{
      if(typeof data!=='string'||data.length>65536)return
      try{
        const msg=JSON.parse(data)
        if(typeof msg?.type==='string')this.send('packet',msg)
      }catch{}
    }
    const offer=await this.pc.createOffer()
    await this.pc.setLocalDescription(offer)
    return offer.sdp
  }
  context({id,text,speak}){
    if(this.channel?.readyState!=='open'||typeof text!=='string')throw Error('codex_disconnected')
    const type=id?'delegation.context.append':'session.context.append'
    // Same 500-byte UTF-8 limit as Codex's V3 context append. A code point
    // is never split between chunks, including in names on the town map.
    const send=value=>this.channel.send(JSON.stringify({type,delegation_item_id:id||undefined,
      channel:speak?'speakable':undefined,content:[{type:'input_text',text:value}]}))
    let part='',n=0
    for(const c of text){
      const bytes=Buffer.byteLength(c)
      if(n+bytes>500){send(part);part='';n=0}
      part+=c
      n+=bytes
    }
    if(part)send(part)
  }
  async answer(sdp){
    await this.pc.setRemoteDescription({type:'answer',sdp})
    this.start()
  }
  start(){
    let next=performance.now()
    const frame=()=>{
      const samples=new Int16Array(160)
      const packet=Buffer.from(samples.buffer)
      let used=0
      while(this.pending.length&&used<320){
        const block=this.pending[0]
        const copied=block.copy(packet,used,this.offset)
        this.offset+=copied
        used+=copied
        if(this.offset===block.length){this.pending.shift();this.offset=0}
      }
      this.source.onData({samples,sampleRate:16000,bitsPerSample:16,channelCount:1,numberOfFrames:160})
    }
    const pump=()=>{
      if(this.closed)return
      // Win32 timer resolution may exceed one 10 ms block. Keep wall time
      // aligned with the encoded sample clock without inserting gaps.
      const now=performance.now()
      if(!this.pending.length&&next<now-20)next=now
      while(next<=now){frame();next+=10}
      this.timer=setTimeout(pump,Math.max(1,Math.round(next-now)))
    }
    pump()
  }
  close(){
    if(this.closed)return
    this.closed=true
    clearTimeout(this.timer)
    this.pending.length=0
    this.sink?.stop()
    this.track.stop()
    this.pc.close()
  }
}

if(import.meta.main){
  const post=(event,data)=>{if(process.connected)process.send({event,data})}
  const bridge=new MediaBridge(post)
  process.on('disconnect',()=>{
    bridge.close()
    // libwebrtc owns native threads outside the JS event loop.
    setTimeout(()=>process.exit(0),40)
  })
  process.on('message',async({op,data})=>{
    try{
      if(op==='offer')post('offer',await bridge.offer())
      if(op==='answer'){await bridge.answer(data);post('answer',true)}
      if(op==='context')bridge.context(data)
      if(op==='pcm')bridge.pending.push(data)
      if(op==='close'){bridge.close();process.disconnect()}
    }catch{post('fault','media_error')}
  })
}
