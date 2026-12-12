// A midpoint cut runs along a dyadic row of each crossed parent face. Those
// samples are already projected onto the displayed SDF. Hover needs neither
// a replacement cage nor a field rebuild.
const LoopCutTool=(()=>{
  function distance(segments,x,y){
    let best=Infinity;
    for(const s of segments){
      const dx=s.ex-s.x,dy=s.ey-s.y;
      const t=Math.max(0,Math.min(1,((x-s.x)*dx+(y-s.y)*dy)/(dx*dx+dy*dy||1)));
      best=Math.min(best,Math.hypot(x-s.x-t*dx,y-s.y-t*dy));
    }
    return best;
  }
  function seedAt(frame,x,y,previous,depth){
    const {surface,geometry}=frame;
    const face=surface.pick('face',x,y,depth);
    if(!face)return surface.pick('edge',x,y)?.item;
    // Only consider borders of the frontmost chart under the pointer. A
    // neighboring limb can have a closer edge in the same screen pixels.
    const ids=face.item.ids;
    const borders=ids.map((id,i)=>surface.curves.get(Cage.key([id,ids[(i+1)%4]])));
    const scores=borders.map(c=>distance(c.segments,x,y));
    const nearest=Math.min(...scores);
    if(!Number.isFinite(nearest)){
      // Fusion can hide every boundary of a small exposed patch. Choose the
      // sheet using its own chart coordinates, even there.
      const grid=geometry.faces.get(Cage.key(ids)),n=geometry.n;
      let u=0,v=0;
      for(const [index,weight] of face.anchor){
        const j=grid.indexOf(index);
        u+=weight*(j%(n+1))/n;v+=weight*Math.floor(j/(n+1))/n;
      }
      return borders[[v,1-u,1-v,u].indexOf(Math.min(v,1-u,1-v,u))].edge;
    }
    const old=borders.findIndex(c=>c.edge===previous);
    if(old>=0&&scores[old]<=nearest+3)return previous;
    return borders[scores.indexOf(nearest)].edge;
  }
  function midpointPath(plan,faces,{geometry,surface}){
    const rails=new Set((plan.previewRails||plan.rails).map(Cage.key)),path=new Path2D();
    const n=geometry.n,stride=n+1,mid=n/2;
    for(const face of faces){
      const ids=face.ids;
      const grid=geometry.faces.get(Cage.key(ids));
      for(let side=0;side<2;side++){
        if(!rails.has(Cage.key([ids[side],ids[side+1]])))continue;
        const first=side===0?mid:mid*stride,step=side===0?stride:1;
        surface.visiblePath(Array.from({length:stride},(_,i)=>grid[first+i*step]),path);
      }
    }
    return path;
  }
  function create(view,button,{read,projectDepth,local,trackPointer,navigating,cancelOrbit,repaint,message,commit,plan=Cage.planLoop}){
    let session=null;
    function prompt(){
      return session.touch?'Touch and slide to preview. Lift to cut, or tap Loop cut to cancel.':
        'Hover near an edge to preview a cut. Click to insert · Esc to cancel.';
    }
    function close(){
      const s=session;session=null;s.listeners.abort();
      if(s.pointer!==null&&view.hasPointerCapture(s.pointer))view.releasePointerCapture(s.pointer);
      delete view.dataset.loopCut;button.setAttribute('aria-pressed','false');
      s.previous?.setAttribute('aria-pressed','true');
    }
    function cancel(){
      if(!session)return false;
      close();cancelOrbit();repaint();message('Loop cut canceled.');return true;
    }
    function update(frame,precise=false){
      const s=session,p=s.point;
      const edge=frame&&p?seedAt(frame,...p,s.seed,precise?projectDepth(...p):undefined):null;
      const changed=edge!==s.seed;
      if(changed){
        s.seed=edge;s.plan=null;s.path=null;
        if(edge){
          try{s.plan=plan(s.before.model,edge,s.wasm);}
          catch(error){message(error.message+' Hover another edge.');}
          if(s.plan){
            const cells=s.plan.previewCells??s.plan.cells.length-s.before.model.cells.length;
            message((s.plan.twisted?'Twisted loop · midpoint only':cells+(cells===1?' cell':' cells')+' · midpoint cut')+(s.touch?' · Lift to cut.':' · Click to insert · Esc to cancel.'));
          }
        }else message(prompt());
      }
      if(s.surface!==frame?.surface||changed){
        s.surface=frame?.surface;
        s.path=frame&&s.plan?midpointPath(s.plan,s.faces,frame):null;
        return true;
      }
      return false;
    }
    function paint(ink,creases){
      const frame=read();
      if(!frame)return;
      frame.surface.paint(ink,'edge',creases,null,null);
      // A refined frame, resize, or orbit has its own depth visibility.
      if(session.surface!==frame.surface)update(frame);
      if(!session.path)return;
      ink.save();ink.lineCap='round';ink.lineJoin='round';ink.setLineDash([]);
      ink.strokeStyle='rgba(59,40,16,.85)';ink.lineWidth=4.6;ink.stroke(session.path);
      ink.strokeStyle='#ffd274';ink.lineWidth=2.6;ink.stroke(session.path);ink.restore();
    }
    function arm(before,faces,wasm,point,touch){
      const listeners=new AbortController(),opts={capture:true,signal:listeners.signal};
      const capture=ViewNavigation.captureInView(view,opts,cancel);
      const previous=button.parentElement.querySelector('[data-tool][aria-pressed=true]');
      session={before,faces,wasm,listeners,previous,point,touch,pointer:null,overControl:false,seed:null,plan:null,path:null,surface:null};
      previous?.setAttribute('aria-pressed','false');button.setAttribute('aria-pressed','true');
      view.dataset.loopCut='';view.focus({preventScroll:true});message(prompt());repaint();
      const control=target=>target?.closest('#view-axis,#view-menu,#component-tools');
      // A captured event targets the viewport even over its floating tools
      // or the inspector. Check the actual element under the pointer there.
      function overCanvas(e){
        const target=document.elementFromPoint(e.clientX,e.clientY);
        return view.contains(target)&&!control(target);
      }
      const stop=e=>{e.preventDefault();e.stopImmediatePropagation();};
      function move(point,precise=false){
        session.point=point;trackPointer(point);
        if(update(read(),precise))repaint();
      }
      function accept(){
        if(!session.plan)return;
        const {plan,before}=session;close();commit({plan,before});
      }
      view.addEventListener('pointerdown',e=>{
        if(control(e.target)||navigating())return;
        if(e.button===1||e.altKey){move(null);return;}
        stop(e);
        if(e.button===2){cancel();return;}
        if(e.button!==0||session.pointer!==null)return;
        session.touch=e.pointerType==='touch';session.pointer=e.pointerId;capture(e.pointerId);move(local(e),true);
      },opts);
      view.addEventListener('contextmenu',e=>{stop(e);cancel();},opts);
      view.addEventListener('pointermove',e=>{
        if(navigating())return;
        if(e.buttons&2){stop(e);cancel();return;}
        if(session.pointer!==null&&session.pointer!==e.pointerId)return;
        if(session.pointer!==null&&!view.hasPointerCapture(e.pointerId)){stop(e);cancel();return;}
        if(session.pointer!==null){
          if(ViewNavigation.releasedButton(e)){finishPointer(e);return;}
          stop(e);
          if(!overCanvas(e)){
            if(!session.overControl){move(null);session.overControl=true;message('Release to cancel the cut.');}
            return;
          }
          if(session.overControl){session.overControl=false;message(prompt());}
          move(local(e));return;
        }
        if(control(e.target)){move(null);return;}
        stop(e);move(local(e));
      },opts);
      view.addEventListener('pointerleave',()=>{if(session.pointer===null)move(null);},opts);
      function finishPointer(e){
        if(e.pointerId!==session.pointer)return;
        stop(e);
        if(!view.hasPointerCapture(e.pointerId)){cancel();return;}
        if(!overCanvas(e)){cancel();return;}
        session.pointer=null;view.releasePointerCapture(e.pointerId);
        move(local(e),true);accept();
      }
      view.addEventListener('pointerup',finishPointer,opts);
      for(const type of ['pointercancel','lostpointercapture'])view.addEventListener(type,e=>{
        if(e.pointerId===session.pointer){stop(e);cancel();}
      },opts);
      document.addEventListener('pointerdown',e=>{
        if(!view.contains(e.target)&&!e.target.closest('#component-tools,#undo,#redo'))cancel();
      },opts);
      window.addEventListener('keydown',e=>{
        const k=e.key.toLowerCase(),modifier=e.ctrlKey||e.metaKey;
        if(['control','meta','shift','alt'].includes(k))return;
        if(k==='escape'&&e.target.closest?.('#view-menu[open]'))return;
        if(k==='tab'||modifier&&['o','s'].includes(k)){cancel();return;}
        stop(e);
        if(k==='escape'||modifier&&k==='z')cancel();
        else if(k==='enter'&&!e.repeat)accept();
      },opts);
    }
    return {arm,paint,cancel,active:()=>!!session};
  }
  return {create};
})();
