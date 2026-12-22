import {fork} from 'node:child_process'
import {EventEmitter} from 'node:events'

// Native libwebrtc stays in an isolated process. Pass no provider secrets,
// user profile, local scripts, browser permissions or CLI flags.
export class VoicePeer extends EventEmitter{
  waiting=new Map()
  fail(){
    if(this.closed||this.fault)return
    this.fault=true
    for(const task of this.waiting.values())task.reject(Error('codex_network'))
    this.waiting.clear()
    this.emit('fault','peer_crash')
  }
  async request(op,data){
    if(this.closed||this.fault||!this.worker?.connected)throw Error('codex_disconnected')
    const task=Promise.withResolvers()
    this.waiting.set(op,task)
    this.worker.send({op,data},e=>{if(e)this.fail()})
    return task.promise
  }
  async offer(){
    if(this.closed||this.worker)throw Error('codex_disconnected')
    const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(SystemRoot|windir|TEMP|TMP)$/i.test(key)))
    const p=this.worker=fork(new URL('./media.mjs',import.meta.url),[],{
      stdio:['ignore','ignore','ignore','ipc'],windowsHide:true,execArgv:[],env,serialization:'advanced'})
    p.on('message',({event,data})=>{
      if(this.closed)return
      if(this.waiting.has(event)){
        this.waiting.get(event).resolve(data)
        this.waiting.delete(event)
      }else if(event==='fault')this.fail()
      else if(['channel','connection','audio','packet'].includes(event))this.emit(event,data)
    })
    p.on('error',()=>this.fail())
    this.exited=new Promise(resolve=>p.once('close',()=>{resolve();this.fail()}))
    return this.request('offer')
  }
  async answer(sdp){if(!this.closed)await this.request('answer',sdp)}
  context(data){return this.post('context',data)}
  send(buffer){return this.post('pcm',buffer)}
  async post(op,data){
    if(this.closed)return
    if(!this.worker?.connected)throw Error('codex_network')
    await new Promise((resolve,reject)=>this.worker.send({op,data},e=>e?reject(e):resolve()))
  }
  async close(){
    if(this.closed)return this.exited
    this.closed=true
    for(const task of this.waiting.values())task.reject(Error('codex_disconnected'))
    this.waiting.clear()
    const p=this.worker
    if(!p)return
    if(p.connected)p.send({op:'close'},()=>{})
    const timer=setTimeout(()=>p.kill(),1200)
    await this.exited
    clearTimeout(timer)
    this.removeAllListeners()
  }
}
