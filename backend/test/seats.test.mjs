import test from 'node:test'
import assert from 'node:assert/strict'
import {open,invoke} from './support.mjs'
import {Shift} from '../src/fares.mjs'
import {rails} from '../src/seats.mjs'

test('The front rails are independent, reversible, bounded and support a short follow-up',async t=>{
  const ride=await open(t)
  const move=(s,seat,action,distance)=>invoke(ride,'vehicle_seat_position',{seat,action,distance},s)
  const position=()=>ride.snapshot().vehicle.seatPosition
  assert.deepEqual(position(),{driver:0,passenger:0})
  assert.ok((await move('我这座椅能不能往前挪一点','driver','forward')).ok)
  assert.equal(position().driver,-2)
  assert.ok((await move('再往前一点','driver','forward')).ok)
  assert.equal(position().driver,-4)
  const adjust=await move('再往后退两厘米就好','driver','backward',2)
  assert.equal(position().driver,-2)
  assert.equal(adjust.delta,2)
  assert.match(adjust.content,/本次后移 2/)
  assert.doesNotMatch(adjust.content,/前移/)
  assert.match((await move('主驾座椅现在在哪','driver','query')).content,/相对初始位置前移 2/)
  assert.ok((await move('副驾座位往后挪点儿','passenger','backward')).ok)
  assert.deepEqual(position(),{driver:-2,passenger:2})
  assert.match((await move('再往后十厘米','passenger','backward',10)).content,/本次后移 1 厘米/)
  assert.equal(position().passenger,rails.passenger[1])
  assert.match((await move('再往后挪','passenger','backward')).content,/限位/)
  assert.ok((await move('副驾往前二十厘米','passenger','forward',20)).ok)
  assert.equal(position().passenger,rails.passenger[0])
  const version=ride.snapshot().version
  assert.match((await move('副驾座位现在在哪','passenger','query')).content,/前移/)
  assert.equal(ride.snapshot().version,version)
  assert.ok((await move('副驾座椅复位','passenger','reset')).ok)
  assert.ok((await move('主驾座椅也复位','driver','reset')).ok)
  assert.deepEqual(position(),{driver:0,passenger:0})
})

test('Unspecified and invalid seat, direction and distance or cancelled calls cannot move a seat',async t=>{
  const ride=await open(t)
  for(const [text,seat='driver',action='forward',distance=2] of [
    ['往前点',''],['副驾往前一点','passenger','up'],['把主驾往后挪一下','driver','backward',0],
    ['后排座位往前移','rear'],['主驾座椅往前挪','rearLeft'],['主驾座椅往前挪','driver','forward',-2],
    ['主驾座椅往前挪','driver','forward',21]
  ])assert.equal((await invoke(ride,'vehicle_seat_position',{seat,action,distance},text)).ok,false,text)
  const old=ride.startTurn('主驾往后挪一下')
  ride.startTurn('别动主驾座椅')
  const late=await ride.batch([{name:'vehicle_seat_position',call_id:'rail',arguments:{seat:'driver',action:'backward'}}],old)
  assert.equal(late[0].value.code,'stale_turn')
  assert.deepEqual(ride.snapshot().vehicle.seatPosition,{driver:0,passenger:0})
})

test('Rear window commands leave the visible front passenger pane alone',async t=>{
  const shift=await Shift.open()
  t.after(()=>shift.close())
  const {ride}=shift
  shift.start()
  const cmd='vehicle_window_control'
  for(const [action,opening] of [['vent',15],['close',0]]){
    await ride.command('副驾车窗',[[cmd,{window:'windowFR',action}]])
    assert.equal(ride.snapshot().vehicle.windowFR,opening)
    await ride.command('调整后窗',[[cmd,{window:'rear',action:opening?'close':'open'}]])
    assert.equal(ride.snapshot().vehicle.windowFR,opening)
  }
})
