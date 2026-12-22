import {MUSIC_SOURCES} from './tools.mjs'
import {menu} from './menu.mjs'

// The lab simulates song selection using labels only. A game ride installs its own recordings.
const labels=['晴天','七里香','稻香','夜曲','简单爱','青花瓷','江南','告白气球','安静','听妈妈的话']
export const player=()=>({source:'qq_music',sources:structuredClone(MUSIC_SOURCES),playing:false,muted:false,
  volume:5,volumeMax:11,volumeStep:1,currentIndex:0,results:[],favoriteIds:[],
  playlist:labels.map((title,i)=>({id:'demo-'+i,title,artist:title==='江南'?'林俊杰':'周杰伦'}))})
export function playback(m,name,a){
  const current=()=>m.playlist[m.currentIndex]
  const action=a.action
  const matches=()=>m.playlist.filter(t=>[t.title,t.artist,t.album,t.mood].some(field=>field?.includes(a.query)))
  switch(name){
    case 'music_state_query':
      return (m.playing?'正在播放':'已暂停')+current().title+'，'+m.sources.find(x=>x.id===m.source)?.label+'，音量'+m.volume+(m.muted?'，已静音':'')+'，收藏'+m.favoriteIds.length+'首'
    case 'music_source_control':
      m.source=a.source
      return '音源已切换至'+m.sources.find(x=>x.id===a.source).label
    case 'music_volume_control':{
      if(['mute','unmute'].includes(action))m.muted=action==='mute'
      else{
        if(action==='set'&&!Number.isFinite(a.volume))return
        const delta=(action==='increase'?1:-1)*(a.delta??1)
        m.volume=action==='set'?a.volume:Math.min(11,Math.max(0,m.volume+delta))
        m.muted=false
      }
      return m.muted?'媒体已静音':'媒体音量 '+m.volume
    }
    case 'music_search':
      m.results=matches()
      return m.results.map(t=>t.title).join('、')||'本地曲库未找到匹配歌曲'
    case 'music_favorite_control':{
      const ids=m.favoriteIds
      if(action==='next'||action==='previous'){
        if(!ids.length)return
        const i=ids.indexOf(current().id)
        const id=ids[i<0?0:(i+(action==='next'?1:-1)+ids.length)%ids.length]
        m.currentIndex=m.playlist.findIndex(t=>t.id===id)
        m.playing=true
        break
      }
      const song=a.query?matches()[0]:current()
      if(!song)return
      const add=action==='add'||(action!=='remove'&&!ids.includes(song.id))
      m.favoriteIds=ids.filter(id=>id!==song.id)
      if(add)m.favoriteIds.push(song.id)
      return (add?'已收藏':'已取消收藏')+song.title
    }
    case 'music_play':
      if(a.query){
        const song=matches()[0]
        if(!song)return
        m.currentIndex=m.playlist.indexOf(song)
      }
      m.playing=true
      break
    case 'music_next':case 'music_previous':
      m.currentIndex=(m.currentIndex+m.playlist.length+(name==='music_next'?1:-1))%m.playlist.length
      m.playing=true
      break
    case 'music_pause':m.playing=false;break
    case 'music_toggle_playback':m.playing=!m.playing;break
    default:return
  }
  return (m.playing?'正在播放':'已暂停')+current().title
}

export const cart=()=>({status:'idle',items:[],cartItems:[],total:0,order:null,preview:null,address:'青湾站取货点'})
function receipt(f){
  const items=structuredClone(f.cartItems)
  const subtotal=items.reduce((n,x)=>n+x.price*x.quantity,0)
  const deliveryFee=subtotal>=30?0:5
  return {items,subtotal,deliveryFee,total:subtotal+deliveryFee,address:f.address}
}
export function shop(f,a){
  if(a.action==='search'){
    f.items=menu.filter(p=>(!a.query||p.name.includes(a.query))&&(!a.category||p.category===a.category))
    f.status='selecting'
    return '已搜索本地菜单'
  }
  if(a.action==='cancel_order'){
    f.cartItems=[];f.order=null;f.preview=null;f.total=0;f.status='cancelled'
    return '订单已取消'
  }
  if(a.action==='confirm_order'){
    if(!a.confirmed||!f.preview||JSON.stringify(f.preview)!==JSON.stringify(receipt(f)))return
    f.order=f.preview;f.preview=null;f.cartItems=[];f.status='completed'
    return '已下单，共'+f.order.total+'元'
  }
  if(a.action==='add_to_cart'||a.action==='update_cart'){
    const item=menu.find(p=>p.id===a.itemId||(!a.itemId&&p.name===a.query))
    if(!item)return
    const quantity=a.quantity??1
    const index=f.cartItems.findIndex(p=>p.id===item.id)
    if(!Number.isSafeInteger(quantity)||quantity<0||(!quantity&&a.action==='add_to_cart'))return
    if(a.action==='update_cart'&&index<0)return
    if(!quantity)f.cartItems.splice(index,1)
    else if(index>=0)f.cartItems[index].quantity=a.action==='add_to_cart'?f.cartItems[index].quantity+quantity:quantity
    else f.cartItems.push({...item,lineId:item.id,quantity,options:a.options||{}})
    f.preview=null;f.order=null
    f.total=f.cartItems.length?receipt(f).total:0
    if(a.action==='update_cart'){f.status='cart_updated';return '已更新购物车'}
  }
  if(!f.cartItems.length)return
  if(a.address)f.address=a.address
  f.preview=receipt(f);f.total=f.preview.total;f.status='awaiting_confirm'
  return '请核对订单，总价'+f.total+'元'
}
