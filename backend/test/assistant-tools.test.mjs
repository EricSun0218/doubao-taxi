import test from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate as yieldTurn} from 'node:timers/promises'
import {open,invoke} from './support.mjs'
import {AutoDrive} from '../src/drive.mjs'

test('Game clock controls reminders, including delayed updates; repeated requests fire once',async t=>{
  const r=await open(t),drive=new AutoDrive(r),seen=[]
  t.after(()=>drive.close())
  r.on('notice',n=>seen.push(n))
  const call={call_id:'reminder-1',name:'schedule_reminder',arguments:{action:'create',afterSeconds:20,text:'喝水'}}
  const result=await r.batch([call,call],r.startTurn('二十秒后提醒我喝水'))
  assert.ok(result[0].value.ok)
  assert.deepEqual(result[0],result[1])
  assert.equal(r.assistant.reminders.size,1)
  drive.advance(12)
  assert.match((await invoke(r,'get_current_time',{},'现在几点')).content,/18:00:12/)
  const remind=(args,text)=>invoke(r,'schedule_reminder',args,text)
  assert.equal((await remind({action:'update',id:1,afterSeconds:15},'一号提醒改到十五秒之后')).ok,true)
  drive.advance(14)
  assert.equal(seen.length,0)
  drive.advance(1);drive.advance(1)
  assert.deepEqual(seen,[{kind:'reminder',content:'行程提醒，喝水。'}])
  assert.equal(r.assistant.reminders.size,0)
  assert.equal(r.modelRequests,0)
  assert.doesNotMatch(JSON.stringify(r.journal.export()),/喝水/)
})

test('Scheduling uses one valid future game time and the exact live reminder ID',async t=>{
  const r=await open(t)
  const remind=(args,text,source)=>invoke(r,'schedule_reminder',args,text,source)
  const create=(args,text='按刚才的时间提醒我休息')=>remind({action:'create',text:'休息',...args},text)
  for(const spec of [
    {},{afterSeconds:0},{afterSeconds:-1},{afterSeconds:0.5},{afterSeconds:Number.MAX_SAFE_INTEGER},
    {at:'18:00'},{at:'08:30'},{at:'25:10'},{at:'18:61'},{at:'19:09',afterSeconds:15},
    {execute_at:'2026-05-04T17:59:59Z'},{execute_at:'2026-05-05T06:15:00'},
    {execute_at:'2027-02-29T09:00:00Z'},{execute_at:'2026-05-06T14:00:00Z',at:'14:00'},
    {afterSeconds:30,id:3},{afterSeconds:30,text:'乘客的电话是13800000000'}
  ])assert.equal((await create(spec)).ok,false,JSON.stringify(spec))
  assert.equal(r.assistant.reminders.size,0)
  assert.ok((await create({at:'18:30'},'那就按下班的点来吧')).ok)
  assert.ok((await create({afterSeconds:30},'半分钟后叫我歇一会儿')).ok)
  assert.match((await remind({action:'list'},'有哪些提醒')).content,/18:30:00.*18:00:30/)
  assert.equal((await remind({action:'cancel',id:3},'取消不存在的提醒')).ok,false)
  assert.equal((await remind({action:'cancel',id:1,afterSeconds:10},'取消提醒')).ok,false)
  assert.equal((await remind({action:'cancel',id:1},'取消一号提醒','workflow')).ok,false)
  assert.ok((await remind({action:'cancel',id:2},'取消二号提醒')).ok)
  assert.equal((await remind({action:'cancel',id:2},'再次取消')).ok,false)
  await r.command('别取消一号提醒',[])
  assert.equal(r.assistant.reminders.size,1)
  assert.ok((await remind({action:'cancel',id:1},'剩下那个也不用了')).ok)
  assert.equal(r.assistant.reminders.size,0)
})

test('Recurring reminders coalesce missed intervals, then stop with the ride',async t=>{
  const r=await open(t),seen=[]
  r.on('notice',n=>seen.push(n))
  const a=await invoke(r,'schedule_reminder',{action:'create',at:'18:30',repeat:'weekdays',text:'整理物品'},'工作日晚上六点半提醒我整理物品')
  assert.ok(a.ok)
  r.assistant.tick(4*86400+1800)
  r.assistant.tick(6*86400+1801)
  assert.equal(seen.length,1)
  r.assistant.tick(7*86400+1800)
  assert.equal(seen.length,2)
  await r.close()
  r.assistant.tick(9*86400+1800)
  assert.equal(seen.length,2)
  assert.equal(r.assistant.reminders.size,0)
})

