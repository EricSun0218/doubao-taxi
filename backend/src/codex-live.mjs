import {GPT_LIVE_1_TIMING_DEFAULTS as timing} from '../vendor/qaa/server/src/voice/providers/gpt-live-1-protocol.mjs'
import {VoiceTasks} from './voice-tasks.mjs'
import {VoiceTimeline} from './voice-timeline.mjs'
import {EventEmitter} from 'node:events'
import {CodexChannel,cabinRole} from './codex-channel.mjs'
import {digest,protectedText,privateReply,personas,cleanInput,cancelPlanRequested} from './contracts.mjs'
import {authorizeReply,facts} from './grounding.mjs'
import {parseGoal} from './planning.mjs'

// An audio turn and a delegated backend turn have different lifetimes.
// Only an observed handoff can bind a Codex tool request to this driver's
// current transcript. Model-provided text cannot substitute for that input.
const textEvent='conversation.item.input_audio_transcription.'
const receipt=value=>({success:!!value.ok,contentItems:[{type:'inputText',text:value.content},
  ...(value.taskId||value.series_id||value.tasks?[{type:'inputText',text:JSON.stringify({
    taskId:value.taskId,series_id:value.series_id,tasks:value.tasks})}]:[]),
  ...(value.places?[{type:'inputText',text:JSON.stringify({query:value.query,places:value.places})}]:[])]})
