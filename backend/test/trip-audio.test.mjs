// Local end-to-end media test. Only the remote model and the audio device
// are simulated. The WebSocket, ride worker, both worklets and DSH are real.
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {MessageChannel} from 'node:worker_threads'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
import test from 'node:test'
import WebSocket from 'ws'
import {serve} from '../src/server.mjs'
import {CodexLink} from '../src/codex-live.mjs'
import {trip,passengers} from '../src/fares.mjs'
import {LocalChannel,tasks} from './trip-inputs.mjs'
import {simulatedResearch} from './support.mjs'

const script=name=>readFileSync(new URL('../../web/public/'+name+'.js',import.meta.url),'utf8')
async function until(check,reason){
  const limit=performance.now()+4500
  while(!check()){
    if(performance.now()>limit)throw Error('Missing '+reason)
    await delay(5)
  }
}
function worklet(t,name,rate){
  const {port1,port2}=new MessageChannel()
  t.after(()=>{port1.close();port2.close()})
  let Worklet
  const context={currentFrame:0,sampleRate:rate,registerProcessor:(_,processor)=>{Worklet=processor},
    AudioWorkletProcessor:class{port=port1}}
  runInNewContext(script(name),context)
  const node=new Worklet()
  return {port:port2,render(samples){
    const mixed=new Float32Array(480)
    node.process([[samples]],[[mixed]])
    context.currentFrame+=mixed.length
    return mixed.some(Boolean)
  }}
}
for(const variant of [0,1])test('One loopback ride through the audio worker, all 11 passenger requests, wording '+variant,async t=>{
  const server=await serve({port:0,persistent:false,pickWording:()=>variant})
  t.after(()=>server.close())
  const log=[]
  class Socket extends WebSocket{constructor(url){super(url,{origin:server.url})}}
  const worker={WebSocket:Socket,location:{host:server.host},performance,atob,postMessage:e=>log.push(e)}
  runInNewContext(script('ride-worker'),worker)
  const post=data=>worker.onmessage({data})
  const send=payload=>post({type:'send',payload})
  await until(()=>log.some(e=>e.type==='opened'),'worker')
  send({type:'hello'})
  await until(()=>log.some(e=>e.frame?.type==='session'),'session')
  const hello=log.find(e=>e.frame?.type==='session').frame
  const session=server.sessions.get(hello.resume)
  const {ride,shift,voice}=session
  const ch=new LocalChannel()
  voice.makeLink=()=>new CodexLink(ride,{channel:ch,quietMs:60,timingOverrides:{delegationSettleMs:5}})
  ride.plans.run=simulatedResearch
  const capture=worklet(t,'capture',16000),player=worklet(t,'playout',24000)
  post({type:'media',input:capture.port,output:player.port})
  send({type:'start'})
  await until(()=>log.some(e=>e.frame?.type==='started'),'ready')
  post({type:'arm',value:true})
  let audible=0
  const timer=setInterval(()=>{if(player.render())audible++},3)
  t.after(()=>clearInterval(timer))
  const tone=new Float32Array(320).fill(.04)
  capture.render(tone)
  await until(()=>ch.received===640,'first mic frame')
  assert.equal(hello.passengers.length,3)
  assert.equal(hello.id,ride.journal.id)
  for(const [i,key] of trip.cards.entries()){
    const card=shift.snapshot()
    assert.equal(card.index,i)
    assert.equal(card.total,11)
    assert.equal(card.requester.name,passengers[card.requester.seat].name)
    const start=ride.journal.events.length
    const events=()=>ride.journal.events.slice(start)
    await ch.request(card.request,tasks[key])
    await until(()=>shift.index===i+1,key+' completion')
    await until(()=>events().some(e=>e.type==='playback.finish'&&!e.announcement),key+' playout')
    if(['compare','news'].includes(key))await until(()=>events().some(e=>e.type==='playback.finish'&&e.announcement),key+' announcement')
    const list=events(),first=list.findIndex(e=>e.type==='audio.ready'&&!e.announcement)
    assert.ok(first>=0&&first<list.findIndex(e=>e.type==='tools.ack'))
    assert.ok(list.some(e=>e.type==='playback.audible'&&!e.announcement))
    if(key==='compare')assert.deepEqual(ride.snapshot().navigation.waypoints,[])
    if(key==='choose')assert.equal(ride.snapshot().navigation.waypoints[0],shift.comparison.items[1].name)
    assert.equal(ride.snapshot().navigation.destination,trip.destination)
  }
  assert.ok(audible>0&&ride.driving&&shift.done)
  assert.deepEqual(shift.completed.map(x=>x.id),trip.cards)
  assert.deepEqual(ride.snapshot().navigation.waypoints,[shift.comparison.items[1].name,'风车广场'])
  assert.equal(ride.journal.events.filter(e=>e.type==='task.accepted').length,2)
  assert.equal(log.filter(e=>e.frame?.type==='session').length,1)
  assert.equal(log.filter(e=>e.frame?.type==='error'||e.frame?.frame?.type==='fault').length,0)
  post({type:'arm',value:false})
  capture.render(tone)
  send({type:'mute',value:true})
  await until(()=>!voice.ready,'mute')
  assert.equal(ch.received,640)
  assert.equal(ch.connected,false)
})
