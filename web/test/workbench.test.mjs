import test from 'node:test'
import assert from 'node:assert/strict'
import {planFor,assess,catalog} from '../../backend/lab/bench.mjs'
import {benchAction,benchBody,benchField,draftFor} from '../src/workbench.mjs'

function example({reused=2,stale=false,bits=['0011','1111'],arms='ABCD'}={}){
  const ids=catalog.scenarios.slice(0,bits.length).map(c=>c.id)
  const lineage=reused==null?undefined:{kind:'retest',source:'original',reused:ids.slice(0,reused),pins:[]}
  const plan=planFor({title:'分区继承',hypothesis:'省略对象时能否减少误调',mode:'text',version:catalog.production,
    metric:'pass',target:0,modules:{vehicle:'核对调温位置。'},arms,ids},{lineage})
  const rows=ids.flatMap((id,i)=>[...arms].map(arm=>{
    const pass=bits[i]['ABCD'.indexOf(arm)]==='1'
    return {id,arm,pass,selected:true,user:id,history:[],facts:{driver:25},model:'test',promptHash:'AC'.includes(arm)?'p0':'p1',
      schemaHash:'s',inputHash:id+arm,issue:pass?null:'state',danger:false,tools:[],changes:{}}
  }))
  const result=assess(plan,{rows})
  const current={id:'sample',at:0,plan,result,version:{stale,drift:stale?['上下文与执行机制已变化']:[]}}
  const runs=[{id:'sample',title:plan.title,state:'done',arms,mode:'text',kind:lineage?.kind,stale,decision:result.decision,
    baseline:result.effect.a.passes,candidate:result.effect.b.passes,n:ids.length}]
  const d={bench:{current,catalog,runs,reviews:[],pins:[]}}
  const ui={page:'report',notes:{},drafts:{}}
  const report=benchBody('experiments',d,ui)
  return {report,list:benchBody('experiments',d,{page:'list'}),sample:id=>benchBody('cases',d,{...ui,sample:ids[id]}),
    retest:()=>{
      benchAction('retest',{dataset:{}},{d,ui,show:key=>assert.equal(key,'experiments'),send:()=>assert.fail('No request before confirmation')})
      return benchBody('experiments',d,ui)
    }}
}
test('Historical text retests identify reused examples and never claim to be the active version',()=>{
  const view=example({stale:true})
  assert.match(view.list,/文本复验 · 旧版/)
  assert.match(view.report,/旧版记录/)
  assert.match(view.report,/重用 2 条 · 本机首次评测 0 条/)
  assert.match(view.report,/不能视为新留出样本/)
  assert.doesNotMatch(view.list+view.report,/复核并登记候选|所选条件已通过|NaN|undefined/)
  const draft=view.retest()
  assert.match(draft,/文本复验 · 重新采样/)
  assert.match(draft,/重新请求模型/)
})
test('A joint gain cannot be mistaken for a prompt gain or an isolated state intervention',()=>{
  const {report,sample}=example()
  assert.match(report,/A → C 保持原提示词，启用状态注入与参数绑定/)
  assert.match(report,/提示词增量为 0 个百分点/)
  assert.match(report,/主对比经五组比较 Holm 校正/)
  assert.match(sample(0),/D　提示词与状态注入、参数绑定/)
  assert.doesNotMatch(report+sample(0),/只加状态|只加运行时状态/)
  const swapped=example({bits:['0010','0001']})
  assert.match(swapped.report,/改善 1 条、退化 1 条，提示词增量为 0/)
  assert.doesNotMatch(swapped.report,/均未改变/)
  assert.match(example({arms:'AD'}).report,/无法区分各自的贡献/)
})
test('First seen, reused, and unknown histories retain distinct labels in the report and case view',()=>{
  const mixed=example({reused:1})
  assert.match(mixed.report,/重用 1 条 · 本机首次评测 1 条/)
  assert.match(mixed.report,/不能据此确认样本独立/)
  assert.match(mixed.sample(0),/重用样本/)
  assert.match(mixed.sample(1),/本机首次评测/)
  const old=example({reused:null})
  assert.match(old.report,/原档未记录样本复用情况/)
  assert.doesNotMatch(old.sample(0),/重用样本|本机首次评测/)
})

