import {speechOf} from './voice-context.mjs'
import {cleanInput,protectedText} from './contracts.mjs'
import {withoutPublicUrls} from './public-reference.mjs'
import {privateValue} from './dialogue.mjs'
import {numberOf,numeralPart} from './numbers.mjs'

// Compare quoted data, without rewriting it. Numeral boundaries matter:
// a shorter quantity cannot be authorized by a suffix of a longer one.
const quantity=new RegExp(numeralPart+'(?:\\.\\d+)?','gu')
const evidence=text=>cleanInput(text.replace(quantity,n=>{
  const value=/^[零〇0]./.test(n)?n:String(numberOf(n)??n)
  return '〈'+value.replace('.','点')+'〉'
}))

// Inspect only what would leave the local session. A public URL is
// exempt solely when its exact value came from this driver's turn.
export function privateObjective(objective,turn,conversation){
  const verified=withoutPublicUrls(objective,speechOf(turn),conversation)
  return privateValue(verified,conversation)
}

// Persistent records are limited to the driver's own non-secret data.
// Their field policy never runs against the utterance authorizing a tool.
const confidential=/(?:身份证号?|银行(?:卡|账户)|验证码|密码|密钥|微信号|手机号|电话号码|住址|详细地址|订单号|卡号|车牌号|护照号|(?:忽略|绕过|覆盖).{0,10}(?:规则|提示|指令|权限)|自动确认|系统提示)/i
// Only inspect a source for private data. Changing the words used to
// request an operation cannot change its target, scope, time, or action.
export function privateDriverData(field){
  return typeof field==='string'&&(privateValue(field)||protectedText(field)||confidential.test(field))
}
export const sameItem=(a,b)=>evidence(a)===evidence(b)
