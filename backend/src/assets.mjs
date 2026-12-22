import { readFile } from 'node:fs/promises'
import { laneFor } from './drive.mjs'
import { town } from './town.mjs'
import { tracks } from './music.mjs'

const files=new Map()
const register=(path,source,type)=>files.set(path,{url:new URL(source,import.meta.url),type})
register('/','../../web/public/index.html','text/html; charset=utf-8')
register('/taxi.css','../../web/public/taxi.css','text/css; charset=utf-8')
register('/taxi.js','../../web/public/taxi.js','text/javascript; charset=utf-8')
register('/capture.js','../../web/public/capture.js','text/javascript; charset=utf-8')
register('/playout.js','../../web/public/playout.js','text/javascript; charset=utf-8')
register('/ride-worker.js','../../web/public/ride-worker.js','text/javascript; charset=utf-8')
register('/assistant.png','../../web/public/assistant.png','image/png')
register('/favicon.svg','../../web/public/favicon.svg','image/svg+xml')
register('/credits','../../web/public/credits.txt','text/plain; charset=utf-8')
for(const model of ['Town','Cockpit','Traveler','Office','Aunt','Sedan','Van','Compact','Crossover','Player'])
  register('/models/'+model+'.glb','../../美术/模型/'+model+'.glb','model/gltf-binary')
// Ambient traffic follows the same right-hand lanes as the taxi. Place
// each circuit entirely on existing blocks (the river cuts one street).
export function trafficLoops(){
  const result=[]
  const X=[-224,-108,0,100,216,320],Z=[-222,-120,20,122,224]
  const connects=([x,z],[u,v])=>town.roads.some(({fromXZ:a,toXZ:b})=>
    (x===a[0]&&z===a[1]&&u===b[0]&&v===b[1])||(u===a[0]&&v===a[1]&&x===b[0]&&z===b[1]))
  for(let i=0;i<X.length-1;i++)for(let j=0;j<Z.length-1;j++){
    const a=X[i],b=X[i+1],c=Z[j],d=Z[j+1]
    const box=[[a,d],[a,c],[b,c],[b,d]]
    if(!box.every((p,k)=>connects(p,box[(k+1)%4])))continue
    const mid=[a,(c+d)*.5]
    result.push({block:i+'-'+j,lane:laneFor([mid,...box.slice(1),box[0],mid])})
  }
  return result
}
const mapData=Buffer.from(JSON.stringify({...town,traffic:trafficLoops()}))
for(const {id}of tracks)register('/music/'+id+'.ogg','../assets/audio/'+id+'.ogg','audio/ogg')

export async function assets(req,res){
  if(req.url==='/town'){
    res.setHeader('Content-Type','application/json')
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    res.end(mapData)
    return true
  }
  const file=files.get(req.url)
  if(!file)return false
  const body=await readFile(file.url)
  res.setHeader('Content-Type',file.type)
  res.setHeader('Content-Length',body.length)
  res.setHeader('Cross-Origin-Resource-Policy','same-origin')
  res.setHeader('Permissions-Policy','microphone=(self), camera=(), geolocation=(), payment=()')
  res.end(body)
  return true
}
