import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { CustomSkillStore } from '../vendor/qaa/examples/smart-cockpit/service/custom-skills/store.mjs'
import {privateDriverData} from './evidence.mjs'
import {safeExchange} from './dialogue.mjs'
import { digest } from './contracts.mjs'
import { MarkdownContextStore } from '../vendor/qaa/server/src/memory/providers/markdown/context-store.mjs'
import { MarkdownMemoryProvider } from '../vendor/qaa/server/src/memory/providers/markdown/provider.mjs'
import { FrontendMemoryRuntime } from '../vendor/qaa/server/src/memory/runtime.mjs'
import { SessionDigestPool } from '../vendor/qaa/server/src/conversation/session-digest.mjs'
import { memoryFrontend } from '../vendor/qaa/server/src/memory/frontend.mjs'

// In-memory rides use the identical edit and revision semantics, with no files.
class VolatileDocument extends MarkdownContextStore{
  content=new Map()
  readRaw(owner){return this.content.get(owner)||''}
  persist(owner,text){this.content.set(owner,text.trim())}
}

export const privateRoot=fileURLToPath(new URL('../.local/driver/',import.meta.url))

// Only driver-authorized preferences survive a trip. Trip transcripts, orders,
// last stops and passenger cards are not included in this storage.
export class Profiles {
  constructor({root=privateRoot,persistent=false}={}) {
    if(persistent) mkdirSync(root,{recursive:true})
    this.db=new DatabaseSync(persistent?join(root,'driver.sqlite'):':memory:')
    this.db.exec('CREATE TABLE IF NOT EXISTS preferences (driver TEXT PRIMARY KEY, food TEXT NOT NULL)')
    const store=scope=>persistent?
      new MarkdownContextStore({scope,filePath:join(root,'memory',scope+'.md'),onWarning:()=>{}}):
      new VolatileDocument({scope})
    this.summaries=new SessionDigestPool({filePath:persistent?join(root,'trip-summaries.json'):null,onWarning:()=>{}})
    const provider=new MarkdownMemoryProvider({userStore:store('user'),memoryStore:store('memory')})
    this.memory=new FrontendMemoryRuntime({provider})
    this.skills=new CustomSkillStore({root:join(root,'skills')})
  }
  key(driver){return digest(['taxi-driver',driver])}
  summaryInfo(driver){
    const key=this.key(driver)
    const count=this.summaries.count(key)
    return {count,revision:digest(this.summaries.owners.get(key)||[])}
  }
  clearSummaries(driver,revision){
    const info=this.summaryInfo(driver)
    if(!info.count||info.revision!==revision)return false
    const key=this.key(driver),before=this.summaries.owners.get(key)
    this.summaries.owners.delete(key)
    if(this.summaries.store&&!this.summaries.save()){
      this.summaries.owners.set(key,before)
      return false
    }
    return true
  }
  documents(driver){
    return this.memory.list(this.key(driver))
  }
  context(driver){
    return memoryFrontend.context({memories:this.documents(driver)})
  }
  // Resolve against the same live documents the speaker sees. Do not give a
  // worker the profile, another owner's data, or the ability to change it.
  lookup(driver,{scope,query}){
    const key=query?.trim().toLowerCase()
    const lines=scope==='food'?[this.food(driver)]:key?
      this.documents(driver).filter(d=>d.scope===scope).flatMap(d=>d.content.split(/\r?\n/)):[]
    return lines.map(s=>s.trim()).filter(s=>safeExchange(s)&&!privateDriverData(s)&&
      (!key||s.toLowerCase().includes(key)))
  }
  food(driver){
    return this.db.prepare('SELECT food FROM preferences WHERE driver=?').get(this.key(driver))?.food||''
  }
  remember(driver,preference) {
    const value=preference?.trim()
    if(!value)return ''
    this.db.prepare('INSERT OR REPLACE INTO preferences VALUES(?,?)').run(this.key(driver),value)
    return this.food(driver)
  }
  forget(driver){this.db.prepare('DELETE FROM preferences WHERE driver=?').run(this.key(driver))}
  close(){this.db.close();return this.memory.close()}
}
