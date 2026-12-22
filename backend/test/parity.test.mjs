import test from 'node:test'
import assert from 'node:assert/strict'
import {open,invoke,simulatedResearch,tempRoot} from './support.mjs'
import {Profiles} from '../src/profile.mjs'
import {parseGoal} from '../src/planning.mjs'
import {definitions} from '../src/contracts.mjs'
import {COCKPIT_TOOL_DEFINITIONS} from '../vendor/qaa/examples/smart-cockpit/service/tools/registry.mjs'
import {createCockpitFrontendMcpConfiguration} from '../vendor/qaa/examples/smart-cockpit/gateway/profile-bundle.mjs'

test('All foreground cockpit tools retain the upstream schemas and instructions',()=>{
  const gateway=createCockpitFrontendMcpConfiguration({frontendMcpUrl:'in-process://cockpit'})
  assert.equal(Object.keys(gateway.servers.cockpit.tools).length,37)
  const tools=new Map(definitions.map(d=>[d.name,d]))
  assert.equal(tools.size,definitions.length)
  for(const native of COCKPIT_TOOL_DEFINITIONS){
    const actual=tools.get(native.name)
    const expected=structuredClone(native.inputSchema)
    if(native.name==='weather')expected.properties.city.description='城市名称或 adcode。用户未指定城市时默认当前车辆所在城市。'
    if(native.name==='custom_skill_create')expected.properties.instructions.description=expected.properties.instructions.description.replace('spawn_thinking','plan_trip')
    assert.deepEqual(actual.inputSchema,expected,native.name)
    const source=gateway.servers.cockpit.tools[native.name]?.description||native.description
    const gameSource=source.replaceAll('spawn_thinking','plan_trip').replaceAll('cancel_agent_task','cancel_plan')
      .replace('默认杭州/当前车辆所在城市','默认当前车辆所在城市')
      .replace('当前歌单：晴天、七里香、稻香、夜曲、简单爱、青花瓷','当前歌单以车况中的本地曲库为准。')
    assert.ok(actual.description.startsWith(gameSource),native.name)
  }
})

test('Only a requested deletion passes zero to the cart. The final deletion clears both the preview and its authority',async t=>{
  const r=await open(t)
  const buy=(args,text)=>invoke(r,'flashbuy',args,text)
  const query='茉莉轻乳茶'
  const change={action:'update_cart',query,quantity:0}
  assert.ok((await buy({action:'add_to_cart',query},'帮我点一杯茉莉轻乳茶')).ok)
  for(const text of ['茉莉轻乳茶还在购物车里吗？','别移除茉莉轻乳茶','如果去掉茉莉轻乳茶会怎样？']){
    assert.equal((await buy(change,text)).ok,false,text)
    assert.equal(r.snapshot().flashbuy.cartItems.length,1)
    assert.equal(r.snapshot().flashbuy.preview.total,23)
  }
  assert.ok((await buy(change,'请移除茉莉轻乳茶')).ok)
  assert.deepEqual(r.snapshot().flashbuy.cartItems,[])
  assert.equal(r.snapshot().flashbuy.preview,null)
  assert.equal(r.permission,null)
  assert.equal((await invoke(r,'respond_permission',{decision:'approve'},'确认下单')).ok,false)
})

test('Natural explicit confirmation can refer to an unchanged preview after intervening questions',async t=>{
  const r=await open(t)
  const order={action:'add_to_cart',query:'茉莉轻乳茶'}
  assert.ok((await invoke(r,'flashbuy',order,'来一杯茉莉轻乳茶')).ok)
  await invoke(r,'weather',{},'今天多云吗？')
  const confirm=text=>invoke(r,'respond_permission',{decision:'approve'},text)
  for(const text of ['刚才下单了吗？','还没确认下单','等一下，别下单','有没有确认订单？','就这样']){
    assert.equal((await confirm(text)).ok,false,text)
    assert.equal(r.snapshot().flashbuy.order,null)
  }
  assert.ok((await confirm('好，就按这个帮我下单吧。')).ok)
  assert.equal(r.snapshot().flashbuy.order.total,23)
})

