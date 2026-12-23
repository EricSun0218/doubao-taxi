import {$,e,icon,html,button,dist} from './icons.mjs'
import {maneuver} from './motion.mjs'

const phaseText={connecting:'语音连接中',ready:'在听',listen:'正在聆听',wait:'正在处理',speak:'正在回答',muted:'麦克风已关',retry:'正在重连',sleep:'语音未开启'}
const menu=(act,label,symbol,cls='')=>button(act,label,symbol,'menu '+cls,'aria-label="'+(label||'设置')+'"')
export function menuBar(){
  html($('actions'),menu('controls','座舱','cabin')+
    button('mailbox','','','menu round','id="mailButton"')+menu('experiments','实验室','lab')+menu('settings','','gear','round'))
  mailBadge()
  html($('close'),icon('close',24))
}
export function mailBadge(box){
  const el=$('mailButton')
  const failed=box?.errors?.receive,read=box?.inbox&&!box.unread
  const badge=failed?'!':box?.unread?'1':''
  const status=failed?'收信失败，可重试':box?.unread?'1 封未读':read?'已读':'暂无来信'
  el.title='模拟邮箱，'+status
  el.setAttribute('aria-label',el.title)
  html(el,icon(read?'mailOpen':'mail')+'<b id="mailCount" aria-hidden="true"'+(badge?'':' hidden')+'>'+badge+'</b>')
}
export function route(data){
  const {pose:p,state:s,active}=data
  if(!p||!s)return
  const nav=s.navigation
  const guided=nav.status==='navigating'
  const m=guided?maneuver(data.lane,p):{dir:'forward'}
  const key=!active||p.parked?'pin':({end:'forward',left:'leftTurn',right:'rightTurn',forward:'forward'})[m.dir]
  const status=!active?'待出发':s.vehicle?.charging?'正在充电':p.parked?'已停车':'自动驾驶'
  const cue=s.vehicle?.chargingStation?e(s.vehicle.chargingStation):active&&!p.parked&&['left','right'].includes(m.dir)&&m.distance<100?
    ((m.distance>4?m.distance+' m ':'即将')+(m.dir==='left'?'左转':'右转')):e(p.street)
  const dest=guided?(nav.waypoints[0]||nav.destination):null
  html($('route'),'<span class="turn">'+icon(key,25)+'</span><span class="route-main"><b>'+e(dest||'自由行驶')+'</b>'+
    '<small>'+status+(active&&cue?' · '+cue:'')+'</small></span>'+icon('down',15))
}

export function soundbar(d){
  const muted=d.phase==='muted',retry=d.phase==='retry'
  const busy=d.connecting
  const el=$('soundbar')
  if((!d.active&&!d.connected)||busy){
    const action=busy?'cancelStart':'start'
    html(el,button(action,busy?(retry?'重连中 · 取消':'连接中 · 取消'):'开启语音出发',busy?'close':'mic','start primary'))
  }else{
    const status=d.listening&&d.phase==='ready'?'在听，等你说完':phaseText[d.phase]
    const action=muted||d.retryFailed?'start':'mute'
    const reopening=action==='start'
    const repair=d.inputIssue&&d.phase==='ready'
    // Playback and listening can alternate during one gesture. Keep the same
    // microphone element and focus until the actual action changes.
    const controls='<div class="live" role="group">'+
      button(action,'',muted||retry?'mute':'mic','mic',reopening?'aria-label="打开麦克风"':'aria-label="关闭麦克风"')+
      '<span id="wave" aria-hidden="true">'+('<i></i>'.repeat(5))+'</span>'+
      button('chat','','chat','chat-entry','aria-label="聊天记录" title="聊天记录"')+
      (repair?button('repairVoice','重连','refresh','interrupt'):button('interrupt','打断','stop','interrupt'))+'</div>'
    html(el,controls)
    const live=el.firstElementChild
    live.className='live '+d.phase
    live.setAttribute('aria-label',status)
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
    state=news?'模拟资讯':d.state.navigation.waypoints.length?'查看路线':'待选择'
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
        (order.deliveryPlace?'<li>送达地点 · '+e(order.deliveryPlace)+'</li>':'')+
        '<li>含配送费共 ¥'+e(order.preview.total)+' · 不扣款</li>'
  }
  html(el,title?'<div class="notice"><header><b>'+title+'</b><small>'+state+'</small>'+button('hideNotice','','close','bare','aria-label="收起结果"')+
    '</header><ul>'+rows+'</ul>'+button('detailsJob','查看详情','right','quiet')+'</div>':'')
}
