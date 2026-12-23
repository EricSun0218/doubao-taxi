import {AgentTaskRuntime} from '../vendor/qaa/server/src/frontend/tools/agent-task-runtime.mjs'
import {TaskDomainEvent as Event} from '../vendor/qaa/server/src/task/task-events.mjs'
import {ReminderScheduler} from '../vendor/qaa/server/src/task/reminder-scheduler.mjs'
import {nextOccurrenceAt} from '../vendor/qaa/server/src/task/recurrence.mjs'

const day=86_400_000
const clock=/^([01]\d|2[0-3]):([0-5]\d)$/
const timestamp=/^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i

// HH:mm is anchored to the simulated day. An explicit instant carries
// its own date and offset. Recurrences use the same UTC game clock.
export function scheduledTime({at,afterSeconds,execute_at},now,previous,repeat){
  const supplied=[at,afterSeconds,execute_at].filter(v=>v!=null)
  if(!supplied.length)return previous
  if(supplied.length!==1)return
  let due
  if(afterSeconds!=null){
    if(!Number.isSafeInteger(afterSeconds)||afterSeconds<=0)return
    due=now+1000*afterSeconds
  }else if(at!=null){
    const hm=clock.exec(at)
    if(!hm)return
    due=Math.floor(now/day)*day+Number(hm[1])*3600000+Number(hm[2])*60000
  }else{
    const date=timestamp.exec(execute_at)?.[1]
    due=Date.parse(execute_at)
    if(!date||!Number.isFinite(due)||due<=now||new Date(date).toISOString().slice(0,10)!==date)return
  }
  if(!Number.isFinite(new Date(due).getTime()))return
  if(repeat!=='once')due=nextOccurrenceAt(due,repeat,{now,timeZone:'UTC'})
  if(due>now)return due
}

// A paused game must not fire wall-clock timeouts. The simulator calls
// fire(now) with its own clock. Task and recurrence transitions are upstream.
class GameClockScheduler extends ReminderScheduler {
  reschedule(){}
}

export class TripScheduler{
  reminders=new Map()
  constructor(ride,onDue){
    this.ride=ride
    const {manager,ctx}=ride.plans
    this.manager=manager
    this.context=ctx
    this.scheduler=new GameClockScheduler({taskManager:manager})
    this.unsubscribe=manager.subscribe(({type,task})=>{
      if(type===Event.CANCELLED){
        const number=Number(task.objective)
        if(this.reminders.get(number)?.taskId===task.id)this.reminders.delete(number)
      }
      if(type!==Event.SCHEDULED_FIRED)return
      const r=this.reminders.get(Number(task.objective))
      if(!r||task.id!==r.taskId||ride.closed)return
      const next=task.seriesId&&this.manager.list(ctx)
        .find(t=>t.seriesId===task.seriesId&&t.status==='scheduled')
      if(next)this.reminders.set(r.id,{...r,taskId:next.id,due:next.schedule.at})
      else this.reminders.delete(r.id)
      onDue(r,!!next)
    })
  }
  set(r,turn){
    const prior=this.reminders.get(r.id)
    // Only a stable trip-local number goes into the task ledger. The
    // driver's text is held for as long as the reminder is live.
    const task=this.manager.createScheduled({...this.context,turnId:String(turn.id),
      objective:String(r.id),type:r.type,schedule:{at:r.due,recurrence:r.repeat,timeZone:'UTC'},
      runner:r.type==='task'?(objective,context)=>this.ride.plans.ops.runScheduled(objective,context):null})
    this.reminders.set(r.id,{...r,taskId:task.id,series_id:task.seriesId})
    if(prior)void this.manager.cancel(prior.taskId,this.context)
    return task
  }
  cancel(id){
    const r=this.reminders.get(id)
    if(!r)return
    this.reminders.delete(id)
    void this.manager.cancel(r.taskId,this.context)
  }
  async work(action,args,turn,scope){
    let output
    const {ops}=this.ride.plans
    // AgentTaskRuntime handles cancellation only over the set the user
    // requested, e.g. all reminders must leave route searches untouched.
    const taskOperations=scope?{
      taskManager:this.manager,list:context=>ops.list(context).filter(scope),
      cancel:(id,context)=>ops.cancel(id,context)
    }:ops
    const tools=new AgentTaskRuntime({...this.context,taskOperations,
      startedLater:(origin,current)=>Number(origin)>Number(current),
      sendOutput:(_,data)=>{output=data}})
    if(action==='list')await tools.getAgentTaskStatus(turn.id,turn.id,args)
    else await tools.cancelAgentTask(turn.id,turn.id,args)
    return output
  }
  tick(now){
    if(this.reminders.size)this.scheduler.fire(now)
  }
  close(){
    this.scheduler.close()
    this.unsubscribe()
    for(const id of this.reminders.keys())this.cancel(id)
  }
}
