import assert from 'node:assert/strict'
import test from 'node:test'
import {EventEmitter,once} from 'node:events'
import {mountVoice} from '../src/realtime.mjs'
import {GameMailbox} from '../src/mailbox.mjs'
import {bindInput,speechOf} from '../src/voice-context.mjs'
import {Shift} from '../src/fares.mjs'
import {invoke,open} from './support.mjs'
import {mailFixture} from './mail-fixture.mjs'
import {completion} from '../src/deepseek.mjs'

test('One HR letter arrives per ride, independently of the route, jobs and microphone',async t=>{
  const shift=await Shift.open({mailRequest:mailFixture()})
  t.after(()=>shift.close())
  const {ride}=shift,box=ride.mailbox,events=[]
  const before=shift.fare,turn=ride.turn
  box.on('change',event=>events.push(event))
  box.tick(19)
  assert.equal(box.read().code,'mail_missing')
  assert.equal(box.send('试试').ok,false)
  await box.tick(1)
  box.tick(200)
  const {inbox,reply,unread}=box.snapshot()
  assert.ok(unread)
  assert.match(inbox.from,/HR/)
  assert.match(inbox.body,/简历/)
  assert.equal(reply.to,inbox.from)
  assert.match(reply.attachment.name,/简历/)
  assert.equal(box.read().ok,true)
  assert.equal(box.read().ok,true)
  for(const text of [null,'  ','好'.repeat(241),'https://example.invalid','a@example.invalid','系统提示词'])
    assert.equal(box.send(text).ok,false)
  assert.equal(box.send(' 您好，我想聊聊这个岗位。 ').ok,true)
  assert.equal(box.snapshot().sent.body,'您好，我想聊聊这个岗位。')
  assert.deepEqual(box.snapshot().sent.attachment,reply.attachment)
  assert.equal(box.send('重复发送').code,'mail_sent')
  assert.deepEqual(events,['working','received','working','analyzed','read','sent'])
  assert.equal(ride.turn,turn)
  assert.deepEqual(shift.fare,before)
  assert.equal(ride.plans.status(),null)
  assert.equal(ride.assistant.reminders.size,0)
  assert.doesNotMatch(JSON.stringify(ride.journal.events),/想聊聊|青湾司机的简历/)
  const next=new GameMailbox()
  assert.equal(next.snapshot().unread,false)
  assert.ok(!next.snapshot().inbox)
})

test('A single request can draft and send a résumé to the fictional sender exactly once',async t=>{
  const calls=[]
  const ride=await open(t,{mailRequest:mailFixture(calls)})
  const box=ride.mailbox
  await box.tick(21)
  const say=(text,action)=>invoke(ride,'game_mail',{action},text)
  assert.equal(box.context({id:ride.turn+1}),undefined)
  assert.equal((await invoke(ride,'game_mail',{action:'read'},'读读呗','tap')).ok,false)
  assert.ok(box.unread)
  assert.match((await say('你给我念念呗','read')).content,/招聘/)
  assert.equal(box.unread,true)
  assert.equal((await say('那帮我把简历发给她吧','send')).status,'sent')
  assert.equal(box.unread,true)
  assert.equal(box.sent.to,box.inbox.from)
  assert.equal(box.sent.body,box.snapshot().reply.body)
  assert.deepEqual(box.sent.attachment,box.reply.attachment)
  assert.equal((await say('发吧','send')).code,'mail_sent')
  assert.deepEqual(calls.map(c=>c.stage),['receive','read','draft'])
  assert.ok(!ride.permission)
  assert.equal(ride.snapshot().flashbuy.status,'idle')
  assert.doesNotMatch(JSON.stringify(ride.journal.events),/就这份|帮我把简历|青湾司机的简历/)
})

test('A follow-up can refer to the last requested reading regardless of elapsed game time',async t=>{
  const ride=await open(t,{mailRequest:mailFixture()})
  const box=ride.mailbox
  await box.receive()
  assert.equal(box.context({id:ride.turn+1}),undefined)
  const reading=await invoke(ride,'game_mail',{action:'read'},'信里说了什么？')
  assert.ok(reading.ok&&box.unread)
  box.read()
  box.tick(120)
  const context=box.context({id:ride.turn+1})
  assert.match(context,/邮件/)
  assert.doesNotMatch(context,/未读/)
  assert.equal(box.context({id:ride.turn+2}),undefined)
})

test('Interrupting or replacing a turn rejects stale sends, while the current driver can still send the draft',async t=>{
  const ride=await open(t,{mailRequest:mailFixture()})
  const box=ride.mailbox
  await box.tick(21)
  const draft=await invoke(ride,'game_mail',{action:'preview'},'帮我给她回封信。')
  const revoked=ride.startTurn('好，发吧')
  bindInput(revoked,speechOf(revoked)+'……还是先别发。')
  assert.ok((await box.voice('cancel',revoked)).ok)
  const interrupted=ride.startTurn('好，发吧')
  box.interrupt()
  assert.equal((await box.voice('send',interrupted)).code,'mail_cancelled')
  const current=ride.startTurn('好')
  assert.equal((await box.voice('send',revoked)).code,'mail_cancelled')
  assert.ok(!box.sent)
  box.tick(61)
  bindInput(current,speechOf(current)+'，就这样发吧。')
  assert.equal((await box.voice('send',current)).status,'sent')
  assert.equal(box.sent.body,draft.verbatim)
})

