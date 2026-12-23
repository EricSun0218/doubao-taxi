import {TripScheduler,scheduledTime} from './trip-scheduler.mjs'
import {TripReference} from './trip-reference.mjs'
import {SESSION_DIGEST_LIMITS} from '../vendor/qaa/server/src/conversation/session-digest.mjs'
import {fail,ok} from './contracts.mjs'
import {privateDriverData,sameItem} from './evidence.mjs'
import {FrontendNotesStore} from '../vendor/qaa/server/src/conversation/frontend-notes.mjs'
import {personalToolHandlers} from '../vendor/qaa/server/src/frontend/tools/features/personal-tools.mjs'
import {memoryFrontend} from '../vendor/qaa/server/src/memory/frontend.mjs'

// Only the simulated trip clock advances these reminders. No account, OS
// timer, external URLs or passenger transcripts are available to this store.
const origin=Date.UTC(2026,4,4,18)
const clock=ms=>new Date(ms).toISOString().slice(11,19)
const categories=[
  ['vehicle_temperature_control','空调调温'],['vehicle_window_control','车窗操作'],
  ['vehicle_closure_control','开闭件操作'],['vehicle_','车辆操作'],['navigation_','导航'],
  ['music_','音乐'],['weather','查天气'],['choose_stop','选途经点'],['spawn_thinking','委托'],['get_agent_task_status','查询工作'],
  ['update_agent_task','修改规划'],['cancel_agent_task','取消规划'],['flashbuy','模拟点单'],
  ['schedule_reminder','提醒'],['notes','清单'],['memory','记忆'],['food_preference','口味'],['custom_skill_','技能']
]
const cancellationScopes={
  tasks:task=>task.kind!=='reminder',
  reminders:task=>task.kind==='reminder',
  recurring_reminders:task=>task.kind==='reminder'&&!!task.seriesId
}
const refused=()=>fail('no_consent','缺少有效操作，本次未更改。')
const denied=()=>fail('private_note','没有保存，请核对内容并去掉敏感信息。')
const timing=()=>fail('reminder_time','缺少有效的提醒时间。')
export class TripAssistant{
  notesStore=new FrontendNotesStore()
  next=0
  now=origin
  constructor(ride){
    this.ride=ride
    this.references=new TripReference(ride)
  }
  get scheduler(){
    return this.clockTasks??=new TripScheduler(this.ride,(r,recurring)=>this.fire(r,recurring))
  }
  get reminders(){return this.clockTasks?.reminders??new Map()}
  execute(name,args,turn){
    switch(name){
      case 'get_agent_task_status':
        if(args.list_all)return this.workList(args,turn)
        if(args.task_id&&!this.ride.plans.goals.has(args.task_id))return this.scheduleStatus(args.task_id,turn)
        return
      case 'cancel_agent_task':{
        if(turn.source!=='voice'||args.scope!=null&&!args.all)return refused()
        if(args.all||args.series_id!=null)return this.cancelWork(args,turn)
        if(!args.task_id?.trim())return fail('ambiguous_task','缺少待取消的工作编号。')
        const reminder=[...this.reminders.values()].find(r=>r.taskId===args.task_id)
        if(reminder)return this.remind({action:'cancel',id:reminder.id},turn)
        return
      }
      case 'get_current_time':return ok('青湾时间 '+clock(this.now)+'。模拟时钟 '+new Date(this.now).toISOString())
      case 'schedule_reminder':return this.remind(args,turn)
      case 'notes':return this.note(args,turn)
      case 'memory':return this.memory(args,turn)
      case 'recall':return this.recall(args,turn)
      case 'knowledge':return this.references.manual(args,turn)
      case 'search_bulletins':return this.references.search(args,turn)
      case 'read_bulletin':return this.references.read(args,turn)
      case 'enter_sleep':
        if(turn.source!=='voice')return refused()
        this.ride.journal.record('voice.sleep',{turn:turn.id})
        setImmediate(()=>{if(!this.ride.closed&&!turn.cancelled&&this.ride.current===turn)this.ride.emit('sleep')})
        return ok('正在关闭话筒。')
    }
  }
  // Derive summaries from the allowlisted operation labels only. Neither
  // transcripts nor function arguments, locations or order details enter it.
  activity(before=Infinity){
    const seen=new Set(),actions=[]
    for(const e of this.ride.journal.events){
      if(e.type==='turn'&&!e.private&&['voice','tap','workflow'].includes(e.source))seen.add(e.turn)
      if(e.type!=='tool.result'||e.turn>=before||!seen.has(e.turn))continue
      const label=categories.find(([prefix])=>e.name?.startsWith(prefix))?.[1]
      if(label)actions.push({label,turn:e.turn,result:label+(e.ok?'成功':'未完成')})
    }
    return actions
  }
  saveSummary(){
    const {owner:ownerId,id:sessionId,profiles}=this.ride
    const rows=this.activity()
    if(!rows.length)return
    const topics=[...new Set(rows.map(a=>a.label))]
    const work=this.ride.journal.events.filter(e=>e.type==='task.accepted').map(e=>{
      const task=this.ride.plans.goals.get(e.id)
      const kind=task?.goal?.kind
      return {objective:task?.route?'比较沿途'+kind:kind==='新闻'?'整理新闻':'受托工作'}
    })
    const turns=new Set(rows.map(a=>a.turn)).size
    // Keep each outcome intact at the provider's character boundary.
    let gist=''
    for(const result of new Set(rows.map(a=>a.result))){
      const next=gist?gist+'、'+result:result
      if(next.length>SESSION_DIGEST_LIMITS.MAX_GIST_CHARS)break
      gist=next
    }
    profiles.summaries.record({ownerId,sessionId,topics,turns,work,gist})
  }
  async recall({query='',limit=5,scope='all'},turn){
    if(privateDriverData(query))return fail('scope','只能回顾司机本人的操作摘要。')
    const keyword=query.trim()
    const parts=[]
    if(scope!=='history'){
      const actions=this.activity(turn.id).filter(a=>!keyword||a.result.includes(keyword)||keyword.includes(a.label))
      if(actions.length)parts.push('本趟最近的操作，'+actions.slice(-limit).map(a=>a.result).join('、'))
    }
    if(scope!=='current'){
      const recalled=await this.references.run('recall',{query:keyword,limit},turn)
      if(recalled.error&&!parts.length)return fail(recalled.error_code,recalled.user_message)
      for(const summary of recalled.sessions||[]){
        const {when}=summary
        const work=[...new Set((summary.work||[]).map(w=>w.objective))]
        parts.push(when+'的过往行程，'+summary.gist+(work.length?'，曾委托'+work.join('、'):''))
      }
    }
    if(parts.length)return ok(parts.join('。')+'。')
    if(!keyword&&scope!=='history')return ok('这趟还没有可回顾的操作。')
    return fail('no_results','没有找到相关的司机操作摘要。')
  }
  get notes(){return this.notesStore.users.get(this.ride.owner)||new Map()}
  async note(args,turn){
    const {action,index}=args
    const list=args.list?.trim()
    let items=args.items||[]
    const ownerId=this.ride.owner
    const read=action==='lists'||action==='show'
    if(!read&&turn.source!=='voice')return refused()
    if(index!=null&&action!=='remove'||items.length&&!['add','remove'].includes(action))return refused()
    if(list&&privateDriverData(list)||items.some(item=>privateDriverData(item)))return denied()
    if(action==='clear'||action==='drop'){
      // Broad deletions target a complete, existing list, never a fuzzy
      // substring of a different list's name.
      if(!this.notesStore.lists(ownerId).some(entry=>entry.list===list))
        return fail('not_found','没有找到这张清单。')
    }
    if(action==='remove'&&index!=null){
      const selected=this.notesStore.show(ownerId,list).items?.[index-1]?.text
      if(!selected||items.length&&(items.length!==1||!sameItem(items[0],selected)))return refused()
      items=[selected]
    }
    let value
    const runtime={ownerId,notesStore:this.notesStore,sendOutput:(_,out)=>{value=out}}
    await personalToolHandlers(runtime).notes({callId:turn.id,turnId:turn.id,args:{action,list,items}})
    if(value.error)return fail(value.error_code,value.user_message)
    if(value.status==='ambiguous'){
      const choices=value.candidates||value.ambiguous?.flatMap(x=>x.candidates)||[]
      const removed=value.removed?.length?'已划掉'+value.removed.join('、')+'。':''
      return fail('ambiguous',removed+'匹配到多个条目：'+choices.join('、'))
    }
    if(value.status==='not_found')return fail('not_found','没有找到对应清单或条目。'+(value.candidates?.join('、')||''))
    if(value.status==='list_full')return fail('list_full','清单已满。')
    if(action==='lists')return ok(value.lists.length?value.lists.map(x=>x.list+' '+x.count+'项').join('，'):'本趟还没有清单。')
    if(action==='show')return ok(value.items.length?value.list+'，'+value.items.map((v,i)=>(i+1)+'，'+v.text).join('。'):'这张清单是空的。')
    const count=this.notesStore.lists(ownerId).find(entry=>entry.list===value.list)?.count||0
    this.ride.journal.record('notes.changed',{turn:turn.id,action,count})
    if(action==='add'&&!value.added?.length)return ok('这些条目已经在清单里。',{reused:true})
    const missing=value.not_found?.length?'未找到'+value.not_found.join('、')+'。':''
    return ok(action==='drop'?'已删除这张清单。':'清单已更新，剩余'+count+'项。'+missing)
  }
  async memory(args,turn){
    const {owner,profiles}=this.ride
    if(args.action!=='read'){
      const content=args.action==='append'?args.content:args.new_text
      if(turn.source!=='voice'||typeof content!=='string')return refused()
      if(content.trim()&&privateDriverData(content))return denied()
    }
    let value
    const runtime={ownerId:owner,sessionId:this.ride.id,memoryService:profiles.memory,
      beginDeferredToolResponse:()=>null,completeDeferredToolResponse:()=>{},
      onMemoryChanged:()=>this.ride.journal.record('memory.changed',{turn:turn.id,scope:args.document,action:args.action}),
      sendOutput:(_,out)=>{value=out}}
    await memoryFrontend.handlers(runtime).memory({callId:turn.id,turnId:turn.id,callContext:{responseId:turn.id},args})
    if(value.error)return fail(value.error_code,value.user_message)
    if(args.action==='read'){
      const content=value.documents.map(d=>d.content).filter(Boolean).join('\n')
      return ok(content||'还没有对应的司机记忆。')
    }
    return ok(value.changed?'司机记忆已更新。':'记忆没有变化。')
  }
  async scheduleStatus(taskId,turn){
    const task=this.ride.plans.ops.get(taskId,this.ride.plans.ctx)
    if(!task?.schedule)return
    const {task_status:status}=await this.scheduler.work('list',{task_id:taskId},turn)
    const detail=status==='scheduled'?'预计 '+clock(task.schedule.at)+' 触发':
      ({cancelled:'已取消',completed:'已触发',failed:'未完成'})[status]||'正在处理'
    return ok(task.objective+'号'+(task.kind==='scheduled_task'?'定时查询':'提醒')+'，'+detail+'。',{
      taskId,status,number:Number(task.objective),...(task.seriesId?{series_id:task.seriesId}:{})
    })
  }
  async workList(args,turn){
    if(args.task_id)return fail('ambiguous','查询范围冲突，同时指定了单项和全部。')
    const {tasks}=await this.scheduler.work('list',args,turn)
    const states={scheduled:'待触发',queued:'排队中',completed:'已完成',cancelled:'已取消',failed:'未完成'}
    const rows=tasks.map(t=>{
      const plan=this.ride.plans.goals.get(t.task_id)
      const kind=plan?.goal?.kind||(t.kind==='scheduled_task'?'定时查询':'提醒')
      return {taskId:t.task_id,kind,
        ...(plan?.turn&&!plan.cancelled?{objective:plan.objective,...(plan.updates.length?{amendment:plan.updates.at(-1)}:{})}:{}),
        status:this.ride.plans.status(t.task_id)?.status||t.status,...(t.series_id?{series_id:t.series_id}:{}),
        ...(t.execute_at?{at:clock(Date.parse(t.execute_at)),number:Number(t.objective)}:{})}
    })
    return ok(rows.length?rows.map(t=>(t.at?t.number+'号 '+t.at+' ':'')+t.kind+(states[t.status]||'执行中')).join('。'):'本趟还没有后台工作。',{tasks:rows})
  }
  async cancelWork(args,turn){
    if(args.task_id!=null||args.all&&args.series_id!=null)return refused()
    let scope
    if(args.all){
      if(args.scope&&args.scope!=='all'){
        if(!Object.hasOwn(cancellationScopes,args.scope))return refused()
        scope=cancellationScopes[args.scope]
      }
    }else if(![...this.reminders.values()].some(r=>r.series_id&&r.series_id===args.series_id)){
      return fail('reminder_id','缺少有效的循环提醒编号。')
    }
    const result=await this.scheduler.work('cancel',args,turn,scope)
    if(!result.cancelled_count)return fail(result.status,result.message)
    const count=result.cancelled_count
    this.ride.journal.record('task.cancelled_group',{turn:turn.id,count})
    return ok(scope?'已取消'+count+'项。':result.message,{count})
  }
  remind(args,turn){
    const {action,id}=args
    if(action==='list')return ok(this.reminders.size?
      [...this.reminders.values()].map(r=>r.id+'号 '+clock(r.due)+' '+r.text).join('。'):'本趟没有定时提醒。')
    if(turn.source!=='voice')return refused()
    const old=this.reminders.get(id)
    if(action==='create'&&id!=null)return refused()
    if(action!=='create'&&!old)return fail('reminder_id','没有对应的提醒。')
    if(action==='cancel'){
      if(Object.keys(args).some(k=>k!=='action'&&k!=='id'))return refused()
      this.scheduler.cancel(id)
      this.ride.journal.record('reminder.cancelled',{turn:turn.id,number:id})
      return ok('这条提醒已取消。')
    }
    const text=args.text??old?.text
    if(!text?.trim()||text!==old?.text&&privateDriverData(text))return denied()
    const repeat=args.repeat??old?.repeat??'once'
    const due=scheduledTime(args,this.now,old?.due,repeat)
    if(!due||due<=this.now)return timing()
    const type=args.type??old?.type??'reminder'
    if(old&&old.type===type&&old.text===text&&old.due===due&&old.repeat===repeat)
      return ok('这条提醒没有变化。',{number:id,taskId:old.taskId,reused:true})
    const r={id:old?.id??++this.next,due,text,repeat,type}
    const task=this.scheduler.set(r,turn)
    this.ride.journal.record('reminder.scheduled',{turn:turn.id,number:r.id,repeat,inSeconds:Math.ceil((due-this.now)/1000)})
    return ok('本趟'+r.id+'号提醒，青湾时间 '+clock(due)+'。',{number:r.id,taskId:task.id,...(task.seriesId?{series_id:task.seriesId}:{})})
  }
  tick(seconds){
    if(this.ride.closed)return
    this.now=origin+Math.round(seconds*1000)
    this.clockTasks?.tick(this.now)
  }
  fire(r,recurring){
    const ride=this.ride
    ride.journal.record('reminder.fired',{number:r.id,recurring})
    if(r.type==='task'){
      try{
        const id=ride.submitPlan(r.text,null,r.taskId)
        ride.journal.record('reminder.dispatched',{number:r.id,id})
      }catch{ride.emit('notice',{kind:'reminder',content:'定时查询未能启动。'})}
    }else ride.emit('notice',{kind:'reminder',content:'行程提醒，'+r.text+'。'})
  }
  close(){
    this.notesStore=new FrontendNotesStore()
    this.clockTasks?.close()
    this.references.found=[]
  }
}
