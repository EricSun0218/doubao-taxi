import {randomUUID} from 'node:crypto'
const day=86_400_000
export function nextOccurrenceAt(at,repeat,{now}){
  const period=repeat==='weekly'?day*7:day
  let next=at>now?at:at+(1+Math.floor((now-at)/period))*period
  while(repeat==='weekdays'&&[0,6].includes(new Date(next).getUTCDay()))next+=day
  return next
}

// Keep the reminder text outside the task ledger and advance only on game ticks.
export class TripScheduler{
  reminders=new Map()
  constructor(ride,onDue){
    this.ride=ride
    this.queue=ride.plans.manager
    this.onDue=onDue
    this.unsubscribe=this.queue.subscribe(({task})=>{
      if(task.status!=='cancelled')return
      const number=Number(task.objective)
      if(this.reminders.get(number)?.taskId===task.id)this.reminders.delete(number)
    })
  }
  book(r,turnId,seriesId){
    const task=this.queue.book({turnId,objective:String(r.id),kind:r.type==='task'?'scheduled_task':'reminder',
      seriesId,schedule:{at:r.due,recurrence:r.repeat}})
    this.reminders.set(r.id,{...r,taskId:task.id,series_id:seriesId})
    return task
  }
  set(r,turn){
    this.cancel(r.id)
    return this.book(r,turn.id,r.repeat==='once'?undefined:randomUUID())
  }
  cancel(id){
    const next=this.reminders.get(id)
    if(next)void this.queue.cancel(next.taskId)
  }
  tick(now){
    if(this.ride.closed)return
    for(const r of [...this.reminders.values()]){
      if(r.due>now)continue
      const current=this.queue.get(r.taskId)
      if(current.status!=='scheduled')continue
      this.reminders.delete(r.id)
      if(current.seriesId)this.book({...r,due:nextOccurrenceAt(r.due,r.repeat,{now})},current.turnId,current.seriesId)
      if(r.type==='task')this.queue.enqueue(current)
      else this.queue.publish(current,'completed')
      this.onDue(r,!!current.seriesId)
    }
  }
  async work(action,args,turn,scope){
    const all=this.queue.list().filter(t=>Number(t.turnId)<=turn.id)
    if(action==='list'){
      if(args.task_id)return {task_status:all.find(t=>t.id===args.task_id)?.status}
      return {tasks:all.map(t=>({task_id:t.id,status:t.status,kind:t.kind,series_id:t.seriesId,
        objective:t.objective,execute_at:t.schedule&&new Date(t.schedule.at).toISOString()}))}
    }
    const targets=all.filter(t=>(args.all||args.series_id&&t.seriesId===args.series_id)&&(!scope||scope(t)))
    const count=(await Promise.all(targets.map(t=>this.queue.cancel(t.id)))).filter(Boolean).length
    return {cancelled_count:count,status:count?'cancelled':'not_found',message:count?'已取消'+count+'项。':'没有可以取消的任务。'}
  }
  close(){
    for(const id of this.reminders.keys())this.cancel(id)
    this.unsubscribe()
  }
}
