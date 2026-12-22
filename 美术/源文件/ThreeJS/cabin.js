import * as THREE from 'three'
import { drawMap } from './map.js'

export function bindCockpit(root, nav, portrait) {
  const motions = new Map()
  const find = name => root.getObjectByName(name)
  root.traverse(n => {
    if(n.isMesh && n.material.transparent)n.material.depthWrite=false
    if(!n.userData.motion)return
    motions.set(n.name,{n,base:n.position.clone(),rest:n.quaternion.clone(),
      axis:new THREE.Vector3(...n.userData.axis).normalize()})
  })
  // Absolute pose, never add an offset to the last frame.
  function move(name,value) {
    const {n,base,rest,axis}=motions.get(name)
    const v=THREE.MathUtils.clamp(value,...n.userData.range)
    if(n.userData.motion==='translation')n.position.copy(base).addScaledVector(axis,v)
    else n.quaternion.copy(rest).multiply(new THREE.Quaternion().setFromAxisAngle(axis,v*Math.PI/180))
  }
  const surfaces=[]
  function surface(name,w,h) {
    const target=find(name),canvas=document.createElement('canvas')
    canvas.width=w;canvas.height=h
    const texture=new THREE.CanvasTexture(canvas)
    texture.flipY=false;texture.colorSpace=THREE.SRGBColorSpace;texture.anisotropy=4
    const old=target.material
    target.material=new THREE.MeshBasicMaterial({map:texture})
    surfaces.push({old,target,texture})
    return canvas.getContext('2d')
  }
  const map=surface('Screen_Map',1024,576), strip=surface('Screen_Horizon',3072,144), face=surface('Screen_Assistant',384,384)
  if(portrait){
    face.fillStyle='#cbe6ff'
    face.fillRect(0,0,384,384)
    face.imageSmoothingQuality='high'
    face.drawImage(portrait,0,0,384,384)
  }
  const line=find('Light_Driver').material
  const oldLine=line.clone()
  const drawText=(ctx,s,x,y,size,color='#fff')=>{
    ctx.fillStyle=color;ctx.font='bold '+size+'px "Microsoft YaHei", sans-serif'
    ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(s,x,y)
  }
  const rect=(ctx,x,y,w,h,r,color)=>{
    ctx.beginPath();ctx.roundRect(x,y,w,h,r);ctx.fillStyle=color;ctx.fill()
  }
  function update({parts={},pose={x:1.85,z:0,yaw:0},route=[],destination,
    speed=36,assistant='idle',temperatures=[22,22,22],fan=2,ac=true,zone=0,climate=false,
    ambient='',music='',volume=40,playing=false,comfort=['',''],steeringHeat=false}={}) {
    for(const [name,value] of Object.entries(parts))move(name,value)
    line.emissive.set(ambient||0)
    if(ambient){line.color.setHex(0x221528)}
    else{line.color.copy(oldLine.color)}
    map.clearRect(0,0,1024,576)
    drawMap(map,nav,{route,pose,destination,detail:true,height:448})
    const target=nav.places.find(p=>p.id===destination)
    if(target){
      rect(map,24,24,288,76,19,'#243760')
      drawText(map,target.name,168,62,40)
    }
    rect(map,0,448,1024,128,0,ac?'#155ef3':'#666880')
    if(climate){
      temperatures.forEach((t,i)=>{
        if(i===zone)rect(map,12+i*254,460,242,104,18,'#1741ba')
        drawText(map,['主驾','副驾','后排'][i]+' '+t+'°',133+i*254,515,41)
      })
      drawText(map,ac?'风量 '+fan:'已关闭',887,515,42)
    }else drawText(map,ac?temperatures[zone]+'°C':'空调关闭',512,518,ac?82:58)
    const cyan='#1ff7fb'
    rect(strip,0,0,3072,144,0,'#10101e')
    for(const x of [1038,1746])rect(strip,x,67,288,17,9,cyan)
    drawText(strip,String(speed),2237,78,109,cyan)
    if(music)drawText(strip,(playing?'▶  ':'Ⅱ  ')+music.slice(0,10)+'   '+volume+'%',2655,75,38)
    const status=[...comfort.map((s,i)=>s&&['主驾','副驾'][i]+s),steeringHeat?'方向盘加热':''].filter(Boolean).join('  ')
    if(status){
      rect(map,40,340,944,82,20,'#302950')
      drawText(map,status,512,382,42)
    }
    if(portrait){
      for(const s of surfaces)if(s.texture.image!==face.canvas)s.texture.needsUpdate=true
      return
    }
    rect(face,0,0,384,384,0,'#111123')
    for(const x of [135,249])rect(face,x-21,105,42,89,20,cyan)
    face.strokeStyle=cyan;face.lineWidth=31;face.lineCap='round'
    if(assistant==='listening'){
      for(let i=0;i<5;i++){const h=[23,55,85,55,23][i];rect(face,126+i*29,259-h/2,16,h,7,cyan)}
    }else{
      face.beginPath();face.arc(192,209,65,.17*Math.PI,.83*Math.PI);face.stroke()
    }
    for(const s of surfaces)s.texture.needsUpdate=true
  }
  function dispose(){
    for(const s of surfaces){s.target.material.dispose();s.target.material=s.old;s.texture.dispose()}
    line.copy(oldLine);oldLine.dispose()
    for(const name of motions.keys())move(name,0)
  }
  return {update,move,motions,dispose}
}
