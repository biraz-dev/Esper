// Follow a material point on the evaluated skin, then straddle the seams
// between neighboring charts and the diagonals inside a single chart.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read=f=>readFileSync(new URL(f,import.meta.url),'utf8');
const html=read('index.html'),units=3.4/700,pixels=30;
const source=['cage.js','subdivision.js','surface-cage.js','surface-grab.js'].map(read).join('\n');
for(const tag of ['kernel','kernel-portable']){
  const bytes=Buffer.from(html.match(new RegExp('id="'+tag+'"[^>]*>([^<]+)<'))[1],'base64');
  const wasm=new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
  const {C,S,G,SC}=vm.runInNewContext(source+';({C:Cage,S:Subdivision,G:SurfaceGrab,SC:SurfaceCage})',{performance});
  C.setKernel(wasm);S.setKernel(wasm);
  const inset=C.box();
  C.inset(inset,C.topology(inset).surface[5],.25);
  let error=0,jump=0;
  for(const model of [C.box(),C.curl(),inset]){
    const top=C.topology(model),packed=C.pack(model),sampled=S.samples(packed),skin=G.create(wasm);
    const pick=point=>skin.pick(model,top,sampled,packed,point,units);
    const {vertices,grids,n}=pick([0,0,0]).guide,stride=n+1;
    // Starting with a narrow radius should cost less than visiting the
    // whole skin, yet give the exact same weights even after scrolling.
    for(const grid of [grids[0],grids.at(-1)]){
      const a=vertices[grid[n*stride/2+1]],b=vertices[grid[n*stride/2+2]];
      for(const pins of [[],[top.surface[0].ids[0]]]){
        const hit=pick(C.add(a,C.add(b,a,-1),.42));
        const all=skin.measure(model,top,hit,'surface',pins);
        const local=skin.measure(model,top,hit,'surface',pins,.002);
        for(const radius of [.002,.021,.15,.01,.465,2.25,16,.2]){
          const expected=G.influence(all,radius);
          const actual=G.influence(local,radius);
          assert.deepEqual(actual.weights,expected.weights);
          assert.deepEqual(actual.affected,expected.affected);
        }
      }
    }
    function drag(point,mode,radius,track=false){
      const plan=skin.measure(model,top,pick(point),mode,[],radius);
      const {weights,minGain}=G.influence(plan,radius);
      const gain=Math.max(minGain,SC.influence(model,top,plan.movable,plan.anchor,weights));
      const shifts=weights.map(w=>pixels*w/gain);
      if(track){
        const moved={...model,freeform:true,verts:model.verts.map((p,i)=>C.add(p,[units,0,0],shifts[i]))};
        delete moved.frozen;
        const after=S.samples(C.pack(moved)).guide.vertices;
        let delta=[0,0,0];
        for(const [i,w] of plan.anchor)delta=C.add(delta,C.add(after[i],vertices[i],-1),w/units);
        error=Math.max(error,Math.hypot(delta[0]-pixels,delta[1],delta[2]));
      }
      return shifts;
    }
    function seam(point,a,b,mode){
      const side=q=>drag(C.add(point,C.unit(C.add(q,point,-1)),units*.0001),mode,.465);
      const left=side(a),right=side(b);
      jump=Math.max(jump,...left.map((v,i)=>Math.abs(v-right[i])));
    }
    const neighbors=new Map();
    for(const grid of grids){
      const p=i=>vertices[grid[i]];
      // A 7 px radius on a coarse chart should still move the picked point.
      drag(p(n*(n+2)/2),'surface',.035,true);
      const i=stride*(7*n/8)+n/2;
      seam(C.mean([p(i),p(i+stride+1)]),p(i+1),p(i+stride),'surface');
      // Near an inset rim, the closest control can belong to an adjacent chart.
      const k=3*n/8;
      for(const j of [k,n-k]){
        for(const [id,offset] of [[j,stride],[n*stride+j,-stride],[stride*j,1],[stride*j+n,-1]]){
          const other=neighbors.get(grid[id]);
          if(other)seam(p(id),other,p(id+offset),'volume');
          else neighbors.set(grid[id],p(id+offset));
        }
      }
    }
  }
  assert.ok(error<.01,'30 px Grab tracking error '+error);
  assert.ok(jump<.05,'control motion jumps at a Grab seam by '+jump+' px');
  console.log(tag,'30 px Grab passed. Worst anchor error',error.toFixed(5),'px, seam jump',jump.toFixed(5),'px.');
}
