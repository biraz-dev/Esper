// Exercise the local and whole-model brushes through the shipped editor.
const assert=require('node:assert/strict');
const {openProjectWithShortcut}=require('./test-support/open-project.cjs');
const fs=require('node:fs/promises');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require('playwright');

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
  try{
    const p=await browser.newPage({viewport:{width:1120,height:800},hasTouch:true}),errors=[];
    p.on('pageerror',error=>errors.push(error.message));
    await p.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
    await p.waitForSelector('#element:not(:empty)');
    async function save(){
      await p.click('#file-menu summary');
      const [file]=await Promise.all([p.waitForEvent('download'),p.click('#save-project')]);
      return JSON.parse(await fs.readFile(await file.path(),'utf8'));
    }
    await p.selectOption('#preset','box');
    const base=await save(),box=base.model;
    const back=box.verts.map(([x,y,z])=>[x,y,z-3.5]);
    // The two shells overlap on screen. A click hits the front one, and
    // the selected face is on the back one. Each shell has a pinned corner.
    const doc={...base,mode:'face',active:0,selected:[[8,10,11,9]],
      workspace:{...base.workspace,camera:{target:[0,0,0],yaw:0,pitch:0,span:2.8}},
      model:{...box,pins:[4,12],verts:box.verts.concat(back),
        cells:box.cells.concat(box.cells.map(c=>c.map(i=>i+8)))}};
    async function open(kind){
      await p.locator('#project-input').setInputFiles({name:'Pair.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))});
      await p.waitForFunction(()=>document.querySelector('#status').textContent==='Opened Pair.esper.');
      await p.click('#relax-brush');
      await p.selectOption('#brush-kind',kind);
    }
    const frames=()=>p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    const silhouette=()=>p.locator('#solid').evaluate(canvas=>{
      const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
      let covered=0;
      for(let i=3;i<pixels.length;i+=4)if(pixels[i]>=128)covered++;
      return covered/(canvas.width*canvas.height);
    });
    const slider=p.locator('#brush-global');
    async function amount(value){await slider.fill(String(value));await frames();}
    function topology(state){
      assert.deepEqual(state.model.cells,doc.model.cells);
      assert.deepEqual(state.model.pins,doc.model.pins);
      assert.deepEqual(state.selected,doc.selected);
      for(const i of doc.model.pins)assert.deepEqual(state.model.verts[i],doc.model.verts[i]);
    }
    await open('inflate');
    await p.locator('#brush-radius-number').fill('38');
    assert.equal(await p.locator('#relax-radius').inputValue(),'38');
    await p.locator('#relax-strength').fill('85');
    const rect=await p.locator('#viewport').boundingBox();
    await p.mouse.click(rect.x+rect.width/2,rect.y+rect.height/2);
    const local=await save();topology(local);
    assert.deepEqual(local.model.verts.slice(8),back,'the local dab must not reach the back shell');
    assert.ok([5,6,7].every(i=>local.model.verts[i][2]>box.verts[i][2]),'Inflate lifts the front face');
    await p.click('#undo');assert.deepEqual((await save()).model,doc.model);

    // A pen tip or primary mouse button can lift while a second button
    // remains down. Hover travel after that lift must not alter the stroke.
    const cdp=await p.context().newCDPSession(p);
    let ordinaryStroke;
    for(const [pointerType,held] of [['pen',false],['pen',true],['mouse',true]]){
      await open('inflate');await frames();
      const packet=(type,offset,button,buttons)=>cdp.send('Input.dispatchMouseEvent',{
        type,pointerType,button,buttons,x:rect.x+rect.width/2+offset,y:rect.y+rect.height/2,
      });
      await packet('mouseMoved',-15,'none',0);await packet('mousePressed',-15,'left',1);
      await packet('mouseMoved',-5,'none',1);
      if(held)await packet('mousePressed',-5,'right',3);
      await packet('mouseReleased',6,'left',held?2:0);
      if(held){await packet('mouseMoved',55,'none',2);await packet('mouseReleased',55,'right',0);}
      const stroke=(await save()).model;
      assert.notDeepEqual(stroke.verts,doc.model.verts);
      if(held)assert.deepEqual(stroke,ordinaryStroke,pointerType+' ends the stroke at primary release');
      else ordinaryStroke=stroke;
      await p.click('#undo');assert.deepEqual((await save()).model,doc.model);
    }

    for(const kind of ['relax','inflate']){
      await open(kind);
      await frames();
      const originalCoverage=await silhouette();
      const priorUndo=await p.getAttribute('#undo','title');
      await amount(70);
      const change=(await silhouette())-originalCoverage;
      assert.ok(kind==='inflate'?change>.001:change<-.001,'the viewport previews '+kind+' before Apply');
      await p.click('#brush-global-cancel');
      assert.equal(await p.evaluate(()=>document.activeElement.id),'brush-global','focus follows the dismissed preview controls');
      assert.deepEqual((await save()).model,doc.model);
      assert.equal(await p.getAttribute('#undo','title'),priorUndo);
      await amount(80);await amount(0);
      assert.equal(await p.getAttribute('#undo','title'),priorUndo);
      await amount(80);await amount(35);await p.click('#brush-global-apply');
      const backtracked=await save();topology(backtracked);
      for(let i=0;i<doc.model.verts.length;i++){
        if(doc.model.pins.includes(i))continue;
        const centerZ=i<8?0:-3.5,old=doc.model.verts[i],next=backtracked.model.verts[i];
        const radial=old[0]*(next[0]-old[0])+old[1]*(next[1]-old[1])+(old[2]-centerZ)*(next[2]-old[2]);
        assert.ok(kind==='inflate'?radial>0:radial<0,kind+' reaches free corner '+i+' in the expected direction');
      }
      await p.click('#undo');assert.deepEqual((await save()).model,doc.model);
      assert.equal(await p.getAttribute('#undo','title'),priorUndo,'one history entry for an entire slider adjustment');
      await p.click('#redo');assert.deepEqual((await save()).model,backtracked.model);
      await open(kind);await amount(35);await p.click('#brush-global-apply');
      assert.deepEqual((await save()).model,backtracked.model,'backtracking must match setting the amount directly');
    }
    // Inspect a live preview, then cancel just the camera motion and continue editing.
    await open('inflate');await amount(36);
    const actions=p.locator('#brush-global-actions');
    const cx=rect.x+rect.width/2,cy=rect.y+rect.height/2;
    assert.equal(await p.locator('#relax-done').isVisible(),false);
    await p.waitForFunction(()=>document.querySelector('#solid').height===document.querySelector('#viewport').clientHeight);
    await p.mouse.move(cx,cy);await p.mouse.wheel(0,-135);await frames();
    await p.mouse.down();await p.mouse.move(cx+55,cy+12,{steps:4});
    await p.keyboard.press('Escape');await p.mouse.up();
    assert.equal(await actions.isVisible(),true,'Escape during orbit keeps the underlying preview');
    await p.evaluate(()=>window.dispatchEvent(new Event('blur')));
    assert.equal(await slider.inputValue(),'36','switching windows preserves an explicit preview');
    assert.deepEqual((await save()).model,doc.model,'Save writes the last applied cage');
    assert.equal(await slider.inputValue(),'36','Save keeps the preview available for further adjustment');
    await openProjectWithShortcut(p,cdp);
    assert.equal(await slider.inputValue(),'36','canceling Open preserves the preview');
    await openProjectWithShortcut(p,cdp,path.join(__dirname,'test-fixtures','invalid-project.esper'));
    await p.waitForFunction(()=>document.querySelector('#status').textContent==='Choose a Esper cage project.');
    assert.equal(await slider.inputValue(),'36','choosing an invalid file preserves the preview');
    await p.selectOption('#material','3');
    await p.locator('#light-angle').fill('37');
    assert.equal(await slider.inputValue(),'36','lighting can be inspected without leaving the preview');
    await slider.focus();await p.keyboard.press('Escape');
    const inspected=await save();
    assert.deepEqual(inspected.model,doc.model);
    assert.equal(inspected.workspace.lightAngle,37);
    assert.equal(inspected.workspace.material,3);
    assert.equal(inspected.workspace.camera.yaw,doc.workspace.camera.yaw,'canceled orbit restores the angle');
    assert.ok(inspected.workspace.camera.span<doc.workspace.camera.span,'zoom is independent of Cancel');

    const touch=(type,offsets)=>cdp.send('Input.dispatchTouchEvent',{type,
      touchPoints:offsets.map((dx,i)=>({id:i+1,x:cx+dx,y:cy}))});
    await amount(36);
    await touch('touchStart',[-30,30]);await touch('touchMove',[-50,50]);await touch('touchEnd',[]);
    assert.equal(await slider.inputValue(),'36','pinch keeps the chosen amount');
    await slider.focus();await p.keyboard.press('Enter');
    assert.equal(await actions.isVisible(),false);
    const applied=await save();topology(applied);
    assert.notDeepEqual(applied.model.verts,doc.model.verts);
    assert.ok(applied.workspace.camera.span<inspected.workspace.camera.span,'pinch changes framing during preview');
    await p.click('#undo');
    assert.deepEqual((await save()).model,doc.model,'camera inspection adds no undo entries');
    // Export snapshots the visible SDF even when the slider and export arrive
    // before the next animation frame. The editable file still owns its Apply step.
    async function glb(action){
      const [file]=await Promise.all([p.waitForEvent('download'),action()]);
      return fs.readFile(await file.path());
    }
    const previewMesh=await glb(()=>p.evaluate(()=>{
      const input=document.querySelector('#brush-global');
      input.value='42';input.dispatchEvent(new Event('input',{bubbles:true}));
      document.querySelector('#export-glb').click();
    }));
    assert.equal(await slider.inputValue(),'42');
    await p.click('#brush-global-apply');
    const appliedMesh=await glb(async()=>{
      await p.click('#file-menu summary');await p.click('#export-glb');
    });
    assert.ok(previewMesh.length>1000);
    assert.deepEqual(previewMesh,appliedMesh,'exporting the preview matches exporting the applied shape');
    assert.deepEqual(errors,[]);
    console.log('Local Inflate and whole-model Relax/Inflate passed on overlapping shells, including pins, selection, backtracking, cancellation and undo/redo.');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
