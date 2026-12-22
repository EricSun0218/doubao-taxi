import {$,html,button} from './icons.mjs'
import {scene} from './scene.mjs'
import {passengerTicket} from './boarding.mjs'
import {Sound} from './sound.mjs'
import {menuBar,route as showRoute,ticket as showTicket,resetTicket,jobs,words,soundbar} from './hud.mjs'
import {drawer} from './panel.mjs'

const state={
  active:false,phase:'sleep',connecting:'',muted:false,started:false,
  fare:null,passengers:[],lane:[],pose:null,trace:[],jobs:new Map(),profile:{},
  version:null,driver:'',answer:'',report:null,events:[],turnText:new Map(),
  calm:matchMedia('(prefers-reduced-motion: reduce)').matches,highQuality:false
}
const d=state
const ticket=data=>showTicket(passengerTicket(data))
const route=data=>showRoute(data.active&&$('game').classList.contains('boarding')?{...data,active:false}:data)
let socket,token=sessionStorage.getItem('trip'),reloads=0,retry,trying=0,opened=false,quitting=false
let toastTimer,speechTimer,countdown,initializing=true,lastLevel=0,fetchTrace,fade
const live=()=>socket?.connected===true
function send(x){
  if(live())socket.postMessage({type:'send',payload:x})
}
function toast(message,duration=3200){
  const el=$('toast')
  clearTimeout(toastTimer)
  el.textContent=message
  el.hidden=false
  toastTimer=setTimeout(()=>el.hidden=true,duration)
}
function blocked(message){
  $('loading').hidden=false
  $('loading').style.opacity=1
  $('loadText').textContent=message
  $('loadBar').hidden=true
  $('loading').querySelector('button').hidden=false
}
function micFailure(){
  mute()
  toast('麦克风已断开，请重新开启。')
}
const sound=new Sound({
  linkPorts:(input,output)=>{if(live())socket.postMessage({type:'media',input,output},input?[input,output]:[])},
  onArm:value=>{if(live())socket.postMessage({type:'arm',value})},
  onSpeak:(on,waiting=false)=>{
    if(on)phase('speak')
    else if(d.phase==='speak'||d.phase==='wait')phase(waiting?'wait':'ready')
    if(!on&&!waiting)hideWords()
  },
  onLevel:level=>{
    lastLevel=Math.max(level,lastLevel*.6)
    $('game').style.setProperty('--mic',Math.min(1,lastLevel*7).toFixed(2))
  },onLost:micFailure,notify:toast
})
const panel=drawer({d,send,sound,toast,closeMic:mute})

function bootstrap(){
  if(!d.view||!d.fare||!d.pose)return
  if(initializing){
    initializing=false
    d.view.pose(d.pose)
    d.view.snap()
    $('loadBar').value=12
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
      $('loading').style.opacity=0
      setTimeout(()=>{if(!initializing&&$('loading').style.opacity==='0')$('loading').hidden=true},295)
    }))
  }
  ticket(d)
  route(d)
  jobs(d)
  words(d)
  soundbar(d)
}
function phase(type){
  d.phase=(d.muted&&!['retry','sleep','speak'].includes(type))?'muted':type
  soundbar(d)
}
function clearWords(){
  clearTimeout(speechTimer)
  d.driver=d.answer=''
  words(d)
}
function hideWords(){
  clearTimeout(speechTimer)
  speechTimer=setTimeout(()=>{if(d.phase==='ready'||d.phase==='muted')clearWords()},6500)
}
function stop(){
  send({type:'interrupt'})
  sound.clear()
  clearWords()
  phase('ready')
}
function mute(){
  ++trying
  d.connecting=''
  d.muted=true
  sound.mute()
  send({type:'mute',value:true})
  phase(d.active?'muted':'sleep')
}
const micTips={NotAllowedError:'麦克风权限被拒绝。请在地址栏的网站设置里允许麦克风，再点一次出发。',
  NotFoundError:'未找到麦克风，请连接输入设备后重试。',NotReadableError:'麦克风正被其他应用占用或无法读取，请检查输入设备。',
  mic_unsupported:'请使用最新版 Chrome 或 Edge 打开本机地址。',audio_blocked:'浏览器暂停了声音，点击麦克风重试。'}
