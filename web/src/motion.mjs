export const wrap=a=>Math.atan2(Math.sin(a),Math.cos(a))
export const clamp=(x,a,b)=>Math.max(a,Math.min(x,b))
// Road yaw increases to the right. The wheel's GLB axis points toward the
// driver, so a positive local rotation turns the top of the rim to the left.
export const steeringDegrees=yawRate=>clamp(-yawRate*88,-158,158)
const mix=(a,b,f)=>a+(b-a)*f
export class PoseStream {
  frames=[]
  // If the driver starts early, display the queued route only after the
  // pickup. Catch up on the actual lane, including the departure U-turn.
  cursor=null
  reset(){
    this.frames=[]
    this.cursor=null
  }
  add(p,at=performance.now()){
    // Waiting for the driver to start is not part of the route.
    if(p.odometer===0&&p.speed===0)this.reset()
    const last=this.frames.at(-1)
    if(last?.p.elapsed===0&&p.elapsed>0)last.at=Math.max(last.at,at-Math.min(105,p.elapsed*1000))
    if(last&&(Math.hypot(p.x-last.p.x,p.z-last.p.z)>6||at-last.at>950))this.reset()
    this.frames.push({p,at})
    while(this.frames.length>(this.cursor===null?12:160))this.frames.shift()
  }
  sample(now=performance.now(),hold=false){
    let target=now-105
    if(hold&&this.frames.length){
      this.cursor=this.frames.length>1?this.frames[0].at:null
      this.last=now
      return this.frames[0].p
    }
    if(this.cursor!==null){
      this.cursor+=Math.max(0,now-this.last)*1.75
      this.last=now
      if(this.cursor>=target)this.cursor=null
      else target=this.cursor
    }
    while(this.frames.length>2&&target>=this.frames[1].at)this.frames.shift()
    const [a,b]=this.frames
    if(!a)return null
    if(!b)return a.p
    const f=clamp((target-a.at)/Math.max(1,b.at-a.at),0,1)
    const p={...b.p}
    for(const k of ['x','z','elapsed','speed','odometer','remaining'])p[k]=mix(a.p[k],b.p[k],f)
    if(a.p.generation===b.p.generation&&Number.isFinite(a.p.distance)&&Number.isFinite(b.p.distance))p.distance=mix(a.p.distance,b.p.distance,f)
    p.yaw=a.p.yaw+wrap(b.p.yaw-a.p.yaw)*f
    return p
  }
}

export function loopPath(lane,closed=true){
  const edges=[]
  let length=0
  for(let i=1;i<lane.length;i++){
    const [x,z]=lane[i-1],dx=lane[i][0]-x,dz=lane[i][1]-z
    const size=Math.hypot(dx,dz)
    if(size<.001)continue
    edges.push({start:length,x,z,dx,dz,size,yaw:Math.atan2(dx,-dz)})
    length+=size
  }
  function sample(d){
    d=closed?((d%length)+length)%length:clamp(d,0,length)
    const e=edges.findLast(t=>t.start<=d)
    const f=(d-e.start)/e.size
    return {x:e.x+e.dx*f,z:e.z+e.dz*f,yaw:e.yaw}
  }
  function locate(x,z){
    let dist=Infinity,at=0
    for(const e of edges){
      const f=clamp(((x-e.x)*e.dx+(z-e.z)*e.dz)/(e.size*e.size),0,1)
      const d=Math.hypot(x-e.x-f*e.dx,z-e.z-f*e.dz)
      if(d<dist){dist=d;at=e.start+e.size*f}
    }
    return at
  }
  return {length,sample,locate}
}
export function level(x){
  if(x==='vent')return .15
  if(x==='tilt')return .075
  return x===1?1:clamp((Number(x)||0)/100,0,1)
}
export const strategyLabels={0:'智能推荐',2:'时间优先',4:'躲避拥堵',5:'不走高速',11:'少收费',13:'高速优先',14:'大路优先'}
export function maneuver(route,pose){
  if(!route?.length||pose.remaining<=3)return {dir:'end',distance:Math.ceil(pose.remaining)}
  let nearest=Infinity,index=0,length=0,best=Infinity
  for(let i=1;i<route.length;i++){
    const [x,z]=route[i-1],dx=route[i][0]-x,dz=route[i][1]-z
    const d=Math.hypot(dx,dz)
    if(d===0)continue
    const f=clamp(((pose.x-x)*dx+(pose.z-z)*dz)/(d*d),0,1)
    const delta=Math.abs(length+d*f-pose.distance)
    const score=Math.hypot(pose.x-x-dx*f,pose.z-z-dz*f)+delta*.35
    if(score<best){index=i;best=score;nearest=d*(1-f)}
    length+=d
  }
  for(let i=index+1;i<route.length&&nearest<=200;i++){
    const [x,z]=route[i-1],dx=route[i][0]-x,dz=route[i][1]-z
    const a=wrap(Math.atan2(dx,-dz)-pose.yaw)
    if(Math.abs(a)>.63)return {dir:a>0?'right':'left',distance:Math.round(nearest)}
    nearest+=Math.hypot(dx,dz)
  }
  return {dir:pose.remaining<200?'end':'forward',distance:Math.round(Math.min(200,pose.remaining))}
}
