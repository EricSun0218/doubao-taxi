import test from 'node:test'
import assert from 'node:assert/strict'
import {open,invoke} from './support.mjs'
import {definitions,cancelPlanRequested} from '../src/contracts.mjs'
import {CockpitService} from '../vendor/qaa/examples/smart-cockpit/service/cockpit-service.mjs'

test('Keep and cancel instructions are distinct for foreground references to a background lookup',()=>{
  for(const text of ['别取消查店','先不要取消','不要停止查询','先不用取消查找'])assert.equal(cancelPlanRequested(text),false,text)
  for(const text of ['不用找餐厅了','取消查店','停止查询','别再找餐厅了'])assert.equal(cancelPlanRequested(text),true,text)
})

test('Gateway zone instructions and skill names match the callable game tools',()=>{
  const tools=new Map(definitions.map(t=>[t.name,t]))
  for(const name of ['vehicle_temperature_control','vehicle_window_control','vehicle_comfort_control']){
    assert.match(tools.get(name).description,/音区规则/)
  }
  assert.doesNotMatch(JSON.stringify(definitions),/spawn_thinking|cancel_agent_task|默认杭州|当前歌单：晴天/)
})

test('DSH forwards native charge schedules, rear trunk and fractional volume settings',async t=>{
  const r=await open(t)
  const native=new CockpitService({customSkills:{list:async()=>[]}})
  for(const [name,args,text] of [
    ['vehicle_charging_control',{action:'add_schedule',schedule:{id:'test',enabled:false}},'添加未启用的充电计划'],
    ['vehicle_charging_control',{action:'set_scheduled',schedule:{id:'next',time:'18:00'}},'安排六点充电'],
    ['vehicle_charging_control',{action:'remove_schedule'},'清除所有充电计划'],
    ['vehicle_closure_control',{target:'rear_trunk',action:'open'},'打开尾门'],
    ['music_volume_control',{action:'set',volume:3.5},'音量改成三点五'],
    ['music_volume_control',{action:'increase',delta:1.5},'音量调高一点五'],
    ['music_source_control',{source:'bluetooth'},'不用网易云，改成蓝牙']
  ]){
    const expected=await native.execute(name,args,{cockpitId:'reference'})
    const actual=await invoke(r,name,args,text)
    assert.ok(actual.ok,text)
    assert.equal(actual.content,expected.content)
    assert.deepEqual(r.snapshot().vehicle.chargeSchedules,native.snapshot('reference').vehicle.chargeSchedules)
  }
})

test('A map landmark with optional fields omitted crosses DSH, can be selected, and errors remain distinct from empty results',async t=>{
  const r=await open(t)
  const search=query=>invoke(r,'navigation_search_place',{query},'查一下'+query)
  for(const q of ['青湾站','青湾镇青湾火车站','镇图书馆']){
    const result=await search(q)
    assert.ok(result.ok,q)
    assert.ok(result.places.length)
    assert.deepEqual(result,JSON.parse(JSON.stringify(result)))
  }
  const station=await search('青湾站')
  assert.equal(station.places[0].name,'青湾站')
  assert.ok((await invoke(r,'navigation_start',{destination:'第一个'},'导航去第一个')).ok)
  const nav=r.snapshot().navigation
  assert.equal((await search('月球地铁口')).code,'no_results')
  r.world.services.searchPlaces=()=>{throw Error('test provider offline')}
  assert.equal((await search('咖啡')).code,'place_search_unavailable')
  assert.deepEqual(r.snapshot().navigation,nav)
})
