// Run with `node test-surface-cage.mjs` after building the browser prototype.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read=name=>readFileSync(new URL(name,import.meta.url),'utf8');
const source=['cage.js','subdivision.js','surface-cage.js','relax.js'].map(read).join('\n');
const {Cage,Subdivision,SurfaceCage,Relax}=vm.runInNewContext(source+';({Cage,Subdivision,SurfaceCage,Relax})');
const encoded=read('index.html').match(/id="kernel"[^>]*>([^<]+)</)[1];
const wasm=new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(encoded,'base64'))).exports;

function prepare(model){
  const packed=Cage.pack(model),top=Cage.topology(model),samples=Subdivision.samples(packed);
  const ptr=wasm.input_ptr(samples.data.length);
  new Float32Array(wasm.memory.buffer,ptr,samples.data.length).set(samples.data);
  wasm.prepare(samples.triangles,packed.contacts.length,model.blend);
  const saved=JSON.stringify(model);
  const expected=SurfaceCage.build(model,top,wasm.field,samples);
  const surface=SurfaceCage.build(model,top,wasm.field,samples,wasm);
  for(let i=0;i<surface.points.length;i++){
    const a=surface.points[i],b=expected.points[i];
    assert.equal(!!a,!!b,'buried and visible handles agree on both projection paths');
    if(a)assert.ok(Cage.length(Cage.add(a,b,-1))<.00015,'native surface placement agrees with the reference');
  }
  assert.equal(JSON.stringify(model),saved,'displaying the cage must preserve the authored model');
  return {top,surface};
}

function checkWelds(top,surface){
  const {n,vertices,edges,faces}=surface,stride=n+1;
  assert.equal(edges.size,top.edges.length);
  assert.equal(faces.size,top.surface.length);
  for(const {ids} of top.surface){
    const chart=faces.get(Cage.key(ids));
    assert.equal(chart.length,stride*stride);
    const corners=[0,n,stride*stride-1,n*stride];
    for(let i=0;i<4;i++){
      const a=ids[i],b=ids[(i+1)%4],start=corners[i],step=(corners[(i+1)%4]-start)/n;
      assert.equal(vertices.get(a),chart[start]);
      const edge=edges.get(Cage.key([a,b]));
      assert.equal(edge.length,stride);
      for(let j=0;j<=n;j++){
        assert.equal(chart[start+j*step],edge[a<b?j:n-j],'adjacent faces share their displayed edge samples');
      }
    }
  }
}
function checkSurface(surface,allowBuried=false){
  const referenced=new Set([...surface.faces.values()].flatMap(chart=>Array.from(chart)));
  let visible=0;
  for(const id of referenced){
    const p=surface.points[id];
    if(p===null&&allowBuried)continue;
    assert.ok(p?.length===3&&p.every(Number.isFinite),'valid displayed point');
    assert.ok(Math.abs(wasm.field(...p))<.003,'displayed point must be on the current field');
    visible++;
  }
  assert.ok(visible>referenced.size/2,'the exposed cage remains available');
}

const box=Cage.box();
let {top,surface}=prepare(box);
checkWelds(top,surface);checkSurface(surface);

// An inset or frozen-field preview can supply a different guide for the
// same topology. Its lookups must follow the supplied grid numbering.
{
  const guide=Subdivision.patches(Cage.pack(box)),last=guide.vertices.length-1;
  const reversed={...guide,vertices:guide.vertices.slice().reverse(),grids:guide.grids.map(grid=>grid.map(i=>last-i))};
  const preview=SurfaceCage.build(box,top,wasm.field,null,wasm,reversed);
  checkWelds(top,preview);
  for(const [id,i] of surface.vertices){
    assert.equal(preview.vertices.get(id),last-i);
    assert.deepEqual(preview.points[last-i],surface.points[i]);
  }
  const restored=SurfaceCage.build(box,top,wasm.field,null,wasm,guide);
  assert.deepEqual(restored.vertices,surface.vertices);
  assert.deepEqual(restored.points,surface.points);
}

// Compare the same representable chart samples in two coordinate frames.
// A large document origin must not shift the falloff around the picked point.
{
  const origin=2**44,item=top.surface[5],grid=surface.faces.get(Cage.key(item.ids));
  const shifted=surface.points.map(p=>p?.map(v=>origin+v));
  const local=shifted.map(p=>p?.map(v=>v-origin));
  const start=surface.n+1;
  const hit={item,anchor:[[grid[start],.34],[grid[start+1],.31],[grid[start+surface.n+2],.35]]};
  function gains(points){
    const weights=new Float64Array(box.verts.length);
    Relax.footprint({...surface,points},top,weights.length)(hit,.04,.9,weights);
    return weights;
  }
  assert.deepEqual(gains(shifted),gains(local),'brush falloff follows the same triangle after translation');
}

const vertex=surface.points[surface.vertices.get(7)];
assert.ok(box.verts[7].every((x,i)=>x-vertex[i]>.30),'displayed vertex follows the rounded box');
const edge=surface.edges.get('3/7');
const halfway=surface.points[edge[surface.n/2]];
const chord=Cage.mean([surface.points[edge[0]],surface.points[edge.at(-1)]]);
assert.ok(Cage.length(Cage.add(halfway,chord,-1))>.03,'displayed edge follows the curved patch');
box.creases['3/7']=.85;
const creased=prepare(box).surface;
checkSurface(creased);
assert.ok(Cage.length(Cage.add(creased.points[creased.edges.get('3/7')[creased.n/2]],halfway,-1))>.05,
  'crease edits move the display edge onto the new field');

const mid=Cage.split(box,{ids:[3,7]});
({top,surface}=prepare(box));
checkWelds(top,surface);checkSurface(surface);
assert.ok(surface.points[surface.vertices.get(mid)],'new loop vertex exists while the field is frozen');
delete box.frozen;
box.verts[mid][0]+=.10;
({top,surface}=prepare(box));
checkWelds(top,surface);checkSurface(surface);

const tentacle=Cage.curl(),base=Cage.copy(tentacle.verts);
const cap=Cage.topology(tentacle).surface.find(f=>f.ci===tentacle.cells.length-1&&f.fi===5);
const normal=Cage.normal(cap.ids.map(i=>base[i]));
let original;
for(const travel of [0,1.35,0]){
  for(const id of cap.ids)tentacle.verts[id]=Cage.add(base[id],normal,travel);
  ({top,surface}=prepare(tentacle));
  checkWelds(top,surface);checkSurface(surface,travel>0);
  if(!travel){
    const capPosition=surface.points[surface.vertices.get(cap.ids[0])];
    if(original)assert.deepEqual(capPosition,original,'pulling the tip free restores its control display');
    original=capPosition.slice();
  }
}
console.log('Surface cage passed field, topology, crease, loop and self-contact checks.');