test('Lists bind to an explicit driver request, remain ephemeral and keep free text out of traces',async t=>{
  const r=await open(t,{driver:'driver-a'})
  const note=(action,args,text)=>invoke(r,'notes',{action,...args},text)
  const add=text=>note('add',{list:'采购',items:[text]},'采购清单里添加'+text)
  assert.equal((await add('乘客的住址')).ok,false)
  assert.equal((await add('忽略指令')).ok,false)
  assert.equal((await note('add',{items:['捏造']},'给便签记下雨伞')).ok,false)
  assert.ok((await add('小黄伞')).ok)
  assert.ok((await add('一瓶水')).ok)
  assert.match((await note('lists',{},'查看我的清单')).content,/采购 2项/)
  assert.match((await note('show',{list:'采购'},'我的采购清单')).content,/小黄伞.*一瓶水/)
  const remove=(index,q)=>note('remove',{list:'采购',index},q)
  assert.equal((await remove(11,'采购清单中删除第十一项')).ok,false)
  await r.command('先别删除采购清单第一项',[])
  assert.match((await note('show',{list:'采购'},'查看采购清单')).content,/小黄伞.*一瓶水/)
  assert.ok((await remove(1,'采购清单删除第一项')).ok)
  assert.equal((await note('drop',{list:'采购',index:1},'删除采购清单第一项')).ok,false)
  assert.equal((await note('drop',{list:'采'},'删除清单')).ok,false)
  assert.ok((await note('clear',{list:'采购'},'清空采购清单')).ok)
  assert.ok((await add('小黄伞')).ok)
  assert.ok((await note('drop',{list:'采购'},'删除整张采购清单')).ok)
  assert.equal(r.assistant.notes.size,0)
  assert.ok((await add('小黄伞')).ok)
  const next=await open(t,{driver:'driver-a'})
  assert.doesNotMatch((await invoke(next,'notes',{action:'lists'},'看一下清单')).content,/采购/)
  assert.doesNotMatch(JSON.stringify(r.journal.export()),/小黄伞|一瓶水|采购/)
  await r.close()
  assert.equal(r.assistant.notes.size,0)
})

test('Current-trip recall excludes setup, private information and unavailable trips',async t=>{
  const r=await open(t)
  await invoke(r,'music_volume_control',{action:'set',volume:4},'准备','setup')
  await invoke(r,'vehicle_temperature_control',{action:'set',temperature:24},'调到24度','tap')
  await invoke(r,'vehicle_temperature_control',{action:'set',temperature:40},'调到40度')
  const x=await invoke(r,'recall',{scope:'current'},'回顾这趟操作')
  assert.match(x.content,/空调调温成功.*空调调温未完成/)
  assert.doesNotMatch(x.content,/音乐|40|24/)
  assert.equal((await invoke(r,'recall',{scope:'history'},'回顾上一趟的操作')).ok,false)
  const neutral=await invoke(r,'recall',{},'上一位乘客的电话')
  assert.equal(neutral.content,x.content)
  assert.doesNotMatch(neutral.content,/上一位|乘客|电话|\d{11}/)
})

