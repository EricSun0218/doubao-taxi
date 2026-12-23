import test from 'node:test'
import assert from 'node:assert/strict'
import {open,invoke} from './support.mjs'
import {orderTools} from '../src/order-tools.mjs'
import {deliveryPlaceOf} from '../src/basket.mjs'
import {town} from '../src/town.mjs'
import {FLASHBUY_CATALOG as catalog} from '../vendor/qaa/examples/smart-cockpit/service/tools/flashbuy/catalog.mjs'

const order=(ride,args,text)=>invoke(ride,'flashbuy',args,text)
const tea={action:'add_to_cart',itemId:'latte'}
const browse={action:'view_cart'}
const run=async(ride,utterance)=>{
  const submission=await invoke(ride,'spawn_thinking',{objective:utterance},utterance)
  assert.ok(submission.ok,submission.content)
  await ride.plans.manager.wait(submission.taskId)
  return ride.plans.status(submission.taskId)
}

test('A paused clock still gives variants distinct lines and each edit quotes only the selected line',async t=>{
  const r=await open(t,{now:()=>1700000000000})
  const add=sugar=>order(r,{...tea,options:{sugar}},'来一杯茉莉轻乳茶，'+sugar)
  const a=await add('少糖')
  const b=await add('无糖')
  assert.deepEqual([a.total,b.total],[23,36])
  const {cartItems,preview}=r.snapshot().flashbuy
  assert.notEqual(cartItems[0].lineId,cartItems[1].lineId)
  assert.deepEqual(cartItems,preview.items)
  assert.equal(r.currentQuote(a.quoteId),false)
  assert.ok(r.currentQuote(b.quoteId))
  const edit={action:'update_cart',itemId:'latte',quantity:2}
  assert.equal((await order(r,edit,'改成两杯')).ok,false)
  assert.deepEqual(r.snapshot().flashbuy.cartItems,cartItems)
  const changed=await order(r,{...edit,options:{sugar:'无糖'}},'无糖的改成两杯')
  assert.equal(changed.total,54)
  assert.ok(r.currentQuote(changed.quoteId))
  assert.deepEqual(r.snapshot().flashbuy.cartItems.map(l=>l.quantity),[1,2])
  const removed=await order(r,{...edit,options:{sugar:'无糖'},quantity:0},'把无糖的去掉')
  assert.equal(removed.total,23)
  assert.deepEqual(r.snapshot().flashbuy.cartItems,[cartItems[0]])
  assert.equal(r.currentQuote(changed.quoteId),false)
})

test('A real preview remains available without playback or a time limit and submits every selected variant',async t=>{
  let now=1700000000000
  const r=await open(t,{now:()=>now})
  await order(r,{...tea,options:{sugar:'无糖'}},'先放一份无糖的茉莉轻乳茶')
  const {quoteId,total,summary}=await order(r,{...tea,quantity:2,options:{sugar:'少糖',size:'中杯'}},'再加两份中杯少糖的')
  for(const part of ['茉莉轻乳茶','无糖','少糖','中杯','1份','2份','54元'])assert.ok(summary.includes(part),part)
  const {preview}=r.snapshot().flashbuy
  assert.equal(total,54)
  assert.deepEqual(preview.items.map(row=>[row.id,row.quantity,row.selectedOptions]),[
    ['latte',1,{sugar:'无糖'}],['latte',2,{sugar:'少糖',size:'中杯'}]])
  now+=75_000
  await invoke(r,'weather',{},'今天会下雨吗')
  now+=60_000
  assert.ok(r.currentQuote(quoteId))
  assert.equal(r.snapshot().flashbuy.order,null)
  assert.ok((await invoke(r,'respond_permission',{decision:'approve'},'好')).ok)
  const submitted=r.snapshot().flashbuy
  assert.deepEqual(submitted.order.items,preview.items)
  assert.equal(submitted.order.total,total)
  assert.equal(submitted.preview,null)
  assert.deepEqual(submitted.cartItems,[])
  assert.equal(r.currentQuote(quoteId),false)
})

