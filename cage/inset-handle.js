// The inset width is measured across its new collar. Its two endpoints and
// intermediate chart samples follow the same seated cage used for selection.
const InsetHandle=(()=>{
  function rails(sources,caps,top,active){
    const borders=new Map();
    sources.forEach((face,i)=>face.ids.forEach((a,j)=>{
      const b=face.ids[(j+1)%4],outer=Cage.key([a,b]);
      if(borders.has(outer)){borders.set(outer,null);return;}
      const inner=[caps[i].ids[j],caps[i].ids[(j+1)%4]];
      borders.set(outer,{id:outer,outer:[a,b],inner,preferred:i===active});
    }));
    const result=[];
    for(const rail of borders.values()){
      if(!rail)continue;
      const wall=top.all.get(Cage.key([...rail.outer,...rail.inner]));
      if(wall?.count!==1)continue;
      const outer=Cage.key(rail.outer);
      const side=wall.ids.findIndex((id,k)=>Cage.key([id,wall.ids[(k+1)%4]])===outer);
      if(side>=0)result.push({...rail,wall:Cage.key(wall.ids),side});
    }
    return result;
  }
  function ribbon(rail,geometry,verts){
    if(!geometry)return [rail.outer,rail.inner].map(ids=>Cage.mean(ids.map(i=>verts[i])));
    const grid=geometry.faces.get(rail.wall),n=geometry.n,mid=n>>1;
    if(!grid)return [];
    const line=[];
    for(let j=0;j<=n;j++){
      let u=mid,v=mid;
      switch(rail.side){case 0:v=j;break;case 1:u=n-j;break;case 2:v=n-j;break;case 3:u=j;break;}
      line.push(geometry.points[grid[v*(n+1)+u]]);
    }
    return line;
  }
  function choose(edit,geometry,verts,view,visible,blocked,track){
    let best=null;
    for(const [index,rail] of edit.rails.entries()){
      if(track&&track.id!==rail.id)continue;
      const path=ribbon(rail,geometry,verts).map(p=>p&&view.project(p));
      const outer=path[0],inner=path.at(-1);
      if(!outer||!inner||(!track&&!visible(...inner)))continue;
      if(!track&&blocked.some(r=>inner[0]>=r.left&&inner[0]<=r.right&&inner[1]>=r.top&&inner[1]<=r.bottom))continue;
      const dx=inner[0]-outer[0],dy=inner[1]-outer[1],len=Math.hypot(dx,dy);
      // A narrow collar can cover only a few pixels in a clear front view.
      // Use its projected travel per percent to detect a foreshortened rail.
      const depth=track?.depth??(len/(edit.amount/100)<23);
      const dir=track?.dir||(depth?[0,-1]:[dx/len,dy/len]);
      let offset=track?.offset;
      if(!offset){
        // Leave the grip on the cap side. Try the opposite side or either
        // tangent when a toolbar, viewport edge or neighboring grip intervenes.
        const candidates=[dir,[-dir[0],-dir[1]],[-dir[1],dir[0]],[dir[1],-dir[0]]];
        offset=candidates.map(v=>v.map(x=>x*22)).find(([x,y])=>{
          const a=inner[0]+x,b=inner[1]+y,pad=20;
          return a>=pad&&a<=view.width-pad&&b>=pad&&b<=view.height-pad&&
            !blocked.some(r=>a+pad>r.left&&a-pad<r.right&&b+pad>r.top&&b-pad<r.bottom);
        });
        if(!offset)continue;
      }
      const score=(depth?0:3)+Math.min(1,len/50)+(rail.preferred ? .45 : 0)+inner[2]/view.span;
      // Keep perimeter order when the screen lengths and depths are nearly
      // equal. Projection noise on a square should not move the grip to
      // another side when the inspector width changes or a drag ends.
      if(!best||score>best.score+.01)best={id:rail.id,index,inner,path,dir,depth,offset,score,perPercent:depth?1.5:len/edit.amount};
    }
    return best;
  }
  function draw(ctx,button,track,amount,visible){
    button.hidden=!track;
    if(!track)return;
    const {inner,dir,offset,path,depth}=track;
    button.style.left=inner[0]+offset[0]+'px';button.style.top=inner[1]+offset[1]+'px';
    button.style.setProperty('--angle',Math.atan2(dir[1],dir[0])+'rad');
    button.setAttribute('aria-valuenow',amount);button.setAttribute('aria-valuetext',amount+' percent');
    button.title=depth?'Inset width · drag up to increase':'Drag across the collar to adjust the inset width';
    ctx.save();ctx.lineCap='round';ctx.beginPath();
    for(let i=1;i<path.length;i++){
      const a=path[i-1],b=path[i];
      if(!a||!b||!visible(...a)||!visible(...b))continue;
      ctx.moveTo(a[0],a[1]);ctx.lineTo(b[0],b[1]);
    }
    ctx.moveTo(inner[0],inner[1]);ctx.lineTo(inner[0]+offset[0],inner[1]+offset[1]);
    if(path[0]&&visible(...path[0])){
      const [x,y]=path[0];ctx.moveTo(x-3*dir[1],y+3*dir[0]);ctx.lineTo(x+3*dir[1],y-3*dir[0]);
    }
    ctx.lineWidth=3;ctx.strokeStyle='#293230';ctx.stroke();
    ctx.lineWidth=1.25;ctx.strokeStyle='#ffe3a0';ctx.stroke();ctx.restore();
  }
  function placeWidth(plan,prior,requested,clip,limits){
    const amount=clip?Math.max(limits.low,Math.min(limits.high,requested)):requested;
    if(amount===prior)return {amount};
    try{return {amount,preview:plan.preview(amount/100)};}
    catch(error){
      if(!clip||prior===undefined)throw error;
    }
    // Find the last valid tenth-percent between the previous pose and the
    // pointer. Some sheared cages reach their limit sooner than a square.
    const start=Math.round(prior*10),end=Math.round(amount*10);
    let good=start,bad=end,preview;
    while(Math.abs(good-bad)>1){
      const mid=Math.trunc((good+bad)/2);
      if(plan.accepts(mid/1000))good=mid;else bad=mid;
    }
    if(good!==start){
      try{preview=plan.preview(good/1000);}
      catch{
        // Inherited chart validation can stop before the lattice limit.
        bad=good;good=start;
        while(Math.abs(good-bad)>1){
          const mid=Math.trunc((good+bad)/2);
          try{preview=plan.preview(mid/1000);good=mid;}catch{bad=mid;}
        }
      }
    }
    if(end>start)limits.high=good/10;else limits.low=good/10;
    return {amount:good/10,preview};
  }
  return {rails,choose,draw,placeWidth};
})();
