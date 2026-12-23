// Numerical evidence for a quoted amount or item.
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
