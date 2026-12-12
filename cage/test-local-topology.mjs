// Run after build.py. ESPER_WASM also accepts a single unbundled test kernel.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read=f=>readFileSync(new URL(f,import.meta.url),'utf8');
const source=['cage.js','subdivision.js','project-file.js','auto-bridge.js'].map(read).join('\n');
const workspace={preset:'curl',show:true,onSurface:true,material:1,camera:{yaw:.3,pitch:.2,span:4,target:[0,0,0]}};
const kernels=process.env.ESPER_WASM?[readFileSync(process.env.ESPER_WASM)]:
  ['kernel','kernel-portable'].map(tag=>Buffer.from(read('index.html').match(new RegExp('id="'+tag+'"[^>]*>([^<]+)<'))[1],'base64'));
const fault=/invert|fold|flatten|collapse/i;

for(const bytes of [null,...kernels]){
  const {C,S,P,B}=vm.runInNewContext(source+';({C:Cage,S:Subdivision,P:CageProject,B:AutoBridge})',
    {TextEncoder,TextDecoder,performance});
  const w=bytes&&new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
  if(w){C.setKernel(w);S.setKernel(w);B.setKernel(w);}
  const face=(m,ci,fi)=>C.topology(m).surface.find(f=>f.ci===ci&&f.fi===fi);
  const samples=m=>S.samples(C.pack(m)).data;
  function reopen(m){
    const file=P.write(m,workspace,'face',[],null),saved=P.read(file).model;
    const packed=samples(saved);
    assert.ok(packed.every(Number.isFinite));
    assert.deepEqual(packed,samples(m),'reopening must preserve the inherited skin');
    return saved;
  }

  // The tip belongs to the same connected surface as the crossed base.
  const curl=C.curl();
  curl.freeform=true;curl.creases={'0/2':.76,'32/36':.48};curl.pins=[0,2,32,36];
  for(const id of [0,2])curl.verts[id][1]=curl.verts[id+1][1]+.15;
  const before=JSON.stringify(curl),skin=samples(curl),tip=face(curl,8,5),root=face(curl,0,4);
  const check=next=>{
    assert.equal(next.freeform,true);
    assert.deepEqual(next.verts.slice(0,40),curl.verts);
    assert.equal(next.creases['0/2'],.76);
    for(const id of curl.pins)assert.ok(next.pins.includes(id));
    C.validateCells(next,next.cells.slice(1));
    return reopen(next);
  };
  const grown=C.checkpoint(curl);
  C.extrude(grown,tip,.16);check(grown);
  const inset=C.planInset(curl,[tip]);
  assert.ok(inset.accepts(.25)&&!inset.accepts(.9999));
  assert.throws(()=>inset.preview(.9999),fault);
  const preview=inset.preview(.25),cap=preview.caps[0];
  assert.deepEqual(samples(preview.model),skin);
  const afterInset=check(preview.model);
  C.extrude(afterInset,cap,.16);check(afterInset);
  const cut=C.planLoop(curl,{ids:[32,36]},w);
  assert.throws(()=>C.positionLoop(cut,1e-8),fault);
  const split=C.positionLoop(cut,.4);
  assert.deepEqual(samples(split),skin);
  check(split);
  if(w)assert.ok(split.pins.includes(cut.vertex));
  for(const i of [32,36])assert.equal(split.creases[C.key([i,cut.vertex])],.48);
  for(const attempt of [
    ()=>C.extrude(curl,root,.15),
    ()=>C.inset(curl,root,.25),
    // A ring seeded at the tip still reaches cell zero through this sheet.
    ()=>C.split(curl,{ids:[36,37]},.5,w)
  ])assert.throws(attempt,e=>e.sourceCell===0&&fault.test(e.message));
  assert.throws(()=>C.extrude(curl,tip,1e-9),e=>e.sourceCell===undefined&&fault.test(e.message));
  for(const attempt of [
    m=>C.extrude(m,tip,.15),m=>C.inset(m,tip,.25),m=>C.split(m,{ids:[32,36]},.5,w)
  ]){
    assert.throws(()=>attempt({...curl,freeform:false}),fault);
    const damaged=C.checkpoint(curl);damaged.verts[0][0]=NaN;
    assert.throws(()=>attempt(damaged),/invalid coordinate/i);
  }
  assert.equal(JSON.stringify(curl),before);
  for(const dragLimits of [false,true]){
    const view={...workspace,dragLimits};
    const {model}=P.read(P.write(curl,view,'face',[tip],tip));
    C.extrude(model,tip,.15);
    assert.equal(model.freeform,true);
    assert.throws(()=>C.inset(model,root,.25),e=>e.sourceCell===0);
  }
  for(const flip of [0,1]){
    const invalid=C.checkpoint(curl);
    invalid.cells.push(invalid.cells[0].map((_,i)=>invalid.cells[0][i^flip]));
    assert.throws(()=>P.read(P.write(invalid,workspace,'face',[],null)),/duplicate cage cell/);
    assert.throws(()=>C.inset(invalid,tip,.25),/same eight controls/);
    assert.throws(()=>C.split(invalid,{ids:[32,36]},.5,w),/same eight controls/);
  }
  if(!w)continue;

  // The crossed box comes last here. A loop on another box shifts its owner
  // index, so matching old and new cells by array position would reject it.
  const boxes=C.box();
  boxes.freeform=true;boxes.pins=[16,18];boxes.creases={'16/18':.5};
  for(const [x,y] of [[2.44,0],[0,3.4]]){
    const offset=boxes.verts.length;
    boxes.verts.push(...C.box().verts.map(p=>C.add(p,[x,y,0])));
    boxes.cells.push(boxes.cells[0].map(i=>offset+i));
  }
  for(const id of [19,23])boxes.verts[id][0]=-1.08;
  const pair=[face(boxes,0,1),face(boxes,1,0)];
  const across=C.checkpoint(boxes);
  C.split(across,{ids:[0,4]},.5,w);
  assert.deepEqual(across.cells.at(-1),boxes.cells.at(-1));
  const strip=[face(across,0,1),face(across,1,1)];
  const caps=C.insetRegion(across,strip,.25);
  assert.equal(C.extrudeRegion(across,caps,.15).length,2);reopen(across);
  const drop=B.dropTarget(boxes,C.topology(boxes),[pair[0]],[pair[1]],[.8,0,0]);
  assert.deepEqual(drop?.target[0],pair[1]);
  const bridge=C.bridgeFaces(boxes,pair);
  assert.equal(bridge.kind,'span');reopen(bridge.model);
  const layer=C.beginExtrusion(C.checkpoint(boxes),pair);
  const at=t=>C.extrusionContact(boxes,pair,layer,t);
  assert.equal(at(.49),null);
  const weld=at(.51);assert.equal(weld.kind,'weld');
  assert.deepEqual(weld.model.cells,bridge.model.cells);reopen(weld.model);
  assert.equal(at(.49),null);
  const opening=[face(boxes,0,4),face(boxes,0,5)];
  const tunnel=C.bridgeFaces(boxes,opening);
  assert.equal(tunnel.kind,'tunnel');reopen(tunnel.model);
  for(const [depth,kind] of [[-.3,'recess'],[-1.6,'tunnel']]){
    const cut=C.extrusionContact(boxes,[opening[0]],null,depth);
    assert.equal(cut.kind,kind);reopen(cut.model);
  }
  const flush=C.checkpoint(boxes);
  for(const i of flush.cells[1])flush.verts[i][0]-=1;
  const joined=C.bridgeFaces(flush,pair);
  assert.equal(joined.kind,'stitch');reopen(joined.model);
  for(const i of [0,1])assert.deepEqual(joined.model.verts[joined.model.pins[i]],boxes.verts[boxes.pins[i]]);
  assert.throws(()=>C.bridgeFaces(boxes,[face(boxes,2,4),face(boxes,2,5)]),e=>e.sourceCell===2);
}
console.log('Freeform topology, connected and disconnected edits, contact and round-trip checks passed.');
