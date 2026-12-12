const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {pathToFileURL}=require('node:url'),{chromium}=require('playwright');
const file=pathToFileURL(path.join(__dirname,'index.html')).href;
const changed=(a,b)=>a.verts.flatMap((p,i)=>p.some((x,k)=>x!==b.verts[i][k])?[i]:[]);

async function editor(page){
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(file);await page.waitForSelector('#element:not(:empty)');
  const brush=page.getByRole('button',{name:'Brushes',exact:true});
  const tick=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  async function save(){
    await page.click('#file-menu summary');
    const [f]=await Promise.all([page.waitForEvent('download'),page.click('#save-project')]);
    return JSON.parse(await fs.readFile(await f.path(),'utf8'));
  }
  async function load(doc,name){
    await page.locator('#project-input').setInputFiles({name:name+'.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))});
    await page.waitForFunction(n=>document.querySelector('#status').textContent==='Opened '+n+'.esper.',name);
    await page.waitForFunction(()=>document.querySelector('#solid').width===document.querySelector('#viewport').clientWidth*(devicePixelRatio||1));
    await tick();
  }
  async function center(){
    const r=await page.locator('#viewport').boundingBox();return [Math.round(r.x+r.width/2),Math.round(r.y+r.height/2)];
  }
  return {brush,save,load,center,errors,tick};
}

(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
 try{
  const p=await browser.newPage({viewport:{width:1120,height:760}});
  const {brush,save,load,center,errors,tick}=await editor(p);
  assert.equal(await p.locator('#relax-faces,#relax-apply').count(),0);
  await p.selectOption('#preset','box');
  const base=await save();
  base.workspace.camera={target:[0,0,0],yaw:0,pitch:0,span:2.8};
  base.selected=[[0,2,3,1]];base.active=0;
  const front=[4,5,6,7],armed=async()=>assert.equal(await brush.getAttribute('aria-pressed'),'true');
  const pinned={...base,model:{...base.model,pins:[4],creases:{'5/7':1}}};
  await load(pinned,'Pinned and creased');await p.click('[data-tool=g]');await brush.click();
  const [x,y]=await center();
  await p.mouse.move(x,y);assert.equal(await p.getAttribute('#relax-ring','data-state'),'ready');
  let radius=await p.locator('#relax-radius').inputValue();
  await p.keyboard.press(']');assert.ok(+(await p.locator('#relax-radius').inputValue())>+radius);
  await p.keyboard.press('[');assert.equal(await p.locator('#relax-radius').inputValue(),radius);
  await p.locator('#relax-radius').fill('42');await p.mouse.move(x+1,y+1);
  const cursor=()=>p.locator('#relax-ring').evaluate(el=>{
    const b=el.getBoundingClientRect();
    return {aspect:parseFloat(el.style.height)/parseFloat(el.style.width),width:parseFloat(el.style.width),
      x:b.x+b.width/2,y:b.y+b.height/2,ready:el.dataset.state==='ready'};
  });
  const faceDisc=await cursor();
  assert.equal(faceDisc.width,84);assert.ok(faceDisc.aspect>.9);
  assert.ok(Math.hypot(faceDisc.x-x-1,faceDisc.y-y-1)<1,'disc is centered on the ray hit');
  let smallest=1;
  for(let dx=36;dx<165;dx+=8){
    await p.mouse.move(x-dx,y+1);
    const d=await cursor();if(d.ready)smallest=Math.min(smallest,d.aspect);
  }
  assert.ok(smallest<.75,'surface disc foreshortens toward the curved silhouette');
  await p.mouse.move(x,y);await p.keyboard.down('Shift');await p.mouse.wheel(0,-80);await p.keyboard.up('Shift');
  await p.waitForFunction(()=>document.querySelector('#relax-radius').valueAsNumber>42);
  assert.deepEqual((await save()).workspace.camera,base.workspace.camera,'sizing the brush preserves the camera');
  await p.locator('#relax-radius').fill('42');
  await p.locator('#relax-strength').fill('0');
  const previousUndo=await p.getAttribute('#undo','title');await p.mouse.click(x,y);
  assert.equal(await p.getAttribute('#undo','title'),previousUndo);assert.deepEqual((await save()).model,pinned.model);
  await p.locator('#relax-strength').fill('70');await p.mouse.click(x,y);
  const first=await save();await armed();
  assert.deepEqual(changed(pinned.model,first.model),[6]);
  assert.deepEqual(first.selected,pinned.selected);assert.deepEqual(first.model.cells,pinned.model.cells);
  assert.deepEqual(first.model.creases,pinned.model.creases);assert.deepEqual(first.model.pins,pinned.model.pins);
  await p.locator('#viewport').focus();await p.keyboard.press('Control+z');await armed();
  assert.deepEqual((await save()).model,pinned.model);
  await p.click('#redo');await armed();assert.deepEqual((await save()).model,first.model);
  await p.mouse.click(x,y);const second=await save();
  assert.notDeepEqual(first.model.verts[6],second.model.verts[6]);
  await p.click('#undo');assert.deepEqual((await save()).model,first.model);
  await p.mouse.move(x,y);await p.mouse.down();await p.mouse.move(x+40,y,{steps:5});await tick();
  await p.mouse.wheel(0,140);await p.keyboard.down('Escape');await p.keyboard.down('Escape');
  await p.keyboard.up('Escape');await p.mouse.up();await armed();
  const canceled=await save();assert.deepEqual(canceled.model,first.model);assert.deepEqual(canceled.workspace.camera,base.workspace.camera);
  await p.mouse.move(x,y);await p.mouse.down();await p.keyboard.press('Control+r');
  assert.equal(await p.getAttribute('#loop-cut-tool','aria-pressed'),'false');
  await p.keyboard.down('w');await p.mouse.up();
  await p.keyboard.down('w');await p.keyboard.up('w');await armed();
  assert.notDeepEqual((await save()).model,first.model);
  await p.click('#undo');assert.deepEqual((await save()).model,first.model);
  await p.locator('#viewport').focus();await p.keyboard.press('Escape');
  assert.equal(await brush.getAttribute('aria-pressed'),'false');
  assert.equal(await p.getAttribute('[data-tool=g]','aria-pressed'),'true');

  async function straightStroke(steps,display){
    const doc={...base,selected:[],active:-1,mode:'vertex',workspace:{...base.workspace,...display}};
    await load(doc,'Stroke rate '+steps);await brush.click();
    await p.locator('#relax-radius').fill('48');await p.locator('#relax-strength').fill('55');
    await p.mouse.move(x-48,y+10);await p.mouse.down();
    await p.mouse.move(x+48,y+10,{steps});await p.mouse.up();
    const out=await save();assert.deepEqual(out.selected,[]);assert.deepEqual(out.model.cells,base.model.cells);
    return out;
  }
  const fast=await straightStroke(1),slow=await straightStroke(32);
  assert.ok(changed(base.model,fast.model).length);
  function nearPoints(a,b){
    for(const [i,v] of a.entries())for(let k=0;k<3;k++)assert.ok(Math.abs(v[k]-b[i][k])<1e-10,
      'stroke mismatch at '+i+' '+v+' versus '+b[i]);
  }
  nearPoints(fast.model.verts,slow.model.verts);
  const hidden=await straightStroke(8,{show:false,onSurface:false});
  nearPoints(fast.model.verts,hidden.model.verts);
  await load(fast,'Saved brush stroke');assert.deepEqual((await save()).model,fast.model);

  async function dabAtRadius(pixels,hold=false){
    await load(base,'Dab '+pixels);await brush.click();await p.locator('#relax-radius').fill(String(pixels));
    await p.mouse.move(x,y);await p.mouse.down();
    if(hold){await tick();await p.waitForTimeout(180);await p.mouse.move(x,y,{steps:3});}
    await p.mouse.up();return (await save()).model.verts;
  }
  const small=await dabAtRadius(12),held=await dabAtRadius(12,true),wide=await dabAtRadius(140);
  nearPoints(small,held);
  const travel=points=>Math.abs(points[4][0]-base.model.verts[4][0]);
  assert.ok(travel(small)>0&&travel(wide)>travel(small)*2,'a smaller brush works more locally on a coarse face');

  const insetSource={...base,selected:[[4,5,7,6]]};
  await load(insetSource,'Live inset');await p.click('#inset');
  const inset=await save();assert.equal(inset.model.cells.length,6);
  await brush.click();await p.mouse.click(x,y);
  const softened=await save();assert.ok(changed(inset.model,softened.model).length);
  assert.deepEqual(softened.model.cells,inset.model.cells);
  await p.click('#undo');assert.deepEqual((await save()).model,inset.model);
  assert.ok(await p.isVisible('#inset-options'),'Undo restores the adjustable inset');

  const paired={...base,model:{...base.model,pins:[4]},workspace:{...base.workspace,symmetry:{axis:0,offset:0}}};
  await load(paired,'Paired brush');await brush.click();await p.mouse.click(x+26,y-19);
  const mirror=await save();assert.deepEqual(changed(paired.model,mirror.model),[6,7]);
  for(let i=0;i<8;i+=2){
    const [a,b]=mirror.model.verts.slice(i,i+2);assert.deepEqual(a,[-b[0],b[1],b[2]]);
  }

  // Looking straight through both boxes, every back corner is inside the
  // projected outline of the front one. A wide brush must stay on its shell.
  const back=base.model.verts.map(([a,b,c])=>[a,b,c-2]);
  const islands={...base,model:{...base.model,verts:base.model.verts.concat(back),
    cells:base.model.cells.concat(base.model.cells.map(cell=>cell.map(i=>i+8)))}};
  await load(islands,'Overlapping shells');await brush.click();await p.locator('#relax-radius').fill('180');
  await p.mouse.click(x,y);const occluded=await save();
  assert.ok(changed(islands.model,occluded.model).some(i=>front.includes(i)));
  assert.deepEqual(occluded.model.verts.slice(8),back);
  const normalMode={...base,mode:'edge',selected:[[4,5]]};
  await load(normalMode,'Edge mode brush');const edgeSelection=(await save()).selected;
  await brush.click();await p.mouse.dblclick(x,y);
  assert.deepEqual((await save()).selected,edgeSelection);
  const rect=await p.locator('#viewport').boundingBox(),ox=rect.x+rect.width-50,oy=rect.y+rect.height-42;
  await p.mouse.move(ox,oy);assert.equal(await p.getAttribute('#relax-ring','data-state'),'outside');
  const beforeOrbit=await save();await p.mouse.move(ox,oy);await p.mouse.down();await p.mouse.move(ox-43,oy-18,{steps:5});await p.mouse.up();
  const orbit=await save();await armed();assert.deepEqual(orbit.model,beforeOrbit.model);
  assert.deepEqual(orbit.selected,beforeOrbit.selected);assert.notEqual(orbit.workspace.camera.yaw,beforeOrbit.workspace.camera.yaw);
  await p.click('#relax-done');assert.ok(await p.isHidden('#relax-options'));assert.deepEqual(errors,[]);

  // Document scroll moves a compact viewport under a captured pointer.
  // Releasing at the same screen position must never paint that travel.
  await p.setViewportSize({width:540,height:800});
  await load(base,'Compact brush');await brush.click();
  await p.evaluate(()=>window.scrollTo(0,0));await tick();
  const [sx,sy]=await center(),priorUndo=await p.getAttribute('#undo','title');
  await p.mouse.move(sx,sy);await p.mouse.down();await tick();
  assert.equal(await p.getAttribute('#relax-ring','data-state'),'painting');
  await p.evaluate(()=>window.scrollBy(0,40));await tick();
  assert.ok((await center())[1]<sy-20,'document scroll shifted the displayed model');
  await p.mouse.up();await armed();
  assert.equal(await p.getAttribute('#undo','title'),priorUndo);
  assert.deepEqual((await save()).model,base.model);
  await p.mouse.click(...await center());
  assert.ok(changed(base.model,(await save()).model).length,'brush remains ready after rollback');
  assert.deepEqual(errors,[]);

  const mobile=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  const touchEditor=await editor(mobile);await touchEditor.load(base,'Touch brush');await touchEditor.brush.tap();
  const [mx,my]=await touchEditor.center(),client=await mobile.context().newCDPSession(mobile);
  const dock=await mobile.locator('#relax-options').boundingBox(),canvas=await mobile.locator('#viewport').boundingBox();
  assert.ok(canvas.y+canvas.height<=dock.y,'brush settings leave the touch canvas clear');
  const touch=(type,points)=>client.send('Input.dispatchTouchEvent',{type,touchPoints:points});
  const point=(id,dx)=>({id,x:mx+dx,y:my});
  await touch('touchStart',[point(1,-24)]);await touch('touchMove',[point(1,-16)]);await touchEditor.tick();
  await touch('touchStart',[point(1,-16),point(2,20)]);await touch('touchMove',[point(1,-39),point(2,47)]);
  await touch('touchEnd',[point(1,-39)]);await touch('touchEnd',[]);await touchEditor.tick();
  const pinched=await touchEditor.save();assert.deepEqual(pinched.model,base.model);
  assert.ok(pinched.workspace.camera.span<base.workspace.camera.span);
  assert.equal(await touchEditor.brush.getAttribute('aria-pressed'),'true');
  await touch('touchStart',[point(1,0)]);await touch('touchMove',[point(1,22)]);await touchEditor.tick();
  await touch('touchCancel',[]);await touchEditor.tick();assert.deepEqual((await touchEditor.save()).model,base.model);
  await mobile.touchscreen.tap(mx,my);
  assert.ok(changed(base.model,(await touchEditor.save()).model).length);assert.deepEqual(touchEditor.errors,[]);
  console.log('Relax brush passed tap, repeat strokes, input rates, size, no-op, cancel, undo/redo while armed, pins, creases, symmetry, occlusion, display modes, selection, camera, touch and project round-trip.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
