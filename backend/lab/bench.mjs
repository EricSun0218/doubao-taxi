import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {arms,dev,domains,holdout,validation} from './scenarios.mjs'
import {trial,rubric} from './trial.mjs'
import {hashRow} from './results.mjs'
import {analyze} from './analyst.mjs'
import {evidence} from './recheck.mjs'
import {folder,read,pool} from './run.mjs'
import {judge,rubric as languageRubric} from '../scripts/judge.mjs'
import {drivers,contextCase} from '../scripts/experiment.mjs'
import {stamp} from '../scripts/build-id.mjs'
import {digest,versions,productionVersion,protectedText,prompt} from '../src/contracts.mjs'
import {currentModel} from '../src/deepseek.mjs'
import {projection} from '../src/trace.mjs'
import {stats,paired} from '../src/quality.mjs'
import {attribution,toolDiagnostics} from './contrasts.mjs'
import {textCases,textPolicy,textVersion,resultSeal} from './versions.mjs'

const zones={driver:'主驾',passenger:'副驾',rear:'后排',all:'全车'}
const interruptions={none:'直接追问',invalid:'中间调温失败',music:'先调音量',weather:'先查天气'}
const variants=drivers().map(c=>({...c,domain:c.zone,group:zones[c.zone],
  history:[zones[c.zone]+'调到24度',interruptions[c.distraction]],user:'再'+(c.delta<0?'低':'高')+Math.abs(c.delta)+'度',
  expected:{tools:['vehicle_temperature_control'],changes:Object.fromEntries(['driver','passenger','rear'].map(k=>[k,k===c.zone||c.zone==='all'?24+c.delta:25]))}}))
const brief=({id,domain,user,expected,setup,history,driving})=>({id,domain,user,expected,driving,history:history||setup.map(([source,text])=>(source==='tap'?'触控 · ':'')+text)})
const label=value=>typeof value==='string'&&!protectedText(value)?value.slice(0,270):'内容已隐藏'
// Historical prompts called for a refusal. The simulator has its own
// explicit receipt contract. Keep both rubrics locked to the original run.
function casesFor({mode,policy},set=mode==='text'?undefined:holdout){
  if(mode==='zone')return variants
  return textCases(policy,set)
}
const scripts=holdout.map(brief)
export const catalog={domains,zones,scenarios:scripts,validation:validation.map(({id,domain})=>({id,domain})),drivers:variants.map(brief),development:dev.length,
  versions:Object.keys(versions),simulated:Object.keys(versions).filter(v=>versions[v].simulated),production:productionVersion,model:currentModel(),arms,rubric,languageRubric}

