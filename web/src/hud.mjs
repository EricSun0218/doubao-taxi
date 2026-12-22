import {$,e,icon,html,button,dist} from './icons.mjs'
import {maneuver} from './motion.mjs'

const textChecks=(checks,done)=>checks.map(t=>'<li class="'+(t.ok||done?'ok':'')+'"><b>'+(t.ok||done?icon('check',13):'')+'</b>'+e(t.label)+'</li>').join('')
const phaseText={ready:'在听',listen:'正在聆听',wait:'正在处理',speak:'正在回答',muted:'麦克风已关',retry:'正在重连',sleep:'语音未开启'}
const menu=(act,label,symbol,cls='')=>button(act,label,symbol,'menu '+cls,'aria-label="'+(label||'设置')+'"')
export function menuBar(){
  html($('actions'),menu('controls','座舱','cabin')+
    button('mailbox','<b id="mailCount" hidden>1</b>','mail','menu round','aria-label="游戏邮箱" title="游戏邮箱"')+menu('experiments','实验室','lab')+menu('settings','','gear','round'))
  html($('close'),icon('close',24))
}
export function mailBadge(box){
  const count=$('mailCount')
  count.hidden=!box?.unread
  count.parentElement.setAttribute('aria-label',box?.unread?'游戏邮箱，1 封未读':'游戏邮箱')
}
function portrait(data,fare){
  return '<span class="portrait">'+(data.view?'<img src="'+data.view.avatars[fare.model]+'" alt="">':'')+'</span>'
}
// One live region, one visible card. Progress updates replace the checks
// in place. The next request is mounted only after the previous one leaves.
let shown,transition
const queue=[]
function displayCard(state,complete=false){
  const {f,portrait:face,active,key}=state
  const el=$('passenger')
  const request=active&&!f.done
  const count=f.index+1
  const title=!active?f.title:f.done?'需求已完成':'乘客需求'
  const steps=request?'<div class="steps"><span>'+count+'<small> / '+f.total+'</small></span><div>'+
    Array.from({length:f.total},(_,i)=>'<i class="'+(i<f.index?'passed':i===f.index?'now':'')+'"></i>').join('')+'</div></div>':''
  const top='<div class="ticket-top">'+face+'<div class="who"><small>'+e(title)+'</small><strong>'+e(f.name)+'</strong></div>'+
    steps+'</div>'
  const body=request?'<p>'+e(f.request)+'</p><ul>'+textChecks(f.checks,complete)+'</ul>':''
  el.classList.toggle('compact',!request)
  el.dataset.card=request?String(count):''
  html(el,top+body)
  el.hidden=false
  shown=state
}
function stepCard(){
  if(transition||!queue.length)return
  const el=$('passenger')
  if(shown){
    displayCard(shown,true)
    transition=el.animate([{opacity:1},{opacity:0,transform:shown.calm?'none':'translateY(-14px)'}],
      {delay:shown.active?330:0,duration:shown.calm?90:175,easing:'ease-in',fill:'forwards'})
    transition.onfinish=()=>{
      transition.cancel()
      transition=null
      el.hidden=true
      shown=null
      stepCard()
    }
    return
  }
  const next=queue.shift()
  displayCard(next)
  transition=el.animate([{opacity:0,transform:next.calm?'none':'translateY(22px) scale(.982)'},{opacity:1,transform:'none'}],
    {duration:next.calm?110:385,easing:'cubic-bezier(.18,.86,.3,1)'})
  transition.onfinish=()=>{transition=null;stepCard()}
}
export function resetTicket(){
  transition?.cancel()
  transition=shown=null
  queue.length=0
  const el=$('passenger')
  el.hidden=true
  el.dataset.card=''
  html(el,'')
}
export function ticket(data){
  const f=data.fare
  if(!f||$('game').classList.contains('boarding'))return resetTicket()
  const active=data.active,key=[data.id,f.id,active,f.index].join('/')
  const state={key,f,active,calm:data.calm,portrait:portrait(data,f)}
  if(shown&&shown.f.id!==f.id)resetTicket()
  const waiting=queue.findIndex(c=>c.key===key)
  if(waiting>=0)queue[waiting]=state
  else if(shown?.key===key)displayCard(state)
  else queue.push(state)
  stepCard()
}
export function route(data){
  const {pose:p,state:s,active}=data
  if(!p||!s)return
  const nav=s.navigation
  const guided=nav.status==='navigating'
  const m=guided?maneuver(data.lane,p):{dir:'forward'}
  const key=!active||p.parked?'pin':({end:'forward',left:'leftTurn',right:'rightTurn',forward:'forward'})[m.dir]
  const status=!active?'待出发':p.parked?'已停车':'自动驾驶'
  const cue=active&&!p.parked&&['left','right'].includes(m.dir)&&m.distance<100?
    ((m.distance>4?m.distance+' m ':'即将')+(m.dir==='left'?'左转':'右转')):e(p.street)
  const dest=guided?(nav.waypoints[0]||nav.destination):null
  html($('route'),'<span class="turn">'+icon(key,25)+'</span><span class="route-main"><b>'+e(dest||'自由行驶')+'</b>'+
    '<small>'+status+(active&&cue?' · '+cue:'')+'</small></span>'+icon('down',15))
}