test('Both memory scopes survive a restart, stay private per driver, and support precise correction and erasure',async t=>{
  const root=tempRoot(t)
  const profiles=new Profiles({root,persistent:true})
  const a=await open(t,{driver:'A',profiles})
  try{
    for(const [document,content] of [['user','叫我小青'],['memory','喜欢听古典乐']]){
      const result=await invoke(a,'memory',{action:'append',document,content},content)
      assert.ok(result.ok,result.content)
    }
    assert.match(a.instructions(),/叫我小青/)
    assert.doesNotMatch(profiles.context('B'),/小青|古典乐/)
    assert.doesNotMatch(JSON.stringify(a.journal.export()),/小青|古典乐/)
  }finally{await a.close();profiles.close()}
  const next=new Profiles({root,persistent:true})
  const b=await open(t,{driver:'A',profiles:next})
  try{
    const memory=(args,text)=>invoke(b,'memory',args,text)
    assert.match((await memory({action:'read',document:'all'},'我喜欢听什么')).content,/古典乐/)
    const change={action:'replace',document:'user',old_text:'小青',new_text:'小湾'}
    assert.ok((await memory(change,'称呼改成小湾')).ok)
    assert.equal((await memory(change,'再改成小湾')).ok,false)
    assert.match(b.driverContext(),/小湾/)
    assert.doesNotMatch(b.driverContext(),/小青/)
    const doc=next.documents('A').find(d=>d.scope==='user')
    assert.ok((await memory({...change,old_text:doc.content,new_text:''},'忘掉我的称呼')).ok)
    assert.doesNotMatch(b.driverContext(),/小湾/)
    assert.match(b.driverContext(),/古典乐/)
    for(const text of ['别记住我的口味','乘客喜欢果汁','今天想吃汉堡','保存我的密码']){
      const result=await memory({action:'append',document:'memory',content:text},text)
      assert.equal(result.ok,false,text)
    }
    assert.doesNotMatch(JSON.stringify(b.journal.export()),/古典乐|小青|小湾/)
  }finally{await b.close();next.close()}
})

test('Real notes store handles multi-item updates, ambiguity, ordinals and more than twelve rows',async t=>{
  const r=await open(t)
  const note=(action,args,text)=>invoke(r,'notes',{action,list:'采购',...args},text)
  const items=['雨伞','长柄雨伞','矿泉水','鸡蛋','酸奶','黑咖啡','小番茄','豆角','毛巾','苹果','草莓','纸巾','给手机充电','洗衣液','橙汁','耳机','数据线','口罩','面包','饼干']
  const batch=await note('add',{items},'采购清单，'+items.join('、'))
  assert.equal(batch.ok,true,batch.content)
  const shown=await note('show',{},'昨天说的采购清单有哪些')
  assert.match(shown.content,/20，饼干/)
  const a=await note('remove',{items:['伞']},'划掉伞')
  assert.equal(a.code,'ambiguous',a.content)
  assert.match(a.content,/长柄雨伞/)
  assert.ok((await note('remove',{index:13},'去掉第十三项')).ok)
  assert.doesNotMatch((await note('show',{},'再看看')).content,/给手机充电/)
  assert.doesNotMatch(JSON.stringify(r.journal.export()),/长柄|饼干|手机/)
})

test('Long and compound reminders use the trip clock. A scheduled search starts only at its due time',async t=>{
  const r=await open(t,{planRun:simulatedResearch})
  const create=(params,text)=>invoke(r,'schedule_reminder',{action:'create',text:'休息',...params},text)
  for(const [phrase,afterSeconds] of [['一百一十秒',110],['一个小时三十分',5400],['半个小时',1800],['四小时',14400],['一小时半',5400],['两分钟二十秒',140]]){
    const result=await create({afterSeconds},phrase+'后提醒我休息')
    assert.ok(result.ok,phrase+' '+result.content)
  }
  assert.ok((await create({at:'08:30'},'明早八点半提醒我休息')).ok)
  assert.ok((await create({execute_at:'2026-05-05T08:00:00Z'},'明早八点提醒我休息')).ok)
  assert.ok((await create({afterSeconds:5,text:'查两家咖啡店',type:'task'},'五秒后查两家咖啡店并告诉我')).ok)
  assert.equal(r.assistant.reminders.size,9)
  r.assistant.tick(4.98)
  assert.equal(r.plans.goals.size,0)
  r.assistant.tick(5)
  r.assistant.tick(6)
  assert.equal(r.plans.goals.size,1)
  await r.plans.manager.wait(r.plans.latest)
  assert.equal(r.plans.status(r.plans.latest).items.length,2)
  assert.equal(r.snapshot().navigation.status,'idle')
})

test('Foreground nearby food search is grounded in the menu and driver preferences. Current speech takes precedence',async t=>{
  const r=await open(t)
  const food=(preference,text)=>invoke(r,'food_preference',{action:'save',preference},text)
  assert.ok((await food('川菜','我爱吃川菜')).ok)
  const nearby=text=>invoke(r,'navigation_search_place',{query:'餐厅',nearby:true},text)
  const original=await nearby('帮我看看附近有什么适合我口味的餐厅')
  assert.equal(original.query,'川菜')
  assert.deepEqual(original.places.map(p=>p.name),['辣子小馆'])
  assert.ok(original.places.every(p=>p.address&&p.distance>=0))
  const other=await nearby('今天想吃牛肉面')
  assert.equal(other.query,'牛肉面')
  assert.deepEqual(other.places.map(p=>p.name),['湖滨面馆'])
  assert.equal(parseGoal('找一家牛肉面',{},'川菜').food,'牛肉面')
  assert.equal(r.profiles.food(r.driver),'川菜')
  assert.equal(r.plans.goals.size,0)
  assert.equal(r.snapshot().navigation.status,'idle')
  assert.ok((await food('面食','我最喜欢吃面食')).ok)
  const choices=await nearby('按我口味推荐附近餐厅')
  assert.equal(choices.places.length,2)
  const result=await invoke(r,'navigation_start',{destination:'第二家'},'就去第二家')
  assert.ok(result.ok,result.content)
  assert.equal(r.snapshot().navigation.destination,choices.places[1].name)
})

