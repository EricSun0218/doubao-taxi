import {test} from 'node:test'
import assert from 'node:assert/strict'
import {planFor,assess,catalog,evaluate} from '../lab/bench.mjs'
import {toolDiagnostics} from '../lab/contrasts.mjs'
import {benchBody,benchAction} from '../../web/src/workbench.mjs'

function fixture(bits,extra={}){
  const ids=catalog.scenarios.slice(0,bits.length).map(c=>c.id)
  const plan=planFor({title:'对照',hypothesis:'核对每个样本',metric:'pass',mode:'text',version:'v9',target:0,
    modules:{vehicle:'核对空调对象。'},arms:'ABCD',ids,...extra})
  const rows=ids.flatMap((id,i)=>[...plan.arms].map(arm=>{
    const pass=bits[i]['ABCD'.indexOf(arm)]==='1'
    return {id,arm,pass,selected:true,user:id,history:[],facts:{driver:24},model:'test',promptHash:'AC'.includes(arm)?'p0':'p1',
      schemaHash:'s',inputHash:id+arm,issue:pass?null:'state',danger:false,tools:[],changes:{}}
  }))
  return {plan,bundle:{rows}}
}
function view(plan,result){
  const q={current:{id:'exp',at:0,plan,result},catalog,reviews:[],pins:[],runs:[{id:'exp',state:'done',title:'对照'}]}
  const ui={page:'report',notes:{},drafts:{}},d={bench:q}
  const render=()=>benchBody('experiments',d,ui)
  const drill=(key,value)=>{
    benchAction(key,{dataset:{value}},{ui,d,show:screen=>assert.equal(screen,'cases'),draw:()=>{}})
    return benchBody('cases',d,ui)
  }
  return {ui,render,drill}
}
test('Paired contrasts align by scenario ID, isolate each change and show offsetting interaction terms',()=>{
  const {plan,bundle}=fixture(['0011','1110','1011','0111','1111'])
  const x=assess(plan,bundle).comparisons
  assert.equal(x.available,true)
  assert.deepEqual(Object.keys(x.pairs),['AB','AC','CD','BD','AD'])
  assert.deepEqual(x.pairs.CD.regressed,[plan.ids[1]])
  assert.deepEqual(x.pairs.BD.improved,[plan.ids[0],plan.ids[2]])
  assert.equal(x.pairs.AD.delta,.2)
  assert.equal(x.interaction.delta,-.2)
  assert.deepEqual(x.interaction.positive,[plan.ids[2]])
  assert.deepEqual(x.interaction.negative,[plan.ids[1],plan.ids[3]])
  assert.equal(x.domains.reduce((acc,d)=>acc+d.n,0),5)
  assert.deepEqual(assess(plan,{rows:bundle.rows.toReversed()}).comparisons,x)
  assert.throws(()=>assess(plan,{rows:bundle.rows.toSpliced(2,1,bundle.rows[0])}),/not_matched/)
})
test('McNemar exact comparisons use Holm correction and report flat incremental results',()=>{
  const {plan,bundle}=fixture(Array(9).fill('0011'))
  const r=assess(plan,bundle),{pairs}=r.comparisons
  assert.equal(pairs.AD.mcnemarExactP,2/512)
  assert.equal(pairs.AD.holmP,5*2/512)
  assert.equal(pairs.CD.holmP,1)
  assert.equal(pairs.CD.unchanged,9)
  assert.equal(pairs.AD.b.ci95.length,2)
  const html=view(plan,r).render()
  assert.match(html,/未观察到额外收益/)
  assert.match(html,/Holm/)
  assert.doesNotMatch(html,/NaN|undefined/)
})
test('A failed intermediate arm, mixed prompts, different tools/models and changed fixtures never earn attribution',()=>{
  for(const [patch,reason] of [[{error:'unavailable'},'missing'],[{promptHash:'new'},'prompt'],[{model:'alternate'},'model'],
    [{schemaHash:'other'},'schema'],[{history:['other']},'fixture'],[{inputChanged:true},'drift']]){
    const {plan,bundle}=fixture(['0011','1111'])
    Object.assign(bundle.rows[1],patch)
    const r=assess(plan,bundle)
    assert.equal(r.decision,'hold')
    assert.equal(r.comparisons.available,false)
    assert.ok(r.comparisons.reasons.includes(reason))
    assert.equal(r.comparisons.pairs,undefined)
    assert.equal(r.effect.a.n,2)
    const page=view(plan,r)
    assert.match(page.render(),/无法归因/)
    if(patch.error)assert.match(page.drill('filter','error'),/B 组评测异常/)
  }
})
test('Selecting a contrast opens exactly that pair, even when the main comparison improved',()=>{
  const {plan,bundle}=fixture(['0101','1011','0011'])
  const r=assess(plan,bundle),page=view(plan,r)
  const html=page.drill('compare','AB-loss')
  assert.equal(page.ui.sample,plan.ids[1])
  assert.match(html,/1 条用例/)
  assert.ok(html.indexOf('B　只改提示词')<html.indexOf('查看其他组'))
  assert.ok(html.indexOf('D　提示词与状态')>html.indexOf('查看其他组'))
  assert.match(page.drill('pair','BD'),/3 条用例/)
  assert.match(page.drill('filter','win'),/2 条用例/)
  assert.equal(page.ui.pair,null)
})
test('Selection, whole-task success and a combined two-group contrast retain distinct interpretations',()=>{
  const {plan,bundle}=fixture(['0011','1110'],{metric:'selected'})
  const r=assess(plan,bundle)
  assert.equal(r.comparisons.pairs.CD.losses,0)
  assert.equal(r.regressions,1)
  assert.equal(r.decision,'hold')
  const combined=fixture(['0011'],{arms:'AD'})
  const a=assess(combined.plan,combined.bundle)
  assert.deepEqual(Object.keys(a.comparisons.pairs),['AD'])
  assert.equal(a.comparisons.interaction,undefined)
  assert.match(view(combined.plan,a).render(),/无法区分各自的贡献/)
})
test('Sealed actions and input capture replay locally with the same contrasts, altered captures fail comparison',async()=>{
  const {plan}=fixture(['1111'])
  const live=await evaluate(plan,{call:async()=>({model:'test',message:{content:'请确认。'}})})
  const frozen=await evaluate(plan,{previous:live,call:()=>assert.fail('unexpected model call')})
  const first=assess(plan,live)
  assert.ok(first.comparisons.available)
  assert.deepEqual(assess(plan,frozen).comparisons,first.comparisons)
  frozen.inputs[frozen.rows[0].inputHash].messages.at(-1).content='另一个请求'
  assert.ok(assess(plan,frozen).comparisons.reasons.includes('drift'))
})
test('Multiset tool alignment preserves parallel siblings, counts an extra duplicate, and separates silent and unavailable turns',()=>{
  function item(id,expected,names,extra={}){
    return {id,expected:{tools:expected},result:{A:{tools:[],original:names.map(name=>({name})),wrong:[],...extra}}}
  }
  const details=[item('full',['temperature','volume'],['volume','temperature']),
    item('double',['temperature'],['temperature','temperature']),
    item('silent',[],[]),item('spurious',[],['music'],{wrong:['track']}),
    item('missing',['lights'],[]),item('bad',[],[],{error:'unavailable'})]
  assert.deepEqual(toolDiagnostics(['A'],details).A,
    {n:5,expected:4,actual:5,missing:1,extra:2,noTool:2,silent:1,state:4})
  assert.deepEqual(details[0].result.A.alignment,{missing:[],extra:[]})
  assert.deepEqual(details[1].result.A.alignment.extra,['temperature'])
  assert.deepEqual(details[4].result.A.alignment.missing,['lights'])
  assert.equal(details[5].result.A.alignment,undefined)
})