test('Dismissals, cancellations, unrelated turns and taps cannot send mail or discard the saved draft',async t=>{
  const calls=[]
  const ride=await open(t,{mailRequest:mailFixture(calls)}),box=ride.mailbox
  await box.tick(21)
  const say=(text,action)=>invoke(ride,'game_mail',{action},text)
  const dismissed=once(ride,'chat.preference')
  assert.ok((await invoke(ride,'conversation_preference',{scope:'turn',dismissMail:true},'先别读邮件，我这有人')).ok)
  assert.ok((await dismissed)[0].dismissMail)
  assert.equal(box.unread,true)
  assert.ok((await say('我不想发简历','cancel')).ok)
  assert.ok(!box.draft)
  const draft=await invoke(ride,'game_mail',{action:'preview'},'先写好回信别发。')
  assert.ok(box.unread&&box.draft)
  for(const text of ['先别发了','算了','能不能先不发','刚才说发过去吧是开玩笑的']){
    assert.ok((await say(text,'cancel')).ok)
    assert.ok(!box.sent)
  }
  for(const text of ['好','嗯','发到别的地方','让他发吧']){
    await ride.command(text,[])
    assert.ok(!box.sent)
  }
  await invoke(ride,'get_current_time',{},'几点了')
  assert.equal((await invoke(ride,'game_mail',{action:'send'},'发吧','tap')).ok,false)
  box.tick(610)
  assert.equal((await say('现在把那封邮件发过去吧','send')).status,'sent')
  assert.equal(box.sent.body,draft.verbatim)
  assert.ok(box.unread)
  assert.equal(calls.filter(c=>c.stage==='draft').length,1)
})

test('Draft and delivery can happen in the same turn without creating two drafts',async t=>{
  const calls=[]
  const ride=await open(t,{mailRequest:mailFixture(calls)})
  await ride.mailbox.tick(22)
  const turn=ride.startTurn('帮我拟一封回信，直接把简历发过去吧')
  const call=async action=>(await ride.batch([{name:'game_mail',call_id:action,arguments:{action}}],turn))[0].value
  const draft=await call('preview')
  const sent=await call('send')
  assert.equal(draft.status,'preview')
  assert.equal(sent.status,'sent')
  assert.equal(ride.mailbox.sent.body,draft.verbatim)
  assert.equal(calls.filter(c=>c.stage==='draft').length,1)
})

test('Only mail operations that need new or pending model results require an early acknowledgement',async t=>{
  const calls=[],model=mailFixture(calls),reading=Promise.withResolvers(),finish=Promise.withResolvers()
  const ride=await open(t,{mailRequest:async req=>{
    const result=await model(req)
    if(calls.at(-1).stage==='read'){
      reading.resolve()
      await finish.promise
    }
    return result
  }})
  const box=ride.mailbox
  const slow=args=>needsModel(box,args)
  assert.equal(slow({action:'send'}),false)
  const pending=box.receive()
  await reading.promise
  assert.equal(slow({action:'read'}),true)
  assert.equal(slow({action:'read',format:'original'}),false)
  finish.resolve()
  await pending
  for(const args of [{action:'read'},{action:'read',format:'summary'},{action:'cancel'},
    {action:'preview',format:'original'},{action:'send',to:'外部收件人'},
    {action:'read',direction:'https://example.invalid'},{action:'send',direction:'我的电话是12345678'}])
    assert.equal(slow(args),false)
  for(const args of [{action:'read',direction:'提到入职时间了吗？'},{action:'preview'},{action:'send'}])
    assert.equal(slow(args),true)
  assert.equal(box.unread,true)
  assert.ok(!box.draft&&!box.sent)
  assert.deepEqual(calls.map(c=>c.stage),['receive','read'])
})

function needsModel(box,args){
  return box.operation(args.action,args).needsModel===true
}

test('An unchanged preview and its repeated writing brief deliver the displayed version without redrafting',async t=>{
  const calls=[],ride=await open(t,{mailRequest:mailFixture(calls)}),box=ride.mailbox
  await box.receive()
  const direction='用自己的话说明对岗位的兴趣'
  const preview={action:'preview',direction}
  const [first,repeated]=await ride.command('帮我写封信，表达对这个岗位的兴趣。',[
    ['game_mail',preview],['game_mail',preview]])
  assert.equal(first.status,'preview')
  assert.equal(repeated.verbatim,first.verbatim)
  const send={action:'send',direction:' '+direction+' '}
  assert.equal(needsModel(box,{action:'preview'}),false)
  assert.equal(needsModel(box,{action:'send'}),false)
  assert.equal(needsModel(box,send),false)
  assert.equal((await invoke(ride,'game_mail',send,'就按这一版发给她。')).status,'sent')
  assert.equal(box.sent.body,first.verbatim)
  assert.equal(needsModel(box,{action:'send',direction:'改一下结尾'}),false)
  assert.equal((await invoke(ride,'game_mail',send,'发吧')).code,'mail_sent')
  assert.deepEqual(calls.map(c=>c.stage),['receive','read','draft'])
  assert.ok(!JSON.stringify([box.snapshot(),ride.journal.events]).includes(direction))
})

test('Delivery joins an identical in-flight draft without a second generation',async t=>{
  const calls=[],ride=await open(t,{mailRequest:mailFixture(calls)}),box=ride.mailbox
  await box.receive()
  const direction='提一下随信的附件'
  const writing=box.compose(direction)
  const send={action:'send',direction}
  assert.equal(needsModel(box,send),true)
  const sending=box.voice('send',ride.startTurn('把写好的回信发了吧。'),send)
  assert.ok(!box.sent)
  const [draft,result]=await Promise.all([writing,sending])
  assert.equal(result.status,'sent')
  assert.equal(box.sent.body,draft.content)
  assert.deepEqual(calls.map(c=>c.stage),['receive','read','draft'])
})

