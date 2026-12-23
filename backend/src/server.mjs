import { assets as gameAssets } from './assets.mjs'
import { stamp } from '../scripts/build-id.mjs'
import { createServer } from 'node:http'
import { setTimeout as pause } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { WebSocketServer, WebSocket } from 'ws'
import { Shift,passengers } from './fares.mjs'
import { deliveryPlaceOf } from './basket.mjs'
import { Profiles } from './profile.mjs'
import { memoryItemsFromDocuments, memoryDeletionChange } from '../vendor/qaa/examples/smart-cockpit/client/src/projections/memory-items.js'
import { QualityStore,metrics } from './quality.mjs'
import { mountVoice,defaultVoiceProvider } from './realtime.mjs'
import { completion,currentModel } from './deepseek.mjs'
import { personas,defaultPersona,personaNames } from './contracts.mjs'
import { releases,inspect,evidenceReport } from './inspection.mjs'

const build=stamp().build
const send=(ws,event)=>{
  if(ws?.readyState===WebSocket.OPEN&&ws.bufferedAmount<2*1024*1024)ws.send(JSON.stringify(event))
}
const portFromEnv=()=>Number(process.env.TAXI_PORT||4178)
const address='127.0.0.1'

// The steering lane extends beyond the itinerary for continuous driving.
// Only the navigation service determines what belongs on a route map.
const routePoints=route=>route?.legs.flatMap(leg=>leg.points||[])||[]
const mapPreview=p=>p?{name:p.destination,points:routePoints(p.route)}:null
export function dashboard(state) {
  const {vehicle,weather,version,music:m,navigation:n,flashbuy:f}=state
  const track=t=>t?{title:t.title,artist:t.artist,id:t.id}:null
  return {version,vehicle,weather,music:{volume:m.volume,muted:m.muted,playing:m.playing,
      track:track(m.playlist[m.currentIndex]),catalog:m.playlist.map(track),source:m.source,favorites:m.favoriteIds,results:m.results.slice(0,6).map(track)},
    navigation:{status:n.status,destination:n.destination,waypoints:n.waypoints,strategy:n.strategy,
      favorites:Object.values(n.favorites).filter(Boolean).map(({label,name})=>({label,name})),
      muted:n.voice.muted,broadcast:n.voice.broadcastMode,view:n.viewMode,meters:n.route?.distance,points:routePoints(n.route)},
    order:{status:f.status,deliveryPlace:deliveryPlaceOf(f.status==='awaiting_confirm'?f.preview:f.order),
      preview:f.status==='awaiting_confirm'&&f.preview?{total:f.preview.total,fee:f.preview.deliveryFee,
        items:f.preview.items.map(i=>({name:i.name,quantity:i.quantity}))}:null,
      purchased:(f.order?.items||[]).map(i=>({name:i.name,quantity:i.quantity})),
      items:f.items.slice(0,6).map(i=>({id:i.id,name:i.name,price:i.price})),total:f.order?.total||f.total}}
}
class LocalSession {
  token=randomUUID()
  active=false
  lastTick=performance.now()
  chain=Promise.resolve()
  jobs=new Map()
  constructor(server,driver){
    this.server=server
    this.driver=driver
  }
  async open(voice,persona){
    const {server}=this
    this.shift=await Shift.open({driver:this.driver,profiles:server.profiles,mailRequest:server.mailRequest,
      revision:server.quality.revision(server.quality.choose(this.driver)),persona:Object.hasOwn(personas,persona)?persona:defaultPersona})
    const {ride}=this.shift
    this.ride=ride
    ride.driving=false
    this.voice=await mountVoice(ride,{...server.voiceOptions,voice})
    this.voice.on('frame',e=>{
      if(e.type==='audio')this.push('voice',{frame:{type:e.type,id:e.id,pcm:e.pcm.toString('base64')}})
      else this.push('voice',{frame:e})
    })
    ride.mailbox.on('change',change=>this.push('mailbox',{change,mailbox:ride.mailbox.snapshot()}))
    const refreshProfile=()=>this.details().catch(()=>this.error('load_preferences_failed'))
    this.unsubscribeMemory=ride.profiles.memory.subscribe(({ownerId,source})=>{
      if(ownerId!==ride.owner||!source)return
      refreshProfile()
      if(this.voice.ready)this.voice.syncStatus()
    })
    ride.on('committed',({names})=>{if(names.includes('food_preference'))refreshProfile()})
    this.shift.drive.on('change',()=>{
      if(!this.shift.started)ride.driving=false
      this.route()
    })
    ride.on('preview',preview=>this.push('preview',mapPreview(preview)))
    ride.on('state',state=>this.push('state',{state:dashboard(state)}))
    ride.on('vehicle.sound',action=>this.push('vehicle.sound',{action}))
    ride.on('activity',activity=>{
      this.push('activity',{activity})
      if(activity.status==='skills_changed')this.details().catch(()=>this.error('load_skills_failed'))
    })
    ride.on('notice',notice=>this.push('evidence',{notice}))
    ride.on('sleep',()=>{
      this.push('voice',{frame:{type:'sleep'}})
      this.voice.setMuted(true)
    })
    ride.journal.on('event',event=>{
      this.push('trace',{event})
      if(this.active&&(['voice.input_signal','voice.sleep','voice.mute','voice.fault','voice.disconnected',
        'provider.rejected','voice.input_issue','voice.stall','task.failed','audio.interrupt','mail.heard',
        'voice.waiting','notice.confirmed','notice.deferred'].includes(event.type)||event.type==='tool.result'&&event.name==='game_mail'))
        server.quality.save(ride.journal,ride.version)
      if(event.type.startsWith('task.')||event.type==='planner.tool'){
        const info=ride.plans.status(event.id)
        if(info){
          this.jobs.set(event.id,info)
          this.push('job',{job:info})
        }
      }
      if(['response.done','deepseek.usage','tool.result','task.completed','task.failed'].includes(event.type))
        this.push('metrics',{values:metrics(ride.journal.events)})
    })
    this.inMotion=ride.driving
    this.timer=setInterval(()=>{
      const now=performance.now(),dt=Math.min((now-this.lastTick)/1000,.3)
      this.lastTick=now
      if(!this.socket)return
      if(this.active)ride.mailbox.tick(dt)
      if(!this.shift.started)return
      const pose=this.shift.tick(dt)
      if(!pose.parked||!this.parked)this.push('drive',{pose})
      this.parked=pose.parked
      if(this.inMotion!==ride.driving){
        this.inMotion=ride.driving
        if(this.voice.ready)this.voice.sync().catch(()=>this.error('status_sync_failed'))
      }
    },70)
  }
  push(type,data={}){send(this.socket,{type,...data})}
  error(code){this.push('error',{code})}
  route(){
    const d=this.shift.drive
    this.push('route',{pose:d.frame(),lane:d.path?d.lane:[],preview:mapPreview(this.ride.preview)})
  }
  async attach(socket,resumed){
    if(this.closed||this.socket)throw Error('session_unavailable')
    clearTimeout(this.expiry)
    this.socket=socket
    if(resumed){this.boarding=false;this.depart()}
    this.lease=new AbortController()
    const {ride,voice}=this
    this.push('session',{resume:this.token,resumed,active:this.active,id:ride.journal.id,
      model:currentModel(),...voice.profile(),muted:voice.muted,connected:!!voice.inputReady,
      version:ride.version,passengers,personaNames,
      fare:this.shift.fare,mailbox:ride.mailbox.snapshot(),awaitingConsent:ride.currentQuote(ride.permission?.id),state:dashboard(ride.snapshot()),trace:ride.journal.events.slice(-120),
      jobs:[...this.jobs.values()].slice(-8),placeSearch:ride.placeSearch,metrics:metrics(ride.journal.events)})
    this.route()
    await this.details()
    this.report()
  }
  report(){
    const {server}=this
    this.push('report',{data:server.report(),versions:[...releases(),...server.quality.revisions()],...server.quality.report()})
  }
  async details(){
    const {ride}=this
    const skills=await ride.service.listSkills(ride.owner)
    const memories=memoryItemsFromDocuments(ride.profiles.documents(this.driver))
      .map(({scope,scopeLabel,text,revision,lineIndex})=>({scope,scopeLabel,content:text,revision,lineIndex}))
    this.push('details',{food:ride.profiles.food(this.driver),skills,memories,summaries:ride.profiles.summaryInfo(this.driver)})
  }
  async removeMemory({kind,scope,revision,lineIndex}){
    const {ride}=this
    const documents=ride.profiles.documents(this.driver)
    const doc=documents.find(m=>m.scope===scope&&m.editable&&m.revision===revision)
    const single=kind==='forgetMemoryItem'
    let ok=false
    try{
      if(doc?.content){
        const item=single&&memoryItemsFromDocuments([doc]).find(m=>m.lineIndex===lineIndex)
        if(!single||item){
          const change=single?memoryDeletionChange(documents,item):
            {document:scope,expectedRevision:revision,edits:[{old_text:doc.content,new_text:''}]}
          const edit=await ride.profiles.memory.apply(ride.owner,[change],{source:'gateway-memory-api',sessionId:ride.id})
          ok=!!edit.changed
        }
      }
    }catch{
      // An outdated selection must never be reapplied to the refreshed list.
    }
    if(ok)ride.journal.record('memory.changed',{scope,action:'replace',source:'tap',single})
    this.push('tap.result',{ok,content:ok?'已更新司机记忆。':'未能删除，请刷新后重新选择。'})
    if(!ok)await this.details()
  }
  depart(){
    if(!this.active||this.shift.started||this.boarding||this.awaitingAudio)return
    this.shift.start()
    this.ride.journal.record('drive.departed')
  }
  async start(signal,boarding){
    const {voice}=this
    clearTimeout(voice.retry)
    voice.setMuted(false)
    for(let attempt=0;!voice.ready;attempt++){
      if(this.closed||signal.aborted)return
      try{await voice.connect()}
      catch(error){
        if(this.closed||signal.aborted||voice.muted)return
        const capacity=error.message==='speech_provider_45000292'
        if(attempt>=(capacity?1:2)||(!capacity&&!/^speech_(?:connect_failed|timeout|closed|network)$/.test(error.message)))throw error
        const delay=capacity?65000:650*(attempt+1)
        voice.record('voice.retry',{delay,attempt:attempt+1,stage:'handshake'})
        voice.event('retry',{delay,stage:'handshake'})
        await pause(delay,undefined,{signal}).catch(e=>{if(e.name!=='AbortError')throw e})
      }
    }
    if(this.closed||signal.aborted||voice.muted||!voice.ready)return
    // The browser can speak during pickup. Start the physical trip only
    // after boarding AND the first frame has reached the voice connection.
    if(!this.shift.started){
      this.active=true
      this.boarding=boarding===true
      this.awaitingAudio=typeof boarding==='boolean'
      this.depart()
    }
    this.push('started')
  }
  async action(data){
    if(!data || typeof data.type!=='string')return this.error('invalid_action')
    const {voice,ride,server}=this
    switch(data.type){
      case 'start':{
        this.opening=new AbortController()
        try{await this.start(AbortSignal.any([this.lease.signal,this.opening.signal]),data.boarding)}
        finally{this.opening=null}
        break
      }
      case 'boarded':this.boarding=false;this.depart();break
      case 'mute':if(typeof data.value==='boolean')voice.setMuted(data.value);break
      case 'repairVoice':
        if(voice.ready&&!voice.muted){
          voice.event('disconnected',{reason:'manual_retry'})
          await voice.reopen()
        }
        break
      case 'interrupt':voice.interrupt();break
      case 'config':await voice.configure({persona:data.persona,provider:data.provider,voice:data.voice});break
      case 'mail.read':ride.mailbox.read();break
      case 'mail.retry':void ride.mailbox.retry();break
      case 'mail.edit':ride.mailbox.manualEdit(data.body);break
      case 'mail.draft':{
        void ride.mailbox.compose().then(result=>{
          if(!this.closed&&!result.ok&&result.code!=='mail_cancelled')this.push('mail.result',{ok:false,content:result.content})
        })
        break
      }
      case 'mail.send':{
        const result=ride.mailbox.send(data.body)
        this.push('mail.result',{ok:result.ok,content:result.content})
        break
      }
      case 'tap':{
        const operations={
          stopCharging:['vehicle_charging_control',{action:'stop'}],
          seatPosition:['vehicle_seat_position',{seat:data.seat,action:data.action}],
          seatHeat:['vehicle_comfort_control',{target:'seat_heater',seat:data.seat,action:'set',level:data.value}],
          seatCool:['vehicle_comfort_control',{target:'seat_cooler',seat:data.seat,action:'set',level:data.value}],
          temperature:['vehicle_temperature_control',{action:'set',zone:data.zone||'driver',temperature:data.value}],
          strategy:['navigation_set_route_strategy',{strategy:data.value}],
          volume:['music_volume_control',{action:'set',volume:data.value}],
          forget:['food_preference',{action:'forget'}],
          delete:['custom_skill_delete',{name:data.name}]
        }
        if(data.kind==='forgetSummaries'){
          const done=ride.profiles.clearSummaries(this.driver,data.revision)
          ride.journal.record('summary.clear',{ok:done})
          this.push('tap.result',{ok:done,content:done?'已清除司机操作摘要。':'摘要已变化或暂时不可用，请重新查看。'})
          return this.details()
        }
        if(data.kind==='forgetMemoryItem'||data.kind==='forgetMemory')return this.removeMemory(data)
        if(!Object.hasOwn(operations,data.kind))return this.error('unsupported_control')
        const [result]=await ride.command('',[operations[data.kind]],'tap')
        this.push('tap.result',{ok:result.ok,content:result.content})
        await this.details()
        if(voice.ready&&result.ok)await voice.sync()
        break
      }
      case 'skill':{
        if(typeof data.name!=='string'||data.name.length>80)throw Error('invalid_selection')
        const info=await ride.service.getSkill(ride.owner,data.name)
        if(!info)return this.error('unknown_skill')
        this.push('skill',{name:info.name,description:info.description,kind:info.kind,
          instructions:info.instructions,reminder:info.reminder,trigger:info.trigger})
        break
      }
      case 'details':await this.details();break
      case 'report':this.report();break
      // Experiments take synthetic case IDs only. No ride tool or spoken
      // command can call these actions, pass a transcript or start a trial.
      case 'bench':case 'bench.start':case 'bench.review':case 'bench.register':case 'bench.stop':{
        if(!server.workspace){
          const {Workspace}=await import('../lab/workspace.mjs')
          if(this.closed||this.lease.signal.aborted)return
          server.workspace??=new Workspace(server.quality)
        }
        const bench=server.workspace
        try{
          if(data.type==='bench.start'){
            bench.start(data,event=>{
              for(const s of server.sessions.values())if(s.labOpen&&!s.closed)s.push('bench.progress',event)
            })
          }else if(data.type==='bench.register'){
            this.push('bench.registered',bench.register(data.id))
            this.report()
          }else if(data.type==='bench.stop')await bench.stop(data.id)
          else {
            this.labOpen=true
            const dataSet=data.type==='bench.review'?bench.review(data):bench.dashboard(data.id)
            this.push('bench',{data:dataSet})
          }
        }catch(e){
          const code=/^[a-z_]{3,45}$/.test(e.message)?e.message:'evaluation_failed'
          this.push('bench.error',{code})
        }
        break
      }
      case 'calibrate':
      case 'study':
      case 'regression':{
        if(!server.desk){
          const {StudyDesk}=await import('../lab/desk.mjs')
          if(this.closed||this.lease.signal.aborted)return
          server.desk??=new StudyDesk()
        }
        const {signal}=this.lease
        const report=server.desk.data
        const key=report?.table?.fingerprint
        if(data.type==='calibrate'){
          if(!key||key!==data.fingerprint||!report?.cases?.some(c=>c.id===data.sample))return this.error('invalid_review')
          server.quality.calibrate(key,data.sample,data.label)
        }
        const publish=()=>{if(!signal.aborted)this.push('study',{data:{...server.desk.report(),reviews:key?server.quality.calibration(key):[]}})}
        if(data.type==='regression')server.desk.run(publish)
        publish()
        break
      }
      case 'review':{
        const id=data.id||ride.journal.id
        if(id===ride.journal.id)server.quality.save(ride.journal,ride.version)
        else if(typeof id!=='string'||!server.quality.recent().some(t=>t.id===id))return this.error('invalid_review')
        server.quality.review(id,data.turn,data.label)
        this.report()
        break
      }
      case 'rollout':server.quality.rollout(data);this.report();break
      case 'rollback':server.quality.rollback();this.report();break
      case 'trace':{
        const trace=!data.id||data.id===ride.journal.id?ride.journal.export():server.quality.trace(data.id)
        if(!trace)return this.error('missing_trace')
        this.push('inspection',inspect(trace,data.to))
        break
      }
      default:this.error('unknown_action')
    }
  }
  receive(packet,binary){
    if(binary){
      if(!this.closed&&this.active&&this.voice.audio(packet)&&this.awaitingAudio){
        this.awaitingAudio=false
        this.depart()
      }
      return
    }
    let message
    try {message=JSON.parse(packet.toString())}catch{return this.error('invalid_packet')}
    if(message?.type==='playback'){
      this.voice.playback(message.id,message.phase)
      return
    }
    if(message?.type==='mute'&&message.value===true){
      this.opening?.abort()
      this.voice.setMuted(true)
    }
    if(message?.type==='leave'){this.close().catch(()=>this.error('close_failed'));return}
    const {signal}=this.lease
    this.chain=this.chain.then(()=>{if(!this.closed&&!signal.aborted)return this.action(message)}).catch(error=>{
      if(signal.aborted)return
      const code=String(error.message)
      this.error(/^(?:codex_[a-z_]+|speech_(?:unavailable|missing_key|timeout|closed|connect_failed|provider_\d+)|invalid_voice_provider|no_previous_release|invalid_release|invalid_review)$/.test(code)?code:'action_failed')
    })
  }
  detach(){
    this.socket=null
    if(this.closed)return
    this.lease?.abort()
    this.voice.setMuted(true)
    if(this.voice.ready)this.voice.interrupt()
    this.expiry=setTimeout(()=>void this.close(),this.server.ttl)
    this.expiry.unref()
  }
  async close(){
    if(this.closed)return this.teardown
    this.closed=true
    this.lease?.abort()
    clearInterval(this.timer)
    clearTimeout(this.expiry)
    this.teardown=(async()=>{
      this.unsubscribeMemory?.()
      await this.voice?.close()
      await this.shift?.close()
      if(this.ride&&(this.active||this.ride.journal.events.some(e=>e.type==='turn'&&e.source==='tap')))
        this.server.quality.save(this.ride.journal,this.ride.version)
      this.server.sessions.delete(this.token)
      this.socket?.close(1000)
    })()
    return this.teardown
  }
}

