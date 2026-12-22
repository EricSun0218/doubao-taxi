import * as T from 'three'
import {clamp} from './motion.mjs'

const deg=T.MathUtils.degToRad
const mix=T.MathUtils.lerp
const ease=(t,a,b)=>T.MathUtils.smoothstep(t,a,b)
const v=(...args)=>new T.Vector3(...args)
const walkStart=.25,walkEnd=3.05,closeEnd=5.88
const noticeInterval=1.08
const returnEnd=closeEnd+3*noticeInterval

// Hips use cabin space. The door swings out over the pavement, so the
// passenger follows its trailing edge before crossing the sill.
export function choreography(t){
  const stride=clamp((t-walkStart)/(walkEnd-walkStart),0,1)
  const strideWeight=Math.sin(Math.PI*clamp(stride*6,0,.5))*ease(1-stride,0,.12)
  const phase=11*Math.PI*stride
  const open=ease(t,3.06,3.84)
  // Start pulling while the passenger is still crossing the threshold.
  // Leave the last few degrees until both feet are clear.
  const close=.88*ease(t,4.43,5.27)+.12*ease(t,5.15,closeEnd)
  const angle=deg(52)*(open-close)
  const reach=ease(t,2.63,3.04)*(1-ease(t,3.82,4.13))
  const cross=ease(t,3.84,5.22)
  const bend=ease(t,4.03,4.53)*(1-ease(t,4.68,5.42))
  const sit=ease(t,4.24,5.35)
  const pan=ease(t,.06,1.48)*(1-ease(t,7.12,returnEnd))
  const walkX=2.74-1.42*ease(stride,.04,1)
  const walkZ=-4.12+4.29*stride
  return {t,angle,open,close,cross,sit,bend,phase,strideWeight,reach,pan,
    x:mix(walkX+.91*open+.078*Math.sin(Math.PI*open),.426,cross),
    z:mix(walkZ+.048*open,-.016,cross)-.056*Math.sin(Math.PI*cross),
    yaw:deg(-22-68*ease(t,2.5,3.06)-90*ease(t,4.01,5.12)),
    pavement:.135*(1-ease(stride,.405,.51)),
    settle:ease(t,5.05,5.38)*(1-ease(t,5.38,5.68)),
    look:ease(t,5.4,6.15)*(1-ease(t,7.2,8.4))}
}

// Two links, one pole vector in torso space. Clamp the reach instead of
// pulling a detached wrist through the door or stretching a finger.
function armChain(obj,side){
  const upper=obj.getObjectByName('Arm_'+side)
  const lower=obj.getObjectByName('Forearm_'+side)
  const palm=obj.getObjectByName('Hand_'+side)
  const a=lower.position.clone(),b=palm.position.clone(),la=a.length(),lb=b.length()
  a.normalize()
  b.normalize()
  const axis=v(),pole=v(),elbow=v(),wrist=v(),q=new T.Quaternion()
  const sign=side==='R'?-1:1
  return (target)=>{
    axis.subVectors(target,upper.position)
    const d=clamp(axis.length(),Math.abs(la-lb)+.001,la+lb-.0001)
    axis.normalize()
    pole.set(sign*.68,-.81,-.75)
    pole.addScaledVector(axis,-pole.dot(axis)).normalize()
    const along=(la*la-lb*lb+d*d)/(2*d)
    elbow.copy(axis).multiplyScalar(along).addScaledVector(pole,Math.sqrt(Math.max(0,la*la-along*along)))
    wrist.copy(axis).multiplyScalar(d).sub(elbow)
    upper.quaternion.setFromUnitVectors(a,elbow.normalize())
    lower.quaternion.setFromUnitVectors(b,wrist.normalize().applyQuaternion(q.copy(upper.quaternion).invert()))
    return palm
  }
}

