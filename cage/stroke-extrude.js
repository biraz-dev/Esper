// Draw a spine in the viewport and carry the selected quad patch along it.
const StrokeExtrude=(()=>{
  const errors=['','Select one connected patch with a usable outward direction.','Draw a longer stroke outward from the selected patch.',
    'The stroke would fold a cell. Draw a wider turn or reduce the twist.','This stroke needs more rings than the cage can hold. Use a smaller patch or a shorter path.',
    'Enter a positive tip size and a finite twist.'];
  function check(code){if(code)throw Error(errors[code]||'Could not build this stroke.');}
  function single(wasm,model,faces){
    const layer=Cage.planExtrusion(model,faces),{corners,cells}=layer.frame;
    const roots=corners.map(c=>c.source),c=cells.length,n=roots.length;
    if(new Set(roots).size!==n)throw Error(errors[1]);
    const input=new Float64Array(n*3+c*8);
    roots.forEach((id,i)=>input.set(model.verts[id],3*i));
    cells.forEach((cell,i)=>input.set(cell,n*3+i*8));
    let ptr=wasm.stroke_input(input.length);
    new Float64Array(wasm.memory.buffer,ptr,input.length).set(input);
    check(wasm.stroke_profile(n,c));
    const frame=Array.from(new Float64Array(wasm.memory.buffer,wasm.stroke_result(),7));
    function positions(offsets,tip,twist,capacity){
      const len=input.length+offsets.length*3;ptr=wasm.stroke_input(len);
      const target=new Float64Array(wasm.memory.buffer,ptr,len);target.set(input);
      offsets.forEach((point,i)=>target.set(point,input.length+3*i));
      check(wasm.stroke_sweep(n,c,offsets.length,capacity,tip,twist));
      const out=wasm.stroke_result(),count=new Float64Array(wasm.memory.buffer,out,1)[0];
      const data=new Float64Array(wasm.memory.buffer,out+8,count*n*3);
      return Array.from({length:count},(_,r)=>roots.map((_,i)=>Array.from(data.subarray((r*n+i)*3,(r*n+i+1)*3))));
    }
    const crease=[];
    for(const [name,weight] of Object.entries(layer.creases)){
      const [a,b]=name.split('/').map(Number),start=model.verts.length;
      if(a>=start&&b>=start)crease.push([a-start,b-start,weight]);
    }
    function append(base,rings){
      let ids=roots,caps=faces,next={...base,verts:base.verts.slice(),cells:base.cells.slice(),creases:{...base.creases}};
      if(base.detail){
        // Rebind the visible chart at each layer. Faces still carry inherited
        // inset, crease and loop-cut detail after subsequent cage edits.
        for(const ring of rings){
          const coordinates=new Map(ids.map((id,i)=>[id,ring[i]]));
          const plan=next.verts.length===model.verts.length&&base===model?layer:Cage.planExtrusion(next,caps);
          const section=Cage.beginExtrusion(next,caps,(_,frame)=>frame.corners.map(({source})=>coordinates.get(source)),1,plan);
          const capIds=new Map(section.frame.corners.map(({source,cap})=>[source,cap]));
          ids=ids.map(id=>capIds.get(id));caps=section.caps;
        }
      }else{
        delete next.frozen;
        for(const ring of rings){
          const start=next.verts.length,first=next.cells.length;
          next.verts.push(...ring);
          const additions=cells.map(code=>code.map(slot=>slot%2?start+(slot>>1):ids[slot>>1]));
          next.cells.push(...additions);
          for(const [a,b,w] of crease)next.creases[Cage.key([start+a,start+b])]=w;
          caps=faces.map(({fi},i)=>({fi,ci:first+i,ids:Cage.faces[fi].map(k=>additions[i][k])}));
          ids=ring.map((_,i)=>start+i);
        }
        Cage.transferJunctions(base,next);
      }
      return {model:next,caps};
    }
    const center=frame.slice(0,3),normal=frame.slice(3,6);
    const width=Math.max(...roots.map(id=>{
      const arm=Cage.add(model.verts[id],center,-1);
      return Cage.length(Cage.cross(arm,normal));
    }));
    return {center,normal,size:Math.max(frame[6],1.5*width),corners:n,roots,faces,positions,append};
  }

  function islands(faces){
    const byEdge=new Map();
    faces.forEach((f,i)=>f.ids.forEach((a,j)=>{
      const edge=Cage.key([a,f.ids[(j+1)%4]]),list=byEdge.get(edge)||[];
      list.push(i);byEdge.set(edge,list);
    }));
    const seen=new Set(),result=[];
    faces.forEach((_,i)=>{
      if(seen.has(i))return;
      const found=[i];seen.add(i);
      for(const k of found)faces[k].ids.forEach((a,j)=>{
        for(const h of byEdge.get(Cage.key([a,faces[k].ids[(j+1)%4]])))if(!seen.has(h)){seen.add(h);found.push(h);}
      });
      result.push(found.map(j=>faces[j]));
    });
    return result;
  }
  function prepare(wasm,base,faces,active,plane){
    const parts=islands(faces),keys=list=>new Set(list.map(f=>Cage.key(f.ids)));
    if(!parts.length||parts.length>(plane?2:1))throw Error(errors[1]);
    const primary=parts.find(p=>p.some(f=>Cage.key(f.ids)===Cage.key(active.ids)))||parts[0];
    let source=single(wasm,base,primary);
    let mirror=null,mirrorRails=null,onPlane=false;
    if(plane){
      const mates=Symmetry.mates(wasm,base,primary,plane);
      const seed=keys(primary),same=mates.filter(f=>seed.has(Cage.key(f.ids))).length;
      if(same&&same!==primary.length)throw Error('Select a complete symmetric patch, or a patch on just one side.');
      onPlane=same===primary.length;
      if(parts.length===2){
        const other=keys(parts.find(p=>p!==primary));
        if(onPlane||other.size!==mates.length||mates.some(f=>!other.has(Cage.key(f.ids))))throw Error('For two stroke patches, select a matching mirrored pair.');
      }
      if(!onPlane){
        const combined=primary.concat(mates);
        if(islands(combined).length===1){
          // The two footprints meet along the center seam. Carry one connected
          // cross-section, so every seam rail has exactly one control per ring.
          source=single(wasm,base,combined);onPlane=true;
        }else{
          mirror=single(wasm,base,mates);
          const {partners}=Symmetry.plan(wasm,base,plane);
          const order=new Map(source.roots.map((id,i)=>[id,i]));
          mirrorRails=mirror.roots.map(id=>order.get(partners[id]));
          if(mirrorRails.includes(undefined))throw Error('The two patches have different sweep rails.');
        }
      }
    }
    const capacity=Math.min(Math.floor((64-base.cells.length)/(source.faces.length+(mirror?.faces.length||0))),
      Math.floor((512-base.verts.length)/(source.corners+(mirror?.corners||0))));
    if(capacity<1)throw Error(errors[4]);
    const starts=keys(source.faces.concat(mirror?.faces||[]));
    const receivers=Cage.topology(base).surface.filter(f=>!starts.has(Cage.key(f.ids)));
    function dock(model,caps){
      const targets=receivers.concat(caps),n=model.verts.length;
      const length=n*3+4*(caps.length+targets.length),ptr=wasm.stroke_input(length);
      const buf=new Float64Array(wasm.memory.buffer,ptr,length);
      model.verts.forEach((p,i)=>buf.set(p,3*i));
      caps.concat(targets).forEach((f,i)=>buf.set(f.ids,3*n+4*i));
      if(!wasm.stroke_receivers(n,caps.length,targets.length))return null;
      const matches=Array.from(new Float64Array(wasm.memory.buffer,ptr,caps.length));
      // Two mirrored caps arriving on the center plane identify each other.
      // Send that one interface to the existing native weld exactly once.
      const pairs=caps.flatMap((cap,i)=>{
        const j=matches[i];return j>=receivers.length&&j-receivers.length<i?[]:[[cap,targets[j]]];
      });
      const joined=Cage.stitchFacePairs(model,pairs,base.cells.length);
      const cells=new Set(caps.map(f=>f.ci));
      return {model:joined.model,caps:joined.walls.filter(f=>cells.has(f.ci)),welds:pairs.length,packed:joined.packed};
    }
    function build(offsets,tip,twist){
      const path=onPlane?offsets.map(v=>v.map((x,i)=>i===plane.axis?0:x)):offsets;
      const rings=source.positions(path,tip,onPlane?0:twist,capacity);
      let {model,caps}=source.append(base,rings);
      if(mirror){
        const paired=rings.map(ring=>mirrorRails.map((index,i)=>{
          const shift=Cage.add(ring[index],base.verts[source.roots[index]],-1);
          return Cage.add(base.verts[mirror.roots[i]],Symmetry.direction(shift,plane));
        }));
        const result=mirror.append(model,paired);model=result.model;caps=caps.concat(result.caps);
      }
      const welded=dock(model,caps);
      if(plane)Symmetry.plan(wasm,welded?.model||model,plane);
      if(welded)return {...welded,rings:rings.length};
      return {model,caps,rings:rings.length,packed:Cage.pack(model)};
    }
    return {build,center:source.center,normal:source.normal,size:source.size,onPlane,plane};
  }

  // Retain the screen projection of the drawn curve. When the selected patch
  // faces the camera, a short depth ramp gives the first ring room to turn.
  function lift(points,frame,profile){
    const k=frame.span/frame.height,[x,y]=points[0];
    const facing=Cage.dot(profile.normal,frame.f),reach=1.2*profile.size;
    let distance=0;
    return points.map((p,i)=>{
      if(i)distance+=Math.hypot(p[0]-points[i-1][0],p[1]-points[i-1][1])*k;
      const depth=facing*reach*(-Math.expm1(-distance/(0.5*profile.size)));
      const plane=Cage.add(frame.r.map(v=>v*(p[0]-x)*k),frame.u,(y-p[1])*k);
      return Cage.add(plane,frame.f,depth);
    });
  }

  function create(view,button,options,{read,local,project,preview,restore,commit,repaint,message,onControlUse}){
    const $=s=>options.querySelector(s),apply=$('#stroke-apply'),tip=$('#stroke-tip'),twist=$('#stroke-twist');
    const layer=document.querySelector('#stroke-guide'),line=layer.querySelector('polyline'),origin=layer.querySelector('circle');
    let session=null,raf=0;
    function paint(){
      if(!session)return;
      const {profile,path}=session,p=project(profile.center);
      origin.setAttribute('cx',p[0]);origin.setAttribute('cy',p[1]);
      const points=path.map(v=>project(Cage.add(profile.center,v)));
      line.setAttribute('points',points.map(q=>q[0]+','+q[1]).join(' '));
    }
    function labels(){
      $('#stroke-tip-value').value=tip.value+'%';$('#stroke-twist-value').value=twist.value+'°';
    }
    function needsPreview(s){
      return s?.points.length>1&&(s.points.at(-1)!==s.evaluatedPoint||tip.value!==s.evaluatedTip||twist.value!==s.evaluatedTwist);
    }
    function evaluate(){
      if(raf){cancelAnimationFrame(raf);raf=0;}
      const s=session;
      if(!needsPreview(s))return;
      if(s.points.at(-1)!==s.evaluatedPoint){
        s.path=lift(s.points,s.frame,s.profile);
        if(s.profile.onPlane)for(const p of s.path)p[s.profile.plane.axis]=0;
        paint();s.evaluatedPoint=s.points.at(-1);
      }
      s.evaluatedTip=tip.value;s.evaluatedTwist=twist.value;
      try{
        const result=s.profile.build(s.path,Number(tip.value)/100,Number(twist.value));
        preview(result);s.result=result;apply.disabled=false;layer.removeAttribute('data-error');
        message(result.welds?'Weld · '+result.welds+' matching '+(result.welds===1?'cap.':'caps.')+' Choose Apply stroke to join.':
          result.rings+' '+(result.rings===1?'ring':'rings')+' · Adjust the tip and twist, then choose Apply stroke.');
      }catch(error){
        if(s.result)restore(s.before);
        s.result=null;apply.disabled=true;layer.setAttribute('data-error','');message(error.message);
      }
    }
    function queue(){
      if(!raf&&needsPreview(session))raf=requestAnimationFrame(()=>{raf=0;evaluate();});
    }
    function close(){
      const s=session;session=null;
      if(raf){cancelAnimationFrame(raf);raf=0;}
      s.events.abort();
      if(s.pointer!==null&&view.hasPointerCapture(s.pointer))view.releasePointerCapture(s.pointer);
      layer.setAttribute('hidden','');delete view.dataset.stroke;options.hidden=true;
      button.setAttribute('aria-pressed','false');return s;
    }
    function cancel(){
      if(!session)return false;
      const s=close();if(s.result)restore(s.before);else repaint();
      message('Stroke canceled.');return true;
    }
    function accept(){
      if(raf)evaluate();
      if(!session?.result)return;
      const s=close();commit(s.before,s.result);view.focus({preventScroll:true});
      message(s.result.welds?'Stroke welded. Matching caps now share one interface.':
        'Stroke extrusion applied. '+s.result.caps.length+' tip '+(s.result.caps.length===1?'face selected.':'faces selected.'));
    }
    function arm(){
      const initial=read(),{profile}=initial;
      session={...initial,events:new AbortController(),pointer:null,points:[],path:[],result:null};
      const s=session,opts={capture:true,signal:s.events.signal};
      const capture=ViewNavigation.captureInView(view,opts,cancel);
      button.setAttribute('aria-pressed','true');view.dataset.stroke='ready';
      options.hidden=false;apply.disabled=true;tip.value=100;twist.value=0;twist.disabled=profile.onPlane;labels();
      layer.removeAttribute('data-error');layer.removeAttribute('hidden');paint();
      view.focus({preventScroll:true});
      message(profile.onPlane?'Draw from the selected patch along the mirror plane.':'Draw outward from the selected patch. Release to adjust taper and twist.');
      const stop=e=>{e.preventDefault();e.stopImmediatePropagation();};
      const tools='#view-menu,#view-axis,#component-tools';
      view.addEventListener('pointerdown',e=>{
        if(e.target.closest(tools))return;
        if(e.button===2){stop(e);cancel();return;}
        if(e.altKey||e.button!==0)return;
        stop(e);if(s.pointer!==null)return;
        if(raf){cancelAnimationFrame(raf);raf=0;}
        if(s.result)restore(s.before);
        s.result=null;apply.disabled=true;layer.removeAttribute('data-error');
        s.frame=initial.camera();s.points=[local(e)];s.path=[];s.pointer=e.pointerId;
        view.dataset.stroke='drawing';capture(s.pointer);paint();
      },opts);
      function append(e,rect){
        const p=local(e,rect),last=s.points.at(-1);
        if(Math.hypot(p[0]-last[0],p[1]-last[1])<1.75)return;
        if(s.points.length>=1024)s.points=s.points.filter((_,i)=>i%2===0);
        s.points.push(p);
      }
      function drawPointer(e){
        if(e.pointerId!==s.pointer)return;
        stop(e);
        if(e.buttons&2){cancel();return;}
        const rect=view.getBoundingClientRect();
        for(const sample of e.getCoalescedEvents?.()||[])append(sample,rect);
        append(e,rect);
        if(!ViewNavigation.releasedButton(e)){queue();return;}
        s.pointer=null;
        if(view.hasPointerCapture(e.pointerId))view.releasePointerCapture(e.pointerId);
        view.dataset.stroke='ready';evaluate();
      }
      view.addEventListener('pointermove',drawPointer,opts);
      view.addEventListener('pointerup',drawPointer,opts);
      for(const name of ['pointercancel','lostpointercapture'])view.addEventListener(name,e=>{
        if(s.pointer===e.pointerId){stop(e);cancel();}
      },opts);
      view.addEventListener('wheel',e=>{if(s.pointer!==null)stop(e);},{...opts,passive:false});
      function otherControl(e){
        if(view.contains(e.target)||options.contains(e.target)||button.contains(e.target)||e.target.closest('#undo,#redo'))return;
        cancel();
      }
      onControlUse(otherControl,opts);
      window.addEventListener('keydown',e=>{
        if(e.key==='Escape'||(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){stop(e);cancel();return;}
        if((e.ctrlKey||e.metaKey)&&['s','o'].includes(e.key.toLowerCase())){cancel();return;}
        if(e.key==='Enter'&&!e.target.closest('button')){stop(e);if(s.pointer===null)accept();return;}
        if(options.contains(e.target)||e.key==='Tab'||e.key==='Shift'||e.key==='Alt')return;
        if(e.key.length===1||e.key.startsWith('Numpad'))stop(e);
      },opts);
    }
    for(const input of [tip,twist])input.addEventListener('input',()=>{labels();if(session?.path.length)queue();});
    apply.onclick=accept;$('#stroke-cancel').onclick=cancel;
    return {arm,cancel,paint,before:()=>session?.before};
  }
  return {prepare,lift,create};
})();
