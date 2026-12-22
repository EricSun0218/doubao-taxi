import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {Cabin} from '../cabin.mjs'
import {DriverMemory,Skills,Summaries,memoryItemsFromDocuments,memoryDeletionChange} from '../driver-data.mjs'
import {Notebook} from '../notes.mjs'

function database(t){
  const database=new DatabaseSync(':memory:')
  t.after(()=>database.close())
  return database
}
test('changing a preference requires a fresh revision and preserves the other driver',t=>{
  const memory=new DriverMemory(database(t))
  const [first]=memory.list('a')
  const save=append=>memory.apply('a',[{document:'user',expectedRevision:first.revision,append}])
  assert.ok(save('喜欢茶').changed)
  assert.throws(()=>save('喜欢冷饮'),/stale_revision/)
  assert.equal(memory.list('a')[0].content,'喜欢茶')
  assert.equal(memory.list('b')[0].content,'')
})
test('a failed edit rolls back the full batch across both documents',t=>{
  const memory=new DriverMemory(database(t))
  const before=memory.list('a')
  assert.throws(()=>memory.apply('a',[
    {document:'memory',append:'小音量'},
    {document:'user',append:'清淡，清淡',edits:[{old_text:'清淡',new_text:'素食'}]}
  ]),/ambiguous_edit/)
  assert.deepEqual(memory.list('a'),before)
})
test('editing uses literal replacement text and append is idempotent',t=>{
  const memory=new DriverMemory(database(t))
  const append={document:'memory',append:'清淡'}
  memory.apply('a',[append])
  assert.equal(memory.apply('a',[append]).changed,false)
  memory.apply('a',[{document:'memory',edits:[{old_text:'清淡',new_text:'$&'}]}])
  assert.equal(memory.list('a')[1].content,'$&')
})
test('oversize records never displace the previous value',t=>{
  const memory=new DriverMemory(database(t))
  memory.apply('a',[{document:'user',append:'早班'}])
  assert.throws(()=>memory.apply('a',[{document:'user',append:'长'.repeat(8000)}]),/memory_full/)
  assert.equal(memory.list('a')[0].content,'早班')
})
test('deleting a visible preference preserves comments and headings',t=>{
  const memory=new DriverMemory(database(t))
  memory.apply('a',[{document:'memory',append:'# 饮食\n<!--\n备注\n-->\n- 清淡\n* 绿茶'}])
  const docs=memory.list('a')
  const items=memoryItemsFromDocuments(docs)
  assert.deepEqual(items.map(x=>x.text),['清淡','绿茶'])
  memory.apply('a',[memoryDeletionChange(docs,items[0])])
  assert.equal(memory.list('a')[1].content,'# 饮食\n<!--\n备注\n-->\n* 绿茶')
})
test('custom workflows are private to a driver, replacing or deleting by name',t=>{
  const skills=new Skills(database(t))
  const skill={name:'回家',description:'设置导航',instructions:'去车库'}
  skills.put('a',skill)
  skills.put('b',{...skill,instructions:'去码头'})
  skills.put('a',{...skill,instructions:'去车站'})
  assert.equal(skills.list('a').length,1)
  assert.equal(skills.remove('a','回家').instructions,'去车站')
  assert.equal(skills.find('a','回家'),undefined)
  assert.equal(skills.find('b','回家').instructions,'去码头')
})
for(const [zone,field] of [['driver','acTemp'],['passenger','passengerTemp'],['rear','rearTemp']]){
  test('temperature reminder for '+zone+' fires only on entry into threshold',async t=>{
    const customSkills=new Skills(database(t))
    const cabin=new Cabin({customSkills})
    const events=[]
    cabin.subscribeActivity('a',e=>events.push([e.trigger.field,e.previousTemperature,e.temperature]))
    customSkills.put('a',{name:'冷',description:'低温提醒',trigger:{type:'vehicle_temperature',zone,max:19},reminder:'注意保暖'})
    for(const temperature of [20,19,18,18,21,17])
      await cabin.execute('vehicle_temperature_control',{zone,action:'set',temperature},{cockpitId:'a'})
    assert.deepEqual(events,[[field,20,19],[field,21,17]])
  })
}
for(const trigger of [{min:28,max:25},{max:22,field:'acFan'},{}]){
  test('invalid threshold '+JSON.stringify(trigger)+' leaves no stored skill',t=>{
    const skills=new Skills(database(t))
    skills.put('a',{name:'测试',description:'温度',trigger:{type:'vehicle_temperature',...trigger},reminder:'调整'})
    assert.deepEqual(skills.list('a'),[])
  })
}
function archive(log,ownerId,index){
  log.record({ownerId,sessionId:ownerId+index,gist:'到车站'+index,topics:['停车'],work:[{objective:'找咖啡'}]})
}
test('history retention and full text search remain scoped to one owner',t=>{
  const log=new Summaries(database(t))
  archive(log,'b',0)
  for(let i=0;i<85;i++)archive(log,'a',i)
  assert.equal(log.info('a').count,80)
  assert.equal(log.info('b').count,1)
  assert.equal(log.search({ownerId:'a',query:'咖啡',limit:1})[0].gist,'到车站84')
  assert.equal(log.search({ownerId:'a',query:'怎么停车'}).length,80)
  assert.deepEqual(log.search({ownerId:'a',query:'车站0'}),[])
})
test('history deletion refuses a stale revision',t=>{
  const log=new Summaries(database(t))
  archive(log,'a',0)
  const old=log.info('a')
  archive(log,'a',1)
  assert.equal(log.clear('a',old.revision),false)
  assert.equal(log.info('a').count,2)
  assert.equal(log.clear('a',log.info('a').revision),true)
  assert.equal(log.info('a').count,0)
})
test('ambiguous partial removal does not even remove the earlier exact match',()=>{
  const notes=new Notebook()
  notes.change('add','出发',['水','绿茶','红茶',' 水 '])
  const result=notes.change('remove','出发',['水','茶'])
  assert.equal(result.status,'ambiguous')
  assert.deepEqual(notes.show('出发').map(x=>x.text),['水','绿茶','红茶'])
})
test('an exact name overrides partial candidates and a missing entry is reported',()=>{
  const notes=new Notebook()
  notes.change('add','购物',['茶','茶杯','红茶'])
  assert.deepEqual(notes.change('remove','购物',['茶','饼干']).not_found,['饼干'])
  assert.deepEqual(notes.show('购物').map(x=>x.text),['茶杯','红茶'])
})
test('a full list refuses an oversized batch without dropping existing items',()=>{
  const notes=new Notebook()
  notes.change('add','行李',['雨伞'])
  assert.equal(notes.change('add','行李',Array.from({length:256},(_,i)=>String(i))).status,'list_full')
  assert.deepEqual(notes.show('行李'),[{text:'雨伞'}])
})
test('clearing entries retains the list until it is explicitly dropped',()=>{
  const notes=new Notebook()
  notes.change('add','随身',['水'])
  notes.change('clear','随身')
  assert.deepEqual(notes.lists(),[{list:'随身',count:0}])
  notes.change('drop','随身')
  assert.deepEqual(notes.lists(),[])
})