export async function serve({port=portFromEnv(),persistent=true,root,ttl=45000,voiceOptions={},mailRequest,report=()=>null,assets}={}){
  if(!Number.isInteger(port)||port<0||port>65535)throw Error('invalid_port')
  const profiles=new Profiles({root,persistent})
  const quality=new QualityStore({root,persistent})
  const sessions=new Map()
  const server={profiles,quality,sessions,ttl,voiceOptions,mailRequest,report}
  const wss=new WebSocketServer({noServer:true,maxPayload:16384,perMessageDeflate:false})
  const http=createServer(async(req,res)=>{
    try{
      res.setHeader('Cache-Control','no-store')
      res.setHeader('X-Content-Type-Options','nosniff')
      res.setHeader('Referrer-Policy','no-referrer')
      res.setHeader('Content-Security-Policy',"default-src 'self'; connect-src 'self' blob: "+server.url?.replace('http:','ws:')+"; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob:; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'")
      if(req.headers.host!==server.host||req.method!=='GET'){res.writeHead(403);return res.end()}
      if(req.url==='/health'){
        res.setHeader('X-Qingwan-App','taxi-voice')
        res.setHeader('X-Qingwan-Build',build)
        res.setHeader('Content-Type','application/json')
        return res.end(JSON.stringify({status:'ok',model:currentModel(),speech:!!voiceOptions.interactive,voiceProvider:defaultVoiceProvider(voiceOptions.interactive),planning:Boolean(process.env.DEEPSEEK_API_KEY)}))
      }
      if(assets && await assets(req,res))return
      res.writeHead(404);res.end()
    }catch{res.writeHead(500);res.end()}
  })
  http.on('upgrade',(req,socket,head)=>{
    if(req.headers.host!==server.host||req.headers.origin!==server.url||req.url!=='/ride'){
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws))
  })
  wss.on('connection',ws=>{
    const deadline=setTimeout(()=>ws.close(1008),7000)
    let local
    ws.on('error',()=>{})
    ws.on('close',()=>{
      clearTimeout(deadline)
      if(local?.socket===ws)local.detach()
    })
    ws.once('message',async(packet,binary)=>{
      clearTimeout(deadline)
      try{
        const hello=JSON.parse(packet.toString())
        if(binary||hello.type!=='hello')return ws.close(1008)
        if(hello.resume) {
          local=sessions.get(hello.resume)
          if(!local||local.socket){send(ws,{type:'expired'});return ws.close(1008)}
        }else{
          if(sessions.size>=8)return ws.close(1013)
          local=new LocalSession(server,'local-driver')
          sessions.set(local.token,local)
          await local.open(hello.voice,hello.persona)
        }
        if(ws.readyState!==WebSocket.OPEN){local.detach();return}
        ws.on('message',(data,binary)=>local.receive(data,binary))
        await local.attach(ws,Boolean(hello.resume))
      }catch{
        if(local&&(!local.socket||local.socket===ws))await local.close()
        ws.close(1008)
      }
    })
  })
  await new Promise((resolve,reject)=>{http.once('error',reject);http.listen(port,address,resolve)})
  server.host=address+':'+http.address().port
  server.url='http://'+server.host
  server.close=async()=>{
    for(const ws of wss.clients)ws.terminate()
    await Promise.allSettled([...sessions.values()].map(s=>s.close()))
    wss.close()
    await new Promise(resolve=>http.close(resolve))
    await server.workspace?.close()
    await server.desk?.close()
    profiles.close()
    quality.close()
  }
  return server
}

if(import.meta.main){
  const doubaoKey=process.env.VOLCENGINE_TTS_API_KEY
  delete process.env.VOLCENGINE_TTS_API_KEY
  const request=process.env.DEEPSEEK_API_KEY&&process.env.TAXI_NO_SPEECH!=='1'?completion:undefined
  const s=await serve({assets:gameAssets,report:()=>evidenceReport(),voiceOptions:{interactive:true,doubaoKey},mailRequest:request})
  console.log('Taxi voice service',s.url)
  let closing=false,idle,activeAt=Date.now()
  const stop=async()=>{
    if(!closing){closing=true;clearInterval(idle);await s.close()}
  }
  if(process.env.TAXI_IDLE_CLOSE==='1'){
    idle=setInterval(()=>{
      if(s.sessions.size||s.workspace?.active)activeAt=Date.now()
      else if(Date.now()-activeAt>90000)void stop()
    },5000)
    idle.unref()
  }
  process.once('SIGINT',stop)
  process.once('SIGTERM',stop)
}
