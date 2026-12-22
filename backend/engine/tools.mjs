// Declarative command set shared by the simulator, model adapters and validator.
const text={type:'string'}, number={type:'number'}, flag={type:'boolean'}, list={type:'array',items:text}
const pick=values=>({...text,enum:values.split(' ')})
const target=pick('driver passenger rear front all')
const strategy={type:'integer',enum:[0,2,4,5,11,13,14],description:'0 智能，2 时间，4 避堵，5 不走高速，11 少收费，13 高速优先，14 大路优先。'}
const favoriteType=pick('home office school custom')
const route={destination:text,waypoints:list,strategy}
const zoneNote='音区规则：按本句明确指定的位置执行，未指明时遵循发言席位。'
export const MUSIC_SOURCES=Object.entries({
  qq_music:'QQ音乐',radio:'广播',bluetooth:'蓝牙',usb:'USB',spotify:'Spotify',
  apple_music:'Apple Music',tunein:'TuneIn',youtube_music:'YouTube Music',caraoke:'Caraoke',browser:'浏览器音频'
}).map(([id,label])=>({id,label}))
const cmd=(name,description,properties={},required='')=>({
  name,description,inputSchema:{type:'object',properties,required:required?required.split(' '):[]}
})
const control=(name,description,actions,options={},required='action')=>
  cmd(name,description,{action:pick(actions),...options},required)
const onOff='open close'
export const cabinTools=[
  cmd('vehicle_location_query','查询出租车所在的游戏地点。'),
  cmd('vehicle_state_query','读取车况，可指定一个部件。',{part:pick('all climate temperature comfort windows windowFL windowFR windowRL windowRR sunroof closures lights headlights sound charging')}),
  control('vehicle_climate_control','控制空调电源、制冷制热或风速档位。','start stop open close set_mode set_fan',{mode:pick('cool heat'),fan:number}),
  control('vehicle_temperature_control','设置温度或相对升降。'+zoneNote,'set increase decrease',{zone:target,temperature:number,delta:number}),
  control('vehicle_window_control','车窗通风用 vent，指定开度用百分数。'+zoneNote,'open close vent set',{window:pick('windowFL windowFR windowRL windowRR windows front rear left right'),level:number}),
  control('vehicle_sunroof_control','控制天窗开合、通风、起翘或停止。','open close vent tilt stop',{position:pick('front rear all')}),
  control('vehicle_closure_control','开关行李箱或补能盖板。',onOff,{target:pick('front_trunk rear_trunk trunk charge_port fuel_port')},'target action'),
  control('vehicle_comfort_control','调节座椅加热、通风、自动模式和方向盘加热。'+zoneNote,'open close set',{
    target:pick('seat_heater seat_cooler auto_seat_climate steering_wheel_heater auto_steering_wheel_heat'),
    seat:pick('driver passenger rearLeft rearRight front rear all'),level:number,enabled:flag
  },'target action'),
  control('vehicle_light_control','操作车灯。','open close flash',{light:pick('headlights all')}),
  control('vehicle_sound_control','鸣笛或播放提示音。','honk boombox',{soundId:text}),
  control('vehicle_charging_control','模拟充电开关、限额、电流及充电计划。','start stop set_limit set_amps standard max_range add_schedule remove_schedule set_scheduled',{
    limitPercent:number,amps:number,schedule:{type:'object',properties:{id:text,time:text,enabled:flag}},scheduleId:text}),
  cmd('navigation_start','启动前往目的地的导航。',route,'destination'),
  cmd('navigation_route_query','预览新路线，或省略目的地读取已有路线。',route),
  cmd('navigation_stop','结束当前导航。'),
  cmd('navigation_add_waypoint','为现有路线增加中间站。',{waypoint:text,insertPosition:pick('next before_destination'),strategy},'waypoint'),
  cmd('navigation_remove_waypoint','用名称或从 1 起的序号移除途中一站。',{waypoint:text,index:number}),
  cmd('navigation_change_destination','保持途经点，改换终点。',{destination:text,strategy},'destination'),
  cmd('navigation_set_route_strategy','更改导航策略。',{strategy},'strategy'),
  cmd('navigation_search_place','搜索地点、设施或菜系。附近查询用 nearby，半径单位为米。',{query:text,category:text,nearby:flag,radius:number}),
  cmd('navigation_to_favorite','前往常用地址。',{favoriteType,strategy},'favoriteType'),
  cmd('navigation_set_favorite','把指定地址或当前位置存为常用地址。',{favoriteType,address:text,useCurrentLocation:flag},'favoriteType'),
  cmd('navigation_set_voice','设置导航静音或播报详略。',{mute:flag,broadcastMode:pick('standard detailed brief')}),
  cmd('navigation_set_view','调整导航视角。',{viewMode:pick('follow overview north_up')},'viewMode'),
  cmd('music_state_query','查询播放状态、收藏、音量或搜索结果。',{part:pick('all playback volume source favorites results')}),
  cmd('music_play','按名称播放本地曲库中的歌曲，省略名称继续播放。',{query:text}),
  control('music_toggle_playback','切换播放和暂停。','toggle',{},''),
  cmd('music_pause','暂停音乐。'),
  cmd('music_next','播放下一曲。'),
  cmd('music_previous','播放上一曲。'),
  control('music_volume_control','设置媒体音量，或切换静音。','increase decrease set mute unmute',{
    volume:{...number,minimum:0,maximum:11},delta:{...number,minimum:1,maximum:11}}),
  cmd('music_source_control','切换音源。',{source:{...text,enum:MUSIC_SOURCES.map(x=>x.id)}},'source'),
  control('music_favorite_control','收藏、取消收藏或在收藏中切歌。','add remove toggle next previous',{query:text},''),
  cmd('music_search','查找本地曲目。',{query:text},'query'),
  cmd('weather','查询游戏天气，省略城市时使用车辆所在城市。',{city:text}),
  control('flashbuy','操作模拟购物车。','search add_to_cart update_cart preview_order confirm_order cancel_order',{
    query:text,category:pick('food tea'),itemId:text,quantity:number,options:{type:'object'},address:text,confirmed:flag}),
  cmd('custom_skill_list','列出司机已保存的技能和温度提醒。'),
  cmd('custom_skill_create','保存工作流或到达温度阈值时的提醒。只保存，不立即运行。',{
    name:text,description:text,kind:pick('workflow event'),instructions:{...text,description:'工作流操作步骤，沿途比较用 plan_trip。'},
    trigger:{type:'object',properties:{type:pick('vehicle_temperature'),field:text,min:number,max:number,zone:text}},reminder:text
  },'name description'),
  cmd('custom_skill_load','按技能名读取步骤。',{skill_name:text},'skill_name')
]

const count=(maximum)=>({type:'integer',minimum:1,maximum})
export const personalTools=[
  control('notes','管理本趟清单。items 接收一组条目，index 从 1 起。','lists show add remove clear drop',{list:text,items:list,index:count(1000)}),
  control('memory','读取、追加或精确替换司机的长期偏好。','read append replace',{document:pick('user memory all'),old_text:text,new_text:text,content:text,query:text}),
  cmd('knowledge','查询座舱手册，知识库为 cockpit。',{query:text,knowledge_base_ids:list,top_k:count(8)},'query'),
  cmd('recall','查找本趟操作和以前的行程摘要。',{query:text,limit:count(10)}),
  cmd('search_bulletins','查找游戏简讯和来源。',{query:text,limit:count(8)},'query')
]
