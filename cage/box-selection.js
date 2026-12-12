const BoxSelection=(()=>{
  function contains(r,x,y){
    return x>=r.left&&x<=r.right&&y>=r.top&&y<=r.bottom;
  }
  function crosses(r,x,y,ex,ey){
    // Intersect the segment's parameter interval with the two screen slabs.
    let lo=0,hi=1;
    for(const [start,delta,min,max] of [[x,ex-x,r.left,r.right],[y,ey-y,r.top,r.bottom]]){
      if(!delta){if(start<min||start>max)return false;continue;}
      const a=(min-start)/delta,b=(max-start)/delta;
      lo=Math.max(lo,Math.min(a,b));hi=Math.min(hi,Math.max(a,b));
      if(lo>hi)return false;
    }
    return true;
  }
  function outer(top,points,mode,r){
    if(mode==='vertex'){
      const ids=new Set(top.surface.flatMap(f=>f.ids));
      return [...ids].filter(id=>contains(r,points[id][0],points[id][1])).map(id=>({ids:[id]}));
    }
    if(mode==='edge')return top.edges.filter(({ids:[a,b]})=>crosses(r,points[a][0],points[a][1],points[b][0],points[b][1]));
    return top.surface.filter(face=>{
      let inside=false;
      for(let i=0;i<face.ids.length;i++){
        const a=points[face.ids[i]],b=points[face.ids[(i+1)%face.ids.length]];
        if(crosses(r,a[0],a[1],b[0],b[1]))return true;
        // A rectangle wholly inside a projected face also intersects it.
        if((a[1]>r.top)!==(b[1]>r.top)&&r.left<a[0]+(b[0]-a[0])*(r.top-a[1])/(b[1]-a[1]))inside=!inside;
      }
      return inside;
    });
  }
  function create(view,apply,message,pickOperation){
    const layer=view.querySelector('#box-select-layer'),outline=layer.firstElementChild;
    let listeners=null,start=null,pointer=null,operation='replace';
    function local(e){
      const r=view.getBoundingClientRect();
      return [Math.max(0,Math.min(r.width,e.clientX-r.left)),Math.max(0,Math.min(r.height,e.clientY-r.top))];
    }
    function rectangle([x,y]){
      return {left:Math.min(start[0],x),top:Math.min(start[1],y),right:Math.max(start[0],x),bottom:Math.max(start[1],y)};
    }
    function close(){
      listeners.abort();listeners=null;
      if(pointer!==null&&view.hasPointerCapture(pointer))view.releasePointerCapture(pointer);
      pointer=null;start=null;layer.hidden=true;outline.hidden=true;
    }
    function cancel(){
      if(!listeners)return false;
      close();message('Box selection canceled.');return true;
    }
    function stop(e){e.preventDefault();e.stopImmediatePropagation();}
    function arm(onSurface){
      listeners=new AbortController();
      const opts={capture:true,signal:listeners.signal};
      const capture=ViewNavigation.captureInView(view,opts,cancel);
      layer.hidden=false;view.focus({preventScroll:true});
      message((onSurface?'Box select visible components.':'Box select through the outer cage.')+' Drag to '+pickOperation({})+'.');
      view.addEventListener('pointerdown',e=>{
        stop(e);
        if(e.button===2){cancel();return;}
        if(e.button!==0||pointer!==null)return;
        pointer=e.pointerId;start=local(e);
        operation=pickOperation(e);
        outline.dataset.operation=operation;
        Object.assign(outline.style,{left:start[0]+'px',top:start[1]+'px',width:'0px',height:'0px'});
        outline.hidden=false;capture(pointer);
      },opts);
      function updateRectangle(e){
        stop(e);if(e.pointerId!==pointer)return;
        if(e.buttons&2){cancel();return;}
        const r=rectangle(local(e));
        if(ViewNavigation.releasedButton(e)){close();apply(r,operation);return;}
        const {left,top,right,bottom}=r;
        Object.assign(outline.style,{left:left+'px',top:top+'px',width:right-left+'px',height:bottom-top+'px'});
      }
      view.addEventListener('pointermove',updateRectangle,opts);
      view.addEventListener('pointerup',updateRectangle,opts);
      for(const type of ['pointercancel','lostpointercapture'])view.addEventListener(type,e=>{
        if(e.pointerId===pointer){stop(e);cancel();}
      },opts);
      // A secondary click during a left drag can arrive as a contextmenu
      // without a second pointerdown. Discard the pending rectangle either way.
      view.addEventListener('contextmenu',e=>{stop(e);cancel();},opts);
      view.addEventListener('wheel',stop,{...opts,passive:false});
      document.addEventListener('pointerdown',e=>{
        if(!view.contains(e.target)&&!e.target.closest('#undo,#redo'))cancel();
      },opts);
      window.addEventListener('keydown',e=>{
        if(['Shift','Meta','Control','Alt'].includes(e.key))return;
        const key=e.key.toLowerCase(),command=e.ctrlKey||e.metaKey;
        if(e.key==='Tab'||command&&!e.shiftKey&&!e.altKey&&['s','o'].includes(key)){cancel();return;}
        stop(e);
        if(e.key==='Escape'||command&&key==='z')cancel();
      },opts);
    }
    return {arm,cancel};
  }
  return {contains,crosses,outer,create};
})();
