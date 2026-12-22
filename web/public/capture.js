// Downmix and integrate the exact fractional frame coverage. No flush at a
// render-quantum boundary. Both 16 kHz input and 24 kHz output use 20 ms.
class TaxiInput extends AudioWorkletProcessor {
  constructor({processorOptions}={}){
    super()
    const rate=processorOptions?.rate??16000
    this.samples=rate/50
    this.period=sampleRate/rate
    this.remaining=this.period
    this.sum=0
    this.index=0
    this.packet=new Int16Array(this.samples)
    this.squares=0
  }
  process(inputs){
    const channels=inputs[0]
    if(!channels?.length)return true
    const length=channels[0].length
    for(let i=0;i<length;i++){
      let sample=0
      for(let j=0;j<channels.length;j++)sample+=channels[j][i]
      sample/=channels.length
      let left=1
      while(left>1e-8){
        const amount=Math.min(left,this.remaining)
        this.sum+=sample*amount
        this.remaining-=amount
        left-=amount
        if(this.remaining>1e-8)continue
        const mono=Math.max(-1,Math.min(1,this.sum/this.period))
        this.packet[this.index++]=Math.round(mono*(mono<0?32768:32767))
        this.squares+=mono*mono
        this.remaining=this.period
        this.sum=0
        if(this.index===this.samples){
          const pcm=this.packet.buffer
          this.port.postMessage({pcm,rms:Math.sqrt(this.squares/this.samples)},[pcm])
          this.squares=0
          this.index=0
          this.packet=new Int16Array(this.samples)
        }
      }
    }
    return true
  }
}
registerProcessor('taxi-input',TaxiInput)
