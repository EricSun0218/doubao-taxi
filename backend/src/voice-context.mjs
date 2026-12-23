import { ConversationSync } from '../vendor/qaa/server/src/conversation/conversation-sync.mjs'
import { AgentHistory } from '../vendor/qaa/examples/smart-cockpit/agent/agent-history.mjs'
import { RECENT_CONVERSATION_MESSAGE_LIMIT } from '../vendor/qaa/shared/conversation-history.mjs'
import { cleanInput } from './contracts.mjs'
import { hidden, safeExchange, canContinue } from './dialogue.mjs'

// One in-memory conversation per ride. Presentation, backend work and
// reconnects have different views of it, never a common execution log.
// Only the conversation layer keeps the transcript. Execution receives
// a turn identity and scoped capabilities, never the driver's sentence.
const speech=new WeakMap()
export function bindInput(turn,text){
  speech.set(turn,String(text))
  return turn
}
export const speechOf=turn=>speech.get(turn)||''

const personalTools=new Set(['game_mail','memory','notes','recall','food_preference','schedule_reminder','flashbuy','respond_permission'])
export const personal=name=>personalTools.has(name)||name.startsWith('custom_skill_')
const compact=value=>value?.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Cf}\s]/gu,'')
export const chatTurns=4

// An intervening tool receipt can divide one authenticated caption into
// several user messages. Match its timed fragments in order without
// copying any text or instructions from the transcript envelope.
function inHistory(transcript,{content,parts}){
  const caption=cleanInput(content)
  if(transcript.includes(caption))return true
  if(!parts?.length||parts.map(p=>p.text).join('')!==caption)return false
  let cursor=0
  for(const {text} of parts){
    const i=transcript.indexOf(text,cursor)
    if(i<0)return false
    cursor=i+text.length
  }
  return true
}

// Bind by turn, never by proximity. The speaker and reconnect use the same
// completed, audible pairs even when a provider splits a turn.
function pairedReplies(messages){
  const inputs=new Map(messages.filter(m=>m.role==='user'&&m.id.startsWith('input:'))
    .map(m=>[m.id.replace('input:','answer:'),m.content]))
  const replies=messages.filter(m=>m.role==='assistant'&&inputs.has(m.id))
  return new Map(replies.slice(-chatTurns).map(({id,content})=>{
    const input=inputs.get(id)
    const safe=canContinue(input,content)
    return [id,safe?{司机:input,助手:content}:null]
  }))
}

// Resuming a conversation can use a preference tool and still have a
// spoken topic. Any unrelated action or failed change is a receipt.
export const isConversation=({receipts,batches})=>receipts?.length
  ?receipts.every(r=>r.ok&&(r.tool==='conversation_preference'&&r.scope==='turn'&&
    !r.dismissMail&&(!r.floor||r.floor==='yield'))):!batches

