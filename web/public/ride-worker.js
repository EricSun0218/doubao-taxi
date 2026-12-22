// One loopback connection per ride. The capture worklet posts directly to
// this worker, so a blocked 3D frame cannot split a sentence on the wire.
const socket=new WebSocket('ws://'+location.host+'/ride')
let input,output,armed=false,nextMeter=0
const active=new Set()
function wire(payload){
  if(socket.readyState===WebSocket.OPEN)socket.send(JSON.stringify(payload))
}
function clearOutput(){
  active.clear()
  output?.postMessage({type:'clear'})
}
function disconnectMedia(){
  armed=false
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
  }
  postMessage({type:'frame',frame})
}

onmessage=({data})=>{
  if(data.type==='media'){
    disconnectMedia()
    input=data.input
    output=data.output
    if(!input)return
    output.onmessage=played
    input.onmessage=({data,currentTarget})=>{
      if(!armed||input!==currentTarget||socket.readyState!==WebSocket.OPEN)return
      socket.send(data.pcm)
      const now=performance.now()
      if(now>=nextMeter){
        nextMeter=now+55
        postMessage({type:'level',rms:data.rms})
      }
    }
  }else if(data.type==='arm'){
    armed=!!input&&data.value
  }else if(data.type==='send'){
    if(data.payload.type==='interrupt')clearOutput()
    wire(data.payload)
  }
}
