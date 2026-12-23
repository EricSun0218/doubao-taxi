// Same source, sink and sample clock as a live call, with an in-process
// synthetic loop. No device, ICE negotiation or provider credentials.
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {MediaBridge} from '../live/media.mjs'
import {VoiceTimeline} from '../../backend/src/voice-timeline.mjs'
const events=[]
let timeline
const bridge=new MediaBridge((name,data)=>{
  if(name==='audio')events.push({peak:data.peak,bytes:Buffer.byteLength(data.data,'base64'),at:performance.now()})
  if(name==='packet')timeline.push(data)
})
let passed=false
try{
  bridge.listen(bridge.track)
  for(const frequency of [392,523]){
    const tone=Buffer.alloc(32000)
    for(let i=0;i<16000;i++)tone.writeInt16LE(Math.round(Math.sin(2*Math.PI*frequency*i/16000)*12000),i*2)
    bridge.append(tone)
    bridge.append(Buffer.alloc(16000))
  }
  const start=performance.now()
  bridge.start()
  await delay(3250)
  const loud=events.filter(e=>e.peak>1500)
  assert.equal(loud.length,100,'two one-second tones')
  assert.ok(events.every(e=>e.bytes===960&&e.peak<=12000))
  assert.ok(Math.abs((loud.at(-1).at-start)-2500)<300,'PCM sample clock drifted')
  assert.equal(bridge.pending.length,0)
  assert.equal(bridge.queued,0)
  const end=events.length
  await delay(400)
  assert.ok(events.length>end&&events.slice(end).every(e=>!e.peak),'idle frames remain silent')
  bridge.append(Buffer.alloc(6400,18))
  for(let i=0;i<120;i++)bridge.append(Buffer.alloc(640))
  assert.equal(bridge.queued,6400+38400)
  bridge.append(Buffer.alloc(640,17))
  assert.equal(bridge.queued,6400+38400+640)
  const sent=[]
  bridge.channel={readyState:'open',send:s=>sent.push(JSON.parse(s))}
  const receipts=[]
  timeline=new VoiceTimeline({ch:{peer:bridge},receivedContext:p=>receipts.push([p.delegation_item_id,p.start_ms])},{})
  const append=async(id,kind,content)=>{
    await timeline.update({kind,content,delegationId:id})
    const parts=sent.splice(0)
    assert.ok(parts.length)
    for(const [index,p] of parts.entries()){
      assert.equal(p.type,id?'delegation.context.append':'session.context.append')
      assert.equal(p.delegation_item_id,id)
      assert.equal(p.channel,kind==='result'&&index===parts.length-1?'speakable':undefined)
      assert.ok(Buffer.byteLength(p.content[0].text)<=500)
    }
    assert.equal(parts.map(p=>p.content[0].text).join(''),content)
    return parts
  }
  const ack=(id,start_ms)=>bridge.packet({type:'delegation.context.appended',delegation_item_id:id,start_ms})
  const words='测试乘客🌊'.repeat(120)
  const progress=await append('active','progress',words)
  const result=await append('active','result',words)
  assert.ok(progress.length>=3&&result.length>=3)
  const second=await append('other','result','湾'.repeat(165)+'🌊。')
  assert.equal(second.length,2)
  assert.ok(Buffer.byteLength(second.at(-1).content[0].text)>490)
  ack('other',10)
  for(let i=0;i<progress.length;i++)ack('active',20+i)
  assert.deepEqual(receipts,[])
  ack('other',40)
  for(let i=1;i<result.length;i++)ack('active',50+i)
  assert.deepEqual(receipts,[['other',40]])
  ack('active',70)
  ack('active',71)
  assert.deepEqual(receipts,[['other',40],['active',70]])
  assert.equal(timeline.acknowledgements.length,0)
  assert.equal(bridge.appends.size,0)
  const facts=JSON.stringify({所经地点:words,最新导航:'仅预览，未出发'})
  assert.ok((await append(undefined,'progress',facts)).length>=3)
  assert.ok((await append(undefined,'result',facts)).length>=3)
  const skipped={kind:'progress',delegationId:'short',content:' '}
  assert.equal((await timeline.update(skipped)).accepted,false)
  bridge.channel.readyState='closed'
  await assert.rejects(timeline.update({...skipped,content:'通信故障'}),/codex_disconnected/)
  assert.equal(timeline.acknowledgements.length,0)
  bridge.channel.readyState='open'
  assert.equal((await append('short','result','a'.repeat(500))).length,1)
  ack('short',80)
  assert.deepEqual(receipts.at(-1),['short',80])
  assert.equal(bridge.appends.size,0)
  console.log('Native WebRTC local loop OK',loud.length,'tone frames,',events.length,'total, 480 samples per packet')
  passed=true
}finally{
  timeline?.close()
  bridge.close()
  await delay(35)
  if(passed)process.exit(0)
}
