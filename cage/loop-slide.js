// The halves of a split support edge carry the same chart coordinates as
// the uncut rail. Keep their parameters when projecting the visible curve.
const LoopSlide=(()=>{
  function half(geometry,from,to){
    const indices=geometry.edges.get(Cage.key([from,to]));
    if(!indices)return [];
    return (from<to?indices:indices.slice().reverse()).map(i=>geometry.points[i]);
  }
  function rail(plan,index,t,geometry,project){
    const [a,b]=plan.rails[index],id=plan.vertex+index;
    const from=plan.base.verts[a],to=plan.base.verts[b];
    const mate=plan.railMates?.[index];
    if(geometry&&mate!==undefined){
      const knots=[[a,0],[id,t],[mate,1-t],[b,1]].sort((l,r)=>l[1]-r[1]),samples=[];
      for(let j=0;j<3;j++){
        const [lo,u]=knots[j],[hi,v]=knots[j+1],span=half(geometry,lo,hi);
        for(let i=j?1:0;i<span.length;i++)samples.push(span[i]?{p:project(span[i]),t:i===span.length-1?v:u+(v-u)*i/(span.length-1)}:null);
      }
      const center=samples.findIndex(p=>p?.t===t);
      if(center<0)return null;
      let low=center,high=center;
      while(low>0&&samples[low-1])low--;while(high+1<samples.length&&samples[high+1])high++;
      return high>low?{points:samples.slice(low,high+1),mid:center-low}:null;
    }
    const left=geometry?half(geometry,a,id):[from,from.map((value,j)=>value+(to[j]-value)*t)];
    const right=geometry?half(geometry,id,b):[left[1],plan.base.verts[b]];
    const center=left.length-1;
    if(!left[center]||!right[0])return null;
    const points=[];
    for(let i=center;i>=0&&left[i];i--)points.push({p:project(left[i]),t:t*i/center});
    points.reverse();
    for(let i=1;i<right.length&&right[i];i++)points.push({p:project(right[i]),t:t+(1-t)*i/(right.length-1)});
    const mid=points.findIndex(v=>v.t===t);
    if(mid<0||points.length<2)return null;
    return {points,mid};
  }
  const gripOffset=27;
  function choose(edit,geometry,v,visible,drag,blocked){
    const {plan,percent}=edit,t=percent/100,pixel=v.height/v.span;
    let best=null,score=-Infinity;
    for(let index=0;index<plan.rails.length;index++){
      if(drag&&index!==drag.track.index)continue;
      const shape=rail(plan,index,t,geometry,v.project);if(!shape)continue;
      const {points,mid}=shape,p=points[mid].p;
      const seen=visible(...p);
      if(!drag&&(p[0]<0||p[0]>v.width||p[1]<0||p[1]>v.height))continue;
      const lo=points[Math.max(0,mid-1)],hi=points[Math.min(points.length-1,mid+1)];
      const dx=hi.p[0]-lo.p[0],dy=hi.p[1]-lo.p[1],length=Math.hypot(dx,dy);
      const speed=length/(hi.t-lo.t),ratio=length/(Math.hypot(length,(hi.p[2]-lo.p[2])*pixel)||1);
      const depth=drag?drag.track.depth:speed<32||ratio<.17;
      const direction=depth?[0,-1]:length>.001?[dx/length,dy/length]:drag?.track.direction||[0,-1];
      // Keep the whole grip clear of the viewport border and floating tools.
      // Either side of the anchor works because a drag uses pointer deltas.
      const offset=drag?drag.track.offset:[gripOffset,-gripOffset].find(dist=>{
        const x=p[0]+dist*direction[0],y=p[1]+dist*direction[1],pad=24;
        return x>=pad&&x<=v.width-pad&&y>=pad&&y<=v.height-pad&&
          !blocked.some(r=>x+pad>r.left&&x-pad<r.right&&y+pad>r.top&&y-pad<r.bottom);
      });
      if(offset===undefined)continue;
      // Prefer a front-facing rail with enough screen travel. Favor the
      // selected seed when several such rails are at similar depths.
      const rank=(seen?10:0)+(depth?0:3)+p[2]/v.span+(index===0?.13:0);
      if(rank<=score)continue;
      score=rank;best={...shape,index,anchor:p,depth,direction,seen,offset};
    }
    return best;
  }
  function position(drag,x,y,last){
    const {track,start,percent}=drag,dx=x-start[0],dy=y-start[1];
    if(Math.hypot(dx,dy)<.5)return percent;
    if(track.depth)return clamp(percent-dy*100/150);
    const px=track.anchor[0]+dx,py=track.anchor[1]+dy;
    let result=percent,nearest=Infinity;
    for(let i=1;i<track.points.length;i++){
      const a=track.points[i-1],b=track.points[i],sx=b.p[0]-a.p[0],sy=b.p[1]-a.p[1];
      const u=Math.max(0,Math.min(1,((px-a.p[0])*sx+(py-a.p[1])*sy)/(sx*sx+sy*sy||1)));
      const t=a.t+u*(b.t-a.t);
      // Resolve coincident projections on a curved rail using continuity.
      const distance=Math.hypot(px-a.p[0]-u*sx,py-a.p[1]-u*sy)+Math.abs(t-last/100)*.2;
      if(distance<nearest){nearest=distance;result=100*t;}
    }
    return clamp(result);
  }
  function clamp(percent){return Math.max(1,Math.min(99,Math.round(percent*10)/10));}
  function draw(ink,button,track,percent,drag){
    button.hidden=!track;if(!track)return;
    const {anchor,points,mid,direction,depth,seen,offset}=track;
    const offsetDirection=drag?.track.direction||direction;
    const x=anchor[0]+offset*offsetDirection[0],y=anchor[1]+offset*offsetDirection[1];
    button.dataset.depth=String(depth);button.dataset.rail=String(track.index);
    button.dataset.occluded=String(!seen);
    button.style.left=x+'px';button.style.top=y+'px';
    button.style.setProperty('--angle',Math.atan2(direction[1],direction[0])+'rad');
    button.setAttribute('aria-valuenow',percent);button.setAttribute('aria-valuetext',percent+' percent');
    button.title=depth?'Slide loop in depth · drag up to increase':
      seen?'Drag along the rail to slide the loop':'Occluded loop rail · drag to slide';
    ink.save();ink.strokeStyle='#ffe3a0';ink.lineWidth=1.5;ink.lineCap='round';
    if(!seen||depth)ink.setLineDash([3,3]);
    ink.beginPath();
    if(depth){ink.moveTo(anchor[0],anchor[1]);ink.lineTo(x,y);}
    else for(const step of [-1,1]){
      let remaining=step*offset>0?40:12;
      ink.moveTo(anchor[0],anchor[1]);
      for(let i=mid+step;i>=0&&i<points.length&&remaining>0;i+=step){
        const a=points[i-step].p,b=points[i].p,dx=b[0]-a[0],dy=b[1]-a[1],len=Math.hypot(dx,dy),u=Math.min(1,remaining/(len||1));
        ink.lineTo(a[0]+u*dx,a[1]+u*dy);remaining-=len;
      }
    }
    ink.stroke();ink.restore();
  }
  return {choose,position,draw};
})();
