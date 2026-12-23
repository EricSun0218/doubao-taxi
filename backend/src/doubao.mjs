import WebSocket from 'ws'
import {randomUUID} from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { createDoubaoSeeduplexProtocol } from '../vendor/qaa/server/src/voice/providers/doubao-seeduplex-protocol.mjs'

import { foregroundTool } from './contracts.mjs'
import { town } from './town.mjs'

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
  const tools = structuredClone(schemas.filter(foregroundTool))
  function project(node) {
    if (!node) return
    if (node.enum?.some(item => typeof item !== 'string')) {
      node.description = (node.description || '') + '。可选值 ' + node.enum.join('、')
      delete node.enum
    }
    Object.values(node.properties || {}).forEach(project)
    project(node.items)
  }
  for(const tool of tools)project(tool.parameters)
  return tools
}

export function normalizeBatch(schemas,calls){
  const byName=new Map(schemas.map(s=>[s.name,s]))
  return calls.map(call=>normalizeCall(call,byName.get(call.name)))
}

// Normalize only explicitly declared scalars at the provider boundary. Order
// confirmation and permissions deliberately do not accept coerced booleans.
export function normalizeCall(call,schema) {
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
    if(p.type==='boolean'&&!['confirmed','all'].includes(k)&&/^(true|false)$/i.test(value))change(k,value.toLowerCase()==='true')
    if(['number','integer'].includes(p.type)&&/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)&&Number.isFinite(Number(value)))change(k,Number(value))
  }
  return edits.length?{...call,arguments:JSON.stringify(a),edits}:call
}

export class DoubaoLink extends EventEmitter {
  provider='doubao-seeduplex'
  protocol = createDoubaoSeeduplexProtocol()
  segments=new Set()
  receivedCalls=new Set()
  constructor({ Socket = WebSocket, key = process.env.VOLCENGINE_TTS_API_KEY, bias = false, interactive = false } = {}) {
    super()
    this.interactive=interactive
    this.Socket = Socket
    this.bias = bias
    this.key = key
  }

  async open({ schemas, instructions, voice = 'vivi' }) {
    // Only an interactive game with an open microphone may use the live service.
    if(this.Socket===WebSocket&&(!this.interactive||process.env.TAXI_NO_SPEECH==='1'))throw Error('speech_unavailable')
    if (!this.key) throw Error('speech_missing_key')
    const p = this.protocol
    const tools=voiceTools(schemas)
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
        this.emit(packet.type,packet.type)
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
      // Ignore retransmission of a completed function batch.
      if(packet.type==='response.function_call_arguments.done'){
        const items=Array.isArray(packet.items)?packet.items:[packet]
        this.emit('toolPacket',{count:items.length})
        const fresh=items.filter(c=>{
          const id=c.call_id||packet.call_id
          if(!id)return true
          if(this.receivedCalls.has(id))return false
          this.receivedCalls.add(id)
          return true
        })
        if(fresh.length<items.length)this.emit('toolPacket',{count:items.length-fresh.length,reason:'duplicate'})
        if(!fresh.length)return
        if(fresh.length!==items.length)packet.items=fresh
      }
      // A wait can split one provider response across playback IDs. Only
      // dispatch an old ID again in direct reply to the live tool result.
      if(packet.type.startsWith('response.')){
        const providerId=packet.response_id||packet.response?.id
        if(this.segments.has(providerId)&&providerId!==(this.inResponse?this.providerId:this.resuming)){
          if(packet.type==='response.function_call_arguments.done')
            this.emit('toolPacket',{count:packet.items?.length??1,reason:'closed_response'})
          if(packet.usage||packet.response?.usage)this.emit('event',{type:'response.trailing',terminal:packet.type,usage:packet.response?.usage||packet.usage})
          return
        }
        if(!this.inResponse){
          if(this.resuming&&this.resuming===providerId)packet.response_id=randomUUID()
          this.resuming=null
          this.providerId=providerId
        }
      }
      let events
      try { events = [p.normalizeIncoming(packet)].flat().filter(Boolean) }
      catch { return this.emit('fault', 'speech_invalid_audio') }
      const calls = events.filter(e => e.type === 'response.function_call_arguments.done')
      for(const event of events){
        if(event.type==='input_audio_buffer.speech_started')event.tentative=true
        if(event.type==='response.created')this.inResponse=true
        if(event.type==='response.done'){
          this.inResponse=false
          if(this.providerId)this.segments.add(this.providerId)
        }
        if(event.type!=='response.function_call_arguments.done')this.emit('event',event)
      }
      if (calls.length) this.emit('calls', calls)
    })
    try {
      await once(ws, 'open', { signal: AbortSignal.timeout(11000) })
      const packet=p.connectionMessages({ session })[0]
      if(this.bias)packet.extension=asrExtension()
      // A created session still needs the upstream configuration handshake.
      // Some deployments acknowledge the full initial session in one step.
      const ack=await this.request(packet,['session.created','session.updated'])
      if(ack==='session.created')await this.update({instructions})
    } catch(error) {
      ws.terminate()
      throw Error(/^speech_provider_\d+$/.test(error.message)?error.message:'speech_connect_failed')
    }
  }

  request(packet, ack) {
    return new Promise((resolve, reject) => {
      const events=Array.isArray(ack)?ack:[ack]
      const done = (error,type) => {
        clearTimeout(timer)
        for(const name of events)this.off(name,success)
        this.off('fault', done).off('disconnect', disconnected)
        error ? reject(Error(error)) : resolve(type)
      }
      const timer = setTimeout(() => done('speech_timeout'), 9000)
      const success = type => done(null,type)
      const disconnected = () => done('speech_closed')
      for(const name of events)this.once(name,success)
      this.once('fault', done).once('disconnect', disconnected)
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
  // A tool can be pending beyond the last audio packet. Close the
  // adapter's segment at that real boundary. The next generated turn
  // gets a fresh playback identity, even if the server reuses its ID.
  endSegment(){
    if(!this.inResponse)return
    this.inResponse=false
    if(this.providerId)this.segments.add(this.providerId)
    for(const e of this.protocol.normalizeIncoming({type:'response.done'})){
      this.emit('event',{...e,segment:true})
    }
  }
  completeBatch(items,providerId){
    this.resuming=providerId
    return this.results(items)
  }
  cancelResume(){this.resuming=null}
  results(items) {
    const p = this.protocol
    return this.send({type:'conversation.item.create',items:items.map(({callId,value})=>{
      // SeedDuplex continues on a real tool output, with no synthetic input.
      return p.conversationItemCreate(p.functionOutputItem(callId,value)).items[0]
    })})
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
