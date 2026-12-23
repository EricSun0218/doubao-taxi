import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { selectProduct,cartLine,fullMenu,menuReceipt,validOrderArgs,validTotal,basketSummary,deliveryAddress,deliveryPlaceOf,pickup } from './basket.mjs'
import { AsyncLocalStorage } from 'node:async_hooks'
import { EventEmitter } from 'node:events'
import { COCKPIT_TOOL_GROUPS } from '../vendor/qaa/examples/smart-cockpit/service/tools/registry.mjs'
import { CockpitService } from '../vendor/qaa/examples/smart-cockpit/service/cockpit-service.mjs'
import { cockpitProgressFromActivity, isTerminalCockpitProgress } from '../vendor/qaa/examples/smart-cockpit/client/src/projections/cockpit-activity.js'
import { skillTriggeredEvent } from '../vendor/qaa/examples/smart-cockpit/client/src/projections/environment-events.js'
import { CockpitStateStore } from '../vendor/qaa/examples/smart-cockpit/service/state-store.mjs'
import { mountHarness } from './harness.mjs'
import { mountDeepSeek } from './deepseek.mjs'
import { definitions, ok, fail, checkPolicy, readOnlyCall, unsafeInput, privateReply, digest, prompt, defaultPersona, personaNames, productionVersion } from './contracts.mjs'
import { Plans } from './planning.mjs'
import { Coordinator } from './coordinator.mjs'
import { orderTools } from './order-tools.mjs'
import { referenceTools } from './trip-reference.mjs'
import { createWorld } from './world.mjs'
import { useTown, gameLocation, byName, project } from './town.mjs'
import { Profiles } from './profile.mjs'
import { Journal, safeArgs } from './trace.mjs'
import { VoiceContext,bindInput } from './voice-context.mjs'
import { TripAssistant } from './assistant-tools.mjs'
import {privateDriverData,privateObjective} from './evidence.mjs'
import { GameMailbox,mailToolTimeoutMs } from './mailbox.mjs'
import { nextPosition,seatName,seatOffset,seatChange } from './seats.mjs'
import { musicQueryTools,canonicalTrack } from './music.mjs'
import { facts } from './grounding.mjs'
import { sceneFacts } from './chat-context.mjs'
import { strategyLabels as strategies } from './cabin.mjs'

// Scope only tool execution. Independent simulation ticks keep moving while
// a route lookup waits, but an expired tool cannot commit through the store.
class TurnStore extends CockpitStateStore {
  scope=new AsyncLocalStorage()
  update(id,changed,mutate){
    const valid=this.scope.getStore()
    if(valid&&!valid())throw Error('stale_turn')
    if(!changed.includes('flashbuy'))return super.update(id,changed,mutate)
    // A paused clock gives different variants the same timestamp. Assign
    // opaque line references before the first snapshot or preview is read.
    return super.update(id,changed,state=>{
      const length=state.flashbuy.cartItems.length
      mutate(state)
      for(const row of state.flashbuy.cartItems.slice(length))row.lineId=randomUUID().slice(0,23)
    })
  }
}

const specs=new Map(definitions.map(d=>[d.name,d]))
// Actions on the same service retain their order, including calls from
// different audio packets. Other domains can run while a service is busy.
const resources=new Map(COCKPIT_TOOL_GROUPS.flatMap(g=>g.definitions.map(t=>[t.name,g.name])))
for(const [name,domain] of Object.entries({
  choose_stop:'navigation',trip_status:'navigation',respond_permission:'flashbuy',custom_skill_delete:'custom-skills',
  search_bulletins:'bulletins',read_bulletin:'bulletins',schedule_reminder:'tasks',spawn_thinking:'tasks',
  update_agent_task:'tasks',cancel_agent_task:'tasks',get_agent_task_status:'tasks'
}))resources.set(name,domain)
const routeActions=new Set(['navigation_start','navigation_add_waypoint','navigation_change_destination',
  'navigation_remove_waypoint','navigation_stop','navigation_to_favorite','navigation_set_route_strategy'])