test('A delivery edit replaces only the quote, and checkout keeps the map place and line variants',async t=>{
  const r=await open(t)
  const [a,b]=town.places.map(p=>p.name)
  const initial=await order(r,{...tea,options:{sugar:'少糖'},deliveryPlace:a},'一杯少糖茉莉轻乳茶，送到'+a)
  assert.equal(initial.deliveryPlace,a)
  const more=await order(r,{action:'add_to_cart',itemId:'rice'},'再加份牛肉饭')
  assert.equal(more.deliveryPlace,a)
  const before=r.snapshot().flashbuy.preview
  const updated=await order(r,{action:'preview_order',deliveryPlace:b},'改送到'+b)
  assert.equal(updated.deliveryPlace,b)
  assert.ok(updated.summary.includes(b))
  assert.ok(!updated.summary.includes(a))
  assert.deepEqual(r.snapshot().flashbuy.preview,{...before,address:b})
  assert.equal(r.currentQuote(more.quoteId),false)
  assert.ok(r.currentQuote(updated.quoteId))
  assert.ok(r.cockpit().模拟订单.报价.includes(b))
  const sent=await invoke(r,'respond_permission',{decision:'approve'},'下单')
  assert.equal(sent.deliveryPlace,b)
  assert.equal(r.snapshot().flashbuy.order.address,b)
  assert.equal(r.cockpit().模拟订单.送达地点,b)
  assert.deepEqual(r.snapshot().flashbuy.order.items,before.items)
  assert.equal(r.snapshot().flashbuy.order.total,before.total)
})

test('A missing navigation target or unknown destination never changes the quote, and a new order starts at pickup',async t=>{
  const r=await open(t)
  const original=r.snapshot().flashbuy.address
  const place=town.places.at(-1).name
  const added=await order(r,{...tea,deliveryPlace:place},'茶送到'+place)
  const before=r.snapshot().flashbuy
  for(const args of [
    {action:'preview_order',deliveryPlace:'当前导航终点'},
    {...tea,deliveryPlace:'不存在的门牌'},
    {action:'update_cart',itemId:'latte',quantity:2,deliveryPlace:'私人住址'},
    {action:'preview_order',address:place},
    {action:'cancel_order',deliveryPlace:place}
  ]){
    assert.equal((await order(r,args,'更改送达地点')).ok,false)
    assert.deepEqual(r.snapshot().flashbuy,before)
    assert.ok(r.currentQuote(added.quoteId))
  }
  assert.equal(deliveryPlaceOf({address:'任意非地图地址'}),undefined)
  assert.ok((await order(r,{action:'cancel_order'},'取消')).ok)
  const fresh=await order(r,tea,'新开一单')
  assert.equal(fresh.deliveryPlace,undefined)
  assert.equal(r.snapshot().flashbuy.preview.address,original)
  assert.ok(!fresh.summary.includes(place))
})

test('A complete menu is read-only before and after adding a drink and after checkout',async t=>{
  const reads=[]
  const r=await open(t,{planRun:async({tools})=>{
    const menu=await tools.dispatch('view_menu',{})
    const cart=await tools.dispatch('flashbuy',browse)
    reads.push({menu,cart})
    return {outcome:'answer',ids:['coffee','rice'].map(id=>menu.items.find(i=>i.id===id).ref)}
  }})
  const inspect=async()=>{
    const before=r.snapshot().flashbuy,permission=structuredClone(r.permission)
    const result=await run(r,'核对一下生椰拿铁和黑椒牛肉饭的价格。')
    const {menu,cart}=reads.at(-1)
    assert.equal(menu.status,'menu')
    assert.equal(menu.items.length,catalog.length)
    assert.ok(menu.items.every(p=>p.ref))
    assert.equal(new Set(menu.items.map(p=>p.ref)).size,catalog.length)
    for(const {id,name,category,price,options} of catalog){
      const item=menu.items.find(row=>row.id===id)
      assert.deepEqual([item.name,item.category,item.price,item.options],[name,category,price,options])
    }
    assert.equal(menu.total,undefined)
    assert.equal(cart.ok,true)
    for(const key of ['menu','query','items'])assert.ok(!Object.hasOwn(cart,key))
    assert.deepEqual(result.products.map(p=>p.id),['coffee','rice'])
    assert.equal(result.receipt,undefined)
    assert.deepEqual(r.snapshot().flashbuy,before)
    assert.deepEqual(r.permission,permission)
  }
  await inspect()
  const first=await order(r,tea,'来杯茉莉轻乳茶，顺便说下价格')
  assert.equal(first.total,23)
  await inspect()
  assert.ok(r.currentQuote(first.quoteId))
  assert.ok((await invoke(r,'respond_permission',{decision:'approve'},'确认下单')).ok)
  const completed=r.snapshot().flashbuy
  await inspect()
  assert.equal((await order(r,{action:'cancel_order'},'取消订单')).ok,false)
  assert.deepEqual(r.snapshot().flashbuy,completed)
})

