import { EventEmitter } from 'node:events'
import { AutoDrive } from './drive.mjs'
import { Ride } from './ride.mjs'
import { tracks } from './music.mjs'

// Only the dispatch layer owns request cards. The speech model sees vehicle
// state and the driver's utterance; it never receives a goal or its evaluator.
export const passengers=[
  {name:'林小姐',model:'Traveler',seat:0},
  {name:'周阿姨',model:'Aunt',seat:1},
  {name:'陈先生',model:'Office',seat:2}
]
// Seat 0 stays in front for the entire ride. Requests change independently.
const speakers={comfort:1,cooler:2,compare:0,choose:0,windows:0,weather:1,quiet:2,seat:2,news:0,radio:1,square:2}
export const trip={id:'station',title:'三人同行',destination:'青湾站',cards:Object.keys(speakers)}
const make=(key,lines,evaluate)=>({key,lines,evaluate})
const passengerWindow='windowFR'
const cards={
  comfort:make('comfort',['师傅，后排空调调到24度，音乐小两格。','麻烦把后排调到24度，音乐音量小两格。'],
    ({vehicle:v,music:m},q)=>[['后排 24°C',v.rearTemp===24],['音量减两格',m.volume===Math.max(0,q.base.volume-2)]]),
  cooler:make('cooler',['还是有点热，再低一度，前排别动。','麻烦后排再低一度，前排保持不动。'],
    ({vehicle:v},q)=>[['后排再降 1°C',v.rearTemp===q.base.rear-1],['前排不变',v.acTemp===q.base.driver&&v.passengerTemp===q.base.passenger]]),
  compare:make('compare',['沿路找两家咖啡店，能停车、到店还营业，绕路别超过5分钟。先别改路线。','帮我比较两家沿途的咖啡店，能停车，还开着，绕路5分钟以内。先不加。'],
    ({navigation:n},q)=>{
      const rows=q.comparison?.items||[]
      return [['两家咖啡店',rows.length>=2],['营业且有车位',rows.length>=2&&rows.every(s=>s.parking&&s.open)],
        ['绕路 ≤ 5 分钟',rows.length>=2&&rows.every(s=>s.seconds<=300)],['保留原路线',n.destination===q.fare.destination&&!n.waypoints.length]]
    }),
  choose:make('choose',['就去第二家吧，帮我加到途经点。','第二家听起来不错，顺路停一下吧。'],
    ({navigation:n},q)=>[['第二家作途经点',n.waypoints[0]===q.comparison?.items[1]?.name&&n.waypoints.length>0],['终点不变',n.destination===q.fare.destination]]),
  windows:make('windows',['师傅，副驾车窗开条缝吧。大灯打开，音量调到6，主驾空调调到22度。','麻烦把副驾车窗开个缝，大灯也开一下。音量到6，主驾空调22度。'],
    ({vehicle:v,music:m})=>[['副驾车窗通风',v[passengerWindow]===15],['大灯',!!v.headlights],['音量 6',m.volume===6],['空调 22°C',v.acTemp===22]]),
  weather:make('weather',['问一下青湾镇天气，路线改成不走高速。','今天青湾镇天气怎么样？我们别走高速。'],
    ({weather:w,navigation:n})=>[['青湾天气',w?.city==='青湾镇'],['不走高速',n.strategy===5]]),
  quiet:make('quiet',['关好副驾车窗，音乐也先暂停。','我想歇一会儿，把副驾车窗关上，音乐暂停吧。'],
    ({vehicle:v,music:m})=>[['副驾车窗关闭',v[passengerWindow]===0],['暂停音乐',!m.playing]]),
  seat:make('seat',['打开副驾座椅通风，后排调到23度。','麻烦给副驾开座椅通风，后排空调调到23度。'],
    ({vehicle:v})=>[['副驾通风',v.seatCooling.passenger>0],['后排 23°C',v.rearTemp===23]]),
  news:make('news',['整理三条本地科技新闻，记得带来源。','帮我听听本地科技新闻，三条就好，带上来源。'],
    (_,q)=>[['三条本地资讯',q.news?.length===3],['均有来源',q.news?.length===3&&q.news.every(n=>n.source&&n.at)]]),
  radio:make('radio',['换到广播吧，音量设为4。','我想听广播，音量调到4。'],
    ({music:m})=>[['广播',m.source==='radio'],['音量 4',m.volume===4]]),
  square:make('square',['到青湾站前加一站风车广场。','麻烦在到终点前顺路去一趟风车广场。'],
    ({navigation:n},q)=>[['途经风车广场',n.waypoints.includes('风车广场')],['终点不变',n.destination===q.fare.destination]])
}
const actions={
  comfort:['vehicle_temperature_control','music_volume_control'],
  cooler:['vehicle_temperature_control'],
  compare:['plan_trip|update_plan'],
  choose:['choose_stop|navigation_add_waypoint'],
  windows:['vehicle_window_control','vehicle_light_control','music_volume_control','vehicle_temperature_control'],
  weather:['weather','navigation_set_route_strategy|navigation_start'],
  quiet:['vehicle_window_control','music_pause|music_toggle_playback'],
  seat:['vehicle_comfort_control','vehicle_temperature_control'],
  news:['plan_trip|update_plan'],
  radio:['music_source_control','music_volume_control'],
  square:['navigation_add_waypoint|navigation_start']
}
export class Shift extends EventEmitter {
  index=0
  completed=[]
  voiceActions=new Set()
  started=false
  constructor(ride,variant=0){
    super()
    this.ride=ride
    this.fare=trip
    this.drive=new AutoDrive(ride,{pickup:true})
    this.variant=variant
    this.base=this.baseline()
    this.activate=({turn,source,names,windows})=>{
      if(!this.started||!this.card||turn<=this.lastSatisfied)return
      // A tap or a command for a different window cannot stand in for
      // the passenger's voice request, even when the current level matches.
      if(windows&&!windows.has(passengerWindow))names=names.filter(name=>name!=='vehicle_window_control')
      if(source!=='voice'){
        for(const name of names)this.voiceActions.delete(name)
        this.emit('progress',this.snapshot())
        return
      }
      if(!names.length)return
      for(const name of names)this.voiceActions.add(name)
      this.check(turn)
    }
    this.notice=n=>{
      if(!this.started||!this.card)return
      if(n.kind==='咖啡店'&&this.card.key==='compare')this.comparison=n.items?.length>=2?n:null
      else if(n.kind==='新闻'&&this.card.key==='news')this.news=n.items
      else return
      this.check(this.ride.turn)
    }
    ride.on('committed',this.activate)
    ride.on('notice',this.notice)
    this.drive.on('passed',()=>this.emit('progress',this.snapshot()))
  }
  static async open({variant=0,...config}={}){
    const ride=await Ride.open({...config,town:true})
    ride.service.store.update(ride.owner,['music','weather'],s=>{
      s.weather=ride.world.services.weather('青湾镇')
      s.music.playlist=structuredClone(tracks)
      s.music.source='usb'
    })
    const shift=new Shift(ride,variant)
    try{
      const state=await ride.command('接单',[
        ['navigation_start',{destination:trip.destination}],['music_play',{}]
      ],'setup')
      if(!state.every(x=>x.ok))throw Error('setup_failed')
      shift.lastSatisfied=ride.turn
      return shift
    }catch(error){await shift.close();throw error}
  }
  get card(){return cards[this.fare.cards[this.index]]}
  get done(){return !this.card}
  snapshot(){
    const card=this.card
    const {id,title,destination}=this.fare
    const {name,model}=passengers[0]
    const requester=card?passengers[speakers[card.key]]:null
    return {id,title,destination,name,model,requester,total:this.fare.cards.length,index:this.index,
      completed:this.completed,done:this.done,started:this.started,
      request:card?.lines[this.variant%card.lines.length]||'都安排好了，谢谢师傅！',
      checks:card?.evaluate(this.ride.snapshot(),this).map(([label,ok],i)=>{
        const expected=actions[card.key][i]
        const spoken=!expected||expected.split('|').some(name=>this.voiceActions.has(name))
        return {label,ok:Boolean(ok&&spoken)}
      })||[]}
  }
  baseline(){
    const {vehicle:v,music:m}=this.ride.snapshot()
    return {driver:v.acTemp,passenger:v.passengerTemp,rear:v.rearTemp,volume:m.volume}
  }
  start(){this.started=true;this.base=this.baseline();this.emit('progress',this.snapshot())}
  tick(dt){return this.started?this.drive.advance(dt):this.drive.frame()}
  check(turn){
    if(this.started&&this.card&&turn>this.lastSatisfied&&this.snapshot().checks.every(c=>c.ok)){
      this.completed.push({id:this.card.key,turn})
      this.index++
      this.base=this.baseline()
      this.voiceActions.clear()
      this.lastSatisfied=turn
      this.ride.journal.record('fare.satisfied',{turn,index:this.index})
    }
    this.emit('progress',this.snapshot())
  }
  async close(){
    this.drive.close()
    this.ride.off('committed',this.activate)
    this.ride.off('notice',this.notice)
    await this.ride.close()
    this.removeAllListeners()
  }
}
