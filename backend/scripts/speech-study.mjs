import { mkdirSync,existsSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { createHash } from 'node:crypto'
import { DoubaoLink,asrExtension } from '../src/doubao.mjs'
import { digest } from '../src/contracts.mjs'
import { paired,stats } from '../src/quality.mjs'
import { Lab,phrase } from './lab.mjs'
import { stamp } from './build-id.mjs'
import { evidenceRoot } from './voice-corpus.mjs'

// Paired, counterbalanced sessions with the same bytes within each pair.
// All prompts and terms are fixed before the first connection.
export const tasks=[
  ['帮忙查一下青湾镇的天气。','青湾镇'],
  ['请把副驾的座椅通风打开。','副驾座椅通风'],
  ['导航去春晓花园。','春晓花园'],
  ['把风车广场加成途经点。','风车广场途经点'],
  ['就去河畔咖啡。','河畔咖啡'],
  ['去彩虹超市，中途在柳岸码头停一下。','彩虹超市柳岸码头'],
  ['改成高速优先。','高速优先'],
  ['查一下去青湾站的路程。','青湾站'],
  ['带我去青湾图书馆。','青湾图书馆'],
  ['把东岸充电站加入途经点。','东岸充电站途经点'],
  ['请打开后排的车窗。','后排车窗'],
  ['先去向阳小学，最后到月湖公园。','向阳小学月湖公园'],
  ['我想听一首安静的歌。','安静'],
  ['这条街的梧桐真好看。','梧桐'],
  ['不改路线，能不能讲一个笑话？','笑话'],
  ['麻烦先把音乐暂停。','音乐暂停']
]
const clean=x=>String(x||'').replace(/[\s\p{P}]/gu,'')
function score(text,phrase){
  const chars=[...clean(phrase)]
  for(const c of clean(text))if(chars[0]===c)chars.shift()
  return !chars.length
}
async function block(start,bias,rows){
  const group=tasks.slice(start,start+4)
  const lab=await Lab.open({makeLink:()=>new DoubaoLink({bias})})
  try{
    for(const [index,[text,terms]] of group.entries()){
      const outcome=await lab.ask(text)
      if(outcome.error)throw Error(outcome.error)
      rows[start+index][bias?'b':'a']={asr:outcome.asr,term:score(outcome.asr,terms),exact:clean(outcome.asr)===clean(text),
        firstAudio:outcome.firstAudio,ready:outcome.ready,hasAudio:outcome.peak>40,
        speechMs:lab.ride.journal.events.filter(x=>x.type==='asr.final').at(-1)?.speechMs}
    }
  }finally{await lab.close()}
}
export async function compare(name){
  if(!/^speech-[a-z0-9-]+$/.test(name))throw Error('bad_run_name')
  mkdirSync(evidenceRoot,{recursive:true})
  const file=join(evidenceRoot,name+'.json')
  if(existsSync(file))throw Error('existing_run')
  const rows=[]
  for(const [text,terms] of tasks){
    const pcm=await phrase(text)
    rows.push({text,terms,audioHash:createHash('sha256').update(pcm).digest('hex').slice(0,20),audioMs:Math.round(pcm.length/32)})
  }
  const job={...stamp(),termsHash:digest(tasks),vocabularyHash:digest(asrExtension()),rows,
    treatment:'火山语音会话 extension.asr.extra.enable_asr_twopass 与固定游戏热词',
    criteria:'忽略标点和空格，按顺序包含目标字。整句精确匹配另计。每组场景内共用实时会话，每四轮新开。'}
  const save=()=>writeFileSync(file,JSON.stringify(job,null,2))
  save()
  for(let i=0;i<tasks.length;i+=4){
    for(const bias of i%8?[true,false]:[false,true]){
      for(let attempt=0;attempt<4;attempt++){
        try{await block(i,bias,rows);break}
        catch(e){
          if(attempt===3||e.message!=='speech_provider_45000292')throw e
          await pause(65000)
        }
      }
      save()
      console.log(i,bias?'twopass':'base',rows.slice(i,i+4).filter(t=>t[bias?'b':'a'].term).length)
      await pause(3500)
    }
  }
  const diff=k=>paired(rows.map(r=>r.a[k]),rows.map(r=>r.b[k]))
  const latency=side=>Object.fromEntries(['firstAudio','ready','speechMs'].map(k=>[k,stats(rows.map(t=>t[side][k]))]))
  job.result={term:diff('term'),exact:diff('exact'),audio:diff('hasAudio'),a:latency('a'),b:latency('b')}
  save()
  console.log(JSON.stringify(job.result))
}
if(import.meta.main)await compare(process.argv[2]||'speech-terms')
