// A self-contained in-game library. Selecting a simulated input never signs
// into an outside streaming account or claims to own an external recording.
export const tracks=Object.freeze([
  {id:'letters',title:'晚风来信',artist:'青湾三重奏',album:'海岸夜航',mood:'轻松 爵士 慵懒'},
  {id:'glass',title:'玻璃海',artist:'云岸',album:'微光',mood:'舒缓 安静 轻柔 放松 治愈 钢琴'},
  {id:'lights',title:'路灯跳舞',artist:'青湾三重奏',album:'海岸夜航',mood:'欢快 活泼 提神 动感 快乐'},
  {id:'tide',title:'潮汐电台',artist:'云岸',album:'微光',mood:'清新 吉他 轻快'}
])
const simplify=s=>String(s||'').replace(/[《》「」“”"'\s·\-]/g,'').toLowerCase()
export const musicQueryTools=new Set(['music_play','music_search','music_favorite_control'])
export function canonicalTrack(playlist,query){
  const term=simplify(query)
  if(!term)return query
  const matches=playlist.filter(({artist,title})=>[title,artist+title,title+artist,artist+'的'+title].some(t=>simplify(t)===term))
  if(matches.length===1)return matches[0].title
  const mood=playlist.filter(t=>t.mood?.split(' ').some(m=>term.includes(m)))
  return mood.length===1?mood[0].title:query
}
