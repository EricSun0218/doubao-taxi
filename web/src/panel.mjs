import {$,button,icon,html,e,formatTime,dist} from './icons.mjs'
import {strategyLabels,level} from './motion.mjs'
import {rails,seatName,seatOffset} from '../../backend/src/seats.mjs'
import {labBody,labAction} from './study.mjs'
import {benchBody,benchField,benchAction,benchEvent} from './workbench.mjs'

const titles={chat:'本趟聊天记录',mailbox:'游戏邮箱',outbox:'游戏邮箱',mailReply:'回复 HR',map:'导航',controls:'座舱',settings:'语音设置',detailsJob:'查询与任务',skill:'技能详情',
  experiments:'座舱实验室',cases:'座舱实验室',lab:'座舱实验室',desk:'座舱实验室',scores:'座舱实验室',release:'座舱实验室',history:'座舱实验室'}
const groups=[{controls:'车控',map:'路线',detailsJob:'任务',settings:'设置'},{experiments:'实验管理',cases:'用例与归因',lab:'对话追踪',scores:'业务回归',release:'版本发布'},{mailbox:'收件箱',outbox:'已发送'}]
const choices=(items,selected)=>Object.entries(items).map(([key,val])=>'<option value="'+e(key)+'" '+(key===String(selected)?'selected':'')+'>'+e(val)+'</option>').join('')
const line=(key,value)=>'<div class="row"><span>'+e(key)+'</span><b>'+e(value)+'</b></div>'
const stepper=(label,key,v,min,max,unit='')=>'<div class="row"><span>'+label+'</span><div class="stepper">'+
    button('step','','minus','bare','data-key="'+key+'" aria-label="调低'+label+'" data-value="'+(v-1)+'" '+(v<=min?'disabled':''))+
    '<b>'+v+unit+'</b>'+button('step','','plus','bare','data-key="'+key+'" aria-label="调高'+label+'" data-value="'+(v+1)+'" '+(v>=max?'disabled':''))+'</div></div>'
const hints=text=>'<p class="hint">'+text+'</p>'
const section=(title,content)=>'<h2>'+title+'</h2><section class="block">'+content+'</section>'
const percent=x=>Math.round(level(x)*100)+'%'
const sourceName={radio:'青湾广播',usb:'本地音乐',bluetooth:'蓝牙',qq_music:'在线音乐'}

