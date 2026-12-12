// The portable and SIMD kernels must describe the same solid and contact.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read=n=>readFileSync(new URL(n,import.meta.url),'utf8'),html=read('index.html');
const {Cage,Subdivision}=vm.runInNewContext(read('cage.js')+read('subdivision.js')+';({Cage,Subdivision})');
const kernels=['kernel','kernel-portable'].map(id=>{
  const bytes=Buffer.from(html.match(new RegExp('id="'+id+'"[^>]*>([^<]+)<'))[1],'base64');
  return new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
});
function both(m,editing=false){
  const p=Cage.pack(m),s=Subdivision.samples(p);
  for(const w of kernels){
    const address=w.input_ptr(s.data.length);
    new Float32Array(w.memory.buffer,address,s.data.length).set(s.data);
    (editing?w.prepare_exact_edit:w.prepare)(s.triangles,p.contacts.length,m.blend);
  }
  const grid=kernels.map(w=>[0,1,2].map(axis=>w.grid_size(axis)));
  assert.deepEqual(grid[0],grid[1]);
  const nodes=grid[0].reduce((a,b)=>a*b);
  for(const [address,stride] of [['orbit_distances',4],['orbit_normals',8]]){
    const grids=kernels.map(w=>Buffer.from(w.memory.buffer,w[address](),nodes*stride));
    assert.ok(grids[0].equals(grids[1]),address+' differs at a lattice node');
  }
  const [a,b]=kernels;let error=0;
  for(let z=-.8;z<.9;z+=.039)for(let y=-1.3;y<1.82;y+=.056)for(let x=-1.95;x<1.95;x+=.051){
    const x1=a.field(x,y,z),x2=b.field(x,y,z);
    error=Math.max(error,Math.abs(x1-x2));
    if(Math.min(Math.abs(x1),Math.abs(x2))>.00001)assert.equal(Math.sign(x1),Math.sign(x2));
  }
  assert.ok(error<.00001,'maximum difference '+error);
  const image=kernels.map(w=>{
    const size=[197,153];w.render(...size,.53,.21,3.4,0,0,0);
    return new Float32Array(w.memory.buffer,w.depth_ptr(),size[0]*size[1]).slice();
  });
  let farthest=0;
  for(let k=0;k<image[0].length;k++){
    assert.equal(Number.isFinite(image[0][k]),Number.isFinite(image[1][k]));
    if(Number.isFinite(image[0][k]))farthest=Math.max(farthest,Math.abs(image[0][k]-image[1][k]));
  }
  assert.ok(farthest<.0001,'depth disagreement '+farthest);
}
const m=Cage.box();both(m);
const c=Cage.inset(m,Cage.topology(m).surface.find(f=>f.fi===5));delete m.frozen;
for(const id of c.ids)m.verts[id][2]+=.71;
c.ids.forEach((v,i)=>m.creases[Cage.key([v,c.ids[(i+1)%4]])]=.88);
both(m);
const arm=Cage.curl(),tip=Cage.topology(arm).surface.find(f=>f.ci===8&&f.fi===5);
const n=Cage.normal(tip.ids.map(i=>arm.verts[i]));for(const i of tip.ids)arm.verts[i]=Cage.add(arm.verts[i],n,1.35);
both(arm);
// Fold, translate and resize a live overlap. The SIMD pair search must agree
// with the scalar fallback even when the previous frame had different bounds.
const crossing=JSON.parse(read('examples/crossing.esper')).model;
for(const scale of [1, .12, 7]){
  const pose=structuredClone(crossing);
  pose.verts[0][0]+=.07*scale;
  pose.verts=pose.verts.map(([x,y,z])=>[x*scale+4,y*scale-.1,z*scale]);
  both(pose,true);
}
// Wide contact neighborhoods exceed the persistent tile cache. Exercise
// four-lane searches on uncached rows as well as partially filled final rows.
const crowded={verts:[],cells:[],creases:{},blend:.65};
const box=Cage.box();
for(let y=0;y<3;y++)for(let x=0;x<4;x++){
  const first=crowded.verts.length;
  for(const [u,v,w] of box.verts)crowded.verts.push([u+x+.039*Math.sin(2*y),v+y+.032*Math.cos(1.7*x),w+.041*Math.sin(.8*x+2*y)]);
  crowded.cells.push(box.cells[0].map(id=>first+id));
}
both(crowded);both(crowded,true);
console.log('Vectorized and portable Rust kernels agree on SDF, contact, silhouettes and picking depth.');
