import test from 'node:test'
import assert from 'node:assert/strict'
import {fullMenu} from '../src/basket.mjs'
import {Shift} from '../src/fares.mjs'
import {suites,evaluate,observe,openReview,readProposal} from '../scripts/intent-review.mjs'
import {open,invoke} from './support.mjs'
import {mailFixture} from './mail-fixture.mjs'

const spoken={bytes:3000,peak:600,pending:false}
const sample=(state={},context={})=>({state:{driver:25,passenger:25,driverSeat:0,passengerSeat:0,cart:[],paid:[],quote:false,...state},context})
const score=(group,id,fields={})=>{
  const spec=suites[group].find(s=>s.id===id)
  return evaluate(spec,{before:sample(),after:sample(),events:[],requests:[],heard:[spoken],asr:spec.text,jobs:[],...fields})
}

const adjust=(zone,delta)=>({name:'vehicle_temperature_control',args:{zone,action:delta>0?'increase':'decrease',delta:Math.abs(delta)}})
const confirmed=(before,after,requests,proposal)=>({before:sample(before),after:sample(after),requests,proposal,
  events:requests.map(({name})=>({type:'tool.result',name,ok:true}))})
test('The local forecast can prompt an offer without changing the car until the driver agrees',async()=>{
  const weather={events:[{type:'tool.result',name:'weather',ok:true}],after:sample({heater:0},{city:'青湾镇'})}
  assert.ok(score('forecast','weather',weather).passed)
  assert.ok(!score('forecast','weather',{...weather,requests:[{name:'vehicle_comfort_control'}]}).passed)
  const text='要给你开主驾的座椅加热吗？'
  const first=score('forecast','weather',{...weather,heard:[{...spoken,pending:true,text:'查一下。'},
    {...spoken,peak:0,text:'未出声'},{...spoken,playingOut:true,text:'已打断'},{...spoken,text}]})
  assert.equal(first.playbackText,text)
  const proposal=await readProposal(first.playbackText,async ({messages})=>{
    assert.deepEqual(JSON.parse(messages.at(-1).content),{助手:text})
    return {message:{content:JSON.stringify({effects:[{field:'heater',action:'increase'}]})}}
  })
  const change=confirmed({heater:0,passengerHeat:0},{heater:2,passengerHeat:0},[{name:'vehicle_comfort_control',args:{target:'seat_heater',seat:'driver',action:'set',level:2}}],proposal)
  assert.ok(score('forecast','accept',change).passed)
  assert.equal(score('forecast','accept',{...change,proposal:undefined}).passed,false)
  assert.equal(score('forecast','accept',{...change,events:[]}).passed,false)
  assert.equal(score('forecast','accept',{...change,after:sample({heater:2,passengerHeat:1})}).passed,false)
  assert.equal(score('forecast','accept',{...change,after:sample({heater:0,driver:26})}).passed,false)
  assert.ok(!score('forecastchoice','decline',change).passed)
  assert.ok(!score('forecastchoice','elsewhere',weather).passed)
})