export function passenger(model,kind){
  const root=new T.Group(),obj=model.clone(),part=n=>obj.getObjectByName(n)
  const body=part('Outfit'),hip=part('Legs').position.y,head=part('Head'),bag=part('Luggage'),suitcase=part('Case')
  const scale=kind==='Office'?.85:kind==='Traveler'?.87:.82
  const right=armChain(obj,'R'),left=armChain(obj,'L')
  const limbs=['R','L'].map(s=>[part('Thigh_'+s),part('Shin_'+s),part('Foot_'+s)])
  const bagGrip=v(),latch=v(),rightTarget=v(),shoulder=v()
  const footHeight=scale*(hip-.004)
  head.scale.setScalar(.88)
  const q=new T.Quaternion()
  root.name='Passenger_'+kind
  root.add(obj)
  root.scale.setScalar(scale)
  obj.position.y=-hip
  // The two upper and lower links have independent pivots. The feet
  // counter-rotate at the ankle while the knee clears the sill.
  function pose(m){
    const {t,phase,strideWeight,cross,bend,sit,angle,look}=m
    const swing=Math.sin(phase)*strideWeight
    const backward=Math.sin(Math.PI*2*m.open)
    const dip=.035*swing*swing+.02*backward*backward
    const step=ease(t,3.88,4.65)
    const height=mix(footHeight+m.pavement,.68,step)+.057*bend-.022*m.settle-dip
    root.position.set(m.x,height,m.z)
    root.rotation.y=m.yaw
    const pull=ease(t,4.3,4.51)*(1-ease(t,5.65,6.05))
    const lean=.045+.4*bend-.088*sit-.164*Math.sin(Math.PI*m.open)
    body.rotation.set(lean,.07*swing,.044*swing-.09*m.open*(1-cross)+.14*pull,'YXZ')
    head.rotation.set(.08*bend+.038*Math.sin(phase*2)*strideWeight-.028*look,
      -.21*(1-ease(t,1.96,2.9))+.22*bend+(.07+.86*look)*sit,.045*swing-.07*look,'YXZ')
    for(const [i,[thigh,shin,foot]] of limbs.entries()){
      const sign=i?1:-1
      const lift=ease(t,3.83+i*.41,4.51+i*.47)
      const tuck=Math.sin(Math.PI*lift)
      const flex=.62*Math.max(0,Math.cos(phase)*sign)*strideWeight+.46*Math.max(0,backward*sign)
      const strideAngle=(.48*swing-.46*backward)*sign
      thigh.rotation.x=mix(strideAngle-flex*.6,-1.56+.19*sit,lift)-.55*tuck
      thigh.rotation.z=sign*(.04+.17*tuck)
      shin.rotation.x=mix(flex,1.32,lift)+.99*tuck
      foot.rotation.x=-(thigh.rotation.x+shin.rotation.x)*.83
    }
    // Track the door rail, then turn the wrist in to take the inside pull.
    const lap=ease(t,3.87,4.88)
    const hand=rightTarget.set(-.32,.035+.085*swing,.115-.2*swing)
    hand.lerp(shoulder.set(-.178,.185,.268),lap)
    if(m.reach||pull){
      const r=pull?.82:1+.32*m.open,offset=pull?-.16:.09
      const height=!pull&&kind==='Aunt'?.853:.946
      latch.set(.95+Math.sin(angle)*r+Math.cos(angle)*offset,height,-.97+Math.cos(angle)*r-Math.sin(angle)*offset)
      // Invert the cabin-local transform, independent of taxi yaw.
      latch.sub(root.position).applyAxisAngle(T.Object3D.DEFAULT_UP,-m.yaw).divideScalar(scale)
      latch.applyQuaternion(q.copy(body.quaternion).invert())
      hand.lerp(latch,Math.max(m.reach,pull))
    }
    right(hand)
    bagGrip.set(suitcase?.41:.388,suitcase?.094+dip/scale:.033,suitcase?.03:.116+.033*swing)
    bagGrip.lerp(kind==='Aunt'?shoulder.set(.101,.51,.32):shoulder.set(.097,.185,.18),lap)
    const palm=left(bagGrip)
    bag.position.copy(palm.position).applyQuaternion(palm.parent.quaternion).add(palm.parent.position)
      .applyQuaternion(palm.parent.parent.quaternion).add(palm.parent.parent.position)
    bag.position.applyQuaternion(body.quaternion).y+=hip
    bag.rotation.set(.086*swing-.12*bend-(kind==='Aunt'?.42:1.39)*lap,-.07*lap,0)
    if(suitcase)suitcase.position.y=.18*lap
    if(kind==='Aunt')bag.position.x+=.016
  }
  return {root,pose,glance(amount){head.rotation.y=.07+.86*amount}}
}

// A new request changes the portrait, never the person in the front seat.
export function passengerTicket(data){
  if(!data.active||!data.view?.departed)return {...data,active:false}
  const f=data.fare
  if(!f||f.done)return data
  const {name,model}=f.requester
  return {...data,fare:{...f,name,model}}
}

