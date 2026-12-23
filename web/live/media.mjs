import rtc from '@roamhq/wrtc'

const {RTCAudioSource,RTCAudioSink}=rtc.nonstandard

// Codex V3 accepts up to 500 UTF-8 bytes per append. Fill from the end so
// the only speakable packet cannot be just the last byte of a long result.
function contextParts(text){
  const points=Array.from(text),parts=[]
  let end=points.length,n=0
  for(let i=end-1;i>=0;i--){
    const bytes=Buffer.byteLength(points[i])
    if(n+bytes>500){
      parts.push(points.slice(i+1,end).join(''))
      end=i+1
      n=0
    }
    n+=bytes
  }
  if(end)parts.push(points.slice(0,end).join(''))
  return parts.reverse()
}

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
  appends=new Map()
  constructor(send){
    this.send=send
    this.pending=[]
    this.queued=0
    this.quiet=0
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
        if(typeof msg?.type==='string')this.packet(msg)
      }catch{}
    }
    const offer=await this.pc.createOffer()
    await this.pc.setLocalDescription(offer)
    return offer.sdp
  }
  packet(msg){
    if(msg.type==='delegation.context.appended'){
      // The ordered data channel acknowledges packets. The parent tracks
      // logical updates, including quiet progress on the same delegation.
      const id=msg.delegation_item_id,queue=this.appends.get(id)
      if(!queue||--queue[0]>0)return
      queue.shift()
      if(!queue.length)this.appends.delete(id)
    }
    this.send('packet',msg)
  }
  context({id,text,speak}){
    if(this.channel?.readyState!=='open'||typeof text!=='string')throw Error('codex_disconnected')
    const type=id?'delegation.context.append':'session.context.append'
    const parts=contextParts(text)
    if(id&&parts.length){
      const queue=this.appends.get(id)||[]
      queue.push(parts.length)
      this.appends.set(id,queue)
    }
    for(const [i,value] of parts.entries())this.channel.send(JSON.stringify({type,delegation_item_id:id||undefined,
      channel:speak&&i===parts.length-1?'speakable':undefined,content:[{type:'input_text',text:value}]}))
  }
  async answer(sdp){
    await this.pc.setRemoteDescription({type:'answer',sdp})
    this.start()
  }
  append(pcm){
    // WebRTC consumes audio in real time. When the browser flushes the
    // first words after connection, drain that lead during sustained
    // silence. Keep the turn boundary and every voiced packet intact.
    if(this.queued>320*10){
      this.quiet+=pcm.length
      for(let i=0;i<pcm.length;i+=2)if(Math.abs(pcm.readInt16LE(i))>128){this.quiet=0;break}
      if(this.quiet>32000*1.2)return
    }else this.quiet=0
    this.queued+=pcm.length
    this.pending.push(pcm)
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
        this.queued-=copied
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
    this.appends.clear()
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
      if(op==='pcm')bridge.append(data)
      if(op==='close'){bridge.close();process.disconnect()}
    }catch{post('fault','media_error')}
  })
}
