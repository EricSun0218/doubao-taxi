import test from 'node:test'
import assert from 'node:assert/strict'
import {drawer} from '../src/panel.mjs'
import {jobs} from '../src/hud.mjs'

function cockpit(t){
  const prior=globalThis.document
  const elements=new Map()
  const getElementById=id=>{
    if(!elements.has(id))elements.set(id,{focus(){},classList:{toggle(){}}})
    return elements.get(id)
  }
  globalThis.document={getElementById}
  t.after(()=>{if(prior)globalThis.document=prior;else delete globalThis.document})
  const sent=[]
  const d={active:true,fare:{},profile:{},jobs:new Map(),state:{order:{status:'idle',purchased:[]}}}
  const panel=drawer({d,sound:{outputVolume:1,ambience:1},send:data=>sent.push(data)})
  return {d,panel,sent,markup:id=>getElementById(id).innerHTML}
}

test('Settings show driver memories as escaped lines, with revision-bound single and bulk actions',t=>{
  const {d,panel,sent,markup}=cockpit(t)
  const doc={scope:'memory',revision:'revision01',scopeLabel:'长期记忆'}
  d.profile.memories=[{...doc,lineIndex:0,content:'青叶'},{...doc,lineIndex:2,content:'<蓝鲸>'}]
  panel.show('settings')
  assert.match(markup('panel'),/清除全部/)
  assert.match(markup('panel'),/data-line="0"/)
  assert.match(markup('panel'),/&lt;蓝鲸&gt;/)
  assert.doesNotMatch(markup('panel'),/<蓝鲸>/)
  const click=dataset=>{
    const button={dataset}
    panel.action('forgetMemory',button)
    assert.equal(button.textContent,'确认删除')
    panel.action('forgetMemory',button)
    return sent.at(-1)
  }
  const ref={scope:doc.scope,revision:doc.revision}
  assert.deepEqual(click({...ref,line:'0'}),{type:'tap',kind:'forgetMemoryItem',...ref,lineIndex:0})
  assert.deepEqual(click({...ref}),{type:'tap',kind:'forgetMemory',...ref})
})

test('Foreground search uses the existing result area alongside running tasks and preserves order confirmation',t=>{
  const {d,panel,markup}=cockpit(t)
  d.jobs.set('j1',{id:'j1',status:'running',kind:'咖啡店',rev:1})
  d.showPlaces=true
  d.placeSearch={message:'正在查找地点'}
  jobs(d)
  assert.match(markup('notices'),/正在查找地点/)
  d.placeSearch={terminal:true,places:[{name:'青湾站',kind:'火车站',distance:312},{name:'<地标>'}]}
  jobs(d)
  assert.match(markup('notices'),/青湾站.*312 m.*&lt;地标&gt;/)
  assert.match(markup('notices'),/后台查询中/)
  panel.show('detailsJob')
  assert.match(markup('panel'),/青湾站.*咖啡店/)
  d.awaitingConsent=true
  d.state.order={status:'awaiting_confirm',preview:{total:23,items:[{name:'茉莉轻乳茶',quantity:1}]}}
  jobs(d)
  assert.match(markup('notices'),/待语音确认/)
  d.awaitingConsent=false
  d.showPlaces=false
  jobs(d)
  assert.match(markup('notices'),/正在查证咖啡店/)
})
