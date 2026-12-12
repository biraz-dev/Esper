// Run with node test-mesh.mjs after building the offline editor.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read=name=>readFileSync(new URL(name,import.meta.url),'utf8');
const {Cage,Subdivision}=vm.runInNewContext(read('cage.js')+read('subdivision.js')+';({Cage,Subdivision})');
const binary=read('index.html').match(/id="kernel"[^>]*>([^<]+)</)[1];
const wasm=new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(binary,'base64'))).exports;
const fine=process.argv.includes('--fine');
function inspect(m,expectedEuler){
  const p=Cage.pack(m),s=Subdivision.samples(p);
  const ptr=wasm.input_ptr(s.data.length);
  new Float32Array(wasm.memory.buffer,ptr,s.data.length).set(s.data);
  wasm.prepare(s.triangles,s.pairs ?? p.contacts.length,m.blend);
  const len=fine?wasm.export_obj_density(true):wasm.export_obj();
  const file=Buffer.from(wasm.memory.buffer,wasm.obj_ptr(),len).toString('utf8');
  const positions=[],normals=[],faces=[];
  for(const line of file.split('\n')){
    if(line.startsWith('v '))positions.push(line.slice(2).split(' ').map(Number));
    if(line.startsWith('vn '))normals.push(line.slice(3).split(' ').map(Number));
    if(line.startsWith('f '))faces.push(line.slice(2).split(' ').map(corner=>{
      const [v,n]=corner.split('//').map(s=>Number(s)-1);
      assert.equal(v,n);assert.ok(v>=0&&v<positions.length);
      return v;
    }));
  }
  assert.equal(wasm.obj_faces(),faces.length);
  wasm.release_obj();assert.equal(wasm.obj_faces(),0);
  assert.ok(faces.length>100);assert.equal(positions.length,normals.length);
  assert.ok(normals.every(n=>Math.abs(Math.hypot(...n)-1)<.001));
  const edges=new Map(),first=positions.map((_,i)=>i);
  function root(i){while(first[i]!==i){first[i]=first[first[i]];i=first[i];}return i;}
  for(const face of faces){
    for(let i=0;i<face.length;i++){
      const a=face[i],b=face[(i+1)%face.length];
      const k=Math.min(a,b)*positions.length+Math.max(a,b);
      const orientation=a<b?1:2;
      assert.equal((edges.get(k)||0)&orientation,0,'shared faces use opposite edge directions');
      edges.set(k,(edges.get(k)||0)|orientation);
      first[root(a)]=root(b);
    }
  }
  assert.ok([...edges.values()].every(n=>n===3),'entire exported surface is closed');
  assert.equal(new Set(first.map((_,i)=>root(i))).size,1,'one connected solid');
  assert.equal(positions.length-edges.size+faces.length,expectedEuler);
  // Importers can choose either diagonal when rendering a quad. Check
  // their actual triangles against both the field and the OBJ corner normals.
  for(const face of faces){
    const splits=face.length===4?4:1;
    for(let i=0;i<splits;i++){
      const ids=[0,1,2].map(j=>face[(i+j)%face.length]);
      const [a,b,c]=ids.map(id=>positions[id]);
      const n=Cage.unit(Cage.cross(Cage.add(b,a,-1),Cage.add(c,a,-1)));
      const center=Cage.mean([a,b,c]);
      assert.ok(wasm.field(...Cage.add(center,n,.0008))>wasm.field(...Cage.add(center,n,-.0008)),
        'triangle folds into the field at '+center);
      assert.ok(ids.every(id=>Cage.dot(n,normals[id])>0),'corner normals oppose the exported tessellation');
    }
  }
  let maxError=0;
  for(const p of positions)maxError=Math.max(maxError,Math.abs(wasm.field(...p)));
  assert.ok(maxError<.00002,'vertices on the original SDF, worst residual '+maxError);
  return faces.length;
}
const box=Cage.box();inspect(box,2);
const cap=Cage.inset(box,Cage.topology(box).surface.find(f=>f.fi===5));
delete box.frozen;
for(const i of cap.ids)box.verts[i][2]+=1.2;
inspect(box,2);
cap.ids.forEach((v,i)=>box.creases[Cage.key([v,cap.ids[(i+1)%4]])]=1);
inspect(box,2);
const curl=Cage.curl();inspect(curl,2);
const tip=Cage.topology(curl).surface.find(f=>f.ci===8&&f.fi===5);
const n=Cage.normal(tip.ids.map(i=>curl.verts[i]));
for(const i of tip.ids)curl.verts[i]=Cage.add(curl.verts[i],n,1.35);
const count=inspect(curl,0);
Cage.setKernel(wasm);Subdivision.setKernel(wasm);
const hook=JSON.parse(read('test-fixtures/smooth-hook.esper')).model;
inspect(hook,0);
console.log((fine?'Fine':'Standard')+' OBJ vertex placement, outward tessellation, smooth normals, watertight closure and single through-hole passed ('+count+' faces on fused curl).');
