import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {setImmediate as yieldTurn} from 'node:timers/promises'
import {open,invoke,simulatedResearch} from './support.mjs'
import {mountVoice} from '../src/realtime.mjs'

const reminder='温度偏低，请注意保暖。'
const rule={name:'低温提醒',description:'主驾低温提醒',kind:'event',
  trigger:{type:'vehicle_temperature',field:'acTemp',max:19},reminder}

class Wire extends EventEmitter {
  accepted=true
  sent=[]
  async open(){}
  announce(text){
    if(!this.accepted)return false
    this.sent.push(text)
    return true
  }
  mute(){}
  cancel(){}
  close(){this.emit('disconnect')}
}

async function fixture(t){
  const ride=await open(t,{planRun:simulatedResearch})
  const voice=await mountVoice(ride,{makeLink:()=>new Wire(),reconnect:false})
  let now=0
  voice.environment.now=()=>now
  const events=[]
  ride.on('notice',(notice,event)=>{if(event)events.push({notice,event})})
  assert.ok((await invoke(ride,'custom_skill_create',rule,'创建低温提醒')).ok)
  const set=temperature=>invoke(ride,'vehicle_temperature_control',{action:'set',temperature},'调温','tap')
  return {ride,voice,events,set,advance:ms=>{now+=ms}}
}

test('Confirmed crossings retain their service ID. Duplicates before and after reconnect are silent',async t=>{
  const {ride,voice,events,set}=await fixture(t)
  await set(19)
  await set(18)
  assert.equal(events.length,1)
  const {notice,event}=events[0]
  assert.ok(notice.eventId)
  assert.equal(notice.eventId,event.event_id)
  assert.equal(event.data.cockpitId,ride.owner)
  assert.equal(event.data.temperature,19)
  assert.equal(event.data.previousTemperature,25)
  assert.doesNotMatch(JSON.stringify(notice),/cockpitId|trigger|previousTemperature/)
  voice.enqueue(notice,event)
  assert.equal(voice.environment.pending.size,1)
  await voice.connect()
  assert.deepEqual(voice.link.sent,[reminder])
  voice.link.emit('disconnect')
  voice.enqueue(notice,event)
  await voice.connect()
  assert.deepEqual(voice.link.sent,[])
  await set(21)
  await set(19)
  assert.equal(events.length,2)
  assert.notEqual(events[1].event.event_id,notice.eventId)
  assert.deepEqual(voice.link.sent,[reminder])
  const ids=type=>ride.journal.events.filter(e=>e.type===type).map(e=>e.eventId)
  assert.deepEqual(ids('notice.sent'),ids('skill.triggered'))
})

test('A stale temperature notice expires without dropping a trip reminder or an active search result',async t=>{
  const {ride,voice,events,set,advance}=await fixture(t)
  await voice.connect()
  voice.link.emit('disconnect')
  await set(19)
  const {notice,event}=events[0]
  advance(29_999)
  voice.enqueue(notice,event)
  advance(2)
  assert.ok((await invoke(ride,'schedule_reminder',{action:'create',afterSeconds:3,text:'喝水'},'三秒后提醒我喝水')).ok)
  ride.assistant.tick(3)
  const {taskId}=await invoke(ride,'plan_trip',{request:'比较两家咖啡店'},'比较两家咖啡店')
  await ride.plans.manager.wait(taskId)
  const search=ride.plans.status(taskId)
  assert.equal(search.status,'completed')
  await voice.connect()
  assert.deepEqual(voice.link.sent,['行程提醒，喝水。'])
  voice.interrupt()
  voice.pump()
  assert.deepEqual(voice.link.sent,['行程提醒，喝水。',search.content])
  voice.interrupt()
  voice.pump()
  await yieldTurn()
  assert.equal(voice.environment.pending.size,0)
  assert.ok(!voice.link.sent.includes(reminder))
})

test('Temperature announcements wait for the speaker and survive a refused transport send',async t=>{
  const {voice,ride,set}=await fixture(t)
  await voice.connect()
  voice.window.beginTurn('driver')
  await set(19)
  assert.deepEqual(voice.link.sent,[])
  voice.link.accepted=false
  voice.window.endSpeech()
  voice.window.responseDone({turnId:'driver'})
  voice.pump()
  await yieldTurn()
  assert.equal(voice.environment.pending.size,1)
  assert.equal(voice.pendingNotice,null)
  assert.ok(!ride.journal.events.some(e=>e.type==='notice.sent'))
  voice.link.accepted=true
  voice.pump()
  await yieldTurn()
  assert.equal(voice.environment.pending.size,0)
  assert.deepEqual(voice.link.sent,[reminder])
})

test('A muted session resumes a fresh crossing exactly once and a closed session discards the rest',async t=>{
  const {voice,set}=await fixture(t)
  await voice.connect()
  voice.setMuted(true)
  await set(19)
  assert.deepEqual(voice.link.sent,[])
  voice.setMuted(false)
  await yieldTurn()
  assert.deepEqual(voice.link.sent,[reminder])
  await set(20)
  await set(18)
  assert.equal(voice.environment.pending.size,1)
  await voice.close()
  assert.equal(voice.environment.pending.size,0)
  assert.deepEqual(voice.link.sent,[reminder])
})
