import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');
const {Cage,Subdivision}=vm.runInNewContext(read('cage.js')+read('subdivision.js')+';({Cage,Subdivision})');
const html=read('index.html'),bytes=html.match(/id="kernel"[^>]*>([^<]+)</)[1];
const wasm=new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(bytes,'base64'))).exports;
const face=(m,ci,fi)=>Cage.topology(m).surface.find(f=>f.ci===ci&&f.fi===fi);

// Seed 73 extrudes two branches from the same cage corner. Four exterior
// faces meet again about a unit away, in a lens thinner than a field voxel.
const edits=[
  ['move',0,1,[0.05,0,0]],['move',0,4,[0,0,-0.12]],['move',0,5,[0,0,0.05]],
  ['region',[0,1],[0,4]],['move',0,5,[0,0,0.12]],['extrude',[1,3],1.25],
  ['move',1,2,[-1e-08,-0.22,0]],['extrude',[0,3],1.25],['crease',[4,6],0.61],
  ['inset',1,1,0.4],['extrude',[0,0],1.25],['crease',[2,6],1],
  ['move',6,1,[0.05,-0.0,0.0]],['move',6,1,[-0.025,-0.0,0.0]],['inset',4,4,0.15],
  ['region',[7,1],[9,1]],['move',3,3,[0,0.05,0]],['loop',[33,30]],
  ['move',16,2,[0.0,-0.05,0]],['move',5,4,[0,0,0.025]],['loop',[61,45]],
  ['crease',[63,66],0.61],['loop',[71,74]],['loop',[44,45]],
  ['move',29,1,[0.04998731,0.00107893,-0.00077548]],['move',24,1,[0.21755414,-0.03264481,0.00048287]],['crease',[2,82],0.85],
  ['extrude',[42,0],1.25],['extrude',[42,3],1.25],['extrude',[53,1]],
  ['crease',[58,59],1],['move',8,1,[0.21993073,0.0030111,0.0]],['extrude',[57,1],0.25],
  ['crease',[37,35],0.61],['crease',[84,8],0.61],['extrude',[43,4]],
];
const model=Cage.box();
let layer;
for(const [op,a,b,c] of edits){
  if(op==='move'){
    for(const id of face(model,a,b).ids)model.verts[id]=Cage.add(model.verts[id],c);
    delete model.frozen;
  }else if(op==='crease'){
    model.creases[Cage.key(a)]=b;
    delete model.frozen;
  }else if(op==='inset'){
    Cage.inset(model,face(model,a,b),c);
  }else if(op==='loop'){
    Cage.split(model,{ids:a});
  }else{
    const region=op==='region';
    layer=Cage.beginExtrusion(model,(region?[a,b]:[a]).map(ids=>face(model,...ids)),undefined,region?undefined:b);
  }
}
assert.equal(model.cells.length,64);
assert.deepEqual(Array.from(model.cells[60].filter(id=>model.cells[63].includes(id))),[2]);
// A place beside that lens, just in the air off the plain form and just inside
// the join. (In the lens's own groove, a tenth of a voxel deep, no field can show
// the air: it read as air only while the skins hidden in the clay drew the plain
// values in towards nothing. And the fillet is as small as the overlap is: where
// its width is held to the clay that lies in both cells, it reaches further, and
// .004 off the form.)
const point=[-.5014,1.594,-.653];
function sample(ratio){
  const {frame,initialDistance}=layer;
  const verts=model.verts.slice(),rest=model.detail.restVertices.slice();
  for(const {cap,source,dir} of frame.corners){
    verts[cap]=Cage.add(model.verts[source],dir,ratio*initialDistance);
    rest[cap]=Cage.add(model.detail.restVertices[source],dir,ratio*initialDistance);
  }
  return Cage.pack({...model,verts,detail:frame.detailAt(ratio,rest)});
}
function field(s,p,blend){
  const ptr=wasm.input_ptr(s.data.length);
  new Float32Array(wasm.memory.buffer,ptr,s.data.length).set(s.data);
  wasm.prepare(s.triangles,p.contacts.length,blend);
  return wasm.field(...point);
}
for(const backend of [undefined,wasm]){
  Subdivision.setKernel(backend);
  let previous;
  for(const ratio of [1,.15,1]){
    // Old frozen guides can contain a stale convex-hull contact list.
    const p={...sample(ratio),contacts:[]},s=Subdivision.samples(p);
    const crossed=p.contacts.some(([a,b])=>a===63&&b===60);
    assert.equal(crossed,ratio===1);
    const hard=field(s,p,0),soft=field(s,p,.24);
    if(ratio===1){
      assert.ok(hard>.0005&&soft<-.0005,'the rounded shoulder reaches the exterior');
      if(previous!==undefined)assert.equal(soft,previous);
      previous=soft;
    }else{
      assert.ok(Math.abs(hard-soft)<2e-6,'removing the crossing restores the unblended field here');
    }
  }
}
console.log('A sub-voxel crossing beyond a shared corner fuses and separates on both contact paths.');
