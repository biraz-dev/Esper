// Freeform cages retain their authored positions while the sampled surface
// can turn inside out, cross, collapse and recover in the same Wasm instance.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');
const {Cage:C,Subdivision:S,SurfaceCage:overlay,projectSurfaceCage,ComponentOrientation,Proportional}=vm.runInNewContext(
  ['cage.js','subdivision.js','surface-cage.js','surface-overlay.js','component-orientation.js','proportional.js'].map(read).join('\n')+
  ';({Cage,Subdivision,SurfaceCage,projectSurfaceCage,ComponentOrientation,Proportional})',
  {ImageData:class{constructor(data){this.data=data;}}});
const html=read('index.html');
const cube=()=>({...C.box(),creases:{'2/6':.75,'3/7':.75},freeform:true});
function pinch(gap){
  const m=cube();
  for(const id of [3,7])m.verts[id][0]=-.72+gap*1.44;
  return m;
}
function reflected(){
  const m=cube();
  for(const v of m.verts)v[0]*=-1;
  return m;
}
function evaluate(m){
  const before=JSON.stringify(m),packed=C.pack(m),samples=S.samples(packed);
  assert.equal(JSON.stringify(m),before,'surface corrections never edit control positions or crease weights');
  assert.ok(samples.data.every(Number.isFinite));
  return samples;
}
function render(w,m,s,preview=false){
  const ptr=w.input_ptr(s.data.length);
  new Float32Array(w.memory.buffer,ptr,s.data.length).set(s.data);
  if(preview)w.prepare_for_view(s.triangles,s.pairs,m.blend,.02);
  else w.prepare(s.triangles,s.pairs,m.blend);
  const n=100,view=[n,n,.2,.1,2.5,0,0,0];
  const rgba=(preview?w.render_preview:w.render)(...view);
  const image=new Uint8Array(w.memory.buffer,rgba,n*n*4);
  const visible=image.filter((a,i)=>i%4===3&&a).length;
  const chart=overlay.build(m,C.topology(m),w.field,s,w);
  assert.ok(chart.points.every(v=>!v||v.every(Number.isFinite)));
  const d=w.field(0,0,0);
  assert.ok(Number.isFinite(d));
  return {visible,d,chart};
}
const folded=pinch(-.45);
assert.throws(()=>C.pack({...folded,freeform:false}),/fold|invert|flatten|collapse/);
const strict={...C.pack(cube()),vertices:folded.verts,freeform:false};
assert.throws(()=>S.patches(strict),/fold the surface/);
const reference=evaluate(folded);
assert.throws(()=>S.patches(strict),/fold the surface/,'freeform never disables strict chart checks globally');
const mirrored=evaluate(reflected());
assert.ok(mirrored.guide.projectionGrids);

for(const tag of ['kernel','kernel-portable']){
  const bytes=Buffer.from(html.match(new RegExp('id="'+tag+'"[^>]*>([^<]+)<'))[1],'base64');
  const w=new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
  let checks=0;
  S.setKernel({...w,subdivision_folded(...args){checks++;return w.subdivision_folded(...args);}});
  const box=cube(),normal=evaluate(box);
  assert.deepEqual(normal.data,evaluate({...box,freeform:false}).data);
  const regular=render(w,box,normal);
  assert.ok(regular.visible>1000&&regular.d<0);
  const reversed=evaluate(reflected());
  assert.deepEqual(reversed.data,mirrored.data);
  const mirror=render(w,reflected(),reversed);
  assert.equal(mirror.d,regular.d);
  assert.ok(Math.abs(mirror.visible-regular.visible)<20);
  assert.deepEqual(mirror.chart.vertices,regular.chart.vertices);
  assert.deepEqual(mirror.chart.edges,regular.chart.edges);
  assert.ok(mirror.chart.points.every(Boolean),'reversed normals still project onto the skin');
  const projected=overlay.build(reflected(),C.topology(reflected()),w.field,reversed);
  assert.ok(projected.points.every(Boolean),'standalone projection agrees');
  const m=reflected(),top=C.topology(m),chart=mirror.chart,front=top.surface[5];
  const project=([x,y,z])=>[50+40*x,50-40*y,z],image=w.render(100,100,0,0,2.5,0,0,0);
  const frame={width:100,height:100,cols:100,rows:100,span:2.5,project,
    depth:new Float32Array(w.memory.buffer,w.depth_ptr(),1e4).slice()};
  const surface=projectSurfaceCage(chart,top,project,frame);
  assert.equal(surface.pick('face',50,50)?.item,front,'mirrored front face is still selectable');
  assert.ok(ComponentOrientation.calculate(w,m,top,chart,[front],front,'face')[2][2]>.9,
    'normal gizmo points out of the reflected surface');
  let tinted;
  const heat=Proportional.heatMap(w,{putImageData(output){tinted=output.data.slice();}});
  heat.present(frame,image,true);
  const hot=m.verts.map(([x])=>Number(x>0));
  heat.paint(frame,chart,top.surface,hot);
  const red=x=>tinted[4*(5000+x)]-tinted[4*(5000+x)+1];
  assert.ok(red(64)>red(35)+40,'heat follows mirrored controls');
  heat.paint(frame,chart,top.surface,hot.map(v=>1-v));
  assert.ok(red(35)>red(64)+40,'reweighting uses the same reflected UV coordinates');

  // The tangent basis flips only its second signed cosine, and the first
  // two words of each triangle follow the swapped triangle corners.
  const withDetail=reflected(),first=C.key(C.topology(withDetail).surface[0].ids);
  const codes=Array(6*reversed.guide.n**2).fill(0);
  codes.splice(0,3,1+(3<<12),2+(4094<<12),3);
  withDetail.detail={tangents:{[first]:codes}};
  const bound=evaluate(withDetail),at=bound.triangles*10+2*bound.pairs;
  assert.deepEqual(Array.from(bound.data.subarray(at,at+3)),[2+(2<<12),1+(4093<<12),3]);

  const pair=cube();
  pair.verts.push(...reflected().verts.map(([x,y,z])=>[x+2,y,z]));
  pair.cells.push(pair.cells[0].map(id=>id+8));
  const two=evaluate(pair);
  assert.equal(two.guide.projectionGrids[0],two.guide.grids[0]);
  assert.notEqual(two.guide.projectionGrids[6],two.guide.grids[6]);
  render(w,pair,two);
  assert.ok(w.field(0,0,0)<0&&w.field(2,0,0)<0,'independent shells retain independent winding');

  for(const gap of [.0001,0,-.01,-.25,-.45]){
    const m=pinch(gap);
    checks=0;
    const s=evaluate(m);
    assert.equal(s.guide.projectionGrids,undefined,'partial inversion leaves the positive side alone');
    assert.equal(checks,1,'the crossing uses one bounded local smoothing pass');
    if(gap===-.45)assert.deepEqual(s.data,reference.data);
    assert.ok(render(w,m,s,true).visible>100);
    assert.ok(render(w,m,s).visible>100);
  }
  for(const flatten of [([,y,z])=>[0,y,z],()=>[0,0,0]]){
    const m=cube();m.verts=m.verts.map(flatten);
    const sample=evaluate(m);
    for(const preview of [true,false])assert.ok(render(w,m,sample,preview).d>=0);
  }
  const recovered=render(w,box,evaluate(box));
  assert.equal(recovered.d,regular.d);
  assert.equal(recovered.visible,regular.visible);
  assert.deepEqual(recovered.chart.points,regular.chart.points,'collapse does not poison the projection cache');
}
console.log('Freeform charts pass pinch, crossover, mirror, collapse and recovery checks.');
