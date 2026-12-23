import test from 'node:test'
import assert from 'node:assert/strict'
import {foregroundTool} from '../src/contracts.mjs'
import {town} from '../src/town.mjs'
import {open,invoke} from './support.mjs'
import {FLASHBUY_CATALOG as catalog} from '../vendor/qaa/examples/smart-cockpit/service/tools/flashbuy/catalog.mjs'

const delegate=objective=>['delegate_task',{objective}]
const report=ids=>['submit_report',{outcome:'answer',ids}]
const selection=(item,content)=>['structured_output',{outcome:'answer',ids:[item.ref||item.id],content}]
const news=['read_bulletins',{topic:'科技',count:1}]
const coffee=['find_stops',{query:'咖啡店',count:1,parking:true}]
const read=m=>{
  const text=m.content[0].text
  try{return JSON.parse(text)}catch{return text}
}
async function bounded(work){
  let timer
  try{
    return await Promise.race([work,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('Coordinator did not make progress')),4000)
    })])
  }finally{clearTimeout(timer)}
}

// Only replace provider transport. One model message can contain several
// tool calls. Their scheduling, sessions and permissions belong to the SDK.
async function fixture(t,decide,options={}){
  const frames=[],notices=[]
  let serial=0
  const ride=await open(t,{webRetrieval:null,...options,configure:ctx=>
    ctx.on('llm/stream',async function*({sessionId,signal,messages,tools}){
      const frame={sessionId,signal,tools,user:messages.filter(m=>m.role==='user').flatMap(m=>m.content.map(b=>b.text)),
        outputs:messages.filter(m=>m.role==='tool').map(read),main:tools.some(t=>t.name==='submit_report')}
      if(frames.push(frame)>24)throw Error('Unexpected model loop')
      const calls=await decide(frame)
      for(const [index,[name,args]] of calls.entries()){
        const block={type:'tool-call',id:'call_'+(++serial),name,arguments:JSON.stringify(args)}
        yield {type:'block-start',index,blockType:block.type}
        yield {type:'tool-call-delta',index,id:block.id,name,argumentsDelta:block.arguments}
        yield {type:'block-end',index,block}
      }
      yield {type:'finish',reason:{kind:'tool-calls'}}
    })})
  ride.on('notice',n=>notices.push(n))
  const start=async(objective,access='local')=>{
    const reply=await invoke(ride,'spawn_thinking',{objective,access},objective)
    assert.ok(reply.ok,reply.content)
    return reply.taskId
  }
  const finish=async id=>{
    await bounded(ride.plans.manager.wait(id))
    await bounded(Promise.all([...ride.plans.active]))
    assert.equal(ride.coordinator.children.size,0)
    for(const sessionId of new Set(frames.map(f=>f.sessionId)))assert.ok(!ride.harness.ctx.agents.get(sessionId))
    return ride.plans.status(id)
  }
  return {ride,start,finish,frames,notices}
}

test('The coordinator can finish directly without starting a worker',async t=>{
  const {start,finish,frames,notices}=await fixture(t,({outputs})=>
    outputs.length?[report([outputs[0].items[0].ref])]:[news])
  const task=await finish(await start('查一条科技简讯。'))
  assert.equal(task.status,'completed')
  assert.equal(task.items[0].id,'A20')
  assert.equal(frames.length,2)
  assert.ok(frames.every(f=>f.main))
  assert.equal(notices.length,1)
})

test('A known order can use the catalog and deliver the verified quote in one model round',async t=>{
  const {start,finish,ride,frames,notices}=await fixture(t,({tools,outputs})=>{
    if(outputs.length)return [report([])]
    const products=tools.find(t=>t.name==='flashbuy').parameters.properties.itemId
    const id=products.enum.find(id=>products.description.includes(id+' 番茄肥牛面'))
    return [['flashbuy',{action:'add_to_cart',itemId:id,options:{spice:'微辣'},finish:true}]]
  })
  const task=await finish(await start('放一份微辣的番茄肥牛面进购物车。'))
  assert.equal(frames.length,1)
  const spec=frames[0].tools.find(t=>t.name==='flashbuy').parameters.properties
  assert.equal(spec.finish.type,'boolean')
  for(const {name,price,options} of catalog){
    assert.ok(spec.itemId.description.includes(name+' '+price+'元'))
    for(const values of Object.values(options))for(const value of values)assert.ok(spec.itemId.description.includes(value))
  }
  assert.deepEqual(ride.journal.events.filter(e=>e.type==='planner.tool').map(e=>e.name),['flashbuy'])
  const {cartItems,order,preview}=ride.snapshot().flashbuy
  assert.deepEqual(cartItems.map(row=>[row.name,row.selectedOptions]),[['番茄肥牛面',{spice:'微辣'}]])
  assert.equal(order,null)
  assert.equal(task.receipt.total,preview.total)
  assert.equal(task.receipt.status,'awaiting_confirm')
  assert.ok(ride.currentQuote(task.receipt.quoteId))
  assert.deepEqual(notices.map(n=>n.receipt),[task.receipt])
})

