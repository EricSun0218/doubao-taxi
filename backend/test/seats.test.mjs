import test from 'node:test'
import assert from 'node:assert/strict'
import {open,invoke} from './support.mjs'
import {Shift} from '../src/fares.mjs'
import {tasks} from './trip-inputs.mjs'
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
  assert.ok((await move('副驾座位往后挪点儿','passenger','backward')).ok)
  assert.deepEqual(position(),{driver:-4,passenger:2})
  assert.ok((await move('再往后十厘米','passenger','backward',10)).ok)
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

test('Wrong seats, direction, out-of-range values and ambiguous or cancelled moves do not change the car',async t=>{
  const ride=await open(t)
  for(const [text,seat='driver',action='forward',distance=2] of [
    ['别动主驾座椅'],['如果座椅往前会怎样'],['往前点'],['副驾往前一点'],['把主驾往后挪一下'],
    ['后排座位往前移'],['主驾座椅往前挪','rearLeft'],['主驾座椅往前挪','driver','forward',-2],
    ['主驾座椅往前挪','driver','forward',21]
  ])assert.equal((await invoke(ride,'vehicle_seat_position',{seat,action,distance},text)).ok,false,text)
  assert.deepEqual(ride.snapshot().vehicle.seatPosition,{driver:0,passenger:0})
})

test('Both passenger-window cards require voice control of the visible front right pane',async t=>{
  const shift=await Shift.open()
  t.after(()=>shift.close())
  const {ride}=shift
  shift.start()
  const cmd='vehicle_window_control'
  for(const key of ['windows','quiet']){
    shift.index=shift.fare.cards.indexOf(key)
    const index=shift.index
    assert.match(shift.snapshot().request,/副驾车窗/)
    const [[name,args],...others]=tasks[key]
    assert.equal(name,cmd)
    assert.equal(args.window,'windowFR')
    await ride.command('屏幕调整',[[cmd,args]],'tap')
    await ride.command('后窗调整',[[cmd,{...args,window:'rear'}],...others])
    assert.equal(shift.index,index)
    assert.equal(shift.snapshot().checks[0].ok,false)
    assert.equal(ride.snapshot().vehicle.windowFR,key==='windows'?15:0)
    await ride.command(shift.snapshot().request,[[cmd,args]])
    assert.equal(shift.index,index+1)
  }
})
