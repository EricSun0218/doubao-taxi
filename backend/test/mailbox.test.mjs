import assert from 'node:assert/strict'
import test from 'node:test'
import {GameMailbox} from '../src/mailbox.mjs'
import {Shift} from '../src/fares.mjs'
import {invoke,open} from './support.mjs'

test('One HR letter arrives per ride, independently of the passenger cards, jobs and microphone',async t=>{
  const shift=await Shift.open()
  t.after(()=>shift.close())
  const {ride}=shift,box=ride.mailbox,events=[]
  const before=shift.snapshot(),turn=ride.turn
  box.on('change',event=>events.push(event))
  box.tick(19)
  assert.equal(box.read().code,'mail_missing')
  assert.equal(box.send('试试').ok,false)
  box.tick(1)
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
  assert.deepEqual(events,['received','read','sent'])
  assert.equal(ride.turn,turn)
  assert.deepEqual(shift.snapshot(),before)
  assert.equal(ride.plans.status(),null)
  assert.equal(ride.assistant.reminders.size,0)
  assert.doesNotMatch(JSON.stringify(ride.journal.events),/想聊聊|青湾司机的简历/)
  const next=new GameMailbox()
  assert.deepEqual(next.snapshot(),{unread:false})
})

test('A spoken reply goes only to the fictional sender after preview and explicit next-turn approval',async t=>{
  const ride=await open(t)
  const box=ride.mailbox
  box.tick(21)
  const say=(text,action)=>invoke(ride,'game_mail',{action},text)
  assert.equal((await say('读读呗','read')).ok,false)
  box.offeredTurn=ride.turn
  box.offeredUntil=box.seconds+30
  assert.match((await say('你给我念念呗','read')).content,/招聘/)
  assert.equal(box.unread,false)
  const preview=await say('那帮我把简历发给她吧','send')
  assert.ok(preview.ok)
  assert.match(preview.content,/现在发/)
  assert.equal(box.sent,undefined)
  assert.equal((await say('就这份，发过去吧。','send')).ok,true)
  assert.equal(box.sent.to,box.inbox.from)
  assert.equal(box.sent.body,box.snapshot().reply.body)
  assert.equal((await say('发吧','send')).code,'mail_sent')
  assert.ok(!ride.permission)
  assert.equal(ride.snapshot().flashbuy.status,'idle')
  assert.doesNotMatch(JSON.stringify(ride.journal.events),/就这份|帮我把简历|青湾司机的简历/)
})

test('Refusals, stale previews, other commands, taps and unclear speech cannot send a résumé',async t=>{
  const ride=await open(t),box=ride.mailbox
  box.tick(21)
  const say=(text,action)=>invoke(ride,'game_mail',{action},text)
  const preview=()=>say('帮我回一下 HR 的邮件，简历也带上','preview')
  assert.equal((await say('先别读邮件，我这有人','read')).ok,false)
  assert.equal(box.unread,true)
  assert.equal((await say('我不想发简历','preview')).ok,false)
  assert.equal((await say('发吧','send')).ok,false)
  for(const text of ['好','嗯','先别发了','发到别的地方','让他发吧','算了','能不能先不发','刚才说发过去吧是开玩笑的']){
    assert.ok((await preview()).ok)
    assert.equal((await say(text,'send')).ok,false)
    assert.ok(!box.sent&&!box.pending)
  }
  await preview()
  await say('还是算了','cancel')
  assert.equal((await say('发过去吧','send')).ok,false)
  await preview()
  await invoke(ride,'get_current_time',{},'几点了')
  assert.equal((await say('现在发吧','send')).ok,false)
  await preview()
  box.tick(61)
  assert.equal((await say('发吧','send')).ok,false)
  await preview()
  assert.equal((await invoke(ride,'game_mail',{action:'send'},'发吧','tap')).ok,false)
  assert.ok(!box.sent)
})

test('A second tool in the preview turn and provider-supplied fields cannot replace a confirmation',async t=>{
  const ride=await open(t)
  ride.mailbox.tick(22)
  const out=await ride.command('把简历发过去吧',[
    ['game_mail',{action:'preview'}],['game_mail',{action:'send'}]
  ])
  assert.ok(out[0].ok)
  assert.equal(out[1].ok,false)
  assert.equal((await invoke(ride,'game_mail',{action:'send',to:'其他人',attachment:'本地文件'},'发吧')).ok,false)
  assert.ok(!ride.mailbox.sent)
})
