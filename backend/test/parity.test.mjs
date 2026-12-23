import test from 'node:test'
import assert from 'node:assert/strict'
import {open,invoke,simulatedResearch,tempRoot} from './support.mjs'
import {Profiles} from '../src/profile.mjs'
import {town} from '../src/town.mjs'
import {definitions,foregroundTool,foregroundSchemas} from '../src/contracts.mjs'
import {DoubaoLink,voiceTools} from '../src/doubao.mjs'
import {toolList} from '../src/codex-channel.mjs'
import {COCKPIT_TOOL_DEFINITIONS} from '../vendor/qaa/examples/smart-cockpit/service/tools/registry.mjs'
import {createCockpitFrontendMcpConfiguration} from '../vendor/qaa/examples/smart-cockpit/gateway/profile-bundle.mjs'

test('Native cockpit parameters are preserved and the game order adapter accepts only structured cart operations',()=>{
  const gateway=createCockpitFrontendMcpConfiguration({frontendMcpUrl:'in-process://cockpit'})
  assert.equal(Object.keys(gateway.servers.cockpit.tools).length,37)
  const tools=new Map(definitions.map(d=>[d.name,d]))
  assert.equal(tools.size,definitions.length)
  for(const native of COCKPIT_TOOL_DEFINITIONS){
    const actual=tools.get(native.name)
    if(native.name==='flashbuy'){
      const {properties,required,additionalProperties}=actual.inputSchema
      assert.deepEqual(properties.action.enum.toSorted(),['add_to_cart','cancel_order','preview_order','update_cart','view_cart'])
      assert.deepEqual(Object.keys(properties).sort(),['action','deliveryPlace','itemId','lineId','options','quantity'])
      assert.deepEqual(properties.deliveryPlace.enum,[...town.places.map(p=>p.name),'当前导航终点','车内自取'])
      assert.deepEqual(required,['action'])
      assert.equal(additionalProperties,false)
      assert.equal(properties.quantity.type,'integer')
      assert.equal(properties.quantity.minimum,0)
      assert.deepEqual(properties.options.properties,native.inputSchema.properties.options.properties)
      continue
    }
    const expected=structuredClone(native.inputSchema)
    // Only usage text may be adapted. Types, required fields, bounds and
    // enum values still have to match the actual executor, including nesting.
    for(const [name,field] of [['weather','city'],['navigation_search_place','query'],['navigation_to_favorite','strategy'],['vehicle_temperature_control','zone']]){
      if(native.name!==name)continue
      const description=actual.inputSchema.properties[field].description
      assert.ok(description?.trim(),name)
      expected.properties[field].description=description
    }
    assert.deepEqual(actual.inputSchema,expected,native.name)
  }
})

test('Both voice providers receive the entire foreground catalog and its usage instructions',async t=>{
  const ride=await open(t,{town:false})
  const schemas=ride.harness.schemas
  const gateway=createCockpitFrontendMcpConfiguration({frontendMcpUrl:'in-process://cockpit'})
  const expected=new Map(definitions.filter(foregroundTool).map(d=>[d.name,d.description]))
  const link=new DoubaoLink({key:'fixture'})
  const front=foregroundSchemas(schemas)
  for(const tools of [link.protocol.doubaoTools(voiceTools(front)),toolList(front)]){
    assert.equal(tools.length,expected.size)
    const active=new Map(tools.map(t=>[t.name,t.description]))
    assert.deepEqual(active,expected)
    for(const name of Object.keys(gateway.servers.cockpit.tools))assert.ok(active.has(name),name)
    assert.equal(active.has('flashbuy'),false)
    for(const [name,description] of active)assert.ok(description?.trim(),name)
    assert.match(active.get('music_play'),/心情/)
    assert.match(active.get('music_search'),/歌手/)
    assert.match(active.get('vehicle_climate_control'),/风量.*模式/)
    assert.match(active.get('vehicle_temperature_control'),/温区.*空气/)
    const temp=tools.find(t=>t.name==='vehicle_temperature_control')
    const scope=temp.parameters||temp.inputSchema
    assert.deepEqual(scope.required.toSorted(),['action','zone'])
    for(const target of scope.properties.zone.enum)assert.ok(scope.properties.zone.description.includes(target))
    const comfort=active.get('vehicle_comfort_control')
    const spec=tools.find(t=>t.name==='vehicle_comfort_control')
    const {target}=(spec.parameters||spec.inputSchema).properties
    assert.deepEqual(target.enum,schemas.find(t=>t.name===spec.name).parameters.properties.target.enum)
    for(const device of target.enum)assert.ok(comfort.includes(device),device)
    assert.match(comfort,/steering_wheel_heater[^，。]*方向盘/)
    assert.match(comfort,/seat_heater[^，。]*座面/)
    assert.match(comfort,/seat_cooler[^，。]*通风/)
    assert.doesNotMatch(active.get('get_agent_task_status'),/其他会话|跨会话/)
  }
})

