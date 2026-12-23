import {privateReply,protectedText,unsafeInput} from './contracts.mjs'
import {COORDINATOR_CONVERSATION_MAX_CHARS} from '../vendor/qaa/server/src/core/work-conversation-context.mjs'

export const chatStyle='闲聊时像同行的朋友，自然接话，尊重司机最新的说法。分清自己的猜想、提问和司机确认的事实，不编造经历或感受。'

// Test for private data, not the subject of a conversation. The same
// boundary is applied to driver words and generated speech before reuse.
const identifiers=/[<>@]|https?:|www\.|(?:[零〇一二三四五六七八九幺\d][\-()（）.]*){6}/iu
const plateOrAddress=/\p{Script=Han}[A-Z](?=[A-Z\d]*\d)[A-Z\d]{5,6}(?![A-Z\d])|\p{Script=Han}{2}(?:路|街|巷|弄)[零〇一二三四五六七八九十百幺\d]+号/iu
const personalFields=/(?:姓名|全名|(?:^|[我你他她]的)名字|住址|地址|联系方式|(?:联系|[我你他她]的)电话|电话号码|手机号|微信号?|邮箱|车牌号?|身份证号?|银行卡号?|银行账户|卡号|订单号|护照号?|账号|密码|验证码|密钥|工资|收入|工作单位|公司名|password|secret|token)(?:叫|是|为|[:=])[^，。！？]/iu
const selfDisclosure=/(?:我(?:叫|姓|住在|家住|家在)|\bmynameis|\biliveat)[^，。！？]/iu
const compact=text=>text.normalize('NFKC').replace(/[\p{Cf}\s]/gu,'')
// Explicit disclosures are private even inside a decoded public link.
// Plain article identifiers and dates in a URL are not voice credentials.
export function identifiesPerson(text){
  const value=compact(text)
  return plateOrAddress.test(value)||personalFields.test(value)||selfDisclosure.test(value)
}
export const privateValue=(text,conversation)=>!!text.trim()&&(text===privateReply||unsafeInput(text)||
  identifiers.test(compact(text))||identifiesPerson(text)||!!conversation?.containsMail(text))
export const hidden=text=>typeof text!=='string'||!text.trim()||privateValue(text)||protectedText(text)

// The provider owns acoustic turn boundaries. A final transcript may
// still end in a marked pause. Hold that fragment only, never a topic.
export const midSentence=text=>/(?:[，,—…]|\.{3,})$/u.test(text.trim())

// A whole exchange, including a thought across several pauses, may use
// the available context. No fragment or operation is taken as an instruction.
export const safeExchange=line=>typeof line==='string'&&line.length<=COORDINATOR_CONVERSATION_MAX_CHARS&&
  !/[\r\n{}]/.test(line)&&!hidden(line)

export const canContinue=(input,answer)=>safeExchange(input)&&safeExchange(answer)
