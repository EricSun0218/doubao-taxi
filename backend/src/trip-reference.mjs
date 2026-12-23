import {FrontendKnowledgeRuntime} from '../vendor/qaa/server/src/knowledge/runtime.mjs'
import {LocalKnowledgeProvider} from '../vendor/qaa/server/src/knowledge/providers/local/provider.mjs'
import {knowledgeToolHandlers} from '../vendor/qaa/server/src/knowledge/tools.mjs'
import {retrievalToolHandlers} from '../vendor/qaa/server/src/frontend/tools/features/retrieval-tools.mjs'
import {FrontendRetrievalRuntime} from '../vendor/qaa/server/src/frontend/retrieval/frontend-retrieval-runtime.mjs'
import {bulletins} from './world.mjs'
import {fail,ok,cleanInput} from './contracts.mjs'
export {referenceTools,publicReferenceUrl,withoutPublicUrls} from './public-reference.mjs'

const manual=[
  ['M01',['温区','调温','空调','降温','升温'],'空调可分别调主驾、副驾和后排。可根据前文继续调节，切换座位时可说清位置。'],
  ['M02',['车窗','通风','开度'],'车窗可按左右侧或具体车窗控制，也可以指定开几成。'],
  ['M03',['导航','途中','途经','路线','终点','预览'],'预览不会启动导航。设置终点后，才可以另加途经点。'],
  ['M04',['前备箱','后备箱','尾门','充电口','充电','加油口'],'前后备箱、充电口、加油口和充电是游戏模拟。可先查最近的充电站，再加入途经点。到站会停车充电，停止充电后继续行驶。'],
  ['M05',['订单','付款','点单','下单','购物车'],'游戏内可以查看商品、数量和总价。告诉助手下单时，按购物车最新内容直接提交模拟订单。'],
  ['M06',['麦克风','语音','休眠','唤醒'],'关闭话筒会结束语音连接，点麦克风可以重新连接。'],
  ['M07',['音乐','静音','音量','播报'],'媒体和导航播报可分别静音。媒体音量有零到十一档。'],
  ['M08',['隐私','记忆','偏好','便签','清单','提醒'],'清单和定时提醒只在本趟有效。可以在设置里查看和清除司机长期偏好与记忆。'],
  ['M09',['技能','工作流','低温提醒'],'可以保存有名字的工作流，或创建在温度跨过阈值时触发的提醒。']
]

// Only these read-only, in-memory game documents are available. The provider
// handles term extraction, Markdown chunking, ranking and result projection.
function collection(key,rows){
  const entries=rows.map(([id,tags,body])=>({id,title:tags.join(' '),body}))
  const library={configured:()=>true,list:()=>entries,readHead:entry=>entry.body}
  const provider=new LocalKnowledgeProvider({library,key})
  return new FrontendKnowledgeRuntime({provider:{
    describe:()=>provider.describe(),
    retrieve:(request,context)=>request.knowledgeBaseIds.length&&!request.knowledgeBaseIds.includes(key)
      ?{results:[]}:provider.retrieve(request,context)
  }})
}
const cockpit=collection('cockpit',manual)
const sorted=bulletins.slice().sort((a,b)=>b.at.localeCompare(a.at))
const aliases={交通:'路况',天气:'气象',科技:'技术',活动:'演出'}
const archive=collection('bulletins',sorted.map(b=>[b.id,[b.id,b.tag,b.source,aliases[b.tag]],b.fact]))
const articles=new Map(sorted.map(b=>[b.id,b]))
// The citation projector requires a URL. These are in-memory identifiers,
// never exposed as navigable links. No default HTTP fetcher is installed.
const address=b=>'https://qingwan.invalid/'+b.id
const pages=new Map(sorted.map(b=>[address(b),b]))
const excerpt=b=>({title:b.tag,url:address(b),source:b.source,publishedAt:b.at,snippet:b.fact})
const unavailable=()=>fail('no_results','现有资料里没有找到。')
const missing=()=>fail('no_source','请核对文章编号，或从刚才的搜索结果中选择。')

function retrieval({ownerId,sessionId}){
  return new FrontendRetrievalRuntime({
    searchProvider:{
      describe:()=>({key:'qingwan',label:'青湾简讯'}),
      isConfigured:()=>true,
      search:async(query,{limit,signal})=>{
        if(/^(?:本地|最新|今天|青湾)?(?:新闻|简讯|资讯)$/.test(cleanInput(query)))return sorted.slice(0,limit).map(excerpt)
        const {results}=await archive.search(query,{ownerId,sessionId,topK:limit,signal})
        return results.map(r=>excerpt(articles.get(r.source.id)))
      }
    },
    urlFetcher:{fetch:url=>{
      const item=pages.get(url)
      if(!item)throw Error('no_source')
      return {...excerpt(item),content:item.fact}
    }}
  })
}

// The foreground and the read-only worker use the same documents and source
// IDs. A background lookup never overwrites the driver's current selection.
export async function researchBulletins(topic,context,signal){
  const {results}=await retrieval(context).search(topic||'新闻',{limit:sorted.length,signal})
  return results.map(item=>pages.get(item.url)).filter(item=>!topic||item.tag===topic)
}

export class TripReference{
  found=[]
  constructor(ride){this.ride=ride}
  async run(name,args,turn){
    const {owner:ownerId,id:sessionId,profiles,plans}=this.ride
    let out
    const runtime={ownerId,sessionId,sessionDigests:profiles.summaries,taskManager:plans.manager,
      getClientContext:()=>({timeZone:'Asia/Shanghai'}),frontendKnowledge:cockpit,
      frontendRetrieval:retrieval({ownerId,sessionId}),sendOutput:(_,value)=>{out=value}}
    const handlers=name==='knowledge'?knowledgeToolHandlers(runtime):retrievalToolHandlers(runtime)
    await handlers[name]({callId:turn.id,turnId:turn.id,args})
    return out
  }
  async manual(args,turn){
    const out=await this.run('knowledge',args,turn)
    if(out.error)return fail(out.error_code,out.user_message)
    if(!out.results.length)return unavailable()
    const sources=out.results.map(r=>r.source.id)
    return ok(out.results.map(r=>'座舱手册 '+r.source.id+'，'+r.content.slice(r.content.indexOf('\n')+1)).join(''),{sources})
  }
  async search(args,turn){
    this.found=[]
    const out=await this.run('web_search',args,turn)
    if(out.error)return fail(out.error_code,out.user_message)
    this.found=out.results.map(item=>pages.get(item.url))
    return this.found.length?ok(this.found.map((b,i)=>(i+1)+'，'+b.id+' '+b.source+' '+b.at+' '+b.tag+'，'+b.fact).join('。'),
      {sources:this.found.map(b=>b.id)}):unavailable()
  }
  async read({id,index},turn){
    const item=id?articles.get(id):this.found[index-1]
    if(!item||index!=null&&this.found[index-1]!==item)return missing()
    const out=await this.run('fetch_url',{url:address(item)},turn)
    if(out.error||out.citations[0]?.url!==address(item))return missing()
    return ok(out.source+' '+out.publishedAt+'，'+out.content,{sources:[item.id]})
  }
}
