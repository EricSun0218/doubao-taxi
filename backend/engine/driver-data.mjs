import {randomUUID} from 'node:crypto'
import {digest} from '../src/contracts.mjs'

export class Skills{
  constructor(db){
    this.db=db
    db.exec('CREATE TABLE IF NOT EXISTS skills (owner TEXT, name TEXT, data TEXT NOT NULL, PRIMARY KEY(owner,name))')
  }
  list(owner){return this.db.prepare('SELECT data FROM skills WHERE owner=? ORDER BY name').all(owner).map(x=>JSON.parse(x.data))}
  find(owner,name){
    const row=this.db.prepare('SELECT data FROM skills WHERE owner=? AND name=?').get(owner,name)
    return row&&JSON.parse(row.data)
  }
  remove(owner,name){
    const old=this.find(owner,name)
    if(old)this.db.prepare('DELETE FROM skills WHERE owner=? AND name=?').run(owner,name)
    return old
  }
  put(owner,args){
    const {name,description,trigger,reminder,instructions}=args
    if(!name.trim()||name.length>80||!description.trim())return
    const skill={skillId:randomUUID(),kind:args.kind||(trigger?'event':'workflow'),name,description}
    if(skill.kind==='event'){
      if(trigger?.type!=='vehicle_temperature'||!reminder?.trim())return
      const field=trigger.field||({rear:'rearTemp',passenger:'passengerTemp'})[trigger.zone]||'acTemp'
      if(!['acTemp','passengerTemp','rearTemp'].includes(field))return
      if(trigger.min==null&&trigger.max==null||trigger.min>trigger.max)return
      Object.assign(skill,{trigger:{...trigger,field},reminder})
    }else{
      if(!instructions?.trim())return
      skill.instructions=instructions
    }
    this.db.prepare('INSERT OR REPLACE INTO skills VALUES(?,?,?)').run(owner,name,JSON.stringify(skill))
    return skill
  }
}
const scopes=['user','memory']
export class DriverMemory{
  constructor(db){
    this.db=db
    db.exec('CREATE TABLE IF NOT EXISTS memory (owner TEXT, scope TEXT, body TEXT NOT NULL, PRIMARY KEY(owner,scope))')
  }
  list(owner){
    const saved=this.db.prepare('SELECT scope,body FROM memory WHERE owner=?').all(owner)
    return scopes.map(scope=>{
      const content=saved.find(x=>x.scope===scope)?.body||''
      return {scope,content,editable:true,revision:digest([owner,scope,content])}
    })
  }
  apply(owner,changes){
    let changed=false
    this.db.exec('BEGIN IMMEDIATE')
    try{
      for(const change of changes){
        const doc=this.list(owner).find(x=>x.scope===change.document)
        if(!doc||change.expectedRevision&&change.expectedRevision!==doc.revision)throw Error('stale_revision')
        let text=doc.content
        if(change.append?.trim()&&!text.split('\n').includes(change.append.trim()))
          text=[text,change.append.trim()].filter(Boolean).join('\n')
        for(const {old_text:old,new_text:next} of change.edits||[]){
          if(!old||typeof next!=='string'||text.split(old).length!==2)throw Error('ambiguous_edit')
          text=text.replace(old,()=>next)
        }
        text=text.trim()
        if(text===doc.content)continue
        if(text.length>8000)throw Error('memory_full')
        if(text)this.db.prepare('INSERT OR REPLACE INTO memory VALUES(?,?,?)').run(owner,doc.scope,text)
        else this.db.prepare('DELETE FROM memory WHERE owner=? AND scope=?').run(owner,doc.scope)
        changed=true
      }
      this.db.exec('COMMIT')
      return {changed}
    }catch(e){this.db.exec('ROLLBACK');throw e}
  }
}
export function memoryItemsFromDocuments(docs){
  return docs.flatMap(({scope,revision,content})=>{
    let comment=false
    const entries=[]
    for(const [lineIndex,line] of content.split('\n').entries()){
      if(line.includes('<!--'))comment=true
      if(comment){if(line.includes('-->'))comment=false;continue}
      if(!line.trim()||/^#+\s/.test(line.trim()))continue
      entries.push({scope,scopeLabel:scope==='user'?'司机':'偏好',revision,lineIndex,text:line.trim().replace(/^[-*]\s+/,'')})
    }
    return entries
  })
}
export function memoryDeletionChange(docs,item){
  const doc=docs.find(d=>d.scope===item.scope&&d.revision===item.revision)
  const lines=doc.content.split('\n')
  lines.splice(item.lineIndex,1)
  return {document:item.scope,expectedRevision:item.revision,edits:[{old_text:doc.content,new_text:lines.join('\n')}]}
}
export class Summaries{
  constructor(db){
    this.db=db
    db.exec('CREATE TABLE IF NOT EXISTS trips (id TEXT PRIMARY KEY, owner TEXT NOT NULL, data TEXT NOT NULL)')
  }
  record({ownerId,sessionId,...fields}){
    const data={...fields,when:new Date().toLocaleDateString('zh-CN')}
    this.db.prepare('INSERT OR REPLACE INTO trips VALUES(?,?,?)').run(sessionId,ownerId,JSON.stringify(data))
    this.db.prepare('DELETE FROM trips WHERE owner=? AND rowid NOT IN (SELECT rowid FROM trips WHERE owner=? ORDER BY rowid DESC LIMIT 80)').run(ownerId,ownerId)
  }
  search({ownerId,query='',limit=80}){
    return this.db.prepare('SELECT data FROM trips WHERE owner=? ORDER BY rowid DESC').all(ownerId)
      .map(x=>JSON.parse(x.data)).filter(x=>!query||x.gist.includes(query)||x.topics.some(t=>query.includes(t))||x.work.some(w=>w.objective.includes(query))).slice(0,limit)
  }
  info(owner){
    const keys=this.db.prepare('SELECT id FROM trips WHERE owner=? ORDER BY rowid DESC').all(owner)
    return {count:keys.length,revision:digest(keys)}
  }
  clear(owner,revision){
    if(this.info(owner).revision!==revision)return false
    return this.db.prepare('DELETE FROM trips WHERE owner=?').run(owner).changes>0
  }
}
