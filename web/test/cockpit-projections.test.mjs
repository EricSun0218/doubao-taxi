import test from 'node:test'
import assert from 'node:assert/strict'
import {drawer} from '../src/panel.mjs'
import {jobs,soundbar,mailBadge} from '../src/hud.mjs'
import {Conversation} from '../src/conversation.mjs'
import {GameMailbox} from '../../backend/src/mailbox.mjs'
import {mailFixture} from '../../backend/test/mail-fixture.mjs'

function cockpit(t){
  const prior=globalThis.document
  const elements=new Map()
  const getElementById=id=>{
    if(!elements.has(id))elements.set(id,{focus(){},classList:{toggle(){}},setAttribute(k,v){this[k]=v}})
    return elements.get(id)
  }
  globalThis.document={getElementById}
  t.after(()=>{if(prior)globalThis.document=prior;else delete globalThis.document})
  const sent=[]
  const d={active:true,fare:{},profile:{},jobs:new Map(),state:{order:{status:'idle',purchased:[]}}}
  const panel=drawer({d,sound:{outputVolume:1,ambience:1},send:data=>sent.push(data)})
  return {d,panel,sent,markup:id=>getElementById(id).innerHTML}
}

for(const method of ['open','audio'])test('Mailbox stays unread after automatic analysis until '+method+' and remains read across panels',async t=>{
  const {d,panel,sent,markup}=cockpit(t)
  const box=new GameMailbox({request:mailFixture()})
  t.after(()=>box.close())
  const sync=change=>{
    d.mailbox=box.snapshot()
    mailBadge(d.mailbox)
    panel.mail(change)
  }
  const envelope=label=>{
    const el=document.getElementById('mailButton')
    assert.equal(el.title,'模拟邮箱，'+label)
    assert.equal(el['aria-label'],el.title)
    return markup('mailButton').split('</svg>')[0]
  }
  sync()
  const empty=envelope('暂无来信')
  assert.match(markup('mailButton'),/id="mailCount"[^>]+hidden/)
  box.on('change',sync)
  await box.receive()
  assert.ok(d.mailbox.summary&&d.mailbox.unread)
  assert.equal(envelope('1 封未读'),empty)
  assert.match(markup('mailButton'),/id="mailCount"[^>]*>1<\/b>/)
  assert.doesNotMatch(markup('mailButton'),/简历|招聘|青湾出行/)
  assert.equal(sent.length,0)
  if(method==='open'){
    panel.show('mailbox')
    assert.equal(sent.at(-1).type,'mail.read')
    assert.match(markup('panel'),/未读/)
    assert.ok(markup('panel').includes(box.inbox.body))
    box.read()
  }else{
    // The read receipt reaches the page while the drawer is closed.
    box.read()
    assert.equal(markup('panel'),undefined)
    panel.show('mailbox')
  }
  const read=envelope('已读')
  assert.notEqual(read,empty)
  assert.match(markup('mailButton'),/id="mailCount"[^>]+hidden/)
  assert.match(markup('panel'),/已读/)
  panel.show('outbox')
  panel.hide()
  panel.show('mailbox')
  assert.equal(envelope('已读'),read)
  assert.match(markup('panel'),/已读/)
  assert.doesNotMatch(markup('panel'),/未读/)
  assert.equal(sent.filter(e=>e.type==='mail.read').length,method==='open'?1:0)
  assert.equal(sent.some(e=>e.type==='panel'),false)
})

test('Speech is available on demand and the microphone shows status without captions',t=>{
  const {d,panel,markup}=cockpit(t)
  d.chat=new Conversation()
  const group={lastElementChild:{},setAttribute(k,v){this[k]=v}}
  document.getElementById('soundbar').firstElementChild=group
  d.active=false
  soundbar(d)
  assert.match(markup('soundbar'),/data-action="start"/)
  d.connecting=true
  soundbar(d)
  assert.equal(markup('soundbar').replace(/<[^>]*>/g,''),'连接中 · 取消')
  d.active=true
  d.phase='connecting'
  soundbar(d)
  assert.match(markup('soundbar'),/连接中/)
  assert.doesNotMatch(markup('soundbar'),/在听|id="wave"/)
  d.connecting=false
  d.chat.hear({turn:1,text:'司机说的那一句'})
  d.chat.reply({turn:1,text:'助手回答的那一句，顺带提到新到的邮件摘要。'})
  panel.refresh('chat')
  assert.equal(markup('panel'),undefined)
  for(const phase of ['ready','listen','wait','speak','muted','retry']){
    d.phase=phase
    soundbar(d)
    const bar=markup('soundbar')
    assert.equal(group.className,'live '+phase)
    assert.ok(group['aria-label'])
    assert.match(bar,/data-action="chat"/)
    assert.match(bar,/id="wave"/)
    assert.equal(bar.replace(/<[^>]*>/g,''),'打断')
    assert.equal(group.lastElementChild.hidden,!['wait','speak'].includes(phase))
  }
  d.phase='ready'
  d.inputIssue=true
  soundbar(d)
  assert.match(markup('soundbar'),/data-action="repairVoice"/)
  assert.equal(group.lastElementChild.hidden,false)
  panel.show('chat')
  assert.match(markup('panel'),/司机说的那一句.*助手回答的那一句.*新到的邮件摘要/)
  panel.hide()
  d.chat.hear({turn:2,text:'还有多久？'})
  d.chat.reply({turn:2,text:'马上就到，你设的下车提醒也到时间了。'})
  panel.refresh('chat')
  assert.equal(markup('panel'),'')
})

