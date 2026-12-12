// View-dependent cache. All three selection modes use the same sampled surface
// and the depth returned by the SDF renderer for the current camera.
function projectSurfaceCage(cage, top, project, frame) {
  const {width,height,cols,rows,span,depth}=frame;
  const sx=cols/width,sy=rows/height,pixel=span/rows;
  const depthBand=2*pixel,ownershipBand=2*Math.min(pixel,span/height);
  const pts=cage.points.map(p=>p&&project(p));
  const faces=top.surface, faceIndex=new Map(faces.map((f,i)=>[Cage.key(f.ids),i]));
  // Only rasterize tiles requested by a pick or a face highlight. Camera
  // motion in edge and vertex modes does not need any face pixels at all.
  const tileSize=32,tileCols=Math.ceil(cols/tileSize);
  const tiles=new Map(),triangles=[],fills=new Map(),faceBounds=[];
  let indexed=false,nearestDepth,offsets;
  function indexTriangle(fi,ia,ib,ic){
    const a=pts[ia],b=pts[ib],c=pts[ic];
    if(!a||!b||!c)return;
    const ux=b[0]-a[0],uy=b[1]-a[1],vx=c[0]-a[0],vy=c[1]-a[1];
    const det=ux*vy-uy*vx;
    if(det>=-1e-8)return;
    const x0=Math.max(0,Math.floor(Math.min(a[0],b[0],c[0])*sx));
    const x1=Math.min(cols-1,Math.floor(Math.max(a[0],b[0],c[0])*sx));
    const y0=Math.max(0,Math.floor(Math.min(a[1],b[1],c[1])*sy));
    const y1=Math.min(rows-1,Math.floor(Math.max(a[1],b[1],c[1])*sy));
    if(x1<x0||y1<y0)return;
    const dzdu=b[2]-a[2],dzdv=c[2]-a[2];
    const slope=Math.abs((dzdu*vy-dzdv*uy)/det/sx)+Math.abs((dzdv*ux-dzdu*vx)/det/sy);
    const tol=depthBand+Math.min(slope,span*.008);
    let burial=null;
    if(offsets){
      const a=offsets[ia],b=offsets[ib],c=offsets[ic];
      if(a||b||c)burial=[a,b-a,c-a];
    }
    const ti=triangles.push({fi,ia,ib,ic,a,ux,uy,vx,vy,det,dzdu,dzdv,burial,tol,x0,x1,y0,y1})-1;
    const bounds=faceBounds[fi];
    bounds[0]=Math.min(bounds[0],x0);bounds[1]=Math.min(bounds[1],y0);
    bounds[2]=Math.max(bounds[2],x1);bounds[3]=Math.max(bounds[3],y1);
    for(let ty=y0>>5;ty<=y1>>5;ty++)for(let tx=x0>>5;tx<=x1>>5;tx++){
      const id=ty*tileCols+tx;
      let tile=tiles.get(id);
      if(!tile){tile={list:[]};tiles.set(id,tile);}
      tile.list.push(ti);
    }
  }
  function indexFaces(){
    if(indexed)return;
    indexed=true;
    if(cage.materialPoints&&cage.materialPoints!==cage.points){
      offsets=cage.materialPoints.map((p,i)=>{
        const q=cage.points[i];
        return !p||!q||p===q?0:Math.hypot(p[0]-q[0],p[1]-q[1],p[2]-q[2]);
      });
    }
    const n=cage.n;
    for(let fi=0;fi<faces.length;fi++){
      faceBounds.push([cols,rows,-1,-1]);
      const key=Cage.key(faces[fi].ids),grid=cage.orientedFaces?.get(key)||cage.faces.get(key);
      if(!grid)continue;
      for(let y=0;y<n;y++)for(let x=0;x<n;x++){
        const j=y*(n+1)+x,a=grid[j],b=grid[j+1],c=grid[j+n+2],d=grid[j+n+1];
        indexTriangle(fi,a,b,c);indexTriangle(fi,a,c,d);
      }
    }
    offsets=null;
  }
  function faceDepth(z,front,burial,u,v){
    // A buried sheet can project its wire onto another face. Rank its
    // seated triangle by the distance back to its material sheet. At a
    // grazing angle the triangle can cross in front of the rendered SDF.
    // Keep its two-pixel allowance stable when the preview downsamples.
    return Math.min(z,front+ownershipBand)-(burial[0]+u*burial[1]+v*burial[2]);
  }
  function rasterTile(tx,ty){
    const tile=tiles.get(ty*tileCols+tx);
    if(!tile||tile.hits)return tile;
    // Highlight and marquee need only the winning face. Pointer picks
    // retain the full triangle list for their exact barycentric anchors.
    const hits=new Int16Array(tileSize*tileSize).fill(-1);
    nearestDepth??=new Float32Array(tileSize*tileSize);
    const best=nearestDepth.fill(-Infinity);
    const left=tx*tileSize,top=ty*tileSize;
    for(const ti of tile.list){
      const t=triangles[ti];
      const x0=Math.max(left,t.x0),x1=Math.min(left+tileSize-1,t.x1);
      const y0=Math.max(top,t.y0),y1=Math.min(top+tileSize-1,t.y1);
      for(let y=y0;y<=y1;y++){
        const dy=(y+.5)/sy-t.a[1],row=(y-top)*tileSize-left,depthRow=y*cols;
        for(let x=x0;x<=x1;x++){
          const surface=depth[depthRow+x];
          if(!Number.isFinite(surface))continue;
          const dx=(x+.5)/sx-t.a[0],u=(dx*t.vy-dy*t.vx)/t.det,v=(t.ux*dy-t.uy*dx)/t.det;
          if(u<0||v<0||u+v>1)continue;
          const at=row+x,z=t.a[2]+u*t.dzdu+v*t.dzdv;
          if(z<surface-t.tol)continue;
          const rank=t.burial?faceDepth(z,surface,t.burial,u,v):z;
          if(rank>best[at]){best[at]=rank;hits[at]=t.fi;}
        }
      }
    }
    tile.hits=hits;return tile;
  }
  function faceFill(fi){
    if(fills.has(fi))return fills.get(fi);
    indexFaces();
    const path=new Path2D(),bounds=faceBounds[fi];
    if(bounds){
      const [x0,y0,x1,y1]=bounds;
      for(let y=y0;y<=y1;y++){
        let start=-1;
        for(let tx=x0>>5;tx<=x1>>5;tx++){
          const tile=rasterTile(tx,y>>5),left=tx*tileSize,row=(y%tileSize)*tileSize;
          for(let x=Math.max(x0,left);x<=Math.min(x1,left+tileSize-1);x++){
            const face=tile?tile.hits[row+x-left]:-1;
            if(face===fi){if(start<0)start=x;}
            else if(start>=0){path.rect(start/sx,y/sy,(x-start)/sx,1/sy);start=-1;}
          }
        }
        if(start>=0)path.rect(start/sx,y/sy,(x1+1-start)/sx,1/sy);
      }
    }
    fills.set(fi,path);return path;
  }
  function visible(x,y,z){
    const px=x*sx-.5,py=y*sy-.5,bx=Math.floor(px),by=Math.floor(py);
    let front=0,samples=0;
    for(let j=Math.max(0,by);j<=Math.min(rows-1,by+1);j++){
      for(let i=Math.max(0,bx);i<=Math.min(cols-1,bx+1);i++){
        const hit=depth[j*cols+i];
        samples++;
        if(Number.isFinite(hit)&&z>=hit-2.3*pixel)front++;
      }
    }
    if(!front)return false;
    if(front===samples||!frame.exactDepth)return true;
    // At a tangent or an overlap, a neighboring pixel can see past a
    // foreground surface. Resolve only the disputed samples on their own ray.
    const hit=frame.exactDepth(x,y);
    return hit===undefined||Number.isFinite(hit)&&z>=hit-2.3*pixel;
  }
  let handles,curves;
  function visibleHandles(){
    if(handles)return handles;
    handles=[];
    for(const [id,index] of cage.vertices){
      const p=pts[index];
      if(p&&visible(...p))handles.push({id,index,p});
    }
    return handles;
  }
  function visiblePath(curve,path,segments){
    for(let i=1;i<curve.length;i++){
      const ia=curve[i-1],ib=curve[i],a=pts[ia],b=pts[ib];
      if(!a||!b)continue;
      const dx=b[0]-a[0],dy=b[1]-a[1],dz=b[2]-a[2];
      // Clip to the viewport first, even when the camera is zoomed into a
      // small part of a long extrusion.
      let lo=0,hi=1;
      for(const [start,delta,max] of [[a[0],dx,width],[a[1],dy,height]]){
        if(Math.abs(delta)<1e-9){if(start<0||start>max)hi=-1;continue;}
        const u=-start/delta,v=(max-start)/delta;
        lo=Math.max(lo,Math.min(u,v));hi=Math.min(hi,Math.max(u,v));
      }
      if(hi<=lo)continue;
      const steps=Math.max(1,Math.ceil(Math.hypot(dx*sx,dy*sy)*(hi-lo)/1.5));
      let begin=null;
      function emit(end){
        const x=a[0]+dx*begin,y=a[1]+dy*begin,ex=a[0]+dx*end,ey=a[1]+dy*end;
        path.moveTo(x,y);path.lineTo(ex,ey);
        if(segments)segments.push({x,y,ex,ey,ia,ib,t0:begin,t1:end});
        begin=null;
      }
      for(let j=0;j<steps;j++){
        const t0=lo+(hi-lo)*j/steps,t1=lo+(hi-lo)*(j+1)/steps,mid=(t0+t1)/2;
        if(visible(a[0]+dx*mid,a[1]+dy*mid,a[2]+dz*mid)){if(begin===null)begin=t0;}
        else if(begin!==null)emit(t0);
      }
      if(begin!==null)emit(hi);
    }
  }
  // Surface-only picking (including brush strokes with the cage hidden)
  // needs the chart triangles, but never traces the visible wire segments.
  function visibleCurves(){
    if(curves)return curves;
    curves=new Map();
    for(const edge of top.edges){
      const k=Cage.key(edge.ids),path=new Path2D(),segments=[];
      visiblePath(cage.edges.get(k)||[],path,segments);
      let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
      for(const s of segments){
        left=Math.min(left,s.x,s.ex);right=Math.max(right,s.x,s.ex);
        top=Math.min(top,s.y,s.ey);bottom=Math.max(bottom,s.y,s.ey);
      }
      curves.set(k,{edge,path,segments,left,top,right,bottom});
    }
    return curves;
  }
  function pick(mode,x,y,surfaceDepth,excludedCells){
    if(mode==='face'){
      const px=Math.floor(x*sx),py=Math.floor(y*sy);
      if(px<0||py<0||px>=cols||py>=rows)return null;
      indexFaces();
      const tile=tiles.get((py>>5)*tileCols+(px>>5));
      if(!tile)return null;
      // Highlight and press use the same cursor ray. A single preview pixel
      // can straddle a quad edge or a narrow opening in the surface.
      // A bridge drop sees the first stationary chart through the grabbed
      // cells. Its snapshot survives replacement of the live SDF depth.
      const front=excludedCells?-Infinity:surfaceDepth??frame.exactDepth?.(x,y)??depth[py*cols+px];
      if(!excludedCells&&!Number.isFinite(front))return null;
      let best=-Infinity,winner=null,wu=0,wv=0;
      for(const ti of tile.list){
        const t=triangles[ti];
        if(px<t.x0||px>t.x1||py<t.y0||py>t.y1)continue;
        if(excludedCells?.has(faces[t.fi].ci))continue;
        const dx=x-t.a[0],dy=y-t.a[1];
        const u=(dx*t.vy-dy*t.vx)/t.det,v=(t.ux*dy-t.uy*dx)/t.det;
        if(u<0||v<0||u+v>1)continue;
        const z=t.a[2]+u*t.dzdu+v*t.dzdv;
        if(z<front-t.tol)continue;
        const rank=t.burial&&!excludedCells?faceDepth(z,front,t.burial,u,v):z;
        if(rank<=best)continue;
        best=rank;winner=t;wu=u;wv=v;
      }
      return winner?{item:faces[winner.fi],anchor:[[winner.ia,1-wu-wv],[winner.ib,wu],[winner.ic,wv]]}:null;
    }
    let nearest=11,hit=null;
    if(mode==='vertex'){
      for(const {id,index,p} of visibleHandles()){
        const dx=x-p[0],dy=y-p[1];
        if(Math.abs(dx)>=nearest||Math.abs(dy)>=nearest)continue;
        const d=Math.hypot(dx,dy);
        if(d<nearest){nearest=d;hit={item:{ids:[id]},anchor:[[index,1]]};}
      }
    }else{
      for(const curve of visibleCurves().values()){
        // Bounds enclose only the visible fragments. Keep original edge
        // and segment order for equally distant hits at a crossing.
        if(x<curve.left-nearest||x>curve.right+nearest||y<curve.top-nearest||y>curve.bottom+nearest)continue;
        for(const s of curve.segments){
          const dx=s.ex-s.x,dy=s.ey-s.y;
          const u=Math.max(0,Math.min(1,((x-s.x)*dx+(y-s.y)*dy)/(dx*dx+dy*dy||1)));
          const d=Math.hypot(x-s.x-dx*u,y-s.y-dy*u);
          if(d<nearest){
            nearest=d;const t=s.t0+(s.t1-s.t0)*u;
            hit={item:curve.edge,anchor:[[s.ia,1-t],[s.ib,t]]};
          }
        }
      }
    }
    return hit;
  }
  function inBox(mode,r){
    if(mode==='vertex')return visibleHandles().filter(({p})=>BoxSelection.contains(r,p[0],p[1])).map(({id})=>({ids:[id]}));
    if(mode==='edge'){
      return [...visibleCurves().values()].filter(({segments})=>segments.some(s=>BoxSelection.crosses(r,s.x,s.y,s.ex,s.ey))).map(c=>c.edge);
    }
    indexFaces();
    const x0=Math.max(0,Math.floor(r.left*sx)),y0=Math.max(0,Math.floor(r.top*sy));
    const x1=Math.min(cols-1,Math.floor(r.right*sx)),y1=Math.min(rows-1,Math.floor(r.bottom*sy));
    const found=new Uint8Array(faces.length);
    for(let ty=y0>>5;ty<=y1>>5;ty++)for(let tx=x0>>5;tx<=x1>>5;tx++){
      const tile=rasterTile(tx,ty);if(!tile)continue;
      const left=tx*tileSize,top=ty*tileSize;
      const endX=Math.min(x1,left+tileSize-1),endY=Math.min(y1,top+tileSize-1);
      for(let y=Math.max(y0,top);y<=endY;y++){
        const row=(y-top)*tileSize-left;
        for(let x=Math.max(x0,left);x<=endX;x++){
          const face=tile.hits[row+x];
          if(face>=0)found[face]=1;
        }
      }
    }
    return faces.filter((_,fi)=>found[fi]);
  }
  function paint(ink,mode,creases,hover,selection,selectedItems=[],weights=null,clipStrokes=null,bridgeTarget=[]){
    ink.setLineDash([]);ink.lineJoin='round';ink.lineCap='round';
    function fill(item,color){
      if(item?.ids.length!==4)return;
      const path=faceFill(faceIndex.get(Cage.key(item.ids)));
      if(path){ink.fillStyle=color;ink.fill(path);}
    }
    const selectedKeys=new Set(),selectedVertices=new Set();
    for(const item of selectedItems){
      if(item.ids.length===1){selectedVertices.add(item.ids[0]);continue;}
      if(item.ids.length===2){selectedKeys.add(Cage.key(item.ids));continue;}
      if(selectedItems.length===1)continue;
      fill(item,weights?'rgba(67,211,168,.045)':'rgba(67,211,168,.17)');
      item.ids.forEach((v,i)=>selectedKeys.add(Cage.key([v,item.ids[(i+1)%4]])));
    }
    for(const item of bridgeTarget)fill(item,'rgba(255,192,78,.28)');
    fill(hover,'rgba(225,255,241,.14)');fill(selection,weights?'rgba(94,255,203,.045)':'rgba(94,255,203,.25)');
    for(const [k,{path,segments}] of visibleCurves()){
      if(!segments.length)continue;
      ink.strokeStyle=selectedKeys.has(k)?'#67d6ba':creases[k]>0?'#ffb788':'rgba(209,237,228,.82)';
      ink.lineWidth=selectedKeys.has(k)?2.4:creases[k]>0?2:1.2;ink.stroke(path);
    }
    function outline(item,color,width){
      if(!item)return;
      ink.lineWidth=width;ink.strokeStyle=color;
      const ids=item.ids,sides=ids.length===4?4:ids.length===2?1:0;
      for(let i=0;i<sides;i++){
        const curve=curves.get(Cage.key([ids[i],ids[(i+1)%ids.length]]));
        if(curve)ink.stroke(curve.path);
      }
    }
    outline(hover,'#f3fff9',1.7);outline(selection,'#92ffdc',2.6);
    if(clipStrokes)clipStrokes();
    // Curves end at the silhouette. A visible vertex handle keeps its full
    // screen size so it can still be grabbed at the edge of the model.
    function dot(p,r,color){ink.beginPath();ink.arc(p[0],p[1],r,0,2*Math.PI);ink.fillStyle=color;ink.fill();}
    if(mode==='vertex')for(const {id,p} of visibleHandles()){
      const selected=selectedVertices.has(id);
      dot(p,selected?4.5:3,selected?'#42cb9e':'#deece9');
    }
    function markVertices(item,color){
      if(!item)return;
      for(const h of visibleHandles())if(item.ids.includes(h.id))dot(h.p,item.ids.length===1?5.2:4,color);
    }
    markVertices(hover,'#f3fff9');markVertices(selection,'#92ffdc');
  }
  return {pick,paint,visible,inBox,visiblePath,get curves(){return visibleCurves();}};
}
