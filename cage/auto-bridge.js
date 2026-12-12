// Reuse topology while the pointer moves. The paired proximity test reads
// only selected controls; discovering or seating a receiver uses the cage.
const AutoBridge=(()=>{
  let kernel,current,search;
  function setKernel(wasm){kernel=wasm;current=null;search=null;}

  function topologyInput(model,items){
    const c=model.cells.length,size=8*c+2*items.length;
    const ptr=kernel.auto_bridge_input(size);
    if(!ptr)throw Error('The cage exceeds the Auto Bridge size limit.');
    const input=new Float64Array(kernel.memory.buffer,ptr,size);
    model.cells.forEach((cell,i)=>input.set(cell,8*i));
    items.forEach(({ci,fi},i)=>{input[8*c+2*i]=ci;input[8*c+2*i+1]=fi;});
    return ptr;
  }

  function selection(model,items,active){
    if(items.length<2)return null;
    const index=items.findIndex(f=>f.ci===active?.ci&&f.fi===active?.fi);
    if(index<0)throw Error('Choose a face on the patch to move.');
    const n=model.verts.length,c=model.cells.length,s=items.length;
    const ptr=topologyInput(model,items);
    current=null;
    const result=kernel.auto_bridge_begin(n,c,s,index);
    if(result<0)return null;
    if(result)throw Error({
      1:'Select distinct exterior faces for Auto Bridge.',
      2:'The two Auto Bridge patches must have separate cells and corners.',
      6:'This cage has invalid controls for Auto Bridge.',
      7:'Auto Bridge needs exactly two edge-connected face islands.',
      8:'Select the same number of faces on both Auto Bridge islands.',
      9:'The Auto Bridge islands need matching quad layouts.',
    }[result]||'Could not prepare the selected faces for Auto Bridge.');
    const mask=new Float64Array(kernel.memory.buffer,ptr,s),source=[],target=[];
    items.forEach((f,i)=>(mask[i]?source:target).push(f));
    const ids=[...new Set(items.flatMap(f=>f.ids))];
    current={cells:model.cells,n,source,target,ids};
    return {source,target};
  }

  function writePose(model,source,target,allControls=false){
    if(!source.length||source.length!==target.length)return 0;
    if(current?.cells!==model.cells||current.n!==model.verts.length||
        current.source!==source||current.target!==target){
      // A different selection can be inspected between two samples. Restore
      // this specific pairing before reading the native plan again.
      const pair=selection(model,[...source,...target],source[0]);
      if(!pair||pair.source.length!==source.length||pair.source.some((f,i)=>f!==source[i]))return 0;
      current.source=source;current.target=target;
    }
    const size=3*current.n,ptr=kernel.auto_bridge_input(size);
    const points=new Float64Array(kernel.memory.buffer,ptr,size);
    if(allControls)model.verts.forEach((p,id)=>points.set(p,3*id));
    else for(const id of current.ids)points.set(model.verts[id],3*id);
    return ptr;
  }
  function proximity(model,source,target,latched=false){
    return !!writePose(model,source,target)&&!!kernel.auto_bridge_near(latched);
  }
  function dock(model,source,target){
    const ptr=writePose(model,source,target,true);
    if(!ptr)return null;
    const count=kernel.auto_bridge_dock(source[0].ci,source[0].fi);
    if(count===-10)throw Error('Another cell occupies the gap between these faces.');
    if(count<0)throw Error('The selected cage faces cannot be seated.');
    if(!count)return null;
    const result=new Float64Array(kernel.memory.buffer,ptr,2*count);
    return Array.from({length:count},(_,i)=>[result[2*i],result[2*i+1]]);
  }

  function find(model,top,source,seeds,shift,expected=[],latched=[]){
    if(!source.length)return null;
    const n=model.verts.length;
    if(search?.cells!==model.cells||search.source!==source||search.n!==n){
      topologyInput(model,source);
      search=null;
      const error=kernel.auto_bridge_search_begin(n,model.cells.length,source.length);
      if(error)throw Error(error===7?'Drag one connected face patch onto the receiving surface.':
        'Choose exterior faces on one connected patch to bridge.');
      search={cells:model.cells,source,n,bySide:new Map(top.surface.map(f=>[6*f.ci+f.fi,f])),target:[]};
    }
    const hits=new Set(seeds.map(f=>search.bySide.get(6*f.ci+f.fi)).filter(Boolean));
    if(!hits.size)return null;
    const size=3*n+2*(hits.size+expected.length+latched.length),ptr=kernel.auto_bridge_input(size);
    if(!ptr)return null;
    const data=new Float64Array(kernel.memory.buffer,ptr,size);
    model.verts.forEach((p,id)=>data.set(p,3*id));
    let at=3*n;
    for(const patch of [hits,expected,latched])for(const {ci,fi} of patch){data[at++]=ci;data[at++]=fi;}
    const count=shift?kernel.auto_bridge_drop(n,hits.size,expected.length,latched.length,...shift,model.freeform===true):
      kernel.auto_bridge_targets(n,hits.size);
    if(count<0)throw Error('The moving and receiving patches are incompatible.');
    if(!count)return null;
    const out=new Float64Array(kernel.memory.buffer,ptr,count+Number(!!shift)),ids=shift?out.subarray(1):out;
    if(count!==search.target.length||ids.some((id,i)=>search.bySide.get(id)!==search.target[i])){
      search.target=Array.from(ids,id=>search.bySide.get(id));
    }
    return shift?{source,target:search.target,fraction:out[0]}:{source,target:search.target};
  }
  function targets(model,top,source,seeds){
    const found=find(model,top,source,seeds);
    return found?[found]:[];
  }
  function dropTarget(base,top,source,seeds,shift,expectedTarget=null,latchedTarget=null){
    return find(base,top,source,seeds,shift,expectedTarget?.target||expectedTarget||[],latchedTarget?.target||latchedTarget||[]);
  }

  // A grab can start at a corner, on a rounded chart or several dozen pixels
  // out on a handle. Look for receivers near the moving quad itself. Only one
  // source quad is needed to seed a complete connected patch in the kernel.
  function approach(base,top,source,active,expected){
    const {verts}=base,{add,mean,dot,normal,length}=Cage;
    const anchor=source.includes(active)?active:source[0],origin=verts[anchor.ids[0]];
    const corners=new Set(source.flatMap(f=>f.ids)),owners=new Set(source.map(f=>f.ci));
    function faceFrame(face){
      const p=face.ids.map(id=>add(verts[id],origin,-1));
      const edge=Math.min(...p.map((v,i)=>length(add(v,p[(i+1)%4],-1))));
      return {center:mean(p),normal:normal(p),edge};
    }
    const a=faceFrame(anchor),targets=[];
    for(const face of expected||top.surface){
      if(owners.has(face.ci)||face.ids.some(id=>corners.has(id)))continue;
      const b=faceFrame(face);
      if(dot(a.normal,b.normal)>-.749)continue;
      const gap=add(b.center,a.center,-1),edge=Math.min(a.edge,b.edge);
      if(edge>0&&dot(gap,a.normal)>0&&dot(gap,b.normal)<0)targets.push({face,gap,edge});
    }
    return (shift,viewNormal)=>{
      const hits=[],assist=[];
      for(const {face,gap,edge} of targets){
        const x=gap[0]-shift[0],y=gap[1]-shift[1],z=gap[2]-shift[2];
        const distance2=x*x+y*y+z*z;
        if(distance2>edge*edge||distance2>=dot(gap,gap))continue;
        const depth=x*a.normal[0]+y*a.normal[1]+z*a.normal[2];
        if(depth>=-.15*edge&&depth<=.37*edge&&distance2<=(.49*edge)**2)hits.push(face);
        // Free grabs have no depth handle. If the drag is aimed across a
        // foreshortened gap, match its depth along the viewing ray. Keep the
        // projection unchanged and leave all constrained drags on their axes.
        if(!viewNormal)continue;
        const dz=dot(gap,viewNormal),span2=dot(gap,gap)-dz*dz;
        if(Math.abs(dz)>.56*edge||span2<(.18*edge)**2)continue;
        const along=dot(shift,gap)/span2;
        if(along<=0||along>1+.55*edge/Math.sqrt(span2))continue;
        const side2=dot(shift,shift)-along*along*span2;
        if(side2>(.22*edge)**2)continue;
        const adjusted=add(shift,viewNormal,dz*along);
        const left=add(gap,adjusted,-1),remaining=dot(left,a.normal);
        if(remaining>=-.55*edge&&remaining<=.37*edge&&dot(left,left)<=(.60*edge)**2){
          // A rounded cap can pass the target before the pointer arrives.
          // Clip that overrun at the crossing, without extending depth reach.
          const stop=Math.abs(dz*along)>.56*edge;
          assist.push({face,shift:stop?adjusted.map(x=>x/along):adjusted});
        }
      }
      return {hits,assist:assist.length===1?assist[0]:null};
    };
  }
  return {setKernel,selection,proximity,dock,targets,dropTarget,approach};
})();
