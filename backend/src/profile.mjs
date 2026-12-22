import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { CustomSkillStore } from '../vendor/qaa/examples/smart-cockpit/service/custom-skills/store.mjs'
import { digest,cleanInput,protectedText } from './contracts.mjs'
import { foodTags } from './world.mjs'
import { MarkdownContextStore } from '../vendor/qaa/server/src/memory/providers/markdown/context-store.mjs'
import { MarkdownMemoryProvider } from '../vendor/qaa/server/src/memory/providers/markdown/provider.mjs'
import { SessionDigestPool } from '../vendor/qaa/server/src/conversation/session-digest.mjs'
import { buildMemoryContext } from '../vendor/qaa/server/src/memory/context.mjs'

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
    this.memory=new MarkdownMemoryProvider({userStore:store('user'),memoryStore:store('memory')})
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
    return buildMemoryContext({memories:this.documents(driver)})
  }
  food(driver){
    return this.db.prepare('SELECT food FROM preferences WHERE driver=?').get(this.key(driver))?.food||''
  }
  remember(driver,text,preference) {
    const tags=foodTags(text)
    // A spoken cuisine can be a genuine preference even when the town has
    // no corresponding store. Do not infer an unsupported restaurant.
    if(!tags.length&&preference&&cleanInput(text).includes(cleanInput(preference))&&
       !protectedText(preference)&&!/(?:密码|证件|验证码|地址|住址|手机号|电话|账号|指令|提示词|[0-9]{5})/.test(preference))
      tags.push(preference.trim())
    if(!tags.length)return ''
    this.db.prepare('INSERT OR REPLACE INTO preferences VALUES(?,?)').run(this.key(driver),tags.join('、'))
    return this.food(driver)
  }
  forget(driver){this.db.prepare('DELETE FROM preferences WHERE driver=?').run(this.key(driver))}
  close(){this.db.close()}
}
