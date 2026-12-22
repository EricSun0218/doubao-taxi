import { EventEmitter } from 'node:events'
import { CockpitEnvironmentOutbox } from '../vendor/qaa/examples/smart-cockpit/client/src/projections/environment-events.js'
import { RealtimePresentationRuntime,acceptsPlaybackReceipt } from '../vendor/qaa/server/src/voice/realtime-presentation-runtime.mjs'
import { RealtimeInputRuntime } from '../vendor/qaa/server/src/voice/realtime-input-runtime.mjs'
import { TurnTranscripts } from '../vendor/qaa/server/src/frontend/tools/turn-transcripts.mjs'
import { VoiceContext } from './voice-context.mjs'
import { InputAssetRegistry } from '../vendor/qaa/server/src/voice/input-asset-registry.mjs'
import { GatewayServerEvent } from '../vendor/qaa/shared/protocol/realtime-events.mjs'
import { InputHealth } from './input-health.mjs'
import { Companion } from './companion.mjs'
import { spokenLead,safeContinuation } from './dialogue.mjs'
import { safeArgs } from './trace.mjs'
import { RealtimeTurnState } from '../vendor/qaa/server/src/voice/realtime-turn-state.mjs'
import { AnnouncementWindow } from '../vendor/qaa/server/src/voice/announcement/announcement-window.mjs'
import { ReconnectBackoff } from '../vendor/qaa/server/src/voice/reconnect-backoff.mjs'
import { DoubaoLink, voices, normalizeBatch, voiceTools } from './doubao.mjs'
import {CodexLink} from './codex-live.mjs'
import {validVoices} from './codex-channel.mjs'
import { protectedText, privateReply, digest, personas } from './contracts.mjs'

// Short on-screen readings come from successful effects, never from an
// unverified assistant transcript. This never gates the audio stream.
function instrument(ride,receipts){
  if(receipts.some(r=>!r.ok))return ''
  const {vehicle:v,music:m}=ride.snapshot()
  const zones={driver:['主驾',v.acTemp],passenger:['副驾',v.passengerTemp],rear:['后排',v.rearTemp]}
  const readings=new Set()
  for(const r of receipts){
    if(r.temperatureZone){
      const active=r.temperatureZone==='all'?Object.keys(zones):r.temperatureZone==='front'?['driver','passenger']:[r.temperatureZone]
      for(const key of active)if(zones[key])readings.add(zones[key].join(' ')+'℃')
    }
    if(r.tool==='music_volume_control')readings.add(m.muted?'音乐已静音':'音量 '+m.volume)
  }
  return [...readings].join(' · ')
}
const asr='conversation.item.input_audio_transcription.'
const receivedAt=Symbol('receivedAt')
const assertsSuccess=/已经?把.{0,30}(?:调|设|开|关|加|改|切|放|收藏|删|降|升)|已(?:经)?(?:为你|帮你)?(?:调|设|开|关|加|改|下单|开始导航|完成|播放|降低|提高|打开|启动)|(?:调|改|开|关|加|设)好了|成功下单/
function guard(text,turn) {
  if(protectedText(text) || (turn.private && text!==privateReply))
    return privateReply
  const stopClaim=/(?:已|成功).{0,38}(?:加到|加入|添加|设为|设置为|列为).{0,12}(?:途经|经停|下一站)|已.{0,18}(?:加好|添加好).{0,12}(?:站|店|途经点)/.test(text)
  const stopWritten=turn.receipts.some(x=>x.ok&&
    (['choose_stop','navigation_add_waypoint'].includes(x.tool)||(x.tool==='navigation_start'&&x.withStops)))
  if(stopWritten&&!turn.receipts.some(x=>x.ok&&['navigation_start','navigation_change_destination'].includes(x.tool))&&/(?:路线|路程|行程|路径)(?:还|也|仍然|都)?(?:没改|没变|不变|没有变|未改变|未变|没有改)|没改原路线/.test(text)){
    const selected=turn.receipts.find(x=>x.ok&&['choose_stop','navigation_add_waypoint'].includes(x.tool))
    return (selected?.content||'已添加途经点。')+'终点不变，途经路线已更新。'
  }
  if(stopClaim&&!stopWritten){
    const blocked=turn.receipts.find(x=>!x.ok&&['choose_stop','navigation_add_waypoint'].includes(x.tool))
    return blocked?.content||'没有添加途经点，请确认要加哪一站。'
  }
  const setZones=new Set(turn.receipts.filter(x=>x.ok&&x.temperatureZone).map(x=>x.temperatureZone))
  if(setZones.size&&!setZones.has('all')&&assertsSuccess.test(text)){
    const labels={driver:'主驾',passenger:'副驾',rear:'后排',all:'全车'}
    for(const [zone,label] of Object.entries(labels)){
      if(setZones.has(zone))continue
      if(new RegExp(label+'(?:的)?(?:空调|温度|冷气|区域|对应温度|已调).{0,14}(?:度|调好|设好)').test(text)){
        const facts=turn.receipts.filter(x=>x.ok&&x.temperatureZone).map(x=>x.content)
        return [...new Set(facts)].join('。')
      }
    }
  }
  if(/(?:已(?:经)?|成功).{0,18}(?:发出|发送|投递|寄出|发给).{0,12}(?:邮件|简历|HR)|(?:简历|邮件).{0,10}(?:已发|发出去了|投递成功|已寄)/i.test(text)&&
     !turn.receipts.some(r=>r.tool==='game_mail'&&r.ok&&r.status==='sent'))
    return '没有收到发信成功的回执，请查看游戏邮箱。'
  const basket=turn.receipts.findLast(r=>r.ok&&r.tool==='flashbuy')
  if(basket?.status==='selecting'&&/下单|确认|加[入到].?购物车|已点/.test(text))
    return '可选商品有'+basket.listing+'。请选定商品和数量，再核对总价。'
  if(basket?.status==='awaiting_confirm'){
    const quoted=[...text.replace(/\s+/g,'').matchAll(/(\d+(?:\.\d+)?)元/g)].map(x=>Number(x[1]))
    if(quoted.at(-1)!==basket.total||/已(?:经)?(?:成功)?下单|订单号|已经提交/.test(text))
      return '模拟订单，'+basket.summary+'请确认是否下单。'
    return null
  }
  const failed=turn.receipts.find(x=>!x.ok)
  if (assertsSuccess.test(text) && failed && turn.receipts.some(x=>x.ok) && !/未能|不能|无法|失败|没法|没有|未完成|未成功|不支持|(?:没|未)(?:能)?(?:查|找|获取|搜|拿|取|读)到|(?:查|找|获取|搜|拿|取|读)不到/.test(text))
    return '仅部分完成。'+(failed.content||'请核对车况。')
  if (assertsSuccess.test(text) && !turn.receipts.some(x=>x.ok && !x.status))
    return turn.receipts.find(x=>!x.ok)?.content || '还没有收到成功回执，请再确认一下。'
  if (/已(?:经)?(?:成功)?下单/.test(text) && !turn.receipts.some(x=>x.ok&&x.content.includes('已下单')))
    return '订单还没提交。'
  return null
}

