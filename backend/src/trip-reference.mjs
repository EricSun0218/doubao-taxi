import {bulletins} from './world.mjs'
import {fail,ok,cleanInput} from './contracts.mjs'

const manual=[
  ['M01',['温区','调温','空调','降温','升温'],'空调可分别调主驾、副驾和后排。说“再低一度”会沿用上次成功调节的位置。'],
  ['M02',['车窗','通风','开度'],'车窗可按左右侧或具体车窗控制，也可以指定开几成。'],
  ['M03',['导航','途中','途经','路线','终点','预览'],'预览不会启动导航。设置终点后，才可以另加途经点。'],
  ['M04',['前备箱','后备箱','尾门','充电口','充电','加油口'],'前后备箱、充电口、加油口和充电是游戏模拟。真实车辆请在安全停车后操作。'],
  ['M05',['订单','付款','点单','下单','购物车'],'模拟订单先核对商品、数量和总价。明确同意才会提交，改数量要重新确认。'],
  ['M06',['麦克风','语音','休眠','唤醒'],'关闭话筒会结束语音连接，点麦克风可以重新连接。'],
  ['M07',['音乐','静音','音量','播报'],'媒体和导航播报可分别静音。媒体音量有零到十一档。'],
  ['M08',['隐私','记忆','偏好','便签','清单','提醒'],'清单和定时提醒只在本趟有效。可以在设置里查看和清除司机长期偏好与记忆。'],
  ['M09',['技能','工作流','低温提醒'],'可以保存有名字的工作流，或创建在温度跨过阈值时触发的提醒。']
]


const news=bulletins.slice().sort((a,b)=>b.at.localeCompare(a.at))
const aliases={交通:'路况',天气:'气象',科技:'技术',活动:'演出'}
const unavailable=()=>fail('no_results','现有资料里没有找到。')
function relevance(input,tags,text){
  const q=cleanInput(input)
  if(!q)return 0
  const heading=tags.reduce((n,t)=>n+(t&&q.includes(t)?10:0),0)
  const fragments=new Set(Array.from({length:q.length-1},(_,i)=>q.slice(i,i+2)))
  return heading+[...fragments].filter(f=>text.includes(f)).length
}
function best(rows,score,limit){
  return rows.map(item=>({item,n:score(item)})).filter(x=>x.n>0)
    .sort((a,b)=>b.n-a.n).slice(0,limit).map(x=>x.item)
}
export async function researchBulletins(topic,context,signal){
  signal?.throwIfAborted()
  return news.filter(b=>!topic||b.tag===topic)
}
export class TripReference{
  found=[]
  manual({query,top_k=5,knowledge_base_ids:ids}){
    if(ids?.length&&!ids.includes('cockpit'))return unavailable()
    const rows=best(manual,([,tags,text])=>relevance(query,tags,text),top_k)
    return rows.length?ok(rows.map(([id,,text])=>'座舱手册 '+id+'，'+text).join(''),{sources:rows.map(r=>r[0])}):unavailable()
  }
  search({query,limit=5}){
    this.found=/^(?:本地|最新|今天|青湾)?(?:新闻|简讯|资讯)$/.test(cleanInput(query))?news.slice(0,limit):
      best(news,b=>relevance(query,[b.id,b.tag,b.source,aliases[b.tag]],b.fact),limit)
    return this.found.length?ok(this.found.map((b,i)=>(i+1)+'，'+b.id+' '+b.source+' '+b.at+' '+b.tag+'，'+b.fact).join('。'),
      {sources:this.found.map(b=>b.id)}):unavailable()
  }
  read({id,index}){
    const item=id?news.find(b=>b.id===id):this.found[index-1]
    if(!item||index!=null&&this.found[index-1]!==item)return fail('no_source','请核对文章编号，或从最近一次搜索中选择。')
    return ok(item.source+' '+item.at+'，'+item.fact,{sources:[item.id]})
  }
}
