import {randomUUID} from 'node:crypto'

const transcript='conversation.item.input_audio_transcription.'
// The service sends floating-point output. Browser playout consumes signed 16-bit samples.
export function pcm16(delta){
  const floats=Buffer.from(delta,'base64')
  if(floats.length%4)throw Error('incomplete_sample')
  const samples=Buffer.alloc(floats.length/2)
  for(let i=0;i<floats.length;i+=4){
    const value=floats.readFloatLE(i)
    if(!Number.isFinite(value))throw Error('invalid_sample')
    samples.writeInt16LE(Math.max(-32768,Math.min(32767,Math.round(value*32768))),i/2)
  }
  return samples.toString('base64')
}
export class DuplexStream{
  normalizeIncoming(message){
    const {type,item_id,delta}=message
    if(type===transcript+'started'||type==='input_audio_buffer.speech_started'){
      this.input=item_id||randomUUID()
      this.words=''
      return {type:'input_audio_buffer.speech_started',item_id:this.input}
    }
    if(type.startsWith(transcript)){
      const id=item_id||this.input
      if(!this.input||id!==this.input)return null
      if(type.endsWith('.delta')){
        this.words=message.stash??message.text??(this.words+(delta||''))
        return {type,item_id:id,stash:this.words}
      }
      if(type!==transcript+'completed'&&type!==transcript+'failed')return null
      // An incomplete recognition never authorizes a command, even if it had partial words.
      const text=type.endsWith('.failed')?'':message.transcript??message.text??this.words
      this.input=null
      this.words=''
      return {type,item_id:id,transcript:text}
    }
    if(!type.startsWith('response.'))return message
    const id=message.response_id||message.response?.id||this.id||randomUUID()
    const events=[]
    if(!this.id||id!==this.id){
      this.id=id
      events.push({type:'response.created',response:{id}})
    }
    if(type==='response.function_call_arguments.done'){
      for(const call of message.items||[message]){
        events.push({type,response_id:id,call_id:call.call_id,name:call.name,arguments:call.arguments??'{}'})
      }
    }else if(type==='response.canceled'||type==='response.cancelled'||type==='response.done'){
      events.push({type:'response.done',response_id:id,response:{id,usage:message.response?.usage||message.usage,
        status:type==='response.done'?'completed':'cancelled'}})
      this.id=null
    }else if(type!=='response.created'){
      const event={...message,type:type.replace('response.output_text.','response.text.'),response_id:id}
      if(type==='response.output_audio.delta')event.delta=pcm16(delta)
      events.push(event)
    }
    return events
  }
}
