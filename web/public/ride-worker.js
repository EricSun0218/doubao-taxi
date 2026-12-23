// One loopback connection per ride. The capture worklet posts directly to
// this worker, so a blocked 3D frame cannot split a sentence on the wire.
const socket=new WebSocket('ws://'+location.host+'/ride')
let input,output,armed=false,nextMeter=0,opening,queued=[],quiet=0
let openingLeft=0,readyFrame
const active=new Set()
const quietLevel=.004
// Each packet is 20 ms. Only a deliberate start with a live input can
// hold sound during negotiation. Keep a little air on both sides of
// speech without replaying the whole connection delay.
function arm(value){
  if(armed&&value)return
  armed=!!input&&value
  const frames=opening
  opening=null
  queued=[]
  quiet=openingLeft=0
  readyFrame=null
  if(!armed||!frames?.length)return
  // Live microphones often have a steady nonzero noise floor. Do not
  // play back the entire handshake as silence. Preserve soft onsets
  // above that floor, including a short lead-in and release.
  const levels=frames.map(f=>f.rms).sort((a,b)=>a-b)
  const background=frames.length>12?Math.min(quietLevel,levels[Math.floor(levels.length*.1)]*1.6):0
  const audible=f=>f.rms>background
  const first=frames.findIndex(audible)
  if(first<0)return
  queued=frames.slice(Math.max(0,first-12),frames.findLastIndex(audible)+13)
  openingLeft=queued.length
}
// Real microphone packets are the 20 ms clock. A burst of saved audio
// violates the duplex provider's cadence. Catch up during pauses only.
function forward(data){
  if(!queued.length)return socket.send(data.pcm)
  quiet=data.rms>quietLevel?0:quiet+1
  if(quiet<=12)queued.push(data)
  socket.send(queued.shift().pcm)
  if(openingLeft>0)openingLeft--
  if(openingLeft===0&&readyFrame){
    postMessage({type:'frame',frame:readyFrame})
    readyFrame=null
  }
}
function wire(payload){
  if(socket.readyState===WebSocket.OPEN)socket.send(JSON.stringify(payload))
}
function clearOutput(){
  active.clear()
  output?.postMessage({type:'clear'})
}
function disconnectMedia(){
  arm(false)
  active.clear()
  input?.close()
  output?.postMessage({type:'close'})
  output?.close()
  input=output=null
}
function played({data,currentTarget}){
  if(output!==currentTarget||!active.has(data.id))return
  const {id,phase}=data
  if(phase==='finish')active.delete(id)
  if(phase==='start'||phase==='finish'||phase==='audible')wire({type:'playback',id,phase})
  postMessage({type:'playout',...data})
}
socket.onopen=()=>postMessage({type:'opened'})
socket.onclose=()=>{
  disconnectMedia()
  postMessage({type:'closed'})
}
socket.onmessage=({data})=>{
  const frame=JSON.parse(data)
  if(frame.type==='voice'){
    const {type,id,pcm}=frame.frame
    // Keep the ready tone behind any words spoken while connecting.
    if(type==='input.ready'&&openingLeft){readyFrame=frame;return}
    if(type==='audio'){
      if(!output||!pcm)return
      const binary=atob(pcm)
      if(!binary.length||binary.length%2)return
      const bytes=new Uint8Array(binary.length)
      for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i)
      if(!active.has(id)){
        active.add(id)
        postMessage({type:'playout',id,phase:'queued'})
      }
      output.postMessage({type:'pcm',id,pcm:bytes.buffer},[bytes.buffer])
      return
    }
    if((type==='audio.end'||type==='done')&&active.has(id))output.postMessage({type:'end',id})
    if(type==='clear'||type==='disconnected')clearOutput()
    if(type==='disconnected'||type==='retry'&&frame.frame.stage!=='handshake'||type==='muted'&&frame.frame.muted)arm(false)
  }
  postMessage({type:'frame',frame})
}

onmessage=({data})=>{
  if(data.type==='media'){
    disconnectMedia()
    input=data.input
    output=data.output
    if(!input)return
    // Estimate the local noise floor, rising slowly through speech.
    // Only a level flag goes to the speaker. Never route microphone samples
    // to the output, or change what the voice service hears.
    let floor=quietLevel
    output.onmessage=played
    input.onmessage=({data,currentTarget})=>{
      if(input!==currentTarget||socket.readyState!==WebSocket.OPEN)return
      floor+=(data.rms-floor)*(data.rms<floor ? .15 : .005)
      if(armed){
        forward(data)
        const loud=data.rms>Math.max(quietLevel*4,floor*3)
        // The driver may still be talking when the very first sample arrives.
        if(loud||active.size)output.postMessage({type:'level',id:active.values().next().value,loud})
      }else if(opening){
        // At most one connection attempt. Discard an oversized utterance
        // as a whole, so a truncated command cannot lose a negation.
        if(opening.length>=36*50)opening=null
        else opening.push(data)
      }else return
      const now=performance.now()
      if(now>=nextMeter){
        nextMeter=now+55
        postMessage({type:'level',rms:data.rms})
      }
    }
  }else if(data.type==='arm'){
    arm(data.value)
  }else if(data.type==='send'){
    if(data.payload.type==='start'&&input&&!armed)opening=[]
    if(data.payload.type==='mute'&&data.payload.value||data.payload.type==='leave')arm(false)
    if(data.payload.type==='interrupt')clearOutput()
    wire(data.payload)
  }
}
