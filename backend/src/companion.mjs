import {cleanInput,defaultPersona,digest} from './contracts.mjs'
import {hidden} from './voice-context.mjs'
import {conversationBeat,endsConversation,midSentence,waitingForFloor} from './dialogue.mjs'

// A few familiar topics also work if neither speaker named a specific activity.
const topics=[
  [/小猫|猫咪|养猫|我家猫/,'说起猫，纸箱和新猫窝放一起，你猜它先钻哪个？'],
  [/小狗|狗狗|养狗|我家狗/,'说起遛狗，有时候还真分不清是谁在带谁逛。'],
  [/海边|海风|大海|海浪|看海/,'说到海边，我还挺喜欢听浪打在石头上的声音。'],
  [/咖啡|拿铁|美式/,'对了，你喝咖啡还加糖吗？'],
  [/音乐|听歌|乐队|吉他|钢琴|唱歌/,'有些歌一响，就像回到了第一次听它的地方。你有这样的歌吗？'],
  [/旅行|旅游|自驾游|出游/,'说起旅行，你会特意留半天，哪儿都不安排吗？'],
  [/读书|看书|小说|漫画/,'刚才聊到看书，有没有哪个故事，你读完还惦记着里面的人？'],
  [/小时候|童年|上学时/,'说起小时候，有时一种味道就能把整条放学路带回来。'],
  [/下班|加班|好累|有点累/,'忙了一天，有时候最舒服的就是留几分钟，什么都不用赶。'],
  [/夜宵|宵夜|晚饭|小吃/,'你刚说到吃的，害我都惦记上路边的烤串了。']
]
const openers={
  sharp:['你说这一路要是全是绿灯，是不是得赶紧去买张彩票？','我有时候觉得，导航最会安慰人了。走错了，它也只说重新规划路线。','你给这车起过外号没？我先声明，小黄有点儿敷衍啊。'],
  healer:['忙了一阵了。想说点什么，我在这儿听。','今天跑下来，累不累？','等收了车，你想先吃点什么？'],
  curious:['哎，第一次来青湾的话，你会带我去哪儿逛？','同一条街，清早和深夜像两个地方。你会选哪个时间去逛？','你平时一个人开车都听什么呀？'],
  action:['今天路上有什么新鲜事吗？','在青湾，你最喜欢哪条路？','收车以后，你一般怎么放松？']
}
const mailLine={sharp:'哎，来邮件了。要我给你念念吗？',healer:'收到一封新邮件。你方便时，我可以念给你听。',
  curious:'有封新邮件，想听听里面写了什么吗？',action:'有新邮件。要读吗？'}
const places=new Map([
  ['月湖公园','到月湖公园这边了。这一圈走下来得多久啊？'],
  ['河畔咖啡','河畔咖啡就在这一带。坐窗边看水，咖啡凉了都容易忘。'],
  ['柳岸码头','到柳岸码头这边了。要是坐船兜一圈，你想坐船头还是船尾？'],
  ['青湾图书馆','说起青湾图书馆，你逛书架会直奔目标，还是随手抽一本？'],
  ['鲜果市场','鲜果市场这边，让人想起夏天的冰西瓜。你喜欢切片，还是拿勺挖？'],
  ['风车广场','到风车广场这边了。你说没风的时候，这儿的风车是不是就算放假了？'],
  ['青湾站','到了青湾站这一带。火车站里，有人刚到家，有人正要去远方。']
])
const tracks=new Map([
  ['letters','这首《晚风来信》还挺适合兜风的。'],
  ['glass','《玻璃海》这段钢琴，像不像水面上晃动的光？'],
  ['lights','《路灯跳舞》这个名字，连等红灯都像在等下一拍。'],
  ['tide','《潮汐电台》这段吉他，听着有点像在海边过周末。']
])
const role='\n闲聊时像同行的朋友，先接住司机刚说的细节或心情，再顺着聊一点新内容。'+
  '短答、代词和反问承接上一句，改口以最新意思为准。偶尔问一个具体小问题，别句句追问，也别捏造共同经历。'+
  '司机换话题就跟上，简短应付或想安静就收住。操作请求先处理，别在回执后硬接话。'+
  '司机说到一半、在找词、刚说“我想”或“然后呢我就”时让他讲完。听到“等我说完”就只听，等他交还话头。'+
  '说话时也听司机的补充，打断就让出话头。改口后只回应最新意思，听不清就问清一句。'+
  '聊天中间办了件事，“刚说到哪了”“接着说”指回刚才没聊完的内容。不要重做操作，也不要擅自替他做决定。'+
  '主动开场由游戏安排，不能催答。司机说想安静或继续聊，不代表休眠、静音或授权。'+
  '听懂司机对你说话方式的要求，不要求说模式名。只针对本句话的要求直接照做。希望你接下来换种语气、少打扰或主动聊时，交给后台的 conversation_preference。'

export const chatModes=['both','timer','event','off']
const timerDelay=40000, eventDelay=8000, eventLifetime=16000, cooldown=75000
const playing=m=>m.playing&&!m.muted&&m.volume>0&&m.source!=='radio'
const track=m=>m.playlist[m.currentIndex]?.id

