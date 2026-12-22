import * as T from 'three'
import {loopPath,wrap,clamp} from './motion.mjs'

export function contactMaterial(){
  const c=document.createElement('canvas')
  c.width=c.height=96
  const g=c.getContext('2d'),gradient=g.createRadialGradient(48,48,0,48,48,48)
  gradient.addColorStop(0,'#23112eb0')
  gradient.addColorStop(.43,'#20113166')
  gradient.addColorStop(1,'#24152e00')
  g.fillStyle=gradient
  g.fillRect(0,0,96,96)
  return new T.MeshBasicMaterial({map:new T.CanvasTexture(c),transparent:true,depthWrite:false})
}

// Ambient drivers use the actual upcoming taxi lane. A car in the next
// lane remains visible as it passes. A driver approaching a shared space
// yields before the merge instead of disappearing at the intersection.
export function taxiPath(pose,lane){
  const samples=[pose]
  if(lane?.length&&pose.speed>0){
    for(let i=1;i<=12;i++)samples.push(lane.sample(pose.distance+i*.25*pose.speed))
  }
  return samples
}
export function clearance(car,p,forecast){
  const taxi=forecast[0],dx=taxi.x-p.x,dz=taxi.z-p.z
  const d=Math.hypot(dx,dz),sn=Math.sin(p.yaw),cs=Math.cos(p.yaw)
  const lateral=Math.abs(cs*dx+sn*dz),gap=sn*dx-cs*dz
  let lead=Infinity
  if(d<22&&lateral<2.25&&gap>0)lead=gap
  if(d<33&&(lateral>2.25||Math.cos(p.yaw-taxi.yaw)<.85)){
    for(let i=1;i<forecast.length;i++){
      const ahead=i*.25*car.cruise
      const q=car.path.sample(car.dist+ahead)
      const t=forecast[i]
      if(Math.hypot(q.x-t.x,q.z-t.z)<2.85){
        lead=Math.min(lead,ahead+1.4)
        break
      }
    }
  }
  return {lead,visible:d<95&&(lateral>2.25||Math.abs(gap)>3.9)}
}

export function street(world,models,map,contact){
  const cars=[],people=[]
  const addShadow=(obj,w,d)=>{
    const floor=new T.Mesh(new T.PlaneGeometry(w,d),contact)
    floor.rotation.x=-Math.PI/2
    floor.position.y=.008
    obj.add(floor)
  }
  const types=['Sedan','Crossover','Compact','Van']
  function car(type,path,start,speed){
    const obj=models[type].clone()
    const wheels=obj.children.filter(n=>n.name.startsWith('Wheel'))
    addShadow(obj,3.35,5)
    cars.push({obj,path,dist:start,cruise:speed,speed,wheels})
    world.add(obj)
  }
  for(const [i,{lane,block}] of map.traffic.entries()){
    const path=loopPath(lane)
    if(block==='2-1'){
      car('Sedan',path,path.locate(1.85,-17),5.9)
      car('Van',path,path.locate(1.85,-67),6.2)
      car('Compact',path,path.length*.57,6)
    }else if(block==='1-1'){
      car('Crossover',path,path.locate(-1.85,-26),5.6)
      car('Compact',path,path.locate(-1.85,-52),5.2)
      car('Sedan',path,path.length*.02,6)
    }else{
      for(let k=0;k<3;k++)car(types[(i+3*k)%4],path,path.length*((i*7%13)/50+k*.33),4.85+((i+2*k)%4)*.48)
    }
  }
  function person(kind,x,z,angle){
    const obj=models[kind].clone()
    obj.position.set(x,.135,z)
    obj.rotation.y=angle*Math.PI/180
    addShadow(obj,1.4,.93)
    world.add(obj)
    people.push({obj,x,z})
  }
  person('Office',-4.81,-24,32)
  person('Traveler',5.42,-48,-26)
  for(const [i,p] of map.places.entries()){
    if(['shop','start'].includes(p.id))continue
    const [x,z]=p.road,[u,v]=p.curb
    const dx=Math.sign(u-x),dz=Math.sign(v-z)
    person(['Traveler','Aunt','Office'][i%3],x+dx*5.25,z+dz*5.25,Math.atan2(-dx,-dz)*180/Math.PI+9)
  }
  let time=0,lastLane,route
  function frame(pose,started,lane){
    if(lane!==lastLane){lastLane=lane;route=lane?.length>1?loopPath(lane,false):null}
    const ahead=taxiPath(pose,route)
    const dt=clamp(pose.elapsed-time,0,.45)
    time=pose.elapsed
    if(!started){
      for(const c of cars){c.dist=c.origin??=c.dist;c.speed=c.cruise}
    }
    const positions=cars.map(c=>c.path.sample(c.dist))
    for(const [i,c] of cars.entries()){
      const p=positions[i]
      let {lead,visible}=clearance(c,p,ahead)
      for(const [k,other]of cars.entries()){
        if(i===k||other.path!==c.path)continue
        const gap=(other.dist-c.dist+c.path.length)%c.path.length
        if(gap<lead)lead=gap
      }
      const bend=Math.abs(wrap(c.path.sample(c.dist+5).yaw-p.yaw))
      const desired=Math.min(c.cruise/(1+.52*bend),Math.sqrt(4*Math.max(0,lead-6.2)))
      c.speed+=clamp(desired-c.speed,-4*dt,1.6*dt)
      const step=Math.min(Math.max(0,lead-5.8),c.speed*dt)
      c.dist=(c.dist+step)%c.path.length
      c.obj.visible=visible
      if(!c.obj.visible)continue
      c.obj.position.set(p.x,0,p.z)
      c.obj.rotation.y=-p.yaw
      for(const wheel of c.wheels)wheel.rotation.x-=step/.336
    }
    for(const {obj,x,z} of people)obj.visible=Math.hypot(x-pose.x,z-pose.z)<72
  }
  return frame
}
