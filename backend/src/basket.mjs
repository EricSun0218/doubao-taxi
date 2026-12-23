import {executeFlashbuyTool} from '../vendor/qaa/examples/smart-cockpit/service/tools/flashbuy/execute.mjs'
import {FLASHBUY_CATALOG as menu} from '../vendor/qaa/examples/smart-cockpit/service/tools/flashbuy/catalog.mjs'
import {town} from './town.mjs'

// The ordering service stores an address. Only public game place names may
// cross the boundary to a model or to the dashboard.
const places=new Set(town.places.map(p=>p.name))
const destination='当前导航终点'
export const pickup='车内自取'
export const deliveryPlaceOf=record=>places.has(record?.address)?record.address:undefined
export function deliveryAddress(place,navigation,defaultAddress){
  if(place===pickup)return defaultAddress
  if(place===destination)place=navigation.status==='navigating'?navigation.destination:null
  return places.has(place)?place:undefined
}

// Both planning levels see the same complete catalog and cart operations.
const fields={
  view_cart:[],
  add_to_cart:['itemId','options','quantity','deliveryPlace'],
  update_cart:['itemId','options','lineId','quantity','deliveryPlace'],
  preview_order:['deliveryPlace'],cancel_order:[]
}
// The catalog is public game data. Prices including delivery depend on the
// current cart, so those still come from a live estimate or a real receipt.
const choices=menu.map(({id,name,price,options})=>
  id+' '+name+' '+price+'元 '+Object.entries(options).map(([k,v])=>k+'='+v.join('/')).join(' ')).join('\n')
export const menuTool={
  name:'view_menu',
  description:'查外卖种类、单价、规格或假设加一份后的费用时用。无参数，一次读所有餐食和饮品。price 为单价，withOne 为在原购物车上加一份后的试算，total 含配送，difference 为与原总价的差额。只询价直接看这里，不改购物车。',
  inputSchema:{type:'object',properties:{},required:[],additionalProperties:false},
  annotations:{readOnlyHint:true}
}
export function orderTool(tool){
  const {options}=tool.inputSchema.properties
  return {...tool,returnsReceipt:true,description:
    '本次要求实际加购时直接按 itemId 目录用 add_to_cart，填写数量和已指定的规格。update_cart 修改指定商品行的数量。'+
    '只有要查看已有订单、确认当前内容或区分商品行时才用 view_cart。加购和修改已返回含配送费的完整报价，无需事先查购物车或事后再次预览。'+
    '指定送达地点时同时填 deliveryPlace。只改送达地点或恢复失效报价用 preview_order。cancel_order 放弃未提交的整单。查看和取消只传 action。最终提交由语音助手处理。',
    inputSchema:{type:'object',required:['action'],additionalProperties:false,properties:{
      action:{type:'string',enum:Object.keys(fields)},
      deliveryPlace:{type:'string',enum:[...places,destination,pickup],description:'这份模拟订单的送达地点。按司机所指选择地图中的准确地名，可结合导航判断同音转写。指的是导航目的地时可选当前导航终点。不确定先澄清。省略则保留购物车原地点，新单默认车内自取。不修改导航。'},
      itemId:{type:'string',enum:menu.map(p=>p.id),description:'加购必填，修改时可指定唯一商品行。全部商品 id、名称、单价和可选规格如下。\n'+choices},
      options:{...options,description:'按商品 options 提供的取值填写司机指定的规格，未指定可省略。'},
      quantity:{type:'integer',minimum:0,description:'加购为正整数，默认一份。修改时必填目标数量，零表示移除该行。'},
      lineId:{type:'string',description:'仅 update_cart 可用，取自购物车中要修改的那一行。'}
    }}}
}
export function validOrderArgs(args){
  if(!args||!Object.hasOwn(fields,args.action))return false
  return Object.entries(args).every(([k,v])=>{
    if(k==='action')return typeof v==='string'
    if(!fields[args.action].includes(k))return false
    if(k==='options')return v&&typeof v==='object'&&!Array.isArray(v)&&Object.values(v).every(x=>typeof x==='string')
    if(k==='quantity')return Number.isSafeInteger(v)&&v>=(args.action==='update_cart'?0:1)
    return typeof v==='string'&&!!v.trim()
  })
}
export const fullMenu=()=>structuredClone(menu)
export const selectProduct=({itemId})=>menu.find(item=>item.id===itemId)
export function cartLine(args,cart){
  if(!Number.isSafeInteger(args.quantity))return
  const rows=cart.filter(row=>(!args.itemId||row.id===args.itemId)&&(!args.lineId||row.lineId===args.lineId)&&
    Object.entries(args.options||{}).every(([k,v])=>row.selectedOptions?.[k]===v))
  if(rows.length===1&&rows[0].lineId&&cart.filter(r=>r.lineId===rows[0].lineId).length===1)return rows[0]
}

export function validTotal(rows,item,quantity,replaced){
  const other=rows.reduce((sum,row)=>row===replaced?sum:sum+row.quantity*row.price,0)
  return Number.isSafeInteger(other+item.price*quantity)
}
// Use the service's own fee calculation on an isolated value. Reading a
// menu never creates a quote or changes the live cart, even during checkout.
function estimate(cartItems){
  const state={flashbuy:{cartItems}}
  const store={update(_id,_fields,apply){apply(state);return state}}
  return executeFlashbuyTool('flashbuy',{action:'preview_order'},{snapshot:()=>state,store}).data.preview.total
}
export function menuReceipt({cartItems,order}){
  const items=fullMenu()
  if(!order){
    const current=cartItems.length?estimate(cartItems):0
    for(const item of items){
      if(!validTotal(cartItems,item,1))continue
      const total=estimate([...cartItems,{...item,quantity:1}])
      item.withOne={total,difference:total-current}
    }
  }
  const listing=items.map(item=>item.name+' '+item.price+'元').join('、')
  const cartQuantity=cartItems.reduce((n,item)=>n+item.quantity,0)
  return {ok:true,status:'menu',cartChanged:false,cartQuantity,content:`只读菜单，购物车未变，现有${cartQuantity}份。${listing}。`,items}
}
export function basketSummary(b){
  const place=deliveryPlaceOf(b)
  const items=b.items.map(row=>[row.name,...Object.values(row.selectedOptions||{}),row.quantity+'份'].join(' ')).join('、')
  return items+'，含配送费共'+b.total+'元'+(place?'，送达地点'+place:'')+'。'
}