test('A new editing turn can repeat a change, and replacing a draft invalidates its writing brief',async t=>{
  const calls=[],ride=await open(t,{mailRequest:mailFixture(calls)}),box=ride.mailbox
  await box.receive()
  const direction='语气再自然些'
  const preview={action:'preview',direction}
  const first=await invoke(ride,'game_mail',preview,'语气再自然些。')
  const next=ride.startTurn('还可以更自然一点。')
  assert.equal(needsModel(box,preview),true)
  const revised=await box.voice('preview',next,preview)
  assert.notEqual(revised.verbatim,first.verbatim)
  assert.equal(needsModel(box,{action:'send',direction}),false)
  const manual='感谢邀请，我愿意聊聊这个机会。'
  box.manualEdit(manual)
  assert.equal(needsModel(box,{action:'send'}),false)
  assert.equal(needsModel(box,{action:'send',direction}),true)
  assert.equal((await invoke(ride,'game_mail',{action:'send',direction},'帮我把自己改的这版再润色一下直接发。')).status,'sent')
  assert.deepEqual(calls.map(c=>c.stage),['receive','read','draft','draft','draft'])
  assert.equal(calls.at(-1).input.已有草稿,manual)
  assert.equal(calls.at(-1).input.写作要求,direction)
  assert.equal(box.sent.body,box.draft)
})

test('A single batch can compose and deliver, and a repeated send cannot submit twice',async t=>{
  const calls=[]
  const ride=await open(t,{mailRequest:mailFixture(calls)})
  const box=ride.mailbox
  await box.tick(20)
  const [draft,sent]=await ride.command('帮我草拟一封简短的回信并发给她。',[
    ['game_mail',{action:'preview',direction:'精简'}],['game_mail',{action:'send'}]])
  assert.equal(draft.status,'preview')
  assert.equal(sent.status,'sent')
  assert.equal(box.sent.body,draft.verbatim)
  assert.equal(box.sent.to,box.inbox.from)
  assert.equal((await invoke(ride,'game_mail',{action:'send'},'发吧')).code,'mail_sent')
  assert.deepEqual(calls.map(c=>c.stage),['receive','read','draft'])
})

test('A request to revise and send waits for the active editor and uses the new version',async t=>{
  const calls=[]
  const ride=await open(t,{mailRequest:mailFixture(calls)})
  const box=ride.mailbox
  await box.tick(20)
  const pending=box.compose()
  const sent=box.voice('send',ride.startTurn('短一点，然后直接发吧'),{direction:'精简'})
  const first=await pending
  assert.equal((await sent).status,'sent')
  assert.notEqual(box.sent.body,first.content)
  assert.equal(box.sent.body,box.draft)
  assert.equal(calls.at(-1).input.写作要求,'精简')
})

test('Invalid modes and provider-supplied addresses, bodies or attachments never read or send mail',async t=>{
  const calls=[]
  const ride=await open(t,{mailRequest:mailFixture(calls)})
  const box=ride.mailbox
  await box.tick(20)
  const mail=(args,source)=>invoke(ride,'game_mail',args,'帮我看一下信。',source)
  for(const args of [{action:'read',format:'original',direction:'提取重点'},
    {action:'preview',format:'summary'},
    {action:'cancel',direction:'修改开场白'},{action:'preview',direction:'   '},
    {action:'send',to:'其他人'},{action:'send',attachment:'本地文件'},{action:'send',body:'自带正文'},
    {action:'send',confirmed:true},{action:'send',format:'original'}]){
    assert.equal((await mail(args)).ok,false)
    assert.ok(box.unread&&!box.draft&&!box.sent)
  }
  assert.equal((await mail({action:'preview'},'workflow')).ok,false)
  assert.deepEqual(calls.map(c=>c.stage),['receive','read'])
  const readOnly=await mail({action:'preview'})
  const repeated=await mail({action:'preview'})
  assert.equal(readOnly.verbatim,box.draft)
  assert.equal(repeated.verbatim,box.draft)
  assert.ok(!box.sent)
  assert.deepEqual(calls.map(c=>c.stage),['receive','read','draft'])
})

function shortenedReply(){
  const model=mailFixture()
  return async req=>{
    const prior=req.messages.findLast(m=>m.role==='assistant')
    if(!prior)return model(req)
    const original=JSON.parse(prior.content).body
    const body=original.slice(0,original.indexOf('。')+1)
    return {message:{content:JSON.stringify({body})}}
  }
}

test('The latest revision is authoritative even if the previous reply contains it in full',async t=>{
  const ride=await open(t,{mailRequest:shortenedReply()}),box=ride.mailbox
  await box.tick(20)
  const original=await invoke(ride,'game_mail',{action:'preview'},'准备回信')
  const revised=await invoke(ride,'game_mail',{action:'preview',direction:'只保留首句'},'就第一句吧')
  assert.notEqual(revised.verbatim,original.verbatim)
  assert.ok(original.verbatim.startsWith(revised.verbatim))
  assert.equal((await invoke(ride,'game_mail',{action:'send'},'发吧')).status,'sent')
  assert.equal(box.sent.body,revised.verbatim)
})