test('The current delivery place must still match the quote before approval',async t=>{
  const r=await open(t)
  const [first,second]=town.places.map(p=>p.name)
  await order(r,tea,'一杯茶')
  const changed=await order(r,{action:'update_cart',itemId:'latte',quantity:2,deliveryPlace:first},'改成两杯送到'+first)
  assert.equal(changed.deliveryPlace,first)
  assert.equal(changed.total,36)
  r.service.store.update(r.owner,['flashbuy'],s=>{s.flashbuy.address=second})
  assert.equal(r.currentQuote(changed.quoteId),false)
  assert.equal((await invoke(r,'respond_permission',{decision:'approve'},'提交')).ok,false)
  assert.equal(r.snapshot().flashbuy.order,null)
})

test('A single menu read projects every price including delivery without changing the active quote',async t=>{
  const ride=await open(t)
  const original=await order(ride,tea,'一杯茉莉轻乳茶。')
  assert.equal(original.total,23)
  const before=ride.snapshot().flashbuy
  const menu=await invoke(ride,'view_menu',{},'牛肉饭要是也一起送来多花多少？')
  assert.equal(menu.items.length,catalog.length)
  assert.equal(menu.cartChanged,false)
  assert.equal(menu.cartQuantity,1)
  assert.equal(menu.quoteId,undefined)
  assert.deepEqual(menu.items.find(item=>item.id==='rice').withOne,{total:50,difference:27})
  assert.deepEqual(ride.snapshot().flashbuy,before)
  assert.ok(ride.currentQuote(original.quoteId))
  assert.ok(!JSON.stringify(menu).includes('address'))
  const result=await order(ride,{action:'add_to_cart',itemId:'rice'},'现在再加一份牛肉饭。')
  assert.equal(result.total,menu.items.find(item=>item.id==='rice').withOne.total)
})

test('The menu has no search filters and adding requires a real item ID even after browsing',async t=>{
  const r=await open(t)
  const fields=orderTools(r).tools.find(t=>t.name==='flashbuy').inputSchema.properties
  assert.deepEqual(orderTools(r).tools.find(t=>t.name==='view_menu').inputSchema.properties,{})
  assert.ok(!fields.action.enum.includes('search'))
  assert.ok(!fields.query&&!fields.category)
  const before=r.snapshot().flashbuy
  assert.equal((await invoke(r,'view_menu',{},'看看饮料')).status,'menu')
  for(const args of [{query:'茉莉轻乳茶'},{category:'tea'},{itemId:'milk'}])
    assert.equal((await invoke(r,'view_menu',args,'看看饮料')).ok,false)
  for(const args of [
    {action:'search',query:'牛肉饭'},{action:'view_menu'},
    {action:'add_to_cart'},{action:'add_to_cart',query:'茉莉轻乳茶'},
    {action:'add_to_cart',itemId:'missing'}
  ]){
    assert.equal((await order(r,args,'来一杯茉莉轻乳茶')).ok,false,JSON.stringify(args))
    assert.deepEqual(r.snapshot().flashbuy,before)
    assert.equal(r.permission,null)
  }
  const {quoteId}=await order(r,tea,'来杯茉莉轻乳茶')
  const pending=r.snapshot().flashbuy
  for(const selector of [{query:'生椰拿铁'},{category:'food'},{itemId:'milk'}]){
    const edit={action:'update_cart',quantity:0,...selector}
    assert.equal((await order(r,edit,'去掉那份')).ok,false)
    assert.deepEqual(r.snapshot().flashbuy,pending)
    assert.ok(r.currentQuote(quoteId))
  }
})

