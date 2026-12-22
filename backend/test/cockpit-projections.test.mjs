import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {setTimeout as wait} from 'node:timers/promises'
import WebSocket from 'ws'
import {serve} from '../src/server.mjs'
import {invoke} from './support.mjs'

async function session(t){
  const server=await serve({port:0,persistent:false,voiceOptions:{makeLink:()=>assert.fail('no speech expected')}})
  t.after(()=>server.close())
  const socket=new WebSocket(server.url.replace('http','ws')+'/ride',{origin:server.url})
  const frames=[]
  socket.on('message',packet=>frames.push(JSON.parse(packet)))
  await once(socket,'open')
  const send=payload=>socket.send(JSON.stringify(payload))
  async function take(type){
    const until=Date.now()+4000
    while(Date.now()<until){
      const index=frames.findIndex(f=>f.type===type)
      if(index>=0)return frames.splice(index,1)[0]
      await wait(5)
    }
    assert.fail('Expected '+type)
  }
  send({type:'hello'})
  const {resume}=await take('session')
  await take('details')
  const local=server.sessions.get(resume)
  return {send,take,local,ride:local.ride}
}

test('Screen edits use the displayed revision and exact visible line, preserve comments and isolate drivers',async t=>{
  const {take,send,local,ride}=await session(t)
  const {profiles,owner}=ride
  const other=profiles.key('other-test-driver')
  const fixture={document:'memory',append:'## 偏好\n青叶\n蓝鲸\n青叶\n<!-- 模板注释 -->'}
  profiles.memory.apply(owner,[fixture,{document:'user',append:'言简意赅'}])
  profiles.memory.apply(other,[fixture])
  const otherBefore=profiles.memory.list(other)
  await local.details()
  const {memories}=await take('details')
  assert.doesNotMatch(JSON.stringify(memories),/模板注释|## 偏好|oldText/)
  const candidates=memories.filter(m=>m.scope==='memory')
  assert.deepEqual(candidates.map(m=>m.content),['青叶','蓝鲸','青叶'])
  const remove=async (kind,item)=>{
    const {scope,revision,lineIndex}=item
    send({type:'tap',kind,scope,revision,lineIndex,old_text:'蓝鲸',new_text:'错误覆盖'})
    const {ok}=await take('tap.result')
    const {memories}=await take('details')
    return {ok,memories}
  }
  const single=await remove('forgetMemoryItem',candidates[2])
  assert.ok(single.ok)
  assert.deepEqual(single.memories.filter(m=>m.scope==='memory').map(m=>m.content),['青叶','蓝鲸'])
  assert.match(profiles.memory.list(owner).find(d=>d.scope==='memory').content,/模板注释/)
  const stale=await remove('forgetMemoryItem',candidates[0])
  assert.equal(stale.ok,false)
  assert.deepEqual(stale.memories,single.memories)
  const fresh=single.memories.find(m=>m.scope==='memory')
  assert.equal((await remove('forgetMemoryItem',{...fresh,lineIndex:undefined})).ok,false)
  const clear=await remove('forgetMemory',fresh)
  assert.ok(clear.ok)
  assert.deepEqual(clear.memories.map(m=>m.content),['言简意赅'])
  assert.deepEqual(profiles.memory.list(other),otherBefore)
  assert.doesNotMatch(JSON.stringify(ride.journal.events),/青叶|蓝鲸|模板注释|言简意赅|错误覆盖/)
})

test('Foreground search projects one start and one terminal event with candidates, empty or unavailable',async t=>{
  const {take,ride}=await session(t)
  const lookup=async query=>{
    const result=await invoke(ride,'navigation_search_place',{query},'查一下'+query)
    const start=(await take('activity')).activity
    const end=(await take('activity')).activity
    assert.equal(start.status,'place_searching')
    assert.equal(start.terminal,false)
    assert.equal(end.terminal,true)
    assert.deepEqual(end.places,result.places||[])
    assert.deepEqual(end,ride.placeSearch)
    return end
  }
  const station=await lookup('青湾站')
  assert.equal(station.status,'place_results_ready')
  assert.equal(station.places[0].name,'青湾站')
  assert.ok((await invoke(ride,'navigation_start',{destination:'第一个'},'去第一个')).ok)
  assert.equal(ride.placeSearch,null)
  while((await take('activity')).activity.status!=='navigation_started'){}
  const empty=await lookup('游戏内不存在的测试店')
  assert.equal(empty.status,'place_results_ready')
  assert.equal(empty.places.length,0)
  ride.world.services.searchPlaces=()=>{throw Error('offline fixture')}
  const unavailable=await lookup('另一个测试店')
  assert.equal(unavailable.status,'place_search_failed')
  assert.doesNotMatch(JSON.stringify(ride.journal.events),/测试店|offline fixture/)
})
