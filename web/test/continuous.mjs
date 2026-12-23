// Local integration only. Replace the network edge, never application state,
// the tool registry, WebSocket events, or the vehicle.
import assert from 'node:assert/strict'
import {LocalChannel} from '../../backend/test/trip-inputs.mjs'
import {randomUUID} from 'node:crypto'
import {withBrowser,record} from './browser.mjs'
import {waitForText} from './chrome.mjs'
import {passDestination,verifyRestart} from './ride-finish.mjs'
import {stamp} from '../../backend/scripts/build-id.mjs'
import {CodexLink} from '../../backend/src/codex-live.mjs'
import {trip} from '../../backend/src/fares.mjs'

const name=process.argv[2]||'continuous'
const variant=Number(process.argv[3]??0)
if(!/^continuous(?:-\d+)?(?:-alt)?$/.test(name)||![0,1].includes(variant))throw Error('invalid_record')


await withBrowser(async test=>{
  const {server,page,browser,until,delay,one,click,log,shot,pcm}=test
  const result={...stamp(),at:new Date().toISOString(),browser:await browser.version(),network:'offline',voice:'synthetic protocol events',variant}
  await page.evaluate(()=>{
    window.sim.deny=false
    const stats=window.sim.audit={started:0,departed:0}
    const game=document.querySelector('#game')
    game.addEventListener('departed',()=>stats.departed++)
    game.addEventListener('boarded',()=>stats.started++)
  })
  const latest=()=>[...server.sessions.values()].find(s=>s.ride?.journal.id===one('session').id)
  {
    assert.deepEqual(one('session').fare,trip)
    assert.equal(one('session').passengers.length,3)
    assert.equal(await page.$('#passenger'),null)
    const session=latest(),ch=new LocalChannel()
    session.voice.makeLink=()=>new CodexLink(session.ride,{channel:ch,quietMs:70,timingOverrides:{delegationSettleMs:5}})
    const {ride,shift}=session
    await click('start')
    await until(()=>session.active,8000,'started')
    const latestPose=()=>log.findLast(e=>e.session===ride.journal.id&&e.type==='drive')?.pose
    await until(()=>shift.started&&latestPose()?.odometer>1,26000,'departure')
    assert.equal(ride.snapshot().navigation.destination,trip.destination)
    await shot(name+'-first')
    const start=ride.journal.events.length
    const [text,calls]=variant
      ?['腿伸不直。',[['vehicle_seat_position',{seat:'driver',action:'backward'}]]]
      :['今天的天气怎么样？',[['weather']]]
    await ch.request(text,calls)
    await until(()=>ride.journal.events.slice(start).some(e=>e.type==='playback.finish'&&!e.announcement),7000,'playback')
    const events=ride.journal.events.slice(start)
    const ready=events.findIndex(e=>e.type==='audio.ready'&&!e.announcement)
    assert.ok(ready>=0&&events.findIndex(e=>e.type==='tools.ack')>ready)
    assert.ok(events.some(e=>e.type==='playback.audible'&&!e.announcement))
    result.tool=calls[0][0]
    assert.ok(events.some(e=>e.type==='tool.result'&&e.name===result.tool&&e.ok))
    if(variant)assert.equal(ride.snapshot().vehicle.seatPosition.driver,2)
    else assert.equal(ride.snapshot().weather.city,'青湾镇')
    const before=latestPose().odometer
    await until(()=>latestPose()?.odometer>before+3,7000,'continuous')
    assert.ok(shift.started&&ride.driving&&!latestPose().parked)
    assert.equal(await page.$('#passenger'),null)
    assert.equal(ride.snapshot().navigation.status,'navigating')
    result.after=latestPose().odometer
    {
      assert.equal(one('session').id,ride.journal.id)
      assert.equal(ride.snapshot().navigation.destination,trip.destination)
      await shot(name+'-cruise')
      result.destination=await passDestination(session,test,name)
      const routeBefore=one('state').state.navigation.points
      assert.ok(routeBefore.length>1)
      await ch.request('先预览去图书馆的路线，不改终点',[['navigation_route_query',{destination:'青湾图书馆'}]])
      await until(()=>one('preview')?.name==='青湾图书馆'&&one('preview').points.length>1,6000,'preview')
      assert.deepEqual(one('state').state.navigation.points,routeBefore)
      await delay(310)
      await ch.request('停止导航',[['navigation_stop']])
      await until(()=>one('state').state.navigation.status==='idle',6000,'stop_nav')
      await until(()=>latestPose().odometer>result.after+4,7000,'cruise_no_navigation')
      assert.equal(latestPose().parked,false)
      assert.deepEqual(one('state').state.navigation.points,[])
      assert.ok(one('route').lane.length>1)
      assert.equal(one('route').preview,null)
      await waitForText(page,'#route b','自由行驶')
      await delay(300)
      await ch.request('以后叫我青叶',[['memory',{document:'user',action:'append',content:'叫我青叶'}]])
      await until(()=>one('details')?.memories?.some(m=>m.content.includes('青叶')),5000,'memory_added')
      ride.profiles.summaries.record({ownerId:ride.owner,sessionId:randomUUID(),topics:['空调'],turns:1,work:[],gist:'空调调温成功'})
      await click('settings')
      await until(()=>one('details')?.summaries?.count===1,5000,'summary_loaded')
      await waitForText(page,'.memory','叫我青叶',false)
      await click('forgetMemory');await click('forgetMemory')
      await until(()=>one('details')?.memories?.length===0,5000,'memory_deleted')
      assert.doesNotMatch(ride.instructions(),/青叶/)
      result.memoryErased=true
      await click('forgetSummaries');await click('forgetSummaries')
      await until(()=>one('details')?.summaries?.count===0,5000,'summaries_deleted')
      assert.equal(ride.profiles.summaryInfo(ride.driver).count,0)
      result.summariesErased=true
      await page.keyboard.press('Escape')
    }
  }
  result.activity=await page.evaluate(()=>window.sim.audit)
  assert.deepEqual(result.activity,{started:1,departed:1})
  assert.ok(!log.some(e=>e.type==='fare'))
  result.restart=await verifyRestart(latest(),test,name)
  const next=latest(),channel=new LocalChannel()
  next.voice.makeLink=()=>new CodexLink(next.ride,{channel})
  await page.evaluate(()=>{sim.deny=false})
  await click('start')
  await until(()=>next.active&&channel.received,8000,'new_microphone')
  await until(()=>next.shift.started&&next.shift.drive.odometer>0,26000,'restart_departure')
  assert.equal(await page.$('#passenger'),null)
  result.restart.departed=true
  await shot(name+'-new-first')
  assert.equal(log.filter(e=>e.type==='error'||e.frame?.type==='fault').length,0)
  assert.ok(pcm().packets>0)
  result.passed=true
  await record(name,result)
  console.log('pass',result.tool,'and uninterrupted cruising')
})
