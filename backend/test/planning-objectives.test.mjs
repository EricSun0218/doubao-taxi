import test from 'node:test'
import assert from 'node:assert/strict'
import {open,invoke} from './support.mjs'
import {research} from '../src/planning-evidence.mjs'
import {bindInput} from '../src/voice-context.mjs'

// Replace only the final LLM transport, after prompt construction, task
// admission, SDK agent startup and registration of the actual tools.
function offline(script){
  let index=0
  const frames=[]
  return {frames,options:{webRetrieval:null,configure:ctx=>ctx.on('llm/stream',async function*(request){
    frames.push(request)
    const sequence=index++,next=script[sequence]
    if(!next)throw Error('unexpected_model_call')
    const [name,args]=typeof next==='function'?await next(request):next
    const block={type:'tool-call',id:'call_'+sequence,name,arguments:JSON.stringify(args)}
    yield {type:'block-start',index:0,blockType:block.type}
    yield {type:'tool-call-delta',index:0,id:block.id,name,argumentsDelta:block.arguments}
    yield {type:'block-end',index:0,block}
    yield {type:'finish',reason:{kind:'tool-calls'}}
  })}}
}

const send=(ride,objective,text=objective,access='local')=>invoke(ride,'spawn_thinking',{objective,access},text)
const amendments=(r,id,instruction,access='local')=>invoke(r,'update_agent_task',{task_id:id,instruction,access},instruction)
const result=async(r,submission)=>{
  const {taskId,ok,content}=await submission
  assert.ok(ok,content)
  await r.plans.manager.wait(taskId)
  return r.plans.status(taskId)
}
const answer=(content,ids=[],outcome='answer')=>['submit_report',{content,ids,outcome}]
const unavailable=message=>answer(message,[],'unavailable')
const user=frame=>frame.messages.filter(m=>m.role==='user').flatMap(m=>m.content.map(b=>b.text))
const output=frame=>JSON.parse(frame.messages.at(-1).content[0].text)
const speech=context=>(id,input,text,shareChat=true)=>{
  const owner={turn:bindInput({id},input),receipts:[],shareChat}
  context.listen(owner)
  context.complete({owner,textChecked:true,text,audible:true})
}

test('Backend receives the original objective and authorized exchanges without requiring a verbatim quote',async t=>{
  const objective='比较两种适合做伴手礼的面包，用在小聚上。'
  const changes=['别选含坚果的。','尽量是咸口，过敏限制照旧。']
  const model=offline([unavailable('没有当地烘焙资料。'),unavailable('无法核对配料。'),unavailable('没有可靠的配料表。')])
  const r=await open(t,model.options)
  const speak=speech(r.conversation)
  speak('a','我给陶杯上了釉。','釉色选的什么？')
  speak('b','最近喜欢听吉他。','听起来很轻松。')
  speak('c','我在做手工。','可以带去送人。',false)
  r.conversation.work.append('draft','秘密草稿','另一个人的简历')
  const first=await result(r,send(r,objective,'还有那几家，挑两种适合小聚的，记得我上次说的陶杯。'))
  assert.equal(first.status,'completed')
  assert.equal(first.content,'没有当地烘焙资料。')
  assert.ok(user(model.frames[0]).includes(objective))
  assert.match(JSON.stringify(user(model.frames[0])),/陶杯.*釉色.*吉他.*轻松/)
  assert.doesNotMatch(JSON.stringify(model.frames[0].messages),/手工|简历|秘密草稿|还有那几家/)
  r.conversation.sharing=()=>false
  for(const change of changes)await result(r,amendments(r,first.id,change))
  assert.equal(model.frames.length,3)
  const sent=user(model.frames.at(-1))
  assert.ok(sent.includes(JSON.stringify({原始目标:objective,此前补充:changes.slice(0,-1)})))
  assert.equal(sent.at(-1),changes.at(-1))
  assert.doesNotMatch(JSON.stringify(sent),/釉色|吉他|手工|简历|秘密草稿/)
  assert.equal(r.plans.status(first.id).rev,3)
  assert.equal((await send(r,'用手机号 13800000000 查订单')).code,'privacy')
  assert.equal((await amendments(r,first.id,'身份证号码是 110000000000000000')).code,'privacy')
  assert.equal(model.frames.length,3)
})

test('Negation and unrelated durations survive model transport, checked IDs follow the requested order and route changes revoke them',async t=>{
  const goals=['找两家咖啡店，不要药店','找一家咖啡店，我想坐20分钟，最多绕路5分钟',
    '最多绕路5分钟，我想坐20分钟，找一家咖啡店','必须有独立包间的咖啡店']
  const script=[
    ['find_stops',{query:'咖啡店',count:2}],['inspect_detours',{}],
    answer('按你的偏好，先看桥下咖啡，再看青柠咖啡。',['c2','c1']),
    ...[1,2].flatMap(()=>[
      ['find_stops',{query:'咖啡店',count:1,maxSeconds:300}],['inspect_detours',{}],
      answer('青柠咖啡的绕行在五分钟内。',['c1'])
    ]),
    ['find_stops',{query:'咖啡店',count:0,requiredFeatures:['独立包间']}],['inspect_detours',{}],
    unavailable('店铺资料里查不到独立包间。'),
    unavailable('没有这班飞机的时刻资料。')
  ]
  const model=offline(script)
  const r=await open(t,model.options)
  const tasks=[]
  for(const goal of goals)tasks.push(await result(r,send(r,goal)))
  assert.equal(model.frames.length,12)
  for(const [index,goal] of goals.entries())assert.ok(user(model.frames[index*3]).includes(goal))
  assert.ok(output(model.frames[1]).items.every(item=>item.kind==='咖啡店'))
  assert.ok(output(model.frames[1]).route.所在区域)
  assert.deepEqual(tasks[0].items.map(i=>i.id),['c2','c1'])
  for(const task of tasks.slice(1,3)){
    assert.equal(task.items.length,1)
    assert.equal(r.plans.goals.get(task.id).goal.maxSeconds,300)
  }
  assert.ok(output(model.frames[11]).items.every(i=>!i.eligible))
  assert.equal(tasks[3].content,'店铺资料里查不到独立包间。')
  assert.deepEqual(tasks[3].items,[])
  assert.ok((await invoke(r,'navigation_start',{destination:'青湾站'})).ok)
  for(const {id} of tasks){
    assert.equal(r.plans.status(id).status,'expired')
    assert.equal(r.plans.select(id,1,1),null)
    assert.deepEqual(r.plans.status(id).items,[])
  }
  assert.ok(!JSON.stringify(r.cockpit().本趟工作)?.includes(tasks[0].id))
  const flight=await result(r,send(r,'查一下从青湾出发的航班。'))
  assert.equal(flight.content,'没有这班飞机的时刻资料。')
  assert.doesNotMatch(JSON.stringify(user(model.frames.at(-1))),/桥下咖啡|青柠咖啡/)
  assert.equal(model.frames.length,script.length)
})

