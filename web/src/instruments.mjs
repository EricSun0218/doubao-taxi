import * as T from 'three'
import {bindCockpit} from '../../美术/源文件/ThreeJS/cabin.js'
import {drawMap} from '../../美术/源文件/ThreeJS/map.js'
import {level} from './motion.mjs'
import {comfortEffects} from './comfort.mjs'

const label=(ctx,s,x,y,size,color='#fff',max=1e4)=>{
  ctx.fillStyle=color
  ctx.font='bold '+size+'px "Microsoft YaHei UI","Microsoft YaHei",sans-serif'
  ctx.textAlign='center'
  ctx.textBaseline='middle'
  ctx.fillText(s,x,y,max)
}
const pill=(g,x,y,w,h,r,c)=>{
  g.fillStyle=c
  g.beginPath()
  g.roundRect(x,y,w,h,r)
  g.fill()
}
const color={connecting:'#ffbd6b',sleep:'#8feafa',ready:'#5ff8e9',listen:'#39ffee',wait:'#ffcf62',speak:'#87caff',muted:'#bdc7d5',retry:'#ffbd6b'}

// The car's own instrument strip carries warnings for hardware outside the
// cabin. The hood and hatch lift independently in the little side profile.
function lamps(h,v,flash,sounding,line){
  const gold='#ffd379',green='#63ffbe'
  h.save()
  h.lineCap='round'
  h.lineJoin='round'
  h.lineWidth=9
  if(sounding){
    h.strokeStyle=gold
    for(const side of [-1,1])for(let i=0;i<3;i++){
      const a=side===1?0:Math.PI
      h.beginPath()
      h.arc(1184+side*38,72,24+i*20,a-.7,a+.7)
      h.stroke()
    }
    pill(h,1152,48,64,48,20,gold)
  }else pill(h,1040,68,288,13,7,flash?gold:line)
  if(!v.frontTrunk&&!v.rearTrunk&&!v.charging&&!v.chargePort){
    if(v.headlights||flash){
      h.strokeStyle=flash?'#ffffff':gold
      h.beginPath()
      h.moveTo(1810,38)
      h.bezierCurveTo(1888,38,1888,106,1810,106)
      h.closePath()
      for(const y of [46,72,98]){h.moveTo(1749,y+9);h.lineTo(1789,y)}
      h.stroke()
      pill(h,1898,68,134,13,7,line)
    }else pill(h,1744,68,288,13,7,line)
  }else{
    h.strokeStyle=v.frontTrunk||v.rearTrunk?gold:line
    h.beginPath()
    h.moveTo(1790,95)
    h.lineTo(1790,70)
    h.lineTo(1822,65)
    h.lineTo(1852,36)
    h.lineTo(1910,36)
    h.lineTo(1945,65)
    h.lineTo(1965,70)
    h.lineTo(1965,95)
    h.closePath()
    if(v.frontTrunk){h.moveTo(1822,65);h.lineTo(1778,28)}
    if(v.rearTrunk){h.moveTo(1945,65);h.lineTo(1977,22)}
    h.stroke()
    for(const x of [1825,1930])pill(h,x-15,84,30,30,15,h.strokeStyle)
    if(v.chargePort||v.charging){
      h.strokeStyle=v.charging?green:gold
      h.beginPath()
      h.moveTo(2015,28);h.lineTo(1989,69);h.lineTo(2022,69);h.lineTo(1997,115)
      h.stroke()
    }
  }
  h.restore()
}

