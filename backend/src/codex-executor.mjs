import {CodexRPC} from './codex-rpc.mjs'

const denied=()=>({success:false,contentItems:[{type:'inputText',text:'本次操作已经过期。'}]})

// Only this ephemeral Codex thread has the simulated tool surface. The
// realtime thread can neither grant nor execute a second copy of the task.
export class CodexExecutor{
  chain=Promise.resolve()
  constructor(channel,rpc=new CodexRPC()){
    this.channel=channel
    this.rpc=rpc
    rpc.on('lost',code=>channel.stop(code,'executor'))
    rpc.on('rpcError',e=>channel.emit('metric',{stage:'executor_error',code:e.code,kind:e.kind}))
    rpc.on('tool',(call,reply)=>{
      const job=this.active
      if(!job)return reply(denied())
      this.afterStart(job,()=>{
        if(job===this.active&&job.id===call.turnId)this.channel.emit('tool',call,reply)
        else reply(denied())
      })
    })
    rpc.on('notice',(method,e)=>{
      const job=this.active
      if(!job)return
      if(method==='item/completed'&&e.item?.type==='agentMessage'&&e.item.phase!=='commentary'){
        this.afterStart(job,()=>{if(job.id===e.turnId)job.final=e.item.text})
      }
      if(method==='turn/completed')this.afterStart(job,()=>{
        if(job!==this.active||job.id!==e.turn?.id)return
        this.active=null
        channel.emit('notice',method,{turn:e.turn,final:job.final})
      })
    })
  }
  afterStart(job,fn){
    if(job.opening)job.queue.push(fn)
    else fn()
  }
  async open(opts){
    await this.rpc.connect()
    if(!this.closed)await this.rpc.start(opts)
  }
  run(text,onStart,onError){
    this.cancel()
    const job=this.active={opening:true,queue:[]}
    // A replacement waits only for the previous start/cancel RPCs. It never
    // waits for that model's answer or the realtime transcript mirror.
    this.chain=this.chain.then(async()=>{
      if(job!==this.active)return
      const r=await this.rpc.call('turn/start',{threadId:this.rpc.threadId,input:[{type:'text',text}]})
      job.id=r?.turn?.id
      if(!job.id)throw Error('codex_protocol')
      if(job!==this.active||!onStart(job.id)){
        if(job===this.active)this.active=null
        await this.interrupt(job.id)
      }
    }).catch(e=>{
      if(job!==this.active)return
      this.active=null
      onError(e.message)
    }).finally(()=>{
      job.opening=false
      for(const resume of job.queue.splice(0))resume()
    })
  }
  async interrupt(turnId){
    if(!this.closed)await this.rpc.call('turn/interrupt',{threadId:this.rpc.threadId,turnId},3500).catch(()=>{})
  }
  cancel(){
    const job=this.active
    if(!job)return
    this.active=null
    if(job.id)this.chain=this.chain.then(()=>this.interrupt(job.id))
    for(const resume of job.queue.splice(0))resume()
  }
  close(){
    this.closed=true
    this.cancel()
    return this.rpc.close()
  }
}
