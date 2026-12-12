// The inspector owns a snapshot and a worker, just like export. Only one
// frame may be in flight. Orbit/zoom coalesce into the latest camera while
// a slow extraction or render completes.
const MeshPreview=(()=>{
  function workerMain(){
    let wasm,origin;
    self.onmessage=async({data})=>{
      try{
        if(data.source){
          origin=data.source.origin;
          wasm=await prepare(data.source);
        }
        if(data.extract){
          const triangles=wasm.inspect_mesh(data.fine,data.yaw,data.pitch);
          if(!triangles)throw Error('The field contains no exportable surface.');
          const bounds=Array.from(new Float32Array(wasm.memory.buffer,wasm.inspect_bounds(),5));
          self.postMessage({triangles,bounds,refined:wasm.grid_refined_cells(),pitch:wasm.grid_spacing(),risks:wasm.grid_risk_count()});
        }else if(data.download){
          const length=wasm.inspect_glb(...origin);
          if(!length)throw Error('The mesh could not be saved.');
          const file=new Uint8Array(wasm.memory.buffer,wasm.export_buffer_ptr(),length).slice();
          self.postMessage({file},[file.buffer]);
        }else{
          const {w,h,camera,scale,wire,check}=data;
          const {yaw,pitch,span,target}=camera;
          const ptr=wasm.inspect_frame(w,h,yaw,pitch,span,...target,scale,wire,check);
          if(!ptr)throw Error('Could not draw this preview size.');
          // The canvas copies its pixels synchronously. Use the same
          // transferable backing store on the next frame at this size.
          const pixels=data.pixels||new Uint8ClampedArray(4*w*h);
          pixels.set(new Uint8ClampedArray(wasm.memory.buffer,ptr,4*w*h));
          self.postMessage({pixels,w,h,fast:data.fast},[pixels.buffer]);
        }
      }catch(error){self.postMessage({error:error.message});}
    };
  }
  function create(dialog,density,view,download){
    const $=id=>dialog.querySelector('#inspect-'+id);
    const canvas=dialog.querySelector('canvas'),ctx=canvas.getContext('2d');
    const mode=$('density'),wire=$('wire'),risk=$('risk'),info=$('info'),stats=$('stats'),save=$('save');
    let worker,url,name,camera,initial,pressed=null,ready=false,drawing=false,dirty=false,fast=false,timer=0;
    let saving=false,closing=false,bounds=null,recycle=null;
    const active=b=>b.getAttribute('aria-pressed')==='true';
    function dispose(){
      clearTimeout(timer);
      if(worker){
        worker.onmessage=worker.onerror=worker.onmessageerror=null;
        worker.terminate();worker=null;
      }
      recycle=null;
      if(url)URL.revokeObjectURL(url);
      url=null;ready=false;pressed=null;drawing=false;dirty=false;
      saving=closing=false;bounds=null;delete dialog.dataset.ready;
    }
    function error(text){
      dispose();info.textContent=text;info.hidden=false;stats.textContent='Preview unavailable';
      save.disabled=mode.disabled=true;
    }
    function draw(){
      if(!ready||!dialog.open)return;
      if(drawing){dirty=true;return;}
      const width=canvas.clientWidth,height=canvas.clientHeight;
      if(!width||!height)return;
      const scale=Math.min(fast?1:Math.max(1.5,window.devicePixelRatio||1),2,4096/Math.max(width,height),
        Math.sqrt((fast?460000:3900000)/(width*height)));
      drawing=true;dirty=false;
      const w=Math.max(1,Math.floor(width*scale)),h=Math.max(1,Math.floor(height*scale));
      const pixels=recycle?.length===4*w*h?recycle:null;
      recycle=null;
      worker.postMessage({w,h,camera,scale,fast,wire:active(wire),check:active(risk),pixels},pixels?[pixels.buffer]:[]);
    }
    function renderFast(){
      fast=true;draw();clearTimeout(timer);timer=setTimeout(settle,135);
    }
    function settle(){
      clearTimeout(timer);fast=false;draw();
    }
    function extract(source){
      clearTimeout(timer);ready=false;fast=false;dirty=false;save.disabled=mode.disabled=true;
      delete dialog.dataset.ready;
      info.textContent='Preparing '+mode.value+' mesh…';info.hidden=false;
      stats.textContent='Extracting the settled surface';
      worker.postMessage({source,extract:true,fine:mode.value==='fine',yaw:initial.yaw,pitch:initial.pitch},source?[source.samples.buffer]:[]);
    }
    function fit(){
      if(!bounds||!canvas.clientWidth||!canvas.clientHeight)return;
      const span=1.22*Math.max(bounds[4],bounds[3]*canvas.clientHeight/canvas.clientWidth);
      camera.span*=span/initial.span;
      initial.span=span;
    }
    function receive({data,currentTarget}){
      if(worker!==currentTarget||!dialog.open)return;
      if(data.error){error(data.error);return;}
      if(data.file){
        saving=false;
        save.disabled=mode.disabled=false;save.textContent='Save GLB';
        try{download(new Blob([data.file],{type:'model/gltf-binary'}),name+'.glb');}
        catch(e){
          closing=false;info.textContent='Download failed. '+e.message;info.hidden=false;return;
        }
        if(closing)close();
      }else if(data.triangles){
        const {triangles,pitch,refined,risks}=data;
        if(!bounds){
          bounds=data.bounds;initial.target=bounds.slice(0,3);
          fit();camera=structuredClone(initial);
        }
        stats.textContent=triangles.toLocaleString()+' triangles · Grid spacing '+Number(pitch.toPrecision(4))+
          (refined?' · '+refined+' refined '+(refined===1?'cell':'cells'):'');
        risk.hidden=!risks;
        ready=true;draw();
      }else{
        drawing=false;
        if(!ready)return;
        const {pixels,w,h}=data;
        recycle=pixels;
        // A pending reset or resize supersedes the entire old frame.
        // During a continuous orbit still present each interactive frame.
        if(dirty&&(!data.fast||!fast)){draw();return;}
        if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
        ctx.putImageData(new ImageData(pixels,w,h),0,0);
        if(!dialog.dataset.ready){
          dialog.dataset.ready='true';mode.disabled=save.disabled=false;info.hidden=true;
        }
        if(dirty)draw();
      }
    }
    function close(){
      if(!dialog.open)return;
      if(saving){closing=true;info.hidden=false;info.textContent='Finishing GLB…';return;}
      dispose();dialog.close();view.focus({preventScroll:true});
      canvas.width=1;canvas.height=1;
    }
    dialog.oncancel=e=>{e.preventDefault();close();};
    $('close').onclick=close;
    $('reset').onclick=()=>{camera=structuredClone(initial);settle();};
    for(const button of [risk,wire])button.onclick=()=>{button.setAttribute('aria-pressed',!active(button));draw();};
    save.onclick=()=>{
      saving=true;info.hidden=true;
      save.disabled=mode.disabled=true;save.textContent='Saving…';
      worker.postMessage({download:true});
    };
    mode.onchange=()=>{density.value=mode.value;extract();};
    // Disabling a focused Save or Density control can move keyboard focus
    // to the body. Keep Escape and editing shortcuts inside this modal.
    window.addEventListener('keydown',e=>{
      if(!dialog.open)return;
      e.stopImmediatePropagation();
      if(e.key==='Escape'){e.preventDefault();close();}
      if((e.ctrlKey||e.metaKey)&&['o','s','r'].includes(e.key.toLowerCase()))e.preventDefault();
    },true);
    canvas.oncontextmenu=e=>e.preventDefault();
    canvas.onpointerdown=e=>{
      if(pressed||!ready)return;
      canvas.setPointerCapture(e.pointerId);
      pressed={id:e.pointerId,button:e.button,x:e.clientX,y:e.clientY,pan:e.shiftKey||e.button===1};
    };
    function moveTarget(dx,dy){
      const {yaw,pitch,target}=camera,sy=Math.sin(yaw),cy=Math.cos(yaw),sp=Math.sin(pitch),cp=Math.cos(pitch);
      camera.target=Cage.add(Cage.add(target,[cy,0,-sy],dx),[-sp*sy,cp,-sp*cy],dy);
    }
    ViewNavigation.touch(canvas,{
      begin(){
        pressed=null;
        const read=()=>structuredClone(camera),start=read();
        return {start,current:start,read};
      },
      update(session,first,now){
        if(!ready)return;
        const {span,target}=session.current,w=canvas.clientWidth,h=canvas.clientHeight;
        camera.target=target;
        camera.span=Math.max(initial.span*.002,Math.min(initial.span*20,span*first.distance/now.distance));
        moveTarget(((first.center[0]-w/2)*span-(now.center[0]-w/2)*camera.span)/h,
          ((h/2-first.center[1])*span-(h/2-now.center[1])*camera.span)/h);
        renderFast();
      },
      finish(session,keep){
        if(!keep)camera=session.start;
        settle();
      }
    });
    function travel(e){
      if(!ready||!canvas.clientHeight)return false;
      const dx=e.clientX-pressed.x,dy=e.clientY-pressed.y;
      pressed.x=e.clientX;pressed.y=e.clientY;
      if(!dx&&!dy)return false;
      if(pressed.pan){
        const k=camera.span/canvas.clientHeight;moveTarget(-dx*k,dy*k);
      }else{
        camera.yaw-=dx*.009;
        camera.pitch=Math.max(-Math.PI/2,Math.min(Math.PI/2,camera.pitch+dy*.009));
      }
      return true;
    }
    function endDrag(e){
      if(pressed?.id!==e.pointerId)return;
      // A pen can send the final displacement only on button release.
      const moved=(e.type==='pointerup'||e.type==='pointermove')&&travel(e);
      pressed=null;
      if(e.type==='pointermove'&&canvas.hasPointerCapture(e.pointerId))canvas.releasePointerCapture(e.pointerId);
      if(moved||fast)settle();
    }
    canvas.onpointermove=e=>{
      if(pressed?.id!==e.pointerId)return;
      if(ViewNavigation.releasedButton(e,pressed.button)){endDrag(e);return;}
      if(travel(e))renderFast();
    };
    canvas.onpointerup=canvas.onpointercancel=canvas.onlostpointercapture=endDrag;
    window.addEventListener('blur',()=>{
      if(!pressed)return;
      const id=pressed.id;pressed=null;
      if(canvas.hasPointerCapture(id))canvas.releasePointerCapture(id);
      if(fast)settle();
    });
    canvas.addEventListener('wheel',e=>{
      e.preventDefault();if(!ready)return;
      const r=canvas.getBoundingClientRect();if(!r.height||!e.deltaY)return;
      const d=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?r.height:1);
      const old=camera.span;
      camera.span=Math.max(initial.span*.002,Math.min(initial.span*20,old*Math.exp(Math.max(-2,Math.min(2,d*.001)))));
      const k=(old-camera.span)/r.height;
      moveTarget((e.clientX-r.x-r.width/2)*k,(r.y+r.height/2-e.clientY)*k);
      renderFast();
    },{passive:false});
    new ResizeObserver(()=>{fit();draw();}).observe(canvas);
    return (source,pose,filename)=>{
      if(dialog.open)return;
      dispose();name=filename;
      mode.value=density.value;save.textContent='Save GLB';risk.hidden=true;
      initial={...pose,target:Cage.add(pose.target,source.origin,-1)};
      dialog.showModal();
      camera=structuredClone(initial);
      try{
        const js='const prepare='+SurfaceExport.prepare.toString()+';('+workerMain.toString()+')();';
        url=URL.createObjectURL(new Blob([js],{type:'text/javascript'}));
        worker=new Worker(url);worker.onmessage=receive;
        worker.onerror=worker.onmessageerror=e=>{if(worker===e.currentTarget)error(e.message||'Could not start the mesh worker.');};
        extract(source);
      }catch(e){error(e.message);}
    };
  }
  return {create};
})();
