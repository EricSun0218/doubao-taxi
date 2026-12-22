import {execFile} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'

export const syntheticVoice='windows-sapi-zh-CN-16k'
// In-memory synthetic driver only. No network, microphone, speaker, user files
// or API credentials are needed by the speech synthesizer.
export async function synthesize(text, speaker=syntheticVoice) {
  if(speaker!==syntheticVoice||typeof text!=='string'||!text.trim()||text.length>400)throw Error('invalid_test_input')
  const script=fileURLToPath(new URL('./windows-voice.ps1',import.meta.url))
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

export async function streamPcm(send, pcm, { silenceMs = 650, signal } = {}) {
  const audio = Buffer.concat([pcm, Buffer.alloc(silenceMs * 32)])
  const start = performance.now()
  for (let i = 0; i < audio.length; i += 640) {
    signal?.throwIfAborted()
    send(audio.subarray(i, i + 640))
    await wait(Math.max(1, start + i / 32 + 20 - performance.now()), null, { signal })
  }
}
