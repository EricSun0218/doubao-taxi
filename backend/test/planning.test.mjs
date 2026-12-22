import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { open,invoke,simulatedResearch } from './support.mjs'
import { parseGoal,research } from '../src/planning.mjs'
import { createWorld } from '../src/world.mjs'

const text='比较沿途咖啡店，到店开着，有停车位，绕路五分钟以内，先别加'
const plan=(r,request=text)=>invoke(r,'plan_trip',{request},request)
const revise=(r,taskId,request='改成药店，其他不变')=>invoke(r,'update_plan',{taskId,request},request)
const choose=(r,index=2)=>invoke(r,'choose_stop',{index},'把第二家加入途经点')

test('One task, goal revisions, old result loses race and cannot write or notify',async t=>{
  const late=Promise.withResolvers(),started=Promise.withResolvers()
  const r=await open(t,{town:false,planRun:async input=>{
    if(input.goal.kind==='咖啡店'){started.resolve();await late.promise}
    return simulatedResearch(input)
  }})
  const notices=[]
  r.on('notice',n=>notices.push(n))
  assert.ok((await invoke(r,'navigation_start',{destination:'机场'})).ok)
  const nav=r.snapshot().navigation
  const {taskId}=await plan(r)
  await started.promise
  const pause=await invoke(r,'music_pause',{},'先别说了，继续找，音乐暂停')
  assert.ok(pause.ok)
  assert.equal(r.plans.status(taskId).status,'running')
  const result=await revise(r,taskId)
  assert.equal(result.taskId,taskId)
  await r.plans.manager.wait(taskId)
  late.resolve()
  await sleep(5)
  assert.equal(notices.length,1)
  assert.deepEqual(notices[0].items.map(x=>x.id),['p1','p2'])
  assert.equal(notices[0].rev,2)
  const {goal}=r.plans.goals.get(taskId)
  assert.deepEqual([goal.parking,goal.maxSeconds,goal.open,goal.kind],[true,300,true,'药店'])
  assert.equal(r.plans.isCurrent({id:taskId,rev:1}),false)
  assert.equal(r.plans.select(taskId,1,1),null)
  assert.deepEqual(r.snapshot().navigation,nav)
  assert.equal((await choose(r,1)).code,'wrong_index')
  r.world.traffic.set('p2',121)
  assert.equal((await choose(r)).code,'constraint_changed')
  assert.deepEqual(r.snapshot().navigation,nav)
  r.world.traffic.set('p2',120)
  assert.ok((await choose(r)).ok)
  assert.deepEqual(r.snapshot().navigation.waypoints,['长青药房'])
  assert.equal((await choose(r)).ok,false)
  assert.deepEqual(r.snapshot().navigation.waypoints,['长青药房'])
  assert.deepEqual(r.journal.events.filter(e=>e.type==='route.recheck').map(x=>x.seconds),[301,300])
})
test('Selection needs an explicit travel intent, handles noisy middle words, checks the ordinal and honors a refusal',async t=>{
  const r=await open(t,{planRun:simulatedResearch})
  assert.ok((await invoke(r,'navigation_start',{destination:'青湾站'})).ok)
  const {taskId}=await plan(r)
  await r.plans.manager.wait(taskId)
  const select=text=>invoke(r,'choose_stop',{index:2},text)
  for(const question of ['第二家有车位吗？','第二家先不加，终点不变','选第二家还是第一家，终点不变？','只看看第二家，终点不变。']){
    assert.equal((await select(question)).code,'no_consent')
    assert.deepEqual(r.snapshot().navigation.waypoints,[])
  }
  assert.equal((await select('选第一家，终点不变')).code,'wrong_index')
  assert.ok((await select('选第 2 家夹道图经典，终点不变。')).ok)
  assert.deepEqual(r.snapshot().navigation.waypoints,['桥下咖啡'])
})
test('Queued update merges before dispatch, cancellation of queued work does not affect the running task',async t=>{
  const gate=Promise.withResolvers(),started=Promise.withResolvers(),actual=[]
  const r=await open(t,{parallel:1,planRun:async input=>{
    actual.push(input.goal.kind)
    if(input.goal.kind==='新闻'){started.resolve();await gate.promise}
    return simulatedResearch(input)
  }})
  const first=await plan(r,'帮我找三条科技新闻')
  await started.promise
  const second=await plan(r)
  const third=await plan(r,'比较沿途餐厅')
  assert.equal(r.plans.status(second.taskId).status,'queued')
  assert.equal((await revise(r,second.taskId)).ok,true)
  await invoke(r,'cancel_plan',{taskId:third.taskId},'取消查餐厅')
  gate.resolve()
  await Promise.all([first,second].map(e=>r.plans.manager.wait(e.taskId)))
  assert.deepEqual(actual,['新闻','药店'])
  assert.equal(r.plans.status(third.taskId).status,'cancelled')
  assert.equal(r.plans.status(second.taskId).kind,'药店')
  assert.ok(r.plans.status(first.taskId).items.every(b=>b.source&&b.at))
})
test('Completed work can be revised and previous ordinal is immediately invalid',async t=>{
  const r=await open(t,{town:false,planRun:simulatedResearch})
  const {taskId}=await plan(r)
  await r.plans.manager.wait(taskId)
  assert.equal(r.plans.status(taskId).items[1].id,'c2')
  const res=await revise(r,taskId)
  assert.ok(res.ok,res.content)
  await r.plans.manager.wait(taskId)
  assert.equal(r.plans.status(taskId).items[1].id,'p2')
  assert.equal(r.plans.select(taskId,2,1),null)
})
test('Read-only child must supply retrievable verified IDs, enforce freshness, avoid invented or incomplete claims', async()=>{
  const goal=parseGoal(text)
  const tools=research(goal,createWorld(),()=>1080,()=>{})
  assert.throws(()=>tools.verify([]),/unverified/)
  await assert.rejects(tools.dispatch('vehicle_temperature_control',{}),/readonly_scope/)
  const found=await tools.dispatch('find_stops',{})
  await tools.dispatch('inspect_detours',{ids:['c1']})
  assert.throws(()=>tools.verify(['c1']),/incomplete/)
  await tools.dispatch('inspect_detours',{ids:found.items.map(s=>s.id)})
  assert.throws(()=>tools.verify(['c1','c1']),/unverified/)
  assert.throws(()=>tools.verify(['c3','c4']),/constraint/)
  assert.throws(()=>tools.verify(['c1','fake']),/unverified/)
  assert.deepEqual(tools.verify(['c1','c2']).map(x=>x.id),['c1','c2'])
})
test('Timeout and cancellation discard late result without blocking foreground',async t=>{
  const r=await open(t,{planTimeout:30,planRun:async input=>{
    await sleep(70)
    return simulatedResearch(input)
  }})
  const notices=[]
  r.on('notice',n=>notices.push(n))
  const a=await plan(r),b=await plan(r,'推荐两家餐厅')
  assert.equal((await invoke(r,'cancel_plan',{taskId:b.taskId},'不用找餐厅了')).ok,true)
  assert.equal((await invoke(r,'vehicle_light_control',{action:'open'})).ok,true)
  await sleep(90)
  assert.equal(r.plans.status(a.taskId).status,'failed')
  assert.equal(r.plans.status(b.taskId).status,'cancelled')
  assert.equal(notices.length,1)
  assert.equal(notices[0].items.length,0)
  assert.equal(r.snapshot().navigation.destination,null)
})
test('Food preferences filter a restaurant recommendation without changing the route',async t=>{
  const r=await open(t,{planRun:simulatedResearch})
  await invoke(r,'food_preference',{action:'save'},'我平时特别喜欢吃烧烤，不过不太能吃辣')
  const {taskId}=await plan(r,'推荐附近适合我口味的餐厅，先不用导航')
  await r.plans.manager.wait(taskId)
  const result=r.plans.status(taskId)
  assert.equal(result.items.length,2)
  assert.ok(result.items.every(s=>s.features.includes('烧烤')&&s.features.includes('不辣')))
  assert.equal(r.snapshot().navigation.status,'idle')
})

