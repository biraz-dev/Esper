// Run with node test-region.mjs after building the preview.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read=name=>readFileSync(new URL(name,import.meta.url),'utf8');
const {Cage,Subdivision}=vm.runInNewContext(read('cage.js')+read('subdivision.js')+';({Cage,Subdivision})');
const face=(m,ci,fi)=>Cage.topology(m).surface.find(f=>f.ci===ci&&f.fi===fi);
const center=(m,ids)=>Cage.mean(ids.map(id=>m.verts[id]));
function checkedExtrusion(m,selection,extraCorners=0){
  const old=Cage.topology(m),cells=m.cells.length,vertices=m.verts.length;
  const unique=new Set(selection.flatMap(f=>Array.from(f.ids))),edges=new Map();
  for(const f of selection)f.ids.forEach((v,i)=>{
    const k=Cage.key([v,f.ids[(i+1)%4]]);edges.set(k,(edges.get(k)||0)+1);
  });
  const caps=Cage.extrudeRegion(m,selection),top=Cage.topology(m);
  assert.equal(m.cells.length,cells+selection.length);
  assert.equal(m.verts.length,vertices+unique.size+extraCorners);
  assert.equal(top.surface.length,old.surface.length+[...edges.values()].filter(n=>n===1).length);
  const upperEdges=new Map();
  selection.forEach((f,i)=>{
    assert.equal(top.all.get(Cage.key(f.ids)).count,2);
    assert.equal(top.all.get(Cage.key(caps[i].ids)).count,1);
    f.ids.forEach((a,j)=>{
      const k=(j+1)%4,b=f.ids[k],sourceKey=Cage.key([a,b]),capKey=Cage.key([caps[i].ids[j],caps[i].ids[k]]);
      if(upperEdges.has(sourceKey))assert.equal(upperEdges.get(sourceKey),capKey,'adjacent faces share the new cap edge');
      upperEdges.set(sourceKey,capKey);
      const side=top.all.get(Cage.key([a,b,caps[i].ids[j],caps[i].ids[k]]));
      assert.equal(side.count,edges.get(sourceKey),'internal side walls are omitted from the skin');
      if(m.creases[sourceKey])assert.equal(m.creases[capKey],m.creases[sourceKey]);
    });
  });
  const surfaceEdges=new Map();
  for(const f of top.surface)f.ids.forEach((v,i)=>{
    const k=Cage.key([v,f.ids[(i+1)%4]]);
    surfaceEdges.set(k,(surfaceEdges.get(k)||0)+1);
  });
  assert.ok([...surfaceEdges.values()].every(degree=>degree===2),'watertight quad surface');
  // Every vertex link is one connected cycle, including where separate
  // extrusion islands share a root vertex.
  for(const v of new Set(top.surface.flatMap(f=>Array.from(f.ids)))){
    const incident=top.surface.filter(f=>f.ids.includes(v)),visited=new Set([incident[0]]);
    for(const f of visited){
      for(const g of incident)if(f!==g && f.ids.filter(id=>g.ids.includes(id)).length===2)visited.add(g);
    }
    assert.equal(visited.size,incident.length,'single surface fan around each root and cap vertex');
  }
  const p=Cage.pack(m),s=Subdivision.samples(p);
  assert.ok(s.data.every(Number.isFinite));
  return caps;
}
function failsAtomically(m,fs,expected){
  const saved=JSON.stringify(m);assert.throws(()=>Cage.extrudeRegion(m,fs),expected);
  assert.equal(JSON.stringify(m),saved);
}

const corner=Cage.box(),top=face(corner,0,5),right=face(corner,0,1);
corner.creases[Cage.key(top.ids.filter(v=>right.ids.includes(v)))]=.7;
const cornerCaps=checkedExtrusion(corner,[top,right]);
assert.ok(cornerCaps[0].ids.every(v=>corner.verts[v][2]>.72));
assert.ok(cornerCaps[1].ids.every(v=>corner.verts[v][0]>.72));
checkedExtrusion(corner,cornerCaps);

const flat=Cage.box();
Cage.split(flat,{ids:[0,1]});
const panels=Cage.topology(flat).surface.filter(f=>f.fi===5),flatCaps=checkedExtrusion(flat,panels);
const delta=Cage.add(flat.verts[flatCaps[0].ids[0]],flat.verts[panels[0].ids[0]],-1);
flatCaps.forEach((f,i)=>f.ids.forEach((v,j)=>{
  assert.ok(Cage.length(Cage.add(Cage.add(flat.verts[v],flat.verts[panels[i].ids[j]],-1),delta,-1))<1e-8);
}));
const inset=Cage.inset(flat,flatCaps[0]);
Cage.split(flat,{ids:inset.ids.slice(0,2)});
assert.ok(Subdivision.samples(Cage.pack(flat)).triangles>0);

const separate=Cage.box();
const distinct=checkedExtrusion(separate,[face(separate,0,0),face(separate,0,1)]);
assert.ok(center(separate,distinct[0].ids)[0]<-.72 && center(separate,distinct[1].ids)[0]>.72);

const concave=Cage.box();
Cage.extrude(concave,face(concave,0,5));Cage.extrude(concave,face(concave,0,1));
checkedExtrusion(concave,[face(concave,1,1),face(concave,2,5)]);

const shell=Cage.box();checkedExtrusion(shell,Cage.topology(shell).surface);
const grid=Cage.box();Cage.split(grid,{ids:[0,1]});Cage.split(grid,{ids:[0,2]});
const squares=Cage.topology(grid).surface.filter(f=>f.fi===5);
const diagonal=squares.find(f=>f.ids.filter(id=>squares[0].ids.includes(id)).length===1);
const touching=[squares[0],diagonal],shared=touching[0].ids.find(v=>touching[1].ids.includes(v));
const diagonalCaps=checkedExtrusion(grid,touching,1);
const tips=touching.map((f,i)=>diagonalCaps[i].ids[f.ids.indexOf(shared)]);
assert.notEqual(tips[0],tips[1],'the two corner-touching caps are independently editable');
grid.verts[tips[0]]=Cage.add(grid.verts[tips[0]],[0,0,1],.13);
assert.ok(grid.verts[tips[0]][2]>grid.verts[tips[1]][2]+.12);
checkedExtrusion(grid,diagonalCaps);
const liveFace=Cage.topology(grid).surface[0];
failsAtomically(grid,[],/Select/);failsAtomically(grid,[liveFace,liveFace],/twice/);
failsAtomically(corner,[top],/outer/);
const full=Cage.box();full.cells=Array.from({length:64},()=>full.cells[0]);
failsAtomically(full,[top],/64-cell/);
console.log('Passed connected, disjoint, closed-shell and concave region extrusion, atomic rejection, and follow-up edits.');