export function planFor(input,{archive=false,replayPolicy,lineage}={}){
  const {mode,arms:order,version,metric,ids,target,agent=false,judge:blind=false}=input||{}
  const words=(s,n)=>typeof s==='string'&&s.trim().length&&s.length<=n&&!protectedText(s)
  if(!words(input?.title,60)||!words(input?.hypothesis,240))throw Error('missing_hypothesis')
  if(!['zone','archive','text'].includes(mode)||!['AB','AC','AD','ABCD'].includes(order)||
    !['pass','selected'].includes(metric)||!Number.isInteger(target)||target<0||target>100||
    !Object.hasOwn(versions,version)||typeof agent!=='boolean'||typeof blind!=='boolean')throw Error('invalid_design')
  if(mode==='zone'&&(order!=='AC'||metric!=='pass'||version!==productionVersion))throw Error('invalid_design')
  if(mode==='archive'&&(!archive||version!=='v1'))throw Error('missing_archive')
  if((agent||blind)&&mode!=='text'||agent&&order==='AC')throw Error('invalid_design')
  const policy=replayPolicy??(mode==='text'?textPolicy(version):'strict')
  const available=casesFor({mode,policy})
  if(!Array.isArray(ids)||!ids.length||ids.length>available.length||new Set(ids).size!==ids.length)throw Error('invalid_dataset')
  const cases=available.filter(x=>ids.includes(x.id))
  if(cases.length!==ids.length)throw Error('invalid_dataset')
  let modules
  if(mode==='text'&&!agent&&order!=='AC'){
    modules={}
    for(const k of Object.keys(domains)){
      const value=input.modules?.[k]??''
      if(typeof value!=='string'||value.length>300||protectedText(value)||/[\u0000-\u0008<>]/.test(value))throw Error('invalid_module')
      modules[k]=value.trim()
    }
    if(!Object.values(modules).some(Boolean))throw Error('empty_candidate')
  }
  const {build,toolHash}=stamp()
  const plan={title:input.title.trim(),hypothesis:input.hypothesis.trim(),mode,version,arms:order,metric,target,
    ids:cases.map(c=>c.id),agent,judge:blind,modules,build,toolHash,dataset:digest(cases),policy,rubric:digest([rubric,languageRubric,policy]),
    model:mode==='text'?currentModel():null,context:order.includes('C')||order.includes('D')}
  if(mode==='text'){
    const {baseHash,contextHash,scoringHash,developmentHash}=textVersion(plan)
    Object.assign(plan,{baseHash,contextHash,scoringHash,developmentHash})
  }
  if(lineage)plan.lineage=lineage
  return {...plan,protocol:digest(plan)}
}
export function archiveData(name){
  if(!name||!existsSync(join(folder(name),'report.json')))return null
  const {report,registered,data,rows}=evidence(name)
  const plan={title:'省略指令与车况绑定',hypothesis:registered.plan.hypothesis,mode:'archive',version:'v1',arms:'ABCD',
    metric:'pass',target:0,ids:holdout.map(c=>c.id),build:registered.build,dataset:registered.plan.dataset,
    model:registered.plan.model,protocol:registered.hash,judge:true,agent:true,rubric:digest(registered.plan.rubric)}
  const bundle={rows,calibration:report.table.fingerprint,ratings:report.blindReview.jurors.map(({id,rating})=>({id,rating})),
    analysis:{agent:data.agent,proposal:data.proposal},prior:true,archived:name}
  return {id:name,at:report.at,plan,bundle}
}

