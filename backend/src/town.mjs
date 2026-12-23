import { readFileSync } from 'node:fs'

export const town = JSON.parse(readFileSync(new URL('../../美术/导航/navigation.json', import.meta.url), 'utf8').replace(/^\uFEFF/, ''))
const { nodes, edges, places, roads } = town
export const chargingStations=places.filter(p=>p.kind==='充电站')
const categories=new Map([['快充站','充电站'],['充电桩','充电站'],['快充桩','充电站']])
const placeName=q=>{
  const name=q.trim().replace(/^青湾镇/,'').trim()
  return categories.get(name)||name
}
export function stationFor(name,node){
  const key=placeName(name)
  return chargingStations.find(p=>p.node===node&&(p.name===key||p.id===key||p.kind===key))
}
export const townForecast=Object.freeze({city:'青湾镇',dayweather:'多云',daytemp:'6',nighttemp:'1',daywind:'南',daypower:'2'})
export const byName = new Map(places.flatMap(p => [[p.id,p.node],[p.name,p.node],[p.kind,p.node]]))
for (const [alias, node] of Object.entries({ '车站':29, '青湾火车站':29, '火车站':29,'镇图书馆':39,'码头':24,
  '青柠咖啡':20,'桥下咖啡':24,'浅焙工坊':22,'山岸咖啡':40,'春风药房':14,'长青药房':43,'北山药房':2,
  '小满食堂':42,'辣子小馆':43,'禾木素面':39,'湖滨面馆':22,
  '松林加油站':44,'南门便利店':45,'白堤停车场':22,'杭州东站停车场':29,'湖畔书屋':39,'晚风茶社':20,
  '炭火小院':42,'南风烤肉':44,'青湾站停车场':29,'老街烧烤':14
})) byName.set(alias,node)
const links = nodes.map(()=>[])
for (const e of edges) {
  const road=roads[e.road]
  const main=/环路|站前路|长乐路/.test(road.name)
  const crowded=/学府路|彩虹街/.test(road.name)
  const speed=main ? 9 : crowded ? 4.8 : 6
  const leg={length:e.length,road:e.road,main,crowded,time:e.length/speed}
  links[e.a].push({...leg,to:e.b})
  links[e.b].push({...leg,to:e.a})
}
const cost = (leg, strategy) => {
  const {main,crowded,length,time}=leg
  switch(strategy) {
    case 2: return time
    case 4: return time * (crowded ? 3 : 1)
    case 5: return time * (main ? 2 : 1)
    case 11: return length * (main ? 1.8 : 1)
    case 13: return time * (main ? .5 : 1)
    case 14: return length * (main ? .65 : 1)
    default: return length * .55 + time * 3
  }
}
export function pathBetween(start,end,strategy=0) {
  if (!nodes[start] || !nodes[end]) return null
  const best = Array(nodes.length).fill(Infinity)
  const last = [], active = new Set([start])
  best[start]=0
  while (active.size) {
    const current=[...active].reduce((a,b)=>best[a]<best[b]?a:b)
    if (current===end) break
    active.delete(current)
    for (const leg of links[current]) {
      const distance=best[current]+cost(leg,strategy)
      if(distance>=best[leg.to]) continue
      best[leg.to]=distance
      last[leg.to]={from:current,...leg}
      active.add(leg.to)
    }
  }
  if (!Number.isFinite(best[end])) return null
  const steps=[]
  for (let at=end; at!==start; at=last[at].from) steps.unshift(last[at])
  const path=[start,...steps.map(s=>s.to)]
  return { path, points:path.map(n=>nodes[n]), distance:steps.reduce((n,l)=>n+l.length,0),
    duration:Math.ceil(steps.reduce((n,l)=>n+l.time,0)), steps }
}

// The upstream location contract uses a pair of degree values. This deterministic
// transform is only a game map projection, never a device location.
export const project = n => [(120.12+nodes[n][0]/96000).toFixed(7),(30.27-nodes[n][1]/111000).toFixed(7)].map(Number).join(',')
const unproject = new Map(nodes.map((_,n)=>[project(n),n]))
export const gameLocation = node => ({
  name: places.find(p=>p.node===node)?.name || roads[links[node][0].road].name,
  city:'青湾镇', district:'', address:'', coordinates:project(node), source:'game'
})

export function useTown(world, position) {
  const { services }=world
  world.placeNames=places.map(p=>p.name)
  world.setSites('充电站',chargingStations.map(({id,name,node})=>({
    id,name,address:roads[links[node][0].road].name,location:project(node)
  })))
  const resolve = q => byName.get(placeName(q))
  services.resolvePlace = world.resolvePlace = q => {
    const n=resolve(q)
    return n==null ? null : project(n)
  }
  services.vehicleLocation = () => gameLocation(position().node)
  services.drivingRoute=(origin,destination,strategy)=>{
    const path=pathBetween(unproject.get(origin),unproject.get(destination),strategy)
    if (!path) return null
    return {origin,destination,strategy,...path,polyline:path.path.map(project).join(';'),trafficSegments:[]}
  }
  const quote=world.quote, offers=world.offers
  world.quote=(id,minutes) => {
    const shop=quote(id,minutes)
    if (!shop) return null
    const {node,next,strategy,approach}=position()
    const {anchor=node,distance=0}=approach?.()??{}
    const via=resolve(shop.name)
    const first=pathBetween(anchor,via,strategy)
    if (!first) return null
    const extra=first.duration+pathBetween(via,next,strategy).duration-pathBetween(anchor,next,strategy).duration
    const seconds=Math.max(0, extra)+shop.seconds
    const arrival=minutes+Math.ceil((first.duration + shop.seconds/2)/60)
    return {...shop,seconds,distance:Math.round(distance+first.distance),open:shop.closes===24 || (arrival>=480 && arrival<shop.closes*60)}
  }
  world.offers=(query,minutes)=>offers(placeName(query),minutes).map(s=>world.quote(s.id,minutes)).filter(Boolean)
  services.searchPlaces=world.searchPlaces=query=>{
    query=placeName(query)
    if(!query)return []
    const exact = places.filter(p=>p.name.includes(query)||p.kind===query)
    const data=world.offers(query,position().minutes).map(s=>({...s,location:project(resolve(s.name))}))
    if(!exact.length&&!data.length&&byName.has(query))exact.push(...places.filter(p=>p.node===resolve(query)))
    for(const p of exact) if(!data.some(s=>s.name===p.name)) data.push({
      id:p.id,name:p.name,kind:p.kind,location:project(p.node),distance:pathBetween(position().node,p.node).distance
    })
    return data.sort((a,b)=>a.distance-b.distance)
  }
  services.searchNearbyPlaces=({keywords,radius})=>world.searchPlaces(keywords).filter(p=>p.distance<=radius)
  const weather=services.weather
  // Every landmark on the game map belongs to one forecast area. An
  // unknown city still goes to the configured provider, never a guessed POI.
  services.weather=city=>{
    const query=typeof city==='string'?city.trim():''
    const local=query==='青湾镇'||query==='青湾'||world.placeNames.includes(placeName(query))
    if(!local)return weather(city)
    return {...townForecast}
  }
  return world
}
