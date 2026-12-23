// Offline browser check. Use the production client, map and models. The clock
// and transport are local so the camera can be inspected at exact instants.
import {build} from 'esbuild'
import {launchChrome} from './chrome.mjs'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {mkdir,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {assets} from '../../backend/src/assets.mjs'
import {trip,passengers} from '../../backend/src/fares.mjs'

const web=fileURLToPath(new URL('../',import.meta.url))
const output=join(web,'../内部验收')
const batch=process.argv[2]||''
if(batch&&!/^\d+$/.test(batch))throw Error('invalid_record')
const suffix=batch?'-'+batch:''
const pictures=join(output,'画面/副驾上车'+suffix)
const report=join(output,'浏览器')
await mkdir(pictures,{recursive:true})
await mkdir(report,{recursive:true})
const client=await build({entryPoints:['src/main.mjs'],absWorkingDir:web,nodePaths:[join(web,'node_modules')],
  bundle:true,write:false,format:'esm',charset:'utf8',target:'chrome120'})

function offline({passengers,fare}){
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
      const {destination}=fare
      this.fare=fare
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

const browser=await launchChrome(1152,648)
const errors=[],results=[],avatars=new Map()
try{
  const page=await browser.newPage()
  page.setDefaultTimeout(12000)
  page.on('pageerror',e=>{errors.push(e.message);console.warn(e.stack)})
  page.on('console',m=>{if(m.type()==='error'){errors.push(m.text());console.warn(m.text())}})
  await page.setRequestInterception(true)
  page.on('request',async request=>{
    const {pathname:url,host}=new URL(request.url())
    if(host!=='taxi.test')return request.abort()
    if(url==='/taxi.js')return request.respond({body:client.outputFiles[0].contents,contentType:'text/javascript'})
    const headers={}
    let body
    if(!await assets({url},{setHeader:(k,v)=>headers[k]=String(v),end:b=>body=b}))return request.abort()
    await request.respond({headers,body})
  })
  await page.evaluateOnNewDocument(offline,{passengers,fare:trip})
  const step=async ms=>page.evaluate(ms=>step(ms),ms)
  const until=fn=>page.waitForFunction(fn,{polling:50})
  const get=()=>page.evaluate(()=>({
    id:ride.fare.id,boarding:game.classList.contains('boarding'),notice:document.querySelector('.pickup-notice')?.textContent,
    cards:document.querySelectorAll('#passenger,[data-card]').length,events:[...events],mic:micCalls
  }))
  const capture=async name=>{
    await delay(185)
    await page.screenshot({path:join(pictures,name+'.png')})
    results.push({name,...await get()})
  }
  const pickup=async()=>{
    await page.goto('http://taxi.test/',{waitUntil:'domcontentloaded'})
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
  const checkCruise=async()=>{
    const c=await get()
    assert.equal(c.cards,0)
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
    await delay(350)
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
    await checkCruise()
    await delay(405)
    await capture(id+'-08-已行驶')
    await page.mouse.move(885,495)
    await page.mouse.down()
    await page.mouse.move(250,495,{steps:4})
    await page.mouse.up()
    await step(700)
    await capture(id+'-09-转头')
  }
  // A drive stream may already be running when the last passengers arrive.
  // Departure must still wait for all passengers to take their seats.
  await pickup()
  await ready()
  await page.evaluate(()=>{
    for(let i=1;i<=90;i++){
      ride.move(i*.2)
      step(100)
      if(document.querySelector('#passenger'))throw Error('unexpected_card')
    }
  })
  assert.equal((await get()).notice,'陈先生已上车 · 后排')
  await step(600)
  await checkCruise()
  await page.evaluate(()=>{ride.emit('drive',{pose:{...ride.pose,odometer:18,parked:true}});step(200)})
  await checkCruise()
  await page.setViewport({width:390,height:844})
  await pickup()
  await step(6200)
  assert.equal((await get()).notice,'林小姐已上车 · 副驾')
  const bounds=await (await page.$('.pickup-notice span')).boundingBox()
  assert.ok(bounds.width>90&&bounds.x+bounds.width<=390)
  await capture('station-10-竖屏')
  await step(3200)
  await ready()
  await move()
  await checkCruise()
  await delay(405)
  await capture('station-11-竖屏巡航')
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
  await writeFile(join(report,'boarding'+suffix+'.json'),JSON.stringify({browser:await browser.version(),offline:true,errors,
    checks:['single-trip','uninterrupted-drive','early-drive','parked-after-departure','portrait','abort'],results},null,2))
  console.log('PASS',results.length,'screenshots, one trip, three occupants, no audio requests')
}finally{
  await browser.close()
}
