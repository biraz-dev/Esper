// Read the attached NRRD as a downstream volume tool and compare the
// reconstructed signed field with the same geometry in the live Rust scene.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import vm from 'node:vm';
const read=f=>readFileSync(new URL(f,import.meta.url),'utf8');
const {Cage,Subdivision}=vm.runInNewContext(read('cage.js')+read('subdivision.js')+';({Cage,Subdivision})');
const binary=read('index.html').match(/id="kernel"[^>]*>([^<]+)</)[1];
const wasm=new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(binary,'base64'))).exports;
Cage.setKernel(wasm);Subdivision.setKernel(wasm);
function inspect(model,save){
  const p=Cage.pack(model),s=Subdivision.samples(p),ptr=wasm.input_ptr(s.data.length);
  new Float32Array(wasm.memory.buffer,ptr,s.data.length).set(s.data);
  wasm.prepare(s.triangles,p.contacts.length,model.blend);
  const len=wasm.export_nrrd(),data=Buffer.from(new Uint8Array(wasm.memory.buffer,wasm.export_buffer_ptr(),len));
  const offset=data.indexOf('\n\n')+2,header=data.subarray(0,offset).toString('ascii');
  assert.match(header,/^NRRD0005\n/);assert.match(header,/\ntype: float\n/);
  assert.match(header,/\nspace: 3D-right-handed\n/);assert.match(header,/\nendian: little\nencoding: raw\n/);
  const match=field=>header.match(new RegExp('\\n'+field+': (.+)\\n'))[1];
  const vector=s=>s.slice(1,-1).split(',').map(Number);
  const size=match('sizes').split(' ').map(Number),origin=vector(match('space origin'));
  const axes=match('space directions').split(' ').map(vector),h=axes[0][0];
  assert.deepEqual(axes,[[h,0,0],[0,h,0],[0,0,h]]);
  assert.deepEqual(size,[0,1,2].map(i=>wasm.grid_size(i)));
  assert.equal(len,offset+size.reduce((a,n)=>a*n,4));
  let rng=773,inside=0,outside=0,worst=0;
  for(let i=0;i<1600;i++){
    const q=size.map(n=>{rng=(Math.imul(rng,1664525)+1013904223)>>>0;return rng/4294967296*(n-1);});
    const base=q.map(Math.floor),frac=q.map((v,i)=>v-base[i]);let sum=0;
    for(let j=0;j<8;j++){
      const bits=[j&1,(j>>1)&1,j>>2],x=base[0]+bits[0],y=base[1]+bits[1],z=base[2]+bits[2];
      const weight=bits.reduce((w,b,k)=>w*(b?frac[k]:1-frac[k]),1);
      sum+=weight*data.readFloatLE(offset+4*(x+size[0]*(y+size[1]*z)));
    }
    const native=wasm.field(...q.map((v,a)=>origin[a]+h*v));
    worst=Math.max(worst,Math.abs(sum-native));if(sum<0)inside++;else outside++;
  }
  assert.ok(inside>0&&outside>0);assert.ok(worst<.000008,'NRRD trilinear residual '+worst);
  if(save)writeFileSync(save,data);
}
const m=Cage.box(),cap=Cage.inset(m,Cage.topology(m).surface[5]);
delete m.frozen;for(const i of cap.ids)m.verts[i][2]+=.88;
inspect(m);
const curl=Cage.curl(),tip=Cage.topology(curl).surface.find(f=>f.ci===8&&f.fi===5);
const normal=Cage.normal(tip.ids.map(id=>curl.verts[id]));
for(const id of tip.ids)curl.verts[id]=Cage.add(curl.verts[id],normal,1.35);
inspect(curl,process.argv[2]);console.log('Float32 NRRD headers, dimensions, origin, signs and 3,200 world-space samples agree with the settled SDF.');