test('A failed final action can be corrected, then the last call of a batch delivers the whole cart',async t=>{
  const {start,finish,ride,frames}=await fixture(t,({outputs})=>{
    if(!outputs.length)return [['flashbuy',{action:'add_to_cart',itemId:'milk',options:{sugar:'无糖'},finish:true}]]
    if(outputs.length===1)return [
      ['flashbuy',{action:'add_to_cart',itemId:'coffee',options:{sugar:'无糖'},finish:false}],
      ['flashbuy',{action:'add_to_cart',itemId:'rice',finish:true}]
    ]
    return [report([])]
  })
  const task=await finish(await start('无糖的饮品来一杯，再要一份黑椒牛肉饭。'))
  assert.equal(frames.length,2)
  assert.equal(frames[1].outputs[0].code,'unsupported_option')
  const {cartItems,preview}=ride.snapshot().flashbuy
  assert.deepEqual(cartItems.map(row=>row.id),['coffee','rice'])
  assert.equal(task.receipt.total,preview.total)
  assert.ok(ride.currentQuote(task.receipt.quoteId))
})

test('A terminal cart read returns only the current service facts and cannot adopt a quote',async t=>{
  const {start,finish,ride,frames}=await fixture(t,({outputs})=>outputs.length
    ? [report([outputs[0].ref])]:[['flashbuy',{action:'view_cart',finish:true}]])
  const quote=await invoke(ride,'flashbuy',{action:'add_to_cart',itemId:'milk'},'一杯厚芋泥鲜奶。')
  const before=ride.snapshot().flashbuy
  const task=await finish(await start('再看看购物车里的东西。'))
  assert.equal(frames.length,1)
  assert.equal(task.status,'completed')
  assert.match(task.content,/厚芋泥鲜奶/)
  assert.equal(task.receipt.total,quote.total)
  assert.equal(task.receipt.quoteId,undefined)
  assert.deepEqual(ride.snapshot().flashbuy,before)
  assert.ok(ride.currentQuote(quote.quoteId))
})

test('An ineligible stop is corrected once using the same session and checked references',async t=>{
  const {ride,start,finish,frames,notices}=await fixture(t,({outputs})=>{
    if(!outputs.length)return [['find_stops',{query:'咖啡店',count:2,parking:true,open:true,maxSeconds:300}]]
    if(outputs.length===1)return [['inspect_detours',{lookupId:outputs[0].lookupId}]]
    const ref=id=>outputs[1].items.find(i=>i.id===id).ref
    return [report([ref('c2'),ref(outputs.length===2?'c3':'c1')])]
  },{town:false})
  const task=await finish(await start('两家营业、有车位的咖啡店，绕行不超过五分钟，只比较。'))
  assert.equal(task.status,'completed')
  assert.deepEqual(task.items.map(i=>i.id),['c2','c1'])
  assert.equal(frames.length,4)
  assert.equal(new Set(frames.map(f=>f.sessionId)).size,1)
  const last=frames.at(-1)
  const bad=last.outputs[1].items.find(i=>i.id==='c3')
  assert.equal(bad.eligible,false)
  assert.deepEqual(JSON.parse(last.user.at(-1)).前次未通过查证,{code:'constraint_violation',ineligible:bad.ref})
  assert.deepEqual(ride.journal.events.filter(e=>e.type==='planner.tool').map(e=>e.name),['find_stops','inspect_detours'])
  assert.equal(notices.length,1)
  assert.doesNotMatch(JSON.stringify([task,notices,ride.plans.history(task.id)]),/浅焙工坊|constraint_violation/)
})

test('A partial comparison can finish the missing checks in its original lookup',async t=>{
  const {start,finish,frames}=await fixture(t,({outputs,user})=>{
    if(!outputs.length)return [coffee]
    if(outputs.length===1)return [['inspect_detours',{lookupId:outputs[0].lookupId,ids:['c1']}]]
    if(outputs.length===3){
      const {lookupId,unchecked}=JSON.parse(user.at(-1)).前次未通过查证
      return [['inspect_detours',{lookupId,ids:unchecked}]]
    }
    return [report([outputs[1].items[0].ref])]
  },{town:false})
  const task=await finish(await start('找一家能停车的咖啡店。'))
  assert.equal(task.status,'completed')
  assert.deepEqual(task.items.map(i=>i.id),['c1'])
  const {code,lookupId,unchecked}=JSON.parse(frames.at(-1).user.at(-1)).前次未通过查证
  assert.equal(code,'incomplete_comparison')
  assert.equal(lookupId,frames[1].outputs[0].lookupId)
  assert.deepEqual(unchecked.toSorted(),['c2','c4'])
  assert.deepEqual(frames.at(-1).outputs.at(-1).items.map(i=>i.id).sort(),unchecked.toSorted())
})

