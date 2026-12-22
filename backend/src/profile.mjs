import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { digest,cleanInput,protectedText } from './contracts.mjs'
import { foodTags } from './world.mjs'

import {Skills,DriverMemory,Summaries,memoryItemsFromDocuments} from '../engine/driver-data.mjs'

export const privateRoot=fileURLToPath(new URL('../.local/driver/',import.meta.url))

// Only driver-authorized preferences survive a trip. Trip transcripts, orders,
// last stops and passenger cards are not included in this storage.
export class Profiles {
  constructor({root=privateRoot,persistent=false}={}) {
    if(persistent) mkdirSync(root,{recursive:true})
    this.db=new DatabaseSync(persistent?join(root,'driver.sqlite'):':memory:')
    this.db.exec('CREATE TABLE IF NOT EXISTS preferences (driver TEXT PRIMARY KEY, food TEXT NOT NULL)')
    this.summaries=new Summaries(this.db)
    this.memory=new DriverMemory(this.db)
    this.skills=new Skills(this.db)
  }
  key(driver){return digest(['taxi-driver',driver])}
  summaryInfo(driver){return this.summaries.info(this.key(driver))}
  clearSummaries(driver,revision){return this.summaries.clear(this.key(driver),revision)}
  documents(driver){return this.memory.list(this.key(driver))}
  context(driver){
    return memoryItemsFromDocuments(this.documents(driver)).map(item=>item.scopeLabel+'：'+item.text).join('\n')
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
