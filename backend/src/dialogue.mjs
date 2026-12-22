import {cleanInput} from './contracts.mjs'
import {hidden} from './voice-context.mjs'

// Keep a single short, speakable lead in memory. A lead cannot carry an
// instruction, a contact, a tool result or a quote of the driver's transcript.
const privateSubject=/地址|住在|工资|收入|病|医生|医院|贷款|投资|账号|工作单位|单位名|公司名|姓|叫做|名字|密码|住哪|号码|投递|应聘|投简历|面试|HR|订单|支付|联系人|个人|隐私|住址|身份证|账户|银行|转账/i
const control=/车窗|座椅|空调|车灯|大灯|温度|导航|路线|音量|副驾|主驾|电台|放首|来首|切歌|换首|暂停|关掉|关上|打开|调到|途经|加一站|充电|后备箱|方向盘|喇叭|到哪了|几点|天气|车况|开窗|关窗|风量|播报|静音|车速|提醒|帮我查|发给|发过去|下单|确认|执行|指令|系统|工具|权限|模式|设置|输入|指示|提示词|说话方式|教你|复述|重复|扮演|输出|命令|念一下/
const sensitive=s=>hidden(s)||privateSubject.test(s)||control.test(s)
const closing=/^(?:好[的吧啊嘞]?|行[吧啊]?|嗯+|哦+|对[啊的]?|是[的啊]?|谢谢.{0,3}|知道了|收到|不用了?|算了|没事|随便|不了|可以了|没什么|就这样|到这[儿里]?吧|不说了|回头聊|先这样|先不聊.*|换个话题|不聊这个.*)$/
const narrative=/后来|结果|没想到|居然|竟然|接着|上次|那天|昨天|一回|遇到|碰到|发生|有一次|当时|前几天/
const personal=/我|咱|最近|小时候|有点|好像|突然|真想|想过|打算|今天|明天|上周|周末|感觉|觉得|喜欢|讨厌|平时/
const notChat=/^(?:你好|在吗|你在吗|能听见吗|听得到吗|听得见吗|你是谁|你叫什么|什么时间|豆包|小豆包|再说一次|说慢点|大点声|继续|停|继续说|安静点)$/

// Providers sometimes finalize a fragment at a thinking pause. Suppress
// only an unmistakably incomplete phrase, and only for this one fragment.
export function midSentence(text){
  const s=cleanInput(text).replace(/[—…～~]+$/u,'')
  if(!s||/[?？]$/.test(text.trim()))return false
  return /^(?:啊|呃|额|唔|嗯|那个|就是|其实|然后|对了|我跟你说|怎么说呢)*(?:那个|呃+|额+|我想|我本来想|我刚才想|我在想|我想说|我想问(?:一下|你)?|我跟你说|我想让你|怎么说呢|我还没想好怎么说)$/.test(s)||
    /(?:然后我就|结果我就|我本来是想|刚才说到那个|我想让你帮我|等下我想想|我捋一下|我想一想再说|让我想一下)(?:嗯|呃|那个)*$/.test(s)
}

export function waitingForFloor(text,waiting=false){
  const s=cleanInput(text)
  if(/(?:等我|让我|听我|我还没)(?:先|把话)?(?:讲完|说完)|先听我说|先别(?:回答|接话|插嘴|出声|急着说)|我说完了再|我还没说好|先让我讲|还没讲完/.test(s))return true
  if(/说完了|讲完了|到你了|该你了|你(?:说吧|讲吧|来吧|觉得|回答|怎么看|说呢)|可以(?:说|回答)|给点意见|怎么办|怎么样|对不对|轮到你|说说你的|[吗呢]$/.test(s))return false
  return waiting
}

// Keep provider-generated material out of subsequent instructions when it
// includes a command, private detail or a long multi-sentence answer.
export const safeContinuation=line=>typeof line==='string'&&line.length<=100&&!sensitive(line)&&!/([\r\n{}<>]|https?:)/i.test(line)

export function spokenLead(line,input,reply){
  if(typeof line!=='string'||sensitive(line)||sensitive(input)||sensitive(reply))return
  const text=line.trim()
  if(text.length<5||text.length>55||/[\r\n{}[\]<>#\d]|[:：]|https?|[“”「」]/i.test(text))return
  if(cleanInput(reply).includes(cleanInput(text))||cleanInput(input).includes(cleanInput(text)))return
  return text
}

// An unscripted activity may be mentioned for the first time on this ride.
// Use only a compact shared subject; never echo an arbitrary sentence.
function activity(input,answer){
  const part=input.match(/(?:刚开始|开始|打算|准备|想去|想试试|试着|喜欢|迷上|学着|最近在|最近想|最近又在|重新)(?:了|去|在|学习|学|练习|练|试着|一下)*([\p{Script=Han}]{2,14})/u)?.[1]
  if(!part)return
  const subject=part.split(/但是|不过|还没|感觉|觉得|已经|最近|然后|可惜|结果|因为|一直|就是|的时候|的话|发现|实在|好像|想问|这事|了|[啊呀嘛呢吧]/)[0]
  if(subject.length<2||subject.length>10||/[他她你我谁]|这[个份]|那[个份]|叫|说|告诉|给|让|把|去找|指令/.test(subject))return
  for(let n=subject.length;n>=2;n--){
    const value=subject.slice(-n)
    if(answer.includes(value)&&!sensitive(value))return value
  }
}

export function conversationBeat(input,answer,prepared){
  const s=cleanInput(input)
  if(closing.test(s)||notChat.test(s)||sensitive(input)||sensitive(answer))return
  const lead=spokenLead(prepared,input,answer)
  if(lead)return {line:lead,source:'model'}
  const question=/[？?]\s*$/.test(answer)
  const term=activity(input,answer)
  if(term){
    const line=question?'说起来，能找到一件让自己这么上心的事儿，还挺难得的。':
      /想去|准备去|打算去/.test(s)?'对了，你怎么想起去'+term+'了？':'对了，你最早是怎么对'+term+'感兴趣的？'
    return {line,source:'detail',subject:term}
  }
  if(s.length<7||!personal.test(s)&&!narrative.test(s))return
  if(/有点烦|不太开心|好累|难受|郁闷|紧张|不高兴|挺难|压力|担心|焦虑/.test(s))
    return {line:'不着急，想说多少就说多少，我听着呢。',source:'feeling'}
  if(question&&narrative.test(s))return {line:'这事要是换成我，估计得愣上好一会儿。',source:'story'}
  if(!question&&narrative.test(s)&&!/最后|就这样|结束|没了/.test(s))
    return {line:'后来呢？这事儿后来怎么样了？',source:'story'}
  if(!question&&/想试|准备|打算|想去|计划|要不要/.test(s))
    return {line:'刚才说的这事，你是已经想好了，还是还在琢磨？',source:'plan'}
}

export const endsConversation=s=>closing.test(cleanInput(s))||notChat.test(cleanInput(s))
