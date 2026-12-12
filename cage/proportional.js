// Both modes measure the gesture’s initial cage. Radius changes reuse those distances.
const Proportional=(()=>{
  function measure(model,ids,wasm,mode='surface',pivot=null){
    const selected=new Set(ids),n=model.verts.length,c=model.cells.length,length=4*n+8*c;
    const ptr=wasm.falloff_input(length),data=new Float64Array(wasm.memory.buffer,ptr,length);
    model.verts.forEach((p,i)=>{data.set(p,4*i);data[4*i+3]=Number(selected.has(i));});
    model.cells.forEach((cell,i)=>data.set(cell,4*n+8*i));
    const metric=mode==='volume'?1:0,freeform=Number(model.freeform===true);
    const measured=pivot?wasm.measure_bend_radius(n,c,metric,...pivot,freeform):wasm.measure_proportional(n,c,metric,freeform);
    if(!measured)return null;
    const out=new Float64Array(wasm.memory.buffer,ptr,n+1);
    return {distances:out.slice(1),suggested:out[0]};
  }
  function influence(plan,radius,wasm){
    const ptr=wasm.falloff_input(plan.distances.length);
    const data=new Float64Array(wasm.memory.buffer,ptr,plan.distances.length);
    data.set(plan.distances);
    if(!wasm.falloff_weights(radius))return null;
    const weights=data.slice(),affected=[];
    for(let i=0;i<weights.length;i++)if(weights[i]>0)affected.push(i);
    return {plan,weights,affected,radius};
  }
  // Compose into the shaded frame so the material, coverage and picking depth
  // are identical with the cage shown, hidden or drawn off the surface.
  function heatMap(wasm,ctx){
    let frame,baseReady=false,geometry,lastWeights,showing=false;
    let projected=new Float32Array(0);
    function storeBase(ptr){
      const count=frame.cols*frame.rows,base=wasm.heat_base(count);
      const bytes=new Uint8Array(wasm.memory.buffer,base,count*4);
      if(ptr!==undefined)bytes.set(new Uint8Array(wasm.memory.buffer,ptr,bytes.length));
      else bytes.set(ctx.getImageData(0,0,frame.cols,frame.rows).data);
      new Float32Array(wasm.memory.buffer,wasm.heat_depth(),count).set(frame.depth);
      baseReady=true;
    }
    function present(next,ptr,active){
      frame=next;baseReady=false;geometry=null;lastWeights=null;showing=false;
      if(active)storeBase(ptr);
    }
    function blit(ptr){
      const pixels=new Uint8ClampedArray(wasm.memory.buffer,ptr,frame.cols*frame.rows*4);
      ctx.putImageData(new ImageData(pixels,frame.cols,frame.rows),0,0);
    }
    function paint(next,cage,faces,weights){
      if(!frame||frame!==next)return;
      if(!weights){
        if(showing)blit(wasm.heat_base(frame.cols*frame.rows));
        showing=false;lastWeights=null;return;
      }
      // A radius can change several times before reaching the next control.
      // The shaded pixels are still valid for the same geometry and weights.
      if(geometry===cage&&lastWeights&&(lastWeights===weights||
          lastWeights.length===weights.length&&weights.every((value,i)=>value===lastWeights[i]))){
        lastWeights=weights;return;
      }
      if(!baseReady)storeBase();
      const {n}=cage,stride=n+1,count=faces.length*stride*stride;
      const ptr=wasm.heat_charts(count);
      if(!ptr)return;
      const data=new Float32Array(wasm.memory.buffer,ptr,count*4);
      const sameGeometry=geometry===cage;
      if(!sameGeometry){
        // Project each shared chart sample once per camera and displayed field.
        const anchors=cage.materialPoints||cage.points;
        if(projected.length!==3*anchors.length)projected=new Float32Array(3*anchors.length);
        for(let i=0;i<anchors.length;i++){
          const p=anchors[i],at=i*3;
          if(p){
            const [x,y,z]=frame.project(p);
            projected[at]=x*frame.cols/frame.width;
            projected[at+1]=y*frame.rows/frame.height;projected[at+2]=z;
          }else{
            projected[at]=0;projected[at+1]=0;projected[at+2]=NaN;
          }
        }
        let at=0;
        for(const face of faces){
          const key=Cage.key(face.ids),grid=cage.orientedFaces?.get(key)||cage.faces.get(key);
          for(const id of grid){
            const src=id*3;
            data[at]=projected[src];data[at+1]=projected[src+1];data[at+2]=projected[src+2];at+=4;
          }
        }
        geometry=cage;
      }
      let at=3;
      for(const {ids} of faces){
        // A reversed shell uses a transposed grid for front-face visibility.
        const flipped=cage.orientedFaces?.has(Cage.key(ids));
        const a=weights[ids[0]],b=weights[ids[flipped?3:1]],c=weights[ids[2]],d=weights[ids[flipped?1:3]];
        for(let y=0;y<=n;y++){
          const v=y/n,left=a+(d-a)*v,right=b+(c-b)*v;
          for(let x=0;x<=n;x++){data[at]=left+(right-left)*(x/n);at+=4;}
        }
      }
      const shade=sameGeometry?wasm.reweight_heat:wasm.shade_heat;
      const out=shade(frame.cols,frame.rows,frame.span/frame.rows,n);
      if(out){blit(out);showing=true;lastWeights=weights;}
    }
    return {present,paint};
  }
  return {measure,influence,heatMap};
})();
