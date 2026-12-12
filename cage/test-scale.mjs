// Check the same authored solid through portable and vectorized browser paths.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');
const {Cage:C,Subdivision:S,SurfaceCage:overlay,CageProject:P}=vm.runInNewContext(
  ['cage.js','subdivision.js','surface-cage.js','project-file.js'].map(read).join('\n')+
  ';({Cage,Subdivision,SurfaceCage,CageProject})');
const html=read('index.html');
const base=C.box();base.verts[7]=[.81,.56,.91];base.creases={'3/7':.84,'5/7':.84};base.blend=0;
const local=(v,o,s)=>v.map((x,i)=>(x-o[i])/s);
const error=(a,b)=>Math.max(...a.map((v,i)=>Math.abs(v-b[i])));
function copyAt(m,scale,offset){
  const model=C.copy(m);
  model.verts=model.verts.map(p=>p.map((v,i)=>v*scale+offset[i]));
  model.blend*=scale;
  return model;
}

function meshAtOrigin(w,scale){
  const size=w.export_glb(false),bytes=Buffer.from(new Uint8Array(w.memory.buffer,w.export_buffer_ptr(),size));
  const jsonLength=bytes.readUInt32LE(12),doc=JSON.parse(bytes.subarray(20,20+jsonLength));
  const [positions,normals,indices]=doc.bufferViews.map(v=>{
    const start=28+jsonLength+(v.byteOffset||0);
    return bytes.subarray(start,start+v.byteLength);
  });
  for(let i=0;i<positions.length;i+=4)positions.writeFloatLE(positions.readFloatLE(i)/scale,i);
  return {positions,normals,indices};
}

