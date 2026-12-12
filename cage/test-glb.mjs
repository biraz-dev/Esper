import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import vm from 'node:vm';

const read=f=>readFileSync(new URL(f,import.meta.url),'utf8');
const {Cage,Subdivision}=vm.runInNewContext(read('cage.js')+read('subdivision.js')+';({Cage,Subdivision})');
const wasm=new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(read('index.html').match(/id="kernel"[^>]*>([^<]+)</)[1],'base64'))).exports;
Cage.setKernel(wasm);Subdivision.setKernel(wasm);
function inspect(model,fine,path){
  const packed=Cage.pack(model),samples=Subdivision.samples(packed),ptr=wasm.input_ptr(samples.data.length);
  new Float32Array(wasm.memory.buffer,ptr,samples.data.length).set(samples.data);
  wasm.prepare(samples.triangles,packed.contacts.length,model.blend);
  const bytes=n=>Buffer.from(new Uint8Array(wasm.memory.buffer,wasm.export_buffer_ptr(),n));
  const obj=bytes(wasm.export_obj_density(fine)).toString(),positions=[],normals=[],polygons=[];
  for(const line of obj.split('\n')){
    const [type,...args]=line.split(' ');
    if(type==='v')positions.push(args.map(Number));else if(type==='vn')normals.push(args.map(Number));
    else if(type==='f')polygons.push(args.map(v=>Number(v.split('/')[0])-1));
  }
  const file=bytes(wasm.export_glb(fine));
  assert.equal(file.toString('ascii',0,4),'glTF');assert.equal(file.readUInt32LE(4),2);assert.equal(file.readUInt32LE(8),file.length);
  const jsonLength=file.readUInt32LE(12),chunk=20+jsonLength;
  assert.equal(jsonLength%4,0);assert.equal(file.toString('ascii',16,20),'JSON');
  const doc=JSON.parse(file.toString('utf8',20,chunk)),data=file.subarray(chunk+8);
  assert.equal(doc.asset.version,'2.0');assert.equal(file.toString('ascii',chunk+4,chunk+8),'BIN\0');
  assert.equal(file.readUInt32LE(chunk),data.length);assert.ok(data.length-doc.buffers[0].byteLength<4);
  assert.equal(data.length%4,0);
  assert.equal(doc.meshes[doc.nodes[doc.scenes[doc.scene].nodes[0]].mesh].primitives.length,1);
  const primitive=doc.meshes[0].primitives[0];
  const get=id=>{const a=doc.accessors[id],v=doc.bufferViews[a.bufferView];
    assert.equal((v.byteOffset||0)%4,0);assert.ok((v.byteOffset||0)+v.byteLength<=data.length);
    return [a,data.subarray(v.byteOffset||0,(v.byteOffset||0)+v.byteLength)];};
  const [pa,p]=get(primitive.attributes.POSITION),[na,n]=get(primitive.attributes.NORMAL),[ia,ib]=get(primitive.indices);
  assert.equal(pa.count,positions.length);assert.equal(na.count,normals.length);assert.equal(pa.type,'VEC3');assert.equal(na.componentType,5126);
  const lo=[Infinity,Infinity,Infinity],hi=lo.map(x=>-x);
  for(let i=0;i<pa.count;i++){
    const xyz=[0,1,2].map(j=>p.readFloatLE(i*12+j*4)),unit=[0,1,2].map(j=>n.readFloatLE(i*12+j*4));
    assert.ok(Math.abs(Math.hypot(...unit)-1)<2e-6);
    for(let j=0;j<3;j++){assert.equal(Math.fround(positions[i][j]),xyz[j],'OBJ coordinates round-trip to their GLB float32 values');assert.ok(Math.abs(unit[j]-normals[i][j])<2e-6);
      lo[j]=Math.min(lo[j],xyz[j]);hi[j]=Math.max(hi[j],xyz[j]);}
  }
  for(let j=0;j<3;j++){assert.equal(Math.fround(pa.min[j]),lo[j]);assert.equal(Math.fround(pa.max[j]),hi[j]);}
  const short=ia.componentType===5123;
  assert.equal(short,pa.count<=65535);assert.equal(ia.count,polygons.reduce((s,f)=>s+3*(f.length-2),0));assert.equal(ib.length,ia.count*(short?2:4));
  const at=i=>short?ib.readUInt16LE(i*2):ib.readUInt32LE(i*4);
  const edges=new Map();
  for(let i=0;i<ia.count;i+=3){const tri=[at(i),at(i+1),at(i+2)];assert.equal(new Set(tri).size,3);
    for(let j=0;j<3;j++){const a=tri[j],b=tri[(j+1)%3];assert.ok(a<pa.count);
      const key=Math.min(a,b)*pa.count+Math.max(a,b),flags=edges.get(key)||0,flag=a<b?1:2;
      assert.equal(flags&flag,0,'each edge has one face in each orientation');edges.set(key,flags|flag);}}
  assert.ok([...edges.values()].every(v=>v===3));assert.equal(wasm.obj_faces(),ia.count/3);
  assert.equal(pa.count-edges.size+ia.count/3,2,'rounded fixture has genus zero');
  console.log(JSON.stringify({fine,vertices:pa.count,triangles:ia.count/3,indexBits:short?16:32,glbBytes:file.length,objBytes:Buffer.byteLength(obj)}));
  if(path)writeFileSync(path,file);
}
const box=Cage.box();
const face=Cage.topology(box).surface.find(f=>f.fi===5);
Cage.extrude(box,face);
inspect(box,false,process.argv[2]);
inspect(box,true,process.argv[3]);
const tiny=Cage.box();
tiny.verts=tiny.verts.map(p=>p.map(v=>v*1e-6));
tiny.blend*=1e-6;
inspect(tiny,false);
