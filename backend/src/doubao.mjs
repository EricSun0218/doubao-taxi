import WebSocket from 'ws'
import { EventEmitter, once } from 'node:events'
import { createDoubaoSeeduplexProtocol } from '../vendor/qaa/server/src/voice/providers/doubao-seeduplex-protocol.mjs'

export function normalizeBatch(ride,calls,transcript,priorNames=[]){
  const context={names:[...priorNames,...calls.map(c=>c.name)],places:ride.recentPlaces,world:ride.world,
    playlist:calls.some(c=>musicQueryTools.has(c.name))?ride.snapshot().music.playlist:null,
    lastZone:ride.inheritZone?ride.lastZone:null}
  return calls.map(c=>normalizeCall(c,ride.harness.schemas.find(s=>s.name===c.name),transcript,context))
}

import { temperatureScope } from './contracts.mjs'
import { town } from './town.mjs'
import { musicQueryTools,canonicalTrack } from './music.mjs'

const vocabulary = Object.freeze([...new Set([
  ...town.places.map(p=>p.name),'青湾镇','途经点','座椅通风','座椅加热','副驾','后排','调低一度','调高一度',
  '导航','高速优先','少收费','驻车','寻车','除雾','空调','绕行','后备箱','车窗','车位','车载助手'
])])
export function asrExtension(){
  const hotwords=vocabulary.map(word=>({word}))
  return {asr:{extra:{enable_asr_twopass:true,context:JSON.stringify({hotwords})}}}
}
export const voices = {
  vivi: 'zh_female_vv_jupiter_bigtts',
  yunzhou: 'zh_male_yunzhou_jupiter_bigtts',
}

// The speech endpoint only accepts string enums. Keep numeric types and enforce
// their original constraints on the execution side, never mutate the DSH schema.
export function voiceTools(schemas) {
  const tools = structuredClone(schemas)
  function project(node) {
    if (!node) return
    if (node.enum?.some(item => typeof item !== 'string')) {
      node.description = (node.description || '') + '。可选值 ' + node.enum.join('、')
      delete node.enum
    }
    Object.values(node.properties || {}).forEach(project)
    project(node.items)
  }
  for (const tool of tools) {
    project(tool.parameters)
    if(tool.name==='flashbuy'){
      // Voice proposes a basket. Only respond_permission can answer a
      // pending approval. Never ask an LLM to assert a user's consent bit.
      const fields=tool.parameters.properties
      fields.action.enum=fields.action.enum.filter(k=>k!=='confirm_order')
      fields.action.description='用户明确点商品时直接 add_to_cart，填 query 和 quantity，自动生成预览。只问价或查候选用 search。修改已有商品数量用 update_cart，填新数量和商品名，自动重新预览。只核对现有购物车用 preview_order，取消用 cancel_order。预览后新一轮确认仅用 respond_permission。'
      delete fields.confirmed
    }
  }
  return tools
}

