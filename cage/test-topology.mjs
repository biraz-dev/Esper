// Run with node test-topology.mjs.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read=name=>readFileSync(new URL(name,import.meta.url),'utf8');
const {Cage,Topology}=vm.runInNewContext(read('cage.js')+read('topology.js')+';({Cage,Topology})');
function check(top,operation,seed,expected){
  const result=operation(top,{ids:seed});
  assert.deepEqual(Array.from(result,e=>Cage.key(e.ids)).sort(),Array.from(expected,ids=>Cage.key(ids)).sort());
  assert.ok(result.every(e=>top.edges.includes(e)),'selection should contain canonical surface edges');
  assert.equal(new Set(result).size,result.length,'edges should appear once');
}

const box=Cage.topology(Cage.box());
check(box,Topology.loop,[1,0],[[1,0]]);
check(box,Topology.ring,[1,0],[[0,1],[2,3],[4,5],[6,7]]);
check(box,Topology.loop,[0,7],[]);
check(box,Topology.ring,[0,7],[]);

const model=Cage.curl(),top=Cage.topology(model);
const around=[[16,17],[17,19],[19,18],[18,16]];
check(top,Topology.loop,around[0],around);
const longitudinal=model.cells.map(c=>[c[0],c[4]]);
check(top,Topology.loop,longitudinal[4],longitudinal);
check(top,Topology.ring,longitudinal[4],Array.from({length:4},(_,i)=>[16+i,20+i]));

const splitLength=model.cells.length;
const crossEdges=[];
for(let i=0;i<=splitLength;i++){
  crossEdges.push([4*i,4*i+1],[4*i+2,4*i+3]);
}
check(top,Topology.ring,[16,17],crossEdges);

// A self-contact changes the embedding but leaves both traversal directions intact.
const tip=top.surface.find(f=>f.ci===model.cells.length-1 && f.fi===5);
for(const id of tip.ids)model.verts[id][1]-=1.35;
check(Cage.topology(model),Topology.loop,around[1],around);
check(Cage.topology(model),Topology.ring,longitudinal[4],Array.from({length:4},(_,i)=>[16+i,20+i]));
console.log('Passed regular, closed, open, pole and self-contact topology selections.');
const binary=read('index.html').match(/id="kernel"[^>]*>([^<]+)</)[1];
const wasm=new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(binary,'base64'))).exports;
for(const [mode,seed,count,total] of [['face',box.surface[5],5,6],['edge',box.edges[0],5,12],['vertex',{ids:[7]},4,8]]){
  const run=(current,action)=>Topology.changeSelection(box,mode,current,action,wasm);
  const grown=run([seed],'grow');
  assert.equal(grown.length,count);
  const shrunk=run(grown,'shrink');
  assert.equal(shrunk.length,1);assert.equal(Cage.key(shrunk[0].ids),Cage.key(seed.ids));
  assert.equal(run(grown,'invert').length,total-count);
  assert.equal(run(run([],'all'),'shrink').length,total);
}
const nearBase=top.surface.find(f=>f.ci===0);
assert.ok(Topology.changeSelection(top,'face',[nearBase],'grow',wasm).every(f=>f.ci<=1),
  'a fused tip must not become a topological neighbor of the base');
console.log('Rust selection grow, shrink, invert and disconnected contact neighborhoods passed.');
