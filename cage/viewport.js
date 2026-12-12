// Camera-aligned orthographic views and an adaptive world-space construction
// grid. The grid shares the solid's projection and is drawn behind its alpha.
const ViewNavigation=(()=>{
  const axes=[[1,0,0],[0,1,0],[0,0,1]],letters=['X','Y','Z'];
  const viewNames=[['Left','Right'],['Bottom','Top'],['Back','Front']];
  const colors=['#be777a','#85ad91','#729cd0'];
  // A mouse or pen reports a button change as pointermove while another
  // button remains down. A drag belongs to the button that started it.
  const buttonMasks=[1,4,2,8,16,32];
  function releasedButton(event,button=0){
    return event.type==='pointerup'||(event.type==='pointermove'&&event.button===button&&
      event.buttons!==0&&!(event.buttons&buttonMasks[button]));
  }
  // Wrapped status messages can change the bottom edge during a normal drag.
  function dragViewport(rect){
    return {left:rect.left,top:rect.top,width:rect.width,windowWidth:innerWidth,windowHeight:innerHeight};
  }
  function shiftedViewport(start,rect){
    return start.left!==rect.left||start.top!==rect.top||start.width!==rect.width||
      start.windowWidth!==innerWidth||start.windowHeight!==innerHeight;
  }
  // A marquee, drawn extrusion or cut belongs to the screen coordinates
  // it started in. A scroll beneath a stationary pen is not pen travel.
  function captureInView(view,options,cancel){
    let start=null,pointer=null;
    function shifted(){
      if(!start)return false;
      if(!shiftedViewport(start,view.getBoundingClientRect()))return false;
      start=null;cancel();return true;
    }
    function check(e){
      if(!start||pointer!==e.pointerId)return;
      if(shifted()){e.preventDefault();e.stopImmediatePropagation();}
      else if(releasedButton(e))start=null;
    }
    document.addEventListener('scroll',shifted,options);
    window.addEventListener('resize',shifted,options);
    view.addEventListener('pointermove',check,options);
    view.addEventListener('pointerup',check,options);
    return id=>{
      start=dragViewport(view.getBoundingClientRect());pointer=id;
      view.setPointerCapture(id);
    };
  }
  function fixed(axis,sign){
    return {yaw:axis===0?sign*Math.PI/2:axis===2&&sign<0?Math.PI:0,
      pitch:axis===1?sign*Math.PI/2:0};
  }
  function alignment(forward){
    const axis=forward.findIndex(x=>Math.abs(x)>.999999);
    return axis<0?null:{axis,sign:Math.sign(forward[axis])};
  }
  function modelExtent(points){
    const range=[0,1,2].map(axis=>{
      const values=points.map(p=>p[axis]);
      return Math.max(...values)-Math.min(...values);
    });
    return Math.max(...range);
  }
  function zoomSpan(span,points){
    const scale=modelExtent(points);
    return Math.max(scale/1024,Math.min(scale*65536,span));
  }
  function fit(points,basis,aspect,oldSpan,selection,modelPoints=points){
    const directions=[basis.r,basis.u,basis.f],lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
    const origin=Cage.surfaceOrigin(modelPoints);
    for(const world of points){
      if(!world)continue;
      const p=Cage.add(world,origin,-1);
      for(let k=0;k<3;k++){
        const v=Cage.dot(p,directions[k]);lo[k]=Math.min(lo[k],v);hi[k]=Math.max(hi[k],v);
      }
    }
    if(!Number.isFinite(lo[0]))return null;
    const center=lo.map((v,i)=>(v+hi[i])/2);
    const target=axes.map((_,axis)=>directions.reduce((sum,d,k)=>sum+center[k]*d[axis],origin[axis]));
    const width=Math.max((hi[0]-lo[0])/aspect,hi[1]-lo[1]);
    const span=width>0?width*(selection?1.7:1.22):Math.min(oldSpan,modelExtent(modelPoints)*.5);
    return {target,span:span||oldSpan};
  }
  function gridStep(worldPerPixel){
    const wanted=worldPerPixel*42,power=10**Math.floor(Math.log10(wanted)),mantissa=wanted/power;
    return power*(mantissa>5?10:mantissa>2?5:mantissa>1?2:1);
  }
  function create(view,selectView){
    const gizmo=document.querySelector('#view-axis'),canvas=document.querySelector('#workplane');
    const ctx=canvas.getContext('2d'),label=document.querySelector('#view-name');
    const menu=document.querySelector('#view-menu'),options=document.querySelector('#view-options');
    let current=null;
    for(const axis of [2,0,1])for(const sign of [1,-1]){
      const option=document.createElement('button');option.textContent=viewNames[axis][sign>0?1:0];
      option.onclick=()=>{menu.open=false;selectView(axis,sign);};
      options.append(option);
    }
    for(const type of ['pointerdown','pointerup','pointermove','dblclick'])menu.addEventListener(type,e=>e.stopPropagation());
    menu.addEventListener('keydown',e=>{if(e.key==='Escape'&&menu.open){e.stopPropagation();menu.open=false;label.focus();}});
    document.addEventListener('pointerdown',e=>{if(menu.open&&!menu.contains(e.target))menu.open=false;},true);
    const buttons=[],stemCanvas=document.querySelector('#view-stems'),stems=stemCanvas.getContext('2d');
    for(const type of ['pointerdown','pointerup','pointermove','dblclick'])gizmo.addEventListener(type,e=>e.stopPropagation());
    for(let axis=0;axis<3;axis++)for(const sign of [-1,1]){
      const b=document.createElement('button'),title=viewNames[axis][sign>0?1:0]+' view';
      b.type='button';b.textContent=sign>0?letters[axis]:'';b.title=title;b.setAttribute('aria-label',title);
      b.className=sign>0?'axis positive':'axis negative';b.style.setProperty('--axis',colors[axis]);
      b.onclick=e=>{e.stopPropagation();selectView(axis,current?.axis===axis&&current.sign===sign?-sign:sign);};
      gizmo.append(b);buttons.push({axis,sign,b});
    }
    function paintAxes({r,u,f},aligned,dpr){
      const name=aligned?viewNames[aligned.axis][aligned.sign>0?1:0]:'User';
      current=aligned;label.textContent=name+' orthographic';
      const center=38,length=25;
      const size=Math.round(76*dpr);
      if(stemCanvas.width!==size||stemCanvas.height!==size){stemCanvas.width=size;stemCanvas.height=size;}
      stems.setTransform(dpr,0,0,dpr,0,0);stems.clearRect(0,0,76,76);
      for(const {axis,sign,b} of buttons){
        const x=r[axis]*sign*length,y=-u[axis]*sign*length,z=f[axis]*sign;
        b.style.left=(center+x)+'px';b.style.top=(center+y)+'px';b.style.zIndex=String(10+Math.round(z*6));
        const centerAxis=!!aligned&&aligned.axis===axis;
        b.hidden=centerAxis&&z<0;
        if(sign<0)b.textContent=centerAxis&&z>0?'−'+letters[axis]:'';
        b.classList.toggle('front-axis',centerAxis&&z>0);
        if(sign<0||b.hidden)continue;
        stems.strokeStyle=colors[axis];stems.lineWidth=1.4;stems.beginPath();
        stems.moveTo(center,center);stems.lineTo(center+x,center+y);stems.stroke();
      }
    }
    let lastView=null,lastGrid,lastDpr;
    function paint(v,showGrid){
      const {width:w,height:h,span,target,r,u,f}=v,dpr=Math.min(devicePixelRatio||1,2);
      const previous=lastView;
      const sameAxes=previous&&v.yaw===previous.yaw&&v.pitch===previous.pitch&&dpr===lastDpr;
      if(sameAxes&&w===previous.width&&h===previous.height&&span===previous.span&&
        target.every((value,i)=>value===previous.target[i])&&showGrid===lastGrid)return;
      lastView=v;lastDpr=dpr;lastGrid=showGrid;
      if(!sameAxes)paintAxes(v,alignment(f),dpr);
      if(canvas.width!==Math.round(w*dpr)||canvas.height!==Math.round(h*dpr)){
        canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);
      }
      ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);
      if(!showGrid)return;
      const normal=current?current.axis:1,along=[0,1,2].filter(i=>i!==normal),incidence=Math.abs(f[normal]);
      if(incidence<.025)return;
      const unit=span/h,step=gridStep(unit),p0=v.project([0,0,0]);
      const fade=Math.min(1,(incidence-.025)/.2);
      for(let k=0;k<2;k++){
        const offset=along[k],direction=along[1-k],dx=r[direction],dy=-u[direction];
        const len=Math.hypot(dx,dy);if(len<1e-6)continue;
        const nx=-dy/len,ny=dx/len;
        const shift=step/unit*(r[offset]*nx-u[offset]*ny);
        if(Math.abs(shift)<.8)continue;
        const extent=(Math.abs(nx)*w+Math.abs(ny)*h)*.5;
        const origin=(p0[0]-w/2)*nx+(p0[1]-h/2)*ny;
        let low=(-extent-origin)/shift,high=(extent-origin)/shift;
        if(low>high)[low,high]=[high,low];
        if(!Number.isSafeInteger(Math.floor(low))||!Number.isSafeInteger(Math.ceil(high)))continue;
        const reach=Math.hypot(w,h)*1.1;
        for(let i=Math.ceil(low);i<=Math.floor(high);i++){
          const distance=origin+i*shift,x=w/2+nx*distance,y=h/2+ny*distance;
          const axis=i===0,major=i%5===0;
          ctx.strokeStyle=axis?colors[direction]:'#aebbbd';
          ctx.globalAlpha=fade*(axis?.38:major?.16:.065)*Math.min(1,Math.abs(shift)/12);
          ctx.lineWidth=axis?1.2:1;ctx.beginPath();
          ctx.moveTo(x-dx/len*reach,y-dy/len*reach);ctx.lineTo(x+dx/len*reach,y+dy/len*reach);ctx.stroke();
        }
      }
      ctx.globalAlpha=1;
    }
    return {paint,invalidate(){lastView=null;}};
  }
  // One finger continues through ordinary component picking. The second
  // finger turns that tentative edit into a pan and pinch of the camera.
  function touch(view,{begin,update,finish}){
    const points=new Map();
    let session=null,draining=false,base=null;
    function pair(){
      const [a,b]=points.values();
      return {center:[(a[0]+b[0])/2,(a[1]+b[1])/2],distance:Math.max(2,Math.hypot(b[0]-a[0],b[1]-a[1]))};
    }
    function position(e){
      const bounds=view.getBoundingClientRect();
      return [e.clientX-bounds.left,e.clientY-bounds.top];
    }
    function consume(e){e.preventDefault();e.stopImmediatePropagation();}
    function end(keep){
      if(!session)return false;
      const camera=session;session=null;base=null;draining=points.size>0;
      finish(camera,keep);return true;
    }
    function down(e){
      if(e.pointerType!=='touch'||e.target.closest('#component-tools,#view-menu,#view-axis,#transform-hud'))return;
      points.set(e.pointerId,position(e));
      if(session){consume(e);view.setPointerCapture(e.pointerId);return;}
      if(points.size!==2){if(draining)consume(e);return;}
      consume(e);
      base=pair();session=begin();draining=false;
      for(const id of points.keys())view.setPointerCapture(id);
    }
    function move(e){
      if(!points.has(e.pointerId))return;
      points.set(e.pointerId,position(e));
      if(!session){if(draining)consume(e);return;}
      consume(e);const now=pair();update(session,base,now);
    }
    function up(e){
      if(!points.has(e.pointerId))return;
      const outside=!view.contains(e.target);
      const navigated=!!session||draining,wasAnchor=[...points.keys()].slice(0,2).includes(e.pointerId);
      points.delete(e.pointerId);
      if(!navigated)return;
      if(!outside)consume(e);
      if(outside||e.type==='pointercancel')end(false);
      else if(points.size<2)end(true);
      else if(session&&wasAnchor){
        // Switch to the remaining pair without jumping when a third finger
        // was already down. Keep the original camera for Escape.
        base=pair();session.current=session.read();
      }
      if(!points.size)draining=false;
    }
    const capture={capture:true,passive:false};
    view.addEventListener('pointerdown',down,capture);
    view.addEventListener('pointermove',move,capture);
    // A widget can take capture away while the fingers are still down.
    // Cancel the pinch immediately and retire contacts wherever they lift.
    view.addEventListener('lostpointercapture',e=>{
      if(e.target===view&&points.has(e.pointerId)&&!view.hasPointerCapture(e.pointerId))end(false);
    },capture);
    document.addEventListener('pointerup',up,capture);
    document.addEventListener('pointercancel',up,capture);
    window.addEventListener('blur',()=>{end(false);points.clear();draining=false;});
    return {cancel:()=>end(false),active:()=>!!session||draining};
  }
  return {create,fixed,fit,zoomSpan,alignment,touch,releasedButton,dragViewport,shiftedViewport,captureInView};
})();