export function instruments(cab,map,portrait){
  const rig=bindCockpit(cab,map,portrait)
  const obj=name=>cab.getObjectByName(name)
  const face=obj('Screen_Assistant')
  const strip=obj('Screen_Horizon')
  const panel=obj('Screen_Map')
  const readCanvas=n=>n.material.map.image.getContext('2d')
  const h=readCanvas(strip),g=readCanvas(panel)
  const comfort=comfortEffects(cab)
  const roof=obj('Sunroof')
  const edges=['Window_Left','Window_Right'].map(key=>[key,obj(key).getObjectByName('LeadingEdge')])
  const front={Window_Left:0,Window_Right:0,Window_RearLeft:0,Window_RearRight:0,
    Seat_Driver:0,Seat_Passenger:0,Sunroof:0,Steering:0}
  let previous='',nextDraw=0
  function draw(data,pose,now){
    const {state,phase}=data
    const {vehicle:v,navigation:n,music:m}=state
    const dest=map.places.find(p=>p.name===n.destination)?.id
    const sounding=now<data.soundUntil
    const signature=[state.version,n.destination,phase,pose.generation,sounding,data.flash].join('.')
    if(signature===previous&&(pose.parked||!data.active||now<nextDraw))return
    previous=signature
    nextDraw=now+160
    const col=color[phase]||color.ready
    rig.update({pose,destination:dest,route:n.points,speed:pose.kmh,climate:true,ac:v.ac,
      temperatures:[v.acTemp,v.passengerTemp,v.rearTemp],fan:v.acFan,ambient:data.flash?'#ffffeb':v.headlights?'#ffc768':col})
    if(n.view==='overview'||n.view==='north_up'){
      const northUp=n.view==='north_up'
      drawMap(g,map,{route:n.points,destination:dest,pose,detail:northUp,northUp,height:448,labels:northUp})
      if(northUp){
        pill(g,24,130,80,74,18,'#192d46')
        label(g,'北',64,168,42)
      }
    }
    if(n.status==='preview'||(!dest&&n.destination)||n.view==='overview'||!n.destination){
      const title=n.status==='preview'?'预览 · '+n.destination:n.destination||'暂无导航'
      pill(g,24,24,Math.max(280,title.length*46+42),76,18,'#192d46')
      label(g,title,24+Math.max(280,title.length*46+42)/2,62,42)
    }
    const temps=[v.acTemp,v.passengerTemp,v.rearTemp]
    pill(g,0,440,1024,136,0,'#142641')
    for(const [i,temp] of temps.entries()){
      const x=i*259
      const hot=temp>=26
      pill(g,x+8,451,242,112,20,!v.ac?'#293147':hot?'#ae542e':'#245fd0')
      label(g,['主','副','后'][i],x+64,507,45,'#cfe7ff')
      label(g,temp+'°',x+164,510,68)
    }
    label(g,v.ac?'风量 '+v.acFan:'已关闭',890,510,46,v.ac?'#dbfafd':'#999daa')
    if(n.waypoints?.length){
      pill(g,576,24,424,76,18,'#007b73')
      label(g,'经 '+n.waypoints[0],788,63,40,'#fff',385)
    }
    pill(h,0,0,3072,144,0,'#111324')
    const line=phase==='wait'?'#ffcb4d':col
    lamps(h,v,data.flash,sounding,line)
    label(h,String(pose.kmh),2180,77,108,col)
    label(h,'km/h',2310,90,40,'#cde5fa')
    const playing=m.playing&&!m.muted
    const song=m.source==='radio'?'青湾电台':m.track?.title||'车载音乐'
    const favorite=m.source!=='radio'&&m.favorites?.includes(m.track?.id)
    label(h,(playing?'▶  ':'Ⅱ  ')+song,2620,73,56,'#f0faff',342)
    if(favorite)label(h,'★',2430,74,50,'#ffd379')
    label(h,m.muted?'静音':String(m.volume),2874,76,52,line)
    for(let i=0;i<11;i++)pill(h,105+i*18,76-i*2,12,22+4*i,4,i<m.volume&&!m.muted?line:'#394155')
  }
  function move(v,steer,dt,now,calm,boarding){
    const stopped=v.sunroof==='stopped'
    const targets={Window_Left:.676*level(v.windowFL),Window_Right:.676*level(v.windowFR),
      Window_RearLeft:.676*level(v.windowRL),Window_RearRight:.676*level(v.windowRR),
      Seat_Driver:(v.seatPosition?.driver||0)/100,Seat_Passenger:boarding?0:(v.seatPosition?.passenger||0)/100,
      Sunroof:stopped?front.Sunroof:v.sunroof==='tilt'?0:.645*level(v.sunroof),Steering:steer}
    for(const [key,target] of Object.entries(targets)){
      if(target===front[key])continue
      const speed=key==='Steering'?9:5
      const value=T.MathUtils.damp(front[key],target,speed,dt)
      front[key]=Math.abs(value-target)<.0001?target:value
      rig.move(key,front[key])
    }
    for(const [key,rim] of edges)rim.visible=front[key]>.008
    if(!stopped)roof.rotation.x=T.MathUtils.damp(roof.rotation.x,v.sunroof==='tilt'?-.12:0,6,dt)
    roof.position.y=rig.motions.get('Sunroof').base.y-.354*Math.sin(roof.rotation.x)
    comfort(v,now,dt,calm)
    return front.Seat_Driver
  }
  return {draw,move,face,panel,strip}
}
