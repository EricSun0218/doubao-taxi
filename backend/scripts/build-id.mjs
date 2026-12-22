import { readFileSync, readdirSync } from 'node:fs'
import { digest, prompt, definitions, productionVersion } from '../src/contracts.mjs'
import { currentModel } from '../src/deepseek.mjs'

const src=new URL('../src/',import.meta.url)
const ids=Object.fromEntries(readdirSync(src).filter(f=>f.endsWith('.mjs')).sort()
  .map(f=>[f,digest(readFileSync(new URL(f,src),'utf8').replaceAll('\r',''))]))
const lock=digest(JSON.parse(readFileSync(new URL('../package-lock.json',import.meta.url))))
const runtime=['../lab/','../bench/','../../web/live/'].flatMap(relative=>{
  const base=new URL(relative,import.meta.url)
  return readdirSync(base).filter(n=>n.endsWith('.mjs')).sort().map(n=>[relative+n,digest(readFileSync(new URL(n,base),'utf8').replaceAll('\r',''))])
})
// The same protocol files may call a different task manager, input runtime
// or vehicle service. A change in any shipped implementation invalidates a run.
const engine=new URL('../engine/',import.meta.url)
const handlers=readdirSync(engine,{recursive:true}).map(f=>f.replaceAll('\\','/'))
  .filter(f=>/\.(?:m?js|json)$/.test(f)&&!/(?:^|\/)(?:test|bench)\//.test(f)).sort()
  .map(f=>[f,digest(readFileSync(new URL(f,engine),'utf8').replaceAll('\r',''))])
const clientLock=digest(JSON.parse(readFileSync(new URL('../../web/package-lock.json',import.meta.url))))
const build=digest([ids,lock,runtime,clientLock,handlers])
export function stamp(version=productionVersion) {
  return {version,build,ids,lock,model:currentModel(),voiceModel:'codex-live-host-default',
    promptHash:digest(prompt({version})),toolHash:digest(definitions)}
}