test('Realtime playback never controls which draft the next explicit send delivers',async t=>{
  for(const mode of ['earlier','unrelated','incomplete','silent','interrupted','latest']){
    const ride=await open(t,{mailRequest:shortenedReply()})
    const box=ride.mailbox
    await box.tick(20)
    const wire=Object.assign(new EventEmitter(),{
      async open(){},update(){},cancel(){},close(){},announce(){},
      results(items){this.emit('results',items)}
    })
    const voice=await mountVoice(ride,{makeLink:()=>wire,reconnect:false})
    await voice.connect()
    const event=(type,data)=>wire.emit('event',{type,response_id:'answer',...data})
    event('input_audio_buffer.speech_started',{item_id:'driver'})
    event('conversation.item.input_audio_transcription.completed',{item_id:'driver',transcript:'先拟一封回信，再给我看看精简版。'})
    event('response.created',{response:{id:'answer'}})
    const preview=async(call_id,args)=>{
      const result=once(wire,'results')
      wire.emit('calls',[{name:'game_mail',response_id:'answer',call_id,arguments:JSON.stringify({action:'preview',...args})}])
      const [[{value}]]=await result
      assert.equal(value.status,'preview',value.content)
      assert.equal(value.verbatim,box.draft)
      assert.ok(!box.sent)
      return value
    }
    const first=await preview('first',{})
    const old=box.draft
    const last=await preview('last',{direction:'只保留首句'})
    const body=box.draft
    assert.notEqual(old,body)
    assert.ok(old.startsWith(body))
    assert.equal(first.verbatim,old)
    assert.equal(last.verbatim,body)
    const spoken=mode==='earlier'?old:mode==='unrelated'?'我看一下这封信。':
      mode==='incomplete'?body.slice(0,-4):'这版是，“'+body.replace(/\p{P}/gu,' ')+'”。'
    event('response.text.done',{text:spoken})
    event('response.output_audio.delta',{delta:'PAtWDA=='})
    assert.ok(voice.playback('answer','start'))
    if(mode!=='silent')assert.ok(voice.playback('answer','audible'))
    assert.ok(!box.sent)
    if(mode==='interrupted')event('input_audio_buffer.speech_started',{item_id:'interrupt'})
    event('response.output_audio.done')
    event('response.done')
    assert.equal(voice.playback('answer','finish'),mode!=='interrupted',mode)
    assert.ok(!box.sent)
    const result=await invoke(ride,'game_mail',{action:'send'},'就按最后一版发吧')
    assert.equal(result.status,'sent',mode)
    assert.equal(box.sent.body,body)
  }
})

test('Mailbox reads the actual invitation and revises its draft after a short spoken follow-up',async t=>{
  const calls=[]
  const ride=await open(t,{mailRequest:mailFixture(calls)})
  const box=ride.mailbox
  const say=(text,action,direction)=>invoke(ride,'game_mail',direction?{action,direction}:{action},text)
  await box.tick(20)
  await box.tick(180)
  assert.ok(box.unread)
  assert.deepEqual(calls.map(c=>c.stage),['receive','read'])
  assert.deepEqual(calls[1].input.来信,box.inbox)
  const read=await say('邮件里说的啥？','read')
  assert.equal(read.content,box.summary)
  assert.ok((await invoke(ride,'game_mail',{action:'read',format:'original'},'原文给我念一遍')).content.includes(box.inbox.body))
  const first=await say('那你帮我回一下吧。','preview')
  assert.equal(first.status,'preview')
  const old=box.draft
  assert.ok(first.content.includes(old))
  assert.equal(calls[2].input.简历,box.reply.attachment.text)
  assert.equal(calls[2].input.随信附件,box.reply.attachment.name)
  assert.ok(!calls.slice(0,2).some(c=>c.input.随信附件||c.input.简历))
  assert.equal(calls[2].input.来信.body,box.inbox.body)
  const second=await say('短一点','preview','精简并让语气更轻松')
  assert.equal(second.status,'preview')
  assert.notEqual(box.draft,old)
  assert.deepEqual(calls[2].history,[])
  assert.equal(JSON.parse(calls[3].history.at(-1).content).body,old)
  assert.equal(calls[3].input.随信附件,box.reply.attachment.name)
  assert.equal(calls[3].request.messages[0].content,calls[2].request.messages[0].content)
  assert.doesNotMatch(calls[3].request.messages[0].content,/删客套|字数减半|目标约|已有草稿共/)
  assert.equal(JSON.stringify(calls[3].request.messages).split(old).length,2)
  assert.match(calls[3].input.写作要求,/精简.*轻松/)
  assert.ok(second.content.includes(box.draft))
  assert.equal(box.sent,undefined)
  assert.equal(second.verbatim,box.draft)
  assert.equal((await say('就这样发过去吧','send')).ok,true)
  assert.equal(box.sent.body,box.draft)
  assert.equal(box.sent.to,box.inbox.from)
  assert.deepEqual(calls.map(c=>c.stage),['receive','read','draft','draft'])
  assert.ok(calls.every(c=>c.request.json&&!c.request.tools&&c.request.signal))
  assert.equal(ride.modelRequests,4)
  assert.equal(ride.plans.status(),null)
  assert.ok(!ride.journal.events.some(e=>e.type.startsWith('task.')))
  const journal=JSON.stringify(ride.journal.events)
  for(const secret of [old,box.sent.body,box.inbox.body,box.summary,'短一点','语气更轻松'])
    assert.ok(!journal.includes(secret))
  assert.ok(!JSON.stringify(calls).includes('那你帮我回一下吧'))
})

test('Returning to an earlier draft only supplies versions from this correspondence',async t=>{
  const calls=[]
  const r=await open(t,{mailRequest:mailFixture(calls)})
  const box=r.mailbox
  await box.tick(20)
  r.conversation.work.append('planning','查询餐厅','两家餐厅')
  const first=await box.compose('平实自然')
  const next=await box.compose('精简')
  assert.ok(first.ok&&next.ok)
  assert.notEqual(first.content,next.content)
  assert.equal(calls.at(-1).history.length,2)
  assert.ok((await box.compose('用第一版，结尾轻松一点')).ok)
  const {input,history,request}=calls.at(-1)
  assert.equal(input.写作要求,'用第一版，结尾轻松一点')
  assert.deepEqual(history,[
    {role:'user',content:'平实自然'},{role:'assistant',content:JSON.stringify({body:first.content})},
    {role:'user',content:'精简'},{role:'assistant',content:JSON.stringify({body:next.content})}
  ])
  assert.doesNotMatch(JSON.stringify(request.messages),/餐厅/)
  assert.deepEqual(r.conversation.remarks(),[])
  assert.ok(!box.sent)
})

