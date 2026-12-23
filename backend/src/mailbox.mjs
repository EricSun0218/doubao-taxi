import {EventEmitter} from 'node:events'
import {AgentHistory} from '../vendor/qaa/examples/smart-cockpit/agent/agent-history.mjs'
import {backgroundSpeechWaitMs,fail,ok} from './contracts.mjs'
import {mailModel,mailText} from './mail-model.mjs'

// A model call must finish (or return an error) before either voice adapter
// releases the tool. Vehicle commands keep their own shorter deadline.
const modelTimeoutMs=18000
export const mailToolTimeoutMs=backgroundSpeechWaitMs+modelTimeoutMs+2000

// One fictional correspondence, scoped to the open game session. No paths,
// addresses or attachments can be supplied by a client or a voice provider.
const vacancy=Object.freeze({发件人:'青湾出行 HR',岗位:'智能座舱产品经理'})
const notConfigured=()=>fail('mail_unavailable','未配置后台模型，游戏邮箱暂不可用。')
const attachment=Object.freeze({
  name:'青湾司机的简历.txt',
  text:'应聘岗位　'+vacancy.岗位+'\n身份　青湾出租车司机\n\n我每天和不同的乘客同行，喜欢琢磨怎么让语音助手听懂临时改口，也知道什么时候该安静。希望把这些一线观察带到座舱设计里。'
})
const unavailable=()=>fail('mail_missing','本趟还没有收到游戏邮件。')
const duplicate=()=>fail('mail_sent','这份模拟简历已经发过了，没有重复投递。')
const cancelled=()=>fail('mail_cancelled','本次邮件操作已取消。')
const invalidBody=()=>fail('invalid_mail','请填写不含链接或个人信息的简短回信，最多 240 字。')
const stageName={receive:'收信',read:'提取来信重点',query:'阅读来信',draft:'草拟回信'}
function modelFailure(error){
  if(['UND_ERR_CONNECT_TIMEOUT','EAI_AGAIN','ECONNREFUSED','ENETUNREACH'].includes(error?.cause?.code))return 'connect'
  if(/^deepseek_http_\d{3}$/.test(error?.message))return error.message.slice(9)
  if(error?.message==='mail_invalid'||error?.message==='deepseek_incomplete')return 'invalid'
  return 'failed'
}
// Only the objective selected by the speaker is forwarded. An invalid edit
// must never fall through to a preview of the previous, unmodified draft.
const invalidDirection=()=>fail('mail_private','没有传递这项要求，请只描述游戏邮件，省去个人信息。')
const mailFields={read:['format','direction'],preview:['direction'],send:['direction'],cancel:[]}

