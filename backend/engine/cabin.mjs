import {EventEmitter} from 'node:events'
import {randomUUID} from 'node:crypto'
import {vehicle,changeVehicle,describeVehicle} from './vehicle.mjs'
import {cart,player,playback,shop} from './entertainment.mjs'
import {navigator,navigate,findPlaces} from './navigation.mjs'

function initial(now){
  return {version:1,updatedAt:now(),vehicle:vehicle(),music:player(),navigation:navigator(),flashbuy:cart(),
    weather:{city:'杭州市',dayweather:'多云',daytemp:'28'},
    location:{name:'青湾科创园',city:'杭州市',coordinates:'120.12,30.27',source:'simulation'}}
}
export class CabinState extends EventEmitter {
  #states=new Map()
  constructor({now=Date.now}={}){super();this.now=now}
  get(id){
    if(!this.#states.has(id))this.#states.set(id,initial(this.now))
    return this.#states.get(id)
  }
  update(id,changed,mutate){
    const state=structuredClone(this.get(id))
    mutate(state)
    state.updatedAt=this.now()
    state.version++
    this.#states.set(id,state)
    this.emit(id,{changed,state:structuredClone(state)})
    return state.version
  }
}
const observe=(target,key,fn)=>{
  target.on(key,fn)
  return ()=>target.off(key,fn)
}
const inside=(t,rule)=>t>=(rule.min??-Infinity)&&t<=(rule.max??Infinity)
export class Cabin {
  events=new EventEmitter()
  constructor({store,now,customSkills,services={}}={}){
    this.store=store||new CabinState({now})
    this.skills=customSkills
    this.api=services
  }
  snapshot(id){return structuredClone(this.store.get(id))}
  subscribe(id,cb){return observe(this.store,id,cb)}
  subscribeActivity(id,cb){return observe(this.events,id,cb)}
  listSkills(id){return this.skills?.list(id)??[]}
  getSkill(id,name){return this.skills?.find(id,name)}
  deleteSkill(id,name){return this.skills?.remove(id,name)}
  async execute(name,a,{cockpitId:id,onActivity}){
    const before=this.store.get(id)
    const respond=(content,data={},changed=[])=>({content:content||'参数不适用，本次没有执行。',data,changed,stateVersion:this.store.get(id).version})
    const report=(status,message)=>{
      const e={status,message,category:'navigation'}
      onActivity?.(e)
      this.events.emit(id,e)
    }
    if(name==='vehicle_location_query')return respond(before.location.city+'，'+before.location.name)
    if(name==='vehicle_state_query')return respond(describeVehicle(before.vehicle,a.part))
    if(name==='navigation_search_place'){
      const {content,data}=await findPlaces(a,this.api,report)
      return respond(content,data)
    }
    if(name.startsWith('custom_skill_')){
      if(name==='custom_skill_list')return respond((await this.listSkills(id)).map(s=>s.name).join('、')||'没有已保存的技能')
      if(name==='custom_skill_load'){
        const skill=await this.getSkill(id,a.skill_name)
        return respond(skill?skill.name+'\n'+(skill.instructions||skill.reminder):'没有这项技能',{skill})
      }
      const skill=this.skills?.put?.(id,a)
      return respond(skill?'已保存'+skill.name:'请补全技能名称、操作步骤或温度条件。',{skill})
    }
    const part=name.split('_')[0]
    const draft=structuredClone(before[part])
    let content,data={},progress
    if(part==='vehicle')content=changeVehicle(draft,name,a)
    if(part==='navigation'){
      content=await navigate(draft,name,a,this.api,before.location,status=>{progress=status})
      if(!content&&name==='navigation_to_favorite')return respond('还没有设置该常用地址。')
      if(name==='navigation_route_query'&&!a.destination)return respond(content)
    }
    if(part==='music'){
      content=playback(draft,name,a)
      if(name==='music_state_query')return respond(content)
    }
    if(part==='flashbuy'){
      content=shop(draft,a)
      if(draft.preview&&draft.status==='awaiting_confirm')data={requireConfirm:true,preview:structuredClone(draft.preview)}
    }
    if(part==='weather'){
      const next=await this.api.weather(a.city||before.location.city)
      if(next){
        Object.assign(draft,next)
        content=next.city+'，'+next.dayweather+'，白天'+next.daytemp+'度，夜间'+next.nighttemp+'度'
      }
    }
    if(!content)return respond()
    // Commit just the command's slice so navigation can't overwrite a newer location tick.
    this.store.update(id,[part],s=>{s[part]=draft})
    if(progress)report(progress,content)
    if(name==='vehicle_temperature_control'){
      for(const {trigger,reminder,skillId} of await this.listSkills(id)){
        if(!trigger)continue
        const temperature=draft[trigger.field],previousTemperature=before.vehicle[trigger.field]
        if(inside(previousTemperature,trigger)||!inside(temperature,trigger))continue
        this.events.emit(id,{status:'skill_triggered',eventId:randomUUID(),trigger,message:reminder,skillId,temperature,previousTemperature})
      }
    }
    return respond(content,data,[part])
  }
}
