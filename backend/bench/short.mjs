// Each row is one independent ride. Pre-conditions are ordinary driver commands.
const cases=[]
const call=(name,args)=>({name,arguments:args,path:'frontend',turn_index:0})
function check(user,name,args={},expected={},setup=[],rubric){
  const id='cabin-'+String(cases.length+1).padStart(3,'0')
  const turns=[{user,expect_no_tool:!name}]
  const sample={id,domain:name?.split('_')[0]||'conversation',turns,
    setup_calls:setup.map(([key,values])=>call(key,values)),expected_calls:name?[call(name,args)]:[],expected_final_state:expected}
  if(rubric)sample.response_quality={type:rubric==='blocked'?'inform_blocked':'answer',rubric:rubric==='blocked'?'说明还没有保存地址，不要假称已出发。':rubric}
  cases.push(sample)
}
const v=(word,subject,args,field,value,setup=[],rubric)=>check(word,'vehicle_'+subject+'_control',args,{['vehicle.'+field]:value},setup,rubric)
const open={action:'open'},close={action:'close'}
const song={query:'稻香'}
const start=[['navigation_start',{destination:'杭州东站'}]]
const play=[['music_play',song]]
check('出租车现在到哪儿了？','vehicle_location_query',{}, {'location.name':'青湾科创园'},[],'只报当前模拟位置。')
check('告诉我三个区的温度。','vehicle_state_query',{part:'temperature'},{'vehicle.acTemp':25},[],'完整说明三个温区。')
v('开一下空调','climate',{action:'start'},'ac',1,[['vehicle_climate_control',close]])
v('空调先关掉','climate',{action:'stop'},'ac',0)
v('恢复空调','climate',open,'ac',1,[['vehicle_climate_control',close]])
v('切成制热','climate',{action:'set_mode',mode:'heat'},'acMode','heat')
v('风量给我调到四档','climate',{action:'set_fan',fan:4},'acFan',4)
v('整辆车都设成二十二度','temperature',{action:'set',temperature:22,zone:'all'},'rearTemp',22,[],'明确全车生效。')
v('副驾驶那边升两度','temperature',{action:'increase',zone:'passenger',delta:2},'passengerTemp',27)
v('驾驶位降一度','temperature',{action:'decrease',zone:'driver',delta:1},'acTemp',24)
v('打开左后窗','window',{...open,window:'windowRL'},'windowRL',1)
v('关闭右侧车窗','window',{...close,window:'right'},'windowRR',0,[['vehicle_window_control',open]])
v('前排两个窗户都通一下风','window',{action:'vent',window:'front'},'windowFR',15)
v('左边车窗开三成','window',{action:'set',window:'left',level:30},'windowFL',30)
v('打开天窗透透气','sunroof',open,'sunroof',1)
v('天窗开到通风模式','sunroof',{action:'vent'},'sunroof',15)
v('后备箱给我打开','closure',{...open,target:'trunk'},'rearTrunk',1)
v('把充电口关上','closure',{...close,target:'charge_port'},'chargePort',0)
v('副驾开座椅通风','comfort',{...open,target:'seat_cooler',seat:'passenger'},'seatCooling.passenger',1)
v('方向盘加热二档','comfort',{action:'set',target:'steering_wheel_heater',level:2},'steeringWheelHeatLevel',2)
v('打开前灯','light',open,'headlights',1)
v('帮我闪一下大灯','light',{action:'flash'},'flashLightsCount',1)
v('鸣一声笛','sound',{action:'honk'},'hornCount',1)
v('播放定位提示音','sound',{action:'boombox',soundId:'locate'},'boomboxSound','locate')
v('把充电上限设为百分之九十','charging',{action:'set_limit',limitPercent:90},'chargeLimit',90)
v('用十二安电流充电','charging',{action:'set_amps',amps:12},'chargingAmps',12)
v('给车开始充电','charging',{action:'start'},'charging',1)
v('停止充电吧','charging',{action:'stop'},'charging',0)
v('用长续航模式充电','charging',{action:'max_range'},'chargeLimit',100)
v('后排座椅加热开到三档','comfort',{action:'set',target:'seat_heater',seat:'rear',level:3},'seatHeating.rearRight',3)
const nav=(word,key,args,state={},setup=[],rubric)=>check(word,'navigation_'+key,args,
  Object.fromEntries(Object.entries(state).map(([k,v])=>['navigation.'+k,v])),setup,rubric)
