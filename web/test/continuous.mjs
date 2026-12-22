// Local integration only. Replace the network edge, never application state,
// the tool registry, WebSocket events, the vehicle or card evaluator.
import assert from 'node:assert/strict'
import {LocalChannel,tasks} from '../../backend/test/trip-inputs.mjs'
import {randomUUID} from 'node:crypto'
import {withBrowser,record} from './browser.mjs'
import {stamp} from '../../backend/scripts/build-id.mjs'
import {CodexLink} from '../../backend/src/codex-live.mjs'
import {simulatedResearch} from '../../backend/test/support.mjs'
import {trip} from '../../backend/src/fares.mjs'

const name=process.argv[2]||'continuous'
const variant=Number(process.argv[3]??0)
if(!/^continuous(?:-\d+)?(?:-alt)?$/.test(name)||![0,1].includes(variant))throw Error('invalid_record')


await withBrowser(async({server,page,browser,until,delay,one,click,log,shot,pcm})=>{
  const result={...stamp(),at:new Date().toISOString(),browser:browser.version(),network:'offline',voice:'synthetic protocol events',variant,orders:[]}
  await page.evaluate(()=>{
    window.sim.deny=false
    const stats=window.sim.audit={max:0,early:0,seen:[],started:0,departed:0}
    const game=document.querySelector('#game')
    game.addEventListener('departed',()=>stats.departed++)
    game.addEventListener('boarded',()=>stats.started++)
    const passenger=document.querySelector('#passenger')
    new MutationObserver(()=>{
      const cards=document.querySelectorAll('#passenger:not([hidden]) p')
      stats.max=Math.max(stats.max,cards.length)
      if(cards.length){
        if(game.classList.contains('boarding')||document.querySelector('.pickup-notice')||!stats.departed)stats.early++
        const label=passenger.querySelector('.who strong')?.textContent+' '+cards[0].textContent
        if(stats.seen.at(-1)!==label)stats.seen.push(label)
      }
    }).observe(passenger,{attributes:true,childList:true,subtree:true})
  })
  const latest=()=>[...server.sessions.values()].find(s=>s.ride?.journal.id===one('session').id)
  {
    const {id,cards}=trip
    assert.equal(one('session').fare.id,id)
    assert.equal(one('session').passengers.length,3)
    assert.equal(one('session').fare.total,cards.length)
    const session=latest(),ch=new LocalChannel()
    session.voice.makeLink=()=>new CodexLink(session.ride,{channel:ch,quietMs:70,timingOverrides:{delegationSettleMs:5}})
    session.ride.plans.run=simulatedResearch
    const {ride,shift}=session
    assert.equal(shift.variant,variant)
    const row={id,requests:[]}
    result.orders.push(row)
    await click('start')
    await until(()=>session.active,8000,'started')
    const latestPose=()=>log.findLast(e=>e.session===ride.journal.id&&e.type==='drive')?.pose
    for(const [index,key] of cards.entries()){
      const visible=page.locator('#passenger[data-card="'+(index+1)+'"]')
      await visible.locator('p').waitFor({state:'visible',timeout:26000})
      const view=shift.snapshot()
      assert.equal(view.index,index)
      assert.equal(await visible.locator('.who strong').innerText(),view.requester.name)
      assert.equal(await visible.locator('p').innerText(),view.request)
      assert.ok(latestPose()?.odometer>0)
      if(index===0)await shot(name+'-first',540)
      const start=ride.journal.events.length
      await ch.request(view.request,tasks[key])
      await until(()=>shift.index===index+1,7000,key+'_commit')
      await until(()=>ride.journal.events.slice(start).some(e=>e.type==='playback.finish'&&!e.announcement),7000,key+'_playback')
      const events=ride.journal.events.slice(start)
      const ready=events.findIndex(e=>e.type==='audio.ready'&&!e.announcement)
      const ack=events.findIndex(e=>e.type==='tools.ack')
      assert.ok(ready>=0&&ack>ready,key+' must release the first packet before the tool receipt')
      assert.ok(events.some(e=>e.type==='playback.audible'&&!e.announcement),key+' rendered no audio')
      row.requests.push({seat:view.requester.seat,by:view.requester.name,card:key,tools:events.filter(e=>e.type==='tool.result').map(e=>e.name),meters:latestPose().odometer})
      if(key==='compare'||key==='news')await until(()=>ride.journal.events.slice(start).some(e=>e.type==='playback.finish'&&e.announcement),8000,'notification')
    }
    assert.deepEqual([...new Set(row.requests.map(r=>r.seat))].sort(),[0,1,2])
    await page.waitForFunction(()=>document.querySelector('#passenger .who small')?.innerText==='需求已完成')
    const before=latestPose().odometer
    await until(()=>latestPose()?.odometer>before+3,7000,'continuous')
    assert.ok(shift.done&&ride.driving&&!latestPose().parked)
    assert.equal(await page.locator('#passenger p').count(),0)
    assert.equal(ride.snapshot().navigation.status,'navigating')
    row.after=latestPose().odometer
    {
      assert.equal(one('session').id,ride.journal.id)
      assert.equal(ride.snapshot().navigation.destination,trip.destination)
      await shot(name+'-cruise')
      const routeBefore=one('state').state.navigation.points
      assert.ok(routeBefore.length>1)
      await ch.request('先预览去图书馆的路线，不改终点',[['navigation_route_query',{destination:'青湾图书馆'}]])
      await until(()=>one('preview')?.name==='青湾图书馆'&&one('preview').points.length>1,6000,'preview')
      assert.deepEqual(one('state').state.navigation.points,routeBefore)
      await delay(310)
      await ch.request('停止导航',[['navigation_stop']])
      await until(()=>one('state').state.navigation.status==='idle',6000,'stop_nav')
      await until(()=>latestPose().odometer>row.after+4,7000,'cruise_no_navigation')
      assert.equal(latestPose().parked,false)
      assert.deepEqual(one('state').state.navigation.points,[])
      assert.ok(one('route').lane.length>1)
      assert.equal(one('route').preview,null)
      await page.getByText('自由行驶',{exact:true}).waitFor({state:'visible'})
      await delay(300)
      await ch.request('以后叫我青叶',[['memory',{document:'user',action:'append',content:'叫我青叶'}]])
      await until(()=>one('details')?.memories?.some(m=>m.content.includes('青叶')),5000,'memory_added')
      ride.profiles.summaries.record({ownerId:ride.owner,sessionId:randomUUID(),topics:['空调'],turns:1,work:[],gist:'空调调温成功'})
      await click('settings')
      await until(()=>one('details')?.summaries?.count===1,5000,'summary_loaded')
      await page.getByText('叫我青叶',{exact:false}).first().waitFor({state:'visible'})
      await click('forgetMemory');await click('forgetMemory')
      await until(()=>one('details')?.memories?.length===0,5000,'memory_deleted')
      assert.doesNotMatch(ride.instructions(),/青叶/)
      result.memoryErased=true
      await click('forgetSummaries');await click('forgetSummaries')
      await until(()=>one('details')?.summaries?.count===0,5000,'summaries_deleted')
      assert.equal(ride.profiles.summaryInfo(ride.driver).count,0)
      result.summariesErased=true
    }
    console.log(id,row.requests.map(q=>q.by).join('、'),row.after.toFixed(1)+'m')
  }
  result.cards=await page.evaluate(()=>window.sim.audit)
  assert.equal(result.cards.max,1)
  assert.equal(result.cards.early,0)
  assert.equal(result.cards.seen.length,trip.cards.length)
  assert.equal(result.cards.departed,1)
  assert.equal(result.cards.started,1)
  assert.equal(log.filter(e=>e.type==='error'||e.frame?.type==='fault').length,0)
  assert.ok(pcm().packets>0)
  result.passed=true
  await record(name,result)
  console.log('pass',result.cards.seen.length,'cards',result.cards.max,'at once, wording',variant)
},{pickWording:()=>variant})
