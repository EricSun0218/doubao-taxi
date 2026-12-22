import * as T from 'three'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import {drawMap} from '../../美术/源文件/ThreeJS/map.js'
import {PoseStream,clamp,wrap,steeringDegrees} from './motion.mjs'
import {instruments} from './instruments.mjs'
import {street,contactMaterial} from './traffic.mjs'
import {boarding} from './boarding.mjs'

const rad=Math.PI/180
const names=['Town','Cockpit','Player','Office','Aunt','Traveler','Crossover','Compact','Sedan','Van']
const faceStyles={Office:'#d0e6fe',Aunt:'#ffdcc9',Traveler:'#ffe294'}
const damp=(v,t,d)=>v+(t-v)*(1-Math.exp(-d))

function skyMesh(){
  return new T.Mesh(new T.SphereGeometry(580,28,16),new T.ShaderMaterial({
    side:T.BackSide,depthWrite:false,
    vertexShader:'varying vec3 ray;void main(){ray=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader:`varying vec3 ray;
    void main(){
      vec3 n=normalize(ray);
      float h=smoothstep(-.064,.43,n.y);
      vec3 tint=mix(vec3(.98,.93,.88),vec3(.09,.49,1.),pow(h,.47));
      float a=pow(max(dot(n,normalize(vec3(-.62,.48,-.9))),.0),14.);
      gl_FragColor=vec4(tint+vec3(.49,.27,.09)*a,1.);
      #include <colorspace_fragment>
    }`
  }))
}

function portrait(renderer,model,id){
  const s=new T.Scene(),obj=model.clone()
  s.background=new T.Color(faceStyles[id])
  s.add(obj)
  obj.rotation.y=-.15
  const sun=new T.DirectionalLight(0xffeed5,2.7)
  sun.position.set(-3,6,7)
  s.add(sun,new T.HemisphereLight(0xfffafa,0xffdbcc,2))
  const head=obj.getObjectByName('Head')||obj
  const box=new T.Box3().setFromObject(head)
  const mid=box.getCenter(new T.Vector3()),size=box.getSize(new T.Vector3())
  const w=Math.max(size.x,size.y)*.69
  const camera=new T.OrthographicCamera(-w,w,w,-w,.03,18)
  camera.position.set(mid.x,mid.y-w*.19,6)
  renderer.render(s,camera)
  return renderer.domElement.toDataURL('image/png')
}

export async function scene({canvas,data,ready,choose,fail}){
  const renderer=new T.WebGLRenderer({canvas,powerPreference:'high-performance',antialias:true,alpha:false})
  const world=new T.Scene(),cam=new T.PerspectiveCamera(63,16/9,.048,830)
  world.fog=new T.FogExp2(0xe1e5ff,.0158)
  const loader=new GLTFLoader(),models={},avatars={}
  let number=0
  const [response,portraitImage]=await Promise.all([fetch('/town'),new T.ImageLoader().loadAsync('/assistant.png'),...names.map(async n=>{
    const m=models[n]=(await loader.loadAsync('/models/'+n+'.glb')).scene
    m.traverse(o=>{
      if(!o.isMesh)return
      const mat=o.material
      if(mat.map)mat.map.anisotropy=4
      if(mat.transparent)mat.depthWrite=false
      o.castShadow=n!=='Cockpit'&&n!=='Player'&&!mat.transparent
      o.receiveShadow=!mat.transparent
    })
    ready(++number,names.length)
  })])
  const map=await response.json()
  renderer.setSize(192,192,false)
  for(const id of Object.keys(faceStyles))avatars[id]=portrait(renderer,models[id],id)
  const cab=models.Cockpit
  cab.getObjectByName('Seat_Driver').add(models.Player)
  const shade=contactMaterial()
  const traffic=street(world,models,map,shade)
  const game=document.getElementById('game'),pickup=boarding(cab,models,avatars,shade,game)
  const dashboard=instruments(cab,map,portraitImage)
  canvas.addEventListener('webglcontextlost',e=>{e.preventDefault();paused=true;pickup.reset();fail('3D 画面连接中断，请刷新恢复')})
  const sky=skyMesh(),sun=new T.DirectionalLight(0xffe2bc,2.84)
  const fill=new T.DirectionalLight(0xfff1d6,1.83)
  fill.position.set(6,9,10)
  const hemi=new T.HemisphereLight(0xfffaff,0xffedec,1.83)
  world.add(sun,sun.target,sky,fill,hemi,models.Town,cab)
  const headlamp=new T.SpotLight(0xfff4cb,0,21,.68,.78,1.35)
  headlamp.position.set(0,.82,-1.4)
  headlamp.target.position.set(0,.07,-7)
  cab.add(headlamp,headlamp.target)
  renderer.shadowMap.enabled=true
  renderer.shadowMap.type=T.PCFShadowMap
  renderer.shadowMap.autoUpdate=false
  sun.castShadow=true
  sun.shadow.mapSize.set(2048,2048)
  sun.shadow.normalBias=.008
  sun.shadow.bias=-.00026
  Object.assign(sun.shadow.camera,{left:-21,right:21,top:21,bottom:-21,near:.06,far:70})
  sun.shadow.camera.updateProjectionMatrix()
  const poses=new PoseStream(),pickRay=new T.Raycaster()
  const pointer=new T.Vector2()
  let targetX=0,targetY=0,lookX=0,lookY=0,drag,aspect=1,fov=63,lastPaint=0,lastShade=-1
  let prior,priorActive,theta=0,turn=0,lean=0,tick=0,blinkUntil=0,lastFlash=0,paused=false,scale=1
  let statsAt=0,count=0,dirty=true,departed=false
  const stats={fps:null,calls:0,triangles:0,scale:1}
  const snap=()=>{targetX=targetY=0;dirty=true}
  const size=()=>{
    const w=canvas.clientWidth,h=canvas.clientHeight
    if(!w||!h)return
    aspect=w/h
    const dpi=clamp(Math.min(devicePixelRatio,1.65,Math.sqrt(3300000/w/h))*scale,.64,1.75)
    stats.scale=dpi
    renderer.setPixelRatio(dpi)
    renderer.setSize(w,h,false)
    cam.aspect=aspect
    fov=2/rad*Math.atan(Math.tan(62.5*rad/2)*clamp(1.47/aspect,.985,1.24))
    cam.fov=fov
    cam.updateProjectionMatrix()
    dirty=true
  }
  size()
  const observer=new ResizeObserver(size)
  observer.observe(canvas)
  canvas.addEventListener('pointerdown',e=>{
    if(e.button!==0)return
    drag={x:e.clientX,y:e.clientY,yaw:targetX,pitch:targetY}
    canvas.setPointerCapture(e.pointerId)
  })
  canvas.addEventListener('pointermove',e=>{
    if(!drag)return
    const sx=drag.x-e.clientX,sy=e.clientY-drag.y
    if(!drag.moved&&Math.hypot(sx,sy)<5)return
    drag.moved=true
    targetX=clamp(drag.yaw+sx*.132,-180,180)
    targetY=clamp(drag.pitch+sy*.135,-53,85)
    canvas.classList.add('looking')
  })
  canvas.addEventListener('pointerup',e=>{
    if(drag&&!drag.moved){
      const r=canvas.getBoundingClientRect()
      pointer.set(2*(e.clientX-r.left)/r.width-1,1-2*(e.clientY-r.top)/r.height)
      pickRay.setFromCamera(pointer,cam)
      const hit=pickRay.intersectObjects([dashboard.panel,dashboard.face,dashboard.strip],false)[0]
      if(hit)choose(hit.object===dashboard.face?'settings':hit.object===dashboard.panel?'map':'controls')
      else if(targetX||targetY)snap()
    }
    drag=null
    canvas.classList.remove('looking')
  })
  canvas.addEventListener('pointercancel',()=>{drag=null;canvas.classList.remove('looking')})
  canvas.addEventListener('dblclick',snap)
  const sunDirection=new T.Vector3(-14,17,-9),up=new T.Vector3(0,1,0)
  const update=now=>{
    requestAnimationFrame(update)
    if(paused||document.hidden||!data.fare||!data.state)return
    const boardingNow=pickup.running
    const pose=poses.sample(now,boardingNow&&data.active)
    if(!pose)return
    const moving=data.active&&!boardingNow&&!pose.parked
    const looking=drag||Math.abs(lookX-targetX)>.03||Math.abs(lookY-targetY)>.03
    if(!dirty&&now-lastPaint<(looking||moving||boardingNow?12:100))return
    const dt=clamp((now-lastPaint)/1000,0,.1)
    lastPaint=now
    let shot
    try{
      shot=pickup.advance(dt,data.calm,lookX)
    }catch(error){
      paused=true
      pickup.reset()
      fail('乘客上车画面未能加载，请刷新恢复')
      throw error
    }
    const instant=dirty||!prior
    const rawYaw=pose.elapsed===0&&Math.abs(pose.yaw)<.04?0:pose.yaw
    const angular=prior&&moving&&dt>.001?wrap(rawYaw-prior.yaw)/dt:0
    turn=damp(turn,clamp(angular,-1.45,1.45),dt*6)
    theta=instant?rawYaw:theta+wrap(rawYaw-theta)*(1-Math.exp(-dt*22))
    lookX=damp(lookX,targetX,dt*16)
    lookY=damp(lookY,targetY,dt*16)
    lean=damp(lean,clamp(turn*.014,-.022,.022),dt*4.8)
    prior={yaw:rawYaw}
    cab.position.set(pose.x,0,pose.z)
    cab.rotation.y=-theta
    const align=T.MathUtils.smoothstep(-lookY,9,45)
    const bob=data.calm?0:Math.sin(pose.odometer*1.2)*.0015*Math.min(1,pose.speed)
    const pan=shot.pan
    const focus=pan*(1-T.MathUtils.smoothstep(Math.abs(lookX)+Math.abs(lookY),0,20))
    const forward=.27*(1-T.MathUtils.smoothstep(shot.t,4.55,5.6))
    const passengerYaw=clamp(Math.atan2(shot.x+.405,.055-forward-shot.z)/rad,0,98)
    const angle=T.MathUtils.lerp(1.1+lookX,passengerYaw,focus)
    const right=T.MathUtils.smoothstep(lookX,12,67)
    const back=T.MathUtils.smoothstep(Math.abs(lookX),86,148)
    const sideFov=clamp(2/rad*Math.atan(Math.tan(27*rad)/aspect),78,101)
    const field=fov+Math.max(focus,right,back)*(sideFov-fov)
    if(cam.fov!==field){cam.fov=field;cam.updateProjectionMatrix()}
    const v=data.state.vehicle
    const offset=dashboard.move(v,steeringDegrees(turn),dt,now,data.calm,boardingNow)
    const seat=Math.max(align,focus,right,back)
    // Lean toward the centreline to look through the gap between headrests.
    cam.position.set((-.17-.245*seat)*(1-back),1.31+bob,.028+.027*seat-forward*focus-.11*right+.21*back+offset).applyAxisAngle(up,-theta).add(cab.position)
    cam.rotation.set(T.MathUtils.lerp(lookY-9.3,-10,focus)*rad,-theta-angle*rad,data.calm?0:-lean,'YXZ')
    sky.position.copy(cam.position)
    if(v.flashLightsCount!==lastFlash){blinkUntil=now+1000;lastFlash=v.flashLightsCount}
    const flash=now<blinkUntil&&Math.floor((blinkUntil-now)/160)%2===0
    headlamp.intensity=flash?145:v.headlights?47:0
    data.flash=flash
    dashboard.draw(data,pose,now)
    traffic(pose,data.active&&!boardingNow,data.lane)
    if(dirty||lastShade<0||(moving||boardingNow)&&now-lastShade>86||data.active!==priorActive){
      priorActive=data.active
      const x=pose.x+9*Math.sin(theta),z=pose.z-9*Math.cos(theta)
      sun.target.position.set(Math.round(x*32)/32,0,Math.round(z*32)/32)
      sun.position.copy(sun.target.position).add(sunDirection)
      renderer.shadowMap.needsUpdate=true
      lastShade=now
    }
    renderer.render(world,cam)
    if(!departed&&data.active&&!boardingNow&&pose.odometer>0){
      departed=true
      game.dispatchEvent(new Event('departed'))
    }
    dirty=false
    tick++
    count++
    if(now-statsAt>1800){
      const fps=Math.round(count*1000/(now-statsAt))
      if(moving||looking){
        stats.fps=fps
        if(!data.highQuality&&fps<33&&scale>.76&&tick>60){scale-=.12;size()}
      }
      stats.triangles=renderer.info.render.triangles
      stats.calls=renderer.info.render.calls
      statsAt=now;count=0
    }
  }
  requestAnimationFrame(update)
  return {avatars,map,stats,snap,
    get departed(){return departed},
    drawMap:(ctx,p)=>drawMap(ctx,map,p),
    pose:p=>{pickup.begin(data);poses.add(p)},
    reset:()=>{snap();pickup.reset();departed=false;prior=null;poses.reset();turn=lookX=lookY=lean=0;dirty=true},
    suspend:v=>{paused=v},
    quality:()=>{scale=1;size()}}
}
