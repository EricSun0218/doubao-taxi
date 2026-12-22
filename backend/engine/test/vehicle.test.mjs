import test from 'node:test'
import assert from 'node:assert/strict'
import {Cabin} from '../cabin.mjs'
import {checkPolicy} from '../../src/contracts.mjs'

function garage(){
  const service=new Cabin()
  const send=(part,options)=>service.execute('vehicle_'+part+'_control',options,{cockpitId:'taxi'})
  const get=()=>service.snapshot('taxi').vehicle
  return {get,send}
}

const panes=['windowFL','windowFR','windowRL','windowRR']
const panesBySide={windowFL:[0],windowFR:[1],windowRL:[2],windowRR:[3],front:[0,1],rear:[2,3],
  left:[0,2],right:[1,3],windows:[0,1,2,3]}
for(const [window,indices] of Object.entries(panesBySide)){
  for(const [action,level] of Object.entries({open:1,close:0,vent:15,set:38})){
    test('window '+window+' '+action+' changes only selected panes',async()=>{
      const {get,send}=garage()
      for(const [i,key] of panes.entries())await send('window',{window:key,action:'set',level:20+i})
      const before=get()
      const result=await send('window',{window,action,...(action==='set'?{level}:null)})
      for(const i of indices)before[panes[i]]=level
      assert.deepEqual(result.changed,['vehicle'])
      assert.deepEqual(get(),before)
    })
  }
}
const degrees={driver:['acTemp'],passenger:['passengerTemp'],rear:['rearTemp'],
  front:['acTemp','passengerTemp'],all:['acTemp','passengerTemp','rearTemp']}
