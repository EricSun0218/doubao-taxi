import test from 'node:test'
import assert from 'node:assert/strict'
import {open,invoke} from './support.mjs'
import {definitions} from '../src/contracts.mjs'
import {CockpitService} from '../vendor/qaa/examples/smart-cockpit/service/cockpit-service.mjs'

test('The frontend can inspect distinct jobs and cancel an explicit target without guessing',async t=>{
  const r=await open(t,{planRun:async()=>({outcome:'unavailable',content:'无资料。',ids:[]})})
  const requests=['查店','找一条当地新闻']
  const tasks=await r.command(requests.join('，'),requests.map(objective=>['spawn_thinking',{objective}]))
  const list=await invoke(r,'get_agent_task_status',{list_all:true},'别取消，先看看查到什么。')
  assert.deepEqual(new Set(list.tasks.map(item=>item.objective)),new Set(requests))
  assert.equal((await invoke(r,'cancel_agent_task',{},'停止查询')).ok,false)
  assert.ok(tasks.every(t=>!r.plans.goals.get(t.taskId).cancelled))
  assert.ok((await invoke(r,'cancel_agent_task',{task_id:tasks[0].taskId},'不用找餐厅了')).ok)
  assert.ok(r.plans.goals.get(tasks[0].taskId).cancelled)
  assert.ok(!r.plans.goals.get(tasks[1].taskId).cancelled)
})

test('Gateway zone instructions and skill names match the callable game tools',()=>{
  const tools=new Map(definitions.map(t=>[t.name,t]))
  for(const name of ['vehicle_temperature_control','vehicle_window_control','vehicle_comfort_control']){
    assert.match(tools.get(name).description,/音区规则/)
  }
  for(const name of ['spawn_thinking','update_agent_task','get_agent_task_status','cancel_agent_task'])assert.ok(tools.has(name))
  assert.doesNotMatch(JSON.stringify(definitions),/默认杭州|当前歌单：晴天/)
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

test('A driver can select a specific charging plan from an actual state query and keep the other one',async t=>{
  const r=await open(t)
  for(const time of ['08:30','17:45']){
    const result=await invoke(r,'vehicle_charging_control',{action:'add_schedule',schedule:{time}})
    assert.ok(result.ok,result.content)
  }
  const list=async()=>(await invoke(r,'vehicle_state_query',{part:'charging'})).schedules
  const plans=await list()
  assert.deepEqual(plans.map(p=>p.time),['08:30','17:45'])
  assert.ok(plans.every(p=>p.id&&p.enabled))
  assert.ok((await invoke(r,'vehicle_charging_control',{action:'remove_schedule',scheduleId:plans[0].id})).ok)
  assert.deepEqual(await list(),[plans[1]])
})

test('The comfort query exposes automatic controls and the skill catalog keeps workflow steps private until load',async t=>{
  const r=await open(t)
  for(const args of [{target:'auto_seat_climate',seat:'passenger'},{target:'auto_steering_wheel_heat'}]){
    assert.ok((await invoke(r,'vehicle_comfort_control',{...args,action:'set',enabled:true})).ok)
  }
  const state=await invoke(r,'vehicle_state_query',{part:'comfort'})
  assert.equal(state.autoSeatClimate.passenger,1)
  assert.equal(state.autoSteeringWheelHeat,1)
  const flow={name:'傍晚',kind:'workflow',description:'返程设置',instructions:'将后排温度设为23度。'}
  assert.ok((await invoke(r,'custom_skill_create',flow)).ok)
  const list=await invoke(r,'custom_skill_list')
  assert.deepEqual(list.skills,[{name:flow.name,kind:flow.kind}])
  assert.ok(!JSON.stringify(list).includes(flow.instructions))
  const load=await invoke(r,'custom_skill_load',{skill_name:list.skills[0].name})
  assert.ok(load.content.includes(flow.instructions))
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
  assert.ok((await invoke(r,'navigation_start',{destination:station.places[0].name},'导航去第一个')).ok)
  const nav=r.snapshot().navigation
  assert.equal((await search('月球地铁口')).code,'no_results')
  r.world.services.searchPlaces=()=>{throw Error('test provider offline')}
  assert.equal((await search('咖啡')).code,'place_search_unavailable')
  assert.deepEqual(r.snapshot().navigation,nav)
})