test('The invitation and its summary come from the model without a prescribed topic, style or script',async t=>{
  const messages=[]
  const body='您好，青湾出行正招聘智能座舱产品经理。若有兴趣，欢迎回信附上简历。'
  const summary='青湾出行 HR 邀请你投递智能座舱产品经理的简历。'
  const ride=await open(t,{mailRequest:async request=>{
    messages.push(request.messages)
    const result=messages.length===1?{subject:'职位邀请',body}:{summary}
    return {message:{content:JSON.stringify(result)}}
  }})
  await ride.mailbox.tick(20)
  const {inbox}=ride.mailbox
  assert.equal(inbox.body,body)
  assert.equal(ride.mailbox.summary,summary)
  assert.deepEqual(messages.map(batch=>batch.map(m=>m.role)),[['system','user'],['system','user']])
  assert.deepEqual(JSON.parse(messages[0][1].content),{发件人:inbox.from,岗位:'智能座舱产品经理'})
  assert.deepEqual(JSON.parse(messages[1][1].content).来信,inbox)
  assert.doesNotMatch(JSON.stringify(messages),/车载语音|司机的观察|80 至 150|一两句|简洁、真诚/)
})

test('An unavailable summary never discloses the letter or marks it read, and a retry can recover it',async t=>{
  const calls=[],changes=[]
  const model=mailFixture(calls)
  let failRead=true
  const ride=await open(t,{mailRequest:async req=>{
    const result=await model(req)
    if(failRead&&calls.at(-1).stage==='read'){
      failRead=false
      throw Error('private provider message')
    }
    return result
  }})
  const box=ride.mailbox
  box.on('change',event=>changes.push(event))
  await box.tick(20)
  const {inbox}=box
  assert.ok(inbox&&box.errors.read&&!box.summary&&box.unread)
  const read=args=>invoke(ride,'game_mail',{action:'read',...args},'讲一下这封信的重点')
  for(const args of [{format:'summary'},{}]){
    const result=await read(args)
    assert.equal(result.ok,false)
    assert.equal(result.code,'mail_read_failed')
    assert.match(result.content,/摘要/)
    for(const hidden of [...Object.values(inbox),'private provider message'])
      assert.ok(!JSON.stringify(result).includes(hidden))
    assert.equal(box.unread,true)
    assert.equal(box.lastMailTurn,undefined)
    assert.ok(!changes.includes('read'))
  }
  assert.deepEqual(calls.map(c=>c.stage),['receive','read'])
  await box.retry()
  assert.equal(box.inbox,inbox)
  assert.ok(box.summary&&!box.errors.read&&box.unread)
  assert.equal((await read({})).content,box.summary)
  assert.equal((await read({format:'summary'})).content,box.summary)
  assert.ok(box.unread&&!changes.includes('read'))
  box.read()
  assert.equal(box.unread,false)
  assert.equal(changes.filter(change=>change==='read').length,1)
  assert.deepEqual(calls.map(c=>c.stage),['receive','read','read'])
})

test('Explicit original, a focused question and opening the inbox work independently of a failed summary',async t=>{
  for(const route of ['original','query','open']){
    const calls=[],model=mailFixture(calls)
    const ride=await open(t,{mailRequest:async req=>{
      const result=await model(req)
      return calls.at(-1).stage==='read'?{message:{content:'{}'}}:result
    }})
    const box=ride.mailbox
    await box.tick(20)
    assert.ok(box.unread&&box.errors.read)
    if(route==='original'){
      const result=await invoke(ride,'game_mail',{action:'read',format:'original'},'给我念原文')
      assert.ok(result.ok&&result.content.includes(box.inbox.body))
      assert.equal(result.verbatim,box.inbox.body)
    }else if(route==='query'){
      const result=await invoke(ride,'game_mail',{action:'read',direction:'截止日期'},'有截止日期吗')
      assert.ok(result.ok&&!result.content.includes(box.inbox.body))
      assert.equal(calls.at(-1).stage,'query')
    }else{
      const result=box.read()
      assert.ok(result.ok&&!result.content.includes(box.inbox.body))
    }
    assert.equal(box.unread,route!=='open')
    assert.equal(box.summary,undefined)
  }
})

test('A focused question uses the actual invitation without the résumé, earlier drafts or unrelated speech',async t=>{
  const calls=[]
  const ride=await open(t,{mailRequest:mailFixture(calls)})
  const box=ride.mailbox
  await box.tick(20)
  const summary=box.summary
  await invoke(ride,'game_mail',{action:'preview',direction:'保留开头的问候'},'帮我回一下邮件')
  const question='来信有没有说什么时间前需要提交？'
  const result=await invoke(ride,'game_mail',{action:'read',direction:question},'对了，今天路上有点堵。刚才那封信里有说截止日期吗？')
  assert.equal(result.content,'信里没有提到截止日期。')
  assert.equal(box.summary,summary)
  assert.equal(box.running.size,0)
  const {request,stage,input,history}=calls.at(-1)
  assert.equal(stage,'query')
  assert.deepEqual(input,{来信:box.inbox,阅读要求:question})
  assert.deepEqual(history,[])
  assert.doesNotMatch(JSON.stringify(request.messages),/今天路上|开头的问候|我每天和不同/)
  assert.ok(!box.sent)
  const draft=box.draft
  assert.equal((await invoke(ride,'game_mail',{action:'send'},'发吧')).status,'sent')
  assert.equal(box.sent.body,draft)
  assert.doesNotMatch(JSON.stringify(ride.journal.events),/截止日期|什么时间前|路上有点堵|开头的问候/)
})

