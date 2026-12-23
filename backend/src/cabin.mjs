// Window state uses 1 for fully open, a percentage for a partial opening
// and named positions for the roof. Use the same scale in speech and 3D.
export function level(x){
  if(x==='vent')return .15
  if(x==='tilt')return .075
  return x===1?1:Math.min(1,Math.max(0,(Number(x)||0)/100))
}
export const strategyLabels=Object.freeze({0:'智能推荐',2:'时间优先',4:'躲避拥堵',5:'不走高速',11:'少收费',13:'高速优先',14:'大路优先'})
