import { EventEmitter } from 'node:events'
import { town, stationFor, gameLocation, pathBetween } from './town.mjs'

const {nodes,laneOffset}=town
const exits=nodes.map(()=>[])
for(const {a,b} of town.edges){exits[a].push(b);exits[b].push(a)}
const dist=([x,z],[u,v])=>Math.hypot(u-x,v-z)
const add=([x,z],[dx,dz],scale=1)=>[x+dx*scale,z+dz*scale]
const direction=x=>Math.abs(x)<1e-5?0:Math.sign(x)
const tangent=([x,z],[u,v])=>[direction(u-x),direction(v-z)]
const right=([x,z])=>[-z,x]
const mix=(a,b,t)=>[a[0]*(1-t)+b[0]*t,a[1]*(1-t)+b[1]*t]
const angle=([x,z])=>Math.atan2(x,-z)
const cap=(x,a,b)=>Math.max(a,Math.min(b,x))

// Center-line graph to a right-hand lane. Short junctions use a smaller
// radius; a reversal at a pickup gets its own semicircle rather than a jump.
export function laneFor(ids){
  const full=ids.map(n=>Array.isArray(n)?n:nodes[n]).filter((p,i,all)=>!i||dist(p,all[i-1])>.001)
  const pts=full.filter((p,i)=>{
    if(!i||i===full.length-1)return true
    const a=tangent(full[i-1],p),b=tangent(p,full[i+1])
    return a[0]!==b[0]||a[1]!==b[1]
  })
  if(pts.length<2)return pts
  const lane=[add(pts[0],right(tangent(pts[0],pts[1])),laneOffset)]
  for(let i=1;i<pts.length;i++){
    const p=pts[i],d=tangent(pts[i-1],p),v=right(d)
    if(i===pts.length-1){lane.push(add(p,v,laneOffset));break}
    const next=tangent(p,pts[i+1]),out=right(next)
    if(d[0]===-next[0]&&d[1]===-next[1]){
      for(let j=0;j<=24;j++){
        const a=Math.PI*j/24
        lane.push(add(add(p,v,Math.cos(a)*laneOffset),d,Math.sin(a)*laneOffset))
      }
    }else{
      const radius=Math.min(6,dist(pts[i-1],p)*.47,dist(p,pts[i+1])*.47)
      const a=add(add(p,d,-radius),v,laneOffset)
      const b=add(add(p,v,laneOffset),out,laneOffset)
      const c=add(add(p,next,radius),out,laneOffset)
      for(let j=0;j<=18;j++){
        const t=j/18
        lane.push(mix(mix(a,b,t),mix(b,c,t),t))
      }
    }
  }
  return lane
}
export function measure(points){
  const segments=[]
  let length=0
  for(let i=1;i<points.length;i++){
    const a=points[i-1],b=points[i],size=dist(a,b)
    if(size<.0001)continue
    segments.push({a,b,size,at:length,yaw:angle([b[0]-a[0],b[1]-a[1]])})
    length+=size
  }
  const sample=distance=>{
    if(!segments.length)return {x:points[0]?.[0]||0,z:points[0]?.[1]||0,yaw:0}
    const s=segments.find(seg=>distance<seg.at+seg.size)||segments.at(-1)
    const [x,z]=mix(s.a,s.b,cap((distance-s.at)/s.size,0,1))
    return {x,z,yaw:s.yaw}
  }
  return {length,sample,segments}
}

// Measure the stop along the actual lane, after any bend or replan. A
// nearest graph node can be several car lengths away from the station.
function stationDistance(path,from,{road,curb}){
  const target=add(road,tangent(road,curb),laneOffset)
  for(const {a,b,size,at} of path.segments){
    if(at+size<from)continue
    const offset=cap(((target[0]-a[0])*(b[0]-a[0])+(target[1]-a[1])*(b[1]-a[1]))/size,0,size)
    if(at+offset>=from&&dist(target,mix(a,b,offset/size))<.01)return at+offset
  }
  return Infinity
}