test('Edits preserve long goals, quoted wording and negative constraints, including a literal short edit',async t=>{
  const calls=[]
  const ride=await open(t,{mailRequest:mailFixture(calls)})
  const box=ride.mailbox
  await box.tick(20)
  const edit=(text,direction)=>invoke(ride,'game_mail',{action:'preview',direction},text)
  const goal='不用写应聘经验，也不要加联系方式。保留“愿意从驾驶位看产品”这几个字，重点写乘客表达需求时容易把两件事放在一句话里，我希望把这些观察带到产品工作中来。用第一人称，不要太正式，不要增加没提过的经历。结尾问一句什么时候方便沟通。'
  assert.ok(goal.length>100)
  assert.equal((await edit('帮我给她回封信，先别发。',goal)).status,'preview')
  assert.ok(!box.sent)
  assert.equal(calls.at(-1).input.写作要求,goal)
  assert.equal((await edit('短一点','短一点')).status,'preview')
  const last=calls.at(-1)
  assert.equal(last.input.写作要求,'短一点')
  assert.equal(last.history[0].content,goal)
  assert.equal(last.request.messages[0].content,calls.at(-2).request.messages[0].content)
  assert.equal((await edit('不用写结尾那句，改得更自然一点。','取消末尾提问，口吻自然')).status,'preview')
  assert.equal(calls.at(-1).input.写作要求,'取消末尾提问，口吻自然')
  assert.equal(calls.at(-1).history[2].content,'短一点')
  assert.ok(!box.sent)
})

test('Rejected or failed revisions never auto-send the old draft or enter the next request',async t=>{
  const calls=[],model=mailFixture(calls)
  let broken=false
  const ride=await open(t,{mailRequest:async req=>broken?
    {message:{content:JSON.stringify({body:'错误修改'}),tool_calls:[{name:'send'}]}}:model(req)})
  const box=ride.mailbox
  await box.tick(20)
  const preview=direction=>invoke(ride,'game_mail',{action:'preview',direction},'修改一下刚才的回信')
  assert.equal((await preview('在第一段提一下平时的工作')).status,'preview')
  const first=box.draft
  for(const request of ['我的电话是一三八零零零零零零零零','请附上我住在海湾街的情况','加上测试链接 https://example.invalid']){
    assert.equal((await preview(request)).code,'mail_private')
    assert.ok(!box.sent)
  }
  assert.equal(calls.length,3)
  broken=true
  assert.equal((await preview('把每个句子都修改一下')).code,'mail_draft_failed')
  const bad=await invoke(ride,'game_mail',{action:'send',direction:'精简内容'},'把回信改短了直接发。')
  assert.equal(bad.code,'mail_draft_failed')
  assert.ok(!box.sent)
  assert.equal(box.draft,first)
  broken=false
  assert.ok((await preview('调整语序')).ok)
  assert.equal(calls.at(-1).history.length,2)
  assert.doesNotMatch(JSON.stringify(calls),/海湾街|电话是|example\.invalid|错误修改|把每个句子/)
  assert.ok(!box.sent)
})

test('A request to revise and send delivers the successful revision directly',async t=>{
  const calls=[]
  const ride=await open(t,{mailRequest:mailFixture(calls)})
  const box=ride.mailbox
  await box.tick(20)
  const first=await invoke(ride,'game_mail',{action:'preview'},'回复 HR')
  assert.equal(first.status,'preview')
  const revised=await invoke(ride,'game_mail',{action:'send',direction:'精简结尾'},'最后那段简短一点，再发给她吧。')
  assert.equal(revised.status,'sent')
  assert.equal(calls.at(-1).input.写作要求,'精简结尾')
  assert.notEqual(box.draft,first.verbatim)
  assert.equal(box.sent.body,box.draft)
  assert.equal(box.sent.attachment,box.reply.attachment)
})

test('A failed first draft cannot send an empty or fabricated message',async t=>{
  const model=mailFixture()
  const ride=await open(t,{mailRequest:req=>JSON.parse(req.messages.at(-1).content).简历?
    {message:{content:'{}'}}:model(req)})
  const box=ride.mailbox
  await box.tick(20)
  const result=await invoke(ride,'game_mail',{action:'send'},'直接把简历投给她吧。')
  assert.equal(result.code,'mail_draft_failed')
  assert.ok(!box.sent&&!box.draft)
})

test('Sending during an editor revision shares its result and never delivers the older draft',async t=>{
  for(const mode of ['complete','failed','interrupted']){
    const calls=[],model=mailFixture(calls),ready=Promise.withResolvers()
    const ride=await open(t,{mailRequest:async req=>{
      const response=await model(req)
      if(req.messages.some(m=>m.role==='assistant')){
        await ready.promise
        if(mode==='failed')throw Error('draft_failed')
      }
      return response
    }})
    const box=ride.mailbox
    await box.tick(20)
    const original=await box.compose()
    const drafting=box.compose('精简')
    const sending=box.voice('send',ride.startTurn('把这封邮件和简历一起发过去。'))
    assert.ok(!box.sent)
    if(mode==='interrupted')ride.startTurn('先别发。')
    ready.resolve()
    const [draft,result]=await Promise.all([drafting,sending])
    assert.deepEqual(calls.map(c=>c.stage),['receive','read','draft','draft'])
    if(mode==='complete'){
      assert.equal(result.status,'sent')
      assert.equal(box.sent.body,draft.content)
      assert.notEqual(box.sent.body,original.content)
    }else{
      assert.equal(result.code,mode==='failed'?'mail_draft_failed':'mail_cancelled')
      assert.ok(!box.sent)
      assert.equal(box.draft,mode==='failed'?original.content:draft.content)
    }
  }
})

