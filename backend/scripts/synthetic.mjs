import { setTimeout as wait } from 'node:timers/promises'

import {execFile} from 'node:child_process'
import {fileURLToPath} from 'node:url'

export const syntheticVoice='windows-sapi-zh-CN-16k'

// SAPI writes 16 kHz mono signed 16-bit PCM to a memory stream only.
export async function synthesize(text, speaker=syntheticVoice) {
  if(speaker!==syntheticVoice||typeof text!=='string'||!text.trim()||text.length>400)throw Error('invalid_test_input')
  const script=fileURLToPath(new URL('../scripts/windows-voice.ps1',import.meta.url))
  const pcm=await new Promise((resolve,reject)=>{
    const p=execFile('pwsh.exe',['-NoLogo','-NoProfile','-NonInteractive','-File',script],{
      env:{SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP,TMP:process.env.TMP},
      windowsHide:true,timeout:18000,maxBuffer:8*1024*1024,encoding:'utf8'
    },(e,out)=>e?reject(Error('local_zh_voice_unavailable')):resolve(Buffer.from(out,'base64')))
    p.stdin.on('error',()=>reject(Error('local_voice_input_failed')))
    p.stdin.end(Buffer.from(text,'utf8').toString('base64'))
  })
  if(pcm.length<3200||pcm.length%2||pcm.subarray(0,4).toString()==='RIFF')throw Error('invalid_test_audio')
  return pcm
}

// A speaker can acknowledge an utterance before the rest of its caption,
// handoff or answer arrives. Start over whenever the latest event changes
// or another response becomes active.
export function settledPlayback(latest){
  let last,since
  return ()=>{
    const current=latest()
    if(!current||current!==last){
      last=current
      since=performance.now()
      return
    }
    if(performance.now()-since>=1200)return current
  }
}

export function transcriptOf(frames){
  const words=new Map()
  for(const frame of frames)if(frame.type==='transcript')words.set(frame.turn,frame.text)
  return [...words.values()].join(' ')
}

export async function streamPcm(send, pcm, { silenceMs = 650, signal } = {}) {
  const audio = Buffer.concat([pcm, Buffer.alloc(silenceMs * 32)])
  const start = performance.now()
  for (let i = 0; i < audio.length; i += 640) {
    signal?.throwIfAborted()
    send(audio.subarray(i, i + 640))
    await wait(Math.max(1, start + i / 32 + 20 - performance.now()), null, { signal })
  }
}
