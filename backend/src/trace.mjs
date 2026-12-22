import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { digest, protectedText } from './contracts.mjs'

// Only the listed scalar values can enter the replay journal. State changes
// are captured at the authority, independently of any generated reply.
export function projection({vehicle:v,music:m,navigation:n,weather:w,flashbuy:f}) {
  return {driver:v.acTemp,passenger:v.passengerTemp,rear:v.rearTemp,ac:v.ac,fan:v.acFan,
    fl:v.windowFL,fr:v.windowFR,rl:v.windowRL,rr:v.windowRR,roof:v.sunroof,lights:v.headlights,
    trunk:v.rearTrunk,frontTrunk:v.frontTrunk,horn:v.hornCount,port:v.chargePort,charging:v.charging,
    chargeLimit:v.chargeLimit,amps:v.chargingAmps,acMode:v.acMode,preheat:v.preconditioning,flash:v.flashLightsCount,
    steeringHeat:v.steeringWheelHeatLevel,steeringAuto:v.autoSteeringWheelHeat,
    heater:v.seatHeating.driver,passengerHeat:v.seatHeating.passenger,rlHeat:v.seatHeating.rearLeft,rrHeat:v.seatHeating.rearRight,
    driverSeat:v.seatPosition?.driver??0,passengerSeat:v.seatPosition?.passenger??0,
    driverVent:v.seatCooling.driver,passengerVent:v.seatCooling.passenger,rlVent:v.seatCooling.rearLeft,rrVent:v.seatCooling.rearRight,
    autoDriver:v.autoSeatClimate.driver,autoPassenger:v.autoSeatClimate.passenger,autoRL:v.autoSeatClimate.rearLeft,autoRR:v.autoSeatClimate.rearRight,
    volume:m.volume,
    mute:m.muted,playing:m.playing,track:m.currentIndex,source:m.source,
    navigation:n.status,strategy:n.strategy,navMute:n.voice.muted,view:n.viewMode,
    stops:n.waypoints.length,route:digest([n.destination,n.waypoints]),order:f.status,
    weather:w?.dayweather||null}
}
export function safeArgs(args) {
  const out={}
  for(const [k,v] of Object.entries(args||{})){
    if(typeof v==='number' || typeof v==='boolean')out[k]=v
    else if(['action','zone','mode','window','seat','part','target','light','source','kind','decision','viewMode','broadcastMode'].includes(k)
        && typeof v==='string' && /^[a-zA-Z_]{1,30}$/.test(v) && !protectedText(v))out[k]=v
    else if(k==='waypoints'&&Array.isArray(v))out.count=v.length
  }
  return out
}
export class Journal extends EventEmitter {
  id=randomUUID()
  events=[]
  start=performance.now()
  seq=0
  snapshot=null
  record(type,details={}) {
    // Never evict the starting projection: replay requires an unbroken sequence.
    const sanitized=structuredClone(details)
    if(sanitized.goal&&Object.hasOwn(sanitized.goal,'food')){
      sanitized.goal.appliesPreference=!!sanitized.goal.food
      delete sanitized.goal.food
    }
    const e={...sanitized,seq:++this.seq,ms:Math.round(performance.now()-this.start),type}
    this.events.push(e)
    this.emit('event',e)
    return e
  }
  observe(state,turn) {
    const current=projection(state)
    const delta=Object.fromEntries(Object.entries(current).filter(([k,v])=>!Object.is(this.snapshot?.[k],v)))
    this.snapshot=current
    if(Object.keys(delta).length)this.record('state',{version:state.version,turn,delta})
  }
  export(){return {id:this.id,events:structuredClone(this.events)}}
}
export function replay(trace,to=Infinity){
  const state={},steps=[]
  let last=0
  for(const event of trace.events){
    if(event.seq>to)break
    if(event.seq!==last+1) throw Error('incomplete_trace')
    if(event.type==='state')Object.assign(state,event.delta)
    if(event.type==='tool.result')steps.push({turn:event.turn,name:event.name,ok:event.ok,state:{...state}})
    last=event.seq
  }
  return {state,steps,last}
}