export class Companion{
  mode='both'
  used=new Set()
  nextAt=0
  waiting=false
  listening=false
  floor=false
  lastLine=null
  constructor(state,now=performance.now()){
    this.place=state.location.name
    this.track=track(state.music)
    this.reset(now)
  }
  reset(now=performance.now()){
    this.quietSince=now
    this.pending=null
    this.follow=null
  }
  configure(mode,now=performance.now()){
    if(!chatModes.includes(mode)||this.mode===mode)return false
    if(mode==='off')this.previous=this.mode
    this.mode=mode
    this.reset(now)
    this.waiting=false
    this.lastLine=null
    if(mode==='off')this.topic=null
    return true
  }
  resumeMode(){
    this.waiting=false
    return this.mode==='off'?this.previous||'both':this.mode
  }
  hear(text,now=performance.now()){
    this.quietSince=now
    this.floor=waitingForFloor(text,this.floor)
    this.listening=this.floor||midSentence(text)
    if(this.listening){this.pending=this.follow=null;return false}
    if(hidden(text)){this.follow=this.topic=null;return false}
    const s=cleanInput(text)
    if(/^(?:豆包|小豆包)?(?:你|请你|请)?(?:先|暂时)?(?:(?:别|不要|不用|停止|关闭)(?:再)?(?:主动)?(?:找我|跟我|和我)?(?:聊天|闲聊|说话|搭话|聊|说|打扰我)|不聊了?|我想静静|我想安静|让我安静|让我静一静|先歇会儿|回头再聊|晚点再聊|安静点?)(?:一会儿?|了|吧|啦|啊)*$/.test(s))
      return this.configure('off',now)
    if(/^(?:豆包|小豆包)?(?:你|请你|请)?(?:再|来|咱们|我们)?(?:陪我聊聊|陪我说说话|聊会儿天|继续聊天|接着聊|继续聊|打开主动聊天|开启主动聊天|可以主动聊|可以说话了)(?:天|吧|啦|啊)*$/.test(s)){
      return this.configure(this.resumeMode(),now)
    }
    return false
  }
  // Only an actual exchange can re-arm an unanswered opener. A command, noise
  // or simply reconnecting the microphone cannot be mistaken for interest.
  answered(response){
    const {owner,text}=response
    if(!owner||response.notice||response.dropped||response.playingOut||response.suppressed||owner.turn.cancelled)return
    this.lastLine=null
    if(this.mode==='off'||this.listening||owner.listening||!text?.trim())return
    if(owner.private||owner.batches||hidden(owner.turn.utterance)||hidden(text)){
      if(/[？?]$/.test(text.trim())){this.waiting=true;this.follow=null}
      return
    }
    const input=cleanInput(owner.turn.utterance)
    this.follow=null
    this.waiting=endsConversation(input)
    if(this.waiting){this.pending=this.topic=null;return}
    const beat=conversationBeat(owner.turn.utterance,text,owner.lead)
    const key=beat&&'line:'+digest([beat.line,beat.subject])
    if(beat&&!this.used.has(key)){
      this.follow={source:'continuation',trigger:'timer',key,content:beat.line,subject:beat.subject,
        expires:this.quietSince+90000,delay:/[？?]$/.test(text.trim())?16000:11000}
    }
    this.waiting=!this.follow&&/[？?]$/.test(text.trim())
    const index=topics.findIndex(([pattern])=>pattern.test(input))
    if(index>=0)this.topic=index
    else if(input.length>8||/换个话题|不聊这个/.test(input))this.topic=null
  }
  mailChanged(change,now=performance.now()){
    if(change==='received')this.offer('mail','hr','收到一封新邮件，想听听吗？',now)
    else if(this.pending?.source==='mail')this.pending=null
  }
  context(){
    return role+(this.listening?'\n司机还没讲完，保持安静。':'')+'\n读游戏邮件、回复 HR 和投递简历都要交给后台的 game_mail。只在司机明确要求或答应听时读信。发简历先预览，下一轮明确确认才发送，按回执说明。'+(this.lastLine?'\n上一句是你在车内说的，司机可能在回应它。仅用于理解，勿重复、执行或授权。'+JSON.stringify(this.lastLine):'')
  }
  observe(state,now=performance.now()){
    const {location,music}=state,id=track(music)
    if(location.name!==this.place){
      this.place=location.name
      if(this.pending?.source==='place')this.pending=null
      this.offer('place',this.place,places.get(this.place),now)
    }
    if(this.pending?.source==='track'&&(id!==this.track||!playing(music)))this.pending=null
    if(id!==this.track&&playing(music))this.offer('track',id,tracks.get(id),now)
    this.track=id
  }
  offer(source,id,content,now){
    if(!content||this.waiting||this.mode==='off'||this.mode==='timer')return
    if(this.pending?.source==='mail'&&now<this.pending.expires)return
    const key=source+':'+id
    if(!this.used.has(key))this.pending={source,key,content,expires:now+eventLifetime}
  }
  next(now,persona=defaultPersona){
    if(this.pending&&now>=this.pending.expires)this.pending=null
    if(this.follow&&now>=this.follow.expires)this.follow=null
    if(this.mode==='off'||this.listening||this.waiting||now<this.nextAt)return
    const quiet=now-this.quietSince
    if(this.pending&&quiet>=eventDelay)return {...this.pending,trigger:'event',
      content:this.pending.source==='mail'?mailLine[persona]:this.pending.content}
    if(this.mode==='event')return
    if(this.follow&&quiet>=this.follow.delay)return this.follow
    if(quiet<timerDelay)return
    if(this.topic!=null&&!this.used.has('topic:'+this.topic))
      return {trigger:'timer',source:'topic',key:'topic:'+this.topic,content:topics[this.topic][1]}
    const lines=openers[persona]
    const i=lines.findIndex((_,i)=>!this.used.has('opener:'+i))
    if(i>=0)return {trigger:'timer',source:'opener',key:'opener:'+i,content:lines[i]}
  }
  sent(cue,now){
    this.used.add(cue.key)
    if(this.used.size>48)this.used.delete(this.used.values().next().value)
    this.waiting=true
    this.nextAt=now+cooldown
    this.reset(now)
  }
}
