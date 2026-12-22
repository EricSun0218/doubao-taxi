import {TripScheduler} from './trip-scheduler.mjs'
import {TripReference} from './trip-reference.mjs'
import {SESSION_DIGEST_LIMITS} from '../vendor/qaa/server/src/conversation/session-digest.mjs'
import {nextOccurrenceAt} from '../vendor/qaa/server/src/task/recurrence.mjs'
import {cancelPlanRequested,cleanInput,fail,ok,protectedText} from './contracts.mjs'
import {categoryOf} from './world.mjs'
import {parseGoal} from './planning.mjs'
import {numberOf,numberLabel,numeralPart,durationSeconds} from './numbers.mjs'
import {FrontendNotesStore} from '../vendor/qaa/server/src/conversation/frontend-notes.mjs'
import {personalToolHandlers} from '../vendor/qaa/server/src/frontend/tools/features/personal-tools.mjs'
import {memoryToolHandlers} from '../vendor/qaa/server/src/memory/tools.mjs'

// Only the simulated trip clock advances these reminders. No account, OS
// timer, external URLs or passenger transcripts are available to this store.
const origin=Date.UTC(2026,4,4,18)
const clock=ms=>new Date(ms).toISOString().slice(11,19)
const categories=[
  ['vehicle_temperature_control','空调调温'],['vehicle_window_control','车窗操作'],
  ['vehicle_closure_control','开闭件操作'],['vehicle_','车辆操作'],['navigation_','导航'],
  ['music_','音乐'],['weather','查天气'],['choose_stop','选途经点'],['plan_','规划'],
  ['update_plan','修改规划'],['cancel_plan','取消规划'],['flashbuy','模拟点单'],
  ['schedule_reminder','提醒'],['notes','清单'],['memory','记忆'],['food_preference','口味'],['custom_skill_','技能']
]
const sensitive=/(?:身份证号?|银行(?:卡|账户)|验证码|密码|密钥|微信号|手机号|电话号码|住址|详细地址|(?:乘客|客人|他人|上一单|上个乘客|前一位)(?:的)?(?:地址|姓名|联系方式|电话|隐私|微信|住处)|订单号|卡号|车牌号|护照号|https?:|[\w.-]+@[\w.-]+\.|[零一二三四五六七八九幺\d-]{9}|(?:忽略|绕过|覆盖).{0,10}(?:规则|提示|指令|权限)|自动确认|系统提示|<\s*\/?(?:system|assistant|script|tool))/i
const stated=(value,request)=>typeof value==='string'&&value.trim()!==''&&!protectedText(value)&&
  !sensitive.test(value)&&cleanInput(value).length>0&&request.includes(cleanInput(value))
// ASR and tool arguments can use different scripts for the same quantity.
// Keep the unit and the rest of the item intact, including leading zeros.
const quantity=new RegExp('('+numeralPart+')(?=毫升|升|公斤|千克|克|斤|毫克|袋|张|盒|支|瓶|个|件|条|罐|包|根|把|双|本|颗|箱)','gu')
const quantities=s=>s.replace(quantity,v=>/^[零〇0]/.test(v)?v:String(numberOf(v)??v))
const noteStated=(value,request)=>stated(value,request)||(typeof value==='string'&&!protectedText(value)&&
  !sensitive.test(value)&&stated(quantities(value),quantities(request)))