function seats(v){
  const levels=(seat,kind,label,val)=>'<label>'+label+'<select data-comfort="'+kind+'" data-seat="'+seat+
    '" aria-label="'+seatName[seat]+'座椅'+label+'">'+choices({0:'关',1:'1 档',2:'2 档',3:'3 档'},val)+'</select></label>'
  return Object.entries(seatName).map(([seat,name])=>{
    const cm=v.seatPosition?.[seat]||0
    const move=(key,title,disabled)=>button('slideSeat',title,'','subtle',
      'data-seat="'+seat+'" data-move="'+key+'" aria-label="'+name+'座椅'+title+'"'+(disabled?' disabled':''))
    return '<div class="seat-row"><div class="seat-modes"><b>'+name+'</b>'+
      levels(seat,'seatHeat','加热',v.seatHeating[seat])+levels(seat,'seatCool','通风',v.seatCooling[seat])+
      '</div>'+(v.autoSeatClimate?.[seat]?hints('自动温控已开'):'')+
      (rails[seat]?'<div class="seat-slide"><span>'+seatOffset(cm)+'</span>'+
        move('forward','前移',cm<=rails[seat][0])+move('backward','后移',cm>=rails[seat][1])+move('reset','复位',!cm)+'</div>':'')+'</div>'
  }).join('')
}
function cabin(d){
  const {vehicle:v,music:m,weather:w}=d.state
  const tune=stepper('主驾','driver',v.acTemp,16,32,'°')+stepper('副驾','passenger',v.passengerTemp,16,32,'°')+stepper('后排','rear',v.rearTemp,16,32,'°')
  const playback='<div class="track">'+icon('note',26)+'<div><b>'+e(m.track?.title||'无曲目')+'</b><p>'+e(m.track?.artist)+' · '+e(sourceName[m.source]||m.source)+' · '+(m.playing?m.muted?'已静音':'播放中':'暂停')+'</p></div></div>'
  const systems=line('前窗 · 左 / 右',percent(v.windowFL)+' / '+percent(v.windowFR))+line('后窗 · 左 / 右',percent(v.windowRL)+' / '+percent(v.windowRR))+
    line('天窗',v.sunroof==='tilt'?'翘起':v.sunroof==='stopped'?'已停止':percent(v.sunroof))+line('大灯',v.headlights?'已开启':'关闭')+
    line('方向盘加热',(v.steeringWheelHeatLevel?v.steeringWheelHeatLevel+' 档':'关闭')+(v.autoSteeringWheelHeat?' · 自动':''))+
    line('前 / 后备箱',[v.frontTrunk,v.rearTrunk].map(val=>val?'开启':'关闭').join(' / '))+
    line('充电口',v.chargePort?'打开':'关闭')+line('充电设置',v.chargeLimit+'% · '+v.chargingAmps+' A')+
    line('充电',(v.charging?'充电中':'未充电')+(v.chargeMode==='max_range'?' · 长续航':' · 标准'))+
    line('充电计划',(v.chargeSchedules?.length||0)+' 项')+
    (v.chargeSchedules||[]).map(s=>line(s.time||s.id,s.enabled?'已启用':'已暂停')).join('')+
    line(w?.city||'天气',(w?.dayweather||'暂无')+' '+(w?.daytemp||'')+'°C')
  return section('分区温度',tune+line('空调',v.ac?((v.acMode==='heat'?'制热':'制冷')+' · 风量 '+v.acFan+' 档'):'已关闭')+
      (v.preconditioning?line('预处理','已开启'):''))+
    section('座椅',seats(v))+
    section('车载音乐',playback+stepper('媒体音量','volume',m.volume,0,11)+
      '<details><summary>本地曲库 · '+m.catalog.length+' 首</summary>'+m.catalog.map(t=>line(t.title,t.artist+(m.favorites.includes(t.id)?' · 已收藏':''))).join('')+'</details>')+
    section('车辆状态',systems)+button('settings','调整助手音色和音量','gear','subtle')
}
function mapBody(d){
  const {navigation:n}=d.state
  const content='<canvas id="town" width="1340" height="1020" aria-label="青湾镇路线图"></canvas>'+
    '<div id="position" class="journey-row"></div>'
  const current=section(n.status==='preview'?'路线预览':'当前路线',line('行程终点',n.destination||'未设定')+
    n.waypoints.map((w,i)=>line('途经 '+(i+1),w)).join('')+
    (n.favorites||[]).map(p=>line(p.label,p.name)).join('')+
    '<label class="row"><span>路线偏好</span><select id="strategy">'+choices(strategyLabels,n.strategy)+'</select></label>'+
    line('导航语音',n.muted?'静音':({brief:'简洁',standard:'标准',detailed:'详细'})[n.broadcast]||n.broadcast))
  return content+(d.preview?section('仅预览 · '+e(d.preview.name),'<canvas id="preview" width="1005" height="765"></canvas>'):'')+current
}
function settings(d,sound){
  const skills=d.profile.skills||[]
  const memories=Object.values(Object.groupBy(d.profile.memories||[],m=>m.scope)).map(items=>{
    const {scope,scopeLabel,revision}=items[0]
    const target='data-scope="'+e(scope)+'" data-revision="'+e(revision)+'"'
    const clear=items.length>1?'<div class="row"><b>'+e(scopeLabel)+'</b>'+
      button('forgetMemory','清除全部','trash','warn',target)+'</div>':''
    return clear+items.map(m=>'<div class="row"><span class="memory">'+e(m.content)+'</span>'+
      button('forgetMemory','删除','trash','warn',target+' data-line="'+m.lineIndex+'"')+'</div>').join('')
  }).join('')
  const summaries=d.profile.summaries?.count?'<div class="row"><span>操作摘要 · '+d.profile.summaries.count+' 趟</span>'+
    button('forgetSummaries','清除','trash','warn')+'</div>':''
  const food=d.profile.food?'<div class="row"><span>'+e(d.profile.food)+'</span>'+button('forget','清除','trash','warn')+'</div>':''
  const speakers=d.provider==='doubao-seeduplex'?{vivi:'Vivi',yunzhou:'云舟'}:{juniper:'Juniper',cove:'Cove'}
  const profile='<label class="row"><span>语音服务</span><select id="voiceProvider">'+choices({'doubao-seeduplex':'豆包实时语音（计费）','codex-live':'Codex 实时语音'},d.provider)+'</select></label>'+
    '<label class="row"><span>助手音色</span><select id="speaker">'+choices(speakers,d.voice)+'</select></label>'+
    '<label class="row"><span>助手性格</span><select id="persona">'+choices({sharp:'轻松幽默',healer:'温和耐心',curious:'好奇健谈',action:'简洁干练'},d.persona)+'</select></label>'+
    (d.chatMode?'<label class="row"><span>主动聊天</span><select id="chatMode">'+choices({both:'定时和事件',timer:'仅定时',event:'仅事件',off:'关闭'},d.chatMode)+'</select></label>':'')+
    '<label class="row"><span>助手音量</span><input type="range" min="0.15" max="1" step=".01" id="outputVolume" value="'+sound.outputVolume+'"></label>'+
    '<label class="row"><span>音乐与音效</span><input type="range" min="0" max="1" step=".01" id="ambience" value="'+sound.ambience+'"></label>'
  return section('语音',profile)+
    section('司机记忆',food+memories+summaries||hints('暂无司机偏好'))+
    section('自定义技能',skills.length?skills.map((k,i)=>'<div class="row">'+button('readSkill',e(k.name),'right','flat','data-index="'+i+'"')+button('deleteSkill','删除','','warn','data-index="'+i+'"')+'</div>').join(''):hints('暂无技能'))+
    section('视角与显示','<label class="row"><span>减少镜头晃动</span><input id="calm" type="checkbox" '+(d.calm?'checked':'')+'></label>'+
      '<label class="row"><span>锁定高画质</span><input id="quality" type="checkbox" '+(d.highQuality?'checked':'')+'></label>'+button('resetView','回到主视角','refresh','subtle'))+
    section('隐私与许可','<details><summary>语音和本机数据</summary>'+hints('开麦后由所选服务处理语音。Codex 使用账号额度，豆包由火山引擎计费。复杂规划会将任务条件交给 DeepSeek。静音或切出页面即释放麦克风。')+
      hints('聊天记录在麦克风旁打开，刷新页面清空。本机保存脱敏操作事件、已确认的司机偏好和自定义技能。点单和邮件均为模拟。')+
      '</details><a href="/credits" target="_blank" rel="noopener">开源组件与许可</a>')
}
function tasks(d){
  const entries=[...d.jobs.values()].reverse()
  const search=d.placeSearch
  const places=search?section('地点搜索',search.places?.length?search.places.map((p,i)=>
    '<div class="news"><b>'+(i+1)+'　'+e(p.name)+'</b><p>'+
      e([p.kind,Number.isFinite(p.distance)?dist(p.distance):'',p.address,p.features].filter(Boolean).join(' · '))+'</p></div>'
  ).join(''):hints(e(search.message))):''
  const order=d.state.order
  const status={idle:'无订单',selecting:'选择商品',cart_updated:'已加入购物车',awaiting_confirm:d.awaitingConsent?'等待语音确认':'确认已失效，请重新预览',completed:'已提交',cancelled:'已取消'}
  const orderBox=section('模拟购物单',line('进度',status[order.status]||order.status)+
    (order.status==='selecting'?order.items.map(t=>line(t.name,'¥'+t.price)):(order.preview?.items||order.purchased).map(t=>line(t.name,t.quantity+' 份'))).join('')+
    (order.preview?line('配送费',order.preview.fee?'¥'+order.preview.fee:'免配送费'):'')+
    (order.status!=='selecting'&&(order.preview||order.total)?line('合计','¥'+(order.preview?.total||order.total)):'')+
    hints('仅游戏内有效。确认后不会产生真实订单或付款。'))
  return places+(entries.length?entries.map(j=>section(e(j.kind)+' · 第 '+j.rev+' 版',
    line('进度',({completed:'查证完成',running:'查证中',queued:'排队中',failed:'失败',cancelled:'已取消'})[j.status]||j.status)+
    (j.items||[]).map((p,i)=>p.source?'<div class="news"><b>'+e(p.source)+'　'+e(p.at)+'</b><p>'+e(p.fact)+'</p></div>':
      '<div class="news"><b>'+(i+1)+'　'+e(p.name)+'</b><p>绕行 '+Math.floor(p.seconds/60)+' 分 '+p.seconds%60+' 秒 · '+(p.open?'营业中':'已打烊')+' · '+(p.parking?'有车位':'无车位')+'</p></div>').join('')+
    (j.status==='failed'?hints(e(j.content)):'')+hints('地图、店铺与资讯均为青湾镇的游戏数据。'))).join(''):
    places?'':section('行程任务',hints('暂无查询')))+orderBox
}
function mailBody(d,folder){
  const {inbox,reply,sent}=d.mailbox||{}
  const note=hints('仅在本趟游戏中收发，使用虚构简历。请勿填写个人信息。')
  if(folder==='outbox'&&!sent)return section('已发送',hints('还没有发出邮件。'))+note
  if(!inbox)return section('收件箱',hints('暂无新邮件。'))+note
  if(folder==='mailbox'){
    return section(e(inbox.subject),line('发件人',inbox.from)+'<p class="plain">'+e(inbox.body)+'</p>'+
      '<div class="buttons">'+(sent?button('outbox','已回复 · 查看邮件','check','subtle'):button('mailReply','回复并附上简历','mail','primary'))+'</div>')+note
  }
  const letter=sent||reply
  const content=sent?'<p class="mail-body">'+e(letter.body)+'</p>':
    '<label class="mail-edit">回信内容<textarea id="mailBody" maxlength="240" rows="4">'+e(d.mailDraft??reply.body)+'</textarea></label>'
  return section(e(letter.subject),line('收件人',letter.to)+content)+
    section('附件 · '+e(letter.attachment.name),'<p class="mail-body">'+e(letter.attachment.text)+'</p>')+
    note+(sent?'':'<div class="buttons">'+button('sendResume','确认发送简历','mail','primary')+button('mailbox','返回收件箱','','subtle')+'</div>')
}
function skill(d){
  const s=d.skill
  return section(e(s.name),line('类别',s.kind==='event'?'事件提醒':'工作流')+'<p class="plain">'+e(s.description)+'</p><p class="plain">'+e(s.instructions||s.reminder)+'</p>')+
    button('settings','返回设置','gear','subtle')
}

