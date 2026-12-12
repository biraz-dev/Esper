const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {pathToFileURL}=require('node:url');
const path=require('node:path');
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
  try{
    const page=await browser.newPage({viewport:{width:950,height:750},hasTouch:true}),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const cdp=await page.context().newCDPSession(page);
    const touch=(type,touchPoints)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints});
    const tick=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    const near=(a,b)=>assert.ok(Math.abs(a-b)<.003,a+' differs from '+b);
    async function saved(){
      await page.click('#file-menu summary');
      const [f]=await Promise.all([page.waitForEvent('download'),page.click('#save-project')]);
      return JSON.parse(await fs.readFile(await f.path(),'utf8'));
    }
    await page.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
    await page.selectOption('#preset','box');await page.getByRole('button',{name:'Front view',exact:true}).click();await tick();
    const original=await saved(),cam=original.workspace.camera;
    const box=await page.locator('#viewport').boundingBox(),cx=Math.round(box.x+box.width/2),cy=Math.round(box.y+box.height/2);
    const pt=(id,dx,dy)=>({id,x:cx+dx,y:cy+dy});
    await touch('touchStart',[pt(1,-40,0)]);
    await touch('touchMove',[pt(1,-32,0)]);await tick();
    await touch('touchStart',[pt(1,-32,0),pt(2,48,0)]);
    await touch('touchMove',[pt(1,-51,12),pt(2,89,12)]);
    await touch('touchEnd',[pt(1,-51,12)]);
    await touch('touchMove',[pt(1,-68,20)]);
    await touch('touchEnd',[]);await tick();
    const after=await saved(),view=after.workspace.camera;
    assert.deepEqual(after.model,original.model,'transitioning to pinch rolls back the initial component drag');
    assert.deepEqual(after.selected,original.selected);
    near(view.yaw,cam.yaw);near(view.pitch,cam.pitch);near(view.span,cam.span*80/140);
    const x0=cx-box.x-box.width/2,y0=box.height/2-(cy-box.y);
    near(view.target[0],cam.target[0]+((x0+8)*cam.span-(x0+19)*view.span)/box.height);
    near(view.target[1],cam.target[1]+(y0*cam.span-(y0-12)*view.span)/box.height);
    await touch('touchStart',[pt(1,-40,0),pt(2,40,0)]);
    await touch('touchMove',[pt(1,-65,12),pt(2,62,10)]);await touch('touchCancel',[]);await tick();
    assert.deepEqual((await saved()).workspace.camera,view,'native touch cancellation restores the camera');
    await touch('touchStart',[pt(1,-40,0),pt(2,40,0)]);
    await touch('touchMove',[pt(1,-60,0),pt(2,60,0)]);await page.keyboard.press('Escape');
    await touch('touchEnd',[]);await tick();
    assert.deepEqual((await saved()).workspace.camera,view,'Escape restores the camera');
    // A second contact pair inherits the current view when a third finger
    // replaces one of the original two.
    await touch('touchStart',[pt(1,-40,0),pt(2,40,0)]);
    await touch('touchMove',[pt(1,-50,0),pt(2,50,0)]);
    await touch('touchStart',[pt(1,-50,0),pt(2,50,0),pt(3,0,-50)]);
    await touch('touchEnd',[pt(2,50,0),pt(3,0,-50)]);
    await touch('touchMove',[pt(2,55,0),pt(3,5,-50)]);
    await touch('touchEnd',[]);await tick();
    const third=await saved();near(third.workspace.camera.span,view.span*.8);
    assert.deepEqual(third.model,original.model);

    // A contact can be transferred outside the viewport mid-pinch. The
    // tentative brush dab and camera movement must both roll back.
    await page.click('#relax-brush');await page.selectOption('#brush-kind','inflate');
    await page.evaluate(()=>document.addEventListener('pointerdown',e=>{window.firstTouch=e.pointerId;},{capture:true,once:true}));
    await touch('touchStart',[pt(1,0,0)]);await touch('touchMove',[pt(1,9,0)]);await tick();
    await touch('touchStart',[pt(1,9,0),pt(2,85,0)]);
    await touch('touchMove',[pt(1,-15,4),pt(2,110,8)]);
    assert.ok(await page.locator('#viewport').evaluate(el=>el.hasPointerCapture(window.firstTouch)));
    await page.evaluate(()=>document.body.setPointerCapture(window.firstTouch));
    await touch('touchMove',[pt(1,-22,5),pt(2,115,9)]);
    await touch('touchEnd',[]);await tick();
    const interrupted=await saved();
    assert.deepEqual(interrupted.workspace.camera,third.workspace.camera,'capture loss restores the starting camera');
    assert.deepEqual(interrupted.model,third.model);assert.deepEqual(interrupted.selected,third.selected);
    assert.equal(await page.locator('#relax-brush').getAttribute('aria-pressed'),'true');
    await page.touchscreen.tap(cx,cy);await tick();
    assert.notDeepEqual((await saved()).model.verts,third.model.verts,'the next tap paints one new stroke');
    await page.click('#undo');assert.deepEqual((await saved()).model,third.model);

    await page.click('#relax-done');await page.locator('#viewport').focus();await page.keyboard.press('Escape');
    assert.match(await page.textContent('#element'),/Choose a face/);
    await page.touchscreen.tap(cx,cy);assert.match(await page.textContent('#element'),/^Face ·/);
    await touch('touchStart',[pt(1,-40,0),pt(2,40,0)]);
    await touch('touchMove',[pt(1,-60,0),pt(2,60,0)]);await touch('touchEnd',[]);await tick();
    near((await saved()).workspace.camera.span,third.workspace.camera.span*2/3);
    assert.deepEqual(errors,[]);console.log('Native touch pinch, anchored pan, rollback, third-finger handoff, and pickup after lost capture passed.');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