export function soundbar(d){
  const muted=d.phase==='muted',retry=d.phase==='retry'
  const busy=d.connecting&&!d.active
  const el=$('soundbar')
  if((!d.active&&!d.connected)||busy){
    const action=busy?'cancelStart':'start'
    html(el,'<div class="start-wrap">'+
      button(action,busy?e(d.connecting)+'<small>取消</small>':'开启语音出发',busy?'close':'mic','start primary')+'</div>')
  }else{
    const text=d.listening&&d.phase==='ready'?'在听，等你说完':retry&&d.connecting?d.connecting:phaseText[d.phase]
    const action=muted||d.retryFailed?'start':'mute'
    const repair=d.inputIssue&&d.phase==='ready'
    const wave=muted||retry?'':'<span id="wave">'+('<i></i>'.repeat(5))+'</span>'
    // Playback and listening can alternate during one gesture. Keep the same
    // microphone element and focus until the actual action changes.
    html(el,'<div class="live">'+
      button(action,'',muted||retry?'mute':'mic','mic','aria-label="'+(action==='mute'?'关闭麦克风':'打开麦克风')+'"')+
      '<div class="listen-label"><strong></strong></div>'+
      button('chat','','chat','chat-entry','aria-label="聊天记录" title="聊天记录"')+
      (repair?button('repairVoice','重连','refresh','interrupt'):button('interrupt','打断','stop','interrupt'))+'</div>')
    const live=el.firstElementChild
    live.className='live '+d.phase
    html(live.querySelector('strong'),e(text)+wave)
    live.lastElementChild.hidden=!repair&&d.phase!=='speak'&&d.phase!=='wait'
  }
}
export function jobs(d){
  const el=$('notices')
  if(!d.active){html(el,'');return}
  const item=d.pinned
  let title='',rows='',state=''
  const active=[...d.jobs.values()].filter(j=>['queued','running','submitted'].includes(j.status))
  const search=d.showPlaces&&d.placeSearch
  if(search){
    const places=search.places||[]
    title=places.length?'地点搜索':e(search.message)
    state=places.length?places.length+' 处':search.terminal?'':'查询中'
    rows=places.slice(0,3).map((p,i)=>'<li><b>'+(i+1)+'　'+e(p.name)+'</b><span>'+
      e([p.kind,Number.isFinite(p.distance)?dist(p.distance):''].filter(Boolean).join(' · '))+'</span></li>').join('')
    if(active.length)state+=(state?' · ':'')+'后台查询中'
  }else if(item?.items?.length){
    const news=item.kind==='新闻'
    title=news?'本地简报':'沿途'+e(item.kind)
    state=news?'游戏资讯':d.state.navigation.waypoints.length?'查看路线':'待选择'
    rows=item.items.slice(0,3).map((a,i)=>news?'<li><b>'+e(a.source)+' · '+e(a.at)+'</b><span>'+e(a.fact)+'</span></li>':
      '<li><b>'+(i+1)+'　'+e(a.name)+'</b><span>绕行 '+Math.floor(a.seconds/60)+'分'+a.seconds%60+'秒'+(a.parking?' · 有车位':'')+(a.open?' · 营业中':'')+'</span></li>').join('')
  }else if(active.length){
    title='正在查证'+e(active.at(-1).kind)
    state='查询中'
    rows=''
  }else if(d.preview){
    title='路线预览'
    state='未改变导航'
    rows='<li>'+e(d.preview.name)+'</li>'
  }
  const order=d.state.order
  if(order.status==='selecting'&&order.items.length&&!active.length&&!search){
    title='模拟点单'
    state='可选商品'
    rows=order.items.slice(0,3).map(t=>'<li><b>'+e(t.name)+'　¥'+e(t.price)+'</b></li>').join('')+
      '<li><span>请选择商品和数量</span></li>'
  }
  if(d.awaitingConsent&&order.preview&&order.status==='awaiting_confirm'){
    title='模拟购物单'
    state='待语音确认'
    rows=order.preview.items.map(t=>'<li><b>'+e(t.name)+' × '+e(t.quantity)+'</b></li>').join('')+
        '<li>含配送费共 ¥'+e(order.preview.total)+' · 不扣款</li>'
  }
  html(el,title?'<div class="notice"><header><b>'+title+'</b><small>'+state+'</small>'+button('hideNotice','','close','bare','aria-label="收起结果"')+
    '</header><ul>'+rows+'</ul>'+button('detailsJob','查看详情','right','quiet')+'</div>':'')
}
