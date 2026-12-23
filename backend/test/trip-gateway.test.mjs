import test from 'node:test'
import assert from 'node:assert/strict'
import {open,invoke,simulatedResearch} from './support.mjs'

test('The read-only cockpit library ranks excerpt content and hands out only game source IDs',async t=>{
  const r=await open(t)
  const knowledge=(query,ids)=>invoke(r,'knowledge',{query,top_k:1,knowledge_base_ids:ids},'查一下手册')
  const hit=await knowledge('如何保存有名字的工作流',['cockpit'])
  assert.deepEqual(hit.sources,['M09'])
  assert.match(hit.content,/温度跨过阈值/)
  assert.equal((await knowledge('车窗',['other'])).ok,false)
  const search=query=>invoke(r,'search_bulletins',{query,limit:1},'查一下简讯')
  for(const [q,id] of [['语音检索','A20'],['东向施工','T17'],['公开课','A19'],['停车场','C19']]){
    const answer=await search(q)
    assert.deepEqual(answer.sources,[id])
    const page=await invoke(r,'read_bulletin',{index:1},'读第一条')
    assert.deepEqual(page.sources,[id])
    assert.doesNotMatch(JSON.stringify([answer,page]),/https?:|\.invalid/)
  }
  assert.equal((await invoke(r,'read_bulletin',{id:'https://qingwan.invalid/A20'},'读这个地址')).ok,false)
  assert.equal(r.modelRequests,0)
})

test('The simulated clock drives a single task series. Cancel series removes its next occurrence only',async t=>{
  const r=await open(t),alerts=[]
  r.on('notice',n=>alerts.push(n.content))
  const daily=await invoke(r,'schedule_reminder',{action:'create',afterSeconds:10,text:'喝水',repeat:'daily'},'每天十秒后提醒我喝水')
  const once=await invoke(r,'schedule_reminder',{action:'create',afterSeconds:30,text:'整理行李'},'三十秒后提醒我整理行李')
  assert.ok(daily.series_id&&once.taskId)
  assert.equal(r.assistant.scheduler.scheduler.timer,null)
  r.assistant.tick(10)
  assert.deepEqual(alerts,['行程提醒，喝水。'])
  const list=await invoke(r,'get_agent_task_status',{list_all:true},'看看这趟的全部任务')
  assert.ok(list.tasks.some(x=>x.status==='scheduled'&&x.series_id===daily.series_id&&x.taskId!==daily.taskId))
  assert.doesNotMatch(JSON.stringify(list),/喝水|整理行李/)
  const cancel=(args,source)=>invoke(r,'cancel_agent_task',args,'就到这一回吧',source)
  await r.command('别取消一号循环提醒',[])
  assert.equal((await cancel({series_id:daily.series_id},'workflow')).ok,false)
  assert.equal((await cancel({series_id:'unknown'})).ok,false)
  assert.equal((await cancel({series_id:daily.series_id,task_id:once.taskId})).ok,false)
  assert.equal(r.assistant.reminders.size,2)
  assert.equal((await cancel({series_id:daily.series_id})).ok,true)
  r.assistant.tick(86460)
  assert.deepEqual(alerts,['行程提醒，喝水。','行程提醒，整理行李。'])
  assert.equal(r.assistant.reminders.size,0)
  assert.doesNotMatch(JSON.stringify(r.journal.export()),/喝水|整理行李/)
})

test('Cancellation applies to currently cancellable work in this ride and cannot widen a single request',async t=>{
  const r=await open(t,{planRun:({signal})=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true}))})
  const plan=await invoke(r,'spawn_thinking',{objective:'查咖啡店'},'帮我查咖啡店')
  const reminder=await invoke(r,'schedule_reminder',{action:'create',afterSeconds:30,text:'看表'},'三十秒后提醒我看表')
  assert.notEqual(plan.taskId,reminder.taskId)
  const cancel=(args,source)=>invoke(r,'cancel_agent_task',{all:true,...args},'取消全部后台工作和提醒',source)
  assert.equal((await cancel({task_id:reminder.taskId,scope:'all'})).ok,false)
  assert.equal((await cancel({scope:'all'},'workflow')).ok,false)
  await r.command('不要取消全部',[])
  assert.equal(r.assistant.reminders.size,1)
  assert.equal((await cancel({})).count,2)
  assert.equal(r.plans.status(plan.taskId).status,'cancelled')
  assert.equal(r.assistant.reminders.size,0)
  const next=await open(t)
  assert.deepEqual((await invoke(next,'get_agent_task_status',{list_all:true},'查看所有任务')).tasks,[])
})

test('Timed search keeps its original ID through queue, simulated research, status and grounded results',async t=>{
  const r=await open(t,{planRun:simulatedResearch})
  const create=await invoke(r,'schedule_reminder',{action:'create',type:'task',afterSeconds:5,text:'查两家咖啡店'},'五秒后查两家咖啡店并告诉我')
  const status=()=>invoke(r,'get_agent_task_status',{task_id:create.taskId},'这项查到哪了')
  const waiting=await status()
  assert.equal(waiting.status,'scheduled')
  assert.match(waiting.content,/18:00:05/)
  r.assistant.tick(5)
  assert.equal(r.plans.latest,create.taskId)
  await r.plans.manager.wait(create.taskId)
  assert.equal((await status()).status,'completed')
  assert.equal(r.plans.status(create.taskId).items.length,2)
  const list=await invoke(r,'get_agent_task_status',{list_all:true},'查看全部任务')
  assert.equal(list.tasks.length,1)
  assert.equal(list.tasks[0].taskId,create.taskId)
})