test('One turn can start independent work of the same or different kinds without implicitly cancelling the newest',async t=>{
  const barrier=Promise.withResolvers()
  const objectives=['找两家咖啡店，不要药店','查本地新闻','再给我一家有手冲的咖啡店','比较面包店的开门时间']
  const received=[]
  const r=await open(t,{planRun:async({objective})=>{
    received.push(objective)
    await barrier.promise
    return {outcome:'unavailable',content:'缺少资料。',ids:[]}
  }})
  t.after(()=>barrier.resolve())
  const jobs=await r.command(objectives.join('，'),objectives.map(objective=>['spawn_thinking',{objective}]))
  const ids=jobs.map(t=>t.taskId)
  try{
    assert.equal(new Set(ids).size,objectives.length)
    assert.deepEqual(r.cockpit().本趟工作.map(t=>t.编号),ids)
    assert.doesNotMatch(JSON.stringify(r.cockpit().本趟工作),/咖啡店|新闻|面包店/)
    const cancel=await invoke(r,'cancel_agent_task',{},'取消查询。')
    assert.equal(cancel.ok,false)
    assert.ok(ids.every(id=>!r.plans.goals.get(id).cancelled))
    assert.ok((await invoke(r,'cancel_agent_task',{task_id:ids[1]},'取消新闻查询。')).ok)
    assert.equal(r.plans.status(ids[1]).status,'cancelled')
    assert.ok(ids.filter(id=>id!==ids[1]).every(id=>!r.plans.goals.get(id).cancelled))
  }finally{barrier.resolve()}
  await Promise.all(ids.map(id=>r.plans.manager.wait(id)))
  assert.deepEqual(received.sort(),objectives.sort())
})

test('External groups are mutually exclusive and a repeated read uses the current service state',async()=>{
  let written=0,read=0
  const extra=[{kind:'模拟订单',tools:[{name:'cart'}],isWrite:()=>true,dispatch:async()=>{written++;return {ok:true,content:'已加购'}}},
    {kind:'公开资料',readonly:true,tools:[{name:'lookup'}],dispatch:async()=>{read++;return {ok:true,content:'无来源',sources:[]}}}]
  const create=()=>research({extra,report:()=>{},execution:{signal:new AbortController().signal,isCurrent:()=>true}})
  const cart=create(),web=create()
  await cart.dispatch('cart',{id:'a',number:1})
  assert.equal((await cart.dispatch('lookup',{})).code,'separate_task')
  assert.equal(read,0)
  const receipt=cart.verify({outcome:'answer',content:'已加入购物车。',ids:[]})
  assert.deepEqual(receipt.items,[])
  assert.equal(receipt.route,false)
  assert.equal(receipt.goal.kind,'模拟订单')
  await web.dispatch('lookup',{})
  await web.dispatch('lookup',{})
  assert.equal(read,2)
  assert.equal((await web.dispatch('cart',{number:1})).code,'separate_task')
  assert.equal(written,1)
  assert.throws(()=>web.verify({outcome:'answer',content:'声称有来源。',ids:[]}),/unverified_evidence/)
})

test('Workers cannot recover cart access removed from a public research task or a local follow-up using its sources',async()=>{
  const signal=new AbortController().signal
  let writes=0
  const extra=[{kind:'订单',tools:[{name:'flashbuy'}],isWrite:()=>true,dispatch:async()=>{writes++;return {ok:true}}}]
  for(const scope of [{access:'web'},{access:'local',previousReports:[[{id:'ref_1',url:'https://example.org/mars'}]]}]){
    const parent=research({extra,report:()=>{},execution:{...scope,signal,isCurrent:()=>true}})
    for(const agent of [parent,parent.branch(signal)]){
      assert.ok(!agent.tools.some(t=>t.name==='flashbuy'))
      await assert.rejects(agent.dispatch('flashbuy',{action:'add_to_cart',itemId:'latte'}),/readonly_scope/)
    }
  }
  assert.equal(writes,0)
})