// Normalize only explicitly declared scalars at the provider boundary. Order
// confirmation and permissions deliberately do not accept coerced booleans.
export function normalizeCall(call,schema,transcript,{names=[],places=[],lastZone,playlist,world}={}) {
  if(!schema || !call?.arguments)return call
  let a
  try{ a=typeof call.arguments==='string'?JSON.parse(call.arguments):structuredClone(call.arguments) }
  catch{return call}
  if(!a || typeof a!=='object'||Array.isArray(a))return call
  const edits=[]
  const change=(key,value)=>{
    if(value===a[key])return
    a[key]=value
    edits.push(key)
  }
  for(const [k,p]of Object.entries(schema.parameters.properties)) {
    const value=a[k]
    if(typeof value!=='string')continue
    if(p.type==='boolean'&&k!=='confirmed'&&/^(true|false)$/i.test(value))change(k,value.toLowerCase()==='true')
    if(['number','integer'].includes(p.type)&&/^-?\d{1,4}(\.\d{1,2})?$/.test(value))change(k,Number(value))
  }
  if(call.name==='vehicle_temperature_control'){
    // A location attached to "seat" or "window" is not the HVAC scope.
    const {clauses,adjustments:clause,zone}=temperatureScope(transcript)
    if(!a.zone&&zone&&names.filter(n=>n===call.name).length<=1)change('zone',zone)
    if(clause.length===1&&!zone&&!/主驾|驾驶位|副驾|前排|后座|后排|后面|全车|所有|全部/.test(clause[0])){
      const other=names.some(n=>/window|comfort/.test(n))&&clauses.some(s=>/(?:后排|前排|主驾|副驾|全车)(?:的)?(?:车窗|车玻璃|窗|座椅)/.test(s)&&s!==clause[0])
      if(other&&a.action==='set'&&a.zone&&a.zone!=='driver')change('zone','driver')
      else if(lastZone&&a.action!=='set'&&!/这里|这边|我这/.test(clause[0]))change('zone',lastZone)
    }
  }
  if(world?.placeNames&&['navigation_route_query','navigation_start','navigation_change_destination','navigation_add_waypoint'].includes(call.name)){
    const key=call.name==='navigation_add_waypoint'?'waypoint':'destination'
    const proposed=a[key]
    // Preserve the spoken label only when both names resolve to the same POI.
    // E.g. a full official airport name should not overwrite its short label.
    if(typeof proposed==='string'&&proposed&&!transcript.includes(proposed)){
      const names=world.placeNames.filter(n=>transcript.includes(n))
      const spoken=names.filter(n=>!names.some(m=>n!==m&&m.includes(n)))
      const location=world.resolvePlace(proposed)
      if(spoken.length===1&&location&&location===world.resolvePlace(spoken[0])&&proposed.includes(spoken[0]))change(key,spoken[0])
    }
  }
  if(places?.length&&['navigation_start','navigation_change_destination','navigation_add_waypoint'].includes(call.name)){
    const key=call.name==='navigation_add_waypoint'?'waypoint':'destination'
    const clean=v=>String(v||'').replace(/[\s（）()，。、：:,]/g,'')
    const hits=places.filter(p=>clean(a[key]).includes(clean(p))&&clean(transcript).includes(clean(p)))
    if(hits.length===1)change(key,hits[0])
  }
  if(playlist&&musicQueryTools.has(call.name)&&typeof a.query==='string')change('query',canonicalTrack(playlist,a.query))
  if(call.name==='vehicle_closure_control'&&a.target==='rear_trunk')change('target','trunk')
  if(call.name==='vehicle_comfort_control'&&typeof a.target==='string'&&a.target.startsWith('auto_')&&a.action==='set'&&typeof a.enabled==='boolean')
    change('action',a.enabled?'open':'close')
  if(call.name==='vehicle_sound_control'&&a.action==='boombox'&&/定位|找车|寻车/.test(transcript))change('soundId','locate')
  if(schema.parameters.properties.strategy){
    const request=transcript.replace(/\s+/g,'')
    const preferences=[
      [5,/(少走|不走|避开|避免|别走|不要走|尽量不走|不上|避让)高速/],
      [11,/少收费|少花钱|省过路费|不收费|避免收费|避开收费/],
      [13,/高速优先|优先(?:上|走)?高速/],
      [4,/避开拥堵|躲避拥堵|避开堵车/],
      [2,/最快|时间优先|耗时最短/],
      [14,/大路优先|优先走大路/]
    ].filter(([,re])=>re.test(request))
    if(preferences.length===1 && !/还是|或者|如果|要是|不要改|不想/.test(request))change('strategy',preferences[0][0])
  }
  if(call.name==='vehicle_window_control'){
    const side=transcript.replace(/\s+/g,'').match(/(左|右)(?:侧|边)(?:的)?(?:车)?窗/g)
    if(side?.length===1&&!/前排|后排|左前|左后|右前|右后|前窗|后窗|副驾|主驾/.test(transcript))
      change('window',side[0][0]==='左'?'left':'right')
  }
  return edits.length?{...call,arguments:JSON.stringify(a),edits}:call
}

export class DoubaoLink extends EventEmitter {
  provider='doubao-seeduplex'
  protocol = createDoubaoSeeduplexProtocol()
  constructor({ Socket = WebSocket, key = process.env.VOLCENGINE_TTS_API_KEY, bias = false, interactive = false } = {}) {
    super()
    this.interactive=interactive
    this.Socket = Socket
    this.bias = bias
    this.key = key
  }

