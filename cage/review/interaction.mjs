// Run with node a working branch [previous source directory].
// Warm per-operation medians for local profiling. No timing thresholds in CI.
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const root=fileURLToPath(new URL('../',import.meta.url));
function load(dir){
  const read=f=>readFileSync(join(dir,f),'utf8');
  const js=['cage.js','subdivision.js','surface-grab.js','surface-cage.js'].map(read).join('\n');
  const api=vm.runInNewContext(js+';({Cage,Subdivision,SurfaceGrab,SurfaceCage})',{performance});
  const bytes=Buffer.from(read('index.html').match(/id="kernel"[^>]*>([^<]+)</)[1],'base64');
  const w=new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
  api.Cage.setKernel(w);api.Subdivision.setKernel(w);
  return {...api,w};
}
const builds=[process.argv[2],root].filter(Boolean).map(load);
function measure(label,setup,n=24){
  const jobs=builds.map(build=>({run:setup(build),times:[]}));
  const reversed=jobs.slice().reverse();
  for(let i=-8;i<n;i++){
    for(const {run,times} of (i%2?jobs:reversed)){
      const action=run(i),start=performance.now();
      action();
      if(i>=0)times.push(performance.now()-start);
    }
  }
  console.log(label.padEnd(26),...jobs.map(({times})=>{
    times.sort((a,b)=>a-b);
    return ((times[(n-1)>>1]+times[n>>1])/2).toFixed(2).padStart(10);
  }));
}
console.log('Median milliseconds'.padEnd(26),...(builds.length===2?['  Previous']:[]),'   Current');

measure('Surface Grab, 64 cells',({Cage:C,Subdivision:S,SurfaceGrab:G,SurfaceCage:SC,w})=>{
  const m=C.box();
  while(m.cells.length<64){
    const i=m.verts.length;
    m.verts.push(...m.verts.slice(-4).map(([x,y,z])=>[x,y,z+.6]));
    m.cells.push([...m.cells.at(-1).slice(-4),i,i+1,i+2,i+3]);
  }
  const p=C.pack(m),top=C.topology(m),sample=S.samples(p),{vertices,grids}=sample.guide;
  const grid=grids[Math.floor(grids.length*.72)],pt=vertices[grid[Math.floor(grid.length*.51)]];
  return i=>{
    const skin=G.create(w),point=C.add(pt,[.01,.023,-.033],(i+8)*.004);
    return ()=>{
      const hit=skin.pick(m,top,sample,p,point,.005),plan=skin.measure(m,top,hit,'surface',[],.45);
      SC.influence(m,top,plan.movable,plan.anchor,G.influence(plan,.45).weights);
    };
  };
},60);

function upload({Cage,Subdivision,w},m){
  const p=Cage.pack(m),s=Subdivision.samples(p);
  const ptr=w.input_ptr(s.data.length);
  new Float32Array(w.memory.buffer,ptr,s.data.length).set(s.data);
  return {p,args:[s.triangles,p.contacts.length,m.blend]};
}
for(const name of ['box','curl','needle','crossing']){
  measure('Field, '+name,build=>{
    const {Cage,w}=build;
    const base=Cage[name]?Cage[name]():JSON.parse(readFileSync(join(root,'examples',name+'.esper'))).model;
    return i=>{
      const m=structuredClone(base);
      m.verts[0][0]+=.0005*((i+8)%6);
      const {p,args}=upload(build,m);
      return p.contacts.length||Object.values(p.creases).some(x=>x>.6)
        ?()=>w.prepare_exact_edit(...args):()=>w.prepare_for_view(...args,.018);
    };
  });
}
function fine(build){
  const {w,Cage}=build;
  w.prepare(...upload(build,Cage.curl()).args);
  assert.ok(w.inspect_mesh(true,.17,.2)>0);
  return w;
}
measure('Fine curl, 900×450',build=>{
  const w=fine(build);
  return i=>()=>w.inspect_frame(900,450,i*.06,.17,3.2,0,0,0,.8,false,false);
});
measure('Fine curl, preview GLB',build=>{
  const w=fine(build);
  return ()=>w.inspect_glb?()=>w.inspect_glb(0,0,0):()=>w.export_in_frame(1,true,0,0,0);
},12);