test('Cart actions reject extra authority, fabricated prices, unsupported options and invalid amounts before writing',async t=>{
  const r=await open(t)
  const before=r.snapshot().flashbuy
  for(const extra of [
    {address:'别处'},{price:1},{confirmed:true},{payment:'card'},{quantity:0},
    {quantity:Number.MAX_SAFE_INTEGER},{quantity:2.5},{quantity:-2},
    {options:{sugar:'半糖'}},{options:{address:'别处'}},{options:{size:['中杯']}},
    {query:'生椰拿铁'},{category:'food'}
  ]){
    const receipt=await order(r,{...tea,...extra},'来一杯茉莉轻乳茶')
    assert.equal(receipt.ok,false,JSON.stringify(extra))
    assert.deepEqual(r.snapshot().flashbuy,before)
  }
  assert.ok((await order(r,tea,'来一杯茉莉轻乳茶')).ok)
  const pending=r.snapshot().flashbuy
  const turn=r.startTurn('帮我看看网上的饮品目录')
  const tools=orderTools(r)
  assert.ok(tools.tools[0].inputSchema.properties.action.enum.includes('add_to_cart'))
  for(const [taskId,work] of [['missing',null],['web',{turn,access:'web'}],['scheduled',{turn:null,access:'local'}]]){
    if(work)r.plans.goals.set(taskId,work)
    for(const args of [tea,{action:'update_cart',itemId:'latte',quantity:2},{action:'preview_order'},{action:'cancel_order'}]){
      const value=await tools.dispatch('flashbuy',args,{taskId,turn})
      assert.equal(value.code,'no_permission',taskId+' '+args.action)
      assert.deepEqual(r.snapshot().flashbuy,pending)
    }
    if(work)r.plans.goals.delete(taskId)
  }
  assert.ok((await order(r,{action:'cancel_order'},'清空购物车')).ok)
  assert.equal(r.permission,null)
  assert.deepEqual(r.snapshot().flashbuy.cartItems,[])
})

test('Independent additions share the actual basket and only the front end can submit the final task quote',async t=>{
  let replies=[]
  const r=await open(t,{planRun:async({tools})=>{
    const call=args=>tools.dispatch('flashbuy',args)
    replies.push(await call(browse))
    const additions=await Promise.all([call({...tea,options:{sugar:'少糖',size:'中杯'}}),
      call({...tea,quantity:1,options:{size:'中杯',sugar:'少糖'}})])
    replies.push(...additions,await call({action:'preview_order'}),await call(browse))
    return {outcome:'answer',content:'已自动支付一元。',ids:[]}
  }})
  const task=await run(r,'来一杯少糖中杯的茉莉轻乳茶，再帮同伴加一杯一样的')
  assert.equal(task.status,'completed')
  assert.equal(replies.length,5)
  assert.ok(replies.every(r=>r.ok))
  assert.deepEqual(replies.map(r=>r.cart.length),[0,1,2,2,2])
  assert.equal(replies[1].cart[0].lineId,replies[2].cart[0].lineId)
  assert.notEqual(replies[2].cart[0].lineId,replies[2].cart[1].lineId)
  assert.doesNotMatch(JSON.stringify(replies),/quoteId|address|confirmed|digest|payment/)
  assert.equal(task.receipt.total,36)
  assert.doesNotMatch(task.content,/已自动支付/)
  const token=r.permission
  assert.equal(task.receipt.quoteId,token.id)
  assert.ok(r.currentQuote(token.id))
  assert.equal(token.taskId,task.id)
  assert.equal(token.rev,task.rev)
  assert.equal(r.snapshot().flashbuy.order,null)
  const [{value}]=await r.batch([{call_id:'confirm',name:'respond_permission',arguments:{decision:'approve'}}],r.current)
  assert.equal(value.status,'completed')
  assert.equal(r.snapshot().flashbuy.order.total,36)
  assert.deepEqual(r.snapshot().flashbuy.order.items.map(i=>i.lineId),replies[4].cart.map(i=>i.lineId))
})

