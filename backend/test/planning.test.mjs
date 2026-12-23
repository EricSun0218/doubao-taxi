import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { open,invoke,simulatedResearch } from './support.mjs'
import { parseGoal,fixtureGoal } from './planning-fixtures.mjs'
import { research } from '../src/planning-evidence.mjs'
import { createWorld } from '../src/world.mjs'
import { bindInput } from '../src/voice-context.mjs'

const text='比较沿途咖啡店，到店开着，有停车位，绕路五分钟以内，先别加'
const plan=(r,request=text)=>invoke(r,'spawn_thinking',{objective:request},request)
const revise=(r,taskId,request='改成药店，其他不变')=>invoke(r,'update_agent_task',{task_id:taskId,instruction:request},request)
const choose=(r,index=2)=>invoke(r,'choose_stop',{index},'把第二家加入途经点')

test('Admission freezes recent speech and stores finished work locally without supplying unrelated history to another task',async t=>{
  const inputs=[]
  const r=await open(t,{town:false,planRun:async input=>{
    inputs.push(input)
    return simulatedResearch(input)
  }})
  const context=r.conversation,snapshots=[]
  const capture=r.plans.ops.conversationSnapshot
  r.plans.ops.conversationSnapshot=scope=>{
    const value=capture(scope)
    snapshots.push(value)
    return value
  }
  const heard=(id,utterance,text,receipts=[])=>context.complete({owner:{turn:bindInput({id},utterance),receipts},textChecked:true,text})
  heard('earlier','今天试着做了陶杯。','杯子是手拉坯的吗？')
  heard('private','请读一下邮件。','发件人想要简历。',[{tool:'game_mail',ok:true}])
  heard('private-text','我的电话号码是123456789。','这个号码请保密。')
  context.work.append('draft','修改语气','第一版草稿')
  context.history.record({...context.scope,id:'current',role:'user',turnId:String(r.turn+1),content:'本轮目标',source:'voice-user'})
  const {taskId}=await plan(r)
  heard('later','上次说错了，其实是碗。','还记得那只碗。')
  await r.plans.manager.wait(taskId)
  const first=JSON.stringify(snapshots[0])
  assert.ok(!('conversation' in inputs[0]))
  assert.deepEqual(inputs[0].dialogue,[])
  assert.match(first,/陶杯.*手拉坯/)
  assert.doesNotMatch(first,/本轮目标|草稿|简历|其实是碗|电话号码|123456789/)
  assert.deepEqual(inputs[0].history,[])
  const next=await plan(r,'看看本地新闻')
  await r.plans.manager.wait(next.taskId)
  const conversation=snapshots[1]
  const {history}=r.plans.history(taskId)
  assert.deepEqual(inputs[1].history,[])
  assert.match(JSON.stringify(conversation),/其实是碗/)
  assert.deepEqual(history.map(m=>m.role),['user','assistant'])
  assert.match(history[0].content,/咖啡店/)
  assert.equal(history[1].content,r.plans.status(taskId).content)
  assert.doesNotMatch(JSON.stringify(history),/陶杯|手拉坯|草稿|简历/)
  heard('long','试着讲个长故事','茶'.repeat(2800))
  const snapshot=context.snapshot()
  assert.ok(snapshot.truncated&&snapshot.messages.length===1)
  assert.ok(snapshot.messages[0].content.length<=2000)
  assert.doesNotMatch(JSON.stringify(r.journal.events),/陶杯|手拉坯|草稿|简历/)
  assert.equal(JSON.stringify(snapshots[0]),first)
  context.clear()
  assert.deepEqual(context.snapshot().messages,[])
  assert.deepEqual(r.plans.history(taskId).history,[])
  assert.deepEqual(context.work.messages('draft'),[])
})