for(const [zone,fields] of Object.entries(degrees)){
  for(const action of ['set','increase','decrease']){
    test('climate '+zone+' '+action+' starts AC and keeps independent offsets',async()=>{
      const {get,send}=garage()
      await send('temperature',{zone:'passenger',action:'set',temperature:24})
      await send('temperature',{zone:'rear',action:'set',temperature:21})
      await send('climate',{action:'stop'})
      const expected=get()
      expected.ac=1
      for(const k of fields)expected[k]=action==='set'?23:expected[k]+(action==='increase'?2:-2)
      await send('temperature',{action,zone,...(action==='set'?{temperature:23}:{delta:2})})
      assert.deepEqual(get(),expected)
    })
  }
}
for(const [boundary,action] of [[16,'decrease'],[32,'increase']]){
  test('all-zone '+action+' is atomic when a single zone is at its limit',async()=>{
    const {get,send}=garage()
    await send('temperature',{zone:'passenger',action:'set',temperature:boundary})
    const expected=get()
    assert.equal(expected.passengerTemp,boundary)
    assert.deepEqual((await send('temperature',{zone:'all',action})).changed,[])
    assert.deepEqual(get(),expected)
  })
}
const seats=['driver','passenger','rearLeft','rearRight']
const groups={driver:[0],passenger:[1],rearLeft:[2],rearRight:[3],front:[0,1],rear:[2,3],all:[0,1,2,3]}
for(const [seat,affected] of Object.entries(groups)){
  for(const [target,mode,opposite] of [['seat_heater','seatHeating','seat_cooler'],['seat_cooler','seatCooling','seat_heater'],['auto_seat_climate','autoSeatClimate']]){
    test('comfort '+target+' for '+seat+' isolates the other seats',async()=>{
      const {get,send}=garage()
      if(opposite)await send('comfort',{seat:'all',action:'set',target:opposite,level:3})
      const desired=get()
      await send('comfort',{action:'set',seat,target,...(opposite?{level:2}:{enabled:true})})
      for(const i of affected){
        desired[mode][seats[i]]=opposite?2:1
        if(opposite)desired[mode==='seatHeating'?'seatCooling':'seatHeating'][seats[i]]=0
      }
      assert.deepEqual(get(),desired)
      await send('comfort',{action:'close',seat,target})
      for(const i of affected)desired[mode][seats[i]]=0
      assert.deepEqual(get(),desired)
    })
  }
}
for(const [target,field,label] of [['front_trunk','frontTrunk','前备箱'],['rear_trunk','rearTrunk','后备箱'],
  ['trunk','rearTrunk','尾门'],['charge_port','chargePort','充电口'],['fuel_port','fuelPort','加油口']]){
  test(label+' accepts an ordered open and close request',async()=>{
    const {get,send}=garage()
    const initial=get()
    const utterance='先打开'+label+'再关'+label
    for(const action of ['open','close']){
      assert.equal(checkPolicy('vehicle_closure_control',{target,action},{utterance}),null)
      await send('closure',{target,action})
      assert.deepEqual(get(),{...initial,[field]:Number(action==='open')})
    }
  })
  test(label+' rejects a negated action and state queries',()=>{
    for(const utterance of ['不要打开'+label+'再关'+label,label+'打开了吗','如果打开'+label+'会怎样','能开吗'+label]){
      assert.equal(checkPolicy('vehicle_closure_control',{target,action:'open'},{utterance})?.code,'intent_mismatch')
    }
  })
}
for(const [part,args] of [
  ['window',{action:'set',level:101}],['window',{action:'set',level:-1}],
  ['temperature',{action:'increase',delta:-3}],['temperature',{action:'set'}],
  ['climate',{action:'set_mode'}],['climate',{action:'set_fan',fan:1.5}],
  ['comfort',{target:'seat_heater',action:'set',level:4}],['comfort',{target:'auto_seat_climate',action:'set'}],
  ['charging',{action:'set_amps',amps:81}],['charging',{action:'set_limit',limitPercent:0}]
]){
  test(part+' rejects '+JSON.stringify(args)+' without changing state',async()=>{
    const {send,get}=garage()
    const before=get()
    assert.deepEqual((await send(part,args)).changed,[])
    assert.deepEqual(get(),before)
  })
}
test('replacing one charge schedule does not overwrite its neighbour',async()=>{
  const {send,get}=garage()
  const save=(id,time)=>send('charging',{action:'add_schedule',schedule:{id,time}})
  await save('a','17:00')
  await save('b','20:15')
  await save('a','18:00')
  await send('charging',{action:'remove_schedule',scheduleId:'b'})
  assert.deepEqual(get().chargeSchedules,[{id:'a',time:'18:00'}])
})
test('single scheduled charging supersedes previous entries',async()=>{
  const {send,get}=garage()
  await send('charging',{action:'add_schedule',schedule:{id:'old',time:'00:00'}})
  await send('charging',{action:'set_scheduled',schedule:{id:'current',time:'19:32',enabled:true}})
  assert.deepEqual(get().chargeSchedules,[{id:'current',time:'19:32',enabled:true}])
})
test('steering wheel levels and automatic mode can be toggled separately',async()=>{
  const {send,get}=garage()
  await send('comfort',{target:'steering_wheel_heater',action:'set',level:3})
  await send('comfort',{target:'auto_steering_wheel_heat',action:'open'})
  assert.equal(get().steeringWheelHeater,1)
  assert.equal(get().steeringWheelHeatLevel,3)
  await send('comfort',{target:'steering_wheel_heater',action:'close'})
  assert.equal(get().steeringWheelHeater,0)
  assert.equal(get().autoSteeringWheelHeat,1)
})
test('a flash or a chime does not change persistent light or horn settings',async()=>{
  const {send,get}=garage()
  await send('light',{action:'open'})
  await send('light',{action:'flash'})
  await send('sound',{action:'honk'})
  await send('sound',{action:'boombox',soundId:'arrive'})
  const state=get()
  assert.deepEqual([state.headlights,state.flashLightsCount,state.hornCount,state.boomboxSound],[1,1,1,'arrive'])
})