async function start(){
  if(d.connecting||!d.fare||!live())return
  const ticket=++trying
  d.connecting='请允许麦克风'
  d.retryFailed=false
  soundbar(d)
  try{
    const listening=await sound.listen()
    if(ticket!==trying||!listening)return
    if(document.hidden||!live()){mute();return}
    d.connecting='正在连接'
    d.muted=false
    soundbar(d)
    send({type:'start'})
  }catch(e){
    if(ticket!==trying)return
    mute()
    toast(micTips[e.name]||micTips[e.message]||'无法打开麦克风，请检查输入设备后重试。',5600)
  }
}
const faults={announcement_timeout:'播报没有响应，结果已显示在屏幕上。',announcement_failed:'这次播报没有发出。',microphone_stalled:'没有收到麦克风音频，已断开语音。请重新开麦。',no_transcript:'检测到声音，未收到转写。可点击重连。',codex_signin:'请先用 ChatGPT 登录 Codex。',codex_limit:'当前语音额度不足。',codex_timeout:'语音连接超时，请重试。',codex_network:'语音网络不可用。',codex_feature_unavailable:'当前账号未开放实时语音。',codex_busy:'已有语音通话，请先结束。',codex_cli_missing:'未找到本机 Codex。',codex_disconnected:'通话已结束。',codex_idle:'麦克风已关闭，点话筒可继续。',speech_unavailable:'语音暂不可用。',speech_missing_key:'未配置豆包语音密钥，可在设置中切回 Codex。',invalid_voice_provider:'请重新选择语音服务。',speech_network:'语音网络中断，正在尝试恢复。',speech_stalled:'本轮语音停滞，重连后请再说一次。',speech_timeout:'语音服务响应超时。',speech_provider_45000292:'当前语音服务繁忙，请稍后重试。',speech_connect_failed:'语音连接失败，请再次点击话筒。',status_sync_failed:'语音上下文没有及时更新。',invalid_review:'只能标记真实存在的对话。',no_previous_release:'没有更早的版本。',unknown_skill:'这项技能已不存在。',reconnect_stopped:'自动重连未成功，请点击话筒重试。'}
function error(code){
  if(code==='no_transcript'){d.inputIssue=true;soundbar(d)}
  if(d.connecting||code==='reconnect_stopped'){
    clearInterval(countdown)
    mute()
    d.retryFailed=true
  }
  toast(faults[code]||'这次操作没有完成，请重试。',4200)
}
function voice(f){
  switch(f.type){
    case 'profile': d.provider=f.provider;d.voice=f.voice;d.persona=f.persona;panel.refresh('settings');break
    case 'ready':
      d.inputIssue=false
      clearInterval(countdown)
      d.connected=true;d.muted=f.muted;d.provider=f.provider;d.voice=f.voice;d.persona=f.persona
      if(d.active){
        d.connecting=''
        sound.arm(!d.muted)
        phase('ready')
      }
      break
    case 'disconnected':
      d.connected=false;sound.arm(false);sound.clear();clearWords()
      if(f.manual){
        d.connecting='';d.muted=true;sound.mute()
        phase(d.active?'muted':'sleep')
      }else{d.connecting='正在重连';phase('retry')}
      break
    case 'retry':{
      clearInterval(countdown)
      sound.arm(false)
      const until=Date.now()+f.delay
      const display=()=>{
        const left=Math.ceil((until-Date.now())/1000)
        d.connecting=left>1?'服务忙 · '+left+' 秒':'正在连接'
        phase('retry')
        if(left<=0)clearInterval(countdown)
      }
      display()
      if(f.delay>1000)countdown=setInterval(display,1000)
      break
    }
    case 'fault':if(f.code!=='speech_network')error(f.code);break
    case 'sleep':mute();clearWords();break
    case 'executor.waiting':
      if(!d.muted){
        d.inputIssue=true
        phase('ready')
        toast('执行端尚未返回。可以继续说话或点重连。',4200)
      }
      break
    case 'repair_input':void sound.repairInput();break
    case 'muted':d.muted=f.muted;if(d.active&&!sound.sinks.size)phase('ready');break
    case 'input.discarded':
      clearWords()
      if(d.phase==='listen')phase('ready')
      break
    case 'listening':
      if(d.muted||!sound.stream)break
      d.inputIssue=false
      clearWords();phase('listen')
      break
    case 'partial':
      if(!d.muted&&d.phase==='listen'){d.driver=f.text||'';words(d)}
      break
    case 'transcript':
      d.driver=f.text
      d.turnText.set(f.turn,{input:f.text})
      phase('wait');words(d)
      break
    case 'instrument':
      d.inputIssue=false
      if(!d.muted&&d.phase==='wait'&&d.turnText.has(f.turn)){d.answer=f.text;words(d)}
      break
    case 'caption':
      if(!d.muted&&d.turnText.has(f.turn)){d.answer=f.text;words(d)}
      break
    case 'reply':
      d.answer=f.text
      if(d.turnText.has(f.turn))d.turnText.get(f.turn).response=f.text
      words(d)
      break
    case 'announcement':d.answer=f.text;words(d);break
    case 'done':
      if(f.playingOut)break
      d.inputIssue=false
      if(f.text){
        d.answer=f.text
        if(!f.announcement&&d.turnText.has(f.turn))d.turnText.get(f.turn).response=f.text
        words(d)
      }
      if(!sound.sinks.size){phase('ready');hideWords()}
      break
    case 'clear':
      sound.clear()
      clearWords()
      if(d.phase==='wait'||d.phase==='speak')phase('ready')
      break
  }
}
function renderFrame(ev){
  switch(ev.type){
    case 'session':{
      token=ev.resume
      sessionStorage.setItem('trip',token)
      d.id=ev.id;d.version=ev.version;d.model=ev.model;d.resumed=ev.resumed
      d.fare=ev.fare;d.active=ev.active;d.passengers=ev.passengers;d.awaitingConsent=ev.awaitingConsent
      d.trace=ev.trace;d.metrics=ev.metrics;d.state=ev.state;d.jobs=new Map(ev.jobs.map(j=>[j.id,j]))
      void sound.update(d.state.music)
      d.provider=ev.provider;d.voice=ev.voice;d.persona=ev.persona;d.connected=ev.connected;d.muted=ev.muted
      d.connecting=''
      d.pinned=ev.jobs.findLast(j=>j.items?.length&&j.status==='completed')
      d.placeSearch=ev.placeSearch
      d.showPlaces=!!ev.placeSearch
      reloads=0
      phase(ev.active?'muted':'sleep')
      if(ev.resumed&&ev.active)toast('行程已恢复，麦克风保持关闭。')
      panel.refresh()
      break
    }
    case 'started':{
      clearInterval(countdown)
      if(!sound.stream){
        d.active=true;d.connected=true;d.muted=true;d.connecting=''
        send({type:'mute',value:true})
        phase('muted')
        bootstrap()
        break
      }
      if(!d.active)sound.tone('start')
      d.active=true;d.muted=false;d.connecting='';d.connected=true
      d.view?.snap()
      sound.arm(true)
      phase('ready')
      bootstrap()
      break
    }
    case 'voice':voice(ev.frame);break
    case 'activity':{
      const progress=ev.activity
      if(progress.status==='place_searching'||progress.places){
        d.placeSearch=progress
        d.showPlaces=true
      }else if(['navigation_started','navigation_stopped','route_ready'].includes(progress.status)){
        d.placeSearch=null
        d.showPlaces=false
      }else if(progress.kind==='flashbuy')d.showPlaces=false
      else break
      jobs(d);panel.refresh('detailsJob')
      break
    }
    case 'fare':{
      const old=d.fare
      d.fare=ev.fare
      if(d.fare.index!==old.index){
        sound.tone('success')
        if(d.fare.index===d.fare.total)d.pinned=null
      }
      ticket(d);jobs(d)
      break
    }
    case 'route':
      d.lane=ev.lane;d.pose=ev.pose;d.preview=ev.preview
      if(!initializing)d.view?.pose(d.pose)
      bootstrap();panel.refresh('map')
      break
    case 'drive':
      d.pose=ev.pose
      d.view?.pose(d.pose)
      route(d);panel.move();break
    case 'state':{
      const before=d.state
      d.state=ev.state
      const v=d.state.vehicle
      if(before.vehicle.hornCount!==v.hornCount)sound.tone('horn')
      if(before.vehicle.boomboxSound!==v.boomboxSound&&v.boomboxSound)sound.tone('locate')
      void sound.update(d.state.music)
      jobs(d);route(d);panel.refresh('controls','map','detailsJob');break
    }
    case 'tap.result':toast(ev.ok?'已更新座舱设置':ev.content);break
    case 'metrics':d.metrics=ev.values;break
    case 'trace':{
      if(ev.event.type.startsWith('permission.')){
        d.awaitingConsent=ev.event.type==='permission.pending'
        jobs(d);panel.refresh('detailsJob')
      }
      d.trace.push(ev.event)
      if(d.trace.length>850)d.trace.splice(0,100)
      if(panel.isLive()&&!fetchTrace)fetchTrace=setTimeout(()=>{fetchTrace=null;if(panel.isLive())send({type:'trace'})},175)
      break
    }
    case 'bench':case 'bench.error':case 'bench.registered':case 'bench.progress':panel.experiment(ev);break
    case 'study':d.study=ev.data;panel.refresh('desk');break
    case 'report':d.report=ev;panel.refresh('lab','release','scores','history','settings');break
    case 'details':d.profile=ev;panel.refresh('settings','controls');break
    case 'skill':d.skill=ev;panel.show('skill');break
    case 'job':
      d.jobs.set(ev.job.id,ev.job)
      if(d.pinned?.id===ev.job.id&&(d.pinned.rev!==ev.job.rev||ev.job.status==='cancelled'))d.pinned=null
      jobs(d);panel.refresh('detailsJob')
      break
    case 'preview':d.preview=ev;jobs(d);panel.refresh('map');break
    case 'evidence':
      if(ev.notice.items?.length){d.pinned=ev.notice;d.showPlaces=false}
      jobs(d)
      if(ev.notice.kind==='skill'||!ev.notice.items?.length)toast(ev.notice.content,5800)
      panel.refresh('detailsJob')
      break
    case 'inspection':panel.inspect(ev);break
    case 'expired':
      token=null;sessionStorage.removeItem('trip');d.turnText.clear()
      d.view?.reset()
      resetTicket()
      toast('上次会话已结束，行程已重新开始。')
      break
    case 'error':error(ev.code);break
  }
}
function connect(){
  clearTimeout(retry)
  const ws=socket=new Worker('/ride-worker.js')
  const close=()=>{
    if(ws.closed)return
    ws.closed=true
    ws.connected=false
    ws.terminate()
    ws.dispatchEvent(new Event('close'))
    if(socket!==ws||quitting)return
    ++trying
    clearInterval(countdown)
    d.connected=false
    d.muted=true
    sound.park()
    phase('retry')
    if(++reloads>8)return blocked('未能连接本机座舱，请重新启动青湾出租车。')
    retry=setTimeout(connect,Math.min(2800,250*2**reloads))
  }
  ws.onerror=close
  ws.onmessage=({data})=>{
    if(data.type==='closed')return close()
    if(ws!==socket||ws.closed)return
    if(data.type==='opened'){
      ws.connected=true
      send({type:'hello',resume:token,voice:d.voice,persona:d.persona})
    }else if(data.type==='level'){
      if(sound.armed)sound.onLevel(data.rms)
    }else if(data.type==='playout')sound.playout(data)
    else if(data.type==='frame')renderFrame(data.frame)
  }
}
function click(e){
  const el=e.target.closest('[data-action]')
  if(!el||el.disabled)return
  const act=el.dataset.action
  switch(act){
    case 'reload':location.reload();break
    case 'start':void start();break
    case 'mute':mute();break
    case 'repairVoice':if(d.connected&&sound.armed)send({type:'repairVoice'});break
    case 'cancelStart':mute();break
    case 'interrupt':stop();break
    case 'hideNotice':html($('notices'),'');d.pinned=null;d.showPlaces=false;break
    case 'center':d.view?.snap();$('reset').hidden=true;break
    default:panel.action(act,el)
  }
}
menuBar()
$('game').addEventListener('boarded',()=>{ticket(d);route(d)})
$('game').addEventListener('departed',()=>ticket(d))
for(const event of ['pointerdown','click','keydown'])
  document.addEventListener(event,()=>sound.resumeMusic(),{capture:true,passive:true})
document.addEventListener('click',click)
$('world').addEventListener('pointerup',()=>{$('reset').hidden=!$('world').classList.contains('looking')})
window.addEventListener('keydown',e=>{
  if(e.key==='Escape'){
    if(!$('drawer').hidden)panel.hide()
    else if(d.phase==='speak'||d.phase==='wait')stop()
    else{d.view?.snap();$('reset').hidden=true}
  }
})
document.addEventListener('visibilitychange',()=>{
  if(document.hidden&&sound.stream){mute();toast('离开页面，麦克风已关闭')}
})
window.addEventListener('pagehide',()=>{
  quitting=true
  sound.park()
  socket?.terminate()
})
window.addEventListener('pageshow',ev=>{if(ev.persisted)location.reload()})
new ResizeObserver(()=>{document.documentElement.style.setProperty('--ticket-bottom',$('passenger').getBoundingClientRect().bottom+'px')}).observe($('passenger'))
connect()
scene({canvas:$('world'),data:d,ready:n=>{$('loadBar').value=n},choose:k=>panel.show(k),fail:blocked}).then(view=>{
  d.view=view;bootstrap()
}).catch(err=>{console.error(err.name);blocked('三维座舱未能加载，请检查浏览器的图形加速设置。')})