export class GameMailbox extends EventEmitter{
  seconds=0
  unread=false
  running=new Map()
  editVersion=0
  errors={}
  constructor({request,history=new AgentHistory(),record=()=>{}}={}){
    super()
    this.request=request
    this.history=history
    this.record=record
  }
  tick(dt){
    this.seconds+=dt
    if(this.request&&!this.started&&this.seconds>=20){
      this.started=true
      return this.receive()
    }
  }
  // Receiving, analysing and drafting are mailbox operations. They never
  // enter passenger goals or the trip task manager.
  async generate(stage,data,turn,history){
    const controller=new AbortController()
    const job={controller,turn}
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(stage==='receive'?26000:modelTimeoutMs)])
    this.running.set(stage,job)
    delete this.errors[stage]
    this.emit('change','working')
    const start=performance.now()
    let outcome='failed',code
    const attempt=()=>{
      this.record('mail.request',{stage,turn:turn?.id})
      return mailModel(stage,data,signal,this.request,history)
    }
    try{
      const {value,usage}=await attempt().catch(error=>{
        // Retry only when a connection was never established. Never replay a
        // submitted request on an ambiguous disconnect or a provider error.
        if(modelFailure(error)!=='connect'||signal.aborted||this.closed||turn?.cancelled)throw error
        this.record('mail.retry',{stage,code:'connect'})
        return attempt()
      })
      signal.throwIfAborted()
      if(this.closed||turn?.cancelled){outcome='cancelled';return}
      outcome='completed'
      if(usage)this.record('deepseek.usage',{inputTokens:usage.prompt_tokens,outputTokens:usage.completion_tokens})
      return value
    }catch(error){
      if(controller.signal.aborted){outcome='cancelled';return}
      code=signal.aborted?'timeout':modelFailure(error)
      outcome=code==='timeout'||code==='invalid'?code:'failed'
      this.errors[stage]=stageName[stage]+'暂时失败，请稍后重试。'
    }finally{
      if(this.running.get(stage)===job)this.running.delete(stage)
      if(!this.closed){
        this.record('mail.result',{stage,turn:turn?.id,outcome,code,elapsedMs:Math.round(performance.now()-start)})
        if(outcome!=='completed')this.emit('change',outcome==='cancelled'?'cancelled':'failed')
      }
    }
  }
  async receive(){
    if(!this.request||this.closed||this.inbox||this.running.has('receive'))return
    const letter=await this.generate('receive',vacancy)
    if(!letter||this.closed)return
    this.inbox={from:vacancy.发件人,...letter}
    this.unread=true
    this.emit('change','received')
    return this.analyze()
  }
  async analyze(){
    if(!this.request||!this.inbox||this.summary||this.running.has('read'))return
    this.reading=this.generate('read',{来信:this.inbox,岗位:vacancy.岗位})
    const result=await this.reading
    if(result&&!this.closed){
      this.summary=result.summary
      this.emit('change','analyzed')
    }
  }
  retry(){
    if(this.errors.receive)return this.receive()
    if(this.errors.read)return this.analyze()
  }
  get deliveryState(){
    if(!this.inbox)return
    const summary=this.summary?'可用':this.errors.read?'生成失败':'生成中'
    const reply=this.sent?'已投递':this.running.has('draft')?'生成中':
      this.manual?(this.draft?'手动编辑':'已清空'):this.draft?'草稿':'尚未拟稿'
    return {游戏收件箱:{来信数:1,未读:this.unread,摘要状态:summary},回信状态:reply,有可用附件:!!attachment}
  }
  get reply(){
    return {to:this.inbox.from,subject:'回复：'+this.inbox.subject,body:this.draft||'',attachment}
  }
  snapshot(){
    const model={assisted:!!this.request,working:[...this.running.keys()],errors:{...this.errors},summary:this.summary}
    if(!this.inbox)return {unread:false,...model}
    return {inbox:this.inbox,unread:this.unread,reply:this.reply,sent:this.sent,...model}
  }
  // Only opening the letter or an audible reading marks it as seen.
  // Preparing a summary, draft or reply does not prove delivery to the driver.
  mentions(text){
    if(!this.inbox||!text)return false
    const compact=s=>s.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]/gu,'')
    const spoken=compact(text)
    return [this.inbox.from,this.inbox.subject,this.summary,vacancy.岗位]
      .some(field=>field&&spoken.includes(compact(field)))
  }
  read(){
    if(!this.inbox)return unavailable()
    if(this.unread){
      this.unread=false
      this.emit('change','read')
    }
    return ok('',{status:'read'})
  }
  cancelDraft(){
    this.editVersion++
    this.drafting=null
    this.running.get('draft')?.controller.abort()
  }
  manualEdit(body){
    if(!this.inbox||this.sent)return
    const draft=mailText(body)?body:''
    const changed=!this.manual||!!this.draft!==!!draft
    this.cancelDraft()
    this.manual=true
    this.written=undefined
    delete this.errors.draft
    // Never fall back to an older revision when the driver clears the editor.
    this.draft=draft
    if(changed)this.emit('change','edited')
  }
  async compose(brief='',turn){
    // The editor may already be preparing the requested reply. Reading or
    // sending waits for that version instead of racing it with an older one.
    if(this.drafting){
      const version=this.editVersion
      const prior=await this.drafting
      if(!prior.ok)return prior
      if(!this.current(turn)||this.editVersion!==version)return cancelled()
      if(!brief||this.written?.brief===brief)return prior
    }
    const job=this.drafting=this.writeDraft(brief,turn)
    try{return await job}
    finally{if(this.drafting===job)this.drafting=null}
  }
  async writeDraft(brief,turn){
    if(!this.inbox)return unavailable()
    if(this.sent)return duplicate()
    if(!this.request)return notConfigured()
    if(brief&&!mailText(brief,Infinity))return invalidDirection()
    const version=this.editVersion
    const history=this.history.messages('draft')
    const data={来信:this.inbox,随信附件:attachment.name,简历:attachment.text,写作要求:brief||undefined}
    if(this.draft&&(this.manual?brief:!history.length))data.已有草稿=this.draft
    const result=await this.generate('draft',data,turn,history)
    if(version!==this.editVersion||this.sent||!this.current(turn))return cancelled()
    if(!result)return this.errors.draft?fail('mail_draft_failed',this.errors.draft):cancelled()
    this.draft=result.body
    this.written={brief,turn:turn?.id}
    this.history.append('draft',brief||JSON.stringify({回复:this.inbox.subject}),JSON.stringify(result))
    this.manual=false
    this.emit('change','drafted')
    return ok(this.draft)
  }
  send(body){
    if(!this.inbox)return unavailable()
    if(this.sent)return duplicate()
    if(!mailText(body))return invalidBody()
    this.cancelDraft()
    this.sent={...this.reply,body:body.trim()}
    this.emit('change','sent')
    return ok('游戏邮件已发送，收件人是'+this.sent.to+'，附件是'+attachment.name+'。',{status:'sent'})
  }
  beginTurn(turn){
    this.stopVoiceWork()
    this.turn=turn
  }
  current(turn){
    return !this.closed&&(!turn||turn===this.turn&&!turn.cancelled)
  }
  stopVoiceWork(){
    for(const work of this.running.values())if(work.turn)work.controller.abort()
  }
  interrupt(){
    this.stopVoiceWork()
    this.turn=null
    this.offeredTurn=undefined
  }
  context(turn){
    if(this.offeredTurn===turn.id-1)return '刚播报了游戏来信的摘要，可接着读原文、回答问题或草拟回信'
    if(this.lastMailTurn===turn.id-1)return '刚才在处理游戏邮件'
  }
  operation(action,args){
    if(!this.request)return notConfigured()
    if(!this.inbox)return this.errors.receive?fail('mail_receive_failed',this.errors.receive):unavailable()
    const {direction,format}=args
    if(!Object.hasOwn(mailFields,action)||
       Object.keys(args).some(k=>k==='action'?args.action!==action:!mailFields[action].includes(k))||
       direction!==undefined&&(typeof direction!=='string'||!direction.trim()||format==='original'))
      return fail('mail_arguments','邮件操作的参数不匹配，本次未发送。')
    const brief=direction?.trim()
    if(brief&&!mailText(brief,Infinity))return invalidDirection()
    if(action==='read')return {brief,needsModel:!!brief||format!=='original'&&this.running.has('read')}
    if(this.sent)return duplicate()
    if(action==='cancel')return {needsModel:false}
    if(this.manual&&!this.draft)return invalidBody()
    // Sending may repeat an already applied writing brief. A fresh preview
    // on a later turn can deliberately request the same change again.
    const applied=brief&&this.written?.brief===brief&&(action==='send'||this.written.turn===this.turn?.id)
    return {brief,needsModel:!!this.drafting||!this.draft||!!brief&&!applied}
  }
  async voice(action,turn,args={}){
    if(!this.current(turn))return cancelled()
    if(turn?.source!=='voice')return fail('no_consent','请由司机明确提出请求。')
    const operation=this.operation(action,args)
    if(operation.ok===false)return operation
    const {brief,needsModel}=operation
    const {format}=args
    if(action==='read'){
      let content
      if(brief){
        const result=await this.generate('query',{来信:this.inbox,阅读要求:brief},turn)
        if(!result||!this.current(turn))return this.errors.query?fail('mail_read_failed',this.errors.query):cancelled()
        content=result.summary
      }else if(format==='original'){
        content=this.inbox.from+' 写的是，'+this.inbox.body
      }else{
        if(needsModel)await this.reading
        if(!this.current(turn))return cancelled()
        if(!this.summary)return fail('mail_read_failed','邮件摘要暂不可用。')
        content=this.summary
      }
      this.lastMailTurn=turn.id
      return ok(content,format==='original'?{verbatim:this.inbox.body}:undefined)
    }
    if(action==='cancel'){
      this.cancelDraft()
      return ok('已取消本次投递。')
    }
    const version=this.editVersion
    if(needsModel){
      const result=await this.compose(brief,turn)
      if(!result.ok)return result
      if(version!==this.editVersion||this.sent||!this.current(turn))return cancelled()
    }
    this.lastMailTurn=turn.id
    if(action==='send')return this.send(this.draft)
    return ok('收件人 '+this.inbox.from+'。草稿正文：“'+this.draft+'” 附件为'+attachment.name+'。',
      {status:'preview',verbatim:this.draft})
  }
  close(){
    this.closed=true
    for(const {controller} of this.running.values())controller.abort()
    this.draft=this.summary=this.reading=this.drafting=null
    this.written=undefined
    this.offeredTurn=undefined
    this.turn=this.sent=this.inbox=null
    this.unread=false
    this.removeAllListeners()
  }
}
