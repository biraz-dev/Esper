// Run with node test-inset.mjs after building the preview.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read=name=>readFileSync(new URL(name,import.meta.url),'utf8');
const {Cage,Subdivision}=vm.runInNewContext(read('cage.js')+read('subdivision.js')+';({Cage,Subdivision})');
const kernel=read('index.html').match(/id="kernel"[^>]*>([^<]+)</)[1];
const wasm=new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(kernel,'base64'))).exports;
Cage.setKernel(wasm);
function prepare(m){
  const p=Cage.pack(m),s=Subdivision.samples(p),ptr=wasm.input_ptr(s.data.length);
  new Float32Array(wasm.memory.buffer,ptr,s.data.length).set(s.data);
  wasm.prepare(s.triangles,p.contacts.length,m.blend);
}
function radius(dir){
  let lo=0,hi=3;
  for(let i=0;i<23;i++){
    const r=(lo+hi)/2;
    if(wasm.field(...dir.map(d=>d*r))<0)lo=r;else hi=r;
  }
  return (lo+hi)/2;
}

function checkPartition(base,face){
  const m=Cage.copy(base),old=Cage.topology(m),before=Cage.pack(m);
  const cap=Cage.inset(m,face,.3),after=Cage.topology(m);
  assert.deepEqual(Cage.pack(m),before);
  assert.equal(m.cells.length,base.cells.length+5);
  assert.equal(after.surface.length,old.surface.length+4);
  assert.equal(after.edges.length,old.edges.length+8);
  for(const f of old.surface){
    const entry=after.all.get(Cage.key(f.ids));
    if(f.ci===face.ci&&f.fi===face.fi)assert.equal(entry,undefined);
    else assert.equal(entry?.count,1,'preserve every exterior neighboring face');
  }
  const selected=after.all.get(Cage.key(cap.ids));
  assert.equal(selected.count,1);
  const mid=Cage.mean(face.ids.map(i=>base.verts[i]));
  // On the rectangular base cube the cage cap scales within the original face.
  if(base.cells.length===1){
    cap.ids.forEach((id,j)=>{
      const expected=Cage.add(mid,Cage.add(base.verts[face.ids[j]],mid,-1),.7);
      assert.ok(Cage.length(Cage.add(m.verts[id],expected,-1))<1e-10);
    });
  }
  for(const f of after.all.values())assert.ok(f.count===1||f.count===2);
  for(const e of after.edges){
    assert.equal(after.surface.filter(f=>f.ids.includes(e.ids[0])&&f.ids.includes(e.ids[1])).length,2);
  }
  const copy=Cage.copy(m);
  Cage.split(copy,{ids:cap.ids.slice(0,2)});
  delete copy.frozen;
  assert.ok(Cage.pack(copy).quads.length>after.surface.length);
}
const box=Cage.box();
for(const f of Cage.topology(box).surface)checkPartition(box,f);
const arm=Cage.curl();
checkPartition(arm,Cage.topology(arm).surface.find(f=>f.ci===3&&f.fi===1));
for(const base of [box,arm]){
  const face=Cage.topology(base).surface.at(-1);
  const reference=Cage.copy(base),native=Cage.copy(base);
  Cage.setKernel(null);Cage.inset(reference,face,.35);
  Cage.setKernel(wasm);Cage.inset(native,face,.35);
  assert.equal(JSON.stringify(native),JSON.stringify(reference),'native inset preserves the existing control IDs, child UVWs and inherited guide');
}

const m=Cage.box(),face=Cage.topology(m).surface.find(f=>f.fi===5);
const probes=Array.from({length:54},(_,i)=>Cage.unit([Math.cos(i),Math.sin(i),Math.cos(1.8*i)]));
prepare(m);
const rest=probes.map(radius),tipBefore=radius([0,0,1]);
const cap=Cage.inset(m,face);
delete m.frozen;
for(const id of cap.ids)m.verts[id][2]+=.00025;
prepare(m);
assert.ok(probes.every((dir,i)=>Math.abs(radius(dir)-rest[i])<.002),'first small move stays continuous');
const ext=Cage.extrude(m,cap);prepare(m);
assert.ok(radius([0,0,1])-tipBefore>.5,'the inset cap grows outward');
assert.ok(probes.every((dir,i)=>dir[2]>-.5||Math.abs(radius(dir)-rest[i])<.012),'opposed side retains its profile');
assert.equal(Cage.topology(m).all.get(Cage.key(ext.ids)).count,1);

function rejectsAtomically(model,fn){
  const snapshot=JSON.stringify(model);
  assert.throws(fn);
  assert.equal(JSON.stringify(model),snapshot);
}
for(const amount of [0,1,NaN,.001])rejectsAtomically(box,()=>Cage.inset(box,face,amount));
const joined=Cage.box();
Cage.extrude(joined,face);
rejectsAtomically(joined,()=>Cage.inset(joined,face));
console.log('Passed one-sided inset topology, field preservation, subsequent edits, and atomic rejection.');
