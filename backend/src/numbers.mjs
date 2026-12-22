// Shared parsing for Chinese ordinals and durations. Never match the suffix
// "十" of "一百一十" as a separate duration.
export const numeralPart='[0-9零〇一二三四五六七八九十百千万两]+'
const digits='零一二三四五六七八九'
const units={十:10,百:100,千:1000,万:10000}
export function numberOf(value){
  if(!value)return
  if(value==='半')return 0.5
  const s=String(value).replaceAll('两','二').replaceAll('〇','零')
  if(/^\d+(?:\.\d+)?$/.test(s))return Number(s)
  let result=0,group=0,n=''
  for(const c of s){
    const unit=units[c]
    if(!unit){
      const d=digits.indexOf(c)
      if(d<0)return
      n+=String(d)
    }else if(unit===10000){
      result+=(group+Number(n)||1)*unit
      group=0
      n=''
    }else{
      group+=(n?Number(n):1)*unit
      n=''
    }
  }
  const total=result+group+Number(n)
  if(Number.isSafeInteger(total))return total
}
export function numberLabel(request,prefix='',suffix=''){
  return numberOf(request.match(new RegExp(prefix+'('+numeralPart+')'+suffix))?.[1])
}
export function durationSeconds(input){
  const part=new RegExp('('+numeralPart+'(?:\\.\\d+)?|半)(?:个)?(小时|钟头|刻钟|分钟|分|秒钟|秒|天)(半)?','g')
  const units={天:86400,小时:3600,钟头:3600,刻钟:900,分钟:60,分:60,秒钟:1,秒:1}
  let total=0,last
  for(const match of input.replace(/\s+/g,'').matchAll(part)){
    if(last!=null&&last!==match.index)break
    total+=(numberOf(match[1])+(match[3]?0.5:0))*units[match[2]]
    last=match.index+match[0].length
  }
  return last?total:undefined
}
