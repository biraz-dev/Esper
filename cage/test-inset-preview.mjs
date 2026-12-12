// Validate width previews against a complete one-shot transfer and the saved model.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read=name=>readFileSync(new URL(name,import.meta.url),'utf8');
const html=read('index.html');
const workspace={preset:'box',show:true,onSurface:true,material:1,camera:{yaw:.3,pitch:.2,span:4,target:[0,0,0]}};
function slab(nx,ny,origin){
  const m={verts:[],cells:[],creases:{},blend:.24};
  const id=(x,y,z)=>x+(nx+1)*(y+(ny+1)*z);
  for(let z=0;z<2;z++)for(let y=0;y<=ny;y++)for(let x=0;x<=nx;x++)
    m.verts.push([origin+x+.03*y*z,origin+y,origin+z+.025*Math.sin(x)]);
  for(let y=0;y<ny;y++)for(let x=0;x<nx;x++)
    m.cells.push(Array.from({length:8},(_,i)=>id(x+(i&1),y+((i>>1)&1),i>>2)));
  return m;
}
for(const kernel of ['kernel','kernel-portable']){
  const {C,S,P,overlay}=vm.runInNewContext(read('cage.js')+read('subdivision.js')+read('project-file.js')+read('surface-cage.js')+';({C:Cage,S:Subdivision,P:CageProject,overlay:SurfaceCage})');
  const bytes=Buffer.from(html.match(new RegExp('id="'+kernel+'"[^>]*>([^<]+)<'))[1],'base64');
  const w=new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
  C.setKernel(w);S.setKernel(w);
  function verify(source,selected,plan,width){
    const fresh=C.checkpoint(source),caps=C.insetRegion(fresh,selected,width);
    const {model,guide,top,caps:previewCaps}=plan.preview(width);
    assert.deepEqual(previewCaps,caps);
    const committed=P.write(model,workspace,'face',previewCaps,previewCaps[0]);
    assert.equal(committed,P.write(fresh,workspace,'face',caps,caps[0]),'all saved chart offsets, crease weights and tangent words agree');
    const reopened=P.read(committed).model;
    delete reopened.frozen;
    const rebuilt=S.patches(C.pack(reopened));
    assert.equal(guide.n,rebuilt.n);
    assert.deepEqual(guide.grids,rebuilt.grids);
    assert.deepEqual(top.surface.map(q=>q.ids),C.topology(reopened).surface.map(q=>q.ids));
    let error=0;
    for(const grid of guide.grids)for(const id of grid){
      error=Math.max(error,...guide.vertices[id].map((x,i)=>Math.abs(x-rebuilt.vertices[id][i])));
    }
    const tolerance=4*Number.EPSILON*Math.max(1,...source.verts.flat().map(Math.abs));
    assert.ok(error<=tolerance,'preview vs reopened positions: '+error+' versus '+tolerance);
    return {model,caps,committed};
  }
  for(const [label,nx,ny,holes,origin] of [
    ['box',1,1,[],0],['L',2,2,[3],0],['annulus',3,3,[4],0],
    ['two holes',5,3,[6,8],0],['dense',8,6,[],0],['translated',2,2,[3],-5e8],['fused',2,1,[],0]
  ]){
    const m=slab(nx,ny,origin);
    const originalCells=m.cells.length;
    if(label==='fused'){
      const count=m.verts.length;
      m.verts.push(...m.verts.map(p=>C.add(p,[.45,.13,.28])));
      m.cells.push(...m.cells.map(c=>c.map(i=>i+count)));
    }
    const select=C.topology(m).surface.filter(f=>f.ci<originalCells&&f.fi===5&&!holes.includes(f.ci)&&(label!=='dense'||f.ci===18));
    m.creases[C.key(select[0].ids.slice(0,2))]=.6;
    const initial=JSON.stringify(m),plan=C.planInset(m,select);
    const start=verify(m,select,plan,.25);
    const alternative=C.topology(m).surface.filter(f=>f.ci===0&&f.fi===0);
    const other=C.planInset(m,alternative);
    const paused=plan.preview(.65),snapshot=C.checkpoint(paused.model,true);
    assert.ok(Object.getOwnPropertyDescriptor(snapshot,'detail').get,'range snapshots keep chart fitting deferred');
    other.preview(.32);
    assert.equal(plan.accepts(.999),false);
    assert.throws(()=>plan.preview(.999),/fold|invert|collapse|flatten/i);
    assert.equal(plan.accepts(.08),true);
    verify(m,select,plan,.08);
    const later=verify(m,select,plan,.65);
    assert.equal(P.write(paused.model,workspace,'face',paused.caps,paused.caps[0]),later.committed);
    assert.equal(P.write(snapshot,workspace,'face',paused.caps,paused.caps[0]),later.committed);
    assert.equal(verify(m,select,plan,.25).committed,start.committed);
    if(label==='fused'||label==='translated'){
      const packed=C.pack(m),sampled=S.samples(packed),ptr=w.input_ptr(sampled.data.length);
      if(label==='fused')assert.ok(sampled.pairs>0,'the settled field contains actual self-contact');
      new Float32Array(w.memory.buffer,ptr,sampled.data.length).set(sampled.data);
      w.prepare(sampled.triangles,sampled.pairs,m.blend);
      const probe=plan.preview(.48),reopened=P.read(P.write(probe.model,workspace,'face',probe.caps,probe.caps[0])).model;
      const direct=overlay.build(probe.model,probe.top,w.field,sampled,w,probe.guide);
      const restored=overlay.build(reopened,C.topology(reopened),w.field,sampled,w);
      for(const [i,p] of direct.points.entries()){
        assert.equal(Boolean(p),Boolean(restored.points[i]),label+' matching visible crossings');
        if(p)assert.ok(C.length(C.add(p,restored.points[i],-1))<2e-6,label+' same projected cage after reopening');
      }
    }
    assert.equal(JSON.stringify(m),initial);
    if(label==='box'||label==='L'){
      const again=C.planInset(start.model,start.caps);
      verify(start.model,start.caps,again,.35);
    }
  }
}
console.log('Passed reusable inset previews, exact saved detail, region switches, invalid-width recovery and distant world-space guides on both kernels.');
