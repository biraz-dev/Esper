// The shaded surface supplies the exact hit. Resolve it back to a material
// point before applying a drag so that two fused sheets can separate again.
const SurfaceGrab=(()=>{
  function create(wasm){
    let cache=null;
    function prepare(model,top,sampled,packed){
      if(cache?.model===model&&cache.sampled===sampled)return cache;
      // Shape-preserving loops/insets still display the old sampled field.
      // Address the new control charts, including their inherited detail.
      const live=model.frozen?{vertices:model.verts,creases:model.creases,detail:model.detail,freeform:model.freeform,
        quads:top.surface.map(f=>({ids:f.ids,owner:f.ci,face:f.fi}))}:packed;
      const guide=model.frozen?Subdivision.patches(live):sampled.guide;
      const {vertices,grids,n}=guide,s=n+1,size=vertices.length*3+grids.length*s*s;
      const ptr=wasm.grab_input(size);
      if(!ptr)throw Error('This surface exceeds the Grab sample limit.');
      const data=new Float64Array(wasm.memory.buffer,ptr,size);
      let at=0;
      for(const p of vertices){data.set(p,at);at+=3;}
      const corners=new Map();
      grids.forEach((grid,f)=>{
        data.set(grid,at);at+=grid.length;
        [0,n,s*s-1,s*n].forEach((i,j)=>corners.set(top.surface[f].ids[j],grid[i]));
      });
      if(!wasm.grab_prepare(vertices.length,s))throw Error('Could not locate the editable skin.');
      const contacts=model.frozen?Subdivision.contacts(live):packed.contacts;
      cache={model,sampled,guide,corners,contacts};
      return cache;
    }
    function pick(model,top,sampled,packed,point,units,previous){
      const {guide,corners,contacts}=prepare(model,top,sampled,packed);
      const blend=Math.max(model.blend,...(model.junctions?.widths||[]).map(r=>r.width));
      const reach=contacts.length?Math.max(9*units,blend*.7):0;
      const count=wasm.grab_hits(...point,reach);
      if(!count)return null;
      const data=new Float64Array(wasm.memory.buffer,wasm.grab_result(),count*10),choices=[];
      const first=top.surface[data[0]].ci;
      for(let i=0;i<count;i++){
        const off=i*10,face=data[off],owner=top.surface[face].ci;
        if(i&&(!contacts.some(p=>p.includes(first)&&p.includes(owner))||
          choices.some(h=>h.owner===owner||model.cells[h.owner].some(id=>model.cells[owner].includes(id)))))continue;
        const anchor=[0,1,2].map(k=>[data[off+2+k],data[off+5+k]]);
        choices.push({index:i,face,owner,anchor,u:data[off+8],v:data[off+9]});
        if(!contacts.length)break;
      }
      // An explicit branch choice survives subpixel hover jitter. Ordinary
      // hovering always takes the nearest chart until the user switches.
      const selected=choices.length>1?previous?.selected:null;
      const branch=Math.max(0,choices.findIndex(c=>c.owner===selected));
      return {guide,corners,point,choices,branch,selected:choices[branch].owner===selected?selected:null};
    }
    function measure(model,top,hit,mode,locked,radius=Infinity){
      const {guide,corners}=hit,choice=hit.choices[hit.branch];
      const {anchor,u,v,face}=choice,ids=top.surface[face].ids;
      const pins=new Set(locked);
      const support=[(1-u)*(1-v),u*(1-v),u*v,(1-u)*v];
      const movable=ids.filter(id=>!pins.has(id));
      const plan={ids,movable,support,anchor};
      if(mode==='volume'){
        plan.distances=model.verts.map((p,id)=>pins.has(id)?Infinity:
          Cage.length(Cage.add(guide.vertices[corners.get(id)]||p,hit.point,-1)));
        return plan;
      }
      // The gesture owns this material hit until mouse-up. Leave room for
      // wheel ticks, growing the sampled area only when the brush needs it.
      plan.extend=r=>{
        const limit=r*1.6;
        const ptr=wasm.grab_paths_near(choice.index,limit);
        if(!ptr)throw Error('Hover over the surface to pick a new Grab point.');
        const paths=new Float64Array(wasm.memory.buffer,ptr,guide.vertices.length);
        plan.distances=model.verts.map((_,id)=>pins.has(id)?Infinity:paths[corners.get(id)]??Infinity);
        plan.limit=limit;
      };
      plan.extend(radius);
      return plan;
    }
    return {pick,measure,clear(){cache=null;}};
  }
  function influence(plan,radius){
    if(radius>plan.limit)plan.extend(radius);
    const {distances,ids,movable,support}=plan;
    const weights=distances.map(d=>{
      const t=Math.max(0,1-d/radius);return t*t*(3-2*t);
    });
    // A radius smaller than a coarse chart must still pick a point inside
    // it. Fade to the bilinear basis as the last nearby samples leave range.
    // Opposite corners change at a chart boundary. Only the shared edge
    // should contribute there, even when Volume reaches another shell.
    const coverage=ids.reduce((sum,id,i)=>sum+weights[id]*support[i],0);
    ids.forEach((id,i)=>{
      if(movable.includes(id))weights[id]+=(1-coverage)*support[i];
    });
    const peak=Math.max(...ids.map(id=>weights[id]));
    // Pinning must never promote a tiny residual on a far corner into a
    // full-strength handle. Also bound compensation near a locked edge.
    const free=support.reduce((sum,w,i)=>movable.includes(ids[i])?sum+w:sum,0);
    if(peak<1e-4||Math.max(coverage,free)<.125)
      throw Error('Grab point pinned. Unpin a nearby control or choose another spot.');
    const affected=[],maxWeight=Math.max(...weights);
    weights.forEach((w,i)=>{if(w>0){weights[i]=w/maxWeight;affected.push(i);}});
    return {plan,radius,weights,affected,minGain:free<.999?1/3:0};
  }
  function paint(ink,hit,point,radius,project,top,dragging){
    const [x,y]=point;
    ink.save();
    if(!dragging&&hit.choices.length>1){
      // Ghost a sparse set of material curves through the blend. A branch
      // behind the visible skin stays identifiable with the cage hidden.
      const {vertices,grids,n}=hit.guide,owner=hit.choices[hit.branch].owner;
      ink.beginPath();
      top.surface.forEach((face,i)=>{
        if(face.ci!==owner)return;
        const grid=grids[i],s=n+1;
        for(const offset of [0,n>>1,n])for(const transpose of [false,true]){
          for(let j=0;j<=n;j++){
            const p=project(vertices[grid[transpose?j*s+offset:offset*s+j]]);
            if(j===0)ink.moveTo(p[0],p[1]);else ink.lineTo(p[0],p[1]);
          }
        }
      });
      ink.lineWidth=3;ink.strokeStyle='#082a32a0';ink.stroke();
      ink.lineWidth=1.25;ink.strokeStyle='#83ffe1df';ink.stroke();
    }
    ink.beginPath();ink.arc(x,y,radius,0,Math.PI*2);
    ink.fillStyle='#9df6dc0c';ink.fill();ink.strokeStyle='#102e37a6';ink.lineWidth=3;ink.stroke();
    ink.strokeStyle='#bdffebef';ink.lineWidth=1.35;ink.stroke();
    ink.beginPath();ink.arc(x,y,3.6,0,Math.PI*2);
    ink.fillStyle='#c3ffec';ink.fill();ink.lineWidth=1.5;ink.strokeStyle='#134b49';ink.stroke();
    ink.restore();
  }
  return {create,influence,paint};
})();
