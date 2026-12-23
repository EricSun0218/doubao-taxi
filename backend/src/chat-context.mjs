import {town,townForecast} from './town.mjs'
import {tracks} from './music.mjs'
import {seatName as seats,seatOffset} from './seats.mjs'
import {level} from './cabin.mjs'

const names=new Set([...town.places,...town.roads].map(p=>p.name))
const localPlace=state=>names.has(state.location?.name)?state.location.name:undefined
const audibleTrack=m=>m?.playing&&!m.muted&&m.volume>0&&m.source!=='radio'?
  tracks.find(t=>t.id===m.playlist?.[m.currentIndex]?.id):undefined
const windows={windowFL:'主驾',windowFR:'副驾',windowRL:'左后',windowRR:'右后',sunroof:'天窗'}
const active=(fields,values)=>Object.fromEntries(Object.entries(fields)
  .filter(([key])=>Number.isFinite(values?.[key])&&values[key]>0).map(([key,label])=>[label,values[key]]))

// Project only public game facts. No coordinates, route geometry, mail,
// passenger requests, tool arguments or driver profile cross this boundary.
export function cabinFacts(state){
  const {vehicle:v={},music}=state,track=audibleTrack(music)
  const facts={所在区域:localPlace(state)}
  if(v.chargingStation)facts.充电停靠={站点:v.chargingStation,充电中:!!v.charging}
  if(track)facts.正在播放={曲名:track.title,乐手:track.artist,风格:track.mood}
  if(v.ac){
    facts.空调设定温度=active({acTemp:'主驾',passengerTemp:'副驾',rearTemp:'后排'},v)
    if(Number.isFinite(v.acFan))facts.空调风量档位=v.acFan
  }
  if(Number.isFinite(v.steeringWheelHeatLevel)&&v.steeringWheelHeatLevel>0)facts.方向盘加热档位=v.steeringWheelHeatLevel
  if(v.headlights)facts.大灯='已开启'
  if(state.navigation?.status==='navigating'){
    facts.导航中=true
    const destination=state.navigation.destination
    if(names.has(destination))facts.游戏终点=destination
  }
  const positions=Object.entries(seats).filter(([k])=>Number.isFinite(v.seatPosition?.[k])&&v.seatPosition[k]!==0)
  if(positions.length)facts.座椅位置=Object.fromEntries(positions.map(([k,name])=>[name,seatOffset(v.seatPosition[k])]))
  const opening=Object.fromEntries(Object.keys(windows).map(k=>[k,Math.round(level(v[k])*1000)/10]))
  for(const [name,values] of Object.entries({
    车窗开度百分比:active(windows,opening),座椅加热档位:active(seats,v.seatHeating),座椅通风档位:active(seats,v.seatCooling)
  }))if(Object.keys(values).length)facts[name]=values
  return facts
}

// Motion belongs to the current request.
export function sceneFacts(state,minutes,pose){
  const {dayweather,daytemp,nighttemp,daywind,daypower}=townForecast
  const facts={...cabinFacts(state),
    游戏时间:Math.floor(minutes/60)+'点'+minutes%60+'分',
    青湾预报:{白天:dayweather+daytemp+'度',夜间:nighttemp+'度',日间风:daywind+'风'+daypower+'级'}}
  if(pose){
    const {x,z}=pose
    const nearby=town.places.filter(({curb:[a,b]})=>Math.hypot(x-a,z-b)<=45)
    if(nearby.length)facts.附近地标=nearby.map(p=>p.name)
    if(Number.isFinite(pose.kmh))facts.车速公里每小时=Math.round(pose.kmh)
    if(Number.isFinite(pose.odometer))facts.本趟已行米数=Math.round(pose.odometer)
    if(state.navigation?.status==='navigating'&&Number.isFinite(pose.remaining))facts.导航剩余米数=Math.round(pose.remaining)
  }
  return facts
}

// This projection is only for the current voice session.
export function mailContext({inbox,summary}){
  return {新邮件:{发件人:inbox.from,摘要:summary}}
}
