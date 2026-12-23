// The ride worker owns this port. Playback, cancellation and receipts keep
// running while the game thread is rendering a long frame. PCM is mono 24 kHz.
class TaxiOutput extends AudioWorkletProcessor {
  queue=[]
  voices=new Map()
  step=24000/sampleRate
  ramp=1-Math.exp(-1/(.02*sampleRate))
  offset=0
  startFrame=0
  lastLoud=-Infinity
  quietAt=0
  constructor(){
    super()
    this.port.onmessage=({data})=>{
      const {type,id}=data
      if(type==='clear'||type==='close'){
        this.queue.length=0
        this.voices.clear()
        this.offset=0
        this.closed=type==='close'
        return
      }
      let entry=this.voices.get(id)
      if(type==='level'){
        if(id&&!entry)return
        // Ignore a single spike. Leave a word gap after sustained input
        // before starting a new reply, including one queued before ASR
        // caught up. The audio clock continues while rendering is blocked.
        if(!entry?.started&&data.loud){
          if(currentFrame-this.lastLoud<=sampleRate*.08)this.quietAt=currentFrame+Math.round(sampleRate*.6)
          this.lastLoud=currentFrame
        }
        if(!entry?.started)return
        // 20 ms capture frames, about 320 ms attack and one second release.
        // A soft knee keeps short acknowledgements audible. Only sustained
        // overlap ducks this reply, independently of music and user volume.
        entry.overlap+=(Number(data.loud)-entry.overlap)*(data.loud ? .06 : .02)
        entry.target=Math.max(.14,1/(1+(entry.overlap/.55)**6))
        return
      }
      if(type==='end'){
        if(entry)entry.done=true
        return
      }
      if(type!=='pcm'||!data.pcm?.byteLength||data.pcm.byteLength%2)return
      if(!entry){
        entry={id,count:0,packets:0,quiet:0,gain:1,target:1,overlap:0}
        this.voices.set(id,entry)
      }
      // Match the 20 ms scheduling margin of the browser voice client.
      // It is independent of text, tool receipts and completion events.
      if(!this.queue.length&&!entry.playing)this.startFrame=currentFrame+Math.round(sampleRate*.02)
      entry.count++
      entry.packets++
      entry.quiet=0
      this.queue.push({entry,samples:new Int16Array(data.pcm)})
    }
  }
  signal(entry,phase,index){
    this.port.postMessage({id:entry.id,phase,packets:entry.packets,at:(currentFrame+index)/sampleRate,
      softenedAt:entry.softenedAt,
      lastAudible:phase==='finish'&&entry.lastFrame!=null?entry.lastFrame/sampleRate:undefined})
  }
  process(_,outputs){
    if(this.closed)return false
    const out=outputs[0][0]
    if(!this.voices.size)return true
    let cursor=Math.max(0,this.startFrame-currentFrame)
    while(this.queue.length&&cursor<out.length){
      const {entry,samples}=this.queue[0]
      if(!entry.started){
        cursor=Math.max(cursor,this.quietAt-currentFrame)
        if(cursor>=out.length)break
      }
      if(!entry.playing){
        this.signal(entry,entry.started?'resume':'start',cursor)
        entry.playing=entry.started=true
      }
      const next=this.queue[1]
      const edge=next?.entry===entry?next.samples[0]:samples[samples.length-1]
      while(cursor<out.length&&this.offset<samples.length){
        const i=Math.floor(this.offset),a=samples[i],b=i+1<samples.length?samples[i+1]:edge
        entry.gain+=(entry.target-entry.gain)*this.ramp
        if(entry.gain<.5&&entry.softenedAt==null)entry.softenedAt=(currentFrame+cursor)/sampleRate
        const sample=(a+(b-a)*(this.offset-i))*entry.gain/32768
        if(Math.abs(sample)>.01){
          if(entry.lastFrame==null)this.signal(entry,'audible',cursor)
          entry.lastFrame=currentFrame+cursor
        }
        out[cursor++]=sample
        this.offset+=this.step
      }
      if(this.offset>=samples.length){
        this.offset-=samples.length
        this.queue.shift()
        entry.count--
      }
    }
    for(const entry of this.voices.values()){
      if(entry.count)continue
      if(entry.done){
        this.signal(entry,'finish',Math.min(out.length,cursor))
        this.voices.delete(entry.id)
        if(!this.queue.length)this.offset=0
      }else if(entry.playing){
        entry.quiet+=out.length-Math.min(out.length,cursor)
        if(entry.quiet>=sampleRate*.12){
          entry.playing=false
          this.signal(entry,'pause',out.length)
        }
      }
    }
    return true
  }
}
registerProcessor('taxi-output',TaxiOutput)