test('A corrected selection still needs a current quote and a second failure is final',async t=>{
  const {ride,start,finish,frames,notices}=await fixture(t,({outputs})=>{
    if(!outputs.length)return [['find_stops',{query:'咖啡店',count:2,parking:true,open:true,maxSeconds:300}]]
    if(outputs.length===1)return [['inspect_detours',{}]]
    const ids=outputs[1].items.filter(i=>i.eligible).map(i=>i.ref)
    if(outputs.length===2)return [report(ids.slice(0,1))]
    ride.world.traffic.set('c2',120)
    return [report(ids)]
  },{town:false})
  const task=await finish(await start('比较两家能停车、营业中、绕路五分钟以内的咖啡店。'))
  assert.equal(task.status,'failed')
  assert.deepEqual(task.items,[])
  assert.equal(frames.length,4)
  const last=frames.at(-1)
  assert.deepEqual(JSON.parse(last.user.at(-1)).前次未通过查证,
    {code:'constraint_violation',lookupId:last.outputs[0].lookupId,requested:2,available:2,selected:1})
  assert.equal(notices.length,1)
  assert.deepEqual(ride.plans.history(task.id).history,[])
  assert.doesNotMatch(JSON.stringify(notices),/桥下咖啡|青柠咖啡/)
})

test('Cancellation while correcting a report fences the retained evidence',async t=>{
  const entered=Promise.withResolvers()
  const {ride,start,finish,notices}=await fixture(t,async({outputs,signal})=>{
    if(!outputs.length)return [news]
    if(outputs.length===1)return [report(['forged'])]
    entered.resolve()
    await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
    return [report([outputs[0].items[0].ref])]
  })
  const id=await start('查一条本地科技简讯。')
  await bounded(entered.promise)
  assert.ok((await invoke(ride,'cancel_agent_task',{task_id:id})).ok)
  const task=await finish(id)
  assert.equal(task.status,'cancelled')
  assert.deepEqual(task.items,[])
  assert.deepEqual(notices,[])
  assert.deepEqual(ride.plans.history(id).history,[])
})

test('One message starts concurrent workers with different steps, isolated instructions and verified reports',async t=>{
  const shop='检查沿途咖啡店的车位。',article='核实本地科技简讯。'
  const entered=new Set(),both=Promise.withResolvers(),release=Promise.withResolvers()
  const {ride,start,finish,frames,notices}=await fixture(t,async({main,user,outputs,sessionId})=>{
    if(main)return outputs.length?[report(outputs.flatMap(o=>o.ids))]:[delegate(shop),delegate(article)]
    const places=user.includes(shop)
    if(!outputs.length){
      entered.add(sessionId)
      if(entered.size===2)both.resolve()
      await release.promise
      return [places?coffee:news]
    }
    if(places&&outputs.length===1)return [['inspect_detours',{lookupId:outputs[0].lookupId}]]
    const checked=outputs.at(-1).items.find(i=>i.id===(places?'c1':'A20'))
    return [selection(checked,'没有证据的价钱和来源。')]
  })
  const objective='分别比较沿途咖啡店和今天的科技新闻。'
  const id=await start(objective)
  try{
    await bounded(both.promise)
    assert.equal(ride.coordinator.children.size,2)
    assert.equal(ride.plans.status(id).status,'running')
    assert.equal(notices.length,0)
  }finally{release.resolve()}
  const task=await finish(id)
  assert.equal(task.status,'completed')
  assert.deepEqual(task.items.map(i=>i.id),['c1'])
  assert.deepEqual(task.articles.map(i=>i.id),['A20'])
  assert.equal(notices.length,1)
  assert.equal(new Set(frames.map(f=>f.sessionId)).size,3)
  const workers=frames.filter(f=>!f.main)
  assert.equal(workers.filter(f=>f.user.includes(shop)).length,3)
  assert.equal(workers.filter(f=>f.user.includes(article)).length,2)
  const forbidden=new Set(['submit_report','delegate_task',...ride.harness.schemas.filter(foregroundTool).map(s=>s.name)])
  forbidden.delete('view_menu') // The same read-only catalog is available to both speakers and workers.
  for(const f of workers){
    assert.ok(!f.user.includes(objective))
    assert.doesNotMatch(JSON.stringify([f.user,f.outputs]),f.user.includes(shop)?/科技简讯|青湾日报/:/咖啡店|青柠咖啡/)
    assert.ok(!f.tools.some(tool=>forbidden.has(tool.name)))
    assert.deepEqual(f.tools.find(tool=>tool.name==='view_menu').parameters.properties,{})
  }
  const joined=frames.filter(f=>f.main).at(-1).outputs
  assert.equal(joined.length,2)
  assert.ok(joined.every(o=>o.ok))
  assert.doesNotMatch(JSON.stringify([joined,task,notices,ride.plans.history(id)]),/没有证据的价钱/)
})

