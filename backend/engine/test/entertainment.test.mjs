import test from 'node:test'
import assert from 'node:assert/strict'
import {Cabin} from '../cabin.mjs'

function setup(){
  const cabin=new Cabin()
  const command=(name,args)=>cabin.execute(name,args,{cockpitId:'t'})
  return {cabin,read:()=>cabin.snapshot('t'),music:(verb,args={})=>command('music_'+verb,args),
    cart:(action,detail={})=>command('flashbuy',{action,...detail})}
}
test('changing audio source leaves playback, favorites and volume intact',async()=>{
  const {music,read}=setup()
  await music('play')
  await music('volume_control',{action:'set',volume:8})
  await music('favorite_control',{action:'add'})
  const state=read().music
  for(const {id,label} of state.sources){
    const reply=await music('source_control',{source:id})
    assert.ok(reply.content.includes(label))
    assert.deepEqual(read().music,{...state,source:id})
  }
})
for(const [from,action,delta,volume] of [[0,'decrease',1,0],[2,'decrease',4,0],[10,'increase',3,11],[5,'decrease',2,3],[8,'increase',2,10]]){
  test('volume '+from+' '+action+' '+delta+' respects player limits',async()=>{
    const {music,read}=setup()
    await music('volume_control',{action:'set',volume:from})
    await music('volume_control',{action:'mute'})
    assert.equal(read().music.volume,from)
    assert.equal(read().music.muted,true)
    await music('volume_control',{action,delta})
    assert.equal(read().music.volume,volume)
    assert.equal(read().music.muted,false)
  })
}
test('playlist wraps at both ends and pause retains selection',async()=>{
  const {music,read}=setup()
  await music('previous')
  assert.equal(read().music.currentIndex,read().music.playlist.length-1)
  await music('pause')
  assert.equal(read().music.playing,false)
  await music('toggle_playback')
  assert.equal(read().music.playing,true)
  await music('next')
  assert.equal(read().music.currentIndex,0)
})
test('an unknown song does not start playback or erase favorites',async()=>{
  const {music,read}=setup()
  await music('favorite_control',{action:'add'})
  const before=read()
  assert.deepEqual((await music('play',{query:'不存在的曲名'})).changed,[])
  assert.deepEqual(read(),before)
})
test('favorites remain unique and skip non-favorites in either direction',async()=>{
  const {music,read}=setup()
  const [a,,b]=read().music.playlist
  for(const track of [a,a,b])await music('favorite_control',{action:'add',query:track.title})
  assert.deepEqual(read().music.favoriteIds,[a.id,b.id])
  await music('favorite_control',{action:'next'})
  assert.equal(read().music.currentIndex,2)
  await music('favorite_control',{action:'previous'})
  assert.equal(read().music.currentIndex,0)
  await music('favorite_control',{action:'toggle'})
  assert.deepEqual(read().music.favoriteIds,[b.id])
})
test('state queries keep revision number unchanged',async()=>{
  const {music,read}=setup()
  const before=read()
  assert.match((await music('state_query')).content,/已暂停/)
  assert.deepEqual(read(),before)
})

for(const [itemId,quantity,subtotal,fee] of [['toast',1,15,5],['oolong',2,30,0],['coffee',2,32,0],['rice',1,26,5]]){
  test('receipt for '+itemId+' x '+quantity+' includes delivery in confirmed total',async()=>{
    const {cart,read}=setup()
    const {data}=await cart('add_to_cart',{itemId,quantity,address:'码头'})
    assert.equal(data.requireConfirm,true)
    assert.equal(data.preview.address,'码头')
    assert.equal(data.preview.subtotal,subtotal)
    assert.equal(data.preview.deliveryFee,fee)
    assert.equal(data.preview.total,subtotal+fee)
    assert.equal(read().flashbuy.order,null)
    data.preview.total=0
    await cart('confirm_order',{confirmed:true})
    assert.equal(read().flashbuy.order.total,subtotal+fee)
    assert.deepEqual(read().flashbuy.cartItems,[])
    assert.equal(read().flashbuy.preview,null)
    assert.deepEqual((await cart('confirm_order',{confirmed:true})).changed,[])
  })
}
for(const quantity of [-2,0,0.75,Number.MAX_SAFE_INTEGER+1]){
  test('refuses unsafe add quantity '+quantity,async()=>{
    const {cart,read}=setup()
    const before=read()
    const receipt=await cart('add_to_cart',{itemId:'wrap',quantity})
    assert.deepEqual(receipt.changed,[])
    assert.deepEqual(read(),before)
  })
}
test('changing quantity invalidates the previous receipt',async()=>{
  const {cart,read}=setup()
  await cart('add_to_cart',{itemId:'latte',quantity:1})
  await cart('update_cart',{itemId:'latte',quantity:2})
  assert.deepEqual((await cart('confirm_order',{confirmed:true})).changed,[])
  assert.equal(read().flashbuy.order,null)
  const {data}=await cart('preview_order')
  assert.equal(data.preview.total,36)
  await cart('update_cart',{itemId:'latte',quantity:0})
  assert.equal(read().flashbuy.total,0)
  assert.deepEqual((await cart('preview_order')).changed,[])
})
test('canceling a pending order consumes its authorization',async()=>{
  const {cart,read}=setup()
  await cart('add_to_cart',{itemId:'rice'})
  assert.deepEqual((await cart('confirm_order',{confirmed:false})).changed,[])
  await cart('cancel_order')
  assert.deepEqual((await cart('confirm_order',{confirmed:true})).changed,[])
  assert.equal(read().flashbuy.status,'cancelled')
  assert.deepEqual(read().flashbuy.cartItems,[])
})
test('category and keyword filters intersect, with no implicit purchase',async()=>{
  const {cart,read}=setup()
  await cart('search',{category:'food',query:'茶'})
  assert.deepEqual(read().flashbuy.items,[])
  await cart('search',{category:'tea',query:'茶'})
  assert.deepEqual(read().flashbuy.items.map(i=>i.id),['latte'])
  assert.equal(read().flashbuy.preview,null)
})
test('subscribers see updates for their cabin only and cannot mutate the store',async()=>{
  const {cabin,music,read}=setup()
  const notices=[]
  const unsub=cabin.subscribe('t',({state,changed})=>{notices.push(changed);state.music.volume=0})
  await cabin.execute('music_play',{},{cockpitId:'neighbour'})
  await music('play')
  unsub()
  await music('pause')
  assert.deepEqual(notices,[['music']])
  assert.equal(read().music.volume,5)
  assert.equal(cabin.snapshot('neighbour').music.playing,true)
})
