(async () => {
  const $=s=>document.querySelector(s), view=$('#viewport'), surface=$('#solid'), overlay=$('#overlay');
  const ctx=surface.getContext('2d'), ink=overlay.getContext('2d');
  const {add,dot,mean,normal,key,copy}=Cage;
  const presetControl=$('#preset');
  let startupPreset=null;
  presetControl.onchange=()=>{startupPreset=presetControl.value;};
  let wasm,kernelBytes;
  try {
    function embedded(id){
      const text=$(id).textContent;
      if(Uint8Array.fromBase64)return Uint8Array.fromBase64(text);
      const raw=atob(text),bytes=new Uint8Array(raw.length);
      for(let i=0;i<bytes.length;i++)bytes[i]=raw.charCodeAt(i);
      return bytes;
    }
    kernelBytes=embedded('#kernel');
    if(!WebAssembly.validate(kernelBytes))kernelBytes=embedded('#kernel-portable');
    wasm=(await WebAssembly.instantiate(kernelBytes,{})).instance.exports;
    Cage.setKernel(wasm);
    AutoBridge.setKernel(wasm);
    Subdivision.setKernel(wasm);
  } catch(e){$('#status').textContent='Could not start the geometry kernel. '+e.message;return;}
  let model,top,selection,mode='face',show=true,undo=[],redo=[],gesture=null,slide=null;
  let historyTrimmed=false;
  let camera,frame=0,settle=0,quality=false,packed,preparedPack,preparedBlend,sampled,hover=null,touchNav=null;
  let onSurface=true, surfaceGeometry=null, surfaceView=null, depthFrame=null;
  let selectedItems=[],scaleBase=null,rangeEdit=null,rangePointer=null;
  let insetEdit=null,extrusion=null,extrusionOwner=null,distanceGesture=null,arrowDrag=null;
  let contactPreview=null;
  const contactBadge=$('#extrusion-contact');
  const bridgeBadge=$('#bridge-contact');
  const insetHandle=$('#inset-handle'),insetWidth=$('#inset-width'),insetRange=$('#inset-amount');
  let insetTrack=null,insetDrag=null,exactInsetInput=false;
  let loopEdit=null,loopOwner=null,loopDrag=null,loopTrack=null;
  let bridge=null,autoBridgeEnabled=false,autoBridgePreview=null,bridgeSelectionCache=null;
  const loopHandle=$('#loop-handle');
  const viewportTools=['#component-tools','#view-menu','#view-axis'].map($);
  const modes=['vertex','edge','face'];
  let showGrid=true;
  const navigation=ViewNavigation.create(view,alignCamera);
  const {dragViewport,shiftedViewport}=ViewNavigation;
  const componentGizmo=ComponentGizmo.create($('#component-gizmo'));
  let componentTool='select',orientation='world',frameCache=null,shortcutEntry=null;
  let symmetryPlane=null;
  let rotationPivot=null,pickingPivot=false,pivotHover=null;
  const pivotMark=$('#rotation-pivot-mark'),pickPivotButton=$('#pick-pivot'),clearPivotButton=$('#clear-pivot');
  let dragLimits=false,proportional=false,preserveVolume=false,falloffMode='surface',falloffRadius=null,falloffCache=null;
  const heatMap=Proportional.heatMap(wasm,ctx);
  function message(t){const status=$('#status');if(status.textContent!==t)status.textContent=t;}
  let documentName='Cage study',recoveryTimer=0,recoveryDirty=false,recoveryWrites=0,started=false;
  let readTicket=0,recoveryRevision=0,recoveryText=null,recoveryTime=null,committedCheckpointPending=false;
  function nameDocument(name){
    documentName=typeof name==='string'&&name.trim()?name.trim().slice(0,96):'Cage study';
    $('#document-name').textContent=documentName;
    document.title='Esper · '+documentName;
  }
  function workspace(){
    return {...(symmetryPlane?{symmetry:{...symmetryPlane}}:{}),camera:copy(camera),preset:view.dataset.preset,show,onSurface,orientation,dragLimits,proportional,preserveVolume,falloffMode,falloffRadius,autoBridge:autoBridgeEnabled,grid:showGrid,material:Number($('#material').value),lightAngle:Number($('#light-angle').value),name:documentName,...(rotationPivot?{rotationPivot:rotationPivot.slice()}:{})};
  }
  function restoreWorkspace(w){
    orientation=w.orientation??'world';proportional=w.proportional===true;preserveVolume=w.preserveVolume===true;falloffMode=w.falloffMode??'surface';falloffRadius=w.falloffRadius??null;
    autoBridgeEnabled=w.autoBridge===true;
    dragLimits=w.dragLimits===true;
    symmetryPlane=w.symmetry?{...w.symmetry}:null;
    rotationPivot=w.rotationPivot?.slice()||null;
    camera=copy(w.camera);view.dataset.preset=w.preset;$('#preset').value=w.preset;show=w.show;onSurface=w.onSurface;showGrid=w.grid!==false;
    $('#material').value=String(w.material);wasm.set_material(w.material);
    $('#light-angle').value=String(w.lightAngle??0);applyLightAngle();
    $('#reflection-help').hidden=w.material!==3;
    if(w.material===3)$('#lighting-options').open=true;
    nameDocument(w.name);hover=null;
  }
  const projectWriter=CageProject.createWriter({immutableCharts:true});
  function prepareProject(state={model,mode,selectedItems,selection}){
    return projectWriter.prepare(state.model,workspace(),state.mode,state.selectedItems,state.selection);
  }
  function toolSnapshot(){
    return relaxTool?.before()||junctionTool?.before()||strokeTool.before()||rangeEdit?.before||transform?.before||distanceGesture;
  }
  function saveCheckpoint(leaving=false){
    clearTimeout(recoveryTimer);recoveryTimer=0;committedCheckpointPending=false;
    if((!recoveryDirty&&!(leaving&&recoveryWrites))||!model)return;
    // An artist can start the next drag before the preceding edit has been
    // checkpointed. Save the committed cage even during a long-running tool.
    let committed=toolSnapshot()||gesture?.initial;
    if(!committed&&loopDrag)committed={model:loopDrag.model,mode,selectedItems,selection};
    const revision=prepareProject(committed||undefined);
    recoveryDirty=false;
    // Reading a menu must not make this window the newest recovery. On
    // departure, still protect a pending database write synchronously.
    if(revision===recoveryRevision&&!(leaving&&recoveryWrites))return;
    const text=projectWriter.text();
    // Canceling a preview can restore an identical copy of the saved cage.
    // Keep another window's newer recovery ahead of this unchanged document.
    if(recoveryRevision&&text===recoveryText&&!(leaving&&recoveryWrites)){
      // An outstanding write still owns its completion and retry handling.
      if(!recoveryWrites)recoveryRevision=revision;
      return;
    }
    // Retrying a slow write on reload protects this tab's work, but must
    // retain its place in the recovery order across all open windows.
    if(recoveryTime===null||text!==recoveryText)recoveryTime=Date.now();
    if(leaving)CageRecovery.journal(text,recoveryTime);
    recoveryRevision=revision;recoveryText=text;recoveryWrites++;
    CageRecovery.put(text,recoveryTime).catch(()=>false).then(saved=>{
      if(saved)$('#recover-project').disabled=false;
      if(recoveryRevision===revision){
        const notice=$('#recovery-notice');
        if(saved){
          if(!notice.hidden && $('#status').textContent===notice.textContent)message('Local recovery is available again.');
          notice.hidden=true;
        }else{
          // Retry on the next checkpoint or departure, even if the artist
          // makes no further edits after a temporary storage failure.
          recoveryRevision=0;recoveryDirty=true;
          if(notice.hidden){notice.hidden=false;message(notice.textContent);}
        }
      }
      recoveryWrites--;
    });
  }
  function checkpoint(){
    if(!started)return;
    recoveryDirty=true;
    if(committedCheckpointPending&&recoveryTimer)return;
    clearTimeout(recoveryTimer);recoveryTimer=setTimeout(saveCheckpoint,350);
  }
  function checkpointEdit(){
    // Continuing to orbit or zoom must not postpone an applied cage edit.
    // With only view changes, the trailing timer still coalesces the writes.
    checkpoint();
    if(started)committedCheckpointPending=true;
  }
  function snapshot(withWorkspace=false,deferDetail=false){
    const savedInset=insetEdit?.model===model?
      {before:insetEdit.before,caps:insetEdit.caps,amount:insetEdit.amount,rails:insetEdit.rails}:null;
    return {...(withWorkspace?{workspace:workspace(),grabRadius}:{}),model:Cage.checkpoint(model,deferDetail),selection:copy(selection),selectedItems:copy(selectedItems),mode,
      insetEdit:savedInset,loopEdit:loopOwner===model?loopEdit:null,extrusion:extrusionOwner===model?extrusion:null,scaleBase,slide};
  }
  function push(s,label){
    // A completed edit takes precedence over an older file or recovery read.
    readTicket++;
    // A workspace snapshot marks an explicit document change. Open, Recover
    // and choosing a preset each need a checkpoint even for identical data.
    if(s.workspace)recoveryText=null;
    insetEdit=null;loopEdit=null;undo.push({...s,label});
    if(undo.length>45){undo.shift();historyTrimmed=true;}
    redo=[];checkpointEdit();
  }
  function upload(p=Cage.pack(model)){
    projectWriter.invalidate();
    frameCache=null;
    packed=p;
    cancelRefinement();
    surfaceGeometry=null;surfaceView=null;depthFrame=null;
  }
  let fieldIsPreview=false,fieldVersion=0,preparedJunctions,junctionTool=null,relaxTool=null;
  function prepareField(displayPixel=0){
    const same=packed===preparedPack && model.blend===preparedBlend&&model.junctions===preparedJunctions;
    if(same&&(!fieldIsPreview||displayPixel>0))return;
    if(packed!==preparedPack)sampled=Subdivision.samples(packed);
    const ptr=wasm.input_ptr(sampled.data.length);
    new Float32Array(wasm.memory.buffer,ptr,sampled.data.length).set(sampled.data);
    fieldIsPreview=displayPixel>0&&!packed.contacts.length&&!Object.values(packed.creases).some(w=>w>.6);
    JunctionBlend.configure(wasm,JunctionBlend.resolved(model,sampled.origin));
    if(fieldIsPreview)wasm.prepare_for_view(sampled.triangles,packed.contacts.length,model.blend,displayPixel);
    else if(displayPixel>0)wasm.prepare_exact_edit(sampled.triangles,packed.contacts.length,model.blend);
    else wasm.prepare(sampled.triangles,packed.contacts.length,model.blend);
    surfaceGeometry=null;surfaceView=null;
    fieldVersion++;preparedPack=packed;preparedBlend=model.blend;preparedJunctions=model.junctions;
  }
  function sameSurface(a,b){
    // Check every model input. History copies the editable rows and crease
    // weights, while inherited charts, frozen guides and junctions are immutable.
    for(const k of new Set([...Object.keys(a),...Object.keys(b)])){
      if(k!=='pins'&&k!=='verts'&&k!=='cells'&&k!=='creases'&&a[k]!==b[k])return false;
    }
    const sameRows=(left,right)=>left.length===right.length&&left.every((row,i)=>
      row.length===right[i].length&&row.every((n,j)=>Object.is(n,right[i][j])));
    const weights=Object.keys(a.creases);
    return weights.length===Object.keys(b.creases).length&&weights.every(k=>Object.is(a.creases[k],b.creases[k]))&&
      sameRows(a.cells,b.cells)&&sameRows(a.verts,b.verts);
  }
  function restore(s,keepSurface=false){
    // A keyboard history step can remove the face under a stationary mouse.
    hover=null;delete view.dataset.handle;
    insetEdit=s.insetEdit?{...s.insetEdit,model:s.model}:null;
    loopEdit=s.loopEdit||null;loopOwner=s.model;
    if(s.workspace){restoreWorkspace(s.workspace);grabRadius=s.grabRadius??null;}
    distanceGesture=null;extrusion=s.extrusion||null;extrusionOwner=s.model;
    model=s.model;selection=s.selection;selectedItems=s.selectedItems;mode=s.mode;
    scaleBase=s.scaleBase||null;slide=s.slide||null;
    if(keepSurface){
      frameCache=null;falloffCache=null;bridgeSelectionCache=null;
      // The editable cage can regain a different inset guide or selection.
      surfaceGeometry=null;surfaceView=null;
    }else{
      top=Cage.topology(model);upload(Cage.pack(model,top));
    }
    sync(false);rangeDisplay();
    if(keepSurface)paintCage();else draw();
  }
  function history(back,count=1){
    if(cancelLiveInteraction(true))return;
    const src=back?undo:redo,dst=back?redo:undo;
    count=Math.min(count,src.length);
    if(!count)return;
    readTicket++;
    let state=snapshot(),viewState=workspace(),radius=grabRadius,crossedDocument=false;
    // Rebuild and draw once, even when travelling across several documents.
    // Only document boundaries own a camera and shading snapshot.
    for(let i=0;i<count;i++){
      const target=src.pop(),next={...state,label:target.label};
      delete next.workspace;delete next.grabRadius;
      if(target.workspace){
        next.workspace=viewState;next.grabRadius=radius;
        viewState=target.workspace;radius=target.grabRadius??null;crossedDocument=true;
      }
      dst.push(next);state=target;
    }
    if(crossedDocument){relaxTool?.close();setGrab(false);}
    const keepSurface=!crossedDocument&&sameSurface(model,state.model);
    restore({...state,...(crossedDocument?{workspace:viewState,grabRadius:radius}:{})},keepSurface);checkpointEdit();
    message(count===1?(back?'Undo · ':'Redo · ')+state.label:'Moved '+count+' edits '+(back?'back.':'forward.'));
  }
  function cancelForDocument(){
    readTicket++;cancelLiveInteraction();
  }
  function preset(name) {
    if(name==='handle'||name==='horns'){
      const horns=name==='horns';
      openDocument($(horns?'#twin-horns-example':'#open-handle-example').textContent,null,!!model);
      $('aside').scrollTop=0;
      message(horns?'Move the selected tip to shape both horns. The base is pinned.':'Drag the selected left tip across the top gap. Release when the right tip turns gold.');
      return;
    }
    cancelForDocument();
    if(model)push(snapshot(true),name==='box'?'Load rounded box':'Load curled tentacle');
    symmetryPlane=null;rotationPivot=null;grabRadius=null;
    nameDocument('Cage study');$('aside').scrollTop=0;
    extrusion=null;extrusionOwner=null;insetEdit=null;
    model=name==='box'?Cage.box():Cage.curl();top=Cage.topology(model);
    const ci=model.cells.length-1, fi=5;
    selection={...top.surface.find(f=>f.ci===ci&&f.fi===fi)};mode='face';selectedItems=[selection];
    camera={yaw:name==='box'?0.55:0.17,pitch:name==='box'?0.32:0.20,span:name==='box'?3.4:4.0,target:name==='box'?[0,0,0]:[-0.1,0.2,0]};
    // Keep the composed preset view when it fits, including a margin for picking
    // at either silhouette. A tall viewport sees less world space across X.
    const {r}=basis(),aspect=view.clientWidth/Math.max(1,view.clientHeight);
    const halfWidth=Math.max(...model.verts.map(p=>Math.abs(dot(add(p,camera.target,-1),r))));
    if(aspect>0)camera.span=Math.max(camera.span,2.2*halfWidth/aspect);
    view.dataset.preset=name;$('#preset').value=name;hover=null;show=true;
    upload(Cage.pack(model,top));sync();draw();message(name==='box'?'Select a face and extrude to grow the box.':'Slide the selected tip forward to fuse it with the lower arm.');
  }
  function sync(resetSlide=true){
    if(symmetryPlane){
      try{Symmetry.plan(wasm,model,symmetryPlane);}
      catch{symmetryPlane=null;}
    }
    document.body.dataset.mode=mode;
    $('#auto-bridge').checked=autoBridgeEnabled;
    $('#drag-limits').checked=dragLimits;
    $('#orientation').value=orientation;syncFalloff();syncPivot();syncSymmetry();
    $('#grid').setAttribute('aria-pressed',showGrid);
    $('#frame-selection').disabled=!selection;
    document.querySelectorAll('button[data-mode]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.mode===mode));
    $('#on-surface').setAttribute('aria-pressed',onSurface);
    $('#cage').setAttribute('aria-pressed',show);$('#undo').disabled=!undo.length&&!bridge;$('#redo').disabled=!redo.length;
    $('#undo').title=undo.length?'Undo '+undo.at(-1).label:'Undo';
    $('#redo').title=redo.length?'Redo '+redo.at(-1).label:'Redo';
    historyMenu.refresh();
    const face=mode==='face'&&!!selection,edge=mode==='edge'&&!!selection;
    const singleFace=face&&selectedItems.length===1;
    if(extrusion && (extrusionOwner!==model || mode!=='face' || selectedItems.length!==extrusion.caps.length ||
      !selectedItems.every(item=>extrusion.caps.some(f=>key(f.ids)===key(item.ids)))))extrusion=null;
    if(contactPreview&&(!extrusion||contactPreview.owner!==model))clearContactPreview();
    $('#extrude-options').hidden=!extrusion;
    if(extrusion)displayDistance();
    placeExtrusionHandle();syncLoop();paintComponentGizmo();
    if(insetEdit && (insetEdit.model!==model || !face || selectedItems.length!==insetEdit.caps.size ||
      !selectedItems.every(f=>insetEdit.caps.has(key(f.ids)))))insetEdit=null;
    $('#inset-options').hidden=!insetEdit;
    if(insetEdit){$('#inset-amount').value=insetEdit.amount;$('#inset-value').textContent=insetEdit.amount+'%';}
    $('#inset').disabled=!face;
    $('#select-border').disabled=!face;
    $('#stroke-extrude').disabled=!face;
    const canMoveSelected=!model.pins?.length||movableIds(componentIds()).length>0;
    $('#extrude').disabled=!face;$('#split').disabled=!edge;$('#crease').disabled=!edge;$('#slide').disabled=!singleFace||!canMoveSelected;
    $('#edge-scale').disabled=!edge||!canMoveSelected;$('#edge-slide').disabled=!edge||!canMoveSelected;
    $('#select-loop').disabled=!edge;$('#select-ring').disabled=!edge;
    const activeWeight=edge?(model.creases[key(selection.ids)]||0):0;
    $('#crease').value=activeWeight;
    const mixed=edge&&selectedItems.some(e=>Math.abs((model.creases[key(e.ids)]||0)-activeWeight)>1e-10);
    $('#cw').disabled=!edge;$('#cw').textContent=mixed?'Mixed':activeWeight.toFixed(2);$('#blend').value=model.blend;$('#bw').textContent=model.blend.toFixed(2);
    $('#element').textContent=selection?mode[0].toUpperCase()+mode.slice(1)+' · '+selection.ids.map(v=>v+1).join(' / '):'Choose a '+mode;
    if(selectedItems.length>1){
      $('#element').textContent=selectedItems.length+' '+pluralMode()+' · active '+selection.ids.map(v=>v+1).join(' / ');
    }
    if(bridge)displayBridgeSelection();
    $('#cells').textContent=model.cells.length+' '+(model.cells.length===1?'cell':'cells');
    if(resetSlide){scaleBase=null;slide=null;rangeDisplay();}
  }
  function basis(){
    const y=camera.yaw,p=camera.pitch,sy=Math.sin(y),cy=Math.cos(y),sp=Math.sin(p),cp=Math.cos(p);
    return {r:[cy,0,-sy],u:[-sy*sp,cp,-cy*sp],f:[sy*cp,sp,cy*cp]};
  }
  function project(p){
    const {r,u,f}=basis(),d=add(p,camera.target,-1),k=view.clientHeight/camera.span;
    return [view.clientWidth/2+k*dot(r,d),view.clientHeight/2-k*dot(u,d),dot(f,d)];
  }
  const previewSize={camera:440,edit:390};
  let refinement=null,refineTimer=0,relightFrame=null;
  let orbitRenderer=null,initializeOrbit=true;
  let previewDepth=new Float32Array(0),settledDepth=new Float32Array(0);
  function cancelRefinement(){
    if(refineTimer)clearTimeout(refineTimer);
    refineTimer=0;refinement=null;
  }
  function queueRefinement(job){
    if(globalThis.scheduler?.postTask){
      // Background tasks yield to input without accumulating the nested
      // timer delay once a high-resolution image needs several dozen slices.
      scheduler.postTask(()=>{if(refinement===job)refine();},{priority:'background'});
    }else refineTimer=setTimeout(refine,0);
  }
  function draw(fast=false){
    quality=!fast;
    cancelRefinement();
    if(!frame)frame=requestAnimationFrame(paint);
    clearTimeout(settle);
    if(fast&&!relaxTool?.strokeFrame())settle=setTimeout(()=>draw(),135);
  }
  function paintInputPreview(){
    // Draw its depth immediately and keep the normal idle refinement armed.
    draw(true);
    cancelAnimationFrame(frame);paint();
  }
  function syncPickView(){
    // A press can beat the first frame after Undo, a view shortcut or zoom.
    // In the latter two cases a depth image still exists for the old camera.
    if(frame&&!sameView(depthFrame,makeView(view.clientWidth,view.clientHeight)))paintInputPreview();
  }
  function finishInteraction(){
    // Present the last input at interactive resolution before refining it.
    if(frame && !quality){
      clearTimeout(settle);settle=setTimeout(()=>draw(),40);
    }else draw();
  }
  function makeView(w,h){
    const {r,u,f}=basis(),target=camera.target.slice(),span=camera.span,k=h/span;
    return {width:w,height:h,span,yaw:camera.yaw,pitch:camera.pitch,target,r,u,f,
      project(p){
        const x=p[0]-target[0],y=p[1]-target[1],z=p[2]-target[2];
        return [w/2+k*(x*r[0]+y*r[1]+z*r[2]),h/2-k*(x*u[0]+y*u[1]+z*u[2]),x*f[0]+y*f[1]+z*f[2]];
      }};
  }
  let surfaceNeedsRepaint=false;
  // A restored canvas is empty even when its camera and depth are current.
  // Coalesce recovery of the solid, workplane, cage and axis canvases.
  view.addEventListener('contextrestored',event=>{
    if(event.target===surface)surfaceNeedsRepaint=true;
    navigation.invalidate();
    if(model)draw();
  },true);
  function present(v,cols,rows,ptr,settled=false){
    surfaceNeedsRepaint=false;
    if(surface.width!==cols||surface.height!==rows){surface.width=cols;surface.height=rows;}
    const rgba=new Uint8ClampedArray(wasm.memory.buffer,ptr,cols*rows*4);
    ctx.putImageData(new ImageData(rgba,cols,rows),0,0);
    // The next refinement pass may reuse Wasm's depth buffer. Keep picking
    // against the frame actually on screen until its replacement is complete.
    // A brush owns the depth it started on, even as new images replace it.
    const count=cols*rows,locked=relaxTool?.strokeFrame()?.depth.buffer;
    if(settled){
      if(settledDepth.length!==count||settledDepth.buffer===locked)settledDepth=new Float32Array(count);
    }else if(previewDepth.length<count||previewDepth.buffer===locked){
      // Interactive resolution adapts on each input. Grow this smaller buffer
      // in blocks and keep the full-size buffer for the next settled frame.
      previewDepth=new Float32Array(Math.ceil(count/32768)*32768);
    }
    const displayedDepth=settled?settledDepth:previewDepth.subarray(0,count);
    displayedDepth.set(new Float32Array(wasm.memory.buffer,wasm.depth_ptr(),count));
    depthFrame={...v,cols,rows,depth:displayedDepth,fieldVersion,settled,
      exactDepth(x,y){
        if(this.fieldVersion!==fieldVersion)return undefined;
        return wasm.pick_depth(...viewPlane(v,v.fieldTarget,x,y),...v.f);
      }};
    heatMap.present(depthFrame,ptr,grabActive?!!gesture?.direct:proportional&&selection&&!bridge&&!relaxTool?.active());
    surfaceView=null;paintCage();
    relaxTool?.refreshCursor();
    if(initializeOrbit){
      initializeOrbit=false;
      const start=()=>{orbitRenderer=OrbitRenderer.create(wasm);};
      if(globalThis.requestIdleCallback)requestIdleCallback(start);
      else setTimeout(start,100);
    }
  }
  function sameView(a,b){
    return a&&a.width===b.width&&a.height===b.height&&a.span===b.span&&
      a.yaw===b.yaw&&a.pitch===b.pitch&&a.target.every((x,i)=>x===b.target[i]);
  }
  function refine(){
    refineTimer=0;
    const job=refinement;
    if(!job)return;
    const {v,cols,rows}=job,end=Math.min(rows,job.row+job.batch),start=performance.now();
    const ptr=wasm.render_rows(cols,rows,v.yaw,v.pitch,v.span,...v.fieldTarget,job.row,end);
    const elapsed=performance.now()-start;
    // Work in short slices so a new pointer event can interrupt a settled frame.
    // Empty rows above a silhouette can be almost free. Bound the next
    // slice by pixel count so reaching the model won't stall the pointer.
    const rowLimit=Math.max(1,Math.floor(16000/cols));
    job.batch=Math.max(1,Math.min(rowLimit,job.batch*2,Math.round((end-job.row)*5/Math.max(1,elapsed))));
    job.row=end;
    if(end===rows){refinement=null;present(v,cols,rows,ptr,true);}
    else queueRefinement(job);
  }
  function paint(){
    frame=0;
    relaxTool?.flush();
    const previousLight=relightFrame;relightFrame=null;
    const w=view.clientWidth,h=view.clientHeight;
    if(!w||!h)return;
    const kind=(packed!==preparedPack||model.blend!==preparedBlend||preparedJunctions!==model.junctions)?'edit':'camera';
    const v=makeView(w,h),longest=Math.max(w,h);
    // Fit real display pixels while retaining the kernel's four-megapixel
    // memory budget. Use floor so rounding cannot cross the allocation cap.
    const scale=quality?Math.min(window.devicePixelRatio||1,2,4096/longest,Math.sqrt(4194304/(w*h))):
      Math.min(1,previewSize[kind]/longest);
    const cols=Math.max(1,Math.floor(w*scale)),rows=Math.max(1,Math.floor(h*scale));
    // Keep the editing lattice stable while the display adapts. A sharper
    // hardware image can sample the same continuous field at more pixels.
    const editRows=Math.max(1,Math.floor(h*Math.min(1,340/longest)));
    prepareField(quality?0:camera.span/editRows);
    v.origin=sampled.origin;
    v.fieldTarget=add(v.target,v.origin,-1);
    if(!quality&&previousLight&&!previousLight.settled&&previousLight.fieldVersion===fieldVersion&&sameView(previousLight,v)){
      const ptr=wasm.relight_preview();
      if(ptr){present(v,previousLight.cols,previousLight.rows,ptr);return;}
    }
    if(quality){
      const displayed=!surfaceNeedsRepaint&&sameView(depthFrame,v);
      if(displayed && depthFrame.settled && depthFrame.cols===cols && depthFrame.rows===rows && depthFrame.fieldVersion===fieldVersion){paintCage();return;}
      if(displayed || cols*rows>120000){
        if(!displayed){
          const quick=Math.min(1,Math.min(420,previewSize.camera)/longest);
          const qw=Math.max(1,Math.round(w*quick)),qh=Math.max(1,Math.round(h*quick));
          present(v,qw,qh,wasm.render_preview(qw,qh,v.yaw,v.pitch,v.span,...v.fieldTarget));
        }
        refinement={v,cols,rows,row:0,batch:Math.max(2,Math.floor(6000/cols))};
        queueRefinement(refinement);return;
      }
    }
    const start=performance.now();
    const gpu=!quality&&orbitRenderer?.render(v,cols,rows,fieldVersion,Number($('#material').value));
    const ptr=gpu||(quality?wasm.render:wasm.render_preview)(cols,rows,v.yaw,v.pitch,v.span,...v.fieldTarget);
    present(v,cols,rows,ptr,quality);
    if(!quality){
      const elapsed=Math.max(1,performance.now()-start);
      const ratio=Math.max(.80,Math.min(1.16,Math.sqrt((kind==='edit'?8:11)/elapsed)));
      previewSize[kind]=Math.max(300,Math.min(720,Math.round(previewSize[kind]*(.55+.45*ratio))));
    }
  }
  function viewPlane(v,origin,x,y){
    const k=v.span/v.height;
    return add(add(origin,v.r,(x-v.width/2)*k),v.u,(v.height/2-y)*k);
  }
  function surfacePoint(x,y,precise=false){
    const v=depthFrame;
    if(!v)return null;
    const col=Math.floor(x*v.cols/v.width),row=Math.floor(y*v.rows/v.height);
    if(col<0||col>=v.cols||row<0||row>=v.rows)return null;
    const plane=viewPlane(v,v.target,x,y);
    // A press gets its own ray. Overlays and in-flight geometry continue
    // to use the depth of the image currently visible on the canvas.
    const z=precise&&v.fieldVersion===fieldVersion?v.exactDepth(x,y):v.depth[row*v.cols+col];
    return Number.isFinite(z)?{point:add(plane,v.f,z),z}:null;
  }
  function keepUnderPointer(anchor,x,y){
    const {r,u,f}=basis(),k=camera.span/view.clientHeight;
    camera.target=add(add(add(anchor.point,r,(view.clientWidth/2-x)*k),u,(y-view.clientHeight/2)*k),f,-anchor.z);
  }
  function buildSurfaceCage(){
    const tunnel=solidBridgePreview();
    if(tunnel)return SurfaceCage.build(tunnel.model,tunnel.top,wasm.field,sampled,wasm,tunnel.guide);
    const guide=insetEdit?.model===model?insetEdit.guide:undefined;
    const geometry=SurfaceCage.build(model,top,wasm.field,sampled,wasm,guide);
    // At exact collapse there may be no zero crossing to pick. Keep the
    // same controls editable until an exterior exists again.
    geometry.useControls=!!model.freeform&&!geometry.points.some(Boolean);
    return geometry;
  }
  function currentSurfaceView(){
    if(!depthFrame)return null;
    if(!surfaceGeometry)surfaceGeometry=buildSurfaceCage();
    if(!surfaceView)surfaceView=projectSurfaceCage(surfaceGeometry,solidBridgePreview()?.top||top,depthFrame.project,depthFrame);
    return surfaceView;
  }
  // The brush has a finite screen width. Clip its cap as well as its
  // centerline at a tangent, using the same antialiased silhouette as the solid.
  function clipToSolid(){
    ink.save();ink.globalCompositeOperation='destination-in';
    ink.drawImage(surface,0,0,view.clientWidth,view.clientHeight);ink.restore();
  }
  function bridgePerimeters(proposal){
    const live=proposal.kind==='span'?surfaceGeometry:null;
    if(proposal.perimeters?.live===live)return proposal.perimeters.paths;
    const {n,grids,vertices}=proposal.guide,corners=[0,n,n*(n+2),n*(n+1),0];
    function original(id){
      const p=model.verts[id],q=proposal.model.verts[id];
      return p&&p.every((v,j)=>v===q[j]);
    }
    const paths=proposal.walls.map(wall=>{
      const grid=grids[proposal.top.surface.indexOf(wall)],points=[];
      for(let i=0;i<4;i++){
        const a=wall.ids[i],b=wall.ids[(i+1)%4],step=(corners[i+1]-corners[i])/n;
        const start=vertices[grid[corners[i]]],end=vertices[grid[corners[i+1]]];
        const from=live&&original(a)&&live.points[live.vertices.get(a)],to=live&&original(b)&&live.points[live.vertices.get(b)];
        const curve=from&&to&&live.edges.get(key([a,b]));
        for(let j=0;j<n;j++){
          const u=j/n,p=vertices[grid[corners[i]+j*step]];
          // A connector changes its neighbors' rounding on acceptance. On
          // the open preview, seat its rim on the surface currently shown.
          const at=curve&&live.points[curve[Math.round((a<b?u:1-u)*(curve.length-1))]];
          points.push(at||(from||to?p.map((v,k)=>v+(from?(1-u)*(from[k]-start[k]):0)+(to?u*(to[k]-end[k]):0)):p));
        }
      }
      return points;
    });
    proposal.perimeters={live,paths};return paths;
  }
  function paintBridge(){
    const p=bridge?.proposal;
    if(!p)return;
    const back=[],front=[];
    ink.save();ink.lineJoin='round';ink.lineCap='round';
    function outline(points){
      const path=new Path2D(),pixels=points.map(project);
      let area=0;
      pixels.forEach(([x,y],j)=>{
        const next=pixels[(j+1)%pixels.length];
        area+=x*next[1]-next[0]*y;
        if(j)path.lineTo(x,y);else path.moveTo(x,y);
      });
      path.closePath();(area<0?front:back).push(path);
    }
    if(onSurface)bridgePerimeters(p).forEach(outline);
    else for(const wall of p.walls)outline(wall.ids.map(id=>p.model.verts[id]));
    ink.lineWidth=1.2;ink.strokeStyle='rgba(255,210,116,.72)';ink.setLineDash([4,4]);
    for(const path of back)ink.stroke(path);
    ink.setLineDash([]);
    for(const path of front){
      ink.fillStyle='rgba(255,194,82,.16)';ink.fill(path);
      ink.lineWidth=4;ink.strokeStyle='rgba(49,36,16,.75)';ink.stroke(path);
      ink.lineWidth=2;ink.strokeStyle='#ffd274';ink.stroke(path);
    }
    ink.restore();
  }
  function cageEdgePaths(edges){
    const all=new Path2D(),visible=new Path2D(),seen=new Set();
    const cage=onSurface&&currentSurfaceView();
    const guide=(insetEdit?.model===model&&insetEdit.guide)||(!model.frozen&&sampled?.guide);
    for(const ends of edges){
      const edge=key(ends);
      if(seen.has(edge))continue;
      seen.add(edge);
      const curve=cage?.curves?.get(edge);
      if(curve){
        visible.addPath(curve.path);
        let started=false,hasSegment=false;
        for(const index of surfaceGeometry.edges.get(edge)){
          // Buried portions of an exterior edge retain their authored guide.
          const point=surfaceGeometry.points[index]||guide?.vertices?.[index];
          if(!point){started=false;continue;}
          const [x,y]=depthFrame.project(point);
          if(started){all.lineTo(x,y);hasSegment=true;}else all.moveTo(x,y);
          started=true;
        }
        if(hasSegment)continue;
      }
      // Interior or completely buried rails may have no fitted samples.
      const [a,b]=ends.map(id=>project(model.verts[id]));
      all.moveTo(a[0],a[1]);all.lineTo(b[0],b[1]);
    }
    if(!onSurface)for(const {id,a,b,front} of currentControlView().edges)if(front&&seen.has(id)){
      visible.moveTo(a[0],a[1]);visible.lineTo(b[0],b[1]);
    }
    return {all,visible};
  }
  function paintAutoBridge(pair){
    if(!pair?.target)return;
    const {proposal}=pair,source=pair.displaySource||pair.source,target=pair.displayTarget||pair.target;
    // Trace the outside of the stationary patch. Interior face divisions
    // retain their regular cage weight, including on a patch with a hole.
    const border=new Map();
    for(const {ids} of target)for(let i=0;i<4;i++){
      const ends=[ids[i],ids[(i+1)%4]],edge=key(ends);
      if(!border.delete(edge))border.set(edge,ends);
    }
    if(onSurface&&!currentSurfaceView())return;
    const {all,visible}=cageEdgePaths(border.values());
    ink.save();ink.lineCap='round';ink.lineJoin='round';
    if(proposal?.kind==='span'||pair.weldLinks){
      // Read the actual corner correspondence from the planned hexahedra.
      // Anchor each rail to the currently displayed rim. The limit surface
      // of the committed bridge can extend well beyond these open ends.
      const from=new Set(source.flatMap(f=>f.ids)),to=new Set([...border.values()].flat());
      // Welded controls may already be coincident while the two fitted
      // surface rims are still visibly apart. Connect their chart corners.
      const matched=new Map(pair.weldLinks?.filter(([a,b])=>from.has(a)&&to.has(b)));
      for(const cell of proposal.bridgeCells||[])for(let i=0;i<8;i++)if(from.has(cell[i])){
        for(const bit of [1,2,4])if(to.has(cell[i^bit]))matched.set(cell[i],cell[i^bit]);
      }
      const corner=id=>{
        if(!onSurface)return currentControlView().points[id];
        const index=surfaceGeometry.vertices.get(id);
        const guide=(insetEdit?.model===model&&insetEdit.guide)||(!model.frozen&&sampled?.guide);
        const point=surfaceGeometry.points[index]||guide?.vertices?.[index];
        return point?depthFrame.project(point):null;
      };
      const rails=new Path2D();
      for(const [a,b] of matched){
        const p=corner(a),q=corner(b);
        if(!p||!q)continue;
        rails.moveTo(p[0],p[1]);rails.lineTo(q[0],q[1]);
      }
      ink.setLineDash([5,4]);ink.lineWidth=2.8;ink.strokeStyle='rgba(42,33,19,.69)';ink.stroke(rails);
      ink.lineWidth=1.45;ink.strokeStyle='#ffd483';ink.stroke(rails);
    }
    ink.setLineDash([3,4]);ink.lineWidth=2.8;ink.strokeStyle='rgba(38,38,30,.52)';ink.stroke(all);
    ink.lineWidth=1.35;ink.strokeStyle=proposal?'#efc382':'#acc3c5';ink.stroke(all);
    if(proposal)ink.setLineDash([]);
    ink.lineWidth=proposal?4.2:3;ink.strokeStyle=proposal?'rgba(55,36,15,.82)':'rgba(38,51,54,.82)';ink.stroke(visible);
    ink.lineWidth=proposal?2.4:1.5;ink.strokeStyle=proposal?'#ffda8e':'#cadbdc';ink.stroke(visible);
    ink.restore();
  }
  let outerView;
  function currentControlView(){
    const cameraView=makeView(view.clientWidth,view.clientHeight);
    if(outerView?.vertices!==model.verts||outerView.top!==top||!sameView(outerView.camera,cameraView)){
      outerView={vertices:model.verts,top,camera:cameraView,cage:projectControlCage(model,top,cameraView)};
    }
    return outerView.cage;
  }
  function clearContactPreview(){
    if(!contactPreview)return;
    contactPreview=null;contactBadge.hidden=true;
  }
  function paintExtrusionContact(){
    if(!contactPreview)return;
    const {rims,kind}=contactPreview;
    const edges=rims.flatMap(q=>q.map((id,i)=>[id,q[(i+1)%4]]));
    const {all,visible}=cageEdgePaths(edges);
    ink.save();ink.lineCap='round';ink.lineJoin='round';
    // An exit can face away from the camera. The dashed contour locates it
    // through the solid; its visible segments get the stronger solid stroke.
    ink.setLineDash([4,4]);ink.lineWidth=3.4;ink.strokeStyle='rgba(14,35,49,.86)';ink.stroke(all);
    ink.lineWidth=1.55;ink.strokeStyle='#8edcf3';ink.stroke(all);
    ink.setLineDash([]);ink.lineWidth=4.3;ink.strokeStyle='rgba(13,37,50,.85)';ink.stroke(visible);
    ink.lineWidth=2.45;ink.strokeStyle='#9ee9ff';ink.stroke(visible);ink.restore();
    const rim=rims[1].map(id=>{
      const index=onSurface&&surfaceGeometry?.vertices.get(id);
      return project((onSurface&&surfaceGeometry?.points[index])||model.verts[id]);
    });
    const x=rim.reduce((sum,p)=>sum+p[0],0)/4;
    const y=Math.min(...rim.map(p=>p[1]))-28;
    contactBadge.style.left=Math.max(47,Math.min(view.clientWidth-47,x))+'px';
    contactBadge.style.top=Math.max(7,Math.min(view.clientHeight-28,y))+'px';
    const title=kind==='weld'?'Weld':'Cut through';
    if(contactBadge.textContent!==title)contactBadge.textContent=title;
    contactBadge.hidden=false;
  }
  function paintBridgeBadge(){
    const t=transform||gesture?.deformation;
    const preview=autoBridgePreview,offer=preview||t?.bridgeDrag?.offer;
    if(!offer||!t||t.valid===false||(!preview&&t.pointerSample?.limited)){
      if(!bridgeBadge.hidden)bridgeBadge.hidden=true;
      return;
    }
    const action=transform&&!transform.grip?'Enter':'Release';
    const label=preview?action+' · '+(preview.proposal.kind==='stitch'?'Weld':'Bridge'):'Hold Ctrl to bridge';
    if(bridgeBadge.textContent!==label)bridgeBadge.textContent=label;
    bridgeBadge.toggleAttribute('data-ready',!!preview);
    const rim=offer.target.flatMap(f=>f.ids.map(i=>project(t.base.verts[i])));
    const x=rim.reduce((sum,p)=>sum+p[0],0)/rim.length;
    const above=Math.min(...rim.map(p=>p[1]))-32,below=Math.max(...rim.map(p=>p[1]))+9;
    // On a small screen the space above the rim can disappear completely.
    // Use the open side of the patch and leave room for the transform HUD.
    const bottom=view.clientHeight-(transform?78:34);
    const y=above<8&&below<=bottom?below:above;
    bridgeBadge.style.left=Math.max(74,Math.min(view.clientWidth-74,x))+'px';
    bridgeBadge.style.top=Math.max(8,Math.min(bottom,y))+'px';
    bridgeBadge.hidden=false;
  }
  function paintCage(){
    junctionTool?.render();
    paintSceneCage();
    paintBridgeBadge();
    if(!grabActive&&show&&model?.pins?.length&&!bridge&&!loopCut.active()){
      ink.save();
      for(const id of pairedPinIds(model.pins,relaxTool?.before()?.model||model)){
        const p=onSurface?surfaceGeometry?.points[surfaceGeometry.vertices.get(id)]:model.verts[id];
        if(!p)continue;
        const [x,y,z]=project(p),depth=surfacePoint(x,y);
        if(depth&&depth.z-z>camera.span*.02)continue;
        ink.beginPath();ink.moveTo(x,y-4);ink.lineTo(x+4,y);ink.lineTo(x,y+4);ink.lineTo(x-4,y);ink.closePath();
        ink.fillStyle='#17384e';ink.fill();ink.strokeStyle='#a4d9ff';ink.lineWidth=1.7;ink.stroke();
      }
      ink.restore();
    }
    paintDragLimit();
  }
  const limitCanvas=$('#drag-limit'),limitInk=limitCanvas.getContext('2d');
  let dragLimit=null,limitTimer=0;
  function clearDragLimit(){
    clearTimeout(limitTimer);dragLimit=null;
    limitCanvas.removeAttribute('data-visible');
  }
  function showDragLimit(witness){
    if(!witness)return;
    dragLimit=witness;limitCanvas.dataset.cell=witness.cell+1;
    limitCanvas.toggleAttribute('data-remote',witness.remote);
    if(witness.face>=0)limitCanvas.dataset.face=witness.face+1;else delete limitCanvas.dataset.face;
    clearTimeout(limitTimer);limitTimer=setTimeout(clearDragLimit,720);
    paintDragLimit();
  }
  // Only a cell actually required by the operation can be its obstruction.
  function topologyFailure(error){
    const cell=error.sourceCell;
    if(Number.isInteger(cell)&&model.cells[cell]){
      showDragLimit({cells:model.cells,cell,face:-1,remote:false});
      return 'Cell '+(cell+1)+' is folded or too thin. Move its controls apart or use Relax before changing topology.';
    }
    return error.message;
  }
  function limitHint(witness,free){
    const limit=witness?'Fold limit reached on cell '+(witness.cell+1)+'.':'Move limit reached.';
    return limit+(free?' Slide sideways or pull back.':' Pull back along the axis to continue.');
  }
  function bendLimitHint(t){
    if(t.kind!=='r'||!rotationPivot)return '';
    return t.falloff?' Scroll up to spread the bend.':' Turn on Proportional to bend neighboring cells.';
  }
  function markRemoteLimit(ctx,edges,w,h){
    const points=[];
    for(const ends of edges){
      const curve=onSurface&&surfaceGeometry?.edges.get(key(ends));
      const line=curve&&curve.map(i=>surfaceGeometry.points[i]).filter(Boolean);
      for(const p of line?.length?line:ends.map(id=>model.verts[id]))points.push(project(p));
    }
    const visible=points.filter(([x,y])=>x>=0&&x<=w&&y>=0&&y<=h);
    if(!visible.length)return;
    ctx.font='600 12px Inter, system-ui, sans-serif';
    const label='Fold limit',width=Math.ceil(ctx.measureText(label).width)+16,height=23;
    const right=visible.reduce((max,p)=>Math.max(max,p[0]),0)+25+width<w?1:-1;
    const anchor=visible.reduce((best,p)=>right*(p[0]-best[0])-.55*(p[1]-best[1])>0?p:best);
    const x=Math.max(4,Math.min(w-width-4,anchor[0]+right*23-(right<0?width:0)));
    const y=Math.max(6,Math.min(h-height-6,anchor[1]-height-9));
    ctx.setLineDash([]);ctx.beginPath();ctx.moveTo(anchor[0],anchor[1]);
    ctx.lineTo(right>0?x:x+width,y+height/2);
    ctx.strokeStyle='#382816';ctx.lineWidth=3.5;ctx.stroke();
    ctx.strokeStyle='#efb765';ctx.lineWidth=1.25;ctx.stroke();
    ctx.beginPath();ctx.arc(anchor[0],anchor[1],2.4,0,Math.PI*2);ctx.fillStyle='#ffcf78';ctx.fill();ctx.strokeStyle='#47321d';ctx.stroke();
    ctx.beginPath();ctx.roundRect(x+.5,y+.5,width,height,4);
    ctx.fillStyle='#30271c';ctx.fill();ctx.strokeStyle='#c1985c';ctx.lineWidth=1;ctx.stroke();
    ctx.fillStyle='#ffe5b4';ctx.textBaseline='middle';ctx.fillText(label,x+8,y+height/2+1);
  }
  function paintDragLimit(){
    if(!dragLimit)return;
    if(model.cells!==dragLimit.cells){clearDragLimit();return;}
    if(onSurface&&!depthFrame)return;
    const w=view.clientWidth,h=view.clientHeight,dpr=Math.min(2,window.devicePixelRatio||1);
    if(limitCanvas.width!==Math.round(w*dpr)||limitCanvas.height!==Math.round(h*dpr)){
      limitCanvas.width=Math.round(w*dpr);limitCanvas.height=Math.round(h*dpr);
    }
    const ctx=limitInk,cell=model.cells[dragLimit.cell],edges=[];
    for(let i=0;i<8;i++)for(const bit of [1,2,4])if(!(i&bit))edges.push([cell[i],cell[i|bit]]);
    ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);ctx.lineJoin='round';ctx.lineCap='round';
    function outline(edges,emphasize){
      const {all,visible}=cageEdgePaths(edges);
      ctx.setLineDash([3,4]);ctx.lineWidth=emphasize?1.7:1.2;ctx.strokeStyle=emphasize?'#f1b65f':'rgba(240,172,79,.64)';ctx.stroke(all);
      ctx.setLineDash([]);ctx.lineWidth=emphasize?4.6:3.3;ctx.strokeStyle='rgba(53,31,12,.8)';ctx.stroke(visible);
      ctx.lineWidth=emphasize?2.5:1.5;ctx.strokeStyle=emphasize?'#ffcf78':'#e8a754';ctx.stroke(visible);
    }
    outline(edges,false);
    let marked=edges;
    if(dragLimit.face>=0){
      const face=Cage.faces[dragLimit.face].map(i=>cell[i]);
      marked=face.map((a,i)=>[a,face[(i+1)%4]]);
      outline(marked,true);
    }
    if(dragLimit.remote)markRemoteLimit(ctx,marked,w,h);
    limitCanvas.setAttribute('data-visible','');
  }
  function paintSceneCage(){
    const w=view.clientWidth,h=view.clientHeight,dpr=Math.min(2,window.devicePixelRatio||1);
    if(overlay.width!==Math.round(w*dpr)||overlay.height!==Math.round(h*dpr)){
      overlay.width=Math.round(w*dpr);overlay.height=Math.round(h*dpr);
    }
    ink.setTransform(dpr,0,0,dpr,0,0);ink.clearRect(0,0,w,h);
    strokeTool.paint();
    paintPivotMark();
    if(camera)navigation.paint(makeView(w,h),showGrid);
    const brushing=relaxTool?.active();
    const falloff=brushing||bridge||loopCut.active()?null:displayedFalloff();
    let heatWeights=falloff?.weights;
    if(heatWeights&&symmetryPlane){
      const rest=transform?.base||gesture?.deformation?.base||model;
      heatWeights=Symmetry.weights(wasm,rest,symmetryPlane,heatWeights);
    }
    if(depthFrame){
      if(falloff&&!surfaceGeometry)surfaceGeometry=buildSurfaceCage();
      heatMap.paint(depthFrame,surfaceGeometry,top.surface,heatWeights);
    }
    if(grabActive){paintGrab();return;}
    const tunnel=solidBridgePreview();
    if(tunnel){
      if(show&&depthFrame){
        if(onSurface)currentSurfaceView()?.paint(ink,'face',tunnel.model.creases,null,null,tunnel.walls,null,clipToSolid);
        else paintBridge();
      }
      return;
    }
    if(loopCut.active()){insetHandle.hidden=true;loopCut.paint(ink,model.creases);clipToSolid();return;}
    placeExtrusionHandle();
    if(!show&&!bridge){insetHandle.hidden=true;paintLoopHandle();paintComponentGizmo();paintAutoBridge(autoBridgePreview);paintExtrusionContact();return;}
    const pair=autoBridgePreview||transform?.bridgePair||gesture?.deformation?.bridgePair;
    const chosen=brushing?[]:bridge?.faces||pair?.source||(loopEdit&&loopOwner===model?loopEdit.plan.edges:selectedItems);
    let highlighted=chosen;
    if(symmetryPlane&&chosen.length){
      try{highlighted=Symmetry.expand(wasm,model,chosen,symmetryPlane,top);}catch{/* Keep the authored selection visible during a transient topology preview. */}
    }
    const active=brushing?null:bridge?bridge.faces.at(-1):selection;
    const seated=onSurface&&currentSurfaceView();
    if(onSurface&&!surfaceGeometry?.useControls){
      const cut=loopEdit&&loopOwner===model;
      seated?.paint(ink,mode,model.creases,hover,active,highlighted,heatWeights,cut?null:clipToSolid,autoBridgePreview?.displayTarget||autoBridgePreview?.target);
      if(cut)clipToSolid();
      if(extrusion)placeExtrusionHandle();
      paintInsetHandle();paintLoopHandle();paintComponentGizmo();paintBridge();paintAutoBridge(pair);paintExtrusionContact();return;
    }
    paintComponentGizmo();
    const {points,edges,vertices}=currentControlView();
    function path(ids,close){
      ink.beginPath();ids.forEach((id,i)=>{const p=points[id];if(i)ink.lineTo(p[0],p[1]);else ink.moveTo(p[0],p[1]);});
      if(close)ink.closePath();
    }
    const selectedEdgeKeys=new Set(),selectedVertices=new Set();
    if(autoBridgePreview){
      ink.fillStyle='rgba(255,192,78,.2)';
      for(const face of autoBridgePreview.displayTarget||autoBridgePreview.target){path(face.ids,true);ink.fill();}
    }
    for(const item of highlighted){
      if(item.ids.length===1){selectedVertices.add(item.ids[0]);continue;}
      if(item.ids.length===2){selectedEdgeKeys.add(key(item.ids));continue;}
      if(highlighted.length===1)continue;
      path(item.ids,true);ink.fillStyle=falloff?'rgba(67,211,168,.045)':'rgba(67,211,168,.17)';ink.fill();
      item.ids.forEach((v,i)=>selectedEdgeKeys.add(key([v,item.ids[(i+1)%4]])));
    }
    for(const {item:e,id,front} of edges){
      ink.strokeStyle=selectedEdgeKeys.has(id)?'#67d6ba':model.creases[id]>0?'#ffb788':front?'rgba(203,224,218,.65)':'rgba(156,188,181,.32)';
      ink.setLineDash(front?[]:[3,4]);ink.lineWidth=selectedEdgeKeys.has(id)?2.4:model.creases[id]>0?2:1;
      path(e.ids,false);ink.stroke();
    }
    ink.setLineDash([]);
    if(mode==='vertex')for(const {ids:[id]} of vertices){
      const p=points[id],selected=selectedVertices.has(id);
      ink.beginPath();ink.arc(p[0],p[1],selected?4.5:3,0,Math.PI*2);ink.fillStyle=selected?'#42cb9e':'#deece9';ink.fill();
    }
    function mark(item,active){
      if(!item)return;
      ink.strokeStyle=active?'#92ffdc':'#f3fff9';ink.lineWidth=active?2.6:1.6;
      path(item.ids,item.ids.length>2);
      if(item.ids.length>2){ink.fillStyle=active?(falloff?'rgba(94,255,203,.045)':'rgba(94,255,203,.21)'):'rgba(225,255,241,.11)';ink.fill();}
      ink.stroke();
      if(active||item.ids.length===1)for(const id of item.ids){const p=points[id];ink.beginPath();ink.arc(p[0],p[1],item.ids.length===1?5.2:4,0,Math.PI*2);ink.fillStyle=active?'#9dffdf':'#fff';ink.fill();}
    }
    mark(hover,false);mark(active,true);paintInsetHandle();paintLoopHandle();paintBridge();paintAutoBridge(pair);paintExtrusionContact();
  }
  function hitTest(x,y,surfaceDepth){
    if(onSurface){
      const seated=currentSurfaceView();
      if(!surfaceGeometry?.useControls)return seated?.pick(mode,x,y,surfaceDepth)||null;
    }
    const item=currentControlView().pick(mode,x,y);
    return item?{item}:null;
  }
  function captureAutoBridgePicker(source){
    // Face grabs have already picked the displayed scene. Keep its receiver
    // projections alive as the moving patch replaces the render and its depth.
    const seated=onSurface&&!surfaceGeometry?.useControls&&surfaceView,geometry=surfaceGeometry,rest=model,layout=top;
    const cameraView=depthFrame||makeView(view.clientWidth,view.clientHeight);
    let controls,excluded,sides;
    const curves=new Map();
    function initialize(){
      excluded=new Set(source.map(f=>f.ci));sides=new Map();
      if(!seated)controls=projectControlCage(rest,layout,cameraView);
      for(const face of layout.surface)if(!excluded.has(face.ci)){
        for(let i=0;i<4;i++){
          const edge=key([face.ids[i],face.ids[(i+1)%4]]);
          if(!sides.has(edge))sides.set(edge,[]);
          sides.get(edge).push(face);
        }
      }
    }
    function ray(x,y){
      if(x<0||y<0||x>=cameraView.width||y>=cameraView.height)return null;
      return seated?seated.pick('face',x,y,undefined,excluded)?.item:controls.pick('face',x,y,excluded);
    }
    function nearEdge(a,b,x,y,radius){
      const edge=key([a,b]);
      if(!curves.has(edge)){
        const path=seated?(geometry.edges.get(edge)||[]).map(i=>geometry.points[i]&&cameraView.project(geometry.points[i])):
          [controls.points[a],controls.points[b]];
        curves.set(edge,path);
      }
      const path=curves.get(edge);
      for(let i=1;i<path.length;i++){
        const p=path[i-1],q=path[i];
        if(!p||!q)continue;
        const dx=q[0]-p[0],dy=q[1]-p[1],px=x-p[0],py=y-p[1];
        const t=Math.max(0,Math.min(1,(px*dx+py*dy)/(dx*dx+dy*dy||1)));
        if((px-t*dx)**2+(py-t*dy)**2<=radius*radius)return true;
      }
      return false;
    }
    return (x,y)=>{
      const w=view.clientWidth,h=view.clientHeight;
      // Express current CSS pixels in the orthographic view held at press.
      const scale=cameraView.height/h;
      x=(x-w/2)*scale+cameraView.width/2;y=(y-h/2)*scale+cameraView.height/2;
      if(!sides)initialize();
      const hit=ray(x,y),front=new Set(hit?[hit]:[]);
      // Stay on the nearest stationary surface. At a silhouette allow a
      // narrow pickup margin, including a receiving side viewed edge-on.
      for(const radius of [3,7]){
        if(front.size)break;
        for(let i=0;i<8;i++){
          const angle=i*Math.PI/4,face=ray(x+radius*scale*Math.cos(angle),y+radius*scale*Math.sin(angle));
          if(face)front.add(face);
        }
      }
      const seeds=new Set(front);
      for(const face of front)for(let i=0;i<4;i++){
        const a=face.ids[i],b=face.ids[(i+1)%4];
        if(nearEdge(a,b,x,y,8*scale))for(const adjacent of sides.get(key([a,b])))seeds.add(adjacent);
      }
      return [...seeds];
    };
  }
  function setGroup(items,active){
    selectedItems=items;
    selection=active||items.at(-1)||null;
  }
  function bridgePrompt(text,hint){
    $('#bridge-prompt').textContent=text;message(hint||text);
  }
  function solidBridgePreview(){return bridge?.proposal && bridge.proposal.kind!=='span'?bridge.proposal:null;}
  function displayBridgeSelection(){
    const count=bridge.faces.length;
    $('#element').textContent=count+' '+(count===1?'face':'faces')+' in bridge selection';
    $('#frame-selection').disabled=count===0;
  }
  function updateBridge(fromWeld=false){
    displayBridgeSelection();
    bridge.proposal=null;
    if(!bridge.faces.length){
      bridgePrompt('Pick opposite sides for a tunnel, or two matching patches across a gap.','Tap a face to start. Drag to orbit.');
    }else if(bridge.faces.length===1){
      bridgePrompt('Pick the second face across the solid or gap, or add a neighbor to this patch.','Tap faces to add or remove them. Drag to orbit.');
    }else{
      try{
        bridge.proposal=Symmetry.bridge(wasm,model,bridge.faces,symmetryPlane);
        const n=bridge.proposal.count;
        if(bridge.proposal.kind==='stitch'){
          bridgePrompt('Weld preview · '+n+' matching '+(n===1?'face pair':'face pairs'),'Apply weld joins the controls and removes the shared interface.');
          upload(bridge.proposal.packed);draw();
        }else if(solidBridgePreview()){
          bridgePrompt('Tunnel preview · '+n+' '+(n===1?'cell':'cells')+' deep','Drag to inspect the opening. Choose Apply tunnel when ready.');
          upload(bridge.proposal.packed);draw();
        }else bridgePrompt('Preview · '+n+' new '+(n===1?'cell':'cells'),'Tap faces to adjust the patch. Choose Apply bridge when ready.');
      }catch(error){
        if(fromWeld&&bridge.faces.length>2){
          // The walls selected by Extrude can wrap around a new plug. Those
          // walls describe its boundary, not two endpoints for the next tool.
          bridge.faces=[];
          displayBridgeSelection();
          bridgePrompt('Pick two exterior faces across the closed gap.','Gap closed. Tap each side for the next bridge.');
        }else{
          const reason=topologyFailure(error);
          bridgePrompt(reason,reason+' Tap faces to adjust the selection.');
        }
      }
    }
    $('#bridge-apply').disabled=!bridge.proposal;
    $('#bridge-apply').textContent=bridge.proposal?.kind==='stitch'?'Apply weld':solidBridgePreview()?'Apply tunnel':'Apply bridge';
    paintCage();
  }
  function pickBridgeFace(face){
    const i=bridge.faces.findIndex(f=>f.ci===face.ci&&f.fi===face.fi);
    if(i===-1)bridge.faces.push(face);
    else bridge.faces.splice(i,1);
    updateBridge();
  }
  function closeBridge(){
    bridge=null;hover=null;$('#bridge-options').hidden=true;$('#bridge').setAttribute('aria-pressed','false');
  }
  function cancelBridge(){
    if(!bridge)return false;
    const original=solidBridgePreview()&&bridge.sourcePack;
    closeBridge();if(original)upload(original);
    sync();if(original)draw();else paintCage();message('Bridge canceled.');return true;
  }
  function startBridge(){
    if(cancelBridge())return;
    cancelLiveInteraction();
    if(mode!=='face')return;
    bridge={faces:selectedItems.slice(),proposal:null,sourcePack:packed};
    $('#bridge-options').hidden=false;$('#bridge').setAttribute('aria-pressed','true');$('#bridge-apply').disabled=true;
    hover=null;sync();updateBridge(extrusion?.kind==='weld'&&extrusionOwner===model);
    revealViewport();view.focus({preventScroll:true});
  }
  function acceptBridge(){
    if(!bridge?.proposal)return;
    const proposal=bridge.proposal,before=snapshot();
    closeBridge();applyBridgeProposal(proposal,before);
  }
  function applyBridgeProposal(proposal,before,automatic=false){
    const {kind,model:next,top:nextTop,walls,packed:nextPack}=proposal;
    model=next;top=nextTop;setGroup(walls,walls[0]);extrusion=null;hover=null;
    push(before,automatic?'Auto Bridge':kind==='tunnel'?'Bridge tunnel':kind==='stitch'?'Weld faces':'Bridge faces');
    // A solid preview has already uploaded this exact pose and prepared its
    // field. Its control coordinates and face order also survive acceptance.
    const alreadyVisible=packed===nextPack;
    if(alreadyVisible)projectWriter.invalidate();
    else upload(nextPack);
    sync();
    if(alreadyVisible)paintCage();else draw();
    message(kind==='tunnel'?'Tunnel opened · '+walls.length+' wall faces selected.':
      kind==='stitch'?'Weld applied · shared controls joined.':
      'Bridge applied · '+walls.length+' exterior '+(walls.length===1?'face':'faces')+'.');
  }
  function prepareBridgePair(pair){
    if(pair){pair.ids=componentIds(pair.source);pair.targetIds=componentIds(pair.target);}
    return pair;
  }
  function pinnedBridgeSource(source){
    if(!model.pins?.length)return false;
    const sides=Symmetry.expand(wasm,model,source,symmetryPlane,top);
    return sides.some(f=>f.ids.some(id=>model.pins.includes(id)));
  }
  function selectedBridgePatches(enabled=autoBridgeEnabled){
    if(!enabled||bridge||mode!=='face'||selectedItems.length<2)return null;
    const cache=bridgeSelectionCache;
    if(cache?.cells===model.cells&&cache.items===selectedItems&&cache.active===selection)return cache.pair;
    let pair;
    try{
      pair=prepareBridgePair(AutoBridge.selection(model,selectedItems,selection));
      if(pair&&pinnedBridgeSource(pair.source))pair={error:'Unpin the moving bridge patch first.'};
    }catch(error){pair={error:error.message};}
    bridgeSelectionCache={cells:model.cells,items:selectedItems,active:selection,pair};
    return pair;
  }
  function beginBridgeDrag(t,paired,held){
    // Two explicitly selected patches already have a fixed destination. Keep
    // their proximity preview even when the pointer is on an offset Move handle.
    if(mode!=='face'||(autoBridgeEnabled&&paired))return;
    const source=paired?.source||selectedItems;
    if(pinnedBridgeSource(source))return;
    const active=autoBridgeEnabled||held;
    t.bridgeDrag={source,ids:paired?.ids||componentIds(source),paired,top,
      pick:paired?.error?null:captureAutoBridgePicker(source),active,used:active};
  }
  function setBridgeModifier(t,held){
    const d=t?.bridgeDrag,active=autoBridgeEnabled||held;
    if(!d||d.active===active)return false;
    d.active=active;d.used=true;
    return true;
  }
  function overBridgeCanvas(x,y){
    const r=view.getBoundingClientRect();
    if(x<0||y<0||x>=r.width||y>=r.height)return false;
    const under=document.elementFromPoint(r.left+x,r.top+y);
    return view.contains(under)&&!under.closest('#component-tools,#view-menu,#view-axis,#transform-hud');
  }
  function bridgeDrop(t,d,shift,pointer){
    if(d.paired?.error||!d.source.length)return null;
    d.approach??=AutoBridge.approach(t.base,d.top,d.source,selection,d.paired?.target);
    const near=d.approach(shift,!t.axis?basis().f:null);
    if(!d.active&&!near.hits.length&&!near.assist)return null;
    if(!overBridgeCanvas(...pointer))return null;
    // Try the physical patch even if the pointer is still over the gap or
    // has passed it. A surface hit also covers a late hit on a rounded cap.
    // A rounded cap can pass the target before a ray lands on it. Always
    // evaluate that same receiver along the unmodified drag first.
    const hits=near.hits.length?near.hits:near.assist?[near.assist.face]:d.pick(...pointer);
    const resolve=(seeds,delta,held)=>AutoBridge.dropTarget(t.base,d.top,d.source,seeds,delta,
      d.paired?.target,held);
    // Prefer the same solution for one fast event and a slow approach.
    // Only use the wider release band if neither fresh pose is available.
    const found=hits.length&&resolve(hits,shift);
    if(found)return found;
    if(near.assist&&!near.hits.some(face=>face!==near.assist.face)){
      const adjusted=resolve([near.assist.face],near.assist.shift);
      if(adjusted)return {...adjusted,adjusted:near.assist.shift};
    }
    return hits.length&&autoBridgePreview?resolve(hits,shift,autoBridgePreview.target):null;
  }
  function hoverBridgeTarget(t,shift,pointer){
    const d=t.bridgeDrag;
    if(!d)return 1;
    d.adjusted=null;d.offer=null;d.error=null;
    // Discovering a receiver is optional. A patch that cannot be queried
    // must still allow a plain move and a retreat from the attempted join.
    let found;
    try{found=bridgeDrop(t,d,shift,pointer);}
    catch(error){d.error=error.message;}
    if(!d.active)d.offer=found;
    if(!d.used)return 1;
    let pair=null,fraction=1;
    if(d.active&&found){
      const old=t.bridgePair;
      pair=d.paired||(old&&old.target.length===found.target.length&&found.target.every(f=>old.target.includes(f))?old:prepareBridgePair(found));
      fraction=found.fraction;
      d.adjusted=found.adjusted;
    }
    const ids=d.paired?.error?t.ids:d.ids;
    if(pair===t.bridgePair&&t.ids.length===ids.length&&ids.every((v,i)=>v===t.ids[i]))return fraction;
    // Rebuild weights in the original grab frame when a receiver changes.
    // Retain discarded pointer travel at a cage limit.
    const falloff=selectionFalloff(ids,pair||(d.paired?.source?d.paired:null),t.base);
    Object.assign(t,captureTransform(t.base,ids,falloff,pair));
    t.bridgePose=null;t.bridgeError=null;autoBridgePreview=null;
    if(t.pointerSample)t.pointerSample={stop:t.pointerSample.stop};
    return fraction;
  }
  function updateAutoBridge(session,candidate){
    const pair=session.bridgePair;
    if(!pair)return;
    if(candidate===session.bridgePose)return;
    const previous=autoBridgePreview;
    autoBridgePreview=null;session.bridgePose=candidate;session.bridgeError=null;
    if(candidate===session.base)return;
    // Selecting two patches that already sit close together, or dragging
    // them apart, should never quietly create topology. Compare displacement
    // in the original grab frame, independent of camera angle or zoom.
    const id=pair.ids[0],travel=add(candidate.verts[id],session.base.verts[id],-1);
    if(!session.bridgeDrag?.active&&2*dot(session.toTarget,travel)<=dot(travel,travel))return;
    if(!AutoBridge.proximity(candidate,pair.source,pair.target,!!previous))return;
    try{
      const ends=[...pair.source,...pair.target];
      const matches=AutoBridge.dock(candidate,pair.source,pair.target);
      let proposal,seatedVerts,weldLinks;
      if(matches){
        // Seat the moving controls at the stationary ones before welding.
        // This also spans the small tolerance gap between a legal thin cell
        // and a coincident interface, without shifting the destination patch.
        const seated={...candidate,verts:candidate.verts.slice()};
        const peers=symmetryPlane?Symmetry.plan(wasm,candidate,symmetryPlane).partners:null;
        for(const [moving,fixed] of matches){
          seated.verts[moving]=candidate.verts[fixed];
          if(peers)seated.verts[peers[moving]]=candidate.verts[peers[fixed]];
        }
        // Nearby pointer samples can seat the same two rims at exactly the
        // same cage. Other controls may still move with proportional falloff.
        if(!symmetryPlane&&previous?.source===pair.source&&previous.target===pair.target&&
            previous.seatedVerts?.every((p,i)=>p===seated.verts[i]||p.every((x,k)=>Object.is(x,seated.verts[i][k])))){
          proposal=previous.proposal;
        }
        try{proposal||=Symmetry.bridge(wasm,seated,ends,symmetryPlane,Cage.stitchFaces,candidate);}
        catch(seatError){
          // A thin backing cell can reject the extra motion. A regular
          // connector may still fit at the actual, unsnapped drag pose.
          try{proposal=Symmetry.bridge(wasm,candidate,ends,symmetryPlane,(m,f)=>Cage.bridgeSpan(m,f,false));}catch{throw seatError;}
        }
        if(proposal.kind==='stitch'){
          weldLinks=peers?matches.flatMap(([a,b])=>[[a,b],[peers[a],peers[b]]]):matches;
          if(!symmetryPlane)seatedVerts=seated.verts;
        }
      }else proposal=Symmetry.bridge(wasm,candidate,ends,symmetryPlane,(m,f)=>Cage.bridgeSpan(m,f,false));
      autoBridgePreview={source:pair.source,target:pair.target,proposal,seatedVerts,weldLinks,
        displaySource:Symmetry.expand(wasm,candidate,pair.source,symmetryPlane),
        displayTarget:Symmetry.expand(wasm,candidate,pair.target,symmetryPlane)};
    }catch(error){session.bridgeError=error.message;}
  }
  function bridgeMoveHint(session,action){
    if(session.bridgeError)return 'Auto Bridge · '+session.bridgeError+' The move can still be applied.';
    if(!autoBridgePreview)return session.bridgeDrag?.active?
      (session.bridgeDrag.paired?.error||session.bridgeDrag.error||'Auto Bridge · Move closer to a facing patch.'):
      session.bridgeDrag?.offer?'Hold Ctrl to preview a bridge.':'';
    const p=autoBridgePreview.proposal,verb=p.kind==='stitch'?'snap and weld':'bridge';
    return 'Auto Bridge · '+action+' to '+verb+' '+p.count+' face '+(p.count===1?'pair.':'pairs.');
  }
  function moveApplied(drag){
    return drag?.active?'Move applied. No bridge was available at the drop point.':'Move applied.';
  }
  const selectionMenu=$('#selection-menu');
  const operationGroup=$('.selection-operation');
  function pickOperation(event,shift='add'){
    if(event.ctrlKey||event.metaKey)return 'subtract';
    if(event.shiftKey)return shift;
    return operationGroup.querySelector(':checked').value;
  }
  function combineSelection(hits,operation){
    const next=new Map();
    if(operation!=='replace')for(const item of selectedItems)next.set(key(item.ids),item);
    for(const item of hits){
      const id=key(item.ids);
      if(operation==='subtract')next.delete(id);else next.set(id,item);
    }
    return next;
  }
  const boxSelect=BoxSelection.create(view,applyBoxSelection,message,pickOperation);
  function pluralMode(){return {vertex:'vertices',edge:'edges',face:'faces'}[mode];}
  function editLabel(verb){return verb+' '+(selectedItems.length>1?selectedItems.length+' '+pluralMode():mode);}
  function selectionStatus(){
    const n=selectedItems.length;
    const pair=selectedBridgePatches();
    if(pair){message(pair.error||'Auto Bridge · Drag either selected patch toward the other, or use Move on the active patch.');return;}
    message(n?n+' '+(n===1?mode:pluralMode())+' selected.':'Selection cleared.');
  }
  function armBoxSelection(){
    cancelLiveInteraction();selectionMenu.open=false;hover=null;delete view.dataset.handle;
    show=true;sync();paintCage();
    boxSelect.arm(onSurface&&!surfaceGeometry?.useControls);
  }
  function applyBoxSelection(r,operation){
    if(onSurface)syncPickView();
    const seated=onSurface&&currentSurfaceView();
    const hits=onSurface&&!surfaceGeometry?.useControls?seated?.inBox(mode,r):BoxSelection.outer(top,currentControlView().points,mode,r);
    if(!hits){message('The surface view is still rendering.');return;}
    const next=combineSelection(hits,operation);
    if(selectedItems.length!==next.size||selectedItems.some(item=>!next.has(key(item.ids)))){
      push(snapshot(),'Box select');
      setGroup([...next.values()],selection&&next.get(key(selection.ids)));
    }
    sync();paintCage();checkpoint();selectionStatus();
  }
  function changeSelection(action){
    if(action==='box'){armBoxSelection();return;}
    if(gesture||transform||arrowDrag)return;
    const next=Topology.changeSelection(top,mode,selectedItems,action,wasm);
    const active=selection&&next.find(item=>key(item.ids)===key(selection.ids));
    setGroup(next,active);hover=null;show=true;
    selectionMenu.open=false;sync();paintCage();checkpoint();
    selectionStatus();
  }
  selectionMenu.addEventListener('click',e=>{
    const action=e.target.closest('[data-select]')?.dataset.select;
    if(action)changeSelection(action);
  });
  selectionMenu.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&selectionMenu.open){e.stopPropagation();selectionMenu.open=false;selectionMenu.querySelector('summary').focus();}
  });
  document.addEventListener('pointerdown',e=>{if(selectionMenu.open&&!selectionMenu.contains(e.target))selectionMenu.open=false;});
  function selectRun(kind,seed,event){
    if(mode!=='edge'||!seed)return;
    const edges=Topology[kind](top,seed);
    if(!edges.length)return;
    const operation=pickOperation(event),next=combineSelection(edges,operation);
    const active=operation==='subtract'?selection:seed;
    setGroup([...next.values()],active&&next.get(key(active.ids)));
    sync();paintCage();checkpoint();selectionStatus();
  }
  function setMode(m){
    if(mode!==m){mode=m;setGroup([]);}
    hover=null;show=true;sync();paintCage();
    if(selection)selectionStatus();else message('Select a '+m+' on the cage.');
  }
  // Each amount is evaluated from the original region. The ring and caps
  // remain one operation in history while the artist adjusts the width.
  function applyInset(requested,adjusting){
    if(mode!=='face'||!selectedItems.length||gesture||(adjusting&&!insetEdit))return;
    const before=adjusting?insetEdit.before:snapshot();
    try{
      const active=before.selectedItems.findIndex(f=>key(f.ids)===key(before.selection.ids));
      const sources=Symmetry.expand(wasm,before.model,before.selectedItems,symmetryPlane);
      const plan=adjusting&&insetEdit.plan||Cage.planInset(before.model,sources);
      const limits=adjusting&&insetEdit.limits||{low:1,high:99};
      const prior=adjusting?insetEdit.amount:undefined;
      const {amount,preview}=InsetHandle.placeWidth(plan,prior,requested,adjusting&&!exactInsetInput,limits);
      if(!preview){
        insetRange.value=amount;
        if(amount!==requested)message('Inset width stops at '+amount+'% on this cage.');
        return amount;
      }
      const {model:candidate,caps:allCaps,top:nextTop,guide}=preview;
      if(symmetryPlane)Symmetry.plan(wasm,candidate,symmetryPlane);
      const caps=allCaps.slice(0,before.selectedItems.length);
      // The live cage changes, while the existing field and its camera depths
      // are still valid. Reproject the new topology against that same field.
      candidate.frozen=packed;
      if(!adjusting)push(before,editLabel('Inset'));else if(!rangeEdit)redo=[];
      const rails=adjusting&&top===nextTop?insetEdit.rails:InsetHandle.rails(before.selectedItems,caps,nextTop,active);
      model=candidate;checkpoint();setGroup(caps,caps[active]);top=nextTop;hover=null;
      insetEdit={before:{...before,insetEdit:null},model,caps:new Set(caps.map(f=>key(f.ids))),amount,rails,guide,plan,
        limits:exactInsetInput?{low:1,high:99}:limits};
      surfaceGeometry=null;surfaceView=null;
      sync();paintCage();
      message(amount!==requested?'Inset width stops at '+amount+'% on this cage.':
        caps.length===1?'Drag the collar grip to adjust the inset, or extrude the center face.':
        caps.length+' inset faces selected. Drag the collar grip or extrude the region.');
      return amount;
    }catch(e){
      if(adjusting)$('#inset-amount').value=insetEdit.amount;
      message(adjusting?'Inset '+requested+'% · '+e.message:topologyFailure(e));
      return false;
    }
  }
  function paintInsetHandle(){
    insetTrack=null;
    if(bridge||!insetEdit||insetEdit.model!==model||transform||componentTool!=='select'||onSurface&&!surfaceView){
      insetHandle.hidden=true;return;
    }
    const v=makeView(view.clientWidth,view.clientHeight),rect=view.getBoundingClientRect();
    const blocked=viewportTools.map(el=>{
      const r=el.getBoundingClientRect();return {left:r.left-rect.left,right:r.right-rect.left,top:r.top-rect.top,bottom:r.bottom-rect.top};
    });
    const visible=onSurface?surfaceView.visible:()=>true;
    insetTrack=InsetHandle.choose(insetEdit,onSurface?surfaceGeometry:null,model.verts,v,visible,blocked,insetDrag?.track);
    InsetHandle.draw(ink,insetHandle,insetTrack,insetEdit.amount,visible);
  }
  function previewInsetWidth(value){
    const amount=Math.round(Math.max(1,Math.min(99,value))*10)/10;
    insetRange.value=amount;insetRange.dispatchEvent(new Event('input',{bubbles:true}));
    return insetEdit?.amount;
  }
  function releaseInsetGrip(){
    const drag=insetDrag;insetDrag=null;
    if(drag)releasePointer(insetHandle,drag.id);
  }
  function finishInsetGrip(commit){
    if(!insetDrag)return false;
    releaseInsetGrip();
    if(rangeEdit?.input===insetRange)finishRange(commit);
    paintCage();return true;
  }
  insetHandle.onpointerdown=e=>{
    if(insetDrag){if(e.button===2){e.preventDefault();e.stopPropagation();finishInsetGrip(false);}return;}
    if(e.button!==0||e.altKey||!insetTrack)return;
    e.preventDefault();e.stopPropagation();insetHandle.focus({preventScroll:true});
    if(!insetTrack)return;
    insetDrag={id:e.pointerId,track:insetTrack,last:[e.clientX,e.clientY],travel:0,
      start:insetEdit.amount,perPercent:insetTrack.perPercent,width:view.clientWidth,height:view.clientHeight};
    insetHandle.setPointerCapture(e.pointerId);
  };
  function moveInsetGrip(e){
    const d=insetDrag,[dx,dy]=d.track.dir,x=e.clientX,y=e.clientY;
    if(x===d.last[0]&&y===d.last[1])return;
    d.travel+=((x-d.last[0])*dx+(y-d.last[1])*dy)*(e.shiftKey?.1:1);d.last=[x,y];
    if(Math.abs(d.travel)<.25){previewInsetWidth(d.start);return;}
    const prior=insetEdit.amount,from=insetTrack?.inner||d.track.inner;
    const moved=d.track.depth?(prior-d.start)*d.perPercent:
      (from[0]-d.track.inner[0])*dx+(from[1]-d.track.inner[1])*dy;
    const accepted=previewInsetWidth(prior+(d.travel-moved)/d.perPercent);
    if(!d.track.depth&&insetTrack&&accepted!==undefined&&Math.abs(accepted-prior)>=.4){
      const end=insetTrack.inner,speed=((end[0]-from[0])*dx+(end[1]-from[1])*dy)/(accepted-prior);
      if(speed>0)d.perPercent=Math.max(d.track.perPercent*.3,Math.min(d.track.perPercent*3,speed));
    }
  }
  insetHandle.onpointermove=insetHandle.onpointerup=e=>{
    if(insetDrag?.id!==e.pointerId)return;
    e.preventDefault();e.stopPropagation();
    if(e.buttons&2){finishInsetGrip(false);return;}
    moveInsetGrip(e);
    if(ViewNavigation.releasedButton(e))finishInsetGrip(true);
  };
  for(const event of ['pointercancel','lostpointercapture'])insetHandle.addEventListener(event,e=>{
    if(insetDrag?.id===e.pointerId){e.stopPropagation();finishInsetGrip(false);}
  });
  insetHandle.oncontextmenu=e=>{e.preventDefault();finishInsetGrip(false);};
  insetHandle.onkeydown=e=>{
    if(!insetEdit||insetDrag)return;
    const step=e.shiftKey?.1:1;
    const values={ArrowRight:insetEdit.amount+step,ArrowUp:insetEdit.amount+step,
      ArrowLeft:insetEdit.amount-step,ArrowDown:insetEdit.amount-step,Home:1,End:99};
    if(Object.hasOwn(values,e.key)){
      e.preventDefault();e.stopPropagation();previewInsetWidth(values[e.key]);finishRange(true);
    }
  };
  $('#inset-value').onclick=()=>{
    if(!insetEdit)return;
    $('#inset-value').hidden=true;insetWidth.hidden=false;insetWidth.value=insetEdit.amount;
    insetWidth.focus();insetWidth.select();
  };
  function finishInsetNumber(commit){
    if(insetWidth.hidden)return;
    const value=insetWidth.valueAsNumber,valid=Number.isFinite(value)&&value>=1&&value<=99;
    if(insetEdit&&commit&&valid){
      exactInsetInput=true;
      try{previewInsetWidth(value);finishRange(true);}finally{exactInsetInput=false;}
    }
    if(commit&&!valid)message('Enter an inset width from 1 to 99 percent.');
    insetWidth.hidden=true;$('#inset-value').hidden=false;
  }
  insetWidth.onblur=()=>finishInsetNumber(true);
  insetWidth.onkeydown=e=>{
    if(e.key==='Enter'||e.key==='Escape'){
      e.stopPropagation();e.preventDefault();finishInsetNumber(e.key==='Enter');$('#inset-value').focus({preventScroll:true});
    }
  };
  function selectBorder(){
    if(mode!=='face'||!selection)return;
    const perimeter=new Set();
    for(const {ids} of selectedItems)ids.forEach((v,i)=>{
      const edge=key([v,ids[(i+1)%4]]);
      if(perimeter.has(edge))perimeter.delete(edge);else perimeter.add(edge);
    });
    if(!perimeter.size){message('This selection covers a closed surface.');return;}
    const edges=top.edges.filter(e=>perimeter.has(key(e.ids)));
    mode='edge';show=true;hover=null;setGroup(edges,edges[0]);
    sync();paintCage();message('Face border selected.');
  }
  function solveExtrusion(base,frame,distance){
    const {corners,cells}=frame,length=corners.length*6+cells.length*8;
    const ptr=wasm.region_extrude_input(length),input=new Float64Array(wasm.memory.buffer,ptr,length);
    corners.forEach(({source,dir},i)=>{input.set(base.verts[source],6*i);input.set(dir,6*i+3);});
    cells.forEach((cell,i)=>input.set(cell,6*corners.length+8*i));
    if(!wasm.region_extrude_at(corners.length,cells.length,distance))
      throw Error('This distance would fold or flatten the new layer.');
    // Wasm may grow its memory while certifying the proposed layer.
    const result=new Float64Array(wasm.memory.buffer,ptr,length);
    return corners.map((_,i)=>Array.from(result.subarray(6*i,6*i+3)));
  }
  function displayDistance(){
    const field=$('#extrude-distance'),range=$('#extrude-range'),d=extrusion.distance;
    field.value=+d.toPrecision(8);
    if((!distanceGesture&&rangeEdit?.input!==range) || d>Number(range.max)||d<Number(range.min)){
      // Keep the slider's ticks precise in model units without tying them to
      // arbitrary fractions of the first layer (which shifted .21 to .210222).
      // Very small cages still get a proportionally small, usable increment.
      const scale=Math.max(Number.MIN_VALUE,extrusion.initialDistance);
      const step=Math.min(.001,10**Math.floor(Math.log10(scale)-2));
      range.step=step;
      const {back,front}=extrusion.session;
      range.min=-Math.ceil(Math.max(back,scale*2,-d*1.6)/step)*step;
      range.max=Math.ceil(Math.max(front,scale*2,d*1.6)/step)*step;
    }
    range.value=d;
    $('#extrude-handle').setAttribute('aria-label','Adjust extrusion distance, '+field.value);
  }
  function extrusionAt(session,d){
    const {source,faces,layer,seam,symmetry}=session;
    const paired=symmetry&&faces.length>session.primaryCount;
    if(paired&&d<0){
      return Symmetry.inward(wasm,source,faces.slice(0,session.primaryCount),layer,d,symmetry);
    }
    const outward=paired&&d>0?Symmetry.outward(wasm,session):null;
    if(outward&&d>=outward.arrival&&(!seam||outward.distance<seam.distance-1e-7*session.faceSize))return outward.result();
    if(seam&&d>=seam.arrival){
      if(!seam.aligned)throw Error('The caps meet the symmetry plane at different angles. Align their rims to weld.');
      if(!seam.result){
        const at=freeExtrusionAt(session,seam.distance);
        const joined=Cage.stitchFacePairs(at.model,seam.pairs,source.cells.length);
        Symmetry.plan(wasm,joined.model,symmetry);
        seam.result={...joined,kind:'weld',distance:seam.distance};
      }
      return seam.result;
    }
    if(!paired||d===0){
      const contact=Cage.extrusionContact(source,faces,layer,d);
      if(contact){
        if(symmetry)Symmetry.plan(wasm,contact.model,symmetry);
        return contact;
      }
    }
    const result=freeExtrusionAt(session,d);
    if(symmetry)Symmetry.plan(wasm,result.model,symmetry);
    return result;
  }
  function freeExtrusionAt(session,d){
    const {source,ordinary,layer}=session;
    if(d<=0)throw Error('This selection cannot be extruded inward.');
    if(d===layer.initialDistance)return {kind:'free',model:ordinary,top:session.top,walls:layer.caps,distance:d};
    const {frame}=layer,positions=solveExtrusion(source,frame,d);
    const candidate={...ordinary,verts:ordinary.verts.slice()};
    const rest=ordinary.detail?.restVertices?.slice();
    frame.corners.forEach(({source:root,cap},i)=>{
      candidate.verts[cap]=positions[i];
      if(rest)rest[cap]=add(rest[root],add(positions[i],source.verts[root],-1));
    });
    if(rest)candidate.detail=frame.detailAt(d/layer.initialDistance,rest);
    return {kind:'free',model:candidate,top:session.top,walls:layer.caps,packed:Cage.pack(candidate),distance:d};
  }
  function showExtrusion(session,result){
    const {kind,walls,distance}=result;
    // A blend adjustment can be made while this distance is still editable.
    model={...result.model,blend:model.blend};top=result.top;
    const selected=(kind==='free'||kind==='source')&&session.symmetry?walls.slice(0,session.primaryCount):walls;
    setGroup(selected,selected[kind==='free'||kind==='source'?session.active:0]);
    extrusion={session,kind,caps:selected,distance,initialDistance:session.layer.initialDistance};
    extrusionOwner=model;hover=null;upload(result.packed);
  }
  function extrusionMessage(){
    const labels={weld:'Welded at contact',tunnel:'Through-cut',recess:'Inward pocket',source:'Original surface'};
    return (labels[extrusion.kind]||'Extrude distance')+' · '+$('#extrude-distance').value;
  }
  function adjustDistance(d){
    if(!extrusion || !Number.isFinite(d)){
      message('Enter a signed extrusion distance.');return false;
    }
    if(d===extrusion.distance)return true;
    try{
      const {session,distance:previous}=extrusion,result=extrusionAt(session,d);
      if(result.kind===extrusion.kind&&result.distance===extrusion.distance){displayDistance();return true;}
      if(!distanceGesture&&!rangeEdit)distanceGesture=snapshot();
      showExtrusion(session,result);
      let next=null;
      if((arrowDrag||rangeEdit?.input.id==='extrude-range')&&Math.sign(result.distance)*(result.distance-previous)>0){
        const edge=session.faceSize;
        const reach=Math.min(edge*.25,Math.max(edge*.12,24*camera.span/view.clientHeight));
        const outward=session.outward;
        if(result.kind==='free'&&outward&&outward.distance-result.distance<=reach&&
            (!session.seam||outward.distance<session.seam.distance)){
          try{outward.result();next={kind:'weld',rims:outward.rims};}catch{/* A failed weld has no preview. */}
        }else next=Symmetry.upcomingInward(session.layer,result,reach)||
          Cage.upcomingExtrusionContact(session.source,session.faces,session.layer,result,reach);
      }
      const seam=session.seam;
      if(!next&&seam?.aligned&&result.kind==='free'&&seam.distance-result.distance>0&&(arrowDrag||rangeEdit?.input.id==='extrude-range')&&
         seam.distance-result.distance<Math.max(session.faceSize*.12,18*camera.span/view.clientHeight)){
        next={kind:'weld',rims:seam.pairs.flat().map(f=>f.ids)};
      }
      if(next)contactPreview={...next,owner:model};else clearContactPreview();
      sync(false);draw(true);message(extrusionMessage());
      return true;
    }catch(error){
      if(contactPreview){clearContactPreview();paintCage();}
      displayDistance();message(error.message);return false;
    }
  }
  function finishDistance(){
    clearContactPreview();
    if(distanceGesture){
      const before=distanceGesture;distanceGesture=null;
      if(extrusion?.distance===before.extrusion?.distance)restore(before);
      else {push(before,'Set extrusion distance');sync(false);finishInteraction();}
    }
  }
  let arrowAngle=null,arrowFace=null;
  function extrusionAxis(){
    const {dir,faceKey}=extrusion.session,{r,u}=basis();
    const x=dot(dir,r),y=-dot(dir,u),l=Math.hypot(x,y);
    if(faceKey!==arrowFace){arrowFace=faceKey;arrowAngle=null;}
    // Ease into an upward depth scrub as the normal approaches the camera.
    // Unwrap the normal's angle during an orbit so it never jumps at ±π.
    let angle=Math.atan2(x,-y);
    if(arrowAngle!==null && l>.025)angle+=2*Math.PI*Math.round((arrowAngle-angle)/(2*Math.PI));
    if(l<.025)arrowAngle=null;else arrowAngle=angle;
    const t=Math.min(1,Math.max(0,(l-.04)/.42)),w=t*t*(3-2*t);
    return {x:Math.sin(angle*w),y:-Math.cos(angle*w),gain:1+w*(1/Math.max(.45,l)-1),depth:l<.32};
  }
  function placeExtrusionHandle(){
    const handle=$('#extrude-handle');
    handle.hidden=!!bridge || !!transform || componentTool!=='select' || !extrusion || !show || extrusionOwner!==model;
    if(handle.hidden)return;
    const axis=extrusionAxis();
    const onCap=['free','source','recess'].includes(extrusion.kind)&&selection;
    const grid=onCap&&onSurface&&surfaceGeometry?.faces.get(key(selection.ids));
    const anchor=grid&&surfaceGeometry.points[grid[Math.floor(grid.length/2)]];
    const {origin,dir}=extrusion.session;
    const [x,y,z]=project(anchor||(onCap?mean(selection.ids.map(id=>model.verts[id])):add(origin,dir,extrusion.distance)));
    const hit=surfacePoint(x,y),occluded=hit && hit.z-z>camera.span*.018;
    handle.dataset.depth=String(axis.depth);handle.dataset.occluded=String(!!occluded);
    handle.title=occluded?'Extrusion handle behind the visible surface. Drag to adjust distance.':
      axis.depth?'Depth handle. Drag along the arrow. Hold Shift for fine movement.':'Drag to adjust extrusion distance. Hold Shift for fine movement.';
    handle.style.left=(x+axis.x*33)+'px';handle.style.top=(y+axis.y*33)+'px';
    handle.style.setProperty('--angle',Math.atan2(axis.y,axis.x)+'rad');
  }
  const handle=$('#extrude-handle'),distanceField=$('#extrude-distance');
  function commitDistance(){
    if(!extrusion)return;
    adjustDistance(distanceField.valueAsNumber);displayDistance();finishDistance();
  }
  distanceField.onchange=commitDistance;
  distanceField.onkeydown=e=>{
    if(e.key==='Enter'){e.preventDefault();commitDistance();distanceField.blur();}
    if(e.key==='Escape'){e.stopPropagation();displayDistance();distanceField.blur();}
  };
  handle.onpointerdown=e=>{
    if(e.button!==0 || !extrusion || gesture || arrowDrag)return;
    e.stopPropagation();e.preventDefault();handle.focus({preventScroll:true});handle.setPointerCapture(e.pointerId);
    arrowDrag={id:e.pointerId,x:e.clientX,y:e.clientY,requested:extrusion.distance,axis:extrusionAxis(),
      pixel:camera.span/view.clientHeight,width:view.clientWidth,height:view.clientHeight};
  };
  function moveExtrusionGrip(e){
    const drag=arrowDrag;
    const delta=(e.clientX-drag.x)*drag.axis.x+(e.clientY-drag.y)*drag.axis.y;
    drag.x=e.clientX;drag.y=e.clientY;
    if(!delta)return;
    drag.requested+=delta*drag.pixel*drag.axis.gain*(e.shiftKey?.1:1);
    if(adjustDistance(drag.requested)){
      // Discard travel beyond a hard stop so reversal immediately moves the
      // cap. Inside the thin-floor tolerance, keep accumulating small steps.
      if(extrusion.kind==='weld')drag.requested=Math.min(drag.requested,extrusion.distance);
      if(extrusion.kind==='tunnel')drag.requested=Math.max(drag.requested,extrusion.distance);
    }
  }
  handle.onpointermove=handle.onpointerup=e=>{
    if(arrowDrag?.id!==e.pointerId)return;
    e.stopPropagation();
    if(e.buttons&2){cancelLiveInteraction();return;}
    moveExtrusionGrip(e);
    if(ViewNavigation.releasedButton(e)){
      arrowDrag=null;releasePointer(handle,e.pointerId);finishDistance();
    }
  };
  handle.oncontextmenu=e=>{e.preventDefault();if(arrowDrag)cancelLiveInteraction();};
  handle.onpointercancel=handle.onlostpointercapture=e=>{if(arrowDrag?.id===e.pointerId){e.stopPropagation();cancelLiveInteraction();}};
  handle.onkeydown=e=>{
    if(!extrusion||!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key))return;
    e.stopPropagation();e.preventDefault();
    adjustDistance(extrusion.distance+(['ArrowUp','ArrowRight'].includes(e.key)?1:-1)*(e.shiftKey?.1:.01)*extrusion.initialDistance);
    finishDistance();
  };
  function syncLoop(){
    if(loopEdit){
      const {plan}=loopEdit;
      const single=mode==='vertex'&&selection?.ids[0]===plan.vertex&&selectedItems.length<=1;
      const group=mode==='edge'&&selectedItems.length===plan.edges.length&&
        selectedItems.every(e=>plan.edgeKeys.has(key(e.ids)));
      if(loopOwner!==model||(!single&&!group))loopEdit=null;
    }
    $('#loop-options').hidden=!loopEdit;
    if(!loopEdit){loopHandle.hidden=true;return;}
    const {plan,percent}=loopEdit;
    $('#loop-position').value=percent;$('#loop-range').value=percent;
    $('#loop-position').disabled=$('#loop-range').disabled=plan.twisted;
    $('#loop-origin').textContent=plan.twisted?'Twisted loop · midpoint only':
      'From vertex '+(plan.rails[0][0]+1)+' toward '+(plan.rails[0][1]+1);
    $('#select-new-loop').disabled=mode==='edge';
  }
  function paintLoopHandle(){
    loopTrack=null;
    if(!bridge&&show&&loopEdit&&loopOwner===model&&!loopEdit.plan.twisted&&!transform&&componentTool==='select'&&(!onSurface||surfaceView)){
      const v=makeView(view.clientWidth,view.clientHeight);
      const visible=onSurface?surfaceView.visible:(x,y,z)=>{
        const hit=surfacePoint(x,y);return !hit||hit.z-z<camera.span*.014;
      };
      const viewport=view.getBoundingClientRect();
      const blocked=loopDrag?[]:viewportTools.map(el=>{
        const r=el.getBoundingClientRect();
        return {left:r.left-viewport.left,right:r.right-viewport.left,top:r.top-viewport.top,bottom:r.bottom-viewport.top};
      });
      loopTrack=LoopSlide.choose(loopEdit,onSurface?surfaceGeometry:null,v,visible,loopDrag,blocked);
    }
    LoopSlide.draw(ink,loopHandle,loopTrack,loopEdit?.percent,loopDrag);
    if(transform?.kind==='edgeSlide'){
      const t=transform,surface=onSurface?currentSurfaceView():null;
      if(onSurface&&!surface)return;
      if(t.width!==view.clientWidth||t.height!==view.clientHeight){
        if(t.width!==undefined&&(t.grip||(!t.editingAmount&&!t.text&&t.changed)))return;
        if(t.width!==undefined&&!t.editingAmount&&!t.text){t.start=null;t.pointer=null;}
        t.width=view.clientWidth;t.height=view.clientHeight;
        if(onSurface&&!t.railGeometry)t.railGeometry=surfaceGeometry;
        t.choices=EdgeSlideTool.tracks(t.plan.rails,t.railGeometry,t.base,project,surface?.visible||(()=>true),view);
        t.track=EdgeSlideTool.choose(t.choices,t.start,selection.ids);
      }
      EdgeSlideTool.paint(ink,t.track?.rail,onSurface?surfaceGeometry:null,surface,model,project,view,show?null:selectedItems);
      if(onSurface)clipToSolid();
    }
  }
  loopHandle.onpointerdown=e=>{
    if(e.button!==0||e.altKey||e.shiftKey||!loopTrack||loopDrag||gesture||transform)return;
    e.preventDefault();e.stopPropagation();loopHandle.focus({preventScroll:true});loopHandle.setPointerCapture(e.pointerId);
    const rect=view.getBoundingClientRect();
    loopDrag={id:e.pointerId,start:local(e,rect),viewport:dragViewport(rect),track:loopTrack,percent:loopEdit.percent,model,edit:loopEdit,
      width:view.clientWidth,height:view.clientHeight};
    hover=null;paintCage();
  };
  loopHandle.onpointermove=loopHandle.onpointerup=e=>{
    if(loopDrag?.id!==e.pointerId)return;
    e.stopPropagation();
    if(e.buttons&2){endLoopDrag(false);return;}
    const rect=view.getBoundingClientRect();
    if(cancelShiftedDrag(rect))return;
    const p=local(e,rect),last=loopDrag.last||loopDrag.start;
    if(p[0]!==last[0]||p[1]!==last[1]){
      loopDrag.last=p;
      applyLoop(LoopSlide.position(loopDrag,...p,loopEdit.percent),false);
    }
    if(ViewNavigation.releasedButton(e))endLoopDrag(true);
  };
  function endLoopDrag(commit){
    const d=loopDrag;if(!d)return;
    loopDrag=null;releasePointer(loopHandle,d.id);
    if(!commit){
      model=d.model;loopOwner=model;loopEdit=d.edit;surfaceGeometry=null;surfaceView=null;
      message('Loop restored to '+d.percent+'%.');
    }else if(d.percent!==loopEdit.percent){redo=[];checkpointEdit();}
    sync(false);paintCage();checkpoint();
  }
  loopHandle.onpointercancel=loopHandle.onlostpointercapture=e=>{
    if(loopDrag?.id===e.pointerId){e.stopPropagation();endLoopDrag(false);}
  };
  loopHandle.ondblclick=e=>e.stopPropagation();
  loopHandle.oncontextmenu=e=>{e.preventDefault();if(loopDrag)endLoopDrag(false);};
  loopHandle.onkeydown=e=>{
    if(loopDrag||!loopEdit||!['ArrowUp','ArrowRight','ArrowDown','ArrowLeft'].includes(e.key))return;
    e.preventDefault();e.stopPropagation();
    const step=(['ArrowUp','ArrowRight'].includes(e.key)?1:-1)*(e.shiftKey?1:.1);
    applyLoop(Math.max(1,Math.min(99,+(loopEdit.percent+step).toFixed(3))),false);
  };
  function applyLoop(percent,insert,proposal){
    if(gesture||transform||(!insert&&!loopEdit))return;
    if(insert&&!proposal&&(mode!=='edge'||!selection))return;
    if(!insert&&percent===loopEdit.percent)return;
    try{
      const before=insert?(proposal?.before||snapshot()):null;
      const source=insert?(proposal?.plan||Symmetry.loopPreview(wasm,before.model,selection,symmetryPlane)):loopEdit.plan;
      const {model:next,plan}=Symmetry.positionLoop(wasm,source,percent/100,symmetryPlane);
      plan.edgeKeys??=new Set(plan.edges.map(e=>key(e.ids)));
      next.frozen=packed;
      if(insert){
        push(before,'Insert loop');mode='vertex';setGroup([{ids:[plan.vertex]}]);
        if(proposal)setComponentTool('select');
      }else{
        if(mode==='edge'&&loopOwner===model)setGroup(plan.edges,plan.edges[0]);
        if(!loopDrag&&!rangeEdit){redo=[];checkpointEdit();}
      }
      model=next;top=plan.top;hover=null;loopEdit={plan,percent};loopOwner=model;
      surfaceGeometry=null;surfaceView=null;sync();paintCage();checkpoint();
      message(plan.twisted?'Twisted loop inserted at its midpoint.':
        'Loop at '+percent+'%. Drag the gold handle or enter a position.');
    }catch(e){syncLoop();paintCage();message(topologyFailure(e));}
  }
  const strokeButton=$('#stroke-extrude');
  const strokeTool=StrokeExtrude.create(view,strokeButton,$('#stroke-options'),{
    read(){
      if(mode!=='face'||!selection)throw Error('Select a face patch to draw from.');
      const before=snapshot(),profile=StrokeExtrude.prepare(wasm,before.model,before.selectedItems,before.selection,symmetryPlane);
      return {before,profile,camera:()=>makeView(view.clientWidth,view.clientHeight)};
    },
    local,project,restore,repaint:paintCage,message,onControlUse,
    preview(result){
      model=result.model;top=Cage.topology(model);setGroup(result.caps);upload(result.packed);
      $('#cells').textContent=model.cells.length+' cells';draw(true);
    },
    commit(before,result){
      if(model!==result.model||packed!==result.packed){
        model=result.model;top=Cage.topology(model);upload(result.packed);
      }
      mode='face';setGroup(result.caps);extrusion=null;push(before,'Stroke extrude');sync();finishInteraction();
    }
  });
  strokeButton.onclick=()=>{
    if(strokeTool.cancel())return;
    cancelLiveInteraction();
    try{strokeTool.arm();revealViewport();}
    catch(error){message(error.message);}
  };
  function structural(action){
    if(action==='split')return applyLoop(50,true);
    if(action!=='extrude'||mode!=='face'||!selection)return;
    const before=snapshot();
    try{
      const source=before.model,faces=Symmetry.expand(wasm,source,before.selectedItems,symmetryPlane);
      const active=faces.findIndex(f=>key(f.ids)===key(selection.ids));
      const ordinary=Cage.checkpoint(source),layer=Cage.beginExtrusion(ordinary,faces,solveExtrusion);
      const origin=mean(selection.ids.map(id=>source.verts[id]));
      const cap=layer.caps[active];
      const directions=layer.frame.corners.filter(c=>cap.ids.includes(c.cap)).map(c=>c.dir);
      const dir=Cage.unit(mean(directions)),spans=source.verts.map(p=>dot(add(p,origin,-1),dir));
      const faceSize=Math.min(...faces.map(({ids})=>ids.reduce((sum,id,i)=>
        sum+Cage.length(add(source.verts[id],source.verts[ids[(i+1)%4]],-1))*.25,0)));
      const session={source,faces,active,primaryCount:before.selectedItems.length,symmetry:symmetryPlane,seam:symmetryPlane?Symmetry.seam(wasm,source,faces,layer,symmetryPlane):null,ordinary,layer,top:Cage.topology(ordinary),origin,dir,
        faceKey:key(selection.ids),faceSize,back:-Math.min(...spans),front:Math.max(...spans)};
      const result=extrusionAt(session,layer.initialDistance);
      const label=editLabel('Extrude');
      showExtrusion(session,result);push(before,label);sync();draw();
      message(result.kind==='free'?'Drag the arrow or enter a signed distance. Negative distances cut inward.':extrusionMessage());
    }catch(e){restore(before);message(topologyFailure(e));}
  }
  function reshape(ids,position){
    ids=movableIds(ids);
    if(!ids.length){message('Unpin a selected control to move it.');return false;}
    const candidate={...model,verts:model.verts.slice()};
    delete candidate.frozen;
    for(const id of ids)candidate.verts[id]=position(id);
    try{
      if(!dragLimits)candidate.freeform=true;
      else if(model.freeform&&!symmetryPlane)Cage.validateCells(candidate,candidate.cells.filter(c=>c.some(id=>ids.includes(id))));
      previewModel(symmetryPlane?mirroredPositions(model,ids,candidate.verts):candidate);return true;
    }
    catch(e){message(e.message);return false;}
  }
  let transform=null,lastPointer=null;
  const transformHud=$('#transform-hud'),transformField=$('#transform-amount'),anchorMark=$('#transform-anchor');
  const operatorNames={g:'Move',r:'Rotate',s:'Scale'};
  const toolShortcuts={w:'g',e:'s',r:'r'};
  function releasePointer(el,id){if(el.hasPointerCapture(id))el.releasePointerCapture(id);}
  function cancelOrbit(){
    if(!gesture?.orbit)return false;
    const g=gesture;gesture=null;delete view.dataset.dragging;releasePointer(view,g.id);
    camera.yaw=g.yaw;camera.pitch=g.pitch;camera.target=g.target;draw();return true;
  }
  function cancelLiveInteraction(keepTools=false){
    if(!keepTools&&grabActive)setGrab(false);
    const brushCanceled=keepTools?relaxTool?.cancelStroke():relaxTool?.close();
    if(junctionTool?.cancelDrag())return true;
    if(!keepTools)junctionTool?.close();
    if(strokeTool.cancel())return true;
    if(dragLimit)clearDragLimit();
    if(finishInsetGrip(false))return true;
    if(rangeEdit){finishRange(false);return true;}
    if(touchNav?.cancel())return true;
    if(bridge){cancelOrbit();return cancelBridge();}
    if(pickingPivot){cancelOrbit();cancelPivotPick();return true;}
    if(boxSelect.cancel()||loopCut.cancel())return true;
    if(loopDrag){endLoopDrag(false);return true;}
    if(transform){endTransform(false);return true;}
    if(gesture){
      if(!cancelOrbit()){
        const g=gesture;gesture=null;autoBridgePreview=null;delete view.dataset.dragging;releasePointer(view,g.id);
        // A second finger can turn a tentative selection into a pinch.
        restore(g.initial,!g.before);
      }
      if(grabLeave)endTemporaryGrab();
      message('Drag canceled.');return true;
    }
    if(arrowDrag || distanceGesture){
      const drag=arrowDrag,before=distanceGesture;arrowDrag=null;distanceGesture=null;
      clearContactPreview();
      if(drag)releasePointer(handle,drag.id);
      if(before)restore(before);message('Distance adjustment canceled.');return true;
    }
    return !!brushCanceled;
  }
  function componentIds(items=selectedItems.length?selectedItems:selection?[selection]:[]){
    return [...new Set(items.flatMap(item=>item.ids))];
  }
  function pairedPinIds(ids,base=model){
    if(!ids.length||!symmetryPlane)return ids;
    const {partners}=Symmetry.plan(wasm,base,symmetryPlane);
    return [...new Set(ids.concat(ids.map(id=>partners[id])))];
  }
  function movableIds(ids,base=model){
    if(!base.pins?.length)return ids;
    const locked=pairedPinIds(base.pins,base);
    return ids.filter(id=>!locked.includes(id));
  }
  function syncPins(){
    const ids=pairedPinIds(componentIds()),pins=model.pins||[],locked=!!transform||!!gesture?.before||!!bridge;
    $('#pin-count').textContent=pins.length?'Pins · '+pins.length:'Pins';
    $('#pin-selection').disabled=locked||!ids.some(id=>!pins.includes(id));
    $('#unpin-selection').disabled=locked||!ids.some(id=>pins.includes(id));
    $('#clear-pins').disabled=locked||!pins.length;
  }
  function changePins(action){
    if(transform||gesture||bridge)return;
    const previous=new Set(model.pins),next=new Set(previous);
    if(action==='clear')next.clear();
    else for(const id of pairedPinIds(componentIds()))action==='pin'?next.add(id):next.delete(id);
    if(previous.size===next.size)return;
    const before=snapshot();
    model={...model};
    if(next.size)model.pins=[...next].sort((a,b)=>a-b);else delete model.pins;
    falloffCache=null;bridgeSelectionCache=null;
    push(before,action==='pin'?'Pin selection':action==='clear'?'Unpin all':'Unpin selection');
    sync();paintCage();view.focus({preventScroll:true});
    const changed=Math.abs(previous.size-next.size);
    message(changed+' '+(changed===1?'control':'controls')+(action==='pin'?' pinned.':' unpinned.'));
  }
  $('#pin-selection').onclick=()=>changePins('pin');
  $('#unpin-selection').onclick=()=>changePins('unpin');
  $('#clear-pins').onclick=()=>{selectionMenu.open=false;changePins('clear');};
  function transformInfluence(plan,radius,base,ids,pair,kind){
    const result=Proportional.influence(plan,radius,wasm);
    if(result&&falloffMode==='surface'&&!pair&&(!kind||kind==='g'||kind==='select')){
      const weights=InsetSupport.weights(base,ids,pairedPinIds(base.pins||[],base),result.weights);
      if(weights){result.weights=weights;result.affected=weights.flatMap((w,i)=>w?[i]:[]);}
    }
    return result;
  }
  function selectionFalloff(ids,pair=null,base=model,kind=null){
    ids=movableIds(ids,base);
    if(!proportional||!ids.length)return null;
    const signature=ids.join('/'),pivot=kind==='r'&&falloffRadius===null?rotationPivot:null;
    if(falloffCache?.verts!==base.verts||falloffCache.cells!==base.cells||falloffCache.ids!==signature||falloffCache.mode!==falloffMode||falloffCache.pair!==pair||falloffCache.pivot!==pivot||falloffCache.pins!==base.pins||falloffCache.symmetry!==symmetryPlane){
      const plan=Proportional.measure(base,ids,wasm,falloffMode,pivot);
      if(!plan)return null;
      if(pair)for(const id of pair.targetIds)plan.distances[id]=Infinity;
      for(const id of pairedPinIds(base.pins||[],base))plan.distances[id]=Infinity;
      falloffCache={verts:base.verts,cells:base.cells,ids:signature,mode:falloffMode,pair,pivot,pins:base.pins,symmetry:symmetryPlane,plan,value:null};
    }
    const radius=falloffRadius??falloffCache.plan.suggested;
    if(falloffCache.value?.radius!==radius||falloffCache.kind!==kind){
      falloffCache.kind=kind;falloffCache.value=transformInfluence(falloffCache.plan,radius,base,ids,pair,kind);
    }
    return falloffCache.value;
  }
  function syncSymmetry(){
    $('#symmetry-axis').value=symmetryPlane?String(symmetryPlane.axis):'';
    $('#symmetry-position').hidden=!symmetryPlane;
    if(symmetryPlane)$('#symmetry-offset').value=['X','Y','Z'][symmetryPlane.axis]+' = '+Number(symmetryPlane.offset.toPrecision(6));
  }
  function chooseSymmetry(plane){
    if(transform||gesture){syncSymmetry();return;}
    cancelLiveInteraction();
    try{
      if(plane)Symmetry.plan(wasm,model,plane);
      symmetryPlane=plane;extrusion=null;insetEdit=null;loopEdit=null;
      sync();paintCage();checkpoint();
      message(plane?'Symmetry across '+['X','Y','Z'][plane.axis]+' = '+Number(plane.offset.toPrecision(6))+'. Select either side to edit the pair.':'Symmetry off.');
    }catch(error){syncSymmetry();message(error.message);}
    view.focus({preventScroll:true});
  }
  $('#symmetry-axis').onchange=e=>{
    const axis=Number(e.target.value);
    chooseSymmetry(e.target.value===''?null:{axis,offset:Symmetry.center(model,axis)});
  };
  function displayedFalloff(){
    if(grabActive)return gesture?.direct&&gesture.moved?gesture.falloff:null;
    if(!proportional||transform?.kind==='edgeSlide')return null;
    if(transform?.falloff||gesture?.falloff)return transform?.falloff||gesture.falloff;
    const pair=componentTool==='select'||componentTool==='g'?selectedBridgePatches():null;
    if(pair?.error)return null;
    return selectionFalloff(pair?.ids||componentIds(),pair,model,componentTool);
  }
  function lockTransformControls(){
    const locked=!!transform||!!gesture?.before;
    for(const selector of ['#symmetry-axis','#orientation','#proportional','#falloff-mode','#preserve-volume','#falloff-radius','#auto-bridge','#drag-limits']){
      $(selector).disabled=locked;
    }
    pickPivotButton.disabled=locked;clearPivotButton.disabled=locked;
    syncPins();
  }
  function syncFalloff(){
    const visible=grabActive||proportional;
    $('#proportional').checked=proportional;$('#falloff-line').hidden=!visible;
    $('#preserve-volume-line').hidden=!visible;$('#preserve-volume').checked=preserveVolume;
    lockTransformControls();
    const modes=$('#falloff-mode');
    modes.hidden=!visible;
    modes.querySelector('input[value="'+falloffMode+'"]').checked=true;
    const input=$('#falloff-radius');
    const radius=grabActive?grabRadius:falloffRadius;
    if(document.activeElement!==input)input.value=grabActive&&radius?Number(radius.toPrecision(5)):radius??'';
    if(grabActive)input.placeholder='Auto · '+Number(grabSize().toPrecision(3));
    else if(proportional){
      const implicit=displayedFalloff()?.plan.suggested;
      input.placeholder=implicit?'Auto · '+Number(implicit.toPrecision(3)):'Auto';
    }
  }
  function componentPivot(ids,items=selectedItems){
    const geometry=onSurface&&surfaceGeometry;
    if(geometry){
      if(items.length<=1){
        const chart=mode==='face'?geometry.faces.get(key(selection.ids)):mode==='edge'?geometry.edges.get(key(selection.ids)):null;
        const index=chart?chart[Math.floor(chart.length/2)]:geometry.vertices.get(ids[0]);
        if(geometry.points[index])return geometry.points[index];
      }
      const points=ids.map(id=>geometry.points[geometry.vertices.get(id)]).filter(Boolean);
      if(points.length)return mean(points);
    }
    return mean(ids.map(id=>model.verts[id]));
  }
  function transformPivot(kind,ids,items){
    return kind==='r'&&rotationPivot?rotationPivot:componentPivot(ids,items);
  }
  function syncPivot(){
    pickPivotButton.textContent=pickingPivot?'Cancel':rotationPivot?'Repick':'Pick on surface';
    pickPivotButton.setAttribute('aria-pressed',String(pickingPivot));
    clearPivotButton.hidden=!rotationPivot;
    view.toggleAttribute('data-picking-pivot',pickingPivot);
    paintPivotMark();
  }
  function paintPivotMark(){
    const point=pickingPivot?pivotHover:rotationPivot;
    pivotMark.hidden=!point||!camera||!!bridge||loopCut.active();
    if(pivotMark.hidden)return;
    const [x,y,z]=project(point),surface=surfacePoint(x,y);
    pivotMark.style.left=x+'px';pivotMark.style.top=y+'px';
    pivotMark.toggleAttribute('data-occluded',!!surface&&surface.z-z>camera.span*.015);
    pivotMark.toggleAttribute('data-preview',pickingPivot);
  }
  function cancelPivotPick(){
    pickingPivot=false;pivotHover=null;syncPivot();paintCage();
    message('Pivot pick canceled.');
  }
  function pickRotationPivot(hit){
    if(!hit){message('Click a visible point on the model to place the rotation pivot.');return;}
    rotationPivot=hit.point;pickingPivot=false;pivotHover=null;
    setComponentTool('r');syncPivot();paintCage();checkpoint();
    if(!selection)message('Rotation pivot set. Select a component to rotate.');
    else if(proportional)message('Rotation pivot set. Drag a ring to bend. Scroll up to spread the bend.');
    else message('Rotation pivot set. Drag a ring to rotate. Press O for a proportional bend.');
  }
  pickPivotButton.onclick=()=>{
    if(pickingPivot){cancelPivotPick();return;}
    cancelLiveInteraction();pickingPivot=true;pivotHover=null;hover=null;
    syncPivot();paintCage();revealViewport();view.focus({preventScroll:true});
    message('Click a point on the surface for the rotation pivot. Drag to orbit. Esc cancels.');
  };
  clearPivotButton.onclick=()=>{
    rotationPivot=null;pickingPivot=false;pivotHover=null;
    syncPivot();syncFalloff();paintCage();checkpoint();view.focus({preventScroll:true});
    message('Rotation pivot returned to the selection center.');
  };
  function gizmoOrigin(t){
    if(t.kind!=='g')return t.pivot;
    if(onSurface&&surfaceGeometry)return componentPivot(t.ids,t.bridgePair?.source);
    return t.shift?add(t.pivot,t.shift):t.pivot;
  }
  function componentAxes(items=selectedItems){
    if(orientation==='world'||!selection)return ComponentOrientation.world;
    const geometry=onSurface?surfaceGeometry:null;
    if(frameCache&&frameCache.geometry===geometry&&frameCache.items===items&&frameCache.active===selection)return frameCache.axes;
    const axes=ComponentOrientation.calculate(wasm,model,top,geometry,items,selection,mode);
    frameCache={geometry,items,active:selection,axes};
    return axes;
  }
  function paintComponentGizmo(){
    if(grabActive||bridge||pickingPivot||relaxTool?.active()||transform?.kind==='crease'||transform?.kind==='edgeSlide'){componentGizmo.paint(null);return;}
    const kind=transform?.kind||(componentTool==='select'?null:componentTool);
    const pair=kind==='g'?(transform?.bridgePair||selectedBridgePatches()):null;
    const ids=kind&&show&&selection?transform?.ids||movableIds(pair?.ids||componentIds()):[];
    if(!ids.length||(ids.length===1&&kind!=='g'&&!(kind==='r'&&rotationPivot)&&(displayedFalloff()?.affected.length??1)<=1)||(onSurface&&!surfaceGeometry&&!transform)){
      componentGizmo.paint(null);return;
    }
    const origin=project(transform?gizmoOrigin(transform):transformPivot(kind,ids,pair?.source));
    const projected=ComponentOrientation.viewBasis(basis(),transform?.axes||componentAxes(pair?.source));
    componentGizmo.paint(kind,projected,origin,transform);
    if(transform)placeAxisGuide(origin,projected);
  }
  function placeAxisGuide(origin,projected){
    const t=transform;
    anchorMark.hidden=!t?.axis||t.kind==='r'||!show;
    if(anchorMark.hidden)return;
    const index='XYZ'.indexOf(t.axis),axis=ComponentGizmo.axisTrack(index,projected);
    anchorMark.dataset.axis=t.axis;
    anchorMark.dataset.plane=String(!!t.plane);
    anchorMark.style.left=(origin[0]-(axis.depth&&!t.plane?25:0))+'px';anchorMark.style.top=origin[1]+'px';
    if(t.plane){
      const colors=['#ed9289','#a3db9d','#96bded'];
      [0,1,2].filter(i=>i!==index).forEach((i,j)=>{
        const length=Math.hypot(projected.r[i],projected.u[i]);
        anchorMark.style.setProperty(j?'--second-angle':'--angle',Math.atan2(-projected.u[i],projected.r[i])+'rad');
        anchorMark.style.setProperty(j?'--second-color':'--first-color',length>.04?colors[i]:'transparent');
      });
    }else anchorMark.style.setProperty('--angle',Math.atan2(axis.y,axis.x)+'rad');
  }
  function updateTransformHud(){
    // The preview keeps its starting orientation and falloff graph. A scroll
    // can resize that graph while the geometry remains in its captured frame.
    lockTransformControls();
    transformHud.hidden=!transform;
    transformHud.toggleAttribute('data-limited',!!transform?.limited);
    transformHud.toggleAttribute('data-remote-limit',!!transform?.pointerSample?.witness?.remote);
    if(!transform){anchorMark.hidden=true;return;}
    const t=transform;
    if(t.kind==='edgeSlide')$('#loop-options').hidden=true;
    paintComponentGizmo();
    const crease=t.kind==='crease',edgeSlide=t.kind==='edgeSlide';
    const constraint=$('#transform-constraint');
    constraint.hidden=crease||edgeSlide||t.kind==='r';constraint.value=t.plane?'plane':'axis';
    $('#transform-kind').textContent=edgeSlide?'Slide edges %':crease?'Edge crease':operatorNames[t.kind]+(t.kind==='r'?' °':'');
    transformHud.setAttribute('aria-label',edgeSlide?'Slide edges':crease?'Edge crease':'Precision transform');
    const planeMove=t.plane&&t.kind==='g';
    const planeAxes=planeMove?ComponentGizmo.planeNames['XYZ'.indexOf(t.axis)].split('').join(', '):'';
    transformField.inputMode=planeMove?'text':'decimal';
    transformField.setAttribute('aria-label',edgeSlide?'Edge slide percentage':crease?'Edge crease weight':planeMove?'Plane displacement ('+planeAxes+')':'Transform amount');
    transformField.title=planeMove?'Enter '+planeAxes+' offsets, for example 0.12, -0.04':'Enter a precise amount';
    transformHud.querySelectorAll('[data-axis]').forEach((b,i)=>{
      const label=t.plane?ComponentGizmo.planeNames[i]:b.dataset.axis;
      b.textContent=label;b.setAttribute('aria-label','Constrain '+label);b.hidden=crease||edgeSlide;b.setAttribute('aria-pressed',b.dataset.axis===t.axis);
    });
    const placeholder=planeMove?(t.amount&&t.shift?t.axes.filter((_,i)=>i!=='XYZ'.indexOf(t.axis)).map(a=>+dot(t.shift,a).toFixed(4)).join(', '):planeAxes):String(+t.amount.toFixed(4));
    transformField.value=t.text;transformField.placeholder=placeholder;
    transformField.setAttribute('aria-invalid',String(!t.valid));
    if(t.limited)transformField.setAttribute('aria-describedby','status');
    else transformField.removeAttribute('aria-describedby');
    $('#transform-apply').disabled=!t.valid;
  }
  // Keep the source controls and their weights together for the entire gesture.
  // Both a direct surface grab and a tool handle start each proposal from here.
  function captureTransform(base,ids,falloff,bridgePair=null,kind='g'){
    ids=movableIds(ids,base);
    const selected=new Set(ids),cellIndices=[];
    const support=kind==='g'&&!bridgePair&&!falloff?InsetSupport.weights(base,ids,pairedPinIds(base.pins||[],base)):null;
    const weights=falloff?.weights||support;
    // After enabling limits on a crossed cage, a distant, untouched fold
    // must not immobilize an unrelated proportional edit.
    const wholeFalloff=falloff&&!(base.freeform&&dragLimits);
    base.cells.forEach((cell,i)=>{if(wholeFalloff||cell.some(id=>weights?weights[id]>0:selected.has(id)))cellIndices.push(i);});
    const input=new Float64Array(base.verts.length*4+cellIndices.length*8);
    base.verts.forEach((p,i)=>{input.set(p,i*4);input[i*4+3]=weights?.[i]??Number(selected.has(i));});
    cellIndices.forEach((ci,i)=>input.set(base.cells[ci],4*base.verts.length+i*8));
    let toTarget;
    if(bridgePair){
      const origin=base.verts[ids[0]];
      const center=list=>mean(list.map(id=>add(base.verts[id],origin,-1)));
      toTarget=add(center(bridgePair.targetIds),center(ids),-1);
    }
    return {base,ids,input,cells:cellIndices.length,cellIndices,falloff,support,affected:falloff?.affected||(support?support.flatMap((v,i)=>v?[i]:[]):ids),preserveVolume:!!falloff&&preserveVolume,bridgePair,toTarget,allowCrossing:!dragLimits};
  }
  class TransformLimit extends Error {
    constructor(message,witness=null){super(message);this.witness=witness;}
  }
  function mirroredPositions(base,ids,positions){
    return Symmetry.pose(wasm,base,symmetryPlane,ids,null,positions,4,0,[0,0,0],[0,0,0],false,!dragLimits);
  }
  function transformedModel(t,op,amount,axis,pivot,probe=false){
    const mirror=(points,kind)=>{try{
      return Symmetry.pose(wasm,t.base,symmetryPlane,t.ids,t.falloff?.weights||t.support,points,kind,amount,axis,pivot,probe,t.allowCrossing);
    }catch(error){if(error.witness)throw new TransformLimit(error.message,error.witness);throw error;}};
    if(symmetryPlane&&(!t.preserveVolume||op===2&&axis.every(v=>v===0)))return mirror(null,op);
    const count=t.base.verts.length,ptr=wasm.transform_input(t.input.length);
    new Float64Array(wasm.memory.buffer,ptr,t.input.length).set(t.input);
    const uniformScale=op===2&&axis.every(v=>v===0);
    const apply=t.preserveVolume&&!uniformScale?wasm.transform_preserve_volume:wasm.transform_weighted;
    if(!apply(count,t.cells,op,amount,...axis,...pivot,Number(t.allowCrossing))){
      if(t.allowCrossing)throw Error('This transform is outside the supported coordinate range.');
      const code=wasm.transform_fault(),cell=t.cellIndices[(code>>>3)-1],face=(code&7)-1;
      const witness=cell===undefined?null:{cells:t.base.cells,cell,face,remote:!t.base.cells[cell].some(id=>t.ids.includes(id))};
      throw new TransformLimit(witness?'This transform would fold or flatten cell '+(cell+1)+'.':'This transform would fold or flatten a cage cell.',witness);
    }
    if(probe&&!symmetryPlane)return null;
    const result=new Float64Array(wasm.memory.buffer,ptr,count*4),verts=t.base.verts.slice();
    let changed=false;
    for(const id of t.affected){
      const i=4*id,point=verts[id];
      if(result[i]===point[0]&&result[i+1]===point[1]&&result[i+2]===point[2])continue;
      verts[id]=[result[i],result[i+1],result[i+2]];changed=true;
    }
    if(!changed)return t.base;
    let proposed=verts;
    if(t.preserveVolume&&op===1){
      const reference=new Float64Array(wasm.memory.buffer,wasm.rotation_reference_ptr(),3*count);
      const authored=t.base.verts.slice();
      for(const id of t.affected)authored[id]=[reference[3*id],reference[3*id+1],reference[3*id+2]];
      proposed=RotationSkin.refine(t.base,authored,verts,t.falloff.weights);
      proposed=BendSections.fit(wasm,t.base,proposed,t.falloff.weights,amount);
    }
    if(symmetryPlane)return mirror(proposed,4);
    const candidate={...t.base,verts:proposed};
    if(t.allowCrossing)candidate.freeform=true;
    delete candidate.frozen;
    return candidate;
  }
  function previewModel(candidate,prepared){
    if(model===candidate)return;
    // Component transforms change positions within the current topology.
    const packed=prepared||Cage.pack(candidate,top);
    model=candidate;upload(packed);draw(true);
  }
  // Raw travel stays anchored to the original grab. Discard only travel the
  // cage rejected, so one pixel back from a stop moves the control immediately.
  function slideAtLimit(state,sample,values,candidate,target,plane,witness){
    const remaining=add(target,values,-1),cell=state.base.cells[witness.cell];
    const mirrored=symmetryPlane?Symmetry.slideFrame(wasm,state,symmetryPlane,cell):null;
    const vector=v=>mirrored?.reflected?Symmetry.direction(v,symmetryPlane):v;
    const ptr=wasm.transform_slide_input(),data=new Float64Array(wasm.memory.buffer,ptr,32);
    cell.forEach((id,i)=>{data.set(candidate.verts[id],i*4);data[i*4+3]=mirrored?.weights[id]??state.input[id*4+3];});
    if(!wasm.transform_slide(...vector(remaining),...vector(plane)))return null;
    const tangent=vector(Array.from(new Float64Array(wasm.memory.buffer,ptr,3)));
    const length=Cage.length(tangent),end=add(values,tangent),pixel=camera.span/view.clientHeight;
    let blocker=witness;
    function allowed(at){
      try{sample(at,true);return true;}
      catch(error){if(!(error instanceof TransformLimit))throw error;blocker=error.witness||blocker;return false;}
    }
    if(allowed(end))return {values:end,witness};
    // A curved boundary may turn slightly into a straight tangent. Back off
    // its rejected normal component while retaining the requested lateral span.
    const back=Cage.unit(add(tangent,remaining,-1)),budget=length*.25;
    let low=0,high=budget*.06;
    while(high<budget&&!allowed(add(end,back,high))){low=high;high=Math.min(budget,high*3);}
    if(allowed(add(end,back,high))){
      for(let i=0;i<10&&high-low>pixel*.1;i++){
        const mid=(low+high)/2;
        if(allowed(add(end,back,mid)))high=mid;else low=mid;
      }
      return {values:add(end,back,high),witness:blocker};
    }
    // Another cell or the corner of two limits can also block the tangent.
    // Keep just the feasible portion and leave the next event free to reverse.
    low=0;high=1;
    for(let i=0;i<12&&(high-low)*length>pixel*.1;i++){
      const mid=(low+high)/2;
      if(allowed(add(values,tangent,mid)))low=mid;else high=mid;
    }
    return {values:low>0?add(values,tangent,low):values,witness:blocker};
  }
  // A permanent pointer offset makes a return to the grab point overshoot
  // the original shape. Keep full sensitivity at each end of the return
  // stroke and absorb excess travel only along the blocked direction.
  function limitTravel(state,wanted,values,identity,pixels){
    const offset=wanted.map((v,i)=>v-values[i]);
    const excess=offset.reduce((sum,v)=>sum+v*v,0);
    if(!excess)return null;
    const travelVector=wanted.map((v,i)=>v-identity[i]);
    const along=offset.reduce((sum,v,i)=>sum+v*travelVector[i],0);
    // A second obstruction can turn the rejected direction nearly tangent
    // to the original path. Use the path itself for a continuous return.
    const normal=along>excess?offset:travelVector;
    const span=normal.reduce((sum,v,i)=>sum+v*travelVector[i],0);
    if(!span)return null;
    const start=state.start||pixels,travel=Math.hypot(pixels[0]-start[0],pixels[1]-start[1]);
    const margin=Math.min(Math.max(0,1-excess/span)*.2,9/Math.max(1,travel));
    return {offset,normal,span,margin};
  }
  function dragTarget(stop,wanted,identity){
    if(!stop)return wanted;
    const {offset,normal,span,margin}=stop;
    const distance=normal.reduce((sum,v,i)=>sum+v*(wanted[i]-identity[i]),0);
    const t=Math.min(1,Math.max(0,(distance/span-margin)/(1-2*margin)));
    return t?wanted.map((v,i)=>v-t*offset[i]):wanted;
  }
  function samplePointerTransform(state,wanted,identity,pixels,sample,slidePlane){
    const prev=state.pointerSample;
    if(prev?.wanted&&wanted.every((v,i)=>v===prev.wanted[i]))return prev;
    // A free drag samples the requested pose once, even for a large rotation.
    // Auto Bridge can still propose a separate, explicitly enabled drop.
    if(state.allowCrossing){
      return state.pointerSample={wanted,values:wanted,candidate:sample(wanted),pixels,limited:false};
    }
    const target=dragTarget(prev?.stop,wanted,identity);
    if(prev?.limited&&wanted.length===1&&
       (wanted[0]-prev.wanted[0])*(prev.wanted[0]-prev.values[0])>0){
      // Already at this axis or ring stop. Continued pressure cannot advance
      // through the fold. Reuse the last safe pose without probing it again.
      const stop=limitTravel(state,wanted,prev.values,identity,pixels);
      return state.pointerSample={...prev,wanted,pixels,stop};
    }
    const from=prev?.values||identity;
    const at=f=>from.map((v,i)=>v+(target[i]-v)*f);
    // A fast ring drag can cross a fold and land at a second legal pose.
    // Off-center bends can have a narrow blocked arc between those poses.
    const arcStep=rotationPivot?3:15;
    const steps=state.kind==='r'?Math.max(1,Math.ceil(Math.abs(target[0]-from[0])/arcStep)):1;
    let values=from,candidate=prev?.candidate||state.base,limited=false,witness=null,low=0,high=1;
    try{
      for(let i=1;i<=steps;i++){
        high=i/steps;
        const trial=i===steps?target:at(high);
        candidate=sample(trial,i<steps);values=trial;low=high;
      }
    }
    catch(error){
      if(!(error instanceof TransformLimit))throw error;
      limited=true;witness=error.witness;
      const origin=prev?.pixels||state.start;
      // Resolve the boundary to a fraction of a screen pixel. Only the final
      // accepted candidate gets packed or uploaded to the renderer.
      const travel=origin?Math.hypot(pixels[0]-origin[0],pixels[1]-origin[1]):Infinity;
      for(let i=0;i<12&&(high-low)*travel>.12;i++){
        const fraction=(low+high)/2,trial=at(fraction);
        try{candidate=sample(trial,true);values=trial;low=fraction;}
        catch(error){if(!(error instanceof TransformLimit))throw error;high=fraction;witness=error.witness;}
      }
      if(!candidate)candidate=sample(values);
      if(slidePlane&&witness){
        const slid=slideAtLimit(state,sample,values,candidate,target,slidePlane,witness);
        if(slid){
          witness=slid.witness;
          if(slid.values!==values){values=slid.values;candidate=sample(values);}
        }
      }
    }
    const stop=limited?limitTravel(state,wanted,values,identity,pixels):target===wanted?null:prev.stop;
    state.pointerSample={wanted,values,candidate,stop,pixels,limited,witness};
    return state.pointerSample;
  }
  function sampleDrag(t,wanted,identity,pointer,sample,fraction,slidePlane){
    const adjusted=t.bridgeDrag?.adjusted;
    if(fraction<1||adjusted){
      // A smooth cap can lie inside its control face. As the cursor reaches
      // the other rim, show the legal pose crossed by the actual drag. Only
      // hold it if the exact topology and fitted surface can be joined.
      const previous=t.pointerSample;
      const contact=samplePointerTransform(t,(adjusted||wanted).map(v=>v*fraction),identity,pointer,sample);
      if(!adjusted||!contact.limited)updateAutoBridge(t,contact.candidate);
      else autoBridgePreview=null;
      if(autoBridgePreview)return contact;
      t.pointerSample=previous;
    }
    const result=samplePointerTransform(t,wanted,identity,pointer,sample,slidePlane);
    if(fraction===1&&!adjusted)updateAutoBridge(t,result.candidate);
    return result;
  }
  function beginTransform(kind,grip=null){
    if(!selection || gesture || arrowDrag || transform)return;
    const held=!!grip?.ctrlBridge;
    const paired=kind==='g'?selectedBridgePatches(!!grip||autoBridgeEnabled):null;
    const pair=held||autoBridgeEnabled?paired:null;
    if(pair?.error){message(pair.error);return;}
    const ids=movableIds(pair?.ids||componentIds());
    if(!ids.length){message('Unpin a selected control to transform it.');return;}
    if(onSurface&&!surfaceGeometry){
      prepareField();
      surfaceGeometry=buildSurfaceCage();
    }
    const falloff=selectionFalloff(ids,pair,model,kind),affected=falloff?.affected||ids;
    if(!affected.length || (kind!=='g'&&!(kind==='r'&&rotationPivot)&&affected.length===1)){
      message('Select multiple vertices, an edge, or a face for this transform.');return;
    }
    const start=grip?.start||lastPointer?.slice();
    transform={...captureTransform(model,ids,falloff,pair,kind),kind,before:snapshot(),pivot:transformPivot(kind,ids,pair?.source),axes:componentAxes(pair?.source),grip,
      start,pointer:start,axis:grip?.axis||null,plane:!!grip?.plane,text:'',amount:kind==='s'?1:0,valid:true,changed:false};
    if(grip&&kind==='g')beginBridgeDrag(transform,paired,held);
    hover=null;handle.hidden=true;updateTransformHud();paintCage();
    message(grip?'Drag to adjust. Release to apply, click for an exact value, or press Esc to cancel.':'Move the pointer or type an amount. X / Y / Z constrains the axis. Enter applies, Esc cancels.');
  }
  function beginEdgeSlide(keyboard){
    if(mode!=='edge'||!selection||gesture||arrowDrag||loopDrag)return;
    if(transform)endTransform(false);
    try{
      const pins=model.pins?.length?pairedPinIds(model.pins):undefined;
      const plan=EdgeSlideTool.plan(wasm,model,selectedItems,pins,!dragLimits);
      syncPickView();
      const start=keyboard&&view.matches(':hover')?lastPointer?.slice():null;
      transform={kind:'edgeSlide',base:model,before:snapshot(),plan,choices:[],track:null,start,text:'',amount:0,valid:true,changed:false,editingAmount:!keyboard};
      if(!keyboard)revealViewport();
      hover=null;view.focus({preventScroll:true});updateTransformHud();paintCage();
      message((keyboard?'Move the pointer':'Drag in the viewport')+(transform.track&&!transform.track.depth&&transform.track.seen?' along the gold rail':' up to increase the slide')+', or type a signed percentage. Enter applies, Esc cancels.');
    }catch(error){message(error.message);}
  }
  function evaluateEdgeSlide(t){
    try{
      const typed=t.text!=='';
      if(typed&&!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(t.text))throw Error(dragLimits?'Enter a signed percentage between −100 and +100.':'Enter a signed percentage.');
      const percent=typed?Number(t.text):t.start&&t.pointer?EdgeSlideTool.amount(t.track,t.start,t.pointer,t.amount,!dragLimits):0;
      if(percent!==t.amount){
        let next=t.plan.at(percent);
        if(symmetryPlane){
          const moved=t.base.verts.flatMap((p,i)=>p.some((v,k)=>v!==next.verts[i][k])?[i]:[]);
          next=mirroredPositions(t.base,moved,next.verts);
        }
        const packed=Cage.pack(next);
        model=next;upload(packed);draw(true);t.amount=percent;
      }
      t.valid=true;t.changed=percent!==0;message('Edge slide · '+(percent>0?'+':'')+percent+'%');
    }catch(error){t.valid=false;message(error.message);}
    updateTransformHud();
  }
  function beginCrease(precise){
    if(mode!=='edge'||!selection||gesture||transform||arrowDrag||loopDrag)return;
    const edges=Symmetry.expand(wasm,model,selectedItems,symmetryPlane,top).map(e=>key(e.ids)),base=model;
    transform={kind:'crease',edges,base,before:snapshot(),weights:edges.map(k=>base.creases[k]||0),
      amount:base.creases[key(selection.ids)]||0,start:view.matches(':hover')?lastPointer?.slice():null,text:'',valid:true,changed:false,editingAmount:precise};
    hover=null;updateTransformHud();paintCage();
    if(precise)transformField.focus();
    message('Move left or right to adjust weights together, or enter a weight from 0 to 1. Enter applies, Esc cancels.');
  }
  function evaluateCrease(t){
    const typed=t.text!=='',value=Number(t.text);
    if(typed&&(!/^(?:\d+\.?\d*|\.\d+)$/.test(t.text)||value<0||value>1)){
      t.valid=false;updateTransformHud();message('Enter an edge crease weight from 0 to 1.');return;
    }
    const dx=t.pointer&&t.start?t.pointer[0]-t.start[0]:0;
    const delta=Math.round(dx*100/180)/100;
    const next=t.weights.map(w=>typed?value:Math.max(0,Math.min(1,w+delta)));
    const changed=next.some((w,i)=>w!==t.weights[i]);
    const previous=t.previous||t.weights;
    if(next.some((w,i)=>w!==previous[i])){
      const candidate=changed?{...t.base,creases:{...t.base.creases}}:t.base;
      if(changed){
        delete candidate.frozen;
        t.edges.forEach((k,i)=>{if(next[i])candidate.creases[k]=next[i];else delete candidate.creases[k];});
      }
      try{
        const proposal=Cage.pack(candidate);
        model=candidate;upload(proposal);draw(true);
      }catch(error){t.valid=false;updateTransformHud();message(error.message);return;}
    }
    t.previous=next;t.changed=changed;t.valid=true;t.amount=model.creases[key(selection.ids)]||0;
    const mixed=next.some(w=>Math.abs(w-t.amount)>1e-10);
    $('#crease').value=t.amount;$('#cw').textContent=mixed?'Mixed':t.amount.toFixed(2);
    updateTransformHud();
    message(mixed?'Edge creases · '+Math.min(...next).toFixed(2)+' – '+Math.max(...next).toFixed(2):'Edge crease · '+t.amount.toFixed(2));
  }
  function evaluateTransform(){
    const t=transform;if(!t)return;
    if(t.kind==='crease'){evaluateCrease(t);return;}
    if(t.kind==='edgeSlide'){evaluateEdgeSlide(t);return;}
    const fail=msg=>{
      t.valid=false;t.limited=false;t.bridgePose=null;
      if(autoBridgePreview){autoBridgePreview=null;paintCage();}
      updateTransformHud();message(msg);
    };
    const typed=t.text!=='';
    if(typed)t.pointerSample=null;
    const pair=t.plane&&t.kind==='g'&&t.text.includes(',')?t.text.split(',').map(v=>v.trim()):null;
    const number=/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
    if(typed&&(pair?pair.length!==2||pair.some(v=>!number.test(v)||!Number.isFinite(Number(v))):!number.test(t.text))){
      fail(pair?'Enter both plane offsets, separated by a comma.':'Enter a finite number.');return;
    }
    const b=basis(),screen=project(t.pivot),start=t.start||screen,p=t.pointer||start;
    const dx=p[0]-start[0],dy=p[1]-start[1],pixel=camera.span/view.clientHeight;
    const projected=ComponentOrientation.viewBasis(b,t.axes),index='XYZ'.indexOf(t.axis);
    let dir=t.axis?t.axes[index]:t.kind==='r'?b.f:[0,0,0],amount;
    let displacement;
    if(t.kind==='g'){
      if(t.plane){
        const [u,v]=t.axes.filter((_,i)=>i!==index);
        const dragged=ComponentGizmo.planeDrag(b,dir,dx*pixel,dy*pixel);
        const length=Cage.length(dragged);
        dir=length>1e-12?dragged.map(x=>x/length):u;
        amount=length;
        if(pair){displacement=add(u.map(x=>x*Number(pair[0])),v,Number(pair[1]));amount=Cage.length(displacement);}
      }else if(t.axis){
        const axis=ComponentGizmo.axisTrack(index,projected);
        amount=(dx*axis.x+dy*axis.y)*axis.gain*pixel;
      }else{
        const drag=add(b.r.map(v=>v*dx),b.u,-dy);
        amount=Math.hypot(dx,dy)*pixel;dir=amount?Cage.unit(drag):b.r;
      }
    }else if(t.kind==='r'){
      amount=ComponentGizmo.rotationDrag(t,projected,screen,start,p);
    }else if(t.grip){
      const axis=t.axis&&!t.plane&&ComponentGizmo.axisTrack(index,projected);
      const px=start[0]-screen[0],py=start[1]-screen[1],length=t.plane?Math.hypot(px,py):0;
      const travel=axis?dx*axis.x+dy*axis.y:length>.15?(dx*px+dy*py)/length:dx;
      amount=1+travel/64;
    }else{
      const ux=start[0]-screen[0],uy=start[1]-screen[1],vx=p[0]-screen[0],vy=p[1]-screen[1];
      const radius=Math.hypot(ux,uy);
      amount=radius>12?(ux*vx+uy*vy)/(radius*radius):1+dx/100;
    }
    if(typed&&!pair)amount=Number(t.text);
    if(!Number.isFinite(amount)){fail('Enter a finite number.');return;}
    if(!t.allowCrossing&&typed&&t.kind==='s'&&amount===0){fail('Scale must preserve cell volume.');return;}
    try{
      const freeMove=t.kind==='g'&&(t.plane||!t.axis);
      const wanted=freeMove?(displacement||dir.map(v=>v*amount)):[amount];
      const identity=freeMove?[0,0,0]:[t.kind==='s'?1:0];
      const op=t.kind==='s'&&t.plane?3:{g:0,r:1,s:2}[t.kind];
      const fraction=t.bridgeDrag&&!typed?hoverBridgeTarget(t,freeMove?wanted:dir.map(v=>v*amount),p):1;
      const sample=(values,probe=false)=>{
        if(values.every((v,i)=>v===identity[i]))return t.base;
        if(!t.allowCrossing&&!typed&&t.kind==='s'&&values[0]<=0)throw new TransformLimit('Scale must preserve cell volume.');
        return transformedModel(t,op,freeMove?1:values[0],freeMove?values:dir,t.pivot,probe);
      };
      const {candidate,values,limited,witness}=typed?{candidate:sample(wanted),values:wanted,limited:false}:
        sampleDrag(t,wanted,identity,p,sample,fraction,freeMove?(t.plane?t.axes[index]:b.f):null);
      previewModel(candidate);
      if(witness)showDragLimit(witness);
      else if(dragLimit)clearDragLimit();
      if(typed)updateAutoBridge(t,candidate);
      if(!typed)amount=freeMove?Cage.length(values):values[0];
      t.limited=limited;
      t.changed=model!==t.base;t.valid=true;t.amount=amount;
      if(t.kind==='g')t.shift=freeMove?values:dir.map(v=>v*amount);
      updateTransformHud();
      const direction=t.axis?(orientation==='normal'?'Normal ':'')+(t.plane?ComponentGizmo.planeNames[index]:t.axis):(t.kind==='s'?'Uniform':'View');
      const readout=operatorNames[t.kind]+' · '+direction+' · '+(pair?pair.map(Number).join(', '):Number(amount.toFixed(4)))+(t.kind==='r'?'°':'');
      const hint=bridgeMoveHint(t,t.grip?'Release':'Press Enter');
      message(limited&&witness&&!autoBridgePreview?readout+' · '+(t.kind==='g'?limitHint(witness,freeMove):'Fold limit reached on cell '+(witness.cell+1)+'.'+bendLimitHint(t)):
        hint?readout+' · '+hint:limited?readout+' · Limit reached. '+(t.grip?'Release':'Click')+' to keep this shape.':readout);
    }catch(error){
      if(error.witness)showDragLimit(error.witness);
      fail(error.message+(error.witness?bendLimitHint(t):''));
    }
  }
  function endTransform(commit){
    const t=transform;if(!t || (commit&&!t.valid))return;
    if(!commit&&dragLimit)clearDragLimit();
    const proposal=commit&&t.changed&&t.bridgePose===model&&autoBridgePreview?.proposal;
    autoBridgePreview=null;
    transform=null;updateTransformHud();
    if(t.grip){releasePointer(view,t.grip.id);delete view.dataset.dragging;}
    if(transformHud.contains(document.activeElement))document.activeElement.blur();
    if(proposal){applyBridgeProposal(proposal,t.before,true);return;}
    if(!commit && model!==t.base)restore(t.before);
    else{
      if(commit && t.changed)push(t.before,editLabel(t.kind==='edgeSlide'?'Slide':t.kind==='crease'?'Crease':operatorNames[t.kind]));
      sync();finishInteraction();
    }
    paintComponentGizmo();
    const label=t.kind==='edgeSlide'?'Edge slide':t.kind==='crease'?'Edge crease':operatorNames[t.kind];
    const applied=t.kind==='g'?moveApplied(t.bridgeDrag):label+' applied.';
    message(commit?(t.changed?applied:'Selection unchanged.'):label+' canceled.');
  }
  function constrain(axis,plane=false){
    const t=transform;
    if(t.axis===axis&&t.plane===plane){t.axis=null;t.plane=false;}
    else {t.axis=axis;t.plane=plane;}
    t.rotation=null;t.pointerSample=null;evaluateTransform();
  }
  transformHud.addEventListener('pointerdown',e=>e.stopPropagation());
  transformHud.addEventListener('pointermove',e=>e.stopPropagation());
  transformField.oninput=()=>{transform.text=transformField.value;evaluateTransform();};
  transformHud.querySelectorAll('[data-axis]').forEach(b=>b.onclick=e=>constrain(b.dataset.axis,transform.kind!=='r'&&(transform.plane||e.shiftKey)));
  $('#transform-constraint').onchange=e=>{constrain(transform.axis||'Z',e.target.value==='plane');view.focus({preventScroll:true});};
  $('#transform-apply').onclick=()=>endTransform(true);$('#transform-cancel').onclick=()=>endTransform(false);
  function transformKey(e){
    if(e.defaultPrevented)return;
    const k=e.key.toLowerCase();
    if(k==='enter'&&transform.grip?.moved&&transform.bridgeDrag?.used){e.preventDefault();return;}
    if(k==='tab'){
      const controls=[...transformHud.querySelectorAll('button,select,input')].filter(el=>!el.hidden&&!el.disabled);
      const i=controls.indexOf(e.target);
      if(i===-1||e.shiftKey&&i===0||!e.shiftKey&&i===controls.length-1){
        e.preventDefault();(e.shiftKey?controls.at(-1):controls[0]).focus();
      }
      return;
    }
    if(e.target.id==='transform-constraint'&&k!=='escape'||k==='enter'&&e.target.closest?.('#transform-hud button'))return;
    if(k==='escape')endTransform(false);
    else if(k==='enter')endTransform(true);
    else if(k==='g'&&transform.kind==='g'&&mode==='edge'&&!transform.grip&&!transform.axis&&!transform.text&&!e.repeat&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&e.target!==transformField)beginEdgeSlide(true);
    else if(operatorNames[transform.kind] && ['x','y','z'].includes(k) && !e.ctrlKey && !e.metaKey)constrain(k.toUpperCase(),e.shiftKey&&transform.kind!=='r');
    else if(e.target===transformField)return;
    else if(k==='backspace'){transform.text=transform.text.slice(0,-1);evaluateTransform();}
    else if(/^[0-9.e+-]$/.test(k)||(k===','&&transform.plane&&transform.kind==='g')){transform.text+=k;evaluateTransform();}
    else return;
    e.preventDefault();
  }
  // Clicking another tool or loading a project abandons the preview before
  // the new control reads the current model.
  document.addEventListener('pointerdown',e=>{if(rangeEdit&&e.target!==rangeEdit.input&&!e.target.closest('#undo,#redo'))finishRange(false);if((transform||loopDrag)&&!view.contains(e.target)&&!e.target.closest('#undo,#redo,.orientation-line,.proportional-line,#falloff-line,#falloff-mode'))cancelLiveInteraction();},true);
  window.addEventListener('blur',()=>{
    if(grabHold)endTemporaryGrab();
    if(relaxTool?.previewing()){cancelOrbit();return;}
    cancelLiveInteraction(true);
  });
  document.addEventListener('pointerdown',e=>{
    shortcutEntry=null;
    if(pickingPivot&&!view.contains(e.target)&&!e.target.closest('#rotation-pivot-tools'))cancelPivotPick();
  },true);
  function leaveBridge(e){
    if(bridge&&!view.contains(e.target)&&!e.target.closest('#bridge,#bridge-options,label[for="auto-bridge"],#undo,#redo,#fit,#frame-selection,#on-surface,#grid,#cage'))
      cancelBridge();
  }
  function onControlUse(handler,options){
    // A touch can start scrolling on a button or a select. Only a tap or a
    // value change commits to leaving the current tool in that case.
    const use=e=>{if(!e.target.closest('#mesh-preview')&&e.target.closest('button,select,input,summary,label[for],label:has(input)'))handler(e);};
    document.addEventListener('pointerdown',e=>{if(e.pointerType==='mouse')use(e);},options);
    for(const type of ['click','input','change'])document.addEventListener(type,use,options);
  }
  onControlUse(leaveBridge,true);
  function local(e,r=view.getBoundingClientRect()){return [e.clientX-r.left,e.clientY-r.top];}
  function cancelShiftedDrag(rect){
    const frame=transform?.grip?.viewport||gesture?.viewport||loopDrag?.viewport;
    if(!frame||!shiftedViewport(frame,rect||view.getBoundingClientRect()))return false;
    cancelLiveInteraction(true);
    message('Drag canceled because the viewport changed.');
    return true;
  }
  document.addEventListener('scroll',()=>cancelShiftedDrag(),{capture:true,passive:true});
  function revealViewport(){
    if(view.getBoundingClientRect().top<0)view.scrollIntoView({block:'nearest',behavior:'instant'});
  }
  // The canvas handles drags and pinch itself. Stop the browser treating
  // a quick drag as a fling and consuming the next tap on an inspector control.
  view.addEventListener('touchmove',e=>{if(e.cancelable)e.preventDefault();},{passive:false});
  touchNav=ViewNavigation.touch(view,{
    begin(){
      // Keep the current orientation when docking a second finger during
      // an orbit. Discard tentative single-finger selections and edits.
      if(gesture?.orbit){const id=gesture.id;gesture=null;releasePointer(view,id);}
      else if(relaxTool?.active()){if(relaxTool.strokeFrame())relaxTool.cancelStroke();}
      else if(!bridge)cancelLiveInteraction(grabActive);
      const read=()=>({target:camera.target.slice(),span:camera.span});
      const start=read();view.dataset.dragging='true';
      return {start,current:start,read};
    },
    update(session,first,now){
      const {r,u}=basis(),w=view.clientWidth,h=view.clientHeight,{span,target}=session.current;
      camera.span=ViewNavigation.zoomSpan(span*first.distance/now.distance,model.verts);
      const dx=((first.center[0]-w/2)*span-(now.center[0]-w/2)*camera.span)/h;
      const dy=((h/2-first.center[1])*span-(h/2-now.center[1])*camera.span)/h;
      camera.target=add(add(target,r,dx),u,dy);draw(true);
    },
    finish(session,keep){
      if(!keep)Object.assign(camera,session.start);
      delete view.dataset.dragging;finishInteraction();checkpoint();
    }
  });
  const componentTools=$('#component-tools'),cutButton=$('#loop-cut-tool');
  // Grab temporarily replaces the viewport handles. The component selection,
  // transform tool and cage visibility belong to the artist and stay intact.
  const skin=SurfaceGrab.create(wasm),grabButton=$('#surface-grab'),grabHint=$('#grab-hint');
  let grabActive=false,grabHold=false,grabLeave=false,grabHit=null,grabRadius=null,grabPosition=null,resumeBrush=false;
  const grabUnits=()=>camera.span/view.clientHeight;
  const grabSize=()=>grabRadius??Math.min(96,view.clientHeight*.19)*grabUnits();
  let grabHoverFrame=0;
  function cancelGrabHover(){
    if(grabHoverFrame)cancelAnimationFrame(grabHoverFrame);
    grabHoverFrame=0;
  }
  // A stylus can deliver many hover events before the monitor refreshes.
  // Resolve the latest one. Presses still trace their own exact ray.
  function flushGrabHover(){
    cancelGrabHover();
    if(grabActive&&!gesture&&!touchNav.active())paintCage();
  }
  function setGrab(active,temporary=false){
    if(active===grabActive)return;
    cancelGrabHover();
    // The single numeric field has two owners. Commit to the old one before
    // updating the mode, even if a button press or D release ended the edit.
    if(document.activeElement===$('#falloff-radius'))document.activeElement.blur();
    resumeBrush=active&&temporary&&relaxTool?.active();
    if(active){
      cancelLiveInteraction();view.focus({preventScroll:true});
      selectionMenu.open=false;fileMenu.open=false;$('#view-menu').open=false;
    }
    const retainMessage=grabHold&&grabRejected;
    grabActive=active;grabHold=active&&temporary;grabLeave=false;grabRejected=false;
    shortcutEntry=null;hover=null;delete view.dataset.handle;grabHit=null;
    grabPosition=active&&view.matches(':hover')?lastPointer:null;
    if(!active)skin.clear();
    grabButton.setAttribute('aria-pressed',active);
    grabHint.hidden=!active;view.toggleAttribute('data-grab',active);
    for(const button of componentTools.querySelectorAll('[data-tool]'))
      button.setAttribute('aria-pressed',!active&&button.dataset.tool===componentTool);
    syncFalloff();paintComponentGizmo();paintCage();
    if(active)message('Drag the surface · Wheel changes radius · Alt + drag orbits · Esc exits');
    else if(!retainMessage)selectionStatus();
  }
  function endTemporaryGrab(){
    const brush=resumeBrush;
    setGrab(false);
    if(brush)relaxTool.resume(view.matches(':hover')?lastPointer:null);
  }
  function findGrab(pos,exact=false){
    if(!pos||!depthFrame||!sampled||preparedPack!==packed)return null;
    const ray=surfacePoint(...pos,exact);
    if(!ray)return null;
    return skin.pick(model,top,sampled,packed,ray.point,grabUnits(),grabHit);
  }
  function paintGrab(){
    cancelGrabHover();
    const direct=gesture?.direct;
    if(!direct){
      try{grabHit=gesture||touchNav.active()?null:findGrab(grabPosition,true);}
      catch(error){grabHit=null;message(error.message);}
    }
    const point=direct?gesture.pointer||[gesture.x,gesture.y]:grabPosition;
    if(grabHit&&point)SurfaceGrab.paint(ink,grabHit,point,Math.min(8000,grabSize()/grabUnits()),project,top,!!direct);
    const multi=grabHit?.choices.length>1;
    const text=(falloffMode==='surface'?'Surface':'Volume')+'  ·  '+Number(grabSize().toPrecision(3))+
      (multi?'  ·  Branch '+(grabHit.branch+1)+' / '+grabHit.choices.length+(direct?'':'  ·  Tap or Tab to switch'):'  ·  Wheel adjusts radius');
    if(grabHint.textContent!==text)grabHint.textContent=text;
  }
  function cycleGrab(step){
    if(!grabHit||grabHit.choices.length<2)return false;
    const n=grabHit.choices.length;
    grabHit.branch=(grabHit.branch+step+n)%n;
    grabHit.selected=grabHit.choices[grabHit.branch].owner;
    paintCage();return true;
  }
  function configureGrab(g){
    const base=g.deformation?.base||model,plan=g.direct;
    const falloff=SurfaceGrab.influence(plan,grabSize());
    const t=captureTransform(base,plan.movable,falloff);
    t.start=[g.x,g.y];
    g.influence=Math.max(falloff.minGain,SurfaceCage.influence(base,top,t.ids,plan.anchor,falloff.weights));
    g.falloff=falloff;g.deformation=t;g.ids=t.ids;
  }
  function adjustGrabRadius(factor){
    const units=grabUnits(),previous=grabRadius;
    grabRadius=Math.min(Math.max(view.clientHeight,view.clientWidth)*3*units,Math.max(6*units,grabSize()*factor));
    try{
      if(gesture?.direct){
        configureGrab(gesture);
        if(gesture.moved)moveGrab(gesture.pointer,false);
      }
      syncFalloff();paintCage();
    }catch(error){grabRadius=previous;syncFalloff();message(error.message);}
  }
  let grabRejected=false;
  function beginGrab(e,x,y,viewport){
    cancelGrabHover();
    grabRejected=false;
    lastPointer=grabPosition=[x,y];
    try{
      grabHit=findGrab(grabPosition,true);
      if(!grabHit)return false;
      if(e.shiftKey&&cycleGrab(1))return true;
      const direct=skin.measure(model,top,grabHit,falloffMode,pairedPinIds(model.pins||[]),grabSize());
      const g={id:e.pointerId,button:e.button,x,y,direct,initial:snapshot(false,true),threshold:e.pointerType==='touch'?6:2,
        moved:false,orbit:false,viewport:dragViewport(viewport)};
      configureGrab(g);
      gesture=g;view.setPointerCapture(e.pointerId);paintCage();
    }catch(error){grabRejected=true;message(error.message);}
    return true;
  }
  grabButton.onclick=()=>setGrab(!grabActive);
  window.addEventListener('keyup',e=>{
    if(!grabHold||e.key.toLowerCase()!=='d')return;
    if(gesture?.direct){grabLeave=true;return;}
    endTemporaryGrab();
  });
  onControlUse(e=>{
    if(!grabActive||view.contains(e.target)||e.target.closest('#surface-grab,#undo,#redo,#history-menu-button,#history-menu,#file-menu,#fit,#frame-selection,#grid,#cage,#on-surface,#falloff-mode,#falloff-line,.proportional-line,#preserve-volume-line,#drag-limits,#material,#lighting-options,.viewport-help'))return;
    if(!gesture)setGrab(false);
  },true);
  function setComponentTool(tool){
    componentTool=tool;
    componentTools.querySelectorAll('[data-tool]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.tool===tool));
    if(proportional&&rotationPivot&&falloffRadius===null)syncFalloff();
  }
  function activateTool(tool){
    cancelLiveInteraction();setComponentTool(tool);
    hover=null;delete view.dataset.handle;paintCage();
    if(tool==='select'){message('Select a cage component.');return;}
    if(!selection){message('Select a cage component to '+operatorNames[tool].toLowerCase()+'.');return;}
    if(model.pins?.length&&!movableIds(componentIds()).length){message('Selection pinned. Choose Unpin to '+operatorNames[tool].toLowerCase()+' it.');return;}
    message(tool==='r'?'Drag a ring to rotate, or type an axis and angle.':
      tool==='s'?'Drag a box to scale. Drag the center to scale uniformly.':'Drag an arrow to move along an axis, or drag the center in the view plane.');
  }
  const loopCut=LoopCutTool.create(view,cutButton,{
    plan:(original,edge)=>Symmetry.loopPreview(wasm,original,edge,symmetryPlane),
    read(){
      const surface=currentSurfaceView();
      return surface?{surface,geometry:surfaceGeometry}:null;
    },
    projectDepth:(x,y)=>surfacePoint(x,y,true)?.z??-Infinity,
    local,trackPointer:point=>{lastPointer=point;},cancelOrbit,navigating:()=>gesture?.orbit||touchNav.active(),
    repaint:paintCage,message,commit:proposal=>applyLoop(50,true,proposal),
  });
  function armLoopCut(event){
    if(loopCut.cancel())return;
    cancelLiveInteraction();
    view.focus({preventScroll:true});
    syncPickView();
    selectionMenu.open=false;fileMenu.open=false;$('#view-menu').open=false;
    hover=null;delete view.dataset.handle;
    const point=!event&&view.matches(':hover')&&!viewportTools.some(el=>el.matches(':hover'))?lastPointer:null;
    loopCut.arm(snapshot(),top.surface,wasm,point,event?.pointerType==='touch');
  }
  cutButton.onclick=armLoopCut;
  for(const type of ['pointerdown','pointermove','pointerup','dblclick'])componentTools.addEventListener(type,e=>e.stopPropagation());
  componentTools.addEventListener('click',e=>{
    const button=e.target.closest('[data-tool]');if(!button)return;
    activateTool(button.dataset.tool);
  });
  view.addEventListener('contextmenu',e=>e.preventDefault());
  view.addEventListener('pointerdown',e=>{
    if(touchNav.active())return;
    if(transform?.kind==='edgeSlide'&&e.button===0&&!transform.grip&&(transform.editingAmount||e.pointerType==='touch')){
      e.preventDefault();view.focus({preventScroll:true});const t=transform;
      t.start=local(e);t.pointer=t.start;t.text='';t.editingAmount=false;
      t.track=EdgeSlideTool.choose(t.choices,t.start,selection.ids);
      t.grip={id:e.pointerId,moved:false,viewport:dragViewport(view.getBoundingClientRect())};
      view.setPointerCapture(e.pointerId);view.dataset.dragging='true';evaluateEdgeSlide(t);paintCage();return;
    }
    if(transform){e.preventDefault();if(e.button===2)endTransform(false);else if(e.button===0&&!transform.grip)endTransform(true);return;}
    if(gesture||arrowDrag||loopDrag)return;
    view.focus({preventScroll:true});
    syncPickView();
    const viewportRect=view.getBoundingClientRect(),[x,y]=local(e,viewportRect),orbit=e.button!==0||e.altKey||grabActive||!show||relaxTool?.active();
    if(grabActive&&!e.altKey&&e.button===0&&beginGrab(e,x,y,viewportRect))return;
    if(bridge||pickingPivot){
      if(e.button===2){cancelLiveInteraction();return;}
      const anchor=surfacePoint(x,y,true);
      if(pickingPivot)pivotHover=null;
      let onClick=null;
      if(e.button===0&&!e.altKey){
        if(pickingPivot)onClick=()=>pickRotationPivot(anchor);
        else if(!solidBridgePreview()){
          const face=hitTest(x,y,anchor?.z??-Infinity)?.item;
          if(face)onClick=()=>pickBridgeFace(face);
        }
      }
      // A drag rotates the view even when it begins over a possible end.
      // A tap only picks after release, so a second finger can begin a pinch.
      gesture={id:e.pointerId,button:e.button,x,y,orbit:true,yaw:camera.yaw,pitch:camera.pitch,target:camera.target.slice(),
        anchor,pan:e.shiftKey,threshold:e.pointerType==='touch'?7:3,moved:false,onClick};
      view.setPointerCapture(e.pointerId);return;
    }
    const axis=e.target.closest('[data-gizmo-handle]')?.dataset.gizmoHandle;
    const operation=pickOperation(e,'toggle'),subtract=operation==='subtract';
    const faceDrop=(autoBridgeEnabled||e.ctrlKey)&&!e.metaKey&&!e.shiftKey&&!orbit&&mode==='face';
    if(!orbit&&!e.shiftKey&&(!subtract||faceDrop&&componentTool==='g')&&axis&&componentTool!=='select'){
      e.preventDefault();
      const plane=ComponentGizmo.planeNames.indexOf(axis);
      beginTransform(componentTool,{axis:plane>=0?'XYZ'[plane]:axis==='free'?null:axis,plane:plane>=0,id:e.pointerId,start:[x,y],viewport:dragViewport(viewportRect),moved:false,ctrlBridge:e.ctrlKey&&faceDrop});
      if(transform){view.setPointerCapture(e.pointerId);view.dataset.dragging='true';}
      return;
    }
    const anchor=surfacePoint(x,y,true),hit=orbit?null:hitTest(x,y,anchor?.z??-Infinity),initial=hit?snapshot(false,true):null;hover=null;
    let onClick=null,ids=[],pair=null,dragPick=null;
    if(hit){
      const item=hit.item,itemKey=key(item.ids),already=selectedItems.some(s=>key(s.ids)===itemKey);
      const previous=selection;
      if(subtract||already&&operation==='toggle'){
        onClick=()=>{
          const next=combineSelection([item],'subtract');
          setGroup([...next.values()],previous&&next.get(key(previous.ids)));
        };
      }else if(already&&operation==='replace')onClick=()=>setGroup([item],item);
      // Retain the group for a direct drag. Subtraction takes effect on release.
      if(!subtract)setGroup(already?selectedItems:operation==='replace'?[item]:[...selectedItems,item],item);
      else if(faceDrop)dragPick={items:already?selectedItems:[item],item};
      pair=subtract?null:selectedBridgePatches();
      if(pair?.source&&already&&operation==='replace')onClick=null;
      ids=pair?.ids||componentIds();
      sync();paintCage();
      message(dragPick?'Drag onto a facing patch to bridge, or click to subtract.':subtract?'Release to subtract this '+mode+'.':pair?.error||(pair?'Auto Bridge · Drag this patch toward the other selection.':autoBridgeEnabled&&mode==='face'?'Auto Bridge · Drag onto a facing surface.':'Drag to move the selection.'));
    }else if(!orbit&&!anchor&&operation==='replace'&&selectedItems.length){
      // Wait for release so an orbit beginning in empty space keeps its selection.
      onClick=()=>{setGroup([]);selectionStatus();};
    }
    gesture={id:e.pointerId,button:e.button,x,y,initial,orbit:orbit||!hit,yaw:camera.yaw,pitch:camera.pitch,before:null,moved:false,pan:e.shiftKey,target:camera.target.slice(),anchor,ids,onClick,bridgePair:pair};
    if(!gesture.orbit)gesture.viewport=dragViewport(viewportRect);
    gesture.dragPick=dragPick;
    gesture.subtract=!!hit&&subtract&&!dragPick;
    gesture.threshold=e.pointerType==='touch'?7:e.pointerType==='pen'?4:2;
    gesture.hitAnchor=hit?.anchor;
    gesture.influence=1;
    view.setPointerCapture(e.pointerId);
  });
  function movePointer(e,point){
    const [x,y]=point;lastPointer=point;
    if(transform){
      if(transform.editingAmount||transform.grip&&transform.grip.id!==e.pointerId)return;
      if(transform.grip&&!transform.grip.moved){
        if(Math.hypot(x-transform.start[0],y-transform.start[1])<2)return;
        transform.grip.moved=true;
      }
      if(!transform.start)transform.start=[x,y];
      setBridgeModifier(transform,e.ctrlKey);
      transform.pointer=[x,y];if(!transform.text)evaluateTransform();return;
    }
    if(!gesture){
      if(grabActive){
        grabPosition=point;
        if(!grabHoverFrame)grabHoverFrame=requestAnimationFrame(flushGrabHover);
        return;
      }
      if(pickingPivot){pivotHover=surfacePoint(x,y)?.point||null;paintPivotMark();return;}
      if(solidBridgePreview()||relaxTool?.active())return;
      const overGizmo=e.target.closest('[data-gizmo-handle]')&&!e.shiftKey&&!e.altKey;
      const item=show&&!overGizmo?(hitTest(x,y)?.item||null):null;
      if(hover===item || (item&&hover&&key(item.ids)===key(hover.ids)))return;
      hover=item;view.dataset.handle=String(!!item);paintCage();return;
    }
    if(e.pointerId!==gesture.id)return;
    if(grabActive)grabPosition=point;
    gesture.pointer=point;
    const dx=x-gesture.x,dy=y-gesture.y;
    if(Math.hypot(dx,dy)<gesture.threshold&&!gesture.moved)return;
    if(gesture.subtract){gesture.onClick=null;return;}
    if(gesture.bridgePair?.error){gesture.onClick=null;message(gesture.bridgePair.error);return;}
    view.dataset.dragging='true';
    const b=basis(),k=camera.span/view.clientHeight;
    if(gesture.orbit){
      if(gesture.pan)camera.target=add(add(gesture.target,b.r,-dx*k),b.u,dy*k);
      else {
        camera.yaw=gesture.yaw-dx*.009;
        // At Top or Bottom, reversing the pointer tilts away immediately.
        // Keep the starting pitch in the gesture so Escape can restore it.
        const tilt=(y-(gesture.orbitY??gesture.y))*.009;
        camera.pitch=Math.max(-Math.PI/2,Math.min(Math.PI/2,camera.pitch+tilt));
        gesture.orbitY=y;
        if(gesture.anchor)keepUnderPointer(gesture.anchor,gesture.x,gesture.y);
      }
      gesture.moved=true;draw(true);
    }else moveGrab(point,e.ctrlKey);
  }
  view.addEventListener('pointermove',e=>{
    const r=view.getBoundingClientRect();
    if(cancelShiftedDrag(r))return;
    const owner=transform?.grip||gesture;
    if(owner?.id===e.pointerId&&ViewNavigation.releasedButton(e,owner.button)){
      endGesture(e,true);releasePointer(view,e.pointerId);checkpoint();
    }else movePointer(e,local(e,r));
  });
  function moveGrab(pointer,held){
    const g=gesture;
    if(g.dragPick){
      // In Subtract, a click removes the face and a bridge drag grabs it.
      setGroup(g.dragPick.items,g.dragPick.item);g.dragPick=null;g.onClick=null;
      g.ids=componentIds();sync();
    }
    if(g.direct&&!g.before){g.before=snapshot();lockTransformControls();}
    if(!g.before){
      const paired=selectedBridgePatches(true),pair=autoBridgeEnabled||held?paired:null;
      if(pair?.error){g.onClick=null;g.bridgeFailure=pair.error;message(pair.error);return;}
      g.ids=movableIds(pair?.ids||g.ids);
      if(!g.ids.length){g.onClick=null;g.bridgeFailure='Unpin a selected control to move it.';message(g.bridgeFailure);return;}
      g.before=snapshot();g.falloff=selectionFalloff(g.ids,pair);
      g.deformation=captureTransform(model,g.ids,g.falloff,pair);
      g.deformation.start=[g.x,g.y];
      if(g.hitAnchor)g.influence=SurfaceCage.influence(model,top,g.ids,g.hitAnchor,g.falloff?.weights||g.deformation.support);
      beginBridgeDrag(g.deformation,paired,held);
      lockTransformControls();
    }
    const t=g.deformation,b=basis(),dx=pointer[0]-g.x,dy=pointer[1]-g.y,zero=[0,0,0];
    const travel=add(b.r.map(v=>v*dx),b.u,-dy);
    const delta=()=>Math.hypot(dx,dy)<.5?zero:travel.map(v=>v*camera.span/view.clientHeight/g.influence);
    try{
      if(!g.direct)setBridgeModifier(t,held);
      const initialInfluence=g.influence;
      let fraction=g.direct?1:hoverBridgeTarget(t,delta(),pointer);
      if(t.falloff!==g.falloff||t.ids!==g.ids){
        g.falloff=t.falloff;g.ids=t.ids;
        if(g.hitAnchor)g.influence=SurfaceCage.influence(t.base,top,g.ids,g.hitAnchor,g.falloff?.weights||g.deformation.support);
        if(fraction<1)fraction=Math.min(1,fraction*g.influence/initialInfluence);
      }
      const result=sampleDrag(t,delta(),zero,pointer,(shift,probe)=>
        shift.every(v=>v===0)?t.base:transformedModel(t,0,1,shift,zero,probe),fraction,b.f);
      previewModel(result.candidate);
      if(result.witness)showDragLimit(result.witness);
      else if(dragLimit)clearDragLimit();
      g.moved=true;g.returned=result.candidate===t.base;
      const hint=g.direct?'Release to apply Grab · Wheel adjusts radius · Esc cancels':bridgeMoveHint(t,'Release');
      message(result.limited&&!autoBridgePreview?limitHint(result.witness,true):hint||'Release to apply the move. Esc cancels.');
    }catch(error){autoBridgePreview=null;t.bridgePose=null;paintCage();message(error.message);}
  }
  function changeDragModifier(e){
    if(e.key!=='Control'||e.repeat)return;
    const held=e.type==='keydown';
    if(transform?.grip?.moved&&setBridgeModifier(transform,held))evaluateTransform();
    else if(gesture?.moved&&!gesture.direct&&setBridgeModifier(gesture.deformation,held))moveGrab(gesture.pointer,held);
  }
  window.addEventListener('keydown',changeDragModifier);
  window.addEventListener('keyup',changeDragModifier);
  function endGesture(e,released=e.type==='pointerup'){
    const grip=transform?.grip;
    if(released&&e.pointerId===(grip?.id??gesture?.id)){
      const r=view.getBoundingClientRect();
      if(cancelShiftedDrag(r))return;
      const point=local(e,r),previous=grip?transform.pointer:(gesture.pointer||[gesture.x,gesture.y]);
      const bridgeDrag=(grip?transform:gesture.deformation)?.bridgeDrag;
      // A pen or fast mouse can report new travel only on button-up. Use
      // the same drag threshold, limits and target picking as ordinary motion.
      if(!previous||point[0]!==previous[0]||point[1]!==previous[1]||bridgeDrag&&bridgeDrag.active!==(autoBridgeEnabled||e.ctrlKey))
        movePointer(e,point);
    }
    const drag=transform?.bridgeDrag||gesture?.deformation?.bridgeDrag;
    if(released&&e.pointerId===(transform?.grip?.id??gesture?.id)&&drag?.used&&autoBridgePreview){
      // The validated pose owns the drop. An offset handle never needs to
      // land on the recipient. A changed release position was resampled above.
      if(!drag.active||!overBridgeCanvas(...local(e)))autoBridgePreview=null;
    }
    if(grip&&grip.id===e.pointerId){
      if(transform.kind==='edgeSlide'&&released){
        const target=document.elementFromPoint(e.clientX,e.clientY);
        if(!view.contains(target)||target.closest('#component-tools,#view-menu,#view-axis,#transform-hud')){
          endTransform(false);return;
        }
      }
      if(released&&!grip.moved){
        if(grip.ctrlBridge){endTransform(false);return;}
        transform.grip=null;transform.bridgeDrag=null;transform.editingAmount=true;
        delete view.dataset.dragging;releasePointer(view,e.pointerId);transformField.focus();transformField.select();
      }else{
        const invalid=released&&!transform.valid;
        endTransform(released&&!invalid);
        if(invalid)message('Edit canceled because it would fold or flatten a cage cell. Use a smaller amount.');
      }
      return;
    }
    if(!gesture||gesture.id!==e.pointerId)return;
    if(!released){
      if(gesture.orbit){cancelOrbit();return;}
      cancelLiveInteraction(grabActive);return;
    }
    const proposal=gesture.moved&&!gesture.returned&&gesture.deformation?.bridgePose===model&&autoBridgePreview?.proposal;
    autoBridgePreview=null;
    if(proposal){
      const before=gesture.before;
      // Clicking either endpoint can change which patch is active. Undo the
      // whole grab, including that active-face change, in a single step.
      before.selection=gesture.initial.selection;before.selectedItems=gesture.initial.selectedItems;
      gesture=null;delete view.dataset.dragging;applyBridgeProposal(proposal,before,true);return;
    }
    const direct=gesture.direct;
    const switchBranch=direct&&!gesture.moved&&grabHit?.choices.length>1;
    if(direct&&!switchBranch){grabPosition=e.pointerType==='touch'?null:local(e);grabHit=null;}
    if(gesture.moved&&!gesture.orbit&&!gesture.returned)push(gesture.before,direct?'Grab surface':editLabel('Move'));
    else if(!gesture.moved)gesture.onClick?.();
    const moved=gesture.moved&&!gesture.returned,picked=!moved&&!gesture.orbit,edited=moved&&!gesture.orbit;
    const failure=gesture.bridgeFailure,cameraOnly=gesture.orbit&&(gesture.moved||!gesture.onClick);
    gesture=null;delete view.dataset.dragging;
    // Inspecting the shape keeps an inspector adjustment's original controls.
    if(!cameraOnly)sync();
    if(switchBranch)cycleGrab(1);
    else if(moved)finishInteraction();else paintCage();
    if(direct&&grabLeave)endTemporaryGrab();
    if(direct){
      message(edited?'Surface grabbed.':switchBranch?'Branch switched. Drag the highlighted side.':'Drag on the shaded surface to shape it.');
      return;
    }
    if(failure&&!moved)message(failure);
    else if(picked)selectionStatus();else if(edited)message(moveApplied(drag));
  }
  view.addEventListener('dblclick',e=>{
    if(grabActive||relaxTool?.active()||mode!=='edge'||e.button!==0||e.altKey||!show||e.target.closest('[data-gizmo-handle]'))return;
    const hit=hitTest(...local(e));
    if(hit)selectRun('loop',hit.item,e);
  });
  view.addEventListener('pointerup',endGesture);view.addEventListener('pointercancel',endGesture);view.addEventListener('lostpointercapture',endGesture);
  view.addEventListener('pointerleave',e=>{
    // Touch ends with a synthetic leave. Keep the chosen branch visible
    // so the next finger press can pick the same buried sheet.
    if(e.pointerType==='touch'&&grabActive&&grabHit?.selected!=null)return;
    lastPointer=grabPosition=null;hover=null;pivotHover=null;delete view.dataset.handle;
    if(!gesture)paintCage();
  });
  view.addEventListener('wheel',e=>{e.preventDefault();
    const unit=e.deltaMode===1?16:e.deltaMode===2?view.clientHeight:1;
    if(grabActive&&!e.altKey&&!e.ctrlKey&&!e.metaKey&&(!gesture||gesture.direct)&&!touchNav.active()){
      if(!gesture)grabPosition=local(e);
      adjustGrabRadius(Math.exp(Math.max(-1,Math.min(1,-e.deltaY*unit*.002))));return;
    }
    if(gesture?.direct)return;
    if(relaxTool?.active()&&e.shiftKey&&!e.ctrlKey&&!e.metaKey&&!gesture&&!touchNav.active()){
      relaxTool.wheelSize((e.deltaY||e.deltaX)*unit);
      return;
    }
    if(relaxTool?.strokeFrame())return;
    const grab=gesture&&!gesture.orbit&&!gesture.subtract&&!gesture.bridgePair?.error?gesture:null;
    const t=transform||grab?.deformation;
    const falloff=t?t.falloff:grab&&!grab.dragPick?selectionFalloff(grab.ids,grab.bridgePair):null;
    if(falloff){
      if(!e.deltaY)return;
      const {plan,radius}=falloff;
      const next=radius*Math.exp(Math.max(-1,Math.min(1,-e.deltaY*unit*.002)));
      falloffRadius=Math.max(plan.suggested*1e-5,Math.min(plan.suggested*1e4,next));
      if(t){
        t.falloff=transformInfluence(plan,falloffRadius,t.base,t.ids,t.bridgePair,t.kind);t.affected=t.falloff.affected;
        t.falloff.weights.forEach((w,i)=>{t.input[4*i+3]=w;});
        // Re-evaluate the grab from its starting cage. Keep discarded travel
        // at a stop, and keep the picked point on the fitted skin under the mouse.
        if(t.pointerSample)t.pointerSample={stop:t.pointerSample.stop};
        if(grab){
          grab.falloff=t.falloff;
          if(grab.hitAnchor)grab.influence=SurfaceCage.influence(t.base,top,t.ids,grab.hitAnchor,t.falloff.weights);
          moveGrab(grab.pointer,!!t.bridgeDrag?.active);
        }else evaluateTransform();
      }
      syncFalloff();paintCage();
      if(t?.valid!==false&&!t?.limited&&!t?.pointerSample?.limited&&!autoBridgePreview&&!t?.bridgeError)
        message('Influence radius · '+Number(falloffRadius.toPrecision(4)));
      return;
    }
    if(transform||gesture||arrowDrag||loopDrag||insetDrag||touchNav.active())return;
    const [x,y]=local(e),old=camera.span;
    camera.span=ViewNavigation.zoomSpan(old*Math.exp(Math.max(-2,Math.min(2,e.deltaY*unit*.001))),model.verts);
    const k=(old-camera.span)/view.clientHeight,{r,u}=basis();
    camera.target=add(add(camera.target,r,(x-view.clientWidth/2)*k),u,(view.clientHeight/2-y)*k);
    draw(true);},{passive:false});
  for(const b of document.querySelectorAll('button[data-mode]'))b.onclick=()=>setMode(b.dataset.mode);
  $('#bridge').onclick=startBridge;$('#bridge-apply').onclick=acceptBridge;$('#bridge-cancel').onclick=cancelBridge;
  $('#drag-limits').onchange=e=>{
    if(transform||gesture||rangeEdit||relaxTool?.before()){e.target.checked=dragLimits;return;}
    dragLimits=e.target.checked;
    clearDragLimit();checkpoint();
    message(dragLimits?'Drag Limits on · Moves stop at folds.':'Drag Limits off · Controls can cross. Use Relax to soften pinches.');
    view.focus({preventScroll:true});
  };
  $('#auto-bridge').onchange=e=>{
    if(transform||gesture){e.target.checked=autoBridgeEnabled;return;}
    autoBridgeEnabled=e.target.checked;
    if(autoBridgeEnabled){
      if(bridge)cancelBridge();
      show=true;revealViewport();
    }
    sync(false);paintCage();checkpoint();
    const pair=selectedBridgePatches();
    message(!autoBridgeEnabled?'Auto Bridge off. Hold Ctrl during a face drag to bridge.':pair?.error||(pair?'Auto Bridge · Drag either selected patch toward the other.':'Auto Bridge · Drag near a facing patch. Release on gold to join.'));
    view.focus({preventScroll:true});
  };
  $('#inset').onclick=()=>{applyInset(25,false);if(insetEdit)revealViewport();};
  $('#select-border').onclick=selectBorder;
  $('#cw').onclick=()=>beginCrease(true);
  $('#edge-slide').onclick=()=>beginEdgeSlide(false);
  $('#extrude').onclick=()=>structural('extrude');$('#split').onclick=()=>structural('split');
  $('#loop-position').onchange=e=>applyLoop(e.target.valueAsNumber,false);
  $('#loop-position').onkeydown=e=>{
    if(e.key==='Escape'){e.preventDefault();e.stopPropagation();e.target.value=loopEdit.percent;e.target.blur();}
    else if(e.key==='Enter'){e.preventDefault();e.target.blur();}
  };
  $('#loop-options').addEventListener('keydown',e=>{
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){
      e.preventDefault();history(!e.shiftKey);
    }
  });
  $('#select-new-loop').onclick=()=>{
    if(!loopEdit)return;
    const {edges,vertex}=loopEdit.plan;
    mode='edge';setGroup(edges,edges.find(e=>e.ids.includes(vertex)));
    sync();paintCage();checkpoint();message('Selected the '+edges.length+' edges of the inserted loop.');
  };
  $('#select-loop').onclick=e=>selectRun('loop',selection,e);
  $('#select-ring').onclick=e=>selectRun('ring',selection,e);
  $('#undo').onclick=()=>history(true);$('#redo').onclick=()=>history(false);
  const historyMenu=EditHistoryMenu.create($('#history-menu-button'),$('#history-menu'),()=>{
    return {labels:[historyTrimmed?'Earlier state':'Starting state',...undo.map(s=>s.label),...redo.slice().reverse().map(s=>s.label)],current:undo.length};
  },i=>{const distance=i-undo.length;history(distance<0,Math.abs(distance));});
  function applyLightAngle(){
    const angle=Number($('#light-angle').value);
    wasm.set_light_angle(angle);$('#light-angle-value').textContent=angle+'°';
  }
  function redrawLighting(){
    if(depthFrame)relightFrame=depthFrame;
    depthFrame=null;draw(true);
  }
  $('#light-angle').oninput=()=>{applyLightAngle();redrawLighting();};
  $('#light-angle').onchange=()=>{finishInteraction();checkpoint();};
  $('#material').onchange=()=>{
    const material=Number($('#material').value);
    $('#reflection-help').hidden=material!==3;
    if(material===3)$('#lighting-options').open=true;
    wasm.set_material(material);redrawLighting();
  };
  $('#on-surface').onclick=()=>{
    onSurface=!onSurface;hover=null;sync(false);paintCage();
    message(onSurface?'Editing cage on the SDF surface.':'Editing the outer control cage.');
  };
  $('#proportional').onchange=e=>{
    if(transform||gesture){syncFalloff();return;}
    proportional=e.target.checked;syncFalloff();paintCage();checkpoint();
  };
  $('#preserve-volume').onchange=e=>{
    if(transform||gesture){syncFalloff();return;}
    preserveVolume=e.target.checked;checkpoint();
    if(grabActive)view.focus({preventScroll:true});
  };
  $('#falloff-mode').onchange=e=>{
    if(transform||gesture){syncFalloff();return;}
    falloffMode=e.target.value;
    syncFalloff();paintCage();checkpoint();
    if(grabActive)view.focus({preventScroll:true});
  };
  const radiusInput=$('#falloff-radius');
  radiusInput.onchange=()=>{
    if(transform||gesture){radiusInput.value=(grabActive?grabRadius:falloffRadius)??'';return;}
    const v=radiusInput.value===''?null:radiusInput.valueAsNumber;
    if(v!==null&&!(Number.isFinite(v)&&v>0)){
      radiusInput.value=(grabActive?grabRadius:falloffRadius)??'';message('Enter a positive influence radius.');return;
    }
    if(grabActive){grabRadius=v;syncFalloff();paintCage();return;}
    falloffRadius=v;syncFalloff();paintCage();checkpoint();
  };
  radiusInput.onkeydown=e=>{
    if(e.key==='Escape'){e.stopPropagation();radiusInput.value=(grabActive?grabRadius:falloffRadius)??'';radiusInput.blur();}
    if(e.key==='Enter'){e.preventDefault();radiusInput.blur();if(grabActive)view.focus({preventScroll:true});}
  };
  $('#orientation').onchange=e=>{
    if(transform||gesture){e.target.value=orientation;return;}
    orientation=e.target.value;paintComponentGizmo();checkpoint();
    view.focus({preventScroll:true});
  };
  $('#cage').onclick=()=>{show=!show;hover=null;$('#cage').setAttribute('aria-pressed',show);paintCage();};
  function download(blob,name){
    const link=document.createElement('a'),url=URL.createObjectURL(blob);
    link.href=url;link.download=name;link.click();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
  function openDocument(text,name,recordHistory=true){
    const next=CageProject.read(text);
    cancelForDocument();
    if(name)next.workspace.name=name.replace(/\.(esper|json)$/i,'').slice(0,96);
    if(recordHistory)push(snapshot(true),'Open '+(next.workspace.name||'project'));
    restore(next);
    if(recordHistory)checkpoint();
  }
  const fileMenu=$('#file-menu'),fileInput=$('#project-input');
  const closeMenu=()=>{fileMenu.open=false;};
  fileMenu.addEventListener('toggle',async()=>{
    // A different window may have saved the first checkpoint since startup.
    const recover=$('#recover-project');
    if(fileMenu.open&&recover.disabled&&await CageRecovery.available())recover.disabled=false;
  });
  document.addEventListener('pointerdown',e=>{if(fileMenu.open&&!fileMenu.contains(e.target))closeMenu();});
  fileMenu.addEventListener('keydown',e=>{if(e.key==='Escape'&&fileMenu.open){e.stopPropagation();closeMenu();fileMenu.querySelector('summary').focus();}});
  $('#open-project').onclick=()=>{
    closeMenu();
    if(relaxTool?.active()&&!relaxTool.strokeFrame()){
      // A canceled file chooser or an unreadable file leaves the brush in place.
      readTicket++;relaxTool.flush();
    }else cancelForDocument();
    fileInput.click();
  };
  function currentModelEdit(){
    return toolSnapshot()||(!gesture?.orbit&&gesture?.initial)||loopDrag||insetDrag||arrowDrag||bridge;
  }
  async function loadDocument(read,name){
    const ticket=++readTicket,source=model,edit=currentModelEdit();
    const current=()=>ticket===readTicket&&model===source&&currentModelEdit()===edit;
    const failed=error=>message((name?'':'Recovery failed. ')+error.message);
    let text;
    try{text=await read();}catch(error){if(current())failed(error);return;}
    if(!current()||text==null)return;
    try{
      openDocument(text,name);
      message(name?'Opened '+name+'.':'Recovered the last local session.');
    }catch(error){failed(error);}
  }
  fileInput.onchange=()=>{
    const file=fileInput.files[0];fileInput.value='';
    if(!file){readTicket++;return;}
    loadDocument(()=>{
      if(file.size>CageProject.maxBytes)throw Error('The cage project exceeds the 24 MB file limit.');
      return file.text();
    },file.name);
  };
  $('#save-project').onclick=()=>{
    closeMenu();
    const committed=relaxTool?.previewing()?relaxTool.before():null;
    if(!committed)cancelLiveInteraction(true);
    const name=documentName==='Cage study'?'esper-'+view.dataset.preset:documentName;
    prepareProject(committed||undefined);
    download(new Blob([projectWriter.text()],{type:'application/json'}),name+'.esper');
    checkpoint();message(committed?'Saved the applied cage. The brush preview is still open.':'Saved editable cage project.');
  };
  $('#recover-project').onclick=()=>{
    closeMenu();loadDocument(()=>CageRecovery.get(false));
  };
  window.addEventListener('keydown',e=>{
    if(!e.ctrlKey&&!e.metaKey||e.altKey||e.shiftKey)return;
    const cmd={s:'save-project',o:'open-project'}[e.key.toLowerCase()];
    if(cmd){e.preventDefault();if(!e.repeat)$('#'+cmd).click();}
  });
  document.addEventListener('click',e=>{
    if(!e.target.closest('#file-menu,#project-input')&&model)checkpoint();
  });
  document.addEventListener('change',e=>{
    if(e.target!==fileInput&&model)checkpoint();
  });
  view.addEventListener('pointerup',checkpoint);
  view.addEventListener('wheel',checkpoint,{passive:true});
  window.addEventListener('keyup',e=>{
    if(!e.ctrlKey&&!e.metaKey&&!e.altKey&&!transform&&!gesture&&model)checkpoint();
  });
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){if(rangeEdit)finishRange(false);saveCheckpoint(true);clearTimeout(settle);cancelRefinement();}
    else if(model)draw();
  });
  window.addEventListener('pagehide',()=>{if(rangeEdit)finishRange(false);saveCheckpoint(true);});
  let exportJob=null,fileClick=null,ignoredFilePointer=null;
  // Dismissing File can expose a brush or toolbar under the second click.
  fileMenu.addEventListener('click',e=>{
    if(e.target.closest('button'))fileClick=e.detail===1&&e.pointerType?e:null;
  },true);
  const stopFileRepeat=e=>{e.preventDefault();e.stopImmediatePropagation();};
  window.addEventListener('pointerdown',e=>{
    const previous=fileClick;ignoredFilePointer=null;
    if(!previous)return;
    if(!fileMenu.open&&e.isPrimary&&e.button===0&&e.pointerType===previous.pointerType&&
      (e.pointerType==='touch'||e.pointerId===previous.pointerId)&&e.timeStamp-previous.timeStamp<=500&&
      Math.hypot(e.clientX-previous.clientX,e.clientY-previous.clientY)<=5){
      ignoredFilePointer=e.pointerId;stopFileRepeat(e);
    }else fileClick=null;
  },true);
  for(const type of ['pointerup','click','dblclick'])window.addEventListener(type,e=>{
    if(ignoredFilePointer!==null&&(e.pointerId===ignoredFilePointer||type==='dblclick'))
      stopFileRepeat(e);
  },true);
  const exportTypes={obj:'text/plain',glb:'model/gltf-binary',nrrd:'application/octet-stream'};
  const exportButtons=Object.keys(exportTypes).map(format=>$('#export-'+format));
  $('#cancel-export').onclick=()=>{exportJob?.cancel();closeMenu();};
  function exportSnapshot(){
    if(relaxTool?.previewing())relaxTool.flush();
    const sample=preparedPack===packed?sampled:Subdivision.samples(packed);
    return {kernelBytes,samples:sample.data.slice(),origin:sample.origin,triangles:sample.triangles,pairs:sample.pairs,
      blend:model.blend,junctions:JunctionBlend.resolved(model,sample.origin)};
  }
  const inspect=MeshPreview.create($('#mesh-preview'),$('#mesh-density'),view,download);
  $('#preview-mesh').onclick=()=>{
    closeMenu();
    try{
      const name=documentName==='Cage study'?'esper-'+view.dataset.preset:documentName;
      inspect(exportSnapshot(),camera,name);
    }catch(error){message('Could not inspect mesh. '+error.message);}
  };
  async function exportSurface(format){
    closeMenu();
    if(exportJob)return;
    const name=documentName==='Cage study'?'esper-'+view.dataset.preset:documentName;
    const mesh=format!=='nrrd',fine=mesh&&$('#mesh-density').value==='fine';
    const button=$('#export-'+format),label=button.textContent;
    const progress=mesh?'Baking '+(fine?'fine':'standard')+' mesh…':'Baking distance field…';
    const note=$('#export-result');note.hidden=true;
    let announced=false;
    function report(text){
      if(!announced||$('#status').textContent===progress)message(text);
      else{
        // The artist may be editing another project while the worker finishes.
        note.textContent=name+'.'+format+' · '+text;note.hidden=false;
      }
    }
    try{
      exportJob=SurfaceExport.start({...exportSnapshot(),format,fine});
      for(const b of exportButtons)b.disabled=true;
      button.textContent=mesh?'Exporting mesh…':'Exporting field…';$('#cancel-export').hidden=false;
      message(progress);announced=true;
      const {file,faces,dimensions}=await exportJob.finished;
      download(new Blob([file],{type:exportTypes[format]}),name+'.'+format);
      report(mesh?'Exported '+faces.toLocaleString()+' faces as '+format.toUpperCase()+'.':'Exported '+dimensions.join(' × ')+' distance samples as NRRD.');
    }catch(error){report((mesh?'Mesh':'SDF')+(error.name==='AbortError'?' export canceled.':' export failed. '+error.message));}
    finally{exportJob=null;for(const b of exportButtons)b.disabled=false;button.textContent=label;$('#cancel-export').hidden=true;}
  }
  for(const format of Object.keys(exportTypes))$('#export-'+format).onclick=()=>exportSurface(format);
  presetControl.onchange=e=>preset(e.target.value);
  function alignCamera(axis,sign){
    if(gesture||transform||arrowDrag||loopDrag||relaxTool?.strokeFrame())return;
    Object.assign(camera,ViewNavigation.fixed(axis,sign));paintComponentGizmo();draw();checkpoint();
  }
  function frameModel(selected){
    if(gesture||transform||arrowDrag||loopDrag||relaxTool?.strokeFrame())return;
    const tunnel=solidBridgePreview();
    let points=tunnel?.model.verts||model.verts;
    if(onSurface){
      prepareField();
      if(!surfaceGeometry)surfaceGeometry=buildSurfaceCage();
      if(!surfaceGeometry.useControls)points=surfaceGeometry.points.filter(Boolean);
    }
    if(selected){
      const items=tunnel?.walls||bridge?.faces||(selectedItems.length?selectedItems:(selection?[selection]:[]));
      if(!items.length)return;
      if(onSurface&&!surfaceGeometry.useControls){
        const {faces,edges,vertices}=surfaceGeometry;
        const ids=new Set(items.flatMap(item=>mode==='face'?faces.get(key(item.ids)):mode==='edge'?edges.get(key(item.ids)):[vertices.get(item.ids[0])]));
        points=[...ids].map(i=>surfaceGeometry.points[i]).filter(Boolean);
      }else points=[...new Set(items.flatMap(item=>item.ids))].map(i=>(tunnel?.model||model).verts[i]);
    }
    const bounds=ViewNavigation.fit(points,basis(),view.clientWidth/view.clientHeight,camera.span,selected,model.verts);
    if(bounds){Object.assign(camera,bounds);paintComponentGizmo();draw();}
  }
  $('#fit').onclick=()=>frameModel(false);
  $('#frame-selection').onclick=()=>frameModel(true);
  $('#grid').onclick=()=>{showGrid=!showGrid;$('#grid').setAttribute('aria-pressed',showGrid);paintCage();};
  window.addEventListener('keydown',e=>{
    if(e.defaultPrevented||e.target.matches?.('select,input,textarea')||e.altKey||e.metaKey||transform||gesture)return;
    const axisKeys={Numpad1:2,Numpad3:0,Numpad7:1};
    if(Object.hasOwn(axisKeys,e.code)){e.preventDefault();alignCamera(axisKeys[e.code],e.ctrlKey?-1:1);}
    else if(e.code==='NumpadDecimal'||e.code==='Home'){
      e.preventDefault();frameModel(e.code==='NumpadDecimal');
    }
  });
  // A range gesture owns one immutable starting state. Returning to it also
  // restores an inherited SDF and the last adjustable topology operation.
  const rangeControls={
    'edge-scale':{
      value:()=>scaleBase?.percent??100,label:()=>editLabel('Scale'),
      apply(v){
        if(!scaleBase){
          const ids=componentIds();
          scaleBase={ids,verts:model.verts,center:mean(ids.map(id=>model.verts[id])),percent:100};
        }
        const {ids,verts,center}=scaleBase;
        if(!reshape(ids,id=>add(center,add(verts[id],center,-1),v/100)))return false;
        scaleBase={...scaleBase,percent:v};$('#scale-value').textContent=v+'%';return true;
      }
    },
    slide:{
      value:()=>slide?.amount??0,label:()=> 'Slide face',
      apply(v){
        if(!slide)slide={base:model.verts,n:normal(selection.ids.map(i=>model.verts[i])),amount:0};
        if(!reshape(selection.ids,id=>add(slide.base[id],slide.n,v)))return false;
        slide={...slide,amount:v};$('#sw').textContent=v.toFixed(2);return true;
      }
    },
    crease:{
      // A mixed selection has no single weight to which a slider can return.
      value:()=>{
        const weights=selectedItems.map(e=>model.creases[key(e.ids)]||0);
        return weights.every(v=>v===weights[0])?weights[0]:null;
      },
      label:()=>editLabel('Crease'),
      apply(v){
        const creases={...model.creases};
        for(const edge of Symmetry.expand(wasm,model,selectedItems,symmetryPlane,top)){
          const k=key(edge.ids);if(v===0)delete creases[k];else creases[k]=v;
        }
        model={...model,creases};delete model.frozen;
        upload();$('#cw').textContent=v.toFixed(2);draw(true);return true;
      }
    },
    blend:{
      value:()=>model.blend,label:()=> 'Set junction blend',
      apply(v){
        const owner=extrusionOwner;
        const source=model;model={...source,blend:v};
        if(owner===source)extrusionOwner=model;
        $('#bw').textContent=v.toFixed(2);
        if(packed===preparedPack&&sampled.pairs===0){
          // Width first affects the field when two surface patches meet.
          // The projected cage can still use the new search distance.
          preparedBlend=v;surfaceGeometry=null;surfaceView=null;draw();
        }else{upload(packed);draw(true);}
        return true;
      }
    },
    'extrude-range':{
      value:()=>extrusion?.distance,label:()=> 'Set extrusion distance',
      apply(v){return adjustDistance(v)?extrusion.distance:false;}
    },
    'inset-amount':{
      value:()=>insetEdit?.amount,apply(v){return applyInset(v,true);}
    },
    'loop-range':{
      value:()=>loopEdit?.percent,apply(v){applyLoop(v,false);return loopEdit?.percent===v;}
    }
  };
  function rangeDisplay(){
    $('#edge-scale').value=scaleBase?.percent??100;$('#scale-value').textContent=$('#edge-scale').value+'%';
    $('#slide').value=slide?.amount??0;$('#sw').textContent=Number($('#slide').value).toFixed(2);
  }
  function rewindRange(edit){
    restore(edit.before);
    edit.changed=false;edit.last=edit.start;
  }
  function finishRange(commit){
    const edit=rangeEdit;if(!edit)return;
    if(edit.input.id==='extrude-range')clearContactPreview();
    if(insetDrag&&edit.input===insetRange)releaseInsetGrip();
    rangeEdit=null;
    if(!commit&&rangePointer?.input===edit.input)rangePointer.canceled=true;
    if(!commit&&edit.changed)rewindRange(edit);
    if(commit&&edit.changed){
      if(edit.control.label)push(edit.before,edit.control.label());else {redo=[];checkpointEdit();}
    }
    sync(false);rangeDisplay();
    if(edit.changed)finishInteraction();
    if(!commit)message('Adjustment canceled.');
  }
  for(const [id,control] of Object.entries(rangeControls)){
    const input=$('#'+id);
    input.addEventListener('pointerdown',e=>{if(e.button===0)rangePointer={input,id:e.pointerId,canceled:false};});
    input.addEventListener('input',()=>{
      if(input.disabled)return;
      if(rangePointer?.input===input&&rangePointer.canceled){sync(false);rangeDisplay();return;}
      // Keyboard arrows and assistive input can change a range with no pointer.
      if(rangeEdit?.input!==input){
        if(rangeEdit)finishRange(false);
        const exact=control.value();
        if(exact===undefined)return;
        // Numeric entry can set a value between slider ticks. Returning to
        // its displayed tick restores that exact value, including its history.
        let start=exact;
        if(exact!==null){
          const tick=input.cloneNode(false);tick.value=exact;start=tick.valueAsNumber;
        }
        // The inset range belongs to the existing topology operation. Its
        // cancellation snapshot may keep the previous width's chart fit lazy.
        rangeEdit={input,control,start,last:start,before:snapshot(false,input===insetRange),changed:false};
      }
      const edit=rangeEdit,v=input.valueAsNumber;
      if(v===edit.last)return;
      if(v===edit.start){if(edit.changed)rewindRange(edit);return;}
      const result=control.apply(v);
      if(result||result===0){
        edit.last=typeof result==='number'?result:v;input.value=edit.last;
        if(edit.last===edit.start){if(edit.changed)rewindRange(edit);}
        else edit.changed=true;
      }
      else if(edit.last!==null)input.value=edit.last;
    });
    input.addEventListener('change',()=>{if(rangeEdit?.input===input)finishRange(true);});
    input.addEventListener('lostpointercapture',e=>{
      if(rangePointer?.id===e.pointerId&&!rangePointer.released&&rangeEdit?.input===input)finishRange(false);
    });
  }
  document.addEventListener('pointercancel',e=>{
    if(rangePointer?.id!==e.pointerId)return;
    if(rangeEdit)finishRange(false);
    rangePointer=null;
  },true);
  document.addEventListener('pointerup',e=>{
    if(rangePointer?.id!==e.pointerId)return;
    // The native range can dispatch its final input/change during pointerup.
    const released=rangePointer;released.released=true;
    setTimeout(()=>{if(rangePointer===released)rangePointer=null;},0);
  },true);
  window.addEventListener('keydown',e=>{
    if(e.defaultPrevented)return;
    const k=e.key.toLowerCase(),undoKey=(e.ctrlKey||e.metaKey)&&k==='z';
    const loopShortcut=(e.ctrlKey||e.metaKey)&&k==='r'&&!e.altKey&&!e.shiftKey;
    // Keep the app's loop-cut shortcut away from browser Reload during a stroke.
    if(loopShortcut)e.preventDefault();
    if(grabActive){
      if(k==='d'&&grabHold&&!e.ctrlKey&&!e.metaKey&&!e.altKey){
        e.preventDefault();grabLeave=false;return;
      }
      if(k==='escape'||undoKey&&gesture){
        e.preventDefault();
        if(!e.repeat){if(gesture)cancelLiveInteraction(true);else endTemporaryGrab();}
        return;
      }
      if(!gesture&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&e.target===view){
        if(k==='tab'){
          if(grabHoverFrame)flushGrabHover();
          if(cycleGrab(e.shiftKey?-1:1)){e.preventDefault();return;}
        }
        if(k==='['||k===']'){e.preventDefault();adjustGrabRadius(k===']'?1.16:1/1.16);return;}
      }
    }
    if(relaxTool?.active()&&gesture?.orbit&&(k==='escape'||undoKey)){
      e.preventDefault();cancelOrbit();return;
    }
    if(relaxTool?.active()&&!gesture&&!touchNav.active()){
      if(k==='escape'){
        e.preventDefault();
        if(e.repeat)return;
        if(relaxTool.cancelStroke())message('Edit canceled. The brush is ready.');
        else{relaxTool.close();message('Brush closed.');}
        return;
      }
      if(!e.ctrlKey&&!e.metaKey&&!e.altKey&&(k==='['||k===']')){
        e.preventDefault();relaxTool.resize(k===']'?1:-1);return;
      }
      if(relaxTool.editing()){
        if(undoKey){e.preventDefault();relaxTool.cancelStroke();message('Edit canceled. The brush is ready.');}
        else if(relaxTool.previewing()&&!e.ctrlKey&&!e.metaKey&&!e.altKey){
          if(k==='enter'&&!e.repeat&&(e.target===view||e.target.id==='brush-global')){
            e.preventDefault();relaxTool.applyGlobal();
          }else if(k==='f'&&e.target===view){e.preventDefault();frameModel(false);}
        }
        return;
      }
      if(!e.repeat&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&!e.target.closest('input,select,button')&&
        ['w','e','r','g','s','x','y','z','1','2','3','i','l','a','b','o'].includes(k))relaxTool.close();
    }
    if(k==='d'&&!e.repeat&&!e.altKey&&!e.ctrlKey&&!e.metaKey&&!gesture&&!transform&&!arrowDrag&&!loopDrag&&!insetDrag&&!rangeEdit&&!touchNav.active()&&!relaxTool?.editing()&&
        !e.target.matches?.('input[type=text],input[type=number],textarea,[contenteditable=true]')){
      e.preventDefault();setGrab(true,true);return;
    }
    const waiting=shortcutEntry;
    if(!['shift','control','alt','meta'].includes(k))shortcutEntry=null;
    if(pickingPivot){
      if(k==='escape'||undoKey){e.preventDefault();cancelLiveInteraction();return;}
      if(!toolShortcuts[k])return;
      cancelLiveInteraction();
    }
    if(bridge){
      if(k==='escape'||undoKey){e.preventDefault();cancelLiveInteraction();}
      else if(k==='enter'&&!e.repeat&&(e.target===view||e.target===$('#bridge-apply'))){e.preventDefault();acceptBridge();}
      else if(k==='f'&&!e.ctrlKey&&!e.metaKey){e.preventDefault();frameModel(false);}
      return;
    }
    if(loopShortcut){
      if(!e.repeat&&!touchNav.active())armLoopCut();return;
    }
    if(touchNav.active()){if(k==='escape'||undoKey){e.preventDefault();touchNav.cancel();}return;}
    if(k==='b'&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&!e.repeat&&!e.target.matches?.('select,input,textarea,[contenteditable=true]')){
      e.preventDefault();armBoxSelection();return;
    }
    if(gesture||arrowDrag||distanceGesture||loopDrag||insetDrag||rangeEdit){
      if(k==='escape'||undoKey){e.preventDefault();cancelLiveInteraction();}
      return;
    }
    if(transform){
      if(undoKey && e.target!==transformField){e.preventDefault();cancelLiveInteraction();}
      else transformKey(e);
      return;
    }
    const plainKey=!e.ctrlKey&&!e.metaKey&&!e.altKey;
    const falloffControl=e.target.name==='falloff-mode'||e.target.id==='proportional'||e.target.id==='preserve-volume';
    const inspectorShortcut=plainKey&&(
      falloffControl&&(toolShortcuts[k]||['g','s','o'].includes(k))||
      e.target.matches?.('input[type=range]')&&!e.shiftKey&&toolShortcuts[k]
    );
    // The inspector keeps focus after an adjustment. Controls without text
    // editing still use the model's undo stack.
    const inspectorUndo=undoKey&&!e.altKey&&e.target.matches?.('select,input[type=range],input[type=radio],input[type=checkbox]');
    if(e.target.matches?.('select,input,textarea,[contenteditable=true]')&&k!=='escape'&&!inspectorShortcut&&!inspectorUndo)return;
    if(e.repeat)return;
    if((e.ctrlKey||e.metaKey)&&!e.altKey&&['NumpadAdd','NumpadSubtract'].includes(e.code)){
      e.preventDefault();changeSelection(e.code==='NumpadAdd'?'grow':'shrink');return;
    }
    if((e.ctrlKey||e.metaKey)&&k==='z'){e.preventDefault();history(!e.shiftKey);}
    else if(!e.ctrlKey&&!e.metaKey&&!e.altKey){
      if(grabActive&&['w','e','r','g','s','x','y','z','1','2','3','i','l','a'].includes(k))setGrab(false);
      if(k==='escape'&&waiting){e.preventDefault();return;}
      if(!e.shiftKey&&toolShortcuts[k]){
        e.preventDefault();activateTool(toolShortcuts[k]);shortcutEntry=componentTool;
        view.focus({preventScroll:true});return;
      }
      // The gizmo can be grabbed immediately. An axis or typed number
      // following the shortcut opens its existing precision operator.
      if(selection&&componentTool!=='select'&&(['x','y','z'].includes(k)||waiting&&/^[0-9.+-]$/.test(k))){
        beginTransform(componentTool);if(transform)transformKey(e);return;
      }
      if(k==='escape'&&!gesture){setGroup([]);hover=null;sync();paintCage();message('Selection cleared.');}
      else if('123'.includes(k)&&k.length===1)setMode(modes[Number(k)-1]);
      else if(k==='o'&&!e.shiftKey){e.preventDefault();$('#proportional').click();}
      else if(k==='a'&&!e.shiftKey){e.preventDefault();changeSelection('all');}
      else if(k==='e'&&e.shiftKey){e.preventDefault();if(mode==='face')structural('extrude');else if(mode==='edge')beginCrease(false);}
      else if(operatorNames[k]){e.preventDefault();beginTransform(k);}
      else if(k==='i')applyInset(25,false);else if(k==='l')structural('split');else if(k==='c')$('#cage').click();else if(k==='f')$('#fit').click();
    }
  });
  // Moving an app window to another monitor can change only the physical
  // pixel scale. Some hosts report it first on focus or pointer entry.
  let displayScale,displayQuery;
  function checkDisplayScale(){
    const next=window.devicePixelRatio||1;
    if(next===displayScale)return;
    displayQuery?.removeEventListener('change',checkDisplayScale);
    displayScale=next;
    displayQuery=matchMedia('(resolution: '+next+'dppx)');
    displayQuery.addEventListener('change',checkDisplayScale);
    if(model)draw();
  }
  checkDisplayScale();
  window.addEventListener('focus',checkDisplayScale);
  view.addEventListener('pointerenter',checkDisplayScale);
  new ResizeObserver(()=>{
    if(!model)return;
    cancelShiftedDrag();
    const brushFrame=relaxTool?.strokeFrame();
    if(brushFrame&&(brushFrame.width!==view.clientWidth||brushFrame.height!==view.clientHeight)){
      relaxTool.cancelStroke();message('Stroke canceled after the viewport resized.');
    }
    if(arrowDrag&&(arrowDrag.width!==view.clientWidth||arrowDrag.height!==view.clientHeight)){
      cancelLiveInteraction();message('Extrusion distance restored after the viewport resized.');
    }
    if(loopDrag&&(loopDrag.width!==view.clientWidth||loopDrag.height!==view.clientHeight)){
      endLoopDrag(false);message('Loop position restored after the viewport resized.');
    }
    if(insetDrag&&(insetDrag.width!==view.clientWidth||insetDrag.height!==view.clientHeight)){
      finishInsetGrip(false);message('Inset width restored after the viewport resized.');
    }
    const t=transform;
    if(t?.kind==='edgeSlide'&&t.width!==undefined&&(t.width!==view.clientWidth||t.height!==view.clientHeight)&&
        (t.grip||(!t.editingAmount&&!t.text&&t.changed))){
      endTransform(false);message('Slide canceled because the viewport resized during the drag.');
    }
    draw();
  }).observe(view);
  const startingExample=location.hash==='#open-handle'?'handle':location.hash==='#twin-horns'?'horns':null;
  const launchExample=startingExample&&performance.getEntriesByType('navigation')[0]?.type==='navigate';
  function brushDepth(v,x,y){
    if(!v||x<0||y<0||x>=v.width||y>=v.height)return -Infinity;
    return v.depth[Math.floor(y*v.rows/v.height)*v.cols+Math.floor(x*v.cols/v.width)];
  }
  relaxTool=Relax.create(view,{
    cancel:cancelLiveInteraction,local,message,onControlUse,restore,reveal:revealViewport,
    navigating:()=>!!gesture||touchNav.active(),
    disc(x,y){
      const v=depthFrame;
      if(!Number.isFinite(brushDepth(v,x,y))||v.fieldVersion!==fieldVersion)return null;
      // Probe the same front-facing zero crossing the SDF renderer displays.
      // The field has a local origin, including for far-translated projects.
      const z=v.exactDepth(x,y);
      if(!Number.isFinite(z))return null;
      const [px,py,pz]=add(viewPlane(v,v.fieldTarget,x,y),v.f,z);
      const h=Math.max(v.span/v.rows,Math.max(Math.abs(px),Math.abs(py),Math.abs(pz))*2e-7);
      const n=[wasm.field(px+h,py,pz)-wasm.field(px-h,py,pz),
        wasm.field(px,py+h,pz)-wasm.field(px,py-h,pz),
        wasm.field(px,py,pz+h)-wasm.field(px,py,pz-h)];
      const length=Math.hypot(...n);
      if(!(length>0))return null;
      // A tangent disc projects to an ellipse. Its long axis is perpendicular
      // to the projected normal, and its short axis follows the view cosine.
      return {angle:Math.atan2(dot(n,v.r),dot(n,v.u)),aspect:Math.min(1,Math.abs(dot(n,v.f))/length)};
    },
    covered(x,y){
      const z=brushDepth(depthFrame,x,y);
      return Number.isFinite(z)&&!!currentSurfaceView()?.pick('face',x,y,z);
    },
    display(armed){
      hover=null;delete view.dataset.handle;
      for(const b of componentTools.querySelectorAll('[data-tool]'))
        b.setAttribute('aria-pressed',!armed&&componentTool===b.dataset.tool);
      paintCage();
    },
    target(x,y){
      if(preparedPack!==packed||!sameView(depthFrame,makeView(view.clientWidth,view.clientHeight))){
        paintInputPreview();
      }
      const v=depthFrame;
      if(!Number.isFinite(brushDepth(v,x,y)))return null;
      const scene=currentSurfaceView();
      const pick=(x,y)=>scene.pick('face',x,y,brushDepth(v,x,y));
      return {frame:v,pick,hit:pick(x,y)};
    },
    start(kind,whole=false){
      return {before:snapshot(),base:model,plan:Relax.plan(wasm,model,symmetryPlane,kind,!dragLimits),
        footprint:whole?null:Relax.footprint(surfaceGeometry,top,model.verts.length)};
    },
    draw:()=>draw(true),settle:()=>draw(),
    preview(next){const nextPack=Cage.pack(next,top);model=next;upload(nextPack);},
    limit(cell){
      showDragLimit({cells:model.cells,cell,face:-1,remote:false});
      message('Brush reached the fold limit on cell '+(cell+1)+'.');
    },
    commit(before,label){extrusion=null;push(before,label);sync();finishInteraction();},
  });
  junctionTool=JunctionBlend.create(view,{
    wasm,project,depth:(x,y)=>surfacePoint(x,y)?.z??null,
    read(){if(!model||!depthFrame||preparedPack!==packed||bridge||loopCut.active())return null;
      if(model.junctions?.welds?.length&&!surfaceGeometry)surfaceGeometry=buildSurfaceCage();
      return {model,packed,sampled,frame:depthFrame,span:camera.span,geometry:surfaceGeometry,symmetry:symmetryPlane};},
    snapshot,commit:(before,label)=>{push(before,label);sync();},cancel:cancelLiveInteraction,
    preview(next,priorPack){const nextPack=priorPack||Cage.pack(next);model=next;upload(nextPack);draw(true);},
    settle:finishInteraction,message,
  });
  preset(startupPreset||startingExample||'curl');
  if(!startupPreset){
    recoveryRevision=prepareProject();
    recoveryText=projectWriter.text();
  }
  // The default scene is already interactive while IndexedDB opens. A
  // delayed recovery must never replace work started in that window.
  started=true;
  if(startupPreset)checkpointEdit();
  let usedDuringStartup=!!startupPreset;
  const startup=new AbortController();
  for(const type of ['pointerdown','keydown','change','wheel']){
    document.addEventListener(type,()=>{usedDuringStartup=true;},{capture:true,passive:true,signal:startup.signal});
  }
  const saved=await CageRecovery.get(true);
  startup.abort();
  if(saved&&!launchExample&&!usedDuringStartup&&!undo.length&&!gesture&&!recoveryDirty){
    try{
      openDocument(saved,null,false);recoveryRevision=prepareProject();recoveryText=saved;
      message('Restored this window’s cage project.');
    }catch{}
  }
  if(saved||await CageRecovery.available())$('#recover-project').disabled=false;
})();
