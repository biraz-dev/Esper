// Compare the native planner's editable IDs, normals, crease inheritance and
// distances with the standalone implementation on independently oriented cells.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read=f=>readFileSync(new URL(f,import.meta.url),'utf8');
const {Cage,Subdivision}=vm.runInNewContext(read('cage.js')+read('subdivision.js')+';({Cage,Subdivision})');

function lattice(nx,ny,nz){
  const verts=[],cells=[],top=[],bottom=[];
  const id=(x,y,z)=>x+(nx+1)*(y+(ny+1)*z);
  for(let z=0;z<=nz;z++)for(let y=0;y<=ny;y++)for(let x=0;x<=nx;x++){
    verts.push([x+.03*y*z,y+.02*x*z,z+.06*x*y]);
  }
  for(let z=0;z<nz;z++)for(let y=0;y<ny;y++)for(let x=0;x<nx;x++){
    // Odd-numbered parents rotate by 90 degrees around their local X.
    const ci=cells.length,rotated=ci%2;
    const cell=Array.from({length:8},(_,i)=>rotated?
      id(x+(i&1),y+1-(i>>2),z+(i>>1&1)):id(x+(i&1),y+(i>>1&1),z+(i>>2)));
    cells.push(cell);
    if(z===nz-1)top.push([ci,rotated?3:5]);
    if(z===0)bottom.push([ci,rotated?2:4]);
  }
  const m={verts,cells,creases:{},blend:.24};
  for(const {ids} of Cage.topology(m).edges)m.creases[Cage.key(ids)]=.25+(ids[0]%4)*.25;
  return {m,top,bottom};
}

const grid=lattice(4,4,2),small=lattice(2,2,1);
const bend=Cage.box();
Cage.inset(bend,Cage.topology(bend).surface.find(f=>f.fi===1),.6);
Cage.inset(bend,Cage.topology(bend).surface.find(f=>f.ci===2&&f.fi===1),.15);
for(const id of Cage.topology(bend).surface.find(f=>f.ci===10&&f.fi===1).ids){
  bend.verts[id]=Cage.add(bend.verts[id],[.22,0,0]);
}
delete bend.frozen;
const fixtures=[
  [small.m,[small.top[1],small.top[0],...small.bottom]],
  [small.m,[small.top[0],small.top[3]]],
  [Cage.box(),[[0,5],[0,1],[0,3]]],
  [Cage.box(),Array.from({length:6},(_,i)=>[0,5-i])],
  [grid.m,[...grid.top.reverse(),...grid.bottom]], // exactly 64 cells after the edit
  [bend,[[7,1]]],
];

function run(backend,model,selection){
  Cage.setKernel(backend);
  const m=Cage.checkpoint(model);
  const fs=selection.map(([ci,fi])=>({ci,fi,ids:Cage.faces[fi].map(s=>m.cells[ci][s])}));
  const out=Cage.beginExtrusion(m,fs);
  return {m,out};
}
function close(a,b,tol){
  assert.equal(a.length,b.length);
  for(let i=0;i<a.length;i++)assert.ok(Cage.length(Cage.add(a[i],b[i],-1))<tol);
}
const equal=(a,b)=>assert.deepEqual(structuredClone(a),structuredClone(b));
const html=read('index.html');
for(const tag of ['kernel','kernel-portable']){
  const wasm=new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(html.match(new RegExp('id="'+tag+'"[^>]*>([^<]+)<'))[1],'base64'))).exports;
  assert.equal(typeof wasm.plan_region_extrude,'function');
  for(const [model,selection] of fixtures){
    const ref=run(null,model,selection),got=run(wasm,model,selection);
    equal(got.out.caps,ref.out.caps);
    equal(got.out.frame.cells,ref.out.frame.cells);
    equal(got.out.frame.corners.map(c=>[c.cap,c.source]),ref.out.frame.corners.map(c=>[c.cap,c.source]));
    close(got.out.frame.corners.map(c=>c.dir),ref.out.frame.corners.map(c=>c.dir),1e-12);
    equal(got.m.cells,ref.m.cells);
    equal(got.m.creases,ref.m.creases);
    assert.ok(Math.abs(got.out.distance-ref.out.distance)<1e-12);
    close(got.m.verts,ref.m.verts,1e-12);
    if(model.detail)close(Subdivision.patches(Cage.pack(got.m)).vertices,Subdivision.patches(Cage.pack(ref.m)).vertices,1e-10);
  }
  const m=Cage.box(),f=Cage.topology(m).surface[0],initial=JSON.stringify(m);
  assert.throws(()=>Cage.beginExtrusion(m,[f,f]),/twice/);
  assert.throws(()=>Cage.beginExtrusion(m,[f],()=>{throw Error('invalid distance');}),/fold/);
  assert.equal(JSON.stringify(m),initial);
}
console.log('Both native backends match standalone extrusion IDs, creases, frames and distances on rotated parents, closed and disconnected regions, diagonal contact, inherited charts and a 64-cell result.');