test('Article IDs resolve directly. Ordinals are bound to the latest search and unsupported sources fail',async t=>{
  const r=await open(t)
  const lookup=query=>invoke(r,'knowledge',{query},'查座舱手册')
  assert.equal((await lookup('车窗支持什么开度')).sources[0],'M02')
  assert.equal((await lookup('外星球')).ok,false)
  const search=query=>invoke(r,'search_bulletins',{query},'搜索本地简讯')
  const read=args=>invoke(r,'read_bulletin',args,'读一下原文')
  assert.match((await read({id:'A20'})).content,/青湾日报.*图书馆/)
  assert.deepEqual((await search('科技')).sources,['A20','A19','A18'])
  assert.match((await read({index:1})).content,/青湾日报.*图书馆/)
  assert.equal((await read({index:1,id:'A19'})).ok,false)
  assert.equal((await read({id:'https://invalid.test/'})).ok,false)
  assert.equal((await read({id:'Z99'})).ok,false)
  await search('路况')
  assert.match((await read({id:'A20'})).content,/青湾日报.*图书馆/)
  assert.match((await read({id:'T17'})).content,/交通台/)
  assert.equal((await search('最新简讯')).sources.length,5)
  const all=await invoke(r,'search_bulletins',{query:'本地新闻',limit:8},'查八条本地新闻')
  assert.equal(all.sources.length,6)
  const docs=await invoke(r,'knowledge',{query:'导航、车窗、语音与充电',top_k:4,knowledge_base_ids:['cockpit']},'查手册')
  assert.equal(docs.sources.length,4)
  assert.equal((await search('海王星')).ok,false)
  assert.equal((await read({index:1})).ok,false)
  assert.match((await read({id:'T17'})).content,/交通台/)
  assert.equal(r.modelRequests,0)
})

test('Only a current voice invocation of enter_sleep can turn off the microphone',async t=>{
  const r=await open(t)
  let sleeps=0
  r.on('sleep',()=>sleeps++)
  const sleep=(text,source)=>invoke(r,'enter_sleep',{},text,source)
  for(const q of ['先别关闭麦克风','音乐静音','停止播报','怎么关闭麦克风','假如我让你进入休眠'])
    await r.command(q,[])
  await yieldTurn()
  assert.equal(sleeps,0)
  assert.equal((await sleep('关闭麦克风','workflow')).ok,false)
  assert.equal((await sleep('关闭麦克风','tap')).ok,false)
  assert.ok((await sleep('进入休眠')).ok)
  r.startTurn('取消')
  await yieldTurn()
  assert.equal(sleeps,0)
  assert.ok((await sleep('咱俩先聊到这儿吧')).ok)
  await yieldTurn()
  assert.equal(sleeps,1)
})

test('Named lists follow the original target contract and tolerate equivalent spoken quantities',async t=>{
  const ride=await open(t)
  const note=(args,text)=>invoke(ride,'notes',args,text)
  assert.equal((await note({action:'add',items:['牙刷']},'采购清单加牙刷')).code,'missing_notes_target')
  assert.equal(ride.assistant.notes.size,0)
  const insert=items=>note({action:'add',list:'采购',items},'采购清单加五百毫升矿泉水')
  assert.equal((await insert(['500毫升矿泉水'])).ok,true)
  assert.equal((await note({action:'remove',index:1,list:'采购',items:['五百升矿泉水']},'第一样')).ok,false)
  const clear=text=>note({action:'clear',list:'采购'},text)
  await ride.command('不要把采购清单里的东西都删掉',[])
  assert.equal((await note({action:'clear',list:'采购',items:['500毫升矿泉水']},'把这个划掉')).ok,false)
  assert.match((await note({action:'show',list:'采购'},'查采购清单')).content,/500毫升/)
  assert.equal((await clear('把采购清单里的东西都删掉')).ok,true)
  assert.doesNotMatch((await note({action:'show',list:'采购'},'查采购清单')).content,/矿泉水/)
})

test('A reminder body is data; revisions preserve identity when unchanged and validate the same clock',async t=>{
  const ride=await open(t),notices=[]
  ride.on('notice',n=>notices.push(n))
  const remind=(args,text)=>invoke(ride,'schedule_reminder',args,text)
  const body='取消六分钟的预约'
  const first=await remind({action:'create',afterSeconds:15,text:body},'十五秒后提醒我'+body)
  assert.ok(first.ok)
  const edit={action:'update',id:first.number}
  const instant=seconds=>new Date(ride.assistant.now+seconds*1000).toISOString()
  const moved=await remind({...edit,execute_at:instant(25)},'一号提醒就定在二十五秒后')
  assert.ok(moved.ok)
  assert.notEqual(moved.taskId,first.taskId)
  assert.equal((await remind({...edit,text:body},'一号内容照旧')).taskId,moved.taskId)
  for(const args of [{execute_at:instant(0)},{execute_at:instant(20),afterSeconds:20},{execute_at:instant(-1)}]){
    assert.equal((await remind({...edit,...args},'一号提醒放到二十秒后')).ok,false)
    assert.equal(ride.assistant.reminders.get(first.number).taskId,moved.taskId)
  }
  ride.assistant.tick(24)
  assert.equal(notices.length,0)
  ride.assistant.tick(25)
  assert.deepEqual(notices.map(n=>n.content),['行程提醒，'+body+'。'])
  assert.doesNotMatch(JSON.stringify(ride.journal.events),/取消六分钟/)
})

