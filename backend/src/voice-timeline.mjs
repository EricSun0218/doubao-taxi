import {createGptLive1Protocol} from '../vendor/qaa/server/src/voice/providers/gpt-live-1-protocol.mjs'
import {cleanInput,protectedText,privateReply} from './contracts.mjs'

const asr='conversation.item.input_audio_transcription.'
// This adapter translates Codex V3's WebRTC envelope only. The upstream
// protocol owns acoustic boundaries, ASR settlement, interruptions, voice
// activity and history. Stdio transcript mirrors cannot open a second turn.
export class VoiceTimeline{
  packets=new Set()
  pending=new Map()
  acknowledgements=[]
  constructor(link,timing){
    this.link=link
    this.protocol=createGptLive1Protocol({...timing,emit:event=>this.feed(event)})
  }
  push(p){
    const {type,item,turn,start_ms,end_ms}=p
    if(type==='session.started')this.feed({type,session:{id:p.session?.id}})
    if(type==='input_transcript.added'||type==='output_transcript.added'){
      if(typeof item?.text!=='string'||!Number.isFinite(start_ms)||!Number.isFinite(end_ms)||end_ms<start_ms)return
      if(item.id){
        if(this.packets.has(item.id))return
        this.packets.add(item.id)
        if(this.packets.size>512)this.packets.delete(this.packets.values().next().value)
      }
      const input=type==='input_transcript.added'
      if(!input)this.link.receivedWords(start_ms)
      this.feed({type:input?'session.input_transcript.delta':'session.output_transcript.delta',start_ms,end_ms,delta:item.text})
      if(input&&this.segment){
        const s=this.segment
        s.start=Math.min(s.start??start_ms,start_ms)
        s.end=Math.max(s.end??end_ms,end_ms)
      }
    }else if(type==='turn.created'&&turn?.role==='user'){
      this.speaker=turn.id
    }else if(type==='delegation.created'){
      if(item?.type!=='delegation'||item.target!=='client'||!item.id||!Number.isFinite(p.offset_ms))return
      if(this.pending.has(item.id)||this.link.handoffs.has(item.id))return
      if(this.speaker&&item.user_bidi_turn_id&&this.speaker!==item.user_bidi_turn_id){
        this.link.evidence('provider.rejected',{turn:this.link.turn?.id,reason:'unmatched_segment'})
        return
      }
      this.pending.set(item.id,{offset:p.offset_ms,segment:this.segment})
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
        this.speaker=null
        this.segment={id:e.item_id}
        link.begin(e.item_id)
      }else if(e.type===asr+'delta'&&this.segment?.id===e.item_id){
        this.segment.raw=e.text
        if(!this.segment.turn){
          link.transcript=e.text
          link.push(e.type,{item_id:e.item_id,stash:e.text})
        }
      }else if(e.type==='input_audio_buffer.committed'||e.type===asr+'completed'){
        const s=this.segment
        if(s?.id!==e.item_id)continue
        if(!s.turn&&link.commit())s.turn=link.turn
      }else if(e.type==='delegation.created')this.ready(e)
      else if(e.type.startsWith('response.'))link.present(e,this.frame)
    }
  }
  ready(e){
    const id=e.delegationId,record=this.pending.get(id),link=this.link
    if(!record)return
    this.pending.delete(id)
    const s=record.segment??this.segment
    const text=e.input?.objective?.trim()
    // Delegation metadata is allowed to beat the first ASR packet. The
    // protocol's timed input ID must still match before committing it.
    if(text&&s===this.segment&&s?.id&&s.id===e.inputItemId&&!s.turn&&link.inputId===s.id){
      link.transcript=text
      if(link.commit())s.turn=link.turn
    }
    const matched=!!(s&&s===this.segment&&s.turn&&s.turn===link.turn&&!s.turn.cancelled&&
      s.turn===link.ride.current&&text&&s.id===e.inputItemId)
    link.evidence('provider.segment',{turn:s?.turn?.id,matched,startMs:s?.start,endMs:s?.end,
      offsetMs:record.offset,characters:text?.length||0})
    if(!matched){
      link.evidence('provider.rejected',{turn:s?.turn?.id,reason:'unmatched_segment'})
      return
    }
    if(s.delegation){
      // A second *explicit* delegation can follow a correction while the
      // provider still displays one utterance. It owns only its new words.
      link.begin(s.id)
      link.transcript=text
      if(!link.commit())return
      s.turn=link.turn
    }
    s.delegation=id
    if(protectedText(s.raw)||protectedText(text)){
      link.push('input.protected',{turn:s.turn.id})
      return
    }
    if(cleanInput(text)!==cleanInput(s.turn.utterance)){
      link.evidence('provider.revised',{turn:s.turn.id,characters:text.length})
      link.transcript=s.turn.utterance=text
      link.push('input.revised',{turn:s.turn.id,text})
    }
    link.delegate(e)
  }
  async update(update){
    const safe=protectedText(update.content)?privateReply:update.content
    const data=this.protocol.encodeOutgoing(this.protocol.delegationUpdate({...update,content:safe}))
    const speak=data.type==='session.commentary.append'
    const id=data.delegation_id
    if(id)this.acknowledgements.push({id,speak})
    await this.link.ch.peer.context({id,text:data.content,speak})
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
    this.acknowledgements=[]
    this.segment=null
  }
}
