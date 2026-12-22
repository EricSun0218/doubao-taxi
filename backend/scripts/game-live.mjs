import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { join } from 'node:path'
import { mkdirSync,writeFileSync,existsSync } from 'node:fs'
import WebSocket from 'ws'
import { serve } from '../src/server.mjs'
import { phrase } from './lab.mjs'
import { stamp } from './build-id.mjs'
import { evidenceRoot } from './voice-corpus.mjs'
import { replay } from '../src/trace.mjs'
import {trip} from '../src/fares.mjs'

export const orders={
  [trip.id]:[
    '豆包，后座温度设成二十四度，音乐音量减小两格。',
    '再低一度。',
    '顺路找两家咖啡店，要有车位，到店还营业，绕路五分钟以内。只比较一下，先不要改路线。',
    '选第二家，加到途经点，终点不变。',
    '副驾驶车窗开一条缝，打开大灯，音量调到六，主驾空调二十二度。',
    '查一下青湾镇的天气，再把路线设置成避开高速。',
    '把副驾驶的车窗关上，音乐暂停。',
    '请打开副驾驶座椅通风，后排的空调调到二十三度。',
    '帮我整理三条本地科技新闻，每条带上消息来源。',
    '换到广播，音量设到四。',
    '到青湾站之前，加一个途经点，风车广场。'
  ]
}
const waitFor=async(test,timeout,label)=>{
  const end=performance.now()+timeout
  while(performance.now()<end){
    const ready=test()
    if(ready)return ready
    await delay(20)
  }
  throw Error('timeout_'+label)
}
export async function game(server,fare,{onTurn=()=>{}}={}){
  const log={...stamp(),synthetic:true,fare,time:new Date().toISOString(),checks:[],requests:[],turns:[],trace:[],notices:[],receipts:[],samples:[]}
  const check=(key,value)=>log.checks.push({key,ok:!!value})
  const ws=new WebSocket(server.url.replace('http:','ws:')+'/ride',{origin:server.url})
  const send=data=>{if(ws.readyState===1)ws.send(JSON.stringify(data))}
  const sinks=new Map()
  let inputEnd,frames,started=false,state,card,pose,fault=null,pcm,position=0,pulse,lastSample=-5
  const pushRequest=()=>{
    if(!card||log.requests.some(c=>c.index===card.index)||card.index>=card.total)return
    log.requests.push({index:card.index,text:card.request})
  }
  ws.on('error',()=>{fault='game_socket'})
  ws.on('message',data=>{
    const e=JSON.parse(data)
    if(e.type==='session') {
      log.trace.push(...e.trace)
      state=e.state
      card=e.fare
      pushRequest()
    }
    if(e.type==='trace')log.trace.push({...e.event,clientMs:Math.round(performance.now())})
    if(e.type==='started')started=true
    if(e.type==='error')fault=e.code
    if(e.type==='state')state=e.state
    if(e.type==='fare'){card=e.fare;pushRequest()}
    if(e.type==='drive'||e.type==='route'){
      pose=e.pose
      if(pose.elapsed-lastSample>=5){
        lastSample=pose.elapsed
        log.samples.push({s:Math.round(lastSample),meters:Math.round(pose.odometer),generation:pose.generation,parked:pose.parked})
      }
    }
    if(e.type==='evidence')log.notices.push({kind:e.notice.kind,rev:e.notice.rev,items:e.notice.items})
    if(e.type!=='voice')return
    const f=e.frame
    if(f.type==='fault')fault=f.code
    if(f.type==='disconnected')fault??='speech_disconnected'
    if(f.type==='clear'){
      for(const sink of sinks.values())clearTimeout(sink.timer)
      sinks.clear()
    }
    if(f.type==='audio'){
      const buffer=Buffer.from(f.pcm,'base64')
      if(!sinks.has(f.id)){
        const start=performance.now()
        send({type:'playback',id:f.id,phase:'start'})
        sinks.set(f.id,{firstMs:Math.round(start),end:start,bytes:0,peak:0})
      }
      const sink=sinks.get(f.id)
      sink.end=Math.max(sink.end,performance.now())+buffer.length/48
      sink.bytes+=buffer.length
      for(let i=0;i<buffer.length;i+=2)sink.peak=Math.max(sink.peak,Math.abs(buffer.readInt16LE(i)))
    }
    if(f.type==='done'&&sinks.has(f.id)){
      const sink=sinks.get(f.id)
      sink.timer=setTimeout(()=>{
        if(!sinks.has(f.id))return
        send({type:'playback',id:f.id,phase:'finish'})
        log.receipts.push({id:f.id,firstMs:sink.firstMs,turn:f.turn,peak:sink.peak,bytes:sink.bytes,announcement:f.announcement,kind:f.kind,text:f.text,pending:f.pending})
        sinks.delete(f.id)
      },Math.max(0,sink.end-performance.now()))
    }
    if(f.type!=='audio'&&f.type!=='partial')frames?.push(f)
  })
  const until=(test,limit,code)=>waitFor(()=>{
    if(fault)throw Error(fault)
    if(ws.readyState!==1)throw Error('game_socket')
    return test()
  },limit,code)
  try{
    await once(ws,'open')
    send({type:'hello'})
    await until(()=>card&&state&&pose,5000,'hello')
    check('initial',!card.started&&!card.done&&!card.index&&state.navigation.destination===card.destination)
    const samples=await Promise.all(orders[fare].map(p=>phrase(p)))
    send({type:'start'})
    await until(()=>started,95000,'voice_start')
    const quiet=Buffer.alloc(640)
    let next=performance.now()
    const pump=()=>{
      if(ws.readyState!==1)return
      next+=20
      pulse=setTimeout(pump,Math.max(1,Math.round(next-performance.now())))
      if(!pcm)return ws.send(quiet)
      const chunk=pcm.subarray(position,position+640)
      ws.send(chunk.length===640?chunk:Buffer.concat([chunk,Buffer.alloc(640-chunk.length)]))
      position+=640
      if(position>=pcm.length){
        inputEnd=Math.round(performance.now())
        pcm=null
      }
    }
    pump()
    await delay(360)
    for(const [i,sample] of samples.entries()){
      frames=[]
      const offset=log.trace.length
      const n=log.receipts.length
      const before=pose.odometer
      inputEnd=null
      position=0
      pcm=sample
      try{
        await until(()=>card.index===i+1&&log.receipts.slice(n).some(r=>!r.announcement&&!r.pending||r.kind==='correction'||r.announcement&&['compare','news'].includes(trip.cards[i]))
          &&(!['compare','news'].includes(trip.cards[i])||log.receipts.slice(n).some(r=>r.announcement&&r.kind!=='correction')),72000,'card_'+i)
        check('voice-card-'+i,card.completed[i].turn>1&&log.receipts.slice(n).every(r=>r.peak>40&&r.bytes>500))
        if(i===0)check('driver-only-direct',!log.trace.some(e=>e.type==='deepseek.request'))
        if(trip.cards[i]==='cooler')check('rear-only',state.vehicle.rearTemp===23&&state.vehicle.acTemp===25&&state.vehicle.passengerTemp===25)
        if(trip.cards[i]==='compare')check('read-only-previews',!state.navigation.waypoints.length&&log.notices.at(-1)?.items?.length===2)
        if(trip.cards[i]==='choose')check('selected-second',state.navigation.waypoints[0]===log.notices.at(-1).items[1].name)
        if(trip.cards[i]==='news')check('source-attribution',log.notices.at(-1)?.items?.every(b=>b.source&&b.at))
      }finally{
        log.turns.push({i,inputEnd,input:orders[fare][i],asr:frames.find(f=>f.type==='transcript')?.text,
          replies:log.receipts.slice(n).map(r=>r.text),calls:log.trace.slice(offset).filter(e=>e.type==='tool.result').map(e=>[e.name,e.ok]),
          index:card.index,checks:card.checks,moved:Math.round((pose.odometer-before)*10)/10})
      }
      onTurn(log.turns.at(-1))
      await delay(350)
    }
    const end=pose.odometer
    await until(()=>card.done&&pose.odometer>end+5,9000,'cruising')
    check('cruising',!pose.parked&&state.navigation.destination===card.destination&&state.navigation.status==='navigating')
    check('all-requests',card.completed.length===orders[fare].length)
    check('trip-in-motion',pose.odometer>100&&log.turns.some(t=>t.moved>5))
    const events=type=>log.trace.filter(e=>e.type===type)
    const submitted=events('provider.receipt')
    check('handoffs-current',!events('provider.rejected').length&&!events('provider.execution_failed').length)
    check('delivery-confirmed',submitted.length>0&&!events('provider.receipt_failed').length&&
      submitted.every((sent,i)=>{
        const match=e=>e.turn===sent.turn&&e.seq>sent.seq&&(!submitted[i+1]||e.seq<submitted[i+1].seq)
        return events('provider.receipt_ack').some(match)&&events('provider.receipt_voice').some(match)&&
          log.receipts.some(r=>r.turn===sent.turn&&!r.pending&&!r.announcement&&r.bytes>500&&r.peak>40)
      }))
    check('background-results',events('task.completed').length===2&&['咖啡店','新闻'].every(kind=>
      log.receipts.filter(r=>r.announcement&&r.kind===kind&&r.bytes>500&&r.peak>40).length===1))
    check('trace-matches',replay({events:log.trace}).state.navigation==='navigating')
    check('waypoint',state.navigation.waypoints.length>0||log.trace.some(e=>e.type==='drive.passed'))
  }catch(e){log.error=/^[a-z_0-9]+$/.test(e.message)?e.message:'game_test_failed'}
  finally{
    clearTimeout(pulse)
    for(const s of sinks.values())clearTimeout(s.timer)
    send({type:'leave'})
    if(ws.readyState===1)await once(ws,'close').catch(()=>{})
    log.result={index:card?.index,done:card?.done,elapsed:pose?.elapsed,meters:pose?.odometer}
    log.passed=!log.error&&log.checks.every(c=>c.ok)&&!!card?.done
  }
  return log
}

if(import.meta.main){
  const [name='game-codex-'+Date.now(),match='.']=process.argv.slice(2)
  if(!/^game-[a-z0-9-]+$/.test(name))throw Error('invalid_test')
  const dir=join(evidenceRoot,name)
  mkdirSync(dir,{recursive:true})
  const server=await serve({port:0,persistent:false})
  try{
    const summary=[]
    for(const fare of Object.keys(orders).filter(f=>new RegExp(match).test(f))){
      const path=join(dir,fare+'.json')
      if(existsSync(path))throw Error('run_id_in_use')
      const result=await game(server,fare,{onTurn:({i,index,calls})=>console.log(trip.cards[i],index,calls.map(([name])=>name).join(' '))})
      writeFileSync(path,JSON.stringify(result))
      summary.push({id:fare,passed:result.passed,error:result.error,failed:result.checks.filter(x=>!x.ok).map(x=>x.key)})
      writeFileSync(join(dir,'summary.json'),JSON.stringify(summary,null,2))
      console.log(fare,result.passed,result.error,result.result)
    }
    if(!summary.length||summary.some(e=>!e.passed))process.exitCode=1
  }finally{await server.close()}
}
