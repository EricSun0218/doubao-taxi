// Diagnostic bench only. Passenger cards never enter this interface or the driver's microphone.
import { MultiZoneCoordinator, ZONES } from '../vendor/qaa/examples/smart-cockpit/gateway/multi-zone/coordinator.mjs'
import { ZONE_RULES } from '../vendor/qaa/examples/smart-cockpit/gateway/multi-zone/policy.mjs'
import { completion } from './deepseek.mjs'
import { unsafeInput } from './contracts.mjs'

const targets=['vehicle_window_control','vehicle_temperature_control','vehicle_comfort_control']
const bySeat={driver:'windowFL',passenger:'windowFR',rearLeft:'windowRL',rearRight:'windowRR'}
const seatOf=Object.fromEntries(Object.entries(ZONES).map(([key,label])=>[label,key]))
const schema={type:'object',required:['zone','action'],additionalProperties:false,properties:{
  zone:{type:'string',enum:Object.keys(ZONES)},targetZone:{type:'string',enum:[...Object.keys(ZONES),'all']},tool:{type:'string',enum:targets},
  action:{type:'string',enum:['open','close','set','vent','increase','decrease','repeat']},
  target:{type:'string',enum:['seat_heater','seat_cooler']},value:{type:'number'}
}}
async function interpret(text,previous){
  const {message}=await completion({json:true,messages:[
    {role:'system',content:ZONE_RULES+
      '\n只解析请求，不调用工具或组织口头答复。返回 JSON {"requests":[...]}，每条格式为'+JSON.stringify(schema)+
      '。发言者 zone 使用以下位置标识：'+JSON.stringify(ZONES)+'。按发言顺序保留各人请求，包括有冲突的要求。'+
      '仅明确指定其他位置或全车时填 targetZone。位置使用上述标识，设备标识由执行端转换。'+
      'tool 填工具名，value 表示温度、幅度或档位。承接最近相关动作可以用 action=repeat 并省略 tool。无法判断时返回空数组。'},
    {role:'user',content:JSON.stringify({上一轮成功动作:previous,本批发言:text})}
  ]})
  return JSON.parse(message.content).requests
}
function resolve(r,prev){
  const {action,tool}=r
  const zone=r.targetZone||r.zone
  if(!Object.hasOwn(bySeat,zone))return null
  if(action==='repeat')return prev?resolve({...prev,zone,targetZone:zone},null):null
  if(!targets.includes(tool))return null
  if(tool==='vehicle_window_control'){
    const window=bySeat[zone]
    return {resource:window,tool,args:{action,window,...(action==='set'?{level:r.value}:{})},request:r}
  }
  if(tool==='vehicle_temperature_control'){
    const tempZone=zone.startsWith('rear')?'rear':zone
    return {resource:'temperature:'+tempZone,tool,args:{zone:tempZone,action,
      ...(action==='set'?{temperature:r.value}:{delta:r.value||1})},request:r}
  }
  if(!['seat_heater','seat_cooler'].includes(r.target))return null
  return {resource:'seat:'+zone,tool,args:{seat:zone,target:r.target,action,...(action==='set'?{level:r.value}:{})},request:r}
}
export class ZoneBench {
  constructor(ride,{parse=interpret,mergeMs=300,timeoutMs=30000,onBatch=()=>{},onHold=()=>{}}={}){
    this.ride=ride
    this.parse=parse
    this.queue=Promise.resolve()
    this.coordinator=new MultiZoneCoordinator({
      mergeMs,timeoutMs,collect:onHold,publish:onBatch,
      submit:([item])=>{this.queue=this.queue.then(()=>this.execute(item.text)).catch(()=>({status:'failed',committed:[]}))}
    })
  }
  async execute(text){
    // Only a single unambiguous commit from the immediately preceding turn
    // can supply a missing object. A rejection or unrelated turn consumes it.
    const at=this.ride.turn
    let latest=this.lastTurn===at?this.latest:null
    this.latest=null
    if(unsafeInput(text))return {status:'blocked',committed:[]}
    const requests=await this.parse(text,latest)
    if(this.ride.turn!==at)return {status:'cancelled',committed:[]}
    this.ride.journal.record('zone.interpret',{method:'semantic',size:Array.isArray(requests)?requests.length:0})
    if(this.coordinator.closed)return {status:'cancelled',committed:[]}
    const speakers=new Set([...text.matchAll(/^【(.+?)】/gm)].map(m=>seatOf[m[1]]))
    const resources=new Map(),conflicts=new Set()
    if(!Array.isArray(requests)||requests.length>20)return {status:'clarify',conflicts:['unclear'],committed:[]}
    for(const request of requests){
      if(!request||!speakers.has(request.zone)){conflicts.add('unclear');continue}
      const locations=request.targetZone==='all'?Object.keys(bySeat):[request.targetZone]
      for(const targetZone of locations){
        const event=resolve({...request,targetZone},latest)
        if(!event){conflicts.add('unclear');continue}
        latest=event.request
        const prior=resources.get(event.resource)
        if(prior&&JSON.stringify(prior.args)!==JSON.stringify(event.args))conflicts.add(event.resource)
        resources.set(event.resource,event)
      }
    }
    const allowed=[...resources.values()].filter(e=>!conflicts.has(e.resource))
    const receipts=allowed.length?await this.ride.command(text,allowed.map(e=>[e.tool,e.args]),'zone_lab'):[]
    const committed=allowed.filter((_,i)=>receipts[i]?.ok)
    if(!conflicts.size&&committed.length===1&&allowed.length===1){
      this.latest=committed[0].request
      this.lastTurn=this.ride.turn
    }
    return {status:conflicts.size||!committed.length?'clarify':'complete',conflicts:[...conflicts],
      committed:committed.map(e=>e.resource)}
  }
  close(){this.coordinator.close()}
}
