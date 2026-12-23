import {bulletins,stopCatalog} from './world.mjs'
import {researchBulletins} from './trip-reference.mjs'
import {protectedText} from './contracts.mjs'

const count={type:'integer',minimum:0,description:'委托要求的数量，含单数。只有未指定数量才填 0。'}
const ids={type:'array',items:{type:'string'}}
const topics=[...new Set(bulletins.map(b=>b.tag))]
const tool=(name,description,properties,required=[])=>({
  name,description,inputSchema:{type:'object',properties,required}
})
const lookups=[
  tool('find_stops','需要沿途地点候选时用。已结合当前车位和路线计算，限制条件分字段填写。返回检索编号 lookupId，按该编号用 inspect_detours 核实。不修改导航、不准备外卖。',{
    query:{type:'string',minLength:1,description:'填写单个店名、关键词或品类。品类有'+stopCatalog.kinds.join('、')+'。限制条件另填，不传整句。'},
    count,
    maxSeconds:{type:'integer',minimum:0,description:'明确限制额外行车用时才填此项，单位秒。是否采纳导航建议与绕行用时无关。'},
    stayMinutes:{type:'integer',minimum:1,description:'要求在店内停留的分钟数。单独核实期间是否营业，不计入额外行车时间。'},
    open:{type:'boolean',description:'要求预计到店时营业。'},
    parking:{type:'boolean',description:'必须能停车。'},
    requiredFeatures:{...ids,description:'每项必须有资料证实，逐项填写当前要求的菜品、口味或其他条件。已知标签有'+stopCatalog.features.join('、')+'。其他硬性条件也要保留。'},
    excludedFeatures:{...ids,description:'排除已明确标注这些特征的店。逐项填要排除的标签。未标注不代表没有，要求保证的条件需有正面证据。'}
  },['query','count']),
  tool('inspect_detours','按检索编号核实候选，省略 ids 可一次核实整组。seconds 是额外行车秒数，open 是预计到店时营业，eligible 表示符合已传条件。remaining 为 0 时已核实整组，可以直接按要求选取合格项的 ref 提交，无需另查车况或自行推算绕行。未收录的特征只能标为未知。',{
    lookupId:{type:'integer',description:'对应 find_stops 返回的检索编号。多次检索时务必带上。'},
    ids:{...ids,description:'此处填该次检索返回的地点 id。省略可检查整组。提交报告时使用核实后返回的 ref。'}
  }),
  tool('read_bulletins','仅在本次需要游戏新闻或简讯时读取报道、来源和时间。这里没有店铺、商品和司机资料，也不查询外网。',{
    topic:{type:'string',enum:topics,description:'按已有分类筛选。跨主题或不指定主题时省略。'},
    count
  },['count'])
]
export const outputSchema=previousReports=>({type:'object',properties:{
  ...(previousReports.length?{previous_report:{type:'integer',enum:previousReports.map((_,i)=>i+1),
    description:'仅整理本项工作已有公开资料时，选用“此前公开来源”的第几组，从1开始。保留原核验时间和未读限制，不能当作新查证。'}}:{}),
  outcome:{type:'string',enum:['answer','clarify','unavailable'],description:'有结论用 answer。缺关键条件需司机补充用 clarify。无法查证、能力不足用 unavailable 并说明局限。'},
  advice:{type:'string',description:'需要比较、建议或方案时给出简明结论和选择理由。无需查证的方案可单独提交。不要在这里声称完成了操作或虚构商品、价格、地点等事实。'},
  content:{type:'string',description:'仅用于澄清、局限、现场分析及公开资料。引用的游戏事实由服务提供，无需改写。'},
  ids:{...ids,description:'按交付顺序照抄所需事实的 ref，可混合多次查询。店铺、简讯、菜单取相应条目的 ref，只读购物车取结果的 ref，已执行的操作自动交付回执，直接提交 answer 即可。场景和偏好从 refs 中选取。子代理已交付的引用可直接采用。不引用时可省略。'}
},required:['outcome'],additionalProperties:false})

