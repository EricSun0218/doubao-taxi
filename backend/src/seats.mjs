// Signed centimetres relative to the seated pose. The passenger starts
// 8.5 cm farther back on the rail to leave room for boarding.
export const rails={driver:[-8,10],passenger:[-8,3]}
const displacement=cm=>(cm<0?'前移 ':'后移 ')+Math.abs(cm)+' 厘米'
export const seatOffset=cm=>cm?'相对初始位置'+displacement(cm):'初始位置'
export function seatChange(action,before,after){
  if(action==='query')return seatOffset(after)
  if(action==='reset')return '已在初始位置'
  return before===after?'已到限位，未移动':'本次'+displacement(after-before)
}
export const seatName={driver:'主驾',passenger:'副驾',rearLeft:'左后',rearRight:'右后'}
export function nextPosition(seat,cm,action,distance=2){
  const [front,back]=rails[seat]
  if(action==='reset')return 0
  if(action==='forward')return Math.max(front,cm-distance)
  if(action==='backward')return Math.min(back,cm+distance)
  return cm
}