test('A source choice preserves playback. A separate request can start the playlist in the same breath',async t=>{
  const ride=await open(t,{town:false})
  const music=()=>ride.snapshot().music
  const select=source=>['music_source_control',{source}]
  const at=music().currentIndex
  assert.equal(music().playing,false)
  await ride.command('用蓝牙当播放设备',[select('bluetooth')])
  assert.equal(music().source,'bluetooth')
  assert.equal(music().playing,false)
  const results=await ride.command('换回音乐平台，再接着放刚才那首',[select('qq_music'),['music_play',{}]])
  assert.ok(results.every(r=>r.ok))
  assert.equal(music().source,'qq_music')
  assert.equal(music().playing,true)
  await ride.command('换到蓝牙',[select('bluetooth')])
  assert.equal(music().playing,true)
  assert.equal(music().currentIndex,at)
  const describe=name=>definitions.find(t=>t.name===name).description
  assert.match(describe('music_source_control'),/保持|保留/)
  assert.match(describe('music_play'),/本地歌单/)
})

test('A favorite only changes after the model picks an unambiguous track',async t=>{
  const ride=await open(t)
  const {playlist,favoriteIds}=ride.snapshot().music
  const artist=playlist.find(a=>playlist.some(b=>b.id!==a.id&&b.artist===a.artist)).artist
  const songs=playlist.filter(track=>track.artist===artist)
  const add=query=>invoke(ride,'music_favorite_control',{action:'add',query},'收藏这首歌')
  const result=await add(artist)
  assert.equal(result.code,'not_applied')
  for(const {title} of songs)assert.ok(result.content.includes(title))
  assert.deepEqual(ride.snapshot().music.favoriteIds,favoriteIds)
  const chosen=songs.at(-1)
  assert.ok((await add(chosen.title)).ok)
  assert.deepEqual(ride.snapshot().music.favoriteIds,[...favoriteIds,chosen.id])
})

async function withOrdering(t){
  let operation,receipt
  const r=await open(t,{planRun:async({tools})=>{
    receipt=await tools.dispatch('flashbuy',operation)
    return {outcome:receipt.ok?'answer':'unavailable',content:receipt.content,ids:[]}
  }})
  const buy=async(args,objective)=>{
    operation=args
    receipt=undefined
    const {taskId}=await invoke(r,'spawn_thinking',{objective},objective)
    assert.ok(taskId)
    await r.plans.manager.wait(taskId)
    const result=r.plans.status(taskId)
    assert.equal(result.status,'completed')
    assert.ok(receipt&&!Object.hasOwn(receipt,'quoteId'))
    assert.equal(result.receipt.ok,receipt.ok)
    return result.receipt
  }
  return {r,buy}
}

test('A local delegation can review or remove the last line and removal clears the preview and authority',async t=>{
  const {r,buy}=await withOrdering(t)
  const itemId='latte'
  const change={action:'update_cart',itemId,quantity:0}
  const preview=await buy({action:'add_to_cart',itemId},'帮我点一杯茉莉轻乳茶')
  assert.ok(preview.ok&&preview.quoteId)
  for(const text of ['茉莉轻乳茶还在购物车里吗？','别移除茉莉轻乳茶','如果去掉茉莉轻乳茶会怎样？']){
    const receipt=await buy({action:'view_cart'},text)
    assert.ok(receipt.ok)
    assert.equal(receipt.quoteId,undefined)
    assert.equal(r.snapshot().flashbuy.cartItems.length,1)
    assert.equal(r.snapshot().flashbuy.preview.total,23)
    assert.ok(r.currentQuote(preview.quoteId))
  }
  assert.ok((await buy(change,'请移除茉莉轻乳茶')).ok)
  assert.deepEqual(r.snapshot().flashbuy.cartItems,[])
  assert.equal(r.snapshot().flashbuy.preview,null)
  assert.equal(r.permission,null)
  assert.equal((await invoke(r,'respond_permission',{decision:'approve'},'确认下单')).ok,false)
})