test('One task, goal revisions, old result loses race and cannot write or notify',async t=>{
  const late=Promise.withResolvers(),started=Promise.withResolvers()
  const r=await open(t,{town:false,planRun:async input=>{
    if(fixtureGoal(input).kind==='咖啡店'){started.resolve();await late.promise}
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
  assert.equal((await choose(r,0)).code,'wrong_index')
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
test('Inspecting candidates stays read-only and an invalid selection never changes an active route',async t=>{
  const r=await open(t,{planRun:simulatedResearch})
  assert.ok((await invoke(r,'navigation_start',{destination:'青湾站'})).ok)
  const {taskId}=await plan(r)
  await r.plans.manager.wait(taskId)
  const select=text=>invoke(r,'choose_stop',{index:2},text)
  for(const question of ['第二家有车位吗？','第二家先不加，终点不变','选第二家还是第一家，终点不变？','只看看第二家，终点不变。']){
    const lookup=await invoke(r,'get_agent_task_status',{task_id:taskId},question)
    assert.equal(lookup.status,'completed')
    assert.deepEqual(r.snapshot().navigation.waypoints,[])
  }
  const stale=r.plans.status(taskId).items.length+1
  assert.equal((await invoke(r,'choose_stop',{taskId,index:stale},'选最后一家')).ok,false)
  assert.deepEqual(r.snapshot().navigation.waypoints,[])
  assert.ok((await select('选第 2 家夹道图经典，终点不变。')).ok)
  assert.deepEqual(r.snapshot().navigation.waypoints,['桥下咖啡'])
})
test('Queued update merges before dispatch, cancellation of queued work does not affect the running task',async t=>{
  const gate=Promise.withResolvers(),started=Promise.withResolvers(),actual=[]
  const r=await open(t,{parallel:1,planRun:async input=>{
    actual.push(fixtureGoal(input).kind)
    if(fixtureGoal(input).kind==='新闻'){started.resolve();await gate.promise}
    return simulatedResearch(input)
  }})
  const first=await plan(r,'帮我找三条科技新闻')
  await started.promise
  const second=await plan(r)
  const third=await plan(r,'比较沿途餐厅')
  assert.equal(r.plans.status(second.taskId).status,'queued')
  assert.equal((await revise(r,second.taskId)).ok,true)
  await invoke(r,'cancel_agent_task',{task_id:third.taskId},'取消查餐厅')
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
  const world=createWorld()
  const execution={signal:new AbortController().signal,isCurrent:()=>true}
  const tools=research({world,minutes:()=>1080,report:()=>{},execution})
  const verify=ids=>tools.verify({ids,outcome:'answer',content:ids.map(id=>world.quote(id,1080)?.name).join('，')||'无'}).items
  assert.throws(()=>verify([]),/unverified/)
  await assert.rejects(tools.dispatch('vehicle_temperature_control',{}),/readonly_scope/)
  const found=await tools.dispatch('find_stops',{...goal,query:goal.kind})
  await tools.dispatch('inspect_detours',{ids:['c1']})
  assert.throws(()=>verify(['c1']),/incomplete/)
  await tools.dispatch('inspect_detours',{ids:found.items.map(s=>s.id)})
  assert.throws(()=>verify(['c1','c1']),/unverified/)
  assert.throws(()=>verify(['c3','c4']),/constraint/)
  assert.throws(()=>verify(['c1','fake']),/unverified/)
  assert.deepEqual(verify(['c1','c2']).map(x=>x.id),['c1','c2'])
})
test('The configured task deadline is independent of foreground voice and tool deadlines',async t=>{
  const saved=process.env.AGENT_TIMEOUT_MS
  t.after(()=>{
    if(saved===undefined)delete process.env.AGENT_TIMEOUT_MS
    else process.env.AGENT_TIMEOUT_MS=saved
  })
  process.env.AGENT_TIMEOUT_MS='118000'
  const normal=await open(t)
  assert.equal(normal.plans.timeout,118000)
  const local=await open(t,{planTimeout:80})
  assert.equal(local.plans.timeout,80)
  process.env.AGENT_TIMEOUT_MS='2147483648'
  const invalid=await open(t)
  assert.equal(invalid.plans.timeout,300000)
  delete process.env.AGENT_TIMEOUT_MS
  assert.equal((await open(t)).plans.timeout,invalid.plans.timeout)
})

test('Timeout and cancellation discard late result without blocking foreground',async t=>{
  const r=await open(t,{planTimeout:30,planRun:async input=>{
    await sleep(70)
    return simulatedResearch(input)
  }})
  const notices=[]
  r.on('notice',n=>notices.push(n))
  const a=await plan(r),b=await plan(r,'推荐两家餐厅')
  assert.equal((await invoke(r,'cancel_agent_task',{task_id:b.taskId},'不用找餐厅了')).ok,true)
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
  await invoke(r,'food_preference',{action:'save',preference:'烧烤、不辣'},'我平时特别喜欢吃烧烤，不过不太能吃辣')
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

test('The ranked IDs and live detours are authoritative even with contradictory model prose',async t=>{
  const r=await open(t,{planRun:async input=>{
    const result=await simulatedResearch(input)
    result.content='桥下咖啡绕行九十分钟，青柠咖啡绕行六小时，另有沿江书局。都没车位也已关门。'
    return result
  }})
  const {taskId}=await plan(r)
  await r.plans.manager.wait(taskId)
  const task=r.plans.status(taskId)
  assert.equal(task.items.length,2)
  assert.ok(task.items[0].seconds<=task.items[1].seconds)
  assert.deepEqual(task.items.map(s=>s.id),['c1','c2'])
  for(const [index,item] of task.items.entries()){
    const live=r.plans.world.quote(item.id,r.plans.minutes())
    assert.deepEqual(item,live)
    const row=task.content.split('\n')[index]
    assert.ok(row.includes(item.name)&&row.includes(live.seconds+'秒'))
    assert.ok(live.parking&&live.open)
    assert.match(row,/有车位.*营业/)
  }
  assert.doesNotMatch(task.content,/九十分钟|六小时|沿江书局|没车位|关门/)
  assert.equal((await invoke(r,'get_agent_task_status',{task_id:taskId})).content,task.content)
  assert.equal(r.plans.history(taskId).history.at(-1).content,task.content)
})