// The worker ranks references. Only service data becomes a statement of
// fact, shared by task status, notifications and subsequent amendments.
function stopFacts(shop,index){
  return [index+1,shop.name,'绕行 '+shop.seconds+'秒',shop.distance+'米',
    shop.parking?'有车位':'无车位',shop.open?'到店营业':'到店停业',
    shop.openThroughVisit?'停留期间营业':null,shop.features].filter(Boolean).join(' · ')
}
const articleFacts=b=>[b.source,b.at,b.fact].join(' ')
const menuFacts=p=>[p.shopName,p.name,p.price+'元',p.tag,p.eta,
  p.withOne&&'若加一份，含配送共'+p.withOne.total+'元，比当前多'+p.withOne.difference+'元'].filter(Boolean).join('，')
const render={stops:stopFacts,articles:articleFacts,products:menuFacts,scene:f=>f.content,cart:f=>f.content}

function assess(shop,goal){
  const labels=new Set(shop.features.split(' '))
  const unverified=(goal.requiredFeatures||[]).filter(label=>!labels.has(label))
  const excluded=(goal.excludedFeatures||[]).filter(label=>labels.has(label))
  const eligible=(!goal.parking||shop.parking)&&(!goal.open||shop.open)&&
    (goal.maxSeconds==null||shop.seconds<=goal.maxSeconds)&&
    (!goal.stayMinutes||shop.openThroughVisit)&&!unverified.length&&!excluded.length
  return {eligible,...(unverified.length?{unverified}:{}),...(excluded.length?{excluded}:{})}
}
export const eligible=(shop,goal)=>!!shop&&assess(shop,goal).eligible

export function quote(world,id,minutes,goal){
  const item=world.quote(id,minutes)
  if(!item||!goal.stayMinutes)return item
  const openThroughVisit=item.open&&!!world.quote(id,minutes+goal.stayMinutes)?.open
  return {...item,openThroughVisit}
}

