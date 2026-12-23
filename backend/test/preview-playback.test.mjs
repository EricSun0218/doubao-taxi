import test from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import {EventEmitter,once} from 'node:events'
import {open} from './support.mjs'
import {LocalChannel} from './trip-inputs.mjs'
import {mailFixture} from './mail-fixture.mjs'
import {mountVoice} from '../src/realtime.mjs'
import {CodexLink} from '../src/codex-live.mjs'

async function until(ready){
  const end=performance.now()+3000
  while(!ready()){
    if(performance.now()>=end)throw Error('Expected speaker transition')
    await wait(4)
  }
}

async function fixture(t,options={}){
  const ride=await open(t,{mailRequest:mailFixture(),...options})
  const channel=new LocalChannel()
  channel.autoSpeak=false
  const voice=await mountVoice(ride,{makeLink:()=>new CodexLink(ride,{channel,
    timingOverrides:{delegationSettleMs:8,delegationWaitMs:180}}),reconnect:false})
  const frames=[]
  voice.on('frame',frame=>frames.push(frame))
  t.after(()=>voice.close())
  await voice.connect()
  const box=ride.mailbox
  const trace=type=>ride.journal.events.filter(e=>e.type===type)
  const sent=()=>until(()=>channel.sent.some(update=>update.speak))
  const preview=async()=>{
    await box.tick(20)
    await channel.command('帮我准备回信')
    assert.ok((await channel.call('letter','game_mail',{action:'preview'})).success)
    assert.ok(box.draft&&!box.sent)
    return box.draft
  }
  // Use the protocol's own idle boundary. Data channel captions, sound
  // samples and client playout receipts are independent.
  function segment(text,{at=channel.at,media='voice',finish=true}={}){
    channel.piece(text,at,'output')
    const id=voice.link.responseId
    if(media==='voice')channel.sound()
    if(media==='silence')channel.emit('audio',{data:Buffer.alloc(960).toString('base64')})
    if(id&&media!=='none'){
      assert.ok(voice.playback(id,'start'))
      if(media==='voice')assert.ok(voice.playback(id,'audible'))
    }
    voice.link.timeline.feed({type:'gpt-live-1.output_idle'})
    if(id&&media!=='none'&&finish)assert.ok(voice.playback(id,'finish'))
    return id
  }
  return {ride,box,channel,voice,preview,sent,segment,trace,frames}
}

test('A split reading settles on the last audible sample and never sends the draft by itself',async t=>{
  const {channel,voice,preview,box,segment,sent,trace}=await fixture(t)
  const draft=await preview()
  channel.finish()
  await sent()
  segment('我看看。')
  assert.ok(voice.link.reading?.pending&&!box.sent)
  const middle=Math.floor(draft.length/2)
  segment(draft.slice(0,middle))
  assert.ok(voice.link.reading?.pending&&!box.sent)
  const last=segment(draft.slice(middle),{finish:false})
  assert.ok(voice.link.reading?.pending&&!box.sent)
  assert.ok(voice.playback(last,'finish'))
  assert.equal(voice.link.reading,null)
  assert.ok(!box.sent)
  assert.equal(trace('provider.unclaimed').length,0)
  segment('我继续读。')
  assert.equal(trace('provider.unclaimed').length,1)
  await channel.command('就这样发吧')
  assert.ok((await channel.call('send','game_mail',{action:'send'})).success)
  assert.equal(box.sent.body,draft)
})

test('A caption alone cannot close a receipt or hide a later reading, even when its context ACK is delayed',async t=>{
  const {channel,voice,preview,box,segment,sent,trace}=await fixture(t)
  const draft=await preview()
  channel.ackDisabled=true
  channel.finish()
  await sent()
  segment(draft,{media:'none'})
  assert.ok(voice.link.reading?.pending&&!box.sent)
  segment(draft)
  assert.equal(trace('provider.receipt_ack').length,0)
  assert.equal(voice.link.reading,null)
  assert.ok(!box.sent)
  assert.equal(voice.link.awaitingWork,false)
  const terminal=channel.sent.find(update=>update.speak)
  box.tick(5)
  channel.packet({type:'delegation.context.appended',delegation_item_id:terminal.id,start_ms:channel.at})
  assert.equal(voice.link.reading,null)
  assert.equal(box.draft,draft)
})

test('Receipt times still exclude captions that beat the ACK en route to the player',async t=>{
  const {channel,voice,preview,box,segment,sent}=await fixture(t)
  const draft=await preview()
  channel.ackDisabled=true
  channel.finish()
  await sent()
  const id=segment(draft,{finish:false})
  const terminal=channel.sent.find(update=>update.speak)
  channel.packet({type:'delegation.context.appended',delegation_item_id:terminal.id,start_ms:channel.at})
  assert.ok(voice.playback(id,'finish'))
  assert.ok(voice.link.reading?.pending&&!box.sent)
  segment(draft)
  assert.equal(voice.link.reading,null)
  assert.ok(!box.sent)
})

test('A rejected speaker update leaves a usable draft',async t=>{
  const {channel,voice,preview,box,segment,trace}=await fixture(t)
  const draft=await preview()
  const forward=channel.peer.context
  channel.peer.context=update=>{
    if(update.speak)throw Error('disconnected')
    return forward(update)
  }
  channel.finish()
  await until(()=>trace('provider.receipt_failed').length)
  segment(draft)
  assert.ok(!voice.link.reading&&!box.sent)
  assert.equal(box.draft,draft)
})