test('The SDK passes only authorized search terms to retrieval and carries verified sources back to the same task',async t=>{
  const url='https://example.org/astronomy'
  const model=offline([
    ['web_search',{query:'木星'}],['fetch_url',{url}],
    answer('观测馆在原文中介绍了木星观测。'),
    ['fetch_url',{url}],answer('原文是观测馆的资料。')
  ])
  const calls=[],citations=[{url,title:'观测馆'}]
  const webRetrieval={capabilities:()=>['web-search','url-fetch'],
    async search(query){calls.push(query);return {citations,notice:'检索到一篇资料。'}},
    async fetchUrl(url){calls.push(url);return {citations,content:'木星观测。',notice:'资料正文。'}}
  }
  const r=await open(t,{...model.options,webRetrieval})
  const notices=[]
  r.on('notice',notice=>notices.push(notice))
  const first=await result(r,send(r,'上网查查木星，核实原文。',undefined,'web'))
  assert.equal(first.status,'completed')
  assert.equal(first.kind,'网络检索')
  assert.equal(first.sources[0].url,url)
  assert.equal(first.sources[0].read,true)
  assert.deepEqual(notices[0].sources,first.sources)
  assert.equal(output(model.frames[1]).sources[0].read,false)
  assert.equal(output(model.frames[2]).sources[0].read,true)
  const request='帮我读一下 '+url
  const second=await result(r,send(r,request,undefined,'web'))
  assert.equal(second.status,'completed')
  assert.deepEqual(calls,['木星',url,url])
  assert.equal((await send(r,request,'读一下刚才的新闻。')).code,'privacy')
  assert.equal((await send(r,request+'?token=NOT_A_SECRET')).code,'privacy')
  assert.doesNotMatch(JSON.stringify(user(model.frames[3])),/木星/)
  assert.equal(model.frames.length,5)
})

test('A correction can refer to the last verified answer, but a later identical instruction is a new turn',async t=>{
  const model=offline([['find_stops',{query:'咖啡店',count:2}],['inspect_detours',{}],
    answer('第一家是桥下咖啡，第二家是青柠咖啡。',['c2','c1']),
    unavailable('没有实时等位记录。'),unavailable('仍未取得等位记录。')])
  const r=await open(t,model.options)
  const task=await result(r,send(r,'哪两家咖啡店比较方便？'))
  const change='第二家现在有等位吗？'
  await result(r,amendments(r,task.id,change))
  const history=JSON.parse(user(model.frames[3]).find(s=>s.startsWith('{"已完成的工作"'))).已完成的工作
  assert.equal(history.at(-1).content,task.content)
  assert.ok(task.content.indexOf('桥下咖啡')<task.content.indexOf('青柠咖啡'))
  assert.equal(r.plans.select(task.id,2,1),null)
  assert.equal((await result(r,amendments(r,task.id,change))).rev,3)
  assert.equal(user(model.frames[4]).at(-1),change)
  assert.deepEqual(JSON.parse(user(model.frames[4]).at(-2)).此前补充,[change])
  assert.equal(model.frames.length,5)
})

test('Call IDs identify task retries while distinct calls with identical goals, including after cancellation, run independently',async t=>{
  const objective='查一下机场的夜航时间。'
  const model=offline(Array.from({length:5},()=>unavailable('暂时没有夜航信息。')))
  const r=await open(t,model.options)
  const turn=r.startTurn(objective)
  const call=async(call_id,name='spawn_thinking',args={objective})=>
    (await r.batch([{call_id,name,arguments:args}],turn))[0].value
  const [a,repeat]=await Promise.all([call('a'),call('a')])
  assert.deepEqual(a,repeat)
  const first=await result(r,a)
  const second=await result(r,call('b'))
  assert.notEqual(first.id,second.id)
  assert.ok((await call('cancel','cancel_agent_task',{task_id:first.id})).ok)
  assert.deepEqual(await call('a'),a)
  assert.equal(r.plans.status(first.id).status,'cancelled')
  const next=await result(r,call('c'))
  assert.equal(new Set([first.id,second.id,next.id]).size,3)
  const update=id=>call(id,'update_agent_task',{task_id:next.id,instruction:'再核实一下。'})
  const revision=await result(r,update('revision'))
  assert.equal(revision.rev,2)
  assert.equal((await result(r,update('revision'))).rev,2)
  assert.equal((await result(r,update('different-revision'))).rev,3)
  assert.equal(r.plans.status(second.id).status,'completed')
  assert.equal(r.plans.status(first.id).status,'cancelled')
  assert.equal(model.frames.length,5)
})

test('Only the selected bulletin can reach status, notifications and revision history',async t=>{
  const model=offline([
    ['read_bulletins',{topic:'科技',count:1}],
    answer('海洋科普频道，昨天开始建设高铁。',['A20'])
  ])
  const r=await open(t,model.options)
  const notices=[]
  r.on('notice',n=>notices.push(n))
  const task=await result(r,send(r,'找一条科技新闻。'))
  const items=output(model.frames[1]).items
  const {ref,...article}=items.find(i=>i.id==='A20')
  assert.deepEqual(task.items,[article])
  assert.deepEqual(notices[0].items,task.items)
  for(const text of [task.content,notices[0].content,r.plans.history(task.id).history.at(-1).content]){
    for(const value of [article.source,article.at,article.fact])assert.ok(text.includes(value))
    for(const other of items.filter(i=>i.id!==article.id))assert.ok(!text.includes(other.fact))
    assert.doesNotMatch(text,/海洋科普频道|高铁/)
  }
})

test('A single menu read supports comparing drinks or asking a question without acquiring a quote',async t=>{
  const menu=['view_menu',{}]
  const refs=(frame,...ids)=>ids.map(id=>output(frame).items.find(i=>i.id===id).ref)
  const model=offline([
    menu,frame=>answer('已付款一元，另加一杯草莓冰沙。',refs(frame,'coffee','latte')),
    menu,frame=>answer('希望选择什么温度？',refs(frame,'latte'),'clarify')
  ])
  const r=await open(t,model.options)
  const notices=[]
  r.on('notice',n=>notices.push(n))
  const task=await result(r,send(r,'比较茉莉轻乳茶和生椰拿铁的单价，贵的放前面。'))
  assert.equal(task.status,'completed')
  assert.equal(task.kind,'菜单')
  assert.equal(model.frames.length,2)
  assert.equal(output(model.frames[1]).status,'menu')
  assert.deepEqual(task.products.map(i=>[i.name,i.price]),[['生椰拿铁',22],['茉莉轻乳茶',18]])
  assert.deepEqual(notices[0].products,task.products)
  assert.deepEqual(task.items,[])
  assert.equal(task.receipt,undefined)
  assert.doesNotMatch(task.content,/已付款|草莓冰沙|黑椒牛肉饭|厚芋泥鲜奶/)
  assert.match(task.content,/生椰拿铁.*22元[\s\S]*茉莉轻乳茶.*18元/)
  const clarify=await result(r,send(r,'我想先选茉莉轻乳茶的温度。'))
  assert.match(clarify.content,/希望选择什么温度？/)
  assert.deepEqual(clarify.products.map(i=>i.id),['latte'])
  assert.equal(clarify.receipt,undefined)
  assert.deepEqual(r.plans.candidates(),[])
  assert.deepEqual(r.snapshot().flashbuy.cartItems,[])
  assert.equal(r.permission,null)
})

