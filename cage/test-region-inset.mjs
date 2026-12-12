// Run after building the offline editor.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');
const {Cage,Subdivision,CageProject}=vm.runInNewContext(
  read('cage.js')+read('subdivision.js')+read('project-file.js')+';({Cage,Subdivision,CageProject})');
const bytes=Buffer.from(read('index.html').match(/id="kernel"[^>]*>([^<]+)</)[1],'base64');
const wasm=new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
Cage.setKernel(wasm);Subdivision.setKernel(wasm);
const face=(m,ci,fi)=>Cage.topology(m).surface.find(f=>f.ci===ci&&f.fi===fi);
const workspace={preset:'box',show:true,onSurface:true,material:1,camera:{yaw:0,pitch:0,span:4,target:[0,0,0]}};
function inspect(m,selection,width=.25){
  const before=Cage.topology(m),old=Cage.pack(m);
  const sourceKeys=new Set(selection.map(f=>Cage.key(f.ids)));
  const caps=Cage.insetRegion(m,selection,width),after=Cage.topology(m);
  assert.deepEqual(Cage.pack(m),old,'the field is unchanged at insertion');
  const edges=new Map();
  selection.forEach((source,i)=>{
    const cap=caps[i];
    assert.equal(after.all.get(Cage.key(cap.ids)).count,1);
    assert.equal(cap.ci,source.ci);assert.equal(cap.fi,source.fi);
    source.ids.forEach((a,j)=>{
      const j1=(j+1)%4,b=source.ids[j1],upper=[cap.ids[j],cap.ids[j1]],k=Cage.key([a,b]);
      if(!edges.has(k))edges.set(k,{roots:[a,b],upper,count:0});
      const e=edges.get(k);
      assert.equal(Cage.key(e.upper),Cage.key(upper),'adjacent caps share the same edge');
      e.count++;
    });
  });
  assert.equal(after.surface.length,before.surface.length+[...edges.values()].filter(e=>e.count===1).length);
  for(const {roots,upper,count} of edges.values()){
    const ring=after.all.get(Cage.key([...roots,...upper]));
    if(count===1)assert.equal(ring?.count,1,'one ring face per perimeter edge');
    else assert.notEqual(ring?.count,1,'no collar along an interior edge');
  }
  for(const f of before.surface)if(!sourceKeys.has(Cage.key(f.ids)))assert.equal(after.all.get(Cage.key(f.ids)).count,1);
  const file=CageProject.write(m,workspace,'face',caps,caps.at(-1)),loaded=CageProject.read(file);
  assert.equal(JSON.stringify(loaded.selectedItems.map(f=>f.ids)),JSON.stringify(caps.map(f=>f.ids)));
  assert.deepEqual(loaded.selection.ids,caps.at(-1).ids);
  assert.equal(JSON.stringify(loaded.model),JSON.stringify(m));
  const live=Cage.checkpoint(m);delete live.frozen;
  const reopened=loaded.model;delete reopened.frozen;
  assert.deepEqual(Subdivision.samples(Cage.pack(live)).data,Subdivision.samples(Cage.pack(reopened)).data);
  return caps;
}
function rejected(m,selection,width,reason){
  const initial=JSON.stringify(m);
  assert.throws(()=>Cage.insetRegion(m,selection,width),reason);
  assert.equal(JSON.stringify(m),initial,'invalid selection or width leaves all arrays and charts intact');
}
for(const sides of [[1,5],[0,1],[1,3,5],[0,1,2,3,4]]){
  const m=Cage.box();inspect(m,sides.map(fi=>face(m,0,fi)));
}
for(const width of [.15,.25,.75]){
  const m=Cage.box();Cage.split(m,{ids:[0,1]});
  const selected=Cage.topology(m).surface.filter(f=>f.fi===5);
  const common=selected[0].ids.filter(id=>selected[1].ids.includes(id));
  m.creases[Cage.key(common)]=.6;
  const caps=inspect(m,selected,width),shared=caps[0].ids.filter(id=>caps[1].ids.includes(id));
  assert.equal(m.creases[Cage.key(shared)],.6);
  if(width!==.25)continue;
  delete m.frozen;
  const ids=new Set(caps.flatMap(f=>Array.from(f.ids))),original=m.verts.map(p=>p.slice());
  const rest=Subdivision.patches(Cage.pack(m));
  const heights=[];
  for(const dz of [0,.13,-.06,.08,0]){
    for(const id of ids)m.verts[id]=Cage.add(original[id],[0,0,dz]);
    const guide=Subdivision.patches(Cage.pack(m));
    const chart=guide.grids[Cage.pack(m).quads.findIndex(f=>Cage.key(f.ids)===Cage.key(caps[0].ids))];
    for(const cap of caps){
      const f=Cage.pack(m).quads.findIndex(q=>Cage.key(q.ids)===Cage.key(cap.ids));
      for(const id of guide.grids[f])assert.ok(Cage.length(Cage.add(Cage.add(rest.vertices[id],[0,0,dz]),guide.vertices[id],-1))<1e-9,'each cap sample follows the full region move');
    }
    heights.push(guide.vertices[chart[Math.floor(chart.length/2)]][2]);
  }
  assert.ok(heights[1]>heights[0]+.06&&heights[2]<heights[0]-.025&&heights[3]>heights[0]+.035);
  assert.ok(Math.abs(heights[4]-heights[0])<1e-10);
  const inner=inspect(m,caps,.35);
  assert.equal(Cage.extrudeRegion(m,inner).length,2);
}
const curve=Cage.curl();inspect(curve,[face(curve,2,2),face(curve,3,2)]);
const bend=Cage.box();Cage.extrude(bend,face(bend,0,5));Cage.extrude(bend,face(bend,0,1));
inspect(bend,[face(bend,1,1),face(bend,2,5)]);
const grid=Cage.box();Cage.split(grid,{ids:[0,1]});Cage.split(grid,{ids:[0,2]});
const top=Cage.topology(grid).surface.filter(f=>f.fi===5);
const diagonal=top.find(f=>f.ids.filter(id=>top[0].ids.includes(id)).length===1);
const islands=Cage.copy(grid),caps=inspect(islands,[top[0],diagonal]);
assert.ok(caps[0].ids.every(id=>!caps[1].ids.includes(id)),'corner-touching islands stay independent');
delete islands.frozen;
const atRest=Cage.pack(islands),guide=Subdivision.patches(atRest),shift=[0,0,.12];
for(const id of caps[0].ids)islands.verts[id]=Cage.add(islands.verts[id],shift);
const pulled=Cage.pack(islands),moved=Subdivision.patches(pulled);
for(const [i,cap] of caps.entries()){
  const f=atRest.quads.findIndex(q=>Cage.key(q.ids)===Cage.key(cap.ids));
  for(const id of guide.grids[f]){
    const expected=Cage.add(guide.vertices[id],shift,Number(i===0));
    assert.ok(Cage.length(Cage.add(expected,moved.vertices[id],-1))<1e-9,'islands move independently at their touching corner');
  }
}
const edited=CageProject.read(CageProject.write(islands,workspace,'face',caps,caps[0]));
assert.deepEqual(Subdivision.samples(Cage.pack(edited.model)).data,Subdivision.samples(pulled).data);
inspect(Cage.copy(grid),top);
// Map the inherited top samples across the old seams independently using
// the box's planar control coordinates. Unequal cuts distinguish traversal
// into the neighboring chart from extrapolating the current one.
for(const width of [.15,.25,.75]){
  const model=Cage.box();
  Cage.split(model,{ids:[0,1]},.45);Cage.split(model,{ids:[0,2]},.55);
  const selected=Cage.topology(model).surface.filter(f=>f.fi===5).slice(0,3);
  const live=Cage.copy(model);delete live.frozen;
  const source=Cage.pack(live),before=Subdivision.patches(source);
  const sourceTop=source.quads.map((q,i)=>({q,i})).filter(({q})=>q.face===5);
  const caps=inspect(model,selected,width);
  assert.equal(model.cells.length,15);
  const rest=Cage.copy(model);delete rest.frozen;
  const pack=Cage.pack(rest),after=Subdivision.patches(pack);
  if(width===.25){
    Subdivision.setKernel(null);
    const standalone=Subdivision.patches(pack);
    assert.ok(after.vertices.every((v,i)=>Cage.length(Cage.add(v,standalone.vertices[i],-1))<1e-10),'standalone and WASM evaluation agree on the inherited L');
    Subdivision.setKernel(wasm);
  }
  const common=caps[0].ids.find(v=>caps.every(f=>f.ids.includes(v)));
  assert.ok(common!==undefined,'the three caps share one reentrant control');
  function sample(g,chart,u,v){
    const n=g.n,x=Math.max(0,Math.min(n-1,Math.floor(u*n))),y=Math.max(0,Math.min(n-1,Math.floor(v*n)));
    const a=x+y*(n+1),t=u*n-x,r=v*n-y;
    return [0,1,2].map(k=>[a,a+1,a+n+2,a+n+1].reduce((sum,j,i)=>
      sum+g.vertices[chart[j]][k]*[(1-t)*(1-r),t*(1-r),t*r,(1-t)*r][i],0));
  }
  const left=live.verts[0],right=live.verts[7];
  const seams=[left[0]+.45*(right[0]-left[0]),left[1]+.55*(right[1]-left[1])];
  // In unfolded lattice coordinates a step across a cut inherits the
  // neighbor's cell width, so interpolate in cut-index space.
  const lattice=(v,axis)=>v<seams[axis]?(v-left[axis])/(seams[axis]-left[axis]):1+(v-seams[axis])/(right[axis]-seams[axis]);
  for(const [f,q] of pack.quads.entries()){
    if(q.face!==5)continue;
    const corners=q.ids.map(id=>pack.vertices[id]);
    const corners2=corners.map(p=>[lattice(p[0],0),lattice(p[1],1)]);
    for(const [j,id] of after.grids[f].entries()){
      const u=(j%(after.n+1))/after.n,v=Math.floor(j/(after.n+1))/after.n;
      const xy=[0,1].map(k=>corners2.reduce((n,p,i)=>n+p[k]*[(1-u)*(1-v),u*(1-v),u*v,(1-u)*v][i],0));
      const parent=sourceTop.find(({q})=>{
        const o=source.vertices[q.ids[0]];
        return [0,1].every(a=>xy[a]>=lattice(o[a],a)-1e-9&&xy[a]<=lattice(o[a],a)+1+1e-9);
      });
      const o=source.vertices[parent.q.ids[0]],expected=sample(before,before.grids[parent.i],xy[0]-lattice(o[0],0),xy[1]-lattice(o[1],1));
      assert.ok(Cage.length(Cage.add(expected,after.vertices[id],-1))<1e-9,'cap and collar sample the correct old chart across the reentrant seam');
    }
  }
  if(width===.25){assert.equal(Cage.extrudeRegion(model,caps).length,3);assert.equal(model.cells.length,18);}
}
rejected(grid,top.slice(0,3),.999,/fold|invert|collapse/i);
rejected(grid,[],.25,/Select/);rejected(grid,[top[0],top[0]],.25,/twice/);
const box=Cage.box(),faces=Cage.topology(box).surface;
rejected(box,faces,.25,/perimeter/);
for(const width of [-1,0,1,NaN,.001,.999])rejected(box,faces.slice(0,2),width,/width|fold|invert|collapse/i);
const dense={...Cage.box(),verts:[],cells:[]};
for(let z=0;z<=4;z++)for(let y=0;y<=4;y++)for(let x=0;x<=4;x++)dense.verts.push([x,y,z]);
for(let z=0;z<4;z++)for(let y=0;y<4;y++)for(let x=0;x<4;x++)
  dense.cells.push(Array.from({length:8},(_,i)=>x+(i&1)+5*(y+(i>>1&1))+25*(z+(i>>2))));
rejected(dense,[face(dense,0,4),face(dense,1,4)],.25,/64-cell/);
console.log('Passed conforming region inset, shared edges and perimeter rings, preserved fields, repeated deformations, save/reload, and atomic rejection.');
