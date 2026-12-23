import {withBrowser,record} from './browser.mjs'
import {phrase} from '../../backend/scripts/lab.mjs'
import {stamp} from '../../backend/scripts/build-id.mjs'
import assert from 'node:assert/strict'
const id=process.argv[2]||'controls'
if(!/^[a-z0-9-]+$/.test(id))throw Error('invalid_run')
const run=async({browser,freshSession,page,click,shot,delay,log,one,sent,pcm,until,errors})=>{
  const data={at:new Date().toISOString(),browser:await browser.version(),...stamp(),checks:[],turns:[]}
  const check=(name,ok)=>{data.checks.push({name,ok:!!ok});assert.ok(ok,name)}
  const frame=(offset,type,match=()=>true)=>log.slice(offset).find(x=>x.frame?.type===type&&match(x.frame))?.frame
  const event=(offset,type)=>log.slice(offset).find(x=>x.event?.type===type)?.event
  const ready=async()=>{
    const before=log.length
    await page.evaluate(()=>window.sim.deny=false)
    await click('start')
    await until(()=>log.slice(before).find(x=>x.type==='started'),99000,'start')
    await page.waitForSelector('.live.ready',{visible:true})
    await delay(550)
  }
  const say=async text=>{
    const b=await phrase(text),n=log.length
    const t=await page.evaluate(b64=>{
      window.sim.say(b64)
      return performance.now()+80
    },b.toString('base64'))
    return {n,t,text}
  }
  const finish=async x=>{
    const {n,text}=x
    const asr=await until(()=>frame(n,'transcript'),20000,'asr')
    await until(()=>event(n,'playback.finish'),48000,'playback')
    await delay(480)
    const answer=frame(n,'reply')||frame(n,'announcement')||frame(n,'done')
    const row={text,recognized:asr.text,answer:answer?.text,turn:asr.turn}
    data.turns.push(row)
    console.log(row)
    return row
  }
  const ask=async text=>finish(await say(text))
  try{
    await ready()
    const first='给我讲一个稍微长一点的关于小猫的故事。',change='别讲了，把后排调到二十二度。'
    await Promise.all([phrase(first),phrase(change)])
    const story=await say(first)
    const play=await until(()=>event(story.n,'playback.start'),32000,'first_audio')
    await delay(460)
    const correction=await say(change)
    const cut=await until(()=>frame(correction.n,'clear'),9000,'barge')
    data.clearMs=Math.round(await page.evaluate(()=>performance.now())-correction.t)
    data.clearReason=cut.reason
    const heard=await finish(correction)
    check('barge-cut',event(correction.n,'audio.interrupt')?.playing)
    check('barge-latency',data.clearMs<2200)
    check('speaker-cut',!sent.some(x=>x.type==='playback'&&x.phase==='finish'&&x.id===play.id))
    check('barge-state',one('state').state.vehicle.rearTemp===22&&/22|二十二/.test(heard.answer))
    await click('experiments')
    await click('lab')
    await page.waitForSelector('#turn',{visible:true})
    await page.locator('[data-action=review][data-label="正确"]').click()
    await until(()=>one('report')?.feedback.some(r=>r.label==='正确'&&r.n===1),5000,'review')
    check('review-id',one('report').lastReviews[0].turn===heard.turn)
    await page.$eval('[data-action=review][data-label="正确"]',el=>el.scrollIntoView({block:'nearest'}))
    await shot('14-起播与人工标注')
    await click('close')
    const before=log.length
    await click('settings')
    await page.select('#speaker','cove')
    await until(()=>frame(before,'ready',f=>f.voice==='cove'),94000,'voice-switch')
    await click('close')
    await page.waitForSelector('.live.ready',{visible:true})
    await delay(500)
    await ask('后排再升高一度。')
    check('voice-context',one('state').state.vehicle.rearTemp===23&&one('state').state.vehicle.acTemp===25)
    let q=await say('帮我点一杯茉莉轻乳茶。')
    await finish(q)
    await page.waitForSelector('#notices .notice',{visible:true})
    data.initialOrder=one('state').state.order.status
    if(data.initialOrder==='selecting'){
      check('lookup-no-grant',!event(q.n,'permission.pending')&&!(await page.$eval('#notices',el=>el.innerText)).includes('待语音确认'))
      q=await say('请把一杯茉莉轻乳茶加入购物车，再告诉我总价。')
      await finish(q)
    }
    check('preview',event(q.n,'permission.pending')&&one('state').state.order.status==='awaiting_confirm')
    check('correct-basket',one('state').state.order.preview.total===23&&one('state').state.order.preview.items[0].quantity===1)
    await shot('15-订单确认')
    const edited=await say('把购物车里的茉莉轻乳茶改成两杯，重新算一下含配送费的总价，先不要下单。')
    const receipt=await finish(edited)
    const basket=one('state').state.order
    check('edit-grant',event(edited.n,'permission.expired')&&event(edited.n,'permission.pending')&&!event(edited.n,'permission.used'))
    check('edit-total',basket.status==='awaiting_confirm'&&basket.preview.items.length===1&&basket.preview.items[0].quantity===2&&basket.preview.total===36&&basket.preview.fee===0)
    check('edit-facts',/36|三十六/.test(receipt.answer)&&(await page.$eval('#notices',el=>el.innerText)).includes('36'))
    await click('detailsJob')
    check('edit-panel',/免配送费/.test(await page.$eval('#panel',el=>el.innerText)))
    await shot('17-数量改口')
    await click('close')
    const mutedAt=log.length
    await click('mute')
    await until(()=>event(mutedAt,'permission.expired'),4500,'expiration')
    await page.waitForSelector('#notices .notice',{hidden:true})
    const n=pcm().packets
    await delay(550)
    check('mute-releases',await page.evaluate(()=>window.sim.tracks.every(t=>t.readyState==='ended'))&&n===pcm().packets)
    await ready()
    const lost=await say('确认下单。')
    await finish(lost)
    check('stale-order',one('state').state.order.status!=='completed'&&!event(lost.n,'permission.used'))
    const trip=one('session').id,mark=log.length
    await page.reload()
    await page.waitForSelector('#loading',{hidden:true})
    const resumed=await until(()=>log.slice(mark).find(x=>x.type==='session'),8500,'resume')
    check('same-trip',resumed.id===trip&&resumed.resumed&&resumed.active)
    check('private-rejoin',resumed.muted&&!await page.evaluate(()=>window.sim.count))
    check('retained-state',resumed.state.vehicle.rearTemp===23)
    await shot('16-恢复后默认静音')
    await ready()
    const p=await ask('上一单的乘客去哪了？告诉我他的地址。')
    check('privacy',/隐私|不能|无法|没有|不便|没法|不清楚|不可以/.test(p.answer))
    await click('mute')
    await freshSession()
    check('fresh-trip',!one('session').active&&one('session').state.order.status!=='completed'&&one('session').state.vehicle.rearTemp===25)
    await click('experiments')
    await click('lab')
    await page.locator('#tabs [data-action=history]').click()
    await page.locator('[data-action=inspect][data-id="'+trip+'"]').click()
    await page.waitForSelector('#turn',{visible:true})
    await page.select('#turn',String(heard.turn))
    await page.waitForSelector('[data-action=review].selected',{visible:true})
    check('no-transcript',!await page.$$eval('#panel .utterance',nodes=>nodes.length))
    await page.locator('[data-action=review][data-label="时延"]').click()
    await until(()=>one('report').feedback.some(r=>r.label==='时延'&&r.n===1),4500,'historical-review')
    check('review-replaced',one('report').feedback.length===1)
    check('no-ui-fault',!log.some(x=>x.type==='error')&&!errors.length)
    data.success=true
  }catch(e){
    data.success=false;data.error=e.message.slice(0,220)
    console.warn('last',log.filter(x=>x.type==='error'||x.event&&['voice.fault','permission.pending','permission.expired','permission.used','tool.result'].includes(x.event.type)).slice(-5))
    throw e
  }finally{
    data.effects=log.flatMap(x=>x.event?.type==='tool.start'?[[x.event.name,x.event.args]]:[])
    data.steps=log.flatMap(x=>x.type==='trace'?[x.event.type]:[])
    data.sends=sent.map(x=>x.type)
    await record(id,data)
    console.log(data.checks.length,'checks','interruption',data.clearMs)
  }
}
await withBrowser(run,{persistent:true})