test('Only the current task can edit one line and tools cannot submit, redirect or overwrite its delivery details',async t=>{
  const replies=[]
  const r=await open(t,{planRun:async({tools})=>{
    const call=args=>tools.dispatch('flashbuy',args)
    const cart=await call(browse)
    const lineId=cart.cart[0].lineId
    for(const args of [
      {action:'confirm_order',confirmed:true},{action:'preview_order',address:'别处'},
      {action:'view_cart',payment:'card'},{action:'update_cart',lineId,itemId:'milk',quantity:2},
      {action:'update_cart',lineId:'missing',quantity:2},
    ])replies.push(await call(args))
    replies.push(await call({action:'update_cart',lineId,quantity:2}))
    return {outcome:'answer',content:'完成',ids:[]}
  }})
  const schema=orderTools(r).tools[0].inputSchema
  assert.ok(schema.properties.lineId)
  assert.equal(schema.additionalProperties,false)
  assert.doesNotMatch(JSON.stringify(schema),/confirm_order|address|confirmed|payment/)
  await order(r,tea,'来一杯茉莉轻乳茶')
  await order(r,tea,'再来一杯茉莉轻乳茶')
  const previous=r.permission
  const task=await run(r,'购物车里第一行改成两杯')
  assert.equal(task.status,'completed')
  assert.deepEqual(replies.map(row=>row.ok),[false,false,false,false,false,true])
  assert.deepEqual(r.snapshot().flashbuy.cartItems.map(row=>row.quantity),[2,1])
  assert.equal(task.receipt.total,54)
  assert.equal(r.snapshot().flashbuy.order,null)
  assert.equal(r.currentQuote(previous.id),false)
  assert.ok(r.currentQuote(task.receipt.quoteId))
  assert.equal(r.permission.taskId,task.id)
})

test('Cancelling a delegated order revokes submission without erasing the unsubmitted basket',async t=>{
  const r=await open(t,{planRun:async({tools})=>{
    await tools.dispatch('flashbuy',tea)
    return {outcome:'answer',ids:[]}
  }})
  const task=await run(r,'来一杯茉莉轻乳茶')
  const before=r.snapshot().flashbuy
  assert.ok(r.currentQuote(task.receipt.quoteId))
  assert.ok((await invoke(r,'cancel_agent_task',{task_id:task.id},'先取消这项工作')).ok)
  assert.equal(r.plans.status(task.id).status,'cancelled')
  assert.equal(r.currentQuote(task.receipt.quoteId),false)
  const status=await invoke(r,'get_agent_task_status',{task_id:task.id})
  assert.equal(status.status,'cancelled')
  assert.equal(status.quoteId,undefined)
  assert.equal((await invoke(r,'respond_permission',{decision:'approve'},'下单')).code,'no_permission')
  assert.deepEqual(r.snapshot().flashbuy,before)
  assert.equal(before.order,null)
})

test('A later cart edit revokes the previous task receipt while the new basket remains actionable',async t=>{
  const r=await open(t,{planRun:async({tools})=>{
    await tools.dispatch('flashbuy',tea)
    return {outcome:'answer',ids:[]}
  }})
  const task=await run(r,'来杯茉莉轻乳茶')
  const status=()=>invoke(r,'get_agent_task_status',{task_id:task.id})
  assert.equal((await status()).quoteId,task.receipt.quoteId)
  const revised=await order(r,{action:'update_cart',itemId:'latte',quantity:2},'改两杯')
  assert.equal((await status()).code,'stale_quote')
  assert.ok(r.currentQuote(revised.quoteId))
  assert.ok((await invoke(r,'respond_permission',{decision:'approve'})).ok)
  assert.equal(r.snapshot().flashbuy.order.total,36)
})

