import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');
const {Cage,Subdivision}=vm.runInNewContext(read('cage.js')+read('subdivision.js')+';({Cage,Subdivision})');
const html=read('index.html'),bytes=html.match(/id="kernel"[^>]*>([^<]+)</)[1];
const wasm=new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(bytes,'base64'))).exports;
const face=(m,ci,fi)=>Cage.topology(m).surface.find(f=>f.ci===ci&&f.fi===fi);

// Exact edit histories through the collar drag, hard crease, and curled-wall extrusion.
// Explicit distances reproduce layers originally limited by the world-unit preset.
const seed199=[
  ["inset",0,1,0.15],["inset",0,1,0.6],
  ["crease",[1,9],0.33],["move",2,1,[-0.025,1.2849803525754137e-17,5.001004615428631e-18]],
  ["loop",[11,3]],["extrude",[3,2]],
  ["extrude",[12,1]],["inset",17,3,0.15],
  ["move",7,1,[0.2199642200043198,-0.0021641501377835447,-2.243251595040687e-16]],["region",[3,1],[7,1],0.25],
  ["region",[10,1],[23,5],0.25],["loop",[4,6]],
  ["region",[3,0],[9,3]],["extrude",[29,1]],
  ["crease",[39,13],0.61],["extrude",[37,1]],
  ["move",32,5,[0.010554513755449886,0.08455890382362678,-0.01769809587504587]],["crease",[11,24],0.85],
  ["inset",41,4,0.25],["extrude",[27,3]],
  ["move",13,1,[0.011945513781076098,-0.0005608222432429968,0.04855152001805577]],["region",[32,3],[29,3],0.25],
  ["region",[26,4],[26,1]],["move",26,5,[0,5.233215975145592e-09,0.04999999999999999]],
  ["extrude",[46,4],0.25],["extrude",[35,4]],
  ["move",9,1,[0.04853432331946616,-0.004467378422810471,0.008036764276196868]],["extrude",[53,1],0.25],
  ["extrude",[53,0],0.25],["region",[52,3],[52,5]],
  ["region",[57,1],[52,1]],["crease",[103,104],1],
  ["crease",[77,67],0.14],["region",[50,4],[50,0],0.25],
  ["crease",[34,5],0.33],["crease",[1,0],0.61],
  ["move",42,3,[0.00790308985484226,0.03491089493801534,-0.08378614785123681]],["crease",[50,51],1],
  ["crease",[46,42],1],["crease",[108,109],1],
];
const seed358=[
  "reached curl contact",["region",[3,1],[4,1]],
  ["move",10,5,[-0.03410698420355604,0.11505091754757271,0]],["loop",[13,40]],
  ["loop",[38,39]],["extrude",[12,2],0.25],
  ["inset",2,0,0.25],["crease",[68,4],0.61],
  ["inset",5,3,0.4],["crease",[65,67],0.33],
  ["crease",[87,86],0.85],["move",0,2,[0.0046305528997378975,0,-0.049988923349443166]],
  ["inset",22,5,0.6],["region",[9,2],[20,2]],
  ["move",10,0,[0.10799356761052385,0.10454727337433829,0]],["region",[15,3],[17,3],0.25],
  ["region",[1,3],[1,1]],["extrude",[41,1],0.25],
  ["crease",[22,18],0.61],["crease",[42,43],0.61],
  ["move",37,4,[0.20462690971659184,-0.01670599843806744,-0.018292157831052456]],["crease",[41,42],0.33],
  ["move",16,0,[-0.11988445925960572,0.00526463940189,0]],["region",[10,0],[8,0]],
  ["loop",[31,109]],["move",48,0,[-0.013240581065626434,0.18583327765775629,0.009284834958633574]],
  ["loop",[18,127]],["move",17,5,[-0.005288973008492935,-0.04995141174687811,0]],
  ["crease",[10,8],0.33],["region",[35,5],[33,5],0.25],
  ["extrude",[38,4],0.25],["crease",[98,146],1],
  ["extrude",[14,3]],["region",[52,2],[52,1],0.25],
  ["move",4,2,[-0.00047361813889561883,0.001819696504752397,-0.04998931591300365]],["extrude",[49,5]],
  ["extrude",[46,4],0.25],
];
const remeshed=[
  // Loop through a curved wall.
  [Cage.curl,[
    ["region",[2,3],[3,3]],["loop",[17,13]],["loop",[45,19]],["extrude",[14,1]],["extrude",[13,0]],
    ["loop",[27,25]],["region",[26,3],[26,5],0.25],["region",[22,1],[23,1],0.25],["loop",[92,62]],
    ["extrude",[29,4],0.25],["extrude",[1,3]],["region",[33,3],[33,4],0.25],["loop",[100,119]],
  ]],
  // Inset collar cut across a bend.
  [Cage.box,[
    ["inset",0,3,0.4],["move",4,4,[0,0,-0.32]],["region",[1,3],[5,3]],["extrude",[7,1]],["extrude",[2,3]],
    ["region",[2,1],[4,4]],["move",8,3,[-0.03239527413224571,0.31653843735021825,0.03397004406500806]],
    ["region",[9,0],[9,3]],["region",[13,3],[12,0]],["extrude",[10,3],1.25],["region",[4,3],[11,3]],
    ["region",[10,1],[16,1]],["region",[20,3],[20,4]],["inset",7,5,0.6],["extrude",[22,1],1.25],
    ["loop",[46,47]],["inset",13,2,0.6],
  ]],
  // Rim touching an existing collar.
  [Cage.curl,[
    ["inset",7,2,0.15],["inset",7,2,0.6],["extrude",[2,0]],["inset",3,1,0.15],["region",[22,1],[3,1]],
    ["region",[4,1],[4,2]],["extrude",[27,4]],
  ]],
  // Plain Catmull–Clark concave fan.
  [Cage.curl,[
    ["region",[2,1],[3,1]],["extrude",[1,3]],["region",[10,1],[10,3]],["region",[13,3],[13,5]],
    ["extrude",[14,3]],["region",[15,2],[15,1]],["extrude",[15,5]],["region",[9,4],[9,1]],
  ]],
];
const sub=(a,b)=>Cage.add(a,b,-1);
function intersects(a,b,tri){
  const dir=sub(b,a),normal=Cage.cross(dir,tri.v),det=Cage.dot(tri.u,normal);
  if(Math.abs(det)<1e-14)return false;
  const rel=sub(a,tri.p[0]),q=Cage.cross(rel,tri.u);
  const x=Cage.dot(rel,normal)/det,y=Cage.dot(dir,q)/det,t=Cage.dot(tri.v,q)/det;
  return x>1e-7&&y>1e-7&&x+y<1-1e-7&&t>1e-7&&t<1-1e-7;
}
// An independent segment/triangle oracle on the actual dyadic diagonals.
function verify(m){
  const p=Cage.pack({...m,frozen:undefined}),g=Subdivision.patches(p),size=g.n*g.n;
  for(const [f,coarse] of p.quads.entries()){
    const tris=[];
    for(const q of g.quads.slice(f*size,(f+1)*size))for(const corners of [[0,1,2],[0,2,3]]){
      const ids=corners.map(i=>q.ids[i]),p=ids.map(i=>g.vertices[i]);
      const lo=[0,1,2].map(k=>Math.min(...p.map(v=>v[k]))),hi=[0,1,2].map(k=>Math.max(...p.map(v=>v[k])));
      tris.push({ids,p,lo,hi,u:sub(p[1],p[0]),v:sub(p[2],p[0])});
    }
    tris.sort((a,b)=>a.lo[0]-b.lo[0]);
    for(const [i,a] of tris.entries())for(let j=i+1;j<tris.length;j++){
      const b=tris[j];
      if(b.lo[0]>a.hi[0])break;
      if(b.lo[1]>a.hi[1]||b.lo[2]>a.hi[2]||a.lo[1]>b.hi[1]||a.lo[2]>b.hi[2]||a.ids.some(id=>b.ids.includes(id)))continue;
      for(let k=0;k<3;k++)assert.ok(!intersects(a.p[k],a.p[(k+1)%3],b)&&!intersects(b.p[k],b.p[(k+1)%3],a),
        'fold within chart '+coarse.owner+'/'+coarse.face);
    }
  }
  return p;
}
function solve(m,frame,distance){
  const {corners,cells}=frame,size=corners.length*6+cells.length*8,ptr=wasm.input_ptr(size);
  const data=new Float32Array(wasm.memory.buffer,ptr,size);
  corners.forEach(({source,dir},i)=>{data.set(m.verts[source],6*i);data.set(dir,6*i+3);});
  cells.forEach((c,i)=>data.set(c,6*corners.length+8*i));
  assert.ok(wasm.extrude_layer(corners.length,cells.length,distance));
  const out=new Float32Array(wasm.memory.buffer,ptr,size);
  return corners.map((_,i)=>Array.from(out.subarray(6*i,6*i+3)));
}
function move(m,f,delta){
  for(const id of f.ids)m.verts[id]=Cage.add(m.verts[id],delta);
  delete m.frozen;
}
function edit(m,s){
  if(typeof s==='string'){
    const f=face(m,8,5);
    move(m,f,Cage.normal(f.ids.map(id=>m.verts[id])).map(x=>x*1.35));return;
  }
  const [op,a,b,c]=s;
  if(op==='move')move(m,face(m,a,b),c);
  else if(op==='crease'){m.creases[Cage.key(a)]=b;delete m.frozen;}
  else if(op==='loop')Cage.split(m,{ids:a});
  else if(op==='inset')Cage.inset(m,face(m,a,b),c);
  else {
    const inputs=s.slice(1),distance=typeof inputs.at(-1)==='number'?inputs.pop():undefined;
    return Cage.beginExtrusion(m,inputs.map(x=>face(m,...x)),solve,distance);
  }
}
for(const backend of [wasm,undefined]){
  Cage.setKernel(backend);Subdivision.setKernel(backend);
  // A saved rest guide can contain a crossing before the first drag.
  const legacy=Cage.box(),cap=Cage.inset(legacy,face(legacy,0,5),.4);
  delete legacy.frozen;
  const pack=Cage.pack(legacy),surface=Subdivision.patches(pack);
  const grid=surface.grids[pack.quads.findIndex(q=>Cage.key(q.ids)===Cage.key(cap.ids))];
  const at=(x,y)=>y*(surface.n+1)+x;
  const tri=[[2,2],[3,2],[3,3]].map(([x,y])=>surface.vertices[grid[at(x,y)]]);
  const midpoint=Cage.mean(tri),u=sub(tri[1],tri[0]),v=sub(tri[2],tri[0]),axis=Cage.unit(Cage.cross(u,v));
  const ends=[-.01,.01].map(t=>Cage.add(midpoint,axis,t));
  assert.ok(intersects(...ends,{p:tri,u,v}));
  const restored=Cage.copy(legacy),chart=restored.detail[Cage.key(cap.ids)];
  ends.forEach((point,i)=>{
    const j=at(7+i,4),delta=sub(point,surface.vertices[grid[j]]);
    delta.forEach((d,k)=>{chart[3*j+k]+=d;});
  });
  verify(restored);
  for(const [preset,steps] of remeshed){
    const m=preset();
    for(const s of steps)edit(m,s);
    verify(m);
  }
  const box=Cage.box();
  for(const [i,s] of seed199.entries()){
    if(i===8){
      const f=face(box,7,1),start=box.verts[f.ids[0]];
      const base=Cage.pack({...box,frozen:undefined}),rest=Subdivision.patches(base);
      let quarter;
      for(const amount of [.25,.4,.5,.75,1]){
        const m=Cage.checkpoint(box);
        move(m,f,s[3].map(v=>v*amount));
        const sample=Subdivision.patches(verify(m));
        if(amount===.25)quarter=sample;
        if(amount===1){
          for(const q of base.quads)for(const id of q.ids){
            const expected=Cage.add(rest.vertices[id],sub(quarter.vertices[id],rest.vertices[id]),4);
            assert.ok(Cage.length(sub(sample.vertices[id],expected))<1e-10,'the full chart-corner motion survives');
          }
          assert.ok(Cage.length(sub(sample.vertices[f.ids[0]],rest.vertices[f.ids[0]]))>.13);
        }
        assert.ok(Cage.length(sub(sub(m.verts[f.ids[0]],start),s[3].map(v=>v*amount)))<1e-12);
      }
    }
    edit(box,s);
    if([9,11,14,29,38,39].includes(i))verify(box);
  }
  assert.equal(box.cells.length,63);assert.equal(box.creases[Cage.key([108,109])],1);
  const curl=Cage.curl();
  const center=(p,owner,f)=>{
    const g=Subdivision.patches(p),grid=g.grids[p.quads.findIndex(q=>q.owner===owner&&q.face===f)];
    return g.vertices[grid[(grid.length-1)/2]];
  };
  let layer,source;
  for(const [i,s] of seed358.entries()){
    layer=edit(curl,s);
    if(i===0)assert.ok(verify(curl).contacts.some(([a,b])=>a===8&&b===0));
    if(i===35)source=center(verify(curl),46,4);
  }
  assert.equal(curl.cells.length,60);assert.equal(layer.distance,.25);
  const p=verify(curl);
  assert.ok(Cage.dot(sub(center(p,59,4),source),layer.frame.corners[0].dir)>.23,'the cap advances at full distance');
  assert.ok(p.contacts.some(([a,b])=>a===47&&b===44),'the curled arm still makes remote contact');
  for(const d of [.04,.125,.5,1]){
    const points=solve(curl,layer.frame,d),verts=curl.verts.slice(),rest=curl.detail.restVertices.slice();
    layer.frame.corners.forEach(({cap,source},i)=>{
      verts[cap]=points[i];rest[cap]=Cage.add(rest[source],sub(points[i],curl.verts[source]));
    });
    verify({...curl,verts,detail:layer.frame.detailAt(d/layer.distance,rest)});
  }
}
console.log('Curved cuts, rim rounding, corner fans, collar moves and hard creases retain unfolded charts on both evaluators.');
