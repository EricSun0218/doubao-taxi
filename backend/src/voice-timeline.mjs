import {bindInput,speechOf} from './voice-context.mjs'
import {createGptLive1Protocol} from '../vendor/qaa/server/src/voice/providers/gpt-live-1-protocol.mjs'
import {cleanInput,unsafeInput,protectedText,privateReply} from './contracts.mjs'
import {hidden} from './dialogue.mjs'

const asr='conversation.item.input_audio_transcription.'
// GptLiveClientContext silently ignores reused IDs and stops accepting
// new IDs at this per-session capacity. Neither can own a pending wait.
const delegationCapacity=256
// This adapter translates Codex V3's WebRTC envelope only. The upstream
// protocol owns acoustic boundaries, ASR settlement, interruptions, voice
// activity and history. Stdio transcript mirrors cannot open a second turn.
export class VoiceTimeline{
  packets=new Map()
  submitted=new Set()
  offset=-Infinity
  pending=new Map()
  acknowledgements=[]
  constructor(link,timing){
    this.link=link
    this.segmentGap=timing.inputSegmentGapMs
    this.protocol=createGptLive1Protocol({...timing,emit:event=>this.feed(event)})
  }
  push(p){
    if(this.closed)return
    const {type,item,turn,start_ms,end_ms}=p
    if(type==='session.started')this.feed({type,session:{id:p.session?.id}})
    if(type==='input_transcript.added'||type==='output_transcript.added'){
      if(typeof item?.text!=='string'||!Number.isFinite(start_ms)||!Number.isFinite(end_ms)||end_ms<start_ms)return
      const input=type==='input_transcript.added'
      if(this.packets.has(item.id))return
      // Keep only timing and the protocol's lexical distinction. Never
      // infer speech from packet length or keep a second transcript.
      this.packets.set(item.id??Symbol(),input&&item.text?{at:start_ms,end:end_ms,
        words:/[\p{L}\p{N}]/u.test(item.text.replace(/\[[^[\]]*\]/g,''))}:null)
      if(this.packets.size>512)this.packets.delete(this.packets.keys().next().value)
      this.feed({type:input?'session.input_transcript.delta':'session.output_transcript.delta',start_ms,end_ms,delta:item.text})
    }else if(type==='turn.created'&&turn?.role==='user'){
      if(!turn.id||!Number.isFinite(turn.start_ms)||turn.start_ms<this.speaker?.start)return
      if(this.speaker?.id===turn.id&&this.speaker.start===turn.start_ms)return
      this.speaker={id:turn.id,start:turn.start_ms}
    }else if(type==='turn.done'&&turn?.role==='user'&&this.speaker&&turn.id===this.speaker.id){
      if(Number.isFinite(turn.end_ms)&&turn.end_ms>=this.speaker.start&&(turn.start_ms==null||turn.start_ms===this.speaker.start))
        this.speaker.closed=true
    }else if(type==='delegation.created'){
      if(item?.type!=='delegation'||item.target!=='client'||!item.id||!Number.isFinite(p.offset_ms))return
      if(this.submitted.has(item.id))return
      if(this.submitted.size>=delegationCapacity){
        this.link.evidence('provider.rejected',{reason:'delegation_capacity'})
        return
      }
      if(this.speaker&&!this.speaker.closed&&item.user_bidi_turn_id&&this.speaker.id!==item.user_bidi_turn_id){
        this.link.evidence('provider.rejected',{turn:this.link.turn?.id,reason:'unmatched_segment'})
        return
      }
      this.submitted.add(item.id)
      this.pending.set(item.id,{after:this.offset,offset:p.offset_ms,segment:this.segment,user:item.user_bidi_turn_id})
      this.offset=Math.max(this.offset,p.offset_ms)
      this.feed({type:'session.delegation.created',event_id:item.id,offset_ms:p.offset_ms,delegation:{id:item.id,target:'client'}})
    }else if(type==='delegation.context.appended'){
      const index=this.acknowledgements.findIndex(x=>x.id===p.delegation_item_id)
      if(index<0)return
      const [record]=this.acknowledgements.splice(index,1)
      if(record.speak)this.link.receivedContext(p)
    }else if(type==='error'){
      this.link.evidence('provider.delivery_error',{turn:this.link.turn?.id})
    }
  }
  audio(frame){
    this.frame=frame
    this.feed({type:'session.output_audio.delta',delta:frame.data})
    this.frame=null
  }
  feed(event){
    if(this.closed)return
    const normalized=this.protocol.normalizeIncoming(event)
    for(const e of [].concat(normalized??[])){
      const link=this.link
      if(e.type==='input_audio_buffer.speech_started'){
        // The provider can announce the user after leading punctuation.
        // Acoustic speech starts only on the first word of that same turn.
        const previous=this.segment
        this.segment={id:e.item_id,parts:[],overlap:link.responseId}
        link.begin(e.item_id,false,previous)
      }else if(e.type===asr+'delta'&&this.segment?.id===e.item_id){
        const s=this.segment
        s.start=Math.min(s.start??event.start_ms,event.start_ms)
        s.end=Math.max(s.end??event.end_ms,event.end_ms)
        // The provider may keep streaming the stale response after it
        // hears the interruption. Only end local playout, never the new
        // utterance or its delegation. Short backchannels and late captions
        // from before the answer stay under native turn-taking.
        if(s.overlap&&s.overlap===this.spoken?.id&&s.start>=this.spoken.start&&s.end-s.start>=this.segmentGap)
          link.endAudio(s.overlap,s.end-s.start)
        s.raw=e.text
        s.parts.push({at:event.start_ms,text:cleanInput(e.delta)})
        if(!s.turn){
          link.transcript=e.text
          link.push(e.type,{item_id:e.item_id,stash:e.text})
        }else if(!s.delegation&&!this.pending.size&&s.turn===link.turn&&s.turn===link.ride.current&&!s.turn.cancelled){
          // An early spoken response commits the audio, not the transcript.
          // Keep the caption on this turn. Once work is delegated only its
          // timed objective can bind or revise a command.
          this.revise(s,e.text.trim())
        }
      }else if(e.type==='input_audio_buffer.committed'||e.type===asr+'completed'){
        const s=this.segment
        if(s?.id!==e.item_id)continue
        if(!s.turn&&link.commit())s.turn=link.turn
      }else if(e.type==='delegation.created')this.ready(e)
      else if(e.type.startsWith('response.')){
        if(e.type==='response.output_audio_transcript.delta'&&e.response_id!==this.spoken?.id)
          this.spoken={id:e.response_id,start:event.start_ms}
        link.present(e,this.frame,event.start_ms)
      }
    }
  }
  revise(s,text){
    const {link}=this
    if(s.protected||unsafeInput(s.raw)||unsafeInput(text)){
      if(!s.protected)link.push('input.protected',{turn:s.turn.id})
      s.protected=true
      return false
    }
    if(text&&cleanInput(text)!==cleanInput(speechOf(s.turn))){
      link.evidence('provider.revised',{turn:s.turn.id,characters:text.length})
      bindInput(s.turn,text)
      link.transcript=text
      link.push('input.revised',{turn:s.turn.id,text})
    }
    return true
  }
  ready(e){
    const id=e.delegationId,record=this.pending.get(id),link=this.link
    if(!record)return
    this.pending.delete(id)
    const s=this.segment
    const text=e.input?.objective?.trim()
    const {user,after,offset}=record
    const owner=user&&user===this.speaker?.id&&this.speaker.start<=offset?this.speaker:null
    const fresh=[...this.packets.values()].filter(p=>p&&p.at>after&&p.at<=offset)
    const words=fresh.some(p=>p.words)
    if(!e.input&&owner&&!words&&fresh.some(p=>p.at===owner.start)&&(!s||s.start<owner.start)){
      link.evidence('provider.non_speech',{startMs:owner.start,endMs:Math.max(...fresh.map(p=>p.end)),offsetMs:offset})
      link.schedule()
      return
    }
    // Delegation metadata is allowed to beat the first ASR packet. The
    // protocol's timed input ID must still match before committing it.
    const advanced=record.segment&&record.segment!==s
    const bound=text&&s?.id===e.inputItemId&&(!user||owner&&fresh.some(p=>p.words&&p.at>=owner.start))&&
      (!advanced||owner&&owner.start>after&&s.start>=owner.start&&s.start<=offset)
    if(bound&&!s.turn&&link.inputId===s.id){
      link.transcript=text
      if(link.commit())s.turn=link.turn
    }
    const current=s?.turn&&s.turn===link.turn&&!s.turn.cancelled&&s.turn===link.ride.current
    // A provider can issue another handoff ID for one completed speaker
    // turn while the first is still running. Wait for late ASR above. Only
    // coalesce a confirmed repeat with no new input and an accepted owner.
    if(current&&!advanced&&!e.input&&!words&&owner?.closed&&owner===s.delegation?.owner&&
      offset>after&&link.handoffs.has(s.delegation.id)){
      link.handoffs.add(id)
      link.evidence('provider.coalesced',{turn:s.turn.id,offsetMs:record.offset})
      link.schedule()
      return
    }
    const matched=!!(current&&bound)
    link.evidence('provider.segment',{turn:s?.turn?.id,matched,startMs:s?.start,endMs:s?.end,
      offsetMs:record.offset,characters:text?.length||0})
    if(!matched){
      link.evidence('provider.rejected',{turn:s?.turn?.id,reason:'unmatched_segment'})
      return
    }
    let utterance=text
    if(s.delegation){
      // A new delegation invalidates the old executor. Only an unfinished
      // part of this very same speaker turn can join the new objective.
      const prefix=link.begin(s.id,!!owner&&s.delegation.owner===owner)
      if(prefix)utterance=prefix+' '+text
      link.transcript=utterance
      if(!link.commit())return
      s.turn=link.turn
    }else if(!hidden(s.raw)&&cleanInput(s.raw).endsWith(cleanInput(text))&&cleanInput(s.raw)!==cleanInput(text)){
      // Pauses can put several lines of the same caption into distinct
      // context messages. Keep the lead-in only on the first handoff and
      // only if every timed part of this item is present at its cutoff.
      const history=cleanInput(e.input.instruction)
      if(s.parts.length&&s.parts.every(p=>p.at<=record.offset&&history.includes(p.text)))
        utterance=s.raw.trim()
    }
    if(utterance!==text)s.turn.extended=true
    // A rejected fragment grants no delegation. A second part of that
    // private item cannot acquire a new turn or displace the safe reply.
    if(this.revise(s,utterance)){
      s.delegation={id,owner}
      link.delegate(e)
    }
  }
  async update(update){
    const safe=protectedText(update.content)?privateReply:update.content
    if(!safe?.trim())return {accepted:false}
    const data=this.protocol.encodeOutgoing(this.protocol.delegationUpdate({...update,content:safe}))
    const speak=data.type==='session.commentary.append'
    const id=data.delegation_id
    // The bridge returns only the last packet's ACK for this logical
    // update. Register before sending, including for synchronous peers.
    const receipt={id,speak}
    if(id)this.acknowledgements.push(receipt)
    let revoke
    try{
      // Keep the full payload; the protocol's single-frame preview is bounded.
      if(speak)revoke=this.link.beginPresentation?.(id)
      await this.link.ch.peer.context({id,text:safe,speak})
    }catch(error){
      revoke?.()
      const index=this.acknowledgements.indexOf(receipt)
      if(index>=0)this.acknowledgements.splice(index,1)
      throw error
    }
    return {accepted:true}
  }
  interrupt(speech=false){
    this.protocol.interruptPlayback({speech,stop:!speech})
  }
  close(){
    this.closed=true
    this.protocol.sessionClose()
    this.pending.clear()
    this.packets.clear()
    this.submitted.clear()
    this.speaker=null
    this.acknowledgements=[]
    this.segment=null
  }
}
