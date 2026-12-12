// Run against the built editor in Chrome. Optional second argument saves the held bridge preview.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {pathToFileURL}=require('node:url'),{chromium}=require('playwright');
const {blocks,checkJoined,key}=require('./test-auto-bridge-ui.cjs');

function scene(rows=1,slope=.012){
  const doc=blocks(rows),half=doc.model.verts.length/2;
  // Both mouth faces turn gently toward the front view, so a real ray can
  // pick either side. All receiving faces start outside the selection.
  for(let i=0;i<doc.model.verts.length;i++){
    const p=doc.model.verts[i];p[0]+=(i<half?-1:1)*slope*p[2];
  }
  const ends=doc.selected;
  doc.selected=ends.filter((_,i)=>i%2===0);
  doc.workspace.camera={yaw:0,pitch:0,span:3,target:[0,0,0]};
  return {doc,ends};
}
const ready=/\brelease\b.*\b(?:weld|bridge|join)\b|\b(?:weld|bridge|join)\b.*\brelease\b/i;
async function roundedHandle(page,open,saved,checkOriginal,mouseOnly=false){
  const doc=JSON.parse(await fs.readFile(path.join(__dirname,'examples/open-handle.esper'),'utf8'));
  const model=doc.model,mouths=[doc.selected[0],[0,4,6,2].map(i=>model.cells[11][i])];
  await page.setViewportSize({width:1240,height:810});
  await page.evaluate(()=>{
    if(window.handlePicker){window.handlePicker=null;window.handleDrawn=null;return;}
    const project=projectSurfaceCage,build=SurfaceCage.build;
    projectSurfaceCage=(...args)=>{
      const scene=project(...args);window.handlePicker={scene,frame:args[3]};return scene;
    };
    SurfaceCage.build=(m,...args)=>{
      const surface=build(m,...args);window.handleDrawn=m.verts;return surface;
    };
  });
  if(mouseOnly){
    await page.selectOption('#preset','handle');
    assert.equal(await page.locator('#auto-bridge').isChecked(),true);
    await page.click('button[data-mode="face"]');
    checkOriginal(await saved(),doc);
  }else{
    doc.workspace.autoBridge=false;
    await open(doc,'Uncreased C handle');
  }
  await page.waitForFunction(()=>window.handleDrawn?.length>30&&window.handlePicker);
  const [x,y,stop,capX]=await page.evaluate(([face,receiver])=>{
    const {scene,frame:f}=window.handlePicker,box=document.querySelector('#viewport').getBoundingClientRect();
    const good=[],target=[];
    for(let y=4;y<f.height-4;y+=4)for(let x=4;x<f.width-4;x+=4){
      const z=f.depth[Math.floor(y*f.rows/f.height)*f.cols+Math.floor(x*f.cols/f.width)];
      if(!Number.isFinite(z))continue;
      const q=scene.pick('face',x,y,z)?.item;
      if(q&&Cage.key(q.ids)===Cage.key(face))good.push([x,y]);
      if(q&&Cage.key(q.ids)===Cage.key(receiver))target.push(x);
    }
    if(!good.length)throw Error('Handle source cap has no visible surface pixels');
    const cx=good.reduce((s,p)=>s+p[0],0)/good.length,cy=good.reduce((s,p)=>s+p[1],0)/good.length;
    good.sort((a,b)=>Math.hypot(a[0]-cx,a[1]-cy)-Math.hypot(b[0]-cx,b[1]-cy));
    return [box.x+good[0][0],box.y+good[0][1],box.x+box.width*.77,box.x+target.reduce((a,x)=>a+x,0)/target.length];
  },mouths);
  const drawn=async()=>{
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    return page.evaluate(()=>window.handleDrawn);
  };
  await page.mouse.move(x,y);if(!mouseOnly)await page.keyboard.down('Control');await page.mouse.down();
  let hitX;
  for(let q=x+3;q<stop;q+=3){
    await page.mouse.move(q,y);if(ready.test(await page.textContent('#status'))){hitX=q;break;}
  }
  assert.ok(hitX,'the real rounded receiving surface should acquire the moving cap');
  assert.ok(hitX<capX-20,'acquire while the pointer is still in the gap');
  const nearSide=await drawn(),source=mouths[0][0],target=mouths[1][0],targetX=model.verts[target][0];
  assert.ok(nearSide[source][0]>model.verts[source][0]+.1&&nearSide[source][0]<=targetX+.02,'the painted cap passed through the target while offering a bridge');
  for(const id of mouths[1])assert.deepEqual(nearSide[id],model.verts[id]);
  if(!mouseOnly){
    // Continue to the visible receiver. Rounded chart travel now starts
    // offering a span well before the old point where the cap overshot.
    await page.mouse.move(capX,y);assert.match(await page.textContent('#status'),ready);
    await page.keyboard.up('Control');assert.doesNotMatch(await page.textContent('#status'),ready);
    const free=await drawn();
    assert.ok(free[source][0]>targetX+.15,'the raw view-plane displacement should return when Ctrl is released');
    await page.keyboard.down('Control');assert.match(await page.textContent('#status'),ready);
  }
  await page.mouse.move(x+9,y);assert.doesNotMatch(await page.textContent('#status'),ready);
  const retreated=await drawn();assert.ok(retreated[source][0]<targetX-.3);
  await page.mouse.move(hitX,y);assert.match(await page.textContent('#status'),ready);const held=await drawn();
  if(process.argv[3])await page.screenshot({path:path.join(path.dirname(process.argv[3]),'04-rounded-handle.png')});
  await page.mouse.up();if(!mouseOnly)await page.keyboard.up('Control');
  const result=await saved(),added=result.model.cells.length-model.cells.length;
  assert.ok(added===0||added===1);checkJoined(result,{...doc,selected:mouths},added);
  assert.equal(result.model.verts.length,model.verts.length-(added?0:4));
  if(added)assert.deepEqual(result.model.verts,held,'commit must keep the SDF cage pose just shown');
  else for(const id of mouths[1])assert.ok(result.model.verts.some(p=>p.every((v,i)=>v===held[id][i])));
  await page.click('#undo');checkOriginal(await saved(),doc);
  if(!mouseOnly)return;
  // A skewed view leaves an unseen depth difference along a free drag.
  // A slow approach and a single event must agree on weld versus span.
  doc.workspace.camera.yaw=.35;doc.workspace.autoBridge=false;
  await page.click('[data-tool="g"]');
  let welded;
  for(const steps of [1,9]){
    await open(doc,'Oblique grip '+steps);
    await page.waitForFunction(()=>window.handlePicker?.frame.settled&&window.handlePicker.frame.yaw===.35);
    const [x,y,dx,dy]=await page.evaluate(()=>{
      const g=document.querySelector('[data-gizmo-handle="free"] .gizmo-center').getBoundingClientRect();
      const view=window.handlePicker.frame,from=view.project([-.5,1.5,0]),to=view.project([.5,1.5,0]);
      return [g.x+g.width/2,g.y+g.height/2,to[0]-from[0],to[1]-from[1]];
    });
    await page.mouse.move(x,y);await page.keyboard.down('Control');await page.mouse.down();
    await page.mouse.move(x+dx,y+dy,{steps});
    assert.match(await page.textContent('#status'),/snap and weld/i);
    await page.mouse.up();await page.keyboard.up('Control');
    const joined=await saved();checkJoined(joined,{...doc,selected:mouths},0);
    if(welded)assert.deepEqual(joined.model,welded);else welded=joined.model;
    await page.click('#undo');checkOriginal(await saved(),doc);
  }
  await page.click('[data-tool="select"]');
}
async function main(){
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox','--disable-gpu']});
  try{
    const page=await browser.newPage({viewport:{width:1140,height:850}}),errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    await page.goto(pathToFileURL(process.argv[2]||path.join(__dirname,'index.html')).href);
    await page.waitForSelector('#element:not(:empty)');
    const view=page.locator('#viewport'),toggle=page.locator('#auto-bridge');
    const status=()=>page.textContent('#status');
    async function open(doc,name){
      await page.locator('#project-input').setInputFiles({name:name+'.esper',mimeType:'application/json',
        buffer:Buffer.from(JSON.stringify(doc))});
      await page.waitForFunction(name=>document.querySelector('#status').textContent==='Opened '+name+'.esper.',name);
      assert.equal(await toggle.isChecked(),false,'Ctrl bridge does not need the persistent switch');
      await view.focus();
    }
    async function saved(){
      await page.click('#file-menu summary');
      const [file]=await Promise.all([page.waitForEvent('download'),page.click('#save-project')]);
      return JSON.parse(await fs.readFile(await file.path(),'utf8'));
    }
    function checkOriginal(result,doc){
      assert.deepEqual(result.model.verts,doc.model.verts);assert.deepEqual(result.model.cells,doc.model.cells);
      assert.deepEqual(result.selected,doc.selected);assert.equal(result.active,doc.active);
    }
    const one=scene();
    await open(one.doc,'Visible receiving face');
    const viewport=await view.boundingBox(),scale=viewport.height/3;
    const project=(x,y)=>[viewport.x+viewport.width/2+x*scale,viewport.y+viewport.height/2-y*scale];
    const at=(x,y=0,steps=1)=>page.mouse.move(...project(x,y),{steps});
    const badge=page.locator('#bridge-contact');
    // When the faces are 0.22 apart the pointer is still roughly 50 CSS
    // pixels clear of the receiving edge. The cue alone must not join them.
    await at(-.4);await page.mouse.down();await at(.18);
    await badge.waitFor({state:'visible'});assert.match(await badge.textContent(),/Ctrl/);
    assert.equal(await badge.getAttribute('data-ready'),null);
    await page.keyboard.down('Control');
    await page.waitForSelector('#bridge-contact[data-ready]');
    assert.match(await badge.textContent(),/Release.*Bridge/);
    await page.keyboard.up('Control');await page.mouse.up();
    await badge.waitFor({state:'hidden'});
    assert.deepEqual((await saved()).model.cells,one.doc.model.cells);
    await page.click('#undo');checkOriginal(await saved(),one.doc);
    await at(-.4);await page.mouse.down();await at(.18);await page.keyboard.down('Control');
    await page.waitForSelector('#bridge-contact[data-ready]');await at(-.12);
    await badge.waitFor({state:'hidden'});await at(.18);assert.match(await status(),ready);
    await page.mouse.up();await page.keyboard.up('Control');
    checkJoined(await saved(),{...one.doc,selected:one.ends},1);
    await page.click('#undo');checkOriginal(await saved(),one.doc);
    // The checkbox alone arms a left-button drop. No preselection or
    // keyboard event is needed, including on the frame that commits the weld.
    const mouseOnly={...one.doc,active:-1,selected:[]};
    await open(mouseOnly,'Mouse-only Auto Bridge');await page.click('#cage');await toggle.check();
    assert.equal(await page.getAttribute('#cage','aria-pressed'),'true');
    await at(-.4);await page.mouse.down();await at(.4,0,7);
    assert.match(await status(),ready,'the switch must find the unselected receiving face');
    await page.mouse.up();
    const welded=await saved();checkJoined(welded,{...mouseOnly,selected:one.ends},0);
    assert.equal(welded.model.verts.length,12);assert.equal(welded.workspace.autoBridge,true);
    await page.click('#undo');checkOriginal(await saved(),mouseOnly);
    // A late packet can land on the receiver, or leave it, at release.
    const cdp=await page.context().newCDPSession(page);
    async function packet(type,position){
      const [x,y]=project(position,0);
      await cdp.send('Input.dispatchMouseEvent',{type,x,y,button:type==='mouseMoved'?'none':'left',buttons:type==='mouseReleased'?0:1});
    }
    await at(-.4);await packet('mousePressed',-.4);await packet('mouseMoved',-.2);
    assert.doesNotMatch(await status(),ready);
    await packet('mouseReleased',.4);checkJoined(await saved(),{...mouseOnly,selected:one.ends},0);
    await page.click('#undo');checkOriginal(await saved(),mouseOnly);
    await at(-.4);await packet('mousePressed',-.4);await packet('mouseMoved',.4);
    assert.match(await status(),ready);
    await packet('mouseReleased',-.4);assert.deepEqual((await saved()).model,mouseOnly.model);
    await toggle.uncheck();await at(-.4);await page.mouse.down();await at(.4,0,7);
    assert.doesNotMatch(await status(),ready);await page.mouse.up();
    const moved=await saved();assert.deepEqual(moved.model.cells,mouseOnly.model.cells);
    assert.equal(moved.model.verts.length,16);assert.notDeepEqual(moved.model.verts,mouseOnly.model.verts);
    await open(one.doc,'Mouse bridge with Subtract selected');await toggle.check();
    await page.getByRole('radio',{name:'Subtract',exact:true}).check();
    await page.mouse.click(...project(-.4,0));assert.deepEqual((await saved()).selected,[]);
    await at(-.4);await page.mouse.down();await at(.4,0,5);assert.match(await status(),ready);await page.mouse.up();
    checkJoined(await saved(),{...one.doc,selected:one.ends},0);
    await page.getByRole('radio',{name:'Replace',exact:true}).check();
    // Calibrate actual picking in the view used below. The two cap centers
    // both resolve to the intended exterior faces even at a grazing angle.
    await open(one.doc,'Restore the two caps');
    for(let i=0;i<2;i++){
      await page.mouse.click(...project(i?.4:-.4,0));assert.equal(key((await saved()).selected[0]),key(one.ends[i]));
    }
    await open(one.doc,'Ctrl click subtract');await at(-.4);await page.keyboard.down('Control');
    await page.mouse.down();await page.mouse.up();await page.keyboard.up('Control');
    let result=await saved();assert.deepEqual(result.selected,[]);assert.deepEqual(result.model,one.doc.model);
    await open(one.doc,'Ctrl click an unselected face');await at(.4);await page.keyboard.down('Control');
    await page.mouse.down();await page.mouse.up();await page.keyboard.up('Control');
    checkOriginal(await saved(),one.doc);
    await open(one.doc,'Ctrl gesture');await at(-.4);await page.keyboard.down('Control');await page.mouse.down();
    await at(.4,0,7);assert.match(await status(),ready);
    if(process.argv[3])await page.screenshot({path:process.argv[3]});
    await page.mouse.up();await page.keyboard.up('Control');
    result=await saved();checkJoined(result,{...one.doc,selected:one.ends},0);
    assert.equal(result.model.verts.length,12);assert.equal(result.workspace.autoBridge,false);
    await page.click('#undo');checkOriginal(await saved(),one.doc);
    await page.click('#redo');assert.deepEqual((await saved()).model,result.model);
    // With more open mouths the nearest points on the two caps are separated
    // by a few screen pixels. Their actual gap is wide enough for a new cell.
    const span=scene(1,.09),pickX=-.358,dropX=.331;
    await open(span.doc,'Bridge a finite gap');await at(pickX);await page.keyboard.down('Control');await page.mouse.down();
    await at(dropX,0,6);assert.match(await status(),ready);
    await page.mouse.up();await page.keyboard.up('Control');result=await saved();
    checkJoined(result,{...span.doc,selected:span.ends},1);assert.equal(result.model.verts.length,16);
    for(const id of span.ends[1])assert.deepEqual(result.model.verts[id],span.doc.model.verts[id]);
    await page.click('#undo');checkOriginal(await saved(),span.doc);
    // Both ends are selected, but the right end is active. Grabbing the left
    // end temporarily makes it the mover. Undo must restore that distinction.
    const both={...span.doc,selected:span.ends,active:1};
    await open(both,'Grab the non-active end');await at(pickX);await page.keyboard.down('Control');await page.mouse.down();
    await at(dropX,0,5);assert.match(await status(),ready);await page.mouse.up();await page.keyboard.up('Control');
    result=await saved();checkJoined(result,both,1);
    for(let i=0;i<both.model.verts.length;i++){
      if(span.ends[0].includes(i)){
        assert.ok(result.model.verts[i][0]>both.model.verts[i][0]+.5);
        assert.deepEqual(result.model.verts[i].slice(1),both.model.verts[i].slice(1));
      }else assert.deepEqual(result.model.verts[i],both.model.verts[i]);
    }
    await page.click('#undo');checkOriginal(await saved(),both);
    const volume=scene(1,.09);
    Object.assign(volume.doc.workspace,{proportional:true,falloffMode:'volume',preserveVolume:true,falloffRadius:2});
    await open(volume.doc,'Live target under volume falloff');await at(pickX);await page.mouse.down();await at(-.22);
    await page.keyboard.down('Control');await at(dropX,0,5);assert.match(await status(),ready);
    await page.mouse.wheel(0,-100);
    await page.waitForFunction(()=>Number(document.querySelector('#falloff-radius').value)>2.3);
    assert.match(await status(),ready,'adjusting the radius must keep a valid drop armed');
    await page.mouse.up();await page.keyboard.up('Control');result=await saved();
    checkJoined(result,{...volume.doc,selected:volume.ends},1);
    for(const id of volume.ends[1])assert.deepEqual(result.model.verts[id],volume.doc.model.verts[id],'a discovered target must be pinned in its original coordinates');
    assert.ok(result.model.verts[0][0]>volume.doc.model.verts[0][0],'surrounding controls should still receive falloff');
    // The two end faces can seat at identical coordinates while volume
    // falloff keeps moving the other controls. Use the last displayed weld.
    const weighted=scene();
    Object.assign(weighted.doc.workspace,{proportional:true,falloffMode:'volume',preserveVolume:true,falloffRadius:1.8});
    async function weightedDrop(points){
      await open(weighted.doc,'Proportional weld');await at(-.4);
      await page.keyboard.down('Control');await page.mouse.down();await at(.31,0,5);
      for(const x of points){await at(x);assert.match(await status(),/snap and weld/i);}
      await page.mouse.up();await page.keyboard.up('Control');
      const joined=await saved();checkJoined(joined,{...weighted.doc,selected:weighted.ends},0);
      return joined.model;
    }
    const firstWeld=await weightedDrop([.396]),lastWeld=await weightedDrop([.4]);
    assert.notDeepEqual(firstWeld.verts,lastWeld.verts,'falloff moves controls around the seated ends');
    assert.deepEqual(await weightedDrop([.396,.4]),lastWeld,'the latest surrounding pose must survive welding');
    // Repeat against the sampled SDF with On surface enabled. Creasing these
    // two narrow mouths lets their visible chart centers be specified exactly.
    const seated=scene();seated.doc.workspace.onSurface=true;
    for(const cell of seated.doc.model.cells)for(let i=0;i<8;i++)for(const bit of [1,2,4]){
      if(!(i&bit))seated.doc.model.creases[key([cell[i],cell[i^bit]])]=1;
    }
    await open(seated.doc,'Ctrl on the fitted skin');await at(-.4);await page.keyboard.down('Control');await page.mouse.down();
    await at(.4,0,6);assert.match(await status(),ready);
    await page.mouse.up();await page.keyboard.up('Control');result=await saved();
    checkJoined(result,{...seated.doc,selected:seated.ends},0);await page.click('#undo');checkOriginal(await saved(),seated.doc);
    // The axis handle is offset from its face. Landing it directly on the
    // receiving surface leaves a finite span between the two control caps.
    await open(one.doc,'Ctrl on a Move handle');await page.click('[data-tool="g"]');
    const grip=await page.locator('[data-gizmo-handle="X"] .gizmo-hit').evaluate(stem=>{
      const p=stem.getPointAtLength(stem.getTotalLength()*.78).matrixTransform(stem.getScreenCTM());
      return [p.x,p.y];
    });
    await page.mouse.move(...grip);await page.keyboard.down('Control');await page.mouse.down();
    await at(.4,0,5);assert.match(await status(),ready);await page.mouse.up();await page.keyboard.up('Control');
    result=await saved();checkJoined(result,{...one.doc,selected:one.ends},1);
    await page.click('#undo');checkOriginal(await saved(),one.doc);
    // Bring the moving cap itself to its match. The offset X handle has
    // already passed the target, so re-picking under the mouse would miss.
    await toggle.check();await page.mouse.move(...grip);await page.mouse.down();
    await page.mouse.move(grip[0]+.8*scale,grip[1],{steps:7});
    await page.waitForSelector('#bridge-contact[data-ready]');assert.match(await badge.textContent(),/Weld/);
    await page.mouse.up();checkJoined(await saved(),{...one.doc,selected:one.ends},0);
    await page.click('#undo');checkOriginal(await saved(),one.doc);await page.click('[data-tool="select"]');

    // Holding Ctrl after the move has already begun can acquire the target,
    // and releasing it while the mouse is down drops the proposal immediately.
    await open(one.doc,'Change modifier during move');await at(-.4);await page.mouse.down();await at(-.22);
    await page.keyboard.down('Control');await at(.4,0,5);assert.match(await status(),ready);
    await page.keyboard.up('Control');assert.doesNotMatch(await status(),ready);
    await page.mouse.up();result=await saved();assert.deepEqual(result.model.cells,one.doc.model.cells);
    assert.equal(result.model.verts.length,16);assert.notDeepEqual(result.model.verts,one.doc.model.verts);
    for(const id of one.ends[1])assert.deepEqual(result.model.verts[id],one.doc.model.verts[id]);
    await page.click('#undo');checkOriginal(await saved(),one.doc);

    // Capture from a previously unselected source. Canceling the temporary
    // pick must restore the incoming selection as well as both original caps.
    const empty={...one.doc,active:-1,selected:[]};
    for(const cancel of ['Escape','pointercancel','commit']){
      await open(empty,'Unselected source '+cancel);await at(-.4);await page.keyboard.down('Control');await page.mouse.down();
      await at(.4,0,5);assert.match(await status(),ready);
      if(cancel==='Escape')await page.keyboard.press('Escape');
      if(cancel==='pointercancel')await view.dispatchEvent('pointercancel',{pointerId:1});
      await page.mouse.up();await page.keyboard.up('Control');result=await saved();
      if(cancel==='commit'){
        checkJoined(result,{...empty,selected:one.ends},0);await page.click('#undo');checkOriginal(await saved(),empty);
      }else checkOriginal(result,empty);
    }

    const patch=scene(2);
    for(const mouseOnly of [false,true]){
      await open(patch.doc,mouseOnly?'Auto Bridge patch':'Ctrl patch');
      if(mouseOnly)await toggle.check();else await page.keyboard.down('Control');
      await at(-.4,-.5);await page.mouse.down();await at(.4,-.5,7);assert.match(await status(),ready);
      if(mouseOnly){
        await page.keyboard.press('Control');
        assert.match(await status(),ready,'releasing Ctrl must leave the checkbox armed');
      }
      await at(.02,-.5,4);assert.doesNotMatch(await status(),ready,'retreat must disarm the hovered destination');
      await at(.4,-.5);assert.match(await status(),ready);
      await page.mouse.up();if(!mouseOnly)await page.keyboard.up('Control');
      result=await saved();checkJoined(result,{...patch.doc,selected:patch.ends},0);
      assert.equal(result.model.verts.length,18,'two joined quads should share six distinct controls');
      await page.click('#undo');checkOriginal(await saved(),patch.doc);
    }

    // The target is a real surface under the pointer but sits several cage
    // units nearer in depth. A screen-space coincidence cannot bridge it.
    const deep=scene();
    for(let i=8;i<deep.doc.model.verts.length;i++)deep.doc.model.verts[i][2]+=4;
    await open(deep.doc,'Depth separated target');await at(-.4);await page.keyboard.down('Control');await page.mouse.down();
    await at(.4,0,5);assert.doesNotMatch(await status(),ready);await page.mouse.up();await page.keyboard.up('Control');
    result=await saved();assert.deepEqual(result.model.cells,deep.doc.model.cells);
    assert.equal(result.model.verts.length,deep.doc.model.verts.length);
    const mismatch=scene(2);
    // Keep only the lower right cell opposite a connected two-quad source.
    mismatch.doc.model.cells.pop();
    await open(mismatch.doc,'Short receiving patch');await at(-.4,-.5);await page.keyboard.down('Control');await page.mouse.down();
    await at(.4,-.5,5);assert.doesNotMatch(await status(),ready);
    await page.mouse.up();await page.keyboard.up('Control');result=await saved();
    assert.deepEqual(result.model.cells,mismatch.doc.model.cells);assert.equal(result.model.verts.length,mismatch.doc.model.verts.length);
    const blocked=scene(1,.09),first=blocked.doc.model.verts.length;
    blocked.doc.model.cells.push(Array.from({length:8},(_,i)=>{
      blocked.doc.model.verts.push([.34+.01*(i&1),.01*((i>>1&1)-.5),.01*((i>>2)-.5)]);return first+i;
    }));
    await open(blocked.doc,'Occupied drop');await at(pickX);await page.keyboard.down('Control');await page.mouse.down();
    await at(dropX,0,6);assert.doesNotMatch(await status(),ready);
    await page.mouse.up();await page.keyboard.up('Control');result=await saved();
    assert.deepEqual(result.model.cells,blocked.doc.model.cells);assert.equal(result.model.verts.length,blocked.doc.model.verts.length);
    await roundedHandle(page,open,saved,checkOriginal,true);
    await roundedHandle(page,open,saved,checkOriginal);
    assert.deepEqual(errors,[]);console.log('Mouse-only Auto Bridge and Ctrl face drop passed in Chrome, including the open handle, release-to-commit, ordinary moves, depth rejection and undo.');
  }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
