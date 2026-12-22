import test from 'node:test'
import assert from 'node:assert/strict'
import {Conversation} from '../src/conversation.mjs'
import {steeringDegrees,wrap} from '../src/motion.mjs'

test('Only final lines are kept in speech order, including proactive speech and late ASR edits',()=>{
  const c=new Conversation()
  const turns=c.turns
  assert.match(c.body(),/这趟还没/)
  c.reply({announcement:true,text:'路上有什么新鲜事吗？'})
  c.hear({turn:1,text:'我刚才……'})
  c.hear({turn:1,text:'我刚才看到两只鸟。',revised:true})
  c.reply({turn:1,text:'那么',playingOut:true})
  c.reply({turn:1,text:'',pending:true})
  c.reply({turn:1,text:'两只一起飞吗？'})
  c.reply({turn:1,announcement:true,text:'到公园这边了。'})
  assert.equal(c.messages.length,4)
  assert.deepEqual(turns.get(1),{input:'我刚才看到两只鸟。',response:'两只一起飞吗？'})
  assert.match(c.body(),/新鲜事.*两只鸟.*一起飞.*公园/)
  assert.doesNotMatch(c.body(),/刚才……|那么/)
  c.clear()
  assert.equal(turns.size,0)
  assert.doesNotMatch(c.body(),/公园|两只鸟/)
})

test('Transcript and assistant text are escaped and protected revisions replace tentative input',()=>{
  const c=new Conversation()
  c.hear({turn:1,text:'<b>内容</b>'})
  c.reply({turn:1,text:'&<p>"你好"</p>'})
  assert.match(c.body(),/&lt;b&gt;内容/)
  assert.doesNotMatch(c.body(),/<b>内容|<p>"/)
  c.hear({turn:1,text:'[受保护的请求]',revised:true})
  assert.doesNotMatch(c.body(),/内容/)
})

test('Wheel rotation follows the short arc across the yaw discontinuity',()=>{
  const left=wrap(Math.PI-.05-(-Math.PI+.05)),right=wrap(-Math.PI+.05-(Math.PI-.05))
  assert.ok(steeringDegrees(left)>0&&steeringDegrees(right)<0)
  assert.ok(Math.abs(steeringDegrees(left)+steeringDegrees(right))<1e-6)
  assert.equal(steeringDegrees(20),-158)
  assert.equal(steeringDegrees(-20),158)
})
