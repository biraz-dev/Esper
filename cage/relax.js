// Pick and space dabs on the displayed surface. Rust accumulates and validates
// each dab; the viewport reads the accepted cage once per animation frame.
const Relax=(()=>{
  function plan(wasm,base,plane,kind='relax',allowCrossing=false){
    const n=base.verts.length,c=base.cells.length,ptr=wasm.relax_stroke_input(n,c);
    if(!ptr)throw Error('This cage exceeds the brush limit.');
    const input=new Float64Array(wasm.memory.buffer,ptr,4*n+8*c);
    base.verts.forEach((p,i)=>input.set(p,3*i));
    const mobility=input.subarray(3*n,4*n);
    mobility.fill(1);
    for(const [edge,crease] of Object.entries(base.creases)){
      for(const id of edge.split('/').map(Number))mobility[id]=Math.min(mobility[id],1-crease);
    }
    for(const id of base.pins||[])mobility[id]=0;
    base.cells.forEach((cell,i)=>input.set(cell,4*n+8*i));
    if(!wasm.sculpt_stroke_begin(n,c,plane?.axis??-1,plane?.offset??0,kind==='inflate',allowCrossing))
      throw Error('Could not start the brush on this cage.');
    return {
      whole(gain){
        if(!wasm.sculpt_reset())throw Error('Could not restore the starting pose.');
        new Float64Array(wasm.memory.buffer,ptr,n).fill(gain);
        const result=wasm.relax_dab();
        if(result<0)throw Error('Could not apply the brush to this model.');
        return result;
      },
      dab(footprint,hit,reach,gain){
        const gains=new Float64Array(wasm.memory.buffer,ptr,n);
        gains.fill(0);footprint(hit,reach,gain,gains);
        const result=wasm.relax_dab();
        if(result<0)throw Error('Could not apply this brush dab.');
        return result;
      },
      exceeds(verts,tolerance){
        const p=new Float64Array(wasm.memory.buffer,wasm.relax_positions(),3*n),limit=tolerance*tolerance;
        for(let i=0;i<n;i++){
          const x=p[3*i]-verts[i][0],y=p[3*i+1]-verts[i][1],z=p[3*i+2]-verts[i][2];
          if(x*x+y*y+z*z>=limit)return true;
        }
        return false;
      },
      model(){
        const positions=new Float64Array(wasm.memory.buffer,wasm.relax_positions(),3*n);
        const verts=base.verts.map((p,i)=>{
          const at=i*3;
          return positions[at]===p[0]&&positions[at+1]===p[1]&&positions[at+2]===p[2]?
            p:[positions[at],positions[at+1],positions[at+2]];
        });
        const next={...base,verts};delete next.frozen;
        if(allowCrossing)next.freeform=true;
        return next;
      },
    };
  }

  function distance(a,b){return Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);}

  // Lengths follow the fitted cage edges. A missing chart or a disconnected
  // shell cannot provide a shortcut through a folded limb.
  function footprint(geometry,top,count){
    const corners=new Array(count),links=Array.from({length:count},()=>[]);
    for(const [id,index] of geometry.vertices)corners[id]=geometry.points[index];
    for(const {ids:[a,b]} of top.edges){
      const curve=geometry.edges.get(Cage.key([a,b]));
      if(!curve)continue;
      let length=0;
      for(let k=1;k<curve.length;k++){
        const p=geometry.points[curve[k-1]],q=geometry.points[curve[k]];
        if(!p||!q){length=Infinity;break;}
        length+=distance(p,q);
      }
      if(Number.isFinite(length)){links[a].push([b,length]);links[b].push([a,length]);}
    }
    const grids=new Map(top.surface.map(f=>[f,geometry.faces.get(Cage.key(f.ids))]));
    const dist=new Float64Array(count),queue=[];
    return ({item,anchor},reach,gain,gains)=>{
      const grid=grids.get(item),n=geometry.n;
      // Interpolate in the hit triangle's local frame. A small brush can be
      // narrower than the rounding error of a weighted sum of world positions.
      const origin=geometry.points[anchor[0][0]];
      const point=[0,0,0];let u=0,v=0;
      for(const [index,w] of anchor){
        const pos=grid.indexOf(index),p=geometry.points[index];
        u+=w*(pos%(n+1))/n;v+=w*Math.floor(pos/(n+1))/n;
        for(let k=0;k<3;k++)point[k]+=w*(p[k]-origin[k]);
      }
      u=Math.min(1,Math.max(0,u));v=Math.min(1,Math.max(0,v));
      const shape=[(1-u)*(1-v),u*(1-v),u*v,(1-u)*v];
      dist.fill(Infinity);queue.length=0;
      item.ids.forEach((id,i)=>{
        const corner=corners[id];
        if(!corner)return;
        const d=Math.hypot(corner[0]-origin[0]-point[0],corner[1]-origin[1]-point[1],corner[2]-origin[2]-point[2]);
        // The interior of a coarse quad responds through its four basis
        // controls. A fine brush gives distant controls a lighter touch.
        gains[id]=gain*shape[i]*(d>reach?reach/d:1);
        if(d<reach){dist[id]=d;queue.push(id);}
      });
      for(let i=0;i<queue.length;i++){
        const id=queue[i],d=dist[id],t=1-d/reach;
        gains[id]=Math.max(gains[id],gain*t*t*(3-2*t));
        for(const [neighbor,length] of links[id]){
          const cost=d+length;
          if(cost<reach&&cost<dist[neighbor]){dist[neighbor]=cost;queue.push(neighbor);}
        }
      }
    };
  }

  function create(view,host){
    const el=id=>document.getElementById(id);
    const panel=el('relax-options'),brush=el('relax-brush'),ring=el('relax-ring');
    const strength=el('relax-strength'),radius=el('relax-radius');
    const kind=el('brush-kind'),amount=el('brush-global'),actions=el('brush-global-actions');
    const brushName=()=>kind.selectedOptions[0].textContent;
    let globalEdit=null;
    let armed=false,stroke=null;
    let cursorPoint=null,cursorFrame=0,cursorPending=false,discAspect=1;
    let wheelRadius=radius.valueAsNumber;
    const exactSize=el('brush-radius-number');
    // Radius changes scale the current tangent disc. Only a new hit or
    // displayed surface needs another normal from the distance field.
    function sizeRing(){
      const diameter=2*radius.valueAsNumber;
      ring.style.width=diameter+'px';
      ring.style.height=Math.max(3,diameter*discAspect)+'px';
    }
    function syncSize(){
      exactSize.value=radius.value;
      if(!ring.hidden)sizeRing();
    }
    function syncStrength(){
      el('relax-strength-value').textContent=strength.value+'%';
      refreshCursor();
    }
    function resize(direction){
      const size=radius.valueAsNumber;
      radius.value=String(Math.round(size*(direction>0?1.2:1/1.2)));wheelRadius=radius.valueAsNumber;syncSize();
    }
    function wheelSize(delta){
      if(!delta||globalEdit)return;
      // Accumulate fractional trackpad travel before rounding the slider.
      wheelRadius=Math.max(+radius.min,Math.min(+radius.max,wheelRadius*Math.exp(Math.max(-1,Math.min(1,-delta*.002)))));
      const size=Math.round(wheelRadius);
      if(size===radius.valueAsNumber)return;
      radius.value=String(size);syncSize();
    }
    strength.oninput=syncStrength;radius.oninput=()=>{wheelRadius=radius.valueAsNumber;syncSize();};
    exactSize.oninput=()=>{
      if(!Number.isFinite(exactSize.valueAsNumber)||!exactSize.validity.valid)return;
      radius.value=exactSize.value;wheelRadius=radius.valueAsNumber;
      if(!ring.hidden)sizeRing();
    };
    exactSize.onchange=()=>{
      if(Number.isFinite(exactSize.valueAsNumber))radius.value=String(Math.round(exactSize.valueAsNumber));
      wheelRadius=radius.valueAsNumber;syncSize();
    };
    exactSize.onkeydown=e=>{if(e.key==='Enter'){exactSize.blur();view.focus({preventScroll:true});}};
    function cursor(p,covered){
      cursorPoint=p;cursorPending=false;
      const disc=covered&&host.disc(...p);
      discAspect=disc?disc.aspect:1;
      ring.hidden=false;sizeRing();
      ring.style.transform='translate('+p[0]+'px,'+p[1]+'px) translate(-50%,-50%) rotate('+(disc?disc.angle:0)+'rad)';
      ring.dataset.state=disc&&strength.valueAsNumber>0?(stroke?'painting':'ready'):'outside';
    }
    function refreshCursor(){
      if(!armed||globalEdit||ring.hidden||!cursorPoint||host.navigating())return;
      const covered=strength.valueAsNumber>0&&(stroke?stroke.target.pick(...cursorPoint):host.covered(...cursorPoint));
      cursor(cursorPoint,!!covered);
    }
    function moveCursor(p){
      cursorPoint=p;
      // Show the first hit immediately. A pen may send several more positions
      // before paint; only the last one needs a surface normal for the disc.
      if(!cursorFrame||ring.hidden){
        ring.hidden=false;refreshCursor();
      }else cursorPending=true;
      if(!cursorFrame)cursorFrame=requestAnimationFrame(()=>{
        cursorFrame=0;
        if(cursorPending)refreshCursor();
      });
    }
    function flush(){
      if(globalEdit?.dirty){
        const g=globalEdit;g.dirty=false;
        const result=g.plan.whole(amount.valueAsNumber/100);
        g.changed=!!(result&1);
        if(g.changed||g.shown)host.preview(g.changed?g.plan.model():g.base);
        g.shown=g.changed;
        el('brush-global-apply').disabled=!g.changed;
        if(result>>1)host.limit((result>>1)-1);
        else host.message(g.changed?'Previewing '+brushName().toLowerCase()+' across the model.':'No surface controls moved at this amount.');
      }
      if(!stroke?.dirty)return;
      const s=stroke,model=s.plan.model();
      clearTimeout(s.timer);s.timer=0;s.queued=false;s.dirty=false;
      host.preview(model);s.lastShown=model.verts;s.lastPreview=performance.now();
    }
    function queuePreview(s){
      s.dirty=true;if(s.queued)return;
      const remaining=s.lastPreview+50-performance.now();
      const pixel=s.target.frame.span/s.target.frame.height;
      // Several small dabs can add up to a visible move. Give them a quarter
      // pixel or 50 ms, then show the accumulated pose. Release always flushes.
      function request(){s.timer=0;s.queued=true;host.draw();}
      if(!s.lastShown||remaining<=0||s.plan.exceeds(s.lastShown,pixel*.25)){
        clearTimeout(s.timer);request();
      }else if(!s.timer)s.timer=setTimeout(request,remaining);
    }
    function end(commit){
      if(!stroke)return false;
      const s=stroke;
      if(commit&&s.dirty){flush();host.draw();}
      clearTimeout(s.timer);
      stroke=null;
      if(view.hasPointerCapture(s.pointer))view.releasePointerCapture(s.pointer);
      if(commit&&s.lastShown)host.commit(s.before,brushName()+' brush');
      if(!commit&&s.lastShown)host.restore(s.before);
      else if(!commit&&s.queued)host.settle();
      if(commit&&!s.lastShown&&s.limitedCell<0)host.message('These controls are held or already smooth.');
      return true;
    }
    function finishGlobal(commit){
      if(!globalEdit)return false;
      if(commit)flush();
      const g=globalEdit;globalEdit=null;view.dataset.relax='brush';
      if(actions.contains(document.activeElement))amount.focus({preventScroll:true});
      amount.value='0';el('brush-global-value').textContent='0%';actions.hidden=true;
      if(commit&&g.changed){host.commit(g.before,brushName()+' whole model');host.message(brushName()+' applied to the model.');}
      else if(g.shown)host.restore(g.before);
      else host.settle();
      return true;
    }
    amount.oninput=()=>{
      if(stroke)cancelStroke();
      const value=amount.valueAsNumber;
      el('brush-global-value').textContent=value+'%';
      if(!value){finishGlobal(false);host.message('Starting shape restored.');return;}
      try{
        globalEdit||=host.start(kind.value,true);view.dataset.relax='preview';
        actions.hidden=false;globalEdit.dirty=true;el('brush-global-apply').disabled=false;
        ring.hidden=true;host.draw();
      }catch(error){finishGlobal(false);amount.value='0';el('brush-global-value').textContent='0%';host.message(error.message);}
    };
    el('brush-global-apply').onclick=()=>finishGlobal(true);
    el('brush-global-cancel').onclick=()=>{finishGlobal(false);host.message('Whole-model preview canceled.');};
    kind.onchange=()=>{cancelStroke();host.message(brushName()+' brush ready.');};
    function cancelStroke(){
      if(finishGlobal(false))return true;
      if(!end(false))return false;
      ring.hidden=true;return true;
    }
    function close(){
      if(!armed)return false;
      cancelStroke();armed=false;panel.hidden=true;ring.hidden=true;
      delete view.dataset.relax;brush.setAttribute('aria-pressed','false');host.display(false);
      return true;
    }
    function resume(point){
      armed=true;panel.hidden=false;view.dataset.relax='brush';
      brush.setAttribute('aria-pressed','true');syncSize();syncStrength();host.display(true);
      if(point)moveCursor(point);
    }
    brush.onclick=e=>{
      if(close()){host.message('Brush closed.');return;}
      host.cancel();resume();
      host.message(e.pointerType==='touch'?'Paint with one finger. Use two fingers to pan or zoom.':
        'Paint on the surface. Shift-scroll or use [ and ] for brush size.');
      host.reveal();
      if(getComputedStyle(panel).position!=='fixed'){
        const inspector=panel.closest('aside'),box=panel.getBoundingClientRect(),bounds=inspector.getBoundingClientRect();
        if(box.top<bounds.top)inspector.scrollTop+=box.top-bounds.top-8;
        else if(box.bottom>bounds.bottom)inspector.scrollTop+=box.bottom-bounds.bottom+8;
      }
      view.focus({preventScroll:true});
    };
    el('relax-done').onclick=()=>{if(globalEdit)finishGlobal(true);close();host.message('Brush closed.');view.focus({preventScroll:true});};

    function dab(hit,fraction=1){
      if(!hit||strength.valueAsNumber===0)return;
      const s=stroke,reach=radius.valueAsNumber*s.target.frame.span/s.target.frame.height;
      const result=s.plan.dab(s.footprint,hit,reach,strength.valueAsNumber/100*fraction);
      if(result&1)queuePreview(s);
      const cell=(result>>1)-1;
      if(cell>=0&&cell!==s.limitedCell){
        s.limitedCell=cell;host.limit(cell);
      }
    }
    function sample(x,y){
      const s=stroke,dx=x-s.last[0],dy=y-s.last[1],distance=Math.hypot(dx,dy);
      if(!distance)return;
      const spacing=Math.max(3,radius.valueAsNumber*.2);
      const total=s.phase+distance/spacing,count=Math.floor(total+1e-10);
      for(let i=1;i<=count;i++){
        const t=Math.min(1,(i-s.phase)*spacing/distance);
        dab(s.target.pick(s.last[0]+dx*t,s.last[1]+dy*t));
      }
      s.phase=Math.max(0,total-count);s.last=[x,y];
    }
    const consume=e=>{e.preventDefault();e.stopImmediatePropagation();};
    const control=target=>target.closest('button,summary,nav,input,select');
    // A stroke samples one fixed depth image. A layout shift beneath
    // a captured pointer would paint a streak on release.
    function cancelShiftedStroke(rect){
      const start=stroke.viewport;
      if(rect.left===start.left&&rect.top===start.top&&rect.width===start.width&&rect.height===start.height)return false;
      cancelStroke();
      host.message('Stroke canceled because the viewport moved.');
      return true;
    }
    document.addEventListener('scroll',()=>{
      if(stroke)cancelShiftedStroke(view.getBoundingClientRect());
    },{capture:true,passive:true});
    view.addEventListener('pointerdown',e=>{
      if(!armed||control(e.target))return;
      // The entire viewport is available to inspect an unapplied slider preview.
      if(globalEdit)return;
      if(stroke){consume(e);return;}
      if(e.altKey||e.button!==0||host.navigating()){ring.hidden=true;return;}
      const viewport=view.getBoundingClientRect(),p=host.local(e,viewport);
      try{
        const target=host.target(...p);
        if(!target){ring.hidden=true;return;} // Empty space keeps its orbit/pan gesture.
        consume(e);view.focus({preventScroll:true});
        if(!target.hit||strength.valueAsNumber===0){
          cursor(p,false);host.message(target.hit?'Brush strength is 0%.':'There is no editable surface under this point.');return;
        }
        stroke={...host.start(kind.value),target,viewport,pointer:e.pointerId,last:p,phase:0,limitedCell:-1,lastPreview:0};
        view.setPointerCapture(e.pointerId);cursor(p,true);dab(target.hit);
      }catch(error){consume(e);cancelStroke();host.message(error.message);}
    },true);
    function releaseStroke(e,p){
      consume(e);sample(...p);
      const hit=stroke.target.pick(...p);
      if(stroke.phase>1e-8)dab(hit,stroke.phase);
      end(true);
      if(e.pointerType==='touch'||e.buttons)ring.hidden=true;else cursor(p,!!hit);
    }
    view.addEventListener('pointermove',e=>{
      if(!armed)return;
      if(globalEdit){ring.hidden=true;return;}
      if(stroke&&e.pointerId!==stroke.pointer)return;
      if(!stroke&&(e.buttons||e.altKey||host.navigating()||control(e.target))){ring.hidden=true;return;}
      const rect=view.getBoundingClientRect(),p=host.local(e,rect);
      if(stroke){
        if(cancelShiftedStroke(rect)){consume(e);return;}
        // Pen drivers can combine several curved-path samples in one event.
        // Read the viewport origin once for the entire packet.
        for(const q of e.getCoalescedEvents?.()||[])sample(q.clientX-rect.left,q.clientY-rect.top);
        // With a barrel or another mouse button held, lifting the tip or
        // primary button arrives as a move until the remaining button lifts.
        if(ViewNavigation.releasedButton(e)){releaseStroke(e,p);return;}
        sample(...p);
      }
      moveCursor(p);consume(e);
    },true);
    view.addEventListener('pointerup',e=>{
      if(stroke?.pointer!==e.pointerId)return;
      const rect=view.getBoundingClientRect();
      if(cancelShiftedStroke(rect)){consume(e);return;}
      releaseStroke(e,host.local(e,rect));
    },true);
    for(const name of ['pointercancel','lostpointercapture'])view.addEventListener(name,e=>{
      if(stroke?.pointer===e.pointerId)cancelStroke();
    },true);
    view.addEventListener('pointerleave',()=>{ring.hidden=true;});
    host.onControlUse(e=>{
      if(!armed||panel.contains(e.target)||e.target.closest('#relax-brush,#undo,#redo,#history-menu,#history-menu-button,#file-menu,#project-input,#view-menu,#view-axis,#fit,#frame-selection,#cage,#on-surface,#grid,#material,label[for=material],#lighting-options,.viewport-help'))return;
      if(e.target.closest('button,input,select,summary,label'))close();
    },true);
    return {close,resume,cancelStroke,flush,resize,wheelSize,refreshCursor,previewing:()=>!!globalEdit,applyGlobal:()=>finishGlobal(true),active:()=>armed,editing:()=>!!stroke||!!globalEdit,
      before:()=>stroke?.before||globalEdit?.before,strokeFrame:()=>stroke?.target.frame};
  }
  return {plan,footprint,create};
})();
