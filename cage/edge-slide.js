// Pointer motion uses the projected, seated cage from the start of the edit.
// The authored controls move in f64 along the corresponding native rails.
const EdgeSlideTool=(()=>{
  function plan(wasm,base,selection,pins=base.pins,allowCrossing=false){
    const n=base.verts.length,c=base.cells.length,s=selection.length,len=3*n+8*c+2*s;
    const ptr=wasm.edge_slide_input(len),input=new Float64Array(wasm.memory.buffer,ptr,len);
    let offset=0;
    for(const row of [...base.verts,...base.cells,...selection.map(e=>e.ids)]){input.set(row,offset);offset+=row.length;}
    function error(){return Error(new TextDecoder().decode(new Uint8Array(wasm.memory.buffer,wasm.edge_slide_error_ptr(),wasm.edge_slide_error_len())));}
    const count=wasm.plan_edge_slide(n,c,s);
    if(!count)throw error();
    const data=new Float64Array(wasm.memory.buffer,ptr,count*3);
    const rails=Array.from({length:count},(_,i)=>Array.from(data.subarray(3*i,3*i+3)));
    const moving=pins?.length?rails.filter(([,id])=>!pins.includes(id)):rails;
    if(!moving.length)throw Error('Unpin a selected control to slide it.');
    function at(percent){
      if(!wasm.position_edge_slide(percent/100,allowCrossing))throw error();
      if(!percent)return base;
      const result=new Float64Array(wasm.memory.buffer,ptr,n*3),verts=base.verts.slice();
      for(const [,id] of moving)verts[id]=Array.from(result.subarray(id*3,id*3+3));
      if(moving.length!==rails.length)Cage.validateCells({verts},base.cells,allowCrossing);
      const candidate={...base,verts};delete candidate.frozen;
      if(allowCrossing)candidate.freeform=true;
      return candidate;
    }
    return {rails:moving,at};
  }
  function pathPoints(from,to,geometry,base,project){
    if(!geometry)return [project(base.verts[from]),project(base.verts[to])];
    const ids=geometry.edges.get(Cage.key([from,to]));if(!ids)return [];
    return (from<to?ids:ids.slice().reverse()).map(i=>geometry.points[i]&&project(geometry.points[i]));
  }
  function clearOfTools(view){
    const bounds=view.getBoundingClientRect();
    const blocked=[...view.ownerDocument.querySelectorAll('#view-axis,#view-menu,#component-tools,#transform-hud:not([hidden])')].map(el=>el.getBoundingClientRect());
    return (p,pad)=>{
      const x=bounds.left+p[0],y=bounds.top+p[1];
      return x>=Math.max(0,bounds.left)+pad&&x<=Math.min(innerWidth,bounds.right)-pad&&
        y>=Math.max(0,bounds.top)+pad&&y<=Math.min(innerHeight,bounds.bottom)-pad&&
        !blocked.some(r=>x+pad>r.left&&x-pad<r.right&&y+pad>r.top&&y-pad<r.bottom);
    };
  }
  function signPoint(trace,visible,clear,other){
    let best=null,error=Infinity;
    const count=Math.max(8,trace.length-1);
    for(let i=1;i<=count;i++){
      const part=i/count,index=part*(trace.length-1),lo=Math.floor(index);
      const a=trace[lo],b=trace[Math.ceil(index)];
      if(!a||!b)continue;
      const p=lo===index?a:a.map((value,j)=>value+(b[j]-value)*(index-lo));
      if(!p||!visible(...p)||!clear(p,8)||Math.hypot(p[0]-trace[0][0],p[1]-trace[0][1])<14)continue;
      if(other&&Math.hypot(p[0]-other[0],p[1]-other[1])<16)continue;
      const distance=Math.abs(part-.64);
      if(distance<error){best=p;error=distance;}
    }
    return best;
  }
  function tracks(rails,geometry,base,project,visible,view){
    const choices=[],clear=clearOfTools(view);
    for(const rail of rails){
      const [minus,id,plus]=rail;
      const sides=[minus,plus].map(to=>pathPoints(id,to,geometry,base,project));
      const p=sides[0][0];if(!p||!sides[1][0])continue;
      const halves=sides.map(side=>{
        const points=[];
        for(let j=0;j<side.length&&side[j];j++)points.push({p:side[j],t:j/(side.length-1)});
        return points;
      });
      const ends=halves.map(side=>side.at(-1));
      const vectors=ends.map(({p:q})=>[q[0]-p[0],q[1]-p[1]]);
      const lengths=vectors.map(v=>Math.hypot(...v));
      const depth=Math.min(...lengths)<14||vectors[0].reduce((sum,x,j)=>sum+x*vectors[1][j],0)>.65*lengths[0]*lengths[1];
      const seen=visible(...p)&&p[0]>=0&&p[1]>=0&&p[0]<=view.clientWidth&&p[1]<=view.clientHeight;
      const signs=sides.map(side=>signPoint(side,visible,clear)).filter(Boolean).length;
      choices.push({rail,p,halves,depth,seen,clear:clear(p,9),exposed:clear(p,0),signs});
    }
    return choices;
  }
  function choose(choices,pointer,active){
    // If all handles are close to the palette, keep an exposed center
    // grabbable before considering the active edge or the direction labels.
    const score=t=>(t.seen?0:1e6)+(t.clear?0:1e5)+(t.exposed?0:1e4)+(2-t.signs)*24+(t.depth?48:0)+
      (pointer?Math.hypot(t.p[0]-pointer[0],t.p[1]-pointer[1]):0)+(active.includes(t.rail[1])?0:8)-t.p[2]*.01;
    return choices.reduce((best,t)=>!best||score(t)<score(best)?t:best,null);
  }
  function amount(track,start,current,previous,allowCrossing=false){
    const [dx,dy]=current.map((v,j)=>v-start[j]);
    let value=0;
    if(!track||track.depth||!track.seen){value=-dy*100/150;}
    else{
      const [x,y]=[track.p[0]+dx,track.p[1]+dy];let best=Infinity;
      for(const [side,points] of track.halves.entries())for(let j=1;j<points.length;j++){
        const a=points[j-1],b=points[j],sx=b.p[0]-a.p[0],sy=b.p[1]-a.p[1];
        // Continue only the last visible segment beyond a complete rail.
        // A short foreshortened tip should never fling the edge off screen.
        const along=((x-a.p[0])*sx+(y-a.p[1])*sy)/(sx*sx+sy*sy||1);
        const u=allowCrossing&&b.t===1&&along>1?
          1+(along-1)*Math.min(1,Math.hypot(sx,sy)/(32*(b.t-a.t))):Math.max(0,Math.min(1,along));
        const percent=(side?100:-100)*(a.t+u*(b.t-a.t));
        const score=Math.hypot(x-a.p[0]-u*sx,y-a.p[1]-u*sy)+Math.abs(percent-previous)*.001;
        if(score<best){best=score;value=percent;}
      }
    }
    const percent=Math.round(value*10)/10;
    return allowCrossing?percent:Math.max(-99,Math.min(99,percent));
  }
  function paint(ink,rail,geometry,surface,model,project,view,edges){
    if(!rail)return;
    const [minus,id,plus]=rail,clear=clearOfTools(view),visible=surface?.visible||(()=>true);
    ink.save();ink.lineCap='round';ink.lineJoin='round';
    if(edges){
      const selected=new Path2D();
      for(const {ids} of edges){
        if(surface){const curve=surface.curves.get(Cage.key(ids));if(curve)selected.addPath(curve.path);}
        else{const [a,b]=ids.map(i=>project(model.verts[i]));selected.moveTo(a[0],a[1]);selected.lineTo(b[0],b[1]);}
      }
      ink.setLineDash([]);ink.lineWidth=2.4;ink.strokeStyle='#82f2cd';ink.stroke(selected);
    }
    let previous=null;
    for(const [j,to] of [minus,plus].entries()){
      const path=new Path2D(),k=Cage.key([id,to]);
      if(surface){const curve=surface.curves.get(k);if(!curve)continue;path.addPath(curve.path);}
      else {const [a,b]=pathPoints(id,to,null,model,project);path.moveTo(a[0],a[1]);path.lineTo(b[0],b[1]);}
      ink.setLineDash(j?[]:[4,3]);ink.lineWidth=2.5;ink.strokeStyle=j?'#ffdb88':'#ffc69a';ink.stroke(path);
      const trace=pathPoints(id,to,geometry,model,project);
      // Mark direction once per rail, on a visible part of the seated curve.
      const p=trace[0]&&signPoint(trace,visible,clear,previous);
      if(p){
        previous=p;
        ink.setLineDash([]);ink.beginPath();ink.arc(p[0],p[1],6.5,0,Math.PI*2);ink.fillStyle='#30291f';ink.fill();
        ink.font='bold 11px sans-serif';ink.textAlign='center';ink.textBaseline='middle';ink.fillStyle='#ffdf9d';ink.fillText(j?'+':'−',p[0],p[1]+.6);
      }
    }
    ink.restore();
  }
  return {plan,tracks,choose,amount,paint};
})();
