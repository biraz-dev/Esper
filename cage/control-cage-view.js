// Project the outer cage once for the displayed camera. Hover, picking and
// the wire drawing all use the same projected controls and face diagonals.
function projectControlCage(model,top,view){
  const points=model.verts.map(view.project);
  const front=new Set();
  const faces=top.surface.map(item=>{
    const [a,b,c,d]=item.ids.map(id=>points[id]);
    const facing=(c[0]-a[0])*(d[1]-b[1])-(c[1]-a[1])*(d[0]-b[0])<0;
    if(facing)item.ids.forEach((id,i)=>front.add(Cage.key([id,item.ids[(i+1)%4]])));
    return {item,a,b,c,d,facing,left:Math.min(a[0],b[0],c[0],d[0]),right:Math.max(a[0],b[0],c[0],d[0]),
      top:Math.min(a[1],b[1],c[1],d[1]),bottom:Math.max(a[1],b[1],c[1],d[1])};
  });
  const vertices=[...new Set(top.surface.flatMap(f=>f.ids))].map(id=>({ids:[id]}));
  const edges=top.edges.map(item=>{
    const id=Cage.key(item.ids),a=points[item.ids[0]],b=points[item.ids[1]];
    const dx=b[0]-a[0],dy=b[1]-a[1];
    return {item,id,a,b,dx,dy,length2:dx*dx+dy*dy,front:front.has(id)};
  });
  function triangleDepth(x,y,a,b,c){
    const ux=b[0]-a[0],uy=b[1]-a[1],vx=c[0]-a[0],vy=c[1]-a[1];
    const det=ux*vy-uy*vx;
    if(Math.abs(det)<1e-8)return -Infinity;
    const dx=x-a[0],dy=y-a[1],u=(dx*vy-dy*vx)/det,v=(ux*dy-uy*dx)/det;
    if(u<0||v<0||u+v>1)return -Infinity;
    return a[2]+u*(b[2]-a[2])+v*(c[2]-a[2]);
  }
  function pick(mode,x,y,excludedCells){
    let hit=null,best=Infinity;
    if(mode==='face'){
      for(const f of faces){
        if(excludedCells&&(!f.facing||excludedCells.has(f.item.ci)))continue;
        if(x<f.left||x>f.right||y<f.top||y>f.bottom)continue;
        const score=-Math.max(triangleDepth(x,y,f.a,f.b,f.c),triangleDepth(x,y,f.a,f.c,f.d));
        if(score<best){hit=f.item;best=score;}
      }
    }else{
      const depthWeight=.05/view.span;
      const consider=(item,dx,dy,z)=>{
        const d=dx*dx+dy*dy;
        if(d>=121)return;
        const score=Math.sqrt(d)-z*depthWeight;
        if(score<best){hit=item;best=score;}
      };
      if(mode==='vertex')for(const item of vertices){
        const p=points[item.ids[0]];consider(item,x-p[0],y-p[1],p[2]);
      }
      else for(const e of edges){
        const dx=x-e.a[0],dy=y-e.a[1];
        const t=Math.max(0,Math.min(1,(dx*e.dx+dy*e.dy)/(e.length2||1)));
        consider(e.item,dx-t*e.dx,dy-t*e.dy,e.a[2]+t*(e.b[2]-e.a[2]));
      }
    }
    return hit;
  }
  return {points,edges,vertices,pick};
}