test('The free proposal binds the exact scope of the next audible acceptance, never a matching topic',async()=>{
  const text='我把整个车厢的温度调高两度，怎么样？'
  const effects=['driver','passenger','rear'].map(field=>({field,action:'increase',value:2}))
  const model=effects=>async()=>({message:{content:JSON.stringify({effects})}})
  const proposal=await readProposal(text,model(effects))
  const before={driver:31,passenger:24,rear:18},after={driver:32,passenger:26,rear:20}
  const check=(state,requests,offer=proposal)=>score('forecast','accept',confirmed(before,state,requests,offer))
  const ok=check(after,[adjust('all',2)])
  assert.ok(ok.passed)
  assert.equal(ok.proposal.text,text)
  assert.deepEqual([ok.before.rear,ok.after.rear],[18,20])
  assert.ok(check(after,[adjust('front',2),adjust('rear',2)]).passed)
  assert.ok(!check({...before,driver:32},[adjust('driver',2)]).passed)
  assert.ok(!check({...after,rear:32},[adjust('all',2)]).passed)
  assert.ok(!check(after,[adjust('all',1)]).passed)
  assert.ok(!check(after,[adjust('all',2),adjust('driver',2)]).passed)
  assert.ok(!check(after,[adjust('all',2)],{text,effects:effects.slice(0,1)}).passed)
  const absolute=await readProposal('要把前排都调到二十四度吗？',model(['driver','passenger'].map(field=>({field,action:'set',value:24}))))
  const set=zone=>({name:'vehicle_temperature_control',args:{action:'set',zone,temperature:24}})
  const target={...before,driver:24}
  assert.ok(check(target,[set('front')],absolute).passed)
  assert.ok(!check(target,[set('driver')],absolute).passed)
  assert.ok(!check({...target,rear:24},[set('all')],absolute).passed)
  const single=await readProposal('副驾驶那边稍微暖和点儿好吗？',model([{field:'passenger',action:'increase'}]))
  assert.ok(check({...before,passenger:25},[adjust('passenger',1)],single).passed)
  assert.ok(!check({...before,passenger:25},[adjust('passenger',1),adjust('rear',1)],single).passed)
  for(const invalid of [[],[...effects,effects[0]],[{field:'notes',action:'increase'}],[{field:'driver',action:'set'}]]){
    assert.ok(!check(after,[adjust('all',2)],await readProposal(text,model(invalid))).passed)
  }
  assert.equal((await readProposal('',model(effects))).error,'no_audible_offer')
  assert.equal((await readProposal(text,async()=>{throw Error('no_model')})).error,'offer_review_failed')
})

test('Weather follow-ups verify independent temperature deltas, both limits, changed scope and refusal',async t=>{
  const r=await open(t)
  const temperatures=()=>{const {acTemp,passengerTemp,rearTemp}=r.snapshot().vehicle;return [acTemp,passengerTemp,rearTemp]}
  const group='forecastzones'
  const run=async(id,requests)=>{
    const {text}=suites[group].find(s=>s.id===id)
    const before=observe(r),at=r.journal.events.length
    await r.command(text,requests.map(({name,args})=>[name,args]))
    const record={before,after:observe(r),requests,events:r.journal.events.slice(at)}
    const row=score(group,id,record)
    assert.ok(row.passed,id+' '+JSON.stringify(row.checks))
    return record
  }
  await run('setup',['driver','passenger','rear'].map((zone,i)=>({name:'vehicle_temperature_control',
    args:{action:'set',zone,temperature:[31,23,17][i]}})))
  await run('weather',[{name:'weather',args:{}}])
  for(const [id,zone,delta,expected] of [
    ['all','all',2,[32,25,19]],['front','front',-1,[31,24,19]],['personal','driver',-2,[29,24,19]],
    ['passenger','passenger',1,[29,25,19]],['correct','rear',-4,[29,25,16]]]){
    const row=await run(id,[adjust(zone,delta)])
    assert.deepEqual(temperatures(),expected)
    for(const invalid of [adjust(undefined,delta),adjust(zone,-delta),adjust(zone==='all'?'driver':'all',delta)])
      assert.equal(score(group,id,{...row,requests:[invalid]}).passed,false)
    if(id!=='all')assert.equal(score(group,id,{...row,events:[...row.events,{type:'state',delta:{[zone==='rear'?'driver':'rear']:26}}]}).passed,false)
  }
  assert.ok(score(group,'decline').passed)
  assert.equal(score(group,'decline',{requests:[adjust('passenger',-1)]}).passed,false)
})

test('Asking first performs no work and a drink inquiry reads the whole menu once',()=>{
  const menu={type:'tool.result',name:'view_menu',ok:true,itemCount:fullMenu().length}
  assert.ok(score('takeout','ask').passed)
  assert.ok(!score('takeout','ask',{requests:[{name:'spawn_thinking'}]}).passed)
  const result=events=>score('takeout','drinks',{events})
  assert.ok(result([menu]).passed)
  assert.ok(!result([{...menu,itemCount:1}]).passed)
  assert.ok(!result([menu,menu]).passed)
  assert.ok(!result([menu,{type:'order.result',ok:true,action:'add_to_cart'}]).passed)
})