const unknown=()=>fail('no_plan','本趟没有匹配的后台任务。')
function resultValue(raw){
  if(raw?.result?.isError || !raw?.result?.value) return fail('execution_error','操作未生效，请检查参数或稍后再试。')
  return raw.result.value
}
export class Ride extends EventEmitter {
  id=randomUUID()
  journal=new Journal()
  queues=new Map()
  cache=new Map()
  requests=new Map()
  turn=0
  permission=null
  modelRequests=0
  minutes=1080
  node=15
  station=null
  routeVersion=0
  closed=false
  constructor({town=true,driving=false,driver,profiles,now=Date.now,planRun,planTimeout,parallel,mailRequest,webRetrieval,persona=defaultPersona,version=productionVersion,revision,world=createWorld()}={}) {
    super()
    this.now=now
    this.driver=driver||this.id
    this.webRetrieval=webRetrieval
    this.profiles=profiles||new Profiles()
    this.ownsProfiles=!profiles
    this.owner=this.profiles.key(this.driver)
    this.conversation=new VoiceContext(this)
    this.mailbox=new GameMailbox({request:mailRequest,history:this.conversation.work,record:(type,data)=>{
      if(type==='mail.request')this.journal.record('deepseek.request',{index:++this.modelRequests,source:'mail'})
      this.journal.record(type,data)
    }})
    this.assistant=new TripAssistant(this)
    this.driving=driving
    this.town=town
    this.persona=persona
    this.version=revision?.id||version
    this.baseVersion=revision?.base||version
    this.patch=revision?.rules||[]
    this.world=town ? useTown(world,()=>this.position()) : world
    this.service=new CockpitService({store:new TurnStore({now}),now,customSkills:this.profiles.skills,services:this.world.services})
    if(town)this.service.store.update(this.owner,['location','flashbuy'],s=>{
      s.vehicle.seatPosition={driver:0,passenger:0}
      s.location=gameLocation(this.node)
      s.flashbuy.address=s.location.city+' · '+pickup
    })
    const initial=this.snapshot()
    this.pickupAddress=initial.flashbuy.address
    this.journal.observe(initial,0)
    this.unsubscribe=this.service.subscribe(this.owner,event=>{
      // Simulation ticks run outside the command scope. A stop reached
      // minutes later must not be attributed to the last spoken command.
      const command=this.service.store.scope.getStore()
      this.journal.observe(event.state,command?this.turn:0)
      this.emit('state',event.state,event.changed)
    })
    this.offActivity=this.service.subscribeActivity(this.owner,e=>{
      if(e.status==='skill_triggered'){
        const event=skillTriggeredEvent(e,this.owner)
        if(!event)return
        this.journal.record('skill.triggered',{eventId:event.event_id,field:e.trigger.field,from:e.previousTemperature,to:e.temperature})
        // Keep the cockpit projection internal. Only the public notice is serialized.
        this.emit('notice',{kind:'skill',content:e.message,skillId:e.skillId,eventId:event.event_id},event)
      } else if(e.status){
        const progress=cockpitProgressFromActivity(e)
        if(!progress)return this.emit('activity',{kind:e.category,status:e.status})
        // The search result includes the actual POIs only once execute() returns.
        if(['place_results_ready','place_search_failed'].includes(progress.stage))return
        this.publishProgress(progress)
      }
    })
    this.plans=new Plans({sessionId:this.id,world:this.world,minutes:()=>this.minutes,conversation:this.conversation,
      extraTools:access=>access==='web'?[referenceTools(this)]:[orderTools(this)],memory:args=>this.profiles.lookup(this.driver,args),
      routeVersion:()=>this.routeVersion,
      scene:this.town?()=>this.scene():null,
      report:(type,data)=>{
        this.journal.record(type,data)
        if(type==='task.revoked'&&data.cancelled&&this.permission?.taskId===data.id)this.expirePermission('task_cancelled')
        if(type==='task.revoked'||type==='task.updated')this.emit('task.changed',data.id)
      },
      notify:notice=>{
        if(!this.plans.isCurrent(notice))return
        this.emit('notice',notice)
      },
      run:planRun|| (input=>this.coordinator.run(input)), timeout:planTimeout,parallel})
  }
  static async open(options={}) {
    const ride=new Ride(options)
    try {
      ride.harness=await mountHarness({definitions,dispatch:(name,args,exec)=>ride.dispatch(name,args,exec),
        configure:async ctx=>{
          mountDeepSeek(ctx,()=>{ride.modelRequests++;ride.journal.record('deepseek.request',{index:ride.modelRequests})})
          ctx.on('llm/stream',async function* (_request,next){
            for await(const chunk of next()){
              if(chunk.type==='usage'){
                const {inputTokens,outputTokens,cacheReadTokens=0,cacheWriteTokens=0}=chunk.usage
                ride.journal.record('deepseek.usage',{inputTokens,outputTokens,cacheReadTokens,cacheWriteTokens})
              }
              if(chunk.type==='finish'){
                const reason=chunk.reason?.kind
                const code=String(chunk.reason?.failure?.code||'')
                ride.journal.record('deepseek.finish',{reason,code:/^[A-Z_]{1,45}$/.test(code)?code:undefined})
              }
              yield chunk
            }
          })
          ride.coordinator=new Coordinator(ctx)
          if(options.configure) await options.configure(ctx,ride)
        }})
      const instructions=ride.instructions()
      ride.journal.record('session.open',{version:ride.version,persona:ride.persona,model:ride.harness.agent.options.model,
        promptHash:digest(instructions),toolHash:digest(ride.harness.schemas),schemaCount:ride.harness.schemas.length,
        instructionsChars:instructions.length})
      return ride
    }catch(e){await ride.close();throw e}
  }
  snapshot(){return this.service.snapshot(this.owner)}
  publishProgress(progress,places){
    const {domain:kind,stage:status}=progress
    const terminal=isTerminalCockpitProgress(progress)
    const activity={kind,status,terminal}
    if(status==='place_searching')activity.message='正在查找地点'
    if(places){
      activity.message=progress.message
      activity.places=places
    }
    if(status==='place_searching'||places)this.placeSearch=activity
    if(['navigation_started','navigation_stopped','route_ready'].includes(status))this.placeSearch=null
    this.emit('activity',activity)
  }
  position(){
    const nav=this.snapshot().navigation
    const next=nav.route?.legs[0]?.path?.at(-1)??byName.get(nav.waypoints[0]||nav.destination)??this.node
    return {node:this.node,next,strategy:nav.strategy,minutes:this.minutes,approach:this.approach}
  }
  // Only the driving simulation can attest to a stop at a physical station.
  // The route may pass its intersection without ever selecting it as a stop.
  parkAtStation(station){
    this.station=station
    this.service.store.update(this.owner,['vehicle'],s=>{
      s.vehicle.chargingStation=station.name
      s.vehicle.charging=1
      s.vehicle.chargePort=1
    })
    this.journal.record('drive.charging',{node:station.node})
  }
  leaveStation(){
    this.station=null
    this.service.store.update(this.owner,['vehicle'],s=>{
      delete s.vehicle.chargingStation
      s.vehicle.charging=0
      s.vehicle.chargePort=0
    })
    this.journal.record('drive.resumed')
  }
  seatContext(){
    const positions=this.snapshot().vehicle.seatPosition
    if(!positions)return
    const {driver,passenger}=positions
    const last=this.lastSeat
    return {主驾:seatOffset(driver),副驾:seatOffset(passenger),
      刚调过:last&&last.turn>=this.turn-1?seatName[last.seat]:undefined}
  }
  scene({motion=true}={}){
    return this.town?sceneFacts(this.snapshot(),this.minutes,motion?this.motion?.():undefined):undefined
  }
  cockpit(options){
    const {媒体音量:音量,路线策略,...state}=facts(this)
    const tasks=this.plans.recent().slice(-6)
    return {...state,音量,路线策略:strategies[路线策略],座椅前后:this.seatContext(),
      本地曲库:this.snapshot().music.playlist.map(({title,artist,mood})=>({曲名:title,歌手:artist,风格:mood})),
      地图:this.town?'青湾镇':'杭州',场景:this.scene(options),
      地点候选:this.placeSearch?.places?.map(p=>p.name),
      本趟工作:tasks.length?tasks.map(({id,kind,status})=>({编号:id,类别:kind,状态:status})):undefined}
  }
  routePhase(){
    const n=this.snapshot().navigation
    return n.status==='navigating'&&n.destination?'active':n.status==='preview'?'preview':'idle'
  }
  driverContext(){
    const food=this.profiles.food(this.driver)
    const context=this.profiles.context(this.driver)
    return [food&&('司机长期口味参考，本次请求优先。'+food),context].filter(Boolean).join('\n')
  }
  instructions({motion=true}={}){
    const context=JSON.stringify(this.cockpit({motion}))
    return [prompt({version:this.baseVersion,patch:this.patch,persona:this.persona,context,route:this.routePhase()}),
      this.driverContext()].filter(Boolean).join('\n')
  }
  startTurn(utterance,source='voice') {
    if(this.closed)throw Error('ride_closed')
    const id=++this.turn
    const blocked=unsafeInput(utterance)
    this.current=bindInput({id,source,blocked},utterance)
    this.mailbox.beginTurn(this.current)
    this.journal.record('turn',{turn:id,source,characters:utterance.length,private:blocked})
    return this.current
  }
  async batch(calls,turn=this.current,beforeWork) {
    if(!Array.isArray(calls)||!calls.length)return []
    const fresh=[],outputs=[],batch=digest(calls.map(c=>c.call_id))
    const abort=()=>fail('stale_turn','这次操作已过期。')
    for(const c of calls){
      const id=c.call_id
      const raw=typeof c.arguments==='string'?c.arguments:JSON.stringify(c.arguments??{})
      const fingerprint=digest([c.name,raw])
      const invalid=reason=>outputs.push({callId:id,value:reason})
      if(!id||typeof id!=='string'||id.length>150||Buffer.byteLength(raw)>65536) {
        invalid(fail('invalid_request','请求无效。'));continue
      }
      if(!turn || turn.cancelled || this.closed || turn.id!==this.turn) {invalid(abort());continue}
      if(turn.blocked){invalid(fail('privacy',privateReply));continue}
      const cached=this.cache.get(id)
      if(cached) {
        if(cached.fingerprint===fingerprint&&cached.turn===turn.id){
          this.journal.record('tool.deduplicated',{turn:turn.id,name:c.name,batch})
          outputs.push({callId:id,waiting:cached.promise})
        }
        else invalid(fail('conflicting_id','重复请求没有执行。'))
        continue
      }
      if(!specs.has(c.name)) {invalid(fail('unknown_tool','本车不支持这项操作。'));continue}
      const deferred=Promise.withResolvers()
      this.cache.set(id,{...deferred,turn:turn.id,fingerprint})
      outputs.push({callId:id,waiting:deferred.promise})
      this.requests.set(id,{turn,batch,beforeWork})
      fresh.push({type:'tool-call',id,name:c.name,arguments:raw})
    }
    if(fresh.length) {
      this.journal.record('tool.batch',{turn:turn.id,batch,count:fresh.length})
      let results=[]
      const timeout=fresh.some(c=>c.name==='game_mail')?mailToolTimeoutMs:10000
      try {({results}=await this.harness.execute(fresh,AbortSignal.timeout(timeout)))}
      catch {this.journal.record('tool.batch_error',{turn:turn.id,batch})}
      for(const c of fresh) {
        const value=resultValue(results.find(r=>r.callId===c.id))
        this.cache.get(c.id).resolve(value)
        if(!this.requests.get(c.id)?.executed)
          this.journal.record('tool.result',{turn:turn.id,name:c.name,batch,ok:false,code:value.code})
        this.requests.delete(c.id)
      }
      for(const key of this.cache.keys()) {
        if(this.cache.size<=512)break
        if(!this.requests.has(key))this.cache.delete(key)
      }
    }
    const receipts=await Promise.all(outputs.map(async x=>({callId:x.callId,value:x.value||await x.waiting})))
    if(fresh.length && turn.id===this.turn && !this.closed && !turn.cancelled) this.emit('committed',{turn:turn.id,source:turn.source,
      names:fresh.filter(c=>receipts.some(r=>r.callId===c.id&&r.value.ok)).map(c=>c.name)})
    return receipts
  }
  async dispatch(name,args,exec) {
    const request=this.requests.get(exec.callId)
    if(!request) return fail('unauthorized','缺少有效输入。')
    request.executed=true
    const {turn,batch,beforeWork}=request
    const process=async()=>{
      if(beforeWork&&(name==='spawn_thinking'||name==='update_agent_task'||
          name==='game_mail'&&this.mailbox.operation(args.action,args).needsModel)){
        if(!await beforeWork())return fail('stale_turn','指令已过期。')
      }
      const start=performance.now()
      this.journal.record('tool.start',{name,turn:turn.id,batch,args:safeArgs(args)})
      let value
      try {
        const valid=()=>!this.closed&&!turn.cancelled&&turn.id===this.turn&&!exec.signal.aborted
        if(!valid())value=fail('stale_turn','指令已过期。')
        else {
          value=checkPolicy(name,args)
          if(!value)value=await this.service.store.scope.run(valid,()=>this.perform(name,args,turn))
        }
      }catch(error){
        value=error?.message==='stale_turn'?fail('stale_turn','指令已过期。'):fail('tool_error','这项操作未完成，请稍后再试。')
      }
      this.journal.record('tool.result',{name,batch,turn:turn.id,ok:value.ok,code:value.code,
        ...(value.status==='menu'?{itemCount:value.items.length}:{}),
        durationMs:Math.round((performance.now()-start)*100)/100,version:this.snapshot().version})
      return value
    }
    return this.serial(resources.get(name)||name,process)
  }
  serial(resource,run){
    const prior=this.queues.get(resource)??Promise.resolve()
    const result=prior.then(run,run)
    this.queues.set(resource,result.catch(()=>{}))
    return result
  }
  async command(text,commands,source='voice'){
    const turn=this.startTurn(text,source)
    const results=await this.batch(commands.map(([name,args={}])=>({call_id:randomUUID(),name,arguments:args})),turn)
    return results.map(x=>x.value)
  }
  submitPlan(objective,turn,scheduledId,access){
    return this.plans.submit(objective,turn,scheduledId,access)
  }
  async perform(name,args,turn) {
    const {navigation,location,flashbuy}=this.snapshot()
    if(name==='conversation_preference'){
      if(turn.source!=='voice'||!this.listenerCount('chat.preference'))
        return fail('no_change','当前没有可更新的语音会话。')
      if(args.scope==='turn'){
        if(args.floor||args.dismissMail)this.emit('chat.preference',args)
        return ok('本轮偏好已接收，本趟设置不变。',{...args,requiresSummary:false})
      }
      if(args.scope!=='session'||args.floor||args.dismissMail||!args.persona)
        return fail('no_change','本趟偏好保持不变。')
      this.emit('chat.preference',args)
      return ok('本趟语气为'+personaNames[this.persona])
    }
    if(name==='view_menu')return Object.keys(args).length?fail('invalid_arguments','完整菜单无需筛选条件。'):menuReceipt(flashbuy)
    if(name==='game_mail')return this.mailbox.voice(args.action,turn,args)
    if(this.town&&name==='vehicle_charging_control'){
      if(args.action==='start'&&(!this.station||this.driving))
        return fail('not_at_station','车辆未停在充电站，无法开始充电。')
      if(args.action==='stop'&&this.station){
        this.emit('resume')
        return ok('已停止充电，车辆继续行驶。',{version:this.snapshot().version})
      }
    }
    if(name==='vehicle_seat_position'){
      const {seat,action,distance}=args
      const position=this.snapshot().vehicle.seatPosition||{driver:0,passenger:0}
      const before=position[seat],after=nextPosition(seat,before,action,distance)
      if(action!=='query'){
        this.lastSeat={turn:turn.id,seat}
        if(after!==before)this.service.store.update(this.owner,['vehicle'],state=>{
          state.vehicle.seatPosition={...position,[seat]:after}
        })
      }
      return ok(seatName[seat]+'座椅'+seatChange(action,before,after)+'。',{seat,position:after,delta:after-before})
    }
    const extra=await this.assistant.execute(name,args,turn)
    if(extra)return extra
    if(name==='trip_status'){
      const stops=navigation.waypoints.join('、')
      const scene=this.scene()
      return ok([this.station?'在'+this.station.name+'停车充电中':this.driving?'行驶中':'已停车',location.name,'路线偏好为'+strategies[navigation.strategy],
        navigation.destination?'目的地'+navigation.destination:'无导航',stops?'途经'+stops:'',
        scene?.车速公里每小时!=null?'时速'+scene.车速公里每小时+'公里':'',
        scene?.本趟已行米数!=null?'本趟已行'+scene.本趟已行米数+'米':'',
        scene?.导航剩余米数!=null?'导航剩余'+scene.导航剩余米数+'米':'',
        scene?.附近地标?'附近有'+scene.附近地标.join('、'):''].filter(Boolean).join('，'))
    }
    if(name==='food_preference'){
      if(args.action==='read'){
        const pref=this.profiles.food(this.driver)
        return ok(pref?'司机口味为'+pref:'没有保存过司机口味。')
      }
      if(turn.source!=='voice'&&!(turn.source==='tap'&&args.action==='forget'))return fail('no_permission','不能从此来源改动司机偏好。')
      if(args.action==='save'&&privateDriverData(args.preference))return fail('privacy',privateReply)
      if(args.action==='forget'){
        this.profiles.forget(this.driver)
        return ok('司机口味已清除。')
      }
      const pref=this.profiles.remember(this.driver,args.preference)
      return pref?ok('已记住司机偏好：'+pref):fail('unknown_preference','没有已保存的口味偏好。')
    }
    if(name==='custom_skill_delete'){
      if(!['voice','tap'].includes(turn.source))return fail('no_permission','不能从此来源删除技能。')
      const deleted=await this.service.deleteSkill(this.owner,args.name)
      return deleted?ok('已删除'+deleted.name):fail('unknown_skill','找不到这项技能。')
    }
    if(name==='spawn_thinking'){
      if(turn.source!=='voice')return fail('no_permission','不能从此来源委托工作。')
      const {objective}=args
      if(typeof objective!=='string'||!objective.trim())return fail('ask_target','需要具体要求。')
      if(privateObjective(objective,turn,this.conversation))return fail('privacy',privateReply)
      const taskId=this.submitPlan(objective,turn,null,args.access)
      if(!taskId)return unknown()
      return ok('工作已受理。',{taskId,status:'accepted'})
    }
    if(['update_agent_task','get_agent_task_status','cancel_agent_task'].includes(name)){
      const tasks=args.task_id?[]:this.plans.recent()
      if(tasks.length>1)return fail('ambiguous_task','当前有多项工作，未指定目标。')
      const id=args.task_id||tasks[0]?.id
      const task=id&&this.plans.status(id)
      if(!task)return unknown()
      if(name==='get_agent_task_status'){
        const quoteId=task.receipt?.quoteId
        if(quoteId&&!this.currentQuote(quoteId))return fail('stale_quote','这份购物车预览已失效。')
        return ok(task.content||({cancelled:'已取消',failed:'未取得可靠结果。'})[task.status]||'仍在处理。',
          {taskId:id,status:task.status,...(task.advice?{advice:task.advice}:{}),...(quoteId?{quoteId,total:task.receipt.total}:{})})
      }
      if(name==='cancel_agent_task'){
        return (await this.plans.cancel(id))?ok('这项工作已取消。'):unknown()
      }
      if(turn.source!=='voice')return fail('no_permission','不能从此来源修改委托。')
      const {instruction}=args,previous=this.plans.goals.get(id)
      if(previous.cancelled)return unknown()
      if(typeof instruction!=='string'||!instruction.trim())return fail('ask_target','需要具体修改要求。')
      if(privateObjective(instruction,turn,this.conversation))return fail('privacy',privateReply)
      this.plans.update(id,instruction,turn,args.access)
      return ok('工作要求已更新。',{taskId:id,status:'accepted'})
    }
    if(name==='choose_stop'){
      const matches=this.plans.candidates().filter(t=>!args.taskId||args.taskId===t.id)
      if(matches.length>1)return fail('ambiguous_task','有多组候选地点，需指定其中一组。')
      const target=matches[0]
      return target?this.choose(target.id,target.rev,args.index,args.mode):unknown()
    }
    if(name==='respond_permission')return this.respond(turn,args.decision)
    if(name==='flashbuy'){
      const {action}=args
      if(turn.source!=='voice'||!validOrderArgs(args))
        return fail('no_permission','没有对应的点单权限。')
      const cart=flashbuy
      if(action==='view_cart')return ok(cart.preview?basketSummary(cart.preview):cart.cartItems.map(p=>p.name+' '+p.quantity+'份').join('、')||'购物车为空。',{status:'cart',cart:cart.cartItems})
      const stale=()=>fail('stale_cart','购物车已变化，请重新查看。')
      if(turn.id<this.cartTurn)return stale()
      if(action==='cancel_order'){
        if(!cart.cartItems.length||cart.order)
          return fail('no_consent','只能明确取消尚未提交的模拟订单。')
        return this.domain(name,{action},turn)
      }
      // Resolve a relative destination once for this quote. An empty basket
      // starts a new order and cannot inherit another order's destination.
      const address=deliveryAddress(args.deliveryPlace??deliveryPlaceOf(cart.preview)??pickup,navigation,this.pickupAddress)
      if(!address)return fail('delivery_unavailable','无法确认游戏送达地点，未修改订单。')
      if(action==='preview_order')return this.domain(name,{action,address},turn)
      const editing=action==='update_cart'
      const item=editing?cartLine(args,cart.cartItems):selectProduct(args)
      const quantity=args.quantity??1
      const options=Object.entries(args.options||{}).sort(([a],[b])=>a.localeCompare(b))
      if(!item)return fail('selection_required','无法唯一确定商品或购物车行，未修改。')
      if(options.some(([k,v])=>!Object.hasOwn(item.options,k)||!item.options[k].includes(v)))
        return fail('unsupported_option','这款商品没有所选规格。')
      if(!validTotal(cart.cartItems,item,quantity,editing?item:null))return fail('quantity','商品数量超出可计价范围。')
      let receipt
      if(editing){
        const changed=await this.service.execute(name,{action,lineId:item.lineId,quantity},{cockpitId:this.owner})
        const rows=this.snapshot().flashbuy.cartItems
        if(!changed.changed.includes('flashbuy')||(rows.find(p=>p.lineId===item.lineId)?.quantity??0)!==quantity)
          return fail('not_applied','商品数量未核实，请重新查看购物车。')
        this.cartTurn=turn.id
        this.expirePermission('cart_change')
        if(!rows.length)return ok(changed.content,{status:'empty'})
        receipt=await this.domain(name,{action:'preview_order',address},turn)
      }else{
        if(!cart.items.length)this.service.store.update(this.owner,['flashbuy'],s=>{s.flashbuy.items=fullMenu()})
        receipt=await this.domain(name,{action,itemId:item.id,quantity,options:args.options||{},address},turn)
      }
      return receipt
    }
    if(musicQueryTools.has(name)&&args.query)args={...args,query:canonicalTrack(this.snapshot().music.playlist,args.query)}
    if(name==='weather'&&this.town&&!args.city)args={city:'青湾镇'}
    if(name==='navigation_route_query'&&args.destination&&navigation.status==='navigating'){
      // Route previews live on a scratch store while an active route is driving the taxi.
      const preview=new CockpitService({services:this.world.services,customSkills:{list:async()=>[]},now:this.now})
      preview.store.update(this.owner,['location'],s=>{s.location=location;s.navigation.strategy=navigation.strategy})
      const result=await preview.execute(name,args,{cockpitId:this.owner})
      if(!result.changed.includes('navigation'))return fail('not_found',result.content)
      const nav=preview.snapshot(this.owner).navigation
      this.preview={destination:nav.destination,waypoints:nav.waypoints,route:nav.route}
      this.emit('preview',this.preview)
      return ok('仅预览，当前导航不变。'+result.content)
    }
    return this.domain(name,args,turn)
  }
  async choose(id,rev,index,mode='waypoint'){
    if(!Number.isInteger(index)||index<1)return fail('wrong_index','请选择有效的候选编号。')
    if(this.plans.goals.get(id)?.routeVersion!==this.routeVersion)return fail('route_changed','路线已变化，请重新查找。')
    const selection=this.plans.select(id,index,rev)
    if(!selection)return fail('stale_selection','候选已失效，请重新查找。')
    const {offer,allowed,goal}=selection
    this.journal.record('route.recheck',{id,rev,index,seconds:offer?.seconds,limit:goal.maxSeconds,allowed:Boolean(allowed)})
    if(!allowed)return fail('constraint_changed','路况或营业状态有变化，已经不满足条件，没改路线。')
    if(mode==='waypoint'&&!this.snapshot().navigation.destination)return fail('no_route','当前导航缺少终点。')
    return mode==='waypoint'
      ?this.domain('navigation_add_waypoint',{waypoint:offer.name},this.current)
      :this.domain('navigation_start',{destination:offer.name},this.current)
  }
  currentQuote(quoteId){
    const p=this.permission
    if(!p||p.id!==quoteId||p.ride!==this.id)return false
    // A work revision fences its own tools and replies. A price inquiry
    // does not replace the basket or the preview the driver may accept.
    const {preview,cartItems,address}=this.snapshot().flashbuy
    return !!preview&&cartItems.length>0&&preview.address===address&&p.digest===digest(preview)&&isDeepStrictEqual(cartItems,preview.items)
  }
  expirePermission(reason){
    if(!this.permission)return
    this.journal.record('permission.expired',{turn:this.permission.turn,reason})
    this.permission=null
    this.emit('quote.changed')
  }
  async respond(turn,decision){
    const token=this.permission
    if(turn.source!=='voice'||turn!==this.current||turn.cancelled||!this.currentQuote(token?.id))
      return fail('no_permission','没有有效的订单确认，本次未下单。')
    if(decision==='deny'){
      this.expirePermission('denied')
      this.journal.record('permission.denied',{turn:turn.id})
      return this.domain('flashbuy',{action:'cancel_order'},turn)
    }
    if(decision!=='approve')return fail('no_consent','未提供有效的订单决定。')
    const result=await this.domain('flashbuy',{action:'confirm_order',confirmed:true},turn)
    if(result.ok)this.journal.record('permission.used',{turn:turn.id})
    return result
  }
  async domain(name,args,turn) {
    const before=this.snapshot()
    let searchResult
    const res=await this.service.execute(name,args,{cockpitId:this.owner,
      onActivity:name==='navigation_search_place'?event=>{
        const progress=cockpitProgressFromActivity(event)
        if(progress&&isTerminalCockpitProgress(progress))searchResult=progress
      }:null})
    const changed=res.changed.length>0
    // A read-only annotation describes side effects, not success. A
    // service lookup still has to supply data or an updated snapshot.
    const read=readOnlyCall(name,args.action)&&Object.keys(res.data||{}).length>0
    if(!changed&&!read&&name!=='custom_skill_create')return fail('not_applied',res.content)
    if(name==='vehicle_state_query'&&args.part==='charging'){
      const schedules=this.snapshot().vehicle.chargeSchedules.map(({id,time,enabled})=>({id,enabled,...(time!=null?{time}:{})}))
      return ok(res.content,{schedules})
    }
    if(name==='vehicle_state_query'&&args.part==='comfort'){
      const {autoSeatClimate,autoSteeringWheelHeat}=this.snapshot().vehicle
      return ok(res.content,{autoSeatClimate,autoSteeringWheelHeat})
    }
    if(name==='custom_skill_list'){
      const skills=res.data.skills.map(({name,kind,trigger,reminder})=>({
        name,kind,...(kind==='event'?{trigger,reminder}:{})
      }))
      return ok(res.content,{skills})
    }
    if(name==='custom_skill_load'){
      if(!res.data.skill)return fail('unknown_skill',res.content)
      return ok(res.content,{version:res.stateVersion})
    }
    if(name==='navigation_search_place'){
      // Optional POI fields must be absent, not undefined, in a DSH tool receipt.
      const candidates=res.data.results||[]
      const places=candidates.map(p=>Object.fromEntries(
        ['name','address','distance','kind','features'].filter(k=>p[k]!=null).map(k=>[k,p[k]])))
      if(searchResult)this.publishProgress(searchResult,places)
      if(res.data.status==='error')return fail(res.data.error_code,res.content)
      if(!places.length)return fail('no_results',res.content)
      return ok(res.content,{places,query:args.query||args.category})
    }
    if(name==='navigation_route_query' && !changed && before.navigation.status==='idle')return fail('no_route',res.content)
    if(changed&&this.driving&&name==='vehicle_closure_control'&&args.action==='open'){
      this.journal.record('safety.simulation',{turn:turn.id,name,target:args.target,driving:true})
      return ok('仅在游戏中模拟，'+res.content+'。真车请安全停车后操作。',{version:res.stateVersion,simulation:true})
    }
    if(changed&&name==='vehicle_sound_control')this.emit('vehicle.sound',args.action)
    if(name==='vehicle_temperature_control' && changed){
      this.lastZone=args.zone||'driver'
      return ok(res.content,{version:res.stateVersion,appliedZone:this.lastZone})
    }
    if(routeActions.has(name) && changed){
      this.routeVersion++
      this.plans.routeChanged()
      this.preview=null
      const navigation=this.snapshot().navigation
      this.emit('route',navigation,this.routeVersion,name)
      const strategy=strategies[navigation.strategy]
      const detail=strategy&&navigation.strategy!==before.navigation.strategy&&!res.content.includes(strategy)?strategy+'，':''
      return ok(detail+res.content,{version:res.stateVersion,routeVersion:this.routeVersion,
        destination:navigation.destination||'',waypoints:navigation.waypoints,
        destinationChanged:navigation.destination!==before.navigation.destination})
    }
    if(name==='flashbuy'){
      this.cartTurn=turn.id
      this.expirePermission(args.action==='confirm_order'?'used':'cart')
      const deliveryPlace=deliveryPlaceOf(res.data?.preview??res.data?.order)
      const delivery=deliveryPlace?{deliveryPlace}:{}
      if(res.data?.requireConfirm && res.data.preview){
        const summary=basketSummary(res.data.preview)
        this.permission={id:randomUUID(),turn:turn.id,ride:this.id,digest:digest(res.data.preview)}
        this.journal.record('permission.pending',{turn:turn.id,total:res.data.preview.total})
        return ok('模拟订单，'+summary,{status:'awaiting_confirm',quoteId:this.permission.id,summary,total:res.data.preview.total,...delivery})
      }
      return ok('模拟订单：'+res.content,{status:this.snapshot().flashbuy.status,...delivery})
    }
    return ok(res.content,{version:res.stateVersion})
  }
  async close(){
    if(this.closed)return
    this.closed=true
    this.assistant.close()
    this.mailbox.close()
    this.expirePermission('closed')
    this.unsubscribe()
    this.offActivity()
    await Promise.all(this.queues.values())
    await this.plans.close()
    this.conversation.clear()
    this.assistant.saveSummary()
    await this.harness?.close()
    if(this.ownsProfiles)this.profiles.close()
    this.journal.record('session.closed')
    this.removeAllListeners()
  }
}