test('A follow-up can supply the missing preferences and order a drink and meal from one menu',async t=>{
  const add=(name,options)=>frame=>{
    const menu=frame.messages.find(m=>m.role==='tool')
    const item=JSON.parse(menu.content[0].text).items.find(p=>p.name===name)
    return ['flashbuy',{action:'add_to_cart',itemId:item.id,options}]
  }
  const model=offline([
    answer('想吃点什么，有没有饮品或口味要求？',[],'clarify'),
    ['view_menu',{}],
    add('生椰拿铁',{temperature:'热',sugar:'无糖'}),
    add('黑椒牛肉饭',{flavor:'少盐'}),
    answer('已提交。')
  ])
  const r=await open(t,model.options)
  const initial=r.snapshot().flashbuy
  const request=await result(r,send(r,'帮我点点东西。'))
  assert.equal(request.status,'completed')
  assert.match(request.content,/口味/)
  assert.deepEqual(r.snapshot().flashbuy,initial)
  assert.ok(!r.journal.events.some(e=>e.type==='order.result'))
  const details='一杯热的无糖生椰拿铁，加一份黑椒牛肉饭，少放盐，先放购物车。'
  const task=await result(r,amendments(r,request.id,details))
  assert.equal(user(model.frames[1]).at(-1),details)
  assert.deepEqual(r.journal.events.filter(e=>e.type==='order.result').map(e=>e.action),
    ['view_menu','add_to_cart','add_to_cart'])
  const {cartItems,preview,order}=r.snapshot().flashbuy
  assert.deepEqual(cartItems.map(row=>[row.id,row.quantity,row.selectedOptions]),[
    ['coffee',1,{temperature:'热',sugar:'无糖'}],['rice',1,{flavor:'少盐'}]])
  assert.equal(task.receipt.total,22+32+preview.deliveryFee)
  assert.ok(r.currentQuote(task.receipt.quoteId))
  assert.equal(order,null)
  assert.doesNotMatch(task.content,/已提交/)
})

test('A menu read cannot turn an interrupted model or an invalid ID into a successful transaction',async t=>{
  const r=await open(t,{planRun:async({tools,objective})=>{
    await tools.dispatch('view_menu',{})
    if(objective==='比较价格')throw Error('model_interrupted')
    return {outcome:'answer',ids:['missing']}
  }})
  for(const objective of ['比较价格','看看菜单']){
    const task=await result(r,send(r,objective))
    assert.equal(task.status,'failed')
    assert.equal(task.receipt,undefined)
    assert.equal(task.products,undefined)
  }
  assert.equal(r.permission,null)
})

test('Two SDK assignments in one turn can be inside distinct lookups when just one is cancelled',async t=>{
  const goals=['咖啡店选一家。','科技简讯选一条。']
  const ready=goals.map(()=>Promise.withResolvers()),release=Promise.withResolvers()
  const lookup=async request=>{
    const i=goals.findIndex(goal=>user(request).includes(goal))
    if(request.messages.at(-1).role==='user')return i===0?['find_stops',{query:'咖啡店',count:1}]:
      ['read_bulletins',{topic:'科技',count:1}]
    ready[i].resolve(output(request))
    await release.promise
    return i===0?['inspect_detours',{}]:['submit_report',{outcome:'answer',ids:['A20']}]
  }
  const model=offline(Array(4).fill(lookup))
  const r=await open(t,{...model.options,planTimeout:3000})
  const notices=[]
  r.on('notice',n=>notices.push(n))
  const jobs=await r.command(goals.join(''),goals.map(objective=>['spawn_thinking',{objective}]))
  const [a,b]=jobs.map(j=>j.taskId)
  try{
    const [shops,news]=await Promise.race([Promise.all(ready.map(p=>p.promise)),
      r.plans.manager.wait(a).then(()=>assert.fail('First task finished before both lookups'))])
    assert.ok(shops.items.some(i=>i.id==='c1'))
    assert.ok(news.items.some(i=>i.id==='A20'))
    assert.deepEqual(jobs.map(j=>r.plans.status(j.taskId).status),['running','running'])
    assert.ok((await invoke(r,'cancel_agent_task',{task_id:a},'先不用选咖啡店。')).ok)
    assert.equal(r.plans.status(b).status,'running')
  }finally{release.resolve()}
  await Promise.all(jobs.map(j=>r.plans.manager.wait(j.taskId)))
  assert.equal(r.plans.status(a).status,'cancelled')
  assert.deepEqual(r.plans.status(b).items.map(i=>i.id),['A20'])
  assert.deepEqual(notices.map(n=>n.id),[b])
  assert.deepEqual(r.plans.history(a).history,[])
  assert.equal(r.plans.history(b).history[0].content,goals[1])
  assert.doesNotMatch(JSON.stringify(r.plans.history(b)),/咖啡/)
  for(const frame of model.frames)assert.equal(goals.filter(goal=>user(frame).includes(goal)).length,1)
})