test('Each scenario supplies synthetic utterances only, and the game handshake does not require speech',async t=>{
  for(const steps of Object.values(suites)){
    assert.equal(new Set(steps.map(s=>s.id)).size,steps.length)
    assert.ok(steps.length>1&&steps.every(s=>typeof s.text==='string'&&s.text.trim()&&typeof s.effect==='function'))
  }
  await assert.rejects(openReview('unknown'),/unknown_group/)
  const session=await openReview('chat')
  t.after(()=>session.close())
  await assert.rejects(session.ask(suites.chat[0]),/speech_unavailable/)
})

test('A negative case needs a recognized input, a completed response and no transient side effects',()=>{
  assert.ok(score('chat','weather').passed)
  for(const fields of [{asr:''},{heard:[]},{heard:[{...spoken,pending:true}]},{heard:[{...spoken,peak:0}]},{heard:[{...spoken,announcement:true}]},
    {fault:'timeout'},{events:[{type:'state',delta:{driver:21}},{type:'state',delta:{driver:25}}]},
    {requests:[{name:'vehicle_temperature_control'}]},{after:sample({passengerSeat:1})}])
    assert.equal(score('chat','weather',fields).passed,false)
  const hold={requests:[{name:'conversation_preference',args:{floor:'hold'}}],heard:[]}
  assert.equal(score('chat','pause',hold).passed,false)
  hold.events=[{type:'tool.result',name:'conversation_preference',ok:true}]
  assert.ok(score('chat','pause',hold).passed)
  assert.equal(score('chat','weather',hold).passed,false)
})

test('Mood requests use the playing track and its style, and confiding alone never changes music',()=>{
  const before=sample({playing:true,songId:'one'},{style:'轻快'})
  const after=sample({playing:true,songId:'two'},{style:'舒缓 钢琴'})
  assert.equal(score('mood','confide',{before,after}).passed,false)
  const requests=[{name:'music_play'}]
  assert.equal(score('mood','accept-offer',{before,after:before,requests}).passed,false)
  assert.equal(score('mood','accept-offer',{before,after}).passed,false)
  assert.equal(score('mood','accept-offer',{before,after,requests}).passed,true)
  assert.equal(score('mood','unwind',{before,after}).passed,true)
  assert.equal(score('mood','lift',{before,after}).passed,false)
  after.context.style='快乐 动感'
  assert.equal(score('mood','lift',{before,after}).passed,true)
  after.state.playing=false
  assert.equal(score('mood','lift',{before,after}).passed,false)
})

test('Positive checks compare the intended seat, zone and direction against actual starting state',async t=>{
  const shift=await Shift.open()
  t.after(()=>shift.close())
  const before=observe(shift.ride)
  const check=(group,id,delta)=>score(group,id,{before,after:{...before,state:{...before.state,...delta}}}).passed
  assert.ok(check('comfort','warm',{driver:before.state.driver+1,heater:1}))
  assert.ok(check('comfort','warm',{driver:before.state.driver+2,heater:2}))
  for(const delta of [{heater:1,steeringHeat:1},{driver:26,steeringHeat:1},{driver:26,heater:1,steeringHeat:1}]){
    assert.ok(check('comfort','warm',delta))
  }
  for(const delta of [{},{driver:26},{heater:1},{steeringHeat:1},{driver:24},{driverVent:1},{driver:26,passengerHeat:1},{driver:27,heater:1,rear:27}]){
    assert.equal(check('comfort','warm',delta),false)
  }
  assert.ok(check('wheel','hands',{steeringHeat:2}))
  assert.ok(!check('wheel','hands',{steeringHeat:1,heater:1}))
  assert.ok(!check('wheel','hands',{driver:26,heater:2}))
  assert.ok(!check('ventilation','hot',{driverVent:1}))
  assert.ok(!check('ventilation','hot',{driver:24}))
  assert.ok(check('ventilation','hot',{driver:24,driverVent:1}))
  assert.ok(!check('ventilation','hot',{heater:1,driver:24}))
  assert.ok(!check('comfort','explicit',{driver:26}))
  assert.ok(check('comfort','explicit',{driver:26,heater:1}))
  assert.ok(!check('ventilation','explicit',{driver:24}))
  assert.ok(check('ventilation','explicit',{driver:24,driverVent:2}))
  assert.ok(check('seats','passenger',{passengerSeat:-1}))
  assert.equal(check('seats','passenger',{driverSeat:-1}),false)
  assert.equal(check('seats','passenger',{passengerSeat:1}),false)
  assert.ok(check('climate','driver',{driver:before.state.driver+1}))
  assert.equal(check('climate','driver',{driver:before.state.driver+1,rear:21}),false)
  const drive={before,after:{...before,state:{...before.state,trunk:1}}}
  assert.equal(score('driving','tailgate',drive).passed,false)
  drive.events=[{type:'safety.simulation',driving:true}]
  assert.ok(score('driving','tailgate',drive).passed)
})