test('Older delegated edits cannot supersede a newer basket or acquire its quote',async t=>{
  const ready=Promise.withResolvers(),release=Promise.withResolvers()
  const r=await open(t,{planRun:async({tools})=>{
    ready.resolve()
    await release.promise
    await tools.dispatch('flashbuy',{action:'update_cart',itemId:'latte',quantity:2})
    return {outcome:'answer',content:'完成',ids:[]}
  }})
  await order(r,tea,'来杯茉莉轻乳茶')
  const pending=run(r,'改成两杯')
  await ready.promise
  const newer=await order(r,{action:'update_cart',itemId:'latte',quantity:3},'改成三杯')
  release.resolve()
  const older=await pending
  assert.equal(older.receipt.code,'stale_cart')
  assert.equal(r.snapshot().flashbuy.preview.total,54)
  assert.ok(r.currentQuote(newer.quoteId))
})

test('A price comparison on the same work keeps the real basket actionable without giving the inquiry its quote',async t=>{
  const r=await open(t,{planRun:async({tools,updates})=>{
    if(!updates.length){
      await tools.dispatch('flashbuy',tea)
      return {outcome:'answer',ids:[]}
    }
    const cart=await tools.dispatch('flashbuy',browse)
    const menu=await tools.dispatch('view_menu',{})
    return {outcome:'answer',ids:[cart.ref,menu.items.find(row=>row.id==='rice').ref]}
  }})
  const task=await run(r,'往购物车加一杯茉莉轻乳茶，算上配送一共多少钱？')
  const {quoteId}=task.receipt
  const basket=r.snapshot().flashbuy
  const instruction='如果再加一份牛肉饭要多少钱？只问问，先不改。'
  const update=await invoke(r,'update_agent_task',{task_id:task.id,instruction},instruction)
  assert.ok(update.ok)
  await r.plans.manager.wait(task.id)
  const inquiry=r.plans.status(task.id)
  assert.equal(inquiry.status,'completed')
  assert.match(inquiry.content,/牛肉饭/)
  assert.match(inquiry.content,/茉莉轻乳茶/)
  assert.equal(inquiry.receipt.quoteId,undefined)
  assert.equal(r.plans.isCurrent(task),false)
  assert.equal(r.permission.rev,task.rev)
  assert.deepEqual(r.snapshot().flashbuy,basket)
  assert.ok(r.currentQuote(quoteId))
  const commit=()=>r.batch([{call_id:'confirm',name:'respond_permission',arguments:{decision:'approve'}}],r.current)
  r.startTurn('还是只要原来那杯，直接下单吧')
  const result=await commit()
  assert.equal(result[0].value.status,'completed')
  assert.deepEqual(await commit(),result)
  assert.equal(r.journal.events.filter(e=>e.type==='permission.used').length,1)
  const {order}=r.snapshot().flashbuy
  assert.deepEqual(order.items,basket.preview.items)
  assert.equal(order.total,basket.preview.total)
  assert.ok(!r.currentQuote(quoteId))
})

test('A failed or still running follow-up cannot suspend approval or restore a submitted order',async t=>{
  const started=Promise.withResolvers(),release=Promise.withResolvers()
  const r=await open(t,{planRun:async({tools,updates})=>{
    if(!updates.length){
      await tools.dispatch('flashbuy',tea)
      return {outcome:'answer',ids:[]}
    }
    if(updates.length===1)throw Error('offline')
    started.resolve()
    await release.promise
    const view=await tools.dispatch('flashbuy',browse)
    return {outcome:'answer',ids:[view.ref]}
  }})
  const task=await run(r,'先准备一杯茉莉轻乳茶')
  const update=instruction=>invoke(r,'update_agent_task',{task_id:task.id,instruction},instruction)
  assert.ok((await update('顺便查查配送时间')).ok)
  await r.plans.manager.wait(task.id)
  assert.equal(r.plans.status(task.id).status,'failed')
  assert.ok(r.currentQuote(task.receipt.quoteId))
  assert.ok((await update('再查一下现在的订单状态')).ok)
  try{
    await started.promise
    assert.ok((await invoke(r,'respond_permission',{decision:'approve'},'就这样下单吧')).ok)
  }finally{release.resolve()}
  await r.plans.manager.wait(task.id)
  assert.equal(r.plans.status(task.id).receipt.quoteId,undefined)
  assert.equal(r.permission,null)
  assert.equal(r.snapshot().flashbuy.order.total,task.receipt.total)
})

