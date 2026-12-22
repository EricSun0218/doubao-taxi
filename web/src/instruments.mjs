import * as T from 'three'
import {bindCockpit} from '../../美术/源文件/ThreeJS/cabin.js'
import {drawMap} from '../../美术/源文件/ThreeJS/map.js'
import {level,clamp} from './motion.mjs'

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
const color={sleep:'#8feafa',ready:'#5ff8e9',listen:'#39ffee',wait:'#ffcf62',speak:'#87caff',muted:'#bdc7d5',retry:'#ffbd6b'}

export function instruments(cab,map,portrait){
  const rig=bindCockpit(cab,map,portrait)
  const obj=name=>cab.getObjectByName(name)
  const face=obj('Screen_Assistant')
  const strip=obj('Screen_Horizon')
  const panel=obj('Screen_Map')
  const readCanvas=n=>n.material.map.image.getContext('2d')
  const h=readCanvas(strip),g=readCanvas(panel)
  const front={Window_Left:0,Window_Right:0,Sunroof:0,Steering:0}
  let previous='',nextDraw=0
  function draw(data,pose,now){
    const {state,phase}=data
    const {vehicle:v,navigation:n,music:m}=state
    const dest=map.places.find(p=>p.name===n.destination)?.id
    const signature=[state.version,n.destination,phase,pose.generation].join('.')
    if(signature===previous&&(pose.parked||!data.active||now<nextDraw))return
    previous=signature
    nextDraw=now+160
    const col=color[phase]||color.ready
    rig.update({pose,destination:dest,route:n.points,speed:pose.kmh,climate:true,ac:v.ac,
      temperatures:[v.acTemp,v.passengerTemp,v.rearTemp],fan:v.acFan,ambient:v.headlights?'#ffc768':col})
    if(n.view==='overview'){
      drawMap(g,map,{route:n.points,destination:dest,pose,detail:false,height:448,labels:false})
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
    const tips=[]
    if(v.seatCooling.passenger)tips.push('副驾通风 '+v.seatCooling.passenger)
    if(v.seatHeating.driver||v.seatHeating.passenger)tips.push('座椅加热')
    if(v.windowRL||v.windowRR)tips.push('后窗 '+Math.round(Math.max(level(v.windowRL),level(v.windowRR))*100)+'%')
    if(v.headlights)tips.push('近光灯')
    if(tips.length){
      const s=tips.join('   '),w=Math.min(980,s.length*38+52)
      pill(g,512-w/2,340,w,78,18,'#172540e6')
      label(g,s,512,382,43,'#fff',w-34)
    }
    pill(h,0,0,3072,144,0,'#111324')
    const line=phase==='wait'?'#ffcb4d':col
    for(const x of [1040,1744])pill(h,x,68,288,13,7,line)
    label(h,String(pose.kmh),2180,77,108,col)
    label(h,'km/h',2310,90,40,'#cde5fa')
    const playing=m.playing&&!m.muted
    const song=m.source==='radio'?'青湾电台':m.track?.title||'车载音乐'
    label(h,(playing?'▶  ':'Ⅱ  ')+song,2620,73,56,'#f0faff',372)
    label(h,m.muted?'静音':String(m.volume),2874,76,52,line)
    for(let i=0;i<11;i++)pill(h,105+i*18,76-i*2,12,22+4*i,4,i<m.volume&&!m.muted?line:'#394155')
    if(v.headlights)label(h,'大灯',397,82,52,'#ffe381')
  }
  function move(v,steer,dt){
    const targets={Window_Left:.676*level(v.windowFL),Window_Right:.676*level(v.windowFR),
      Sunroof:.645*level(v.sunroof),Steering:clamp(steer,-158,158)}
    for(const key in targets){
      const value=front[key]+(targets[key]-front[key])*(1-Math.exp(-dt*(key==='Steering'?9:5)))
      if(Math.abs(value-front[key])>.000001){rig.move(key,value);front[key]=value}
    }
  }
  return {draw,move,face,panel,strip}
}
