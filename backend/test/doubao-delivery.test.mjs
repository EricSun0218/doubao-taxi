import test from 'node:test'
import assert from 'node:assert/strict'
import {DoubaoLink} from '../src/doubao.mjs'
import {mailContext} from '../src/chat-context.mjs'
import {presentation} from '../src/presentation.mjs'

// Outgoing protocol only. No socket connection, user audio, or credentials.
function transport(){
  const link=new DoubaoLink({key:'fixture'}),packets=[]
  link.ws={readyState:1,send:wire=>{
    const packet=JSON.parse(wire)
    packets.push(packet)
    if(packet.type==='session.update')link.emit('session.updated')
  }}
  return {link,packets}
}

test('The duplex adapter can update context but cannot request speech or impersonate a speaker',async()=>{
  const {link,packets}=transport()
  assert.ok(!('announce' in link))
  assert.ok(!('contextSpeech' in link))
  const updates=[{所在区域:'青湾镇'},{待转达的消息:[{提醒:'行程提醒，喝水。'}]}].map(value=>({instructions:JSON.stringify(value)}))
  for(const session of updates)await link.update(session)
  assert.equal(packets.length,updates.length)
  assert.equal(new Set(packets.map(p=>p.event_id)).size,updates.length)
  for(const [i,packet] of packets.entries()){
    assert.ok(packet.event_id)
    assert.deepEqual(packet,{event_id:packet.event_id,type:'session.update',session:updates[i]})
  }
})

test('Mail updates transport state without a speaker request, original or draft',async()=>{
  const {link,packets}=transport()
  const mailbox={inbox:{from:'河畔招聘组',body:'完整原信'},summary:'请在周五前回复你的面试时间。',draft:'正在改稿'}
  const facts=mailContext(mailbox)
  assert.deepEqual(facts,{新邮件:{发件人:mailbox.inbox.from,摘要:mailbox.summary}})
  const session={instructions:JSON.stringify(facts)}
  await link.update(session)
  assert.deepEqual(packets.map(packet=>packet.type),['session.update'])
  assert.deepEqual(packets[0].session,session)
  assert.doesNotMatch(JSON.stringify(packets),/完整原信|正在改稿/)
})

test('Only selected evidence from asynchronous work is presented, with tool replies kept in their own single batch',()=>{
  const {link,packets}=transport()
  const entries=[
    {id:'a',rev:1,content:'查到两种方案。',sources:[{title:'公开资料',read:true,url:'不要口述链接'}]},
    {id:'b',rev:3,content:'一份餐点。',receipt:{quoteId:'不要口述订单号',total:27,verbatim:'生椰拿铁 1份，含配送费共27元。'},command:'不要转发命令'}
  ]
  const notice={kind:'results',entries,taskIds:['不要发送内部键']}
  const data=JSON.parse(JSON.stringify(presentation('不要带上内部汇总',notice)))
  assert.doesNotMatch(JSON.stringify(data),/链接|订单号|转发命令|内部汇总|内部键/)
  assert.deepEqual(data.facts.已完成的工作,[
    {编号:'a',版本:1,结果:'查到两种方案。',参考资料:[{标题:'公开资料',已读原文:true}]},
    {编号:'b',版本:3,结果:'一份餐点。',待确认金额:27}
  ])
  assert.ok(!data.instructions.includes('查到两种方案'))
  assert.equal(data.instructions.split(entries[1].receipt.verbatim).length,2)
  assert.ok(link.results([{callId:'one',value:{ok:true}},{callId:'two',value:{ok:false}}]))
  assert.deepEqual(packets.map(p=>p.type),['conversation.item.create'])
  assert.deepEqual(packets[0].items.map(i=>[i.role,i.call_id]),[['tool','one'],['tool','two']])
  assert.deepEqual(packets[0].items.map(i=>JSON.parse(i.content[0].text)),[{ok:true},{ok:false}])
  assert.ok(packets[0].event_id)
})

test('Closed or failed updates never fall back to a synthetic conversation item or literal speech',async()=>{
  const {link,packets}=transport()
  const session={instructions:JSON.stringify({当前场景:{所在区域:'青湾镇'}})}
  link.ws.readyState=3
  await assert.rejects(link.update(session),/speech_closed/)
  assert.deepEqual(packets,[])
  link.send=packet=>{packets.push(packet);return false}
  await assert.rejects(link.update(session),/speech_closed/)
  assert.deepEqual(packets,[{type:'session.update',session}])
})
