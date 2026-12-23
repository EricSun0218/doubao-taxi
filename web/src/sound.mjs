const ramp=(parameter,value,now,seconds=.04)=>{
  parameter.cancelScheduledValues(now)
  parameter.setTargetAtTime(value,now,seconds)
}
export class Sound {
  sinks=new Map()
  armed=false
  micToken=0
  mixToken=0
  outputVolume=.92
  ambience=.64
  constructor({linkPorts,onArm,onSpeak,onLevel,onLost,onCaptureChange,notify}){
    Object.assign(this,{linkPorts,onArm,onSpeak,onLevel,onLost,onCaptureChange,notify})
  }
  prepareOutput(){
    if(this.ctx)return
    const c=this.ctx=new AudioContext({latencyHint:'interactive'})
    c.onstatechange=()=>{if(this.armed)this.onCaptureChange?.()}
    this.voice=c.createGain()
    this.voice.gain.value=this.outputVolume
    this.voice.connect(c.destination)
    this.music=c.createGain()
    this.music.gain.value=0
    this.radio=c.createBiquadFilter()
    this.radio.type='lowpass'
    this.radio.frequency.value=20000
    this.radio.connect(this.music).connect(c.destination)
    this.silent=c.createGain()
    this.silent.gain.value=0
    this.silent.connect(c.destination)
  }
  async unlock(){
    this.prepareOutput()
    if(this.ctx.state!=='running')await this.ctx.resume()
    if(this.ctx.state!=='running')throw Error('audio_blocked')
  }
  resumeMusic(){
    if(this.state?.playing&&this.ctx?.state==='suspended')return this.ctx.resume().catch(()=>{})
  }
  get captureLive(){
    const track=this.stream?.getAudioTracks()[0]
    return track?.readyState==='live'&&!track.muted&&this.ctx?.state==='running'
  }
  async listen(){
    const token=++this.micToken
    await this.unlock()
    if(token!==this.micToken)return false
    if(this.stream?.getAudioTracks()[0]?.readyState==='live')return true
    if(!navigator.mediaDevices?.getUserMedia||!this.ctx.audioWorklet)throw Error('mic_unsupported')
    if(!this.loaded){
      await Promise.all(['/capture.js','/playout.js'].map(url=>this.ctx.audioWorklet.addModule(url)))
      this.loaded=true
    }
    if(token!==this.micToken)return false
    const stream=await navigator.mediaDevices.getUserMedia({
      audio:{channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true},video:false
    })
    try{
      if(token!==this.micToken){for(const t of stream.getTracks())t.stop();return false}
      const node=new AudioWorkletNode(this.ctx,'taxi-input',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1]})
      const source=this.ctx.createMediaStreamSource(stream)
      this.capture=node
      this.source=source
      this.stream=stream
      const lost=()=>{if(token===this.micToken){this.mute();this.onLost()}}
      node.onprocessorerror=lost
      const track=stream.getAudioTracks()[0]
      track.onended=lost
      track.onmute=track.onunmute=()=>{if(token===this.micToken)this.onCaptureChange?.()}
      const player=this.player=new AudioWorkletNode(this.ctx,'taxi-output',{numberOfInputs:0,numberOfOutputs:1,outputChannelCount:[1]})
      player.onprocessorerror=lost
      player.connect(this.voice)
      this.linkPorts(node.port,player.port)
      source.connect(node).connect(this.silent)
      return true
    }catch(e){for(const t of stream.getTracks())t.stop();this.mute();throw e}
  }
  async repairInput(){
    // Reuse the open track. A recovery event must never request a microphone
    // or re-enable one that the driver closed during a suspended context.
    const {ctx,stream,micToken}=this
    if(!this.armed||!stream||!ctx)return
    try{
      if(ctx.state!=='running')await ctx.resume()
      if(!this.armed||this.micToken!==micToken||this.stream!==stream)return
      this.source.disconnect()
      this.source=ctx.createMediaStreamSource(stream)
      this.source.connect(this.capture)
      this.arm(true)
    }catch{if(this.armed&&this.micToken===micToken)this.onLost()}
  }
  arm(value){
    this.armed=!!(value&&this.stream)
    this.onArm?.(this.armed)
    if(!value)this.onLevel(0)
  }
  mute(){
    ++this.micToken
    this.arm(false)
    this.source?.disconnect()
    this.capture?.disconnect()
    if(this.capture)this.linkPorts(null,null)
    this.player?.disconnect()
    this.player=null
    if(this.sinks.size)this.clear()
    for(const track of this.stream?.getTracks()||[])track.stop()
    this.source=null
    this.capture=null
    this.stream=null
  }
  playout({id,phase}){
    if(!this.player)return
    if(phase==='queued'){this.sinks.set(id,false);return}
    if(!this.sinks.has(id)||phase==='audible')return
    const playing=phase==='start'||phase==='resume'
    if(phase==='finish')this.sinks.delete(id)
    else this.sinks.set(id,playing)
    if(playing)this.onSpeak(true)
    else if(!this.speaking())this.onSpeak(false,this.sinks.size>0)
  }
  speaking(){return [...this.sinks.values()].some(Boolean)}
  clear(){
    this.sinks.clear()
    this.onSpeak(false)
  }
  setGain(kind,value){
    this[kind]=Math.max(0,Math.min(1,Number(value)))
    if(kind==='ambience')this.mix()
    else if(this.ctx)ramp(this.voice.gain,this.outputVolume,this.ctx.currentTime)
  }
  mix(){
    if(!this.ctx)return
    const m=this.state
    const value=m?.playing&&!m.muted?Math.pow(m.volume/11,1.25)*this.ambience*.72:0
    const now=this.ctx.currentTime
    ramp(this.music.gain,value,now,.15)
    ramp(this.radio.frequency,m?.source==='radio'?3300:20000,now)
  }
  async update(m){
    const old=this.state
    this.state=m
    // Queue the current song even if autoplay must wait for a user gesture.
    // The microphone and speech connection are only opened by listen()/start().
    if(!this.ctx&&m?.playing){
      try{this.prepareOutput()}catch{this.notify('音乐暂时无法播放');return}
    }
    if(!this.ctx)return
    this.mix()
    const c=this.ctx
    if(old&&m&&old.source!==m.source)this.tone('source')
    const id=m?.track?.id
    if(!m?.playing||!id){
      this.mixToken++
      this.loading=null
      if(this.song){
        this.offset=(c.currentTime-this.since)%this.song.buffer.duration
        this.song.stop()
        this.song.disconnect()
        this.song=null
      }
      return
    }
    if(this.loading===id||this.song&&this.playing===id)return
    const token=++this.mixToken
    this.loading=id
    try{
      const res=await fetch('/music/'+encodeURIComponent(id)+'.ogg')
      if(!res.ok)throw Error('track_missing')
      const data=await c.decodeAudioData(await res.arrayBuffer())
      if(token!==this.mixToken)return
      if(this.song){this.song.stop();this.song.disconnect()}
      const player=c.createBufferSource()
      player.buffer=data
      player.loop=true
      player.connect(this.radio)
      const offset=this.playing===id?(this.offset||0):0
      this.since=c.currentTime-offset
      this.playing=id
      this.song=player
      player.start(0,offset)
    }catch{if(token===this.mixToken)this.notify('曲目暂时无法播放')}
    finally{if(token===this.mixToken)this.loading=null}
  }
  tone(kind){
    const c=this.ctx
    if(!c||c.state!=='running'||!this.ambience)return
    const horn=kind==='horn'
    const notes=({source:[494],horn:[349,440],locate:[880,880],start:[415,622]})[kind]
    if(!notes)return
    notes.forEach((hz,i)=>{
      const start=c.currentTime+(horn?0:i*.105)
      const v=c.createGain(),o=c.createOscillator()
      o.type=horn?'triangle':'sine'
      o.frequency.value=hz
      v.gain.setValueAtTime(.0001,start)
      v.gain.linearRampToValueAtTime((horn?.18:.08)*this.ambience,start+.015)
      v.gain.exponentialRampToValueAtTime(.0001,start+(horn?.6:.27))
      o.connect(v).connect(c.destination)
      o.start(start)
      o.stop(start+.65)
      o.onended=()=>{o.disconnect();v.disconnect()}
    })
  }
  park(){
    this.mute()
    this.clear()
    this.update(null)
    this.playing=null
    this.offset=0
  }
}