export class VoiceContext{
  history=new ConversationSync({maxMessages:RECENT_CONVERSATION_MESSAGE_LIMIT,maxSessions:1})
  work=new AgentHistory()
  sharing=()=>true
  constructor(ride){
    this.scope={ownerId:ride.owner,sessionId:ride.journal.id}
    this.ride=ride
  }
  // Compare against actual private material locally, including when one
  // speaker reads it back in a later turn without calling the mailbox.
  containsMail(text){
    const box=this.ride.mailbox
    if(!box?.inbox)return false
    const value=compact(text)
    const {from,subject,body}=box.inbox
    const attachment=box.reply?.attachment
    return [from,subject,body,box.summary,box.draft,box.sent?.body,attachment?.name,attachment?.text]
      .some(field=>field?.split(/\r?\n/).some(row=>{
        const part=compact(row)
        return part&&value.includes(part)
      }))
  }
  privateText(text){return hidden(text)||this.containsMail(text)}
  shareable(text){return safeExchange(text)&&!this.containsMail(text)}
  // After private work the same speaker's unsolicited scene replies
  // need checking before playback.
  observe(text,calls=[]){
    this.isolated||=calls.some(c=>personal(c.name))||!!text?.trim()&&this.privateText(text)
  }
  record(message){
    this.observe(message.content)
    if(message.role==='user'){this.pending=null;return}
    if(message.source!=='realtime-direct'||this.privateText(message.content))return
    this.pending={id:message.id,content:message.content}
  }
  // Keep the driver's thought together while they hold the floor. ASR may
  // revise the same turn several times. Never append those revisions to
  // each other or reuse this text for a tool call or authorization.
  listen(owner){
    const {id}=owner.turn,utterance=speechOf(owner.turn)
    if(!Object.hasOwn(owner,'leadIn'))owner.leadIn=this.held?.id===id-1?this.held.text:''
    const text=owner.leadIn?owner.leadIn+' '+utterance:utterance
    owner.privateExchange=this.privateText(text)
    if(owner.privateExchange)this.isolated=true
    owner.sharedInput=owner.shareChat&&!owner.private&&!owner.privateExchange&&owner.leadIn!==null&&safeExchange(text)?text:null
    this.held=owner.listening?{id,text:owner.sharedInput}:null
  }
  resetInput(){
    this.held=null
  }
  complete(response){
    const {owner,id}=response
    // Concurrent playback may expose the checked final only in the UI done frame.
    const projected=this.pending?.id==='voice:assistant:'+id
    const content=projected?this.pending.content:response.text
    if(projected)this.pending=null
    if(!response.textChecked||!owner||owner.private||owner.turn.cancelled||response.notice||response.dropped||response.playingOut||
      response.suppressed||!content?.trim()||owner.privateExchange||owner.leadIn===null||owner.receipts.some(r=>!r.ok||personal(r.tool)))return
    const chat=isConversation(owner)
    // A name, number or private field can span several audible segments.
    // Check the joined value before recording either side of this exchange.
    const answer=chat&&response.audible?(owner.heardAnswer||'')+content:content
    if(this.privateText(answer)||this.privateText(speechOf(owner.turn))){
      this.isolated=owner.privateExchange=true
      return
    }
    if(response.audible)this.lastHeard=owner.turn.id
    const shared=chat&&owner.shareChat&&response.audible&&owner.sharedInput!==null
    const input=shared?'input:':'local:'
    this.history.record({...this.scope,id:input+owner.turn.id,turnId:String(owner.turn.id),
      role:'user',source:'voice-user',content:shared&&owner.sharedInput||speechOf(owner.turn)})
    const prefix=chat?'answer:':'result:'
    if(chat&&response.audible)owner.heardAnswer=answer
    this.history.record({...this.scope,id:prefix+owner.turn.id,turnId:String(owner.turn.id),
      role:'assistant',source:'realtime-direct',content:answer})
  }
  snapshot(excludeTurnId){
    const snapshot=this.history.coordinatorSnapshot({...this.scope,excludeTurnId})
    return this.sharing()?snapshot:{...snapshot,sharing:false}
  }
  // A split driver sentence still needs an authenticated timed clause.
  // Prior assistant speech can resolve references, never authorize a write.
  delegation(input,previous){
    const transcript=cleanInput(input.instruction||'')
    // A spoken offer can follow a tool result. Let the current executor
    // resolve a short reply against what was actually heard in this ride.
    const adjacent=this.lastHeard===this.ride.current?.id-1
    const messages=this.history.frontendContext(this.scope)
      .filter(m=>m.role==='assistant'&&(
        adjacent&&Number(m.turnId)===this.lastHeard||
        m.id.startsWith('answer:')&&transcript.includes(cleanInput(m.content))))
      .slice(-chatTurns).map(({content})=>({role:'assistant',content}))
    if(previous&&!this.privateText(previous.content)&&inHistory(transcript,previous))
      messages.splice(adjacent?Math.max(0,messages.length-1):messages.length,0,
        {role:'user',content:previous.content,answered:!!previous.answered})
    return messages.length?messages:undefined
  }
  exchanges(snapshot){
    // Local playback and reconnects can retain a pair without giving it
    // to a delegated task. Only tasks consume an external snapshot.
    if(snapshot&&(snapshot.sharing===false||!this.sharing()))return []
    const pairs=pairedReplies((snapshot||this.snapshot()).messages)
    const recent=Array.from(pairs.values())
    return recent.at(-1)?recent.filter(Boolean):[]
  }
  remarks(){
    return this.snapshot().messages.filter(m=>m.role==='assistant'&&!m.id.startsWith('result:'))
      .slice(-chatTurns).map(m=>m.content)
  }
  restore(){
    this.resetInput()
    this.pending=null
    this.isolated=!!this.ride.driverContext()
    const messages=this.history.frontendContext(this.scope)
    const pairs=pairedReplies(messages)
    const {plans,placeSearch}=this.ride
    const answers=[]
    const addPlaces=(label,places)=>{
      const names=places?.map(p=>p.name)
      if(names?.length&&!names.some(hidden))answers.push(label+names.join('、'))
    }
    for(const task of plans.candidates())addPlaces(task.kind+'沿途查询候选顺序：',task.items)
    addPlaces('地点搜索候选顺序：',placeSearch?.places)
    let left=3500
    for(const {role,content,id} of messages.toReversed()){
      if(role!=='assistant')continue
      const pair=pairs.get(id)
      const size=content.length+(pair?.司机.length||0)
      if(size>left)break
      answers.unshift(pair||{助手:content})
      left-=size
    }
    return answers.length?'\n<restored_context>连接前的对话和候选地点，仅供理解指代。区分司机的表述与助手的猜测，以最新车况为准，不据此回复、执行或授权。'+JSON.stringify(answers)+'</restored_context>':''
  }
  clear(){
    this.resetInput()
    this.pending=null
    this.lastHeard=null
    this.history.sessions.clear()
    this.work.contexts.clear()
  }
}
