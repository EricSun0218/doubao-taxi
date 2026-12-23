// A deterministic stand-in for the model in offline game replays. Live
// dispatch accepts natural objectives and never imports these fixtures.
import {stopCatalog} from '../src/world.mjs'
import {numberOf,numeralPart} from '../src/numbers.mjs'
const numeral=value=>numberOf(value)??0
const seconds = text => {
  const input=text.replace(/\s+/g,'')
  const m=input.match(/(\d+(?:\.\d+)?|半|[一两二三四五六七八九十]{1,3})分(?:钟)?(?:(半)|(\d+|[一两二三四五六七八九十]{1,3})秒)?/)
  const s=input.match(/(\d+|[一两二三四五六七八九十]{1,3})秒/)
  if(!m&&!s)return null
  const value=m?numeral(m[1])*60+(m[2]?30:numeral(m[3])):numeral(s[1])
  return Number.isFinite(value)?Math.round(value):null
}
export function parseGoal(text, previous = {}) {
  const news=/资讯|新闻|快讯|要闻/.test(text)
  const kind = news ? '新闻' : stopCatalog.kinds.find(k=>text.includes(k)) || previous.kind
  if (!kind) return null
  const limit=seconds(text)
  const quantity=text.replace(/\s+/g,'').match(new RegExp('(?:^|[^第0-9零〇一二三四五六七八九十百千万两])('+numeralPart+')(?:个|家|条|处)'))?.[1]
  const recent=(previous.kind==='新闻')===(kind==='新闻')?previous.count:null
  return {
    kind, maxSeconds: /不限时间|多久都行/.test(text) ? null : limit ?? previous.maxSeconds ?? null,
    parking: /(?:不用|不需要|不要|不要求|不考虑)(?:有|能|看)?(?:停车|车位)|(?:停车|车位)(?:无所谓|不限|不重要|不要求)/.test(text) ? false : /停车|车位/.test(text) || previous.parking === true,
    open: /(?:不用|不需要|不要求|不考虑)(?:到店)?(?:还在|还)?(?:营业|开门)/.test(text)?false:/营业|开着|开门/.test(text) || previous.open === true,
    topic: /AI|科技|人工智能/i.test(text) ? '科技' : /交通|路况/.test(text) ? '交通' : previous.topic || '',
    count:numeral(quantity)||recent||(news?3:2)
  }
}

export function fixtureGoal({objective,updates=[]}){
  return updates.reduce((goal,text)=>parseGoal(text,goal),parseGoal(objective))
}

// The fixture chooses records only. All reported facts come from the same
// service lookup used for live delegations.

export async function simulatedResearch(input){
  const {tools}=input
  const {kind,topic,count,parking,open,maxSeconds}=fixtureGoal(input)
  let items
  if(kind==='新闻'){
    const result=await tools.dispatch('read_bulletins',{topic,count})
    items=result.items.slice(0,count)
  }else{
    const requiredFeatures=kind==='餐厅'&&tools.tools.some(t=>t.name==='read_driver_memory')?
      (await tools.dispatch('read_driver_memory',{scope:'food'})).facts.flatMap(s=>s.split('、')):[]
    const result=await tools.dispatch('find_stops',{query:kind,count,parking,open,
      ...(maxSeconds!=null?{maxSeconds}:{}),requiredFeatures})
    const details=await tools.dispatch('inspect_detours',{ids:result.items.map(s=>s.id)})
    items=details.items.filter(s=>s.eligible).slice(0,count)
  }
  return items.length?{ids:items.map(item=>item.id),outcome:'answer'}:
    {ids:[],outcome:'unavailable',content:'没有符合要求的资料。'}
}