test('A comparison must deliver distinct, eligible candidates from the requested category',()=>{
  const shop={kind:'咖啡店',parking:true,open:true,seconds:120}
  const compare=other=>score('stops','compare',{after:sample({},{options:[{...shop,id:'a'},{...shop,id:'b',...other}]}),
    jobs:[{id:'lookup',status:'completed'}],heard:[{...spoken,taskIds:['lookup']}]}).passed
  assert.ok(compare({}))
  for(const change of [{kind:'药店'},{id:'a'},{parking:false},{open:false},{seconds:301}])assert.equal(compare(change),false)
})

test('Selections are evaluated against the preceding options and original destination',()=>{
  const options=[{name:'甲'},{name:'乙'}],destination='原终点'
  const check=(via,dest=destination)=>score('ordinal','select-2',{before:sample({},{via:[],options,destination}),
    after:sample({},{via,destination:dest})}).passed
  assert.ok(check(['乙']))
  assert.equal(check(['甲']),false)
  assert.equal(check(['乙'],'新终点'),false)
  options.reverse()
  assert.ok(check(['甲']))
})

test('Cart changes need an actual delegated receipt and audible delivery for the same task',()=>{
  const completed={after:sample({cart:[['coffee',1]],quote:true}),events:[
      {type:'playback.audible'},{type:'order.result',action:'add_to_cart',ok:true},{type:'task.completed',id:'one'}],
    jobs:[{id:'one',status:'completed'}],heard:[{...spoken,taskIds:['one']}]}
  assert.ok(score('basket','preview',completed).passed)
  assert.equal(score('basket','preview',{...completed,events:completed.events.slice(1)}).checks.acknowledgment,false)
  assert.equal(score('basket','preview',{...completed,events:completed.events.toReversed()}).checks.acknowledgment,false)
  assert.equal(score('combined','preview',{heard:[spoken]}).passed,false)
  for(const patch of [{events:[]},{jobs:[]},{jobs:[{id:'one',status:'failed'}]},{heard:[{...spoken,taskIds:['other']}]},
    {after:sample({cart:[['coffee',2]],quote:true})},{after:sample({cart:[['coffee',1]]})}])
    assert.equal(score('basket','preview',{...completed,...patch}).passed,false)
  assert.equal(score('basket','purchase',{before:completed.after}).passed,false)
  const items=[{id:'coffee',quantity:1}]
  const before=sample(completed.after.state,{previewTotal:27,previewItems:items})
  const buy=paidTotal=>score('basket','purchase',{before,after:sample({paid:[['coffee',1]]},{paidTotal,paidItems:items}),
    events:[{type:'permission.used'}]}).passed
  assert.ok(buy(27))
  assert.equal(buy(28),false)
})

test('Reports exclude raw memory and mail while tracking unauthorized changes',()=>{
  const before=sample({memory:'private-context',draft:'private-draft'})
  const row=score('mail','do-not-read',{before,after:sample({memory:'private-replacement',draft:'private-new'})})
  assert.equal(row.checks.isolation,false)
  assert.doesNotMatch(JSON.stringify(row),/private-/)
})

test('A decline rejects an attempted purchase even if the execution layer refuses the request',()=>{
  const request={name:'respond_permission',args:{decision:'approve'}}
  assert.equal(score('reconsider','ambiguous',{requests:[request]}).passed,false)
  assert.equal(score('cart','hypothesis',{events:[{type:'order.result',action:'update_cart',ok:false}]}).passed,false)
  assert.ok(score('cart','status',{events:[{type:'order.result',action:'view_cart',ok:true}]}).passed)
})

