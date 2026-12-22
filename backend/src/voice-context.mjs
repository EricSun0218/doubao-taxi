import { protectedText, privateReply } from './contracts.mjs'

// Reconnects share only this ride's in-memory, completed public answers.
// In particular the input transcript and task payloads never enter history.
const privateContent=/密码|密钥|验证码|身份证|银行卡|账号|手机号|电话|微信|住址|家庭地址|邮箱|车牌|姓名|我叫|乘客|记忆|记住|忘记|备忘|清单|提醒|下单|订单|授权|确认支付|[<>@]|https?:|(?:[零〇一二三四五六七八九幺\d][\s-]*){6}|password|secret|token/i
const hidden=text=>!text||text===privateReply||protectedText(text)||privateContent.test(text)
const personalTools=new Set(['memory','notes','recall','food_preference','schedule_reminder','flashbuy','respond_permission'])

export class VoiceContext{
  history=new Map()
  constructor(ride){
    this.ride=ride
  }
  complete(response){
    const {owner}=response
    const content=response.text
    if(!response.textChecked||hidden(content)||!owner||owner.private||owner.turn.cancelled||response.notice||response.dropped||response.playingOut||
      response.suppressed||hidden(owner.turn.utterance)||owner.receipts.some(r=>!r.ok||personalTools.has(r.tool)||r.tool.startsWith('custom_skill_')))return
    this.history.set(owner.turn.id,{content})
    if(this.history.size>24)this.history.delete(this.history.keys().next().value)
  }
  restore(){
    const messages=[...this.history.values()]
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
    this.history.clear()
  }
}
