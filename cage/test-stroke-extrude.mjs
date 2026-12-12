import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read=f=>readFileSync(new URL(f,import.meta.url),'utf8');
const {Cage,Subdivision,StrokeExtrude,Symmetry}=vm.runInNewContext(
  ['cage.js','subdivision.js','symmetry.js','stroke-extrude.js'].map(read).join('\n')+';({Cage,Subdivision,StrokeExtrude,Symmetry})',{TextEncoder,TextDecoder});
const html=process.argv[2]?readFileSync(process.argv[2],'utf8'):read('index.html');
const geometry=tag=>new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(html.match(new RegExp('id="'+tag+'"[^>]*>([^<]+)'))[1],'base64'))).exports;
const top=m=>Cage.topology(m).surface,plane={axis:0,offset:0};
for(const tag of ['kernel','kernel-portable']){
  const wasm=geometry(tag);Cage.setKernel(wasm);Subdivision.setKernel(wasm);
  function draw(m,faces,path,tip=1,twist=0,mirror=null){
    return StrokeExtrude.prepare(wasm,m,faces,faces[0],mirror).build(path,tip,twist);
  }
  const m=Cage.box(),front=top(m).find(f=>f.fi===5),west=top(m).find(f=>f.fi===0);
  m.pins=[0];m.creases[Cage.key(front.ids.slice(0,2))]=.67;
  const shaped=draw(m,[front],[[0,0,0],[0,0,1.2],[.5,.1,2.2],[1.4,.4,2.8]],.52,70);
  assert.ok(shaped.rings>=3);
  assert.equal(shaped.model.creases[Cage.key(shaped.caps[0].ids.slice(0,2))],.67);
  assert.deepEqual(shaped.model.pins,m.pins);assert.equal(m.cells.length,1);

  const horns=draw(m,[west],[[0,0,0],[-1.2,0,0],[-2.4,.5,0],[-2.8,1.4,.35]],.62,50,plane);
  assert.equal(horns.model.cells.length,1+2*horns.rings);
  const partners=Symmetry.plan(wasm,horns.model,plane).partners;
  assert.ok(horns.caps[0].ids.every(i=>horns.caps[1].ids.includes(partners[i])));
  const center=draw(m,[front],[[0,0,0],[.8,0,1.4],[.6,.6,2.5]],.6,0,plane);
  assert.equal(center.model.cells.length,1+center.rings);
  assert.ok(Symmetry.plan(wasm,center.model,plane).partners);

  const half=Cage.box(),id=(x,y,z)=>x+3*y+6*z;
  half.verts=[];half.cells=[];
  for(let z=0;z<2;z++)for(let y=0;y<2;y++)for(let x=0;x<3;x++)half.verts.push([x-1,y-.5,z-.5]);
  for(let x=0;x<2;x++)half.cells.push(Array.from({length:8},(_,k)=>id(x+(k&1),(k>>1)&1,(k>>2)&1)));
  const halfFace=top(half).find(f=>f.ci===0&&f.fi===5);
  const shared=draw(half,[halfFace],[[0,0,0],[0,.15,1.1],[.4,.6,2.3]],.7,0,plane);
  assert.equal(shared.model.cells.length,2+2*shared.rings);
  assert.equal(shared.model.verts.length,12+6*shared.rings);
  assert.equal(shared.caps.length,2);
  const seam=shared.caps[0].ids.filter(i=>shared.caps[1].ids.includes(i));
  assert.equal(seam.length,2);assert.ok(seam.every(i=>Math.abs(shared.model.verts[i][0])<1e-12));
  assert.ok(Symmetry.plan(wasm,shared.model,plane).partners);

  // Source and receiver are separated by a real gap. The drawn straight
  // spine ends exactly on the receiver. Both cap quads become one interface.
  const gap=Cage.box(),end=gap.verts.map(p=>[p[0],p[1],p[2]+4]);
  gap.verts=gap.verts.concat(end);gap.cells.push(gap.cells[0].map(i=>i+8));gap.pins=[0,8];
  const source=top(gap).find(f=>f.ci===0&&f.fi===5);
  const weld=draw(gap,[source],[[0,0,0],[0,0,2.56]]);
  assert.equal(weld.welds,1);
  assert.equal(weld.model.verts.length,16+4*weld.rings-4);
  assert.equal(weld.model.cells.length,2+weld.rings);
  assert.equal(top(weld.model).length,(2+weld.rings)*4+2);
  assert.equal(weld.model.pins.length,2);
  assert.ok(weld.model.junctions.welds.length);
  assert.ok(Subdivision.samples(weld.packed).triangles>0);

  const base=Cage.box(),face=top(base).find(f=>f.fi===5),inset=Cage.inset(base,face,.3);
  assert.ok(base.detail&&base.frozen);
  const grown=draw(base,[inset],[[0,0,0],[0,0,.8],[.35,.05,1.8]],.75,30);
  assert.ok(grown.model.detail);assert.equal(grown.model.frozen,undefined);
  const sample=Subdivision.samples(grown.packed);
  assert.ok(sample.triangles>0&&sample.data.every(Number.isFinite));
}
console.log('Both kernels preserved crease weights, pins and inherited inset charts, mirrored twisted horns, kept the center seam shared and welded a matching terminal cap.');