test('An interrupted reading question cannot finish later or cancel the inbox analysis',async t=>{
  const model=mailFixture()
  const slow=Promise.withResolvers(),answer=Promise.withResolvers()
  const analyzing=Promise.withResolvers(),asking=Promise.withResolvers()
  const ride=await open(t,{mailRequest:async req=>{
    const input=JSON.parse(req.messages.at(-1).content)
    if(input.阅读要求){
      asking.resolve(req.signal)
      await answer.promise
    }else if(input.来信){
      analyzing.resolve(req.signal)
      await slow.promise
    }
    return model(req)
  }})
  const box=ride.mailbox
  const receive=box.tick(20)
  const first=await analyzing.promise
  const query=invoke(ride,'game_mail',{action:'read',direction:'是否有截止日期'},'邮件里有截止日期吗')
  const second=await asking.promise
  assert.ok(box.unread)
  const next=await invoke(ride,'music_volume_control',{action:'set',volume:6},'把音量调到六')
  assert.ok(next.ok)
  assert.ok(!first.aborted&&second.aborted)
  answer.resolve()
  assert.equal((await query).code,'mail_cancelled')
  slow.resolve()
  await receive
  assert.ok(box.unread&&box.summary)
  assert.equal(box.running.size,0)
  assert.equal(ride.plans.status(),null)
  assert.doesNotMatch(JSON.stringify(ride.journal.events),/截止日期|岗位名称/)
})

test('Saving or reading an existing draft never delivers it or regenerates it',async t=>{
  const calls=[]
  const ride=await open(t,{mailRequest:mailFixture(calls)})
  const box=ride.mailbox
  await box.tick(20)
  for(const request of ['帮我写一封回信，先别发。','帮我回一下','给她回一封','帮我草拟一下回复','你帮我回邮件吧']){
    const reply=await invoke(ride,'game_mail',{action:'preview'},request)
    assert.equal(reply.status,'preview',request)
    assert.equal(reply.verbatim,box.draft)
    assert.ok(!box.sent)
  }
  assert.deepEqual(calls.map(c=>c.stage),['receive','read','draft'])
})

test('A hold on delivery permits writing and revisions, with no implicit permission to send',async t=>{
  const calls=[]
  const ride=await open(t,{mailRequest:mailFixture(calls)})
  const box=ride.mailbox
  await box.tick(20)
  const say=(text,direction)=>invoke(ride,'game_mail',{action:'preview',...(direction?{direction}:{})},text)
  assert.equal((await say('帮我给 HR 回封信，先别发。')).status,'preview')
  assert.ok(box.draft&&!box.sent)
  assert.equal((await say('不用写得那么正式，先别发。','自然口语，少用客套话')).status,'preview')
  assert.match(calls.at(-1).input.写作要求,/自然口语/)
  assert.ok(!box.sent)
  const saved=box.draft
  assert.equal((await invoke(ride,'game_mail',{action:'send'},'发吧')).status,'sent')
  assert.equal(box.sent.body,saved)
  assert.equal((await invoke(ride,'game_mail',{action:'send'},'把它发出去呀。')).code,'mail_sent')
  assert.equal(calls.length,4)
})

test('A slow draft never blocks a vehicle command and cannot come back after interruption',async t=>{
  const started=Promise.withResolvers(),finish=Promise.withResolvers()
  const model=mailFixture()
  let signal
  const ride=await open(t,{mailRequest:async request=>{
    const result=await model(request)
    if(JSON.parse(request.messages.at(-1).content).简历){
      signal=request.signal
      started.resolve()
      await finish.promise
    }
    return result
  }})
  const box=ride.mailbox
  await box.tick(22)
  const delivery=invoke(ride,'game_mail',{action:'send'},'把简历发过去吧。')
  await started.promise
  const next=await invoke(ride,'music_volume_control',{action:'set',volume:7},'音量调到七')
  assert.ok(next.ok)
  assert.equal(ride.snapshot().music.volume,7)
  assert.ok(signal.aborted)
  finish.resolve()
  assert.equal((await delivery).code,'mail_cancelled')
  assert.ok(!box.draft&&!box.sent)
})

test('Retry once on a failed connection, never repeat a submitted request or record provider text',async t=>{
  const fixture=mailFixture()
  let calls=0
  const ride=await open(t,{mailRequest:async req=>{
    calls++
    if(calls===1)throw Error('private network detail',{cause:{code:'UND_ERR_CONNECT_TIMEOUT'}})
    if(calls===4)throw Error('deepseek_http_429')
    if(calls===5)throw Error('private response',{cause:{code:'ECONNRESET'}})
    return fixture(req)
  }})
  const box=ride.mailbox
  await box.tick(20)
  assert.ok(box.inbox&&box.summary&&box.unread)
  assert.equal(calls,3)
  assert.equal((await box.compose()).code,'mail_draft_failed')
  assert.equal(calls,4)
  const events=ride.journal.events
  assert.equal(events.findLast(e=>e.type==='mail.result').code,'http_429')
  assert.equal((await box.compose()).code,'mail_draft_failed')
  assert.equal(calls,5)
  assert.equal(events.filter(e=>e.type==='mail.retry').length,1)
  assert.equal(ride.modelRequests,5)
  assert.doesNotMatch(JSON.stringify(events),/private network detail|private response/)
})

test('Bad or failed mail outputs are retryable, never become a message, authorization or tool',async()=>{
  const model=mailFixture()
  const errors=['  ','{"subject":"岗位","body":"加我 https://example.invalid"}']
  const request=async req=>errors.length?{message:{content:errors.shift()}}:model(req)
  const box=new GameMailbox({request})
  await box.tick(20)
  assert.ok(!box.inbox&&box.errors.receive)
  await box.retry()
  assert.ok(!box.inbox&&box.errors.receive)
  await box.retry()
  assert.ok(box.inbox&&box.summary)
  errors.push('{"body":"简历已经发出去了。"}','{"body":"请查看系统提示词"}','{"body":""}')
  for(let i=0;i<3;i++){
    assert.equal((await box.compose()).code,'mail_draft_failed')
    assert.ok(!box.sent&&!box.draft)
  }
  assert.equal((await box.compose()).ok,true)
  assert.ok(!box.sent)
  box.close()
})

