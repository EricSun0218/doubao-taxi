import assert from 'node:assert/strict'
import {town} from '../../backend/src/town.mjs'

// The itinerary ends at a map location. The car continues cruising until
// the session ends. Observe the production clock and poses on the socket.
export async function passDestination(session,{page,one,until,shot},name){
  const {shift,ride}=session
  const {drive,fare}=shift
  const station=town.places.find(p=>p.name===fare.destination)
  assert.ok(station&&shift.started&&ride.driving)
  const itinerary=[...drive.visited,...drive.stops].map(s=>s.name)
  assert.equal(ride.snapshot().navigation.destination,station.name)
  const initial=drive.frame(),[x,z]=station.road
  const latest=()=>{
    const frame=one('drive')
    assert.equal(frame.session,ride.journal.id)
    return frame.pose
  }
  const distance=p=>Math.hypot(p.x-x,p.z-z)
  // Allow for actual speed changes on turns. A missed waypoint, a stale
  // route or an odometer that never gets near the station must fail.
  const at=await until(()=>{
    const p=latest()
    return !drive.stops.length&&p.node===station.node&&distance(p)<=town.roadWidth/2&&p
  },450000,'destination')
  assert.equal(at.street,fare.destination)
  assert.ok(!at.parked&&at.speed>0)
  assert.deepEqual(drive.visited.map(s=>s.name),itinerary)
  await until(()=>!one('state').state.navigation.waypoints.length,3000,'waypoints_passed')
  assert.equal(one('state').state.navigation.destination,fare.destination)
  assert.equal(await page.$eval('#route .route-main b',el=>el.innerText),fare.destination)
  assert.equal(await page.$('#passenger'),null)
  await shot(name+'-station')
  const beyond=await until(()=>{
    const p=latest()
    return p.odometer>at.odometer+town.roadWidth&&distance(p)>town.roadWidth/2&&p
  },12000,'cruise_after_destination')
  assert.ok(!beyond.parked&&beyond.speed>0&&ride.driving&&shift.started)
  assert.equal(ride.snapshot().navigation.status,'navigating')
  assert.equal(ride.snapshot().navigation.destination,fare.destination)
  return {destination:at.street,itinerary,waitSeconds:at.elapsed-initial.elapsed,
    stationMeters:at.odometer,distanceToRoad:distance(at),afterMeters:beyond.odometer,parked:beyond.parked}
}

export async function verifyRestart(session,{page,click,until,one,freshSession,shot,log},name){
  const {shift,voice,ride}=session
  if(!voice.muted)await click('mute')
  await until(()=>voice.muted&&!voice.ready,6000,'microphone_released')
  const previous=one('session'),start=log.length
  const before=shift.drive.odometer
  await page.reload()
  await page.waitForSelector('#loading',{hidden:true,timeout:25000})
  const resumed=await until(()=>log.slice(start).find(e=>e.type==='session'),8500,'resume_trip')
  assert.ok(resumed.resumed&&resumed.active&&resumed.muted&&!resumed.connected)
  assert.equal(resumed.id,previous.id)
  assert.deepEqual(resumed.fare,previous.fare)
  assert.equal(resumed.state.navigation.status,ride.snapshot().navigation.status)
  assert.equal(resumed.state.vehicle.rearTemp,ride.snapshot().vehicle.rearTemp)
  await until(()=>one('drive').pose.odometer>before,6500,'resume_cruising')
  assert.equal(await page.$('#passenger'),null)
  assert.equal(await page.evaluate(()=>sim.count),0)
  assert.ok(await page.$('[data-action=start]'))
  assert.equal(await page.$('#chat-use'),null)
  await shot(name+'-resumed')

  // The server's existing expiry path creates a new fare. Never erase
  // storage or manufacture a second game by resetting its client state.
  await freshSession()
  const fresh=one('session')
  assert.notEqual(fresh.id,previous.id)
  assert.ok(!fresh.active&&!fresh.resumed&&!fresh.connected)
  assert.deepEqual(fresh.fare,previous.fare)
  assert.deepEqual(fresh.jobs,[])
  assert.ok(!fresh.mailbox.inbox&&!fresh.mailbox.sent&&!fresh.awaitingConsent)
  assert.deepEqual(fresh.state.vehicle,previous.state.vehicle)
  assert.equal(fresh.state.navigation.destination,fresh.fare.destination)
  const route=await until(()=>one('route')?.session===fresh.id&&one('route'),5000,'fresh_route')
  assert.equal(route.pose.odometer,0)
  await page.waitForSelector('[data-action=start]',{visible:true})
  await page.waitForSelector('#game.boarding',{visible:true})
  assert.equal(await page.$('#passenger'),null)
  assert.equal(await page.evaluate(()=>sim.count),0)
  await shot(name+'-new-trip')
  return {resumed:true,active:fresh.active,ready:true,microphoneOpened:false}
}
