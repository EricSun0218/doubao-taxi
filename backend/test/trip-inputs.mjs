import {EventEmitter} from 'node:events'
import {setTimeout as wait} from 'node:timers/promises'
import {CodexExecutor} from '../src/codex-executor.mjs'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'

const temp=(temperature,zone)=>['vehicle_temperature_control',{action:'set',temperature,zone}]
const vol=volume=>['music_volume_control',{action:'set',volume}]
export const tasks={
  comfort:[temp(24,'rear'),['music_volume_control',{action:'decrease',delta:2}]],
  cooler:[['vehicle_temperature_control',{action:'decrease',delta:1,zone:'rear'}]],
  compare:[['spawn_thinking']],choose:[['choose_stop',{index:2}]],
  windows:[['vehicle_window_control',{action:'vent',window:'windowFR'}],['vehicle_light_control',{action:'open'}],vol(6),temp(22,'driver')],
  weather:[['weather'],['navigation_set_route_strategy',{strategy:5}]],
  quiet:[['vehicle_window_control',{action:'close',window:'windowFR'}],['music_pause']],
  seat:[['vehicle_comfort_control',{action:'open',seat:'passenger',target:'seat_cooler'}],temp(23,'rear')],
  news:[['spawn_thinking']],radio:[['music_source_control',{source:'radio'}],vol(4)],
  square:[['navigation_add_waypoint',{waypoint:'风车广场',insertPosition:'before_destination'}]]
}
// A short non-silent tone exercises the real audio clock without live speech.
const tone=Buffer.alloc(4800)
for(let i=0;i<tone.length/2;i++)tone.writeInt16LE(Math.round(3000*Math.sin(2*Math.PI*440*i/24000)),2*i)
const signal=tone.toString('base64')
// Only the wire is simulated. These are the same stamped media events,
// authenticated turn/start responses and dynamic calls as the live channel.
export class LocalChannel extends EventEmitter{
  received=0
  at=0
  sent=[]
  started=[]
  interrupts=[]
  closed=0
  autoSpeak=true
  worker=Object.assign(new EventEmitter(),{
    threadId:'local-worker',close:async()=>{},
    call:async(method,e)=>{
      if(method==='turn/interrupt'){this.interrupts.push(e.turnId);return {}}
      assert.equal(method,'turn/start')
      const id=randomUUID()
      this.started.push({id,text:e.input[0].text})
      if(this.pause)await this.pause.promise
      if(this.error)throw Error(this.error)
      return {turn:{id}}
    }
  })
  executor=new CodexExecutor(this,this.worker)
  peer={send:async data=>{this.received+=data.byteLength},context:async update=>{
    this.sent.push(update)
    if(!this.ackDisabled&&update.id)this.packet({type:'delegation.context.appended',delegation_item_id:update.id,start_ms:this.at})
    if(update.speak&&this.autoSpeak)queueMicrotask(()=>this.respond(this.reply?.(update.text)??update.text))
  }}
  async open(opts){
    assert.doesNotMatch(opts.instructions+opts.role,/周阿姨|陈先生|林小姐|晚班车|三条本地/)
    this.opts=opts
    this.connected=true
    this.packet({type:'session.started',session:{id:'session'}})
  }
  async close(){
    this.connected=false
    this.closed++
    await this.executor.close()
  }
  packet(p){this.emit('packet',p)}
  piece(text,at=this.at,from='input',id=randomUUID()){
    this.packet({type:from+'_transcript.added',start_ms:at,end_ms:at+200,item:{id,text,type:from+'_transcript'}})
    this.at=Math.max(this.at,at+200)
  }
  input(text,at=this.at+1800){
    this.user=randomUUID()
    this.piece(text,at)
    this.packet({type:'turn.created',turn:{id:this.user,role:'user',start_ms:at,end_ms:this.at}})
    return this.user
  }
  delegate(id=randomUUID(),user=this.user,offset=this.at){
    this.packet({type:'delegation.created',item:{id,type:'delegation',target:'client',user_bidi_turn_id:user},offset_ms:offset})
    return id
  }
  async bound(n=this.started.length||1){
    const until=performance.now()+3000
    while(!this.started[n-1]||this.executor.active?.opening){
      if(performance.now()>until)throw Error('delegation_timeout')
      await wait(4)
    }
    return this.started[n-1].id
  }
  async command(text){
    const n=this.started.length+1
    this.input(text)
    this.delegate()
    return this.bound(n)
  }
  sound(){this.emit('audio',{data:signal})}
  respond(text){this.piece(text,this.at,'output');this.sound()}
  call(callId,tool,args,turnId=this.started.at(-1)?.id){
    return new Promise(resolve=>this.worker.emit('tool',{tool,callId,arguments:args,turnId},resolve))
  }
  finish(id=this.started.at(-1)?.id,status='completed',final=''){
    if(final)this.worker.emit('notice','item/completed',{turnId:id,item:{type:'agentMessage',phase:'final_answer',text:final}})
    this.worker.emit('notice','turn/completed',{turn:{id,status}})
  }
  async request(text,cmds){
    const id=await this.command(text)
    this.respond('好的，')
    const replies=await Promise.all(cmds.map(([tool,args])=>this.call(randomUUID(),tool,args||(tool==='spawn_thinking'?{objective:text}:{}),id)))
    for(const r of replies)assert.ok(r.success,r.contentItems[0].text)
    this.finish(id)
    await wait(3)
  }
}
