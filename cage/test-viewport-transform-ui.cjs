// A layout change can move the model beneath a captured, stationary pointer.
const assert=require('node:assert/strict'),path=require('node:path');
const {pathToFileURL}=require('node:url'),{chromium}=require('playwright');

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
  try{
    const page=await browser.newPage({hasTouch:true}),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
    await page.waitForSelector('#element:not(:empty)');
    await page.evaluate(()=>{
      const pack=Cage.pack;
      Cage.pack=model=>{
        const packed=pack(model);
        window.resizeVerts=model.verts.map(v=>v.slice());
        return packed;
      };
    });
    const verts=()=>page.evaluate(()=>window.resizeVerts);
    const viewport=page.locator('#viewport'),hud=page.locator('#transform-hud');
    const history=async()=>{
      await page.click('#history-menu-button');
      const labels=await page.locator('#history-menu [role=list] button').allTextContents();
      await page.keyboard.press('Escape');return labels;
    };
    const settle=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    async function start(tool,compact=false,touchGrip=null){
      await page.setViewportSize({width:compact?540:1110,height:800});
      await page.selectOption('#preset','box');
      await page.click('[data-tool="'+tool+'"]');
      // Browser auto-scrolling the toolbar into view should finish before the grab.
      await page.evaluate(()=>window.scrollTo(0,0));await settle();
      const anchor=touchGrip?page.locator(touchGrip).last():tool==='select'?viewport:page.locator(tool==='r'?
        '[data-gizmo-handle=Z] .gizmo-letter circle':'[data-gizmo-handle=free] .gizmo-center').last();
      const {x,y,width,height}=await anchor.boundingBox(),point=[x+width/2,y+height/2];
      if(!touchGrip){await page.mouse.move(...point);await page.mouse.down();}
      return point;
    }
    for(const compact of [false,true])for(const tool of ['select','g','s','r']){
      for(const travel of [false,true]){
        const [x,y]=await start(tool,compact),before=await verts();
        if(travel){
          await page.mouse.move(x+14,y+9);
          assert.notDeepEqual(await verts(),before,tool+' must preview a real move');
        }
        if(compact){
          await page.evaluate(()=>window.scrollBy(0,20));
          assert.ok(await page.evaluate(()=>window.scrollY>=20));
        }else await page.setViewportSize({width:520,height:735});
        await settle();await page.mouse.up();
        assert.deepEqual(await verts(),before,tool+' rolled back after the viewport changed');
        assert.equal(await hud.isVisible(),false);
        assert.equal(await viewport.getAttribute('data-dragging'),null);
        assert.equal((await history()).at(-1),'Load rounded box',tool+' added history on resize');
      }
    }
    const cdp=await page.context().newCDPSession(page);
    for(const [tool,selector] of [['g','[data-gizmo-handle=X] .gizmo-letter circle'],['s','[data-gizmo-handle=XY] .gizmo-plane']]){
      const [x,y]=await start(tool,false,selector),base=await verts();
      const touch=(type,points)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:points});
      await touch('touchStart',[{id:1,x,y}]);await touch('touchMove',[{id:1,x:x+14,y:y+9}]);
      assert.notDeepEqual(await verts(),base);
      await page.setViewportSize({width:520,height:735});await settle();await touch('touchEnd',[]);
      assert.deepEqual(await verts(),base);assert.equal((await history()).at(-1),'Load rounded box');
    }
    // A pressed handle can become a typed modal after release. Its value is
    // independent of the old screen coordinates and can still be applied.
    for(const [tool,value] of [['g','.125'],['r','10'],['s','1.125']]){
      await start(tool);await page.mouse.up();
      const field=page.locator('#transform-amount');
      const base=await verts();await field.fill(value);const preview=await verts();
      assert.notDeepEqual(preview,base);
      await page.setViewportSize({width:720,height:695});await settle();
      assert.ok(await hud.isVisible());assert.equal(await field.inputValue(),value);
      await page.keyboard.press('Enter');
      assert.equal(await hud.isVisible(),false);
      assert.deepEqual(await verts(),preview);await page.click('#undo');assert.deepEqual(await verts(),base);
    }
    const [x,y]=await start('select',true),before=await verts();
    await page.mouse.move(x+14,y+9);await page.mouse.up();
    assert.notDeepEqual(await verts(),before,'a direct grab works in the compact viewport');
    assert.equal((await history()).at(-1),'Move face');
    // Scrolling under the pointer must not draw extra rings or enlarge a
    // selection box. Completed strokes remain adjustable while inspecting.
    for(const tool of ['stroke','box']){
      await page.selectOption('#preset','box');
      if(tool==='stroke')await page.click('#stroke-extrude');
      else {await viewport.focus();await page.keyboard.press('b');}
      await page.evaluate(()=>window.scrollTo(0,0));await settle();
      const start=await page.locator(tool==='stroke'?'#stroke-guide circle':'#viewport').boundingBox();
      const x=start.x+start.width/2,y=start.y+start.height/2;
      await page.mouse.move(x,y);await page.mouse.down();
      if(tool==='box')await page.mouse.move(x+70,y+20);
      await page.evaluate(()=>window.scrollBy(0,70));await settle();await page.mouse.up();
      assert.ok(await page.evaluate(()=>window.scrollY>=60));
      assert.equal(await page.textContent('#cells'),'1 cell');
      assert.ok(await page.isHidden(tool==='stroke'?'#stroke-options':'#box-select-layer'));
      assert.equal((await history()).at(-1),'Load rounded box');
    }
    assert.deepEqual(errors,[]);
    console.log('Direct grabs and gizmos cancel when the viewport shifts. Exact transforms survive reflow and apply once.');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
