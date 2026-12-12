const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require('playwright');

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
  try{
    const page=await browser.newPage({viewport:{width:1180,height:800},hasTouch:true}),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const cdp=await page.context().newCDPSession(page),handle=page.locator('#inset-handle');
    const text=id=>page.locator(id).innerText();
    async function saved(){
      await page.click('#file-menu summary');
      const [download]=await Promise.all([page.waitForEvent('download'),page.click('#save-project')]);
      return JSON.parse(await fs.readFile(await download.path(),'utf8'));
    }
    const width=async()=>parseFloat(await text('#inset-value'));
    async function grip(){
      await handle.waitFor({state:'visible'});
      return handle.evaluate(el=>{const r=el.getBoundingClientRect(),a=parseFloat(el.style.getPropertyValue('--angle'));
        return {x:r.x+r.width/2,y:r.y+r.height/2,dx:Math.cos(a),dy:Math.sin(a)};});
    }
    async function numeric(v,key='Enter'){
      await page.click('#inset-value');await page.locator('#inset-width').fill(String(v));await page.locator('#inset-width').press(key);
    }
    const xy=(g,d)=>[g.x+d*g.dx,g.y+d*g.dy];
    async function mouseDrag(d,finish){
      const g=await grip();await page.mouse.move(...xy(g,0));await page.mouse.down();
      await page.mouse.move(...xy(g,d),{steps:4});
      const current=await width();if(finish==='escape')await page.keyboard.press('Escape');await page.mouse.up();return current;
    }
    async function pixels(){
      // A view change queues its low-resolution frame on the next animation
      // frame. Compare the settled SDF at the same resolution on both reads.
      await page.evaluate(()=>new Promise(done=>requestAnimationFrame(done)));
      await settle();
      return page.locator('#solid').evaluate(c=>{
        let hash=2166136261;for(const v of c.getContext('2d').getImageData(0,0,c.width,c.height).data)hash=Math.imul(hash^v,16777619);
        return [c.width,c.height,hash];
      });
    }
    async function settle(){await page.waitForFunction(()=>document.querySelector('#solid').width===document.querySelector('#viewport').clientWidth);}
    await page.goto(pathToFileURL(process.argv[2]||path.join(__dirname,'index.html')).href);
    await page.selectOption('#preset','box');await page.click('[aria-label="Front view"]');await settle();
    const original=await saved(),before=await pixels();
    await page.click('#inset');assert.equal(await width(),25);await grip();
    const pendingAtSnapshot=await page.evaluate(()=>{
      const range=document.getElementById('inset-amount'),checkpoint=Cage.checkpoint;
      function setWidth(value){
        range.value=value;
        range.dispatchEvent(new Event('input',{bubbles:true}));
        range.dispatchEvent(new Event('change',{bubbles:true}));
      }
      setWidth(26);
      let preserved=false;
      Cage.checkpoint=(model,...options)=>{
        const previous=checkpoint(model,...options);
        preserved=!!Object.getOwnPropertyDescriptor(previous,'detail')?.get;
        return previous;
      };
      try{setWidth(25);}finally{Cage.checkpoint=checkpoint;}
      return preserved;
    });
    assert.ok(pendingAtSnapshot,'starting another width drag defers fitting the previous width');
    const insetPose=await saved(),undoBeforeDrag=await page.getAttribute('#undo','title');
    const viewport=await page.locator('#viewport').boundingBox();
    const x=Math.round(viewport.x+viewport.width/2),y=Math.round(viewport.y+viewport.height/2);
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+22,y+6,{steps:4});
    await page.mouse.move(x,y,{steps:4});await page.mouse.up();
    assert.equal(await page.getAttribute('#undo','title'),undoBeforeDrag,'a returned face drag adds no history');
    assert.deepEqual((await saved()).model,insetPose.model,'returning a face drag restores its exact frozen guide');
    assert.ok(await handle.isVisible(),'the inset grip remains editable after a returned drag');
    const front=await grip();
    for(const v of [12,5,75,25]){
      await numeric(v);assert.equal(await width(),v);
      const rail=await grip();
      assert.ok(rail.dx*front.dx+rail.dy*front.dy>.99,'front view keeps the grip on the same side at '+v+'%');
      assert.match(await handle.getAttribute('title'),/across the collar/,'a narrow front-facing collar still has an inward rail');
      if(v===5)assert.ok(await mouseDrag(4,'escape')>5);
    }
    if(process.env.INSET_SCREENSHOT)await page.screenshot({path:process.env.INSET_SCREENSHOT});
    assert.ok(await mouseDrag(15,'commit')>25,'dragging inward widens the inset');
    assert.deepEqual(await pixels(),before,'width changes keep the existing SDF');
    const wide=await saved(),last=await width();
    assert.ok(await mouseDrag(-9,'escape')<last);assert.equal(await width(),last);
    assert.deepEqual((await saved()).model,wide.model,'Escape restores all chart data and controls');
    await page.click('#inset-value');await page.locator('#inset-width').fill('8.4');
    await handle.click();
    assert.equal(await width(),8.4,'grabbing the collar commits a pending exact width');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'inset-handle');
    await numeric(42.7,'Escape');assert.equal(await width(),8.4);
    await handle.focus();await handle.press('ArrowRight');assert.equal(await width(),9.4);
    await handle.press('Shift+ArrowLeft');assert.equal(await width(),9.3);
    const exact=await saved();await page.click('#undo');await settle();
    assert.deepEqual((await saved()).model,original.model,'one Undo removes the inset and all width adjustments');
    await page.click('#redo');await settle();assert.deepEqual((await saved()).model,exact.model);
    await page.locator('#project-input').setInputFiles(path.join(__dirname,'review','concave-inset-before.esper'));
    await page.waitForFunction(()=>document.querySelector('#cells').textContent==='4 cells');
    await page.keyboard.press('i');assert.equal(await text('#cells'),'15 cells');
    const g=await grip(),start=await width();
    const finger=(d,id=1)=>({x:xy(g,d)[0],y:xy(g,d)[1],id,radiusX:3,radiusY:3,force:.5});
    const touch=(type,touchPoints)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints});
    await touch('touchStart',[finger(0)]);await touch('touchMove',[finger(12)]);await touch('touchEnd',[]);
    const afterTouch=await width();assert.ok(afterTouch>start,'touch follows the same signed collar rail on the L region');
    const touchModel=(await saved()).model,again=await grip();
    const one={x:again.x,y:again.y,id:1};
    await touch('touchStart',[one]);await touch('touchMove',[{...one,x:one.x+again.dx*9,y:one.y+again.dy*9}]);
    await touch('touchCancel',[]);assert.deepEqual((await saved()).model,touchModel,'system cancellation restores the width');
    await page.click('#cage');await handle.waitFor({state:'hidden'});assert.deepEqual(errors,[]);
    console.log('Seated single- and multi-face inset grips, narrow exact widths, pointer sign, touch, keyboard, cancellation, frozen pixels and one-step history passed.');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
