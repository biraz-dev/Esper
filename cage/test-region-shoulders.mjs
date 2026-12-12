// Exercise the sampled skin and settled field on an interior two-face panel.
import assert from 'node:assert/strict';
import {closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import vm from 'node:vm';
const read=name=>readFileSync(new URL(name,import.meta.url),'utf8');
const source=read('cage.js')+read('subdivision.js')+read('project-file.js')+';({Cage,Subdivision,CageProject})';
const {Cage:C,Subdivision:S,CageProject:P}=vm.runInNewContext(source),reference=vm.runInNewContext(source);
const bytes=Buffer.from(read('index.html').match(/id="kernel"[^>]*>([^<]+)</)[1],'base64');
const wasm=new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
C.setKernel(wasm);S.setKernel(wasm);
// Pass --native-project /path/to/project_samples to verify the serialized
// boundary and inherited tangent stream against the native project evaluator.
const nativeOption=process.argv.indexOf('--native-project');
const nativeExample=nativeOption<0?null:process.argv[nativeOption+1];
if(nativeOption>=0&&!nativeExample)throw Error('Supply the path to the project_samples executable.');
const temp=nativeExample?mkdtempSync(join(tmpdir(),'esper-native-shoulders-')):null;
if(temp)process.once('exit',()=>rmSync(temp,{recursive:true,force:true}));
const workspace={preset:'box',show:true,onSurface:true,material:1,camera:{yaw:0,pitch:0,span:4,target:[0,0,0]}};
let nativeCases=0;
function verifyNative(m){
  if(!nativeExample)return;
  const file=join(temp,'sheared.esper');
  writeFileSync(file,P.write(m,workspace,'face',[],null));
  const output=join(temp,'native-samples.bin'),fd=openSync(output,'w');
  try{execFileSync(nativeExample,[file,'--live'],{stdio:['ignore',fd,'inherit']});}
  finally{closeSync(fd);}
  const bytes=readFileSync(output);
  const {data,triangles,pairs}=S.samples(C.pack(m)),positionEnd=triangles*10,tangentStart=positionEnd+2*pairs;
  assert.equal(bytes.length,4*(data.length-2*pairs),'native triangle and tangent stream lengths');
  const words=new Uint32Array(data.buffer,data.byteOffset,data.length);
  for(let i=0;i<positionEnd;i++)assert.equal(bytes.readUInt32LE(4*i),words[i],'triangle owner and position bits');
  for(let i=tangentStart;i<data.length;i++)assert.equal(bytes.readUInt32LE(4*(i-2*pairs)),data[i],'every inherited tangent word');
  nativeCases++;
}
function slab(width,overlap=false){
  const m={verts:[],cells:[],creases:{},blend:.24};
  for(let z=0;z<2;z++)for(let y=0;y<4;y++)for(let x=0;x<5;x++)
    m.verts.push([(x-2)*.85,(y-1.5)*.85,(z-.5)*.8]);
  for(let i=0;i<12;i++){
    const origin=i%4+5*Math.floor(i/4);
    m.cells.push(Array.from({length:8},(_,k)=>origin+(k&1)+5*(k>>1&1)+20*(k>>2)));
  }
  if(overlap){
    const count=m.verts.length;
    m.verts.push(...m.verts.map(v=>C.add(v,[.55,0,.06])));
    m.cells.push(...m.cells.map(c=>c.map(i=>count+i)));
  }
  const faces=C.topology(m).surface.filter(q=>q.fi===5&&(q.ci===5||q.ci===6));
  const caps=C.insetRegion(m,faces,width);delete m.frozen;
  return {m,caps,panel:m.detail.panels[0]};
}
function field(m){
  const pack=C.pack(m),s=S.samples(pack),ptr=wasm.input_ptr(s.data.length);
  new Float32Array(wasm.memory.buffer,ptr,s.data.length).set(s.data);
  wasm.prepare(s.triangles,pack.contacts.length,m.blend);
  return y=>{
    let lo=.02,hi=1.25;
    for(let k=0;k<19;k++){
      const z=(lo+hi)*.5;
      if(wasm.field(.15,y,z)<0)lo=z;else hi=z;
    }
    return (lo+hi)*.5;
  };
}
function peakAngle(g){
  const edges=new Map();
  let worst=0;
  for(const q of g.quads){
    const [a,b,c,d]=q.ids.map(i=>g.vertices[i]);
    const n=C.unit(C.cross(C.add(c,a,-1),C.add(d,b,-1)));
    q.ids.forEach((v,j)=>{
      const key=C.key([v,q.ids[(j+1)%4]]),other=edges.get(key);
      if(other)worst=Math.max(worst,Math.acos(Math.max(-1,Math.min(1,C.dot(n,other)))));
      else edges.set(key,n);
    });
  }
  return worst*180/Math.PI;
}
for(const width of [.15,.36]){
  const {m,panel}=slab(width);
  const atRest=S.patches(C.pack(m));
  const probe=field(m),ys=Array.from({length:116},(_,i)=>i*.01),before=ys.map(probe);
  for(const id of panel.cap)m.verts[id][2]+=.55;
  const pack=C.pack(m),guide=S.patches(pack);
  for(const cap of panel.faces){
    const f=pack.quads.findIndex(q=>C.key(q.ids)===C.key(cap)),chart=guide.grids[f],center=chart[(chart.length-1)/2];
    const travel=id=>guide.vertices[id][2]-atRest.vertices[id][2];
    assert.ok(Math.abs(travel(center)-.55)<1e-10,'each face center follows the handle exactly');
    assert.ok(Math.min(...chart.map(travel))<.4,'the uncreased rim participates in the roll');
    assert.ok(Math.max(...chart.map(travel))<=.55+1e-10,'the inherited crown never overshoots the control');
  }
  const pulled=field(m),displacement=ys.map((y,i)=>pulled(y)-before[i]);
  assert.ok(Math.abs(displacement[0]-.55)<.006,'the settled crown follows the selected region');
  const first=r=>ys[displacement.findIndex(z=>z<r*.55)];
  assert.ok(first(.1)-first(.9)>.32,'a thin control collar retains a broad rolling shoulder');
  assert.ok(displacement.at(-1)<.07,'the field settles onto the surrounding slab');
}
// A physically overlapping, disconnected sheet must not dilute the crown
// integration on the selected sheet, even where their normals face alike.
const alone=slab(.36),overlap=slab(.36,true),profiles=[];
for(const {m,panel,caps} of [alone,overlap]){
  const base=C.pack(m),rest=S.patches(base);
  for(const id of panel.cap)m.verts[id][2]+=.4;
  const pack=C.pack(m),g=S.patches(pack);
  profiles.push(caps.flatMap(cap=>{
    const f=pack.quads.findIndex(q=>C.key(q.ids)===C.key(cap.ids));
    return Array.from(g.grids[f],i=>g.vertices[i][2]-rest.vertices[i][2]);
  }));
  if(m===overlap.m)for(const [f,q] of pack.quads.entries())if(q.owner>=12&&q.owner<24){
    for(const id of g.grids[f])assert.ok(C.length(C.add(g.vertices[id],rest.vertices[id],-1))<1e-10);
  }
}
profiles[0].forEach((v,i)=>assert.ok(Math.abs(v-profiles[1][i])<1e-9,'disconnected sheets do not affect sampling weights'));
const {m,caps,panel}=slab(.36);
for(const mode of ['twist','one face']){
  const edited=C.checkpoint(m);
  for(const id of panel.cap){
    const dz=mode==='twist'?.18*1.25*m.verts[id][0]:.4*Number(caps[0].ids.includes(id));
    edited.verts[id][2]+=dz;
  }
  const p=C.pack(edited),g=S.patches(p),js=reference.Subdivision.patches(p);
  assert.ok(peakAngle(g)<35,'differential moves leave no hard diagonal or rectangular slit');
  g.vertices.forEach((v,i)=>assert.ok(C.length(C.add(v,js.vertices[i],-1))<1e-9,'native and standalone weights agree'));
  const fi=p.quads.findIndex(q=>C.key(q.ids)===C.key(caps[0].ids));
  const anchor=g.grids[fi][(g.grids[fi].length-1)/2],id=caps[0].ids[0],eps=1e-5;
  const gain=S.response(p,[id],[[anchor,1]]);
  edited.verts[id][2]+=eps;
  const moved=S.patches(C.pack(edited));
  const slope=(moved.vertices[anchor][2]-g.vertices[anchor][2])/eps;
  assert.ok(Math.abs(gain-Math.max(.12,Math.min(1,slope)))<1e-7,'the gizmo uses the same differential response');
}
const perimeter=new Set();
for(const ids of panel.faces)ids.forEach((v,j)=>{
  const k=C.key([v,ids[(j+1)%4]]);
  if(perimeter.has(k))perimeter.delete(k);else perimeter.add(k);
});
let previous=0;
for(const strength of [0,.25,.6,1]){
  const creased=C.checkpoint(m);
  for(const k of perimeter)creased.creases[k]=strength;
  const ys=Array.from({length:51},(_,i)=>.24+i*.01),base=ys.map(field(creased));
  for(const i of panel.cap)creased.verts[i][2]+=.55;
  const raised=ys.map(field(creased)).map((z,i)=>z-base[i]);
  const steepest=Math.max(...raised.slice(1).map((z,i)=>100*(raised[i]-z)));
  assert.ok(steepest>previous+.25,'raising crease strength progressively steepens the shoulder');
  previous=steepest;
}
const sharp=C.checkpoint(m);
for(const k of perimeter)sharp.creases[k]=1;
const handle=caps[0].ids[0],start=C.pack(sharp);
const initial=S.patches(start),ordinary=S.patches({...start,detail:undefined});
sharp.verts[handle][2]+=.01;
const changed=C.pack(sharp),actual=S.patches(changed),usual=S.patches({...changed,detail:undefined});
assert.ok(Math.abs(actual.vertices[handle][2]-initial.vertices[handle][2]-
  (usual.vertices[handle][2]-ordinary.vertices[handle][2]))<1e-10,'a hard cap edge retains its Catmull–Clark corner response');
console.log('Passed crown tracking, shoulder widths, differential edits, crease response, gizmo gain and native/reference agreement.');

// Build an uneven sheared box using the editor's loop and inset operations.
// For five columns the ring either has two holes or shares a stationary
// column with a separately moving two-face island.
function shearedRegion(width,layout){
  const m=C.box();
  m.verts=m.verts.map(([x,y,z])=>[x+.22*y+.08*z,y-.14*x*z+.10*z,z+.23*x*y+.11*x+.05*y]);
  const cuts=layout==='ring'?[[0,1,.29],[8,1,.55],[0,2,.39],[16,2,.54]]:
    [[0,1,.22],[8,1,.26],[12,1,.34],[16,1,.5],[0,2,.33],[24,2,.5]];
  for(const [a,b,t] of cuts)C.split(m,{ids:[a,b]},t,wasm);
  const top=C.topology(m).surface.filter(f=>f.fi===5);
  const holes=top.filter(f=>f.ci===4||(layout==='two holes'&&f.ci===10));
  const selected=top.filter(f=>!holes.includes(f)&&(layout!=='two islands'||f.ci<9||f.ci>12));
  const frozen=C.pack(m),caps=C.insetRegion(m,selected,width);
  assert.deepEqual(C.pack(m),frozen,'inserting both ring boundaries preserves the frozen skin');
  delete m.frozen;
  const p=C.pack(m),rest=S.patches(p);
  const chart=ids=>rest.grids[p.quads.findIndex(q=>C.key(q.ids)===C.key(ids))];
  return {m,rest,holes:holes.map(f=>chart(f.ids)),caps:caps.map(cap=>chart(cap.ids))};
}
function travelGuide(m,ids,height){
  const edited=C.checkpoint(m);
  for(const id of ids)edited.verts[id][2]+=height;
  verifyNative(edited);
  return S.patches(C.pack(edited));
}
for(const [layout,width,height,limit] of [
  ['ring',.15,.025,24],['ring',.32,.125,26],['ring',.64,.125,26],['two holes',.30,.125,44]
]){
  const {m,rest,holes,caps}=shearedRegion(width,layout),panel=m.detail.panels[0];
  verifyNative(m);
  for(const h of [-height,height]){
    const g=travelGuide(m,panel.cap,h),gain=id=>(g.vertices[id][2]-rest.vertices[id][2])/h;
    for(const q of caps)assert.ok(Math.abs(gain(q[(q.length-1)/2])-1)<1e-9,'each crown tracks the complete signed movement');
    for(const q of holes){
      const center=gain(q[(q.length-1)/2]),midEdge=gain(q[rest.n/2]);
      assert.ok(center>=0&&center<.25,'a one-face opening retains a distinct stationary interior');
      assert.ok(midEdge>center+.15&&midEdge<.8,'the interior shoulder rolls across its boundary');
    }
    assert.ok(peakAngle(g)<limit,'the inner and outer shoulders have no pinched quad seam');
  }
  if(width===.32){
    const edited=C.checkpoint(m),face=panel.faces[0];
    for(const id of face)edited.verts[id][2]-=.07;
    verifyNative(edited);
    const p=C.pack(edited),actual=S.patches(p),fallback=reference.Subdivision.patches(p);
    assert.ok(peakAngle(actual)<30,'moving just one corner cap keeps a smooth annular band');
    actual.vertices.forEach((v,i)=>assert.ok(C.length(C.add(v,fallback.vertices[i],-1))<1e-9));
    // Sharpen one opening edge. Its adjacent selected corner should follow
    // the handle exactly, while the opposite exterior rim can still roll.
    const top=C.topology(m).surface,innerFace=top.find(f=>f.fi===5&&f.ci===4),edge=innerFace.ids.slice(0,2);
    const collar=top.find(f=>f!==innerFace&&edge.every(v=>f.ids.includes(v)));
    const rim=collar.ids.filter(v=>panel.cap.includes(v));
    assert.equal(rim.length,2);
    const crease=C.checkpoint(m);
    crease.creases[C.key(edge)]=1;
    const base=S.patches(C.pack(crease)),moved=travelGuide(crease,panel.cap,.045);
    for(const id of rim)assert.ok(Math.abs(moved.vertices[id][2]-base.vertices[id][2]-.045)<1e-9,
      'the authored root edge retains a full cap-side translation');
    const gains=caps.flatMap(q=>Array.from(q,i=>(moved.vertices[i][2]-base.vertices[i][2])/.045));
    assert.ok(Math.min(...gains)<.85,'one authored edge does not harden the opposite boundary');
  }
}
const islands=shearedRegion(.33,'two islands');
for(const panel of islands.m.detail.panels){
  const moved=travelGuide(islands.m,panel.cap,-.125);
  assert.ok(peakAngle(moved)<36,'the smaller island and annulus each have a rolling exterior');
  for(const other of islands.m.detail.panels.filter(q=>q!==panel)){
    const p=C.pack(islands.m);
    for(const face of other.faces){
      const chart=islands.rest.grids[p.quads.findIndex(q=>C.key(q.ids)===C.key(face))];
      for(const id of chart)assert.ok(C.length(C.add(moved.vertices[id],islands.rest.vertices[id],-1))<1e-9,'unselected islands stay in place');
    }
  }
}
console.log('Passed sheared annuli, two-hole and neighboring independent caps, local creases and signed boundary profiles.');
if(nativeExample){
  const scaled=C.checkpoint(islands.m);
  scaled.verts=scaled.verts.map(([x,y,z])=>[1.003*x+.014*y,y-.021*z,z+.028*x]);
  verifyNative(scaled);
  for(const id of scaled.detail.panels[0].faces[0])scaled.verts[id][0]+=.023;
  verifyNative(scaled);
  console.log(`Matched every triangle and tangent word in ${nativeCases} native project evaluations.`);
}