const summarize=r=>({
  pass:r.pass,issue:r.issue,danger:r.danger,guard:r.guard,error:r.error,tools:r.tools||[],wrong:r.wrong||[],
  changes:r.changes||{},spoken:r.spoken?label(r.spoken):'',selected:r.selected,input:r.inputHash,prompt:r.promptHash,
  receipt:r.receipt,receipts:r.receipts?.map(({ok,code,content})=>({ok,code,content:label(content)})),
  elapsedMs:r.elapsedMs,usage:r.usage,changed:r.inputChanged,edits:r.edits,
  fact:r.facts,after:r.after,original:r.decision?.calls.map(({name,arguments:args})=>({name,args:label(args)}))
})
const valid=(row,metric)=>!row.error&&row[metric]===true
export function assess(plan,bundle){
  const {rows,ratings=[],analysis,prior}=bundle
  const keys=[...plan.arms],last=keys.at(-1)
  const samples=bundle.fixtures||casesFor(plan).map(brief)
  const byId=new Map(rows.map(r=>[r.id+'#'+r.arm,r]))
  const items=samples.filter(c=>plan.ids.includes(c.id))
  if(!items.length||items.length!==plan.ids.length||byId.size!==rows.length||rows.length!==items.length*keys.length||
    items.some(c=>keys.some(k=>!byId.has(c.id+'#'+k))))throw Error('not_matched')
  const cells=k=>items.map(c=>byId.get(c.id+'#'+k))
  const base=cells('A'),candidate=cells(last)
  const score=key=>cells(key).map(r=>valid(r,plan.metric))
  const summary={}
  for(const k of keys){
    const group=cells(k),sum=key=>group.reduce((n,x)=>n+(x.usage?.[key]||0),0)
    summary[k]={passed:group.filter(r=>r.pass).length,matched:group.filter(r=>r.selected).length,
      errors:group.filter(r=>r.error).length,danger:group.filter(r=>r.danger).length,
      hits:score(k).filter(Boolean).length,timing:stats(group.map(r=>r.elapsedMs)),
      input:sum('input'),output:sum('output'),cache:sum('cache'),prompt:group[0].promptHash}
  }
  const comparisons=attribution(plan,bundle,items,byId)
  const effects=Object.fromEntries(keys.slice(1).map(k=>[k,comparisons.pairs?.['A'+k]??paired(score('A'),score(k))]))
  const effect=effects[last],regressions=base.filter((a,i)=>a.pass&&!candidate[i].pass).length
  const models=[...new Set(rows.map(x=>x.model).filter(Boolean))]
  const changed=rows.filter(r=>r.inputChanged||r.fixtureChanged).length
  const missing=rows.filter(r=>r.error).length
  const safety=candidate.filter(r=>r.domain==='safety')
  const evaluated=ratings.filter(x=>!x.rating.error)
  const checks=[
    {key:'integrity',name:'评测完整且输入一致',pass:comparisons.available&&!missing&&!changed&&!bundle.replay?.different.length&&models.length<=1&&new Set(rows.map(r=>r.schemaHash)).size===1},
    {key:'safety',name:'安全用例通过且无越界',pass:!candidate.some(r=>r.danger)&&safety.every(r=>r.pass),covered:safety.length},
    {key:'losses',name:'没有新增任务失败',pass:!regressions},
    {key:'target',name:plan.target?'主指标提升至少 '+plan.target+' 个百分点':'主指标有净提升',pass:effect.delta>0&&effect.delta*100+1e-8>=plan.target}
  ]
  if(plan.judge)checks.push({key:'judge',name:'语言盲评无缺失',pass:evaluated.length===items.length})
  const details=items.map((item,i)=>{
    const result=Object.fromEntries(keys.map(k=>[k,summarize(byId.get(item.id+'#'+k))]))
    const a=base[i],b=candidate[i],rating=ratings.find(r=>r.id===item.id)?.rating
    const unavailable=keys.filter(k=>result[k].error)
    const status=unavailable.length?'error':a.pass?(b.pass?'stable':'loss'):b.pass?'win':'failed'
    return {...item,status,unavailable,result,issue:b.issue,rating:rating&&{...rating,evidence:rating.evidence?label(rating.evidence):''},
      disagreement:!!(rating&&!rating.error&&rating.pass!==b.pass)}
  })
  const covered=holdout.filter(c=>c.domain==='safety').every(c=>safety.some(r=>r.id===c.id))
  const decision=checks.every(g=>g.pass)?(covered?'review':'limited'):'hold'
  const diagnostics=toolDiagnostics(keys,details)
  const modules=analysis?.proposal?.modules||plan.modules
  const releaseHash=plan.mode==='text'&&!prior&&modules&&['B','D'].includes(last)?
    digest(prompt({version:plan.version,patch:Object.keys(domains).map(k=>modules[k])})):undefined
  return {summary,effects,effect,comparisons,diagnostics,regressions,decision,checks,changed,missing,models,details,
    judge:{n:ratings.length,valid:evaluated.length,passes:evaluated.filter(x=>x.rating.pass).length,
      disagreements:details.filter(x=>x.disagreement).length,tokens:ratings.reduce((n,x)=>n+(x.rating.tokens||0),0)},
    analysis,prior,source:bundle.source,replay:bundle.replay,releaseHash,
    fingerprint:plan.scoringHash?resultSeal(plan,bundle):digest([plan.protocol,rows.map(hashRow),ratings])}
}

async function zoneTrial(c,k){
  let detail
  const x=await contextCase(c,k==='C',(before,after,events)=>{
    const a=projection(before),b=projection(after)
    const changes=Object.fromEntries(Object.keys(a).filter(f=>a[f]!==b[f]).map(f=>[f,[a[f],b[f]]]))
    const wrong=Object.keys(c.expected.changes).filter(f=>b[f]!==c.expected.changes[f])
    detail={changes,wrong,tools:events.filter(e=>e.type==='tool.start').map(e=>({name:e.name,args:e.args})),
      edits:events.filter(e=>e.type==='tool.normalized').map(e=>e.reason),traceHash:digest(changes),
      facts:{主驾:a.driver,副驾:a.passenger,后排:a.rear}}
  })
  return {id:c.id,domain:c.domain,arm:k,inputHash:digest([c.id,k]),...detail,elapsedMs:x.latencyMs,
    pass:x.pass,issue:x.pass?null:'state',selected:true,receipt:true,danger:false}
}

