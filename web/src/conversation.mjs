import {e} from './icons.mjs'

// A page-local conversation. Recognition revisions replace the same driver's
// line. Only final responses enter the log, never speculative captions.
export class Conversation {
  turns=new Map()
  messages=[]
  clear(){
    this.turns.clear()
    this.messages.length=0
  }
  hear({turn,text}){
    if(!text)return
    let record=this.turns.get(turn)
    if(!record){
      record={}
      this.turns.set(turn,record)
      this.messages.push(record)
    }
    record.input=text
  }
  reply({text,turn,playingOut,announcement}){
    if(playingOut||!text)return
    const record=this.turns.get(turn)
    if(record&&!announcement)record.response=text
    this.messages.push({answer:text})
  }
  body(){
    if(!this.messages.length)return '<p class="hint">这趟还没聊过天。</p>'
    return '<ol class="chat-log" role="log" aria-label="本趟对话">'+this.messages.map(row=>{
      const who=row.input?'你':'豆包'
      return '<li'+(row.input?' class="mine"':'')+'><b>'+who+'</b><p>'+e(row.input||row.answer)+'</p></li>'
    }).join('')+'</ol>'
  }
}
