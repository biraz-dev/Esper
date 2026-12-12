const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path');
const {pathToFileURL}=require('node:url');

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
  try{
    const p=await browser.newPage({viewport:{width:1180,height:830}}),errors=[];
    p.on('pageerror',err=>errors.push(err.message));
    await p.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
    await p.waitForFunction(()=>document.querySelector('#cells').textContent==='9 cells');
    async function saved(){
      await p.click('#file-menu summary');
      const [file]=await Promise.all([p.waitForEvent('download'),p.click('#save-project')]);
      return JSON.parse(await fs.readFile(await file.path(),'utf8'));
    }
    async function range(id,values,commit){
      await p.locator(id).evaluate((el,{values,commit})=>{
        for(const value of values){el.value=value;el.dispatchEvent(new Event('input',{bubbles:true}));}
        if(commit)el.dispatchEvent(new Event('change',{bubbles:true}));
      },{values,commit});
    }
    async function inspectSurface(){
      const r=await p.locator('#viewport').boundingBox(),x=r.x+r.width/2,y=r.y+r.height/2;
      await p.mouse.move(x,y);await p.mouse.down({button:'middle'});
      await p.mouse.move(x+36,y-12,{steps:3});await p.mouse.up({button:'middle'});
      await p.click('#cage');await p.click('#cage');
    }
    async function dragCancel(id,how){
      const el=p.locator(id);await el.scrollIntoViewIfNeeded();
      const {value,min,max}=await el.evaluate(e=>({value:e.valueAsNumber,min:+e.min,max:+e.max}));
      const r=await el.boundingBox(),x=v=>r.x+8+(r.width-16)*(v-min)/(max-min),y=r.y+r.height/2;
      await p.mouse.move(x(value),y);await p.mouse.down();
      await p.mouse.move(x(value<.5*(min+max)?value+.12*(max-min):value-.12*(max-min)),y,{steps:4});
      assert.notEqual(+await el.inputValue(),value,'pointer must move '+id);
      if(how==='escape')await p.keyboard.press('Escape');
      else if(how==='blur')await p.evaluate(()=>window.dispatchEvent(new Event('blur')));
      else await el.dispatchEvent(how,{pointerId:1,buttons:1});
      assert.equal(+await el.inputValue(),value,how+' restores '+id);
      if(how==='escape'){
        await p.mouse.move(x(value+.06*(max-min)),y);
        assert.equal(+await el.inputValue(),value,'continued canceled pointer movement is ignored');
      }
      await p.mouse.up();
    }
    await p.selectOption('#preset','box');
    await p.waitForFunction(()=>document.querySelector('#solid').width===document.querySelector('#viewport').clientWidth);
    // A width stored for a future contact leaves the current solid pickable
    // and antialiased throughout the adjustment on an isolated box.
    const canvas=p.locator('#solid'),width=await canvas.evaluate(c=>c.width);
    await range('#blend',[.31,.37],false);
    await p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    assert.equal(await canvas.evaluate(c=>c.width),width,'a separated surface keeps its settled raster');
    await p.keyboard.press('Escape');
    assert.equal(+await p.inputValue('#blend'),.24);
    await p.click('#inset');
    const inset=await saved(),initialHistory=await p.getAttribute('#undo','title');
    await range('#slide',[.12,0],true);
    assert.equal(await p.getAttribute('#undo','title'),initialHistory);
    assert.deepEqual((await saved()).model,inset.model,'a dry run keeps the inherited field');
    await range('#slide',[.18],true);await inspectSurface();
    assert.equal(+await p.inputValue('#slide'),.18);
    await range('#slide',[.1],true);
    const tip=inset.selected[0][0],adjusted=(await saved()).model.verts[tip];
    assert.ok(Math.abs(adjusted[2]-inset.model.verts[tip][2]-.1)<1e-8,'face slide retains its origin while the artist orbits');
    await p.click('#undo');assert.equal(+await p.inputValue('#slide'),.18);
    await p.click('#redo');assert.equal(+await p.inputValue('#slide'),.1);
    await p.click('#undo');await range('#slide',[.07],true);
    assert.ok(Math.abs((await saved()).model.verts[tip][2]-inset.model.verts[tip][2]-.07)<1e-8);
    assert.ok(await p.isDisabled('#redo'));await p.click('#undo');await p.click('#undo');
    assert.deepEqual((await saved()).model,inset.model);
    await dragCancel('#inset-amount','escape');
    assert.deepEqual((await saved()).model,inset.model,'inset cancel restores the authoring charts');
    await p.locator('#inset-amount').fill('41');
    await p.click('#extrude');
    await p.locator('#extrude-distance').fill('0.456789');await p.locator('#extrude-distance').press('Enter');
    const layer=await saved(),distanceTitle=await p.getAttribute('#undo','title');
    await range('#extrude-range',[.52,.457],true);assert.deepEqual((await saved()).model,layer.model);
    assert.equal(+await p.inputValue('#extrude-distance'),.456789,'return to a slider tick preserves the exact typed distance');
    assert.equal(await p.getAttribute('#undo','title'),distanceTitle);
    await dragCancel('#extrude-range','escape');assert.deepEqual((await saved()).model,layer.model);
    await p.click('#undo');await p.click('#undo');assert.equal(+await p.inputValue('#inset-amount'),41);
    await range('#inset-amount',[53,41],true);assert.equal(await p.isEnabled('#redo'),true,'width returned to start keeps the redo branch');
    const shape=await saved();await dragCancel('#slide','blur');assert.deepEqual((await saved()).model,shape.model);
    await p.click('#select-border');
    const border=await saved(),borderTitle=await p.getAttribute('#undo','title');
    await range('#crease',[.19,0],true);assert.equal(await p.getAttribute('#undo','title'),borderTitle);
    assert.deepEqual((await saved()).model,border.model,'return to zero keeps missing weights and chart history');
    await p.locator('#edge-scale').fill('106');
    await inspectSurface();assert.equal(await p.inputValue('#edge-scale'),'106');
    const scaled=await saved();await dragCancel('#edge-scale','escape');
    assert.deepEqual((await saved()).model,scaled.model);assert.equal(await p.inputValue('#edge-scale'),'106');
    await p.click('#undo');assert.deepEqual((await saved()).model,border.model);
    await p.click('#redo');assert.equal(await p.inputValue('#edge-scale'),'106');
    await p.click('#undo');
    await dragCancel('#crease','pointercancel');assert.deepEqual((await saved()).model,border.model);
    await p.click('#split');const cut=await saved();await dragCancel('#loop-range','lostpointercapture');
    assert.deepEqual((await saved()).model,cut.model);
    await range('#blend',[.38],false);await p.selectOption('#preset','curl');
    await p.click('#undo');assert.deepEqual((await saved()).model,cut.model,'opening another document cancels a pending slider edit');
    await p.locator('#blend').fill('0.36');assert.equal((await saved()).model.blend,.36);
    await p.click('#undo');assert.deepEqual((await saved()).model,cut.model);
    // A slider keeps native arrow keys, then hands focus to the chosen modeling tool.
    for(const [key,tool] of [['w','g'],['e','s'],['r','r']]){
      await p.locator('#blend').focus();await p.keyboard.press(key);
      assert.equal(await p.getAttribute('[data-tool="'+tool+'"]','aria-pressed'),'true');
      assert.equal(await p.evaluate(()=>document.activeElement.id),'viewport');
    }
    await p.click('#relax-brush');await p.locator('#relax-radius').focus();
    const radius=+await p.inputValue('#relax-radius');
    await p.keyboard.press('ArrowRight');assert.equal(+await p.inputValue('#relax-radius'),radius+1);
    await p.locator('#brush-radius-number').focus();await p.keyboard.press('w');
    assert.equal(await p.getAttribute('#relax-brush','aria-pressed'),'true');
    await p.locator('#relax-radius').focus();await p.keyboard.press('w');
    assert.equal(await p.getAttribute('[data-tool="g"]','aria-pressed'),'true');
    assert.equal(await p.getAttribute('#relax-brush','aria-pressed'),'false');
    assert.deepEqual(errors,[]);
    console.log('Inspector dry runs, native range cancellation, interrupted document change, adjustable topology, intact redo and inherited field round trips passed.');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