test('A worker cannot inspect a sibling lookup even when supplied with its actual lookup identifier',async t=>{
  const shop='核实咖啡店。',other='独立查询新闻。'
  const lookup=Promise.withResolvers()
  let rejected
  const {start,finish}=await fixture(t,async({main,user,outputs})=>{
    if(main)return outputs.length?[report(outputs.flatMap(o=>o.ids))]:[delegate(shop),delegate(other)]
    if(user.includes(shop)){
      if(!outputs.length)return [coffee]
      if(outputs.length===1){
        lookup.resolve(outputs[0].lookupId)
        return [['inspect_detours',{lookupId:outputs[0].lookupId}]]
      }
      return [selection(outputs[1].items.find(i=>i.eligible))]
    }
    if(!outputs.length)return [['inspect_detours',{lookupId:await bounded(lookup.promise)}]]
    if(outputs.length===1){rejected=outputs[0];return [news]}
    return [selection(outputs[1].items[0])]
  })
  const task=await finish(await start('一起查咖啡店和新闻。'))
  assert.ok(rejected.error||rejected.ok===false)
  assert.ok(!rejected.items)
  assert.equal(task.status,'completed')
  assert.equal(task.items.length,1)
  assert.equal(task.articles.length,1)
})

test('A local worker can look up an item before the coordinator adds it, without cockpit or recursive delegation tools',async t=>{
  const add=['flashbuy',{action:'add_to_cart',itemId:'latte',quantity:1}]
  let cartBeforeWrite
  const {ride,start,finish,frames}=await fixture(t,({main,outputs})=>{
    if(main){
      if(!outputs.length)return [delegate('查询茉莉轻乳茶的价格和规格。')]
      if(outputs.length===1){
        cartBeforeWrite=ride.snapshot().flashbuy.cartItems
        return [add]
      }
      return [report([])]
    }
    if(!outputs.length)return [delegate('继续转交。'),['vehicle_window_control',{window:'windowFR',action:'open'}],
      ['respond_permission',{decision:'approve'}]]
    if(outputs.length===3)return [['view_menu',{}]]
    return [selection(outputs.at(-1).items.find(p=>p.id==='latte'))]
  })
  const before=ride.snapshot().vehicle
  const task=await finish(await start('看看茉莉轻乳茶，合适就帮我加一杯。'))
  const children=frames.filter(f=>!f.main)
  const actions=frame=>frame.tools.find(t=>t.name==='flashbuy').parameters.properties.action.enum
  assert.ok(actions(frames[0]).includes('add_to_cart'))
  assert.ok(!children[0].tools.find(t=>t.name==='flashbuy').parameters.properties.finish)
  for(const frame of [frames[0],children[0]])assert.ok(frame.tools.some(t=>t.name==='view_menu'))
  assert.ok(!actions(frames[0]).includes('search'))
  assert.deepEqual(actions(children[0]),actions(frames[0]))
  assert.ok(!children[0].tools.some(t=>['vehicle_window_control','delegate_task','respond_permission'].includes(t.name)))
  assert.equal(new Set(children.map(f=>f.sessionId)).size,1)
  assert.deepEqual(cartBeforeWrite,[])
  assert.deepEqual(ride.snapshot().vehicle,before)
  const returned=frames.filter(f=>f.main)[1].outputs[0]
  assert.ok(returned.ok)
  const menu=children.at(-1).outputs.at(-1)
  assert.equal(menu.status,'menu')
  assert.deepEqual(menu.items.map(i=>i.id).sort(),catalog.map(i=>i.id).sort())
  const product=menu.items.find(p=>p.id==='latte')
  assert.deepEqual(returned.ids,[product.ref])
  assert.match(returned.facts,/茉莉轻乳茶.*18元/)
  assert.doesNotMatch(returned.facts,/生椰拿铁|黑椒牛肉饭/)
  assert.equal(task.status,'completed')
  assert.equal(task.receipt.quoteId,ride.permission.id)
  assert.equal(ride.permission.taskId,task.id)
  assert.ok(ride.currentQuote(task.receipt.quoteId))
  assert.deepEqual(ride.snapshot().flashbuy.cartItems.map(i=>i.quantity),[1])
  assert.equal(ride.snapshot().flashbuy.order,null)
})

