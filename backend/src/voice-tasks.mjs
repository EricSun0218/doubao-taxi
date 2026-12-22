import {randomUUID} from 'node:crypto'
import {NativeDelegationRuntime} from '../vendor/qaa/server/src/voice/native-delegation-runtime.mjs'
import {InputAssetRegistry} from '../vendor/qaa/server/src/voice/input-asset-registry.mjs'
import {TaskManager} from '../vendor/qaa/server/src/task/task-manager.mjs'
import {TaskOperations} from '../vendor/qaa/server/src/orchestration/task-operations.mjs'
import {protectedText} from './contracts.mjs'

// The upstream runtime owns deduplication, task state, update ordering and
// connection ownership. Work carries no file attachments or player profile.
export class VoiceTasks{
  manager=new TaskManager()
  constructor(link){
    this.link=link
    this.context={ownerId:link.ride.owner,sessionId:link.ride.journal.id}
    this.operations=new TaskOperations({taskManager:this.manager,backendRuntime:{
      run:(input,ctx)=>this.execute(input,ctx),
      cancel:async id=>{
        if(this.current?.id===id)this.invalidate()
        return {cancelled:true,layer:'backend'}
      }
    }})
    this.frontend={ready:true,connectionId:randomUUID(),provider:{key:'codex-live'},
      capabilities:{nativeDelegation:true,nativeSessionContext:true},
      sendDelegationUpdate:update=>this.deliver(update)}
    this.runtime=new NativeDelegationRuntime({...this.context,taskManager:this.manager,taskOperations:this.operations,
      inputAssets:new InputAssetRegistry(),getFrontend:()=>this.frontend,
      getInputContext:id=>this.current?.item===id?this.current.context:null,
      getTurn:()=>this.current?.context,
      onError:()=>link.evidence('provider.execution_failed',{turn:link.turn?.id,code:'delivery_error'})})
  }
  handle(e,turn){
    const item=e.inputItemId
    if(!this.frontend.ready||!item||!turn||turn!==this.link.ride.current||turn.cancelled||protectedText(e.input?.objective))return false
    const context={turnId:String(turn.id),turnGeneration:turn.id}
    const job=this.current={item,turn,context,delegation:e.delegationId,...Promise.withResolvers()}
    // The executor already has this ride's scoped history. Never relay a
    // sensitive part of the voice history to another execution thread.
    const input=protectedText(e.input.instruction)?{objective:e.input.objective,instruction:e.input.objective}:e.input
    const accepted=this.runtime.handle({...e,input})
    if(!accepted&&this.current===job)this.invalidate()
    return accepted
  }
  execute(input,ctx){
    const job=this.current
    if(!job||ctx.turnId!==job.context.turnId||job.id!==ctx.taskId||this.link.ride.current!==job.turn||job.turn.cancelled)throw Error('stale_turn')
    this.link.manage(job.delegation,input)
    return job.promise
  }
  finish(turn,text,background=false){
    const job=this.current
    if(!job||job.turn!==turn)return
    job.background=background
    job.resolve({content:text})
  }
  async deliver(update){
    const job=this.current
    if(!job||job.delegation!==update.delegationId||!this.frontend.ready||job.turn!==this.link.ride.current||job.turn.cancelled)return {accepted:false}
    job.id=update.taskId
    if(update.kind==='progress'){
      this.link.evidence('provider.accepted',{turn:job.turn.id})
      return this.link.timeline.update(update)
    }
    this.current=null
    this.link.delegated=null
    if(job.background){
      // The planning task has its own revision-checked announcement. A
      // duplicate acknowledgement must not consume the pending notice.
      this.link.schedule(true)
      return {accepted:true}
    }
    const task=job.id&&this.operations.get(job.id,this.context)
    const content=task?.status==='completed'?task.result:'执行端暂时没有返回结果，请核对车况。'
    return this.link.speakResult(job.turn,content)
  }
  invalidate(){
    const job=this.current
    if(!job)return
    this.current=null
    this.link.ch.executor.cancel()
    job.resolve({content:''})
  }
  cancel(){
    const id=this.current?.id
    this.invalidate()
    if(id)void this.operations.cancel(id,this.context).catch(()=>{})
  }
  close(){
    this.frontend.ready=false
    this.runtime.close()
    this.cancel()
  }
}
