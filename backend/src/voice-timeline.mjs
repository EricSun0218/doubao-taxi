import {randomUUID} from 'node:crypto'
import {cleanInput,protectedText,privateReply} from './contracts.mjs'

// Use the media timestamps for word order. RPC notifications are never a second source of user turns.
export class VoiceTimeline{
  packets=new Set()
  pending=new Map()
  acknowledgements=[]
  constructor(link,timing){
    this.link=link
    this.timing={inputSegmentGapMs:1200,inputIdleMs:2000,delegationSettleMs:100,delegationWaitMs:850,...timing}
  }
  push(p){
    if(this.closed)return
    const {type,item,turn,start_ms:start,end_ms:end}=p
    if(type==='input_transcript.added'||type==='output_transcript.added'){
      if(!Number.isFinite(start)||!Number.isFinite(end)||end<start||typeof item?.text!=='string')return
      if(item.id){
        if(this.packets.has(item.id))return
        this.packets.add(item.id)
        if(this.packets.size>512)this.packets.delete(this.packets.values().next().value)
      }
      if(type==='output_transcript.added'){
        this.link.receivedWords(start)
        this.output(item.text)
      }else{
        const text=item.text.replace(/\[[^\]]{0,80}\]/g,'')
        if(!cleanInput(text))return
        this.word({start,end,text})
      }
    }else if(type==='turn.created'&&turn?.role==='user'){
      this.speaker=turn.id
    }else if(type==='delegation.created'){
      if(item?.type!=='delegation'||item.target!=='client'||!item.id||!Number.isFinite(p.offset_ms))return
      if(this.pending.has(item.id)||this.link.handoffs.has(item.id))return
      if(this.speaker&&item.user_bidi_turn_id&&this.speaker!==item.user_bidi_turn_id)return this.reject()
      const record={offset:p.offset_ms,segment:this.segment,speaker:item.user_bidi_turn_id}
      this.pending.set(item.id,record)
      if(this.segment)this.commit()
      record.timeout=setTimeout(()=>this.expire(item.id),this.timing.delegationWaitMs)
      this.settle(item.id)
    }else if(type==='delegation.context.appended'){
      const i=this.acknowledgements.findIndex(x=>x.id===p.delegation_item_id)
      if(i!==-1&&this.acknowledgements.splice(i,1)[0].speak)this.link.receivedContext(p)
    }else if(type==='error')this.link.evidence('provider.delivery_error',{turn:this.link.turn?.id})
  }
  word(piece){
    const {link}=this
    let s=this.segment
    if(s&&piece.end<s.start-this.timing.inputSegmentGapMs)return
    if(!s||piece.start-s.end>=this.timing.inputSegmentGapMs){
      this.finish()
      this.speaker=null
      s=this.segment={id:randomUUID(),start:piece.start,end:piece.end,words:[],bound:-Infinity}
      link.begin(s.id)
    }
    s.start=Math.min(s.start,piece.start)
    s.end=Math.max(s.end,piece.end)
    s.words.push(piece)
    s.words.sort((a,b)=>a.start-b.start)
    s.raw=s.words.map(w=>w.text).join('')
    if(!s.turn){
      link.transcript=s.raw
      link.push('conversation.item.input_audio_transcription.delta',{item_id:s.id,stash:s.raw})
    }
    clearTimeout(this.idle)
    this.idle=setTimeout(()=>this.commit(),this.timing.inputIdleMs)
    for(const id of this.pending.keys())this.settle(id)
  }
  commit(){
    const s=this.segment
    if(!s||s.turn||this.closed)return
    if(this.link.commit())s.turn=this.link.turn
  }
  reject(){this.link.evidence('provider.rejected',{turn:this.link.turn?.id,reason:'unmatched_segment'})}
  remove(id){
    const p=this.pending.get(id)
    if(p){clearTimeout(p.timeout);clearTimeout(p.delay);this.pending.delete(id)}
  }
  expire(id){this.remove(id);this.reject();this.link.schedule()}
  settle(id){
    const p=this.pending.get(id)
    if(!p||!this.segment)return
    clearTimeout(p.delay)
    p.delay=setTimeout(()=>this.dispatch(id),this.timing.delegationSettleMs)
  }
  dispatch(id){
    const p=this.pending.get(id),s=this.segment,{link}=this
    if(!p||!s||this.closed)return
    if(p.segment&&p.segment!==s||p.speaker&&this.speaker&&p.speaker!==this.speaker||
       p.offset<=s.bound||p.offset<s.start||p.offset-s.end>this.timing.inputSegmentGapMs)return this.expire(id)
    const words=s.words.filter(w=>w.end>s.bound&&w.start<=p.offset)
    const text=words.map(w=>w.text).join('').trim()
    if(!text)return
    this.remove(id)
    if(s.turn&&(link.ride.current!==s.turn||s.turn.cancelled))return this.reject()
    if(s.delegation){
      s.id=randomUUID()
      link.begin(s.id)
      link.transcript=text
      s.turn=null
    }
    this.commit()
    if(!s.turn||s.turn!==link.turn)return this.reject()
    s.delegation=id
    s.bound=Math.max(p.offset,...words.map(w=>w.end))
    link.evidence('provider.segment',{turn:s.turn.id,matched:true,startMs:s.start,endMs:s.end,offsetMs:p.offset,characters:text.length})
    if(protectedText(s.raw)||protectedText(text)){
      link.push('input.protected',{turn:s.turn.id})
      return
    }
    if(cleanInput(text)!==cleanInput(s.turn.utterance)){
      link.evidence('provider.revised',{turn:s.turn.id,characters:text.length})
      link.transcript=s.turn.utterance=text
      link.push('input.revised',{turn:s.turn.id,text})
    }
    link.delegate({delegationId:id,inputItemId:s.id,input:{objective:text}})
  }
  audio(frame){
    if(this.closed||!frame?.data)return
    const samples=Buffer.from(frame.data,'base64')
    const voiced=samples.some(x=>x!==0)
    if(!voiced&&!this.response)return
    this.output(null,frame,voiced)
  }
  output(text,frame,voiced=true){
    const {link}=this
    this.commit()
    if(!link.turn&&!link.announcement)return
    if(!this.response){
      this.response={id:randomUUID(),text:''}
      link.present({type:'response.created',response:{id:this.response.id}})
    }
    const response_id=this.response.id
    if(text){
      this.response.text+=text
      link.present({type:'response.output_audio_transcript.delta',response_id,delta:text})
    }
    if(frame)link.present({type:'response.output_audio.delta',response_id,delta:frame.data},frame)
    if(voiced){
      clearTimeout(this.end)
      this.end=setTimeout(()=>this.finish(),this.timing.outputIdleMs)
    }
  }
  finish(){
    clearTimeout(this.end)
    if(!this.response)return
    const {id,text}=this.response
    this.response=null
    if(text)this.link.present({type:'response.output_audio_transcript.done',response_id:id,transcript:text})
    this.link.present({type:'response.done',response_id:id,response:{id,status:'completed'}})
  }
  async update({kind,delegationId:id,content}){
    const speak=kind==='result'
    if(id)this.acknowledgements.push({id,speak})
    await this.link.ch.peer.context({id,text:protectedText(content)?privateReply:content,speak})
    return {accepted:true}
  }
  interrupt(){
    clearTimeout(this.end)
    clearTimeout(this.idle)
    this.response=this.segment=null
    for(const id of this.pending.keys())this.remove(id)
  }
  close(){
    this.closed=true
    this.interrupt()
    this.packets.clear()
    this.acknowledgements=[]
  }
}
