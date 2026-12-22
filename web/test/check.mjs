import assert from 'node:assert/strict'
import {orders} from '../../backend/scripts/game-live.mjs'
import {phrase} from '../../backend/scripts/lab.mjs'
import {stamp} from '../../backend/scripts/build-id.mjs'
import {metrics} from '../../backend/src/quality.mjs'
import {replay} from '../../backend/src/trace.mjs'
import {withBrowser,record} from './browser.mjs'

const group=process.argv[2]||'ui'
const only=process.argv[3]||'.'
const readCard=process.argv[4]==='cards'
if(!/^[a-z0-9-]+$/.test(group))throw Error('invalid_run')
const run=async({page,browser,log,sent,pcm,shot,click,notes,one,delay,until})=>{
  const results=[]
  async function trip(id){
    const row={...stamp(),id,readCard,browser:browser.version(),stamp:new Date().toISOString(),checks:[],turns:[]}
    results.push(row)
    const check=(name,v)=>{row.checks.push({name,ok:!!v});assert.ok(v,name)}
    const tag=name=>shot((readCard?'复述-':'')+id+'-'+name)
    const inputs=readCard?orders[id].map(()=>null):await Promise.all(orders[id].map(s=>phrase(s)))
    check('one-ride',one('session').fare.id===id&&!one('session').active&&one('session').fare.total===11)
    const start=log.lastIndexOf(one('session')),count=sent.length,original=pcm().packets
    const msgs=()=>log.slice(start).filter(f=>f.session===log[start].id)
    const last=k=>log.findLast(x=>x.type===k||x.type==='session')
    const card=()=>last('fare').fare
    const state=()=>last('state').state
    const pose=()=>log.findLast(x=>x.type==='route'||x.type==='drive').pose
    const trace=()=>[...log[start].trace,...msgs().filter(x=>x.type==='trace').map(f=>f.event)]
    const frames=()=>msgs().filter(x=>x.type==='voice').map(x=>x.frame)
    const fault=()=>msgs().find(x=>x.type==='error'||x.frame?.type==='fault')
    let sample,events=0
    try{
      check('idle',card().id===id&&card().index===0&&!card().started&&state().navigation.destination===card().destination)
      await page.evaluate(()=>{const sim=window.sim;sim.deny=false;sim.renderTimes=[];Object.keys(sim.output).forEach(k=>sim.output[k]=0)})
      await click('start')
      await until(()=>msgs().find(x=>x.type==='started'),98000,'start')
      await page.waitForSelector('.live.ready')
      await until(()=>pcm().packets>original+15,5000,'input')
      check('open',await page.evaluate(()=>window.sim.tracks.at(-1).readyState==='live'))
      for(const [i,buffer] of inputs.entries()){
        await page.waitForSelector('#passenger[data-card="'+(i+1)+'"] p',{timeout:20000})
        check('single-request-'+i,await page.locator('#passenger p:visible').count()===1)
        sample={i,initial:card().index,checks:card().checks,utterance:readCard?await page.locator('#passenger p').innerText():orders[id][i]}
        const spoken=buffer||await phrase(sample.utterance)
        events=log.length
        const before=sent.length,prior=pose().odometer
        const expected=[2,8].includes(i)?2:1
        const segment=()=>log.slice(events)
        const heard=()=>sent.slice(before).filter(x=>x.type==='playback'&&x.phase==='finish')
        sample.duration=await page.evaluate(b=>window.sim.say(b),spoken.toString('base64'))
        try{
          await until(()=>segment().some(x=>x.frame?.type==='transcript'),23000,'transcript')
          await until(()=>segment().some(x=>x.frame?.type==='audio'),34000,'response')
          if(i===0)await tag('语音')
          await until(()=>{
            if(fault())throw Error('voice_'+(fault().code||fault().frame?.code))
            return card().index===i+1&&heard().length>=expected
          },59000,'turn_'+i)
          sample.firstReplyMs=await page.evaluate(()=>window.sim.probe.firstReplyMs)
          check('audio-edge-'+i,Number.isFinite(sample.firstReplyMs))
          check('card-'+i,card().completed[i].turn>1)
          check('playout-'+i,heard().every(h=>segment().some(x=>x.frame?.id===h.id&&x.frame.peak>35)&&
            sent.slice(before).some(x=>x.id===h.id&&x.phase==='start')))
          if(!i)check('direct-first',!trace().some(e=>e.type==='deepseek.request'))
          if(i===1)check('zone',state().vehicle.rearTemp===23&&state().vehicle.acTemp===25&&state().vehicle.passengerTemp===25)
          if(expected===2){
            const evidence=one('evidence').notice.items
            check('planning',trace().some(e=>e.type==='deepseek.request'))
            check('sources',i===2?state().navigation.waypoints.length===0&&evidence.length===2:
              evidence.length===3&&evidence.every(x=>x.source&&x.at))
            await tag('结果')
          }
          if(i===3)check('selected',state().navigation.waypoints[0]===one('evidence').notice.items[1].name)
        }finally{
          sample.recognized=segment().find(x=>x.frame?.type==='transcript')?.frame.text
          sample.outputs=segment().filter(x=>x.frame?.type==='done').map(x=>x.frame.text)
          if(!sample.outputs.length)sample.outputs=segment().filter(x=>x.frame?.type==='reply').map(x=>x.frame.text).slice(-1)
          sample.effects=segment().filter(x=>x.event?.type==='tool.result').map(x=>[x.event.name,x.event.ok])
          sample.count=card().index
          sample.end=card().checks
          sample.meters=+(pose().odometer-prior).toFixed(2)
          sample.played=heard().length
          row.turns.push(sample)
          console.log(id,i,sample.recognized,sample.count,sample.played,sample.meters)
        }
        await delay(520)
      }
      const end=pose().odometer
      await until(()=>card().done&&pose().odometer>end+5,9000,'cruising')
      await page.waitForSelector('#passenger.compact')
      await tag('需求完成')
      check('cruising',!pose().parked&&state().navigation.destination===card().destination&&state().navigation.status==='navigating')
      check('all-completed',card().completed.length===inputs.length)
      check('driving',row.turns.some(x=>x.meters>5)&&pose().odometer>100)
      const series=trace()
      row.outOfOrder=series.flatMap((e,i)=>e.seq===i+1?[]:[[i+1,e.seq,e.type]]).slice(0,8)
      if(row.outOfOrder.length)console.warn('sequence',row.outOfOrder)
      check('replay',replay({events:series}).state.navigation==='navigating')
      check('via',state().navigation.waypoints.length>0||trace().some(e=>e.type==='drive.passed'))
      if(await page.locator('[data-action=mute]').count())await click('mute')
      await until(()=>frames().find(x=>x.type==='muted'&&x.muted),4400,'mic_off')
      const n=pcm().packets
      await delay(480)
      check('stopped-input',(await page.evaluate(()=>window.sim.tracks.every(t=>t.readyState==='ended')))&&pcm().packets===n)
      const info=row.audio=await page.evaluate(()=>window.sim.output)
      check('speaker',info.peak>.02&&info.audible>=4&&info.buffers>0&&info.tracks>0)
      check('no-manual',!sent.slice(count).some(p=>p.type==='tap'))
      check('no-fault',!fault())
      await click('experiments')
      await click('lab')
      await page.waitForSelector('#turn')
      await tag('追踪')
      await click('close')
      row.success=true
    }catch(e){
      row.success=false;row.error=e.message.slice(0,180)
      console.warn(row.error,frames().filter(r=>!['partial','audio'].includes(r.type)).slice(-10).map(f=>[f.type,f.code]),fault()?.code)
      throw e
    }finally{
      const series=trace()
      row.elapsed=pose().elapsed
      row.meters=pose().odometer
      row.metrics=metrics(series)
      row.traceIndex=series.map(e=>[e.seq,e.type,e.ms])
      row.foreign=log.slice(start).filter(f=>f.session!==log[start].id).map(f=>f.type)
      row.framesIn=pcm().packets-original
      row.render=await page.evaluate(()=>{
        const ts=window.sim.renderTimes||[];window.sim.renderTimes=null
        const deltas=ts.slice(1).map((t,i)=>t-ts[i]).filter(x=>x>0).sort((a,b)=>a-b)
        return {method:'world-color-clear',n:ts.length,meanFps:ts.length>1?Math.round(1000*(ts.length-1)/(ts.at(-1)-ts[0])):0,
          p95Interval:deltas[Math.floor(.95*deltas.length)],longFrames:deltas.filter(d=>d>120).length}
      })
      row.notes=notes
      if(row.success&&!(row.render.n>50&&row.render.meanFps>0)){row.success=false;row.error='render_missing'}
      await record(group+'-'+id,row)
      console.log('finish',id,row.success,row.metrics.audible,row.render.meanFps)
      if(row.error==='render_missing')throw Error(row.error)
    }
  }
  for(const id of Object.keys(orders).filter(k=>new RegExp(only).test(k)))await trip(id)
  assert.ok(results.length)
}
await withBrowser(run)
