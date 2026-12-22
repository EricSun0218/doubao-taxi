import { randomUUID } from 'node:crypto'
import { selectProduct,cartLine,searchArgs,productList,basketSummary } from './basket.mjs'
import { AsyncLocalStorage } from 'node:async_hooks'
import { EventEmitter } from 'node:events'
import { CockpitService } from '../vendor/qaa/examples/smart-cockpit/service/cockpit-service.mjs'
import { cockpitProgressFromActivity, isTerminalCockpitProgress } from '../vendor/qaa/examples/smart-cockpit/client/src/projections/cockpit-activity.js'
import { skillTriggeredEvent } from '../vendor/qaa/examples/smart-cockpit/client/src/projections/environment-events.js'
import { CockpitStateStore } from '../vendor/qaa/examples/smart-cockpit/service/state-store.mjs'
import { mountHarness } from './harness.mjs'
import { mountDeepSeek } from './deepseek.mjs'
import { definitions, ok, fail, checkPolicy, cleanInput, cancelPlanRequested, protectedText, privateReply, digest, prompt, defaultPersona, productionVersion } from './contracts.mjs'
import { ChildResearch, Plans, parseGoal } from './planning.mjs'
import { createWorld,foodTags } from './world.mjs'
import { numberLabel } from './numbers.mjs'
import { useTown, gameLocation, byName, project } from './town.mjs'
import { Profiles } from './profile.mjs'
import { Journal, safeArgs } from './trace.mjs'
import { TripAssistant } from './assistant-tools.mjs'
import { GameMailbox } from './mailbox.mjs'
import { nextPosition,seatName,seatOffset } from './seats.mjs'
import { musicQueryTools,canonicalTrack } from './music.mjs'

// Scope only tool execution. Independent simulation ticks keep moving while
// a route lookup waits, but an expired tool cannot commit through the store.
class TurnStore extends CockpitStateStore {
  scope=new AsyncLocalStorage()
  update(...args){
    const valid=this.scope.getStore()
    if(valid&&!valid())throw Error('stale_turn')
    return super.update(...args)
  }
}

const specs=new Map(definitions.map(d=>[d.name,d]))
const strategies={0:'智能推荐',2:'时间优先',4:'躲避拥堵',5:'不走高速',11:'少收费',13:'高速优先',14:'大路优先'}
const routeActions=new Set(['navigation_start','navigation_add_waypoint','navigation_change_destination',
  'navigation_remove_waypoint','navigation_stop','navigation_to_favorite','navigation_set_route_strategy'])
