import {protectedText} from './contracts.mjs'

// A single client-side turn can own the executor. The executor fences RPC responses by turn ID.
export class VoiceTasks{
  constructor(link){this.link=link}
  handle(event,turn){
    const {link}=this
    const {delegationId,inputItemId,input}=event
    if(this.closed||this.current||!inputItemId||!input?.objective||protectedText(input.objective)||
      turn!==link.ride.current||turn.cancelled)return false
    this.current={turn,delegationId}
    link.evidence('provider.accepted',{turn:turn.id})
    link.timeline.update({kind:'progress',delegationId,content:'已收到司机请求，正在核对。'}).catch(()=>{
      if(!this.closed)link.evidence('provider.execution_failed',{turn:turn.id,code:'delivery_error'})
    })
    link.manage(delegationId,{objective:input.objective})
    return true
  }
  finish(turn,text,background=false){
    const {link}=this
    if(!this.current||this.current.turn!==turn||this.closed)return
    this.current=null
    link.delegated=null
    if(turn!==link.ride.current||turn.cancelled)return
    if(background)link.schedule()
    else link.speakResult(turn,text)
  }
  cancel(){
    if(!this.current)return
    this.current=null
    this.link.ch.executor.cancel()
  }
  close(){this.closed=true;this.cancel()}
}