test('Sending uses the current draft even when the reading was missing, stale or interrupted',async t=>{
  for(const mode of ['prediction','stale','silence','interrupted','manual']){
    const {channel,voice,preview,box,segment,sent}=await fixture(t)
    const draft=await preview()
    if(mode==='prediction')segment(draft)
    channel.finish()
    await sent()
    if(mode==='prediction')segment('请核对。')
    else if(mode==='stale')segment(draft,{at:channel.at-100})
    else{
      const middle=Math.floor(draft.length/2)
      segment(draft.slice(0,middle))
      if(mode==='interrupted')voice.interrupt()
      if(mode==='silence')segment('补充。',{media:'silence'})
      if(mode==='manual')box.manualEdit('我想了解面试的时间，简历请见附件。')
      segment(draft.slice(middle))
    }
    assert.ok(!box.sent,mode)
    const expected=mode==='manual'?'我想了解面试的时间，简历请见附件。':draft
    assert.equal(box.draft,expected,mode)
    await channel.command('发出去吧')
    assert.equal((await channel.call('send','game_mail',{action:'send'})).success,true,mode)
    assert.equal(box.sent.body,expected,mode)
  }
})

test('A delegated basket supplies facts independently of the speaker ACK and foreground order decision',async t=>{
  const {ride,voice,channel,sent,segment,frames,trace}=await fixture(t,{planRun:async({tools})=>{
    const reply=await tools.dispatch('flashbuy',{action:'add_to_cart',itemId:'latte',options:{sugar:'少糖'}})
    return {outcome:'answer',content:reply.content,ids:[]}
  }})
  const objective='点一杯少糖茉莉轻乳茶'
  await channel.command(objective)
  segment('帮你看看。')
  assert.ok(frames.find(f=>f.type==='done')?.pending)
  assert.ok((await channel.call('order','spawn_thinking',{objective})).success)
  await sent()
  const {报价:quote,待确认:pending}=ride.cockpit().模拟订单
  assert.ok(pending&&quote.includes('少糖')&&quote.includes('23元'))
  assert.ok(channel.sent.some(update=>update.text.includes(quote)))
  assert.ok(!channel.sent.some(update=>update.text.includes(ride.permission.id)))
  assert.equal(ride.snapshot().flashbuy.order,null)
  const first=segment('少糖茉莉轻乳茶一杯。')
  assert.equal(ride.snapshot().flashbuy.order,null)
  const id=segment('加上配送一共二十三块。',{finish:false})
  assert.equal(ride.snapshot().flashbuy.order,null)
  assert.ok(voice.playback(id,'finish'))
  assert.ok(ride.currentQuote(ride.permission.id))
  assert.equal(ride.snapshot().flashbuy.order,null)
  assert.notEqual(id,first)
  const heard=frames.filter(f=>f.type==='done'&&[first,id].includes(f.id))
  assert.deepEqual(heard.map(f=>f.text),['少糖茉莉轻乳茶一杯。','加上配送一共二十三块。'])
  assert.ok(heard[0].announcement&&!heard[0].pending)
  for(const phase of ['audible','finish'])
    assert.deepEqual(trace('playback.'+phase).filter(e=>[first,id].includes(e.id)).map(e=>e.id),[first,id])
  assert.deepEqual(trace('notice.confirmed').map(e=>e.count),[1])
  assert.equal(trace('provider.unclaimed').length,0)
  assert.ok(channel.sent.filter(s=>s.speak).every(s=>!s.id))
  channel.finish()
  await channel.command('好，下单')
  assert.ok((await channel.call('confirm','respond_permission',{decision:'approve'})).success)
  assert.equal(ride.snapshot().flashbuy.order.total,23)
  assert.equal(trace('permission.used').length,1)
})

test('A duplex speaker can read one direct tool receipt across two separate responses',async t=>{
  const ride=await open(t,{mailRequest:mailFixture()})
  const link=Object.assign(new EventEmitter(),{
    async open(){},update(){},close(){},cancel(){},results(items){this.emit('results',items)}
  })
  const voice=await mountVoice(ride,{makeLink:()=>link,reconnect:false})
  t.after(()=>voice.close())
  await voice.connect()
  await ride.mailbox.tick(20)
  const event=(type,data)=>link.emit('event',{type,...data})
  event('input_audio_buffer.speech_started',{item_id:'driver'})
  event('conversation.item.input_audio_transcription.completed',{item_id:'driver',transcript:'请准备回信'})
  event('response.created',{response:{id:'first'}})
  const result=once(link,'results')
  link.emit('calls',[{name:'game_mail',response_id:'first',call_id:'letter',arguments:JSON.stringify({action:'preview'})}])
  const [[{value}]]=await result
  const body=value.verbatim
  const split=Math.floor(body.length/2)
  for(const [response_id,text] of [['first',body.slice(0,split)],['second',body.slice(split)]]){
    if(response_id==='second')event('response.created',{response:{id:response_id}})
    event('response.text.done',{response_id,text})
    event('response.output_audio.delta',{response_id,delta:'PAtWDA=='})
    assert.ok(voice.playback(response_id,'start'))
    assert.ok(voice.playback(response_id,'audible'))
    event('response.output_audio.done',{response_id})
    event('response.done',{response_id})
    assert.ok(!ride.mailbox.sent)
    assert.ok([...voice.active.readings.values()].some(r=>r.pending))
    assert.ok(voice.playback(response_id,'finish'))
  }
  assert.ok([...voice.active.readings.values()].every(r=>!r.pending))
  assert.equal(ride.mailbox.draft,body)
  assert.ok(!ride.mailbox.sent)
})