const approve=/^(?:好的?|是的?|可以|没问题|行|确认|同意|确定|确认下单|下单吧|是的确认下单|好确认下单|确认这个订单|确定下单|确认订单|就这样下单|(?:好[的啊]?|行|可以|对|没问题|是的)?(?:就)?(?:按(?:这个|这份|刚才的|原来的)(?:订单|预览)?|照(?:这个|这样))?(?:请|麻烦)?(?:帮我|给我|替我)?(?:直接|现在|确认|确定)?下单)(?:吧|了|啦|就行)?$/
const deny=/^(?:不|不行|不要|算了|不用|别下了|取消|不同意|拒绝|取消订单|不要下单|取消下单|不用了|取消吧)$/
const explicitZone=/主驾|驾驶位|司机位|副驾|前面|前排|后边|后面|后座|后排|全车|所有|全部/
const driverReference=/我这(?:边|里|儿)|司机这边/
const unknown=()=>fail('no_plan','本趟没有匹配的后台任务。')
function resultValue(raw){
  if(raw?.result?.isError || !raw?.result?.value) return fail('execution_error','操作未生效，请检查参数或稍后再试。')
  return raw.result.value
}
export class Ride extends EventEmitter {
  id=randomUUID()
  journal=new Journal()
  mailbox=new GameMailbox()
  planner=new ChildResearch()
  queue=Promise.resolve()
  cache=new Map()
  requests=new Map()
  turn=0
  modelRequests=0
  minutes=1080
  node=15
  routeVersion=0
  closed=false
  constructor({town=true,driving=false,driver,profiles,now=Date.now,planRun,planTimeout,parallel,persona=defaultPersona,version=productionVersion,revision,world=createWorld(),inheritZone=true}={}) {
    super()
    this.now=now
    this.assistant=new TripAssistant(this)
    this.driving=driving
    this.pendingSearch=null
    this.town=town
    this.inheritZone=inheritZone
    this.persona=persona
    this.version=revision?.id||version
    this.baseVersion=revision?.base||version
    this.patch=revision?.rules||[]
    this.driver=driver||this.id
    this.profiles=profiles||new Profiles()
    this.ownsProfiles=!profiles
    this.owner=this.profiles.key(this.driver)
    this.world=town ? useTown(world,()=>this.position()) : world
    this.service=new CockpitService({store:new TurnStore({now}),now,customSkills:this.profiles.skills,services:this.world.services})
    if(town)this.service.store.update(this.owner,['location','flashbuy'],s=>{
      s.vehicle.seatPosition={driver:0,passenger:0}
      s.location=gameLocation(this.node)
      s.flashbuy.address='青湾镇 · 车内自取'
    })
    this.journal.observe(this.snapshot(),0)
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
    this.plans=new Plans({sessionId:this.id,world:this.world,minutes:()=>this.minutes,
      report:(type,data)=>this.journal.record(type,data),
      notify:notice=>{
        if(!this.plans.isCurrent(notice))return
        const source=this.plans.goals.get(notice.id)
        const isSelection=this.pendingSearch===notice.id
        if(notice.kind!=='新闻' && source.routeVersion!==this.routeVersion) {
          source.used=true
          source.items=[]
          source.content='路线已变更，请重新查找沿途地点。'
          notice={...notice,content:source.content,items:[]}
        }
        if(isSelection && notice.items.length && notice.kind!=='新闻')
          this.presented={id:notice.id,rev:notice.rev,routeVersion:this.routeVersion}
        this.emit('notice',notice)
      },
      run:planRun|| (input=>this.planner.run(input)), timeout:planTimeout,parallel})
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
          ride.planner.mount(ctx)
          if(options.configure) await options.configure(ctx,ride)
        }})
      ride.planner.harness=ride.harness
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
    return {node:this.node,next:byName.get(nav.waypoints[0]||nav.destination)??this.node,strategy:nav.strategy,minutes:this.minutes}
  }
  seatContext(){
    const positions=this.snapshot().vehicle.seatPosition
    if(!positions)return
    const {driver,passenger}=positions
    const last=this.lastSeat
    return {主驾:seatOffset(driver),副驾:seatOffset(passenger),
      刚调过:last&&last.turn>=this.turn-1?seatName[last.seat]:undefined}
  }
  context(){
    const {vehicle:v,navigation:n,music:m}=this.snapshot()
    const p=this.plans.status()
    return JSON.stringify({主驾:v.acTemp,副驾:v.passengerTemp,后排:v.rearTemp,上次温区:this.lastZone,
      座椅前后:this.seatContext(),
      音量:m.volume,音乐:m.playing?'播放':'暂停',行驶:this.driving,车辆移动状态:this.driving?'行驶中':'已停车',导航:n.status,目的地:n.destination,
      途经:n.waypoints,路线偏好:strategies[n.strategy],当前任务:p?{类别:p.kind,状态:p.status,编号:p.id}:undefined,
      地图:this.town?'青湾镇':'杭州',待确认订单:Boolean(this.permission),
      本地曲库:m.playlist.map(t=>t.title+'·'+t.artist)})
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
  instructions(){
    return [prompt({version:this.baseVersion,patch:this.patch,persona:this.persona,context:this.context(),route:this.routePhase()}),
      this.town?'单扇车窗主驾 windowFL、副驾 windowFR、左后 windowRL、右后 windowRR。紧接着说再挪一点时，沿用刚调的那张座椅。':'',
      this.driverContext()].filter(Boolean).join('\n')
  }
  startTurn(utterance,source='voice') {
    if(this.closed)throw Error('ride_closed')
    const id=++this.turn
    this.current={id,utterance:String(utterance),source,writes:new Map()}
    this.mailbox.beginTurn(this.current)
    this.journal.record('turn',{turn:id,source,characters:utterance.length,private:protectedText(utterance)})
    return this.current
  }
  async batch(calls,turn=this.current) {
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
      const cached=this.cache.get(id)
      if(cached) {
        if(cached.fingerprint===fingerprint && cached.turn===turn.id) outputs.push({callId:id,waiting:cached.promise})
        else invalid(fail('conflicting_id','重复请求没有执行。'))
        continue
      }
      if(!specs.has(c.name)) {invalid(fail('unknown_tool','本车不支持这项操作。'));continue}
      const deferred=Promise.withResolvers()
      this.cache.set(id,{...deferred,turn:turn.id,fingerprint})
      outputs.push({callId:id,waiting:deferred.promise})
      this.requests.set(id,{turn,batch})
      fresh.push({type:'tool-call',id,name:c.name,arguments:raw})
    }
    if(fresh.length) {
      this.journal.record('tool.batch',{turn:turn.id,batch,count:fresh.length})
      let results=[]
      try {({results}=await this.harness.execute(fresh,AbortSignal.timeout(10000)))}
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
      windows:turn.windows,
      names:fresh.filter(c=>receipts.some(r=>r.callId===c.id&&r.value.ok)).map(c=>c.name)})
    return receipts
  }
  async dispatch(name,args,exec) {
    const request=this.requests.get(exec.callId)
    if(!request) return fail('unauthorized','缺少有效输入。')
    request.executed=true
    const {turn,batch}=request
    const process=async()=>{
      const start=performance.now()
      if(name==='vehicle_temperature_control'&&turn.source==='voice'){
        const text=cleanInput(turn.utterance)
        const local=driverReference.test(text)&&!explicitZone.test(text)&&!/车窗|座椅/.test(text)
        const follow=this.inheritZone&&this.lastZone&&!explicitZone.test(text)&&
          (args.action!=='set'||/再|刚才|继续|改成/.test(text))
        const zone=local?'driver':follow?this.lastZone:args.zone
        if(zone!==args.zone){
          this.journal.record('tool.normalized',{turn:turn.id,name,fields:['zone'],from:safeArgs(args),
            to:safeArgs({...args,zone}),types:{zone:typeof args.zone},reason:local?'driver_reference':'last_zone'})
          args={...args,zone}
        }
      }
      this.journal.record('tool.start',{name,turn:turn.id,batch,args:safeArgs(args)})
      let value
      try {
        const valid=()=>!this.closed&&!turn.cancelled&&turn.id===this.turn&&!exec.signal.aborted
        if(!valid())value=fail('stale_turn','指令已过期。')
        else {
          value=checkPolicy(name,args,{utterance:turn.utterance})
          if(!value){
            const write=name.endsWith('_control')||['flashbuy','navigation_add_waypoint','choose_stop','music_next','music_previous','schedule_reminder','notes','memory','enter_sleep','game_mail','vehicle_seat_position'].includes(name)
            const key=write?digest([name,Object.entries(args).sort(([a],[b])=>a.localeCompare(b))]):null
            const known=key&&turn.writes.get(key)
            if(known){
              value={...known,reused:true}
              this.journal.record('tool.deduplicated',{turn:turn.id,name,batch})
            }else{
              value=await this.service.store.scope.run(valid,()=>this.perform(name,args,turn))
              if(key&&value.ok)turn.writes.set(key,value)
              if(name==='vehicle_window_control'&&value.ok)(turn.windows??=new Set()).add(args.window||'windowFL')
            }
          }
        }
      }catch(error){
        value=error?.message==='stale_turn'?fail('stale_turn','指令已过期。'):fail('tool_error','这项操作未完成，请稍后再试。')
      }
      this.journal.record('tool.result',{name,batch,turn:turn.id,ok:value.ok,code:value.code,
        durationMs:Math.round((performance.now()-start)*100)/100,version:this.snapshot().version})
      return value
    }
    // Commit side-effects in provider order even when native parallel calls fan out.
    const result=this.queue.then(process,process)
    this.queue=result.then(()=>{},()=>{})
    return result
  }
  async command(text,commands,source='voice'){
    const turn=this.startTurn(text,source)
    const results=await this.batch(commands.map(([name,args={}])=>({call_id:randomUUID(),name,arguments:args})),turn)
    return results.map(x=>x.value)
  }
  submitPlan(goal,key,scheduledId){
    const id=this.plans.submit(goal,key,scheduledId)
    this.plans.goals.get(id).routeVersion=this.routeVersion
    if(goal.kind!=='新闻'){this.presented=null;this.pendingSearch=id}
    return id
  }
  async perform(name,args,turn) {
    const text=turn.utterance
    const normalized=cleanInput(text)
    const {navigation,location}=this.snapshot()
    if(name==='conversation_preference'){
      if(turn.source!=='voice'||(!args.persona&&!args.initiative)||!this.listenerCount('chat.preference')||
         /这次|这句|这句话|这一句|这个问题|先别改|不要改|不用改|比如|假如|如果/.test(normalized))
        return fail('no_change','本趟偏好保持不变。')
      this.emit('chat.preference',args)
      return ok(args.initiative==='pause'?'好，先不打扰你。':args.initiative==='resume'?'好，咱接着聊。':'好，接下来就按你喜欢的方式聊。')
    }
    if(name==='game_mail')return this.mailbox.voice(args.action,turn)
    if(name==='vehicle_seat_position'){
      const {seat,action,distance}=args
      const position=this.snapshot().vehicle.seatPosition||{driver:0,passenger:0}
      const before=position[seat],after=nextPosition(seat,before,action,distance)
      if(action!=='query'){
        const named=/座椅|座位|椅子|主驾|副驾|驾驶座/.test(normalized)
        const follow=this.lastSeat?.turn===turn.id-1&&this.lastSeat.seat===seat&&/再|还|刚才|复位|还原/.test(normalized)
        const driver=/主驾|驾驶座|我这边|我的座/.test(normalized),passenger=/副驾|旁边的座/.test(normalized)
        const wrongSeat=driver!==passenger&&driver!==(seat==='driver')
        const front=/往前|向前|靠前|前移|朝前/.test(normalized),back=/往后|向后|靠后|后移|朝后/.test(normalized)
        const wrongDirection=front!==back&&action!==(front?'forward':'backward')
        if(turn.source==='voice'&&(!named&&!follow||wrongSeat||wrongDirection||/后排座|后座|左后座|右后座/.test(normalized)))
          return fail('seat_required','请指定要调节的主驾或副驾座椅。')
        this.lastSeat={turn:turn.id,seat}
        if(after!==before)this.service.store.update(this.owner,['vehicle'],state=>{
          state.vehicle.seatPosition={...position,[seat]:after}
        })
      }
      const limit=after===before&&['forward','backward'].includes(action)
      return ok(seatName[seat]+'座椅'+(limit?'已到限位，':'')+seatOffset(after)+'。',{seat,position:after})
    }
    const extra=await this.assistant.execute(name,args,turn)
    if(extra)return extra
    if(name==='trip_status'){
      const stops=navigation.waypoints.join('、')
      return ok([this.driving?'行驶中':'已停车',location.name,'路线偏好为'+strategies[navigation.strategy],
        navigation.destination?'目的地'+navigation.destination:'无导航',stops?'途经'+stops:''].filter(Boolean).join('，'))
    }
    if(name==='food_preference'){
      if(args.action==='read'){
        const pref=this.profiles.food(this.driver)
        return ok(pref?'司机口味为'+pref:'没有保存过司机口味。')
      }
      if(/乘客|客人|他喜欢|她喜欢/.test(text))return fail('privacy','不保存乘客偏好。')
      if(args.action==='forget'){
        if(!/忘|删|清除|别记/.test(text))return fail('no_consent','没有收到清除要求。')
        this.profiles.forget(this.driver)
        return ok('司机口味已清除。')
      }
      if(/(?:别|不要|不必|不用|暂不)(?:记|存|保存)|(?:这次|今天|现在|临时|今晚)(?:我)?(?:只|先)?(?:想|要|吃)/.test(normalized))
        return fail('no_consent','本次口味不保存。')
      const pref=this.profiles.remember(this.driver,text,args.preference)
      return pref?ok('已记住司机偏好：'+pref):fail('unknown_preference','请说说你喜欢的口味。')
    }
    if(name==='custom_skill_delete'){
      if(!/删|取消|移除|不用了/.test(text))return fail('no_consent','请确认要删除的技能。')
      const deleted=await this.service.deleteSkill(this.owner,args.name)
      return deleted?ok('已删除'+deleted.name):fail('unknown_skill','找不到这项技能。')
    }
    if(name==='plan_trip'||name==='update_plan'){
      const linked=turn.planContext
      if(linked&&args.taskId&&args.taskId!==linked.taskId)return unknown()
      const id=linked?linked.taskId:args.taskId||this.plans.latest
      const updating=linked?Boolean(id):name==='update_plan'||Boolean(id&&/改成|改找|换成|改为|其他不变/.test(normalized))
      const previous=updating?this.plans.goals.get(id):null
      if(updating && (!previous || previous.cancelled))return unknown()
      const preference=this.profiles.food(this.driver)
      const goal=parseGoal(text,linked?.goal||previous?.goal,preference) || parseGoal(args.request,previous?.goal,preference)
      if(!goal)return fail('ask_target','想查哪种地点或资讯？')
      if(updating) {
        if(linked?.taskId===id&&digest(previous.goal)===digest(goal)){
          this.journal.record('tool.deduplicated',{turn:turn.id,name})
          const task=this.plans.status(id)
          return ok(task.content||'这项查询已经受理。',{taskId:id,status:task.status,reused:true})
        }
        this.plans.update(id,goal)
        turn.lastPlan={goal,taskId:id}
        if(linked)turn.planContext=turn.lastPlan
        this.plans.goals.get(id).routeVersion=this.routeVersion
        if(goal.kind!=='新闻'){this.presented=null;this.pendingSearch=id}
        return ok('已更新要求，正在重新核实，尚未改路线。',{taskId:id,status:'accepted'})
      }
      const taskId=this.submitPlan(goal,String(turn.id))
      turn.lastPlan={goal,taskId}
      if(linked)turn.planContext=turn.lastPlan
      return ok('已受理，正在查证，稍后通知。',{taskId,status:'accepted'})
    }
    if(name==='plan_status'){
      const task=this.plans.status(args.taskId)
      return task?ok(task.content||({cancelled:'已取消',failed:'查证失败'})[task.status]||'还在查证。',{taskId:task.id,status:task.status}):unknown()
    }
    if(name==='cancel_plan'){
      if(!cancelPlanRequested(normalized))
        return fail('no_consent','没有取消后台工作。')
      const id=args.taskId||this.plans.latest
      if(this.presented?.id===id)this.presented=null
      return (await this.plans.cancel(id))?ok('这项工作已取消。'):unknown()
    }
    if(name==='choose_stop'){
      const {id,rev}=this.presented||{}
      if(!id || (args.taskId && id!==args.taskId))return unknown()
      return this.choose(id,rev,args.index,text)
    }
    if(name==='navigation_add_waypoint' && this.presented) {
      const {id,rev}=this.presented
      const items=this.plans.status(id)?.items||[]
      const index=items.findIndex(x=>x.name===args.waypoint)
      if(index>=0)return this.choose(id,rev,index+1,text,args.insertPosition)
      if(!this.recentPlaces?.includes(args.waypoint)&&(numberLabel(normalized,'第')||/刚才|刚刚|那家/.test(normalized)))return fail('stale_selection','请重新确认候选。')
    }
    if(name==='respond_permission'||(name==='flashbuy' && args.action==='confirm_order'))
      return this.respond(turn,args.decision||'approve')
    if(name==='flashbuy'){
      if(['add_to_cart','update_cart'].includes(args.action))this.expirePermission('cart_change')
      if(args.action==='search')args=searchArgs(args)
      if(['add_to_cart','update_cart'].includes(args.action)){
        const onlyPrice=/多少钱|什么价格|查价|价格多少|怎么卖/.test(normalized)&&!/帮我点|加到购物车|加入购物车|改成|改为/.test(normalized)
        if(approve.test(normalized)||onlyPrice||/只(?:是|想)?(?:看|查|问)|不要买|不要点|别加购|先别点|不要修改|别改/.test(normalized))
          return fail('selection_required','请先选定商品，购物车没有更改。')
      }
      if(args.action==='update_cart'){
        const row=cartLine(args,text,this.snapshot().flashbuy.cartItems)
        if(!row)return fail('selection_required','请确认购物车里要修改的商品和数量，当前没有修改。')
        const changed=await this.service.execute(name,{action:'update_cart',itemId:row.id,quantity:args.quantity},{cockpitId:this.owner})
        const after=this.snapshot().flashbuy.cartItems.find(p=>p.lineId===row.lineId)
        if(!changed.changed.includes('flashbuy')||(after?.quantity??0)!==args.quantity)
          return fail('not_applied','商品数量未核实，请重新查看购物车。')
        if(!this.snapshot().flashbuy.cartItems.length){
          this.expirePermission('cart')
          return ok(changed.content)
        }
        return this.domain(name,{action:'preview_order'},turn)
      }
      if(args.action==='add_to_cart'){
        const cart=this.snapshot().flashbuy
        const item=selectProduct(args,text,cart.items)
        if(!item)return fail('selection_required','没有唯一匹配的商品，请再确认名称。')
        // A repeated add in the same turn is a retry, even if the model
        // changed between the product name and its internal id.
        const productKey='basket:'+item.id
        if(turn.writes.has(productKey))return {...turn.writes.get(productKey),reused:true}
        if(!cart.items.some(p=>p.id===item.id))
          await this.service.execute('flashbuy',{action:'search',query:item.name,category:item.category},{cockpitId:this.owner})
        const receipt=await this.domain(name,{...args,itemId:item.id,query:item.name,category:item.category},turn)
        if(receipt.ok)turn.writes.set(productKey,receipt)
        return receipt
      }
    }
    if(musicQueryTools.has(name)&&args.query)args={...args,query:canonicalTrack(this.snapshot().music.playlist,args.query)}
    if(name==='weather'&&this.town&&!args.city)args={city:'青湾镇'}
    if(name==='navigation_search_place'){
      const query=args.query||args.category
      if(/^(?:附近的?)?(?:餐馆|餐厅|饭店|美食|restaurant)$/i.test(query)&&!turn.searchedFood){
        const preference=foodTags(normalized).join('、')||this.profiles.food(this.driver)
        if(preference&&!/不按|不考虑|不用管|不看口味|随便吃/.test(normalized))args={...args,query:preference}
      }
      if(/餐馆|餐厅|饭店|美食|restaurant/i.test(query)||foodTags(query).length)turn.searchedFood=true
    }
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
    if(['navigation_start','navigation_change_destination','navigation_add_waypoint'].includes(name)&&this.recentPlaces){
      const key=name==='navigation_add_waypoint'?'waypoint':'destination'
      const proposed=cleanInput(args[key]||'')
      const ordinal=numberLabel(normalized,'第','(?:家|个|处|间|站|$)')
      if(ordinal&&/^(?:刚才的?)?第[一二三四五六七八九十两百0-9]+(?:家|个|处|间|站)?$/.test(proposed)){
        const selected=this.recentPlaces[ordinal-1]
        if(!selected||numberLabel(proposed,'第')!==ordinal)return fail('wrong_index','请确认要去第几家。')
        args={...args,[key]:selected}
      }
      const exact=this.recentPlaces.filter(p=>proposed.endsWith(cleanInput(p)))
      if(exact.length===1 && normalized.includes(cleanInput(exact[0])))args={...args,[key]:exact[0]}
    }
    return this.domain(name,args,turn)
  }
  async choose(id,rev,index,text,insertPosition){
    const normalized=cleanInput(text)
    const ordinal=numberLabel(normalized,'第')
    const stopRequest=/加入|加上|加到|添加|加个|途经|经停|经过|绕到|顺路去|顺道去|顺路停|中途去|加一站|路过/.test(normalized)
    const selectsStop=ordinal&&/(?:选|去|要|就|定|加)(?:择|去|到|了|在|是)?第/.test(normalized)
    if(!Number.isInteger(index)||!(stopRequest||selectsStop)||
       /先别|不要|不用|别加|不加|只查|别改|先不|不选|只看|还没|介绍|怎么样|多少钱|哪家|为什么|假如|如果|要是|还是第|或者/.test(normalized))
      return fail('no_consent','请明确要加哪家作途经点。')
    if(ordinal && ordinal!==index)return fail('wrong_index','请重新确认第几家。')
    if(this.presented?.routeVersion!==this.routeVersion)return fail('route_changed','路线已变化，请重新查找。')
    const selection=this.plans.select(id,index,rev)
    if(!selection)return fail('stale_selection','候选已失效，请重新查找。')
    const {offer,allowed,goal}=selection
    this.journal.record('route.recheck',{id,rev,index,seconds:offer?.seconds,limit:goal.maxSeconds,allowed:Boolean(allowed)})
    if(!allowed)return fail('constraint_changed','路况或营业状态有变化，已经不满足条件，没改路线。')
    const hasTarget=Boolean(this.snapshot().navigation.destination)
    if(!hasTarget&&(stopRequest||!/(?:去|导航|出发)/.test(normalized)))return fail('no_route','请先告诉我最终要去哪里。')
    const result=hasTarget?await this.domain('navigation_add_waypoint',{waypoint:offer.name,insertPosition},this.current)
      :await this.domain('navigation_start',{destination:offer.name},this.current)
    if(result.ok){
      this.plans.goals.get(id).used=true
      this.presented=null
      return result
    }
    return result
  }
  expirePermission(reason){
    if(this.permission)this.journal.record('permission.expired',{turn:this.permission.turn,reason})
    this.permission=null
  }
  async respond(turn,decision){
    const token=this.permission
    const preview=this.snapshot().flashbuy.preview
    const text=cleanInput(turn.utterance)
    if(!token||turn.source!=='voice'||turn.id<=token.turn ||
       token.digest!==digest(preview) || token.ride!==this.id)
      return fail('no_permission','没有有效的订单确认，本次未下单。')
    // A later explicit order confirmation still refers to the same
    // unchanged preview. Bare yes/no binds only to its own prompt.
    if(turn.id!==token.turn+1&&!/下单|订单/.test(text))return fail('no_consent','要确认刚才的模拟订单吗？')
    if(deny.test(text)){
      this.permission=null
      this.journal.record('permission.denied',{turn:turn.id})
      return this.domain('flashbuy',{action:'cancel_order'},turn)
    }
    if(decision!=='approve'||!approve.test(text))return fail('no_consent','请明确确认订单。')
    this.permission=null
    this.journal.record('permission.used',{turn:turn.id})
    return this.domain('flashbuy',{action:'confirm_order',confirmed:true},turn)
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
    const readOnly=['vehicle_state_query','vehicle_location_query','music_state_query','navigation_search_place',
      'custom_skill_list','custom_skill_load'].includes(name)||(name==='navigation_route_query'&&!args.destination)
    if(!changed && !readOnly && name!=='custom_skill_create')return fail('not_applied',res.content)
    if(name==='custom_skill_load'){
      if(!res.data.skill)return fail('unknown_skill',res.content)
      const lines=res.content.split('\n')
      lines[1]=lines[1].replace('spawn_thinking','plan_trip')
      return ok(lines.join('\n'),{version:res.stateVersion})
    }
    if(name==='navigation_search_place'){
      // Optional POI fields must be absent, not undefined, in a DSH tool receipt.
      const places=(res.data.results||[]).map(p=>Object.fromEntries(
        ['name','address','distance','kind','features'].filter(k=>p[k]!=null).map(k=>[k,p[k]])))
      this.recentPlaces=places.map(r=>r.name)
      if(searchResult)this.publishProgress(searchResult,places)
      if(res.data.status==='error')return fail(res.data.error_code,res.content)
      if(!places.length)return fail('no_results',res.content)
      return ok(res.content,{places,query:args.query||args.category})
    }
    if(name==='navigation_route_query' && !changed && before.navigation.status==='idle')return fail('no_route',res.content)
    if(changed&&this.driving&&((name==='vehicle_closure_control'&&args.action==='open')||
        (name==='vehicle_charging_control'&&args.action==='start'))){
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
      this.preview=null
      this.emit('route',this.snapshot().navigation,this.routeVersion)
    }
    if(name==='flashbuy'){
      this.expirePermission('cart')
      if(args.action==='search'){
        const items=this.snapshot().flashbuy.items
        const listing=productList(items)
        return ok('搜索结果：'+listing+'。未加购。明确点单需继续调用 add_to_cart，使用商品名和数量，拿到预览后才能询问确认。查价只报候选。',
          {status:'selecting',listing})
      }
      if(res.data?.requireConfirm && res.data.preview){
        this.permission={turn:turn.id,ride:this.id,digest:digest(res.data.preview)}
        this.journal.record('permission.pending',{turn:turn.id,total:res.data.preview.total})
        return ok('模拟订单，'+basketSummary(res.data.preview)+'请确认是否下单。',{status:'awaiting_confirm',summary:basketSummary(res.data.preview),total:res.data.preview.total})
      }
      return ok('模拟订单：'+res.content)
    }
    return ok(res.content,{version:res.stateVersion})
  }
  async close(){
    if(this.closed)return
    this.closed=true
    this.assistant.close()
    this.mailbox.close()
    this.expirePermission('closed')
    this.presented=null
    this.unsubscribe()
    this.offActivity()
    await this.queue
    await this.plans.close()
    this.assistant.saveSummary()
    await this.harness?.close()
    if(this.ownsProfiles)this.profiles.close()
    this.journal.record('session.closed')
    this.removeAllListeners()
  }
}
