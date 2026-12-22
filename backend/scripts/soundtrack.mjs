import { spawnSync } from 'node:child_process'
import { mkdirSync,statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { tracks } from '../src/music.mjs'

// Original 16-bar game arrangements. Voices are synthesized here, including
// percussion; the renderer uses no samples, downloaded stems or song files.
const rate=44100, tau=Math.PI*2
const midi=n=>440*Math.pow(2,(n-69)/12)
const program=[
  {bpm:88,seed:433,swing:.052,keys:'tines',lead:'vibe',
    chords:[[39,55,58,62,65],[36,51,55,58,62],[41,56,60,63,67],[34,53,56,60,62],
      [32,55,58,60,63],[43,53,56,58,62],[36,51,55,58,62],[34,53,56,60,62]],
    melody:[[.5,70,1.1],[1.85,74,.58],[2.5,77,.42],[3.45,75,1.35],[5.2,70,.55],[6,67,1.5],
      [8.4,68,.85],[9.48,72,.43],[10,75,1.6],[12.53,74,.66],[13.5,72,1.35],[15.5,65,.5],
      [16,67,1.25],[17.55,70,.45],[18,72,.48],[19.56,75,1.37],[21,74,.9],[22.5,70,.68],[24,67,2.2],[27.5,63,.6],[28.6,65,2.45]]},
  {bpm:72,seed:573,swing:.008,keys:'felt',lead:'glass',
    chords:[[38,54,57,61,64],[42,52,57,61,66],[43,54,57,59,62],[40,55,59,62,66],
      [35,54,57,61,62],[31,50,54,59,61],[38,52,54,57,61],[33,52,55,59,62]],
    melody:[[.5,76,1.6],[2.5,73,1.4],[4,69,2.1],[7.4,64,.5],[8,66,2.2],[10.7,71,.84],[12,74,2.4],
      [16,78,1.35],[17.55,76,.7],[18.5,74,1.3],[20.5,71,2.3],[23,66,.8],[24.5,69,1.3],[26,73,.8],[28,71,2],[30.5,69,1.1]]},
  {bpm:106,seed:1107,swing:.066,keys:'pluck',lead:'tines',
    chords:[[41,57,60,64,67],[40,55,59,62,67],[38,53,57,60,64],[36,52,55,59,62],
      [34,53,57,60,62],[33,52,55,58,61],[38,53,57,60,64],[43,53,57,59,64]],
    melody:[[.06,69,.7],[1.5,72,.41],[2,76,.3],[2.55,79,.66],[3.5,76,.72],[5,74,.46],[5.5,71,.68],[7,67,.45],
      [8.5,65,.63],[9.5,69,.4],[10,72,.61],[11.5,76,.58],[12.5,74,.55],[14,67,.62],[16,65,.41],[16.5,69,1],
      [18,72,.49],[19,74,.43],[19.5,72,.38],[20,70,1.25],[22,69,.3],[23.6,64,.41],[24,65,1.15],[26,69,.36],[27,72,.59],[28.5,71,.55],[30,67,.65]]},
  {bpm:97,seed:167,swing:.025,keys:'guitar',lead:'flute',
    chords:[[36,52,55,59,62],[33,52,55,59,60],[38,53,57,60,64],[43,53,57,59,64],
      [40,55,59,62,67],[33,52,55,58,61],[38,53,57,60,64],[43,53,57,59,62]],
    melody:[[1,72,1.7],[3,76,.48],[3.55,74,.34],[4,72,1.04],[5.5,69,1.4],[8.55,69,.65],[9.55,72,1.2],[11,76,.46],[12,74,1.8],
      [14,71,.59],[16.5,67,1.1],[18,71,.45],[18.55,74,.62],[19.5,76,.75],[21,73,1.65],[23,69,.45],[24.5,65,.6],[25.5,69,1.25],[27.5,72,.48],[28.5,71,1.48],[31,67,.72]]}
]
const folder=fileURLToPath(new URL('../assets/audio/',import.meta.url))
function render(spec,k){
  const beat=60/spec.bpm,frames=Math.round(64*beat*rate)
  const channels=[new Float32Array(frames),new Float32Array(frames)]
  let state=spec.seed
  const rand=()=>((state=(Math.imul(1664525,state)+1013904223)>>>0)/4294967296)
  function voice(kind,start,note,beats,gain,pan=0){
    const root=Math.round(start*beat*rate),duration=beat*beats
    const decay=kind==='bass'?.12:kind==='flute'?.18:.6
    const left=Math.sqrt(.5-.5*pan)*gain,right=Math.sqrt(.5+.5*pan)*gain
    const hz=midi(note),step=tau*hz/rate
    const attack=kind==='flute'?.072:kind==='glass'?.018:.004
    const count=Math.round((duration+decay)*rate)
    let low=0,last=0
    for(let i=0;i<count;i++){
      const t=i/rate,x=i*step
      const a=Math.min(1,t/attack)
      const envelope=a*(t<duration?1:Math.exp(-7*(t-duration)/decay))
      const noise=rand()*2-1
      let y
      if(kind==='bass'){
        y=(Math.sin(x+.26*Math.exp(-18*t)*Math.sin(2*x))+.35*Math.sin(2*x)+.09*Math.sin(3*x))*Math.exp(-1.9*t)
      }else if(kind==='tines'){
        y=(Math.sin(x+.92*Math.exp(-8*t)*Math.sin(2*x))+.23*Math.sin(2.002*x)+.08*Math.sin(3.99*x)*Math.exp(-8*t))*Math.exp(-2.1*t)
      }else if(kind==='felt'||kind==='guitar'||kind==='pluck'){
        const bright=kind==='guitar'?.33:kind==='pluck'?.43:.18
        const h=Math.exp(-4*t)
        y=(Math.sin(x)+.86*Math.sin(x*1.0017)+.31*Math.sin(2.001*x)+bright*h*(Math.sin(3.002*x)+.7*Math.sin(4.01*x)+.5*Math.sin(5*x)))*.56
        y=(y+noise*.025*Math.exp(-60*t))*Math.exp(-(kind==='felt'?1.65:3.8)*t)
      }else if(kind==='flute'){
        const phase=x+.08*Math.sin(32*t)*Math.min(1,t*4)
        low+=.15*(noise-low)
        y=(Math.sin(phase)+.13*Math.sin(phase*2)+.06*low)*Math.exp(-1.45*t)
      }else if(kind==='vibe'||kind==='glass'){
        const ring=kind==='glass'?2.01:3.996
        y=(Math.sin(x)+.16*Math.exp(-6*t)*Math.sin(ring*x)+.13*Math.sin(x*1.004))*(.92+.08*Math.sin(29*t))*Math.exp(-2*t)
      }else if(kind==='kick'){
        y=(Math.sin(tau*(49*t+1.85*(1-Math.exp(-39*t))))+.13*noise*Math.exp(-135*t))*Math.exp(-12*t)
      }else if(kind==='brush'){
        low+=.32*(noise-low)
        y=(low+.15*Math.sin(tau*184*t)*Math.exp(-28*t))*Math.exp(-18*t)
      }else{
        low+=.45*(noise-low)
        y=(noise-low)*Math.exp(-53*t)
      }
      const index=(root+i)%frames
      channels[0][index]+=envelope*y*left
      channels[1][index]+=envelope*y*right
      last=y
    }
  }
  for(let bar=0;bar<16;bar++){
    const n=bar*4,[bass,...voicing]=spec.chords[bar%8]
    const swing=spec.swing
    const beatPattern=[[[0,2.3],[3.5,.45]],[[0,3.5]],[[.01,.67],[1.54,.42],[2.6,.54],[3.6,.33]],[[0,1.08],[1.52,.58],[2.52,.45],[3.49,.5]]][k]
    for(const [off,len] of beatPattern){
      for(const [i,v] of voicing.entries()){
        voice(spec.keys,n+off+i*.009,v,len,(.070+rand()*.012)*(off? .82:1),-.43+i*.22)
      }
    }
    const pedal=bass<34?bass+12:bass
    voice('bass',n,pedal,k===1?2.7:1.1,k===1?.108:.18)
    if(k!==1){
      voice('bass',n+2+swing,pedal+(bar%4===3?12:7),.56,.132)
      if(bar%2||k===2)voice('bass',n+3.47,pedal+12,.32,.082)
    }
    if(k===1||bar>7)for(const [i,off]of [0,1.5,2.5,3.5].entries())
      voice(k===1?'felt':'pluck',n+off+swing,voicing[(bar+i)%4]+12,.6,.038,Math.sin(bar+i)*.61)
    if(k!==1||bar>=8){
      const factor=k===1?.38:1
      for(const at of (k===2?[0,1.5,2.5]:[0,2.5]))voice('kick',n+at,38,.25,.225*factor)
      for(const at of [1,3])voice('brush',n+at+.012,40,.22,.145*factor,.13)
      for(let i=0;i<8;i++)voice('hat',n+i*.5+(i%2?swing:0)+rand()*.014,56,.08,(i%2?.041:.027)*factor,-.22)
    }
  }
  for(let pass=0;pass<2;pass++)for(const [j,[at,note,dur]]of spec.melody.entries()){
    if(pass&&j%8===0)continue
    voice(spec.lead,pass*32+at,note,dur,.093+rand()*.022,.1)
    if(pass&&j%4===2)voice('glass',pass*32+at+.75,note+12,.56,.028,-.41)
  }
  const out=new Float32Array(frames*2)
  let peak=0
  for(let c=0;c<2;c++){
    const taps=[.031,.061,.101,.139,.197,.239,.356,.443,.582,.798].map((t,i)=>[Math.round((t+c*(i%3+1)*.00193)*rate),.071*Math.exp(-2.4*t)*(i%3===0?-1:1)])
    for(let i=0;i<frames;i++){
      let mix=channels[c][i]
      for(const [delay,g]of taps)mix+=g*channels[1-c][(i+frames-delay)%frames]
      const y=Math.tanh(2.2*mix)
      peak=Math.max(peak,Math.abs(y))
      out[2*i+c]=y
    }
  }
  for(let i=0;i<out.length;i++)out[i]*=.81/peak
  const path=join(folder,tracks[k].id+'.ogg')
  const result=spawnSync('ffmpeg',['-loglevel','error','-y','-f','f32le','-ar','44100','-ac','2','-i','pipe:0','-c:a','libvorbis','-q:a','5',
    '-metadata','title='+tracks[k].title,'-metadata','artist='+tracks[k].artist,path],{input:Buffer.from(out.buffer),windowsHide:true})
  if(result.status!==0)throw Error('encode_audio')
  console.log(tracks[k].title,Math.round(frames/rate)+'s',statSync(path).size)
}
if(import.meta.main){
  mkdirSync(folder,{recursive:true})
  for(const [k,spec]of program.entries())render(spec,k)
}
