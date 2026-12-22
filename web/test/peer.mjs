// Same source, sink and sample clock as a live call, with an in-process
// synthetic loop. No device, ICE negotiation or provider credentials.
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {MediaBridge} from '../live/media.mjs'
const events=[]
const bridge=new MediaBridge((name,data)=>{
  if(name==='audio')events.push({peak:data.peak,bytes:Buffer.byteLength(data.data,'base64'),at:performance.now()})
})
let passed=false
try{
  bridge.listen(bridge.track)
  for(const frequency of [392,523]){
    const tone=Buffer.alloc(32000)
    for(let i=0;i<16000;i++)tone.writeInt16LE(Math.round(Math.sin(2*Math.PI*frequency*i/16000)*12000),i*2)
    bridge.pending.push(tone,Buffer.alloc(16000))
  }
  const start=performance.now()
  bridge.start()
  await delay(3250)
  const loud=events.filter(e=>e.peak>1500)
  assert.equal(loud.length,100,'two one-second tones')
  assert.ok(events.every(e=>e.bytes===960&&e.peak<=12000))
  assert.ok(Math.abs((loud.at(-1).at-start)-2500)<300,'PCM sample clock drifted')
  assert.equal(bridge.pending.length,0)
  const end=events.length
  await delay(400)
  assert.ok(events.length>end&&events.slice(end).every(e=>!e.peak),'idle frames remain silent')
  const sent=[]
  bridge.channel={readyState:'open',send:s=>sent.push(JSON.parse(s))}
  const words='测试乘客🌊'.repeat(120)
  bridge.context({id:'active',text:words,speak:true})
  assert.ok(sent.length>=3&&sent.every(e=>e.type==='delegation.context.append'&&e.channel==='speakable'&&
    e.delegation_item_id==='active'&&Buffer.byteLength(e.content[0].text)<=500))
  assert.equal(sent.map(e=>e.content[0].text).join(''),words)
  bridge.context({text:'仅更新状态',speak:false})
  assert.equal(sent.at(-1).type,'session.context.append')
  assert.equal(sent.at(-1).channel,undefined)
  console.log('Native WebRTC local loop OK',loud.length,'tone frames,',events.length,'total, 480 samples per packet')
  passed=true
}finally{
  bridge.close()
  await delay(35)
  if(passed)process.exit(0)
}
