// Model-space mirror correspondence shared by the tools and their overlays.
const Symmetry=(()=>{
  const cache=new WeakMap();
  const errors=['','Invalid symmetry plane.','The cage has unmatched controls across this plane.',
    'Coincident controls make the other side ambiguous.','The two sides have different cage connectivity.'];
  function plan(wasm,model,plane){
    const {verts,cells}=model,{axis,offset}=plane,freeform=model.freeform===true;
    let entry=cache.get(verts);
    if(!entry||entry.cells!==cells||entry.axis!==axis||entry.offset!==offset||entry.freeform!==freeform){
      const length=3*verts.length+8*cells.length,ptr=wasm.symmetry_input(length);
      const input=new Float64Array(wasm.memory.buffer,ptr,length);
      verts.forEach((p,i)=>input.set(p,3*i));cells.forEach((c,i)=>input.set(c,3*verts.length+8*i));
      const code=wasm.symmetry_plan(verts.length,cells.length,axis,offset,Number(freeform));
      entry={axis,offset,cells,freeform,error:errors[code]};
      if(!code)entry.partners=Array.from(new Float64Array(wasm.memory.buffer,ptr,verts.length));
      cache.set(verts,entry);
    }
    if(entry.error)throw Error(entry.error+' Choose another symmetry plane or turn Symmetry off.');
    return entry;
  }
  function direction(v,plane){const q=v.slice();q[plane.axis]*=-1;return q;}
  function center(model,axis){
    let low=Infinity,high=-Infinity;
    for(const p of model.verts){low=Math.min(low,p[axis]);high=Math.max(high,p[axis]);}
    return low+(high-low)*.5;
  }
  function tolerance(points){
    const extents=[0,1,2].map(k=>{const values=points.map(p=>p[k]);return [Math.min(...values),Math.max(...values)];});
    return Math.max(...extents.map(([lo,hi])=>(hi-lo)*2e-7),...extents.flat().map(v=>Math.abs(v)*6*Number.EPSILON));
  }
  function mates(wasm,model,items,plane,top){
    const pairing=plan(wasm,model,plane),map=pairing.partners;
    if(!pairing.top){
      pairing.top=top||Cage.topology(model);
      pairing.edges=new Map(pairing.top.edges.map(e=>[Cage.key(e.ids),e]));
    }
    return items.map(item=>{
      const ids=item.ids.map(i=>map[i]),key=Cage.key(ids);
      if(ids.length===1)return {ids};
      const mate=ids.length===2?pairing.edges.get(key):pairing.top.all.get(key);
      if(!mate||mate.count>1)throw Error('The other side has no matching exterior component.');
      return mate;
    });
  }
  function expand(wasm,model,items,plane,top){
    if(!plane||!items.length)return items;
    const result=items.slice(),keys=new Set(items.map(item=>Cage.key(item.ids)));
    for(const item of mates(wasm,model,items,plane,top)){
      const k=Cage.key(item.ids);if(!keys.has(k)){result.push(item);keys.add(k);}
    }
    return result;
  }
  function pose(wasm,base,plane,ids,weights,proposed,op=4,amount=0,axis=[0,0,0],pivot=[0,0,0],probe=false,allowCrossing=false){
    const pairing=plan(wasm,base,plane),{partners}=pairing,n=base.verts.length,c=base.cells.length;
    const length=10*n+8*c,ptr=wasm.symmetry_input(length),buf=new Float64Array(wasm.memory.buffer,ptr,length);
    const selected=new Set(ids),pins=new Set(base.pins||[]);
    base.verts.forEach((p,i)=>{
      const at=i*10;
      buf.set(p,at);if(proposed)buf.set(proposed[i],at+3);
      buf[at+6]=partners[i];buf[at+7]=weights?weights[i]:Number(selected.has(i));
      buf[at+8]=Number(selected.has(i));buf[at+9]=Number(pins.has(i));
    });
    base.cells.forEach((cell,i)=>buf.set(cell,10*n+8*i));
    const code=wasm.symmetry_pose(n,c,plane.axis,plane.offset,op,amount,...axis,...pivot,Number(allowCrossing),Number(pairing.freeform));
    if(code){
      const cell=(code>>>3)-1,error=Error(cell<0?'Invalid mirrored transform.':'This transform would fold or flatten cell '+(cell+1)+'.');
      if(cell>=0)error.witness={cells:base.cells,cell,face:(code&7)-1,remote:!base.cells[cell].some(id=>selected.has(id))};
      throw error;
    }
    if(probe)return null;
    const out=new Float64Array(wasm.memory.buffer,ptr,3*n),verts=base.verts.slice();
    let changed=false;
    for(let i=0;i<n;i++){
      const p=verts[i],at=3*i;
      if(p[0]!==out[at]||p[1]!==out[at+1]||p[2]!==out[at+2]){
        changed=true;verts[i]=[out[at],out[at+1],out[at+2]];
      }
    }
    if(!changed)return base;
    cache.set(verts,allowCrossing&&!pairing.freeform?{...pairing,freeform:true}:pairing);
    const next={...base,verts};delete next.frozen;
    if(allowCrossing)next.freeform=true;
    return next;
  }
  function weights(wasm,model,plane,source){
    const entry=plan(wasm,model,plane),{partners}=entry,pinned=new Set(model.pins||[]);
    entry.heat??=new WeakMap();
    const old=entry.heat.get(source);
    if(old&&old.pins===model.pins)return old.weights;
    const next=source.map((w,i)=>pinned.has(i)||pinned.has(partners[i])?0:Math.max(w,source[partners[i]]));
    entry.heat.set(source,{weights:next,pins:model.pins});return next;
  }
  function slideFrame(wasm,state,plane,cell){
    const {partners}=plan(wasm,state.base,plane);
    if(state.symmetrySlide?.ids!==state.ids||state.symmetrySlide.falloff!==state.falloff){
      const authored=new Set(state.ids.filter(i=>partners[i]!==i).map(i=>Math.sign(state.base.verts[i][plane.axis]-plane.offset)));
      const source=state.falloff?.weights||state.base.verts.map((_,i)=>state.input[4*i+3]);
      state.symmetrySlide={ids:state.ids,falloff:state.falloff,side:authored.size===1?[...authored][0]:0,weights:weights(wasm,state.base,plane,source)};
    }
    const {side,weights:effective}=state.symmetrySlide;
    const reflected=side!==0&&cell.every(i=>side*(state.base.verts[i][plane.axis]-plane.offset)<=0);
    return {weights:effective,reflected};
  }
  function resolveFaces(source,faces,target,required=true,top=Cage.topology(target)){
    const eps=tolerance(source.verts);
    const close=(a,b)=>a.every((v,k)=>Math.abs(v-b[k])<=eps);
    return faces.flatMap(f=>{
      const points=f.ids.map(i=>source.verts[i]);
      const direct=top.all.get(Cage.key(f.ids));
      if(direct?.count===1&&points.every(p=>direct.ids.some(i=>close(p,target.verts[i]))))return [direct];
      const matches=top.surface.filter(s=>points.every(p=>s.ids.some(i=>close(p,target.verts[i]))));
      if(matches.length===1)return matches;
      if(required)throw Error('The two mirrored operations would use the same opening.');
      return [];
    });
  }
  // Build both edits against private proposals, resolving exterior faces again
  // after a weld or tunnel has compacted vertex and owner IDs.
  function bridge(wasm,model,ends,plane,build=Cage.bridgeFaces,matching=model){
    if(!plane)return build(model,ends);
    const peers=mates(wasm,matching,ends,plane),keys=new Set(ends.map(f=>Cage.key(f.ids)));
    const common=peers.filter(f=>keys.has(Cage.key(f.ids))).length;
    if(common&&common!==ends.length)throw Error('These bridge ends overlap their reflections. Pick two separate patches or one pair across the plane.');
    const first=build(model,ends);
    if(common===ends.length){plan(wasm,first.model,plane);return first;}
    const second=build(first.model,resolveFaces(model,peers,first.model));
    if(first.kind!==second.kind)throw Error('The two sides would make different kinds of bridge.');
    plan(wasm,second.model,plane);
    const walls=resolveFaces(first.model,first.walls,second.model,false,second.top).concat(second.walls);
    const result={...second,walls,count:first.count+second.count};
    if(first.bridgeCells){
      const map=plan(wasm,matching,plane).partners;
      result.bridgeCells=first.bridgeCells.concat(first.bridgeCells.map(cell=>cell.map(id=>map[id])));
    }
    return result;
  }
  // A pair of advancing caps can reach their own symmetry plane before
  // either one reaches the other's starting location. Only coincident quad
  // rims qualify for a weld. All tests use the immutable extrusion distance.
  function seam(wasm,base,faces,layer,plane){
    if(!plane)return null;
    const peers=mates(wasm,base,faces,plane),slots=new Map(faces.map((f,i)=>[Cage.key(f.ids),i]));
    const byCap=new Map(layer.frame.corners.map(row=>[row.cap,row])),eps=tolerance(base.verts);
    let first=Infinity;
    const spans=[];
    for(let i=0;i<faces.length;i++){
      const j=slots.get(Cage.key(peers[i].ids));
      if(j===undefined||j<=i)continue;
      const distances=layer.caps[i].ids.map(id=>{
        const {source,dir}=byCap.get(id),p=base.verts[source][plane.axis]-plane.offset,velocity=dir[plane.axis];
        return Math.abs(p)>eps&&p*velocity<0?-p/velocity:Infinity;
      });
      const low=Math.min(...distances),high=Math.max(...distances);
      if(Number.isFinite(low)){
        const points=faces[i].ids.map(id=>base.verts[id]);
        const edge=Math.min(...points.map((p,k)=>Cage.length(Cage.add(p,points[(k+1)%4],-1))));
        const arrival=wasm.extrusion_arrival_distance(low,Math.max(Math.abs(plane.offset),...points.map(p=>Math.abs(p[plane.axis]))),edge);
        first=Math.min(first,low);spans.push({low,high,arrival,pair:[layer.caps[i],layer.caps[j]]});
      }
    }
    if(!Number.isFinite(first))return null;
    const allowance=Math.max(eps*4,Math.abs(first)*2e-6),near=spans.filter(s=>s.low<=first+allowance);
    return {distance:first,arrival:Math.min(...near.map(s=>s.arrival)),aligned:near.every(s=>s.high<=first+allowance),pairs:near.map(s=>s.pair)};
  }
  // A patch and its reflection may meet two separate receivers. The native
  // Bridge checks each pair of connected islands independently.
  function outward(wasm,session){
    if(session.outward!==undefined)return session.outward;
    const {source,faces,primaryCount,layer,symmetry}=session,primary=faces.slice(0,primaryCount);
    const hit=Cage.outwardContact(source,primary,layer);
    if(!hit)return session.outward=null;
    const top=Cage.topology(source);
    const ends=hit.ends.map(({ci,fi})=>top.all.get(Cage.key(Cage.faces[fi].map(s=>source.cells[ci][s]))));
    const caps=new Map(faces.map((f,i)=>[Cage.key(f.ids),layer.caps[i].ids]));
    const rims=expand(wasm,source,ends,symmetry,top).map(f=>caps.get(Cage.key(f.ids))||f.ids);
    let proposal;
    return session.outward={distance:hit.distance,arrival:hit.arrival,rims,result(){
      if(!proposal)proposal={...bridge(wasm,source,ends,symmetry,Cage.bridgeSpan),kind:'weld',distance:hit.distance};
      return proposal;
    }};
  }
  function loopPreview(wasm,base,edge,plane){
    const first=Cage.planLoop(base,edge,wasm);
    if(!plane)return first;
    const ids=plan(wasm,base,plane).partners,seed=first.rails[0].map(i=>ids[i]);
    if(first.rails.some(rail=>Cage.key(rail)===Cage.key(seed)))return first;
    const other=Cage.planLoop(base,{ids:seed},wasm);
    const extra=other.axes.reduce((n,axis,i)=>n+(axis?(first.axes[i]?2:1):0),0);
    if(first.cells.length+extra>64)throw Error('The mirrored loop would exceed the 64-cell limit.');
    return {...first,previewRails:first.rails.concat(other.rails),previewCells:first.cells.length+extra-base.cells.length};
  }
  function positionLoop(wasm,original,t,plane){
    const first=original.primary||original,mid=Cage.positionLoop(first,t);
    if(!plane)return {model:mid,plan:first};
    const ids=plan(wasm,first.base,plane).partners,mate=first.rails[0].map(i=>ids[i]);
    const mateKey=Cage.key(mate),slot=first.rails.findIndex(rail=>Cage.key(rail)===mateKey);
    if(slot>=0&&(t===.5||first.rails[slot][0]===mate[0])){
      plan(wasm,mid,plane);return {model:mid,plan:first};
    }
    let seed=mate,at=t;
    if(slot>=0){
      // The two sheets travel on the same original rail. Locate the second
      // parameter in the surviving segment after the first insertion.
      const [a,b]=first.rails[slot],id=first.vertex+slot;
      if(t>.5){seed=[a,id];at=(1-t)/t;}
      else{seed=[id,b];at=(1-2*t)/(1-t);}
    }
    const other=Cage.planLoop(mid,{ids:seed},wasm),model=Cage.positionLoop(other,at);
    const edges=expand(wasm,model,other.edges,plane,other.top);
    const result={...first,primary:first,top:other.top,edges,edgeKeys:new Set(edges.map(e=>Cage.key(e.ids)))};
    if(slot>=0){
      const newPoints=new Map(other.rails.map((rail,j)=>[Cage.key(rail),other.vertex+j]));
      result.railMates=first.rails.map(([a,b],j)=>{
        const id=first.vertex+j;
        return newPoints.get(Cage.key([a,id]))??newPoints.get(Cage.key([id,b]));
      });
    }
    return {model,plan:result};
  }
  const pocketRoutes=new WeakMap();
  function upcomingInward(layer,result,reach){
    const through=pocketRoutes.get(layer)?.through;
    return result.kind==='recess'&&through&&result.distance-through.distance<=reach?
      {kind:'tunnel',rims:result.walls.map(f=>f.ids)}:null;
  }
  function inward(wasm,model,primary,layer,d,plane){
    if(primary.length!==1)throw Error('Choose one face for a mirrored inward cut.');
    let route=pocketRoutes.get(layer);
    if(!route){
      const peers=mates(wasm,model,primary,plane);
      const span=Math.max(...[0,1,2].map(k=>{
        const v=model.verts.map(p=>p[k]);return Math.max(...v)-Math.min(...v);
      }));
      route={peers};
      try{
        const through=Cage.extrusionContact(model,primary,layer,-3*span);
        if(through.kind==='tunnel'){
          plan(wasm,through.model,plane);
          route.through={...through,distance:through.distance*.5};
        }
      }catch{/* Two separate branches use independent pocket routes. */}
      if(route.through&&peers[0].ci===primary[0].ci){
        // A pair of opposing pockets in a single cell needs two
        // independent backing cells. Insert their shared center sheet once.
        const map=plan(wasm,model,plane).partners;
        const seed=primary[0].ids.map(i=>[i,map[i]]).find(([i,j])=>Cage.topology(model).edges.some(e=>Cage.key(e.ids)===Cage.key([i,j])));
        if(seed){
          const cut=Cage.planLoop(model,{ids:seed},wasm),mid=Cage.positionLoop(cut,.5);
          plan(wasm,mid,plane);
          route.mid=mid;
        }
      }
      pocketRoutes.set(layer,route);
    }
    if(route.through&&d<=route.through.distance)return route.through;
    const source=route.mid||model,face=resolveFaces(model,primary,source);
    const first=Cage.extrusionContact(source,face,layer,d);
    try{
      const targets=resolveFaces(model,route.peers,first.model);
      const second=Cage.extrusionContact(first.model,targets,layer,d);
      plan(wasm,second.model,plane);
      return {...second,walls:resolveFaces(first.model,first.walls,second.model,false,second.top).concat(second.walls)};
    }catch(error){
      // The native pocket planner treats the last 7.5% next to an interior
      // sheet as one backing cell. If both floors need that same sliver,
      // the supported symmetric pose is the verified, shared breakthrough.
      if(route.through&&d<=route.through.distance*.925)return route.through;
      throw error;
    }
  }
  return {plan,mates,expand,pose,weights,slideFrame,bridge,seam,outward,inward,upcomingInward,loopPreview,positionLoop,center,direction};
})();