const original=catalog.scenarios.map(c=>c.id)
const validation=catalog.validation.map(c=>c.id)
function designer(ids=original){
  const plan={...draftFor({catalog},'text'),ids,agent:false,modules:{vehicle:'确认调温对象。'}}
  const pins=[{sample:original[0],origin:'old'},{sample:validation[0],origin:'other'}]
  const q={current:{id:'run',plan},catalog,archive:'archive',templates:{vehicle:'已归档的规则'},pins,runs:[],reviews:[],online:true}
  const ui={page:'list',notes:{},drafts:{}},d={bench:q},sent=[]
  const api={ui,d,send:data=>sent.push(data),draw:()=>{},show:()=>{}}
  const action=(key,value)=>benchAction(key,{dataset:{value}},api)
  const field=(field,value)=>benchField({dataset:{field},value},'change',api)
  const render=()=>benchBody('experiments',d,ui)
  return {ui,q,sent,action,field,render}
}
test('Text validation cases stay hidden before the trial and selection works per source and domain',()=>{
  const {ui,q,sent,action,render,field}=designer()
  assert.equal(validation.length,14)
  assert.equal(original.length,28)
  assert.ok(catalog.validation.every(c=>Object.keys(c).every(k=>['id','domain'].includes(k))))
  // Even a detailed provisioned catalog must not preview the held-out utterance or its answer.
  q.catalog={...catalog,validation:catalog.validation.map(c=>({...c,user:'不能预览题干',history:['隐藏前文'],expected:{tools:['隐藏答案']}}))}
  action('new')
  assert.doesNotMatch(render(),/独立验收/)
  field('mode','text')
  assert.deepEqual(ui.draft.ids,original)
  assert.equal(ui.draft.templateFrom,'archive')
  assert.match(render(),/原 28 条回归/)
  assert.match(render(),/独立验收 14 条/)
  assert.match(render(),/全部 42 条/)
  action('suite','validation')
  assert.deepEqual(ui.draft.ids,validation)
  assert.match(render(),/车控指令 2\/2/)
  assert.match(render(),/只能得到局部通过/)
  assert.match(render(),/56 次文本决策，另有 14 次盲评/)
  assert.doesNotMatch(render(),/不能预览题干|隐藏答案|隐藏前文|undefined|NaN/)
  action('domain','vehicle')
  assert.equal(ui.draft.ids.length,12)
  assert.ok(ui.draft.ids.every(id=>!id.startsWith('vehicle-')))
  action('set','none')
  action('domain','vehicle')
  assert.deepEqual(ui.draft.ids,validation.filter(id=>id.startsWith('vehicle-')))
  action('set','all')
  assert.deepEqual(ui.draft.ids,validation)
  field('mode','archive')
  assert.deepEqual(ui.draft.ids,original)
  assert.doesNotMatch(render(),/独立验收/)
  field('mode','text')
  assert.deepEqual(ui.draft.ids,validation)
  action('suite','all')
  assert.equal(new Set(ui.draft.ids).size,42)
  assert.match(render(),/车控指令 6\/6/)
  assert.doesNotMatch(render(),/不能预览题干|隐藏答案|隐藏前文|只能得到局部通过/)
  assert.equal(sent.length,0)
  action('run')
  assert.deepEqual(planFor(sent[0].plan).ids,[...original,...validation])
})
test('Copy and retest preserve the original, independent or mixed selection. Pinned regressions span both sets',()=>{
  for(const ids of [original,validation,[original[0],validation[2]]]){
    const {ui,action,render}=designer(ids)
    for(const key of ['copy','retest']){
      action(key)
      assert.deepEqual(ui.draft.ids,ids)
      assert.deepEqual(planFor(ui.draft).ids,ids)
      assert.equal(ui.draft.copiedFrom,'run')
      for(const id of ids)assert.ok(render().includes('data-case="'+id+'" checked'))
    }
    action('set','pinned')
    assert.equal(ui.suite,'all')
    assert.equal(ui.draft.targeted,true)
    assert.deepEqual(ui.draft.ids,[original[0],validation[0]])
    action('suite','original')
    assert.deepEqual(ui.draft.ids,original)
    assert.equal(ui.draft.targeted,false)
    action('pinset')
    assert.equal(ui.suite,'all')
    assert.deepEqual(ui.draft.ids,[original[0],validation[0]])
  }
})
test('Mixed reports split primary hits and reuse counts by source, with links to the matching cases',()=>{
  const {ui,q}=designer([original[0],validation[0]])
  const plan=planFor(q.current.plan,{lineage:{kind:'revision',reused:[original[0]],pins:[]}})
  const rows=plan.ids.flatMap(id=>[...plan.arms].map(arm=>({
    id,arm,pass:id===original[0],selected:true,user:id,history:[],facts:{driver:25},model:'test',
    promptHash:'AC'.includes(arm)?'p0':'p1',schemaHash:'s',inputHash:id+arm,tools:[],changes:{},danger:false})))
  q.current={id:'run',plan,result:assess(plan,{rows})}
  ui.page='report'
  const d={bench:q}
  const report=benchBody('experiments',d,ui)
  assert.match(report,/按样本来源查看/)
  assert.match(report,/重用 1 条 · 本机首次评测 1 条/)
  assert.match(report,/独立验收集<\/button><\/td><td>0<\/td><td>0 \/ 1/)
  ui.filter='loss'
  benchAction('subset',{dataset:{value:'validation',from:'report'}},{d,ui,show:screen=>assert.equal(screen,'cases')})
  const detail=benchBody('cases',d,ui)
  assert.match(detail,/独立验收集 · 车控指令/)
  assert.equal(ui.sample,validation[0])
  assert.match(detail,/1 条用例/)
})
