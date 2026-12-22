// Explicit calls stress action variants and multi-step edits independently of intent classification.
const groups=[
  ['全车先开空调再切到制冷',[['vehicle_climate_control',{action:'start'}],['vehicle_climate_control',{action:'set_mode',mode:'cool'}]],'vehicle.acMode','cool'],
  ['右后车窗先开再关',[['vehicle_window_control',{window:'windowRR',action:'open'}],['vehicle_window_control',{window:'windowRR',action:'close'}]],'vehicle.windowRR',0],
  ['先打开前备箱再关前备箱',[['vehicle_closure_control',{target:'front_trunk',action:'open'}],['vehicle_closure_control',{target:'front_trunk',action:'close'}]],'vehicle.frontTrunk',0],
  ['播放江南再收藏这首歌',[['music_play',{query:'江南'}],['music_favorite_control',{action:'add'}]],'music.favoriteIds.length',1],
  ['青湾科创园存成公司然后去公司',[['navigation_set_favorite',{favoriteType:'office',address:'青湾科创园'}],['navigation_to_favorite',{favoriteType:'office'}]],'navigation.destination','青湾科创园'],
  ['先去西湖，中途再去杭州站，最后到杭州东站',[['navigation_start',{destination:'杭州东站',waypoints:['西湖','杭州站']}]],'navigation.route.legs.length',3],
  ['查询上海天气和北京天气',[['weather',{city:'上海'}],['weather',{city:'北京'}]],'weather.city','北京市'],
  ['调低媒体音量两格并开启导航播报',[['music_volume_control',{action:'decrease',delta:2}],['navigation_set_voice',{mute:false}]],'music.volume',3],
  ['给我点一杯生椰拿铁',[['flashbuy',{action:'add_to_cart',query:'生椰拿铁'}]],'flashbuy.preview.total',21],
  ['查一下茉莉轻乳茶的价格',[['flashbuy',{action:'search',query:'茉莉轻乳茶'}]],'flashbuy.items.0.price',18]
]
for(const [zone,field,label] of [['driver','acTemp','主驾'],['passenger','passengerTemp','副驾'],['rear','rearTemp','后排'],['front','passengerTemp','前排'],['all','rearTemp','全车']]){
  for(const temperature of [16,21,25,30]){
    groups.push([label+'空调调成'+temperature+'度',[['vehicle_temperature_control',{action:'set',zone,temperature}]],'vehicle.'+field,temperature])
  }
}
for(const [window,label] of Object.entries({windowFL:'左前',windowFR:'右前',windowRL:'左后',windowRR:'右后'})){
  for(const level of [10,35,65,90])groups.push([label+'窗开到百分之'+level,[['vehicle_window_control',{action:'set',level,window}]],'vehicle.'+window,level])
}
export const direct=groups.map(([user,steps,key,value],i)=>({
  id:'controls-'+(i+1),turns:[{user}],expected_final_state:{[key]:value},
  explicit_calls:steps.map(([name,args])=>({turn_index:0,name,arguments:args,path:'frontend'}))
}))
