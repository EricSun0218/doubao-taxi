const idle=()=>({status:'idle',destination:null,destinationLocation:null,waypoints:[],waypointLocations:[],route:null})
export const navigator=()=>({...idle(),strategy:0,favorites:{home:null,office:null,school:null,custom:null},
  voice:{muted:false,broadcastMode:'standard'},viewMode:'follow'})
function describe(n){
  if(!n.route)return '还没有设置路线'
  return (n.status==='preview'?'预览':'导航')+'至'+n.destination+'，共'+n.route.distKm+'公里，预计'+n.route.durationMin+'分钟'
}
export async function navigate(n,name,args,api,location,progress){
  const {favoriteType,address,useCurrentLocation,mute,broadcastMode,viewMode}=args
  const strategy=args.strategy??n.strategy
  switch(name){
    case 'navigation_stop':
      Object.assign(n,idle())
      progress('navigation_stopped')
      return '已结束导航'
    case 'navigation_set_view':n.viewMode=viewMode;return '已切换地图视角'
    case 'navigation_set_voice':
      if(mute==null&&!broadcastMode)return
      if(mute!=null)n.voice.muted=mute
      if(broadcastMode)n.voice.broadcastMode=broadcastMode
      return n.voice.muted?'导航已静音':'已启用导航播报'
    case 'navigation_set_favorite':{
      const place=useCurrentLocation?location.name:address
      const coordinates=useCurrentLocation?location.coordinates:place&&await api.resolvePlace(place)
      if(!coordinates)return
      n.favorites[favoriteType]={name:place,coordinates}
      return '已保存'+place
    }
    case 'navigation_set_route_strategy':
      if(!n.destination){n.strategy=strategy;return '已设置路线偏好'}
      break
    case 'navigation_route_query':
      if(!args.destination)return describe(n)
      break
  }
  const stops=n.waypoints.slice()
  let destination=n.destination
  let pinned=n.destinationLocation
  let status=n.status
  switch(name){
    case 'navigation_to_favorite':{
      const entry=n.favorites[favoriteType]
      if(!entry)return
      destination=entry.name;pinned=entry.coordinates;status='navigating';stops.length=0
      break
    }
    case 'navigation_start':case 'navigation_route_query':
      stops.splice(0,stops.length,...(args.waypoints||[]))
      status=name==='navigation_start'?'navigating':'preview'
      destination=args.destination;pinned=null
      break
    case 'navigation_change_destination':
      destination=args.destination;pinned=null;status='navigating'
      break
    case 'navigation_add_waypoint':
      if(args.insertPosition==='next')stops.unshift(args.waypoint)
      else stops.push(args.waypoint)
      break
    case 'navigation_remove_waypoint':{
      const i=args.waypoint?stops.indexOf(args.waypoint):(args.index??1)-1
      if(!Number.isInteger(i)||i<0||i>=stops.length)return
      stops.splice(i,1)
      break
    }
    case 'navigation_set_route_strategy':break
    default:return
  }
  if(!destination)return
  const positions=await Promise.all(stops.map(s=>api.resolvePlace(s)))
  const end=pinned||await api.resolvePlace(destination)
  if(!end||positions.some(p=>!p))return
  const legs=[]
  let from=location.coordinates,distance=0,duration=0
  for(const to of [...positions,end]){
    const leg=await api.drivingRoute(from,to,strategy)
    if(!leg)return
    legs.push(leg)
    distance+=leg.distance;duration+=leg.duration;from=to
  }
  Object.assign(n,{destination,destinationLocation:end,waypoints:stops,waypointLocations:positions,status,strategy,
    route:{legs,distance,duration,distKm:(distance/1000).toFixed(1),durationMin:Math.ceil(duration/60)}})
  progress(status==='preview'?'route_ready':'navigation_started')
  return describe(n)
}
export async function findPlaces({query,category,nearby,radius=3000},api,progress){
  progress('place_searching')
  const term=(query||category||'').trim()
  try{
    const results=!term?[]:nearby?await api.searchNearbyPlaces({keywords:term,radius}):await api.searchPlaces(term)
    const content=results.length?results.map((p,i)=>(i+1)+'、'+p.name).join('，'):'没有找到匹配的地点'
    progress('place_results_ready',content)
    return {content,data:{status:'ok',results}}
  }catch{
    const content='暂时无法查询地点，请稍后再试。'
    progress('place_search_failed',content)
    return {content,data:{status:'error',error_code:'place_search_unavailable',results:[]}}
  }
}
