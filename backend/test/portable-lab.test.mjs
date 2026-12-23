import test from 'node:test'
import assert from 'node:assert/strict'
import {zonePairs} from '../lab/pairs.mjs'
import {paired} from '../src/quality.mjs'
import {labBody} from '../../web/src/study.mjs'
import {drivers} from '../scripts/experiment.mjs'
import {evidenceRoot} from '../scripts/voice-corpus.mjs'
import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {EventEmitter} from 'node:events'

test('A fresh checkout uses a local controlled intervention and cannot select file paths',async t=>{
  const previous=process.env.TAXI_STUDY_ID
  t.after(()=>{if(previous===undefined)delete process.env.TAXI_STUDY_ID;else process.env.TAXI_STUDY_ID=previous})
  process.env.TAXI_STUDY_ID='../driver'
  const invalid=await import('../lab/desk.mjs?invalid')
  assert.throws(invalid.view,/invalid_experiment_name/)
  const id=Array.from({length:100},(_,i)=>'pe-'+String(i).padStart(2,'0')).find(x=>!existsSync(join(evidenceRoot,x)))
  assert.ok(id)
  process.env.TAXI_STUDY_ID=id
  const {StudyDesk}=await import('../lab/desk.mjs?new-checkout')
  const worker=new EventEmitter()
  const desk=new StudyDesk({worker:data=>{assert.equal(data.mode,'zone');return worker}})
  const html=()=>labBody('desk',{study:desk.report()},{})
  assert.equal(desk.data.total,drivers().length)
  assert.match(html(),/开始实验/)
  assert.ok(desk.run())
  worker.emit('message',{count:8})
  assert.match(html(),/已计算 8 \/ 64/)
  const result=await zonePairs(()=>{},async()=>({outcome:paired([false,true],[true,true]),rows:[
    {zone:'rear',distraction:'music',delta:-1,a:{modelCalls:0,pass:false},b:{modelCalls:0,pass:true}},
    {zone:'driver',distraction:'none',delta:1,a:{modelCalls:0,pass:true},b:{modelCalls:0,pass:true}}]}))
  assert.equal(result.changes.length,1)
  worker.emit('message',{result:{...result,n:2,ok:true}})
  assert.match(html(),/显式指定上次成功温区/)
  assert.doesNotMatch(html(),/历史语音|真实语音/)
  assert.ok(!existsSync(join(evidenceRoot,id)))
  await desk.close()
})

test('A regression labelled local must not issue any model requests',async()=>{
  await assert.rejects(()=>zonePairs(()=>{},async()=>({rows:[{a:{modelCalls:0},b:{modelCalls:1}}]})),/unexpected_model_call/)
})
