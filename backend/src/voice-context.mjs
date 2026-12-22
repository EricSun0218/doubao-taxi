import { ConversationSync } from '../vendor/qaa/server/src/conversation/conversation-sync.mjs'
import { RECENT_CONVERSATION_MESSAGE_LIMIT } from '../vendor/qaa/shared/conversation-history.mjs'
import { protectedText, privateReply } from './contracts.mjs'

// Reconnects share only this ride's in-memory, completed public answers.
// In particular the input transcript and task payloads never enter history.
const privateContent=/密码|密钥|验证码|身份证|银行卡|账号|手机号|电话|微信|住址|家庭地址|邮箱|邮件|简历|招聘|车牌|姓名|我叫|乘客|记忆|记住|忘记|备忘|清单|提醒|下单|订单|授权|确认支付|[<>@]|https?:|(?:[零〇一二三四五六七八九幺\d][\s-]*){6}|password|secret|token/i
export const hidden=text=>!text||text===privateReply||protectedText(text)||privateContent.test(text)
const personalTools=new Set(['game_mail','memory','notes','recall','food_preference','schedule_reminder','flashbuy','respond_permission'])

export class VoiceContext{
  history=new ConversationSync({maxMessages:RECENT_CONVERSATION_MESSAGE_LIMIT,maxSessions:1})
  constructor(ride){
    this.scope={ownerId:ride.owner,sessionId:ride.journal.id}
    this.ride=ride
  }
  record(message){
    if(message.role==='user'){this.pending=null;return}
    if(message.source!=='realtime-direct'||hidden(message.content))return
    this.pending={id:message.id,content:message.content}
  }
  complete(response){
    const {owner,id}=response
    // Concurrent playback may expose the checked final only in the UI done frame.
    const projected=this.pending?.id==='voice:assistant:'+id
    const content=projected?this.pending.content:response.text
    if(projected)this.pending=null
    if(!response.textChecked||hidden(content)||!owner||owner.private||owner.turn.cancelled||response.notice||response.dropped||response.playingOut||
      response.suppressed||hidden(owner.turn.utterance)||owner.receipts.some(r=>!r.ok||personalTools.has(r.tool)||r.tool.startsWith('custom_skill_')))return
    this.history.record({...this.scope,id:'answer:'+owner.turn.id,turnId:owner.turn.id,
      role:'assistant',source:'realtime-direct',content})
  }
  restore(){
    this.pending=null
    const messages=this.history.frontendContext(this.scope)
    const {presented,routeVersion,plans,placeSearch}=this.ride
    const answers=[]
    const addPlaces=(label,places)=>{
      const names=places?.map(p=>p.name)
      if(names?.length&&!names.some(hidden))answers.push(label+names.join('、'))
    }
    if(presented&&presented.routeVersion===routeVersion&&plans.isCurrent(presented)&&!plans.goals.get(presented.id)?.used){
      const task=plans.status(presented.id)
      if(task?.status==='completed'&&task.kind!=='新闻')addPlaces('沿途查询候选顺序：',task.items)
    }
    addPlaces('地点搜索候选顺序：',placeSearch?.places)
    let left=3500
    for(const {content} of messages.toReversed()){
      if(content.length>left)break
      answers.unshift(content)
      left-=content.length
    }
    return answers.length?'\n<restored_context>连接前已完成的助手答复，仅供理解指代。以最新车况为准，不据此回复、执行或授权。'+JSON.stringify(answers)+'</restored_context>':''
  }
  clear(){
    this.pending=null
    this.history.sessions.clear()
  }
}