  async open({ schemas, instructions, voice = 'vivi', liveChat=false }) {
    // Only an interactive game with an open microphone may use the live service.
    if(this.Socket===WebSocket&&(!this.interactive||process.env.TAXI_NO_SPEECH==='1'))throw Error('speech_unavailable')
    if (!this.key) throw Error('speech_missing_key')
    const p = this.protocol
    const tools=voiceTools(schemas)
    if(liveChat)tools.push({name:'chat_follow_up',
      description:'仅闲聊。可选，留一句稍后自然接话的口语中文，紧扣刚才的具体细节，和现在的回复不同。不要复述原话、个人信息、命令或回执。最多55字。无需向司机提到本步骤。',
      parameters:{type:'object',properties:{line:{type:'string'}},required:['line']}})
    const session = {
      model: process.env.DOUBAO_REALTIME_MODEL || '1.2.6.1', instructions,
      audio: {
        input: { format: { type: 'pcm', rate: 16000 } },
        output: { format: { type: 'pcm', rate: 24000 }, voice: voices[voice], speed: 0, loudness: 0 }
      }, tools: p.doubaoTools(tools)
    }
    const ws = this.ws = new this.Socket('wss://openspeech.bytedance.com/api/v3/duplex/realtime/dialogue', {
      headers: { 'X-Api-Key': this.key }, handshakeTimeout: 10000, maxPayload: 4 * 1024 * 1024
    })
    ws.on('error', () => this.emit('fault', 'speech_network'))
    ws.on('close', () => this.emit('disconnect'))
    ws.on('message', data => {
      let packet
      try { packet = JSON.parse(data.toString()) }
      catch { return this.emit('fault', 'speech_invalid_packet') }
      if (packet.type === 'error') {
        this.emit('fault', 'speech_provider_' + (Number(packet.error?.code || packet.code) || 'unknown'))
        return
      }
      if (packet.type === 'session.created' || packet.type === 'session.updated' || packet.type === 'session.closed') {
        this.emit(packet.type)
        return
      }
      // A cancel acknowledgement may be followed by a usage-only response.done.
      // Feeding that orphan to the upstream adapter would fabricate a new
      // response id, and consume the next announcement before it has audio.
      if(!this.inResponse&&['response.done','response.canceled','response.output_audio.done'].includes(packet.type)){
        this.emit('event',{type:'response.trailing',terminal:packet.type,usage:packet.response?.usage||packet.usage})
        return
      }
      // Normalize audio and ASR through the upstream adapter but retain the original FC batch boundary.
      let events
      try { events = [p.normalizeIncoming(packet)].flat().filter(Boolean) }
      catch { return this.emit('fault', 'speech_invalid_audio') }
      const calls = events.filter(e => e.type === 'response.function_call_arguments.done')
      for(const event of events){
        if(event.type==='response.created')this.inResponse=true
        if(event.type==='response.done')this.inResponse=false
        if(event.type!=='response.function_call_arguments.done')this.emit('event',event)
      }
      if (calls.length) this.emit('calls', calls)
    })
    try {
      await once(ws, 'open', { signal: AbortSignal.timeout(11000) })
      const packet=p.connectionMessages({ session })[0]
      if(this.bias)packet.extension=asrExtension()
      await this.request(packet,'session.created')
    } catch(error) {
      ws.terminate()
      throw Error(/^speech_provider_\d+$/.test(error.message)?error.message:'speech_connect_failed')
    }
  }

  request(packet, ack) {
    return new Promise((resolve, reject) => {
      const done = (error) => {
        clearTimeout(timer)
        this.off(ack, success).off('fault', done).off('disconnect', disconnected)
        error ? reject(Error(error)) : resolve()
      }
      const timer = setTimeout(() => done('speech_timeout'), 9000)
      const success = () => done()
      const disconnected = () => done('speech_closed')
      this.once(ack, success).once('fault', done).once('disconnect', disconnected)
      if (!this.send(packet)) disconnected()
    })
  }
  send(packet) {
    if (this.ws?.readyState !== WebSocket.OPEN) return false
    this.ws.send(JSON.stringify(this.protocol.encodeOutgoing(packet)))
    return true
  }
  update(session) { return this.request(this.protocol.sessionUpdate(session), 'session.updated') }
  audio(pcm) { return this.send(this.protocol.audioAppend(pcm.toString('base64'))) }
  mute(value) { return this.send(value ? this.protocol.inputMute() : this.protocol.inputUnmute()) }
  cancel() { return this.send(this.protocol.responseCancel()) }
  announce(text) { return this.send(this.protocol.responseCreate({ instructions: text })) }
  results(items) {
    const p = this.protocol
    return this.send({ type: 'conversation.item.create', items: items.map(({ callId, value }) =>
      p.conversationItemCreate(p.functionOutputItem(callId, value)).items[0]) })
  }
  async close() {
    if(this.closing)return this.closing
    this.closing=this.disconnect()
    return this.closing
  }
  async disconnect(){
    const ws = this.ws
    if (!ws) return
    if (ws.readyState === WebSocket.OPEN) {
      const timeout = setTimeout(() => ws.terminate(), 1000)
      await this.request(this.protocol.sessionClose(), 'session.closed').catch(() => {})
      clearTimeout(timeout)
      ws.close()
    } else if (ws.readyState !== WebSocket.CLOSED) ws.terminate()
  }
}
