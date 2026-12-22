const seats=['driver','passenger','rearLeft','rearRight']
const seatMap=()=>Object.fromEntries(seats.map(s=>[s,0]))
const glass=['windowFL','windowFR','windowRL','windowRR']
const areas={driver:['acTemp'],passenger:['passengerTemp'],rear:['rearTemp'],front:['acTemp','passengerTemp'],all:['acTemp','passengerTemp','rearTemp']}
const panels={front_trunk:'frontTrunk',trunk:'rearTrunk',rear_trunk:'rearTrunk',charge_port:'chargePort',fuel_port:'fuelPort'}
const between=(n,a,b)=>Number.isFinite(n)&&n>=a&&n<=b
const mode={cool:'制冷',heat:'制热'}
export function vehicle(){
  return {ac:1,acMode:'cool',acFan:3,acTemp:25,rearTemp:25,passengerTemp:25,preconditioning:0,
    ...Object.fromEntries(glass.map(g=>[g,0])),sunroof:0,headlights:0,flashLightsCount:0,
    frontTrunk:0,rearTrunk:0,chargePort:0,fuelPort:0,hornCount:0,lastSoundAction:null,boomboxSound:null,
    chargeMode:'standard',charging:0,chargeSchedules:[],chargeLimit:80,chargingAmps:16,
    seatHeating:seatMap(),seatCooling:seatMap(),autoSeatClimate:seatMap(),
    steeringWheelHeater:0,steeringWheelHeatLevel:0,autoSteeringWheelHeat:0}
}
function comfort(v,{seat='driver',target,action,enabled,level}){
  const selected={front:seats.slice(0,2),rear:seats.slice(2),all:seats}[seat]||[seat]
  const auto=target.startsWith('auto_')
  const value=action==='close'?0:action==='open'?1:auto?Number(enabled):level
  if(!Number.isInteger(value)||!between(value,0,auto?1:3))return
  switch(target){
    case 'auto_steering_wheel_heat':v.autoSteeringWheelHeat=value;break
    case 'steering_wheel_heater':v.steeringWheelHeatLevel=value;v.steeringWheelHeater=Number(value>0);break
    default:
      for(const key of selected){
        if(auto)v.autoSeatClimate[key]=value
        else{
          const heat=target==='seat_heater'
          v[heat?'seatHeating':'seatCooling'][key]=value
          if(value)v[heat?'seatCooling':'seatHeating'][key]=0
        }
      }
  }
  return '舒适设置已更新，当前档位 '+value
}
function battery(v,a){
  switch(a.action){
    case 'start':case 'stop':v.charging=Number(a.action==='start');return v.charging?'模拟充电已启动':'已停止充电'
    case 'set_amps':
      if(!between(a.amps,1,80))return
      v.chargingAmps=a.amps;return '充电电流 '+a.amps+' 安'
    case 'set_limit':case 'standard':case 'max_range':{
      const limit=a.action==='standard'?80:a.action==='max_range'?100:a.limitPercent
      if(!between(limit,1,100))return
      v.chargeLimit=limit
      v.chargeMode=limit===100?'max_range':limit===80?'standard':'custom'
      return '充电上限 '+limit+'%'
    }
    case 'remove_schedule':
      v.chargeSchedules=a.scheduleId?v.chargeSchedules.filter(x=>x.id!==a.scheduleId):[]
      return '已移除充电计划'
    case 'set_scheduled':case 'add_schedule':{
      if(!a.schedule)return
      const id=a.schedule.id||String(v.chargeSchedules.length+1)
      const row={...a.schedule,id}
      v.chargeSchedules=a.action==='set_scheduled'?[row]:[...v.chargeSchedules.filter(x=>x.id!==id),row]
      return '已保存充电计划'
    }
  }
}
export function changeVehicle(v,name,a){
  const {action}=a
  switch(name){
    case 'vehicle_climate_control':
      if(action==='set_fan'){
        if(!Number.isInteger(a.fan)||!between(a.fan,1,10))return
        v.acFan=a.fan
      }else if(action==='set_mode'){
        if(!a.mode)return
        v.acMode=a.mode
      }
      v.ac=Number(!['stop','close'].includes(action))
      return v.ac?'空调已开，'+mode[v.acMode]+'，风量 '+v.acFan+' 档':'空调已关'
    case 'vehicle_temperature_control':{
      const fields=areas[a.zone||'driver']
      const diff=(action==='decrease'?-1:1)*(a.delta??1)
      if(action!=='set'&&!(a.delta==null||a.delta>0))return
      const values=fields.map(key=>action==='set'?a.temperature:v[key]+diff)
      if(!values.every(t=>between(t,16,32)))return
      v.ac=1
      fields.forEach((key,i)=>{v[key]=values[i]})
      const label={driver:'主驾',passenger:'副驾',rear:'后排',front:'前排',all:'全车'}[a.zone||'driver']
      return label+'温度已调至'+[...new Set(values)].join('、')+'度'
    }
    case 'vehicle_window_control':{
      const value={open:1,close:0,vent:15,set:a.level}[action]
      if(!between(value,0,100))return
      const groups={windows:glass,front:glass.slice(0,2),rear:glass.slice(2),left:[glass[0],glass[2]],right:[glass[1],glass[3]]}
      for(const key of groups[a.window||'windows']||[a.window])v[key]=value
      return '车窗已'+({open:'打开',close:'关闭',vent:'开启通风',set:'调整到'+value+'%'}[action])
    }
    case 'vehicle_sunroof_control':
      v.sunroof={open:1,close:0,tilt:'tilt',vent:15,stop:'stopped'}[action]
      return '天窗已'+({open:'打开',close:'关闭',tilt:'起翘',vent:'开启通风',stop:'停止'}[action])
    case 'vehicle_closure_control':{
      const field=panels[a.target]
      v[field]=Number(action==='open')
      return ({frontTrunk:'前备箱',rearTrunk:'后备箱',chargePort:'充电口',fuelPort:'加油口'})[field]+(v[field]?'已打开':'已关闭')
    }
    case 'vehicle_comfort_control':return comfort(v,a)
    case 'vehicle_light_control':
      if(action==='flash'){v.flashLightsCount++;return '已闪灯'}
      v.headlights=Number(action==='open')
      return v.headlights?'大灯已打开':'大灯已关闭'
    case 'vehicle_sound_control':
      v.lastSoundAction=action
      if(action==='honk'){v.hornCount++;return '已鸣笛'}
      v.boomboxSound=a.soundId||'locate'
      return '已播放提示音'
    case 'vehicle_charging_control':return battery(v,a)
  }
}
export function describeVehicle(v,part='all'){
  const sections={
    temperature:'主驾'+v.acTemp+'度，副驾'+v.passengerTemp+'度，后排'+v.rearTemp+'度',
    climate:v.ac?'空调'+mode[v.acMode]+'，风量'+v.acFan+'档':'空调已关',
    comfort:'座椅加热档位'+Object.values(v.seatHeating).join('、')+'，通风档位'+Object.values(v.seatCooling).join('、')+'，方向盘加热'+v.steeringWheelHeatLevel+'档',
    sunroof:'天窗'+v.sunroof,closures:'前备箱、尾门、充电口、加油口依次为'+[v.frontTrunk,v.rearTrunk,v.chargePort,v.fuelPort].map(x=>x?'开':'关').join('、'),
    lights:'大灯'+(v.headlights?'亮':'灭'),sound:'鸣笛'+v.hornCount+'次',
    charging:(v.charging?'充电中':'未充电')+'，上限'+v.chargeLimit+'%，电流'+v.chargingAmps+'安'
  }
  const windows=glass.map((k,i)=>['左前','右前','左后','右后'][i]+'窗'+(v[k]===1?'全开':v[k]?v[k]+'%':'关闭'))
  if(glass.includes(part))return windows[glass.indexOf(part)]
  sections.windows=windows.join('、')
  return part==='headlights'?sections.lights:sections[part]||Object.values(sections).join('。')
}
