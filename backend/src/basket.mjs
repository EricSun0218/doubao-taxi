import {FLASHBUY_CATALOG as menu} from '../vendor/qaa/examples/smart-cockpit/service/tools/flashbuy/catalog.mjs'

const clean=s=>String(s||'').replace(/\s+/g,'').replaceAll('清乳','轻乳')
const aliases={奶茶:'茶',咖啡:'拿铁'}
const match=(name,q)=>name.includes(Object.hasOwn(aliases,q)?aliases[q]:q)

// Lookup cannot add a product. In particular, the reference service's
// first-item fallback is inappropriate for an unknown spoken product.
export function selectProduct(args,utterance,available){
  const query=clean(args.query),spoken=clean(utterance)
  const mentioned=menu.filter(p=>spoken.includes(p.name))
  const chosen=args.itemId&&menu.find(p=>p.id===args.itemId)
  if(args.itemId&&!chosen)return null
  const options=query?menu.filter(p=>match(p.name,query)||p.id===query):[]
  let item=chosen||options.length===1&&options[0]
  if(!item&&!query&&mentioned.length===1)item=mentioned[0]
  if(!item&&!query&&available.length===1&&/(就它|这个|这款|第一|第1)/.test(spoken))item=available[0]
  if(!item||mentioned.length&&!mentioned.some(p=>p.id===item.id)||
    query&&!options.some(p=>p.id===item.id))return null
  return item
}
// Updates must match exactly one line. Never let a missing quantity be
// interpreted as a removal or an unknown item silently update zero rows.
export function cartLine(args,utterance,cart){
  if(!Number.isInteger(args.quantity)||!cart.length)return null
  const spoken=clean(utterance)
  if(args.quantity===0){
    // In the service zero means deletion. A status query or a refusal is
    // not a requested change, even if a model supplied a valid item id.
    if(/(?:不要|别|不用|不想|先不|不要再)(?:再|给我|把它)?(?:移除|删|去掉|取消|清空|拿掉)|如果|假如|要是|还在(?:我的)?购物车|删掉了吗|移除了吗|怎么(?:移除|删除)|多少[杯份个]/.test(spoken))return null
    if(!args.itemId&&!args.query&&cart.length===1&&/^(?:请|麻烦|帮我)?(?:移除|删除|去掉|取消|清空)(?:它|这杯|这份|这一个|购物车)[。！!]*$/.test(spoken))return cart[0]
  }
  const item=selectProduct(args,utterance,cart)
  if(!item){
    if(!args.query&&!args.itemId&&cart.length===1&&/^(?:帮我|请|把它|这个|那个|数量|我要|麻烦)?(?:改成|改为|换成|调整到|设为|要|变成|改到)[一二两三四五六七八九十\d]+[份杯个](?:吧|好么|好吗)?[，。！？,.?!]*$/.test(clean(utterance)))return cart[0]
    return null
  }
  const rows=cart.filter(row=>row.id===item.id)
  return rows.length===1?rows[0]:null
}
export function searchArgs(args){
  const q=clean(args.query)
  const item=menu.find(p=>p.name===q)
  if(item)return {...args,query:item.name,category:item.category}
  if(Object.hasOwn(aliases,q))return {...args,query:aliases[q],category:'tea'}
  return args
}
export const productList=items=>items.map(item=>item.name+' '+item.price+'元').join('、')
export const basketSummary=b=>b.items.map(row=>row.name+' '+row.quantity+'份').join('、')+'，含配送费共'+b.total+'元。'
