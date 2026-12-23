import {checkPolicy,fail,definitions,foregroundTool} from './contracts.mjs'
import {basketSummary,validOrderArgs,menuTool,deliveryPlaceOf} from './basket.mjs'

const tools=[...definitions.filter(tool=>!foregroundTool(tool)),menuTool]
const defined=value=>Object.fromEntries(Object.entries(value).filter(([,v])=>v!==undefined))
const line=({id,lineId,name,price,quantity,options,selectedOptions,shopName,eta,tag,category})=>
  defined({id,lineId,name,price,quantity,options,selectedOptions,shopName,eta,tag,category})

const isWrite=args=>!!args.action&&args.action!=='view_cart'
export function orderTools(ride){
  return {kind:'订单',tools,isWrite,dispatch(name,args,{taskId,signal,turn,isCurrent,delegated}){
    const work=ride.plans.goals.get(taskId)
    if(!work||work.access!=='local'||!turn||work.turn!==turn||turn.source!=='voice'||
      !(name===menuTool.name||name==='flashbuy'&&validOrderArgs(args)))
      return fail('no_permission','不在这次委托的权限内。')
    const blocked=checkPolicy(name,args)
    if(blocked)return blocked
    // Queue only the local cart mutation. Other cockpit commands can run
    // while the model is thinking. A new voice turn need not cancel work.
    const rev=work.rev
    const valid=()=>!ride.closed&&!signal.aborted&&isCurrent()&&ride.plans.isCurrent({id:taskId,rev})
    const stale=()=>fail('stale_turn','这项工作已过期。')
    const run=async()=>{
      if(!valid())return stale()
      const receipt=await ride.service.store.scope.run(valid,()=>ride.perform(name,args,turn))
      const quote=ride.permission
      if(!valid()){
        if(receipt.quoteId&&quote?.id===receipt.quoteId&&!quote.taskId)ride.expirePermission('stale_task')
        return stale()
      }
      if(receipt.quoteId){
        if(quote?.id!==receipt.quoteId||quote.taskId&&(quote.taskId!==taskId||quote.rev!==rev))return stale()
        if(!quote.taskId)Object.assign(quote,{taskId,rev})
      }
      ride.journal.record('order.result',{taskId,turn:turn.id,action:args.action??name,ok:receipt.ok,code:receipt.code,itemCount:receipt.items?.length})
      if(!receipt.ok)return receipt
      if(name===menuTool.name)return receipt
      const {cartItems,preview,order}=ride.snapshot().flashbuy
      const deliveryPlace=deliveryPlaceOf(preview??order)
      if(args.action==='view_cart'&&order)return defined({ok:true,status:'completed',cart:[],deliveryPlace,
        content:'购物车为空。已提交的模拟订单共'+order.total+'元，'+order.status+(deliveryPlace?'，送达地点'+deliveryPlace:'')+'。',
        order:{items:order.items.map(line),total:order.total,eta:order.eta,status:order.status}})
      // A read after a write in this execution may report its current
      // quote. Another task cannot borrow or renew that quote by reading.
      const ownQuote=!delegated&&args.action==='view_cart'&&quote?.taskId===taskId&&quote.rev===rev&&ride.currentQuote(quote.id)
      const content=receipt.content||(preview?basketSummary(preview):cartItems.map(p=>p.name+' '+p.quantity+'份').join('、')||'购物车为空。')
      return defined({ok:true,content,status:ownQuote?'awaiting_confirm':receipt.status||'cart',quoteId:ownQuote?quote.id:receipt.quoteId,
        cart:cartItems.map(line),subtotal:preview?.subtotal,total:preview?.total,deliveryFee:preview?.deliveryFee,deliveryPlace})
    }
    return ride.serial('flashbuy',run)
  }}
}