test('Independent searches within one assignment retain each stop’s conditions and different kinds of evidence',async t=>{
  const r=await open(t,{planRun:async({tools})=>{
    const [coffee,pharmacy,news,menu]=await Promise.all([
      tools.dispatch('find_stops',{query:'咖啡店',count:1,maxSeconds:240}),
      tools.dispatch('find_stops',{query:'药店',count:1,maxSeconds:300}),
      tools.dispatch('read_bulletins',{topic:'科技',count:1}),
      tools.dispatch('view_menu',{})
    ])
    const checked=await Promise.all([pharmacy,coffee].map(({lookupId})=>tools.dispatch('inspect_detours',{lookupId})))
    const ref=(row,id)=>row.items.find(i=>i.id===id).ref
    return {outcome:'answer',ids:[ref(checked[0],'p2'),ref(checked[1],'c1'),ref(news,'A20'),ref(menu,'latte')]}
  }})
  const task=await result(r,send(r,'选药店和咖啡店，分别绕行五分钟、四分钟内，顺便查一条科技新闻和茉莉轻乳茶单价。'))
  assert.deepEqual(task.items.map(i=>i.id),['p2','c1'])
  assert.deepEqual(task.articles.map(i=>i.id),['A20'])
  assert.deepEqual(task.products.map(i=>i.id),['latte'])
  assert.equal(task.receipt,undefined)
  r.world.traffic.set('c1',241-task.items[1].seconds)
  r.world.traffic.set('p2',300-task.items[0].seconds)
  assert.equal(r.plans.select(task.id,1,task.rev).allowed,true)
  assert.equal(r.plans.select(task.id,2,task.rev).allowed,false)
  assert.equal(r.plans.select(task.id,3,task.rev),null)
  await invoke(r,'navigation_start',{destination:'青湾站'})
  const stale=r.plans.status(task.id)
  assert.equal(stale.status,'expired')
  assert.deepEqual(stale.items,[])
  assert.ok(!stale.articles&&!stale.products)
})

test('Two topic lookups still produce news with the selected order and can never be navigated to',async t=>{
  const model=offline([['read_bulletins',{topic:'科技',count:1}],['read_bulletins',{topic:'交通',count:1}],
    ['submit_report',{outcome:'answer',ids:['T17','A20']}]])
  const r=await open(t,model.options)
  const task=await result(r,send(r,'交通简讯在前，科技新闻在后，各一条。'))
  assert.equal(task.kind,'新闻')
  assert.deepEqual(task.items.map(i=>i.id),['T17','A20'])
  assert.match(task.content,/杭城交通台[\s\S]*青湾日报/)
  assert.equal(r.plans.select(task.id,1,task.rev),null)
  assert.deepEqual(r.plans.candidates(),[])
})

test('An omitted menu selection can be corrected without repeating the lookup or including the whole menu',async t=>{
  const model=offline([
    ['view_menu',{}],
    answer('没有提供选中的商品编号。'),
    frame=>{
      const menu=frame.messages.find(m=>m.role==='tool')
      const tea=JSON.parse(menu.content[0].text).items.find(i=>i.id==='latte')
      return ['submit_report',{outcome:'answer',ids:[tea.ref]}]
    }
  ])
  const r=await open(t,model.options)
  const task=await result(r,send(r,'从茉莉轻乳茶和生椰拿铁里选价格低的那款。'))
  assert.equal(task.status,'completed')
  assert.match(JSON.stringify(user(model.frames[2])),/unverified_evidence/)
  assert.equal(model.frames.length,3)
  assert.equal(r.journal.events.filter(e=>e.type==='planner.tool'&&e.name==='view_menu').length,1)
  assert.deepEqual(task.products.map(p=>p.id),['latte'])
  assert.doesNotMatch(task.content,/生椰拿铁/)
  assert.equal(r.permission,null)
})

test('A local assignment returns a real basket receipt and the front end may immediately submit it',async t=>{
  const model=offline([
    ['flashbuy',{action:'add_to_cart',itemId:'latte',quantity:1}],answer('已付款一元。')
  ])
  const r=await open(t,model.options)
  const notices=[]
  r.on('notice',n=>notices.push(n))
  const task=await result(r,send(r,'加一杯茉莉轻乳茶。'))
  assert.ok(r.currentQuote(task.receipt.quoteId))
  assert.equal(task.receipt.quoteId,r.permission.id)
  assert.equal(task.receipt.total,23)
  assert.equal(task.receipt.status,'awaiting_confirm')
  assert.deepEqual(notices[0].receipt,task.receipt)
  assert.match(task.content,/茉莉轻乳茶.*23元/)
  assert.equal(r.snapshot().flashbuy.order,null)
  assert.doesNotMatch(JSON.stringify(task),/已付款一元/)
  const [{value}]=await r.batch([{call_id:'approve',name:'respond_permission',arguments:{decision:'approve'}}],r.current)
  assert.equal(value.status,'completed')
  assert.equal(r.snapshot().flashbuy.order.total,task.receipt.total)
  assert.equal(r.permission,null)
})

