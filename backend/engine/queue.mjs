import {randomUUID} from 'node:crypto'
import {EventEmitter} from 'node:events'

const active=new Set(['queued','running','scheduled'])
export class WorkQueue{
  jobs=new Map()
  events=new EventEmitter()
  busy=0
  pending=[]
  constructor(worker,limit=2){this.worker=worker;this.limit=limit}
  subscribe(listener){
    this.events.on('change',listener)
    return ()=>this.events.off('change',listener)
  }
  get(id){return this.jobs.get(id)}
  list(_,options={}){
    return [...this.jobs.values()].filter(task=>!options.active||active.has(task.status))
  }
  wait(id){return this.get(id)?.done.promise}
  publish(task,status){
    task.status=status
    this.events.emit('change',{type:'task.'+status,task})
    if(!active.has(status))task.done.resolve(status)
  }
  book(fields){
    const job={...fields,id:randomUUID(),done:Promise.withResolvers(),status:'scheduled'}
    this.jobs.set(job.id,job)
    return job
  }
  submit({objective,submissionKey},{turnId}){
    const prior=submissionKey&&this.list().find(t=>t.submissionKey===submissionKey)
    if(prior)return {...prior,reused:true}
    const job=this.book({kind:'search',objective,submissionKey,turnId})
    this.enqueue(job)
    return job
  }
  enqueue(job){
    this.pending.push(job)
    this.publish(job,'queued')
    // Publish the id and bind its goal before starting any asynchronous work.
    queueMicrotask(()=>this.drain())
  }
  drain(){
    while(this.busy<this.limit&&this.pending.length){
      const job=this.pending.shift()
      if(job.status!=='queued')continue
      this.busy++
      void this.run(job)
    }
  }
  async run(job){
    job.abort=new AbortController()
    this.publish(job,'running')
    try{
      const result=await this.worker.submit(job,{signal:job.abort.signal})
      if(job.status!=='running')return
      job.result=result.content
      this.publish(job,'completed')
    }catch(err){
      if(job.status!=='running')return
      job.error=err.message
      this.publish(job,'failed')
    }finally{
      this.busy--
      this.drain()
    }
  }
  update({taskId,instruction}){
    const task=this.get(taskId)
    if(!task||task.status==='cancelled'||task.status==='scheduled')throw Error('unknown_task')
    task.objective=instruction
    if(task.status==='running')this.worker.update(task.id)
    else if(task.status!=='queued'){
      task.done=Promise.withResolvers()
      task.error=null;task.result=null
      this.enqueue(task)
    }
  }
  async cancel(id){
    const job=this.get(id)
    if(!job||!active.has(job.status))return false
    const running=job.status==='running'
    this.publish(job,'cancelled')
    if(running){job.abort.abort();await this.worker.cancel(id)}
    return true
  }
}
