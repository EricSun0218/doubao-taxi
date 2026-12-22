// Game coordinates and weather seed adapted from Qwen Audio Agent controlled-harness.mjs.
// Apache-2.0. See vendor/qaa/NOTICE and LICENSE. All in-game services are local.
const LANDMARKS = new Map([
  ['西湖', '120.151,30.254'],
  ['灵隐寺', '120.102,30.241'],
  ['杭州东站', '120.212,30.291'],
  ['黄龙体育中心', '120.137,30.272'],
  ['城西银泰', '120.092,30.307'],
  ['萧山机场', '120.432,30.236'],
  ['机场', '120.432,30.236'],
  ['西溪湿地', '120.064,30.266'],
  ['滨江家', '120.205,30.188'],
  ['滨江公司', '120.215,30.211'],
  ['龙湖滨江天街', '120.210,30.208'],
  ['阿里西溪园区', '120.030,30.286'],
])

const WEATHER = Object.freeze({
  '杭州': Object.freeze({ city: '杭州市', dayweather: '多云', daytemp: '28', nighttemp: '21', daywind: '东', daypower: '3' }),
  '杭州市': Object.freeze({ city: '杭州市', dayweather: '多云', daytemp: '28', nighttemp: '21', daywind: '东', daypower: '3' }),
  '上海': Object.freeze({ city: '上海市', dayweather: '小雨', daytemp: '25', nighttemp: '20', daywind: '东南', daypower: '4' }),
  '上海市': Object.freeze({ city: '上海市', dayweather: '小雨', daytemp: '25', nighttemp: '20', daywind: '东南', daypower: '4' }),
  '北京': Object.freeze({ city: '北京市', dayweather: '晴', daytemp: '8', nighttemp: '1', daywind: '北', daypower: '3' }),
  '北京市': Object.freeze({ city: '北京市', dayweather: '晴', daytemp: '8', nighttemp: '1', daywind: '北', daypower: '3' }),
  '深圳': Object.freeze({ city: '深圳市', dayweather: '阵雨', daytemp: '31', nighttemp: '26', daywind: '南', daypower: '3' }),
  '深圳市': Object.freeze({ city: '深圳市', dayweather: '阵雨', daytemp: '31', nighttemp: '26', daywind: '南', daypower: '3' }),
})
const STOPS = new Map([
  ...LANDMARKS, ['杭州萧山国际机场', LANDMARKS.get('机场')], ['萧山国际机场', LANDMARKS.get('机场')],
  ['五常地铁站','120.037,30.284'], ['萧山人民广场','120.262,30.191'],
  ['西湖景区', LANDMARKS.get('西湖')], ['杭州站', '120.182,30.242'], ['杭州西站', '119.987,30.305'],
  ['武林广场', '120.161,30.272'], ['断桥', '120.147,30.259'], ['雷峰塔', '120.148,30.231'],
  ['钱江新城', '120.222,30.247'], ['湖滨银泰', '120.162,30.255'], ['市民中心', '120.209,30.246'],
  ['西溪园区', LANDMARKS.get('阿里西溪园区')], ['文三路', '120.12,30.27'],
  ['外滩', '121.490,31.230'], ['上海虹桥站', '121.320,31.197'], ['人民广场', '121.476,31.232'],
  ['上海站', '121.455,31.249'], ['虹桥机场', '121.337,31.192'], ['机场航站楼', LANDMARKS.get('机场')],
  ['浙江大学', '120.09,30.311'], ['浙大紫金港校区', '120.09,30.311'], ['博物馆', '120.139,30.249'],
])
// Each stop is a spur off a through road. The total detour includes both ramps and its signal delay.
const spurs = [
  ['c1','青柠咖啡','咖啡店',740,120,true,22,'燕麦拿铁'],
  ['c2','桥下咖啡','咖啡店',960,240,true,23,'手冲'],
  ['c3','浅焙工坊','咖啡店',470,90,false,23,'美式'],
  ['c4','山岸咖啡','咖啡店',1120,270,true,16,'冷萃'],
  ['p1','春风药房','药店',550,140,true,22,'药房'],
  ['p2','长青药房','药店',890,180,true,24,'药房'],
  ['p3','北山药房','药店',1720,301,true,24,'药房'],
  ['f1','小满食堂','餐厅',520,120,true,21,'清淡 家常菜 杭帮菜 米饭'],
  ['f2','辣子小馆','餐厅',680,240,true,23,'川菜 辣 火锅'],
  ['f3','禾木素面','餐厅',1050,300,true,23,'素食 清淡 面食 不辣'],
  ['f4','湖滨面馆','餐厅',1560,380,true,22,'面食 牛肉面'],
  ['b1','炭火小院','餐厅',700,130,true,22,'烧烤 不辣 可选原味'],
  ['b2','南风烤肉','餐厅',1120,170,true,23,'烧烤 不辣 烤肉'],
  ['b3','老街烧烤','餐厅',480,140,true,22,'烧烤 辣味'],
  ['e1','充电站1号店','充电站',700,240,true,24,'快充'],
  ['e2','运河快充站','充电站',1600,300,true,24,'快充'],
  ['s1','松林加油站','加油站',850,190,true,24,'加油'],
  ['s2','南门便利店','便利店',720,135,true,24,'饮用水'],
  ['s3','白堤停车场','停车场',500,160,true,24,'停车'],
  ['s4','杭州东站停车场','停车场',1820,320,true,24,'停车'],
  ['s5','湖畔书屋','书店',720,240,true,22,'书籍'],
  ['s6','晚风茶社','奶茶店',610,150,true,22,'奶茶'],
]
export const bulletins = [
  { id:'T17', source:'杭城交通台', at:'17:40', tag:'交通', fact:'文三路东向施工，晚高峰预计多用八分钟。' },
  { id:'W18', source:'西湖气象站', at:'17:55', tag:'天气', fact:'今晚八点起湖滨有小阵雨。' },
  { id:'C19', source:'市民活动中心', at:'17:50', tag:'活动', fact:'武林广场灯光秀今晚七点半开始，附近两处停车场开放。' },
  { id:'A18', source:'城西科技报', at:'17:51', tag:'科技', fact:'城西园区今天启用了智能出租车调度试验线。' },
  { id:'A19', source:'市民活动中心', at:'17:52', tag:'科技', fact:'明天机器人公开课将在市民中心开放预约。' },
  { id:'A20', source:'青湾日报', at:'17:58', tag:'科技', fact:'图书馆推出了语音检索新服务。' }
]
// Search and the background comparator use the same menu attributes. Match
// whole tags so 辣 cannot answer a request for 不辣 (or vice versa).
const dishes=[...new Set(spurs.filter(s=>s[2]==='餐厅').flatMap(s=>s[7].split(' ')))]
  .filter(s=>s!=='辣'&&s!=='烤肉').sort((a,b)=>b.length-a.length)