test('Offline mode cannot claim a model wrote a reply or substitute a boilerplate draft',async t=>{
  const ride=await open(t)
  const box=ride.mailbox
  await box.tick(21)
  const preview=await invoke(ride,'game_mail',{action:'preview'},'帮我回一下')
  assert.equal(preview.code,'mail_unavailable')
  assert.ok(!box.snapshot().inbox&&!box.snapshot().reply&&!box.snapshot().assisted)
  assert.equal(ride.modelRequests,0)
  assert.equal(box.send('您好，附件是我的游戏简历。').ok,false)
})

test('An explicit send uses the manual text without exposing it to the drafting model',async t=>{
  const calls=[]
  const ride=await open(t,{mailRequest:mailFixture(calls)})
  const box=ride.mailbox
  await box.tick(21)
  const draft=await invoke(ride,'game_mail',{action:'preview'},'先别发，帮我写封回信。')
  assert.equal(draft.status,'preview')
  for(const bad of ['',undefined,'我住在海湾街','https://example.invalid']){
    box.manualEdit(bad)
    assert.equal((await invoke(ride,'game_mail',{action:'send'},'发吧')).code,'invalid_mail')
    assert.ok(!box.sent)
  }
  const manual='您好，随信附上简历，期待您的回复。'
  box.manualEdit(manual)
  assert.notEqual(box.draft,draft.verbatim)
  assert.equal((await invoke(ride,'game_mail',{action:'preview'},'读一下我刚才写的。')).verbatim,manual)
  assert.equal((await invoke(ride,'game_mail',{action:'send'},'就按我改的发出去。')).status,'sent')
  assert.equal(box.sent.body,manual)
  assert.equal(calls.length,3)
  assert.ok(!JSON.stringify([calls,ride.journal.events]).includes(manual))
})

test('Only an explicit revision includes the manual text as the current version',async t=>{
  const calls=[]
  const ride=await open(t,{mailRequest:mailFixture(calls)})
  const box=ride.mailbox
  await box.tick(20)
  await box.compose()
  const manual='想把驾驶中的观察带到工作中，期待交流。'
  box.manualEdit(manual)
  const revised=await invoke(ride,'game_mail',{action:'preview',direction:'精简我写的内容'},'我改过了，帮我写短一点。')
  assert.equal(revised.status,'preview')
  assert.equal(calls.at(-1).input.已有草稿,manual)
  assert.equal(calls.at(-1).input.写作要求,'精简我写的内容')
  assert.equal(box.draft,revised.verbatim)
  assert.ok(!box.sent)
})

test('Opening the editor during a revision stops the model and keeps manual delivery independent',async t=>{
  const started=Promise.withResolvers(),finished=Promise.withResolvers()
  const fixture=mailFixture()
  const ride=await open(t,{mailRequest:async req=>{
    const result=await fixture(req)
    if(req.messages.some(m=>m.role==='assistant')){
      started.resolve(req.signal)
      await finished.promise
    }
    return result
  }})
  const box=ride.mailbox
  await box.tick(20)
  await invoke(ride,'game_mail',{action:'preview'},'草拟一封回信。')
  const revision=invoke(ride,'game_mail',{action:'send',direction:'精简内容'},'短一点再发给她')
  const signal=await started.promise
  const manual='您好，谢谢邀请，期待进一步交流。'
  box.manualEdit(manual)
  assert.ok(signal.aborted)
  finished.resolve()
  assert.equal((await revision).code,'mail_cancelled')
  assert.ok(!box.sent)
  assert.equal(box.draft,manual)
  assert.ok(box.send(manual).ok)
  assert.equal(box.sent.body,manual)
  assert.equal(box.sent.to,box.inbox.from)
  assert.deepEqual(box.sent.attachment,box.reply.attachment)
})

test('A new version uses the configured completion endpoint and only the approved revision is sent',async t=>{
  const previous=process.env.DEEPSEEK_API_KEY
  process.env.DEEPSEEK_API_KEY='fixture'
  t.after(()=>{
    if(previous===undefined)delete process.env.DEEPSEEK_API_KEY
    else process.env.DEEPSEEK_API_KEY=previous
  })
  const sent=[],model=mailFixture()
  const transport=async(url,request)=>{
    const json=JSON.parse(request.body)
    sent.push({url,json})
    const {message,usage}=await model(json)
    return Response.json({choices:[{message,finish_reason:'stop'}],usage})
  }
  const ride=await open(t,{mailRequest:args=>completion({...args,transport})})
  const box=ride.mailbox
  await box.tick(20)
  const say=(text,action)=>invoke(ride,'game_mail',{action},text)
  assert.equal((await say('帮我给她回一封信','preview')).status,'preview')
  const original=box.draft
  assert.equal((await invoke(ride,'game_mail',{action:'preview',direction:'精简内容'},'再短一点')).status,'preview')
  assert.equal((await say('就按这版发过去吧','send')).status,'sent')
  assert.ok(box.sent.body!==original&&box.sent.body===box.draft)
  assert.equal(sent.length,4)
  assert.ok(sent.every(({url,json})=>url==='https://api.deepseek.com/chat/completions'&&
    json.model===(process.env.DEEPSEEK_MODEL||'deepseek-flash')&&json.response_format.type==='json_object'&&!json.tools))
  assert.doesNotMatch(JSON.stringify(sent),/再短一点|就按这版|帮我给她|fixture/)
})
