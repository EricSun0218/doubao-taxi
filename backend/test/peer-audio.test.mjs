import test from 'node:test'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {fileURLToPath} from 'node:url'
import {VoicePeer} from '../../web/live/peer.mjs'

test('Native WebRTC loop preserves real-time PCM, 24 kHz mono, separate utterances and silence',async()=>{
  const {stdout}=await promisify(execFile)(process.execPath,[fileURLToPath(new URL('../../web/test/peer.mjs',import.meta.url))],
    {env:{SystemRoot:process.env.SystemRoot},windowsHide:true,timeout:15000})
  assert.match(stdout,/loop OK 100 tone frames/)
})
test('The isolated transport makes a local audio and data offer and releases its child',async t=>{
  const peer=new VoicePeer()
  t.after(()=>peer.close())
  const sdp=await peer.offer()
  assert.match(sdp,/m=audio/)
  assert.match(sdp,/m=application/)
  assert.doesNotMatch(sdp,/m=video/)
  await peer.close()
  assert.equal(peer.worker.connected,false)
})
