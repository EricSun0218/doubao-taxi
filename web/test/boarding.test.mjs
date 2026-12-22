import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {Vector3} from 'three'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import {passengers,trip} from '../../backend/src/fares.mjs'
import {choreography,passenger,passengerTicket} from '../src/boarding.mjs'
import {PoseStream} from '../src/motion.mjs'

for(const [seat,person] of passengers.entries()){
  test(person.name+' can request changes without moving the front passenger',()=>{
    const people=passengers
    const fare={...trip,...people[0]}
    assert.equal(people[seat].seat,seat)
    const names=new Set()
    for(const [index,requester] of people.entries()){
      const data={active:true,view:{departed:false},passengers,fare:{...fare,index,requester}}
      assert.equal(passengerTicket(data).active,false)
      data.view.departed=true
      const shown=passengerTicket(data)
      assert.equal(shown.fare.id,fare.id)
      assert.equal(data.fare.name,fare.name)
      assert.equal(shown.fare.name,requester.name)
      names.add(shown.fare.name)
      assert.equal(shown.fare.model,people.find(p=>p.name===shown.fare.name).model)
    }
    assert.deepEqual(names,new Set(passengers.map(f=>f.name)))
  })

  test(person.model+' clears the glass, pulls the door and settles into the seat',async()=>{
    const bytes=await readFile(new URL('../../美术/模型/'+person.model+'.glb',import.meta.url))
    const {scene}=await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),'')
    const actor=passenger(scene,person.model)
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