test('A corrected count and time replace only those constraints, including compound time expressions',()=>{
  const three=parseGoal('比较三家咖啡店，要有停车位，到店还营业，绕行十二分钟内')
  assert.equal(three.count,3)
  assert.equal(three.maxSeconds,720)
  const two=parseGoal('改成两家药店，不超过三分二十秒',three)
  assert.equal(two.kind,'药店')
  assert.deepEqual([two.count,two.maxSeconds,two.open,two.parking],[2,200,true,true])
  const one=parseGoal('只要一家，五分半，不要求停车，其他不变',two)
  assert.deepEqual([one.count,one.maxSeconds,one.open,one.parking],[1,330,true,false])
  assert.equal(parseGoal('半分钟以内',one).maxSeconds,30)
  assert.equal(parseGoal('再看看第二家',one).count,1)
  assert.equal(parseGoal('帮我找两条科技新闻').count,2)
  assert.equal(parseGoal('两家餐厅，限 4 分钟 30 秒').maxSeconds,270)
})

test('Results are ordered by verified detour and the spoken duration matches the exact screen value',async t=>{
  const r=await open(t,{planRun:async input=>(await simulatedResearch(input)).reverse()})
  const {taskId}=await plan(r)
  await r.plans.manager.wait(taskId)
  const task=r.plans.status(taskId)
  assert.equal(task.items.length,2)
  assert.ok(task.items[0].seconds<=task.items[1].seconds)
  for(const item of task.items){
    assert.ok(task.content.includes(item.name))
    const m=Math.floor(item.seconds/60),s=item.seconds%60
    assert.ok(task.content.includes(s?m+'分'+s+'秒':m+'分钟'))
  }
  assert.match(task.content,/第一家.*第二家.*有车位.*营业/)
})
