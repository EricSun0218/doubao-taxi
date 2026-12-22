export class Notebook{
  rows=new Map()
  show(list){return (this.rows.get(list)||[]).map(text=>({text}))}
  lists(){return Array.from(this.rows,([list,entries])=>({list,count:entries.length}))}
  change(action,list,items){
    if(action==='lists')return {lists:this.lists()}
    if(!list)return {error:true,error_code:'missing_notes_target',user_message:'请说出清单名称。'}
    if(!this.rows.has(list)&&action!=='add')return {status:'not_found'}
    if(action==='show')return {list,items:this.show(list)}
    if(action==='drop')this.rows.delete(list)
    if(action==='clear')this.rows.set(list,[])
    if(action==='add'){
      const before=this.rows.get(list)||[]
      const added=[...new Set(items.map(x=>x.trim()).filter(x=>x&&!before.includes(x)))]
      if(added.length+before.length>256)return {status:'list_full'}
      this.rows.set(list,[...before,...added])
      return {list,added}
    }
    if(action==='remove'){
      const entries=this.rows.get(list)
      const removed=new Set(),missing=[]
      for(const item of items){
        const options=entries.includes(item)?[item]:entries.filter(x=>x.includes(item))
        if(options.length>1)return {status:'ambiguous',candidates:options}
        if(!options.length)missing.push(item)
        else removed.add(options[0])
      }
      if(!removed.size)return {status:'not_found'}
      this.rows.set(list,entries.filter(x=>!removed.has(x)))
      return {list,not_found:missing}
    }
    return {list}
  }
}
