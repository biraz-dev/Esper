// Run with `node test-surface.mjs` after building the standalone preview.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read=name=>readFileSync(new URL(name,import.meta.url),'utf8');
const {Cage,Subdivision}=vm.runInNewContext(read('cage.js')+read('subdivision.js')+';({Cage,Subdivision})');
const embedded=read('index.html').match(/id="kernel"[^>]*>([^<]+)</)[1];
const wasm=new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(embedded,'base64'))).exports;

function prepare(model){
  const packed=Cage.pack(model),samples=Subdivision.samples(packed);
  const ptr=wasm.input_ptr(samples.data.length);
  new Float32Array(wasm.memory.buffer,ptr,samples.data.length).set(samples.data);
  wasm.prepare(samples.triangles,packed.contacts.length,model.blend);
}
function radius(dir){
  let inside=0,outside=1.8;
  for(let i=0;i<23;i++){
    const r=(inside+outside)/2;
    if(wasm.field(...dir.map(v=>v*r))<0)inside=r;else outside=r;
  }
  return (inside+outside)/2;
}
function checkSmoothBox(){
  const m=Cage.box();
  prepare(m);
  assert.ok(Math.abs(radius([1,0,0])-.605)<.007,'rounded face center');
  assert.ok(Math.abs(radius(Cage.unit([1,1,1]))-.72*Math.sqrt(3)/2)<.007,'valence-three corner limit');
  const direction=Cage.unit([1,1,0]);
  let last=radius(direction);
  for(const weight of [.33,.66,1]){
    m.creases['3/7']=weight;
    prepare(m);
    const r=radius(direction);
    assert.ok(r>last+.01,'edge approaches the cage as crease sharpness increases');
    last=r;
  }
}
function checkCreaseEndpoint(){
  for(const model of [Cage.box(),Cage.curl()]){
    const cap=Cage.topology(model).surface.find(face=>face.fi===5&&face.ci===model.cells.length-1);
    function guide(weight){
      cap.ids.forEach((id,i)=>model.creases[Cage.key([id,cap.ids[(i+1)%4]])]=weight);
      return Subdivision.patches(Cage.pack(model)).vertices;
    }
    for(const weight of [.75,.9999]){
      const before=guide(weight),after=guide(weight+.0001);
      const displacement=Math.max(...before.map((p,i)=>Math.hypot(...p.map((x,a)=>x-after[i][a]))));
      assert.ok(displacement<.0003,'crease slider stays continuous at '+weight);
    }
  }
}
checkCreaseEndpoint();
function checkRefinement(){
  const probes=Array.from({length:43},(_,i)=>Cage.unit([Math.cos(i),Math.sin(i),Math.cos(1.8*i)]));
  for(const edge of [[0,1],[0,2],[0,4]]){
    const m=Cage.box();
    prepare(m);
    const rest=probes.map(radius),original=Cage.pack(m);
    const mid=Cage.split(m,{ids:edge});
    assert.deepEqual(Cage.pack(m),original);
    delete m.frozen;
    m.verts[mid][0]+=.0001;
    prepare(m);
    assert.ok(probes.every((dir,i)=>Math.abs(radius(dir)-rest[i])<.002),'first edit after split');
  }
}
function enclosedHoles(){
  const n=110,grid=new Uint8Array(n*n);
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    grid[y*n+x]=Number(wasm.field((x-n/2)*.043,(y-n/2)*.043,0)<=0);
  }
  let enclosed=0;
  for(let start=0;start<grid.length;start++){
    if(grid[start])continue;
    const pending=[start];grid[start]=2;let reachesBoundary=false;
    while(pending.length){
      const i=pending.pop(),x=i%n,y=Math.floor(i/n);
      if(!x||x===n-1||!y||y===n-1)reachesBoundary=true;
      for(const j of [x?i-1:-1,x<n-1?i+1:-1,y?i-n:-1,y<n-1?i+n:-1]){
        if(j>=0&&!grid[j]){grid[j]=2;pending.push(j);}
      }
    }
    if(!reachesBoundary)enclosed++;
  }
  return enclosed;
}
function checkFusion(){
  const m=Cage.curl(),base=Cage.copy(m.verts);
  const tip=Cage.topology(m).surface.find(f=>f.ci===m.cells.length-1&&f.fi===5);
  const n=Cage.normal(tip.ids.map(i=>base[i]));
  for(const [travel,holes] of [[0,0],[1.35,1],[0,0]]){
    for(const id of tip.ids)m.verts[id]=Cage.add(base[id],n,travel);
    prepare(m);
    assert.equal(enclosedHoles(),holes,'tentacle cross-section at travel '+travel);
    if(travel){
      const shoulder=[-1.045,-.399,.08];
      assert.ok(wasm.field(...shoulder)<0,'blended contact shoulder');
      m.blend=0;prepare(m);
      assert.ok(wasm.field(...shoulder)>0,'hard union at the same point');
      m.blend=.24;
    }
  }
}
// Both cases used to puff up when convex cage hulls overlapped while their
// visible skins were still separate. Check the field where a collar appeared.
function checkNearMiss(model,lo,hi){
  function scan(blend){
    model.blend=blend;prepare(model);
    const fields=[];
    for(let y=lo[1];y<hi[1];y+=.025)for(let x=lo[0];x<hi[0];x+=.025){
      fields.push(wasm.field(x,y,.1));
    }
    return fields;
  }
  const hard=scan(0),soft=scan(.24);
  assert.ok(hard.every((v,i)=>Math.abs(v-soft[i])<.00002),'untouched skin is independent of junction blend');
}
const arm=Cage.curl();
const end=Cage.topology(arm).surface.find(f=>f.ci===arm.cells.length-1&&f.fi===5);
const insetArm=Cage.copy(arm),center=Cage.inset(insetArm,end);
delete insetArm.frozen;
for(const id of center.ids)insetArm.verts[id][1]-=.001;
checkNearMiss(insetArm,[-1.4,-.1],[0,1.8]);
const direction=Cage.normal(end.ids.map(i=>arm.verts[i]));
for(const id of end.ids)arm.verts[id]=Cage.add(arm.verts[id],direction,.62);
checkNearMiss(arm,[-1.3,-.9],[-.3,.2]);
checkSmoothBox();checkRefinement();checkFusion();
console.log('Passed subdivision profile, crease, loop editing, and reversible self-fusion checks.');
