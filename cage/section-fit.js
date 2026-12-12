// Four longitudinal rails intersect each local cross-section of a tubular
// section. They use the same Catmull–Clark samples as the implicit surface.
const BendSections=(()=>{
  const cache=new WeakMap();
  function prepare(base,weights){
    const packed=Cage.pack(base.frozen?{...base,frozen:undefined}:base);
    const byCell=base.cells.map(()=>Array(6).fill(-1));
    packed.quads.forEach((q,i)=>byCell[q.owner][q.face]=i);
    const blocked=new Set(packed.contacts.filter(([a,b])=>!base.cells[a].some(id=>base.cells[b].includes(id))).flat());
    const surface=Subdivision.patches(packed),{n,grids}=surface,m=n+1,sections=[];
    byCell.forEach((faces,cell)=>{
      if(blocked.has(cell)||!base.cells[cell].some(id=>weights[id]>0&&weights[id]<1))return;
      const interior=faces.flatMap((f,i)=>f<0?[i]:[]);
      if(!interior.length||interior.length>2)return;
      const axis=interior[0]>>1,bit=1<<axis;
      if(interior.some(f=>(f>>1)!==axis))return;
      const rails=[];
      for(let f=0;f<6;f++){
        if((f>>1)===axis)continue;
        const slots=Cage.faces[f],grid=grids[faces[f]];
        for(let i=0;i<m;i++){
          const t=slots[0]&bit?n-i:i;
          rails.push(grid[(slots[0]^slots[1])&bit?(n/2)*m+t:t*m+n/2]);
        }
      }
      sections.push({cell,axis,rails});
    });
    if(!sections.length)return {weights};
    const count=base.verts.length,cellCount=base.cells.length;
    const data=new Float64Array(7*count+8*cellCount+sections.length*(2+24*m));
    base.verts.forEach((p,i)=>{data.set(p,7*i);data[7*i+6]=weights[i];});
    let at=7*count;
    for(const cell of base.cells){data.set(cell,at);at+=8;}
    for(const s of sections){
      data[at++]=s.cell;data[at++]=s.axis;
      for(const i of s.rails){data.set(surface.vertices[i],at);at+=3;}
      s.start=at;at+=12*m;
    }
    // Each connected shell has its own volume target. A second limb across
    // an empty gap must never absorb a change in the first one's volume.
    const owners=base.verts.map(()=>[]);
    base.cells.forEach((cell,i)=>cell.forEach(id=>owners[id].push(i)));
    const labels=Array(cellCount).fill(-1),regions=[];
    for(const s of sections){
      if(labels[s.cell]>=0)continue;
      const label=regions.length,queue=[s.cell],ids=new Set();
      labels[s.cell]=label;
      for(let k=0;k<queue.length;k++)for(const id of base.cells[queue[k]]){
        if(weights[id]>0&&weights[id]<1)ids.add(id);
        for(const j of owners[id])if(labels[j]<0){labels[j]=label;queue.push(j);}
      }
      regions.push({ids:[...ids],quads:[],origin:base.verts[base.cells[s.cell][0]]});
    }
    for(const q of surface.quads)if(labels[q.owner]>=0)regions[labels[q.owner]].quads.push(q.ids);
    for(const r of regions)r.volume=RotationSkin.skinVolume(surface.vertices,r);
    return {weights,packed,sections,data,m,regions};
  }
  function fit(wasm,base,pose,weights,degrees){
    const t=Math.min(1,Math.max(0,(Math.abs(degrees)-24)/65));
    if(!t||!weights||!weights.some(w=>w>0&&w<1)||base.frozen&&!base.detail)return pose;
    let state=cache.get(base);
    if(!state||state.weights!==weights){
      state=prepare(base,weights);cache.set(base,state);
    }
    if(!state.sections)return pose;
    const {packed,sections,data,m}=state;
    const evaluate=vertices=>Subdivision.patches({vertices,quads:packed.quads,creases:packed.creases,detail:packed.detail});
    // A sharply folded skin may have no measurable cross-section. Keep
    // the native rotation rather than blocking the drag for this correction.
    let guide;
    try{guide=evaluate(pose);}catch{return pose;}
    pose.forEach((p,i)=>data.set(p,7*i+3));
    for(const section of sections){
      let offset=section.start;
      for(const id of section.rails){data.set(guide.vertices[id],offset);offset+=3;}
    }
    const ptr=wasm.bend_section_input(data.length);
    if(!ptr)return pose;
    new Float64Array(wasm.memory.buffer,ptr,data.length).set(data);
    if(!wasm.fit_surface_sections(pose.length,base.cells.length,sections.length,m,t*t*(3-2*t)))return pose;
    const out=new Float64Array(wasm.memory.buffer,ptr,3*pose.length);
    const candidate=pose.map((p,i)=>weights[i]>0&&weights[i]<1?[out[3*i],out[3*i+1],out[3*i+2]]:p);
    if(!candidate.some((q,i)=>q.some((v,k)=>v!==pose[i][k])))return pose;
    let trial;
    try{trial=evaluate(candidate);}catch{return pose;}
    for(const r of state.regions){
      const current=RotationSkin.skinVolume(guide.vertices,r),change=RotationSkin.skinVolume(trial.vertices,r)-current;
      if(!change)continue;
      const goal=Math.max(0,Math.sign(change)*(r.volume-current));
      const fraction=Math.min(1,(goal+.002*r.volume)/Math.abs(change));
      if(fraction<1)for(const i of r.ids)candidate[i]=Cage.add(pose[i],Cage.add(candidate[i],pose[i],-1),fraction);
    }
    try{Cage.validateCells({verts:candidate},base.cells);return candidate;}catch{return pose;}
  }
  return {fit};
})();