export function drawer(api){
  const {d,send,sound,toast}=api
  const pane=$('drawer'),body=$('panel')
  const lab={view:null,turn:null,follow:true,id:null,to:null}
  const ui={page:'list',notes:{},drafts:{}}
  const isBench=k=>k==='experiments'||k==='cases'
  const workspace={...api,ui,draw,show}
  function draw(top=false){
    if(!isBench(current))return
    const el=document.activeElement
    const field=el?.dataset?.field,check=el?.dataset?.case
    const range=field&&el.selectionStart!=null?[el.selectionStart,el.selectionEnd]:null
    const scroll=body.querySelector('.wb-index,.wb-checklist')?.scrollTop
    refresh(current)
    if(top)body.scrollTop=0
    const list=body.querySelector('.wb-index,.wb-checklist')
    if(!top&&list&&scroll!=null)list.scrollTop=scroll
    if(field||check){
      const focus=body.querySelector(field?'[data-field="'+CSS.escape(field)+'"]':'[data-case="'+CSS.escape(check)+'"]')
      focus?.focus({preventScroll:true})
      if(range)focus?.setSelectionRange(...range)
    }
  }
  let current='',back=null,lastMove=0
  function refresh(...keys){
    if(!current||!d.fare||keys.length&&!keys.includes(current))return
    const top=body.scrollTop
    const follow=current==='chat'&&top+body.clientHeight>=body.scrollHeight-55
    const content=({chat:()=>d.chat.body(),controls:()=>cabin(d),map:()=>mapBody(d),settings:()=>settings(d,sound),
      detailsJob:()=>tasks(d),skill:()=>skill(d)})[current]
    if(['mailbox','outbox','mailReply'].includes(current))html(body,mailBody(d,current))
    else if(isBench(current))html(body,benchBody(current,d,ui))
    else {
      const link=current==='lab'?button('history','查看历史行程','clock','subtle'):
        current==='desk'?button('experiments','返回实验管理','','subtle'):''
      html(body,content?content():link+labBody(current,d,lab))
    }
    body.scrollTop=follow?body.scrollHeight:top
    if(current==='map')move(true)
  }
  function move(force=false){
    if(current!=='map'||!d.view||!d.pose||!$('town'))return
    const now=performance.now()
    if(!force&&now-lastMove<155)return
    lastMove=now
    const dest=d.view.map.places.find(p=>p.name===d.state.navigation.destination)
    d.view.drawMap($('town').getContext('2d'),{pose:d.pose,route:d.state.navigation.points,destination:dest?.id})
    if($('preview')&&d.preview)d.view.drawMap($('preview').getContext('2d'),{pose:d.pose,route:d.preview.points})
    const p=d.pose
    html($('position'),'<b>'+e(p.street)+'</b><span>已行驶 '+dist(p.odometer)+'</span>')
  }
  function hide(){
    if(current==='chat')html(body,'')
    if(current)send({type:'panel',open:false})
    current=''
    pane.hidden=$('shade').hidden=true
    $('game').inert=false
    if(back?.isConnected)back.focus({preventScroll:true})
  }
  function show(key,{preserve=false}={}){
    if(!d.fare||!titles[key])return
    if(!current){back=document.activeElement;send({type:'panel',open:true})}
    if(key==='lab'&&!preserve){lab.id=lab.turn=lab.view=lab.to=null;lab.follow=true}
    current=key
    $('game').inert=true
    $('shade').hidden=pane.hidden=false
    const parent=key==='history'?'lab':key==='desk'?'experiments':key
    pane.classList.toggle('wide',Object.hasOwn(groups[1],parent))
    pane.classList.toggle('bench',isBench(key))
    $('title').textContent=titles[key]
    const tabs=groups.find(g=>g[parent])
    $('tabs').hidden=!tabs
    if(tabs)html($('tabs'),Object.entries(tabs).map(([k,title])=>button(k,title,'',parent===k?'active':'')).join(''))
    body.scrollTop=0
    refresh()
    if(key==='chat')body.scrollTop=body.scrollHeight
    if(key==='desk')send({type:'study'})
    if(key==='lab')send({type:'trace',id:lab.id||undefined})
    if(isBench(key)){
      if(!d.bench||!ui.submitting&&!d.bench.active&&ui.page==='list')send({type:'bench',id:d.bench?.current?.id})
    }else if(Object.hasOwn(groups[1],parent))send({type:'report'})
    if(key==='settings')send({type:'details'})
    if(key==='mailbox'&&d.mailbox?.unread)send({type:'mail.read'})
    if(key==='mailReply')return $('mailBody')?.focus({preventScroll:true})
    $('close').focus({preventScroll:true})
  }
  function action(key,el){
    if(key==='close')return hide()
    if(key==='sendResume'){
      const body=$('mailBody').value.trim()
      if(!body)return toast('请填写回信内容。')
      return send({type:'mail.send',body})
    }
    if(key.startsWith('bench.'))return benchAction(key.slice(6),el,workspace)
    if(key==='experiments'&&ui.page!=='design')ui.page='list'
    if(key==='cases'&&d.bench?.current?.error){
      const run=d.bench.runs.find(r=>r.state==='done')
      if(run)send({type:'bench',id:run.id})
    }
    if(key==='resetView'){d.view.snap();$('reset').hidden=true;return hide()}
    if(key==='slideSeat')return send({type:'tap',kind:'seatPosition',seat:el.dataset.seat,action:el.dataset.move})
    if(key==='step'){
      const zone=el.dataset.key
      return send({type:'tap',kind:zone==='volume'?'volume':'temperature',zone,value:Number(el.dataset.value)})
    }
    if(key==='forget'||key==='forgetMemory'||key==='forgetSummaries'||key==='deleteSkill'){
      const name=d.profile.skills?.[+el.dataset.index]?.name
      if(el.dataset.armed!=='true'){el.dataset.armed='true';el.textContent='确认删除';return}
      if(key==='forgetSummaries')return send({type:'tap',kind:key,revision:d.profile.summaries.revision})
      if(key==='forgetMemory'){
        const {scope,revision,line}=el.dataset
        return send({type:'tap',kind:line==null?'forgetMemory':'forgetMemoryItem',scope,revision,
          ...(line==null?{}:{lineIndex:Number(line)})})
      }
      return send({type:'tap',kind:key==='forget'?'forget':'delete',name})
    }
    if(key==='readSkill')return send({type:'skill',name:d.profile.skills[+el.dataset.index].name})
    if(titles[key])return show(key)
    labAction(key,el,{...api,show,refresh,lab})
  }
  $('shade').onclick=hide
  pane.oncompositionstart=()=>{ui.composing=true}
  pane.oncompositionend=({target:t})=>{ui.composing=false;if(isBench(current))benchField(t,'input',workspace)}
  pane.oninput=({target:t})=>{
    if(isBench(current))return benchField(t,'input',workspace)
    if(t.id==='mailBody')d.mailDraft=t.value
    if(['outputVolume','ambience'].includes(t.id))sound.setGain(t.id,t.value)
  }
  pane.onchange=({target:t})=>{
    if(isBench(current))return benchField(t,'change',workspace)
    if(t.dataset.comfort)send({type:'tap',kind:t.dataset.comfort,seat:t.dataset.seat,value:+t.value})
    if(t.id==='strategy')send({type:'tap',kind:'strategy',value:+t.value})
    if(t.id==='chatMode')send({type:'config',chatMode:t.value})
    if(t.id==='voiceProvider')send({type:'config',provider:t.value})
    if(t.id==='speaker'||t.id==='persona')send({type:'config',voice:$('speaker').value,persona:$('persona').value})
    if(t.id==='calm')d.calm=t.checked
    if(t.id==='quality'){d.highQuality=t.checked;d.view.quality()}
    if(t.id==='sampleId')action('sampleId',t)
    if(t.id==='turn')action('turn',t)
    if(t.id==='positionTime')action('positionTime',t)
  }
  pane.onkeydown=ev=>{
    if(ev.key!=='Tab')return
    const list=[...pane.querySelectorAll('button,select,input,textarea,a,summary')].filter(t=>t.offsetParent&&!t.disabled)
    if(ev.shiftKey&&document.activeElement===list[0]){ev.preventDefault();list.at(-1)?.focus()}
    else if(!ev.shiftKey&&document.activeElement===list.at(-1)){ev.preventDefault();list[0]?.focus()}
  }
  return {refresh,move,show,hide,action,experiment:ev=>benchEvent(ev,workspace),isLive:()=>current==='lab'&&!lab.id&&!lab.to,
    mail:change=>{
      if(current==='mailReply'&&change==='sent')return show('outbox')
      if(current==='mailbox'&&d.mailbox?.unread)send({type:'mail.read'})
      refresh('mailbox','outbox')
    },
    inspect:view=>{
      if(current!=='lab'||view.id!==(lab.id||d.id))return
      if(!lab.to){lab.index=view.events;lab.max=view.events.at(-1)?.seq}
      lab.view=view
      refresh('lab')
    }}
}