test('An unchanged preview can be approved after intervening questions only by the current driver turn',async t=>{
  const {r,buy}=await withOrdering(t)
  const order={action:'add_to_cart',itemId:'latte'}
  const preview=await buy(order,'来一杯茉莉轻乳茶')
  assert.ok(preview.ok&&preview.quoteId)
  const confirm=(text,source)=>invoke(r,'respond_permission',{decision:'approve'},text,source)
  assert.equal(r.currentQuote('unrelated'),false)
  const earlier=r.current
  await invoke(r,'weather',{},'今天多云吗？')
  assert.equal((await r.respond(earlier,'approve')).code,'no_permission')
  assert.ok(r.currentQuote(preview.quoteId))
  for(const text of ['刚才下单了吗？','还没确认下单','等一下，别下单','有没有确认订单？','就这样']){
    const receipt=await buy({action:'view_cart'},text)
    assert.equal(receipt.total,preview.total,text)
    assert.ok(!receipt.quoteId)
    assert.ok(r.currentQuote(preview.quoteId))
    assert.equal(r.snapshot().flashbuy.order,null)
  }
  for(const source of ['tap','workflow'])assert.equal((await confirm('确认下单',source)).ok,false)
  assert.equal((await invoke(r,'respond_permission',{decision:'later'},'等等')).ok,false)
  assert.equal(r.snapshot().flashbuy.order,null)
  assert.ok((await confirm('好，就按这个帮我下单吧。')).ok)
  assert.equal(r.snapshot().flashbuy.order.total,23)
  assert.equal((await confirm('确认下单')).code,'no_permission')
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
    const before=structuredClone(next.documents('A'))
    for(const text of ['别记住我的口味','今天想吃汉堡']){
      await b.command(text,[])
      const result=await invoke(b,'memory',{action:'append',document:'memory',content:text},text,'workflow')
      assert.equal(result.ok,false,text)
      assert.deepEqual(next.documents('A'),before)
    }
    for(const text of ['乘客喜欢果汁','刚才客人说他爱喝果汁']){
      await b.command(text,[])
      assert.deepEqual(next.documents('A'),before)
    }
    for(const content of ['保存我的密码','身份证号示例','乘客的手机号','我的住址是青湾路示例小区','邮箱为demo@example.org']){
      const result=await memory({action:'append',document:'memory',content},'帮我记下')
      assert.equal(result.ok,false,content)
      assert.deepEqual(next.documents('A'),before)
    }
    const preference='我接乘客时喜欢轻音乐'
    assert.ok((await memory({action:'append',document:'memory',content:preference},'也记住这个偏好')).ok)
    assert.match((await memory({action:'read',document:'memory'},'再看看我的偏好')).content,/接乘客时喜欢轻音乐/)
    assert.doesNotMatch(next.context('B'),/轻音乐/)
    assert.doesNotMatch(JSON.stringify(b.journal.export()),/古典乐|小青|小湾|果汁|轻音乐|demo@example.org/)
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
  const scheduled=[]
  const r=await open(t,{planRun:async request=>{
    scheduled.push(request.tools.tools.map(t=>t.name))
    return simulatedResearch(request)
  }})
  const create=(params,text)=>invoke(r,'schedule_reminder',{action:'create',text:'休息',...params},text)
  for(const [phrase,afterSeconds] of [['一百一十秒',110],['一个小时三十分',5400],['半个小时',1800],['四小时',14400],['一小时半',5400],['两分钟二十秒',140]]){
    const result=await create({afterSeconds},phrase+'后提醒我休息')
    assert.ok(result.ok,phrase+' '+result.content)
  }
  assert.equal((await create({at:'08:30'},'明早八点半提醒我休息')).ok,false)
  assert.equal(r.assistant.reminders.size,6)
  assert.ok((await create({execute_at:'2026-05-05T08:30:00Z'},'明早八点半提醒我休息')).ok)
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
  assert.equal(scheduled.length,1)
  assert.ok(scheduled[0].includes('find_stops'))
  assert.ok(!scheduled[0].some(name=>['flashbuy','respond_permission','web_search','fetch_url'].includes(name)))
  assert.deepEqual(r.snapshot().flashbuy.cartItems,[])
  assert.equal(r.permission,null)
  assert.equal(r.snapshot().navigation.status,'idle')
})