export class AutoDrive extends EventEmitter {
  speed=0
  meters=0
  odometer=0
  seconds=0
  generation=0
  parked=true
  roadsUsed=new Map()
  constructor(ride,{cruise=4.2,pickup=false}={}){
    super()
    this.ride=ride
    this.pickup=pickup
    this.cruise=cruise
    this.pose={x:-laneOffset,z:0,yaw:Math.PI}
    ride.approach=()=>this.speed>0?this.continuation():null
    this.onRoute=(n,version,action)=>this.route(n,action)
    this.onResume=()=>{
      if(!ride.station)return
      ride.leaveStation()
      this.parked=false
      ride.driving=true
      this.emit('change',this.frame())
    }
    ride.on('route',this.onRoute)
    ride.on('resume',this.onResume)
  }
  // A car cannot reverse along the previous lane when the nearest intersection
  // happens to be behind it. Finish a bend already in progress, then join a
  // route starting at the first reachable junction in the direction of travel.
  continuation(){
    const current=this.path
    if(!current || !current.length)return null
    const prefix=[]
    const end=current.length
    for(let at=this.meters;at<end-.02;at+=.25){
      const p=current.sample(at)
      const point=[p.x,p.z]
      prefix.push(point)
      const d=[Math.round(Math.sin(p.yaw)),Math.round(-Math.cos(p.yaw))]
      if(Math.abs(Math.sin(p.yaw)-d[0])+Math.abs(-Math.cos(p.yaw)-d[1])>1e-4)continue
      const center=add(point,right(d),-laneOffset)
      let anchor=-1,distance=Infinity
      for(const node of this.ids){
        const vec=add(nodes[node],center,-1)
        const reach=vec[0]*d[0]+vec[1]*d[1]
        if(reach>.03&&reach<distance&&Math.abs(vec[0]*d[1]-vec[1]*d[0])<.01){
          anchor=node
          distance=reach
        }
      }
      if(anchor>=0)return {prefix:prefix.slice(0,-1),center,anchor,distance:at-this.meters+distance}
    }
    return {prefix:[...prefix,[this.pose.x,this.pose.z]],anchor:this.ids.at(-1),distance:end-this.meters}
  }
  route(nav,action){
    const guided=nav.status==='navigating'&&nav.route?.legs.length
    const legs=guided?nav.route.legs:[]
    const join=this.continuation()
    const ids=[join?.anchor??this.ride.node]
    const station=this.ride.station
    this.destinationStation=guided&&stationFor(nav.destination,legs.at(-1).path.at(-1))
    if(station&&guided&&(action==='navigation_start'||nav.destination!==this.destination)
      &&this.destinationStation!==station)this.ride.leaveStation()
    this.stops=[]
    for(const [i,leg] of legs.entries()){
      const node=leg.path.at(-1),terminal=i===legs.length-1
      const path=!i&&join?pathBetween(join.anchor,node,nav.strategy).path:leg.path
      ids.push(...path.slice(1))
      const name=terminal?nav.destination:nav.waypoints[i]
      const site=terminal?this.destinationStation:stationFor(name,node)
      if(!terminal||site&&site!==this.ride.station)this.stops.push({name,node,station:site,terminal,index:ids.length-1})
    }
    this.destination=guided?nav.destination:null
    this.visited=[]
    this.follow(ids,join)
  }
  // The navigation tool owns the itinerary. Its last point is not a brake
  // command. Extend only the physical lane, never the stored waypoints.
  follow(ids,join){
    this.generation++
    const usage=(a,b)=>this.roadsUsed.get(Math.min(a,b)*nodes.length+Math.max(a,b))||0
    let extra=0
    // Keep a bounded look-ahead. End each section on a straight long enough
    // to join the next curve without changing the taxi's pose or velocity.
    for(let last=0;extra<400||last<32;){
      const a=ids.at(-1),origin=nodes[a]
      const incoming=ids.length>1?tangent(nodes[ids.at(-2)],origin):
        join?.center?tangent(join.center,origin):[0,-1]
      const score=b=>{
        const d=tangent(origin,nodes[b])
        const straight=incoming[0]*d[0]+incoming[1]*d[1]
        return straight<0?Infinity:usage(a,b)*2-straight
      }
      const b=exits[a].reduce((p,q)=>score(p)<=score(q)?p:q)
      this.roadsUsed.set(Math.min(a,b)*nodes.length+Math.max(a,b),usage(a,b)+1)
      ids.push(b)
      last=dist(origin,nodes[b])
      extra+=last
    }
    this.ids=ids
    const centers=[...ids]
    // A straight route on the far side needs two round turns, one into
    // the curb lane and one back after departure. Keep the itinerary intact.
    for(const {station,index} of this.stops.toReversed()){
      if(!station)continue
      const {road,curb}=station
      const incoming=nodes[ids[index-1]]??join?.center
      if(!incoming)continue
      const d=tangent(incoming,road),out=tangent(road,nodes[ids[index+1]])
      if(d[0]===out[0]&&d[1]===out[1]&&dist(add(road,right(d),laneOffset),curb)>dist(road,curb))
        centers.splice(index,1,add(road,d,2*laneOffset),add(road,d,-2*laneOffset))
    }
    let lane=laneFor(join?.center?[join.center,...centers]:centers)
    // The pickup bay faces north. Departing to the south requires a real
    // lane change around a semicircle, including the extra time and distance.
    if(this.pickup&&this.generation===1&&this.ids[0]===15&&lane[0][0]<0){
      const turn=Array.from({length:48},(_,i)=>[laneOffset*Math.cos(i*Math.PI/48),-laneOffset*Math.sin(i*Math.PI/48)])
      lane=[...turn,...lane]
    }
    if(join?.prefix.length){
      if(!join.center&&lane.length>1){
        const start=join.prefix.at(-1),end=lane[0]
        const d=[Math.sin(this.pose.yaw),-Math.cos(this.pose.yaw)]
        const control=add(start,d,dist(start,end))
        for(let i=1;i<14;i++){
          const t=i/14
          join.prefix.push(mix(mix(start,control,t),mix(control,end,t),t))
        }
      }
      lane=[...join.prefix,...lane]
    }
    this.lane=lane
    this.path=measure(lane)
    this.meters=0
    this.pose=this.path.length?this.path.sample(0):this.pose
    this.parked=!!this.ride.station||!this.path.length
    if(this.parked)this.speed=0
    this.ride.driving=!this.parked
    this.emit('change',this.frame())
  }
  frame(){
    const arrived=this.ride.station&&this.ride.station===this.destinationStation
    const target=this.stops?.[0]
    const total=arrived?this.meters:target?.terminal&&Number.isFinite(target.at)?target.at:this.path?.length||0
    return {...this.pose,generation:this.generation,speed:this.speed,kmh:Math.round(this.speed*3.6),
      odometer:this.odometer,elapsed:this.seconds,distance:this.meters,remaining:Math.max(0,total-this.meters),
      total,parked:this.parked,
      node:this.ride.node,clock:this.ride.minutes,street:gameLocation(this.ride.node).name}
  }
  advance(dt){
    if(!Number.isFinite(dt)||dt<0||dt>600)throw Error('invalid_simulation_step')
    for(let rest=dt;rest>0;rest-=.05)this.step(Math.min(rest,.05))
    this.ride.assistant?.tick(this.seconds)
    return this.frame()
  }
  step(dt){
    this.seconds+=dt
    this.ride.minutes=(1080+Math.floor(this.seconds/60))%1440
    if(!this.path||this.parked)return
    if(this.path.length-this.meters<18){
      const join=this.continuation()
      this.follow([join.anchor],join)
    }
    this.ride.driving=true
    const upcoming=this.path.sample(this.meters+5)
    const turn=Math.abs(Math.sin((upcoming.yaw-this.pose.yaw)/2))
    const stop=this.stops[0]
    if(stop?.station)stop.at??=stationDistance(this.path,this.meters,stop.station)
    const left=stop?.station?Math.max(0,stop.at-this.meters):Infinity
    const limit=Math.min(this.cruise/(1+1.65*turn),Math.sqrt(4*left))
    this.speed+=cap(limit-this.speed,-2.5*dt,1.45*dt)
    const moved=Math.min(this.speed*dt,left)
    this.meters+=moved
    this.odometer+=moved
    this.pose=this.path.sample(this.meters)
    const pos=[this.pose.x,this.pose.z]
    const nearest=this.ids.reduce((a,b)=>dist(pos,nodes[b])<dist(pos,nodes[a])?b:a)
    if(this.ride.node!==nearest){
      this.ride.node=nearest
      this.ride.service.store.update(this.ride.owner,['location'],s=>{s.location=gameLocation(nearest)})
    }
    if(stop&&(stop.station?left===moved:dist(pos,nodes[stop.node])<3.5)){
      this.stops.shift()
      if(stop.station){
        this.speed=0
        this.parked=true
        this.ride.driving=false
        this.ride.parkAtStation(stop.station)
      }
      if(stop.terminal)return
      this.visited.push(stop)
      this.ride.service.store.update(this.ride.owner,['navigation'],s=>{
        s.navigation.waypoints.shift()
        s.navigation.waypointLocations.shift()
        s.navigation.route.legs.shift()
        const route=s.navigation.route
        route.distance=route.legs.reduce((n,l)=>n+l.distance,0)
        route.duration=route.legs.reduce((n,l)=>n+l.duration,0)
        route.distKm=(route.distance/1000).toFixed(1)
        route.durationMin=Math.ceil(route.duration/60)
      })
      this.ride.journal.record('drive.passed',{generation:this.generation,index:this.visited.length})
      this.emit('passed',stop)
    }
  }
  close(){
    delete this.ride.approach
    this.ride.off('route',this.onRoute)
    this.ride.off('resume',this.onResume)
    this.removeAllListeners()
  }
}