const foodPattern=new RegExp(dishes.join('|'),'g')
export function foodTags(value=''){
  const normalized=String(value).replace(/烤肉/g,'烧烤').replace(/吃素/g,'素食').replace(/面条/g,'面食')
    .replace(/(?:不(?:太)?(?:能|想|可以)?吃|别放|不放|不要|忌|少)辣/g,'不辣')
    .replace(/(?<!不)辣(?!味)/g,'辣味')
  return [...new Set(normalized.match(foodPattern)||[])]
}
export function matchesFood(shop,tags){
  if(!tags)return true
  const features=new Set(foodTags(shop.features))
  if(features.has('清淡'))features.add('不辣')
  return tags.split('、').every(s=>features.has(s)||shop.features.split(' ').includes(s))
}
export function categoryOf(text = '') {
  for (const [re, name] of [
    [/药|pharmacy/i,'药店'], [/咖啡|coffee/i,'咖啡店'], [/充电|快充/,'充电站'], [/加油/,'加油站'],
    [/奶茶/,'奶茶店'], [/餐|菜|饭|吃|面馆|素食|火锅|烧烤|restaurant/i,'餐厅'],
    [/便利|超市/,'便利店'], [/书店/,'书店'], [/停车场/,'停车场']
  ]) if (re.test(text)) return name
  return foodTags(text).length?'餐厅':''
}

export function createWorld() {
  const locations = new Map(STOPS)
  const shops = spurs.map(([id,name,kind,distance,delay,parking,closes,features],i) => {
    const location = [(120.12 + distance / 100000).toFixed(5), (30.27 + (i % 5 - 2) * 0.001).toFixed(5)].join(',')
    locations.set(name,location)
    return { id,name,kind,location,distance,parking,closes,features,delay,address:['文三路','学院路','湖滨路'][i%3]+(i+1)+'号' }
  })
  const traffic = new Map()
  const lookup = query => {
    const food=foodTags(query).join('、')
    if(food&&!shops.some(s=>s.name===query))return shops.filter(s=>s.kind==='餐厅'&&matchesFood(s,food))
    const matches = shops.filter(s => s.name.includes(query) || s.features.includes(query))
    if (matches.length) return matches
    return shops.filter(s => s.kind === categoryOf(query))
  }
  function resolvePlace(query) {
    const raw = query.trim()
    const name = raw.replace(/^杭州市?(?=西湖|灵隐|萧山|西溪|黄龙|武林)/,'')
    return locations.get(raw) || locations.get(name) || null
  }
  function searchPlaces(query) {
    if (resolvePlace(query) && !shops.some(s => s.name === query)) return [{name:query, location:resolvePlace(query)}]
    return structuredClone(lookup(query))
  }
  function quote(id, minutes = 18*60) {
    const shop = shops.find(p => p.id === id)
    if (!shop) return null
    const seconds = (shop.delay + (traffic.get(id) || 0))
    const arrival = minutes + Math.ceil((shop.distance / 8 + seconds / 2) / 60)
    const open = shop.closes === 24 || (arrival < 60*shop.closes && arrival >= 8*60)
    const { name, parking, distance, features, kind } = shop
    return { id,name,kind,type:kind,address:shop.address,seconds,parking,open,distance,features,closes:shop.closes }
  }
  return {
    traffic, quote, searchPlaces, resolvePlace,placeNames:[...locations.keys()],
    offers: (query, minutes) => lookup(query).map(p => quote(p.id, minutes)),
    services: {
      resolvePlace, searchPlaces,
      searchNearbyPlaces: ({ keywords, radius }) => searchPlaces(keywords).filter(p => p.distance <= radius),
      weather: city => structuredClone(WEATHER[city] ?? null),
      drivingRoute(origin,destination,strategy) {
        const [x,y] = origin.split(',').map(Number), [u,v] = destination.split(',').map(Number)
        const meters = Math.max(200, Math.round(Math.hypot((u-x)*96100,(v-y)*110800)))
        const [road,speed] = ({0:[1.16,11],2:[1.24,15],4:[1.23,13],5:[1.12,8],11:[1.19,9],13:[1.33,16],14:[1.28,12]})[strategy]
        const distance = Math.round(meters*road)
        const bend = strategy===5 || strategy===11 ? u+','+y : x+','+v
        return {origin,destination,strategy,distance,duration:Math.ceil(distance/speed),
          polyline:[origin,bend,destination].join(';'),trafficSegments:[]}
      }
    }
  }
}