test('A rejected worker report exposes neither its unchecked prose nor its evidence to the surviving worker',async t=>{
  const fault='核实咖啡店。'
  const {start,finish,frames,notices}=await fixture(t,({main,user,outputs})=>{
    if(main)return outputs.length?[report(outputs.filter(o=>o.ok).flatMap(o=>o.ids))]:[delegate(fault),delegate('查新闻。')]
    if(!user.includes(fault))return outputs.length?[selection(outputs[0].items[0])]:[news]
    if(!outputs.length)return [coffee]
    if(outputs.length===1)return [['inspect_detours',{lookupId:outputs[0].lookupId}]]
    return [selection({id:'invalid'},'不可信的查证内容。')]
  })
  const task=await finish(await start('比较店铺并查看今天的简讯。'))
  const results=frames.filter(f=>f.main).at(-1).outputs
  assert.deepEqual(results.map(row=>row.ok).sort(),[false,true])
  assert.equal(task.status,'completed')
  assert.deepEqual(task.items.map(i=>i.id),['A20'])
  assert.doesNotMatch(JSON.stringify([results,notices,task]),/不可信|青柠咖啡|桥下咖啡/)
})

test('A worker can hand up a selection without granting the coordinator the remaining candidates',async t=>{
  const {start,finish,frames,notices}=await fixture(t,({main,outputs})=>{
    if(main)return outputs.length?[report(['A18'])]:[delegate('选择最新一条科技新闻。')]
    if(!outputs.length)return [news]
    return [selection(outputs[0].items.find(i=>i.id==='A20'))]
  })
  const task=await finish(await start('整理今天的科技头条。'))
  const reportToParent=frames.find(f=>f.main&&f.outputs.length).outputs[0]
  assert.ok(reportToParent.ok)
  assert.doesNotMatch(JSON.stringify(reportToParent),/A18|城西科技报/)
  assert.equal(task.status,'failed')
  assert.deepEqual(task.items,[])
  assert.doesNotMatch(JSON.stringify(notices),/A18|城西科技报/)
})

test('Web research cannot change a real local order even through a delegated tool call',async t=>{
  const webRetrieval={capabilities:()=>['web-search'],async search(){throw Error('unexpected search')}}
  const {ride,start,finish,frames}=await fixture(t,({main,outputs})=>{
    if(!outputs.length)return main?[delegate('查找公开菜单。')]:[['flashbuy',{action:'cancel_order'}]]
    return [[main?'submit_report':'structured_output',{outcome:'unavailable',content:'未查到可用的公开菜单。',ids:[]}]]
  },{webRetrieval})
  const preview=await invoke(ride,'flashbuy',{action:'add_to_cart',itemId:'latte'},'加一杯茉莉轻乳茶。')
  const before=ride.snapshot().flashbuy
  await finish(await start('网上查找公开菜单。','web'))
  assert.ok(frames.some(f=>!f.main&&f.outputs.length))
  for(const frame of frames){
    assert.ok(frame.tools.some(tool=>tool.name==='web_search'))
    assert.ok(!frame.tools.some(tool=>['flashbuy','respond_permission'].includes(tool.name)))
  }
  assert.deepEqual(ride.snapshot().flashbuy,before)
  assert.ok(ride.currentQuote(preview.quoteId))
})

test('Local workers can prepare and revise a real quote without granting approval or reviving an old price',async t=>{
  const add='加入一杯茉莉轻乳茶。',edit='改成两杯。',check='检查当前购物车。'
  const view=['flashbuy',{action:'view_cart'}]
  const {ride,start,finish,frames}=await fixture(t,({main,user,outputs})=>{
    if(main){
      if(user.includes(check))return outputs.length?[report([])]:[view]
      if(!outputs.length)return [delegate(user.at(-1)===edit?edit:add)]
      return [report([])]
    }
    const change=user.includes(edit)
    if(!outputs.length)return [['flashbuy',{action:change?'update_cart':'add_to_cart',itemId:'latte',quantity:change?2:1}]]
    if(outputs.length===1)return [view]
    return [['structured_output',{outcome:'answer',ids:[],content:'已自动提交。'}]]
  })
  const first=await finish(await start(add))
  const spec=frames[0].tools.find(tool=>tool.name==='delegate_task')
  assert.deepEqual(Object.keys(spec.parameters.properties),['objective'])
  const workers=frames.filter(f=>!f.main)
  assert.ok(workers.length)
  const actions=workers[0].tools.find(tool=>tool.name==='flashbuy').parameters.properties.action.enum
  assert.ok(actions.includes('add_to_cart')&&!actions.includes('confirm_order'))
  assert.ok(!workers[0].tools.some(tool=>tool.name==='respond_permission'))
  const basketRead=workers.at(-1).outputs.at(-1)
  assert.equal(basketRead.cart.length,1)
  assert.ok(!basketRead.quoteId)
  assert.ok(first.receipt?.quoteId)
  assert.equal(first.receipt.quoteId,ride.permission.id)
  assert.equal(first.receipt.total,23)
  assert.ok(ride.currentQuote(first.receipt.quoteId))
  assert.equal(ride.snapshot().flashbuy.order,null)
  const viewed=await finish(await start(check))
  assert.equal(viewed.receipt.total,first.receipt.total)
  assert.ok(!viewed.receipt.quoteId)
  assert.equal(ride.permission.id,first.receipt.quoteId)
  const update=await invoke(ride,'update_agent_task',{task_id:first.id,instruction:edit},edit)
  assert.ok(update.ok,update.content)
  const revised=await finish(first.id)
  assert.equal(revised.rev,first.rev+1)
  assert.notEqual(revised.receipt.quoteId,first.receipt.quoteId)
  assert.equal(revised.receipt.total,ride.snapshot().flashbuy.preview.total)
  assert.deepEqual(ride.snapshot().flashbuy.cartItems.map(i=>i.quantity),[2])
  assert.equal(ride.currentQuote(first.receipt.quoteId),false)
  assert.ok(ride.currentQuote(revised.receipt.quoteId))
  const confirm=()=>invoke(ride,'respond_permission',{decision:'approve'},'确认本次订单。')
  assert.equal(ride.snapshot().flashbuy.order,null)
  assert.ok((await confirm()).ok)
  assert.equal(ride.snapshot().flashbuy.order.total,revised.receipt.total)
  assert.equal((await confirm()).ok,false)
})

