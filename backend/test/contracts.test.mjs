import test from 'node:test'
import assert from 'node:assert/strict'
import { open,invoke } from './support.mjs'
import { replay,projection } from '../src/trace.mjs'
import { corpus,surfaces,replayCorpus } from '../scripts/corpus.mjs'
import { definitions } from '../src/contracts.mjs'
import { voiceTools } from '../src/doubao.mjs'
import { town,pathBetween,project } from '../src/town.mjs'

test('DSH executor and reference state checkpoints including negative turns',async()=>{
  const result=await replayCorpus()
  assert.deepEqual(result.failures,[])
  assert.deepEqual([result.passed,result.turns,result.calls,result.noTool,result.checkpoints],[96,611,342,269,40])
})
test('All 46 direct-surface cases execute',async()=>{
  const result=await replayCorpus(surfaces)
  assert.equal(result.passed,46)
})
test('Original 38 domain functions and all explicit action variants are exercised',async t=>{
  const ride=await open(t,{town:false})
  const calls=corpus.flatMap(c=>c.expected_calls)
  const hit=new Set(calls.map(t=>t.name+':'+(t.arguments.action||'')))
  const tools=new Set(calls.map(t=>t.name))
  const variants=[
    ['vehicle_climate_control','stop',{},'ac',0],
    ['vehicle_climate_control','close',{},'ac',0],
    ['vehicle_temperature_control','increase',{zone:'rear'},'rearTemp',26],
    ...[['open',1],['tilt','tilt'],['stop','stopped'],['close',0]].map(([a,v])=>['vehicle_sunroof_control',a,{},'sunroof',v]),
    ['vehicle_comfort_control','close',{target:'seat_heater'},'seatHeating.driver',0],
    ['vehicle_light_control','close',{},'headlights',0],
    ['vehicle_charging_control','start',{},'charging',1],
    ['vehicle_charging_control','stop',{},'charging',0],
    ['vehicle_charging_control','max_range',{},'chargeLimit',100],
    ['vehicle_charging_control','standard',{},'chargeLimit',80],
    ['vehicle_charging_control','add_schedule',{schedule:{id:'x',time:'21:30'}},'chargeSchedules.0.time','21:30'],
    ['vehicle_charging_control','set_scheduled',{schedule:{id:'x',time:'22:30'}},'chargeSchedules.0.time','22:30'],
    ['vehicle_charging_control','remove_schedule',{scheduleId:'x'},'chargeSchedules.length',0],
    ['music_volume_control','unmute',{},'muted',false],
    ['music_favorite_control','add',{},'favoriteIds.length',1],
    ['music_favorite_control','previous',{},'favoriteIds.length',1],
    ['music_favorite_control','toggle',{},'favoriteIds.length',0],
    ['music_favorite_control','add',{},'favoriteIds.length',1],
    ['music_favorite_control','remove',{},'favoriteIds.length',0],
  ]
  for(const [name,action,args,path,want] of variants){
    const result=await invoke(ride,name,{action,...args},name==='vehicle_charging_control'&&action==='start'?'开始充电':'操作')
    assert.ok(result.ok,name+action+' '+result.content)
    const state=ride.snapshot()[name.split('_')[0]]
    assert.equal(path.split('.').reduce((v,k)=>v[k],state),want)
    hit.add(name+':'+action)
  }
  for(const [action,args,status] of [
    ['view_menu',{},'menu'],
    ['view_cart',{},'cart'],
    ['add_to_cart',{itemId:'latte'},'awaiting_confirm'],
    ['update_cart',{itemId:'latte',quantity:2},'cart_updated'],
    ['preview_order',{},'awaiting_confirm'],
    ['cancel_order',{},'cancelled'],
    ['add_to_cart',{itemId:'latte',quantity:2},'awaiting_confirm'],
    ['confirm_order',{},'completed']
  ]){
    const at=ride.journal.seq
    const before=ride.snapshot().flashbuy
    if(action==='confirm_order')assert.ok(ride.currentQuote(ride.permission.id))
    const text={cancel_order:'取消这单',confirm_order:'确认下单'}[action]||'点单'
    const result=action==='confirm_order'?await invoke(ride,'respond_permission',{decision:'approve'},text):
      action==='view_menu'?await invoke(ride,action,args,text):await invoke(ride,'flashbuy',{action,...args},text)
    assert.ok(result.ok,result.content)
    const cart=ride.snapshot().flashbuy
    if(action==='view_menu'||action==='view_cart'){
      assert.equal(result.status,status)
      assert.deepEqual(cart,before)
      if(action==='view_menu')assert.ok(result.items.some(p=>p.id==='latte'))
      else assert.deepEqual(result.cart,[])
    }else if(action==='update_cart'){
      const transitions=ride.journal.events.filter(e=>e.seq>at&&e.type==='state'&&e.delta.order).map(e=>e.delta.order)
      assert.deepEqual(transitions,[status,'awaiting_confirm'])
      assert.equal(cart.status,'awaiting_confirm')
      assert.equal(cart.preview.items[0].quantity,2)
      assert.equal(cart.preview.total,36)
      assert.equal(cart.order,null)
    }else assert.equal(cart.status,status)
    if(cart.preview){
      assert.ok(ride.currentQuote(result.quoteId))
      assert.equal(result.total,cart.preview.total)
    }else assert.equal(ride.permission,null)
    hit.add(action==='view_menu'?action:'flashbuy:'+action)
  }
  const submitted=ride.snapshot().flashbuy.order
  assert.equal(submitted.total,36)
  assert.equal((await invoke(ride,'respond_permission',{decision:'approve'},'确认下单')).code,'no_permission')
  assert.equal((await invoke(ride,'flashbuy',{action:'cancel_order'},'取消这单')).ok,false)
  assert.deepEqual(ride.snapshot().flashbuy.order,submitted)
  tools.add('flashbuy')
  const extra=['custom_skill_list','custom_skill_create','custom_skill_load']
  const def=definitions.slice(0,38)
  assert.equal(def.length,38)
  assert.deepEqual(def.filter(d=>!tools.has(d.name)).map(d=>d.name),extra)
  const all=def.flatMap(d=>(d.inputSchema.properties.action?.enum||[]).map(a=>d.name+':'+a))
  all.push(definitions.find(t=>t.name==='view_menu').name)
  assert.equal(all.length,54)
  assert.deepEqual(all.filter(a=>!hit.has(a)),[])
})
test('One native batch, independent failures, follow-up inherits rear not driver, no planner calls',async t=>{
  const r=await open(t)
  const results=await r.command('后排24度，小两格，顺路去不存在的地方',[
    ['vehicle_temperature_control',{zone:'rear',action:'set',temperature:24}],
    ['music_volume_control',{action:'decrease',delta:2}],
    ['navigation_add_waypoint',{waypoint:'不存在的地方'}]
  ])
  assert.deepEqual(results.map(x=>x.ok),[true,true,false])
  assert.equal(r.snapshot().navigation.status,'idle')
  assert.equal(r.cockpit().最近一次成功调温,'rear')
  await invoke(r,'vehicle_temperature_control',{action:'decrease',zone:'rear'},'再低一度')
  const {vehicle:v,music:m}=r.snapshot()
  assert.deepEqual([v.rearTemp,v.acTemp,v.passengerTemp,m.volume],[23,25,25,3])
  assert.equal(r.modelRequests,0)
  assert.deepEqual(replay(r.journal.export()).state,projection(r.snapshot()))
  assert.equal(replay(r.journal.export()).steps.length,4)
  assert.equal(r.journal.events.filter(e=>e.type==='tool.batch').length,2)
})
test('Idempotent repeat, changed duplicate, unknown function, stale turn, bad JSON, enum and scalar bounds',async t=>{
  const r=await open(t)
  const a=r.startTurn('音量降低两格')
  const c={call_id:'once',name:'music_volume_control',arguments:{action:'decrease',delta:2}}
  const [x,y]=await Promise.all([r.batch([c],a),r.batch([c],a)])
  assert.deepEqual(x,y)
  assert.equal(r.snapshot().music.volume,3)
  const bad=await r.batch([{...c,arguments:{action:'increase'}},{...c,call_id:'u',name:'shell'},
    {...c,call_id:'b',arguments:'{'},{...c,call_id:'x',arguments:{action:'increase',bogus:123}},
    {...c,call_id:'v',arguments:{action:'set',volume:12}},
    {...c,call_id:'n',name:'navigation_set_route_strategy',arguments:{strategy:88}}])
  assert.equal(bad.length,6)
  assert.ok(bad.every(b=>!b.value.ok),JSON.stringify(bad))
  assert.equal(r.snapshot().music.volume,3)
  r.startTurn('不用了')
  assert.equal((await r.batch([{...c,call_id:'late'}],a))[0].value.code,'stale_turn')
  const schema=r.harness.schemas.find(d=>d.name==='navigation_set_route_strategy')
  assert.equal(voiceTools([schema])[0].parameters.properties.strategy.enum,undefined)
  assert.ok(schema.parameters.properties.strategy.enum.includes(13))
})
test('Four requests commit separately, four waypoints in order, read-only detour preview',async t=>{
  const ride=await open(t)
  const response=await ride.command('打开后窗，空调22度，打开大灯，音量6',[
    ['vehicle_window_control',{action:'open',window:'rear'}],['vehicle_temperature_control',{action:'set',temperature:22}],
    ['vehicle_light_control',{action:'open'}],['music_volume_control',{action:'set',volume:6}]])
  assert.ok(response.every(x=>x.ok))
  const {vehicle:v,music:m}=ride.snapshot()
  assert.deepEqual([v.windowRL,v.windowRR,v.windowFL,v.acTemp,v.headlights,m.volume],[1,1,0,22,1,6])
  const waypoints=['河畔咖啡','月湖公园','风车广场','青湾图书馆']
  assert.ok((await invoke(ride,'navigation_start',{destination:'青湾站',waypoints})).ok)
  const active=ride.snapshot().navigation
  assert.deepEqual(active.waypoints,waypoints)
  assert.equal(active.route.legs.length,5)
  assert.ok((await invoke(ride,'navigation_route_query',{destination:'镇医院'},'先只查一下，不要改路线')).ok)
  assert.deepEqual(ride.snapshot().navigation,active)
  assert.equal(ride.preview.destination,'镇医院')
  const frozen=ride.startTurn('去镇医院')
  ride.startTurn('先别导航')
  const [{value}]=await ride.batch([{name:'navigation_start',call_id:'superseded',arguments:{destination:'镇医院'}}],frozen)
  assert.equal(value.code,'stale_turn')
  assert.deepEqual(ride.snapshot().navigation,active)
  await invoke(ride,'navigation_set_route_strategy',{strategy:5},'切换路线偏好','tap')
  assert.match((await invoke(ride,'trip_status')).content,/不走高速/)
})
test('A slow route lookup cannot write after a newer request takes ownership',async t=>{
  const r=await open(t)
  await invoke(r,'navigation_start',{destination:'青湾站'})
  const old=structuredClone(r.snapshot().navigation)
  const found=Promise.withResolvers(),resume=Promise.withResolvers()
  const route=r.world.services.drivingRoute
  r.world.services.drivingRoute=async(...args)=>{
    found.resolve()
    await resume.promise
    return route(...args)
  }
  const pending=invoke(r,'navigation_change_destination',{destination:'青湾图书馆'},'改到图书馆')
  await found.promise
  r.startTurn('不用换了')
  resume.resolve()
  const answer=await pending
  assert.equal(answer.ok,false)
  assert.deepEqual(r.snapshot().navigation,old)
  assert.equal(r.routeVersion,1)
  assert.ok(r.journal.events.some(e=>e.type==='tool.result'&&e.code==='stale_turn'))
})
test('All 240 directed town trips use only registered streets',()=>{
  let runs=0
  for(const a of town.places)for(const b of town.places)if(a!==b){
    const path=pathBetween(a.node,b.node)
    assert.ok(path && path.distance>0)
    assert.equal(path.path[0],a.node)
    assert.equal(path.path.at(-1),b.node)
    for(const step of path.steps)assert.ok(town.roads[step.road])
    runs++
  }
  assert.equal(runs,240)
  assert.equal(new Set(town.nodes.map((_,i)=>project(i))).size,town.nodes.length)
})

test('The front end delegates cart preparation and directly decides whether to submit the current order',async t=>{
  const ride=await open(t)
  const schemas=ride.harness.schemas
  const action=tools=>tools.find(s=>s.name==='flashbuy').parameters.properties
  const original=action(schemas),visible=voiceTools(schemas)
  assert.ok(visible.some(t=>t.name==='view_menu'))
  assert.ok(!original.action.enum.includes('confirm_order'))
  for(const key of ['confirmed','query','category','address'])assert.ok(!Object.hasOwn(original,key))
  assert.ok(!visible.some(t=>t.name==='flashbuy'))
  for(const name of ['spawn_thinking','update_agent_task']){
    const {parameters}=visible.find(t=>t.name===name)
    assert.deepEqual(parameters.properties.access.enum.toSorted(),['local','web'])
    assert.ok(!parameters.required.includes('access'))
  }
  const {parameters}=visible.find(t=>t.name==='respond_permission')
  assert.deepEqual(parameters.required,['decision'])
  assert.deepEqual(parameters.properties.decision.enum.toSorted(),['approve','deny'])
})