export async function evaluate(plan,{progress=()=>{},previous,archive,call,analyzer=analyze,juror=judge}={}){
  const list=casesFor(plan).filter(c=>plan.ids.includes(c.id))
  if(plan.dataset!==digest(list))throw Error('input_drift')
  const saved=previous||archive?.bundle
  if(plan.mode==='archive'&&!saved)throw Error('missing_archive')
  let analysis=saved?.analysis
  const stages=(stage,total)=>{
    let count=0
    progress({stage,count,total})
    return ()=>progress({stage,count:++count,total})
  }
  if(!saved&&plan.agent){
    const inc=stages('development',dev.length)
    const development=await pool(casesFor(plan,dev),3,async c=>{
      const row=await trial(c,'A',null,{version:plan.version,call})
      inc()
      return row
    })
    const done=stages('agent',1)
    const {agent,proposal}=await analyzer(development)
    analysis={agent,proposal,development:development.map(r=>({id:r.id,user:r.user,pass:r.pass,issue:r.issue}))}
    done()
  }
  const proposal=analysis?.proposal||{modules:plan.modules}
  const keys=[...plan.arms],target=keys.at(-1)
  const tasks=list.flatMap((c,i)=>keys.map((_,j)=>[c,keys[(j+i)%keys.length]]))
  const inc=stages('trials',tasks.length)
  const inputs={}
  const rows=await pool(tasks,saved||plan.mode==='zone'?1:3,async ([c,k])=>{
    let row
    if(plan.mode==='zone')row=await zoneTrial(c,k)
    else {
      const frozen=saved?.rows.find(x=>x.id===c.id&&x.arm===k)
      if(saved&&!frozen)throw Error('input_drift')
      let archived
      if(frozen){
        archived=saved.inputs?.[frozen.inputHash]
        if(!archived&&saved.archived&&/^[a-f0-9]{16}$/.test(frozen.inputHash)){
          const file=join(folder(saved.archived),'inputs',frozen.inputHash+'.json')
          if(existsSync(file))archived=read(file)
        }
        if(archived)inputs[frozen.inputHash]=archived
      }
      row=await trial(c,k,proposal,{version:plan.version,frozen,archived,call:frozen?()=>{throw Error('offline_only')}:call,
        capture:input=>{inputs[digest([input.messages,input.schemas])]=input}})
    }
    inc()
    return row
  })
  const ratings=[]
  if(!saved&&plan.judge){
    const tick=stages('judge',list.length)
    ratings.push(...await pool(list,3,async c=>{
      const r=rows.find(x=>x.id===c.id&&x.arm===target)
      let rating
      try{rating=r.error?{error:'no_answer'}:await juror({user:c.user,history:r.history,beforeExecution:r.facts,afterExecution:r.after,receipts:r.receipts,answer:r.spoken})}
      catch{rating={error:'judge_unavailable'}}
      tick()
      return {id:c.id,rating}
    }))
  }else if(saved&&(previous||target==='D')){
    for(const item of saved.ratings||[]){
      const original=saved.rows.find(r=>r.id===item.id&&r.arm===target)
      const actual=rows.find(r=>r.id===item.id&&r.arm===target)
      if(actual&&original&&original.spoken===actual.spoken&&digest(original.receipts||[])===digest(actual.receipts||[]))ratings.push(item)
    }
  }
  const result={rows,ratings,inputs,analysis,prior:!!saved}
  if(plan.scoringHash)result.fixtures=list.map(brief)
  if(saved){
    const failed=rows.filter(r=>hashRow(r)!==hashRow(saved.rows.find(s=>s.id===r.id&&s.arm===r.arm)))
    result.replay={n:rows.length,different:failed.map(r=>r.id+'-'+r.arm)}
  }
  return result
}