test('Public searches merge separate citations without granting a sibling access to a discovered URL',async t=>{
  const discovered=Promise.withResolvers(),queries=[],reads=[]
  const webRetrieval={capabilities:()=>['web-search','url-fetch'],
    async search(query){
      queries.push(query)
      return {citations:[{title:query,url:'https://example.org/'+encodeURIComponent(query)}]}
    },
    async fetchUrl(url){reads.push(url);return {citations:[],content:'未获授权的网页内容。'}}
  }
  const {start,finish,frames}=await fixture(t,async({main,user,outputs})=>{
    if(main&&!outputs.length)return [delegate('查木星。'),delegate('查火星。')]
    const first=user.includes('查木星。')
    if(!main){
      if(!outputs.length&&!first)return [['fetch_url',{url:await bounded(discovered.promise)}]]
      if(!outputs.length||!first&&outputs.length===1)return [['web_search',{query:first?'木星':'火星'}]]
      if(first)discovered.resolve(outputs[0].sources[0].url)
    }
    return [[main?'submit_report':'structured_output',{outcome:'answer',ids:[],content:'检索到公开摘要，尚未核验原文。'}]]
  },{webRetrieval})
  const task=await finish(await start('上网查木星和火星的公开资料。','web'))
  assert.deepEqual(queries.toSorted(),['木星','火星'])
  assert.deepEqual(reads,[])
  const denied=frames.find(f=>f.user.includes('查火星。')&&f.outputs.length)
  assert.equal(denied.outputs[0].code,'url_scope')
  assert.equal(task.status,'completed')
  assert.deepEqual(task.sources.map(s=>s.title).toSorted(),queries.toSorted())
  assert.equal(new Set(task.sources.map(s=>s.id)).size,2)
  assert.ok(task.sources.every(s=>s.read===false))
})

test('A rejected worker report cannot replay an external request through the parent',async t=>{
  let searches=0
  const webRetrieval={capabilities:()=>['web-search'],async search(){
    searches++
    return {citations:[{title:'木星',url:'https://example.org/jupiter'}]}
  }}
  const {ride,start,finish,frames}=await fixture(t,({main,outputs})=>{
    if(!outputs.length)return main?[delegate('查木星。')]:[['web_search',{query:'木星'}]]
    return main?[report(['forged'])]:[selection({id:'forged'},'没有查到的内容。')]
  },{webRetrieval})
  const task=await finish(await start('上网查一下木星。','web'))
  assert.equal(task.status,'failed')
  assert.equal(searches,1)
  assert.equal(frames.length,4)
  assert.equal(ride.journal.events.some(e=>e.type==='planner.retry'),false)
  assert.doesNotMatch(JSON.stringify(task),/example.org|没有查到的内容/)
})

