import test from 'node:test'
import assert from 'node:assert/strict'
import {savedPreference,spokenPlaces,queuedSkill,heardSkill} from '../scripts/live-jd.mjs'
import {createWorld} from '../src/world.mjs'

function sink(){
  const events=[],frames=[],deferred=new Map()
  const ride={turn:5,world:createWorld(),plans:{},journal:{events},snapshot:()=>({location:{name:'码头'}})}
  const log=(type,fields)=>events.push({seq:events.length+1,type,...fields})
  const play=(text,fields={})=>{
    const id='audio'+frames.length
    const frame={type:'done',id,text,bytes:640,peak:160,turn:ride.turn,...fields}
    frames.push(frame)
    log('playback.audible',{id,announcement:frame.announcement})
    log('playback.finish',{id})
    return frame
  }
  return {ride,frames,voice:{deferred},log,play}
}

test('JD preference requires the real write, both taste facts and the negative qualifier',()=>{
  const save=(preference,ok=true)=>({
    effective:[{name:'food_preference',arguments:{action:'save',preference}}],
    tools:[{name:'food_preference',ok}]
  })
  for(const text of ['烧烤、不辣','我平时特别喜欢吃烧烤，不过不太能吃辣。','平时特别喜欢吃烧烤，不太能吃辣']){
    assert.ok(savedPreference(save(text),text))
    assert.ok(!savedPreference(save(text,false),text))
  }
  for(const text of ['不辣','不吃烧烤、不辣','烧烤、辣','平时特别喜欢吃烧烤，能吃辣','烧烤、不辣、偶尔喜欢辣']){
    assert.ok(!savedPreference(save(text),text))
  }
  assert.ok(!savedPreference(save('烧烤'),'烧烤、不辣'))
})

test('JD scores audible restaurant choices using the live menu and the actual search pool',()=>{
  const lab=sink()
  const pool=lab.ride.world.searchPlaces('烧烤')
  const pair=pool.filter(p=>p.features.includes('不辣'))
  const spicy=pool.find(p=>!pair.includes(p))
  const text=pair.map(p=>p.name).join('和')
  const frame=lab.play(text)
  assert.deepEqual(spokenPlaces(lab,pool),{spoken:true,personalized:true})
  assert.ok(!spokenPlaces(lab,[pair[0]]).spoken)
  assert.ok(!spokenPlaces(lab,[pair[0],{...pair[1],features:spicy.features}]).personalized)
  const early=lab.play(spicy.name,{pending:true})
  assert.ok(!spokenPlaces(lab,pool).spoken)
  early.turn--
  frame.text=pair[0].name+'和'+spicy.name
  assert.ok(!spokenPlaces(lab,pool).personalized)
  frame.text=text+'还有'+spicy.name
  assert.ok(!spokenPlaces(lab,pool).spoken)
  frame.text=pair[0].name+'和'+pair[0].name
  assert.ok(!spokenPlaces(lab,pool).spoken)
  frame.text=text
  frame.peak=0
  assert.ok(!spokenPlaces(lab,pool).spoken)
  frame.peak=160
  lab.ride.journal.events.length=0
  assert.ok(!spokenPlaces(lab,pool).spoken)
})

test('JD delegated recommendations must be heard on their own result, not an earlier response',()=>{
  const lab=sink()
  const pair=lab.ride.world.searchPlaces('烧烤、不辣')
  const task={id:'order'}
  const text=pair.map(p=>p.name).join('、')
  lab.play(text)
  const result=lab.play(text,{announcement:true,taskIds:['another']})
  assert.ok(!spokenPlaces(lab,pair,task).spoken)
  result.taskIds=[task.id]
  assert.ok(spokenPlaces(lab,pair,task).personalized)
  result.pending=true
  assert.ok(!spokenPlaces(lab,pair,task).spoken)
})

function reminder(){
  const lab=sink()
  lab.log('skill.triggered',{eventId:'cold',field:'acTemp',from:20,to:19})
  lab.log('notice.deferred',{eventId:'cold',kind:'skill'})
  lab.voice.deferred.set('cold',{content:'温度低，注意保暖。'})
  return lab
}

test('JD requires one matching silent event before the next independent question',()=>{
  const lab=reminder()
  assert.ok(queuedSkill(lab,0))
  lab.log('notice.deferred',{eventId:'cold',kind:'skill'})
  assert.ok(!queuedSkill(lab,0))
  const other=reminder()
  other.ride.journal.events[1].eventId='different'
  assert.ok(!queuedSkill(other,0))
  const early=reminder()
  early.play('注意保暖。')
  assert.ok(!queuedSkill(early,0))
})

test('JD requires the ordinary answer and the consumed reminder in one audible response exactly once',()=>{
  const lab=reminder()
  const text='咱们到码头了，车里温度有点低，注意保暖。'
  const frame=lab.play(text)
  assert.ok(!heardSkill(lab,0))
  lab.voice.deferred.clear()
  assert.ok(heardSkill(lab,0))
  for(const bad of ['到码头了。','保暖。',text+'记得保暖。']){
    frame.text=bad
    assert.ok(!heardSkill(lab,0))
  }
  frame.text=text
  frame.announcement=true
  assert.ok(!heardSkill(lab,0))
  frame.announcement=false
  lab.play('记得保暖。',{pending:true})
  assert.ok(!heardSkill(lab,0))
  const split=reminder()
  split.voice.deferred.clear()
  split.play('在码头。')
  split.play('注意保暖。')
  assert.ok(!heardSkill(split,0))
})
