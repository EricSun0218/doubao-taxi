import {randomUUID} from 'node:crypto'
import {TaskManager} from '../vendor/qaa/server/src/task/task-manager.mjs'
import {TaskOperations} from '../vendor/qaa/server/src/orchestration/task-operations.mjs'
import {BackendWorkRuntime} from '../vendor/qaa/server/src/backend/backend-work-runtime.mjs'
import {hidden} from './dialogue.mjs'
import {withoutPublicUrls} from './public-reference.mjs'
import {eligible,quote,research} from './planning-evidence.mjs'

const invalidOutput=new Set(['missing_structure','unverified_evidence','incomplete_comparison','constraint_violation'])
function evidence(entry){
  if(entry.cancelled||entry.stale)return {items:[]}
  return {items:entry.items||[],...(entry.advice?{advice:entry.advice}:{}),...(entry.articles?{articles:entry.articles}:{}),
    ...(entry.products?{products:entry.products}:{}),...(entry.receipt?{receipt:entry.receipt}:{}),
    ...(entry.sources?{sources:entry.sources,reusedSources:!!entry.reusedSources}:{})}
}
// A revision fences both publication and any side effect. TaskOperations
// freezes the dialogue at admission, including while waiting in a queue.
class PlanningPort{
  runs=new Map()
  constructor(owner){this.owner=owner}
  describe(){return {name:'dsh',capabilities:{workUpdates:true,authorization:false,input:false}}}
  start(){return this.health()}
  health(){return {ready:!this.owner.closed}}
  subscribe(fn){return this.owner.manager.subscribe(fn)}
  status(id){return this.owner.status(id)}
  respondAuthorization(){throw Error('unsupported_permission')}
  respondInput(){throw Error('unsupported_input')}
  async submit(work,{signal}){
    signal.throwIfAborted()
    const {id}=work
    const run={...Promise.withResolvers(),signal,objective:work.objective}
    this.runs.set(id,run)
    try{
      this.launch(id,run,work.conversation)
      return await run.promise
    }finally{this.runs.delete(id)}
  }
  launch(id,run,conversation){
    const owner=this.owner,source=owner.goals.get(id)
    const {updates,rev,turn,initialTurn,access}=source
    const objective=turn?run.objective:source.objective
    const controller=run.controller=new AbortController()
    const signal=AbortSignal.any([run.signal,controller.signal,AbortSignal.timeout(owner.timeout)])
    const current=()=>this.runs.get(id)===run&&!owner.closed&&!source.cancelled&&owner.goals.get(id)===source&&!controller.signal.aborted
    const isCurrent=()=>current()&&!signal.aborted
    const report=(type,fields)=>{if(isCurrent())owner.report(type,{id,rev,...fields})}
    let tools
    const finish=output=>{
      Object.assign(source,output)
      owner.invalidate(id,source)
      run.resolve({content:source.content,continuation:{adapter:'dsh',token:id}})
    }
    const aborted=()=>{
      if(!current())return
      // A slow model cannot retroactively undo a confirmed service write.
      const committed=!run.signal.aborted&&tools?.transaction()
      if(committed)finish(committed)
      else run.reject(Error('planning_timeout'))
    }
    signal.addEventListener('abort',aborted,{once:true})
    const operation=Promise.resolve().then(async()=>{
      signal.throwIfAborted()
      const {history,previousReports}=owner.history(id)
      const execution={taskId:id,turnId:turn?.id,access,objective,updates,initialTurn,turn,signal,isCurrent,previousReports}
      const extra=turn?owner.extraTools?.(access):null
      const local=access!=='web'
      tools=research({world:owner.world,minutes:owner.minutes,context:owner.ctx,memory:local&&turn?owner.memory:null,
        scene:local?owner.scene:null,extra,execution,report})
      const snapshot=Array.isArray(conversation)?conversation.at(-1):conversation
      const dialogue=local&&turn&&snapshot?owner.conversation.exchanges(snapshot):[]
      let verified
      const review=result=>{
        try{verified=tools.verify(result)}
        catch(error){
          if(!invalidOutput.has(error.message)||!tools.retryable)throw error
          report('planner.retry',{code:error.message})
          return {code:error.message,...error.details}
        }
      }
      const result=await owner.run({objective,updates,tools,signal,report,history,previousReports,dialogue,review})
      // A corrected report or a direct result still passes the same verifier.
      if(isCurrent())finish(verified??tools.verify(result))
    }).catch(error=>{
      if(!isCurrent())return
      const committed=tools?.transaction()
      if(committed)return finish(committed)
      run.reject(Error(invalidOutput.has(error.message)?error.message:'planning_unavailable'))
    }).finally(()=>{
      signal.removeEventListener('abort',aborted)
      owner.active.delete(operation)
    })
    owner.active.add(operation)
  }
  update(id,{conversation}={}){
    const run=this.runs.get(id)
    if(!run)throw Error('not_running')
    run.controller.abort()
    this.launch(id,run,conversation)
    return {completion:Promise.resolve()}
  }
  async cancel(id){
    const run=this.runs.get(id)
    if(run){run.controller.abort();run.reject(Error('cancelled'))}
    return {cancelled:true,layer:'backend'}
  }
  async close(){await Promise.all([...this.runs.keys()].map(id=>this.cancel(id)))}
}
// The deadline covers the whole delegated job, including tool calls
// and independent workers. Foreground turns keep their own shorter limits.
function agentTimeout(){
  const value=Number(process.env.AGENT_TIMEOUT_MS)
  return Number.isSafeInteger(value)&&value>=10_000&&value<=2_147_483_647?value:300_000
}
export class Plans{
  goals=new Map()
  active=new Set()
  closed=false
  constructor({world,minutes,run,report,notify,conversation,extraTools,memory,scene,routeVersion,
    timeout=agentTimeout(),parallel=2,sessionId=randomUUID()}){
    Object.assign(this,{world,minutes,run,report,notify,conversation,extraTools,memory,scene,routeVersion,timeout})
    this.ctx={ownerId:sessionId,sessionId}
    this.manager=new TaskManager({maxConcurrent:parallel,maxConcurrentPerOwner:parallel,maxTerminalTasksPerOwner:24})
    this.port=new PlanningPort(this)
    this.ops=new TaskOperations({taskManager:this.manager,backendRuntime:new BackendWorkRuntime({backend:this.port}),
      conversationSnapshot:({turnId})=>conversation?.snapshot(turnId)})
    this.unsub=this.manager.subscribe(({type,task})=>{
      const entry=this.goals.get(task.id)
      if(this.closed||!entry)return
      const {id,status}=task
      if(!['task.completed','task.failed','task.cancelled','task.running'].includes(type))return
      if(type==='task.failed')entry.content='未取得可靠结果。'
      this.report(type,{id,status,rev:entry.rev,code:task.error||undefined})
      if(entry.cancelled||entry.stale)return
      if(type==='task.cancelled')this.revoke(id,entry)
      else if(type==='task.completed'||type==='task.failed'){
        if(type==='task.completed'&&entry.turn)this.remember(id,entry)
        this.notify({id,rev:entry.rev,...(!entry.turn?{scheduled:true}:{}),content:entry.content,kind:entry.goal.kind,...evidence(entry)})
      }
    })
  }
  remember(id,entry){
    // An order receipt, an action token or a raw page never becomes context.
    if(entry.external&&!entry.sources?.length)return
    const sources=entry.sources?.map(({id,url,title,source,read,retrieved_at,published_at})=>
      ({id,url,title,read,retrieved_at,...(source?{source}:{}),...(published_at?{published_at}:{})}))
    const request=entry.updates.at(-1)||entry.objective
    const plain=value=>sources?withoutPublicUrls(value,value):value
    const summary=entry.advice?JSON.stringify({事实:entry.content===entry.advice?undefined:entry.content,建议:entry.advice}):entry.content
    if(hidden(plain(request))||hidden(plain(summary)))return
    this.conversation?.work.append('planning:'+id,request,summary,{
      ...(entry.route?{routeVersion:entry.routeVersion}:{}),...(sources?{sources}:{})
    })
  }
  history(id){
    const turns=this.conversation?.work.recent('planning:'+id)||[]
    const valid=turns.filter(({metadata})=>metadata.routeVersion==null||metadata.routeVersion===this.routeVersion())
    return structuredClone({
      history:valid.flatMap(row=>row.messages),
      previousReports:valid.map(row=>row.metadata.sources).filter(rows=>rows?.length)
    })
  }
  submit(objective,turn,scheduledId,access='local'){
    const turnId=turn&&String(turn.id)
    // A due task is already queued by ReminderScheduler. Its public ledger
    // still contains only the reminder number, never its private text.
    const task=scheduledId?this.ops.get(scheduledId,this.ctx):
      this.ops.submit({objective},{...this.ctx,turnId})
    if(scheduledId&&(task?.kind!=='scheduled_task'||task.status!=='queued'))throw Error('unknown_schedule')
    this.goals.set(task.id,{rev:1,objective,access,updates:[],goal:{kind:'查询'},turn,initialTurn:turn,routeVersion:this.routeVersion()})
    this.report('task.accepted',{id:task.id,rev:1})
    this.latest=task.id
    return task.id
  }
  update(id,instruction,turn,access='local'){
    const prev=this.goals.get(id)
    if(!prev||prev.cancelled)throw Error('unknown_plan')
    const next={rev:prev.rev+1,access,objective:prev.objective,updates:[...prev.updates,instruction],goal:{kind:'查询'},
      initialTurn:prev.initialTurn,turn,routeVersion:this.routeVersion()}
    this.goals.set(id,next)
    try{
      this.ops.update({taskId:id,instruction},{...this.ctx,turnId:String(turn.id)})
      this.report('task.updated',{id,rev:next.rev})
      this.latest=id
    }catch(error){this.goals.set(id,prev);throw error}
  }
  invalidate(id,entry){
    if(!entry.route||entry.stale||entry.cancelled||entry.routeVersion===this.routeVersion())return
    entry.stale=true
    entry.items=[]
    entry.content='路线已变更，原候选已失效。'
    this.report('task.revoked',{id,rev:++entry.rev})
  }
  routeChanged(){
    for(const [id,entry] of this.goals)this.invalidate(id,entry)
  }
  status(id=this.latest){
    const task=id&&this.manager.tasks.get(id),entry=this.goals.get(id)
    if(!task||!entry)return null
    return {id,rev:entry.rev,status:entry.cancelled?'cancelled':entry.stale?'expired':task.status,kind:entry.goal.kind,
      content:entry.cancelled?null:entry.content,...evidence(entry)}
  }
  recent(){
    return Array.from(this.goals.keys(),id=>this.status(id))
      .filter(task=>task&&!['cancelled','expired'].includes(task.status))
  }
  candidates(){
    return this.recent().filter(task=>task.status==='completed'&&task.items.length&&this.goals.get(task.id).route)
  }
  revoke(id,entry){
    entry.cancelled=true
    this.report('task.revoked',{id,rev:++entry.rev,cancelled:true})
  }
  async cancel(id){
    const entry=this.goals.get(id)
    if(!entry||entry.cancelled)return false
    this.revoke(id,entry)
    await this.ops.cancel(id,this.ctx)
    return true
  }
  isCurrent({id,rev}){
    const entry=this.goals.get(id)
    return !this.closed&&entry?.rev===rev&&!entry.cancelled&&!entry.stale
  }
  select(id,index,rev){
    const entry=this.goals.get(id)
    if(!entry?.route||!this.isCurrent({id,rev})||this.status(id)?.status!=='completed')return null
    const item=entry.items[index-1]
    if(!item)return null
    const goal=entry.stopGoals.get(item.id)
    const offer=quote(this.world,item.id,this.minutes(),goal)
    return {offer,allowed:eligible(offer,goal),goal}
  }
  async close(){
    this.closed=true
    this.unsub()
    await Promise.all(this.ops.list(this.ctx,{active:true}).map(t=>this.cancel(t.id)))
    await this.port.close()
    await Promise.allSettled([...this.active])
  }
}
