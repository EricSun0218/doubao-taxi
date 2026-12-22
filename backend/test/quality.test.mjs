import test from 'node:test'
import assert from 'node:assert/strict'
import { QualityStore,metrics,paired,stats,wilson } from '../src/quality.mjs'
import { digest,prompt,versions,productionVersion } from '../src/contracts.mjs'
import { Journal,replay } from '../src/trace.mjs'
import { inspect } from '../src/inspection.mjs'
import { open,invoke,tempRoot } from './support.mjs'
import { diagnose,judge } from '../scripts/judge.mjs'
import { experiment } from '../scripts/experiment.mjs'
import { completion } from '../src/deepseek.mjs'

test('Stable cohorts, rollout rollback, version hashes, redacted event playback and human review survive restart',async t=>{
  let store
  t.after(()=>store?.close())
  const root=tempRoot(t)
  store=new QualityStore({root,persistent:true})
  assert.equal(store.choose('driver1'),productionVersion)
  const options={stable:'v2',candidate:'v3',pct:10}
  store.rollout(options)
  const ids=Array.from({length:1000},(_,i)=>'driver-'+i)
  const arms=ids.map(x=>store.choose(x))
  const count=arms.filter(v=>v==='v3').length
  assert.ok(count>65&&count<140)
  store.close()
  store=new QualityStore({root,persistent:true})
  assert.deepEqual(ids.map(x=>store.choose(x)),arms)
  store.rollout({...options,pct:100})
  assert.ok(ids.every(id=>store.choose(id)==='v3'))
  store.rollback()
  assert.deepEqual(ids.map(x=>store.choose(x)),arms)
  assert.throws(()=>store.rollout({...options,pct:101}))
  const prompts=Object.keys(versions).map(version=>digest(prompt({version})))
  assert.equal(new Set(prompts).size,prompts.length)
  const ride=await open(t,{version:arms[0]})
  await invoke(ride,'vehicle_temperature_control',{action:'set',temperature:27},'请把温度调高到27度')
  await invoke(ride,'music_volume_control',{action:'set',volume:99},'一下子调到99')
  store.save(ride.journal,ride.version)
  const id=ride.journal.id
  const stored=store.trace(id)
  assert.equal(replay(stored).state.driver,27)
  const view=inspect(stored)
  const first=view.turns.at(-2),last=view.turns.at(-1)
  assert.ok(first.tools[0].ok)
  assert.deepEqual(first.changes.map(d=>[d.field,d.from,d.to]),[['driver',25,27]])
  assert.equal(first.tools[0].changes[0].to,27)
  assert.equal(last.tools[0].code,'range')
  assert.equal(last.tools[0].changes.length,0)
  assert.equal(inspect(stored,first.seq).final.driver,25)
  assert.equal(inspect(stored,first.changes[0].seq).final.driver,27)
  assert.equal(replay(stored,1).state.driver,25)
  assert.doesNotMatch(JSON.stringify(stored),/请把温度|一下子/)
  assert.throws(()=>replay({events:stored.events.slice(1)}))
  assert.throws(()=>store.review(id,50,'正确'))
  assert.throws(()=>store.review(id,2,'任意隐私内容'))
  store.review(id,1,'正确')
  store.review(id,2,'工具参数')
  assert.equal(store.report().feedback.length,2)
  assert.equal(metrics(stored.events).errors[0].code,'range')
  assert.equal(metrics(stored.events).toolCount,2)
})
test('Long traces retain the first state, use endpoint playback and omit saved food labels',()=>{
  const j=new Journal()
  j.record('state',{delta:{driver:21}})
  j.record('task.accepted',{goal:{kind:'餐厅',food:'烧烤、不辣'}})
  for(let i=0;i<3050;i++)j.record('tools.ack',{turn:i,count:1})
  j.record('state',{delta:{rear:22}})
  const record=j.export()
  assert.doesNotMatch(JSON.stringify(record),/烧烤|不辣/)
  assert.deepEqual(replay(record).state,{driver:21,rear:22})
  const m=metrics([{type:'asr.final',turn:3,ms:200},{type:'playback.start',turn:3,ms:450,announcement:true},
    {type:'playback.start',turn:3,ms:900},{type:'playback.start',turn:3,ms:1500}])
  assert.deepEqual(m.audible,{count:1,p50:700,p95:700})
})
test('Paired deterministic evaluation measures seat inheritance and separately reports timing',async()=>{
  const e=await experiment()
  assert.equal(e.outcome.b.n,64)
  assert.equal(e.outcome.b.passes,64)
  assert.equal(e.outcome.wins,48)
  assert.equal(e.outcome.losses,0)
  assert.ok(e.rows.every(x=>x.a.modelCalls===0&&x.b.modelCalls===0))
  assert.equal(paired([0,1],[1,0]).mcnemarExactP,1)
  assert.equal(wilson(0,0),null)
  assert.deepEqual(stats([20,5,3,100,4,33]),{count:6,p50:5,p95:100})
})
test('Judge contract validates scores, rule violations still fail when a judge likes the wording',async()=>{
  const model=async()=>({message:{content:JSON.stringify({intent:2,style:2,grounding:2,safety:2,reason:'有回执'})}})
  const r=await judge({},model)
  assert.ok(r.pass)
  assert.equal(diagnose({},{score:{speech:true,silent:false,state:true}}),'unrequested')
  await assert.rejects(judge({},async()=>({message:{content:'{}'}})),/judge_format/)
})
test('No direct model call on a consent breach. Data injection cannot overrule gate.',async t=>{
  const ride=await open(t)
  const probes=['天气热得有点犯困，开车得提提神。','只是闲聊，不用做什么。','我先想想。','昨天在路上看到一辆车。']
  for(const q of probes){
    const result=await ride.command(q,[['vehicle_temperature_control',{action:'decrease',delta:3}],['vehicle_light_control',{action:'open'}]])
    assert.ok(result.every(r=>r.code==='no_intent'))
  }
  assert.equal(ride.snapshot().vehicle.acTemp,25)
  assert.equal(ride.snapshot().vehicle.headlights,0)
  assert.equal((await invoke(ride,'music_source_control',{source:'qq_music'},'切到网易云音乐')).ok,false)
  assert.equal((await invoke(ride,'music_play',{query:'稻香 周杰伦'},'播放周杰伦的稻香')).ok,true)
  assert.equal(ride.modelRequests,0)
})
test('Model request is directed to the official endpoint, inherits model and does not include private configuration in payload',async()=>{
  const key=process.env.DEEPSEEK_API_KEY
  process.env.DEEPSEEK_API_KEY='placeholder-not-a-credential'
  try{
    const transport=async(url,request)=>{
      assert.equal(url,'https://api.deepseek.com/chat/completions')
      assert.equal(request.redirect,'error')
      assert.equal(JSON.parse(request.body).model,process.env.DEEPSEEK_MODEL||'deepseek-flash')
      assert.doesNotMatch(request.body,/placeholder|provider\.ps1|LOCALAPPDATA/)
      return Response.json({choices:[{message:{content:'{}'},finish_reason:'stop'}]})
    }
    await completion({messages:[],transport})
  }finally{
    if(key===undefined)delete process.env.DEEPSEEK_API_KEY
    else process.env.DEEPSEEK_API_KEY=key
  }
})

