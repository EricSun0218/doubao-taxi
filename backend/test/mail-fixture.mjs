// Exercises the real prompt, JSON parsing, addressing and tool paths offline.
export function mailFixture(calls=[]){
  return async request=>{
    const {messages}=request
    const input=JSON.parse(messages.at(-1).content)
    const history=messages.slice(1,-1)
    const stage=input.简历?'draft':input.阅读要求?'query':input.来信?'read':'receive'
    calls.push({stage,input,history,request})
    const value=stage==='receive'?{
      subject:'从驾驶位看智能座舱',
      body:'师傅您好！青湾出行正在招聘智能座舱产品经理。想听您讲讲司机什么时候希望语音助手保持安静。欢迎回信附上简历。'
    }:stage==='read'?{
      summary:'青湾出行 HR 正在招聘智能座舱产品经理，希望收到你的简历和对语音助手的观察。'
    }:stage==='query'?{summary:'信里没有提到截止日期。'}:
    {body:input.写作要求?.includes('精简')?'您好！我对岗位有兴趣，司机简历见附件。':
      history.length||input.已有草稿?'您好！我想把一线驾驶经验带到座舱团队。简历已附，期待交流。':
        '您好，感谢邀请。乘客提需求时，助手应该先听完再接话。我想和您聊聊这些观察，随信附上我的简历。'}
    return {message:{content:JSON.stringify(value)},usage:{prompt_tokens:100,completion_tokens:32}}
  }
}
