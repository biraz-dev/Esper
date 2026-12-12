// Editable hexahedral cage. Vertex numbers use one bit per local axis.
const Cage = (() => {
  let kernel;
  const setKernel=wasm=>{kernel=wasm;};
  const errors=['','A cage cell contains an invalid coordinate.','This cell would fold over.',
    'This move would invert a cage corner.','This cell would flatten.','This cell would collapse.',
    'This move would fold the interior of a cage cell.','Choose an inset width between zero and one.','Invalid cage cell indices.'];
  const faces = [[0,4,6,2],[1,3,7,5],[0,1,5,4],[2,6,7,3],[0,2,3,1],[4,5,7,6]];
  const unitCorners=Array.from({length:8},(_,i)=>[i&1,(i>>1)&1,(i>>2)&1]);
  const add=(a,b,k=1)=>a.map((x,i)=>x+k*b[i]);
  const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0);
  const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
  const length=a=>Math.hypot(...a);
  const unit=a=>a.map(x=>x/(length(a)||1));
  const mean=points=>points.reduce((s,p)=>add(s,p,1/points.length),[0,0,0]);
  const key=ids=>ids.slice().sort((a,b)=>a-b).join('/');
  // Coincident positions are editable. Reusing the same eight IDs for two
  // cells would erase both from the boundary, even in opposite winding.
  const distinctCells=cells=>new Set(cells.map(key)).size===cells.length;
  const copy=x=>JSON.parse(JSON.stringify(x));
  // Match SurfaceFrame::for_positions at the float32 boundary. Keep authoring
  // coordinates in world space and snap the field origin to a cage-sized grid.
  function surfaceOrigin(points){
    const lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
    for(const p of points)for(let i=0;i<3;i++){
      lo[i]=Math.min(lo[i],p[i]);hi[i]=Math.max(hi[i],p[i]);
    }
    const extent=Math.max(...hi.map((v,i)=>v-lo[i]));
    const center=lo.map((v,i)=>v+.5*(hi[i]-v));
    if(!(extent>0)||!Number.isFinite(extent)||center.every(v=>Math.abs(v)<=1024*extent))return [0,0,0];
    const step=2**Math.ceil(Math.log2(extent));
    return center.map(v=>Math.floor(v/step+.5)*step);
  }
  function normal(points) {
    return unit(cross(add(points[2],points[0],-1),add(points[3],points[1],-1)));
  }
  // Charts and a frozen guide are immutable once published. Keeping their
  // identity across undo records also preserves cached subdivision stencils.
  function checkpoint(m,deferDetail=false){
    // A transient range snapshot can share its pending materialization. Normal
    // undo records settle it so they never retain the temporary sampling plan.
    const next=deferDetail?Object.create(Object.getPrototypeOf(m),Object.getOwnPropertyDescriptors(m)):{...m};
    next.verts=m.verts.map(p=>p.slice());next.cells=m.cells.map(c=>c.slice());next.creases={...m.creases};
    return next;
  }
  function inheritMaterialPins(base,next,parents){
    if(!base.pins?.length||!kernel?.transfer_material_pins)return;
    const count=base.pins.length,size=count+8*base.cells.length+33*next.cells.length;
    const ptr=kernel.pin_transfer_input(size);
    if(!ptr)throw Error('The pinned control map exceeds the cage limit.');
    const data=new Float64Array(kernel.memory.buffer,ptr,size);
    data.set(base.pins);let at=count;
    for(const cell of base.cells){data.set(cell,at);at+=8;}
    parents.forEach(({owner,coords},i)=>{
      data[at++]=owner;data.set(next.cells[i],at);at+=8;
      for(const uvw of coords){data.set(uvw,at);at+=3;}
    });
    const out=kernel.transfer_material_pins(base.verts.length,base.cells.length,next.cells.length,count);
    if(out<0)throw Error('Could not carry the pinned controls through this edit.');
    next.pins=Array.from(new Float64Array(kernel.memory.buffer,ptr,out));
  }
  function topology(m) {
    const all=new Map();
    m.cells.forEach((cell,ci)=>faces.forEach((slots,fi)=>{
      const ids=slots.map(i=>cell[i]), k=key(ids);
      if (all.has(k)) all.get(k).count++;
      else all.set(k,{ids,ci,fi,count:1});
    }));
    const surface=[...all.values()].filter(f=>f.count===1);
    const edges=new Map();
    for(const f of surface) f.ids.forEach((a,i)=>{
      const ids=[a,f.ids[(i+1)%4]],k=key(ids);
      if(!edges.has(k)) edges.set(k,{ids});
    });
    return {all,surface,edges:[...edges.values()]};
  }
  function box() {
    return {verts:Array.from({length:8},(_,i)=>[0,1,2].map(a=>(i&(1<<a))?0.72:-0.72)),
      cells:[[0,1,2,3,4,5,6,7]],creases:{},blend:0.24};
  }
  function curl() {
    const path=[[-1.72,-0.78],[-0.77,-0.78],[0.29,-0.78],[1.12,-0.51],[1.46,0.20],
      [1.21,0.96],[0.52,1.36],[-0.24,1.30],[-0.75,0.84],[-0.78,0.16]];
    const verts=[],cells=[];
    path.forEach((p,i)=>{
      const prev=path[Math.max(0,i-1)],next=path[Math.min(path.length-1,i+1)];
      const t=unit(add(next,prev,-1)),r=0.41-0.18*i/(path.length-1);
      for(let v=0;v<4;v++){
        const u=(v&1)?r:-r;
        verts.push([p[0]-t[1]*u,p[1]+t[0]*u,(v&2)?r:-r]);
      }
      if(i) cells.push(Array.from({length:8},(_,k)=>(i-1)*4+k));
    });
    return {verts,cells,creases:{},blend:0.24};
  }
  // Standalone evaluator for hosts without WebAssembly and parity checks.
  function standaloneExtrusionPlan(m,sources,normals){
    const edges=new Map(),seen=new Set();
    const selected=sources.map((source,i)=>{
      const k=key(source.ids);
      if(seen.has(k))throw Error('The selection contains the same face twice.');
      seen.add(k);
      const points=source.ids.map(id=>m.verts[id]);
      return {source,points,n:normals?normals[i]:normal(points),neighbors:[],capIds:new Map()};
    });
    selected.forEach((face,i)=>{
      const ids=face.source.ids;
      ids.forEach((v,j)=>{
        const k=key([v,ids[(j+1)%4]]);
        if(!edges.has(k))edges.set(k,[]);
        edges.get(k).push(i);
      });
    });
    for(const owners of edges.values()){
      if(owners.length>2)throw Error('The selected faces do not form a manifold region.');
      if(owners.length===2){
        const [a,b]=owners;selected[a].neighbors.push(b);selected[b].neighbors.push(a);
      }
    }

    const children=new Array(selected.length),caps=new Array(selected.length);
    const creases={...m.creases},corners=[],visited=new Set();
    let depth=Infinity;
    for(let start=0;start<selected.length;start++){
      if(visited.has(start))continue;
      const island=[start];visited.add(start);
      for(let i=0;i<island.length;i++){
        for(const next of selected[island[i]].neighbors)if(!visited.has(next)){
          visited.add(next);island.push(next);
        }
      }
      const lengths=island.map(i=>{
        const p=selected[i].points;
        const a=length(add(p[1],p[0],-1)),b=length(add(p[2],p[1],-1));
        return island.length===1?a:Math.min(a,b);
      }).sort((a,b)=>a-b);
      depth=Math.min(depth,lengths[Math.floor(lengths.length/2)]*0.85);
      for(const i of island){
        const f=selected[i].source,slots=faces[f.fi],mask=1<<(f.fi>>1);
        const child=[];
        slots.forEach((slot,j)=>{
          const v=f.ids[j];
          if(!selected[i].capIds.has(v)){
            // Connect corners only around consecutive selected faces. Two
            // patches meeting at a lone root vertex each get their own cap.
            const fan=[i],cap=m.verts.length+corners.length;
            selected[i].capIds.set(v,cap);
            for(const member of fan)for(const j of selected[member].neighbors){
              if(!selected[j].capIds.has(v)&&selected[j].source.ids.includes(v)){
                selected[j].capIds.set(v,cap);fan.push(j);
              }
            }
            const normals=fan.map(j=>selected[j].n),avg=mean(normals),dir=unit(avg);
            if(normals.some(n=>dot(dir,n)<=0.01))throw Error('The selected faces turn too tightly around a vertex to extrude together.');
            // An orthogonal corner needs a diagonal offset to give both faces
            // the same thickness. Limit the miter at very acute corners.
            corners.push({source:v,cap,dir:dir.map(x=>x/Math.max(0.5,length(avg)))});
          }
          child[slot^mask]=v;child[slot]=selected[i].capIds.get(v);
        });
        children[i]=child;caps[i]={ci:m.cells.length+i,fi:f.fi,ids:slots.map(slot=>child[slot])};
      }
    }
    // Index each cell in its own fan. At a corner-only contact, separate cap
    // vertices may still refer to the same root.
    const cornerIndex=new Map(corners.map(({cap},i)=>[cap,i]));
    const cells=children.map((child,i)=>{
      const mask=1<<(caps[i].fi>>1);
      return child.map((id,slot)=>cornerIndex.has(id)?2*cornerIndex.get(id)+1:2*cornerIndex.get(child[slot^mask]));
    });
    // Top edges inherit the crease on the corresponding source edge. Root
    // perimeter edges retain their original weights.
    function copyCreases(source,target){
      for(const [k,owners] of edges)if(source[k]){
        const capIds=selected[owners[0]].capIds;
        target[key(k.split('/').map(v=>capIds.get(Number(v))))]=source[k];
      }
    }
    copyCreases(m.creases,creases);
    return {frame:{corners,cells},caps,children,creases,depth};
  }

  function nativeExtrusionPlan(m,sources,normals){
    const weights=Object.entries(m.creases);
    const length=3*m.verts.length+8*m.cells.length+(normals?5:2)*sources.length+3*weights.length;
    const ptr=kernel.region_extrude_input(length),data=new Float64Array(kernel.memory.buffer,ptr,length);
    let cursor=0;
    function put(row){data.set(row,cursor);cursor+=row.length;}
    for(const p of m.verts)put(p);
    for(const cell of m.cells)put(cell);
    for(const f of sources)put([f.ci,f.fi]);
    if(normals)for(const n of normals)put(n);
    for(const [k,w] of weights)put([...k.split('/').map(Number),w]);
    const error=kernel.plan_region_extrude(m.verts.length,m.cells.length,sources.length,Boolean(normals),m.freeform===true);
    if(error)throw Error(errors[error]||[
      'Select one or more outer cage faces to extrude.','The selection contains the same face twice.',
      'The selected faces do not form a manifold region.','This extrusion exceeds the 64-cell or 512-vertex limit.',
      'The selected faces turn too tightly around a vertex to extrude together.','Invalid crease edge or weight.',
      'This distance would fold or flatten the new layer.',
    ][error-9]);
    const result=kernel.region_extrude_result();
    const [count,added,depth]=new Float64Array(kernel.memory.buffer,result,3);
    const rows=new Float64Array(kernel.memory.buffer,result+24,4*count+16*sources.length+3*added);
    cursor=0;
    function take(n){const row=Array.from(rows.subarray(cursor,cursor+n));cursor+=n;return row;}
    const corners=Array.from({length:count},(_,i)=>({source:rows[cursor++],cap:m.verts.length+i,dir:take(3)}));
    const cells=[],children=[],caps=sources.map(({fi},i)=>{
      const child=take(8);children.push(child);cells.push(take(8));
      return {ci:m.cells.length+i,fi,ids:faces[fi].map(j=>child[j])};
    });
    const creases={...m.creases};
    for(let i=0;i<added;i++)creases[key(take(2))]=rows[cursor++];
    return {frame:{corners,cells},caps,children,creases,depth};
  }

  // Extrude each connected surface patch as a layer of hexahedra. The new
  // cap shares vertex IDs across its interior edges, including around bends.
  function planExtrusion(m,selection) {
    if(!selection.length)throw Error('Select one or more outer faces to extrude.');
    if(m.cells.length+selection.length>64)throw Error('This extrusion exceeds the 64-cell limit.');
    const native=!!kernel?.plan_region_extrude,top=native?null:topology(m);
    if(!native&&!m.detail)validateCells(m,m.cells,m.freeform===true);
    const sources=selection.map(({ci,fi,ids})=>{
      const cell=m.cells[ci],slots=faces[fi];
      if(!cell||!slots)throw Error('Select an outer cage face.');
      const ordered=slots.map(s=>cell[s]),k=key(ordered);
      if(k!==key(ids)||(!native&&top.all.get(k)?.count!==1))throw Error('Select an outer cage face.');
      return {ci,fi,ids:ordered};
    });
    checkEditSources(m,sources.map(f=>f.ci));
    const before=m.detail?packPose(m):null,guide=before?Subdivision.patches(before):null;
    const charts=guide&&new Map(before.quads.map((q,i)=>[key(q.ids),guide.grids[i]]));
    const normals=guide&&sources.map(f=>{
      const grid=charts.get(key(f.ids));
      if(!grid)throw Error('Select an outer cage face.');
      return Subdivision.extrusionNormal(guide,grid,normal(f.ids.map(i=>m.verts[i])));
    });
    return {...(native?nativeExtrusionPlan:standaloneExtrusionPlan)(m,sources,normals),before,guide,sources};
  }
  function beginExtrusion(m,selection,solve,requestedDistance,plan=planExtrusion(m,selection)) {
    const {frame,caps,children,creases,depth,before,guide,sources}=plan;
    const {corners}=frame,verts=m.verts.slice();
    // A single normal-distance parameter applies to every selected island.
    // Shorten the first step if a concave fan would invert at full length.
    let distance;
    const automatic=requestedDistance===undefined;
    for(const fraction of (automatic?[1,.5,.25,.125]:[1])){
      const d=automatic?depth*fraction:requestedDistance;
      if(!(d>0&&Number.isFinite(d)))throw Error('Enter a positive extrusion distance.');
      try{
        const positions=solve?solve(m,frame,d):corners.map(({source,dir})=>add(m.verts[source],dir,d));
        corners.forEach(({cap},i)=>{verts[cap]=positions[i];});
        validateCells({verts},children);
        distance=d;break;
      }catch{/* Retry the whole region at a shorter distance. */}
    }
    if(distance===undefined)throw Error('The new layer would fold. Try a smaller or flatter face region.');
    const next={...m,verts,cells:m.cells.concat(children),creases};
    transferJunctions(m,next);
    if(m.detail){
      const offsets=m.detail.controlOffsets?.slice()||m.verts.map(()=>[0,0,0]);
      for(const {source,cap} of corners)offsets[cap]=offsets[source].slice();
      next.detail=Subdivision.extrudedDetail(before,guide,packPose(next),sources,caps,offsets,frame);
    }
    Object.assign(m,next);delete m.frozen;
    return {caps,frame,distance,initialDistance:distance};
  }
  function extrudeRegion(m,selection,distance){
    if(distance===0)return selection;
    if(distance!==undefined&&!Number.isFinite(distance))throw Error('Enter a finite extrusion distance.');
    const source=checkpoint(m);
    let next,caps;
    if(distance<0){
      if(!kernel?.inward_at)throw Error('Load the geometry kernel to cut inward.');
      const pocket=inwardExtrusion(source,selection,distance);
      next=pocket.model;caps=pocket.walls;
    }else{
      next={...m};
      const layer=beginExtrusion(next,selection,undefined,distance);
      const contact=extrusionContact(source,selection,layer,layer.distance);
      if(contact)next=contact.model;
      caps=contact?.walls||layer.caps;
    }
    Object.assign(m,next);
    if(!next.detail)delete m.detail;
    if(!next.frozen)delete m.frozen;
    return caps;
  }
  function extrude(m,face,distance) {return extrudeRegion(m,[face],distance)[0];}
  // Opposite ends of a contiguous cell column can be opened into a bore.
  // Other pairs and multi-face patches use the ordinary gap bridge planner.
  function tunnelFaces(m,endpoints){
    const n=m.verts.length,c=m.cells.length,size=3*n+8*c;
    const ptr=kernel.tunnel_input(size),input=new Float64Array(kernel.memory.buffer,ptr,size);
    m.verts.forEach((p,i)=>input.set(p,3*i));
    m.cells.forEach((cell,i)=>input.set(cell,3*n+8*i));
    const [a,b]=endpoints,error=kernel.plan_tunnel(n,c,a.ci,a.fi,b.ci,b.fi,.5,m.freeform===true);
    if(error===2)return null;
    if(error===8)return stitchProject(m,endpoints,2);
    if(error)throw Error(['','Select two distinct exterior faces.','',
      'The tunnel would exceed the cage limits.','The tunnel opening must lie inside both faces.',
      'The tunnel walls would fold or flatten.','The tunnel would produce an invalid boundary.',
      'Multiple faces meet along this tunnel path. Choose an unambiguous column.'][error]||'Could not plan the tunnel.');
    const result=kernel.tunnel_result(),header=new Float64Array(kernel.memory.buffer,result,3);
    const [nv,nc,nw]=header;
    let offset=result+3*8;
    function rows(count,width){
      const data=new Float64Array(kernel.memory.buffer,offset,count*width);
      offset+=8*data.length;
      return Array.from({length:count},(_,i)=>Array.from(data.subarray(i*width,(i+1)*width)));
    }
    const verts=rows(nv,3),cells=rows(nc,8);
    const owners=new Float64Array(kernel.memory.buffer,offset,nc);offset+=8*nc;
    const coords=rows(nc*8,3);
    const parents=Array.from(owners,(owner,i)=>({owner,coords:coords.slice(8*i,8*i+8)}));
    const exposed=rows(nw,2);
    const model={...m,verts,cells};inheritMaterialPins(m,model,parents);transferJunctions(m,model);delete model.detail;delete model.frozen;
    const top=topology(model),bySide=new Map(top.surface.map(f=>[6*f.ci+f.fi,f]));
    const walls=exposed.map(([ci,fi])=>bySide.get(6*ci+fi));
    if(m.frozen&&!m.detail)throw Error('This frozen project has no editable surface charts to carry into a tunnel.');
    if(m.detail){
      const before=packPose(m);
      model.detail=Subdivision.tunnelDetail(before,packPose(model,top),m.cells,cells,parents,walls,m.frozen||before);
    }
    const packed=packPose(model,top),guide=Subdivision.validatedBridgeGuide(packed);
    return {kind:'tunnel',model,top,walls,packed,guide,count:nw/4};
  }
  function bridgeFaces(m,endpoints){
    checkEditSources(m,endpoints.map(f=>f.ci));
    if(endpoints.length===2){
      const tunnel=tunnelFaces(m,endpoints);
      if(tunnel)return tunnel;
    }
    return bridgeSpan(m,endpoints);
  }
  // A flush interface may have been authored before welding existed. Weld
  // its matching controls in the project kernel, including fitted charts.
  function stitchProject(m,endpoints,mode,firstNewCell){
    const file=new TextEncoder().encode(JSON.stringify({format:'esper.cage',version:1,model:m}));
    const sideBytes=2*endpoints.length,size=sideBytes+file.length,ptr=kernel.stitch_input(size);
    if(!ptr)throw Error('The cage exceeds the project size limit.');
    const bytes=new Uint8Array(kernel.memory.buffer,ptr,size);
    endpoints.forEach(({ci,fi},i)=>bytes.set([ci,fi],2*i));
    bytes.set(file,sideBytes);
    const ok=kernel.stitch_apply(endpoints.length,mode,firstNewCell??-1);
    const result=new TextDecoder().decode(new Uint8Array(kernel.memory.buffer,kernel.stitch_result(),kernel.stitch_result_len()));
    if(!ok)throw Error(result);
    const {model,selected}=JSON.parse(result);
    const top=topology(model),walls=selected.map(ids=>top.all.get(key(ids)));
    const packed=packPose(model,top),guide=Subdivision.patches(packed);
    return {kind:mode===2?'tunnel':'stitch',model,top,walls,packed,guide,count:mode===2?walls.length/4:endpoints.length/2};
  }
  function stitchFaces(m,endpoints){return stitchProject(m,endpoints,0);}
  function stitchFacePairs(m,pairs,firstNewCell){return stitchProject(m,pairs.flat(),1,firstNewCell);}
  function bridgeSpan(m,endpoints,allowStitch=true){
    const n=m.verts.length,c=m.cells.length,s=endpoints.length,size=3*n+8*c+2*s;
    const ptr=kernel.bridge_input(size),input=new Float64Array(kernel.memory.buffer,ptr,size);
    m.verts.forEach((p,i)=>input.set(p,3*i));
    m.cells.forEach((cell,i)=>input.set(cell,3*n+8*i));
    endpoints.forEach(({ci,fi},i)=>input.set([ci,fi],3*n+8*c+2*i));
    const error=kernel.plan_bridge_islands(n,c,s,m.freeform===true);
    if(error&&allowStitch&&kernel.stitch_apply&&kernel.bridge_has_flush_pair(n,c,s))return stitchFaces(m,endpoints);
    if(error)throw Error(['','Select distinct exterior faces to bridge.',
      'Choose faces on separate cells that share no corners.','A bridge would exceed the 64-cell limit.',
      'These faces cannot form a bridge without folding or flattening a cell.',
      'This bridge would create a pinched or misoriented boundary.',
      'The source cage has invalid cells or control positions.',
      'Select exactly two face islands. Faces within each island must share edges.',
      'The two face islands must contain the same number of faces.',
      'The two face islands have incompatible face layouts.',
      'Another cell occupies the gap between these faces.'][error]||'Could not plan the bridge.');
    const out=new Float64Array(kernel.memory.buffer,ptr,4*s);
    const added=Array.from({length:s/2},(_,i)=>Array.from(out.subarray(8*i,8*i+8)));
    const pairCount=kernel.bridge_side_pair_count();
    const pairData=new Uint32Array(kernel.memory.buffer,kernel.bridge_side_pairs(),4*pairCount);
    const adjacent=Array.from({length:pairCount},(_,i)=>[
      {ci:pairData[4*i],fi:pairData[4*i+1]},
      {ci:pairData[4*i+2],fi:pairData[4*i+3]},
    ]);
    const model={...m,cells:[...m.cells,...added]};
    transferJunctions(m,model);
    delete model.frozen;
    delete model.detail;
    const top=topology(model),walls=top.surface.filter(f=>f.ci>=c);
    if(m.frozen&&!m.detail)throw Error('This frozen project has no editable surface charts to carry across a bridge.');
    if(m.detail){
      const before=packPose(m);
      model.detail=Subdivision.bridgedDetail(before,packPose(model,top),added,c,m.frozen||before);
    }
    const faceEdges=endpoints.map(f=>{const ids=faces[f.fi].map(i=>m.cells[f.ci][i]);return ids.map((v,j)=>key([v,ids[(j+1)%4]]));});
    const visited=new Set(),exterior=new Set(top.edges.map(e=>key(e.ids))),welds=[...(model.junctions?.welds||[])];
    for(let i=0;i<faceEdges.length;i++)if(!visited.has(i)){
      const pending=[i],rim=new Set();visited.add(i);
      while(pending.length){const edges=faceEdges[pending.pop()];for(const edge of edges){if(rim.has(edge))rim.delete(edge);else rim.add(edge);}
        faceEdges.forEach((other,j)=>{if(!visited.has(j)&&other.some(e=>edges.includes(e))){visited.add(j);pending.push(j);}});}
      const ring=[...rim].filter(e=>exterior.has(e)).map(e=>e.split('/').map(Number));if(ring.length)welds.push(ring);
    }
    if(welds.length)model.junctions={...model.junctions,welds};
    if(adjacent.length){
      const joined=stitchFacePairs(model,adjacent,c);
      return {...joined,kind:'span',count:added.length,bridgeCells:added};
    }
    const packed=packPose(model,top),guide=Subdivision.validatedBridgeGuide(packed);
    return {kind:'span',model,top,walls,packed,guide,count:added.length,bridgeCells:added};
  }

  // A distance adjustment always refers to the cage at the start of Extrude.
  // Cache the first contact on that trajectory so scrubbing backwards can
  // reopen the gap without reverse-engineering the joined topology.
  const contactByFrame=new WeakMap();
  let inwardSession;
  function inwardExtrusion(source,selection,distance){
    if(selection.length!==1)throw Error('Select one exterior face for an inward extrusion.');
    const [{ci,fi}]=selection;
    const resultText=()=>new TextDecoder().decode(new Uint8Array(kernel.memory.buffer,
      kernel.inward_result(),kernel.inward_result_len()));
    // Parse the input file once per edit. All distances use that immutable pose,
    // including when the floor has already passed through the opposite face.
    if(inwardSession?.source!==source||inwardSession.kernel!==kernel){
      inwardSession=null;
      const bytes=new TextEncoder().encode(JSON.stringify({format:'esper.cage',version:1,model:source}));
      const ptr=kernel.inward_input(bytes.length);
      if(!ptr)throw Error('The cage exceeds the project size limit.');
      new Uint8Array(kernel.memory.buffer,ptr,bytes.length).set(bytes);
      if(!kernel.inward_begin())throw Error(resultText());
      inwardSession={source,kernel};
    }
    const cached=inwardSession.through;
    if(cached&&cached.ci===ci&&cached.fi===fi&&distance<=cached.result.distance)return cached.result;
    const kind=kernel.inward_at(ci,fi,distance);
    if(!kind)throw Error(resultText());
    const {model,selected}=JSON.parse(resultText());
    const top=topology(model);
    const walls=selected.map(ids=>top.all.get(key(ids)));
    const result={kind:kind===2?'tunnel':'recess',model,top,walls,
      packed:packPose(model,top),distance:kernel.inward_distance()};
    if(kind===2)inwardSession.through={ci,fi,result};
    return result;
  }
  function outwardContact(source,selection,layer){
    const n=source.verts.length,c=source.cells.length,s=selection.length;
    const capDirections=new Map(layer.frame.corners.map(({cap,dir})=>[cap,dir]));
    const size=3*n+8*c+14*s;
    const ptr=kernel.extrude_contact_input(size);
    const input=new Float64Array(kernel.memory.buffer,ptr,size);
    let cursor=0;
    function write(values){input.set(values,cursor);cursor+=values.length;}
    for(const point of source.verts)write(point);
    for(const cell of source.cells)write(cell);
    selection.forEach(({ci,fi},i)=>{
      write([ci,fi]);
      for(const id of layer.caps[i].ids)write(capDirections.get(id));
    });
    const pairs=kernel.plan_extrude_contact(n,c,s,source.freeform===true);
    if(!pairs)return null;
    const result=new Float64Array(kernel.memory.buffer,kernel.extrude_contact_result(),2+4*pairs);
    const ends=[];
    for(let i=1;i<result.length-1;i+=2)ends.push({ci:result[i],fi:result[i+1]});
    return {distance:result[0],arrival:result.at(-1),ends};
  }
  function extrusionContact(source,selection,layer,distance){
    if(!Number.isFinite(distance))throw Error('Enter a finite extrusion distance.');
    if(distance===0)return {kind:'source',model:source,top:topology(source),walls:selection,packed:pack(source),distance:0};
    if(distance<0)return inwardExtrusion(source,selection,distance);
    if(!kernel?.plan_extrude_contact)return null;
    if(!contactByFrame.has(layer.frame))contactByFrame.set(layer.frame,outwardContact(source,selection,layer));
    const contact=contactByFrame.get(layer.frame);
    if(!contact||distance<contact.arrival)return null;
    if(!contact.proposal){
      contact.proposal={...bridgeSpan(source,contact.ends),kind:'weld',distance:contact.distance};
    }
    return contact.proposal;
  }
  // The ordinary extrusion and blind pocket still own their original caps.
  // Describe those live quads only after the exact next operation succeeds.
  function upcomingExtrusionContact(source,selection,layer,result,reach){
    if(result.kind==='free'){
      const contact=contactByFrame.get(layer.frame);
      if(!contact||contact.previewFailed||contact.distance-result.distance>reach)return null;
      if(!contact.rims){
        try{extrusionContact(source,selection,layer,contact.distance);}
        catch{contact.previewFailed=true;return null;}
        contact.rims=contact.ends.map(({ci,fi})=>{
          const index=selection.findIndex(f=>f.ci===ci&&f.fi===fi);
          return index<0?faces[fi].map(s=>source.cells[ci][s]):layer.caps[index].ids;
        });
      }
      return {kind:'weld',rims:contact.rims};
    }
    if(result.kind!=='recess'||selection.length!==1||inwardSession?.source!==source||!kernel?.inward_exit)return null;
    const [{ci,fi}]=selection;
    let exit=inwardSession.exit;
    if(!exit||exit.ci!==ci||exit.fi!==fi){
      const ptr=kernel.inward_exit(ci,fi);
      exit=inwardSession.exit={ci,fi,valid:null};
      if(ptr){
        const [distance,...ids]=new Float64Array(kernel.memory.buffer,ptr,5);
        Object.assign(exit,{distance,ids});
      }else exit.valid=false;
    }
    if(exit.valid===false||result.distance-exit.distance>reach)return null;
    if(exit.valid===null){
      try{exit.valid=inwardExtrusion(source,selection,exit.distance).kind==='tunnel';}
      catch{exit.valid=false;}
    }
    if(!exit.valid||result.top.all.get(key(exit.ids))?.count!==1)return null;
    return {kind:'tunnel',rims:[result.walls[0].ids,exit.ids]};
  }
  function insetChildren(m,face,amount){
    const cell=m.cells[face.ci], axis=face.fi>>1, side=face.fi&1;
    if(kernel?.inset_cell){
      const ptr=kernel.cage_input(216);
      const input=new Float64Array(kernel.memory.buffer,ptr,216);
      cell.forEach((id,i)=>{input[4*i]=id;input.set(m.verts[id],4*i+1);});
      const error=kernel.inset_cell(m.verts.length,face.fi,amount);
      if(error)throw Error(errors[error]);
      const result=new Float64Array(kernel.memory.buffer,ptr,216);
      const vertices=Array.from({length:8},(_,i)=>Array.from(result.subarray(3*i,3*i+3)));
      const cells=[],coordinates=[];
      for(let i=0;i<6;i++){
        const child=[],coords=[];
        for(let j=0;j<8;j++){
          const k=24+32*i+4*j;child.push(result[k]);coords.push(Array.from(result.subarray(k+1,k+4)));
        }
        cells.push(child);coordinates.push(coords);
      }
      return {vertices,cells,coordinates};
    }
    // The top of the core lies on the selected face. Its five remaining sides
    // connect to the original cell boundary through five full-volume shells.
    const coreCoords=unitCorners.map(p=>p.map((b,i)=>i===axis?(b===side?side:0.5):b*(1-amount)+amount/2));
    function trilinear(uvw) {
      const p=[0,0,0];
      cell.forEach((id,i)=>{
        const w=unitCorners[i].reduce((weight,b,k)=>weight*(b?uvw[k]:1-uvw[k]),1);
        for(let k=0;k<3;k++)p[k]+=w*m.verts[id][k];
      });
      return p;
    }
    const vertices=coreCoords.map(trilinear);
    const core=coreCoords.map((_,i)=>m.verts.length+i);
    const cells=[core],coordinates=[coreCoords];
    faces.forEach((slots,fi)=>{
      if(fi===face.fi)return;
      const shell=[],coords=[],mask=1<<(fi>>1);
      for(const s of slots) {
        shell[s]=cell[s];coords[s]=unitCorners[s];
        shell[s^mask]=core[s];coords[s^mask]=coreCoords[s];
      }
      cells.push(shell);coordinates.push(coords);
    });
    return {vertices,cells,coordinates};
  }
  function singleInset(m,source,amount) {
    if(m.cells.length+5>64||m.verts.length+8>512)throw Error('This inset exceeds the 64-cell or 512-vertex limit.');
    const children=insetChildren(m,source,amount);
    const verts=m.verts.concat(children.vertices),cells=m.cells.slice();
    const parents=cells.map((_,owner)=>({owner,coords:unitCorners}));
    const inherited=children.coordinates.map(coords=>({owner:source.ci,coords}));
    const [core,...shells]=children.cells;
    cells[source.ci]=core;cells.push(...shells);
    parents[source.ci]=inherited[0];parents.push(...inherited.slice(1));
    const cap=faces[source.fi].map(s=>core[s]);
    return {verts,cells,creases:{...m.creases},parents,caps:[{ci:source.ci,fi:source.fi,ids:cap}],
      panels:{cap,border:source.ids,borderWeight:(1-amount)**2}};
  }
  function inset(m,face,amount=.25){return insetRegion(m,[face],amount)[0];}
  // Store one deformation panel per edge-connected island. Shared corners
  // move once and corner-touching islands can still be pulled independently.
  function regionPanels(sources,caps,amount){
    const edgeOwners=new Map();
    const borders=sources.map((f,i)=>f.ids.map((v,j)=>{
      const edge=key([v,f.ids[(j+1)%4]]);
      if(!edgeOwners.has(edge))edgeOwners.set(edge,[]);
      edgeOwners.get(edge).push(i);
      return edge;
    }));
    const visited=new Set(),panels=[];
    for(let i=0;i<caps.length;i++){
      if(visited.has(i))continue;
      const members=[i],border=new Set();visited.add(i);
      for(const j of members)for(const edge of borders[j]){
        const owners=edgeOwners.get(edge);
        if(owners.length===1)for(const id of edge.split('/'))border.add(Number(id));
        for(const other of owners)if(!visited.has(other)){visited.add(other);members.push(other);}
      }
      const faces=members.map(j=>caps[j].ids);
      panels.push({faces,cap:[...new Set(faces.flat())],border:[...border],borderWeight:(1-amount)**2});
    }
    return panels;
  }
  function insetSources(m,selection){
    if(!selection.length)throw Error('Select one or more outer faces to inset.');
    const top=topology(m);
    const sources=selection.map(f=>{
      const source=top.all.get(key(f.ids));
      if(source?.count!==1||source.ci!==f.ci||source.fi!==f.fi)throw Error('Select an outer cage face.');
      return source;
    });
    checkEditSources(m,sources.map(f=>f.ci));
    return sources;
  }
  function placeInset(m,sources,amount){
    if(!Number.isFinite(amount)||amount<=0||amount>=1)throw Error('Choose an inset width between zero and one.');
    if(sources.length===1)return singleInset(m,sources[0],amount);
    if(!kernel?.plan_region_inset)throw Error('Load the geometry kernel to inset a face region.');
    const length=3*m.verts.length+8*m.cells.length+2*sources.length;
    const ptr=kernel.region_inset_input(length);
    const data=new Float64Array(kernel.memory.buffer,ptr,length);
    let cursor=0;
    for(const p of m.verts){data.set(p,cursor);cursor+=3;}
    for(const cell of m.cells){data.set(cell,cursor);cursor+=8;}
    for(const f of sources){data[cursor++]=f.ci;data[cursor++]=f.fi;}
    const error=kernel.plan_region_inset(m.verts.length,m.cells.length,sources.length,amount,m.freeform===true);
    if(error)throw Error(errors[error]||[
      'Select one or more outer cage faces.','The selection contains the same face twice.',
      'This region has no perimeter to inset.','This region cannot form a conforming inset. Select a smaller face region.',
      'This inset exceeds the 64-cell or 512-vertex limit.',
    ][error-9]);
    const result=kernel.region_inset_result(),header=new Float64Array(kernel.memory.buffer,result,2);
    const [added,count]=header,rows=new Float64Array(kernel.memory.buffer,result+16,3*added+33*count);
    const verts=m.verts.slice(),cells=[],parents=[];
    cursor=0;
    function take(n){const values=Array.from(rows.subarray(cursor,cursor+n));cursor+=n;return values;}
    for(let j=0;j<added;j++)verts.push(take(3));
    for(let j=0;j<count;j++){
      const owner=rows[cursor++];cells.push(take(8));
      parents.push({owner,coords:Array.from({length:8},()=>take(3))});
    }
    const caps=sources.map(({ci,fi})=>({ci,fi,ids:faces[fi].map(i=>cells[ci][i])}));
    const creases={...m.creases};
    sources.forEach((source,i)=>source.ids.forEach((id,j)=>{
      const end=(j+1)%4,weight=m.creases[key([id,source.ids[end]])];
      if(weight)creases[key([caps[i].ids[j],caps[i].ids[end]])]=weight;
    }));
    return {verts,cells,parents,caps,creases,panels:regionPanels(sources,caps,amount)};
  }
  function insetRegion(m,selection,amount=.25){
    const {verts,cells,creases,parents,panels,caps}=placeInset(m,insetSources(m,selection),amount);
    const before=packPose(m),next={...m,verts,cells,creases,detail:undefined};
    inheritMaterialPins(m,next,parents);
    transferJunctions(m,next);
    next.detail=Subdivision.transfer(before,packRefinement(m,next,parents),parents,panels,m.frozen||before);
    next.frozen=m.frozen||before;
    Object.assign(m,next);
    return caps;
  }
  // The source and displayed field stay fixed for the lifetime of a width edit.
  // Different widths can choose different conforming cells around reentrant fans.
  function planInset(model,selection){
    const base=checkpoint(model),sources=insetSources(base,selection),source=packPose(base);
    const displayed=base.frozen||source,transfer=Subdivision.planTransfer(source);
    let layout;
    return {accepts(amount){
      try{
        const placed=placeInset(base,sources,amount);
        validateRefinement(base,placed,placed.parents);return true;
      }catch{return false;}
    },preview(amount){
      const {verts,cells,creases,parents,panels,caps}=placeInset(base,sources,amount);
      const model={...base,verts,cells,creases,detail:undefined,frozen:displayed};
      inheritMaterialPins(base,model,parents);
      transferJunctions(base,model);
      const same=layout&&layout.cells.length===cells.length&&
        cells.every((c,i)=>c.every((id,j)=>id===layout.cells[i][j]));
      if(!same)layout={cells:cells.map(c=>c.slice()),top:topology(model)};
      const top=layout.top,after=packRefinement(base,model,parents,top),prepared=transfer(after,parents);
      // Undo, subsequent edits and serialization read the same fitted detail as a
      // one-shot inset. Intermediate widths need only their verified guide.
      let materialize=()=>prepared.detail(panels,displayed),settled;
      Object.defineProperty(model,'detail',{configurable:true,enumerable:true,
        get(){
          if(materialize){settled=materialize();materialize=null;}
          this.detail=settled;return settled;
        },
        set(value){Object.defineProperty(this,'detail',{value,writable:true,configurable:true,enumerable:true});}
      });
      return {model,top,caps,guide:prepared.guide};
    }};
  }
  // The WASM editor and standalone JS callers use the same ordered rails.
  // Each rail starts on the same side of the sheet as the seed's first vertex.
  function traceLoop(cells,seed,kernel){
    const errors=['Select a cage edge.','This loop crosses itself.','This loop exceeds the 64-cell limit.'];
    if(kernel?.plan_loop_cut){
      const n=cells.length,length=3+9*n,ptr=kernel.input_ptr(length);
      const buf=new Float32Array(kernel.memory.buffer,ptr,length);
      cells.forEach((cell,i)=>buf.set(cell,8*i));
      const count=kernel.plan_loop_cut(n,...seed);
      if(count<0)throw Error(errors[-count-1]);
      const out=new Float32Array(kernel.memory.buffer,ptr,length);
      return {axes:Array.from(out.subarray(1,n+1)),twisted:out[0]===1,
        rails:Array.from({length:count},(_,i)=>[out[1+n+2*i],out[2+n+2*i]])};
    }
    const rails=new Map([[key(seed),seed]]),axes=cells.map(()=>0);
    let twisted=false,changed=true;
    while(changed){
      changed=false;
      cells.forEach((cell,ci)=>{
        for(const mask of [1,2,4])for(let s=0;s<8;s++)if(!(s&mask)){
          const lo=cell[s],hi=cell[s|mask],rail=rails.get(key([lo,hi]));
          if(!rail)continue;
          const signed=rail[0]===lo?mask:-mask;
          if(axes[ci]){
            if(Math.abs(axes[ci])!==mask)throw Error(errors[1]);
            if(axes[ci]!==signed)twisted=true;
            continue;
          }
          axes[ci]=signed;changed=true;
          for(let low=0;low<8;low++)if(!(low&mask)){
            const pair=[cell[low],cell[low|mask]];
            if(signed<0)pair.reverse();
            const k=key(pair),old=rails.get(k);
            if(!old)rails.set(k,pair);
            else if(old[0]!==pair[0])twisted=true;
          }
        }
      });
    }
    const count=axes.filter(Boolean).length;
    if(!count)throw Error(errors[0]);
    if(cells.length+count>64)throw Error(errors[2]);
    return {axes,twisted,rails:[...rails.values()]};
  }
  function loopLayout(m,seed,kernel){
    if(kernel?.loop_cut_layout){
      const count=m.cells.length,length=3+9*count+10*64;
      const ptr=kernel.input_ptr(length);
      const cellsIn=new Float32Array(kernel.memory.buffer,ptr,length);
      m.cells.forEach((cell,i)=>cellsIn.set(cell,8*i));
      const result=kernel.loop_cut_layout(m.verts.length,count,...seed);
      if(result<0)throw Error(['Select a cage edge.','This loop crosses itself.','This loop exceeds the 64-cell or 512-vertex limit.'][-1-result]);
      const data=new Float32Array(kernel.memory.buffer,ptr,length);
      const [twisted,nrails,ncells]=data;
      let cursor=3;
      function take(n){const row=Array.from(data.subarray(cursor,cursor+n));cursor+=n;return row;}
      const axes=take(count),rails=Array.from({length:nrails},()=>take(2));
      const owners=[],highChild=new Set(),cells=[];
      for(let i=0;i<ncells;i++){
        owners.push(data[cursor++]);
        if(data[cursor++])highChild.add(i);
        cells.push(take(8));
      }
      return {axes,twisted:Boolean(twisted),rails,owners,highChild,cells};
    }
    const {axes,twisted,rails}=traceLoop(m.cells,seed,kernel);
    if(m.verts.length+rails.length>512)throw Error('This loop exceeds the 512-vertex limit.');
    const fresh=new Map(rails.map((pair,i)=>[key(pair),m.verts.length+i]));
    const cells=[],owners=[],highChild=new Set();
    for(const [ci,signed] of axes.entries()){
      if(!signed){cells.push(m.cells[ci]);owners.push(ci);continue;}
      const mask=Math.abs(signed),lo=m.cells[ci].slice(),hi=lo.slice();
      for(let s=0;s<8;s++)if(!(s&mask)){
        const id=fresh.get(key([lo[s],lo[s|mask]]));
        lo[s|mask]=id;hi[s]=id;
      }
      cells.push(lo);highChild.add(cells.length);cells.push(hi);owners.push(ci,ci);
    }
    return {axes,twisted,rails,cells,owners,highChild};
  }
  function planLoop(m,edge,kernel){
    const seed=edge?.ids;
    if(seed?.length!==2||seed[0]===seed[1]||
        !seed.every(v=>Number.isInteger(v)&&v>=0&&v<m.verts.length))throw Error('Select a cage edge.');
    const {axes,twisted,rails,cells,owners,highChild}=loopLayout(m,seed,kernel);
    checkEditSources(m,axes.flatMap((axis,i)=>axis?[i]:[]));
    const top=topology({cells}),edges=top.edges.filter(e=>e.ids.every(v=>v>=m.verts.length));
    const creases={...m.creases};
    for(const [offset,rail] of rails.entries()){
      const pair=key(rail),id=m.verts.length+offset;
      if(!Object.hasOwn(creases,pair))continue;
      for(const end of rail)creases[key([end,id])]=creases[pair];
      delete creases[pair];
    }
    return {base:m,source:packPose(m),rails,axes,twisted,cells,owners,highChild,top,edges,creases,vertex:m.verts.length};
  }
  // Rebuild each proposal from the original support edges and face charts.
  // Failed validation leaves both the preceding proposal and source untouched.
  function positionLoop(plan,t){
    if(!Number.isFinite(t)||t<=0||t>=1)throw Error('Enter a loop position between 0% and 100%.');
    if(plan.twisted&&t!==.5)throw Error('This loop reverses direction around the cage. Its position is fixed at 50%.');
    const {base,rails,axes,owners,highChild,source}=plan;
    const inserted=rails.map(([a,b])=>base.verts[a].map((v,i)=>v+(base.verts[b][i]-v)*t));
    const candidate={...base,cells:plan.cells,verts:base.verts.concat(inserted),creases:{...plan.creases},detail:undefined};
    const parents=owners.map((owner,i)=>{
      const signed=axes[owner];
      if(!signed)return {owner,coords:unitCorners};
      const axis=Math.log2(Math.abs(signed)),pos=signed>0?t:1-t,high=highChild.has(i);
      const coords=unitCorners.map(p=>p.map((v,j)=>j===axis?(high?(v?1:pos):(v?pos:0)):v));
      return {owner,coords};
    });
    inheritMaterialPins(base,candidate,parents);
    transferJunctions(base,candidate);
    candidate.detail=Subdivision.transfer(source,packRefinement(base,candidate,parents,plan.top),parents,undefined,base.frozen||source);
    candidate.frozen=base.frozen||source;
    return candidate;
  }
  function split(m,edge,t=.5,kernel){
    const plan=planLoop(m,edge,kernel);
    Object.assign(m,positionLoop(plan,t));
    return plan.vertex;
  }
  function intersection(a,b,c) {
    const bc=cross(b.n,c.n),ca=cross(c.n,a.n),ab=cross(a.n,b.n),det=dot(a.n,bc);
    if(Math.abs(det)<1e-5) throw Error('This cell would flatten.');
    return bc.map((v,i)=>(v*a.d+ca[i]*b.d+ab[i]*c.d)/det);
  }
  function validateCell(m,cell,allowCrossing) {
    const corners=cell.map(i=>m.verts[i]);
    const origin=surfaceOrigin(corners);
    if(corners.some(p=>p.some((v,i)=>!Number.isFinite(v-origin[i])||Math.abs(v-origin[i])>=.25*Math.pow(3.4028234663852886e38,.25))))throw Error(errors[1]);
    if(allowCrossing)return;
    let scale=0;
    for(let i=0;i<8;i++)for(const bit of [1,2,4])if(!(i&bit)){
      scale=Math.max(scale,length(add(corners[i|bit],corners[i],-1)));
    }
    if(!scale)throw Error(errors[4]);
    const points=corners.map(p=>add(p,corners[0],-1).map(d=>d/scale)),center=mean(points);
    const planes=faces.map(slots=>{
      const p=slots.map(i=>points[i]),n=normal(p),d=dot(n,mean(p));
      if(d-dot(n,center)<1/128) throw Error('This cell would fold over.');
      return {n,d};
    });
    points.forEach((p,i)=>{
      const a=add(points[i^1],p,-1),b=add(points[i^2],p,-1),c=add(points[i^4],p,-1);
      const sign=((i&1)?-1:1)*((i&2)?-1:1)*((i&4)?-1:1);
      if(sign*dot(a,cross(b,c))<0.00017) throw Error('This move would invert a cage corner.');
      const q=intersection(planes[i&1],planes[2+((i>>1)&1)],planes[4+((i>>2)&1)]);
      if(planes.some(pl=>dot(pl.n,q)-pl.d>0.00007)) throw Error('This cell would collapse.');
    });
  }
  function validateCells(m,cells,allowCrossing=false){
    if(!kernel?.validate_cells){for(const cell of cells)validateCell(m,cell,allowCrossing);return;}
    const length=cells.length*24,ptr=kernel.cage_input(length);
    const packed=new Float64Array(kernel.memory.buffer,ptr,length);
    let offset=0;
    for(const cell of cells)for(const id of cell){packed.set(m.verts[id],offset);offset+=3;}
    const error=kernel.validate_cells(Number(allowCrossing));if(error)throw Error(errors[error]);
  }
  // Existing crossed controls are legal only where an operation leaves the
  // lattice alone. Report an actual source cell, never a remote old fold.
  function checkEditSources(m,owners){
    if(!distinctCells(m.cells))throw Error('Two cage cells use the same eight controls.');
    if(m.freeform!==true)return;
    const indices=[...new Set(owners)];
    if(!indices.length||indices.some(i=>!m.cells[i]))return;
    try{validateCells(m,indices.map(i=>m.cells[i]));}
    catch(error){
      for(const i of indices){
        try{validateCells(m,[m.cells[i]]);}
        catch{error.sourceCell=i;break;}
      }
      throw error;
    }
  }
  // Inset and Loop only append controls. Parent IDs, not array positions,
  // identify a carried cell when a split renumbers the following cells.
  function validateRefinement(base,next,parents){
    const cells=base.freeform===true?next.cells.filter((cell,i)=>{
      const original=base.cells[parents[i].owner];
      return cell.some((id,j)=>id!==original[j]);
    }):next.cells;
    validateCells(next,cells);
  }
  function packRefinement(base,next,parents,top){
    if(base.freeform===true)validateRefinement(base,next,parents);
    return packPose(next,top);
  }
  function transferJunctions(base,next){
    if(!base.junctions||!kernel?.transfer_junctions)return;
    const mesh=m=>({verts:m.verts,cells:m.cells});
    const bytes=new TextEncoder().encode(JSON.stringify({before:mesh(base),after:mesh(next),junctions:base.junctions}));
    const ptr=kernel.junction_transfer_input(bytes.length);if(!ptr)throw Error('The junction data exceeds the cage limit.');
    new Uint8Array(kernel.memory.buffer,ptr,bytes.length).set(bytes);
    const len=kernel.transfer_junctions();if(!len)throw Error('Could not carry the local junctions through this edit.');
    const data=JSON.parse(new TextDecoder().decode(new Uint8Array(kernel.memory.buffer,kernel.junction_transfer_result(),len)));
    if(Object.keys(data).length)next.junctions=data;else delete next.junctions;
  }
  // A pose can outlive the editor setting (Undo, file load, recovery).
  // packPose always reads editable controls, even under a frozen guide.
  function pack(m,top) {return m.frozen||packPose(m,top);}
  function packPose(m,top=topology(m)) {
    const allowCrossing=m.freeform===true;
    validateCells(m,m.cells,allowCrossing);
    return {vertices:m.verts.map(p=>p.slice()),quads:top.surface.map(f=>({owner:f.ci,face:f.fi,ids:f.ids})),
      ...(allowCrossing?{freeform:true}:{}),detail:m.detail,creases:{...m.creases},get contacts(){return Subdivision.contacts(this);}};
  }
  return {setKernel,transferJunctions,surfaceOrigin,validateCells,distinctCells,faces,box,curl,key,add,dot,cross,length,unit,mean,normal,copy,checkpoint,topology,planExtrusion,beginExtrusion,extrude,extrudeRegion,outwardContact,extrusionContact,upcomingExtrusionContact,bridgeFaces,bridgeSpan,stitchFaces,stitchFacePairs,inset,insetRegion,planInset,planLoop,positionLoop,split,pack};
})();
