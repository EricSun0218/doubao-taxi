// Quality signals only. Neither level estimates nor elapsed time create turns,
// authorize tools or replay audio. Silence is valid input on a duplex channel.
export class InputHealth{
  constructor(now){
    this.last=now
    this.frames=0
    this.energyMs=0
  }
  frame(now,ms,loud,speaking){
    const first=!this.frames
    this.last=now
    this.frames++
    this.repairing=false
    if(speaking)this.recognized()
    else if(loud){
      this.energyMs+=ms
      this.lastLoud=now
      if(this.energyMs>=180&&this.pending==null){
        this.pending=now
        this.warned=false
      }
    }else if(now-this.lastLoud>240)this.energyMs=0
    return first
  }
  recognized(){
    this.pending=null
    this.energyMs=0
    this.warned=false
  }
  check(now){
    const gap=now-this.last
    if(now>=this.last+8000)return 'capture_stalled'
    if(now>=this.last+4000&&!this.repairing){
      this.repairing=true
      return 'capture_gap'
    }
    if(!this.warned&&this.pending!=null&&now>=this.lastLoud+6000&&gap<1000){
      this.warned=true
      return 'no_transcript'
    }
  }
}
