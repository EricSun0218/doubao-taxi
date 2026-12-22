import * as T from 'three'

// The glints ride the sloped top edge of the glass. The opaque door trim
// hides them as the glass goes down, including when the door itself moves.
function glazing(pane){
  const bands=[],inside=pane.position.x>0?.003:-.003
  const strip=(bottom,width,slope)=>{
    const point=(y,k)=>[inside,y,bottom+slope*y+width*k]
    const a=point(.025,0),b=point(.025,1),c=point(.682,1),d=point(.682,0)
    bands.push(...a,...b,...d,...b,...c,...d)
  }
  // The upper horizontal edge has a separate piece of trim in the GLB.
  // Continue it down the diagonal edge in front of the passenger's head.
  if(!pane.name.includes('Rear')){
    const lip=new T.BufferGeometry()
    lip.setAttribute('position',new T.Float32BufferAttribute([
      inside,-.008,-.61,inside,-.008,-.599,inside,.69,-.095,inside,.69,-.084
    ],3))
    lip.setIndex([0,1,2,2,1,3])
    const rim=new T.Mesh(lip,new T.MeshBasicMaterial({color:0xb4eaff,side:T.DoubleSide}))
    rim.name='LeadingEdge'
    pane.add(rim)
  }
  strip(-.483,.082,.67)
  strip(-.372,.024,.67)
  strip(.31,.034,.39)
  const geo=new T.BufferGeometry()
  geo.setAttribute('position',new T.Float32BufferAttribute(bands,3))
  const sheen=new T.Mesh(geo,new T.MeshBasicMaterial({color:0xecfcff,opacity:.23,
    transparent:true,depthWrite:false,side:T.DoubleSide}))
  sheen.name='Reflection'
  pane.material.color.setHex(0x83caff)
  pane.material.opacity=.19
  pane.children[0].material=new T.MeshBasicMaterial({color:0xb4eaff})
  pane.add(sheen)
}

// The driver sees the front of their cushion, the passenger's bolster and
// the rear pair from between the seats. Each strip is one step of intensity.
function flow(seat,side,warm,driver,rear){
  const geometry=new T.BufferGeometry(),points=[],colors=[],index=[]
  const slices=20
  const color=new T.Color(),start=warm?0xff842c:0x13ccef,end=new T.Color(warm?0xffef98:0xbffcff)
  for(let line=0;line<3;line++){
    for(let i=0;i<=slices;i++){
      const t=i/slices,j=points.length/3
      const wave=warm?.009*Math.sin(t*Math.PI*3):-.043*t*t
      const width=.007*Math.sin(Math.PI*t)**.42
      const z=(driver?-.198:.086)+.044*line+wave
      const x=driver?.245+.033*t:.263+.016*t
      const y=driver?-.116+.134*t:.018+.226*t
      color.setHex(start).lerp(end,t)
      for(const edge of [-1,1]){
        if(rear)points.push(side*(.259+.03*line+wave+width*edge),y,.041+.05*t)
        else points.push(side*x,y,z+width*edge+(driver?0:.05*t))
        colors.push(...color.toArray())
      }
      if(i)index.push(j-2,j-1,j,j,j-1,j+1)
    }
  }
  geometry.setAttribute('position',new T.Float32BufferAttribute(points,3))
  geometry.setAttribute('color',new T.Float32BufferAttribute(colors,3))
  geometry.setIndex(index)
  const mat=new T.MeshBasicMaterial({vertexColors:true,transparent:true,side:T.DoubleSide,depthWrite:false})
  const mesh=new T.Mesh(geometry,mat)
  mesh.name=warm?'SeatHeat':'SeatAir'
  seat.add(mesh)
  return (level,now,calm,both)=>{
    mesh.visible=level>0
    if(!mesh.visible)return
    const t=calm?.5:(now*(warm?.00072:.00112))%1
    mesh.position.y=.075*t
    mesh.position.z=!rear&&both?(warm?.042:-.075):0
    mesh.position.y+=rear&&both?(warm?.075:-.075):0
    mat.opacity=.46+.54*Math.sin(Math.PI*t)
    geometry.setDrawRange(0,level*slices*6)
  }
}

export function comfortEffects(cab){
  // The model shares a single paint material across most parts. Tinting it
  // directly would heat the dashboard, upholstery and occupants together.
  function local(name){
    const obj=cab.getObjectByName(name)
    obj.material=obj.material.clone()
    return obj.material
  }
  for(const name of ['Left','Right','RearLeft','RearRight'])glazing(cab.getObjectByName('Window_'+name))
  const wheel=local(cab.getObjectByName('Steering').children.find(part=>part.material.name==='Paint').name)
  const seats=['Driver','Passenger','RearLeft','RearRight'].map((name,i)=>{
    const mesh=cab.getObjectByName('Seat_'+name),side=i%2?-1:1
    const seat=local(mesh.name),back=local('Backrest_'+name),grille=i<2&&local('Grille_'+name)
    const heat=flow(mesh,side,true,i===0,i>=2),cool=flow(mesh,side,false,i===0,i>=2)
    const key=name[0].toLowerCase()+name.slice(1)
    let red=0,blue=0
    return (v,now,dt,calm)=>{
      const h=v.seatHeating[key]||0,c=v.seatCooling[key]||0
      red=T.MathUtils.damp(red,h/3,6,dt)
      blue=T.MathUtils.damp(blue,c/3,6,dt)
      seat.emissive.setRGB(.72*red,.12*red+.32*blue,.54*blue)
      back.emissive.copy(seat.emissive).multiplyScalar(.8)
      if(grille){
        grille.emissive.setHex(!v.ac?0:v.acMode==='heat'?0xff662d:0x3eefff)
        grille.emissiveIntensity=(v.acFan||0)/6
      }
      heat(h,now,calm,h&&c)
      cool(c,now,calm,h&&c)
    }
  })
  return (v,now,dt,calm)=>{
    for(const update of seats)update(v,now,dt,calm)
    const amount=T.MathUtils.damp(wheel.emissive.r,(v.steeringWheelHeatLevel||0)*.32,6,dt)
    wheel.emissive.setRGB(amount,.13*amount,.01*amount)
  }
}