test('Foreground nearby food search is grounded in the menu and driver preferences. Current speech takes precedence',async t=>{
  const r=await open(t)
  const food=(preference,text)=>invoke(r,'food_preference',{action:'save',preference},text)
  assert.ok((await food('川菜','我爱吃川菜')).ok)
  const nearby=(text,query=r.profiles.food(r.driver))=>invoke(r,'navigation_search_place',{query,nearby:true},text)
  const original=await nearby('帮我看看附近有什么适合我口味的餐厅')
  assert.equal(original.query,'川菜')
  assert.deepEqual(original.places.map(p=>p.name),['辣子小馆'])
  assert.ok(original.places.every(p=>p.address&&p.distance>=0))
  const other=await nearby('今天想吃牛肉面','牛肉面')
  assert.equal(other.query,'牛肉面')
  assert.deepEqual(other.places.map(p=>p.name),['湖滨面馆'])
  const again=await nearby('找一家牛肉面','牛肉面')
  assert.deepEqual(again.places,other.places)
  assert.equal(r.profiles.food(r.driver),'川菜')
  assert.equal(r.plans.goals.size,0)
  assert.equal(r.snapshot().navigation.status,'idle')
  assert.ok((await food('面食','我最喜欢吃面食')).ok)
  const choices=await nearby('按我口味推荐附近餐厅')
  assert.equal(choices.places.length,2)
  const result=await invoke(r,'navigation_start',{destination:choices.places[1].name},'就去第二家')
  assert.ok(result.ok,result.content)
  assert.equal(r.snapshot().navigation.destination,choices.places[1].name)
})

test('A cuisine-only search keeps relevant menu constraints, including the ordering seen by the next turn',async t=>{
  const r=await open(t)
  assert.ok((await invoke(r,'food_preference',{action:'save',preference:'烧烤、不辣'},'我平时爱吃烧烤，但不吃辣')).ok)
  const search=(text,query)=>invoke(r,'navigation_search_place',{query,nearby:true},text)
  const match=await search('按我的口味找附近两家店',r.profiles.food(r.driver))
  assert.equal(match.query,'烧烤、不辣')
  assert.equal(match.places.length,2)
  assert.ok(match.places.every(p=>p.features.includes('不辣')&&match.content.includes(p.name)))
  assert.doesNotMatch(match.content,/老街烧烤/)
  assert.deepEqual(r.cockpit().地点候选,match.places.map(p=>p.name))
  assert.equal(r.snapshot().navigation.status,'idle')
  assert.ok((await invoke(r,'navigation_start',{destination:match.places[1].name},'就去第二家')).ok)
  assert.equal(r.snapshot().navigation.destination,match.places[1].name)
  const spicy=await search('今天想吃辣味烧烤','辣味烧烤')
  assert.deepEqual(spicy.places.map(p=>p.name),['老街烧烤'])
  const named=await invoke(r,'navigation_search_place',{query:'老街烧烤',nearby:true},'查一下老街烧烤的位置')
  assert.equal(named.places[0].name,'老街烧烤')
  assert.equal(r.profiles.food(r.driver),'烧烤、不辣')
})

test('More than three offers, natural selection on a preview and an explicit free-drive destination',async t=>{
  for(const preview of [true,false]){
    const r=await open(t,{planRun:simulatedResearch})
    if(preview)assert.ok((await invoke(r,'navigation_route_query',{destination:'青湾站'},'先看看去青湾站的路线')).ok)
    const request='对比沿途四家餐厅'
    const {taskId}=await invoke(r,'spawn_thinking',{objective:request},request)
    await r.plans.manager.wait(taskId)
    const result=r.plans.status(taskId)
    assert.equal(result.items.length,4)
    const rows=result.content.split('\n')
    assert.equal(rows.length,result.items.length)
    for(const [index,item] of result.items.entries())assert.ok(rows[index].includes(item.name))
    assert.doesNotMatch(result.content,/undefined/)
    const receipt=await invoke(r,'choose_stop',{index:4,mode:preview?'waypoint':'destination'},'就去第四家吧')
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
    const result=await invoke(a,'spawn_thinking',{objective:q},q)
    await a.plans.manager.wait(result.taskId)
  }finally{await a.close();profiles.close()}
  const next=new Profiles({root,persistent:true})
  const b=await open(t,{driver:'A',profiles:next})
  const c=await open(t,{driver:'B',profiles:next})
  try{
    const recall=(ride,query)=>invoke(ride,'recall',{query,limit:1,scope:'history'},'回顾之前的'+query)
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
