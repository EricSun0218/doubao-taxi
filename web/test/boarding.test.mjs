import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {Vector3} from 'three'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import {passengers,trip} from '../../backend/src/fares.mjs'
import {boarding,choreography,passenger} from '../src/boarding.mjs'
import {PoseStream} from '../src/motion.mjs'

async function model(name){
  const bytes=await readFile(new URL('../../美术/模型/'+name+'.glb',import.meta.url))
  // This headless check uses the actual seat and rider geometry without decoding dashboard images.
  const loader=new GLTFLoader().register(()=>({name:'GeometryOnly',loadTexture:async()=>null}))
  return (await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),'')).scene
}

test('A continuous trip boards all three passengers once and restores their seats on reconnect',async t=>{
  assert.deepEqual(Object.keys(trip).sort(),['destination','id','title'])
  assert.deepEqual(passengers.map(p=>p.seat),[0,1,2])
  assert.equal(new Set(passengers.map(p=>p.model)).size,3)
  assert.equal(new Set(passengers.map(p=>p.name)).size,3)
  const cab=await model('Cockpit'),models={},avatars={}
  for(const p of passengers){
    models[p.model]=await model(p.model)
    avatars[p.model]='avatar-'+p.model
  }
  const prior=globalThis.document
  t.after(()=>{if(prior)globalThis.document=prior;else delete globalThis.document})
  globalThis.document={createElement:()=>({
    style:{},setAttribute(){},append(...children){this.children=children},remove(){this.isConnected=false}
  })}
  const game=new EventTarget()
  game.classList={add(){},remove(){}}
  let notice,boarded=0
  game.append=element=>{notice=element;notice.isConnected=true}
  game.addEventListener('boarded',()=>boarded++)
  const pickup=boarding(cab,models,avatars,undefined,game)
  const session={id:'ride',passengers,fare:trip}
  pickup.begin(session)
  const seen=new Map()
  for(let i=0;i<200;i++){
    pickup.advance(.075,true,0)
    if(notice?.isConnected){
      const [avatar,caption]=notice.children
      seen.set(avatar.src,caption.textContent)
    }
  }
  assert.equal(boarded,1)
  assert.equal(pickup.running,false)
  assert.equal(notice.isConnected,false)
  assert.deepEqual([...seen.keys()],passengers.map(p=>avatars[p.model]))
  for(const p of passengers)assert.ok(seen.get(avatars[p.model]).includes(p.name))
  const seats=()=>passengers.map(p=>cab.getObjectByName('Passenger_'+p.model)?.parent.name)
  const expected=['Seat_Passenger','Seat_RearLeft','Seat_RearRight']
  assert.deepEqual(seats(),expected)
  pickup.reset()
  assert.deepEqual(seats(),[undefined,undefined,undefined])
  pickup.begin({...session,resumed:true})
  assert.deepEqual(seats(),expected)
  assert.equal(pickup.running,false)
  assert.equal(boarded,1)
})
for(const person of passengers){
  test(person.model+' clears the glass, pulls the door and settles into the seat',async()=>{
    const actor=passenger(await model(person.model),person.model)
    const part=name=>actor.root.getObjectByName(name)
    const head=part('Head'),vertices=head.geometry.getAttribute('position')
    const q=new Vector3()
    for(let frame=0;frame<=380;frame++){
      const t=frame/40,m=choreography(t)
      actor.pose(m)
      actor.root.updateMatrixWorld()
      assert.ok(head.matrixWorld.elements.every(Number.isFinite))
      assert.ok(m.angle>=0&&m.angle<Math.PI/2)
      if(t<3||t>6)continue
      const c=Math.cos(m.angle),s=Math.sin(m.angle)
      const gap=point=>(point.x-.95)*c-(point.z+.97)*s
      const palm=part('Hand_R').getWorldPosition(q)
      if(t>=3.06&&t<=3.8)assert.ok(Math.abs(gap(palm)-.09)<.07,'exterior grip '+t)
      if(t>=4.5&&t<=5.6)assert.ok(Math.abs(gap(palm)+.16)<.04,'interior grip '+t)
      for(let i=0;i<vertices.count;i++){
        q.fromBufferAttribute(vertices,i).applyMatrix4(head.matrixWorld)
        if(q.y<1.1||Math.abs(gap(q)+.023)>.014)continue
        const along=(q.x-.95)*s+(q.z+.97)*c
        assert.ok(along>1.27||along<0,'right window contact '+t)
      }
    }
    assert.equal(choreography(9.5).angle,0)
    assert.equal(choreography(9.5).pan,0)
    assert.ok(actor.root.position.distanceTo(new Vector3(.426,.68,-.016))<.001)
    for(const side of ['L','R']){
      const knee=part('Shin_'+side).getWorldPosition(q)
      assert.ok(knee.z<-.2&&knee.y>.56)
      assert.ok(part('Foot_'+side).getWorldPosition(q).y<.56)
    }
  })
}

test('A delayed first frame releases promptly, an early stream preserves the departure path',()=>{
  const p=new PoseStream()
  const start={x:1.85,z:0,elapsed:0,speed:0,odometer:0,remaining:200,yaw:0}
  const frame=i=>({...start,elapsed:i*.07,odometer:i*.1,z:-i*.1,speed:1.4})
  p.add(start,0)
  p.sample(8100,true)
  p.sample(9200)
  p.add(frame(1),9300)
  assert.ok(p.sample(9400).odometer>0)
  for(let i=0;i<=110;i++){
    p.add({...start,elapsed:i*.07},i*70)
    p.sample(i*70,true)
  }
  assert.equal(p.frames.length,1)
  p.add({...frame(1),elapsed:7.77},7770)
  assert.ok(p.sample(7870).odometer>0)
  p.reset()
  p.add(start,0)
  for(let i=1;i<=130;i++){
    p.add(frame(i),i*70)
    assert.equal(p.sample(i*70,true).odometer,0)
  }
  let last=0
  for(let i=131;i<=330;i++){
    p.add(frame(i),i*70)
    const s=p.sample(i*70)
    assert.ok(s.odometer>last&&s.odometer-last<.18)
    last=s.odometer
  }
  assert.ok(last>32.8)
  p.reset()
  assert.equal(p.sample(),null)
})