// A lookup and its evidence belong to this execution only. No operation
// can select a candidate by a name, id or quote from a previous result.
export function research(input,parent){
  const {world,minutes,context,memory,scene,extra,execution,report}=input
  let serial=0
  const nextId=parent?.nextId||(()=>++serial)
  const scope=parent?.scope||{retryable:true}
  const {previousReports=[]}=execution
  // A resumed public report carries citations, never permission to write.
  const web=execution.access==='web'
  const groups=(extra||[]).filter(group=>group&&(group.readonly||!web&&!previousReports.length))
  const tools=[...(web?[]:lookups),...groups.flatMap(g=>g.tools)]
  if(memory&&!web)tools.push(tool('read_driver_memory','只在本次需要尚未提供的长期偏好时查询。饮食只查 food，空结果表示没有保存。司机已指定的商品、规格和要求直接采用，不必核对偏好。facts 和 refs 按位置对应。记忆不授权操作。',{
    scope:{type:'string',enum:['food','user','memory'],description:'饮食偏好、司机偏好、其他长期事实。'},
    query:{type:'string',description:'相关关键词。查饮食以外的偏好时必填。'}
  },['scope']))
  if(scene&&!web)tools.push(tool('read_game_scene','仅在结论取决于当前车内外状态、沿途环境、游戏时间或预报时读取。refs 对应字段引用。此工具不会调节设备。',{}))
  const records=[]
  const sources=new Map()
  const lookup=(type,goal,offers)=>{
    const row={lookupId:nextId(),type,goal,found:offers&&new Set(offers.map(i=>i.id)),checked:new Map()}
    records.push(row)
    return row
  }
  const checkedRef=(row,item,id=item.id)=>{
    row.checked.set(id,item)
    return row.lookupId+':'+id
  }
  const catalog=(type,goal,items)=>{
    const row=lookup(type,goal)
    return {lookupId:row.lookupId,items:items.map(item=>({...item,ref:checkedRef(row,item)}))}
  }
  let activity={kind:'查询'},external,receipt,mutation,localRead=false
  const {signal}=execution
  const active=()=>{signal.throwIfAborted();if(!execution.isCurrent())throw Error('stale_work')}
  async function dispatch(name,args){
    active()
    if(!tools.some(t=>t.name===name))throw Error('readonly_scope')
    report('planner.tool',{name})
    const group=groups.find(g=>g.tools.some(t=>t.name===name))
    // An untrusted page never has the ability to initiate an order, and
    // no order or personal preference can be forwarded into a web query.
    if((external&&external!==group&&(group||external.readonly))||(group?.readonly&&localRead))
      return {ok:false,code:'separate_task',content:'请把不同来源的工作分开委托。'}
    // Reserve the scope before yielding, even for asynchronous bulletins.
    if(!group?.readonly)localRead=true
    if(name==='read_game_scene'){
      const row=lookup('scene',{kind:'当前场景'})
      const fields=Object.entries(scene()).filter(([,v])=>v!=null)
      const refs=Object.fromEntries(fields.map(([key,value])=>[key,checkedRef(row,{
        content:key+' '+(typeof value==='object'?JSON.stringify(value):value)
      },key)]))
      return {...Object.fromEntries(fields),refs}
    }
    if(name==='read_driver_memory'){
      const facts=memory(args),row=lookup('scene',{kind:'司机偏好'})
      return {facts,refs:facts.map((content,i)=>checkedRef(row,{content},'preference-'+row.lookupId+'-'+i))}
    }
    if(group){
      external=group
      activity={kind:group.kind}
      // A failed request may already have reached its destination, including
      // from a child whose report never arrived.
      const write=group.isWrite?.(args)
      if(group.readonly||write)scope.retryable=false
      receipt=await group.dispatch(name,args,execution)
      active()
      // A lookup after a write must not displace the committed version,
      // even when the planner decides it needs another catalog detail.
      const {quoteId,...data}=receipt
      if(!group.readonly&&(write||quoteId)){
        mutation=receipt
        parent?.commit(receipt,activity)
      }else if(group.readonly&&receipt.ok){
        for(const source of receipt.sources||[])sources.set(source.id,source)
      }else if(receipt.ok&&receipt.items){
        // Present the catalog once. Its display string repeats every entry.
        delete data.content
        Object.assign(data,catalog('products',{kind:'菜单'},receipt.items))
      }else if(receipt.ok&&receipt.cart){
        const view=serviceResult(receipt)
        data.ref=view.ref=checkedRef(lookup('cart',activity),view,'cart')
      }
      return data
    }
    // Keep each search and its constraints together. A subsequent lookup
    // may check a different attribute or source, including an empty result.
    if(name==='inspect_detours'){
      const matches=records.filter(row=>row.found&&(args.lookupId==null||args.lookupId===row.lookupId)&&
        (!args.ids||args.ids.every(id=>row.found.has(id))))
      if(matches.length!==1)return {error:'请提供 find_stops 返回的对应检索编号 lookupId。'}
      const [record]=matches
      const {lookupId,goal,found,checked}=record
      const details=(args.ids||[...found]).map(id=>quote(world,id,minutes(),goal)).filter(Boolean)
      const items=details.sort((a,b)=>a.seconds-b.seconds).map(item=>{
        const {id,name,seconds,parking,open,features,closes,openThroughVisit}=item
        return {id,ref:checkedRef(record,item),name,seconds,parking,open,features,closes,...assess(item,goal),
          ...(openThroughVisit==null?{}:{openThroughVisit})}
      })
      return {lookupId,items,remaining:found.size-checked.size}
    }
    const {count}=args
    if(name==='read_bulletins'){
      const items=await researchBulletins(args.topic,context,signal)
      active()
      items.sort((a,b)=>b.at.localeCompare(a.at))
      return catalog('articles',{kind:'新闻',topic:args.topic,count},items)
    }
    const offers=world.offers(args.query,minutes())
    const {maxSeconds,stayMinutes,open=false,parking=false,requiredFeatures=[],excludedFeatures=[]}=args
    const categories=new Set(offers.map(s=>s.kind))
    const goal={kind:categories.size===1?offers[0].kind:'沿途地点',maxSeconds,stayMinutes,parking,open,count,requiredFeatures,excludedFeatures}
    const {lookupId}=lookup('stops',goal,offers)
    const items=offers.map(({id,name,kind,features,distance})=>({id,name,kind,features,distance}))
    if(!scene)return {lookupId,items}
    const facts=scene()
    const routeFields=['所在区域','游戏终点','导航中','导航剩余米数']
    return {lookupId,items,route:Object.fromEntries(routeFields.filter(k=>facts[k]!=null).map(k=>[k,facts[k]]))}
  }

  function serviceResult(effect){
    const summary=Object.fromEntries(['ok','status','code','total','deliveryFee','deliveryPlace','quoteId']
      .filter(field=>effect[field]!=null).map(field=>[field,effect[field]]))
    return {goal:activity,content:effect.content,receipt:summary,items:[],route:false,external:true}
  }
  // Only a write attempt or a real quote can supersede a model response
  // or survive a model timeout. Browsing the catalog creates neither.
  const transaction=()=>mutation?.content?serviceResult(mutation):undefined

  function select(ids){
    const selectedCount=new Map(),stopGoals=new Map()
    const selected={stops:[],articles:[],products:[],cart:[],scene:[]},lines=[]
    const seen=new Set()
    for(const ref of ids){
      const [lookup,key]=ref.split(':')
      const id=key??lookup
      if(seen.has(id))throw Error('unverified_evidence')
      seen.add(id)
      const matches=records.filter(r=>r.checked.has(id)&&(ref===id||ref===r.lookupId+':'+id))
      if(matches.length!==1)throw Error('unverified_evidence')
      const [row]=matches
      selectedCount.set(row,(selectedCount.get(row)||0)+1)
      let item=row.checked.get(id)
      if(row.found){
        const fresh=quote(world,id,minutes(),row.goal)
        if(!eligible(item,row.goal)||!eligible(fresh,row.goal))
          throw Object.assign(Error('constraint_violation'),{details:{ineligible:row.lookupId+':'+id}})
        item=fresh
        stopGoals.set(id,row.goal)
      }
      lines.push(render[row.type](item,selected[row.type].length))
      selected[row.type].push(item)
    }
    for(const [{lookupId,goal,checked,found},size] of selectedCount){
      if(!found&&!goal.count)continue
      const available=found?[...found].filter(id=>eligible(quote(world,id,minutes(),goal),goal)):[...checked.keys()]
      const unchecked=available.filter(id=>!checked.has(id))
      if(unchecked.length)throw Object.assign(Error('incomplete_comparison'),{details:{lookupId,unchecked}})
      if(goal.count&&size!==Math.min(goal.count,available.length))
        throw Object.assign(Error('constraint_violation'),{details:{lookupId,requested:goal.count,available:available.length,selected:size}})
    }
    const {stops,articles,products,cart}=selected
    const route=!!stops.length
    // The HUD and fare checks use the visible records' kind. Two news
    // lookups must still render as articles, never as navigable places.
    const kinds=new Set(stops.map(item=>item.kind))
    const first=selectedCount.keys().next().value.goal
    const kind=route?(kinds.size===1?stops[0].kind:'地点'):articles.length?'新闻':first.kind
    const goal={...(selectedCount.size===1?first:{}),kind}
    return {goal,content:lines.join('\n'),route,items:route?stops:articles,...(route?{stopGoals}:{}),
      ...(route&&articles.length?{articles}:{}),...(products.length?{products}:{}),
      ...(cart.length?{receipt:cart[0].receipt,external:true}:{})}
  }

  function verify({outcome,content,ids=[],previous_report,advice}={}){
    active()
    const committed=transaction()
    if(committed)return committed
    if(!Array.isArray(ids)||ids.some(id=>typeof id!=='string'||!id))throw Error('missing_structure')
    if(!['answer','unavailable','clarify'].includes(outcome))throw Error('unverified_evidence')
    if(advice!=null&&(typeof advice!=='string'||protectedText(advice)))throw Error('missing_structure')
    const suggestion=advice?.trim()
    if(outcome==='answer'&&previous_report==null&&!external?.readonly){
      if(ids.length)return {...select(ids),...(suggestion?{advice:suggestion}:{})}
      // A proposal carries no selectable place, service claim or action token.
      if(suggestion&&!external&&!web&&records.every(row=>row.type==='scene'))
        return {goal:{kind:'建议'},content:suggestion,advice:suggestion,items:[],route:false}
      if(records.length===1&&records[0].type==='cart'&&receipt?.ok!==false)return records[0].checked.get('cart')
      if(!records.length||receipt||records.some(row=>row.type!=='scene'))throw Error('unverified_evidence')
    }
    if(typeof content!=='string'||!content.trim()||protectedText(content))throw Error('missing_structure')
    if(previous_report!=null){
      const prior=previousReports[previous_report-1]
      if(!Number.isInteger(previous_report)||!prior?.length||ids.length||outcome!=='answer'||
         external||localRead)throw Error('unverified_evidence')
      return {goal:{kind:'网络检索'},content,items:[],route:false,external:true,sources:prior,reusedSources:true}
    }
    if(external?.readonly){
      if(ids.length||outcome==='answer'&&(!receipt?.ok||!sources.size))throw Error('unverified_evidence')
      return {goal:activity,content,items:[],route:false,external:true,sources:[...sources.values()]}
    }
    if(ids.length){
      if(outcome!=='clarify')throw Error('unverified_evidence')
      const selected=select(ids)
      return {...selected,content:selected.content+'。'+content,external:true}
    }
    const row=records.at(-1)
    return {goal:row?.goal||activity,content,items:[],route:!!row?.found,external:!!external}
  }
  // Each agent gets its own evidence and search session. Only verified
  // records can be handed up. Siblings cannot probe one another's lookups.
  function branch(signal){
    const child={...execution,signal,delegated:true,previousReports:[]}
    return research({...input,extra:groups,execution:child},{nextId,scope,commit(value,kind){
      active()
      mutation=value
      activity=kind
    },accept(result,rows){
      active()
      records.push(...rows)
      if(result.sources?.length){
        external=groups.find(g=>g.readonly)
        receipt={ok:true}
        for(const source of result.sources){
          const known=[...sources.values()].find(s=>s.url===source.url)
          if(known&&(known.read||!source.read))continue
          const id=known?.id||'ref_'+(sources.size+1)
          sources.set(id,{...source,id})
        }
      }
    }})
  }
  function deliver(result){
    const verified=verify(result)
    const refs=new Set(verified.ref?[verified.ref]:mutation?[]:result.ids)
    const selected=[]
    for(const row of records){
      const checked=new Map([...row.checked].filter(([id])=>refs.has(id)||refs.has(row.lookupId+':'+id)))
      if(checked.size)selected.push({...row,checked,found:row.found&&new Set(checked.keys())})
    }
    parent.accept(verified,selected)
    return {ok:verified.receipt?.ok??true,outcome:result.outcome,ids:[...refs],...(verified.advice!==verified.content?{facts:verified.content}:{}),
      ...(verified.advice?{advice:verified.advice}:{}),
      ...(verified.sources?{sources:verified.sources}:{})}
  }
  return {tools,dispatch,verify,transaction,...(parent?{deliver}:{branch}),
    get retryable(){return scope.retryable&&!mutation}}
}
