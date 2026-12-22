import { writeFileSync,mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { Ride } from '../src/ride.mjs'
import { paired,stats } from '../src/quality.mjs'
import { digest,definitions,prompt,versions,productionVersion } from '../src/contracts.mjs'
import { currentModel } from '../src/deepseek.mjs'
import { evidenceRoot } from './voice-corpus.mjs'

// Fully crossed deterministic intervention. The simulated provider intentionally
// omits the optional zone on its follow-up. No reference replies enter the agent.
export function drivers() {
  const cases=[]
  for(const zone of ['driver','passenger','rear','all'])
    for(const distraction of ['none','music','invalid','weather'])
      for(const delta of [-2,-1,1,2]){
        cases.push({id:zone+'-'+distraction+'-'+delta,zone,distraction,delta})
      }
  return cases
}
const side={driver:'主驾',passenger:'副驾',rear:'后排',all:'全车'}
export async function contextCase(c,inheritZone,observe) {
  const r=await Ride.open({inheritZone,version:productionVersion})
  const op='vehicle_temperature_control'
  try{
    await r.command(side[c.zone]+'调到二十四度',[[op,{action:'set',zone:c.zone,temperature:24}]])
    const other={music:['music_volume_control',{action:'set',volume:4}],weather:['weather',{}],
      invalid:[op,{action:'set',zone:c.zone==='rear'?'passenger':'rear',temperature:40}]}[c.distraction]
    if(other)await r.command(c.distraction==='invalid'?'调到四十度':'再做一件事',[other])
    const before=r.snapshot()
    const t=performance.now()
    await r.command('再'+(c.delta<0?'低':'高')+Math.abs(c.delta)+'度',[[op,{action:c.delta<0?'decrease':'increase',delta:Math.abs(c.delta)}]])
    const latency=performance.now()-t
    const after=r.snapshot()
    const pass=Object.entries({driver:'acTemp',passenger:'passengerTemp',rear:'rearTemp'}).every(([target,key])=>{
      const requested=target===c.zone||c.zone==='all'
      return before.vehicle[key]===(requested?24:25)&&after.vehicle[key]===(requested?24+c.delta:25)
    })&&after.music.volume===before.music.volume
    observe?.(before,after,r.journal.events.filter(e=>e.turn===r.turn))
    return {pass,latencyMs:Math.round(latency*1000)/1000,modelCalls:r.modelRequests}
  }finally{await r.close()}
}
export async function experiment(onProgress=()=>{}){
  const samples=drivers()
  const rows=[]
  for(const [i,c] of samples.entries()){
    const row={...c}
    // Alternate order to avoid consistently assigning first-run overhead to one arm.
    for(const flag of i%2?[true,false]:[false,true])row[flag?'b':'a']=await contextCase(c,flag)
    rows.push(row)
    if(rows.length%8===0)onProgress(rows.length)
  }
  const outcome=paired(rows.map(r=>r.a.pass),rows.map(r=>r.b.pass))
  return {
    id:'zone-inheritance',mode:'deterministic-intervention',hypothesis:'在相同工具调用缺少温区时，继承上一次成功温区能降低作用于错误座位的概率。',
    control:'只使用工具默认值',treatment:'运行时记录上一次成功温区并在相对调温时补全',
    metric:'三温区全部符合目标，非目标座位及音量不变',
    scope:'合成工具输入的穷举测试。置信区间和配对检验仅作方法演示，模板彼此相关，不能外推真实人群。',
    version:productionVersion,promptHash:digest(prompt({version:productionVersion})),toolHash:digest(definitions),samplesHash:digest(samples),
    model:currentModel(),promptHistory:Object.fromEntries(Object.entries(versions).map(([id,x])=>[id,{hash:digest(x.rules),note:x.delta}])),
    outcome,latency:{a:stats(rows.map(v=>v.a.latencyMs)),b:stats(rows.map(v=>v.b.latencyMs))},rows
  }
}
if(import.meta.main){
  const result=await experiment()
  mkdirSync(evidenceRoot,{recursive:true})
  writeFileSync(join(evidenceRoot,'intervention.json'),JSON.stringify(result,null,2))
  console.log(result.outcome)
  if(result.outcome.b.passes!==result.outcome.b.n||result.outcome.losses)process.exitCode=1
}
