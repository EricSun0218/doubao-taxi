import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {PoseStream,loopPath,wrap,maneuver,level} from '../src/motion.mjs'
import {Sound} from '../src/sound.mjs'
import {labBody} from '../src/study.mjs'
import {trafficLoops} from '../../backend/src/assets.mjs'
import {e,html} from '../src/icons.mjs'

function capture(rate,target=16000){
  let Source
  const packets=[]
  class AudioWorkletProcessor {
    port={postMessage:({pcm,rms})=>packets.push({pcm:new Int16Array(pcm),rms})}
  }
  runInNewContext(readFileSync(new URL('../public/capture.js',import.meta.url),'utf8'),{AudioWorkletProcessor,sampleRate:rate,
    registerProcessor(name,processor){assert.equal(name,'taxi-input');Source=processor}})
  const mic=new Source({processorOptions:{rate:target}})
  return {packets,feed:(...channels)=>mic.process([channels])}
}
test('WebRTC output uses 20 ms packets at 24 kHz without dropping the leading edge',()=>{
  const {feed,packets}=capture(24000,24000)
  const input=Float32Array.from({length:24000},(_,i)=>i===0?1:Math.sin(i*.08)*.4)
  for(let offset=0;offset<input.length;offset+=128)feed(input.subarray(offset,offset+128))
  assert.equal(packets.length,50)
  for(const p of packets){
    const rms=Math.sqrt(p.pcm.reduce((n,x)=>n+(x/32768)**2,0)/p.pcm.length)
    assert.ok(Math.abs(rms-p.rms)<.00005)
  }
  assert.ok(packets.every(p=>p.pcm.length===480))
  assert.equal(packets[0].pcm[0],32767)
  assert.ok(Math.abs(packets[49].pcm[479]/32768-input.at(-1))<.00005)
})
for(const hz of [16000,44100,48000,96000]){
  test('Worklet downmix '+hz+' Hz, no dropped samples across arbitrary audio quanta',()=>{
    const {feed,packets}=capture(hz)
    for(let offset=0;offset<2*hz;offset+=128){
      const n=Math.min(128,2*hz-offset)
      assert.equal(feed(new Float32Array(n).fill(.75),new Float32Array(n).fill(-.25)),true)
    }
    assert.equal(packets.length,100)
    assert.ok(packets.every(p=>p.pcm.length===320&&p.pcm.every(n=>n===8192)&&Math.abs(p.rms-.25)<1e-6))
  })
}
test('Worklet clips input with correct signed 16-bit boundaries, including empty input',()=>{
  const {feed,packets}=capture(48000)
  feed()
  feed(new Float32Array(960).fill(-2))
  feed(new Float32Array(960).fill(2))
  assert.equal(packets.length,2)
  assert.equal(packets[0].pcm[0],-32768)
  assert.equal(packets[1].pcm[319],32767)
})

