// Run with node test-inset-deform.mjs after building the preview.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');
const {Cage,Subdivision,SurfaceCage}=vm.runInNewContext(
  read('cage.js')+read('subdivision.js')+read('surface-cage.js')+';({Cage,Subdivision,SurfaceCage})');
const kernel=read('index.html').match(/id="kernel"[^>]*>([^<]+)</)[1];
const wasm=new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(kernel,'base64'))).exports;
function prepare(model){
  const p=Cage.pack(model),s=Subdivision.samples(p),ptr=wasm.input_ptr(s.data.length);
  new Float32Array(wasm.memory.buffer,ptr,s.data.length).set(s.data);
  wasm.prepare(s.triangles,p.contacts.length,model.blend);
}
function topZ(x,y,base=0){
  let lo=base,hi=base+2;
  assert.ok(wasm.field(x,y,lo)<0&&wasm.field(x,y,hi)>0);
  for(let i=0;i<21;i++){
    const z=(lo+hi)/2;
    if(wasm.field(x,y,z)<0)lo=z;else hi=z;
  }
  return (lo+hi)/2;
}
function inset(model,face,amount=.25){
  const cap=Cage.inset(model,face,amount);
  delete model.frozen;
  return cap;
}
function move(m,ids,delta){for(const i of ids)m.verts[i]=Cage.add(m.verts[i],delta);}
function guide(m,cap){
  const p=Cage.pack(m),g=Subdivision.patches(p);
  const f=p.quads.findIndex(q=>Cage.key(q.ids)===Cage.key(cap.ids));
  return {...g,cap:g.grids[f]};
}
function translated(a,b,ids,delta,tol=1e-9){
  for(const id of ids){
    const expected=Cage.add(a.vertices[id],delta);
    assert.ok(Cage.length(Cage.add(b.vertices[id],expected,-1))<tol,'the cap retains its inherited curvature');
  }
}
function outward(g){
  // The unbent box and its mild lateral shear are star-shaped about the origin.
  for(const q of g.quads)for(const tri of [[0,1,2],[0,2,3]]){
    const [a,b,c]=tri.map(j=>g.vertices[q.ids[j]]);
    const n=Cage.cross(Cage.add(b,a,-1),Cage.add(c,a,-1));
    assert.ok(Cage.dot(n,a)>0,'the narrow shoulder must retain outward winding');
  }
}

function largestSeamAngle(g){
  const seams=new Map();
  let largest=0;
  for(const face of g.quads){
    const [a,b,c,d]=face.ids.map(i=>g.vertices[i]);
    const normal=Cage.unit(Cage.cross(Cage.add(c,a,-1),Cage.add(d,b,-1)));
    face.ids.forEach((id,j)=>{
      const edge=Cage.key([id,face.ids[(j+1)%4]]),other=seams.get(edge);
      if(!other){seams.set(edge,{owner:face.owner,normal});return;}
      if(other.owner===face.owner)return;
      const cosine=Math.max(-1,Math.min(1,Cage.dot(normal,other.normal)));
      largest=Math.max(largest,Math.acos(cosine)*180/Math.PI);
    });
  }
  return largest;
}

const m=Cage.box(),face=Cage.topology(m).surface.find(f=>f.fi===5),cap=inset(m,face);
prepare(m);
const probes=[[0,0],[.18,0],[.3,0],[.18,.18]],heights=probes.map(([x,y])=>topZ(x,y));
for(const weight of [0,.25,.85,1]){
  const example=Cage.copy(m);
  cap.ids.forEach((v,i)=>example.creases[Cage.key([v,cap.ids[(i+1)%4]])]=weight);
  const rest=guide(example,cap);outward(rest);
  for(const delta of [[0,0,1.2],[.12,.02,0],[.11,-.03,.6],[.04,0,-.24]]){
    const moved=Cage.copy(example);move(moved,cap.ids,delta);
    const result=guide(moved,cap);
    translated(rest,result,rest.cap,delta);
    if(weight===0&&delta[2]===0)outward(result);
    if(weight===0&&delta[2]===1.2){
      assert.ok(largestSeamAngle(result)<15,'the smooth shoulder has no hard diagonal between ring faces');
    }
    if(weight===0&&delta[2]>0){
      prepare(moved);
      probes.forEach(([x,y],i)=>assert.ok(
        Math.abs(topZ(x+delta[0],y+delta[1],delta[2])-heights[i]-delta[2])<.006,
        'the final SDF follows the full inset cap without an inflated crown'));
    }
  }
}
// The grab gain must also predict the response of an individual cap corner.
const ridge=Cage.copy(m),at=guide(ridge,cap),id=at.cap[0],eps=.0001;
const cornerGain=SurfaceCage.influence(ridge,Cage.topology(ridge),[cap.ids[0]],[[id,1]]);
move(ridge,[cap.ids[0]],[0,0,eps]);
assert.ok(Math.abs((guide(ridge,cap).vertices[id][2]-at.vertices[id][2])/eps-cornerGain)<1e-8);

// A rotated, tapered input uses the same deformation. Translating its whole
// control cage must add no relative cap displacement.
const arm=Cage.curl(),tip=Cage.topology(arm).surface.find(f=>f.ci===8&&f.fi===5);
const end=inset(arm,tip,.32),rest=guide(arm,end);
const delta=Cage.normal(end.ids.map(i=>arm.verts[i])).map(x=>x*.21);
move(arm,end.ids,delta);const pulled=guide(arm,end);translated(rest,pulled,pulled.cap,delta);
const shift=[.45,-.33,.2];move(arm,arm.verts.map((_,i)=>i),shift);
translated(pulled,guide(arm,end),pulled.quads.flatMap(q=>q.ids),shift);
console.log('Passed inset cap profile, SDF displacement, shoulder winding, weighted creases and grab-response checks.');