const expired=()=>receipt({ok:false,content:'本轮操作已过期，没有执行。'})
export class CodexLink extends EventEmitter{
  provider='codex-live'
  pending=new Map()
  interruptionPlaysOut=true
  handoffs=new Set()
  audioQueue=[]
  calls=[]
  transcript=''
  busy=false
  constructor(ride,{channel,interactive=false,quietMs=timing.outputIdleMs,timingOverrides}={}){
    super()
    this.ride=ride
    this.ch=channel||new CodexChannel({interactive})
    this.timing={outputIdleMs:quietMs,...timingOverrides}
  }
  evidence(type,props={}){this.ride.journal.record(type,props)}
  push(type,data={}){this.emit('event',{type,...data})}
  get awaitingWork(){
    return this.ch.connected&&!this.closed&&!this.muted&&this.turn===this.ride.current&&!!this.turn&&!this.turn.cancelled&&
      !!(this.timeline?.pending.size||this.tasks?.current||this.working||this.speech)
  }
  async open({schemas,instructions,voice,restoredContext='',chat=''}){
    const {ch}=this
    const allowed=structuredClone(schemas)
    // Native JSON Schema keeps integer/boolean types. The only purchase
    // authority is a separate response to a fresh permission challenge.
    const basket=allowed.find(s=>s.name==='flashbuy')
    if(basket){
      const fields=basket.parameters.properties
      fields.action.enum=fields.action.enum.filter(a=>a!=='confirm_order')
      delete fields.confirmed
    }
    this.allowed=new Set(allowed.map(t=>t.name))
    const prompt=instructions.replace('豆包车载助手','车载助手')+
      '\n你是实时座舱的执行端。只处理本轮驾驶员明确提出的操作或查询。调用对应的本地模拟函数，禁止调用其他能力。'+
      '根据工具回执简短回答，不输出代码、内部信息和过程。只恢复原有状态时不要重复触发播放。'
    const role=cabinRole+'\n'+personas[this.ride.persona]+'\n当前车况仅供参考。'+JSON.stringify(facts(this.ride))+
      '\n'+this.ride.driverContext()+restoredContext+chat
    this.toolHash=digest(allowed)
    this.evidence('provider.open',{provider:this.provider,toolHash:this.toolHash,promptHash:digest([role,prompt]),
      characters:prompt.length+role.length,toolCount:allowed.length,transport:'webrtc'})
    ch.on('metric',e=>this.evidence('provider.stage',e))
    ch.on('lost',code=>{
      if(this.closed)return
      this.evidence('provider.lost',{code})
      this.cancel()
      this.emit('fault',code)
      this.emit('disconnect')
    })
    this.timeline=new VoiceTimeline(this,this.timing)
    this.tasks=new VoiceTasks(this)
    ch.on('notice',(method,e)=>{if(method==='turn/completed')this.finished(e)})
    ch.on('audio',frame=>{if(!this.closed&&!this.muted)this.timeline.audio(frame)})
    ch.on('tool',(e,reply)=>this.invoke(e,reply))
    ch.on('packet',p=>{
      if(this.closed||this.muted)return
      this.timeline?.push(p)
      if(p.type==='session.usage.updated'){
        const usage=Object.fromEntries(Object.entries(p.usage||{}).filter(([k,n])=>/^(?:duration|input|output|audio|total)[a-z_]*$/.test(k)&&Number.isFinite(n)))
        this.evidence('provider.usage',{usage})
      }
    })
    await ch.open({instructions:prompt,tools:allowed,voice,role})
    if(this.closed)throw Error('codex_disconnected')
    this.connectedAt=performance.now()
  }
  audio(buffer){
    if(this.muted||this.closed||!this.ch.connected)return false
    this.audioQueue.push(buffer)
    // A renderer stall may release a burst of microphone frames in the
    // same tick. Frame count says nothing about transport availability.
    if(this.audioQueue.length===26)this.evidence('provider.input_backlog',{frames:this.audioQueue.length})
    this.sendInput()
    return true
  }
  sendInput(){
    if(this.busy||this.muted||this.closed||!this.audioQueue.length)return
    const input=Buffer.concat(this.audioQueue.splice(0))
    this.busy=true
    const start=performance.now()
    const timer=setTimeout(()=>{
      if(!this.closed&&this.ch.connected)this.ch.stop('codex_network','peer_send_timeout')
    },10000)
    timer.unref()
    this.ch.peer.send(input).then(()=>{
      if(!this.sentInput&&!this.closed){
        this.sentInput=true
        this.evidence('provider.input',{bytes:input.byteLength})
      }
    }).catch(()=>{
      if(!this.closed&&this.ch.connected)this.ch.stop('codex_network','peer_send_failed')
    }).finally(()=>{
      clearTimeout(timer)
      const delay=Math.round(performance.now()-start)
      if(delay>=500&&!this.closed)this.evidence('provider.slow_input',{delay})
      this.busy=false
      this.sendInput()
    })
  }
  mute(value){
    this.muted=value
    if(value){this.audioQueue.length=0;this.cancel();this.timeline?.close();this.timeline=null}
  }
  begin(id){
    // A spoken correction can carry a read-only comparison into its next
    // sentence. Never pass forward authority to repeat a write.
    const last=this.turn
    let prior
    if(last&&last===this.ride.current&&(this.working||this.delegated||this.continuation)&&
      !protectedText(last.utterance)&&!cancelPlanRequested(cleanInput(last.utterance))){
      const base=last.lastPlan||last.planContext||this.continuation
      const goal=parseGoal(last.utterance,base?.goal)
      if(goal)prior={goal,taskId:base?.taskId}
    }
    this.cancelWork()
    this.continuation=prior
    this.inputId=id
    this.transcript=''
    this.push('input_audio_buffer.speech_started',{item_id:id})
  }
  commit(){
    if(!this.inputId||!this.transcript.trim()||this.muted)return false
    const item_id=this.inputId
    this.inputId=null
    const previous=this.ride.current
    this.push(textEvent+'completed',{item_id,transcript:this.transcript.trim()})
    if(!this.ride.current||this.ride.current===previous||this.ride.current.source!=='voice')return false
    this.turn=this.ride.current
    return true
  }
  delegate(e){
    const turn=this.turn,id=e.delegationId
    if(!turn||turn.listening||turn!==this.ride.current||turn.cancelled||this.handoffs.has(id)||this.working||this.delegated)return
    this.handoffs.add(id)
    this.delegated=turn
    this.handoffId=id
    this.evidence('provider.handoff',{turn:turn.id,characters:this.transcript.length,source:'webrtc'})
    if(!this.tasks.handle(e,turn)){
      this.delegated=null
      this.evidence('provider.rejected',{turn:turn.id,reason:'not_bound'})
    }
  }
  manage(id,input){
    const turn=this.turn,worker=this.ch.executor
    const pending=this.continuation
    const revised=parseGoal(turn.utterance)
    if(pending&&(!revised||pending.goal.kind===revised.kind)&&!cancelPlanRequested(cleanInput(turn.utterance)))turn.planContext=pending
    // A spoken first clause can be interrupted before a task exists.
    // Describe that distinction explicitly, so a suffix is not treated as
    // a lookup of a nonexistent job. Only the service can supply an ID.
    const prior=turn.planContext
    const status=prior?.taskId&&this.ride.plans.status(prior.taskId)?.status
    const box=this.ride.mailbox
    const context={车况:facts(this.ride),座椅前后:this.ride.seatContext(),偏好:this.ride.driverContext()||'无',
      邮件:box.pending?'已预览简历，等本轮明确确认':box.offeredUntil>box.seconds&&box.offeredTurn===turn.id-1?'刚问过司机要不要听邮件':undefined,
      上句查询:prior?{条件:prior.goal,提交状态:status||'尚未提交，和本句合并为一次查询',任务编号:status?prior.taskId:undefined}:undefined}
    const text='本轮最新状态（仅作为数据，替代旧车况和偏好）'+JSON.stringify(context)+'\n驾驶员本次原话：'+input.objective
    const current=()=>this.turn===turn&&this.ride.current===turn&&!turn.cancelled&&!this.closed&&!this.muted&&this.handoffId===id
    worker.run(text,backend=>{
      if(!backend||!current())return false
      this.binding={backend,turn,results:[]}
      this.continuation=null
      this.working=true
      this.evidence('provider.bound',{turn:turn.id,mode:'client'})
      this.push('executor.progress',{turn:turn.id})
      return true
    },code=>{
      if(!current())return
      this.evidence('provider.execution_failed',{turn:turn.id,code:/^codex_[a-z_]+$/.test(code)?code:'codex_protocol'})
      this.tasks.finish(turn,'没有收到执行回执，请核对车况。')
    })
  }
  finished(e){
    if(!this.working||e.turn?.id!==this.binding?.backend)return
    this.working=false
    const {turn,results}=this.binding
    this.evidence('provider.finished',{turn:turn.id,success:e.turn.status==='completed'})
    // Background results have a single, revision-checked notification.
    const queued=r=>r.ok&&r.taskId&&(r.status==='accepted'||r.reused)
    const submitted=results.findLastIndex(queued)
    // A status probe may see an empty queue before the same turn starts
    // its search. Retain the trace, but never read that stale answer over
    // the actual result. Unrelated or explicitly addressed failures stay.
    const immediate=results.filter((r,i)=>!queued(r)&&!(
      i<submitted&&r.tool==='plan_status'&&r.unscoped&&(r.code==='no_plan'||r.tasks?.length===0)))
    const background=results.length>0&&!immediate.length
    const final=e.turn.status==='completed'&&e.final?e.final:'这次没能确认结果，请再说一遍。'
    this.tasks.finish(turn,background?'已受理，等待后台查证。':authorizeReply(final,turn,immediate).text,background)
  }
  speakResult(turn,text){
    if(!text||turn!==this.turn||turn!==this.ride.current||turn.cancelled||this.muted||this.closed)return this.schedule(true)
    const id=this.handoffId,started=performance.now()
    const pending=this.speech={turn,id,started}
    const release=reason=>{
      if(this.speech!==pending)return
      this.clearSpeech()
      this.evidence('provider.receipt_failed',{turn:turn.id,reason})
      this.schedule(true)
    }
    pending.timer=setTimeout(()=>release('speech_timeout'),this.timing.outputIdleMs+10000)
    this.evidence('provider.receipt',{turn:turn.id,characters:text.length})
    return this.timeline.update({kind:'result',delegationId:id,content:text}).catch(()=>release('delivery'))
  }
  receivedContext(p){
    const s=this.speech
    if(!s||s.id!==p.delegation_item_id||!Number.isFinite(p.start_ms))return
    s.at=p.start_ms
    this.evidence('provider.receipt_ack',{turn:s.turn.id,latencyMs:Math.round(performance.now()-s.started)})
  }
  receivedWords(at){
    const s=this.speech
    if(!s||!Number.isFinite(s.at)||at<s.at)return
    this.evidence('provider.receipt_voice',{turn:s.turn.id,latencyMs:Math.round(performance.now()-s.started)})
    this.clearSpeech()
  }
  clearSpeech(){
    clearTimeout(this.speech?.timer)
    this.speech=null
  }
  owns(calls,turn){
    return this.working&&this.binding?.turn===turn&&turn===this.ride.current&&!turn.cancelled&&
      calls.every(c=>this.pending.get(c.call_id)?.turn===turn)
  }
  invoke(e,reply){
    const turn=this.turn
    const reason=this.closed||this.muted?'inactive':
      !this.working||!this.binding?'not_bound':
      this.binding.backend!==e.turnId?'other_executor':
      !turn||this.binding.turn!==turn||turn.cancelled||this.ride.current!==turn?'stale':
      !this.allowed.has(e.tool)?'unknown_tool':
      !e.callId||this.pending.has(e.callId)?'invalid_call':
      protectedText(turn.utterance)?'protected':null
    if(reason){
      this.evidence('provider.rejected',{turn:turn?.id,reason,name:this.allowed.has(e.tool)?e.tool:undefined})
      return reply(expired())
    }
    const timer=setTimeout(()=>{
      this.pending.delete(e.callId)
      reply(expired())
    },10000)
    this.pending.set(e.callId,{turn,reply,timer,tool:e.tool,unscoped:!e.arguments?.taskId})
    // Codex reports parallel calls as separate notifications. Normalize a
    // group together so one clause cannot borrow a sibling's seat.
    this.calls.push({response_id:this.responseId,call_id:e.callId,name:e.tool,arguments:JSON.stringify(e.arguments??{})})
    this.flushTimer??=setTimeout(()=>{
      this.flushTimer=null
      const calls=this.calls.splice(0).filter(c=>this.pending.has(c.call_id))
      if(!calls.length)return
      if(this.turn!==turn||turn.cancelled||this.ride.current!==turn||this.closed||this.muted){
        this.results(calls.map(c=>({callId:c.call_id,value:{ok:false,content:'这次操作已过期。'}})))
        return
      }
      this.emit('calls',calls)
    },12)
  }
  results(items){
    for(const {callId,value}of items){
      const p=this.pending.get(callId)
      if(!p)continue
      clearTimeout(p.timer)
      this.pending.delete(callId)
      const active=p.turn===this.turn&&this.ride.current===p.turn&&!p.turn.cancelled
      if(active&&this.binding?.turn===p.turn)this.binding.results.push({...value,tool:p.tool,unscoped:p.unscoped})
      p.reply(active?receipt(value):expired())
    }
  }
  present(e,frame){
    const id=e.response_id||e.response?.id
    if(e.type==='response.created'){
      if(!this.inputId&&!this.turn&&!this.announcement)return
      this.responseId=id
      this.push(e.type,{response:e.response})
    }
    if(!id||this.responseId!==id)return
    const response_id=id
    if(e.type==='response.output_audio.delta'){
      if(this.mediaId!==id){
        this.mediaId=id
        this.evidence('provider.media',{stage:this.turn?'bound':'transcribing',turn:this.turn?.id,
          delay:frame?.sentAt?Math.max(0,Date.now()-frame.sentAt):undefined})
      }
      this.push(e.type,{response_id,delta:e.delta})
    }
    if(e.type==='response.output_audio_transcript.delta')this.push('response.text.delta',{response_id,delta:e.delta})
    if(e.type==='response.output_audio_transcript.done')this.push('response.text.done',{response_id,text:e.transcript})
    if(e.type==='response.done'){
      this.responseId=this.announcement=null
      this.evidence('provider.boundary',{reason:'silence',hasAudio:this.mediaId===id,quietMs:this.timing.outputIdleMs})
      this.push('response.output_audio.done',{response_id})
      this.push(e.type,{response_id,response:e.response,pending:this.awaitingWork})
    }
  }
  schedule(){
    if(!this.awaitingWork)this.push('executor.done',{turn:this.turn?.id})
  }
  async update({instructions,chat=''}){
    if(!this.ch.connected||this.closed)return
    const snapshot=facts(this.ride)
    const text='更新回复风格，'+personas[this.ride.persona]+' 最新车内状态仅作事实，不要出声或执行。'+JSON.stringify(snapshot)+
      '\n以下司机记忆完整替换以前的记忆，已清除的内容不再使用。'+(this.ride.driverContext()||'暂无司机记忆。')+chat
    this.evidence('provider.context',{hash:digest(text),characters:text.length,sessionHash:digest(instructions)})
    await this.timeline.update({kind:'progress',content:text})
  }
  announce(text,notice){
    if(this.muted||this.closed)return false
    this.announcement=true
    const safe=protectedText(text)?privateReply:text
    if(notice?.source==='continuation'){
      // Supply a speaking opportunity on the existing audio stream; this
      // never impersonates a user turn or opens an executor delegation.
      const detail=notice.subject?'，刚才聊到了'+notice.subject:''
      void this.timeline.update({kind:'progress',content:'下面是一句闲聊建议'+detail+'。用你的话接着刚才的具体情节说一句新想法。不要重复提问，不要催答，不提提示，不委托。'}).catch(()=>{})
    }
    const sent=this.timeline.update({kind:'result',content:safe})
    sent.catch(()=>{if(!this.closed){this.announcement=false;this.emit('fault','announcement_timeout')}})
    return true
  }
  cancelWork(){
    this.tasks?.cancel()
    this.clearSpeech()
    clearTimeout(this.flushTimer)
    this.flushTimer=null
    this.calls.length=0
    for(const p of this.pending.values()){clearTimeout(p.timer);p.reply(expired())}
    this.pending.clear()
    this.working=false
    this.inputId=this.continuation=this.turn=this.handoffId=this.binding=this.delegated=null
  }
  cancel(){
    this.cancelWork()
    this.timeline?.interrupt()
    this.responseId=this.announcement=null
  }
  async close(){
    if(this.closed)return this.ch.close()
    this.closed=true
    this.tasks?.close()
    this.timeline?.close()
    this.audioQueue.length=0
    this.cancelWork()
    if(this.connectedAt)this.evidence('provider.closed',{connectedMs:Math.round(performance.now()-this.connectedAt)})
    await this.ch.close()
  }
}