export function boarding(cab,models,avatars,shadowMaterial,game){
  const door=cab.getObjectByName('RightDoor'),seat=cab.getObjectByName('Seat_Passenger')
  seat.position.z+=.085
  // Continue the sill and the side trim just behind the front seat.
  // They stay attached to the cab when the front door swings away.
  const seatedOrigin=seat.position.clone()
  for(const key of ['Left','Right']){
    const source=cab.getObjectByName(key+'Door')
    const side=new T.Mesh(source.geometry,source.material)
    side.position.copy(source.position)
    side.position.z+=1.438
    const pane=cab.getObjectByName('Window_'+key).clone()
    pane.name='Window_Rear'+key
    // The rear window starts at a straight B-pillar, not the sloping windscreen.
    pane.geometry=new T.BoxGeometry(.002,.698,1.316).translate(0,.341,.004)
    pane.children[0].geometry=new T.BoxGeometry(.006,.006,1.316).translate(0,.02,-.022)
    pane.children[0].name='GlassEdge_Rear'+key
    side.add(pane)
    cab.add(side)
  }
  // These seats can be seen by looking over the shoulder. Keep the front
  // door choreography independent of who occupies the rear row.
  const row=['Left','Right'].map((key,i)=>{
    const rear=seat.clone()
    rear.traverse(part=>{
      part.name=part.name.replace('Passenger','Rear'+key)
      part.userData={}
    })
    if(!i)rear.getObjectByName('Buckle_RearLeft').position.x*=-1
    rear.position.set(i?.426:-.426,.741,1.124)
    cab.add(rear)
    return rear
  })
  const floor=cab.getObjectByName('Cabin')
  const sill=new T.Mesh(floor.geometry,floor.material)
  sill.position.z=1.55
  const trim=new T.MeshStandardMaterial({color:0xdab99b})
  const post=new T.Mesh(new T.BoxGeometry(.116,.79,.135),trim)
  post.position.set(.894,1.46,.47)
  const left=post.clone()
  left.position.x*=-1
  const corner=new T.Mesh(new T.BoxGeometry(2,.9,.12),trim)
  corner.position.set(0,.71,1.86)
  const rearGlass=new T.Mesh(new T.PlaneGeometry(1.9,.74),
    new T.MeshBasicMaterial({color:0x85c9ee,transparent:true,opacity:.26,depthWrite:false,side:T.DoubleSide}))
  rearGlass.position.set(0,1.46,1.81)
  const pillar=new T.Mesh(new T.BoxGeometry(.23,.77,.14),trim)
  pillar.position.set(.86,1.465,1.82)
  const opposite=pillar.clone()
  opposite.position.x*=-1
  cab.add(rearGlass,pillar,opposite)
  const roof=new T.Mesh(new T.BoxGeometry(1.92,.08,1.46),trim)
  roof.position.set(0,1.83,1.17)
  cab.add(sill,post,left,corner,roof)
  const passengers=new Map()
  const shade=new T.Mesh(new T.PlaneGeometry(1.14,.8),shadowMaterial)
  shade.rotation.x=-Math.PI/2
  shade.visible=false
  cab.add(shade)
  const notice=document.createElement('div')
  notice.className='notice pickup-notice'
  notice.setAttribute('role','status')
  Object.assign(notice.style,{
    position:'absolute',left:'var(--gap)',top:'clamp(var(--gap),calc(760px - 100vw),74px)',
    display:'flex',alignItems:'center',gap:'.72rem',padding:'.4rem 1rem .4rem .5rem',
    width:'max-content',fontWeight:'700',whiteSpace:'nowrap',pointerEvents:'none'
  })
  const avatar=document.createElement('img'),caption=document.createElement('span')
  avatar.className='portrait'
  avatar.alt=''
  avatar.style.width='2.08rem'
  notice.append(avatar,caption)
  const final=choreography(returnEnd+1)
  let current,session,order,index=-1,time=0,running=false
  function reset(){
    game.classList.remove('boarding')
    notice.remove()
    for(const rider of passengers.values())rider.root.removeFromParent()
    door.rotation.y=0
    shade.visible=false
    current=session=null
    running=false
    index=-1
    time=0
  }
  function seated(m){
    current.pose(m)
    if(current.root.parent!==seat)seat.add(current.root)
    current.root.position.sub(seatedOrigin)
    shade.visible=false
    door.rotation.y=0
  }
  function occupant(kind){
    if(!passengers.has(kind))passengers.set(kind,passenger(models[kind],kind))
    return passengers.get(kind)
  }
  function rearPassenger(i){
    const rider=occupant(order[i].model)
    rider.pose(final)
    row[i-1].add(rider.root)
    rider.root.position.sub(seatedOrigin)
  }
  function begin(data){
    if(session===data.id)return
    reset()
    session=data.id
    order=data.passengers
    current=occupant(order[0].model)
    if(data.active||data.resumed){
      seated(final)
      for(let i=1;i<order.length;i++)rearPassenger(i)
      return
    }
    current.pose(choreography(0))
    cab.add(current.root)
    game.classList.add('boarding')
    running=true
  }
  function advance(dt,calm,look){
    if(!running){
      current.glance(ease(look,26,80))
      return final
    }
    const last=time
    time+=dt
    const m=choreography(time)
    if(time<closeEnd){
      current.pose(m)
      door.rotation.y=m.angle
      shade.visible=time<4.5
      shade.position.set(m.x,m.pavement+.009,m.z)
      shade.scale.setScalar(1-ease(time,3.83,4.46))
    }else{
      if(last<returnEnd)seated(m)
      const i=Math.floor((time-closeEnd)/noticeInterval)
      if(i>=order.length){
        notice.remove()
        running=false
        game.classList.remove('boarding')
        game.dispatchEvent(new Event('boarded'))
      }else if(i!==index){
        index=i
        if(i)rearPassenger(i)
        avatar.src=avatars[order[i].model]
        caption.textContent=order[i].name+'已上车'+(i?' · 后排':' · 副驾')
        if(!notice.isConnected)game.append(notice)
        if(!calm)notice.animate([{opacity:0,translate:'0 6px'},{opacity:1,translate:'0'}],{duration:145,easing:'ease-out'})
      }
    }
    return m
  }
  return {begin,reset,advance,get running(){return running}}
}
