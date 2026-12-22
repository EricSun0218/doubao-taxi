// World X maps east, Z maps south. Lengths are in metres.
export function drawMap(ctx, nav, { route = [], pose, destination, detail = false, northUp = false, height, labels = true } = {}) {
  const W = ctx.canvas.width, H = height ?? ctx.canvas.height
  const scale = detail ? W / 445 : Math.min(W / 670, H / 510)
  const p = detail ? pose : { x:48,z:1, yaw:0 }
  const [cx,cy] = [W/2, H * (detail && !northUp ? .716 : .50)]
  const angle = northUp ? 0 : -p.yaw, c = Math.cos(angle), s = Math.sin(angle)
  const project = ([x,z]) => [cx+scale*((x-p.x)*c-(z-p.z)*s),cy+scale*((x-p.x)*s+(z-p.z)*c)]
  ctx.save()
  ctx.beginPath()
  ctx.rect(0,0,W,H)
  ctx.clip()
  ctx.fillStyle = detail ? '#d8dcef' : '#dbedce'
  ctx.fillRect(0,0,W,H)
  ctx.lineJoin = ctx.lineCap = 'round'
  const path = (pts, stroke, width, fill) => {
    ctx.beginPath()
    for (const pt of pts) ctx.lineTo(...project(pt))
    if (fill) {ctx.closePath();ctx.fillStyle=fill;ctx.fill()}
    if (stroke) {ctx.strokeStyle=stroke;ctx.lineWidth=scale*width;ctx.stroke()}
  }
  const box = (x,y,w,h,col) => path([[x,y],[x+w,y],[x+w,y+h],[x,y+h]], null,0,col)
  const dot = (pos,r,col) => {
    ctx.beginPath();ctx.arc(...project(pos),r*scale,0,Math.PI*2);ctx.fillStyle=col;ctx.fill()
  }
  const text = (v,x,y,font,color,halo=0) => {
    ctx.textAlign='center';ctx.textBaseline='middle'
    ctx.font='bold '+font+'px "Microsoft YaHei",sans-serif'
    if(halo){ctx.lineWidth=halo;ctx.strokeStyle='#fcfbfa';ctx.strokeText(v,x,y)}
    ctx.fillStyle=color;ctx.fillText(v,x,y)
  }
  const [x0,z0,x1,z1]=nav.bounds
  box(x0,z0,x1-x0,z1-z0,'#d8dcef')
  const [l,r]=nav.river
  box(l-38,-600,r-l+76,1200,'#ade09d')
  box(l,-600,r-l,1200,'#75ccef')
  box(15,-120,85,140,'#86d36f')
  box(0,20,100,102,'#abe099')
  const [px,pz,rx,rz]=nav.pond
  ctx.beginPath();ctx.ellipse(...project([px,pz]),rx*scale,rz*scale,angle,0,Math.PI*2)
  ctx.lineWidth=3*scale;ctx.strokeStyle='#f3f1cc';ctx.stroke()
  ctx.fillStyle='#6ac5e8';ctx.fill()
  if (!detail) {
    for(const f of nav.footprints||[]) box(f[0]-f[2]/2,f[1]-f[3]/2,f[2],f[3],'#ebecf8')
    for(let i=0;i<14;i++) for(const a of [-13,7])box(a,3-8.45*i,6,6,'#efb4a2')
    box(271,-110,20,120,'#b9bdcd')
    for(let a=-109;a<9;a+=4)box(273,a,16,2,'#faf8ee')
    box(-196,-197,60,18,'#f3a793')
    box(-195,-75,23,54,'#fffbf5')
    box(242,-81,23,58,'#89ace4')
    for(let i=0;i<2;i++)path([[-183,-151],[-149,-151]],i?'#bddd8a':'#ffab84',i?13:21)
  }
  for(const road of nav.roads) path([road.fromXZ,road.toXZ],'#ffffff',detail?13:7.2)
  for(const road of nav.roads.filter(r=>r.bridge)){
    const z=road.fromXZ[1]
    for(const k of [-1,1])path([[l-3,z+k*4.6],[r+3,z+k*4.6]],'#ffebbc',2.2)
  }
  if(route.length){
    path(route,'#f8faff',detail?13:8)
    path(route,'#205fff',detail?10:5.5)
  }
  if(!detail && labels){
    const names = [[-166,-222,'朝阳路'],[-52,-120,'学府路'],[-59,20,'长乐路'],[-50,122,'花园路'],[52,224,'南风路']]
    for(const [x,z,name] of names)text(name,...project([x,z]),7.2*scale,'#626984',2*scale)
    for(const [x,name] of [[-224,'西环路'],[-108,'梧桐路'],[0,'彩虹街'],[100,'河西路'],[216,'站前路'],[320,'东环路']]){
      for(let i=0;i<3;i++)text(name[i],...project([x,144+i*10]),7.2*scale,'#5b637f',2*scale)
    }
    for(const [i,v] of [...'青湾河'].entries())text(v,...project([158,66+i*18]),11*scale,'#2e719f')
  }
  const offsets={school:[-166,-170],hospital:[-166,-49],station:[264,-53],park:[54,-56],wharf:[132,114],
    house:[-53,181],garden:[267,177],flat:[-54,72],library:[-54,-178],cafe:[48,-172],
    market:[-166,75],square:[50,73],hotel:[266,74],charge:[268,-182],shop:[-46,-41],start:[-46,41]}
  const hits=[]
  for(const place of nav.places){
    const chosen=place.id===destination
    if(detail&&!chosen)continue
    const pos=place.road
    if(!detail&&labels){
      const center=offsets[place.id]||place.entrance
      const [x,y]=project(center)
      const color=chosen?'#1461ef':place.id==='start'?'#e54c42':'#434869'
      if(place.id==='start'&&pose&&destination!=='start')continue
      path([pos,center],color,.84)
      const a=scale*(place.name.length*5.6+4)
      hits.push({x,y,a,id:place.id})
      ctx.fillStyle=chosen?'#1d5cec':'#fffefd'
      ctx.beginPath();ctx.roundRect(x-a,y-scale*9,a*2,scale*18,scale*6);ctx.fill()
      text(place.name,x,y+.32*scale,10.1*scale,chosen?'#ffffff':color)
    }
    if(labels||chosen){
      dot(pos,chosen?6.9:4.4,'white')
      dot(pos,chosen?4.8:3.15,chosen?'#f45142':'#6569ac')
    }
  }
  if(pose){
    ctx.save();ctx.translate(...project([pose.x,pose.z]));ctx.rotate(pose.yaw+angle)
    const k=scale*(detail?19:11)
    ctx.beginPath();ctx.moveTo(0,-k*1.5);ctx.lineTo(k,k);ctx.lineTo(0,k*.6);ctx.lineTo(-k,k);ctx.closePath()
    ctx.lineWidth=k*.21;ctx.strokeStyle='white';ctx.stroke();ctx.fillStyle='#ff4035';ctx.fill()
    ctx.beginPath();ctx.moveTo(0,-k*1.5);ctx.lineTo(k,k);ctx.lineTo(0,k*.6);ctx.fillStyle='#d6292b';ctx.fill();ctx.restore()
  }
  if(!detail&&labels){
    const [x,z]=project([353,-183])
    text('北',x,z-24*scale,11*scale,'#41496e')
    path([[353,-199],[360,-176],[353,-181],[346,-176]],null,0,'#495070')
    path([[353,-199],[353,-181],[346,-176]],null,0,'#fff')
    path([[-224,239],[-224,245],[-124,245],[-124,239]],'#4c5675',1.9)
    path([[-174,242],[-174,245]],'#4c5675',1.8)
    text('100 米',...project([-101,244]),8*scale,'#4c5675')
  }
  ctx.restore()
  project.hit=(u,v)=>hits.find(({x,y,a})=>Math.abs(x-u)<=a&&Math.abs(y-v)<=scale*9)?.id
  return project
}
