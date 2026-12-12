import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read=n=>readFileSync(new URL(n,import.meta.url),'utf8');
const {Cage,Subdivision}=vm.runInNewContext(read('cage.js')+read('subdivision.js')+';({Cage,Subdivision})');
const bytes=Buffer.from(read('index.html').match(/id="kernel"[^>]*>([^<]+)</)[1],'base64');
const w=new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
function test(m,cam){
  const packed=Cage.pack(m),s=Subdivision.samples(packed),ptr=w.input_ptr(s.data.length);
  new Float32Array(w.memory.buffer,ptr,s.data.length).set(s.data);
  const [width,height]=[320,240],pixel=cam[2]/height;
  function render(preview){
    if(preview)w.prepare_for_view(s.triangles,packed.contacts.length,m.blend,pixel);
    else w.prepare(s.triangles,packed.contacts.length,m.blend);
    w.render_preview(width,height,...cam);
    return new Float32Array(w.memory.buffer,w.depth_ptr(),width*height).slice();
  }
  const lighting=()=>Buffer.from(new Uint8Array(w.memory.buffer,w.orbit_normals(),8*w.grid_size(0)*w.grid_size(1)*w.grid_size(2)));
  const exact=render(false),normalGrid=lighting(),fast=render(true);
  if(packed.contacts.length)assert.deepEqual(fast,exact,'self-contact and near-contact always use the final field resolution');
  for(let i=0;i<exact.length;i++){
    if(Number.isFinite(exact[i])===Number.isFinite(fast[i]))continue;
    const x=i%width,y=Math.floor(i/width);
    let nearby=false;
    for(let yy=Math.max(0,y-1);yy<=Math.min(height-1,y+1);yy++){
      for(let xx=Math.max(0,x-1);xx<=Math.min(width-1,x+1);xx++){
        const j=yy*width+xx;
        if(Number.isFinite(exact[i])===Number.isFinite(fast[j]))nearby=true;
      }
    }
    assert.ok(nearby,'preview silhouette agrees within an interactive pixel');
  }
  const errors=[];
  for(let i=1;i<exact.length-1;i++){
    if([i-1,i,i+1].some(j=>!Number.isFinite(exact[j])||!Number.isFinite(fast[j])))continue;
    if(Math.abs(exact[i-1]-exact[i+1])<pixel*3)errors.push(Math.abs(exact[i]-fast[i]));
  }
  errors.sort((a,b)=>a-b);assert.ok(errors[Math.floor(errors.length*.99)]<pixel*.15);
  assert.deepEqual(render(false),exact,'releasing an edit restores the exact depth');
  assert.ok(normalGrid.equals(lighting()),'the restored full-resolution normal grid must be independent of preview history');
}
const m=Cage.box(),b=[.55,.32,3.4,0,0,0];test(m,b);
const f=Cage.inset(m,Cage.topology(m).surface.find(x=>x.fi===5));delete m.frozen;
for(const i of f.ids)m.verts[i][2]+=.85;test(m,b);
const arm=Cage.curl(),cam=[.17,.2,4,-.1,.2,0];test(arm,cam);
const tip=Cage.topology(arm).surface.find(f=>f.ci===8&&f.fi===5),n=Cage.normal(tip.ids.map(i=>arm.verts[i]));
for(const i of tip.ids)arm.verts[i]=Cage.add(arm.verts[i],n,1.35);test(arm,cam);
console.log('Interactive silhouettes, interior pixel depths, exact self-contact and full-quality settling passed.');

// Compare every distance and packed shading sample through one uninterrupted
// edit. A fresh instance is the reference at each step, including tangent-only
// changes where the distance field itself has no dirty region.
const html=read('index.html');
for(const tag of ['kernel','kernel-portable']){
  const binary=Buffer.from(html.match(new RegExp('id="'+tag+'"[^>]*>([^<]+)<'))[1],'base64');
  const module=new WebAssembly.Module(binary),instance=()=>new WebAssembly.Instance(module).exports;
  const warm=instance(),curl=Cage.curl();
  Cage.setKernel(warm);Subdivision.setKernel(warm);
  function compare(model,pixel,tilt=false,exact=false){
    const pack=Cage.pack(model),sample=Subdivision.samples(pack);
    const base=10*sample.triangles+2*pack.contacts.length;
    const data=tilt?new Float32Array(base+3*sample.triangles):sample.data;
    if(tilt){data.set(sample.data);data.fill(400,base,base+3*Math.floor(sample.triangles/3));}
    const cold=instance();
    for(const kernel of [warm,cold]){
      const ptr=kernel.input_ptr(data.length);
      new Float32Array(kernel.memory.buffer,ptr,data.length).set(data);
      if(exact&&kernel===warm)kernel.prepare_exact_edit(sample.triangles,pack.contacts.length,model.blend);
      else if(exact)kernel.prepare(sample.triangles,pack.contacts.length,model.blend);
      else kernel.prepare_for_view(sample.triangles,pack.contacts.length,model.blend,pixel);
    }
    const dims=[0,1,2].map(i=>warm.grid_size(i));
    assert.deepEqual(dims,[0,1,2].map(i=>cold.grid_size(i)));
    const nodes=dims.reduce((a,b)=>a*b);
    for(const [ptr,width] of [['orbit_distances',4],['orbit_normals',8]]){
      const bytes=k=>Buffer.from(k.memory.buffer,k[ptr](),nodes*width);
      assert.ok(bytes(warm).equals(bytes(cold)),tag+' '+ptr+' must match fresh preparation');
    }
    return Buffer.from(new Uint8Array(warm.memory.buffer,warm.orbit_normals(),8*nodes));
  }
  compare(curl,.018);
  curl.verts[8][2]+=.007;
  const normal=compare(curl,.018);
  assert.ok(!normal.equals(compare(curl,.018,true)),'changing only tangent data changes the shading');
  compare(curl,.018);
  compare(curl,.035);
  const cap=Cage.topology(curl).surface.find(f=>f.ci===8&&f.fi===5);
  const dir=Cage.normal(cap.ids.map(i=>curl.verts[i]));
  for(const i of cap.ids)curl.verts[i]=Cage.add(curl.verts[i],dir,1.35);
  compare(curl,.035);
  compare(curl,0,false,true);
  for(const i of cap.ids)curl.verts[i]=Cage.add(curl.verts[i],dir,.012);
  compare(curl,0,false,true);
  compare(curl,0);
  for(const i of cap.ids)curl.verts[i]=Cage.add(curl.verts[i],dir,-1.362);
  compare(curl,.018);
  const ridge=Cage.topology(curl).edges.find(edge=>edge.ids.includes(8));
  curl.creases[Cage.key(ridge.ids)]=.92;
  for(const step of [.004,.006,-.01]){
    curl.verts[8][2]+=step;
    compare(curl,0,false,true);
  }
}
console.log('Consecutive edits, tangent changes, density changes, contact and settlement match cold preparation in both kernels.');