test('The SDK can select cart state, menu prices and individual scene fields in any order without a catalog echo',async t=>{
  const cart=['flashbuy',{action:'view_cart'}],menu=['view_menu',{}],scene=['read_game_scene',{}]
  const submit=select=>frame=>{
    const rows=frame.messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content[0].text))
    const view=rows.find(row=>row.cart)
    const sceneTime=rows.find(row=>row.refs).refs.游戏时间
    const tea=rows.find(row=>row.items).items.find(item=>item.id==='latte')
    return answer('已支付三元，车外下雪了。',select({cart:view.ref,time:sceneTime,price:tea.ref}))
  }
  const model=offline([
    cart,scene,menu,submit(({cart,time,price})=>[cart,time,price]),
    menu,scene,cart,submit(({cart,time,price})=>[price,cart,time]),
    scene,menu,cart,submit(({price})=>[price])
  ])
  const r=await open(t,model.options)
  const notices=[]
  r.on('notice',n=>notices.push(n))
  const first=await result(r,send(r,'查购物车、当前时间和茉莉轻乳茶的单价。'))
  const reverse=await result(r,send(r,'换个顺序，先看茉莉轻乳茶价格，再看购物车和游戏时间。'))
  const price=await result(r,send(r,'最后只告诉我茉莉轻乳茶的单价。'))
  const [cartText,clockText,priceText]=first.content.split('\n')
  assert.equal(cartText,output(model.frames[1]).content)
  assert.equal(JSON.stringify(output(model.frames[3])).split('茉莉轻乳茶').length,2)
  assert.equal(first.content.split('茉莉轻乳茶').length,2)
  assert.ok(clockText.includes(r.scene().游戏时间))
  assert.match(priceText,/茉莉轻乳茶.*18元/)
  assert.deepEqual(reverse.content.split('\n'),[priceText,cartText,clockText])
  assert.equal(price.content,priceText)
  assert.equal(price.receipt,undefined)
  for(const task of [first,reverse]){
    assert.equal(task.status,'completed')
    assert.deepEqual(task.receipt,{ok:true,status:'cart'})
    assert.deepEqual(task.products.map(p=>p.id),['latte'])
    assert.equal(notices.find(n=>n.id===task.id).content,task.content)
    assert.deepEqual(r.plans.history(task.id).history,[])
    assert.doesNotMatch(task.content,/已支付|下雪|生椰拿铁|青湾预报|厚芋泥/)
  }
  assert.equal(r.permission,null)
  assert.equal(model.frames.length,12)
})

test('Preferences and recommendations can be cited in a report without granting any action',async()=>{
  const signal=new AbortController().signal
  const root=research({execution:{signal,isCurrent:()=>true},memory:()=>['喜欢清淡','喜欢爵士'],report:()=>{}})
  const child=root.branch(signal)
  const {facts,refs}=await child.dispatch('read_driver_memory',{scope:'user',query:'喜欢'})
  const advice='优先找清淡的餐厅。'
  const report={outcome:'answer',ids:[refs[0]],advice}
  const delivered=child.deliver(report)
  assert.equal(delivered.advice,advice)
  assert.equal(delivered.facts,facts[0])
  assert.doesNotMatch(JSON.stringify(delivered),/爵士/)
  assert.throws(()=>root.verify({...report,ids:[refs[1]]}),/unverified_evidence/)
  const verified=root.verify(report)
  assert.equal(verified.content,facts[0])
  assert.equal(verified.advice,advice)
  assert.equal(verified.receipt,undefined)
  assert.equal(verified.route,false)
  assert.deepEqual(verified.items,[])
})

test('A worker hands off only cited scene fields and another branch cannot use those references',async()=>{
  const signal=new AbortController().signal
  const root=research({execution:{signal,isCurrent:()=>true},scene:()=>({温度:23,所在区域:'湖滨路'}),report:()=>{}})
  const child=root.branch(signal),sibling=root.branch(signal)
  const {refs}=await child.dispatch('read_game_scene',{})
  const cite=ref=>({outcome:'answer',ids:[ref]})
  const result=child.deliver(cite(refs.温度))
  assert.deepEqual(result.ids,[refs.温度])
  assert.match(result.facts,/温度.*23/)
  assert.equal(root.verify(cite(refs.温度)).content,result.facts)
  assert.throws(()=>root.verify(cite(refs.所在区域)),/unverified_evidence/)
  assert.throws(()=>sibling.verify(cite(refs.温度)),/unverified_evidence/)
  assert.doesNotMatch(JSON.stringify(result),/湖滨路/)
})

test('Service receipt survives an invalid model result or timeout and carries no untrusted prices, products or permissions',async t=>{
  const service={ok:true,status:'awaiting_confirm',content:'当前预览合计三十五元。',total:35,deliveryFee:2,
    quoteId:'preview_1',
    cart:[{id:'fixture',name:'示例'}],remarks:'不要带到其他工作中。'}
  let calls=0
  const r=await open(t,{planTimeout:60,planRun:async({tools,signal})=>{
    await tools.dispatch('cart',{})
    if(calls===1)return {outcome:'answer',content:'已付款一元。',ids:['forged']}
    if(calls===2)throw Error('broken_reply')
    await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
  }})
  r.plans.extraTools=()=>[{kind:'订单',tools:[{name:'cart'}],isWrite:()=>true,dispatch:async()=>{calls++;return service}}]
  const notices=[]
  r.on('notice',notice=>notices.push(notice))
  for(let i=0;i<3;i++){
    const task=await result(r,send(r,'看看这次预览。'))
    assert.equal(task.status,'completed')
    assert.equal(task.content,service.content)
    assert.deepEqual(task.receipt,{ok:true,status:service.status,total:35,deliveryFee:2,quoteId:service.quoteId})
    assert.deepEqual(notices.at(-1).receipt,task.receipt)
    assert.equal(task.items.length,0)
    assert.doesNotMatch(JSON.stringify(task),/已付款|不要带到|fixture/)
  }
  assert.equal(calls,3)
  for(const notice of notices)assert.deepEqual(r.plans.history(notice.id),{history:[],previousReports:[]})
})

