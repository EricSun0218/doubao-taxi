import test from 'node:test'
import assert from 'node:assert/strict'
import {Conversation} from '../src/conversation.mjs'
import {steeringDegrees,wrap} from '../src/motion.mjs'

test('A reminder belongs to its reply and late ASR edits and task results preserve speech order',()=>{
  const c=new Conversation()
  const turns=c.turns
  assert.match(c.body(),/这趟还没/)
  c.hear({turn:1,text:'我刚才……'})
  c.hear({turn:1,text:'我刚才投的简历有消息吗？',revised:true})
  c.reply({turn:1,text:'那么',playingOut:true})
  c.reply({turn:1,text:'',pending:true})
  const response='还没收到回复，倒是有封新的招聘邮件，邀请你发简历。'
  c.reply({turn:1,text:response})
  assert.equal(c.messages.length,2)
  c.reply({turn:1,announcement:true,text:'查到离公园最近的打印店了。'})
  assert.equal(c.messages.length,3)
  assert.deepEqual(turns.get(1),{input:'我刚才投的简历有消息吗？',response})
  assert.match(c.body(),/投的简历.*招聘邮件.*公园/)
  assert.doesNotMatch(c.body(),/刚才……|那么/)
  c.clear()
  assert.equal(turns.size,0)
  assert.doesNotMatch(c.body(),/公园|招聘邮件|简历/)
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
