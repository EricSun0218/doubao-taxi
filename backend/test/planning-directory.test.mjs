import test from 'node:test'
import assert from 'node:assert/strict'
import {createWorld} from '../src/world.mjs'
import {research} from '../src/planning-evidence.mjs'
import {open,invoke} from './support.mjs'

test('Search matches whole terms against catalog data without extracting intent from arbitrary phrases',()=>{
  const world=createWorld()
  const ids=query=>world.offers(query,1080).map(i=>i.id)
  for(const query of ['','不要药店','咖啡店，不要药店','不吃火锅，只吃素','烧烤、不辣、独立包间','面包店'])
    assert.deepEqual(ids(query),[],query)
  assert.deepEqual(ids('咖啡店'),['c1','c2','c3','c4'])
  assert.deepEqual(ids('coffee'),ids('咖啡店'))
  assert.deepEqual(ids('素食'),['f3'])
  assert.deepEqual(ids('不辣、烧烤'),['b1','b2'])
  assert.deepEqual(ids('辣味烧烤'),['b3'])
  assert.deepEqual(ids('老街烧烤'),['b3'])
  assert.deepEqual(ids('清淡、不辣'),['f3'])
  assert.deepEqual(ids('清淡'),['f1','f3'])
})

test('A foreground lookup uses the submitted keyword, never an old preference or the last match',async t=>{
  const r=await open(t,{town:true})
  await invoke(r,'food_preference',{action:'save',preference:'火锅'},'记住我喜欢火锅。')
  const search=(query,text)=>invoke(r,'navigation_search_place',{nearby:true,query,category:'restaurant'},text)
  const voice='这回我不吃火锅，找个吃素的地方。'
  const found=await search('素食',voice)
  assert.deepEqual(found.places.map(i=>i.name),['禾木素面'])
  assert.deepEqual((await search('素食','按刚才说的再查一次。')).places,found.places)
  assert.equal((await search('不吃火锅，只吃素',voice)).code,'no_results')
  assert.deepEqual(r.cockpit().地点候选,[])
  assert.equal(r.profiles.food(r.driver),'火锅')
  assert.equal(r.snapshot().navigation.status,'idle')
})

test('Overlapping searches require the right evidence reference and cannot borrow a weaker constraint',async()=>{
  const tools=research({world:createWorld(),minutes:()=>1080,report:()=>{},
    execution:{signal:new AbortController().signal,isCurrent:()=>true}})
  const search=parking=>tools.dispatch('find_stops',{query:'咖啡店',parking,count:1})
  const [strict,other]=await Promise.all([search(true),search(false)])
  assert.ok((await tools.dispatch('inspect_detours',{})).error)
  const ref=async({lookupId})=>(await tools.dispatch('inspect_detours',{lookupId})).items.find(i=>i.id==='c3').ref
  const [blocked,allowed]=await Promise.all([ref(strict),ref(other)])
  const verify=(...ids)=>tools.verify({outcome:'answer',ids})
  assert.notEqual(blocked,allowed)
  assert.throws(()=>verify('c3'),/unverified_evidence/)
  assert.throws(()=>verify(blocked),/constraint_violation/)
  assert.throws(()=>verify(allowed,allowed),/unverified_evidence/)
  assert.deepEqual(verify(allowed).items.map(i=>i.id),['c3'])
})

test('Public retrieval cannot race into local evidence or supply a private scene, preference or order',async()=>{
  let searches=0
  const extra=[{kind:'公开检索',readonly:true,tools:[{name:'web_search'}],dispatch:async()=>{
    searches++
    return {ok:true,sources:[{id:'web_1',title:'示例',read:false}]}
  }},{kind:'订单',tools:[{name:'flashbuy'}]}]
  const create=access=>research({extra,scene:()=>({温度:20}),memory:()=>['偏好'],report:()=>{},
    context:{ownerId:'offline',sessionId:'synthetic'},execution:{access,signal:new AbortController().signal,isCurrent:()=>true}})
  const local=create()
  const pending=local.dispatch('read_bulletins',{count:1})
  assert.equal((await local.dispatch('web_search',{})).code,'separate_task')
  await pending
  await local.dispatch('read_game_scene',{})
  assert.throws(()=>local.verify({outcome:'answer',ids:[],content:'无依据的内容。'}),/unverified_evidence/)
  const remote=create('web')
  assert.deepEqual(remote.tools.map(tool=>tool.name),['web_search'])
  for(const name of ['read_game_scene','read_driver_memory','read_bulletins','flashbuy'])
    await assert.rejects(remote.dispatch(name,{}),/readonly_scope/)
  assert.equal(searches,0)
  await remote.dispatch('web_search',{})
  assert.equal(searches,1)
  assert.throws(()=>remote.verify({outcome:'answer',content:'任意新闻',ids:['A20']}),/unverified_evidence/)
})

test('An excluded menu entry cannot be selected, and a missing label is not a confirmed feature',async()=>{
  const execution={signal:new AbortController().signal,isCurrent:()=>true}
  const tools=research({world:createWorld(),minutes:()=>1080,report:()=>{},execution})
  await tools.dispatch('find_stops',{query:'餐厅',count:2,requiredFeatures:['烧烤'],excludedFeatures:['辣味']})
  const {items}=await tools.dispatch('inspect_detours',{})
  assert.deepEqual(items.filter(i=>i.eligible).map(i=>i.id),['b1','b2'])
  assert.deepEqual(items.find(i=>i.id==='b3').excluded,['辣味'])
  assert.deepEqual(items.find(i=>i.id==='f3').unverified,['烧烤'])
  const verify=ids=>tools.verify({outcome:'answer',content:ids.map(id=>items.find(i=>i.id===id).name).join('、'),ids})
  assert.throws(()=>verify(['b1','b3']),/constraint_violation/)
  assert.deepEqual(verify(['b2','b1']).items.map(i=>i.id),['b2','b1'])
})