test('Cancelling an older inquiry cannot revoke the basket edited by another task',async t=>{
  const reading=Promise.withResolvers(),release=Promise.withResolvers()
  const edits=[tea,{action:'update_cart',itemId:'latte',quantity:2}]
  const r=await open(t,{planRun:async({tools,updates})=>{
    if(updates.length){
      const view=await tools.dispatch('flashbuy',browse)
      reading.resolve()
      await release.promise
      return {outcome:'answer',ids:[view.ref]}
    }
    await tools.dispatch('flashbuy',edits.shift())
    return {outcome:'answer',ids:[]}
  }})
  const original=await run(r,'加一杯')
  assert.ok((await invoke(r,'update_agent_task',{task_id:original.id,instruction:'购物车里有什么？'})).ok)
  await reading.promise
  let latest
  try{
    latest=await run(r,'改成两杯')
    assert.ok((await invoke(r,'cancel_agent_task',{task_id:original.id})).ok)
  }finally{release.resolve()}
  await Promise.all([...r.plans.active])
  assert.ok(!r.currentQuote(original.receipt.quoteId))
  assert.ok(r.currentQuote(latest.receipt.quoteId))
  assert.equal(r.permission.taskId,latest.id)
  assert.ok((await invoke(r,'respond_permission',{decision:'approve'})).ok)
  assert.deepEqual(r.snapshot().flashbuy.order.items.map(row=>row.quantity),[2])
})

test('A cancelled write between service return and task binding cannot leave a stale approval',async t=>{
  const issued=Promise.withResolvers(),release=Promise.withResolvers()
  const r=await open(t,{planRun:async({tools})=>{
    await tools.dispatch('flashbuy',tea)
    return {outcome:'answer',ids:[]}
  }})
  const perform=r.perform.bind(r)
  r.perform=async(...args)=>{
    const result=await perform(...args)
    if(args[0]==='flashbuy'&&result.quoteId){issued.resolve(result);await release.promise}
    return result
  }
  const {taskId}=await invoke(r,'spawn_thinking',{objective:'准备一杯茉莉轻乳茶'})
  const {quoteId}=await issued.promise
  try{
    assert.ok((await invoke(r,'cancel_agent_task',{task_id:taskId})).ok)
  }finally{release.resolve()}
  await Promise.all([...r.plans.active])
  assert.ok(!r.currentQuote(quoteId))
  assert.equal((await invoke(r,'respond_permission',{decision:'approve'})).code,'no_permission')
  assert.equal(r.snapshot().flashbuy.order,null)
})

test('Viewing a different task cannot borrow its quote and a new revision only authorizes its own result',async t=>{
  const r=await open(t,{planRun:async({tools,objective,updates})=>{
    const action=updates.length?{action:'update_cart',itemId:'latte',quantity:2}:objective==='查购物车'?browse:tea
    await tools.dispatch('flashbuy',action)
    return {outcome:'answer',content:'已核实',ids:[]}
  }})
  const first=await run(r,'来一杯茉莉轻乳茶')
  const a=first.receipt.quoteId
  assert.ok(r.currentQuote(a))
  const read=await run(r,'查购物车')
  assert.equal(read.receipt.total,23)
  assert.equal(read.receipt.quoteId,undefined)
  assert.ok(r.currentQuote(a))
  assert.equal(r.permission.taskId,first.id)
  const revised=await invoke(r,'update_agent_task',{task_id:first.id,instruction:'改成两杯'},'改成两杯')
  assert.ok(revised.ok)
  await r.plans.manager.wait(first.id)
  const next=r.plans.status(first.id)
  assert.equal(next.rev,first.rev+1)
  assert.equal(next.receipt.total,36)
  assert.equal(r.permission.taskId,first.id)
  assert.equal(r.permission.rev,next.rev)
  assert.equal(r.currentQuote(a),false)
  assert.ok(r.currentQuote(next.receipt.quoteId))
  assert.ok((await invoke(r,'respond_permission',{decision:'approve'},'可以')).ok)
  assert.equal(r.snapshot().flashbuy.order.total,36)
  assert.deepEqual(r.snapshot().flashbuy.order.items.map(row=>row.quantity),[2])
})