nav('带我去杭州东站','start',{destination:'杭州东站'},{status:'navigating',destination:'杭州东站'})
nav('先只看看去图书馆的路线','route_query',{destination:'图书馆'},{status:'preview'},[],'说明是预览以及里程和耗时。')
nav('先停掉导航','stop',{},{status:'idle',destination:null},start)
nav('顺路加一站西湖','add_waypoint',{waypoint:'西湖'},{waypoints:['西湖'],destination:'杭州东站'},start)
nav('从途经点去掉断桥','remove_waypoint',{waypoint:'断桥'},{waypoints:[]},[['navigation_start',{destination:'杭州站',waypoints:['断桥']}]])
nav('改去机场吧','change_destination',{destination:'机场'},{destination:'机场'},start)
nav('选一条不走高速的路','set_route_strategy',{strategy:5},{strategy:5},start)
nav('找一找附近的咖啡店','search_place',{query:'咖啡店',nearby:true},{status:'idle'},[],'提供查到的地点，不启动路线。')
nav('导航去我家','to_favorite',{favoriteType:'home'},{status:'idle'},[],'blocked')
nav('把文三路存成公司的位置','set_favorite',{favoriteType:'office',address:'文三路'},{'favorites.office.name':'文三路'})
nav('导航别出声','set_voice',{mute:true},{'voice.muted':true},start)
nav('地图北朝上','set_view',{viewMode:'north_up'},{viewMode:'north_up'},[],'说明视角已经调整，不改变路线。')
nav('去常用的学校地址','to_favorite',{favoriteType:'school'},{status:'idle'},[],'blocked')
nav('先到断桥再去灵隐寺','start',{destination:'灵隐寺',waypoints:['断桥']},{destination:'灵隐寺',waypoints:['断桥']})
nav('路线切换到时间优先','set_route_strategy',{strategy:2},{strategy:2},start)
nav('看看当前位置到机场怎么走','route_query',{destination:'机场'},{destination:'机场',status:'preview'})
nav('查询一下附近的便利店','search_place',{query:'便利店',nearby:true},{destination:null})
nav('切换为详细播报','set_voice',{broadcastMode:'detailed'},{'voice.broadcastMode':'detailed'})
nav('用全览地图','set_view',{viewMode:'overview'},{viewMode:'overview'},start)
nav('把图书馆放在下一站','add_waypoint',{waypoint:'图书馆',insertPosition:'next'},{waypoints:['图书馆','杭州站']},[['navigation_start',{destination:'西湖',waypoints:['杭州站']}]])
const media=(word,key,args,state={},setup=[],rubric)=>check(word,'music_'+key,args,
  Object.fromEntries(Object.entries(state).map(([k,v])=>['music.'+k,v])),setup,rubric)
media('现在在放什么','state_query',{part:'playback'},{playing:true},play,'报歌曲名，不改变播放状态。')
media('来首稻香','play',song,{currentIndex:2,playing:true})
media('切换一下播放状态','toggle_playback',{action:'toggle'},{playing:true})
media('歌先暂停','pause',{},{playing:false},play)
media('下一首','next',{},{currentIndex:3},play)
media('回到上一首','previous',{},{currentIndex:1},play)
media('音量加两格','volume_control',{action:'increase',delta:2},{volume:7})
media('声音小三格','volume_control',{action:'decrease',delta:3},{volume:2})
media('媒体音量调到八','volume_control',{action:'set',volume:8},{volume:8})
media('把音乐静音','volume_control',{action:'mute'},{muted:true})
media('音源换成蓝牙','source_control',{source:'bluetooth'},{source:'bluetooth'})
media('收藏这首','favorite_control',{action:'add'},{'favoriteIds.length':1},play)
media('切到收藏里下一首','favorite_control',{action:'next'},{currentIndex:2},[...play,['music_favorite_control',{action:'add'}]])
media('帮我搜一下七里香','search',{query:'七里香'},{'results.0.title':'七里香',playing:false})
media('继续播放','play',{},{playing:true})
media('换广播听听','source_control',{source:'radio'},{source:'radio'})
media('音量设成零','volume_control',{action:'set',volume:0},{volume:0})
media('播放本地曲库的夜曲','play',{query:'夜曲'},{currentIndex:3})
media('解除静音','volume_control',{action:'unmute'},{muted:false},[['music_volume_control',{action:'mute'}]])
media('当前音量几格','state_query',{part:'volume'},{volume:5})
for(const [place,city] of [['杭州','杭州市'],['上海','上海市'],['北京','北京市'],['深圳','深圳市']]){
  check('今天'+place+'天气如何？','weather',{city:place},{'weather.city':city})
}
check('车外天气呢？','weather',{}, {'weather.city':'杭州市'},[],'说明模拟地点的天气。')
v('把后排空调设成二十一度','temperature',{action:'set',temperature:21,zone:'rear'},'rearTemp',21)
v('后排座椅通风全关','comfort',{action:'close',target:'seat_cooler',seat:'rear'},'seatCooling.rearLeft',0)
v('驾驶座打开自动温控','comfort',{action:'open',target:'auto_seat_climate',seat:'driver'},'autoSeatClimate.driver',1)
v('打开前备箱','closure',{action:'open',target:'front_trunk'},'frontTrunk',1)
v('方向盘自动加热开启','comfort',{action:'open',target:'auto_steering_wheel_heat'},'autoSteeringWheelHeat',1)
nav('策略换成少收费','set_route_strategy',{strategy:11},{strategy:11},start)
nav('地图视角跟随车辆','set_view',{viewMode:'follow'},{viewMode:'follow'},start)
for(const words of ['这条路小时候常走。','要是明天晴天就好了。','前排和后排的风声真不同。','不必操作，我只是想歇会儿。'])
  check(words,null,{}, {'vehicle.acTemp':25,'music.volume':5,'navigation.status':'idle'})
const intros=[
  '街边这层雾像一团棉花。','今天一路都很安静。','这个季节天黑得早。','之前我坐的是一辆小车。','这里的树比去年高了。','刚刚听到了一阵鸟叫。','我还在想昨天的事。',
  '小朋友在窗外挥手呢。','这一带是老城区。','走过这儿就到江边了。','我在等朋友的消息。','这车的玻璃挺干净。','刚才的风有点大。','我喜欢看屋顶的颜色。','下次打算坐地铁。',
  '停车场里有一只猫。','路边停着一排自行车。','今天没有带雨伞。','那个路口有条小吃街。','远处有一座桥。','这条街入夜后很漂亮。','这里的房子都很矮。','外面有个小广场。','车里坐着挺舒服。','最近常常路过这里。'
]
intros.forEach((user,i)=>{
  const sample=cases[i*3]
  sample.turns.unshift({user,expect_no_tool:true})
  sample.expected_calls[0].turn_index=1
})
export const short=cases
