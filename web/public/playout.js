// The ride worker owns this port. Playback, cancellation and receipts keep
// running while the game thread is rendering a long frame. PCM is mono 24 kHz.
class TaxiOutput extends AudioWorkletProcessor {
  queue=[]
  voices=new Map()
  step=24000/sampleRate
  offset=0
  startFrame=0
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
      if(type==='end'){
        if(entry)entry.done=true
        return
      }
      if(type!=='pcm'||!data.pcm?.byteLength||data.pcm.byteLength%2)return
      if(!entry){
        entry={id,count:0,packets:0,quiet:0}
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
    this.port.postMessage({id:entry.id,phase,packets:entry.packets,at:(currentFrame+index)/sampleRate})
  }
  process(_,outputs){
    if(this.closed)return false
    const out=outputs[0][0]
    if(!this.voices.size)return true
    let cursor=Math.max(0,this.startFrame-currentFrame)
    while(this.queue.length&&cursor<out.length){
      const {entry,samples}=this.queue[0]
      if(!entry.playing){
        this.signal(entry,entry.started?'resume':'start',cursor)
        entry.playing=entry.started=true
      }
      const next=this.queue[1]
      const edge=next?.entry===entry?next.samples[0]:samples[samples.length-1]
      while(cursor<out.length&&this.offset<samples.length){
        const i=Math.floor(this.offset),a=samples[i],b=i+1<samples.length?samples[i+1]:edge
        const sample=(a+(b-a)*(this.offset-i))/32768
        if(!entry.audible&&Math.abs(sample)>.01){
          entry.audible=true
          this.signal(entry,'audible',cursor)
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
