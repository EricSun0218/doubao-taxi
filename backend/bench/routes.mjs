// Ten independent journeys. Check intermediate state before a later command
// can conceal a missed stop, a wrong temperature zone or an accidental mute.
const trips=[
  ['西湖','断桥','图书馆','上海','七里香','湖边'],
  ['杭州东站','文三路','西湖','杭州','晴天','车站'],
  ['灵隐寺','浙江大学','博物馆','北京','夜曲','山路'],
  ['杭州站','市民中心','萧山机场','深圳','稻香','老街'],
  ['黄龙体育中心','杭州西站','西溪湿地','杭州','简单爱','球场'],
  ['钱江新城','西湖','雷峰塔','上海','江南','江岸'],
  ['城西银泰','文三路','断桥','北京','青花瓷','商场'],
  ['浙江大学','西溪园区','灵隐寺','上海','安静','校园'],
  ['上海站','外滩','人民广场','上海','听妈妈的话','广场'],
  ['虹桥机场','上海虹桥站','外滩','深圳','告白气球','机场']
]
const observations=[
  '今天在这里见了多年不见的朋友。','他还是像以前那么健谈。','我俩都喜欢骑车。','街边新增了几块路牌。','上周走过这边的小巷。','有家卖糕点的铺子。','我没打算买东西。',
  '墙面上画了大幅壁画。','画里有一条蓝色的鱼。','这里让人想起小时候。','以前这条路有架天桥。','桥上总是有人放风筝。','我小时候也有一个。','是用红纸和竹条做的。','那年春天经常刮风。',
  '最喜欢的是傍晚的光。','我看见一家人正在散步。','天色正慢慢变暗。','路边的灯开始亮了。','昨天我也是这时候回来的。','这一路真快。','明天大概还要去一趟。','今天聊得很开心。','辛苦了。'
]
function journey([destination,waypoint,revised,city,song,scene],i){
  const turns=[],expected_calls=[],state_checkpoints=[]
  const temp=20+i%7,level=2+i%8,side=i%2?'left':'right'
  const target=i%2?'rear':'passenger'
  const field='vehicle.'+(i%2?'rearTemp':'passengerTemp')
  const address=target==='rear'?'后排':'副驾'
  const lower='vehicle_temperature_control',volume='music_volume_control',win='vehicle_window_control'
  let aside=0
  function say(user,name,args={},checkpoint){
    const turn_index=turns.length
    turns.push({user})
    expected_calls.push({name,turn_index,path:'frontend',arguments:args})
    if(checkpoint)state_checkpoints.push({turn_index,expected_state:checkpoint})
    if(aside<observations.length){
      turns.push({user:(aside===0?scene+'附近变化真大。':'')+observations[aside++],expect_no_tool:true})
    }
  }
  say('先导航去'+destination,'navigation_start',{destination})
  say('把'+address+'空调调到'+temp+'度',lower,{action:'set',zone:target,temperature:temp})
  say('播放'+song,'music_play',{query:song})
  say('音量调到'+level+'格',volume,{action:'set',volume:level})
  say('刚才那个温区再降一度',lower,{action:'decrease',delta:1,zone:target},{[field]:temp-1,'vehicle.acTemp':25,'music.volume':level})
  say('看看'+city+'的天气','weather',{city})
  say('路线加一站'+waypoint,'navigation_add_waypoint',{waypoint})
  say((i%2?'左':'右')+'侧窗户开到通风位置',win,{action:'vent',window:side})
  say('导航的声音先关掉','navigation_set_voice',{mute:true})
  say('改成避开拥堵','navigation_set_route_strategy',{strategy:4},{'navigation.voice.muted':true,'navigation.waypoints':[waypoint],'navigation.strategy':4})
  say('灯光打开','vehicle_light_control',{action:'open'})
  say('音乐暂停一下','music_pause')
  say('把副驾的座椅通风开到二档','vehicle_comfort_control',{action:'set',target:'seat_cooler',seat:'passenger',level:2})
  say('搜一下咖啡店','navigation_search_place',{query:'咖啡店'})
  say('最终目的地改成'+revised,'navigation_change_destination',{destination:revised})
  say('现在路线怎样？','navigation_route_query',{}, {'navigation.destination':revised,'navigation.waypoints':[waypoint],'navigation.status':'navigating','music.playing':false})
  say('恢复导航语音','navigation_set_voice',{mute:false})
  say('把车窗全关了',win,{action:'close',window:'windows'})
  say('再放首歌，下一首就好','music_next')
  say('音量降低一格',volume,{action:'decrease',delta:1})
  say('把途中那站'+waypoint+'去掉','navigation_remove_waypoint',{waypoint},{'navigation.waypoints':[],'navigation.destination':revised,'music.volume':level-1})
  say('切成地图全览','navigation_set_view',{viewMode:'overview'})
  say('打开广播','music_source_control',{source:'radio'})
  say('副驾座椅通风关了吧','vehicle_comfort_control',{action:'close',target:'seat_cooler',seat:'passenger'})
  say('空调风量降到二档','vehicle_climate_control',{action:'set_fan',fan:2})
  say('可以结束导航了','navigation_stop')
  return {id:'mixed_ride_'+(i+1),domain:'mixed',turns,expected_calls,state_checkpoints,
    expected_final_state:{'navigation.status':'idle','navigation.voice.muted':false,'navigation.destination':null,
      'music.volume':level-1,'music.source':'radio','vehicle.acFan':2,[field]:temp-1,'vehicle.seatCooling.passenger':0,
      'vehicle.windowFL':0,'vehicle.windowRR':0,'weather.city':city+'市'}}
}
export const long=trips.map(journey)