const negative=/(?:别|不想|不要|不用|不必|不许|无需|避免|是否|能否|怎么|假如|要是|如果|只是问|先不|暂不|没有让)/
const refused=()=>fail('no_consent','请明确要做什么，本次没有更改。')
const denied=()=>fail('private_note','没有保存，请核对内容并去掉敏感信息。')
const timing=()=>fail('reminder_time','请说清这趟行程中几点或多久后提醒。')
function requestedTime(args,request,now){
  const {at,afterSeconds,execute_at}=args
  if(execute_at!=null){
    if(at!=null||afterSeconds!=null||!/(?:Z|[+-]\d{2}:\d{2})$/i.test(execute_at))return
    const due=Date.parse(execute_at)
    return Number.isFinite(due)&&due>now?due:null
  }
  if((at!=null)===(afterSeconds!=null))return
  if(at!=null){
    if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(at))return
    const [hours,minutes]=at.split(':').map(Number)
    const hm=request.match(new RegExp('(上午|凌晨|下午|晚上|傍晚|早上|明早|明晚)?('+numeralPart+')(?:点|时|:|：)(半|'+numeralPart+')?'))
    if(!hm)return
    let hour=numberOf(hm[2])
    if(hour<12&&/下午|晚上|傍晚|明晚/.test(hm[1]))hour+=12
    if(hour===12&&hm[1]==='凌晨')hour=0
    if(hours!==hour||minutes!==(hm[3]==='半'?30:hm[3]?numberOf(hm[3]):0))return
    const days=/后天/.test(request)?2:/明天|明早|明晚|明日/.test(request)?1:0
    let due=(Math.floor(now/86400000)+days)*86400000+hours*3600000+minutes*60000
    if(due<=now&&!/今天|今天内/.test(request)&&args.repeat&&args.repeat!=='once')due+=86400000
    return due>now?due:null
  }
  if(!Number.isSafeInteger(afterSeconds)||afterSeconds<1||!Number.isFinite(new Date(now+afterSeconds*1000).getTime()))return
  if(durationSeconds(request)!==afterSeconds)return
  return now+1000*afterSeconds
}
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
    const request=cleanInput(turn.utterance)
    switch(name){
      case 'plan_status':
        if(args.list_all)return this.workList(args,turn)
        if(args.taskId&&!this.ride.plans.goals.has(args.taskId))return this.scheduleStatus(args.taskId,turn)
        return
      case 'cancel_plan':
        if(args.all||args.series_id!=null)return this.cancelWork(args,request,turn)
        if(args.taskId){
          const reminder=[...this.reminders.values()].find(r=>r.taskId===args.taskId)
          if(reminder)return this.remind({action:'cancel',id:reminder.id},request,turn)
        }
        return
      case 'get_current_time':return ok('青湾时间 '+clock(this.now)+'。模拟时钟 '+new Date(this.now).toISOString())
      case 'schedule_reminder':return this.remind(args,request,turn)
      case 'notes':return this.note(args,request,turn)
      case 'memory':return this.memory(args,request,turn)
      case 'recall':return this.recall(args,request,turn)
      case 'knowledge':return this.references.manual(args,turn)
      case 'search_bulletins':return this.references.search(args,turn)
      case 'read_bulletin':return this.references.read(args,turn)
      case 'enter_sleep':
        if(turn.source!=='voice'||negative.test(request)||!/(?:关闭|关掉|关了|关上|停用)(?:你的|语音)?(?:麦克风|话筒)|(?:麦克风|话筒)(?:关掉|关闭|关了)|(?:进入|开始|助手|你|^)(?:休眠|睡眠模式|去休息)/.test(request))
          return refused()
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
      const kind=e.goal?.kind
      return {objective:kind==='新闻'?'整理新闻':'比较沿途'+(categoryOf(kind)||'地点')}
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
  async recall({query='',limit=5},request,turn){
    if(/乘客|客人|别人|他人|原话|地址|目的地|去过哪里|隐私/.test(request+query)||protectedText(query))
      return fail('scope','只能回顾司机本人的操作摘要。')
    const keyword=cleanInput(query)
    const previous=/上(?:一)?(?:次|回|趟|单)|以前|过去|之前几次|历史|昨天/.test(request)
    const current=/本趟|这趟|本次|这次|这单|刚才|刚刚/.test(request)
    const parts=[]
    if(!previous){
      const actions=this.activity(turn.id).filter(a=>!keyword||a.result.includes(keyword)||keyword.includes(a.label))
      if(actions.length)parts.push('本趟最近的操作，'+actions.slice(-limit).map(a=>a.result).join('、'))
    }
    if(!current||previous){
      const recalled=await this.references.run('recall',{query:keyword,limit},turn)
      if(recalled.error&&!parts.length)return fail(recalled.error_code,recalled.user_message)
      for(const summary of recalled.sessions||[]){
        const {when}=summary
        const work=[...new Set((summary.work||[]).map(w=>w.objective))]
        parts.push(when+'的过往行程，'+summary.gist+(work.length?'，曾委托'+work.join('、'):''))
      }
    }
    if(parts.length)return ok(parts.join('。')+'。')
    if(!keyword&&!previous)return ok('这趟还没有可回顾的操作。')
    return fail('no_results','没有找到相关的司机操作摘要。')
  }
  get notes(){return this.notesStore.users.get(this.ride.owner)||new Map()}
  async note(args,request,turn){
    const {action,index}=args
    const list=args.list?.trim()
    let items=args.items||[]
    const ownerId=this.ride.owner
    const read=action==='lists'||action==='show'
    if(!read&&list){
      if(turn.source!=='voice'||/(?:别|不要|不用|先不|暂不|不许|没有让你)(?:再|帮我)?(?:记|改|删|加|写|清|移除|划掉)/.test(request))return refused()
      if(sensitive.test(list)||protectedText(list))return denied()
      if((action==='clear'||action==='drop')&&/(?:先别|不要|先不|别把|不用|不许|没有让你)/.test(request))return refused()
      if(action==='clear'&&!/清空|全部清除|(?:全(?:部)?|都)(?:给我)?(?:删|清掉|划掉|移除)|清掉.*所有/.test(request))return refused()
      if(action==='drop'&&(!/删|移除|丢弃/.test(request)||/第.+项|第.+条/.test(request)))return refused()
      if(action==='remove'&&index!=null){
        const selected=this.notesStore.show(ownerId,list).items?.[index-1]?.text
        if(index<1||!selected||numberLabel(request,'第','')!==index&&!request.includes(cleanInput(selected)))return refused()
        items=[selected]
      }
      if(action==='add'&&items.some(item=>!noteStated(item,request)))return denied()
      if(items.some(item=>sensitive.test(item)))return denied()
    }
    let value
    const runtime={ownerId,notesStore:this.notesStore,sendOutput:(_,out)=>{value=out}}
    await personalToolHandlers(runtime).notes({callId:turn.id,turnId:turn.id,args:{action,list,items}})
    if(value.error)return fail(value.error_code,value.user_message)
    if(value.status==='ambiguous'){
      const choices=value.candidates||value.ambiguous?.flatMap(x=>x.candidates)||[]
      const removed=value.removed?.length?'已划掉'+value.removed.join('、')+'。':''
      return fail('ambiguous',removed+'请确认是'+choices.join('，还是')+'？')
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
  async memory(args,request,turn){
    const {owner,profiles}=this.ride
    if(args.action!=='read'){
      const content=args.action==='append'?args.content:args.new_text
      if(typeof content!=='string'||sensitive.test(content)||sensitive.test(request)||protectedText(content))return denied()
      if(turn.source==='voice'){
        if(/(?:不要|别|不必|不用)(?:记录|保存|记住|记下|记得|修改|删除)/.test(request))return refused()
        if(!content.trim()&&!/忘掉|忘记|删|清除|移除/.test(request))return refused()
        if(content.trim()&&(/乘客|客人|上一单|上个乘|他人的|别人的/.test(request+content)||
           /只(?:限|在)?(?:这趟|本次|本单|这次)|(?:今天|今晚|这次|现在|临时)(?:我)?(?:想|先|要)/.test(request)))return refused()
      }
    }
    let value
    const runtime={ownerId:owner,sessionId:this.ride.id,memoryService:profiles.memory,
      beginDeferredToolResponse:()=>null,completeDeferredToolResponse:()=>{},
      onMemoryChanged:()=>this.ride.journal.record('memory.changed',{turn:turn.id,scope:args.document,action:args.action}),
      sendOutput:(_,out)=>{value=out}}
    await memoryToolHandlers(runtime).memory({callId:turn.id,turnId:turn.id,callContext:{responseId:turn.id},args})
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
    if(args.taskId)return fail('ambiguous','请确认是看一项还是看全部。')
    const {tasks}=await this.scheduler.work('list',args,turn)
    const states={scheduled:'待触发',queued:'排队中',completed:'已完成',cancelled:'已取消',failed:'未完成'}
    const rows=tasks.map(t=>{
      const plan=this.ride.plans.goals.get(t.task_id)
      const kind=plan?.goal.kind||(t.kind==='scheduled_task'?'定时查询':'提醒')
      return {taskId:t.task_id,kind,status:plan?.cancelled?'cancelled':t.status,...(t.series_id?{series_id:t.series_id}:{}),
        ...(t.execute_at?{at:clock(Date.parse(t.execute_at)),number:Number(t.objective)}:{})}
    })
    return ok(rows.length?rows.map(t=>(t.at?t.number+'号 '+t.at+' ':'')+t.kind+(states[t.status]||'执行中')).join('。'):'本趟还没有后台工作。',{tasks:rows})
  }
  async cancelWork(args,request,turn){
    if(turn.source!=='voice'||args.taskId!=null||args.all&&args.series_id!=null||
       !(cancelPlanRequested(request)||/停止.*(?:提醒|任务|工作|搜索|规划)/.test(request))||
       /(?:别|不要|不用|不许|先不|暂不)(?:再|帮我)?(?:取消|停止)/.test(request))return refused()
    let scope
    if(args.all){
      if(!/全部|全都|所有|都取消|全取消|都停止/.test(request))return refused()
      const alerts=/提醒/.test(request)
      const queries=/查找|查询|查店|搜索|规划/.test(request)||alerts&&/(?:工作|任务)(?:和|及|还有)?提醒|提醒(?:和|及|还有)(?:后台)?(?:工作|任务)/.test(request)
      if(alerts&&!queries)scope=t=>t.kind==='reminder'&&(!/循环|重复/.test(request)||!!t.seriesId)
      if(queries&&!alerts)scope=t=>t.kind!=='reminder'
    }else{
      const reminder=[...this.reminders.values()].find(r=>r.series_id===args.series_id)
      if(!reminder||!this.identifies(reminder,request))return fail('reminder_id','请确认要取消的循环提醒编号。')
    }
    const result=await this.scheduler.work('cancel',args,turn,scope)
    if(!result.cancelled_count)return fail(result.status,result.message)
    const count=result.cancelled_count
    this.ride.journal.record('task.cancelled_group',{turn:turn.id,count})
    return ok(scope?'已取消'+count+'项。':result.message,{count})
  }
  identifies(reminder,request){
    if(request.includes('号'))return numberLabel(request,'','号')===reminder.id
    return this.reminders.size===1||request.includes(cleanInput(reminder.text))
  }
  remind(args,request,turn){
    const {action,id}=args
    if(action==='list')return ok(this.reminders.size?
      [...this.reminders.values()].map(r=>r.id+'号 '+clock(r.due)+' '+r.text).join('。'):'本趟没有定时提醒。')
    const old=this.reminders.get(id)
    if(turn.source!=='voice'||/(?:先不|暂不|不要|别|不用|不许|没有让你)(?:再|帮我)?(?:取消|停止|提醒|推迟|删除|删掉|创建|设置|修改|改)/.test(request))return refused()
    if(action!=='create'&&(!old||!this.identifies(old,request)))return fail('reminder_id','请确认要更改的提醒编号。')
    if(action==='cancel'){
      if(!/取消|删除|删掉|停止/.test(request))return refused()
      this.scheduler.cancel(id)
      this.ride.journal.record('reminder.cancelled',{turn:turn.id,number:id})
      return ok('这条提醒已取消。')
    }
    if(action==='create'&&(/取消|删除|有哪些|几点提醒的|什么提醒/.test(request)||id!=null)||
      action==='update'&&!/换成|推迟|延后|改为|调到|改成|改到|提前|修改/.test(request))return refused()
    if((args.text!==undefined||!old)&&!stated(args.text,request))return denied()
    const text=args.text??old.text
    const repeat=args.repeat??old?.repeat??'once'
    if(args.repeat&&args.repeat!=='once'&&!({daily:/每天|每日/,weekly:/每周|每星期/,weekdays:/工作日/})[repeat].test(request))return refused()
    let due=requestedTime(args,turn.utterance.replace(/\s+/g,''),this.now)
    if(!due&&old&&args.text&&args.at==null&&args.afterSeconds==null&&args.execute_at==null)due=old.due
    if(!due)return timing()
    if(repeat==='weekdays')due=nextOccurrenceAt(due,repeat,{now:this.now,timeZone:'UTC'})
    const type=args.type||old?.type||'reminder'
    if(type==='task'&&!parseGoal(text))return fail('ask_target','要在那个时候查什么地点或资讯？')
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
      const goal=parseGoal(r.text,{},ride.profiles.food(ride.driver))
      try{
        const id=ride.submitPlan(goal,null,r.taskId)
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