function speaker(rate=48000){
  const events=[],states=[]
  const s=new Sound({onSpeak:(on,pending)=>states.push([on,!!pending])})
  let Speaker
  const scope={AudioWorkletProcessor:class{port={postMessage:data=>{events.push(data);s.playout(data)}}},
    sampleRate:rate,currentFrame:0,registerProcessor:(name,P)=>{assert.equal(name,'taxi-output');Speaker=P}}
  runInNewContext(readFileSync(new URL('../public/playout.js',import.meta.url),'utf8'),scope)
  const player=s.player=new Speaker()
  function post(type,id,samples){
    if(type==='pcm'&&samples.length&&!s.sinks.has(id))s.playout({id,phase:'queued'})
    player.port.onmessage({data:{type,id,pcm:samples?.buffer}})
    if(type==='clear')s.clear()
  }
  function render(length){
    const out=new Float32Array(length)
    for(let i=0;i<length;i+=128){
      const data=out.subarray(i,i+128)
      player.process([],[[data]])
      scope.currentFrame+=data.length
    }
    return out
  }
  return {s,states,events,post,render}
}
for(const initial of ['running','suspended']){
  test('Opening music is queued before microphone access with audio '+initial,async t=>{
    const starts=[],requests=[],notices=[]
    let resumes=0,stops=0
    const audioParam=()=>({cancelScheduledValues(){},setTargetAtTime(value){this.value=value}})
    const node=()=>({connect(next){return next},disconnect(){}})
    const old=globalThis.AudioContext
    t.after(()=>{if(old)globalThis.AudioContext=old;else delete globalThis.AudioContext})
    globalThis.AudioContext=class{
      state=initial
      currentTime=0
      destination={}
      createGain(){return {...node(),gain:audioParam()}}
      createBiquadFilter(){return {...node(),frequency:audioParam()}}
      createBufferSource(){return {...node(),start(...args){starts.push(args)},stop(){stops++}}}
      async decodeAudioData(){return {duration:120}}
      async resume(){resumes++;this.state='running'}
    }
    t.mock.method(globalThis,'fetch',async url=>{
      requests.push(url)
      return new Response(new Uint8Array([1,2,3]))
    })
    const s=new Sound({notify:msg=>notices.push(msg),onLevel(){},onSpeak(){}})
    const m={playing:true,muted:false,volume:5,source:'usb',track:{id:'letters'}}
    await Promise.all([s.update(m),s.update({...m})])
    assert.deepEqual(requests,['/music/letters.ogg'])
    assert.deepEqual(starts,[[0,0]])
    assert.equal(s.song.loop,true)
    assert.ok(s.music.gain.value>0)
    assert.equal(s.ctx.state,initial)
    assert.equal(s.armed,false)
    assert.equal(s.stream,undefined)
    assert.equal(s.loaded,undefined)
    await s.resumeMusic()
    await s.resumeMusic()
    assert.equal(s.ctx.state,'running')
    assert.equal(resumes,initial==='running'?0:1)
    s.ctx.currentTime=6
    await s.unlock()
    s.mute()
    await s.update({...m,volume:3})
    assert.equal(stops,0)
    assert.equal(starts.length,1)
    assert.equal(requests.length,1)
    await s.update({...m,playing:false})
    assert.equal(stops,1)
    assert.equal(s.music.gain.value,0)
    await s.update(m)
    assert.deepEqual(starts,[[0,0],[0,6]])
    s.park()
    assert.equal(stops,2)
    assert.deepEqual(notices,[])
  })
}
test('Microphone, assistant playback and interruptions never change music gain',async()=>{
  const {s,post,render}=speaker()
  const levels=[]
  const audioParam=()=>({cancelScheduledValues(){},setTargetAtTime(value){this.value=value}})
  s.ctx={currentTime:0}
  s.music={gain:audioParam()}
  s.voice={gain:audioParam()}
  s.radio={frequency:audioParam()}
  s.stream={}
  s.onLevel=()=>{}
  const state={playing:true,volume:6,muted:false,source:'music'}
  await s.update(state)
  const normal=s.music.gain.value
  assert.ok(normal>0)
  s.arm(true)
  levels.push(s.music.gain.value)
  post('pcm','one',new Int16Array(9600).fill(8192))
  render(1536)
  assert.equal(s.speaking(),true)
  levels.push(s.music.gain.value)
  await s.update({...state})
  s.setGain('outputVolume',.2)
  assert.equal(s.voice.gain.value,.2)
  levels.push(s.music.gain.value)
  post('clear')
  s.arm(false)
  levels.push(s.music.gain.value)
  assert.deepEqual(levels,[normal,normal,normal,normal])
  await s.update({...state,volume:4})
  assert.ok(s.music.gain.value>0&&s.music.gain.value<normal)
  await s.update({...state,muted:true})
  assert.equal(s.music.gain.value,0)
  await s.update({...state,playing:false})
  assert.equal(s.music.gain.value,0)
  await s.update(state)
  s.setGain('ambience',.32)
  assert.equal(s.music.gain.value,normal/2)
})
test('Interrupted queued audio cannot finish the old response or cancel newer audio',()=>{
  const {s,events,post,render}=speaker()
  post('pcm','before',new Int16Array([111,222]))
  post('end','before')
  post('clear')
  post('pcm','after',new Int16Array([-32768,0,32767]))
  post('end','after')
  const played=render(2048)
  assert.equal(played.slice(0,960).some(Boolean),false)
  assert.equal(played[960],-1)
  assert.equal(played[961],-.5)
  assert.equal(played[964],32767/32768)
  assert.deepEqual(events.map(e=>[e.id,e.phase]),[['after','start'],['after','audible'],['after','finish']])
  assert.equal(s.sinks.size,0)
})
for(const rate of [16000,24000,44100,48000,96000]){
  test('Continuous 24 kHz stream has the original duration at '+rate+' Hz',()=>{
    const {events,post,render}=speaker(rate)
    for(let i=0;i<50;i++)post('pcm','v',new Int16Array(480).fill(8192))
    post('end','v')
    const data=render(rate+Math.round(rate*.05))
    assert.equal(data.findIndex(Boolean),Math.round(rate*.02))
    assert.ok(Math.abs(data.filter(v=>v===.25).length-rate)<=1)
    assert.deepEqual(events.map(e=>e.phase),['start','audible','finish'])
    assert.equal(events.at(-1).packets,50)
  })
}
test('Release during an outstanding permission request leaves no open input',async()=>{
  const s=new Sound({onLevel:()=>{}})
  const promise=Promise.withResolvers()
  s.unlock=()=>promise.promise
  const starting=s.listen()
  s.mute()
  promise.resolve()
  assert.equal(await starting,false)
  assert.equal(s.stream,null)
})
test('Delayed motion follows the shorter arc across ±π, reset never interpolates a jump',()=>{
  const sys=new PoseStream()
  const frame={x:0,z:0,elapsed:0,speed:4,odometer:0,remaining:90,yaw:Math.PI-.05}
  sys.add(frame,10)
  sys.add({...frame,x:1,yaw:-Math.PI+.05},110)
  const p=sys.sample(165)
  assert.equal(p.x,.5)
  assert.ok(Math.abs(wrap(p.yaw-Math.PI))<1e-6)
  sys.add({...frame,x:50},130)
  assert.equal(sys.sample(211).x,50)
  assert.equal(sys.frames.length,1)
})
test('Traffic circuits close without a seam and turn instructions are handed correctly',()=>{
  const lanes=trafficLoops()
  assert.ok(lanes.length>=15)
  for(const {lane} of lanes){
    const path=loopPath(lane)
    const p=path.sample(0),q=path.sample(path.length-.01)
    assert.ok(Math.hypot(q.x-p.x,q.z-p.z)<.02)
    assert.ok(path.locate(p.x,p.z)<.01)
  }
  const pose={x:0,z:-4,yaw:0,distance:4,remaining:17}
  for(const side of [1,-1]){
    const cue=maneuver([[0,0],[0,-9],[side*12,-9]],pose)
    assert.deepEqual(cue,{dir:side>0?'right':'left',distance:5})
  }
  assert.equal(level(1),1)
  assert.equal(level(15),.15)
  assert.equal(level('tilt'),.075)
})
test('Lab separates rejected handoffs from executed tools and shows the latest microphone status',()=>{
  const t={turn:8,source:'voice',changes:[],tasks:[],tools:[],normalize:[],blocking:[],timeline:[
    {type:'provider.bound',mode:'steer',from:5,queryOnly:true,ms:1},
    {type:'provider.rejected',reason:'not_bound',name:'plan_trip',ms:400}]}
  const events=[{type:'voice.connected',provider:'doubao-seeduplex',seq:2,ms:4},
    {type:'voice.input',seq:3,ms:6},{type:'voice.input_issue',stage:'no_transcript',seq:4,ms:8000},
    {type:'provider.rejected',reason:'not_bound',seq:5,ms:9000}]
  const lab={view:{id:'a',events,turns:[t],final:{},ambient:[]},follow:true}
  const out=labBody('lab',{turnText:new Map()},lab)
  for(const text of ['另有 1 次请求未进入工具','续接第 5 轮的查询','没有关联到本轮执行任务','plan_trip · not_bound','语音输入 · 豆包','收到声音，未收到转写'])
    assert.ok(out.includes(text),text)
})
test('Drawer journal escapes speech labels, skips private or historic wording and renders only explicit changes',()=>{
  const message='<img src=x onerror=invalid()>'
  const d={turnText:new Map([[1,{input:message,response:message}]])}
  const t={turn:1,source:'voice',changes:[],timeline:[],tasks:[],tools:[],normalize:[],blocking:[]}
  const lab={view:{id:'a',events:[{type:'turn',seq:1,ms:3}],turns:[t],final:{},ambient:[]},follow:true}
  const visual=labBody('lab',d,lab)
  assert.ok(visual.includes(e(message))&&!visual.includes('<img'))
  assert.ok(!labBody('lab',d,{...lab,id:'prior'}).includes(e(message)))
  t.private=true
  assert.ok(!labBody('lab',d,lab).includes(e(message)))
  let writes=0
  const el={set innerHTML(v){writes++}}
  html(el,visual);html(el,visual)
  assert.equal(writes,1)
})