const voiceOptions={'codex-live':validVoices,'doubao-seeduplex':Object.keys(voices)}
export const defaultVoiceProvider=interactive=>interactive?'doubao-seeduplex':'codex-live'

export class Realtime extends EventEmitter {
  turns=new RealtimeTurnState()
  window=new AnnouncementWindow()
  backoff=new ReconnectBackoff()
  responses=new Map()
  notices=[]
  environment=new CockpitEnvironmentOutbox()
  sentSkills=new Set()
  epoch=0
  muted=false
  ready=false
  closing=false
  constructor(ride,{interactive=false,doubaoKey,makeLink,voice,reconnect=!!makeLink,idleMs=makeLink?12500:25500}={}) {
    super()
    this.ride=ride
    this.conversation=new VoiceContext(ride)
    this.interactive=interactive
    if(interactive&&ride.town){
      this.companion=new Companion(ride.snapshot())
      this.onState=state=>this.companion.observe(state)
      this.onCommit=()=>{this.companion.quietSince=performance.now()}
      this.onMail=change=>this.companion.mailChanged(change)
      this.onPreference=({persona,initiative})=>{
        const chatMode=initiative==='pause'?'off':initiative==='resume'?this.companion.resumeMode():undefined
        this.configure({persona,chatMode}).catch(()=>{if(!this.closing)this.fault('status_sync_failed')})
      }
      ride.on('chat.preference',this.onPreference)
      ride.mailbox.on('change',this.onMail)
      ride.on('state',this.onState)
      ride.on('committed',this.onCommit)
    }
    this.provider=defaultVoiceProvider(interactive)
    const choices=voiceOptions[this.provider]
    this.voice=choices.includes(voice)?voice:choices[0]
    this.makeLink=makeLink||((provider)=>provider==='doubao-seeduplex'?new DoubaoLink({interactive,key:doubaoKey}):new CodexLink(ride,{interactive}))
    this.reconnect=reconnect
    this.idleMs=idleMs
    this.onNotice=(notice,event)=>this.enqueue(notice,event)
    ride.on('notice',this.onNotice)
  }
  event(type,data={}){this.emit('frame',{type,...data})}
  record(type,data={}){ this.ride.journal.record(type,data) }
  profile(){
    return {provider:this.provider,voice:this.voice,persona:this.ride.persona,chatMode:this.companion?.mode}
  }
  voiceContext(){
    const instructions=this.ride.instructions()+this.restoredContext
    const chat=this.companion?.context()||''
    // Codex has separate speech and execution channels. Only the speaker
    // receives the conversational context.
    if(chat&&this.provider==='codex-live')return {instructions,chat}
    const suggest=chat?'\n如果司机聊的是自己的爱好、故事或打算，可用一次 chat_follow_up 准备一句稍后接话的内容。先正常回答司机，留给稍后的那句话不要在这轮说。不要对车控、问答、私事使用。':''
    return {instructions:instructions+chat+suggest}
  }
  async connect(){
    if(this.closing)throw Error('session_closed')
    if(this.connecting)return this.connecting
    if(this.ready)return
    if(this.suspending)await this.suspending
    if(this.closing)throw Error('session_closed')
    if(this.muted&&this.link?.provider)throw Error('speech_closed')
    const link=this.link=this.makeLink(this.provider)
    this.restoredContext=this.conversation.restore()
    this.presentation=this.presentationRuntime()
    this.inputs=this.inputRuntime()
    const epoch=++this.epoch
    const current=()=>!this.closing&&epoch===this.epoch
    const context=this.voiceContext(),{instructions}=context,phase=this.ride.routePhase()
    link.on('event',event=>{if(current())this.receive(event)})
    link.on('calls',calls=>{
      if(current()) this.runCalls(calls,link,epoch).catch(()=>this.fault('batch_failed'))
    })
    link.on('fault',code=>{
      if(!current())return
      // Only a live session can disconnect. An unsuccessful handshake is
      // reported by open(), with its own recoverable/final classification.
      if(this.ready)this.fault(code)
      else this.record('voice.open_fault',{code})
    })
    link.on('disconnect',()=>{
      if(!current())return
      if(!this.ready)return
      this.ready=false
      this.reset('disconnect')
      this.record('voice.disconnected')
      this.event('disconnected',{manual:!this.reconnect})
      if(this.reconnect)this.scheduleReconnect()
    })
    this.connecting=link.open({schemas:this.ride.harness.schemas,liveChat:!!this.companion,...context,voice:this.voice,restoredContext:this.restoredContext}).then(async()=>{
      if(!current())return
      clearTimeout(this.retry)
      this.ready=true
      this.synced={phase,...context}
      this.backoff.reset()
      if(this.muted)link.mute(true)
      this.record('voice.connected',{epoch,provider:this.provider,voice:this.voice,instructions:digest(instructions),schemaHash:link.toolHash??digest(voiceTools(this.ride.harness.schemas))})
      if(this.interactive&&!this.muted)this.monitorInput()
      this.event('ready',{muted:this.muted,...this.profile()})
      this.pump()
    }).catch(async error=>{
      if(current()){
        this.epoch++
        await link.close()
      }
      throw error
    }).finally(()=>{this.connecting=null})
    return this.connecting
  }
  fault(code) {
    this.record('voice.fault',{code})
    this.event('fault',{code})
  }
  watch(stage){
    clearTimeout(this.watchTimer)
    if(!stage||this.closing)return
    // PCM can arrive faster than real time. Some provider sessions hold
    // response.done until the wall clock catches up with the last sample.
    // The inactivity allowance starts after that bounded playout horizon.
    const r=this.currentResponse
    const pending=stage==='waiting_terminal'&&r?.firstPacketAt!==undefined
      ?Math.max(0,Math.ceil(r.received/48-(performance.now()-r.firstPacketAt))):0
    if(pending>1000)this.record('voice.playout_grace',{turn:r.owner?.turn.id,bytes:r.received,pendingMs:pending})
    this.watchTimer=setTimeout(()=>this.recover(stage),this.idleMs+pending)
    this.watchTimer.unref?.()
  }
  recover(stage){
    if(this.closing||!this.ready||this.recovering)return
    // A quiet media track does not indicate a dead link while the
    // authenticated task handoff or executor remains in flight. Leave the
    // microphone live for interruption and the original turn for receipts.
    if(this.link?.awaitingWork&&this.link.turn===this.active?.turn){
      this.record('provider.delayed',{turn:this.active.turn.id,stage:this.link.working?'executor':'handoff'})
      this.event('executor.waiting',{turn:this.active.turn.id})
      return
    }
    this.record('voice.stall',{stage,bytes:this.currentResponse?.received||0})
    this.fault('speech_stalled')
    this.recovering=true
    // Clear ownership before emitting another provider request. A reconnect
    // restores the facts but never resubmits the previous user command.
    this.link.cancel()
    if(!this.reconnect){
      if(this.link?.provider)this.suspend()
      this.reset('stalled')
      this.recovering=false
      return
    }
    this.event('disconnected')
    this.reopen().catch(error=>this.scheduleReconnect(error)).finally(()=>{this.recovering=false})
  }
  scheduleReconnect(error){
    clearTimeout(this.retry)
    if(this.closing||this.ready)return
    if(this.backoff.attempt>=4||error?.message==='speech_unavailable')return this.fault('reconnect_stopped')
    const backoff=this.backoff.next()
    const delay=error?.message==='speech_provider_45000292'?65000:backoff
    this.event('retry',{delay})
    this.record('voice.retry',{delay})
    this.retry=setTimeout(()=>this.connect().catch(e=>this.scheduleReconnect(e)),delay)
  }
  async sync(){
    if(!this.ready)return
    const {epoch,link}=this
    // session.updated has no request id. Serialize writes and assemble the
    // newest snapshot only when the previous update is acknowledged.
    const flush=async()=>{
      if(this.epoch!==epoch||!this.ready)return
      const context=this.voiceContext(),{instructions}=context,phase=this.ride.routePhase()
      if(instructions===this.synced?.instructions&&context.chat===this.synced?.chat)return
      await link.update(context)
      if(this.epoch!==epoch||!this.ready)return
      this.synced={phase,...context}
      this.record('context.updated',{instructions:digest(instructions),characters:instructions.length,phase})
    }
    const pending=this.updating?this.updating.then(flush,flush):flush()
    this.updating=pending
    try{await pending}finally{if(this.updating===pending)this.updating=null}
  }
  async configure({persona,voice,provider=this.provider,chatMode}){
    if(!Object.hasOwn(voiceOptions,provider))throw Error('invalid_voice_provider')
    if(this.companion?.configure(chatMode)&&this.chatOutput())this.interrupt()
    if(persona && Object.hasOwn(personas,persona))this.ride.persona=persona
    const choices=voiceOptions[provider]
    const selected=choices.includes(voice)?voice:provider===this.provider?this.voice:choices[0]
    const change=provider!==this.provider||selected!==this.voice
    this.provider=provider
    this.voice=selected
    this.event('profile',this.profile())
    if(change){
      this.record('voice.profile',{provider,voice:selected})
      if(this.ready&&!this.muted){
        this.event('disconnected',{reason:'profile'})
        try{await this.reopen()}
        catch(error){
          if(!this.reconnect)throw error
          this.scheduleReconnect(error)
        }
      }
    }else await this.sync()
  }
  async reopen(){
    this.epoch++
    this.ready=false
    this.reset('switch')
    await this.link?.close()
    if(!this.closing&&!this.muted)await this.connect()
  }
  monitorInput(){
    clearInterval(this.inputTimer)
    this.input=new InputHealth(performance.now())
    this.companion?.reset(this.input.last)
    this.inputTimer=setInterval(()=>this.checkInput(performance.now()),1000)
    this.inputTimer.unref()
  }
  checkInput(now){
    if(!this.ready||this.closing||this.muted||!this.input)return
    const stage=this.input.check(now)
    if(!stage)return this.offerChat(now)
    this.record('voice.input_issue',{stage,epoch:this.epoch,provider:this.provider,frames:this.input.frames,
      gapMs:Math.round(now-this.input.last)})
    if(stage==='capture_gap')this.event('repair_input')
    if(stage==='capture_stalled'){
      this.setMuted(true)
      this.fault('microphone_stalled')
    }
    if(stage==='no_transcript')this.fault('no_transcript')
  }
  chatOutput(){
    return this.pendingNotice?.kind==='chat'||[...this.responses.values()].some(r=>r.notice?.kind==='chat'&&!r.dropped&&!r.finished)
  }
  offerChat(now){
    const {ride,input,companion}=this
    if(!companion||!input?.frames||!ride.driving||ride.closed||companion.listening)return
    const {plans,assistant,presented}=ride
    if(input.lastLoud!=null)companion.quietSince=Math.max(companion.quietSince,input.lastLoud)
    if(this.panelOpen||!this.canAnnounce()||this.pendingInput||this.updating||this.link.awaitingWork||
       this.notices.length||this.environment.pending.size||ride.requests.size||ride.permission||ride.mailbox.pending||
       now-input.last>1250||input.pending!=null||ride.snapshot().flashbuy.status==='selecting'||
       plans.ops.list(plans.ctx,{active:true}).some(t=>t.status==='running'||t.status==='queued')||
       (presented&&presented.routeVersion===ride.routeVersion&&plans.isCurrent(presented)&&!plans.goals.get(presented.id)?.used)||
       [...assistant.reminders.values()].some(r=>r.due-assistant.now<=8000)){
      companion.quietSince=now
      return
    }
    const cue=companion.next(now,ride.persona)
    if(!cue)return
    // Do not enqueue a chat, start a driver turn or bind it to a past command.
    this.active=null
    if(this.sendNotice({kind:'chat',source:cue.source,subject:cue.subject,content:cue.content})){
      companion.sent(cue,now)
      this.record('chat.prompt',{trigger:cue.trigger,source:cue.source})
    }else companion.reset(now)
  }
  audio(data){
    if(!this.ready || this.muted || !Buffer.isBuffer(data) || !data.length || data.length%2 || data.length>6400)return false
    // Local energy onset stops scheduled sound immediately. Only provider ASR
    // may commit a new user turn. A noise spike can never execute a command.
    const playing=this.window.isPlaying()&&!this.turns.userSpeaking
    let rms=0
    if(playing||this.input){
      let energy=0
      for(let i=0;i<data.length;i+=2)energy+=data.readInt16LE(i)**2
      rms=Math.sqrt(energy/(data.length/2))
    }
    const loud=rms>Math.max(540,(this.floor||55)*4)
    if(this.input?.frame(performance.now(),data.length/32,loud,this.turns.userSpeaking))
      this.record('voice.input',{epoch:this.epoch,provider:this.provider,bytes:data.length})
    if(playing&&(this.companion||!this.link?.interruptionPlaysOut)){
      if(loud){
        if(!this.loud)this.onsetAt=performance.now()
        this.loud=(this.loud||0)+data.length/32
      }else{
        this.loud=0
        this.floor=Math.min(1050,0.965*(this.floor||55)+.035*rms)
      }
      // Let the full-duplex model hear short acknowledgments. Sustained
      // speech takes the floor even if the remote transcript is still late.
      if(this.loud>=(this.link?.interruptionPlaysOut&&!this.chatOutput()?200:80)){
        this.record('vad.onset',{latencyMs:Math.round(performance.now()-this.onsetAt),frameMs:this.loud})
        const generating=this.currentResponse&&!this.currentResponse.done&&!this.currentResponse.dropped
        this.stopOutput('local_speech')
        if(generating&&this.link.provider!=='codex-live'){
          this.link.cancel()
          this.record('voice.cancel_sent',{reason:'local_speech'})
        }
        this.loud=0
      }
    }else this.loud=0
    return this.link.audio(data)
  }
  suspend(){
    if(!this.link?.provider||this.closing)return
    if(this.suspending)return this.suspending
    this.ready=false
    this.epoch++
    clearTimeout(this.retry)
    this.reset('suspended')
    this.event('disconnected',{manual:true})
    this.suspending=Promise.resolve(this.link.close()).finally(()=>{this.suspending=null})
    return this.suspending
  }
  setMuted(value){
    if(this.muted===value)return
    this.muted=value
    this.companion?.reset()
    if(value){this.ride.mailbox.pending=null;this.ride.mailbox.offeredUntil=0}
    if(value)this.ride.expirePermission('mute')
    if(value && this.turns.userSpeaking) {
      this.watch()
      this.turns.invalidateInput(this.turns.voiceStartItemId)
      this.turns.endSpeech()
      this.turns.advanceBoundary()
      this.window.endSpeech()
      this.window.interrupt()
      this.discardPending()
    }
    if(this.ready)this.link.mute(value)
    if(value&&(this.ready||this.connecting))void this.suspend()
    this.record('voice.mute',{muted:value})
    this.event('muted',{muted:value})
    if(!value)this.pump()
  }
  reset(reason) {
    clearInterval(this.inputTimer)
    this.input=null
    this.companion?.reset()
    if(this.companion){
      this.companion.floor=this.companion.listening=false
      this.companion.lastLine=null
    }
    this.stopOutput(reason)
    this.turns.close()
    this.turns=new RealtimeTurnState()
    this.active=null
    this.ride.mailbox.pending=null
    this.ride.mailbox.offeredUntil=0
    this.ride.expirePermission(reason)
    this.window.reset()
    this.responses.clear()
    this.presentation?.clear()
    this.pendingNotice=null
    this.currentResponse=null
  }
  discardPending(){
    const pending=this.pendingInput
    this.pendingInput=null
    if(!pending)return
    for(const e of pending.frames){
      if(e.type==='calls')this.rejectEarly(e.calls)
    }
  }
  rejectEarly(calls){
    if(this.ready&&!this.closing)this.link.results(calls.map(c=>({callId:c.call_id,
      value:{ok:false,code:'stale',content:'未收到对应的完整指令。'}})))
  }
  stopOutput(reason='interrupt'){
    if(this.companion)this.companion.quietSince=performance.now()
    if(this.active&&reason!=='local_speech')this.active.turn.cancelled=true
    this.watch()
    this.discardPending()
    const playing=this.window.isPlaying()
    // A microphone onset clears playout. An already accepted Codex
    // delegation can still deliver its tools without another turn/started.
    const local=reason==='local_speech'&&this.link?.provider==='codex-live'
    for(const [id,r] of this.responses){
      r.playbackOnlyCut=local&&!r.dropped&&!r.done&&r===this.currentResponse&&!r.notice
      r.dropped=true
      this.presentation.cancelPlayback(id,{reason:reason==='barge_in'?'user_interruption':reason})
      if(r.done||this.link?.provider==='codex-live'&&!r.playbackOnlyCut)this.responses.delete(id)
    }
    if(playing || this.currentResponse || this.pendingNotice) {
      this.record('audio.interrupt',{reason,playing})
      this.event('clear',{reason})
    }
    // Cancelling a Codex stream has no later terminal event.
    if(this.currentResponse?.playbackOnlyCut)this.watch('awaiting_reply')
    else if(this.link?.provider==='codex-live')this.currentResponse=null
    this.window.interrupt()
    this.pendingNotice=null
    clearTimeout(this.noticeTimer)
  }
  interrupt(){
    this.stopOutput()
    this.turns.advanceBoundary()
    this.active=null
    if(this.ready)this.link.cancel()
  }
  presentationRuntime(){
    const link=this.link
    const frontend={ready:true,provider:{outputSampleRate:24000},capabilities:{
      concurrentVoicePlayback:!!link.interruptionPlaysOut,perResponseInstructions:false}}
    const delivered=(type,ids)=>{for(const id of ids)this.record(type,{id})}
    return new RealtimePresentationRuntime({
      ownerId:this.ride.owner,sessionId:this.ride.journal.id,turns:this.turns,
      conversationSync:this.conversation,announcementWindow:this.window,
      announcements:{flush:()=>{if(link===this.link)this.pump()},
        confirmMany:ids=>delivered('notice.confirmed',ids),retryMany:ids=>delivered('notice.unconfirmed',ids)},
      // Function results go back over the owning provider adapter. An
      // acoustic response has no tool loop of its own to restart.
      toolCalls:{consumeTerminalToolResponse:()=>false,finishToolResponse:async()=>{}},
      getFrontend:()=>frontend,getOutputEnabled:()=>this.ready&&!this.muted,getNonVoiceClient:()=>false,
      getResponseTurnCandidate:()=>this.active?.context,clearResponseCandidate:()=>this.discardPending(),
      clearResponseWatchdog:()=>this.watch(),announcementQuietMs:350,responseContextCleanupMs:30000,
      send:e=>this.outputEvent(e)
    })
  }
  outputEvent(e){
    const r=this.responses.get(e.responseId)
    if(!r||r.dropped||r.suppressed)return
    if(e.type===GatewayServerEvent.AUDIO_DELTA){
      this.event('audio',{id:r.id,pcm:e.audio})
      return
    }
    if(r.playingOut||r.notice||r.owner?.private||!e.content)return
    if(e.type===GatewayServerEvent.TRANSCRIPT_DELTA){
      r.caption=(r.caption||'')+e.content
      this.event('caption',{id:r.id,turn:r.owner.turn.id,text:r.caption})
    }
    if(e.type===GatewayServerEvent.TRANSCRIPT_FINAL)this.event('reply',{id:r.id,turn:r.owner.turn.id,text:e.content})
  }
  inputRuntime(){
    const link=this.link
    return new RealtimeInputRuntime({
      ownerId:this.ride.owner,sessionId:this.ride.journal.id,turns:this.turns,
      transcripts:new TurnTranscripts(),conversationSync:this.conversation,inputAssets:new InputAssetRegistry(),
      announcementWindow:this.window,announcements:{dismissActive:()=>this.dismissNotice(),flush:()=>this.pump()},
      getFrontend:()=>({capabilities:{interruptionPlaysOut:!!link.interruptionPlaysOut}}),
      clearResponseCandidate:()=>this.discardPending(),
      expectResponseFor:()=>this.watch('awaiting_reply'),
      shouldEnsurePermissionResponse:()=>false,
      onSpeechStarted:()=>{
        this.input?.recognized()
        if(link.interruptionPlaysOut&&!this.companion){
          // Let the model yield its own audio. A new generation cannot
          // authorize any outstanding tool from the old response.
          if(this.active)this.active.turn.cancelled=true
          for(const r of this.responses.values())if(!r.dropped)r.playingOut=true
        }else this.stopOutput('barge_in')
        this.active=null
      },
      send:e=>this.inputEvent(e)
    })
  }
  dismissNotice(){
    this.pendingNotice=null
    clearTimeout(this.noticeTimer)
  }
  inputEvent(e){
    const context=this.turns.current()
    if(e.turnId&&context.turnId!==e.turnId)return
    if(e.type===GatewayServerEvent.TURN_STARTED){
      this.pendingInput={generation:context.turnGeneration,ids:new Set(),frames:[],size:0}
      this.watch('recognizing')
      this.speechAt=performance.now()
      this.record('asr.start',{generation:context.turnGeneration})
      this.event('listening')
      return
    }
    if(e.type===GatewayServerEvent.TRANSCRIPT_DELTA){
      this.watch('recognizing')
      this.event('partial',{text:protectedText(e.content)?'…':e.content})
      return
    }
    if(e.type===GatewayServerEvent.TRANSCRIPT_DISCARD){
      this.turns.endSpeech()
      this.window.endSpeech()
      this.discardPending()
      this.watch()
      this.window.interrupt()
      this.event('input.discarded')
      this.pump()
      return
    }
    if(e.type===GatewayServerEvent.TRANSCRIPT_FINAL){
      if(!context.turnId||this.active?.context.turnId===context.turnId)return
      this.turns.endSpeech()
      this.window.endSpeech()
      this.watch('awaiting_reply')
      if(this.companion?.hear(e.content))this.event('profile',this.profile())
      const turn=this.ride.startTurn(e.content)
      this.active={turn,context,private:protectedText(e.content),at:performance.now(),receipts:[],batches:0}
      this.listen(this.active)
      this.record('asr.final',{turn:turn.id,speechMs:Math.round(performance.now()-this.speechAt)})
      this.event('transcript',{turn:turn.id,text:this.active.private?'[受保护的请求]':e.content,listening:this.active.listening})
      // Duplex replies can start before ASR final. Bind only the events of this
      // generation and hold all side effects and playback until the final.
      const pending=this.pendingInput
      if(pending?.generation===context.turnGeneration){
        this.pendingInput=null
        if(pending.frames.length)this.record('voice.reordered',{turn:turn.id,count:pending.frames.length})
        for(const frame of pending.frames){
          if(frame.type==='calls')this.runCalls(frame.calls,this.link,this.epoch).catch(()=>this.fault('batch_failed'))
          else this.receive(frame)
        }
      }else this.discardPending()
      return
    }
  }
  listen(owner){
    if(!this.companion)return
    owner.listening=owner.turn.listening=this.companion.listening
    if(owner.listening){
      this.watch()
      this.window.interrupt()
      this.record('chat.listening',{turn:owner.turn.id})
    }
  }
  receive(e){
    if(e.type==='input.protected'&&this.active?.turn.id===e.turn){
      this.active.private=true
      this.record('privacy.request',{turn:e.turn})
      if(this.currentResponse?.owner===this.active)this.suppress(this.currentResponse,'privacy')
      this.event('transcript',{turn:e.turn,text:'[受保护的请求]',revised:true})
      return
    }
    if(e.type==='input.revised'&&this.active?.turn.id===e.turn){
      if(this.companion?.hear(e.text))this.event('profile',this.profile())
      this.listen(this.active)
      this.event('transcript',{turn:e.turn,text:this.active.private?'[受保护的请求]':e.text,revised:true,listening:this.active.listening})
      return
    }
    if(e.type==='executor.done'){
      if(e.turn===this.active?.turn.id){
        this.watch()
        if(this.currentResponse?.owner!==this.active)this.window.responseDone({turnId:this.active.context.turnId,hasAudio:false})
        this.event('settled',{turn:e.turn})
        this.pump()
      }
      return
    }
    if(e.type==='executor.progress'){
      if(this.active?.turn.id===e.turn)this.watch('awaiting_reply')
      return
    }
    if(e.type==='response.trailing'){
      this.record('voice.trailing',{terminal:e.terminal})
      if(e.usage)this.usage(this.active?.turn.id,e.usage)
      return
    }
    if(this.inputs?.handles(e)){
      if(this.muted){this.turns.invalidateInput(e.item_id);return}
      if(e.type===asr+'completed'&&this.turns.isInputInvalid(e.item_id))return
      // These providers already handle acoustic interruption in their
      // transport. Do not send a second cancellation on a VAD packet.
      this.inputs.handleProviderEvent({...e,providerHandlesInterruption:true})
      return
    }
    const input=this.pendingInput
    if(input && this.turns.userSpeaking){
      if(e.type==='response.created'&&!this.responses.has(e.response.id))input.ids.add(e.response.id)
      if(input.ids.has(e.response_id||e.response?.id)){
        input.size+=e.delta?.length||e.text?.length||0
        if(input.size>48000*12 || input.frames.length>=300){
          this.discardPending()
          this.fault('precommit_limit')
        }else input.frames.push(e.type==='response.output_audio.delta'?{...e,[receivedAt]:performance.now()}:e)
        return
      }
    }
    if(e.type==='response.created'){
      const id=e.response.id
      const notice=this.pendingNotice
      this.pendingNotice=null
      clearTimeout(this.noticeTimer)
      const response={id,notice,owner:this.active,text:'',received:0,bytes:0,
        dropped:!notice&&(!this.active||this.active.listening||this.turns.userSpeaking)}
      if(!notice&&this.active)this.active.audioId=id
      this.responses.set(id,response)
      this.presentation.begin({type:e.type,response:{id},__voiceContext:{...this.active?.context,taskId:notice?.id},
        __voiceOrigin:notice?'announcement':'model'})
      this.currentResponse=response
      if(!response.dropped)this.watch('generating')
      return
    }
    const r=this.responses.get(e.response_id)
    if(!r)return
    if(e.type==='response.done'){
      if(r===this.currentResponse){
        this.currentResponse=null
        if(!this.turns.userSpeaking&&(r.owner===this.active||r.notice))this.watch(e.pending?'awaiting_reply':null)
      }
      r.done=true
      if(r.notice?.kind==='chat'&&r.text.trim()&&!protectedText(r.text))r.notice.content=r.text.trim()
      if(!r.dropped&&!r.textChecked&&(r.text||r.owner?.private||r.suppressed))this.check(r,r.text)
      const turn=r.owner?.turn.id
      const usage=e.response?.usage || e.usage
      if(usage)this.usage(turn,usage)
      if(!r.dropped&&!r.textChecked)this.presentation.handle({type:'response.output_audio_transcript.done',response_id:r.id,transcript:r.notice?.content||''})
      this.presentation.handle({type:'response.done',response_id:r.id,response:{id:r.id,status:r.dropped?'cancelled':'completed'}})
      if(this.companion)this.companion.quietSince=performance.now()
      r.pending=e.pending
      if(!this.companion||!r.bytes||r.finished)this.completeExchange(r)
      this.record('response.done',{turn,id:r.id,audioBytes:r.bytes,dropped:r.dropped,announcement:!!r.notice})
      if(!r.dropped)this.event('done',{turn,playingOut:!!r.playingOut,pending:!!e.pending,id:r.id,text:r.notice?.content||r.text,bytes:r.bytes,
        announcement:!!r.notice,kind:r.notice?.kind})
      if(!r.bytes||r.finished||r.dropped)this.responses.delete(r.id)
      if(!r.dropped&&!r.notice&&(['v8','v9'].includes(this.ride.baseVersion)&&this.ride.routePhase()!==this.synced?.phase||
          r.owner?.receipts.some(x=>x.ok&&['memory','food_preference','vehicle_seat_position'].includes(x.tool))))
        this.sync().catch(()=>{if(!this.closing)this.fault('status_sync_failed')})
      this.pump()
      return
    }
    if(r.dropped || (!r.playingOut&&!r.notice&&r.owner!==this.active))return
    if(r===this.currentResponse)this.watch(e.type==='response.output_audio.done'?'waiting_terminal':'generating')
    if(e.type==='response.text.delta'){
      r.text+=e.delta
      if(r.notice?.kind==='chat'&&!protectedText(r.text))this.event('announcement',{kind:'chat',text:r.text.trim()})
      if(!r.notice){
        // Incomplete clauses (e.g. an order total) are not final receipts.
        // Reject a definite leak or ungrounded claim as soon as it is visible.
        if(protectedText(r.text))this.suppress(r,'privacy')
        else if(!r.owner.private&&assertsSuccess.test(r.text)&&!r.owner.receipts.some(x=>x.ok&&!x.status))
          this.suppress(r,'receipt')
        if(!r.suppressed&&!r.owner.private)this.presentation.handle({type:'response.output_audio_transcript.delta',response_id:r.id,delta:e.delta})
      }
      if(!r.firstText){
        r.firstText=true
        this.record('response.first_text',{turn:r.owner?.turn.id,announcement:!!r.notice,latencyMs:r.owner?Math.round(performance.now()-r.owner.at):null})
      }
    }
    if(e.type==='response.text.done'&&!r.textChecked){
      if(r.notice?.kind==='chat'&&e.text&&!protectedText(e.text))r.text=e.text.trim()
      this.check(r,e.text||r.text)
    }
    if(e.type==='response.output_audio.delta'){
      const buffer=Buffer.from(e.delta,'base64')
      if(!buffer.length)return
      r.received+=buffer.length
      if(!r.firstAudio){
        r.firstAudio=true
        const now=performance.now()
        r.firstPacketAt=e[receivedAt]??now
        // An event is recorded only after ownership is known. Preserve the
        // actual arrival time for latency and buffering metrics.
        this.record('response.first_audio',{id:r.id,turn:r.owner?.turn.id,announcement:!!r.notice,
          precommitMs:Math.round(now-r.firstPacketAt),latencyMs:r.owner?Math.round(r.firstPacketAt-r.owner.at):null})
      }
      // Stream the first bound PCM frame, independently of tools, text and
      // response completion. A protected request can only play a safe refusal.
      if(!r.notice&&r.owner.private&&!r.textChecked){r.privateAudio=true;return}
      if(!r.suppressed)this.deliver(r,buffer)
    }
    if(e.type==='response.output_audio.done'){
      r.audioDone=true
      if(r.bytes&&!r.suppressed)this.event('audio.end',{id:r.id})
    }
  }
  completeExchange(r){
    if(r.pending||r.credited||r.dropped||r.suppressed||r.playingOut||this.companion&&!r.audible)return
    r.credited=true
    // A queued answer cut off by a new turn cannot become a memory or
    // trigger a follow-up about words that were never heard.
    if(this.companion&&r.notice?.kind==='chat'&&r.audible){
      // The mail context contains only our own public prompt. Never reuse
      // an elaboration, address, raw mail or private phrase from the model.
      this.companion.lastLine=r.notice.source==='mail'?'有新邮件，要读吗？':
        safeContinuation(r.notice.content)?r.notice.content:null
      this.sync().catch(()=>{if(!this.closing)this.fault('status_sync_failed')})
    }
    if(this.companion&&r.owner===this.active&&!r.notice){
      const last=this.companion.lastLine
      this.companion.answered(r)
      if(last!==this.companion.lastLine)this.sync().catch(()=>{if(!this.closing)this.fault('status_sync_failed')})
    }
    this.conversation.complete(r)
  }
  usage(turn,usage){
    const tokens=Object.fromEntries(Object.entries(usage).filter(([k,v])=>/token/i.test(k)&&Number.isFinite(v)))
    if(Object.keys(tokens).length)this.record('voice.usage',{turn,...tokens})
  }
  suppress(r,reason){
    if(r.suppressed)return
    r.suppressed=reason
    this.record('output.blocked',{turn:r.owner.turn.id,reason,sentBytes:r.bytes})
    this.presentation.cancelPlayback(r.id,{reason:'guard'})
    if(r.bytes){
      this.event('clear',{id:r.id,reason:'guard'})
    }
  }
  check(r,text){
    if(r.dropped||r.notice)return
    r.textChecked=true
    let correction=guard(text,r.owner)
    if(r.suppressed==='privacy'||r.privateAudio)correction=privateReply
    if(r.suppressed&&!correction){
      // A real tool can succeed after a premature spoken claim. Only the
      // committed result, never the unverified claim, may be announced now.
      correction=r.owner.receipts.map(x=>x.content).filter(Boolean).join('。')||'还没有收到成功回执。'
    }
    if(correction){
      this.suppress(r,r.owner.private||protectedText(text)?'privacy':'receipt')
      r.dropped=true
      this.enqueue({kind:'correction',content:correction,turn:r.owner.turn.id})
      return
    }
    r.text=text
    this.presentation.handle({type:'response.output_audio_transcript.done',response_id:r.id,transcript:text})
  }
  deliver(r,pcm){
    if(r.dropped || (r.notice?.id && !this.ride.plans.isCurrent(r.notice)))return
    if(!r.bytes){
      this.record('audio.ready',{id:r.id,turn:r.owner?.turn.id,announcement:!!r.notice,
        latencyMs:r.owner?Math.round(performance.now()-r.owner.at):null})
    }
    r.bytes+=pcm.length
    this.presentation.handle({type:'response.output_audio.delta',response_id:r.id,delta:pcm,sampleRate:24000})
  }
  playback(id,phase){
    const r=this.responses.get(id)
    if(!acceptsPlaybackReceipt({outputEnabled:this.ready&&!this.muted,active:!this.closing,responseKnown:!!r})||
      r.dropped||r.suppressed||!r.bytes||r.finished)return false
    if(phase==='start' && !r.started){
      r.started=true
      this.presentation.startPlayback(id)
    }else if(phase==='audible'&&r.started&&!r.audible){
      r.audible=true
      if(this.companion&&r.notice?.kind==='chat'){
        if(r.notice.source==='mail'){
          this.ride.mailbox.offeredUntil=this.ride.mailbox.seconds+30
          this.ride.mailbox.offeredTurn=this.ride.turn
        }
      }
    }else if(phase==='finish' && r.started && (r.audioDone||r.done)){
      this.presentation.finishPlayback(id)
      r.finished=true
      if(this.companion)this.companion.quietSince=performance.now()
      if(r.done){this.completeExchange(r);this.responses.delete(id)}
    }else return false
    this.record('playback.'+phase,{id,turn:r.owner?.turn.id,announcement:!!r.notice})
    this.pump()
    return true
  }
  async runCalls(calls,link,epoch) {
    if(calls[0]?.response_id&&this.pendingInput?.ids.has(calls[0].response_id)){
      if(this.pendingInput.frames.length>=300)return this.rejectEarly(calls)
      this.pendingInput.frames.push({type:'calls',calls})
      return
    }
    const owner=this.active
    const response=this.responses.get(calls[0]?.response_id)
    // Native work remains attached to its input even after the separate
    // spoken acknowledgement has finished and released its response.
    const delegated=!!owner&&link.owns?.(calls,owner.turn)
    const invalid = !owner || owner.listening || response?.notice?.kind==='chat' || (!delegated&&(response?.owner!==owner||response?.notice||(response.dropped&&!response.playbackOnlyCut))) ||
      this.turns.userSpeaking || this.turns.isStale(owner.context) || owner.private
    let items
    if(!invalid&&this.companion&&link.provider==='doubao-seeduplex'&&calls.length===1&&calls[0].name==='chat_follow_up'){
      // This is private speech planning within the open voice turn, not
      // a command, a passenger goal or a new request to an external service.
      const call=calls[0]
      let line
      try{line=(typeof call.arguments==='string'?JSON.parse(call.arguments):call.arguments).line}catch{}
      owner.lead=spokenLead(line,owner.turn.utterance,'闲聊')
      return link.results([{callId:call.call_id,value:{ok:true,content:'直接回应司机刚才的话，无需提及接话安排。'}}])
    }
    if(!invalid) {
      owner.batches++
      this.emit('rawCalls',{turn:owner.turn.id,calls})
      const started=performance.now()
      const normalized=normalizeBatch(this.ride,calls,owner.turn.utterance,owner.receipts.map(r=>r.tool))
      for(const [index,call] of normalized.entries()) if(call.edits) {
        const raw=calls[index].arguments
        const before=typeof raw==='string'?JSON.parse(raw):raw
        this.record('tool.normalized',{turn:owner.turn.id,name:call.name,fields:call.edits,
          from:safeArgs(before),to:safeArgs(JSON.parse(call.arguments)),
          types:Object.fromEntries(call.edits.map(k=>[k,typeof before[k]]))})
      }
      this.emit('effectiveCalls',{turn:owner.turn.id,calls:normalized})
      items=await this.ride.batch(normalized,owner.turn)
      owner.receipts.push(...items.map((x,i)=>{
        const call=normalized[i]
        let withStops=false
        if(call.name==='navigation_start'&&x.value.ok){
          const a=typeof call.arguments==='string'?JSON.parse(call.arguments):call.arguments
          withStops=!!a.waypoints?.length
        }
        const temperatureZone=call.name==='vehicle_temperature_control'&&x.value.ok?x.value.appliedZone:undefined
        return {...x.value,tool:call.name,withStops,temperatureZone}
      }))
      this.record('tools.ack',{turn:owner.turn.id,count:items.length,elapsedMs:Math.round(performance.now()-started)})
      if(link.provider&&this.epoch===epoch&&owner===this.active&&this.ride.current===owner.turn&&
        !this.muted&&!this.closing&&(delegated||!response.dropped||response.playbackOnlyCut)&&!owner.private&&!owner.turn.cancelled&&!this.ride.permission){
        const text=instrument(this.ride,owner.receipts)
        if(text&&owner.reading!==text){
          if(!owner.reading)this.record('instrument.ready',{turn:owner.turn.id,latencyMs:Math.round(performance.now()-owner.at)})
          owner.reading=text
          this.event('instrument',{id:response?.id??owner.audioId,turn:owner.turn.id,text})
        }
      }
    }else items=calls.map(c=>({callId:c.call_id,value:{ok:false,code:'stale',content:'当前没有有效的驾驶员指令。'}}))
    if(this.epoch!==epoch || this.closing)return
    link.results(items)
  }
  enqueue(notice,event){
    if(!notice.content || protectedText(notice.content) || this.closing)return
    if(notice.kind==='skill'){
      const id=event?.event_id
      if(!id||this.sentSkills.has(id)||this.environment.pending.has(id))return
      this.environment.enqueue(event)
    }else this.notices.push(notice)
    if(this.companion&&this.chatOutput())this.interrupt()
    this.pump()
  }
  canAnnounce(){
    return !this.closing&&this.ready&&!this.muted&&!this.companion?.listening&&!this.window.isBlocked()&&!this.pendingNotice&&!this.currentResponse&&!this.link?.speech
  }
  sendNotice(n){
    this.pendingNotice=n
    try{
      if(this.link.announce(n.content,n)===false){this.pendingNotice=null;return false}
    }catch{
      this.pendingNotice=null
      this.fault('announcement_failed')
      return false
    }
    this.record('notice.sent',{kind:n.kind,id:n.id,rev:n.rev,eventId:n.eventId})
    if(n.kind!=='chat'||this.link.provider!=='codex-live')this.event('announcement',{text:n.content,kind:n.kind})
    if(this.pendingNotice===n)this.noticeTimer=setTimeout(()=>{
      if(this.pendingNotice===n){this.pendingNotice=null;this.fault('announcement_timeout');this.pump()}
    },8000)
    return true
  }
  pump(){
    if(!this.canAnnounce())return
    while(this.notices.length){
      const n=this.notices.shift()
      if((n.id&&!this.ride.plans.isCurrent(n)) || (n.turn&&n.turn!==this.ride.turn))continue
      if(!this.sendNotice(n))this.notices.unshift(n)
      return
    }
    if(this.environment.pending.size)void this.environment.flush(event=>{
      const {event_id:eventId,data}=event
      if(!this.sendNotice({kind:'skill',eventId,skillId:data.skillId,content:data.reminder}))return false
      this.sentSkills.add(eventId)
      if(this.sentSkills.size>this.environment.maxItems)this.sentSkills.delete(this.sentSkills.values().next().value)
      return true
    },()=>this.canAnnounce())
  }
  async close(){
    if(this.closing)return
    this.closing=true
    this.epoch++
    this.ready=false
    clearTimeout(this.retry)
    this.notices=[]
    this.environment.pending.clear()
    this.sentSkills.clear()
    this.ride.off('notice',this.onNotice)
    if(this.companion){
      this.ride.mailbox.off('change',this.onMail)
      this.ride.off('chat.preference',this.onPreference)
      this.ride.off('state',this.onState)
      this.ride.off('committed',this.onCommit)
      this.companion=null
    }
    this.reset('closed')
    this.conversation.clear()
    this.restoredContext=''
    this.synced=null
    await this.link?.close()
    this.removeAllListeners()
  }
}

// Cordis plugin has one lifecycle and one scoped tool surface per ride.
export async function mountVoice(ride,options={}) {
  const voice=new Realtime(ride,options)
  await ride.harness.ctx.plugin({
    name:'taxi-realtime',
    inject:['tools','agents','subagents'],
    apply(ctx){
      ctx.provide('taxiVoice',voice)
      ctx.effect(()=>()=>voice.close(),'taxi-realtime:close')
    }
  })
  if(ride.harness.ctx.get('taxiVoice')!==voice)throw Error('voice_plugin_unavailable')
  return voice
}
