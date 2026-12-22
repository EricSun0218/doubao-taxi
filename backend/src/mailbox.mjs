import {EventEmitter} from 'node:events'
import {cleanInput,fail,ok,protectedText} from './contracts.mjs'

// One fictional correspondence, scoped to the open game session. No paths,
// addresses or attachments can be supplied by a client or a voice provider.
const invitation=Object.freeze({
  from:'青湾出行 HR',subject:'智能座舱产品经理 · 简历邀请',
  body:'你好！我们正在招聘智能座舱产品经理，想找一位了解司机日常的伙伴。如果你感兴趣，欢迎直接回复这封邮件，附上你的简历。'
})
const attachment=Object.freeze({
  name:'青湾司机的简历.txt',
  text:'应聘岗位　智能座舱产品经理\n身份　青湾出租车司机\n\n我每天和不同的乘客同行，喜欢琢磨怎么让语音助手听懂临时改口，也知道什么时候该安静。希望把这些一线观察带到座舱设计里。'
})
const reply=Object.freeze({
  to:invitation.from,subject:'回复：'+invitation.subject,
  body:'您好，感谢邀请！我对这个岗位很感兴趣，随信附上简历，期待进一步交流。',attachment
})
const confirm=/^(?:好的?|行啊?|可以|嗯|对|没问题|请)?(?:就是?这份|就这么|就这样|那就|那|就用这份|用这份|就)?(?:请|帮我|替我|直接|现在)?(?:把(?:这份|这封|它|我的)?(?:简历|邮件|信)?)?(?:确认|确定)?(?:发(?:送)?|投递?)(?:这份|我的|这封)?(?:简历|邮件)?(?:过去|出去|给(?:她|他|对方|他们|她们|(?:青湾出行)?HR)|给人家)?(?:吧|就行|好了)?$/i
const unavailable=()=>fail('mail_missing','本趟还没有收到游戏邮件。')
const duplicate=()=>fail('mail_sent','这份模拟简历已经发过了，没有重复投递。')

export class GameMailbox extends EventEmitter{
  seconds=0
  unread=false
  tick(dt){
    this.seconds+=dt
    if(this.pending&&this.seconds>=this.pending.expires)this.pending=null
    if(!this.inbox&&this.seconds>=20){
      this.inbox=invitation
      this.unread=true
      this.emit('change','received')
    }
  }
  snapshot(){
    if(!this.inbox)return {unread:false}
    return {inbox:this.inbox,unread:this.unread,reply,sent:this.sent}
  }
  read(){
    if(!this.inbox)return unavailable()
    if(this.unread){
      this.unread=false
      this.emit('change','read')
    }
    return ok(invitation.from+' 写的是，'+invitation.body)
  }
  send(body){
    if(!this.inbox)return unavailable()
    if(this.sent)return duplicate()
    if(typeof body!=='string'||!body.trim()||body.length>240||protectedText(body)||/https?:|@/.test(body))
      return fail('invalid_mail','请填写不含链接或个人信息的简短回信，最多 240 字。')
    this.sent={...reply,body:body.trim()}
    this.unread=false
    this.pending=null
    this.emit('change','sent')
    return ok('已向青湾出行 HR 发送游戏邮件，附上了模拟简历。',{status:'sent'})
  }
  beginTurn(turn){
    if(this.pending&&(turn.id!==this.pending.turn+1||turn.source!=='voice'||!confirm.test(cleanInput(turn.utterance))))
      this.pending=null
  }
  voice(action,turn){
    if(!this.inbox)return unavailable()
    const s=cleanInput(turn.utterance)
    if(turn.source!=='voice'||protectedText(s))return fail('no_consent','请由司机明确提出请求。')
    if(action==='read'){
      const offered=this.offeredUntil>this.seconds&&this.offeredTurn===turn.id-1
      const accepts=/^(?:好[的啊]?|行啊?|听听|念一下|读一下|你说|读吧|说吧|什么内容|谁发的|说了啥|讲什么的|说什么了|念给我听|读来听听|你念念|念念看|读读|念念|读给我听|你给我念念|说啥了)[吧呀啊呗]?$/.test(s)
      if(/别|不想|不读|不念|不用|不要|不听|先不|等会|回头|晚点|待会/.test(s)||
        !(/邮件|来信|招聘|HR/i.test(s)||offered&&accepts))
        return fail('no_consent','好，信先放着。')
      return this.read()
    }
    if(this.sent)return duplicate()
    if(action==='preview'||(action==='send'&&!this.pending&&/简历|投递|应聘/.test(s))){
      if(!/简历|投递|应聘|回.{0,5}(?:邮件|HR|这封信)/i.test(s)||/不要|别|不用|不想|先不|取消|不发|不投|假如|如果|晚点|待会|暂时不/.test(s))
        return fail('no_consent','没有投递简历。')
      this.read()
      this.pending={turn:turn.id,expires:this.seconds+60}
      return ok('给青湾出行 HR 的回信写好了，附的是游戏里那份司机简历。现在发过去吗？',{status:'preview'})
    }
    if(action==='cancel'){
      this.pending=null
      return ok('已取消本次投递。')
    }
    if(action==='send'&&this.pending?.turn===turn.id-1&&confirm.test(s))
      return this.send(reply.body)
    return fail('mail_confirmation','还没发。咱们先核对一下发给谁、附哪份简历。')
  }
  close(){
    this.offeredUntil=this.offeredTurn=0
    this.sent=this.pending=this.inbox=null
    this.unread=false
    this.removeAllListeners()
  }
}