test('Traffic yields for a crossing taxi, keeps the opposing lane visible and never wraps a finite taxi route',async()=>{
  const {taxiPath,clearance}=await import('../src/traffic.mjs')
  const lane=loopPath([[0,10],[0,-20]],false)
  assert.equal(lane.sample(35).z,-20)
  const taxi={...lane.sample(2),distance:2,speed:4}
  const path=loopPath([[-12,0],[12,0]],false)
  const car={path,cruise:6,dist:0}
  const lead=clearance(car,path.sample(0),taxiPath(taxi,lane))
  assert.ok(lead.lead>5&&lead.lead<=13&&lead.visible)
  const oncoming=loopPath([[-3.7,8],[-3.7,42]],false)
  const nextLane=clearance({...car,path:oncoming},oncoming.sample(0),taxiPath(taxi,lane))
  assert.equal(nextLane.lead,Infinity)
  assert.ok(nextLane.visible)
  const follow=clearance(car,{x:0,z:18,yaw:0},taxiPath(taxi,lane))
  assert.equal(follow.lead,10)
})

test('An acknowledgement and later answer keep one playback id and release the music mix in the gap',()=>{
  const {s,states,events,post,render}=speaker()
  post('pcm','turn',new Int16Array(480).fill(1200))
  render(9600)
  assert.equal(s.speaking(),false)
  assert.equal(s.sinks.size,1)
  assert.deepEqual(states,[[true,false],[false,true]])
  post('pcm','turn',new Int16Array(480).fill(3200))
  post('end','turn')
  render(3600)
  assert.deepEqual(states,[[true,false],[false,true],[true,false],[false,false]])
  assert.deepEqual(events.map(e=>e.phase),['start','audible','pause','resume','finish'])
  assert.equal(s.sinks.size,0)
})

test('A local-only evaluation and a separate failed speech trial cannot look like a full live pass',()=>{
  const tests={count:4,passed:4}
  const local={id:'date',build:'12345678',at:Date.now(),ok:true,version:'v9',backend:tests,client:tests,vendor:tests,
    execution:tests,direct:tests,game:{ok:true,orders:3,cards:11,max:1},media:{},paired:{},
    samples:[{id:'stream-01',ok:false,version:'v9',at:Date.now()}]}
  const output=labBody('scores',{report:{data:{local}}},{})
  assert.match(output,/本地验收通过/)
  assert.match(output,/本次未通过/)
  assert.match(output,/11 张卡/)
  assert.doesNotMatch(output,/历史回归通过/)
})
