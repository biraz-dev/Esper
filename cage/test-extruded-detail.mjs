import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');
const {Cage,Subdivision}=vm.runInNewContext(read('cage.js')+read('subdivision.js')+';({Cage,Subdivision})');
const face=(m,ci,fi)=>Cage.topology(m).surface.find(f=>f.ci===ci&&f.fi===fi);
const sub=(a,b)=>Cage.add(a,b,-1);

// Check for strict segment/triangle crossings. Shared edges, shared
// vertices, and coplanar neighbors are part of a valid surface.
function crosses(start,end,tri){
  const direction=sub(end,start),h=Cage.cross(direction,tri.v),det=Cage.dot(tri.u,h);
  if(Math.abs(det)<1e-14)return false;
  const rel=sub(start,tri.p[0]),q=Cage.cross(rel,tri.u);
  const a=Cage.dot(rel,h)/det,b=Cage.dot(direction,q)/det,t=Cage.dot(tri.v,q)/det;
  return a>1e-7&&b>1e-7&&a+b<1-1e-7&&t>1e-7&&t<1-1e-7;
}
function checkSurface(m){
  const p=Cage.pack(m),g=Subdivision.patches(p),tris=[];
  assert.equal(p.contacts.length,0);
  for(const quad of g.quads)for(const corners of [[0,1,2],[0,2,3]]){
    const ids=corners.map(i=>quad.ids[i]),p=ids.map(i=>g.vertices[i]);
    const lo=[0,1,2].map(k=>Math.min(...p.map(v=>v[k])));
    const hi=[0,1,2].map(k=>Math.max(...p.map(v=>v[k])));
    tris.push({ids,p,lo,hi,u:sub(p[1],p[0]),v:sub(p[2],p[0])});
  }
  tris.sort((a,b)=>a.lo[0]-b.lo[0]);
  tris.forEach((a,i)=>{
    for(let j=i+1;j<tris.length;j++){
      const b=tris[j];
      if(b.lo[0]>a.hi[0])break;
      if(b.lo[1]>a.hi[1]||b.hi[1]<a.lo[1]||b.lo[2]>a.hi[2]||b.hi[2]<a.lo[2])continue;
      if(a.ids.some(id=>b.ids.includes(id)))continue;
      for(let k=0;k<3;k++){
        assert.ok(!crosses(a.p[k],a.p[(k+1)%3],b)&&!crosses(b.p[k],b.p[(k+1)%3],a),
          'extruded skin must not intersect itself at '+a.ids+' and '+b.ids);
      }
    }
  });
}

for(const width of [.15,.25,.5,.75]){
  const m=Cage.box();
  Cage.inset(m,face(m,0,5),width);
  const source=face(m,1,5),layer=Cage.beginExtrusion(m,[source]);
  for(const c of layer.frame.corners)assert.ok(Cage.length(sub(c.dir,[0,0,1]))<1e-10);
  checkSurface(m);
  for(const d of [.04,.7]){
    for(const {cap,source,dir} of layer.frame.corners)m.verts[cap]=Cage.add(m.verts[source],dir,d);
    checkSurface(m);
  }
}
// Minimized from seed 473. Moving one shoulder makes the visible neighboring
// collar almost tangent to its coarse face normal. Sweep the onset of this
// bend and check the long pull that used to fold a wall back through itself.
let previousAngle=0;
for(const shift of [.015,.02,.025,.03,.035,.04,.045,.05,.22]){
  const m=Cage.box();Cage.inset(m,face(m,0,1),.6);Cage.inset(m,face(m,2,1),.15);
  for(const id of face(m,10,1).ids)m.verts[id]=Cage.add(m.verts[id],[shift,0,0]);
  delete m.frozen;
  const active=face(m,7,1),raw=Cage.normal(active.ids.map(id=>m.verts[id]));
  const layer=Cage.beginExtrusion(m,[active]),dir=layer.frame.corners[0].dir;
  const angle=Math.acos(Math.min(1,Cage.dot(dir,raw)))*180/Math.PI;
  if(shift<=.02)assert.ok(angle<.00001,'unbent source uses its cage normal');
  if(shift<=.05)assert.ok(Math.abs(angle-previousAngle)<3,'small bends have continuous extrusion directions');
  if(shift===.22)assert.ok(angle>15&&angle<45,'a grazing direction tilts toward the visible face');
  previousAngle=angle;
  for(const c of layer.frame.corners){
    const delta=sub(m.verts[c.cap],m.verts[c.source]);
    assert.ok(Cage.length(sub(delta,dir.map(v=>v*layer.distance)))<1e-8);
  }
  checkSurface(m);
}
// Two adjacent outer walls meet a surviving narrow collar at a single vertex.
// The ten-edit seed 237 reproducer has the same geometry at a concave bend.
const seed237=[
  ['inset',0,1,.25],['crease',6,7,.85],['loop',13,9],['crease',19,15,.14],
  ['region',9,5,3,0],['region',10,5,10,1],['region',5,2,4,2],['crease',1,0,.85],
  ['inset',14,0,.15],['region',10,2,20,5],
];
const bytes=read('index.html').match(/id="kernel"[^>]*>([^<]+)</)[1];
const wasm=new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(bytes,'base64'))).exports;
for(const backend of [undefined,wasm]){
  Subdivision.setKernel(backend);
  const seeded=Cage.box();
  for(const [op,a,b,c,d] of seed237){
    if(op==='inset')Cage.inset(seeded,face(seeded,a,b),c);
    if(op==='loop')Cage.split(seeded,{ids:[a,b]});
    if(op==='region')Cage.beginExtrusion(seeded,[face(seeded,a,b),face(seeded,c,d)]);
    if(op==='crease'){seeded.creases[Cage.key([a,b])]=c;delete seeded.frozen;}
  }
  checkSurface(seeded);
  for(const width of [.065,.08,.15]){
    const m=Cage.box();
    Cage.inset(m,face(m,0,0),width);
    const layer=Cage.beginExtrusion(m,[face(m,2,2),face(m,4,4)]);
    const reference=m.detail,rest=reference.restVertices;
    for(const distance of [layer.distance,.04,.3,1.4,.1,layer.distance]){
      const current=rest.slice();
      for(const {source,cap,dir} of layer.frame.corners){
        m.verts[cap]=Cage.add(m.verts[source],dir,distance);
        current[cap]=Cage.add(rest[source],dir,distance);
      }
      m.detail=layer.frame.detailAt(distance/layer.distance,current);
      checkSurface(m);
    }
  }
}
console.log('Inset collar extrusion, numeric distance, grazing normals and triangle intersection checks passed.');