test('More than three offers, natural selection on a preview and an explicit free-drive destination',async t=>{
  for(const preview of [true,false]){
    const r=await open(t,{planRun:simulatedResearch})
    if(preview)assert.ok((await invoke(r,'navigation_route_query',{destination:'青湾站'},'先看看去青湾站的路线')).ok)
    const request='对比沿途四家餐厅'
    const {taskId}=await invoke(r,'plan_trip',{request},request)
    await r.plans.manager.wait(taskId)
    const result=r.plans.status(taskId)
    assert.equal(result.items.length,4)
    assert.match(result.content,/第四家/)
    assert.doesNotMatch(result.content,/undefined/)
    const receipt=await invoke(r,'choose_stop',{index:4},'就去第四家吧')
    assert.ok(receipt.ok,receipt.content)
    const n=r.snapshot().navigation
    assert.equal(n.status,preview?'preview':'navigating')
    assert.equal(n.destination,preview?'青湾站':result.items[3].name)
    assert.deepEqual(n.waypoints,preview?[result.items[3].name]:[])
  }
})

test('A long tool batch is not truncated and does not spill into a later turn',async t=>{
  const r=await open(t)
  const rows=await r.command('检查车况和导航',Array.from({length:19},()=>['trip_status',{}]))
  assert.equal(rows.length,19)
  assert.ok(rows.every(x=>x.ok))
  assert.equal(r.journal.events.filter(e=>e.type==='tool.result').length,19)
})

test('A long private digest never truncates the outcome of the last operation',async t=>{
  const r=await open(t)
  const actions=['vehicle_temperature_control','vehicle_window_control','vehicle_closure_control','music_play',
    'navigation_start','flashbuy','schedule_reminder','custom_skill_list','memory']
  for(const name of actions){
    const {id}=r.startTurn('模拟语音')
    r.journal.record('tool.result',{turn:id,name,ok:false})
  }
  r.assistant.saveSummary()
  const [summary]=r.profiles.summaries.search({ownerId:r.owner})
  assert.ok(summary.gist.length>35)
  assert.ok(summary.gist.split('、').every(s=>s.endsWith('未完成')))
})

test('Previous-trip summaries retain only driver operation categories and delegated topics, with owner-scoped erasure',async t=>{
  const root=tempRoot(t)
  const profiles=new Profiles({root,persistent:true})
  const a=await open(t,{driver:'A',profiles,planRun:simulatedResearch})
  try{
    await invoke(a,'vehicle_temperature_control',{action:'set',temperature:22},'我刚好想调到二十二度')
    await invoke(a,'navigation_start',{destination:'青湾站'},'去青湾站')
    const q='比较沿途两家咖啡店'
    const result=await invoke(a,'plan_trip',{request:q},q)
    await a.plans.manager.wait(result.taskId)
  }finally{await a.close();profiles.close()}
  const next=new Profiles({root,persistent:true})
  const b=await open(t,{driver:'A',profiles:next})
  const c=await open(t,{driver:'B',profiles:next})
  try{
    const recall=(ride,query)=>invoke(ride,'recall',{query,limit:1},'回顾之前的'+query)
    const summary=await recall(b,'咖啡')
    assert.match(summary.content,/比较沿途咖啡店/)
    assert.match((await recall(b,'空调')).content,/空调调温成功/)
    assert.doesNotMatch(summary.content,/青湾站|二十二|22度|我刚好|两家/)
    assert.equal((await recall(c,'空调')).ok,false)
    assert.equal((await recall(b,'乘客地址')).ok,false)
    const {revision}=next.summaryInfo('A')
    assert.equal(next.clearSummaries('B',revision),false)
    assert.equal(next.clearSummaries('A','stale'),false)
    assert.ok(next.clearSummaries('A',revision))
    assert.equal((await recall(b,'空调')).ok,false)
  }finally{await b.close();await c.close();next.close()}
  const reopened=new Profiles({root,persistent:true})
  try{assert.equal(reopened.summaryInfo('A').count,0)}finally{reopened.close()}
})
