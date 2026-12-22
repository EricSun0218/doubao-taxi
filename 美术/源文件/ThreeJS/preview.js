import * as T from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { drawMap } from './map.js'
import { bindCockpit } from './cabin.js'
import { inspectRoute } from './routes.js'
const {nav,files,layout}=window.content
const $=s=>document.querySelector(s)
const renderer=new T.WebGLRenderer({antialias:true,preserveDrawingBuffer:true})
$('main').prepend(renderer.domElement)
renderer.shadowMap.enabled=true
renderer.shadowMap.type=T.PCFShadowMap
renderer.setPixelRatio(Math.min(2,devicePixelRatio))
const world=new T.Scene(),cam=new T.PerspectiveCamera(60,16/9,.022,350)
const sun=new T.DirectionalLight(0xffe2b9,2.84),fill=new T.DirectionalLight(0xffefcb,1.84)
const sky=new T.Mesh(new T.SphereGeometry(1400,40,20),new T.ShaderMaterial({
  side:T.BackSide,depthWrite:false,
  vertexShader:'varying vec3 ray;void main(){ray=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
  fragmentShader:`varying vec3 ray;void main(){float a=smoothstep(-.075,.32,normalize(ray).y);gl_FragColor=vec4(mix(vec3(.93,.883,.88),vec3(.16,.56,1.),pow(a,.56)),1.);
  #include <colorspace_fragment>
  }`
}))
world.fog=new T.FogExp2(0xd9dffa,.018)
sun.castShadow=true;sun.shadow.mapSize.set(2048,2048);sun.shadow.normalBias=.008;sun.shadow.bias=-.00025
const ground=new T.Mesh(new T.PlaneGeometry(400,400),new T.MeshStandardMaterial({color:0xe7e0dc}))
ground.rotation.x=-Math.PI/2;ground.receiveShadow=true
world.add(sun,sun.target,sky,ground,fill,new T.HemisphereLight(0xfff8ff,0xffedec,1.85))
const rad=Math.PI/180,streetCars=[],models={},loader=new GLTFLoader()
const names=['主驾','候车','人物','路车','街道','左舵','前排','座椅','全镇','导航图','河岸','车站','车内','低头']
const views=[[1.84,1.307,0,.6,-10.3,63],[2.54,1.32,-3.36,36,-4,34],[0,1.07,4.92,0,-2.52,28],[0,8.6,12.4,0,-32.7,37],[.2,1.56,1,0,-3,56],[1.449,1.307,.12,13.5,-12.4,58],[4.26,2.12,-.93,-105,-27,36],[2.704,1.782,-2.04,-156.8,-24,36],[48,506,304,0,-60.5,51],[48,506,304,0,-60.5,51],[136,24,60,28,-26,55],[202,11,-33,64,-6,46],[1.49,1.34,.04,47,2,86],[1.424,1.307,.012,0,-58,45]]
const state={parts:{},temperatures:[22,22,22],fan:2,ac:true,comfort:['','']}
let rig,view=0,yaw=0,pitch=0,zoom=1,drag,route,pose,projection
const nearCabin=i=>[0,5,12,13].includes(i)
function setModel(name,x,z,angle=0,y=0) {
  const obj=models[name]
  obj.visible=true;obj.position.set(x,y,z);obj.rotation.y=angle*rad
}
function updateRoute(){
  const from=$('#from').value
  if(from===$('#to').value)$('#to').value=from==='station'?'school':'station'
  route=inspectRoute(nav,from,$('#to').value)
  $('#progress').value=0
  redraw()
}
function redraw(){
  const u=Number($('#progress').value)/1000
  pose=route.sample(u)
  const destination=$('#to').value
  $('#distance').textContent=Math.round(route.length*u)+' / '+Math.round(route.length)+' 米'
  const info={...state,pose,destination,route:route.path}
  rig.update(info)
  if(view===9){
    projection=drawMap($('#map').getContext('2d'),nav,info)
    return
  }
  if(nearCabin(view)){
    const cab=models.Cockpit
    cab.position.set(pose.x,0,pose.z);cab.rotation.y=-pose.yaw
    for(const name of ['Sedan','Crossover','Compact','Van']){
      const m=models[name]
      m.visible=Math.hypot(m.position.x-pose.x,m.position.z-pose.z)>5
    }
  }
  paint()
}
function show(i){
  view=i;yaw=pitch=0;zoom=1
  document.body.classList.toggle('map-view',i===9)
  if(!nearCabin(i)&&![6,7].includes(i)){
    $('aside').classList.remove('active');$('#ctrl').classList.remove('on')
  }
  $('#ride').textContent=i===9?'沿途查看':'看全图'
  $('#map').style.display=i===9?'block':'none'
  renderer.domElement.style.visibility=i===9?'hidden':'visible'
  $('section').style.display=nearCabin(i)||i===9?'flex':'none'
  for(const m of Object.values(models))m.visible=false
  const place=nearCabin(i)||[1,4,8,10,11].includes(i)
  if(place)for(const obj of layout.objects){
    if(obj.file==='Cockpit.glb'||obj.file==='Player.glb')continue
    const [x,y,z]=obj.position
    setModel(obj.file.split('.')[0],x,z,obj.rotation[1],y)
  }
  if(nearCabin(i)||[6,7].includes(i))setModel('Cockpit',1.85,0)
  models.Town.getObjectByName("Clouds").visible=i!==8
  const cab=models.Cockpit
  cab.children.forEach(o=>{
    o.visible=i===6?!['RightDoor','Pillar_Right','RearMirror','Windscreen','Headliner','Sunroof'].includes(o.name):
      i!==7||/^(Seat_|Rail_|Armrest)/.test(o.name)
    o.traverse(p=>{if(p.isMesh)p.castShadow=[6,7].includes(i)&&!p.material.transparent})
  })
  models.Player.visible=nearCabin(i)
  if(i===2){setModel('Aunt',-1.28,0,16);setModel('Traveler',0,0,-8);setModel('Office',1.31,0,-12)}
  if(i===3){setModel('Sedan',-3.02,-3,45);setModel('Crossover',3.02,-3,-147);setModel('Compact',-3.02,2.75,142);setModel('Van',3.02,2.75,-36)}
  ground.position.y=i===7?.325:i===6?.248:-.004;ground.visible=!place
  world.fog.density=place?(i===8?.00032:i>=10&&i!==12?.004:.018):0
  world.background=new T.Color(0xf5e6de);sky.visible=place
  sun.intensity=i===8?2.04:place?2.84:2.28;fill.intensity=i===8?1.25:place?1.84:1.18;fill.position.set(5,8,place?11:-14)
  const n=[16,7,3.1,7,24,16,2.5,1.6,390,390,72,61,16,4][i]
  sun.target.position.set(...[[1,0,-8],[4,0,-5],[0,0,0],[0,0,0],[0,0,-13],[1,0,-8],[1.85,.7,0],[1.85,.6,0],[48,0,1],[0,0,0],[158,0,18],[243,0,-50],[1,0,0],[1,0,0]][i])
  Object.assign(sun.shadow.camera,{left:-n,right:n,top:n,bottom:-n,near:1,far:Math.max(70,n*4)})
  sun.shadow.normalBias=i===8?.2:.008
  sun.shadow.camera.updateProjectionMatrix()
  document.querySelectorAll('nav button[data-view]').forEach(t=>t.classList.toggle('on',Number(t.dataset.view)===i))
  redraw()
}
function paint(){
  const i=view,[x,y,z,a,b,f]=views[i]
  const asp=innerWidth/innerHeight
  let turn=0
  if(nearCabin(i)){
    const align=i===0?T.MathUtils.smoothstep(-pitch,12,46):0
    cam.position.set(x-1.85-.416*align,y,z+(i===0?align:1)*(state.parts.Seat_Driver||0)).applyAxisAngle(new T.Vector3(0,1,0),-pose.yaw).add(models.Cockpit.position)
    turn=pose.yaw
    sun.target.position.set(pose.x+8*Math.sin(turn),0,pose.z-8*Math.cos(turn))
  }else cam.position.set(x,y,z)
  const exterior=models.Town.visible
  for(const other of streetCars){
    const distance=cam.position.distanceTo(other.position)
    other.visible=exterior&&i!==8&&distance>6&&distance<([10,11].includes(i)?125:72)
  }
  const vec=exterior?new T.Vector3(-14,17,-9):new T.Vector3(-6,16,19)
  sun.position.copy(sun.target.position).addScaledVector(vec,i===8?26:[10,11].includes(i)?5:1)
  sky.position.copy(cam.position)
  cam.rotation.set((b+pitch)*rad,-turn-(a+yaw)*rad,0,'YXZ')
  cam.aspect=asp;cam.fov=2/rad*Math.atan(Math.tan(f*rad/2)*Math.max(1,16/9/asp)/zoom)
  cam.near=i===8?4:nearCabin(i)?.05:i===10||i===11?.65:.035;cam.far=1800;cam.updateProjectionMatrix()
  renderer.render(world,cam)
  window.stats={calls:renderer.info.render.calls,tris:renderer.info.render.triangles}
}
async function load(){
  await Promise.all(Object.entries(files).map(async ([name,file])=>{
    const bytes=Uint8Array.from(atob(file),c=>c.charCodeAt(0))
    const model=models[name]=(await loader.parseAsync(bytes.buffer,'')).scene
    world.add(model)
    if(!['Cockpit','Town','Player'].includes(name)){
      const human=['Aunt','Office','Traveler'].includes(name),a=document.createElement('canvas')
      a.width=a.height=128
      const ctx=a.getContext('2d'),g=ctx.createRadialGradient(64,64,0,64,64,64)
      g.addColorStop(0,'#291e389a');g.addColorStop(.43,'#26142855');g.addColorStop(1,'#25142e00')
      ctx.fillStyle=g;ctx.fillRect(0,0,128,128)
      const s=new T.Mesh(new T.PlaneGeometry(human?1.15:3.28,human?.77:5.2),new T.MeshBasicMaterial({map:new T.CanvasTexture(a),transparent:true,depthWrite:false}))
      s.rotation.x=-Math.PI/2;s.position.y=.005;s.name='Contact';model.add(s)
    }
    model.traverse(o=>{
      if(!o.isMesh)return
      if(o.material.map)o.material.map.anisotropy=4
      o.castShadow=name!=='Cockpit'&&!o.material.transparent
      o.receiveShadow=!o.material.transparent
      if(o.material.transparent)o.material.depthWrite=false
    })
  }))
  for(const {file,position,rotation} of layout.streetCars){
    const m=models[file.split('.')[0]].clone()
    m.position.fromArray(position);m.rotation.y=rotation[1]*rad
    streetCars.push(m);world.add(m)
  }
  models.Cockpit.getObjectByName(layout.objects.find(o=>o.file==='Player.glb').parentNode).add(models.Player)
  rig=bindCockpit(models.Cockpit,nav)
  buildControls()
  renderer.setSize(innerWidth,innerHeight)
  updateRoute()
  show(Number(new URLSearchParams(location.search).get('view')||0))
  Object.assign(window,{show,ready:true,inspect:{rig,models,nav,inspectRoute,drawMap,state,redraw,cam,getRoute:()=>route}})
}
function buildControls(){
  const navBar=$('nav'),aside=$('aside')
  for(const [i,name] of names.entries()){
    const b=document.createElement('button')
    b.dataset.view=i;b.textContent=name;b.onclick=()=>show(i);navBar.append(b)
  }
  const ctl=document.createElement('button')
  ctl.id='ctrl';ctl.textContent='车控';ctl.onclick=()=>{
    if(!nearCabin(view)&&![6,7].includes(view))show(0)
    ctl.classList.toggle('on',aside.classList.toggle('active'))
  }
  navBar.append(ctl)
  for(const id of ['#from','#to']){
    const el=$(id)
    for(const place of nav.places)el.add(new Option(place.name,place.id))
    el.onchange=()=>{updateRoute();if(!nearCabin(view)&&view!==9)show(9)}
  }
  $('#from').value='start';$('#to').value='station'
  $('#progress').oninput=redraw
  $('#ride').onclick=()=>show(view===9?0:9)
  $('#map').onclick=e=>{
    const r=e.target.getBoundingClientRect(),x=(e.clientX-r.left)*e.target.width/r.width,y=(e.clientY-r.top)*e.target.height/r.height
    const hit=projection.hit(x,y)
    if(hit&&hit!==$('#from').value){$('#to').value=hit;updateRoute();return}
    const dx=nav.places.map(p=>{
      const [a,b]=projection(p.road)
      return [Math.hypot(a-x,b-y),p.id]
    }).sort((a,b)=>a[0]-b[0])[0]
    if(dx[0]<64&&dx[1]!==$('#from').value){$('#to').value=dx[1];updateRoute()}
  }
  const title=text=>{const h=document.createElement('h3');h.textContent=text;aside.append(h)}
  function field(text,el){
    const label=document.createElement('label');label.append(text,el);aside.append(label)
  }
  function range(text,min,max,value,cb,step=1) {
    const input=document.createElement('input'),output=document.createElement('output'),row=document.createElement('span')
    Object.assign(input,{type:'range',min,max,step,value})
    row.append(input,output);output.textContent=value
    input.oninput=()=>{output.textContent=input.value;cb(+input.value);redraw()}
    field(text,row)
  }
  function select(text,options,cb){
    const el=document.createElement('select')
    for(const label of options)el.add(new Option(label))
    el.onchange=()=>{cb(el.selectedIndex,el.value);redraw()}
    field(text,el)
  }
  const reset=document.createElement('button')
  reset.textContent='全部复位';reset.onclick=()=>location.reload()
  aside.append(reset)
  title('车机与天际屏')
  select('空调',['开启','关闭'],i=>{state.ac=!i;state.climate=true})
  ;['主驾','副驾','后排'].forEach((s,i)=>range(s+' °C',16,32,22,v=>{state.zone=i;state.temperatures[i]=v;state.climate=true}))
  range('风量',0,7,2,v=>{state.fan=v;state.climate=true})
  range('车速',0,120,36,v=>state.speed=v)
  select('助手',['微笑','聆听'],i=>state.assistant=i?'listening':'idle')
  select('媒体',['无','播放','暂停'],i=>{state.music=i?'夏日海风':'';state.playing=i===1})
  range('音量',0,100,40,v=>state.volume=v)
  select('灯带',['关闭','青色','紫色','暖黄'],i=>state.ambient=['','#2beee1','#b779ff','#ffc46a'][i])
  range('方向盘',-180,180,0,v=>state.parts.Steering=v)
  select('方向盘加热',['关闭','开启'],i=>state.steeringHeat=!!i)
  range('天窗 %',0,100,0,v=>state.parts.Sunroof=.00645*v)
  range('内镜俯仰 °',-5,5,0,v=>state.parts.Mirror_Rear=v)
  for(const [i,side,person] of [[0,'Left','Driver'],[1,'Right','Passenger']]){
    title(['主驾','副驾'][i])
    for(const [name,control,min,max,scale] of [
      ['车窗 %','Window_'+side,0,100,.00676],['车门 °',side+'Door',0,52,1],['折镜 °','Wing_'+side,0,62,1],['镜面俯仰 °','Mirror_'+side,-5,5,1],
      ['出风俯仰 °','Vent_'+person,-26,26,1],['风口滑块 cm','Grille_'+person,-12,12,.01],
      ['座椅 mm','Seat_'+person,-83,115,.001],['靠背 °','Backrest_'+person,-5,33,1],['头枕 mm','Headrest_'+person,0,65,.001]
    ])range(name,min,max,0,v=>state.parts[control]=v*scale)
    select('座椅状态',['关闭','加热','通风','按摩'],(j,v)=>state.comfort[i]=j?v:'')
  }
}
const canvas=renderer.domElement
canvas.onpointerdown=e=>{drag=[e.clientX,e.clientY,yaw,pitch];canvas.setPointerCapture(e.pointerId)}
canvas.onpointerup=canvas.onpointercancel=()=>drag=null
canvas.onpointermove=e=>{
  if(!drag)return
  yaw=drag[2]+(drag[0]-e.clientX)*.105
  if(nearCabin(view))yaw=T.MathUtils.clamp(yaw,-94-views[view][3],94-views[view][3])
  pitch=T.MathUtils.clamp(drag[3]+(e.clientY-drag[1])*.105,-79-views[view][4],87-views[view][4])
  paint()
}
canvas.onwheel=e=>{zoom=T.MathUtils.clamp(zoom*Math.exp(-e.deltaY*.001),.72,4);paint()}
canvas.ondblclick=()=>show(view)
window.addEventListener('resize',()=>{renderer.setSize(innerWidth,innerHeight);if(rig)redraw()})
load().catch(e=>{console.error(e);document.body.innerText=String(e)})
