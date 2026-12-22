import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {CodexChannel} from '../src/codex-channel.mjs'

// Both endpoints are inert. A local stub must not use the process account,
// create a browser, request microphone access or send any packets.
function link(pause){
  const entered=Promise.withResolvers()
  const wait=key=>{
    if(key!==pause)return
    entered.resolve()
    return new Promise(()=>{})
  }
  let rpcStops=0,peerStops=0
  const peer=Object.assign(new EventEmitter(),{
    offer:async()=>{await wait('offer');return 'synthetic-local'},
    close:async()=>{peerStops++}
  })
  const rpc=Object.assign(new EventEmitter(),{
    connect:async()=>wait('connect'),
    start:async()=>wait('thread'),
    realtime:async()=>{
      if(pause==='media'){entered.resolve();return}
      await wait('start')
      peer.emit('channel','open')
    },
    close:async()=>{rpcStops++}
  })
  const ch=new CodexChannel({interactive:true,peer,rpc})
  ch.env=Object.freeze({})
  return {ch,entered:entered.promise,stops:()=>[peerStops,rpcStops],open:()=>ch.open({tools:[],instructions:'synthetic'})}
}
for(const step of ['offer','connect','thread','start','media']){
  test('Closing pending '+step+' settles the handshake once and frees the next trip',{timeout:1500},async()=>{
    const old=link(step)
    const opening=assert.rejects(old.open(),/codex_disconnected/)
    await old.entered
    await Promise.all([old.ch.close(),old.ch.close(),opening])
    assert.deepEqual(old.stops(),[1,1])
    assert.equal(old.ch.connected,false)
    const next=link()
    try{
      await next.open()
      assert.ok(next.ch.connected)
      await assert.rejects(link().open(),/codex_busy/)
    }finally{await next.ch.close()}
    assert.deepEqual(next.stops(),[1,1])
  })
}

test('Quota errors remain visible after a pending handshake closes',{timeout:1500},async()=>{
  const x=link('media')
  const opening=assert.rejects(x.open(),/codex_limit/)
  await x.entered
  x.ch.rpc.emit('notice','thread/realtime/error',{message:'quota limit'})
  await opening
  assert.deepEqual(x.stops(),[1,1])
})
