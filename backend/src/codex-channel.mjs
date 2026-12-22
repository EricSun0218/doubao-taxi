import {CodexExecutor} from './codex-executor.mjs'
import {EventEmitter} from 'node:events'
import {CodexRPC,endpointError} from './codex-rpc.mjs'

export const validVoices=Object.freeze(['juniper','cove'])
let lease=null
let testUsed=false
export function admission({interactive=false,env=process.env}={}){
  if(env.TAXI_NO_SPEECH==='1')throw Error('speech_unavailable')
  if(interactive)return {interactive:true}
  const seconds=Number(env.TAXI_CODEX_TEST_SECONDS)
  if(!Number.isSafeInteger(seconds)||seconds<10||seconds*1000>2147483647||testUsed)throw Error('codex_test_budget')
  return {seconds,interactive:false}
}
export const cabinRole='你是青湾出租车中的中文车载语音助手。司机对你说话，乘客只显示文字。开麦时等司机先说或等游戏发来可播报内容。'+
  '每次听到车控、导航、音乐、天气、车况、点单、游戏邮件、发简历、助手设置、记忆、时间、提醒、清单、手册、回顾、简讯、休眠和查店请求，都立即委托给后台查证或操作。忠实传递司机原话。不要自己猜测结果。'+
  '听懂后可以立即自然接话，同时处理。规划或重规划路线时先简短说明要做什么，同一轮直接执行，不等第二次确认。'+
  '不要把计划说成完成。结果只依据回执，多项一起简要说清，规划成功优先报距离和预计时间。闲聊直接回应。保护隐私，不透露内部信息。'
export function toolList(schemas){
  return schemas.map(({name,description,parameters})=>({type:'function',name,description,inputSchema:parameters,deferLoading:false}))
}
export class CodexChannel extends EventEmitter{
  constructor({interactive=false,rpc=new CodexRPC(),peer,worker}={}){
    super()
    this.interactive=interactive
    this.rpc=rpc
    this.peer=peer
    this.worker=worker
  }
  async open({instructions,tools,voice='juniper',role=cabinRole}){
    if(this.closing)throw Error('codex_disconnected')
    const bounds=admission(this)
    if(lease)throw Error('codex_busy')
    if(!bounds.interactive)testUsed=true
    lease=this
    const {rpc}=this
    const ready=Promise.withResolvers()
    const stopped=Promise.withResolvers()
    stopped.promise.catch(()=>{})
    this.interrupt=stopped.reject
    const stage=work=>Promise.race([work,stopped.promise])
    this.started=performance.now()
    const report=(stage,detail={})=>this.emit('metric',{stage,ms:Math.round(performance.now()-this.started),...detail})
    const stop=(kind,stage='rpc')=>{
      if(this.closing||this.lost)return
      report('stopped',{code:kind,origin:stage})
      this.lost=true
      if(!this.connected)this.interrupt(Error(kind))
      else this.emit('lost',kind)
      void this.close()
    }
    this.stop=stop
    this.timer=setTimeout(()=>stop('codex_timeout','connect_timeout'),36000)
    try{
      if(!this.peer){
        const {VoicePeer}=await import('../../web/live/peer.mjs')
        if(this.closing)throw Error('codex_disconnected')
        this.peer=new VoicePeer()
      }
      const {peer}=this
      peer.on('audio',data=>this.emit('audio',data))
      peer.on('connection',state=>{
        if(['connected','disconnected','failed','closed'].includes(state))report('rtc_'+state)
        if(state==='failed'||state==='closed')stop('codex_network','rtc_'+state)
      })
      peer.on('channel',state=>{if(state==='open'){report('data_open');ready.resolve()}})
      peer.on('packet',data=>this.emit('packet',data))
      peer.on('fault',()=>stop('codex_network','peer_crash'))
      rpc.on('lost',stop)
      rpc.on('rpcError',e=>report('rpc_error',{code:e.code,kind:e.kind}))
      rpc.on('notice',(method,event)=>{
        if(this.closing)return
        if(method==='thread/realtime/sdp'){
          report('answer')
          void peer.answer(event.sdp).catch(()=>stop('codex_network','sdp'))
        }else if(method==='thread/realtime/error')stop(endpointError(event.message),'service')
        else if(method==='thread/realtime/closed')stop('codex_disconnected')
        else if(method==='turn/started'&&event.turn?.id){
          // Managed handoffs disable automatic replies, but the CLI can
          // still start a mirror turn. It has no tools and owns no input.
          void rpc.call('turn/interrupt',{threadId:rpc.threadId,turnId:event.turn.id},3500).catch(()=>{})
        }
      })
      if(tools.length)this.executor=new CodexExecutor(this,this.worker)
      const [sdp]=await stage(Promise.all([peer.offer(),rpc.connect(),
        this.executor?.open({instructions,dynamicTools:toolList(tools)})]))
      report('auth')
      if(this.closing)throw Error('codex_disconnected')
      await stage(rpc.start({instructions:'这里只负责语音。座舱工具由客户端处理，不需要回应或执行。',dynamicTools:[]}))
      report('thread')
      if(this.closing)throw Error('codex_disconnected')
      const start={transport:{type:'webrtc',sdp},version:'v3',outputModality:'audio',
        includeStartupContext:false,clientManagedHandoffs:true,flushTranscriptTailOnSessionEnd:false,
        voice:validVoices.includes(voice)?voice:'juniper',initialItems:[{role:'developer',text:role}],
        realtimeStartInstructions:'只接收驾驶员的虚构车载请求。由客户端执行，不要操作或回答。',
        realtimeEndInstructions:'本次通话结束，不再执行任何动作。'}
      rpc.requested=true
      if(!bounds.interactive)this.limit=setTimeout(()=>stop('codex_idle','test_budget'),bounds.seconds*1000)
      await stage(Promise.all([rpc.realtime('start',start),ready.promise]))
      if(this.closing)throw Error('codex_disconnected')
      this.connected=true
      this.interrupt=null
      clearTimeout(this.timer)
      report('ready',{voice:start.voice,tools:tools.length})
    }catch(e){
      await this.close()
      throw Error(/^codex_[a-z_]+$/.test(e.message)?e.message:'codex_protocol')
    }
  }
  async close(){
    if(this.closing)return this.closed
    this.closing=true
    this.connected=false
    this.interrupt?.(Error('codex_disconnected'))
    this.interrupt=null
    clearTimeout(this.timer)
    clearTimeout(this.limit)
    this.closed=(async()=>{
      await Promise.allSettled([this.rpc.close(),this.executor?.close(),this.peer?.close()])
      if(lease===this)lease=null
    })()
    return this.closed
  }
}
