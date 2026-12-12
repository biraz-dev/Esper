// Sample the Catmull–Clark outer cage. Every child retains its coarse cell ID
// so field composition can distinguish an ordinary bend from self-contact.
const Subdivision = (() => {
  const mix=(a,b,t)=>a.map((v,i)=>v+(b[i]-v)*t);
  const bilinear=(corners,u,v)=>mix(mix(corners[0],corners[1],u),mix(corners[3],corners[2],u),v);
  const edgeKey=(a,b)=>a<b?a+'/'+b:b+'/'+a;
  // Connectivity and chart indices depend only on the editable topology.
  // Reuse them while dragging, and evaluate sharpness separately from position.
  function layerFor(count,quads){
    const edges=[],edgeMap=new Map();
    const rings=Array.from({length:count},()=>({neighbors:[],faces:[],edges:[]}));
    const borders=quads.map((q,fi)=>q.ids.map((a,j)=>{
      const b=q.ids[(j+1)%4],key=edgeKey(a,b);
      let id=edgeMap.get(key);
      if(id===undefined){
        id=edges.length;edgeMap.set(key,id);edges.push({a,b,faces:[]});
        rings[a].neighbors.push(b);rings[b].neighbors.push(a);
        rings[a].edges.push(id);rings[b].edges.push(id);
      }
      edges[id].faces.push(fi);rings[a].faces.push(fi);return count+id;
    }));
    for(const e of edges)if(e.faces.length!==2)throw Error('The subdivision cage needs two faces at every surface edge.');
    const faceStart=count+edges.length;
    const children=[];
    quads.forEach((q,fi)=>q.ids.forEach((v,i)=>children.push({owner:q.owner,
      ids:[v,borders[fi][i],faceStart+fi,borders[fi][(i+3)%4]]})));
    return {count,quads,edges,edgeMap,rings,faceStart,children};
  }
  function creaseRules(layers,creases){
    let sharp=new Map(Object.entries(creases).filter(([,v])=>v>0).map(([k,v])=>[k,v===1?Infinity:v*3]));
    return layers.map((layer,depth)=>{
      if(!sharp.size)return null;
      const values=new Float64Array(layer.edges.length),corners=[],next=new Map(),edgeRules=[];
      const touching=new Map();
      for(const [key,s] of sharp){
        const j=layer.edgeMap.get(key);if(j===undefined)continue;
        const {a,b}=layer.edges[j],mid=layer.count+j;
        values[j]=s;edgeRules.push([j,Math.min(s,1)]);
        // On a four-level chart, fade the final refinement into the hard
        // endpoint. The first three levels stay identical on both chart sizes.
        let child=s-1;
        if(depth===2&&s<=1&&s>.25){
          const t=(s-.25)/.75;
          child=s*t*t*(3-2*t);
        }
        for(const v of [a,b]){
          if(!touching.has(v))touching.set(v,[]);
          touching.get(v).push(j);
          if(child>0&&depth+1<layers.length)next.set(edgeKey(v,mid),child);
        }
      }
      for(const [i,list] of touching){
        if(list.length<2)continue;
        list.sort((a,b)=>values[b]-values[a]);
        const ends=list.slice(0,2).map(j=>layer.edges[j].a===i?layer.edges[j].b:layer.edges[j].a);
        corners.push([i,...ends,Math.min(1,values[list[1]]),list.length>2?Math.min(1,values[list[2]]):0]);
      }
      sharp=next;return {edgeRules,corners};
    });
  }
  function evaluate(layer,p,rules){
    const {count,quads,edges,rings,faceStart}=layer;
    const out=new Array(faceStart+quads.length);
    for(let i=0;i<quads.length;i++){
      const ids=quads[i].ids,a=p[ids[0]],b=p[ids[1]],c=p[ids[2]],d=p[ids[3]];
      out[faceStart+i]=[(a[0]+b[0]+c[0]+d[0])*.25,(a[1]+b[1]+c[1]+d[1])*.25,(a[2]+b[2]+c[2]+d[2])*.25];
    }
    for(let i=0;i<edges.length;i++){
      const e=edges[i],a=p[e.a],b=p[e.b],c=out[faceStart+e.faces[0]],d=out[faceStart+e.faces[1]];
      out[count+i]=[(a[0]+b[0]+c[0]+d[0])*.25,(a[1]+b[1]+c[1]+d[1])*.25,(a[2]+b[2]+c[2]+d[2])*.25];
    }
    for(let i=0;i<count;i++){
      const ring=rings[i],n=ring.neighbors.length,point=p[i];
      if(!n){out[i]=point;continue;}
      let x=0,y=0,z=0;
      for(let j=0;j<n;j++){
        const end=p[ring.neighbors[j]],face=out[faceStart+ring.faces[j]];
        x+=end[0]+face[0];y+=end[1]+face[1];z+=end[2]+face[2];
      }
      const w=(n-2)/n,inv=1/(n*n);
      out[i]=[point[0]*w+x*inv,point[1]*w+y*inv,point[2]*w+z*inv];
    }
    if(rules){
      for(const [j,w] of rules.edgeRules){
        const e=edges[j],mid=mix(p[e.a],p[e.b],.5);
        out[count+j]=mix(out[count+j],mid,w);
      }
      for(const [i,a,b,edge,corner] of rules.corners){
        const crease=p[i].map((v,k)=>(6*v+p[a][k]+p[b][k])/8);
        out[i]=mix(mix(out[i],crease,edge),p[i],corner);
      }
    }
    return out;
  }
  // The face chart maps each dyadic (u,v) sample to a shared subdivision
  // vertex. Child quads rotate as they are emitted around the parent corners.
  const charts=new Map();
  function chart(levels){
    if(charts.has(levels))return charts.get(levels);
    const n=2**levels,stride=n+1,order=[];
    function walk(c,depth){
      if(!depth){order.push(...c);return;}
      const mids=c.map((p,i)=>(p+c[(i+1)%4])/2),center=(c[0]+c[2])/2;
      for(let i=0;i<4;i++)walk([c[i],mids[i],center,mids[(i+3)%4]],depth-1);
    }
    walk([0,n,n*stride+n,n*stride],levels);
    charts.set(levels,order);return order;
  }
  function onGrid(n,u,v,value){
    const x=Math.min(n-1,Math.floor(u*n)),y=Math.min(n-1,Math.floor(v*n));
    const s=u*n-x,t=v*n-y,i=y*(n+1)+x;
    return mix(mix(value(i),value(i+1),s),mix(value(i+n+1),value(i+n+2),s),t);
  }

  const plans=new Map();
  function referenceLayout(p,levels){
    const n=2**levels,layers=[];
    let count=p.vertices.length,quads=p.quads;
    for(let i=0;i<levels;i++){
      const layer=layerFor(count,quads);layers.push(layer);
      count=layer.faceStart+quads.length;quads=layer.children;
    }
    const order=chart(levels),grids=p.quads.map((_,f)=>{
      const grid=new Array((n+1)**2);
      for(let j=0;j<order.length;j++)grid[order[j]]=quads[f*n*n+(j>>2)].ids[j%4];
      return grid;
    });
    return {quads,layers,grids,count};
  }
  function planFor(p){
    const key=p.vertices.length+';'+p.quads.map(q=>q.owner+':'+q.ids.join(',')).join(';');
    if(plans.has(key))return plans.get(key);
    const levels=p.quads.length<=12?4:3,n=2**levels;
    const plan={n,base:p.quads,controls:p.vertices.length,faces:p.quads.map((_,f)=>f),details:new WeakMap()};
    if(kernel){
      configureNative(plan);
      const nf=p.quads.length*n*n,gl=(n+1)**2;
      const quads=new Uint32Array(kernel.memory.buffer,kernel.subdivision_quads(plan.handle),nf*5);
      const charts=new Uint32Array(kernel.memory.buffer,kernel.subdivision_charts(plan.handle),p.quads.length*gl);
      plan.count=kernel.subdivision_sample_count(plan.handle);
      plan.firstCount=kernel.subdivision_first_count(plan.handle);
      plan.quads=new Array(nf);
      for(let j=0;j<nf;j++){
        const i=j*5;
        plan.quads[j]={owner:quads[i+4],ids:[quads[i],quads[i+1],quads[i+2],quads[i+3]]};
      }
      plan.grids=p.quads.map((_,i)=>Array.from(charts.subarray(i*gl,(i+1)*gl)));
    }else Object.assign(plan,referenceLayout(p,levels));
    // Transfers need the previous and new topology together.
    if(plans.size>=2)plans.delete(plans.keys().next().value);
    plans.set(key,plan);return plan;
  }
  function configureNative(plan){
    const ptr=kernel.subdivision_input(5*plan.base.length);
    const data=new Float64Array(kernel.memory.buffer,ptr,5*plan.base.length);
    plan.base.forEach((q,i)=>{data[5*i]=q.owner;data.set(q.ids,5*i+1);});
    plan.handle=kernel.subdivision_plan(plan.controls);
    if(!plan.handle)throw Error('The cage boundary cannot be subdivided.');
  }
  function nativePositions(plan,positions,creases,fromFirst=false){
    // A topology transfer can temporarily use multiple plans. Reinstall a
    // plan if the native cache has since evicted its handle.
    for(let i=0;i<2;i++){
      if(!plan.handle)configureNative(plan);
      const rows=positions.length+creases.length,ptr=kernel.subdivision_input(3*rows);
      const data=new Float64Array(kernel.memory.buffer,ptr,3*rows);
      let index=0;
      for(const p of positions){
        if(p){data[index++]=p[0];data[index++]=p[1];data[index++]=p[2];}
        else{data.fill(0,index,index+3);index+=3;}
      }
      for(const e of creases){data[index++]=e[0];data[index++]=e[1];data[index++]=e[2];}
      const result=(fromFirst?kernel.subdivision_evaluate_first:kernel.subdivision_evaluate)(plan.handle,positions.length);
      if(!result){plan.handle=0;continue;}
      const count=plan.count;
      const points=new Float64Array(kernel.memory.buffer,result,3*count),out=new Array(count);
      for(let j=0;j<count;j++)out[j]=[points[3*j],points[3*j+1],points[3*j+2]];
      return out;
    }
    throw Error('The cage evaluation failed.');
  }
  function evaluatePositions(p,plan,vertices){
    const {layers}=plan;
    const creaseKey=JSON.stringify(p.creases);
    if(plan.creaseKey!==creaseKey||plan.engine!==kernel){
      if(kernel)plan.sharp=Object.entries(p.creases).filter(([,w])=>w>0).map(([k,w])=>[...k.split('/').map(Number),w]);
      else plan.rules=creaseRules(layers,p.creases);
      plan.creaseKey=creaseKey;plan.engine=kernel;
    }
    if(kernel)return nativePositions(plan,vertices,plan.sharp);
    const origin=Cage.surfaceOrigin(vertices),distant=origin.some(Boolean);
    if(distant)vertices=vertices.map(v=>Cage.add(v,origin,-1));
    for(let i=0;i<layers.length;i++)vertices=evaluate(layers[i],vertices,plan.rules[i]);
    return distant?vertices.map(v=>Cage.add(v,origin)):vertices;
  }
  const centroid=(points,ids)=>Cage.mean(ids.map(i=>points[i]));
  function relativeCenter(points,panel){
    return Cage.add(centroid(points,panel.cap),centroid(points,panel.border),-1);
  }
  function panelDistance(frame,point){
    const delta=Cage.add(point,frame.center,-1);
    return Math.hypot(...frame.axes.map(a=>Cage.dot(a,delta)));
  }
  // Measure distances in the cap's tangent frame so wide and narrow panels
  // move shoulders with the same proportions as the selected face.
  function panelFrame(points,grid,n){
    const at=(u,v)=>points[grid[v*(n+1)+u]],mid=n/2;
    const u=Cage.add(at(n,mid),at(0,mid),-1).map(x=>x*.5);
    const v=Cage.add(at(mid,n),at(mid,0),-1).map(x=>x*.5);
    const cross=Cage.cross(u,v),area=Cage.length(cross);
    if(area<1e-12)return null;
    const normal=Cage.unit(cross);
    const axes=[Cage.cross(v,normal).map(x=>x/area),Cage.cross(normal,u).map(x=>x/area),
      normal.map(x=>x/Math.min(Cage.length(u),Cage.length(v)))];
    const frame={center:at(mid,mid),axes};
    frame.radius=Math.max(...grid.map(i=>panelDistance(frame,points[i])));
    return frame;
  }
  function restGuide(p,plan,cache){
    if(!cache.restGuide){
      const base=evaluatePositions({creases:p.detail.restCreases},plan,p.detail.restVertices);
      cache.restGuide=base.map((v,i)=>cache.offsets.has(i)?Cage.add(v,cache.offsets.get(i)):v);
    }
    return cache.restGuide;
  }
  function inheritPanels(panels,after,points,grids,n){
    const faces=new Map(after.quads.map((q,i)=>[Cage.key(q.ids),i]));
    return panels.flatMap(panel=>{
      const connected=panel.faces||[panel.cap],charts=connected.map(ids=>faces.get(Cage.key(ids)));
      if(charts.some(f=>f===undefined))return [];
      const frame=panel.faces?null:panelFrame(points,grids[charts[0]],n);
      return [{...panel,rest:relativeCenter(after.vertices,panel),frame}];
    });
  }
  const smoother=t=>t*t*t*(t*(t*6-15)+10);
  function regionBoundary(p,plan,panels,guide){
    const faces=new Set(panels.flatMap(panel=>(panel.faces||[panel.cap]).map(Cage.key)));
    const pinned=new Set(),rim=new Map(),segments=[],collar=new Map(),interiorCreases=[];
    const n=plan.n,ends=[0,n,n*(n+2),n*(n+1),0];
    const edge=(grid,i)=>{
      const start=ends[i],step=(ends[i+1]-start)/n;
      return Array.from({length:n+1},(_,j)=>grid[start+j*step]);
    };
    p.quads.forEach((q,f)=>{
      if(!faces.has(Cage.key(q.ids)))return;
      const grid=plan.grids[f];
      for(const id of grid)pinned.add(id);
      q.ids.forEach((a,j)=>{
        const key=edgeKey(a,q.ids[(j+1)%4]);
        if(rim.has(key)){
          const sharp=p.creases[key],line=rim.get(key);
          if(sharp)for(let i=0;i<n;i++)interiorCreases.push([line[i],line[i+1],sharp]);
          rim.delete(key);
        }else rim.set(key,edge(grid,j));
      });
    });
    let width=0;
    p.quads.forEach((q,f)=>{
      if(faces.has(Cage.key(q.ids)))return;
      q.ids.forEach((a,j)=>{
        const key=edgeKey(a,q.ids[(j+1)%4]),inner=rim.get(key);
        if(!inner)return;
        const other=(j+2)%4,outer=edge(plan.grids[f],other);
        const sharp=Math.max(p.creases[key]||0,p.creases[edgeKey(q.ids[other],q.ids[(other+1)%4])]||0);
        for(let k=0;k<n;k++){
          const a=guide[outer[k]],b=guide[outer[k+1]];
          width+=Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
          segments.push([inner[k],inner[k+1],sharp]);
        }
        // The crease endpoint follows the ordinary subdivision response at
        // the root and the exact panel response at the cap.
        plan.grids[f].forEach((id,i)=>{
          const u=(i%(n+1))/n,v=Math.floor(i/(n+1))/n;
          collar.set(id,([1-v,u,v,1-u])[j]);
        });
      });
    });
    return {pinned,segments,width:width/(rim.size||1),collar,interiorCreases};
  }

  function sampleEdges(plan,guide){
    const adjacency=Array.from({length:guide.length},()=>[]);
    for(const {ids} of plan.quads)for(let i=0;i<4;i++)for(let j=i+1;j<4;j++){
      const a=ids[i],b=ids[j],p=guide[a],q=guide[b];
      const length=Math.hypot(p[0]-q[0],p[1]-q[1],p[2]-q[2]);
      adjacency[a].push([b,length]);adjacency[b].push([a,length]);
    }
    return adjacency;
  }
  // Distances along a coarse chart's rectangular coordinates collapse when
  // the inset width is small. Measure the physical distance to the continuous
  // perimeter on the inherited skin. Accumulated edge length prevents the
  // brush jumping between nearby sheets of a folded or disconnected surface.
  function regionDistances(plan,guide,boundary,width){
    const {pinned,segments}=boundary,count=guide.length;
    if(kernel?.subdivision_region_distances){
      const ptr=kernel.subdivision_input(4*count+3*segments.length);
      const input=new Float64Array(kernel.memory.buffer,ptr,4*count+3*segments.length);
      guide.forEach((p,i)=>{input.set(p,4*i);input[4*i+3]=Number(pinned.has(i));});
      segments.forEach((s,i)=>input.set(s,4*count+3*i));
      const out=kernel.subdivision_region_distances(plan.handle,width);
      if(!out)throw Error('The inset shoulder could not be evaluated.');
      return new Float64Array(kernel.memory.buffer,out,2*count).slice();
    }
    const adjacency=sampleEdges(plan,guide);
    const surface=new Float64Array(count).fill(Infinity),queue=[...pinned],queued=new Uint8Array(count);
    for(const id of queue){surface[id]=0;queued[id]=1;}
    for(let i=0;i<queue.length;i++){
      const a=queue[i];queued[a]=0;
      for(const [b,length] of adjacency[a]){
        const d=surface[a]+length;
        if(d>=surface[b]-1e-12*width||d>=2*width)continue;
        surface[b]=d;
        if(!queued[b]){queue.push(b);queued[b]=1;}
      }
    }
    const result=new Float64Array(2*count),creased=segments.filter(s=>s[2]>0);
    for(let id=0;id<count;id++){
      if(pinned.has(id)&&!creased.length){result[2*id]=1;continue;}
      if(!Number.isFinite(surface[id]))continue;
      const distance=(i,j)=>{
        const a=guide[i],b=guide[j],p=guide[id];
        const dx=b[0]-a[0],dy=b[1]-a[1],dz=b[2]-a[2];
        const x=p[0]-a[0],y=p[1]-a[1],z=p[2]-a[2];
        const t=Math.max(0,Math.min(1,(x*dx+y*dy+z*dz)/(dx*dx+dy*dy+dz*dz||1)));
        return Math.hypot(x-t*dx,y-t*dy,z-t*dz);
      };
      let closest=Infinity,sharp=0;
      for(const [a,b] of segments)closest=Math.min(closest,distance(a,b));
      for(const [a,b,weight] of creased){
        const across=Math.max(0,distance(a,b)-closest);
        sharp=Math.max(sharp,weight*smoother(Math.max(0,1-across/width)));
      }
      // A diagonal walk across skew quads can exceed a straight path on
      // the same smooth sheet. Apply only the excess beyond this allowance.
      const extra=Math.max(0,surface[id]-Math.SQRT2*closest);
      const d=closest+extra*extra/(extra+.1*width);
      result[2*id]=pinned.has(id)?1:smoother(Math.max(0,1-d/width));
      result[2*id+1]=sharp;
    }
    return result;
  }
  const regionShapes=new WeakMap();
  // Remove the motion of the surrounding cage before transporting individual
  // cap edits. The small least-squares fit reproduces translations, rotations
  // and scales of the whole cage, including when the root loop is planar.
  function relativeMotions(p,panel,motion){
    const border=panel.border.map(i=>motion[i]),cap=panel.cap.map(i=>motion[i]);
    const mean=Cage.mean(border),values=cap.map(v=>Cage.add(v,mean,-1));
    if(border.every(v=>v.every((k,i)=>Math.abs(k-mean[i])<1e-13)))return values;
    const cache=motionFits.get(p.detail)||new Map();
    motionFits.set(p.detail,cache);
    let basis=cache.get(panel);
    if(!basis){
      const rest=id=>Cage.add(p.detail.restVertices[id],p.detail.controlOffsets[id],-1);
      const roots=panel.border.map(rest),center=Cage.mean(roots),inner=panel.cap.map(rest);
      const spread=Math.max(...roots.map(v=>Cage.length(Cage.add(v,center,-1))),1e-12);
      basis=[];
      for(let axis=0;axis<3;axis++){
        const r=roots.map(v=>v[axis]-center[axis]),c=inner.map(v=>v[axis]-center[axis]);
        for(const b of basis){
          const k=r.reduce((sum,x,i)=>sum+x*b.roots[i],0);
          r.forEach((_,i)=>r[i]-=k*b.roots[i]);
          c.forEach((_,i)=>c[i]-=k*b.cap[i]);
        }
        const length=Math.hypot(...r);
        if(length>1e-9*spread)basis.push({roots:r.map(x=>x/length),cap:c.map(x=>x/length)});
      }
      cache.set(panel,basis);
    }
    for(const b of basis){
      const gradient=[0,0,0];
      border.forEach((v,i)=>{for(let a=0;a<3;a++)gradient[a]+=b.roots[i]*(v[a]-mean[a]);});
      values.forEach((v,i)=>{for(let a=0;a<3;a++)v[a]-=b.cap[i]*gradient[a];});
    }
    return values;
  }
  const motionFits=new WeakMap();
  function controlBlends(panel,shape){
    const {guide,width,targets}=shape,centers=panel.cap.map(id=>guide[id]);
    const scale=1/(2*(width*.46)**2),squared=new Float64Array(centers.length);
    const offsets=new Uint32Array(guide.length+1),indices=[],weights=[];
    for(let id=0;id<guide.length;id++){
      offsets[id]=indices.length;
      if(!targets[id])continue;
      const p=guide[id];
      let nearest=Infinity,sum=0;
      centers.forEach((c,j)=>{
        squared[j]=(p[0]-c[0])**2+(p[1]-c[1])**2+(p[2]-c[2])**2;
        nearest=Math.min(nearest,squared[j]);
      });
      for(let j=0;j<centers.length;j++){
        const exponent=(squared[j]-nearest)*scale;
        if(exponent>16)continue;
        const w=Math.exp(-exponent);
        indices.push(j);weights.push(w);sum+=w;
      }
      for(let j=offsets[id];j<weights.length;j++)weights[j]/=sum;
    }
    offsets[guide.length]=indices.length;
    return {offsets,indices:Uint16Array.from(indices),weights:Float64Array.from(weights)};
  }
  function applyRegionMotion(p,plan,panel,motion,vertices){
    const values=relativeMotions(p,panel,motion);
    if(values.every(v=>Cage.dot(v,v)<1e-24))return;
    const correction=panelWeights(p,plan,panel),constant=values[0];
    if(values.every(v=>v.every((x,a)=>Math.abs(x-constant[a])<1e-13))){
      for(const [id,w] of correction)for(let a=0;a<3;a++)vertices[id][a]+=w*constant[a];
      return;
    }
    const shape=regionShapes.get(correction);
    if(!shape)return;
    // Replace only the cap handles' ordinary subdivision component. The
    // remaining cage and any inherited detail keep their original response.
    const unit=p.vertices.map(()=>[0,0,0]);
    panel.cap.forEach((id,i)=>unit[id]=values[i]);
    const ordinary=evaluatePositions(p,plan,unit);
    const {offsets,indices,weights}=shape.blends||(shape.blends=controlBlends(panel,shape));
    for(let id=0;id<vertices.length;id++){
      const target=shape.targets[id],hard=shape.hard[id],gain=shape.influence[id];
      const keep=gain>1e-12?hard*target/gain:0;
      const v=vertices[id],previous=ordinary[id];
      for(let a=0;a<3;a++)v[a]+=(keep-1)*previous[a];
      const soft=target*(gain>1e-12?1-hard:1);
      for(let j=offsets[id];j<offsets[id+1];j++){
        const d=values[indices[j]],w=soft*weights[j];
        v[0]+=w*d[0];v[1]+=w*d[1];v[2]+=w*d[2];
      }
    }
  }
  function surfaceComponents(p,plan){
    if(plan.components)return plan.components;
    const parent=p.vertices.map((_,i)=>i);
    function root(i){
      while(parent[i]!==i){parent[i]=parent[parent[i]];i=parent[i];}
      return i;
    }
    for(const q of p.quads){
      const a=root(q.ids[0]);
      for(const v of q.ids)parent[root(v)]=a;
    }
    const labels=new Uint32Array(plan.count);
    p.quads.forEach((q,f)=>{
      const label=root(q.ids[0]);
      for(const id of plan.grids[f])labels[id]=label;
    });
    return plan.components=labels;
  }
  // A nearest-rim falloff has a corner wherever two sides of an indentation
  // meet. On a reentrant selection, mark stationary and moving interiors on
  // their own faces. The transition can then use the space on both sides,
  // even when a narrow top strip abuts a much wider side face.
  function reentrantCores(p,plan,panel){
    const selected=new Set(panel.faces.map(Cage.key)),owners=new Map(),incidence=new Map();
    const role=p.quads.map(q=>Number(selected.has(Cage.key(q.ids))));
    const edges=p.quads.map((q,f)=>q.ids.map((a,j)=>{
      const key=edgeKey(a,q.ids[(j+1)%4]);
      if(!owners.has(key))owners.set(key,[]);
      owners.get(key).push(f);
      if(role[f])incidence.set(a,(incidence.get(a)||0)+1);
      return key;
    }));
    const rim=new Map();
    p.quads.forEach((q,f)=>{
      if(role[f])return;
      q.ids.forEach((a,j)=>{
        if(!owners.get(edges[f][j]).some(g=>role[g]===1))return;
        role[f]=-1;
        const b=q.ids[(j+1)%4];
        if(!rim.has(a))rim.set(a,[]);
        if(!rim.has(b))rim.set(b,[]);
        rim.get(a).push(b);rim.get(b).push(a);
      });
    });
    if(!rim.size)return null;
    if(![...rim.keys()].some(v=>incidence.get(v)>=3)){
      const queue=[rim.keys().next().value],seen=new Set(queue);
      for(let j=0;j<queue.length;j++)for(const v of rim.get(queue[j])){
        if(!seen.has(v)){seen.add(v);queue.push(v);}
      }
      if(seen.size===rim.size){
        const others=p.detail.panels.filter(other=>other!==panel);
        if(!others.length)return null;
        // Separate cap islands can oppose each other across one stationary
        // face. Its available width sets the transition on both islands.
        const ownBorder=new Set(panel.border),otherBorder=new Set(others.flatMap(other=>other.border));
        const sharedFace=p.quads.some(q=>q.ids.some(v=>ownBorder.has(v))&&q.ids.some(v=>otherBorder.has(v)));
        if(!sharedFace)return null;
      }
    }
    const collarVertices=new Set(p.quads.flatMap((q,f)=>role[f]===-1?q.ids:[]));
    const cores=new Int8Array(plan.count).fill(-1),n=plan.n;
    p.quads.forEach((q,f)=>{
      if(role[f]===-1)return;
      const side=edges[f].map(k=>owners.get(k).some(g=>role[g]===-1));
      const margin=role[f]===1?3/8:5/8;
      // Opposing rims share the available width. Keep the center of even a
      // one-face opening as a stationary witness in the source mask.
      const widths=side.map((s,k)=>s?(side[(k+2)%4]?1/4:margin):0);
      const radii=q.ids.map((v,k)=>collarVertices.has(v)?
        (side[(k+2)%4]||side[(k+1)%4]?1/4:margin):0);
      plan.grids[f].forEach((id,j)=>{
        const u=j%(n+1)/n,v=Math.floor(j/(n+1))/n;
        const d=[v,1-u,1-v,u];
        if(d.some((x,k)=>x<widths[k]))return;
        if(d.some((x,k)=>Math.hypot(x,d[(k+3)%4])<radii[k]))return;
        cores[id]=role[f];
      });
    });
    return cores;
  }
  function referenceCoreMask(plan,guide,cores,width){
    const adjacency=sampleEdges(plan,guide);
    function distanceTo(value){
      const d=new Float64Array(cores.length).fill(Infinity),queued=new Uint8Array(cores.length),queue=[];
      cores.forEach((v,i)=>{if(v===value){queue.push(i);d[i]=0;queued[i]=1;}});
      for(let j=0;j<queue.length;j++){
        const a=queue[j];queued[a]=0;
        for(const [b,length] of adjacency[a]){
          const next=d[a]+length;
          if(cores[b]>=0||next>=d[b]-1e-12*width)continue;
          d[b]=next;
          if(!queued[b]){queued[b]=1;queue.push(b);}
        }
      }
      return d;
    }
    const active=distanceTo(1),fixed=distanceTo(0);
    return Float64Array.from(cores,(v,i)=>{
      if(v>=0)return v;
      if(!Number.isFinite(active[i]))return 0;
      if(!Number.isFinite(fixed[i]))return 1;
      const t=fixed[i]/(active[i]+fixed[i]||1);
      return t*t*(3-2*t);
    });
  }
  function referenceCrown(plan,guide,boundary,own,mask,components,reentrant){
    if(reentrant)mask=referenceCoreMask(plan,guide,mask,boundary.width);
    const count=guide.length,areas=new Float64Array(count),normals=guide.map(()=>[0,0,0]);
    for(const q of plan.quads){
      const [a,b,c,d]=q.ids.map(i=>guide[i]);
      const cross=Cage.cross(Cage.add(c,a,-1),Cage.add(d,b,-1)),area=Cage.length(cross)/8;
      for(const id of q.ids){
        areas[id]+=area;
        for(let k=0;k<3;k++)normals[id][k]+=cross[k];
      }
    }
    let center=[0,0,0];
    for(let i=0;i<count;i++){
      normals[i]=Cage.unit(normals[i]);
      if(boundary.pinned.has(i))center=Cage.add(center,normals[i],areas[i]);
    }
    center=Cage.unit(center);
    const out=new Float64Array(count+1);
    out[0]=1;
    for(const id of boundary.pinned)out[0]=Math.min(out[0],Cage.dot(center,normals[id]));
    if(!reentrant&&out[0]<=Math.cos(Math.PI/6))return out;
    const sigma=.29*boundary.width,radius2=(3.75*sigma)**2,inverse=.5/(sigma*sigma);
    for(let i=0;i<count;i++){
      if(!reentrant&&!own[2*i])continue;
      let sum=0,total=0;
      const p=guide[i],n=normals[i];
      for(let j=0;j<count;j++){
        if(components[j]!==components[i])continue;
        const q=guide[j],x=q[0]-p[0],y=q[1]-p[1],z=q[2]-p[2],d=x*x+y*y+z*z;
        if(d>=radius2)continue;
        const other=normals[j],cosine=n[0]*other[0]+n[1]*other[1]+n[2]*other[2];
        if(cosine<=0)continue;
        const w=Math.exp(-d*inverse)*cosine*areas[j];
        sum+=w*mask[j];total+=w;
      }
      out[i+1]=sum/(total||1)*(reentrant?1:Math.min(1,10*own[2*i]));
    }
    return out;
  }
  // On a gently curved region, move the crown with its handle and let the
  // uncreased rim participate in the roll. A strongly bent or sharply
  // creased cap keeps more of its inherited profile during translation.
  function rollingCrown(p,plan,panel,guide,boundary,own){
    if(panel.faces.length<2)return null;
    let rimCrease=0;
    for(const ids of panel.faces)ids.forEach((v,i)=>{
      rimCrease=Math.max(rimCrease,p.creases[edgeKey(v,ids[(i+1)%4])]||0);
    });
    for(const [, ,w] of boundary.segments)rimCrease=Math.max(rimCrease,w);
    const cores=reentrantCores(p,plan,panel);
    if(!cores&&rimCrease===1)return null;
    const mask=cores||new Float64Array(guide.length);
    if(!cores){
      for(const id of boundary.pinned)mask[id]=1;
      for(const [id,w] of boundary.collar)mask[id]=Math.max(mask[id],smoother(w));
    }
    const components=surfaceComponents(p,plan);
    let field;
    if(kernel?.subdivision_region_crown){
      const ptr=kernel.subdivision_input(7*guide.length),data=new Float64Array(kernel.memory.buffer,ptr,7*guide.length);
      guide.forEach((v,i)=>{
        const k=7*i;data.set(v,k);data[k+3]=mask[i];data[k+4]=own[2*i];
        data[k+5]=Number(boundary.pinned.has(i));data[k+6]=components[i];
      });
      const out=kernel.subdivision_region_crown(plan.handle,boundary.width,Number(!!cores));
      if(!out)throw Error('The inset crown could not be evaluated.');
      field=new Float64Array(kernel.memory.buffer,out,guide.length+1).slice();
    }else field=referenceCrown(plan,guide,boundary,own,mask,components,!!cores);
    const wide=Math.cos(Math.PI/6),shallow=Math.cos(Math.PI/12);
    const curvature=cores?1:smoother(Math.max(0,Math.min(1,(field[0]-wide)/(shallow-wide))));
    const factor=cores?1:curvature*(1-smoother(rimCrease));
    if(!factor)return null;
    const faces=new Set(panel.faces.map(Cage.key));
    let threshold=Infinity;
    p.quads.forEach((q,f)=>{
      if(faces.has(Cage.key(q.ids))){
        const g=plan.grids[f];
        threshold=Math.min(threshold,field[1+g[(g.length-1)/2]]);
      }
    });
    if(!(threshold>1e-8))return null;
    for(let i=0;i<guide.length;i++){
      const t=Math.min(1,field[i+1]/threshold),u=Math.max(0,4*t-3);
      const target=t+.25*u*u*(1-u);
      // A crease on the hole boundary must leave the opposite outer roll
      // available. Region distances already carry the local authored strength.
      const roll=cores?1-smoother(own[2*i+1]):factor;
      field[i+1]=own[2*i]+roll*(target-own[2*i]);
    }
    return field;
  }
  function regionWeights(p,plan,panel,guide,smooth){
    const boundary=regionBoundary(p,plan,[panel],guide);
    if(!(boundary.width>0))return new Map();
    const own=regionDistances(plan,guide,boundary,boundary.width);
    const crown=rollingCrown(p,plan,panel,guide,boundary,own);
    const others=p.detail.panels.filter(other=>other!==panel);
    const foreign=others.length?regionBoundary(p,plan,others,guide):null;
    const fixed=foreign?.segments.length?regionDistances(plan,guide,foreign,boundary.width):null;
    const weights=new Map(),targets=new Float64Array(guide.length),sharpness=new Float64Array(guide.length);
    for(let id=0;id<guide.length;id++){
      const influence=smooth[id][0],sharp=own[2*id+1],w=crown?crown[id+1]:own[2*id];
      let target=w;
      if(boundary.pinned.has(id))target=w;
      else if(foreign?.pinned.has(id))target=0;
      else{
        if(sharp){
          const narrow=influence+(1-influence)*(boundary.collar.get(id)||0);
          target+=sharp*(narrow-target);
        }
        if(fixed){
          const other=fixed[2*id];
          if(other>0)target*= (1-other)/Math.max(1e-15,1-w*other);
        }
      }
      targets[id]=target;sharpness[id]=sharp;
      // Differential edits along an authored internal crease retain the local
      // crease stencil, including both sides of a shared selected edge.
      if(target)for(const [a,b,w] of boundary.interiorCreases){
        const v=Cage.add(guide[b],guide[a],-1),q=Cage.add(guide[id],guide[a],-1);
        const u=Math.min(1,Math.max(0,Cage.dot(v,q)/(Cage.dot(v,v)||1)));
        const d=Cage.length(Cage.add(q,v,-u))/boundary.width;
        if(d<1)sharpness[id]=Math.max(sharpness[id],w*smoother(1-d));
      }
      if(Math.abs(target-influence)>1e-12)weights.set(id,target-influence);
    }
    regionShapes.set(weights,{guide,targets,hard:sharpness,width:boundary.width,influence:smooth.map(p=>p[0])});
    return weights;
  }
  function panelWeights(p,plan,panel){
    const cache=detailCache(p,plan),creaseKey=JSON.stringify(p.creases);
    if(cache.panelCrease!==creaseKey){cache.panelWeights=new Map();cache.panelCrease=creaseKey;}
    if(cache.panelWeights.has(panel))return cache.panelWeights.get(panel);
    const cap=new Set(panel.cap),neighbor=new Set([...panel.cap,...panel.border]);
    const basis=p.vertices.map((_,i)=>[Number(cap.has(i)),Number(neighbor.has(i)),0]);
    const smooth=evaluatePositions(p,plan,basis),weights=new Map();
    const ease=t=>t*t*t*(t*(t*6-15)+10);
    if(panel.faces){
      const result=regionWeights(p,plan,panel,restGuide(p,plan,cache),smooth);
      cache.panelWeights.set(panel,result);
      return result;
    }else{
      restGuide(p,plan,cache);
      const face=p.quads.findIndex(q=>Cage.key(q.ids)===Cage.key(panel.cap));
      const grid=face>=0?plan.grids[face]:[];
      const frame=panel.frame||(grid.length?panelFrame(cache.restGuide,grid,plan.n):null);
      if(frame){
        const pinned=new Set(grid),width=frame.radius*(1+panel.borderWeight*.5);
        for(let i=0;i<smooth.length;i++){
          const [influence,support]=smooth[i];
          if(!support&&!influence)continue;
          const distance=panelDistance(frame,cache.restGuide[i]);
          const radial=1-Math.min(1,Math.max(0,(distance-frame.radius)/width));
          const target=pinned.has(i)?1:ease(radial)*ease(Math.min(1,2*support));
          if(Math.abs(target-influence)>1e-12)weights.set(i,target-influence);
        }
      }
    }
    cache.panelWeights.set(panel,weights);
    return weights;
  }
  // Rest corrections live in an existing chart. A new crease can pull its
  // coarse stencil sideways across a narrow inset collar. Keep the normal
  // shape change while retaining the chart's tangential spacing.
  function creaseCorrection(p,plan,offsets){
    const rest=p.detail.restVertices;
    const original=evaluatePositions({creases:p.detail.restCreases},plan,rest);
    const sharp=evaluatePositions(p,plan,rest);
    const guide=original.map((v,i)=>offsets.has(i)?Cage.add(v,offsets.get(i)):v);
    const normals=guide.map(()=>[0,0,0]);
    for(const q of plan.quads){
      const [a,b,c,d]=q.ids.map(i=>guide[i]);
      const n=Cage.cross(Cage.add(c,a,-1),Cage.add(d,b,-1));
      for(const i of q.ids)normals[i]=Cage.add(normals[i],n);
    }
    const result=[];
    for(const id of offsets.keys()){
      const delta=Cage.add(sharp[id],original[id],-1);
      if(Cage.dot(delta,delta)<1e-20)continue;
      const n=Cage.unit(normals[id]),normalChange=Cage.dot(n,delta);
      result.push([id,n.map((v,a)=>v*normalChange-delta[a])]);
    }
    return result;
  }
  const verifiedRest=new WeakSet();
  function detailCache(p,plan){
    const {n,grids}=plan;
    // A freeform rest chart can be accepted with a residual fold. Do not
    // let that acceptance bypass the strict checks on a shared history row.
    const details=p.freeform?(plan.freeDetails||=new WeakMap()):plan.details;
    let cache=details.get(p.detail);
    if(!cache){
      const sums=new Map();
      p.quads.forEach((face,f)=>{
        const offsets=p.detail[Cage.key(face.ids)];
        if(!offsets)return;
        const oldN=Math.sqrt(offsets.length/3)-1;
        grids[f].forEach((id,j)=>{
          const d=oldN===n?offsets.slice(j*3,j*3+3):
            onGrid(oldN,(j%(n+1))/n,Math.floor(j/(n+1))/n,i=>offsets.slice(i*3,i*3+3));
          const total=sums.get(id)||[0,0,0,0];
          for(let a=0;a<3;a++)total[a]+=d[a];
          total[3]++;sums.set(id,total);
        });
      });
      const offsets=new Map();
      for(const [id,sum] of sums)offsets.set(id,sum.slice(0,3).map(x=>x/sum[3]));
      cache={offsets,restKey:JSON.stringify(p.detail.restCreases)};
      if(p.detail.restVertices&&!verifiedRest.has(p.detail)){
        // Saved guides from an older editor can already contain a folded
        // chart at rest. Correct its cached residual before applying edits.
        const guide=restGuide(p,plan,cache),original=guide.slice();
        // Reopening a document loses the in-memory verifiedRest marker.
        // Preserve intentional control crossings already sampled at rest.
        const rest=p.freeform&&p.detail.controlOffsets?
          p.detail.restVertices.map((v,i)=>Cage.add(v,p.detail.controlOffsets[i],-1)):p.detail.restVertices;
        unfoldSamples(p,plan,guide,repairFaces(p,plan,rest),{freeform:p.freeform,proposal:original});
        for(let id=0;id<guide.length;id++)if(guide[id]!==original[id]){
          const delta=Cage.add(guide[id],original[id],-1);
          offsets.set(id,Cage.add(offsets.get(id)||[0,0,0],delta));
        }
      }
      details.set(p.detail,cache);
    }
    return cache;
  }
  // Scalar counterpart of the native injective-projection certificate. If
  // forward slopes dominate cross-slopes in a coarse tangent frame, disjoint
  // parameter points cannot coincide. Check every oriented grid edge once.
  function injectiveGrid(vertices,grid,n){
    const stride=n+1,[a,b,c,d]=[0,n,grid.length-1,n*stride].map(j=>vertices[grid[j]]);
    const u=Cage.add(Cage.add(b,a,-1),Cage.add(c,d,-1)),v=Cage.add(Cage.add(d,a,-1),Cage.add(c,b,-1));
    const normal=Cage.cross(u,v),s=Cage.cross(v,normal),t=Cage.cross(normal,u);
    let du=Infinity,dv=Infinity,crossU=0,crossV=0;
    for(let y=0;y<=n;y++)for(let x=0;x<=n;x++){
      const j=y*stride+x,p=vertices[grid[j]];
      if(x){
        const q=vertices[grid[j-1]],dx=p[0]-q[0],dy=p[1]-q[1],dz=p[2]-q[2];
        du=Math.min(du,dx*s[0]+dy*s[1]+dz*s[2]);
        if(du<=0)return false;
        crossU=Math.max(crossU,Math.abs(dx*t[0]+dy*t[1]+dz*t[2]));
      }
      if(y){
        const q=vertices[grid[j-stride]],dx=p[0]-q[0],dy=p[1]-q[1],dz=p[2]-q[2];
        dv=Math.min(dv,dx*t[0]+dy*t[1]+dz*t[2]);
        if(dv<=0)return false;
        crossV=Math.max(crossV,Math.abs(dx*s[0]+dy*s[1]+dz*s[2]));
      }
    }
    return du*dv>(1+1e-12)*crossU*crossV;
  }
  // Detect a fold within one chart independently of contact between different
  // sheets. Neighboring triangles sharing a sampled vertex meet at the seam.
  function foldedFaces(plan,vertices,faces){
    if(!faces.length)return [];
    if(kernel?.subdivision_folded){
      for(let attempt=0;attempt<2;attempt++){
        if(!plan.handle)configureNative(plan);
        const end=3*vertices.length,size=end+faces.length,ptr=kernel.subdivision_input(size);
        const data=new Float64Array(kernel.memory.buffer,ptr,size);
        for(let i=0;i<vertices.length;i++){
          const v=vertices[i];
          if(v){data[3*i]=v[0];data[3*i+1]=v[1];data[3*i+2]=v[2];}
        }
        data.set(faces,end);
        const count=kernel.subdivision_folded(plan.handle,vertices.length);
        if(count>=0)return Array.from(new Float64Array(kernel.memory.buffer,ptr+8*end,count));
        plan.handle=0;
      }
      throw Error('The subdivision charts could not be checked.');
    }
    const origin=Cage.surfaceOrigin(vertices.filter(Boolean));
    if(origin.some(Boolean))vertices=vertices.map(v=>v&&Cage.add(v,origin,-1));
    const state={quads:plan.quads,vertices,chartOnly:true},size=plan.n**2;
    function folded(node){
      if(node.count===1)return false;
      const kids=children(state,node);
      for(let i=1;i<4;i++)for(let j=0;j<i;j++)if(patchCrosses(state,kids[i],kids[j]))return true;
      return kids.some(folded);
    }
    return faces.filter(f=>!injectiveGrid(vertices,plan.grids[f],plan.n)&&folded(patchNode(state,f*size,size)));
  }
  function limitChartMotion(p,plan,vertices,controls,cache,mixed){
    const reference=p.detail.restVertices;
    if(cache.restKey===JSON.stringify(p.creases)&&controls.every((v,i)=>
      v.every((x,k)=>Math.abs(x-reference[i][k])<1e-12)))return;
    const rest=restGuide(p,plan,cache),{n,grids}=plan;
    // A chart translated as a whole retains its exact shape.
    const changed=plan.faces.filter(f=>{
      const grid=grids[f],origin=grid[0],shift=Cage.add(vertices[origin],rest[origin],-1);
      return grid.some(id=>{
        const v=vertices[id],r=rest[id];
        return Math.abs(v[0]-r[0]-shift[0])>1e-12||Math.abs(v[1]-r[1]-shift[1])>1e-12||Math.abs(v[2]-r[2]-shift[2])>1e-12;
      });
    });
    let folded=foldedFaces(plan,vertices,changed);
    if(!folded.length)return;
    if(softenCrossing(plan,vertices,folded,mixed))return;
    const proposal=vertices.slice(),corners=new Set();
    // The Catmull–Clark displacement stencil spans coarse neighbors. Across a
    // very narrow inherited collar it can reverse the spacing of fine samples.
    // Transport the rest profile by the evaluated corner motions there. Fade
    // through the one-ring so every incident chart agrees on its shared edge.
    let strength=1;
    for(;;){
      const previous=corners.size;
      for(const f of folded)for(const id of p.quads[f].ids)corners.add(id);
      const nearby=plan.faces.filter(f=>p.quads[f].ids.some(id=>corners.has(id)));
      const edited=new Set();
      for(const f of nearby){
        const ids=p.quads[f].ids,delta=ids.map(id=>Cage.add(proposal[id],rest[id],-1));
        const mask=ids.map(id=>Number(corners.has(id)));
        grids[f].forEach((id,j)=>{
          const u=(j%(n+1))/n,v=Math.floor(j/(n+1))/n;
          const w=(1-v)*((1-u)*mask[0]+u*mask[1])+v*((1-u)*mask[3]+u*mask[2]);
          if(!w)return;
          const target=Cage.add(rest[id],bilinear(delta,u,v),strength);
          vertices[id]=mix(proposal[id],target,w*w*(3-2*w));
          edited.add(id);
        });
      }
      folded=foldedFaces(plan,vertices,nearby);
      if(!folded.length){
        // Approach the constraint continuously as the handle crosses it.
        // Leave the same margin on the unfolded side as the distance
        // required to reach the first unfolded position.
        const corrected=vertices.slice();
        const blend=t=>{for(const id of edited)vertices[id]=mix(proposal[id],corrected[id],t);};
        let lo=0,hi=1;
        for(let i=0;i<6;i++){
          const mid=(lo+hi)/2;blend(mid);
          if(foldedFaces(plan,vertices,nearby).length)lo=mid;else hi=mid;
        }
        blend(Math.min(1,2*hi));
        if(foldedFaces(plan,vertices,nearby).length)blend(hi);
        return;
      }
      // If corner transport is too large, reduce its local motion. A tight
      // transition back to a moving neighbor can still need finer correction.
      if(strength===0&&previous===corners.size){
        unfoldSamples(p,plan,vertices,nearby,{freeform:p.freeform,proposal});return;
      }
      strength=strength>.0625?strength*.5:0;
    }
  }
  let lastPack,lastPatches;
  function patches(p){
    if(p===lastPack)return lastPatches;
    const plan=planFor(p),{n,quads,grids}=plan;
    const offsets=p.detail?.controlOffsets;
    const controls=offsets?p.vertices.map((v,i)=>offsets[i]?Cage.add(v,offsets[i]):v):p.vertices;
    const cache=p.detail&&detailCache(p,plan),vertices=evaluatePositions(p,plan,controls);
    if(cache){
      for(const [id,d] of cache.offsets)for(let a=0;a<3;a++)vertices[id][a]+=d[a];
      if(p.detail.restVertices&&cache.restKey!==plan.creaseKey){
        if(cache.creaseKey!==plan.creaseKey){
          cache.creaseOffsets=creaseCorrection(p,plan,cache.offsets);
          cache.creaseKey=plan.creaseKey;
        }
        for(const [id,d] of cache.creaseOffsets)for(let a=0;a<3;a++)vertices[id][a]+=d[a];
      }
      let motion;
      for(const panel of p.detail.panels||[]){
        if(panel.faces){
          motion||=controls.map((v,i)=>Cage.add(v,p.detail.restVertices[i],-1));
          applyRegionMotion(p,plan,panel,motion,vertices);
          continue;
        }
        const delta=Cage.add(relativeCenter(p.vertices,panel),panel.rest,-1);
        if(Cage.dot(delta,delta)<1e-22)continue;
        for(const [id,w] of panelWeights(p,plan,panel))for(let a=0;a<3;a++)vertices[id][a]+=delta[a]*w;
      }
    }
    const orientation=p.freeform&&freeOrientation(p,plan);
    if(p.detail?.restVertices)limitChartMotion(p,plan,vertices,controls,cache,orientation?.mixed);
    else unfoldSamples(p,plan,vertices,plan.faces,{freeform:p.freeform,mixed:orientation?.mixed});
    const patch={vertices,quads,grids,n};
    if(orientation?.inverted)orientFreeSurface(patch,orientation.inverted);
    lastPack=p;lastPatches=patch;
    return lastPatches;
  }
  function coarseSamples({n,grids},original,folded,step){
    const m=n/step,coarse=new Map();
    for(const f of folded){
      const grid=grids[f],value=j=>{
        const x=(j%(m+1))*step,y=Math.floor(j/(m+1))*step;
        return original[grid[y*(n+1)+x]];
      };
      grid.forEach((id,j)=>{
        const x=j%(n+1),y=Math.floor(j/(n+1));
        if(x%step||y%step)coarse.set(id,onGrid(m,x/n,y/n,value));
      });
    }
    return coarse;
  }
  // Once the controls cross, trying to force injectivity can flatten the
  // whole face. Soften just the finest residual on the affected charts.
  function softenCrossing(plan,points,folded,mixed){
    if(!mixed||!folded.every(f=>mixed[f]))return false;
    for(const [id,p] of coarseSamples(plan,points,folded,2))points[id]=mix(points[id],p,.25);
    return true;
  }
  // An acute control fan or a cut through a tightly bent parent can put one
  // sampled triangle through another. In that chart only, damp the fine
  // residual against coarser dyadic samples. The evaluated corners stay fixed.
  function unfoldSamples(after,plan,points,changed,{freeform,proposal,mixed}={}){
    const folded=foldedFaces(plan,points,changed);
    if(!folded.length||softenCrossing(plan,points,folded,mixed))return;
    const original=points.slice(),touching=new Set();
    for(const f of folded)for(const id of after.quads[f].ids)touching.add(id);
    const nearby=plan.faces.filter(f=>after.quads[f].ids.some(id=>touching.has(id)));
    for(let step=2;step<=plan.n;step*=2){
      const coarse=coarseSamples(plan,original,folded,step);
      for(const weight of [.0625,.125,.25,.5,1]){
        for(const [id,p] of coarse)points[id]=mix(original[id],p,weight);
        if(!foldedFaces(plan,points,nearby).length)return;
      }
    }
    if(!freeform)throw Error('This edit would fold the surface.');
    // Keep the artist's actual proposal when even the coarsest smoothing
    // failed. The previous trial flattened whole charts or froze their motion.
    const source=proposal||original;
    for(let i=0;i<points.length;i++)points[i]=source[i];
  }
  // A reentrant miter can place part of a cap or ring across an old
  // surface seam. Unfold the neighbor by matching the oriented common edge.
  // An inset crosses at most one cell in each of the two chart directions.
  function inheritedChartSampler(before,old){
    let along;
    function neighbor(f,side){
      if(!along){
        along=before.quads.map(()=>[]);
        const edges=new Map();
        before.quads.forEach(({ids},i)=>ids.forEach((a,j)=>{
          const key=Cage.key([a,ids[(j+1)%4]]),other=edges.get(key);
          if(other){
            along[i][j]=other;along[other[0]][other[1]]=[i,j];
          }else edges.set(key,[i,j]);
        }));
      }
      return along[f][side];
    }
    return (f,u,v)=>{
      for(let step=0;step<3;step++){
        const side=v<0?0:u>1?1:v>1?2:u<0?3:-1;
        if(side<0)return onGrid(old.n,u,v,k=>old.vertices[old.grids[f][k]]);
        // t runs in the neighbor's winding direction; d points into it.
        const t=[1-u,1-v,u,v][side],d=[-v,u-1,v-1,-u][side];
        let edge;
        [f,edge]=neighbor(f,side);
        [u,v]=[[t,d],[1-d,t],[1-t,1-d],[d,1-t]][edge];
      }
      throw Error('The inset crosses an incompatible surface fan.');
    };
  }
  // Encode the orientation of the inherited tangent plane in the child's
  // moving triangle frame. The two coordinates are direction cosines. A
  // rigid transform rotates the whole frame and a crease still splits its
  // incident normal fans. No world-space lighting or camera data is stored.
  const triangleCorners=[[0,1,2],[0,2,3]],reversedCorners=[[1,0,2],[2,0,3]];
  const vsub=(a,b)=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]];
  const vdot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
  const vcross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
  // A whole shell can turn inside out when dragging one side through the
  // other. Reverse its rendering only when every exposed cell corner agrees.
  // Mixed signs mean a local fold, where the positive regions must survive.
  function orientationTests(p,plan){
    const labels=surfaceComponents(p,plan),groups=new Map(),owners=new Map();
    p.quads.forEach(({owner,ids},f)=>{
      const label=labels[ids[0]];
      if(!groups.has(label))groups.set(label,{faces:[],tests:[]});
      groups.get(label).faces.push(f);
      if(!owners.has(owner))owners.set(owner,[]);
      owners.get(owner).push(ids);
    });
    for(const {owner,ids} of p.quads){
      const {tests}=groups.get(labels[ids[0]]);
      ids.forEach((a,i)=>{
        for(const side of owners.get(owner)){
          const j=side.indexOf(a);
          if(j<0)continue;
          const x=[side[(j+1)%4],side[(j+3)%4]].find(id=>!ids.includes(id));
          if(x===undefined)continue;
          tests.push([a,ids[(i+1)%4],ids[(i+3)%4],x]);break;
        }
      });
    }
    return [...groups.values()];
  }
  function repairFaces(p,plan,positions=p.vertices){
    if(!p.freeform)return plan.faces;
    const crossed=new Set();
    for(const {tests} of plan.shells||=orientationTests(p,plan)){
      for(const [a,b,d,x] of tests){
        const o=positions[a],normal=vcross(vsub(positions[b],o),vsub(positions[d],o));
        if(vdot(normal,vsub(positions[x],o))>=0)crossed.add(a);
      }
    }
    return crossed.size?plan.faces.filter(f=>!p.quads[f].ids.some(id=>crossed.has(id))):plan.faces;
  }
  function freeOrientation(p,plan){
    let mixed,inverted;
    const positions=p.vertices;
    for(const {faces,tests} of plan.shells||=orientationTests(p,plan)){
      let positive=false,other=false;
      for(const [a,b,d,x] of tests){
        const o=positions[a];
        const normal=vcross(vsub(positions[b],o),vsub(positions[d],o));
        if(vdot(normal,vsub(positions[x],o))>0)positive=true;else other=true;
        if(positive&&other)break;
      }
      if(!positive)continue;
      if(!other){(inverted||=[]).push(faces);continue;}
      mixed||=new Uint8Array(p.quads.length);
      for(const f of faces)mixed[f]=1;
    }
    return {mixed,inverted};
  }
  function orientFreeSurface(patch,inverted){
    const {vertices,quads,grids,n}=patch,perFace=n*n;
    for(const faces of inverted){
      // Inherited detail can hold the skin in place even when the controls
      // have crossed. Verify the evaluated shell before changing its winding.
      const origin=vertices[quads[faces[0]*perFace].ids[0]];
      let volume=0;
      for(const f of faces)for(let i=f*perFace;i<(f+1)*perFace;i++){
        const [a,b,c,d]=quads[i].ids.map(id=>vertices[id]);
        volume+=vdot(vsub(a,origin),vcross(vsub(c,a),vsub(d,b)));
      }
      if(volume>=0)continue;
      patch.reversed||=new Uint8Array(grids.length);
      patch.projectionGrids||=grids.slice();
      for(const f of faces){
        patch.reversed[f]=1;
        // Transpose to flip the projected normal while preserving the chart
        // diagonal. Editing continues to use the original parameterization.
        const grid=grids[f];
        patch.projectionGrids[f]=grid.map((_,i)=>grid[(i%(n+1))*(n+1)+Math.floor(i/(n+1))]);
      }
    }
  }
  function vunit(v){const r=1/(Math.sqrt(vdot(v,v))||1);return [v[0]*r,v[1]*r,v[2]*r];}
  function tangentAxes(n,edge){const b=vunit(vcross(n,edge));return [vcross(b,n),b];}
  function decodedCosine(bits){return ((bits&2047)-(bits&2048))/2047;}
  function encodeTangent(n,edge,target){
    if(vdot(n,target)<=0)return 0;
    const [u,v]=tangentAxes(n,edge),quant=t=>Math.round(2047*Math.max(-1,Math.min(1,t)))&4095;
    return quant(vdot(u,target))+(quant(vdot(v,target))<<12);
  }
  function decodeTangent(n,edge,code){
    if(!code)return n;
    const [u,v]=tangentAxes(n,edge),x=decodedCosine(code),y=decodedCosine(code>>12),z=Math.sqrt(Math.max(0,1-x*x-y*y));
    return vunit([0,1,2].map(i=>x*u[i]+y*v[i]+z*n[i]));
  }
  // Match the angle-weighted, split fans used by the native distance guide.
  function triangleFrames(p,state,origin){
    const points=state.vertices.map(v=>v.map((x,i)=>Math.fround(x-origin[i]))),fans=points.map(()=>[]),triangles=[];
    const perChart=state.n**2;
    state.quads.forEach((q,i)=>{
      const f=Math.floor(i/perChart),codes=p.detail?.tangents?.[Cage.key(p.quads[f].ids)];
      triangleCorners.forEach((corners,k)=>{
        const ids=corners.map(j=>q.ids[j]),pos=ids.map(j=>points[j]);
        const edge=vsub(pos[1],pos[0]),other=vsub(pos[2],pos[0]),area=vcross(edge,other),len=Math.sqrt(vdot(area,area));
        const n=vunit(area),start=(2*(i%perChart)+k)*3;
        ids.forEach((id,j)=>{
          const a=vsub(pos[(j+1)%3],pos[j]),b=vsub(pos[(j+2)%3],pos[j]);
          fans[id].push([n,Math.atan2(len,vdot(a,b))]);
        });
        triangles.push({ids,pos,edge,other,n,codes,start});
      });
    });
    for(const t of triangles){
      t.normals=t.ids.map((id,j)=>{
        const sum=[0,0,0];
        for(const [n,w] of fans[id])if(vdot(t.n,n)>.93)for(let a=0;a<3;a++)sum[a]+=n[a]*w;
        return decodeTangent(vunit(sum),t.edge,t.codes?.[t.start+j]);
      });
    }
    return triangles;
  }
  // A frozen guide can precede a sequence of cuts and insets. Bind to that
  // displayed triangulation directly. A nearest-point hierarchy avoids
  // repeated interpolation through all the intervening chart grids.
  function tangentSource(p,state,origin){
    const triangles=triangleFrames(p,state,origin);
    function hierarchy(start,count){
      const bounds=emptyBounds();
      if(count<=4){
        for(let i=start;i<start+count;i++)for(const v of triangles[i].pos)include(bounds,v);
        return {bounds,start,count};
      }
      const size=count/4,kids=Array.from({length:4},(_,j)=>hierarchy(start+j*size,size));
      for(const {bounds:b} of kids)for(let k=0;k<3;k++){
        bounds[k]=Math.min(bounds[k],b[k]);bounds[k+3]=Math.max(bounds[k+3],b[k+3]);
      }
      return {bounds,kids};
    }
    const size=2*state.n**2,roots=p.quads.map((_,i)=>hierarchy(i*size,size));
    return (v,orientation)=>{
      let best=Infinity,alignment=-Infinity,answer=orientation;
      function bound({bounds:b}){
        let d=0;for(let i=0;i<3;i++){const t=Math.max(0,b[i]-v[i],v[i]-b[i+3]);d+=t*t;}return d;
      }
      function visit(node){
        if(bound(node)>best+1e-16)return;
        if(node.kids){visitMany(node.kids);return;}
        for(let i=node.start;i<node.start+node.count;i++){
          const t=triangles[i],ab=t.edge,ac=t.other,d=vsub(v,t.pos[0]);
          const n=t.n,nd=vdot(n,d),a=vdot(ab,ab),b=vdot(ab,ac),c=vdot(ac,ac),det=a*c-b*b;
          if(nd*nd>best+1e-16||det<=0)continue;
          let u=(c*vdot(d,ab)-b*vdot(d,ac))/det,w=(a*vdot(d,ac)-b*vdot(d,ab))/det;
          let distance=nd*nd;
          if(u<0||w<0||u+w>1){
            distance=Infinity;
            for(let j=0;j<3;j++){
              const start=t.pos[j],e=vsub(t.pos[(j+1)%3],start),to=vsub(v,start);
              const s=Math.max(0,Math.min(1,vdot(to,e)/vdot(e,e)));
              const x=to[0]-s*e[0],y=to[1]-s*e[1],z=to[2]-s*e[2],d=x*x+y*y+z*z;
              if(d<distance){distance=d;u=j===0?s:j===1?1-s:0;w=j===0?0:j===1?s:1-s;}
            }
          }
          const facing=vdot(orientation,n);
          if(distance>best+1e-16||(distance>=best-1e-16&&facing<=alignment))continue;
          alignment=facing;best=distance;
          answer=vunit([0,1,2].map(k=>(1-u-w)*t.normals[0][k]+u*t.normals[1][k]+w*t.normals[2][k]));
        }
      }
      function visitMany(nodes){
        const near=[];for(const node of nodes){const d=bound(node);if(d<=best+1e-16)near.push([d,node]);}
        near.sort((a,b)=>a[0]-b[0]);for(const [,node] of near)visit(node);
      }
      visitMany(roots);return answer;
    };
  }
  let nativeTangentSource;
  function writeTriangles(data,state,origin,reversed){
    let at=0;
    const perFace=state.n**2;
    for(let i=0;i<state.quads.length;i++){
      const q=state.quads[i],corners=reversed?.[Math.floor(i/perFace)]?reversedCorners:triangleCorners;
      for(const indices of corners){
        data[at++]=q.owner;
        for(const j of indices){
          const v=state.vertices[q.ids[j]];data[at++]=v[0]-origin[0];data[at++]=v[1]-origin[1];data[at++]=v[2]-origin[2];
        }
      }
    }
  }
  function validatedBridgeGuide(packed){
    const guide=patches(packed),count=2*guide.quads.length,size=10*count;
    const ptr=kernel.input_ptr(size);
    writeTriangles(new Float32Array(kernel.memory.buffer,ptr,size),guide,Cage.surfaceOrigin(packed.vertices),guide.reversed);
    if(!kernel.bridge_boundary_valid(count))
      throw Error('The fitted bridge would collapse a triangle or enclose zero or negative volume.');
    return guide;
  }
  function writeTangents(data,offset,p,n,reversed){
    const size=6*n*n;
    p.quads.forEach((q,i)=>{
      const codes=p.detail?.tangents?.[Cage.key(q.ids)];
      if(codes?.length!==size)return;
      const start=offset+i*size;
      if(!reversed?.[i]){data.set(codes,start);return;}
      // Swapping corners 0 and 1 negates the edge and normal, leaving the
      // second tangent axis fixed. Negate its signed 12-bit cosine.
      const flip=word=>(word&4095)|((-(word>>12)&4095)<<12);
      for(let j=0;j<size;j+=3){
        data[start+j]=flip(codes[j+1]);data[start+j+1]=flip(codes[j]);
        data[start+j+2]=flip(codes[j+2]);
      }
    });
  }
  function nativeBind(source,after,state,origin,verifySaved=false){
    if(nativeTangentSource!==source){
      const guide=patches(source),triangles=2*guide.quads.length;
      const size=triangles*(source.detail?.tangents?13:10),ptr=kernel.input_ptr(size);
      const data=new Float32Array(kernel.memory.buffer,ptr,size);
      writeTriangles(data,guide,origin);
      if(source.detail?.tangents){
        data.fill(0,10*triangles);writeTangents(data,10*triangles,source,guide.n);
      }
      if(verifySaved){
        if(!kernel.inherited_restore_source(triangles))return after.detail.tangents;
      }else if(!kernel.inherited_source(triangles))throw Error('Cannot transfer the source tangent planes.');
      nativeTangentSource=source;
    }
    // The Rust comparison consumes its one-shot source tree.
    if(verifySaved)nativeTangentSource=null;
    state||=patches(after);
    const triangles=2*state.quads.length,size=triangles*(verifySaved?13:10),ptr=kernel.input_ptr(size);
    const data=new Float32Array(kernel.memory.buffer,ptr,size);
    writeTriangles(data,state,origin);
    if(verifySaved){data.fill(0,10*triangles);writeTangents(data,10*triangles,after,state.n);}
    const out=verifySaved?kernel.inherited_restore(triangles):kernel.inherited_bind();
    if(verifySaved&&!out)return after.detail.tangents;
    if(!out)throw Error('Cannot bind the inherited tangent planes.');
    const codes=new Float32Array(kernel.memory.buffer,out,state.quads.length*6),result={},perFace=6*state.n**2;
    after.quads.forEach((q,i)=>{
      const face=codes.subarray(i*perFace,(i+1)*perFace);
      if(face.some(Boolean))result[Cage.key(q.ids)]=Array.from(face);
    });
    return result;
  }
  const sourceTangents=new WeakMap();
  function bindTangents(source,after,state){
    const origin=Cage.surfaceOrigin(source.vertices);
    if(kernel?.inherited_bind)return nativeBind(source,after,state,origin);
    let sample=sourceTangents.get(source);
    if(!sample){sample=tangentSource(source,patches(source),origin);sourceTangents.set(source,sample);}
    const frames=triangleFrames(after,state,origin),count=2*state.n**2,result={},known=[];
    after.quads.forEach((q,f)=>{
      const codes=[];
      for(let j=0;j<count;j++){
        const t=frames[f*count+j];
        t.ids.forEach((id,k)=>{
          const n=t.normals[k],old=known[id];
          let target;
          if(old&&vdot(n,old.n)>.999999)target=old.target;
          else{target=sample(t.pos[k],n);known[id]={n,target};}
          codes.push(encodeTangent(n,t.edge,target));
        });
      }
      if(codes.some(Boolean))result[Cage.key(q.ids)]=codes;
    });
    return result;
  }
  // Map each new surface quad into its parent face chart. Apply the difference
  // as rest detail so later moves and creases deform the inherited surface.
  function mappedFaces(after,parents,lookup){
    return after.quads.map(face=>{
      const {owner,coords}=parents[face.owner],slots=Cage.faces[face.face];
      const parent=lookup.get(owner+'/'+face.face);
      if(parent===undefined)throw Error('Could not match a new quad to its parent surface.');
      const axes=[Math.log2(slots[0]^slots[1]),Math.log2(slots[0]^slots[3])];
      const uv=slots.map(s=>axes.map(a=>(slots[0]&(1<<a))?1-coords[s][a]:coords[s][a]));
      return {parent,uv};
    });
  }
  function planTransfer(before,native=true){
    const old=patches(before),inherited=inheritedChartSampler(before,old);
    const lookup=new Map(before.quads.map((q,i)=>[q.owner+'/'+q.face,i]));
    let sourceId=0,sourceKernel;
    return (after,parents)=>{
      const plan=planFor(after),rows=mappedFaces(after,parents,lookup);
      const changed=[],resampled=old.n!==plan.n&&new Set(repairFaces(after,plan));
      rows.forEach(({uv},i)=>{
        if((resampled&&resampled.has(i))||uv.some(([u,v],j)=>u!==Number(j===1||j===2)||v!==Number(j>=2)))changed.push(i);
      });
      const crosses=parents.some(({coords})=>coords.some(p=>p.some(t=>t<0||t>1)));
      let targets;
      if(native&&kernel?.subdivision_transfer){
        // The Rust evaluator keeps one parent sampler. Restore it by its unique
        // generation if another region was previewed in between proposals.
        if(sourceKernel!==kernel||!sourceId||sourceId!==kernel.subdivision_transfer_generation()){
          const sourcePlan=planFor(before);
          if(!kernel.subdivision_sample_count(sourcePlan.handle))configureNative(sourcePlan);
          const size=old.vertices.length*3,ptr=kernel.subdivision_input(size);
          const points=new Float64Array(kernel.memory.buffer,ptr,size);
          old.vertices.forEach((p,i)=>points.set(p,3*i));
          sourceId=kernel.subdivision_transfer_source(sourcePlan.handle);
          if(!sourceId)throw Error('Could not prepare the parent surface charts.');
          sourceKernel=kernel;
        }
        if(!kernel.subdivision_sample_count(plan.handle))configureNative(plan);
        const size=9*rows.length,ptr=kernel.subdivision_input(size);
        const values=new Float64Array(kernel.memory.buffer,ptr,size);
        let j=0;
        for(const {parent,uv} of rows){
          values[j++]=parent;
          for(const [u,v] of uv){values[j++]=u;values[j++]=v;}
        }
        const out=kernel.subdivision_transfer(sourceId,plan.handle,crosses);
        if(!out)throw Error('The inset crosses an incompatible surface fan.');
        const points=new Float64Array(kernel.memory.buffer,out,plan.count*3);
        targets=Array.from({length:plan.count},(_,i)=>[points[3*i],points[3*i+1],points[3*i+2]]);
      }else{
        targets=[];
        rows.forEach(({parent,uv},i)=>plan.grids[i].forEach((id,j)=>{
          const u=(j%(plan.n+1))/plan.n,v=Math.floor(j/(plan.n+1))/plan.n;
          const xy=bilinear(uv,u,v),target=inherited(parent,xy[0],xy[1]);
          if(crosses&&targets[id]?.some((x,a)=>Math.abs(x-target[a])>1e-10*Math.max(1,Math.abs(x),Math.abs(target[a]))))
            throw Error('The inset crosses an incompatible surface fan.');
          targets[id]=target;
        }));
      }
      // Interior controls have no boundary samples. Their entries are still
      // present in the dense vertex stream sent to the surface projector.
      const boundary=new Set(after.quads.flatMap(f=>f.ids));
      after.vertices.forEach((v,i)=>{if(!boundary.has(i))targets[i]=v;});
      unfoldSamples(after,plan,targets,changed);
      const guide={vertices:targets,quads:plan.quads,grids:plan.grids,n:plan.n};
      return {guide,detail:(panels,displayed)=>transferDetail(before,after,planFor(after),guide,panels,displayed)};
    };
  }
  function transfer(before,after,parents,newPanels,displayed=before){
    return planTransfer(before,false)(after,parents).detail(newPanels,displayed);
  }
  function checkBridgePanels(before,remaining){
    for(const panel of before.detail.panels||[]){
      if(!panel.faces)continue;
      const count=panel.faces.filter(f=>remaining.has(Cage.key(f))).length;
      if(count&&count!==panel.faces.length)
        throw Error('The bridge would consume part of a connected inset panel. Choose faces outside that panel or a single-face inset.');
    }
  }
  function smoothFromFirst(after,plan,points){
    if(kernel){
      const creases=Object.entries(after.creases).filter(([,w])=>w>0).map(([k,w])=>[...k.split('/').map(Number),w]);
      return nativePositions(plan,points.slice(0,plan.firstCount),creases,true);
    }
    const {layers}=plan,rules=creaseRules(layers,after.creases);
    let smooth=points.slice(0,layers[1].count);
    for(let i=1;i<layers.length;i++)smooth=evaluate(layers[i],smooth,rules[i]);
    return smooth;
  }
  function scaleTangentWord(word,weight){
    const scaled=bits=>{
      const value=((bits&2047)-(bits&2048))*weight;
      return (Math.sign(value)*Math.round(Math.abs(value)))&4095;
    };
    return scaled(word)|(scaled(word>>12)<<12);
  }
  function bridgedDetail(before,after,added,firstCell,displayed){
    const old=patches(before),plan=planFor(after),{grids,n}=plan;
    const charts=new Map(before.quads.map((q,i)=>[Cage.key(q.ids),old.grids[i]]));
    const remaining=new Set(after.quads.map(q=>Cage.key(q.ids)));
    checkBridgePanels(before,remaining);
    const square=[[0,0],[1,0],[1,1],[0,1]];
    const rings=new Map(before.quads.map(q=>[Cage.key(q.ids),q.ids]));
    const caps=added.map(cell=>[4,5].map(side=>rings.get(Cage.key(Cage.faces[side].map(s=>cell[s])))));
    const offsets=before.detail.controlOffsets;
    const rest=offsets?before.vertices.map((v,i)=>Cage.add(v,offsets[i])):before.vertices;
    const oldBase=evaluatePositions(before,planFor(before),rest);
    const delta=old.vertices.map((p,i)=>Cage.add(p,oldBase[i],-1));
    const base=evaluatePositions(after,plan,rest),guide=base.slice(),reference=base.slice(),retained=new Set();
    const rim=new Set(added.flat()),weights=new Float64Array(base.length);
    function sample(grid,uv,points){return onGrid(old.n,uv[0],uv[1],k=>points[grid[k]]);}
    // Transport displacement relative to the base stencil. This keeps the
    // authored relief as the underlying subdivision rounds the new seams.
    after.quads.forEach((q,f)=>{
      const parent=charts.get(Cage.key(q.ids)),slots=Cage.faces[q.face];
      const cell=added[q.owner-firstCell],ends=caps[q.owner-firstCell];
      const uv=parent?null:ends.map((end,k)=>slots.map(s=>square[end.indexOf(cell[(s&3)+4*k])]));
      const edgeGrids=ends?.map(end=>charts.get(Cage.key(end)));
      const depths=slots.map(s=>[s>>2]);
      const ring=q.ids.map(id=>Number(rim.has(id)));
      grids[f].forEach((id,j)=>{
        const u=(j%(n+1))/n,v=Math.floor(j/(n+1))/n;
        const t=(1-v)*(ring[0]*(1-u)+ring[1]*u)+v*(ring[3]*(1-u)+ring[2]*u);
        weights[id]=t*t*(3-2*t);
        if(parent){
          reference[id]=sample(parent,[u,v],old.vertices);
          guide[id]=Cage.add(base[id],sample(parent,[u,v],delta));
          retained.add(id);
        }else if(!retained.has(id)){
          const p=edgeGrids.map((grid,k)=>sample(grid,bilinear(uv[k],u,v),delta));
          guide[id]=Cage.add(base[id],mix(p[0],p[1],bilinear(depths,u,v)[0]));
        }
      });
    });
    // Subdivide the old lip displacement over the joined topology. The
    // underlying control cage and distant authored relief remain exact.
    if(weights.some(Boolean)&&delta.some(d=>d.some(Boolean))){
      const count=plan.firstCount??plan.layers[1].count;
      const coarse=Array.from({length:count},(_,i)=>Cage.add(guide[i],base[i],-1));
      const smooth=smoothFromFirst(after,plan,coarse);
      for(let i=0;i<guide.length;i++)if(weights[i])guide[i]=mix(guide[i],Cage.add(base[i],smooth[i]),weights[i]);
    }
    unfoldSamples(after,plan,guide,repairFaces(after,plan));
    const authored=before.detail.tangents||{};
    const resample=old.n!==n;
    const retainedTangents=Object.keys(authored).filter(k=>remaining.has(k)&&authored[k].some(Boolean));
    const inherited=resample&&retainedTangents.length?
      bindTangents(displayed,after,{vertices:reference,quads:plan.quads,n}):authored;
    const corrected=new Set(retainedTangents);
    const detail={tangents:{}};
    after.quads.forEach((q,f)=>{
      const k=Cage.key(q.ids);
      detail[k]=grids[f].flatMap(id=>Cage.add(guide[id],base[id],-1));
      if(corrected.has(k)&&inherited[k]){
        const words=inherited[k].slice();
        for(let j=0;j<n*n;j++){
          const [a,b,c,d]=plan.quads[f*n*n+j].ids;
          [a,b,c,a,c,d].forEach((id,h)=>{
            const i=6*j+h;
            if(weights[id])words[i]=scaleTangentWord(words[i],1-weights[id]);
          });
        }
        if(words.some(Boolean))detail.tangents[k]=words;
      }
    });
    if(before.detail.restVertices){
      detail.controlOffsets=offsets;detail.restVertices=rest;detail.restCreases=after.creases;
      detail.panels=inheritPanels(before.detail.panels||[],after,guide,grids,n);
    }
    return detail;
  }
  function tunnelDetail(before,after,oldCells,cells,parents,walls,displayed){
    const oldPlan=planFor(before),old=patches(before),plan=planFor(after),{grids,n}=plan;
    const previous=new Map(before.quads.map((q,i)=>[6*q.owner+q.face,i]));
    const wallKeys=new Set(walls.map(w=>Cage.key(w.ids)));
    checkBridgePanels(before,new Set(after.quads.map(q=>Cage.key(q.ids))));
    const oldOffsets=before.detail.controlOffsets;
    const offsets=oldOffsets?.slice();
    if(offsets)cells.forEach((cell,i)=>{
      const {owner,coords}=parents[i];
      cell.forEach((id,j)=>{
        if(offsets[id])return;
        const uvw=coords[j],value=[0,0,0];
        oldCells[owner].forEach((src,s)=>{
          const weight=uvw.reduce((w,t,k)=>w*(s&(1<<k)?t:1-t),1);
          for(let k=0;k<3;k++)value[k]+=weight*oldOffsets[src][k];
        });
        offsets[id]=value;
      });
    });
    const oldRest=oldOffsets?before.vertices.map((v,i)=>Cage.add(v,oldOffsets[i])):before.vertices;
    const rest=offsets?after.vertices.map((v,i)=>Cage.add(v,offsets[i])):after.vertices;
    const oldBase=evaluatePositions(before,oldPlan,oldRest),base=evaluatePositions(after,plan,rest);
    const oldDelta=old.vertices.map((p,i)=>Cage.add(p,oldBase[i],-1));
    const displacement=[],reference=base.slice(),railNeighbors=new Map(),sources=[];
    function link(a,b){
      if(!railNeighbors.has(a))railNeighbors.set(a,new Set());
      if(!railNeighbors.has(b))railNeighbors.set(b,new Set());
      railNeighbors.get(a).add(b);railNeighbors.get(b).add(a);
    }
    after.quads.forEach((q,f)=>{
      const {owner,coords}=parents[q.owner],corners=Cage.faces[q.face].map(s=>coords[s]);
      const grid=grids[f];
      if(wallKeys.has(Cage.key(q.ids))){
        // The axial coordinate spans zero to one. Both other coordinates
        // lie on the inset ring, strictly inside the parent cross-section.
        const axis=[0,1,2].find(k=>corners.every(p=>p[k]===0||p[k]===1));
        if(axis===undefined)throw Error('Could not trace the fitted tunnel walls.');
        const stride=corners[0][axis]===corners[1][axis]?n+1:1;
        const across=stride===1?n+1:1;
        for(let row=0;row<=n;row++)for(let j=0;j<n;j++){
          const from=row*across+j*stride;
          link(grid[from],grid[from+stride]);
        }
        return;
      }
      const side=[0,1,2,3,4,5].find(s=>corners.every(p=>p[s>>1]===(s&1)));
      const parent=previous.get(6*owner+side);
      if(side===undefined||parent===undefined)throw Error('Could not match a tunnel sector to its exterior chart.');
      const slots=Cage.faces[side],axes=[Math.log2(slots[0]^slots[1]),Math.log2(slots[0]^slots[3])];
      const uv=corners.map(p=>axes.map(k=>slots[0]&(1<<k)?1-p[k]:p[k]));
      const source=before.quads[parent],oldGrid=old.grids[parent];
      sources[f]={key:Cage.key(source.ids),same:n===old.n&&q.ids.every((v,j)=>v===source.ids[j])};
      grid.forEach((id,j)=>{
        const [u,v]=bilinear(uv,(j%(n+1))/n,Math.floor(j/(n+1))/n);
        reference[id]=onGrid(old.n,u,v,k=>old.vertices[oldGrid[k]]);
        displacement[id]=onGrid(old.n,u,v,k=>oldDelta[oldGrid[k]]);
      });
    });
    // Each connected rail starts and ends on a different opening. Walk
    // through all column layers to interpolate the inherited rim relief.
    const walked=new Set();
    for(const [first,neighbors] of railNeighbors){
      if(neighbors.size!==1||walked.has(first))continue;
      const rail=[first];walked.add(first);
      for(let id of rail){
        const next=[...railNeighbors.get(id)].find(k=>!walked.has(k));
        if(next!==undefined){rail.push(next);walked.add(next);}
      }
      const a=displacement[first],b=displacement[rail.at(-1)];
      if(!a||!b)throw Error('The fitted tunnel rails do not reach both openings.');
      for(let j=1;j<rail.length-1;j++)displacement[rail[j]]=mix(a,b,j/(rail.length-1));
    }
    if(walked.size!==railNeighbors.size)throw Error('The fitted tunnel rails do not reach both openings.');
    const guide=base.map((p,id)=>displacement[id]?Cage.add(p,displacement[id]):p);
    unfoldSamples(after,plan,guide,repairFaces(after,plan));
    const authored=before.detail.tangents||{},detail={tangents:{}};
    const rebind=sources.some(s=>s&&!s.same&&authored[s.key]?.some(Boolean));
    const bound=rebind?bindTangents(displayed,after,{vertices:reference,quads:plan.quads,n}):{};
    after.quads.forEach((q,f)=>{
      const key=Cage.key(q.ids),source=sources[f];
      if(source&&authored[source.key]?.some(Boolean)){
        const words=source.same?authored[source.key]:bound[key];
        if(words)detail.tangents[key]=words;
      }
      detail[key]=grids[f].flatMap(id=>Cage.add(guide[id],base[id],-1));
    });
    if(offsets){
      detail.controlOffsets=offsets;detail.restVertices=rest;detail.restCreases=after.creases;
      detail.panels=inheritPanels(before.detail.panels||[],after,guide,grids,n);
    }
    return detail;
  }
  function transferDetail(before,after,plan,guide,newPanels,displayed){
    const detail={},targets=guide.vertices;
    // Offsets are relative to the raw stencil, before any fold correction.
    const fresh={n:plan.n,grids:plan.grids,vertices:evaluatePositions(after,plan,after.vertices)};
    after.quads.forEach((face,i)=>{
      const flat=[];
      for(const id of fresh.grids[i]){
        const p=fresh.vertices[id],target=targets[id];
        flat.push(target[0]-p[0],target[1]-p[1],target[2]-p[2]);
      }
      detail[Cage.key(face.ids)]=flat;
    });
    detail.tangents=bindTangents(displayed,after,{...fresh,quads:plan.quads,vertices:targets});
    if(!newPanels&&!before.detail?.restVertices)return detail;
    // Place virtual coarse handles at the inherited chart corners and keep
    // the remaining sampled detail. Sharp edges and subsequent extrusions
    // then use a control cage fitted to the visible surface.
    const controls=after.vertices.map(()=>[0,0,0]);
    for(const [f,face] of after.quads.entries()){
      const flat=detail[Cage.key(face.ids)],grid=fresh.grids[f],n=fresh.n;
      for(const j of [0,n,n*(n+1)+n,n*(n+1)]){
        const id=grid[j],d=flat.slice(j*3,j*3+3);
        controls[id]=Cage.add(Cage.add(fresh.vertices[id],d),after.vertices[id],-1);
      }
    }
    const fitted=evaluatePositions(after,plan,controls);
    for(const [f,face] of after.quads.entries()){
      const flat=detail[Cage.key(face.ids)];
      fresh.grids[f].forEach((id,j)=>{
        for(let a=0;a<3;a++)flat[j*3+a]-=fitted[id][a];
      });
    }
    detail.controlOffsets=controls;
    detail.restVertices=after.vertices.map((v,i)=>Cage.add(v,controls[i]));
    detail.restCreases=after.creases;
    const panels=(before.detail?.panels||[]).concat(newPanels||[]);
    detail.panels=inheritPanels(panels,after,targets,fresh.grids,fresh.n);
    verifiedRest.add(detail);
    return detail;
  }
  function extrusionNormal(guide,grid,raw){
    const {n,vertices}=guide,stride=n+1;
    let sum=[0,0,0],least=1;
    for(let y=0;y<n;y++)for(let x=0;x<n;x++){
      const j=y*stride+x;
      const normal=Cage.normal([j,j+1,j+stride+1,j+stride].map(k=>vertices[grid[k]]));
      sum=Cage.add(sum,normal);least=Math.min(least,Cage.dot(normal,raw));
    }
    // As the cage direction grazes the visible chart, steer toward the
    // bisector of their normals. Limit tilt to 45° to keep an outward offset.
    const t=Math.min(1,Math.max(0,(.45-least)/.35));
    if(!t)return raw;
    const aim=Cage.unit(sum),alignment=Cage.dot(raw,aim),tangent=Cage.add(aim,raw,-alignment);
    return Cage.unit(Cage.add(raw,tangent,t*t*(3-2*t)/Math.max(1,1+alignment)));
  }
  // A narrow inset collar can meet an extrusion at just one corner. Rounding
  // that corner toward a much wider wall must preserve the collar's area.
  let kernel;
  function setKernel(wasm){if(kernel!==wasm){kernel=wasm;plans.clear();lastPack=null;nativeTangentSource=null;}}
  function rimScale(quads,source,rounded,weights,newFaces){
    const edges=[];
    for(const q of quads){
      if(newFaces?.has(q.owner)||!q.ids.some(id=>weights[id]))continue;
      const a=q.ids[0];
      for(const j of [1,2]){
        const b=q.ids[j],c=q.ids[j+1];
        const ab=Cage.add(source[b],source[a],-1),ac=Cage.add(source[c],source[a],-1);
        const db=Cage.add(Cage.add(rounded[b],rounded[a],-1),ab,-1);
        const dc=Cage.add(Cage.add(rounded[c],rounded[a],-1),ac,-1);
        edges.push(...ab,...ac,...db,...dc);
      }
    }
    if(kernel){
      const ptr=kernel.input_ptr(edges.length);
      new Float32Array(kernel.memory.buffer,ptr,edges.length).set(edges);
      return kernel.extrusion_rim_scale();
    }
    // The source-only cage API can run without WebAssembly. Use the same
    // quadratic oriented-area bound as the interactive extrusion kernel.
    let scale=1;
    for(let i=0;i<edges.length;i+=12){
      const [ab,ac,db,dc]=[0,3,6,9].map(k=>edges.slice(i+k,i+k+3));
      const n=Cage.cross(ab,ac),area=Cage.dot(n,n);
      if(!area)continue;
      const linear=(Cage.dot(n,Cage.cross(db,ac))+Cage.dot(n,Cage.cross(ab,dc)))/area;
      const quadratic=Cage.dot(n,Cage.cross(db,dc))/area;
      const projected=t=>1+t*(linear+t*quadratic);
      const lowest=quadratic>0?Math.max(0,Math.min(scale,-linear/(2*quadratic))):scale;
      if(projected(lowest)>=.125)continue;
      let lo=0,hi=lowest;
      for(let j=0;j<18;j++){
        const mid=(lo+hi)/2;
        if(projected(mid)<.125)hi=mid;else lo=mid;
      }
      scale=lo;
    }
    return scale;
  }
  // Carry the evaluated source chart across the new cap and around its walls.
  // Copying just the old chart offsets leaves the new walls in a different
  // coordinate system, which can turn a narrow inset collar inside out.
  function extrudedDetail(before,old,after,sources,caps,controls,frame){
    const plan=planFor(after),{grids,n}=plan;
    const previous=new Map(before.quads.map((q,i)=>[Cage.key(q.ids),old.grids[i]]));
    const newFaces=new Map(caps.map((cap,i)=>[cap.ci,sources[i]]));
    const roots=new Set(sources.flatMap(source=>source.ids));
    const square=[[0,0],[1,0],[1,1],[0,1]],weights=[],targets=[],origin=[];
    after.quads.forEach((q,f)=>{
      const source=newFaces.get(q.owner),parent=previous.get(Cage.key(source?source.ids:q.ids));
      const uv=[],displacements=[];
      if(source){
        const slots=Cage.faces[source.fi],axis=1<<(source.fi>>1);
        Cage.faces[q.face].forEach((slot,j)=>{
          const root=slots.indexOf((slot&~axis)|(slots[0]&axis));
          uv.push(square[root]);
          displacements.push(Cage.add(after.vertices[q.ids[j]],before.vertices[source.ids[root]],-1));
        });
      }
      const ring=q.ids.map(id=>Number(roots.has(id)));
      grids[f].forEach((id,j)=>{
        const u=(j%(n+1))/n,v=Math.floor(j/(n+1))/n;
        const xy=source?bilinear(uv,u,v):[u,v];
        const inherited=onGrid(old.n,xy[0],xy[1],k=>old.vertices[parent[k]]);
        origin[id]=inherited;
        targets[id]=source?Cage.add(inherited,bilinear(displacements,u,v)):inherited;
        const near=source?1:(1-v)*(ring[0]*(1-u)+ring[1]*u)+v*(ring[3]*(1-u)+ring[2]*u);
        weights[id]=near*near*(3-2*near);
      });
    });
    // The first refinement's corners, edge midpoints and face centers form
    // a conforming control net on the inherited skin. Round the new rim
    // from this net, fading into the original charts across adjacent faces.
    const smooth=smoothFromFirst(after,plan,targets);
    for(let i=0;i<smooth.length;i++)if(targets[i])smooth[i]=mix(targets[i],smooth[i],weights[i]);
    let scale=rimScale(plan.quads,targets,smooth,weights,newFaces);
    // A grazing ruled wall can have sound rounding even with little area in
    // the original tangent plane. Limit new walls only when they cross.
    const rounded=t=>t===1?smooth:smooth.map((v,i)=>targets[i]?mix(targets[i],v,t):v);
    const rim=plan.faces.filter(f=>newFaces.has(after.quads[f].owner)||after.quads[f].ids.some(id=>roots.has(id)));
    const folded=foldedFaces(plan,rounded(scale),rim);
    if(folded.length){
      const count=n*n;
      for(const f of folded){
        if(newFaces.has(after.quads[f].owner)){
          scale=Math.min(scale,rimScale(plan.quads.slice(f*count,(f+1)*count),targets,smooth,weights));
        }
      }
      // A bent collar can cross even while each triangle retains its signed
      // area. Check the adjoining old charts along with the cap and walls.
      while(foldedFaces(plan,rounded(scale),rim).length){
        if(!scale)throw Error('This extrusion would fold its surface wall.');
        scale=scale>.03125?scale*.5:0;
      }
    }
    if(scale<1)for(let i=0;i<smooth.length;i++)if(targets[i])smooth[i]=mix(targets[i],smooth[i],scale);
    const restVertices=after.vertices.map((v,i)=>Cage.add(v,controls[i]));
    const base=evaluatePositions(after,plan,restVertices);
    const detail={controlOffsets:controls,restVertices,restCreases:after.creases,panels:[]};
    after.quads.forEach((face,i)=>{
      detail[Cage.key(face.ids)]=grids[i].flatMap(id=>Cage.add(smooth[id],base[id],-1));
    });
    // In the zero-distance extrusion all new cap samples coincide with the
    // original skin. Its differential therefore transfers to the cap and
    // surviving charts. The collapsed new walls have no tangent detail.
    detail.tangents=bindTangents(before,after,{vertices:origin,quads:plan.quads,n});
    detail.panels=inheritPanels(before.detail.panels||[],after,smooth,grids,n);
    // Keep the visible skin continuous as the distance handle approaches
    // zero. Subdivision is linear in the control positions, so two slopes
    // suffice for every subsequent distance edit. Store only affected charts
    // on the active gesture, outside the saved model and its rest detail.
    const displacement=after.vertices.map(()=>[0,0,0]);
    for(const {cap,source} of frame.corners)displacement[cap]=Cage.add(after.vertices[cap],before.vertices[source],-1);
    const baseChange=evaluatePositions(after,plan,displacement),slopes=[];
    after.quads.forEach((q,f)=>{
      const key=Cage.key(q.ids),short=[],long=[];
      for(const id of grids[f]){
        const from=Cage.add(origin[id],baseChange[id]);
        short.push(...Cage.add(smooth[id],from,-1));
        long.push(...Cage.add(targets[id],from,-1));
      }
      if(short.some(v=>Math.abs(v)>1e-13)||long.some(v=>Math.abs(v)>1e-13))slopes.push({key,short,long});
    });
    frame.detailAt=(ratio,restVertices)=>{
      const result={...detail,restVertices};
      for(const {key,short,long} of slopes){
        const slope=ratio<1?short:long;
        result[key]=detail[key].map((v,i)=>v+(ratio-1)*slope[i]);
      }
      return result;
    };
    verifiedRest.add(detail);
    return detail;
  }
  function response(p,ids,anchor,weights){
    const active=new Set(ids),unit=p.vertices.map((_,i)=>[weights?.[i]??Number(active.has(i)),0,0]);
    const plan=planFor(p),basis=evaluatePositions(p,plan,unit);
    let gain=0;
    for(const panel of p.detail?.panels||[]){
      if(panel.faces){applyRegionMotion(p,plan,panel,unit,basis);continue;}
      const delta=relativeCenter(unit,panel)[0];
      if(!delta)continue;
      const correction=panelWeights(p,plan,panel);
      for(const [id,w] of anchor)gain+=(correction.get(id)||0)*w*delta;
    }
    for(const [id,w] of anchor)gain+=basis[id][0]*w;
    return gain>0?Math.max(.12,Math.min(1,gain)):1;
  }
  // Children of each chart occupy consecutive groups of four. Use that
  // hierarchy to compare evaluated triangles, including remote walls whose
  // cells meet at a corner. Only the glued edge itself is a neighborhood.
  const contactCache=new WeakMap();
  const emptyBounds=()=>[Infinity,Infinity,Infinity,-Infinity,-Infinity,-Infinity];
  function include(b,p){
    for(let a=0;a<3;a++){
      if(p[a]<b[a])b[a]=p[a];
      if(p[a]>b[a+3])b[a+3]=p[a];
    }
  }
  function meets(a,b){
    return a[0]<=b[3]&&b[0]<=a[3]&&a[1]<=b[4]&&b[1]<=a[4]&&a[2]<=b[5]&&b[2]<=a[5];
  }
  function patchNode(state,start,count){
    const bounds=emptyBounds();
    for(let i=start;i<start+count;i++)for(const id of state.quads[i].ids)include(bounds,state.vertices[id]);
    return {start,count,bounds:state.chartOnly?bounds:bounds.map(Math.fround)};
  }
  function children(state,node){
    const n=node.count/4;
    return node.children||=Array.from({length:4},(_,i)=>patchNode(state,node.start+i*n,n));
  }
  function triangles(state,node){
    return node.tris||=[[0,1,2],[0,2,3]].map(corners=>{
      const ids=corners.map(i=>state.quads[node.start].ids[i]),p=ids.map(i=>state.chartOnly?state.vertices[i]:state.vertices[i].map(Math.fround));
      const u=Cage.add(p[1],p[0],-1),v=Cage.add(p[2],p[0],-1),n=Cage.cross(u,v);
      return {ids,p,n};
    });
  }
  function planeDistances(tri,plane){
    const o=plane.p[0],n=plane.n;
    return tri.p.map(p=>(p[0]-o[0])*n[0]+(p[1]-o[1])*n[1]+(p[2]-o[2])*n[2]);
  }
  function interval(points,dist,axis){
    let lo=Infinity,hi=-Infinity;
    for(let i=0;i<3;i++){
      const j=(i+1)%3,a=dist[i],b=dist[j];
      if(a!==0&&a*b>=0)continue;
      const t=a===0?0:a/(a-b),x=points[i][axis]+t*(points[j][axis]-points[i][axis]);
      lo=Math.min(lo,x);hi=Math.max(hi,x);
    }
    return [lo,hi];
  }
  function crosses(a,b){
    if(a.ids.filter(id=>b.ids.includes(id)).length>=2)return false;
    const da=planeDistances(a,b),db=planeDistances(b,a);
    // An isolated vertex has zero interval. An edge lying exactly on the
    // other plane can still be a crossing between topologically distant sheets.
    const misses=d=>d.every(x=>x>0)||d.every(x=>x<0)||d.every(x=>x===0);
    if(misses(da)||misses(db))return false;
    const line=Cage.cross(a.n,b.n).map(Math.abs),axis=line.indexOf(Math.max(...line));
    const x=interval(a.p,da,axis),y=interval(b.p,db,axis);
    const lo=Math.max(x[0],y[0]),hi=Math.min(x[1],y[1]);
    return hi-lo>32*Number.EPSILON*Math.max(1,Math.abs(hi),Math.abs(lo));
  }
  function patchCrosses(state,a,b){
    if(!meets(a.bounds,b.bounds))return false;
    if(a.count>=b.count&&a.count>1)return children(state,a).some(c=>patchCrosses(state,c,b));
    if(b.count>1)return children(state,b).some(c=>patchCrosses(state,a,c));
    return triangles(state,a).some(t=>triangles(state,b).some(s=>(!state.chartOnly||!t.ids.some(id=>s.ids.includes(id)))&&crosses(t,s)));
  }
  function contacts(p,state){
    if(contactCache.has(p))return contactCache.get(p);
    state||=patches(p);
    if(kernel?.find_contacts){
      sampleContacts(p,state,Cage.surfaceOrigin(p.vertices));
      return contactCache.get(p);
    }
    const origin=Cage.surfaceOrigin(p.vertices);
    if(origin.some(Boolean))state={...state,vertices:state.vertices.map(v=>Cage.add(v,origin,-1))};
    const faces=p.quads.map((q,i)=>({...patchNode(state,i*state.n**2,state.n**2),owner:q.owner}));
    faces.sort((a,b)=>a.bounds[0]-b.bounds[0]);
    const found=new Map();
    for(let i=0;i<faces.length;i++)for(let j=i+1;j<faces.length;j++){
      const a=faces[i],b=faces[j];
      if(b.bounds[0]>a.bounds[3])break;
      if(a.owner===b.owner)continue;
      const high=Math.max(a.owner,b.owner),low=Math.min(a.owner,b.owner),key=high*64+low;
      if(!found.has(key)&&patchCrosses(state,a,b))found.set(key,[high,low]);
    }
    const pairs=[...found.values()].sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
    return storeContacts(p,pairs);
  }
  function storeContacts(p,pairs){
    contactCache.set(p,pairs);
    // A restored frozen guide may carry candidates saved by an earlier editor.
    Object.defineProperty(p,'contacts',{value:pairs,enumerable:true,configurable:true});
    return pairs;
  }
  // Contact discovery reads an exact triangle stream. INPUT keeps those
  // coordinates until the next kernel input, even if discovery grows memory.
  function sampleContacts(p,state,origin){
    const length=state.quads.length*20,ptr=kernel.input_ptr(length);
    writeTriangles(new Float32Array(kernel.memory.buffer,ptr,length),state,origin,state.reversed);
    const count=kernel.find_contacts();
    const found=new Float32Array(kernel.memory.buffer,kernel.contact_pairs_ptr(),count*2);
    storeContacts(p,Array.from({length:count},(_,i)=>[found[2*i],found[2*i+1]]));
    return ptr;
  }
  function samples(p){
    const state=patches(p),origin=Cage.surfaceOrigin(p.vertices);
    const ptr=!contactCache.has(p)&&kernel?.find_contacts?sampleContacts(p,state,origin):undefined;
    const pairs=contactCache.get(p)||contacts(p,state);
    let at=state.quads.length*20;
    const tangents=p.detail?.tangents?6*state.quads.length:0;
    const data=new Float32Array(at+2*pairs.length+tangents);
    if(ptr===undefined)writeTriangles(data,state,origin,state.reversed);
    else data.set(new Float32Array(kernel.memory.buffer,ptr,at));
    for(const pair of pairs){data.set(pair,at);at+=2;}
    if(tangents)writeTangents(data,at,p,state.n,state.reversed);
    const guide={vertices:state.vertices,grids:state.grids,n:state.n};
    if(state.projectionGrids)guide.projectionGrids=state.projectionGrids;
    return {data,origin,pairs:pairs.length,triangles:state.quads.length*2,guide};
  }
  function restoreTangents(source,live){
    if(!live.detail)return;
    if(!live.detail.tangents){live.detail.tangents=bindTangents(source,live,patches(live));return;}
    if(!kernel?.inherited_restore_source)return;
    const counts=new Uint16Array(source.vertices.length);
    if(!source.quads.some(q=>q.ids.some(id=>++counts[id]>4)))return;
    live.detail.tangents=nativeBind(source,live,null,Cage.surfaceOrigin(source.vertices),true);
  }
  return {restoreTangents,setKernel,samples,contacts,transfer,planTransfer,bridgedDetail,tunnelDetail,validatedBridgeGuide,extrudedDetail,extrusionNormal,patches,response};
})();
