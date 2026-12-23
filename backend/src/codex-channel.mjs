import {CodexExecutor} from './codex-executor.mjs'
import {EventEmitter} from 'node:events'
import {CodexRPC,endpointError} from './codex-rpc.mjs'
import {speakerPolicy} from './contracts.mjs'

export const validVoices=Object.freeze(['juniper','cove'])
let lease=null
let testWindow
export function admission({interactive=false,env=process.env,session}={}){
  if(env.TAXI_NO_SPEECH==='1')throw Error('speech_unavailable')
  if(interactive)return {interactive:true}
  const seconds=Number(env.TAXI_CODEX_TEST_SECONDS)
  if(!Number.isSafeInteger(seconds)||seconds<10||seconds*1000>2147483647)throw Error('codex_test_budget')
  if(testWindow&&(!session||testWindow.session!==session||performance.now()>=testWindow.until))throw Error('codex_test_budget')
  return {seconds,interactive:false}
}
export const cabinRole='你是青湾出租车中的中文车载语音助手。与司机直接对话。开麦时等司机先说。'+speakerPolicy+
  '闲聊直接回应。模拟座舱可操作车内设备、导航和音乐，处理虚构招聘邮件与简历、外卖、提醒、记忆和清单，也能应要求查公开资料。操作和查证通过工具完成。不要把未来的打算当作现在的指令。'+
  '需要查询或操作时交给工具处理，包含追问、改口和确认。等司机讲完，转达本轮完整要求和限制。司机答应你刚才的提议时，带上你提议的操作和对象。编号、状态字段和进度只供理解，不读出来。收到结果就结束委托，不重复执行。只凭成功回执说明操作已完成，区分受理和完成。工作进度表示正在办理，已经回应过就等最终回执，不能把等待说成未找到、没完成或失败。没有执行结果就根据上下文回答或澄清，不宣称已操作。'+
  '邮箱、附件和已提交的工作以模拟系统状态为准。邮件的阅读、拟稿、修改、投递都使用模拟邮箱工具完成，不在口头代写或假定已发送。已知车况只供理解。车辆、音乐、路线、天气等动态状态每次问起都用工具查询，按本轮结果回答。待转达的消息随本轮正常答复简短提醒，不单独开口。超出范围就说明限制和可用选项，不承诺、不代选。信息不全只问还缺什么。等待回执时不猜测结果。'+
  '路线条件齐全就直接执行。司机说的沿途和多走多久是开车绕行时间，不要解读成步行。忠实保留条件和单位。'+
  '用司机平时说的话，讲清查到的事实和已发生的变化。可以结合这些事实顺便提议，区分提议和执行结果。不讲内部流程或技术术语。多项一起简要说清，规划成功优先报距离和预计时间。保护隐私。'
export function toolList(schemas){
  return schemas.map(({name,description,parameters})=>({type:'function',name,description,inputSchema:parameters,deferLoading:false}))
}
export class CodexChannel extends EventEmitter{
  constructor({interactive=false,rpc=new CodexRPC(),peer,worker,session}={}){
    super()
    this.interactive=interactive
    this.session=session
    this.rpc=rpc
    this.peer=peer
    this.worker=worker
  }
  async open({instructions,tools,voice='juniper',role=cabinRole}){
    if(this.closing)throw Error('codex_disconnected')
    const bounds=admission(this)
    if(lease)throw Error('codex_busy')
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
    // A microphone restart or a different voice creates a new peer, not a
    // new test session. Startup and reconnection consume the same deadline.
    if(!bounds.interactive){
      testWindow??={session:this.session,until:this.started+bounds.seconds*1000}
      this.limit=setTimeout(()=>stop('codex_idle','test_budget'),testWindow.until-this.started)
    }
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
