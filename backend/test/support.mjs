import { mkdirSync,mkdtempSync,rmSync,realpathSync } from 'node:fs'
import { join,dirname,basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Ride } from '../src/ride.mjs'
import { eligible } from '../src/planning.mjs'

export function tempRoot(t) {
  const base=fileURLToPath(new URL('../.local/tests',import.meta.url))
  mkdirSync(base,{recursive:true})
  const path=realpathSync(mkdtempSync(join(base,'trip-')))
  t.after(()=>{
    if(dirname(path)!==realpathSync(base)||!/^trip-[a-z0-9]{6}$/i.test(basename(path))) throw Error('test_cleanup_path')
    rmSync(path,{recursive:true,force:true})
  })
  return path
}
export async function open(t,options={}){
  const ride=await Ride.open(options)
  t.after(()=>ride.close())
  return ride
}
export async function invoke(ride,name,args={},text='操作',source='voice'){
  const [result]=await ride.command(text,[[name,args]],source)
  return result
}
export async function simulatedResearch({goal,tools}) {
  if(goal.kind==='新闻')return (await tools.dispatch('read_bulletins',{})).items.sort((a,b)=>b.at.localeCompare(a.at)).slice(0,goal.count).map(b=>b.id)
  const {items}=await tools.dispatch('find_stops',{})
  const details=await tools.dispatch('inspect_detours',{ids:items.map(s=>s.id)})
  return details.items.filter(x=>eligible(x,goal)).sort((a,b)=>a.seconds-b.seconds).map(s=>s.id).slice(0,goal.count)
}
