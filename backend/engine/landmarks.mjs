// The laboratory uses a fictional grid. It never reads the driver's GPS.
const rows=[
  '西湖 西湖景区 断桥 白堤 雷峰塔 湖滨银泰',
  '灵隐寺 浙江大学 浙大紫金港校区 黄龙体育中心 文三路 城西银泰',
  '青湾科创园 西溪园区 西溪湿地 五常地铁站 图书馆 博物馆',
  '杭州东站 杭州站 杭州西站 武林广场 市民中心 钱江新城',
  '滨江家 滨江公司 龙湖滨江天街 萧山人民广场 萧山机场 机场航站楼',
  '外滩 上海虹桥站 人民广场 上海站 虹桥机场 西湖文化广场'
]
export const STOPS=new Map()
for(const [y,row] of rows.entries()){
  for(const [x,label] of row.split(' ').entries()){
    STOPS.set(label,[(120.06+x*.019+y*.003).toFixed(4),(30.21+y*.021+x*.002).toFixed(4)].join(','))
  }
}
STOPS.set('西湖景区',STOPS.get('西湖'))
for(const alias of ['机场','杭州萧山国际机场','萧山国际机场'])STOPS.set(alias,STOPS.get('萧山机场'))
export function forecast(city){
  const name=city?.replace(/市$/,'')
  const daily=new Map([['杭州',['多云',28,20,'东南']],['北京',['晴',25,16,'北']],['上海',['小雨',24,19,'东']],['深圳',['晴',30,24,'西南']]])
  if(!daily.has(name))return null
  const [dayweather,high,low,daywind]=daily.get(name)
  return {city:name+'市',dayweather,daytemp:String(high),nighttemp:String(low),daywind,daypower:'2'}
}
