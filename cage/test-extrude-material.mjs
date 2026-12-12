// Verify that closing a hole changes both the editable quad cage and its SDF.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read=name=>readFileSync(new URL(name,import.meta.url),'utf8');
const scripts=['cage.js','subdivision.js'].map(read).join('\n');
const {Cage,Subdivision}=vm.runInNewContext(scripts+';({Cage,Subdivision})',{TextEncoder,TextDecoder});
const html=read('index.html');
function perforatedBlock(){
  const verts=[],cells=[];
  const id=(x,y,z)=>x+4*y+16*z;
  for(let z=0;z<2;z++)for(let y=0;y<4;y++)for(let x=0;x<4;x++)verts.push([x-1.5,y-1.5,z-.5]);
  for(let y=0;y<3;y++)for(let x=0;x<3;x++)if(x!==1||y!==1){
    cells.push(Array.from({length:8},(_,i)=>id(x+(i&1),y+((i>>1)&1),i>>2)));
  }
  return {verts,cells,creases:{},blend:.18};
}
// Three separate cells. The new plug joins the left and right boxes and
// meets the underside of the third box, whose four controls are independent.
function openJunction(){
  const m={verts:[],cells:[],creases:{},blend:.12};
  for(const [x,y] of [[-1,0],[1,0],[0,1]]){
    m.cells.push(Array.from({length:8},(_,i)=>{
      const id=m.verts.length;
      m.verts.push([x+(i&1),y+((i>>1)&1),(i>>2)-.5]);
      return id;
    }));
  }
  return m;
}
for(const tag of ['kernel','kernel-portable']){
  const encoded=html.match(new RegExp('id="'+tag+'"[^>]*>([^<]+)<'))[1];
  const wasm=new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(encoded,'base64'))).exports;
  Cage.setKernel(wasm);Subdivision.setKernel(wasm);
  function centerField(model){
    const samples=Subdivision.samples(Cage.pack(model));
    const ptr=wasm.input_ptr(samples.data.length);
    new Float32Array(wasm.memory.buffer,ptr,samples.data.length).set(samples.data);
    wasm.prepare(samples.triangles,samples.pairs,model.blend);
    return wasm.field(0,0,0);
  }
  const model=perforatedBlock(),top=Cage.topology(model);
  const faces=top.surface.filter(f=>f.ci===3&&f.fi===1||f.ci===4&&f.fi===0);
  assert.equal(faces.length,2);
  const layer=Cage.beginExtrusion(Cage.checkpoint(model),faces);
  assert.equal(Cage.extrusionContact(model,faces,layer,.4),null);
  const closed=Cage.extrusionContact(model,faces,layer,.51);
  assert.equal(closed.kind,'weld');assert.equal(closed.distance,.5);
  assert.equal(closed.model.cells.length,9);assert.equal(closed.model.verts.length,32);
  assert.equal(closed.walls.length,2,'only the top and bottom of the plug remain exposed');
  for(const face of faces)assert.equal(closed.top.all.get(Cage.key(face.ids)).count,2);
  assert.ok(centerField(model)>0);assert.ok(centerField(closed.model)<0);
  console.log(tag+' closed the block opening with a shared hex and a solid SDF center.');
  const junction=openJunction();
  const ends=Cage.topology(junction).surface.filter(f=>(f.ci===0&&f.fi===1)||(f.ci===1&&f.fi===0));
  const joined=Cage.extrusionContact(junction,ends,Cage.beginExtrusion(Cage.checkpoint(junction),ends),.51);
  assert.equal(joined.model.cells.length,4);assert.equal(joined.model.verts.length,20);
  assert.equal(joined.top.surface.length,18);assert.equal(joined.walls.length,3);
  centerField(joined.model);
  for(let y=.65;y<=1.35;y+=.05)assert.ok(wasm.field(.5,y,0)<-.4,'continuous material across the side weld');
  const outer=joined.top.surface.filter(f=>(f.ci===2&&f.fi===3)||
    (f.ci===3&&f.ids.every(id=>joined.model.verts[id][1]===0)));
  const through=Cage.bridgeFaces(joined.model,outer);
  assert.equal(through.kind,'tunnel');assert.equal(through.count,2);
  centerField(through.model);
  for(let y=-.1;y<=2.1;y+=.1)assert.ok(wasm.field(.5,y,0)>.18,'continuous bore across the former seam');
  console.log(tag+' welded the side of a new plug and cut a two-cell tunnel across the junction.');
  const inset=Cage.box();
  const mouth=Cage.inset(inset,Cage.topology(inset).surface.find(f=>f.fi===5),.26);
  const insetLayer=Cage.beginExtrusion(Cage.checkpoint(inset),[mouth]);
  const pocket=Cage.extrusionContact(inset,[mouth],insetLayer,-.36);
  assert.equal(pocket.kind,'recess');assert.equal(pocket.walls.length,1);
  centerField(pocket.model);
  assert.ok(Array.from({length:31},(_,i)=>wasm.field(0,0,(i-15)/20)).some(d=>d<0),
    'material remains behind the floor');
  const bore=Cage.extrusionContact(inset,[mouth],insetLayer,-2);
  assert.equal(bore.kind,'tunnel');
  for(const id of mouth.ids)assert.ok(bore.walls.some(w=>w.ids.includes(id)),'the cut reuses the inset rim');
  centerField(bore.model);
  for(let i=-20;i<=20;i++)assert.ok(wasm.field(0,0,i/20)>0,'through-bore centerline');
  assert.equal(Cage.extrusionContact(inset,[mouth],insetLayer,-.36).kind,'recess');
  console.log(tag+' reopened the inset pocket at breakthrough and restored its floor on reversal.');
}
