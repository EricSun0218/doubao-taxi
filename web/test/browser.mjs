import {clientBuild} from '../revision.mjs'
import {stamp} from '../../backend/scripts/build-id.mjs'
import {launchChrome} from './chrome.mjs'
import {serve} from '../../backend/src/server.mjs'
import {assets} from '../../backend/src/assets.mjs'
import {evidenceReport} from '../../backend/src/inspection.mjs'
import {mkdtemp,rm,mkdir,writeFile,realpath} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,dirname,basename} from 'node:path'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'

const revision=clientBuild()
const pictures=fileURLToPath(new URL('../../内部验收/画面/',import.meta.url))
const records=fileURLToPath(new URL('../../内部验收/浏览器/',import.meta.url))
export async function record(name,data){
  if(!/^[a-z0-9-]+$/.test(name))throw Error('invalid_evidence_name')
  await mkdir(records,{recursive:true})
  await writeFile(join(records,name+'.json'),JSON.stringify({build:stamp().build,...data,clientBuild:revision},null,2))
}
export async function withBrowser(run,{width=1366,height=768,persistent=false,profileRoot,voiceOptions,mailRequest,beforeLoad}={}){
  await mkdir(pictures,{recursive:true})
  const base=await realpath(tmpdir())
  const root=await realpath(await mkdtemp(join(base,'taxi-browser-')))
  let browser,server
  try{
    server=await serve({port:0,root:profileRoot??root,persistent,assets,voiceOptions,mailRequest,report:()=>evidenceReport()})
    browser=await launchChrome(width,height)
    const page=await browser.newPage()
    await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}])
    const errors=[],notes=[],log=[],sent=[]
    let packets=0,bytes=0
    page.setDefaultTimeout(10500)
    page.on('pageerror',e=>{errors.push(e.message);console.warn('PAGE',e.stack?.slice(0,380))})
    page.on('console',msg=>{
      if(msg.type()==='error'){errors.push(msg.text().slice(0,180));console.warn('BROWSER',msg.text().slice(0,180))}
      if(msg.type()==='warn'&&notes.length<8)notes.push(msg.text().slice(0,130))
    })
    page.on('response',res=>{if(res.status()>=400)console.warn('HTTP',res.status(),new URL(res.url()).pathname)})
    // Each ride owns a dedicated worker. Attach before its first frame and
    // keep the session correlation local to that connection on every reload.
    page.on('workercreated',worker=>{
      if(!worker.url().endsWith('/ride-worker.js'))return
      const cdp=worker.client
      let session
      cdp.on('Network.webSocketFrameReceived',({response})=>{
        if(response.opcode!==1)return
        const msg=JSON.parse(response.payloadData)
        if(msg.type==='session'){delete msg.resume;session=msg.id}
        msg.session=session
        if(msg.frame?.type==='audio'){
          msg.receivedAt=performance.now()
          const buf=Buffer.from(msg.frame.pcm,'base64')
          let peak=0
          for(let i=0;i<buf.length-1;i+=2)peak=Math.max(peak,Math.abs(buf.readInt16LE(i)))
          msg.frame.peak=peak;msg.frame.bytes=buf.length;delete msg.frame.pcm
        }
        log.push(msg)
      })
      cdp.on('Network.webSocketFrameSent',({response})=>{
        if(response.opcode===1){
          const m=JSON.parse(response.payloadData)
          if(m.type==='hello')delete m.resume
          sent.push(m)
        }else if(response.opcode===2){
          packets++
          bytes+=Buffer.byteLength(response.payloadData,'base64')
        }
      })
      cdp.send('Network.enable').catch(error=>errors.push(error.message))
    })
    // A synthetic input at the browser's getUserMedia boundary. The original
    // capture API is never invoked, even on permission and recovery paths.
    await page.evaluateOnNewDocument(()=>{
      const input=window.sim={deny:true,count:0,tracks:[]}
      // The game deliberately skips animation callbacks when parked. Count
      // only frames with an actual color clear on the main scene canvas.
      const gl=WebGL2RenderingContext.prototype,clear=gl.clear
      gl.clear=function(mask){
        if(input.renderTimes&&this.canvas.id==='world'&&(mask&this.COLOR_BUFFER_BIT)){
          const time=document.timeline.currentTime
          if(time!==null&&time!==input.renderTimes.at(-1))input.renderTimes.push(time)
        }
        return clear.call(this,mask)
      }
      const dest=AudioNode.prototype.connect
      input.output={peak:0,buffers:0,ticks:0,audible:0,pauses:0,tracks:0}
      const mix=input.output
      // Measure the actual browser mix at the speaker boundary. This tap
      // observes only this page's generated output. Chrome is muted.
      const watch=new WeakSet()
      AudioNode.prototype.connect=function(other,...ports){
        const result=dest.call(this,other,...ports)
        if(other===this.context.destination&&!watch.has(this)){
          const analyser=this.context.createAnalyser()
          watch.add(this)
          dest.call(this,analyser)
          analyser.fftSize=1024
          const samples=new Float32Array(1024)
          setInterval(()=>{
            analyser.getFloatTimeDomainData(samples)
            mix.ticks++
            let peak=0
            for(const v of samples)peak=Math.max(peak,Math.abs(v))
            mix.peak=Math.max(mix.peak,peak)
            if(peak>.005)mix.audible++
          },45)
        }
        return result
      }
      const play=AudioBufferSourceNode.prototype.start
      AudioBufferSourceNode.prototype.start=function(...params){
        if(this.context!==input.ctx&&this.buffer&&this.loop)mix.tracks++
        return play.apply(this,params)
      }
      // The audio clock remains accurate when a long 3D frame delays this
      // observer. No received audio or microphone content is retained.
      window.Worker=class extends Worker{
        constructor(...args){
          super(...args)
          this.addEventListener('message',({data})=>{
            if(data.type!=='playout')return
            if(data.phase==='finish'){
              mix.buffers+=data.packets
              if(input.probe&&Number.isFinite(data.lastAudible)){
                input.probe.ends[data.id]=Math.round(1000*(data.lastAudible-input.probe.start))
                if(Number.isFinite(data.softenedAt))
                  input.probe.softened[data.id]=Math.round(1000*(data.softenedAt-input.probe.start))
              }
            }
            if(data.phase==='audible'&&input.probe?.firstReplyMs===null){
              input.probe.firstReplyMs=Math.round(1000*(data.at-input.probe.end))
            }
          })
        }
      }
      const Worklet=window.AudioWorkletNode
      window.AudioWorkletNode=class extends Worklet{
        constructor(ctx,name,opts){
          super(ctx,name,opts)
          if(name==='taxi-output')input.playout=ctx
        }
      }
      Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async opts=>{
        input.count++
        if(input.deny||opts.video)throw new DOMException('declined','NotAllowedError')
        const ctx=input.ctx??=new AudioContext()
        await ctx.resume()
        const sink=input.sink=ctx.createMediaStreamDestination()
        input.tracks.push(...sink.stream.getAudioTracks())
        return sink.stream
      }})
      input.say=async b64=>{
        const {ctx,sink}=input
        const bytes=atob(b64),pcm=new Int16Array(Uint8Array.from(bytes,c=>c.charCodeAt(0)).buffer)
        const buffer=ctx.createBuffer(1,pcm.length,16000)
        buffer.copyToChannel(Float32Array.from(pcm,s=>s/32768),0)
        const source=ctx.createBufferSource()
        const end=buffer.getChannelData(0).findLastIndex(v=>Math.abs(v)>.01)
        if(end<0)throw Error('empty_synthetic_input')
        const begin=buffer.getChannelData(0).findIndex(v=>Math.abs(v)>.01)
        const from=input.playout.currentTime+.08
        input.probe={start:from+begin/16000,end:from+end/16000,ends:{},softened:{},firstReplyMs:null}
        source.buffer=buffer;source.connect(sink);source.start(ctx.currentTime+.08)
        return buffer.duration
      }
    })
    const until=async(test,limit=8000,title='event')=>{
      const end=Date.now()+limit
      while(Date.now()<end){
        if(errors.length)throw Error('browser_error_'+errors[0])
        const x=test()
        if(x)return x
        await delay(35)
      }
      throw Error('timeout_'+title)
    }
    const shot=async(name,wait=140)=>{
      await delay(wait)
      await page.screenshot({path:join(pictures,name+'.png')})
    }
    const click=(action,more='')=>page.locator('[data-action="'+action+'"]'+more+':not([hidden],[hidden] *,[inert] *)').click()
    const look=async(dx,dy,x=976,y=460)=>{
      await page.mouse.move(x,y)
      await page.mouse.down()
      await page.mouse.move(x+dx,y+dy,{steps:5})
      await page.mouse.up()
      await delay(600)
    }
    const one=type=>log.findLast(f=>f.type===type)
    const load=async()=>{
      await page.goto(server.url)
      await page.waitForSelector('#loading',{hidden:true,timeout:25000})
    }
    const freshSession=async()=>{
      const id=one('session').id
      const session=[...server.sessions.values()].find(s=>s.ride.journal.id===id)
      await session.close()
      await until(()=>one('session').id!==id,8500,'fresh-session')
    }
    try{
      if(beforeLoad)await beforeLoad(page)
      await load()
      await run({server,browser,freshSession,page,errors,notes,log,sent,until,one,load,shot,look,click,pcm:()=>({packets,bytes}),delay})
      if(errors.length)throw Error('browser_error')
    }catch(error){
      console.warn('page state',await page.evaluate(()=>document.body.innerText.slice(0,260)).catch(()=>''),notes.slice(0,2))
      await shot('排查-'+(process.argv[2]||'浏览器').replace(/[^a-z0-9-]/gi,'')).catch(()=>{})
      throw error
    }
  }finally{
    await browser?.close()
    await server?.close()
    if(dirname(root)!==base||!/^taxi-browser-[a-z0-9]{6}$/i.test(basename(root))||await realpath(root)!==root)throw Error('test_cleanup_path')
    await rm(root,{recursive:true,force:true})
  }
}
