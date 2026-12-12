// Exercise the browser's Rust subdivision path against the original chart evaluator.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read=n=>readFileSync(new URL(n,import.meta.url),'utf8'),js=read('cage.js')+read('subdivision.js')+';({Cage,Subdivision})';
const reference=vm.runInNewContext(js),native=vm.runInNewContext(js);
const bytes=Buffer.from(read('index.html').match(/id="kernel"[^>]*>([^<]+)</)[1],'base64');
const wasm=new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
native.Subdivision.setKernel(wasm);
const cases=[];
const box=reference.Cage.box(),curl=reference.Cage.curl();
cases.push(box,curl);
for(const weight of [.1,.75,.89,.999,1]){
  const m=reference.Cage.copy(box),f=reference.Cage.topology(m).surface[5];
  for(const [i,v] of f.ids.entries())m.creases[reference.Cage.key([v,f.ids[(i+1)%4]])]=weight;
  cases.push(m);
}
const inset=reference.Cage.copy(box),cap=reference.Cage.inset(inset,reference.Cage.topology(inset).surface[5]);
delete inset.frozen;
for(const v of cap.ids)inset.verts[v][2]+=.9;cases.push(inset);
const collar=reference.Cage.copy(inset);
reference.Cage.extrude(collar,reference.Cage.topology(collar).surface.find(f=>f.ci===1&&f.fi===5));
cases.push(collar);
const bigger=reference.Cage.copy(curl);
for(let i=0;i<5;i++)reference.Cage.inset(bigger,reference.Cage.topology(bigger).surface.find(f=>f.ci===i&&f.fi===1));
delete bigger.frozen;cases.push(bigger);
// Extruding an inherited patch fits the first refinement net, then applies
// the remaining Rust layers. Exercise the edit itself on both engines.
for(const weight of [0,.4,.98,1]){
  const a=reference.Cage.copy(inset),b=native.Cage.copy(inset);
  for(const [lib,m] of [[reference,a],[native,b]]){
    const cap=lib.Cage.topology(m).surface.find(f=>f.ci===0&&f.fi===5);
    for(const [j,id] of cap.ids.entries())m.creases[lib.Cage.key([id,cap.ids[(j+1)%4]])]=weight;
    lib.Cage.extrude(m,cap);
  }
  const pa=reference.Subdivision.patches(reference.Cage.pack(a)),pb=native.Subdivision.patches(native.Cage.pack(b));
  const error=Math.max(...pa.vertices.map((v,i)=>Math.hypot(...v.map((x,k)=>x-pb.vertices[i][k]))));
  assert.ok(error<2e-6,'fitted rim and wall positions match: '+error);
}
for(const m of [...cases,box,curl,inset]){
  const a=reference.Subdivision.patches(reference.Cage.pack(m));
  const b=native.Subdivision.patches(native.Cage.pack(native.Cage.copy(m)));
  assert.equal(a.vertices.length,b.vertices.length);assert.equal(a.quads.length,b.quads.length);
  assert.equal(JSON.stringify(a.quads),JSON.stringify(b.quads),'all shared child edges and owning cells agree');
  assert.equal(JSON.stringify(a.grids),JSON.stringify(b.grids),'all oriented face chart sample indices agree');
  let max=0;
  for(let i=0;i<a.vertices.length;i++){
    for(let k=0;k<3;k++)max=Math.max(max,Math.abs(a.vertices[i][k]-b.vertices[i][k]));
  }
  assert.ok(max<1e-10,'translated, creased and inherited chart positions agree: '+max);
}
// A contact query can grow Wasm memory while samples are being assembled.
// Keep both the triangle stream and its inherited tangent suffix in owned memory.
const crossed=native.Cage.copy(box);
const first=crossed.verts.length;
crossed.verts.push(...box.verts.map(([x,y,z])=>[x+.65,y+.12,z+.09]));
crossed.cells.push(box.cells[0].map(id=>id+first));
const packCrossed=()=>native.Cage.pack(crossed);
const chart=packCrossed(),n=native.Subdivision.patches(chart).n;
crossed.detail={tangents:{[native.Cage.key(chart.quads[0].ids)]:Array(6*n*n).fill(15)}};
const expected=native.Subdivision.samples(packCrossed());
const bytesOf=data=>Buffer.from(data.buffer,data.byteOffset,data.byteLength);
const saved=Buffer.from(bytesOf(expected.data));
assert.ok(expected.pairs>0);
const suffix=expected.triangles*10+expected.pairs*2;
assert.equal(expected.data.length,suffix+expected.triangles*3);
assert.equal(expected.data[suffix],15);
let discoveries=0;
native.Subdivision.setKernel({...wasm,find_contacts(){
  const count=wasm.find_contacts();
  wasm.memory.grow(1);
  discoveries++;
  return count;
}});
for(const contactsFirst of [false,true]){
  const packed=packCrossed();
  if(contactsFirst)assert.equal(packed.contacts.length,expected.pairs);
  const actual=native.Subdivision.samples(packed);
  assert.equal(actual.data.byteLength,actual.data.buffer.byteLength);
  assert.deepEqual(bytesOf(actual.data),saved);
}
assert.equal(discoveries,2);
assert.deepEqual(bytesOf(expected.data),saved);
console.log('Native and standalone subdivision agree across topology changes and crease endpoints. Contact samples retain inherited tangents across Wasm growth.');