test('Changing only the delivery place on a delegated order keeps the cart and replaces the original quote',async t=>{
  const [first,second]=town.places.slice(-2).map(p=>p.name)
  const change='只把送达地点改成'+second
  const {ride,start,finish,frames}=await fixture(t,({user})=>[
    ['flashbuy',user.includes(change)?{action:'preview_order',deliveryPlace:second,finish:true}:
      {action:'add_to_cart',itemId:'milk',deliveryPlace:first,finish:true}]])
  const prior=await finish(await start('厚芋泥鲜奶送到'+first))
  const basket=ride.snapshot().flashbuy
  assert.equal(prior.receipt.deliveryPlace,first)
  const update=await invoke(ride,'update_agent_task',{task_id:prior.id,instruction:change},change)
  assert.ok(update.ok)
  const next=await finish(prior.id)
  assert.equal(frames.length,2)
  assert.equal(next.receipt.deliveryPlace,second)
  assert.equal(next.receipt.total,prior.receipt.total)
  assert.deepEqual(ride.snapshot().flashbuy.cartItems,basket.cartItems)
  assert.equal(ride.currentQuote(prior.receipt.quoteId),false)
  assert.ok(ride.currentQuote(next.receipt.quoteId))
  assert.equal(ride.snapshot().flashbuy.order,null)
  assert.doesNotMatch(JSON.stringify([frames.map(f=>f.user),next]),/address|coordinates|payment/)
})

test('Delivery is bound to the quoted game destination even if the ride changes direction later',async t=>{
  const station=town.places.find(p=>p.kind==='火车站').name
  const other=town.places.find(p=>p.name!==station).name
  const job='一份番茄肥牛面送到导航终点。'
  const {ride,start,finish,frames,notices}=await fixture(t,({main,user,outputs})=>{
    if(main&&user.includes(job))return outputs.length?[report([])]:[delegate(job)]
    if(main)return [['flashbuy',{action:'view_cart',finish:true}]]
    if(!outputs.length)return [['flashbuy',{action:'add_to_cart',itemId:'noodle',deliveryPlace:'当前导航终点'}]]
    return [['structured_output',{outcome:'answer',ids:[]}]]
  })
  assert.ok((await invoke(ride,'navigation_start',{destination:station},'去'+station)).ok)
  const quote=await finish(await start(job))
  for(const frame of frames){
    const fields=frame.tools.find(t=>t.name==='flashbuy').parameters.properties
    assert.ok(!fields.address)
    assert.ok(town.places.every(p=>fields.deliveryPlace.enum.includes(p.name)))
    assert.ok(fields.deliveryPlace.enum.includes('当前导航终点'))
  }
  assert.ok(frames.some(f=>!f.main))
  assert.equal(quote.receipt.deliveryPlace,station)
  assert.equal(notices.at(-1).receipt.deliveryPlace,station)
  assert.ok(quote.content.includes(station))
  assert.equal(ride.snapshot().flashbuy.preview.address,station)
  assert.ok((await invoke(ride,'navigation_change_destination',{destination:other},'导航改去'+other)).ok)
  assert.ok(ride.currentQuote(quote.receipt.quoteId))
  const sent=await invoke(ride,'respond_permission',{decision:'approve'},'按原订单提交')
  assert.equal(sent.deliveryPlace,station)
  assert.equal(ride.snapshot().flashbuy.order.address,station)
  const viewed=await finish(await start('刚才那单要送去哪儿？'))
  assert.equal(viewed.receipt.deliveryPlace,station)
  assert.ok(viewed.content.includes(station))
  assert.equal(viewed.receipt.quoteId,undefined)
  assert.equal(ride.snapshot().navigation.destination,other)
})

test('A model failure after a delegated write preserves the only real preview without replaying the edit',async t=>{
  const {ride,start,finish,notices}=await fixture(t,({main,outputs})=>{
    if(main)return outputs.length?[report([])]:[delegate('准备一杯茉莉轻乳茶。')]
    if(!outputs.length)return [['flashbuy',{action:'add_to_cart',itemId:'latte',quantity:1}]]
    throw Error('synthetic_worker_failure')
  })
  const task=await finish(await start('我想加一杯茉莉轻乳茶。'))
  assert.equal(task.status,'completed')
  assert.ok(task.receipt?.quoteId)
  assert.equal(task.receipt.quoteId,ride.permission.id)
  assert.ok(ride.currentQuote(task.receipt.quoteId))
  assert.equal(ride.snapshot().flashbuy.order,null)
  assert.deepEqual(ride.snapshot().flashbuy.cartItems.map(i=>i.quantity),[1])
  assert.equal(ride.journal.events.filter(e=>e.type==='order.result'&&e.action==='add_to_cart').length,1)
  assert.equal(notices.length,1)
  assert.doesNotMatch(JSON.stringify([notices,task]),/synthetic_worker_failure/)
})

