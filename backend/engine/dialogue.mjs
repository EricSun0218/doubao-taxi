// The input generation owns all commands until a new utterance or an explicit interrupt.
export class SpeechTurns{
  generation=0
  userSpeaking=false
  invalid=new Set()
  start(id){
    if(this.voiceStartItemId)this.invalidateInput(this.voiceStartItemId)
    this.voiceStartItemId=id
    this.userSpeaking=true
    this.generation++
    this.words=''
  }
  current(){return {turnGeneration:this.generation,turnId:this.voiceStartItemId}}
  invalidateInput(id){
    if(!id)return
    this.invalid.add(id)
    if(this.invalid.size>512)this.invalid.delete(this.invalid.values().next().value)
  }
  isInputInvalid(id){return this.invalid.has(id)}
  isStale(context){return this.generation!==context.turnGeneration}
  endSpeech(){this.userSpeaking=false}
  advanceBoundary(){
    this.invalidateInput(this.voiceStartItemId)
    this.voiceStartItemId=null
    this.endSpeech()
    this.generation++
  }
  close(){this.advanceBoundary();this.invalid.clear()}
}
// A provider's last packet can arrive long before the speaker finishes.
export class Playout{
  playing=new Set()
  beginTurn(turnId){this.turnId=turnId;this.speaking=true;this.waiting=true}
  endSpeech(){this.speaking=false}
  responseDone({turnId}){if(!turnId||this.turnId===turnId)this.waiting=false}
  interrupt(){this.waiting=false;this.playing.clear()}
  reset(){this.endSpeech();this.interrupt();this.turnId=null}
  isPlaying(){return !!this.playing.size}
  isBlocked(){return this.isPlaying()||this.waiting||this.speaking}
}
export class Alerts{
  pending=new Map()
  now=Date.now
  maxItems=64
  enqueue(event){
    if(this.pending.size>=this.maxItems)this.pending.delete(this.pending.keys().next().value)
    this.pending.set(event.event_id,{event,at:this.now()})
  }
  flush(send,ready){
    for(const [key,{event,at}] of this.pending){
      if(this.now()-at>=30000){this.pending.delete(key);continue}
      if(!ready()||!send(event))return
      this.pending.delete(key)
    }
  }
}
export class Redial{
  attempt=0
  next(){return Math.min(8000,500*2**this.attempt++)}
  reset(){this.attempt=0}
}
