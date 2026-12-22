// Asset inspection only. Follow a sequence of centre-line segments on the right lane.
export function inspectRoute(nav, start, goal) {
  const id=s=>nav.places.find(p=>p.id===s).node
  const a=id(start), b=id(goal)
  const costs=nav.nodes.map(()=>Infinity),prev=[],seen=new Set()
  costs[a]=0
  for(;;){
    let u=-1
    for(let i=0;i<costs.length;i++)if(!seen.has(i)&&Number.isFinite(costs[i])&&(u<0||costs[i]<costs[u]))u=i
    if(u<0)throw Error('Disconnected: '+goal)
    if(u===b)break
    seen.add(u)
    for(const e of nav.edges){
      const v=e.a===u?e.b:e.b===u?e.a:-1
      if(v<0||seen.has(v))continue
      if(start==='start' && u===a && nav.nodes[v][1]>nav.nodes[u][1])continue
      if(costs[u]+e.length<costs[v]){prev[v]=u;costs[v]=costs[u]+e.length}
    }
  }
  const path=[]
  for(let j=b;j!=null;j=prev[j])path.unshift(nav.nodes[j])
  const simple=path.filter(([x,z],i)=>!i||i===path.length-1||
    (path[i-1][0]!==path[i+1][0] && path[i-1][1]!==path[i+1][1]))
  const dir=(a,b)=>[Math.sign(b[0]-a[0]),Math.sign(b[1]-a[1])]
  const add=(a,d,k)=>[a[0]+d[0]*k,a[1]+d[1]*k]
  const offset=([x,z])=>[-z,x]
  const lane=[],samples=[]
  for(let i=1;i<simple.length;i++){
    let a=simple[i-1],b=simple[i],d=dir(a,b),v=offset(d)
    if(i===1)lane.push(add(a,v,nav.laneOffset))
    if(i===simple.length-1){lane.push(add(b,v,nav.laneOffset));break}
    const next=dir(b,simple[i+1])
    const p=add(add(b,d,-5),v,nav.laneOffset),q=add(add(b,next,5),offset(next),nav.laneOffset)
    const c=add(add(b,v,nav.laneOffset),offset(next),nav.laneOffset)
    for(let t=0;t<=1;t+=1/16)lane.push(p.map((n,k)=>n*(1-t)**2+c[k]*2*t*(1-t)+q[k]*t*t))
  }
  let length=0
  for(let i=1;i<lane.length;i++){
    const [x,z]=lane[i-1],dx=lane[i][0]-x,dz=lane[i][1]-z
    const size=Math.hypot(dx,dz)
    samples.push({at:length,x,z,yaw:Math.atan2(dx,-dz),size,dx,dz})
    length+=size
  }
  function sample(u) {
    const t=length*Math.max(0,Math.min(1,u))
    const seg=samples.find(s=>s.at+s.size>=t)||samples.at(-1)
    const {x,z,yaw,at,size,dx,dz}=seg
    const f=(t-at)/size
    return {x:x+dx*f,z:z+dz*f,yaw}
  }
  return {path,lane,length,sample,metres:costs[b]}
}
