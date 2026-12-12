// The chart uses the outward ordering of the four control corners.
const ComponentOrientation=(()=>{
  const world=[[1,0,0],[0,1,0],[0,0,1]],corners=[[0,0],[1,0],[1,1],[0,1]];
  const {key,add,cross,dot,length}=Cage;
  const difference=(a,b)=>add(a,b,-1);
  function derivatives(model,face,geometry,u,v){
    const [a,b,c,d]=face.ids.map(id=>model.verts[id]);
    const mix=(p,q,t)=>add(p,difference(q,p),t);
    const controlU=mix(difference(b,a),difference(c,d),v),controlV=mix(difference(d,a),difference(c,b),u);
    if(!geometry)return [controlU,controlV];
    const n=geometry.n,grid=geometry.faces.get(key(face.ids)),x=u*n,y=v*n;
    const at=(i,j)=>geometry.points[grid[j*(n+1)+i]];
    if(!grid||!at(x,y))return [controlU,controlV];
    function slope(horizontal){
      const k=horizontal?x:y,lo=Math.max(0,k-1),hi=Math.min(n,k+1);
      const p=horizontal?at(lo,y):at(x,lo),q=horizontal?at(hi,y):at(x,hi);
      if(p&&q)return difference(q,p).map(z=>z*n/(hi-lo));
      return horizontal?controlU:controlV;
    }
    const du=slope(true),dv=slope(false);
    return length(cross(du,dv))>1e-8*length(du)*length(dv)?[du,dv]:[controlU,controlV];
  }
  // Tangent in the direction of the side's increasing corner order.
  function sideTangent(du,dv,side){
    const t=side%2?dv:du;
    return side<2?t:t.map(x=>-x);
  }
  function calculate(wasm,model,top,geometry,items,active,mode){
    const rows=new Map(items.map(item=>[key(item.ids),{normal:[0,0,0],weight:0,largest:0,neighbor:Infinity}]));
    function accumulate(row,normal,tangent,neighbor){
      const area=length(normal);
      row.normal=add(row.normal,normal);row.weight+=area;
      if(area>row.largest){row.largest=area;row.fallback=normal;}
      if(neighbor<row.neighbor){row.neighbor=neighbor;row.tangent=tangent;}
    }
    for(const face of top.surface){
      const reversed=geometry?.orientedFaces?.has(key(face.ids));
      if(mode==='face'){
        const row=rows.get(key(face.ids));
        if(row){
          const [du,dv]=derivatives(model,face,geometry,.5,.5);
          accumulate(row,reversed?cross(dv,du):cross(du,dv),du,0);
        }
        continue;
      }
      for(let side=0;side<4;side++){
        const next=(side+1)%4,a=face.ids[side],b=face.ids[next],vertex=mode==='vertex';
        const row=rows.get(vertex?String(a):key([a,b]));
        if(!row)continue;
        const [u,v]=corners[side],[s,t]=corners[next];
        const [du,dv]=derivatives(model,face,geometry,vertex?u:(u+s)/2,vertex?v:(v+t)/2);
        let tangent=sideTangent(du,dv,side),neighbor=b;
        if(vertex){
          // Use the lowest numbered rail at the vertex, independent of the
          // ordering of its incident faces or the direction of the camera.
          const prev=(side+3)%4;
          if(face.ids[prev]<b){neighbor=face.ids[prev];tangent=sideTangent(du,dv,prev).map(x=>-x);}
        }else if(a>b)tangent=tangent.map(x=>-x);
        accumulate(row,reversed?cross(dv,du):cross(du,dv),tangent,neighbor);
      }
    }
    const data=wasm.orientation_samples(rows.size);
    if(!data)return world;
    const buffer=new Float64Array(wasm.memory.buffer,data,6*rows.size);
    let i=0,activeIndex=0;
    const activeKey=key(active.ids);
    for(const [id,row] of rows){
      if(id===activeKey)activeIndex=i;
      const n=length(row.normal)>row.weight*.001?row.normal:row.fallback;
      if(!n||!row.tangent)return world;
      buffer.set(n,i*6);buffer.set(row.tangent,i*6+3);i++;
    }
    const out=wasm.orientation_axes(activeIndex);
    if(!out)return world;
    const axes=new Float64Array(wasm.memory.buffer,out,9);
    return [0,3,6].map(i=>Array.from(axes.subarray(i,i+3)));
  }
  function viewBasis(view,axes){
    if(axes===world)return view;
    const project=v=>axes.map(a=>dot(a,v));
    return {r:project(view.r),u:project(view.u),f:project(view.f)};
  }
  return {world,calculate,viewBasis};
})();