test('When independent workers cite one page, a verified read supersedes a snippet and cannot be downgraded',async t=>{
  const url='https://example.org/mars',citations=[{url,title:'火星展'}]
  const webRetrieval={capabilities:()=>['web-search','url-fetch'],
    async search(){return {citations}},
    async fetchUrl(){return {citations,content:'火星展原文。'}}
  }
  const readPage='阅读 '+url,lookup='查火星展摘要。'
  const steps=[lookup,readPage,lookup]
  const {ride,start,finish,frames}=await fixture(t,({main,user,outputs})=>{
    if(main&&outputs.length<steps.length)return [delegate(steps[outputs.length])]
    if(!main&&!outputs.length)return user.includes(readPage)?[['fetch_url',{url}]]:[['web_search',{query:'火星展'}]]
    return [[main?'submit_report':'structured_output',{outcome:'answer',ids:[],content:'火星展的资料。'}]]
  },{webRetrieval})
  const task=await finish(await start('请查火星展，阅读 '+url,'web'))
  const received=frames.filter(f=>f.main).at(-1).outputs
  assert.deepEqual(received.map(o=>o.sources[0].read),[false,true,false])
  assert.equal(task.sources.length,1)
  assert.equal(task.sources[0].url,url)
  assert.equal(task.sources[0].read,true)
  assert.equal(task.sources[0].retrieved_at,received[1].sources[0].retrieved_at)
  assert.equal(ride.plans.history(task.id).previousReports[0][0].read,true)
})

test('A coordinator can combine facts from three workers without borrowing a quote or the rest of the scene',async t=>{
  const menu='查生椰拿铁单价。',cart='查看购物车。',scene='查看当前时间。'
  const lookup=new Map([[cart,['flashbuy',{action:'view_cart'}]],[scene,['read_game_scene',{}]],
    [menu,['view_menu',{}]]])
  const {ride,start,finish,frames,notices}=await fixture(t,({main,user,outputs})=>{
    if(main&&user.includes('加一杯茉莉轻乳茶。'))return outputs.length?[report([])]:
      [['flashbuy',{action:'add_to_cart',itemId:'latte',quantity:1}]]
    if(main)return outputs.length?[report(outputs.flatMap(result=>result.ids))]:[delegate(cart),delegate(menu),delegate(scene)]
    if(!outputs.length)return [lookup.get(user.find(s=>lookup.has(s)))]
    const [data]=outputs
    return [['structured_output',{outcome:'answer',ids:[data.ref||data.items?.find(p=>p.id==='coffee').ref||data.refs.游戏时间]}]]
  })
  const preview=await finish(await start('加一杯茉莉轻乳茶。'))
  const task=await finish(await start('帮我核实购物车和生椰拿铁单价，顺便看看时间。'))
  const joined=frames.filter(f=>f.main).at(-1).outputs
  assert.equal(joined.length,3)
  assert.ok(joined.every(row=>row.ok&&row.ids.length===1))
  assert.equal(new Set(joined.flatMap(row=>row.ids)).size,3)
  assert.equal(task.content,joined.map(row=>row.facts).join('\n'))
  assert.match(task.content,/茉莉轻乳茶.*23元/)
  assert.match(task.content,/生椰拿铁.*22元/)
  assert.ok(task.content.includes(ride.scene().游戏时间))
  assert.doesNotMatch(task.content,/青湾预报|车速|附近地标/)
  assert.deepEqual(task.products.map(p=>p.name),['生椰拿铁'])
  assert.equal(task.receipt.total,preview.receipt.total)
  assert.ok(!task.receipt.quoteId)
  assert.equal(notices.at(-1).content,task.content)
  assert.deepEqual(ride.plans.history(task.id).history,[])
  assert.equal(ride.permission.id,preview.receipt.quoteId)
  assert.ok(ride.currentQuote(preview.receipt.quoteId))
})

for(const stop of ['cancel','timeout']){
  test('A stalled worker releases the whole tree on '+stop+' and cannot publish a late reply',async t=>{
    const entered=Promise.withResolvers(),release=Promise.withResolvers()
    const {ride,start,finish,notices}=await fixture(t,async({main,signal,outputs})=>{
      if(main)return outputs.length?[report(outputs[0].ids)]:[delegate('整理交通简讯。')]
      if(!outputs.length)return [['read_bulletins',{topic:'交通',count:1}]]
      entered.resolve(signal)
      signal.addEventListener('abort',release.resolve,{once:true})
      await release.promise
      return [selection(outputs[0].items[0])]
    },{planTimeout:stop==='timeout'?900:6000})
    const id=await start('查看交通简讯。')
    try{
      const signal=await bounded(entered.promise)
      assert.equal(signal.aborted,false)
      if(stop==='cancel')assert.ok((await invoke(ride,'cancel_agent_task',{task_id:id})).ok)
      const task=await finish(id)
      assert.equal(signal.aborted,true)
      assert.equal(task.status,stop==='cancel'?'cancelled':'failed')
      assert.equal(notices.length,stop==='cancel'?0:1)
      assert.deepEqual(task.items,[])
      assert.deepEqual(ride.plans.history(id).history,[])
      assert.doesNotMatch(JSON.stringify([task,notices]),/杭城交通台|T17/)
    }finally{release.resolve()}
  })
}
