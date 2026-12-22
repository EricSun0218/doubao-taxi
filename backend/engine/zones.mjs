export const ZONES={driver:'主驾',passenger:'副驾',rearLeft:'左后',rearRight:'右后'}
export class SeatBatch{
  history=[]
  constructor(options){Object.assign(this,options)}
  start(zone,id){
    if(this.closed||!Object.hasOwn(ZONES,zone))return
    if(!this.batch){
      this.batch=new Map()
      this.collect(true)
      this.deadline=setTimeout(()=>this.flush(true),this.timeoutMs)
    }
    clearTimeout(this.delay)
    this.batch.set(zone+id,{zone,id})
  }
  partial(zone,id,text){const part=this.batch?.get(zone+id);if(part)part.partial=text}
  end(zone,id){const part=this.batch?.get(zone+id);if(part)part.ended=true}
  discard(){this.flush(true)}
  final(zone,id,text){
    const part=this.batch?.get(zone+id)
    if(!part)return
    part.text=text.trim()
    if([...this.batch.values()].every(x=>x.text))this.delay=setTimeout(()=>this.flush(),this.mergeMs)
  }
  text(rows){
    for(const {zone,text}of rows){
      const id=String(this.batch?.size||0)
      this.start(zone,id);this.end(zone,id);this.final(zone,id,text)
    }
  }
  flush(failed=false){
    if(!this.batch)return
    clearTimeout(this.deadline);clearTimeout(this.delay)
    const entries=[...this.batch.values()]
    this.batch=null
    this.collect(false)
    const ok=!failed&&entries.every(e=>e.text)
    const text=entries.map(e=>'【'+ZONES[e.zone]+'】'+(e.text||'')).join('\n')
    const row={text,status:ok?'submitted':'failed'}
    this.history.unshift(row)
    this.publish(row)
    if(ok)this.submit([row])
  }
  snapshot(){return {history:structuredClone(this.history)}}
  close(){this.closed=true;this.flush(true)}
}