test('Driving notices present the structured result, never the spoken explanation',t=>{
  const {d,markup}=cockpit(t)
  d.pinned={kind:'新闻',content:'助手口头播报用语',items:[{source:'青湾日报',at:'09:00',fact:'公园开放'}]}
  jobs(d)
  assert.match(markup('notices'),/青湾日报.*公园开放/)
  assert.doesNotMatch(markup('notices'),/助手口头播报用语/)
})

test('Voice settings keep only service, speaker and persona choices and explain real notifications',t=>{
  const {d,panel,markup,sent}=cockpit(t)
  d.personaNames={sharp:'幽默'}
  panel.show('settings')
  const settings=markup('panel')
  assert.deepEqual([...settings.matchAll(/<select id="([^"]+)"/g)].map(m=>m[1]),['voiceProvider','speaker','persona'])
  assert.match(settings,/回答中顺带提到相关的新邮件和到期提醒.*直接让助手读信.*查询进行时，你可以继续说话/)
  assert.match(settings,/打开来信或实际听到来信内容时，邮件会标为已读/)
  assert.doesNotMatch(settings,/主动聊天|仅事件|定时聊天|共享闲聊|闲聊记录|语音空闲|声音标记/)
  assert.equal(sent.some(e=>e.type==='config'),false)
})

test('Settings show driver memories as escaped lines, with revision-bound single and bulk actions',t=>{
  const {d,panel,sent,markup}=cockpit(t)
  const doc={scope:'memory',revision:'revision01',scopeLabel:'长期记忆'}
  d.profile.memories=[{...doc,lineIndex:0,content:'青叶'},{...doc,lineIndex:2,content:'<蓝鲸>'}]
  panel.show('settings')
  assert.match(markup('panel'),/清除全部/)
  assert.match(markup('panel'),/data-line="0"/)
  assert.match(markup('panel'),/&lt;蓝鲸&gt;/)
  assert.doesNotMatch(markup('panel'),/<蓝鲸>/)
  const click=dataset=>{
    const button={dataset}
    panel.action('forgetMemory',button)
    assert.equal(button.textContent,'确认删除')
    panel.action('forgetMemory',button)
    return sent.at(-1)
  }
  const ref={scope:doc.scope,revision:doc.revision}
  assert.deepEqual(click({...ref,line:'0'}),{type:'tap',kind:'forgetMemoryItem',...ref,lineIndex:0})
  assert.deepEqual(click({...ref}),{type:'tap',kind:'forgetMemory',...ref})
})

test('Foreground search uses the existing result area alongside running tasks and preserves order confirmation',t=>{
  const {d,panel,markup}=cockpit(t)
  d.jobs.set('j1',{id:'j1',status:'running',kind:'咖啡店',rev:1})
  d.showPlaces=true
  d.placeSearch={message:'正在查找地点'}
  jobs(d)
  assert.match(markup('notices'),/正在查找地点/)
  d.placeSearch={terminal:true,places:[{name:'青湾站',kind:'火车站',distance:312},{name:'<地标>'}]}
  jobs(d)
  assert.match(markup('notices'),/青湾站.*312 m.*&lt;地标&gt;/)
  assert.match(markup('notices'),/后台查询中/)
  panel.show('detailsJob')
  assert.match(markup('panel'),/青湾站.*咖啡店/)
  d.awaitingConsent=true
  d.state.order={status:'awaiting_confirm',deliveryPlace:'青湾站',preview:{total:23,items:[{name:'茉莉轻乳茶',quantity:1}]}}
  jobs(d)
  assert.match(markup('notices'),/待语音确认.*送达地点.*青湾站.*23/)
  panel.refresh('detailsJob')
  assert.match(markup('panel'),/送达地点.*青湾站/)
  d.awaitingConsent=false
  d.showPlaces=false
  jobs(d)
  assert.match(markup('notices'),/正在查证咖啡店/)
})

test('Submitted orders display only a provided delivery place and escape it as plain text',t=>{
  const {d,panel,markup}=cockpit(t)
  d.state.order={status:'completed',deliveryPlace:'<青湾站>',total:23,purchased:[{name:'茉莉轻乳茶',quantity:1}]}
  panel.show('detailsJob')
  assert.match(markup('panel'),/已提交.*茉莉轻乳茶.*送达地点.*&lt;青湾站&gt;.*23/)
  assert.doesNotMatch(markup('panel'),/<青湾站>/)
  delete d.state.order.deliveryPlace
  panel.refresh('detailsJob')
  assert.doesNotMatch(markup('panel'),/送达地点|青湾站/)
})
