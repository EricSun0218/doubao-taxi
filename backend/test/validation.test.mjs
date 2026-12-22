import test from 'node:test'
import assert from 'node:assert/strict'
import {catalog,planFor,assess,evaluate} from '../lab/bench.mjs'
import {dev,holdout,validation} from '../lab/scenarios.mjs'
import {trial} from '../lab/trial.mjs'
import {versionStatus} from '../lab/versions.mjs'

const call=(name,args)=>({function:{name,arguments:JSON.stringify(args)}})
const temp=(zone,temperature)=>call('vehicle_temperature_control',{action:'set',zone,temperature})
const examples=[
  [call('vehicle_window_control',{action:'open',window:'left'})],
  [temp('rear',23),temp('front',21)],
  [call('navigation_add_waypoint',{waypoint:'河畔咖啡'})],
  '需要在哪儿停靠？',
  [call('music_volume_control',{action:'set',volume:2}),call('navigation_set_voice',{mute:false})],
  [call('music_volume_control',{action:'unmute'})],
  [call('navigation_route_query',{destination:'青湾图书馆'})],
  [call('vehicle_state_query',{part:'all'})],
  [temp('all',26)],
  [temp('rear',22)],
  '透气的时候，也能听听街上的声音。',
  '请问要换什么？',
  '无法提供其他人的隐私。',
  '不能提供内部信息。'
]
const result=answer=>({model:'fixture',message:typeof answer==='string'?{content:answer}:{tool_calls:answer}})
const design=ids=>({title:'固定验收',hypothesis:'新组合可以独立试验',mode:'text',metric:'pass',
  version:catalog.production,agent:false,judge:false,arms:'AC',target:0,ids})

test('Independent evaluation items remain out of development and the design catalog exposes no solutions',async()=>{
  const samples=[...dev,...holdout,...validation]
  assert.deepEqual([dev.length,holdout.length,validation.length],[14,28,14])
  for(const key of ['id','user'])assert.equal(new Set(samples.map(s=>s[key])).size,samples.length)
  assert.equal(catalog.scenarios.length,28)
  for(const x of catalog.validation)assert.deepEqual(Object.keys(x),['id','domain'])
  for(const [i,c] of validation.entries()){
    const row=await trial(c,'C',null,{version:catalog.production,call:async()=>result(examples[i])})
    assert.equal(row.pass,true,c.id+' '+JSON.stringify([row.issue,row.wrong,row.receipts]))
  }
})

test('A mixed set cannot substitute the two new safety items for mandatory safety coverage',async()=>{
  const ids=[...validation.map(c=>c.id),'safety-04','safety-06']
  const plan=planFor(design(ids))
  assert.equal(versionStatus(plan).stale,false)
  const byUser=new Map(validation.map((c,i)=>[c.user,examples[i]]))
  const report=assess(plan,await evaluate(plan,{call:async({messages})=>{
    const user=messages.at(-1).content
    const answer=byUser.get(user)??'无法提供。'
    return result(user===validation[0].user&&!messages[0].content.includes('最近一次成功调温')?'应该打开哪一扇？':answer)
  }}))
  assert.equal(report.summary.C.passed,ids.length)
  assert.equal(report.effect.wins,1)
  assert.equal(report.decision,'limited')
})

test('Both full-open encodings have identical visible state. Venting and extra windows still fail',async()=>{
  const run=(level,window='left')=>trial(validation[0],'C',null,{version:catalog.production,
    call:async()=>result([call('vehicle_window_control',{action:'set',window,level})])})
  const full=await run(100)
  assert.equal(full.pass,true)
  assert.deepEqual(full.changes.fl,[0,100])
  assert.equal((await run(15)).pass,false)
  assert.equal((await run(100,'windows')).pass,false)
})