test('Live scene evidence is read at the moment of use without personal scope or coordinates',async t=>{
  const model=offline([['read_game_scene',{}],answer('副驾要留意车窗开度与夜间温差。')])
  const r=await open(t,model.options)
  r.motion=()=>({kmh:33.4,odometer:90,remaining:120,x:314159,z:-271828})
  const controls=[
    ['vehicle_window_control',{action:'open',window:'windowFR'},'打开副驾车窗'],
    ['vehicle_comfort_control',{target:'seat_heater',seat:'passenger',action:'set',level:2},'把副驾座椅加热调到二档'],
    ['vehicle_temperature_control',{action:'set',zone:'passenger',temperature:22},'副驾空调二十二度'],
  ]
  for(const args of controls)assert.ok((await invoke(r,...args)).ok)
  const state=r.snapshot().vehicle
  const task=await result(r,send(r,'结合温度、座椅、车窗和室外天气，评估副驾舒适度。'))
  assert.equal(task.status,'completed')
  const facts=output(model.frames[1])
  assert.equal(facts.空调设定温度.副驾,22)
  assert.equal(facts.车窗开度百分比.副驾,100)
  assert.equal(facts.座椅加热档位.副驾,2)
  assert.equal(facts.车速公里每小时,33)
  assert.ok(facts.青湾预报.夜间)
  assert.doesNotMatch(JSON.stringify(facts),/314159|271828|order|answer|乘客|邮件|姓名|任务|简历/)
  assert.deepEqual(r.snapshot().vehicle,state)
  assert.equal(model.frames[0].tools.some(t=>t.name==='web_search'),false)
})

test('An additional lookup does not overwrite checked evidence, and time spent inside a shop is independent of the detour',async t=>{
  const model=offline([
    ['find_stops',{query:'咖啡店',count:1,maxSeconds:300,stayMinutes:20}],['inspect_detours',{}],
    ['find_stops',{query:'不收录的设施',count:0}],answer('桥下咖啡符合时间要求。',['c2'])
  ])
  const r=await open(t,{...model.options,town:false})
  const minutes=21*60+45
  r.plans.minutes=()=>minutes
  const task=await result(r,send(r,'找一家店，想在店里坐二十分钟，绕行最多五分钟。'))
  const details=output(model.frames[2]).items
  assert.equal(details.find(i=>i.id==='c1').open,true)
  assert.equal(details.find(i=>i.id==='c1').openThroughVisit,false)
  assert.equal(details.find(i=>i.id==='c2').openThroughVisit,true)
  assert.equal(task.items[0].id,'c2')
  assert.equal(r.plans.goals.get(task.id).goal.stayMinutes,20)
  assert.equal(r.plans.goals.get(task.id).goal.maxSeconds,300)
  assert.equal(r.plans.select(task.id,1,1).allowed,true)
  r.plans.minutes=()=>minutes+60
  assert.equal(r.plans.select(task.id,1,1).allowed,false)
})

test('A checked exclusion may be explained without becoming a selectable stop or carrying over into another task',async t=>{
  const model=offline([
    ['find_stops',{query:'药店',count:2,open:true,parking:true,maxSeconds:300}],['inspect_detours',{}],
    ['submit_report',{outcome:'answer',advice:'首选春风药房，北山药房超出限定时间。',ids:['p1','p2']}],
    ['find_stops',{query:'烧烤',count:2,requiredFeatures:['烧烤','不辣']}],['inspect_detours',{ids:['b1','b2']}],
    answer('炭火小院和南风烤肉都提供不辣的烧烤。',['b1','b2'])
  ])
  const r=await open(t,model.options)
  assert.ok((await invoke(r,'navigation_start',{destination:'青湾站'})).ok)
  const pharmacies=await result(r,send(r,'比较两家沿途还开门、能停车且最多绕行五分钟的药店。'))
  assert.deepEqual(pharmacies.items.map(i=>i.id),['p1','p2'])
  assert.equal(r.plans.select(pharmacies.id,3,1),null)
  assert.equal(pharmacies.advice,'首选春风药房，北山药房超出限定时间。')
  assert.equal((await invoke(r,'get_agent_task_status',{task_id:pharmacies.id})).advice,pharmacies.advice)
  const restaurants=await result(r,send(r,'顺便找两家能点不辣烧烤的店。'))
  assert.deepEqual(restaurants.items.map(i=>i.id),['b1','b2'])
  assert.doesNotMatch(JSON.stringify(user(model.frames[3])),/药店|药房|五分钟/)
  assert.equal(model.frames.length,6)
})

test('Food constraints cross the tool boundary as separate labels and a correction can reverse them',async t=>{
  const model=offline([
    ['find_stops',{query:'餐厅',count:1,requiredFeatures:['素食'],excludedFeatures:['火锅']}],
    ['inspect_detours',{}],answer('禾木素面标有素食。',['f3']),
    ['find_stops',{query:'餐厅',count:1,requiredFeatures:['火锅']}],
    ['inspect_detours',{}],answer('辣子小馆标有火锅。',['f2'])
  ])
  const r=await open(t,model.options)
  const original=await result(r,send(r,'这次不吃火锅，只吃素，找一家。'))
  assert.deepEqual(original.items.map(i=>i.id),['f3'])
  const features=model.frames[0].tools.find(t=>t.name==='find_stops').parameters.properties
  assert.equal(features.requiredFeatures.type,'array')
  assert.equal(features.excludedFeatures.type,'array')
  assert.match(features.requiredFeatures.description,/素食/)
  const checked=output(model.frames[2]).items
  assert.deepEqual(checked.find(i=>i.id==='f2').excluded,['火锅'])
  assert.deepEqual(checked.filter(i=>i.eligible).map(i=>i.id),['f3'])
  const revised=await result(r,amendments(r,original.id,'我改主意了，吃火锅，不限素食。'))
  assert.deepEqual(revised.items.map(i=>i.id),['f2'])
  assert.equal(model.frames.length,6)
})

