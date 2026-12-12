// Run after build.py with Node.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import fixtures from './test-loop-fixtures.cjs';
const {tube}=fixtures;
const read=f=>readFileSync(new URL(f,import.meta.url),'utf8');
const {Cage,Subdivision}=vm.runInNewContext(read('cage.js')+read('subdivision.js')+';({Cage,Subdivision})');
const bytes=read('index.html').match(/id="kernel"[^>]*>([^<]+)</)[1];
const wasm=new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(bytes,'base64'))).exports;
assert.equal(typeof wasm.plan_loop_cut,'function');
assert.equal(typeof wasm.loop_cut_layout,'function');
const plain=x=>JSON.parse(JSON.stringify(x));
function close(a,b){
  assert.ok(Cage.length(Cage.add(a,b,-1))<1e-10);
}
function watertight(m){
  const top=Cage.topology(m),border=new Map();
  for(const f of top.all.values())assert.ok(f.count===1||f.count===2);
  for(const f of top.surface)f.ids.forEach((a,i)=>{
    const b=f.ids[(i+1)%4],k=Cage.key([a,b]);
    border.set(k,(border.get(k)||[]).concat(a<b?1:-1));
  });
  for(const [k,v] of border)assert.deepEqual(v.sort(),[-1,1],k);
}
function compare(m,seed,t){
  const bytes=JSON.stringify(m),edge={ids:seed};
  const js=Cage.planLoop(m,edge),native=Cage.planLoop(m,edge,wasm);
  for(const property of ['axes','rails','cells','owners','edges','creases','twisted','vertex'])assert.deepEqual(plain(native[property]),plain(js[property]));
  assert.deepEqual([...native.highChild],[...js.highChild]);
  const candidate=Cage.positionLoop(native,t),back=Cage.planLoop(m,{ids:seed.slice().reverse()},wasm);
  const reverse=Cage.positionLoop(back,1-t);
  assert.deepEqual(plain(candidate.cells),plain(reverse.cells));
  candidate.verts.forEach((p,i)=>close(p,reverse.verts[i]));
  for(const [i,[a,b]] of native.rails.entries()){
    const id=m.verts.length+i;
    close(candidate.verts[id],Cage.add(m.verts[a],Cage.add(m.verts[b],m.verts[a],-1),t));
    if(m.creases[Cage.key([a,b])]){
      for(const end of [a,b])assert.equal(candidate.creases[Cage.key([end,id])],m.creases[Cage.key([a,b])]);
      assert.equal(candidate.creases[Cage.key([a,b])],undefined);
    }
  }
  for(const fraction of [.48,.63,t]){
    const latest=Cage.positionLoop(native,fraction);
    if(fraction===t)assert.deepEqual(plain(latest),plain(candidate),'absolute position is repeatable');
  }
  assert.equal(JSON.stringify(m),bytes);
  assert.deepEqual(plain(Cage.pack(candidate)),plain(Cage.pack(m)));
  watertight(candidate);
  return {plan:native,candidate};
}
const box=Cage.box();
box.creases['0/1']=.6;
const rounded=compare(box,[0,1],.275);
assert.equal(rounded.plan.edges.length,4);
const full=Cage.curl();
const axisCut=compare(full,[16,17],.35);
assert.equal(axisCut.candidate.cells.length,18);
// Reverse local X and Y in one cell. The corresponding support rails still
// place all new vertices on the same physical side of the tapered arm.
full.cells[3]=full.cells[3].map((_,s,c)=>c[s^3]);
assert.ok(compare(full,[16,17],.35).plan.axes.includes(-1));
const inset=Cage.box(),cap=Cage.inset(inset,Cage.topology(inset).surface.find(f=>f.fi===5),.35);
inset.creases[Cage.key(cap.ids.slice(0,2))]=.72;
const part=compare(inset,cap.ids.slice(0,2),.34);
assert.ok(part.plan.axes.includes(0));
const closed=tube(20),closedCut=compare(closed,[0,1],.325);
assert.equal(closedCut.candidate.cells.length,40);
const twisted=tube(12,2);
for(const backend of [null,wasm]){
  const plan=Cage.planLoop(twisted,{ids:[0,1]},backend);
  assert.ok(plan.twisted);
  const mid=Cage.positionLoop(plan,.5);
  watertight(mid);
  const previous=JSON.stringify(twisted);
  assert.throws(()=>Cage.split(twisted,{ids:[0,1]},.4,backend),/reverses/);
  assert.equal(JSON.stringify(twisted),previous);
  for(const [model,t,regex] of [[tube(12,1),.5,/crosses/],[tube(33),.5,/64-cell/],
    [box,.00000001,/fold|invert|collapse|flatten/],[box,1,/between/],[box,NaN,/between/]]){
    const original=JSON.stringify(model);
    assert.throws(()=>Cage.split(model,{ids:[0,1]},t,backend),regex);
    assert.equal(JSON.stringify(model),original);
  }
}
// Drop the frozen guide and compare inherited samples on the seed edge. The
// old curved crease must land exactly at the new non-dyadic chart corner.
const source=Subdivision.patches(rounded.plan.source),candidate=rounded.candidate;
const live=Subdivision.patches(Cage.pack({...candidate,frozen:undefined}));
const rootFace=rounded.plan.source.quads.findIndex(q=>q.ids[0]===0&&q.ids[1]===1);
const side=rounded.plan.top.surface.findIndex(q=>q.fi===rounded.plan.source.quads[rootFace].face&&q.ids.includes(0));
const n=source.n,x=n*.275,left=Math.floor(x),a=source.vertices[source.grids[rootFace][left]];
const b=source.vertices[source.grids[rootFace][left+1]];
close(live.vertices[live.grids[side][live.n]],Cage.add(a,Cage.add(b,a,-1),x-left));
console.log('Passed Rust/JS oriented loop traversal, curved chart transfer, support slide, closed and twisted sheets, crease inheritance and atomic rejection.');
