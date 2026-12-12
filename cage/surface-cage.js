// Display and edit the coarse control elements on the evaluated implicit surface.
const SurfaceCage = (() => {
  function liveCage(model,top){
    return {
      vertices:model.verts, creases:model.creases, detail:model.detail, freeform:model.freeform,
      quads:top.surface.map(f=>({ids:f.ids,owner:f.ci,face:f.fi})),
    };
  }

  // Bracket an outward crossing along the chart normal. Within a self-fusion,
  // a buried chart may have no corresponding exterior at this location.
  function crossing(p,normal,field,h,reach,value){
    const probe=t=>field(p[0]+t*normal[0],p[1]+t*normal[1],p[2]+t*normal[2]);
    const at=t=>[p[0]+t*normal[0],p[1]+t*normal[1],p[2]+t*normal[2]];
    const sign=value>0?-1:1;
    const eps=h*0.001;
    let d0=value,t0=0;
    if(Math.abs(value)<eps && probe(h*0.1)>0 && probe(-h*0.1)<0)return p;
    let step=Math.min(reach,Math.max(h*0.15,Math.abs(value)*1.2));
    for(;;){
      const t1=sign*step,d1=probe(t1);
      if(sign*d1>0){
        let lo=t0,hi=t1,a=d0,b=d1;
        for(let i=0;i<12;i++){
          const factor=i%3===2?0.5:Math.max(0.04,Math.min(0.96,a/(a-b)));
          const t=lo+(hi-lo)*factor,d=probe(t);
          if(Math.abs(d)<eps||Math.abs(hi-lo)<eps)return at(t);
          if(d*sign>0){hi=t;b=d;}else{lo=t;a=d;}
        }
        return at((lo+hi)*0.5);
      }
      if(step>=reach)return null;
      t0=t1;d0=d1;step=Math.min(reach,step*1.7+h*0.1);
    }
  }

  const indexCache=new WeakMap();
  function nativePoints(wasm,positions,grids,n,blend,origin,contacts){
    if(indexCache.get(wasm)!==grids){
      const length=grids.length*(n+1)*(n+1),ptr=wasm.chart_indices(length);
      const dest=new Uint32Array(wasm.memory.buffer,ptr,length);
      let offset=0;for(const grid of grids){dest.set(grid,offset);offset+=grid.length;}
      indexCache.set(wasm,grids);
    }
    const ptr=wasm.chart_vertices(positions.length);
    const input=new Float32Array(wasm.memory.buffer,ptr,positions.length*3);
    for(let i=0;i<positions.length;i++){const p=positions[i];input[3*i]=p[0]-origin[0];input[3*i+1]=p[1]-origin[1];input[3*i+2]=p[2]-origin[2];}
    const project=contacts?wasm.project_contact_charts:wasm.project_charts;
    const output=project(n,blend),coords=new Float32Array(wasm.memory.buffer,output,positions.length*3);
    const points=positions.map((_,i)=>Number.isFinite(coords[3*i])?[coords[3*i]+origin[0],coords[3*i+1]+origin[1],coords[3*i+2]+origin[2]]:null);
    const source=contacts?new Float32Array(wasm.memory.buffer,wasm.chart_source_weights(),positions.length):null;
    return {points,materialPoints:materialAnchors(points,positions,source)};
  }
  function materialAnchors(points,guide,source){
    if(!source)return points;
    let anchors=points;
    for(let i=0;i<source.length;i++){
      const weight=source[i];
      if(!weight)continue;
      if(anchors===points)anchors=points.slice();
      const p=guide[i],seated=points[i];
      anchors[i]=!seated||weight===1?p:seated.map((v,j)=>v+(p[j]-v)*weight);
    }
    return anchors;
  }
  const layouts=new WeakMap();
  function chartLayout(top,grids,n){
    const cached=layouts.get(top);
    if(cached?.grids===grids&&cached.n===n)return cached;
    const stride=n+1;
    const vertices=new Map(),edges=new Map(),faces=new Map();
    const boundary=[
      [0,1],[n,stride],[stride*stride-1,-1],[n*stride,-stride],
    ];
    top.surface.forEach((face,f)=>{
      const grid=grids[f];
      faces.set(Cage.key(face.ids),grid);
      boundary.forEach(([start,delta],side)=>{
        const a=face.ids[side],b=face.ids[(side+1)%4];
        vertices.set(a,grid[start]);
        const key=Cage.key([a,b]);
        if(edges.has(key))return;
        const path=Array.from({length:stride},(_,i)=>grid[start+i*delta]);
        edges.set(key,a<b?path:path.reverse());
      });
    });
    const layout={grids,n,vertices,edges,faces};
    layouts.set(top,layout);
    return layout;
  }
  function build(model,top,field,sampled,wasm,previewGuide){
    // A loop insertion freezes the old field while its new editable topology
    // already contains the additional handles and shape-preserving rest detail.
    const patch=previewGuide || (!model.frozen && sampled?.guide) || Subdivision.patches(liveCage(model,top));
    const origin=sampled?.origin||[0,0,0];
    const {n,grids}=patch, stride=n+1, positions=patch.vertices;
    const {vertices,edges,faces}=chartLayout(top,grids,n);
    const projectionBlend=Math.max(model.blend,...(model.junctions?.widths||[]).map(r=>r.width));
    const projectionGrids=patch.projectionGrids||grids;
    const layout={vertices,edges,faces,n};
    if(projectionGrids!==grids){
      layout.orientedFaces=new Map();
      projectionGrids.forEach((grid,i)=>{
        if(grid!==grids[i])layout.orientedFaces.set(Cage.key(top.surface[i].ids),grid);
      });
    }
    if(wasm)return {...nativePoints(wasm,positions,projectionGrids,n,projectionBlend,origin,!!sampled?.pairs),...layout};
    const normals=new Float64Array(positions.length*3);
    const lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
    for(const grid of projectionGrids){
      for(let y=0;y<=n;y++)for(let x=0;x<=n;x++){
        const idx=y*stride+x,id=grid[idx],p=positions[id];
        const u0=positions[grid[y*stride+Math.max(0,x-1)]];
        const u1=positions[grid[y*stride+Math.min(n,x+1)]];
        const v0=positions[grid[Math.max(0,y-1)*stride+x]];
        const v1=positions[grid[Math.min(n,y+1)*stride+x]];
        const ux=u1[0]-u0[0],uy=u1[1]-u0[1],uz=u1[2]-u0[2];
        const vx=v1[0]-v0[0],vy=v1[1]-v0[1],vz=v1[2]-v0[2];
        const i=id*3;
        normals[i]+=uy*vz-uz*vy;normals[i+1]+=uz*vx-ux*vz;normals[i+2]+=ux*vy-uy*vx;
        for(let axis=0;axis<3;axis++){
          lo[axis]=Math.min(lo[axis],p[axis]);hi[axis]=Math.max(hi[axis],p[axis]);
        }
      }
    }
    const size=hi.map((v,i)=>v-lo[i]);
    const h=Math.max(Math.max(...size)/136,Math.cbrt(size[0]*size[1]*size[2])/76);
    const reach=h*2+projectionBlend*0.4;
    const worldField=origin.some(Boolean)?(x,y,z)=>field(x-origin[0],y-origin[1],z-origin[2]):field;
    const source=sampled?.pairs?new Float32Array(positions.length):null;
    const points=positions.map((p,id)=>{
      const i=id*3,x=normals[i],y=normals[i+1],z=normals[i+2],len=Math.hypot(x,y,z);
      const value=worldField(p[0],p[1],p[2]);
      if(source){
        const t=Math.max(0,Math.min(1,(-value/h-.25)/.75));
        source[id]=t*t*(3-2*t);
      }
      return len>0?crossing(p,[x/len,y/len,z/len],worldField,h,reach,value):null;
    });
    return {points,materialPoints:materialAnchors(points,positions,source),...layout};
  }

  // Subdivision is affine in the original handles. Evaluating the same masks
  // on their unit displacements gives the visible response at the hit point.
  function influence(model,top,ids,indexWeights,weights){
    return Subdivision.response(liveCage(model,top),ids,indexWeights,weights);
  }
  return {build,influence};
})();