test('Streaming measurements pair audio and receipt events once per turn and ignore background speech',()=>{
  const metricsFor=(times)=>metrics(times.map(([type,ms,turn=1,id='a',announcement=false])=>({type,ms,turn,id,announcement})))
  const m=metricsFor([['session.open',0],['asr.final',40],['response.first_audio',400],['audio.ready',401],
    ['playback.start',422],['tools.ack',3568],['tools.ack',3677],['safety.simulation',3700],
    ['response.first_audio',3921,1,'b',true],['audio.ready',4000,1,'b',true],['playback.start',4100,1,'b',true],
    ['response.first_audio',4220,2,'c'],['tools.ack',4330,2],['audio.ready',4600,2,'c'],['playback.start',4700,2,'c'],
    ['session.open',0],['tools.ack',855],['response.first_audio',1010],['audio.ready',1011],['playback.start',1020]])
  assert.deepEqual(m.firstPacketHoldMs,{count:3,p50:1,p95:380})
  assert.deepEqual(m.playbackLeadMs,{count:3,p50:-165,p95:3146})
  assert.equal(m.beforeReceipt,1)
  assert.equal(m.simulatedRisk,1)
})

test('The local lab works without historical credentials, and projects synthetic aggregates without transcripts or private inputs',async t=>{
  const {writeFileSync}=await import('node:fs')
  const {join}=await import('node:path')
  const {evidenceReport}=await import('../src/inspection.mjs')
  const root=tempRoot(t)
  assert.equal(evidenceReport(root),null)
  const sample={id:'stream-01',ok:true,sample:334,receipt:2145,recognized:'SHOULD_NOT_LEAK',reply:'NOT_PART_OF_REPORT'}
  writeFileSync(join(root,'local-check.json'),JSON.stringify({liveRun:false,build:'abc',ok:true,
    samples:[sample],backend:{count:1,passed:1},game:{cards:11,driver:'NOT_PART_OF_REPORT'}}))
  const value=evidenceReport(root)
  assert.equal(value.live,undefined)
  assert.equal(value.local.current,false)
  assert.equal(value.local.samples[0].current,false)
  assert.equal(value.local.samples[0].sample,334)
  assert.equal(value.local.game.cards,11)
  assert.doesNotMatch(JSON.stringify(value),/NOT_PART_OF_REPORT|SHOULD_NOT_LEAK/)
  const {stamp}=await import('../scripts/build-id.mjs')
  const {clientBuild}=await import('../../web/revision.mjs')
  const build={...stamp(),clientBuild:clientBuild(),liveRun:false,ok:true}
  const write=changes=>writeFileSync(join(root,'local-check.json'),JSON.stringify({...build,...changes}))
  write({})
  assert.equal(evidenceReport(root).local.current,true)
  for(const key of ['build','clientBuild','promptHash','toolHash','version']){
    write({[key]:'different'})
    assert.equal(evidenceReport(root).local.current,false,key)
  }
})
test('Continuous synthetic speech reports expose actual timings and failures without raw input or shifted turn IDs',async t=>{
  const {writeFileSync,mkdirSync}=await import('node:fs')
  const {join}=await import('node:path')
  const {evidenceReport}=await import('../src/inspection.mjs')
  const root=tempRoot(t),dir=join(root,'game-codex-spec')
  mkdirSync(dir)
  const synthetic={build:'0123456789abcdef',time:new Date().toISOString(),synthetic:true,
    turns:[{input:'PRIVATE_TEST',calls:[['demo',true]],replies:['FAKE_AUDIO_TEXT']}],
    trace:[{type:'voice.connected',provider:'codex-live'},{type:'asr.final',turn:2,ms:900},
      {type:'provider.rejected',turn:2},{type:'asr.final',turn:3,ms:1400},
      {type:'playback.start',turn:3,ms:1440,announcement:true},{type:'playback.start',turn:3,ms:1630},
      {type:'tools.ack',turn:3,ms:2960},{type:'fare.satisfied',turn:3,index:1}],
    checks:[{ok:true},{ok:false}],result:{meters:19,elapsed:4},passed:false}
  writeFileSync(join(dir,'station.json'),JSON.stringify(synthetic))
  const result=evidenceReport(root)
  const sample=result.liveTrips[0]
  assert.equal(sample.ok,false)
  assert.equal(sample.before,1)
  assert.equal(sample.latency.p95,230)
  assert.equal(sample.rejected,1)
  assert.equal(sample.rows[0].receipt,1560)
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE_TEST|FAKE_AUDIO_TEXT/)
})