let maxImage=0,maxField=0,maxHandle=0;
for(const tag of ['kernel','kernel-portable']){
  const binary=html.match(new RegExp('id="'+tag+'"[^>]*>([^<]+)<'))[1];
  const w=new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(binary,'base64'))).exports;
  C.setKernel(w);S.setKernel(w);
  let reference;
  for(const [scale,offset] of [[1,[0,0,0]],[1/1024,[0,0,0]],[1024,[0,0,0]],[1/64,[16,-8,4]], [1,[2e6,-1e6,5e5]], [1,[-5e8,2.5e8,-1.25e8]], [1/64,[-2e6,1e6,3e6]]]){
    const m=copyAt(base,scale,offset),cam={target:offset,span:2.05*scale,yaw:.59,pitch:.24};
    const view={preset:'box',show:true,onSurface:true,material:1,camera:cam};
    const saved=P.write(m,view,'face',[],null),restored=P.read(saved).model;
    assert.equal(JSON.stringify(restored.verts),JSON.stringify(m.verts));
    const top=C.topology(restored),pack=C.pack(restored),samples=S.samples(pack);
    const ptr=w.input_ptr(samples.data.length);
    new Float32Array(w.memory.buffer,ptr,samples.data.length).set(samples.data);
    w.prepare(samples.triangles,samples.pairs,m.blend);
    const dims=[0,1,2].map(i=>w.grid_size(i));
    const projected=overlay.build(restored,top,w.field,samples,w).points;
    assert.ok(projected.every(Boolean));
    const coords=projected.map(p=>local(p,offset,scale));
    const fields=[];
    for(let z=-5;z<=5;z++)for(let y=-5;y<=5;y++)for(let x=-5;x<=5;x++){
      const at=[x,y,z].map((v,i)=>v*.12*scale+offset[i]);
      fields.push(w.field(...local(at,samples.origin,1))/scale);
    }
    const width=181,height=141,rp=w.render(width,height,cam.yaw,cam.pitch,cam.span,...local(offset,samples.origin,1));
    const rgba=Buffer.from(new Uint8Array(w.memory.buffer,rp,width*height*4));
    const centered=offset.every(v=>v===0),mesh=centered?meshAtOrigin(w,scale):null;
    if(!reference){reference={coords,fields,dims,rgba,mesh};continue;}
    assert.deepEqual(dims,reference.dims);
    const near=Math.max(...fields.map((d,i)=>Math.abs(reference.fields[i])<.04?Math.abs(d-reference.fields[i]):0));
    assert.ok(near<.0003,'near-surface SDF per unit of scale: '+near);
    assert.ok(coords.every((p,i)=>error(p,reference.coords[i])<.00035),'surface handles in local units');
    if(samples.origin.some(Boolean)){
      const mismatch=rgba.reduce((sum,c,i)=>sum+Math.abs(c-reference.rgba[i]),0)/rgba.length;
      maxImage=Math.max(maxImage,mismatch);maxField=Math.max(maxField,near);
      maxHandle=Math.max(maxHandle,...coords.map((p,i)=>error(p,reference.coords[i])));
      assert.ok(mismatch<.12,'distant matched-camera mean absolute byte difference '+mismatch);
      assert.ok(Number.isFinite(w.pick_depth(...local(offset,samples.origin,1),0,0,1)));
      const getExport=i=>{
        const n=w.export_in_frame(i,false,...samples.origin);
        return Buffer.from(new Uint8Array(w.memory.buffer,w.export_buffer_ptr(),n));
      };
      const glb=getExport(1),len=glb.readUInt32LE(12),doc=JSON.parse(glb.subarray(20,20+len));
      assert.deepEqual(doc.nodes[0].translation,Array.from(samples.origin));
      const [x,y,z]=Array.from({length:3},(_,i)=>glb.readFloatLE(28+len+4*i)+samples.origin[i]);
      const objVertex=getExport(0).toString().match(/^v (.+)$/m)[1].split(' ').map(Number);
      assert.deepEqual(objVertex,[x,y,z],'OBJ stores the transformed GLB vertex');
      const nrrd=getExport(2);
      const origin=nrrd.subarray(0,nrrd.indexOf('\n\n')).toString().match(/space origin: \((.+)\)/)[1].split(',').map(Number);
      assert.ok(origin.every((x,i)=>x<offset[i] && offset[i]-x<1.3*scale),'world-space NRRD placement');
    }
    if(centered){
      assert.deepEqual(rgba,reference.rgba);
      for(const stream of ['positions','normals','indices']){
        assert.ok(mesh[stream].equals(reference.mesh[stream]),'scaled GLB '+stream);
      }
    }
  }
  // A drag can cross the activation threshold or a snapped origin boundary.
  // A camera following the controls must continue to pick the same face.
  function contactDepth(offset){
    const m=copyAt(C.box(),1,[offset,0,0]),s=S.samples(C.pack(m));
    const ptr=w.input_ptr(s.data.length);
    new Float32Array(w.memory.buffer,ptr,s.data.length).set(s.data);
    w.prepare(s.triangles,s.pairs,m.blend);
    const depth=w.pick_depth(offset-s.origin[0],0,0,0,0,1);
    return {depth,frame:s.origin[0]};
  }
  for(const boundary of [1024*1.44,2e6+1]){
    const a=contactDepth(boundary-.001),b=contactDepth(boundary+.001);
    assert.notEqual(a.frame,b.frame);
    assert.ok(Math.abs(a.depth-b.depth)<.0001,'world-space picking is continuous across frame changes');
  }
}
// A small disconnected component must get a useful extrusion even in a
// model containing a much larger cell. Both evaluators suggest the same depth.
const mixed=C.box(),small=copyAt(mixed,1/8,[3,0,0]);
mixed.verts.push(...small.verts);mixed.cells.push(small.cells[0].map(id=>id+8));mixed.blend=0;
for(const fallback of [false,true]){
  if(fallback){C.setKernel(null);S.setKernel(null);}
  for(const scale of [1/1024,1,1024]){
    const m=copyAt(mixed,scale,[0,0,0]);
    const face=C.topology(m).surface.find(f=>f.ci===1&&f.fi===5);
    const initial=C.beginExtrusion(m,[face]);
    assert.ok(Math.abs(initial.distance/scale-.85*1.44/8)<1e-12);
    assert.equal(m.cells.length,3);
    const sliver=C.box();sliver.verts=sliver.verts.map(([x,y,z])=>[x*scale,y*scale,z*scale/10000]);
    assert.throws(()=>C.pack(sliver),/fold|flatten|invert/);
  }
}
console.log('Distant cages: worst mean image byte error',maxImage,'max near-SDF error',maxField,'max projected handle error',maxHandle);
console.log('Scaled SDF samples, projected handles, rendered pixels, mixed-size extrusions and thin-cell rejection agree.');
