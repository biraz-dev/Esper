// Pixel-sized controls project world axes using the same orthographic basis as the cage.
const ComponentGizmo=(()=>{
  const axisNames=['X','Y','Z'],colors=['#ff918d','#9be394','#87bcff'];
  const ringRadius=55,tau=2*Math.PI;
  function axisTrack(index,b){
    const x=b.r[index],y=-b.u[index],length=Math.hypot(x,y);
    if(length<.16)return {x:0,y:-1,gain:1,depth:true};
    return {x:x/length,y:y/length,gain:1/length,depth:false};
  }
  function planeDrag(b,normal,dx,dy){
    const {add,dot}=Cage,screen=add(b.r.map(v=>dx*v),b.u,-dy);
    const depth=dot(b.f,normal),height=dot(screen,normal);
    const inPlane=add(screen,normal,-height),viewInPlane=add(b.f,normal,-depth);
    // Invert the orthographic projection. Near an edge-on plane its depth
    // direction is unobservable. Fade that component to zero continuously.
    return add(inPlane,viewInPlane,-height*depth/Math.max(depth*depth,.04));
  }
  const planeNames=['YZ','XZ','XY'];
  function ring(index,b){
    const j=(index+1)%3,k=(index+2)%3;
    return {ax:b.r[j],ay:-b.u[j],bx:b.r[k],by:-b.u[k],az:b.f[j],bz:b.f[k]};
  }
  function ringPoint(m,a){
    const c=Math.cos(a),s=Math.sin(a);
    return [(m.ax*c+m.bx*s)*ringRadius,(m.ay*c+m.by*s)*ringRadius,m.az*c+m.bz*s];
  }
  function ringPhase(m,x,y){
    const det=m.ax*m.by-m.ay*m.bx;
    if(Math.abs(det)>.16)return Math.atan2((m.ax*y-m.ay*x)/det,(m.by*x-m.bx*y)/det);
    // At grazing incidence the rim becomes a line. Use its nearer half for picking.
    let best=Infinity,angle=0;
    for(let i=0;i<96;i++){
      const a=i*tau/96,[px,py,z]=ringPoint(m,a),score=Math.hypot(x-px,y-py)+Math.max(0,-z)*2;
      if(score<best){best=score;angle=a;}
    }
    return angle;
  }
  function rotationDrag(t,b,center,start,p){
    const dx=p[0]-start[0],dy=p[1]-start[1];
    const index=axisNames.indexOf(t.axis);
    const m=index<0?{ax:1,ay:0,bx:0,by:-1,az:0,bz:0}:ring(index,b);
    if(!t.rotation){
      const phase=ringPhase(m,start[0]-center[0],start[1]-center[1]);
      t.rotation={phase,last:phase,delta:0};
    }
    if(Math.abs(m.ax*m.by-m.ay*m.bx)<=.16){
      // At the point on the ring nearest the viewer, positive rotation travels
      // along this projected tangent. It remains usable in an exact axial view.
      const near=Math.atan2(m.bz,m.az),x=-m.ax*Math.sin(near)+m.bx*Math.cos(near),y=-m.ay*Math.sin(near)+m.by*Math.cos(near);
      return (dx*x+dy*y)/Math.hypot(x,y)/ringRadius*180/Math.PI;
    }
    if(Math.hypot(start[0]-center[0],start[1]-center[1])<10)return dx*.6;
    if(Math.hypot(p[0]-center[0],p[1]-center[1])>=3){
      const phase=ringPhase(m,p[0]-center[0],p[1]-center[1]),diff=phase-t.rotation.last;
      t.rotation.delta+=Math.atan2(Math.sin(diff),Math.cos(diff));
      t.rotation.last=phase;
    }
    return t.rotation.delta*180/Math.PI;
  }
  const coord=v=>Number(v.toFixed(2));
  const pair=(x,y)=>coord(x)+' '+coord(y);
  function path(d,style=''){
    const outline=style==='gizmo-back'?'gizmo-outline gizmo-back-outline':'gizmo-outline';
    return '<path class="'+outline+'" d="'+d+'"/><path class="gizmo-stroke '+style+'" d="'+d+'"/>';
  }
  function label(x,y,letter){
    return '<g class="gizmo-letter" transform="translate('+pair(x,y)+')"><circle r="8"/><text y=".34em">'+letter+'</text></g>';
  }
  function group(axis,title,body,state){
    const plane=planeNames.indexOf(axis),color=axis==='free'?'#fff1d6':colors[plane>=0?plane:axisNames.indexOf(axis)];
    const active=state?.axis&&(state.plane?planeNames[axisNames.indexOf(state.axis)]:state.axis);
    const inActivePlane=state?.plane&&axis.length===1&&active?.includes(axis);
    const muted=active&&axis!==active&&!inActivePlane;
    return '<g data-gizmo-handle="'+axis+'" style="color:'+color+'" class="'+(muted?'gizmo-muted':'')+'"><title>'+title+'</title>'+body+'</g>';
  }
  function stickLayout(b){
    const handles=axisNames.map((axis,i)=>({
      ...axisTrack(i,b),axis,z:b.f[i],length:Math.max(33,Math.hypot(b.r[i],b.u[i])*64)
    }));
    for(let i=0;i<handles.length;i++)for(let j=i+1;j<handles.length;j++){
      const a=handles[i],c=handles[j];
      if(a.depth||c.depth)continue;
      // As two positive axes project onto the same ray, separate the grips along
      // that ray. Depth gives a stable order as the camera crosses the overlap.
      const alignment=a.x*c.x+a.y*c.y,blend=Math.max(0,Math.min(1,(alignment-.88)/.10));
      if(!blend)continue;
      const [near,far]=a.z>c.z?[a,c]:[c,a];
      near.length+=(32-near.length)*blend;
      far.length+=(72-far.length)*blend;
    }
    // A longer shaft must never steal the shorter shaft's cap or label.
    return handles.sort((a,c)=>c.length-a.length);
  }
  function planeLayout(b,handles,screen,width,height,blocked){
    const room=(x,y)=>Math.min(screen[0]+x,width-screen[0]-x,screen[1]+y,height-screen[1]-y);
    const obstacles=handles.map(({x,y,length,depth})=>{
      const start=depth?[-25,53]:[x*10,y*10],tip=depth?[-25,25]:[x*length,y*length];
      const label=depth?[-37,37]:[x*(length+12),y*(length+12)];
      return {start,tip,label,dx:tip[0]-start[0],dy:tip[1]-start[1]};
    });
    const choices=[];
    for(let i=0;i<3;i++){
      if(Math.abs(b.f[i])<=.24)continue;
      const [a,c]=[0,1,2].filter(k=>k!==i),candidates=[];
      for(const sa of [1,-1])for(const sc of [1,-1]){
        const point=(u,v)=>[u*sa*b.r[a]+v*sc*b.r[c],-u*sa*b.u[a]-v*sc*b.u[c]];
        const radii=blocked.length?[[22,22],[31,31],[44,44],[60,60],[32,54],[54,32],[38,68],[68,38]]:[[22,22],[31,31]];
        for(const [ra,rc] of radii){
          const [x,y]=point(ra,rc),half=8;
          const corners=[[1,1],[-1,1],[-1,-1],[1,-1]].map(([u,v])=>point(ra+u*half,rc+v*half));
          let clearance=Math.min(Math.hypot(x,y)-9,...corners.map(([u,v])=>room(u,v)));
          for(const box of blocked){
            const sx=x+screen[0],sy=y+screen[1];
            const dx=Math.max(box.left-sx,sx-box.right),dy=Math.max(box.top-sy,sy-box.bottom);
            const distance=Math.hypot(Math.max(dx,0),Math.max(dy,0))+Math.min(Math.max(dx,dy),0);
            clearance=Math.min(clearance,distance-5);
          }
          for(const {start,tip,label,dx,dy} of obstacles){
            const t=Math.max(0,Math.min(1,((x-start[0])*dx+(y-start[1])*dy)/(dx*dx+dy*dy)));
            clearance=Math.min(clearance,Math.hypot(x-start[0]-dx*t,y-start[1]-dy*t)-5.5,
              Math.hypot(x-tip[0],y-tip[1])-6,Math.hypot(x-label[0],y-label[1])-9);
          }
          const preference=(sa+sc)*.1-(Math.max(ra,rc)-22)*.06;
          candidates.push({i,x,y,corners,score:Math.min(clearance,16)+preference});
        }
      }
      choices.push(candidates.sort((a,b)=>b.score-a.score).slice(0,12));
    }
    // Three pads occupy quadrants of the same projected triad. Score them
    // together so an available quadrant is never assigned to two planes.
    let best=-Infinity,pads=[];
    function choose(selected,minimum,total){
      if(selected.length===choices.length){
        const score=minimum+.02*total;
        if(score>best){best=score;pads=selected;}
        return;
      }
      for(const c of choices[selected.length]){
        let margin=c.score;
        for(const other of selected)margin=Math.min(margin,Math.hypot(c.x-other.x,c.y-other.y)-14);
        choose([...selected,c],Math.min(minimum,margin),total+margin);
      }
    }
    choose([],Infinity,0);
    return pads;
  }
  function planes(pads,kind,state){
    return pads.map(({i,corners})=>{
      const path=corners.map(([x,y],j)=>(j?'L':'M')+pair(x,y)).join('')+'Z';
      return group(planeNames[i],(kind==='s'?'Scale in ':'Move in ')+planeNames[i]+' plane','<path class="gizmo-plane" d="'+path+'"/>',state);
    }).join('');
  }
  function stick({x,y,depth,axis,length},kind,state){
    const start=depth?[-25,53]:[x*10,y*10],tip=depth?[-25,25]:[x*length,y*length];
    const [tx,ty]=tip,rad=Math.atan2(y,x)*180/Math.PI;
    const line='M'+pair(...start)+'L'+pair(tx,ty);
    const cap=kind==='g'?'M1 0L-10 -4.6L-8 0L-10 4.6Z':'M-5 -5H5V5H-5Z';
    let body=depth?path('M-6 6L-25 18','gizmo-dash'):'';
    body+=path(line)+'<path class="gizmo-hit" d="'+line+'"/>';
    body+='<path class="gizmo-cap" transform="translate('+pair(tx,ty)+') rotate('+coord(rad)+')" d="'+cap+'"/>';
    body+=label(depth?tx-12:tx+12*x,depth?ty+12:ty+12*y,axis);
    return group(axis,depth?axis+' depth · drag up to increase':(kind==='g'?'Move ':'Scale ')+axis,body,state);
  }
  function arc(m,from,turn){
    const steps=Math.max(1,Math.ceil(Math.abs(turn)*12));
    let d='';
    for(let i=0;i<=steps;i++){
      const [x,y]=ringPoint(m,from+turn*i/steps);d+=(i?'L':'M')+pair(x,y);
    }
    return d;
  }
  function rings(b,t){
    const matrices=axisNames.map((_,i)=>ring(i,b));
    const labels=[],fronts=[],backs=[];
    matrices.forEach((m,i)=>{
      const near=Math.atan2(m.bz,m.az),faceOn=Math.hypot(m.az,m.bz)<.02;
      const front=arc(m,near-Math.PI/2,faceOn?tau:Math.PI);
      const back=faceOn?'':arc(m,near+Math.PI/2,Math.PI);
      const handle=(d,style)=>group(axisNames[i],'Rotate '+axisNames[i],path(d,style)+'<path class="gizmo-hit" d="'+d+'"/>',t);
      if(back)backs.push(handle(back,'gizmo-back'));
      fronts.push(handle(front,''));
      // Find a label position on the forward arc away from the other two rims.
      let best=-Infinity,where;
      for(let j=0;j<40;j++){
        const p=ringPoint(m,near+(faceOn?j/40*tau:(j/39-.5)*Math.PI*.9));
        let clearance=40;
        matrices.forEach((other,k)=>{
          if(k===i)return;
          for(let n=0;n<36;n++){
            const q=ringPoint(other,n/36*tau);
            clearance=Math.min(clearance,Math.hypot(p[0]-q[0],p[1]-q[1]));
          }
        });
        // A label over the pivot obscures the common center in an axial view.
        const score=Math.min(clearance,Math.hypot(p[0],p[1])-12, ...labels.map(q=>Math.hypot(p[0]-q[0],p[1]-q[1])-10))+.03*(p[0]-p[1]);
        if(score>best){best=score;where=p;}
      }
      labels.push(where);
    });
    return backs.join('')+fronts.join('')+'<g class="gizmo-turn"></g>'+labels.map((p,i)=>group(axisNames[i],'Rotate '+axisNames[i],label(p[0],p[1],axisNames[i]),t)).join('')+'<circle class="gizmo-pivot" r="3"/>';
  }
  function rotationSweep(b,t){
    if(!t?.axis||!t.rotation||!t.valid)return '';
    const m=ring(axisNames.indexOf(t.axis),b),a=t.rotation.phase,turn=Math.sign(t.amount)*Math.min(tau,Math.abs(t.amount)*Math.PI/180);
    const d=arc(m,a,turn),point=ringPoint(m,a+turn);
    return '<path class="gizmo-sweep" d="M0 0L'+d.slice(1)+'L0 0Z"/>'+path(d,'gizmo-active-arc')+'<circle class="gizmo-tip" cx="'+coord(point[0])+'" cy="'+coord(point[1])+'" r="3"/>';
  }
  function create(svg){
    let last='',layout='',pads=[],sticks=[],sweep=null,lastSweep=null;
    const viewport=svg.parentElement;
    const tools=['#view-menu','#component-tools','#view-axis'].map(id=>svg.ownerDocument.querySelector(id));
    function paint(kind,b,screen,t){
      svg.style.display=kind?'block':'none';if(!kind)return;
      svg.style.left=screen[0]+'px';svg.style.top=screen[1]+'px';
      if(kind==='r'){
        // The projected rings and axis labels stay fixed throughout a turn.
        // Only the sweep and its tip depend on the current rotation amount.
        const signature=[kind,...b.r,...b.u,...b.f,t?.axis,t?.plane].join(',');
        if(last!==signature){
          last=signature;svg.innerHTML=rings(b,t);
          sweep=svg.querySelector('.gizmo-turn');lastSweep=null;
        }
        const turn=[t?.rotation?.phase,t?.amount,t?.valid].join(',');
        if(turn!==lastSweep){sweep.innerHTML=rotationSweep(b,t);lastSweep=turn;}
        return;
      }
      // Away from the view edges a translation moves the triad as a unit.
      const width=viewport.clientWidth,height=viewport.clientHeight;
      const edge=[screen[0],width-screen[0],screen[1],height-screen[1]].map(x=>Math.min(215,Math.round(x)));
      const axes=[...b.r,...b.u,...edge].join(',');
      const signature=[kind,axes,t?.axis,t?.plane].join(',');
      if(last===signature)return;
      last=signature;
      sweep=null;
      const center=kind==='s'?'<rect class="gizmo-center" x="-6" y="-6" width="12" height="12" rx="1.5"/>':'<circle class="gizmo-center" r="7"/><circle class="gizmo-center-dot" r="2"/>';
      const title=kind==='s'?'Uniform scale · drag right to enlarge':'Move in the view plane';
      if(axes!==layout){
        layout=axes;sticks=stickLayout(b);
        let blocked=[];
        if(screen[1]<215&&(screen[0]<250||screen[0]>width-175)){
          const bounds=viewport.getBoundingClientRect();
          blocked=tools.map(el=>el.getBoundingClientRect()).map(r=>({left:r.left-bounds.left,right:r.right-bounds.left,top:r.top-bounds.top,bottom:r.bottom-bounds.top}));
        }
        pads=planeLayout(b,sticks,screen,width,height,blocked);
      }
      svg.innerHTML=planes(pads,kind,t)+sticks.map(h=>stick(h,kind,t)).join('')+group('free',title,center,t);
    }
    return {paint};
  }
  return {axisTrack,planeDrag,planeNames,rotationDrag,create};
})();