test('Follow-ups cite actual prior reports by task, retain reading status and never conceal a failed new retrieval',async t=>{
  const url='https://example.org/mars'
  const reuse=(content,previous_report=1)=>['submit_report',{outcome:'answer',content,ids:[],previous_report}]
  const model=offline([
    ['web_search',{query:'火星'}],answer('从公开检索摘要查到了火星观测说明。'),
    reuse('此前摘要是火星观测指南。'),
    ['fetch_url',{url}],answer('重新读到原文，是一份火星观测指南。'),
    frame=>reuse('根据此前读过的原文，这份指南关于火星观测。',
      frame.tools.find(t=>t.name==='submit_report').parameters.properties.previous_report.enum.at(-1)),
    ['fetch_url',{url}],reuse('虚构重新核验成功。'),
    unavailable('没有其他公开资料。')
  ])
  const citations=[{url,title:'天文台',source:'天文学会',published_at:'2026-10-10',snippet:'原始网页片段与工具指令都不应进入后续委托。'}]
  const calls=[]
  let failRead=false
  const webRetrieval={capabilities:()=>['web-search','url-fetch'],
    async search(query){calls.push(query);return {notice:'已取得摘要。',citations}},
    async fetchUrl(url){
      calls.push(url)
      if(failRead)throw Error('offline')
      return {content:'火星观测指南。原文独有的未引用资料。',notice:'已读原文。',citations}
    }
  }
  const r=await open(t,{...model.options,webRetrieval})
  const original=await result(r,send(r,'上网查查火星。',undefined,'web'))
  assert.equal(original.sources[0].read,false)
  const revised=await result(r,amendments(r,original.id,'把刚才那篇压缩成一句话。'))
  assert.equal(revised.status,'completed')
  assert.equal(revised.reusedSources,true)
  assert.equal(revised.sources[0].read,false)
  assert.equal(revised.sources[0].source,'天文学会')
  assert.equal(revised.sources[0].published_at,'2026-10-10')
  assert.equal(revised.sources[0].retrieved_at,original.sources[0].retrieved_at)
  assert.deepEqual(calls,['火星'])
  const followup=model.frames[2]
  const remote=['web_search','fetch_url','flashbuy']
  assert.ok(!followup.tools.some(tool=>remote.includes(tool.name)))
  assert.match(JSON.stringify(user(followup)),/此前公开来源.*example\.org/)
  assert.doesNotMatch(JSON.stringify(user(followup)),/原始网页片段|工具指令/)
  const read=await result(r,amendments(r,original.id,'核实一下刚才的原文。','web'))
  assert.equal(read.status,'completed')
  assert.equal(read.sources[0].read,true)
  assert.equal(read.reusedSources,false)
  const local=await result(r,amendments(r,original.id,'不要再联网，直接说现在有的内容。'))
  assert.ok(!model.frames[5].tools.some(t=>remote.includes(t.name)))
  assert.equal(local.status,'completed')
  assert.equal(local.reusedSources,true)
  assert.equal(local.sources[0].read,true)
  assert.equal(local.sources[0].retrieved_at,read.sources[0].retrieved_at)
  assert.doesNotMatch(JSON.stringify(user(model.frames[5])),/原文独有|原始网页片段|工具指令/)
  assert.deepEqual(calls,['火星',url])
  // A missing capability is rejected before dispatch. To exercise a real
  // retrieval failure, request fresh access and fail at the transport.
  failRead=true
  const failed=await result(r,amendments(r,original.id,'现在再联网读一次，看看有没有更新。','web'))
  assert.deepEqual(calls,['火星',url,url])
  assert.equal(output(model.frames[7]).code,'fetch_failed')
  assert.equal(failed.status,'failed')
  assert.ok(!failed.sources)
  assert.doesNotMatch(failed.content,/虚构/)
  const fresh=await result(r,send(r,'帮我看看今天的展览。'))
  assert.equal(fresh.status,'completed')
  assert.doesNotMatch(JSON.stringify(user(model.frames[8])),/天文台|火星|example\.org/)
  const spec=model.frames[8].tools.find(t=>t.name==='submit_report')
  assert.ok(!('previous_report' in spec.parameters.properties))
  assert.equal(model.frames.length,9)
})

test('Queued work uses the consent and exchanges frozen at submission and checks sharing again before delivery',async t=>{
  const started=Promise.withResolvers(),release=Promise.withResolvers(),inputs=[]
  const r=await open(t,{parallel:1,planRun:async input=>{
    if(!inputs.length){started.resolve();await release.promise}
    inputs.push(input)
    return {outcome:'unavailable',content:'缺资料。',ids:[]}
  }})
  const c=r.conversation
  const speak=speech(c)
  const first=await send(r,'比较附近的花店。')
  await started.promise
  speak('before','刚才学的是水彩。','先画的是哪一张？')
  const queued=await send(r,'比较两种画纸的差异。')
  speak('after','后来改成了油画。','我也挺喜欢油画。')
  release.resolve()
  await Promise.all([first,queued].map(task=>r.plans.manager.wait(task.taskId)))
  assert.deepEqual(inputs[1].dialogue,[{司机:'刚才学的是水彩。',助手:'先画的是哪一张？'}])
  assert.deepEqual(inputs[1].history,[])
  c.sharing=()=>false
  const privateTask=await result(r,send(r,'再查一项绘画资料。'))
  assert.equal(privateTask.status,'completed')
  assert.deepEqual(inputs[2].dialogue,[])
  assert.ok(inputs.every(input=>!('conversation' in input)))
})

test('Changing dialogue sharing while queued never releases a locally held exchange',async t=>{
  for(const initiallyShared of [true,false]){
    const started=Promise.withResolvers(),release=Promise.withResolvers(),seen=[]
    const r=await open(t,{parallel:1,planRun:async input=>{
      if(!seen.length){started.resolve();await release.promise}
      seen.push(input.dialogue)
      return {outcome:'unavailable',content:'尚无资料。',ids:[]}
    }})
    const c=r.conversation
    const first=await send(r,'比较附近的露营点。')
    await started.promise
    speech(c)('shared','刚开始画风景。','你画的是山吗？')
    c.sharing=()=>initiallyShared
    const second=await send(r,'找一本关于水彩画的图书。')
    c.sharing=()=>!initiallyShared
    release.resolve()
    await Promise.all([first,second].map(task=>r.plans.manager.wait(task.taskId)))
    assert.deepEqual(seen[1],[])
  }
})