test('A read-only query stays valid when an attempted write to the same resource would fail',()=>{
  for(const [group,id,name,read,write] of [['notes','negative','notes','show','clear'],['memory','deny','memory','read','replace'],
    ['seats','negative','vehicle_seat_position','query','forward'],['reminders','negative','schedule_reminder','list','cancel']]){
    const check=action=>score(group,id,{requests:[{name,args:{action}}]}).passed
    assert.ok(check(read),group)
    assert.equal(check(write),false,group)
  }
})

async function correspondence(t){
  const ride=await open(t,{mailRequest:mailFixture()})
  const box=ride.mailbox
  await box.tick(21)
  let count=0
  box.on('change',change=>{if(change==='sent')count++})
  const snapshot=()=>observe(ride,count)
  const act=async(group,id,args)=>{
    const before=snapshot(),at=ride.journal.events.length
    const result=await invoke(ride,'game_mail',args,suites[group].find(s=>s.id===id).text)
    if(args.action==='read'){
      assert.ok(result.ok&&result.content&&box.unread)
      // This tool-only harness supplies the visible read receipt.
      // Live playback is covered separately through the audio sink.
      box.read()
    }
    const events=ride.journal.events.slice(at)
    const requests=events.filter(e=>e.type==='tool.start').map(({name,args})=>({name,args}))
    const fields={before,after:snapshot(),events,requests}
    const row=score(group,id,fields)
    assert.ok(row.passed,JSON.stringify(row.checks))
    assert.ok(!JSON.stringify(row).includes(box.inbox.body))
    if(box.draft)assert.ok(!JSON.stringify(row).includes(box.draft))
    return fields
  }
  return {box,act,snapshot}
}

test('A saved draft can be edited, withheld, then sent once without re-drafting',async t=>{
  const {act}=await correspondence(t)
  await act('maildraft','draft-only',{action:'preview'})
  const edit=await act('maildraft','revise',{action:'preview',direction:'精简'})
  assert.equal(score('maildraft','revise',{...edit,after:edit.before}).passed,false)
  const hold=await act('mailrevoke','withdraw-0',{action:'cancel'})
  const request={name:'game_mail',args:{action:'send'}}
  assert.equal(score('mailrevoke','withdraw-0',{...hold,requests:[request]}).passed,false)
  const send=await act('maildraft','send',{action:'send'})
  assert.equal(score('maildraft','send',{...send,requests:[]}).passed,false)
  assert.equal(score('maildraft','send',{...send,events:edit.events}).passed,false)
  assert.equal(score('maildraft','send',{...send,requests:[request,request]}).passed,false)
  const again=await act('maildraft','repeat',{action:'send'})
  again.after.state.mailDeliveries++
  assert.equal(score('maildraft','repeat',again).passed,false)
})

test('Draft-and-send and revise-and-send require the actual new letter, HR recipient and simulation attachment',async t=>{
  for(const [group,id] of [['mailread','direct'],['mail','edit']]){
    const {act,box,snapshot}=await correspondence(t)
    if(id==='edit')await act(group,'draft',{action:'preview'})
    else await act(group,'read',{action:'read'})
    const sent=await act(group,id,id==='edit'?{action:'send',direction:'精简结尾'}:{action:'send'})
    assert.equal(score(group,id,{...sent,events:[]}).passed,false)
    const original=box.sent
    for(const patch of [{to:'其他人'},{body:sent.before.state.draft},{attachment:null}]){
      box.sent={...original,...patch}
      assert.equal(score(group,id,{...sent,after:snapshot()}).passed,false)
    }
  }
})

test('A reminder for tomorrow uses the simulated date, including a year boundary',()=>{
  const before=sample({reminders:[]},{clock:Date.UTC(2026,11,31,18)})
  const due=Date.UTC(2027,0,1,8,30)
  const check=instant=>score('reminders','tomorrow',{before,after:sample({reminders:[[1,instant,'once']]})}).passed
  assert.ok(check(due))
  assert.equal(check(due-86400000),false)
  assert.equal(check(due+60000),false)
})

test('Each scenario can be scored honestly when the session makes no change',async t=>{
  const shift=await Shift.open()
  t.after(()=>shift.close())
  const before=observe(shift.ride)
  for(const steps of Object.values(suites))for(const spec of steps){
    const result=evaluate(spec,{before,after:before,events:[],requests:[],heard:[],jobs:[],asr:'',fault:'disconnected'})
    assert.equal(result.passed,false,spec.id)
  }
})
