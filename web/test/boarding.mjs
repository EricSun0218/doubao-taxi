// Offline browser check. Use the production client, map and models. The clock
// and transport are local so the camera can be inspected at exact instants.
import {build} from 'esbuild'
import {chromium} from 'playwright-core'
import {fileURLToPath} from 'node:url'
import {mkdir,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {assets} from '../../backend/src/assets.mjs'
import {trip,passengers,Shift} from '../../backend/src/fares.mjs'

const web=fileURLToPath(new URL('../',import.meta.url))
const output=join(web,'../.local')
const batch=process.argv[2]||''
if(batch&&!/^\d+$/.test(batch))throw Error('invalid_record')
const suffix=batch?'-'+batch:''
const pictures=join(output,'画面/副驾上车'+suffix)
const report=join(output,'浏览器')
await mkdir(pictures,{recursive:true})
await mkdir(report,{recursive:true})
const client=await build({entryPoints:['src/main.mjs'],absWorkingDir:web,nodePaths:[join(web,'node_modules')],
  bundle:true,write:false,format:'esm',charset:'utf8',target:'chrome120'})

// Use the same request wording, completion checks and order as a new ride,
// without opening a profile, a live voice channel or a persistent journal.
function snapshots(fare){
  const shift=Object.assign(Object.create(Shift.prototype),{fare,variant:0,voiceActions:new Set(),
    base:{volume:5,rear:25,driver:25,passenger:25},ride:{snapshot:()=>({
      vehicle:{rearTemp:25,passengerTemp:25,acTemp:25,seatCooling:{passenger:0}},
      navigation:{destination:fare.destination,waypoints:[]},music:{volume:5,playing:true}
    })}})
  return fare.cards.map((_,index)=>{shift.index=index;return shift.snapshot()})
}
const cards=snapshots(trip)
function offline({passengers,cards}){
  let frames=[],time=0,trip=0
  window.requestAnimationFrame=fn=>frames.push(fn)
  performance.now=()=>time
  window.step=ms=>{
    for(let left=ms;left>0;left-=100){
      time+=Math.min(left,100)
      const pending=frames
      frames=[]
      for(const fn of pending)fn(time)
    }
  }
  window.micCalls=0
  Object.defineProperty(navigator,'mediaDevices',{value:{
    getUserMedia:()=>{window.micCalls++;throw Error('Unexpected audio request')}
  }})
  window.Worker=class extends EventTarget{
    constructor(){
      super()
      window.ride=this
      setTimeout(()=>this.onmessage({data:{type:'opened'}}),0)
    }
    emit(type,data={}){
      this.onmessage({data:{type:'frame',frame:{type,...data}}})
    }
    postMessage({type,payload:msg}){
      if(type!=='send')return
      if(msg.type==='leave')return setTimeout(()=>this.close(),0)
      if(msg.type!=='hello')return
      const {destination}=cards[0]
      this.cards=cards
      this.fare=this.cards[0]
      this.pose={x:1.85,z:0,speed:0,kmh:0,yaw:0,odometer:0,elapsed:0,distance:0,total:315,remaining:315,generation:1,parked:false,street:'青湾镇'}
      const state={version:1,order:{status:"idle",items:[]},vehicle:{flashLightsCount:0,ac:true,acTemp:25,passengerTemp:25,rearTemp:25,acFan:3,
        seatCooling:{passenger:0},seatHeating:{driver:0,passenger:0},sunroof:0,windowFL:0,windowFR:0},
        navigation:{status:'navigating',destination,waypoints:[],points:[[1.85,0],[1.85,-120],[216,-120]]},music:{volume:5,playing:false,muted:false,playlist:[]}}
      this.emit('session',{id:'offline'+(++trip),fare:this.fare,passengers,
        trace:[],jobs:[],state,active:false,connected:false,muted:true})
      this.emit('route',{pose:this.pose,lane:[[1.85,0],[1.85,-120],[216,-120]]})
    }
    move(distance){
      this.emit('drive',{pose:{...this.pose,odometer:distance,distance,z:-distance,elapsed:distance/2,speed:2,kmh:7}})
    }
    close(){this.onmessage({data:{type:'closed'}})}
    terminate(){}
  }
}

const browser=await chromium.launch({channel:'chrome',headless:true,args:['--mute-audio','--enable-webgl','--enable-unsafe-swiftshader']})
const errors=[],results=[],avatars=new Map(),requests=[]
try{
  const page=await browser.newPage({viewport:{width:1152,height:648},locale:'zh-CN'})
  page.setDefaultTimeout(12000)
  page.on('pageerror',e=>{errors.push(e.message);console.warn(e.stack)})
  page.on('console',m=>{if(m.type()==='error'){errors.push(m.text());console.warn(m.text())}})
  await page.route('**/*',async route=>{
    const {pathname:url,host}=new URL(route.request().url())
    if(host!=='taxi.test')return route.abort()
    if(url==='/taxi.js')return route.fulfill({body:Buffer.from(client.outputFiles[0].contents),contentType:'text/javascript'})
    const headers={}
    let body
    if(!await assets({url},{setHeader:(k,v)=>headers[k]=String(v),end:b=>body=b}))return route.abort()
    await route.fulfill({headers,body})
  })
  await page.addInitScript(offline,{passengers,cards})
  const step=async ms=>page.evaluate(ms=>step(ms),ms)
  const until=fn=>page.waitForFunction(fn,null,{polling:50})
  const get=()=>page.evaluate(()=>({
    id:ride.fare.id,boarding:game.classList.contains('boarding'),notice:document.querySelector('.pickup-notice')?.textContent,
    cards:passenger.querySelectorAll('p').length,author:passenger.querySelector('strong')?.textContent,
    card:passenger.dataset.card,events:[...events],mic:micCalls
  }))
  const capture=async name=>{
    await page.waitForTimeout(185)
    await page.screenshot({path:join(pictures,name+'.png')})
    results.push({name,...await get()})
  }
  const pickup=async()=>{
    await page.goto('http://taxi.test/',{waitUntil:'commit'})
    await until(()=>game.classList.contains('boarding'))
    await page.evaluate(()=>{
      window.events=[]
      for(const event of ['boarded','departed'])game.addEventListener(event,()=>events.push(event))
    })
    assert.equal((await get()).id,trip.id)
  }
  const ready=async()=>page.evaluate(()=>ride.emit('started'))
  const move=async()=>page.evaluate(()=>{
    for(let i=1;i<=6;i++){ride.move(i*.2);step(100)}
  })
  const expectCard=async(index,name)=>{
    await page.waitForFunction(n=>passenger.dataset.card===n,String(index+1),{polling:50})
    const c=await get()
    assert.equal(c.author,name)
    const matches=await page.evaluate(src=>passenger.querySelector('.portrait img').src===src,avatars.get(name))
    assert.ok(matches,'wrong avatar for '+name)
    requests.push({id:c.id,index,author:name})
    assert.equal(c.cards,1)
    assert.equal(c.mic,0)
    assert.deepEqual(c.events,['boarded','departed'])
  }
  const checkNotices=async (id,t)=>{
    const names=passengers.map(f=>f.name)
    for(const [i,name] of names.entries()){
      const at=6200+1100*i
      await step(at-t)
      t=at
      const state=await get()
      assert.equal(state.notice,name+'已上车 · '+(i?'后排':'副驾'))
      const src=await page.evaluate(()=>document.querySelector('.pickup-notice img').src)
      assert.ok(src.startsWith('data:image/png'))
      avatars.set(name,src)
      assert.equal(state.cards,0)
      assert.equal(state.boarding,true)
      await capture(id+'-0'+(i+4)+'-'+name)
    }
    await step(9300-t)
    const out=await get()
    assert.equal(out.notice,undefined)
    assert.equal(out.cards,0)
    assert.equal(out.boarding,false)
    assert.deepEqual(out.events,['boarded'])
  }
  {
    const {id}=trip
    await pickup()
    await step(300)
    await page.waitForTimeout(350)
    let t=300
    const times=[[700,'01-走近'],[3910,'02-开门'],[4440,'03-进车'],[4930,'03b-关门']]
    for(const [at,label] of times){
      await step(at-t)
      t=at
      await capture(id+'-'+label)
      assert.equal((await get()).cards,0)
    }
    await checkNotices(id,t)
    await ready()
    await step(450)
    assert.equal((await get()).cards,0)
    await capture('station-07-尚未移动')
    await move()
    const authors=cards.map(o=>o.requester.name)
    assert.deepEqual(new Set(authors),new Set(passengers.map(f=>f.name)))
    await expectCard(0,authors[0])
    await page.waitForTimeout(405)
    await capture(id+'-08-已行驶')
    for(let index=1;index<authors.length;index++){
      await page.evaluate(index=>{
        ride.fare=ride.cards[index]
        ride.emit('fare',{fare:ride.fare})
      },index)
      await expectCard(index,authors[index])
    }
    await page.mouse.move(885,495)
    await page.mouse.down()
    await page.mouse.move(250,495,{steps:4})
    await page.mouse.up()
    await step(700)
    await capture(id+'-09-转头')
  }
  // A drive stream may already be running when the last passengers arrive.
  // The 3D car must finish its pickup before the first request is visible.
  await pickup()
  await ready()
  await page.evaluate(()=>{
    for(let i=1;i<=90;i++){
      ride.move(i*.2)
      step(100)
      if(passenger.querySelector('p'))throw Error('Request before everyone boarded')
    }
  })
  assert.equal((await get()).notice,'陈先生已上车 · 后排')
  await step(600)
  await expectCard(0,'周阿姨')
  await page.evaluate(()=>{ride.emit('drive',{pose:{...ride.pose,odometer:18,parked:true}});step(200)})
  await expectCard(0,'周阿姨')
  await page.setViewportSize({width:390,height:844})
  await pickup()
  await step(6200)
  assert.equal((await get()).notice,'林小姐已上车 · 副驾')
  const bounds=await page.locator('.pickup-notice span').boundingBox()
  assert.ok(bounds.width>90&&bounds.x+bounds.width<=390)
  await capture('station-10-竖屏')
  await step(3200)
  await ready()
  await move()
  await expectCard(0,'周阿姨')
  await page.waitForTimeout(405)
  await capture('station-11-竖屏需求')
  // Losing the rendering context mid-pickup must clear transient UI.
  await pickup()
  await step(6300)
  assert.ok((await get()).notice)
  await page.evaluate(()=>world.dispatchEvent(new Event('webglcontextlost',{cancelable:true})))
  const aborted=await get()
  assert.equal(aborted.notice,undefined)
  assert.equal(aborted.boarding,false)
  assert.equal(aborted.cards,0)
  assert.deepEqual(aborted.events,[])
  assert.equal(new Set(avatars.values()).size,3)
  assert.deepEqual(errors,[])
  await writeFile(join(report,'boarding'+suffix+'.json'),JSON.stringify({browser:browser.version(),offline:true,errors,
    checks:['single-trip','one-card','early-drive','parked-after-departure','portrait','abort'],requests,results},null,2))
  console.log('PASS',results.length,'screenshots, one trip, three occupants, no audio requests')
}finally{
  await browser.close()
}