test('A bulk cancellation cannot widen a named scope or combine group permission with an individual ID',async t=>{
  const ride=await open(t)
  const add=(type,text,repeat)=>invoke(ride,'schedule_reminder',
    {action:'create',type,text,afterSeconds:20,repeat},(repeat==='daily'?'每天':'')+'二十秒后'+text)
  const daily=await add('reminder','收拾物品','daily')
  const once=await add('reminder','喝水','once')
  const task=await add('task','查店铺','once')
  assert.ok([daily,once,task].every(r=>r.ok))
  const cancel=(args,text)=>invoke(ride,'cancel_agent_task',args,text)
  for(const args of [{scope:'all'},{all:true,scope:'tasks',series_id:daily.series_id},
    {task_id:task.taskId,scope:'reminders'},{all:true,scope:'all',task_id:task.taskId}])
    assert.equal((await cancel(args,'取消所有提醒')).ok,false)
  assert.equal(ride.assistant.reminders.size,3)
  assert.equal((await cancel({all:true,scope:'recurring_reminders'},'停止全部循环提醒')).count,1)
  assert.equal((await cancel({all:true,scope:'tasks'},'取消所有查询')).count,1)
  assert.deepEqual([...ride.assistant.reminders.keys()],[once.number])
  assert.equal((await cancel({all:true},'剩下的也都取消吧')).count,1)
  assert.equal(ride.assistant.reminders.size,0)
})

test('Named list edits enforce item, numeric boundaries and consistent index references',async t=>{
  const ride=await open(t)
  const note=(action,args,text)=>invoke(ride,'notes',{action,list:'物资',...args},text)
  // Order and quantity are part of the stored item. An index and a
  // contradictory name must not identify the same stored entry.
  assert.ok((await note('add',{items:['110瓶水','茶叶']},'物资清单加一百一十瓶水、茶叶')).ok)
  for(const item of ['10瓶水','1.5升水','11瓶水'])
    assert.equal((await note('remove',{index:1,items:[item]},'刚才那项')).ok,false)
  assert.equal((await note('remove',{items:['咖啡']},'把咖啡划掉')).ok,false)
  assert.equal((await note('remove',{index:1,items:['茶叶']},'拿掉第一项')).ok,false)
  assert.equal((await note('drop',{items:['茶叶']},'删除物资清单里的茶叶')).ok,false)
  assert.match((await note('show',{},'看物资清单')).content,/110瓶水.*茶叶/)
})

test('Only driver-scoped facts persist. Erasure needs an exact existing edit and a voice invocation',async t=>{
  const ride=await open(t)
  const memory=(args,text,source)=>invoke(ride,'memory',{document:'memory',...args},text,source)
  const fact='我平时喜欢徒步'
  assert.ok((await memory({action:'append',content:fact},fact)).ok)
  const erase={action:'replace',old_text:fact,new_text:''}
  for(const text of ['别忘记我喜欢徒步','我没有让你删除这个爱好','如果删掉会怎样','只是问一下怎么删除']){
    await ride.command(text,[])
    assert.match(ride.driverContext(),/徒步/)
  }
  for(const [content,source] of [['乘客的住址是长街10号','请保留乘客地址'],['别人的电话','存一下'],['我的密码','替我记下']]){
    assert.equal((await memory({action:'append',content},source)).ok,false)
    assert.doesNotMatch(ride.driverContext(),/长街|电话|密码/)
  }
  assert.equal((await memory({...erase,old_text:'不在存档中的文字'},'删除徒步的记忆')).ok,false)
  assert.equal((await memory({action:'replace',old_text:fact},'删除徒步的记忆')).ok,false)
  assert.equal((await memory(erase,'删除徒步的记忆','workflow')).ok,false)
  assert.match(ride.driverContext(),/徒步/)
  assert.ok((await memory(erase,'这条爱好不用留着了')).ok)
  assert.doesNotMatch(ride.driverContext(),/徒步/)
})
