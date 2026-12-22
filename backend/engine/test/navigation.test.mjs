import test from 'node:test'
import assert from 'node:assert/strict'
import {Cabin} from '../cabin.mjs'

function trip(services={}){
  const legs=[],events=[]
  const cabin=new Cabin({services:{
    resolvePlace:name=>({书店:'1',码头:'2',车站:'3',车库:'4'})[name],
    drivingRoute:(from,to,policy)=>{
      legs.push([from,to,policy])
      return {distance:500*Number(to),duration:28*Number(to)}
    },...services
  }})
  const owner='blue'
  cabin.store.update(owner,['location'],s=>{s.location={name:'车库',coordinates:'4'}})
  cabin.subscribeActivity(owner,e=>events.push(e.status))
  return {cabin,legs,events,nav:()=>cabin.snapshot(owner).navigation,
    call:(action,args={})=>cabin.execute('navigation_'+action,args,{cockpitId:owner})}
}
for(const strategy of [0,2,4,5,11,13,14]){
  for(const [action,status] of [['start','navigating'],['route_query','preview']]){
    test(action+' forwards policy '+strategy+' to each leg, sums before rounding',async()=>{
      const {nav,call,legs,events}=trip()
      const receipt=await call(action,{destination:'车站',waypoints:['书店','码头'],strategy})
      assert.deepEqual(legs,[['4','1',strategy],['1','2',strategy],['2','3',strategy]])
      assert.equal(nav().status,status)
      assert.equal(nav().route.distance,3000)
      assert.equal(nav().route.duration,168)
      assert.equal(nav().route.durationMin,3)
      assert.deepEqual(events,[action==='start'?'navigation_started':'route_ready'])
      assert.match(receipt.content,/3\.0公里.*3分钟/)
      const query=await call('route_query')
      assert.equal(receipt.content,query.content)
      assert.equal(query.stateVersion,receipt.stateVersion)
      assert.equal(legs.length,3)
    })
  }
  test('policy '+strategy+' is reused when the destination changes',async()=>{
    const {call,nav,legs}=trip()
    await call('start',{destination:'车站',waypoints:['书店'],strategy:strategy===0?4:0})
    await call('set_route_strategy',{strategy})
    await call('change_destination',{destination:'码头'})
    assert.deepEqual(legs.slice(-2),[['4','1',strategy],['1','2',strategy]])
    assert.equal(nav().destination,'码头')
    assert.equal(nav().strategy,strategy)
  })
}
for(const favoriteType of ['home','office','school','custom']){
  test('favorite '+favoriteType+' survives route cancellation',async()=>{
    const {call,nav}=trip()
    assert.deepEqual((await call('to_favorite',{favoriteType})).changed,[])
    await call('set_favorite',{favoriteType,address:'书店'})
    await call('start',{destination:'码头',waypoints:['车站']})
    await call('stop')
    assert.equal(nav().route,null)
    assert.deepEqual(nav().waypoints,[])
    await call('to_favorite',{favoriteType})
    assert.equal(nav().destination,'书店')
    assert.equal(nav().destinationLocation,'1')
    assert.equal(nav().status,'navigating')
  })
}
test('saving the current place pins its position at the time of the request',async()=>{
  const {cabin,call,legs}=trip()
  await call('set_favorite',{favoriteType:'custom',useCurrentLocation:true})
  cabin.store.update('blue',['location'],s=>{s.location.coordinates='2'})
  await call('to_favorite',{favoriteType:'custom'})
  assert.deepEqual(legs,[['2','4',0]])
})
for(const [action,args] of [
  ['change_destination',{destination:'不存在的车站'}],['add_waypoint',{waypoint:'未知'}],
  ['remove_waypoint',{index:0}],['remove_waypoint',{index:2}],['remove_waypoint',{waypoint:'码头'}],
  ['start',{destination:'车库',waypoints:['未知']}],['set_voice',{}],['set_favorite',{favoriteType:'home',address:'未知'}]
]){
  test('rollback '+action+' '+JSON.stringify(args),async()=>{
    const {nav,call,events}=trip()
    const valid=await call('start',{destination:'车站',waypoints:['书店']})
    const before=nav()
    const reply=await call(action,args)
    assert.deepEqual(reply.changed,[])
    assert.equal(reply.stateVersion,valid.stateVersion)
    assert.deepEqual(nav(),before)
    assert.deepEqual(events,['navigation_started'])
  })
}
test('waypoints distinguish the next stop from the last stop before arrival',async()=>{
  const {nav,call}=trip()
  await call('start',{destination:'车站'})
  await call('add_waypoint',{waypoint:'码头'})
  await call('add_waypoint',{waypoint:'书店',insertPosition:'next'})
  assert.deepEqual(nav().waypoints,['书店','码头'])
  await call('remove_waypoint',{index:2})
  assert.deepEqual(nav().waypointLocations,['1'])
  await call('remove_waypoint',{waypoint:'书店'})
  assert.deepEqual(nav().waypoints,[])
  assert.equal(nav().route.legs.length,1)
})
test('an unavailable leg cannot partially install the path',async()=>{
  const {call,nav}=trip({drivingRoute:(_,to)=>to==='2'?null:{distance:80,duration:45}})
  assert.deepEqual((await call('start',{destination:'车站',waypoints:['书店','码头']})).changed,[])
  assert.equal(nav().status,'idle')
  assert.equal(nav().route,null)
})
test('a location update during route calculation is retained',async()=>{
  const hold=Promise.withResolvers()
  const {cabin,call}=trip({drivingRoute:()=>hold.promise})
  const operation=call('start',{destination:'车站'})
  cabin.store.update('blue',['location'],s=>{s.location.name='山路'})
  hold.resolve({duration:280,distance:700})
  await operation
  assert.equal(cabin.snapshot('blue').location.name,'山路')
})
test('failure of a place provider emits a terminal signal without leaking the exception',async()=>{
  const {events,call}=trip({searchPlaces(){throw Error('internal provider details')}})
  const reply=await call('search_place',{query:'餐馆'})
  assert.equal(reply.data.error_code,'place_search_unavailable')
  assert.doesNotMatch(JSON.stringify(reply),/internal provider/)
  assert.deepEqual(events,['place_searching','place_search_failed'])
})
test('nearby radius is delivered in metres and results preserve rank',async()=>{
  const {events,call}=trip({searchNearbyPlaces:a=>{
    assert.deepEqual(a,{keywords:'书店',radius:950})
    return [{name:'书店乙'},{name:'书店甲'}]
  }})
  const reply=await call('search_place',{category:'书店',nearby:true,radius:950})
  assert.equal(reply.content,'1、书店乙，2、书店甲')
  assert.deepEqual(events,['place_searching','place_results_ready'])
})
test('navigation mute and map settings do not silence music',async()=>{
  const {cabin,nav,call}=trip()
  await call('set_voice',{mute:true})
  await call('set_voice',{broadcastMode:'brief'})
  await call('set_view',{viewMode:'north_up'})
  await call('stop')
  assert.equal(cabin.snapshot('blue').music.muted,false)
  assert.deepEqual(nav().voice,{muted:true,broadcastMode:'brief'})
  assert.equal(nav().viewMode,'north_up')
})