test('Scoped cancellation does not cross between searches and reminders, even with all=true',async t=>{
  const r=await open(t)
  const add=(text,type)=>invoke(r,'schedule_reminder',{action:'create',type,afterSeconds:3,text},'三秒后'+text)
  const search=await add('查咖啡店','task')
  const alert=await add('喝水','reminder')
  assert.ok(search.ok&&alert.ok)
  assert.equal((await invoke(r,'cancel_agent_task',{all:true,scope:'reminders'},'取消所有提醒')).count,1)
  assert.equal((await invoke(r,'get_agent_task_status',{task_id:alert.taskId},'提醒还在吗')).status,'cancelled')
  assert.equal((await invoke(r,'get_agent_task_status',{task_id:search.taskId},'查询还在吗')).status,'scheduled')
  for(const args of [{task_id:alert.taskId},{task_id:search.taskId,series_id:'unknown'},{task_id:search.taskId,scope:'reminders'}])
    assert.equal((await invoke(r,'cancel_agent_task',args,'处理这一项')).ok,false)
  await r.command('先不要删掉一号提醒',[])
  assert.equal((await invoke(r,'get_agent_task_status',{task_id:search.taskId},'查询还在吗')).status,'scheduled')
  assert.equal((await invoke(r,'cancel_agent_task',{task_id:search.taskId},'取消一号提醒')).ok,true)
  r.assistant.tick(10)
  assert.equal(r.plans.goals.size,0)
  assert.equal(r.assistant.reminders.size,0)
})

test('Series cancellation aborts an in-progress scheduled lookup and prevents its next occurrence',async t=>{
  const started=Promise.withResolvers()
  const r=await open(t,{planRun:({signal})=>{
    started.resolve(signal)
    return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))
  }})
  const delivered=[]
  r.on('notice',n=>delivered.push(n))
  const created=await invoke(r,'schedule_reminder',{action:'create',type:'task',afterSeconds:5,text:'查咖啡店',repeat:'daily'},'每天五秒后查咖啡店')
  r.assistant.tick(5)
  const signal=await started.promise
  assert.equal(r.plans.status(created.taskId).status,'running')
  assert.equal((await invoke(r,'cancel_agent_task',{series_id:created.series_id},'停止一号循环提醒')).count,2)
  assert.equal(signal.aborted,true)
  assert.equal(r.plans.status(created.taskId).status,'cancelled')
  r.assistant.tick(86410)
  assert.equal(r.assistant.reminders.size,0)
  assert.equal(r.plans.goals.size,1)
  assert.deepEqual(delivered,[])
})

test('A background news digest shares sources but cannot replace the foreground result list',async t=>{
  const r=await open(t,{planRun:simulatedResearch})
  const search=async query=>(await invoke(r,'search_bulletins',{query},'查'+query)).sources
  const expected=await search('科技')
  assert.deepEqual(expected,['A20','A19','A18'])
  const driver=await search('东向施工')
  const {taskId}=await invoke(r,'spawn_thinking',{objective:'整理三条科技新闻'},'给我整理三条科技新闻')
  await r.plans.manager.wait(taskId)
  const digest=r.plans.status(taskId)
  assert.deepEqual(digest.items.map(item=>item.id),expected)
  assert.deepEqual((await invoke(r,'read_bulletin',{index:1},'刚才搜索的第一条')).sources,driver)
  assert.doesNotMatch(JSON.stringify(digest),/https?:|\.invalid/)
})

test('Retrieval matrix covers each manual and bulletin by its heading and by an excerpt, plus unknown subjects',async t=>{
  const r=await open(t)
  const cases=[
    ['空调','副驾和后排','M01'],
    ['车窗','可以指定开几成','M02'],
    ['途经','设置终点后可以怎么走','M03'],
    ['后备箱','安全停车后','M04'],
    ['购物车','修改数量要重新确认吗','M05'],
    ['麦克风','如何关闭话筒','M06'],
    ['音乐','媒体有零到十一档吗','M07'],
    ['记忆','本趟有效','M08'],
    ['技能','温度跨过阈值','M09'],
    ['图书馆','语音检索','A20'],
    ['机器人','公开课','A19'],
    ['调度','城西园区','A18'],
    ['交通','东向施工','T17'],
    ['天气','湖滨','W18'],
    ['灯光秀','停车场','C19']
  ]
  for(const [heading,excerpt,id] of cases){
    const tool=id.startsWith('M')?'knowledge':'search_bulletins'
    for(const query of [heading,excerpt]){
      const result=await invoke(r,tool,{query},query)
      assert.equal(result.sources?.[0],id,query)
    }
  }
  for(const [tool,query] of [
    ['knowledge','发票抬头'],
    ['knowledge','轮胎花纹'],
    ['search_bulletins','航天发射'],
    ['search_bulletins','跨国航班']
  ]){
    const miss=await invoke(r,tool,{query},query)
    assert.equal(miss.code,'no_results',query)
  }
  assert.equal(r.modelRequests,0)
})
