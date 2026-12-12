// A cell can recover its original volume while the smoothed surface still
// loses volume between rotated sections. Use the current subdivision charts
// to measure that loss, then extend the original correction within its budget.
const RotationSkin=(()=>{
  const cache=new WeakMap();
  function cellVolume(verts,cell){
    const origin=verts[cell[0]];
    let six=0;
    for(const face of Cage.faces){
      const a=verts[cell[face[0]]],b=verts[cell[face[1]]],c=verts[cell[face[2]]],d=verts[cell[face[3]]];
      const x=c[0]-a[0],y=c[1]-a[1],z=c[2]-a[2],u=d[0]-b[0],v=d[1]-b[1],w=d[2]-b[2];
      const cx=(a[0]-origin[0]+(b[0]-origin[0])+(c[0]-origin[0])+(d[0]-origin[0]))*.25;
      const cy=(a[1]-origin[1]+(b[1]-origin[1])+(c[1]-origin[1])+(d[1]-origin[1]))*.25;
      const cz=(a[2]-origin[2]+(b[2]-origin[2])+(c[2]-origin[2])+(d[2]-origin[2]))*.25;
      six+=cx*(y*w-z*v)+cy*(z*u-x*w)+cz*(x*v-y*u);
    }
    return six/6;
  }

  function prepare(base,weights){
    const packed=Cage.pack(base);
    const incident=base.verts.map(()=>[]);
    base.cells.forEach((cell,i)=>cell.forEach(id=>incident[id].push(i)));
    const touched=base.cells.map(cell=>cell.some(id=>weights[id]>0));
    const labels=new Int16Array(base.cells.length).fill(-1),regions=[];
    for(let seed=0;seed<base.cells.length;seed++){
      if(!touched[seed]||labels[seed]>=0)continue;
      const cells=[seed],ids=new Set(),label=regions.length;
      labels[seed]=label;
      for(let k=0;k<cells.length;k++)for(const id of base.cells[cells[k]]){
        ids.add(id);
        for(const j of incident[id])if(touched[j]&&labels[j]<0){labels[j]=label;cells.push(j);}
      }
      const partial=[...ids].filter(id=>weights[id]>0&&weights[id]<1);
      regions.push({ids:partial,cells,origin:base.verts[base.cells[seed][0]],quads:[]});
    }
    if(!regions.some(r=>r.ids.length))return null;
    // Assign surrounding stationary faces to their nearest moving patch.
    // Their contributions cancel between rest and pose. Separate connected
    // solids never acquire a label belonging to a neighboring solid.
    const queue=regions.flatMap(r=>r.cells);
    for(let i=0;i<queue.length;i++){
      const c=queue[i];
      for(const id of base.cells[c])for(const j of incident[id])if(labels[j]<0){labels[j]=labels[c];queue.push(j);}
    }
    // The chart integral counts each overlapping sheet separately. Blended
    // non-neighbor contacts need an SDF integral; leave them to the cage.
    const contacts=packed.contacts;
    const blocked=new Set(contacts.filter(([a,b])=>!base.cells[a].some(id=>base.cells[b].includes(id))).flat());
    const chart=Subdivision.patches(packed);
    const shortest=base.verts.map(()=>Infinity);
    for(const cell of base.cells)for(let k=0;k<8;k++)for(const bit of [1,2,4])if(!(k&bit)){
      const a=cell[k],b=cell[k|bit],len=Cage.length(Cage.add(base.verts[a],base.verts[b],-1));
      shortest[a]=Math.min(shortest[a],len);shortest[b]=Math.min(shortest[b],len);
    }
    for(const q of chart.quads)if(labels[q.owner]>=0)regions[labels[q.owner]].quads.push(q.ids);
    const restCells=base.cells.map(c=>cellVolume(base.verts,c));
    for(const r of regions){
      r.hexes=r.cells.map(i=>base.cells[i]);
      r.clearancePairs=[];
      for(const i of r.cells)for(let j=0;j<base.cells.length;j++){
        if(i===j||r.cells.includes(j)&&j<i||base.cells[i].some(v=>base.cells[j].includes(v)))continue;
        const margin=.08*Math.min(...base.cells[i].map(v=>shortest[v]),...base.cells[j].map(v=>shortest[v]));
        r.clearancePairs.push([i,j,margin]);
      }
      r.blocked=r.cells.some(c=>blocked.has(c));
      r.rest=skinVolume(chart.vertices,r);
      r.scale=r.cells.reduce((v,i)=>v+restCells[i],0);
    }
    return {weights,packed,regions,restCells,shortest};
  }

  function skinVolume(verts,{quads,origin}){
    let six=0;
    for(const [i,j,k,l] of quads){
      const a=verts[i],b=verts[j],c=verts[k],d=verts[l];
      // The two triangles share a diagonal. Sum their oriented area vectors.
      const x=c[0]-a[0],y=c[1]-a[1],z=c[2]-a[2],u=d[0]-b[0],v=d[1]-b[1],w=d[2]-b[2];
      six+=(a[0]-origin[0])*(y*w-z*v)+(a[1]-origin[1])*(z*u-x*w)+(a[2]-origin[2])*(x*v-y*u);
    }
    return six/6;
  }

  function validPose(verts,cells){
    try{Cage.validateCells({verts},cells);return true;}
    catch{return false;}
  }

  function refine(base,authoredVerts,keptVerts,weights){
    // Returning the original reference also keeps the no-op preview cheap.
    // Immediately after a shape-preserving cut, the displayed rest skin can
    // still belong to a different topology. The native fit is valid for it.
    if(!weights||base.frozen||authoredVerts===keptVerts)return keptVerts;
    try{
      let state=cache.get(base);
      if(!state||state.weights!==weights){
        if(!weights.some(w=>w>0&&w<1))return keptVerts;
        state=prepare(base,weights);
        if(!state)return keptVerts;
        cache.set(base,state);
      }
      const {quads,creases,detail}=state.packed;
      const evaluate=vertices=>Subdivision.patches({quads,creases,detail,vertices}).vertices;
      if(state.regions.every(r=>r.blocked||!r.ids.length))return keptVerts;
      const keptSurface=evaluate(keptVerts);
      const delta=keptVerts.map((q,i)=>{
        const d=Cage.add(q,authoredVerts[i],-1),length=Cage.length(d);
        const budget=.65*state.shortest[i]*4*weights[i]*(1-weights[i]);
        const gain=length?Math.max(0,Math.min(1,budget/length-1)):0;
        return d.map(v=>v*gain);
      });
      const result=keptVerts.slice(),probe=keptVerts.slice(),active=[];
      const bounds=base.cells.map(cell=>{
        const box=[Infinity,Infinity,Infinity,-Infinity,-Infinity,-Infinity];
        for(const id of cell)for(let j=0;j<3;j++){box[j]=Math.min(box[j],keptVerts[id][j]);box[j+3]=Math.max(box[j+3],keptVerts[id][j]);}
        return box;
      });
      for(const r of state.regions){
        const kept=skinVolume(keptSurface,r),loss=r.rest-kept;
        if(r.blocked||!r.ids.length||Math.abs(loss)<r.scale*1e-5)continue;
        // Fade the extra chart correction before distant strands touch. An SDF
        // union at contact has a different volume from the sum of its sheets.
        let clearance=1;
        for(const [i,j,margin] of r.clearancePairs){
          const a=bounds[i],b=bounds[j];
          let separation=0;
          for(let k=0;k<3;k++)separation=Math.max(separation,a[k]-b[k+3],b[k]-a[k+3]);
          clearance=Math.min(clearance,separation/margin);
        }
        if(clearance<=0)continue;
        const bareErrors=r.cells.map(i=>Math.abs(cellVolume(authoredVerts,base.cells[i])-state.restCells[i]));
        const maxStrain=Math.max(...r.cells.map((i,j)=>bareErrors[j]/state.restCells[i]));
        const maxErrors=r.cells.map((i,j)=>{
          const rest=state.restCells[i],currentError=Math.abs(cellVolume(keptVerts,base.cells[i])-rest);
          return Math.max(currentError,.55*bareErrors[j])+Math.min(.005,.035*maxStrain)*rest;
        });
        function admissible(t){
          for(const i of r.ids)probe[i]=Cage.add(keptVerts[i],delta[i],t);
          if(!r.cells.every((cell,j)=>Math.abs(cellVolume(probe,base.cells[cell])-state.restCells[cell])<=maxErrors[j]))return false;
          return validPose(probe,r.hexes);
        }
        let high=clearance*clearance*(3-2*clearance);
        if(!admissible(high)){
          let lo=0;
          for(let i=0;i<9;i++){const mid=(lo+high)*.5;if(admissible(mid))lo=mid;else high=mid;}
          high=lo;admissible(high);
        }
        if(high>0)active.push({r,loss,kept,high});
      }
      if(!active.length)return keptVerts;
      let trial;
      try{trial=evaluate(probe);}
      catch{
        // A projected quad can fold before its cage cell does. Find the
        // largest safe probe instead of dropping its entire correction.
        const original=probe.slice();
        let lo=0,hi=1;
        for(let k=0;k<10;k++){
          const t=(lo+hi)*.5;
          for(const {r} of active)for(const i of r.ids)probe[i]=Cage.add(keptVerts[i],Cage.add(original[i],keptVerts[i],-1),t);
          try{trial=evaluate(probe);lo=t;}catch{hi=t;}
        }
        if(!lo)return keptVerts;
        for(const a of active)a.high*=lo;
      }
      let changed=false;
      for(const {r,loss,kept,high} of active){
        const response=skinVolume(trial,r)-kept;
        // A direction almost tangent to the volume constraint has an
        // ill-conditioned secant. Fade it to zero as the slope crosses zero.
        const slope=response/loss;
        const t=high*Math.min(1,Math.max(0,slope/(slope*slope+.16)));
        if(!(t>0))continue;
        for(const i of r.ids)result[i]=Cage.add(keptVerts[i],delta[i],t);
        changed=true;
      }
      if(!changed)return keptVerts;
      if(validPose(result,base.cells))return result;
      // Stay on the valid side of the fold limit throughout a pointer sweep.
      let lo=0,hi=1;
      const at=t=>result.map((q,i)=>Cage.add(keptVerts[i],Cage.add(q,keptVerts[i],-1),t));
      for(let i=0;i<12;i++){const m=(lo+hi)*.5;if(validPose(at(m),base.cells))lo=m;else hi=m;}
      return lo>0?at(lo):keptVerts;
    }catch{return keptVerts;}
  }
  return {refine,skinVolume};
})();
