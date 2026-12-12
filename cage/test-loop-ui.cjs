// Run with Playwright on NODE_PATH, Chromium on CHROME_BIN and an optional screenshot path.
const {chromium}=require('playwright');
const fs=require('node:fs/promises');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const assert=require('node:assert/strict');
const {tube}=require('./test-loop-fixtures.cjs');
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
  try{
    const page=await browser.newPage({viewport:{width:1180,height:790},hasTouch:true}),errors=[],metrics=[];
    page.on('pageerror',e=>errors.push(e.message));
    const text=id=>page.locator(id).innerText();
    const numeric=async v=>{await page.locator('#loop-position').fill(String(v));await page.locator('#loop-position').press('Enter');};
    async function saved(){
      await page.locator('#file-menu summary').click();
      const [file]=await Promise.all([page.waitForEvent('download'),page.click('#save-project')]);
      return JSON.parse(await fs.readFile(await file.path(),'utf8'));
    }
    async function grip(){
      const handle=page.locator('#loop-handle');await handle.waitFor({state:'visible'});
      return handle.evaluate(el=>{
        const b=el.getBoundingClientRect(),angle=parseFloat(el.style.getPropertyValue('--angle'));
        const x=b.x+b.width/2,y=b.y+b.height/2,dx=Math.cos(angle),dy=Math.sin(angle);
        return {x,y,dx,dy,ax:x-27*dx,ay:y-27*dy,rail:el.dataset.rail,depth:el.dataset.depth,occluded:el.dataset.occluded};
      });
    }
    async function pressGrip(){
      const g=await grip();await page.mouse.move(g.x,g.y);await page.mouse.down();return g;
    }
    async function dragToPercent(target,name){
      const start=Number(await page.inputValue('#loop-position'));
      await numeric(target);const expected=await grip();
      await numeric(start);const g=await pressGrip();
      assert.equal(g.rail,expected.rail,'same reference rail for '+name);
      const x=g.x+expected.ax-g.ax,y=g.y+expected.ay-g.ay;
      const now=performance.now();
      await page.mouse.move(x,y,{steps:5});
      const actual=Number(await page.inputValue('#loop-position')),end=await grip();
      const miss=Math.hypot(end.x-x,end.y-y);
      metrics.push({name,expected:target,actual,missPx:+miss.toFixed(2),msPerMove:Math.round((performance.now()-now)/5)});
      assert.ok(Math.abs(actual-target)<1,name+' percent '+JSON.stringify(metrics));
      assert.ok(miss<2.5,name+' pointer error '+miss);
      assert.equal(Number(await page.inputValue('#loop-range')),actual);
      await page.mouse.up();
      assert.equal(Number(await page.inputValue('#loop-position')),actual);
      return actual;
    }
    async function openProject(doc){
      await page.locator('#project-input').setInputFiles({name:'Rail study.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))});
      await page.waitForFunction(()=>document.querySelector('#status').textContent.startsWith('Opened Rail study'));
    }
    await page.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
    await page.selectOption('#preset','box');await page.click('#select-border');
    const original=await saved();
    await page.click('#split');
    assert.equal(await text('#cells'),'2 cells');
    assert.equal(await page.inputValue('#loop-position'),'50');
    assert.match(await text('#element'),/^Vertex/);
    const midpoint=await saved();
    assert.deepEqual(midpoint.selected,[[8]]);
    await page.locator('#loop-position').fill('62.5');await page.locator('#loop-position').press('Escape');
    assert.equal(await page.inputValue('#loop-position'),'50');
    assert.ok(await page.locator('#loop-options').isVisible());
    assert.deepEqual((await saved()).selected,midpoint.selected,'canceling typed input keeps the active loop');
    await dragToPercent(62,'box on surface');
    const placed=await saved();
    assert.deepEqual(placed.model.frozen,midpoint.model.frozen);
    const accepted=Number(await page.inputValue('#loop-position'));
    for(const action of ['escape','blur','touchCancel','lostCapture']){
      let g;
      if(action==='touchCancel'){
        g=await grip();const cdp=await page.context().newCDPSession(page);
        await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:g.x,y:g.y}]});
        await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:g.x-18*g.dx,y:g.y-18*g.dy}]});
        assert.notEqual(Number(await page.inputValue('#loop-position')),accepted);
        await cdp.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});await cdp.detach();
      }else{
        g=await pressGrip();await page.mouse.move(g.x-18*g.dx,g.y-18*g.dy,{steps:3});
        assert.notEqual(Number(await page.inputValue('#loop-position')),accepted);
        if(action==='escape')await page.keyboard.press('Escape');
        else if(action==='blur')await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
        else {
          await page.locator('#loop-handle').evaluate(el=>el.releasePointerCapture(1));
          await page.mouse.move(g.x-19*g.dx,g.y-19*g.dy);
        }
        await page.mouse.up();
      }
      assert.equal(Number(await page.inputValue('#loop-position')),accepted,action+' restores position');
      assert.deepEqual((await saved()).model,placed.model,action+' restores geometry');
    }
    const resizing=await pressGrip();
    await page.mouse.move(resizing.x+16*resizing.dx,resizing.y+16*resizing.dy,{steps:3});
    assert.notEqual(Number(await page.inputValue('#loop-position')),accepted);
    await page.setViewportSize({width:920,height:700});
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    await page.mouse.up();
    assert.equal(Number(await page.inputValue('#loop-position')),accepted,'a resized viewport invalidates the captured rail');
    assert.deepEqual((await saved()).model,placed.model,'resizing during a drag restores the last accepted loop');
    await page.setViewportSize({width:1180,height:790});
    await page.click('#undo');assert.deepEqual((await saved()).model,original.model);
    await page.click('#redo');assert.deepEqual((await saved()).model,placed.model);
    await page.click('#on-surface');await numeric(50);await dragToPercent(67,'box outer cage');
    const viewport=await page.locator('#viewport').boundingBox(),palette=await page.locator('#component-tools').boundingBox();
    const clear=await grip(),px=viewport.x+viewport.width-80,py=viewport.y+viewport.height-65;
    const panX=palette.x+palette.width*.75-clear.x,panY=palette.y+palette.height*.7-clear.y;
    async function pan(x,y,dx,dy){
      await page.keyboard.down('Shift');await page.mouse.move(x,y);await page.mouse.down();
      await page.mouse.move(x+dx,y+dy,{steps:4});await page.mouse.up();await page.keyboard.up('Shift');
    }
    await pan(px,py,panX,panY);
    const available=await grip();
    assert.ok(await page.evaluate(({x,y})=>!!document.elementFromPoint(x,y)?.closest('#loop-handle'),available),
      'a panned loop keeps a clickable grip clear of the transform palette');
    await pan(px+panX,py+panY,-panX,-panY);
    await page.getByRole('button',{name:'Top view',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('#loop-handle').dataset.depth==='true');
    const d=await pressGrip(),t=Number(await page.inputValue('#loop-position'));
    await page.mouse.move(d.x,d.y-21,{steps:3});await page.mouse.up();
    assert.equal(Number(await page.inputValue('#loop-position')),t+14,'end-on depth scrub');
    const oblique=process.argv[2]&&process.argv[2].replace(/(\.[^.]*)$/,'-depth$1');
    if(oblique)await page.screenshot({path:oblique});
    await page.click('#on-surface');
    // Resume the preset camera and exact-placement tests in a fresh edit.
    await page.selectOption('#preset','box');await page.click('#select-border');await page.click('#split');
    await numeric(27.5);
    assert.equal(await page.inputValue('#loop-position'),'27.5');
    const asymmetric=await saved(),seed=original.selected[original.active],a=original.model.verts[seed[0]],b=original.model.verts[seed[1]];
    assert.deepEqual(asymmetric.model.verts[8],a.map((v,j)=>v+.275*(b[j]-v)));
    assert.deepEqual(asymmetric.model.frozen,midpoint.model.frozen);
    await numeric(.001);
    assert.match(await text('#status'),/fold|invert|collapse|flatten/);
    assert.equal(await page.inputValue('#loop-position'),'27.5');
    assert.deepEqual((await saved()).model,asymmetric.model);
    await page.locator('#loop-range').fill('64.5');
    assert.equal(await page.inputValue('#loop-position'),'64.5');
    await page.locator('#loop-range').fill('27.5');
    assert.deepEqual((await saved()).model,asymmetric.model);
    await page.click('#select-new-loop');
    assert.match(await text('#element'),/^4 edges/);
    const selected=await saved();assert.equal(selected.selected.length,4);
    assert.ok(selected.selected.every(e=>e.every(id=>id>=8)));
    if(process.argv[2])await page.screenshot({path:process.argv[2]});
    // Drag the visible front edge of the selected ring away from its grip.
    await page.click('#on-surface');
    const groupPoint=await page.evaluate(doc=>{
      const {yaw,pitch,span,target}=doc.workspace.camera,box=document.querySelector('#viewport').getBoundingClientRect();
      const r=[Math.cos(yaw),0,-Math.sin(yaw)],f=[Math.sin(yaw)*Math.cos(pitch),Math.sin(pitch),Math.cos(yaw)*Math.cos(pitch)];
      const u=Cage.cross(f,r),k=box.height/span;
      const mid=doc.selected.map(ids=>Cage.mean(ids.map(i=>doc.model.verts[i]))).sort((a,b)=>Cage.dot(f,b)-Cage.dot(f,a))[0];
      const p=Cage.add(mid,target,-1);
      return [box.x+box.width/2+k*Cage.dot(r,p),box.y+box.height/2-k*Cage.dot(u,p)];
    },selected);
    await page.mouse.move(...groupPoint);await page.mouse.down();
    await page.mouse.move(groupPoint[0]+12,groupPoint[1]-3,{steps:3});await page.mouse.up();
    const translated=await saved();
    assert.equal(translated.selected.length,4);
    assert.ok(await page.locator('#loop-options').isHidden());
    const ids=[...new Set(selected.selected.flat())],shift=ids.map(i=>translated.model.verts[i].map((v,j)=>v-selected.model.verts[i][j]));
    assert.ok(Math.hypot(...shift[0])>.01);
    for(const delta of shift)assert.ok(delta.every((v,j)=>Math.abs(v-shift[0][j])<1e-10));
    await page.click('#undo');await page.click('#on-surface');
    assert.deepEqual((await saved()).model,selected.model);
    await page.click('#undo');assert.equal(await text('#cells'),'1 cell');
    assert.deepEqual((await saved()).selected,original.selected);
    await page.click('#redo');assert.equal(await text('#cells'),'2 cells');
    assert.equal(await page.inputValue('#loop-position'),'27.5');
    assert.deepEqual((await saved()).selected,selected.selected);
    await numeric(72.5);await page.click('#undo');assert.equal(await text('#cells'),'1 cell');
    await page.click('#redo');assert.equal(await page.inputValue('#loop-position'),'72.5');
    await page.locator('#crease').fill('0.7');
    assert.ok(await page.locator('#loop-options').isHidden(),'another edit ends retrospective slide');
    await page.click('#undo');assert.equal(await page.inputValue('#loop-position'),'72.5');
    assert.equal(await page.getAttribute('body','data-mode'),'edge');
    const trial=await pressGrip();await page.mouse.move(trial.x+trial.dx*10,trial.y+trial.dy*10);
    await page.keyboard.press('Escape');await page.mouse.up();
    assert.ok(await page.locator('#redo').isEnabled(),'canceled drag after undo preserves the redo branch');
    await numeric(35.25);
    assert.ok(await page.locator('#redo').isDisabled(),'repositioning after undo creates a new branch');
    await page.click('#undo');assert.equal(await text('#cells'),'1 cell');
    const reverse=await page.evaluate(()=>{
      const m=Cage.curl();m.cells[3]=m.cells[3].map((_,j,c)=>c[j^3]);
      const seed=Cage.topology(m).edges.find(e=>Cage.key(e.ids)==='16/17');
      const plan=Cage.planLoop(m,seed);
      return {m,seed:seed.ids,rails:plan.rails,axes:plan.axes};
    });
    assert.ok(reverse.axes.some(x=>x<0)&&reverse.axes.some(x=>x>0));
    const doc={...original,model:reverse.m,selected:[reverse.seed],active:0,
      workspace:{...original.workspace,preset:'curl',onSurface:true,camera:{yaw:-.53,pitch:-.46,span:3.7,target:[0,.25,0]}}};
    await openProject(doc);await page.keyboard.press('l');
    await page.click('#select-new-loop');
    const value=await dragToPercent(58,'oblique reversed-axis curl');
    const moved=await saved();
    assert.equal(moved.model.cells.length,18);
    for(const [i,[a,b]] of reverse.rails.entries()){
      const at=reverse.m.verts[a].map((v,j)=>v+(reverse.m.verts[b][j]-v)*(value/100));
      assert.deepEqual(moved.model.verts[reverse.m.verts.length+i],at);
    }
    if(process.argv[2])await page.screenshot({path:process.argv[2].replace(/(\.[^.]*)$/,'-oblique$1')});
    await page.click('[data-tool="g"]');assert.ok(await page.locator('#loop-handle').isHidden());
    await page.click('[data-tool="select"]');assert.ok(await page.locator('#loop-handle').isVisible());
    const beforeOrbit=await saved(),nav=await grip();
    await page.keyboard.down('Alt');await page.mouse.move(nav.x,nav.y);await page.mouse.down();
    await page.mouse.move(nav.x+30,nav.y+20,{steps:3});await page.mouse.up();await page.keyboard.up('Alt');
    const afterOrbit=await saved();
    assert.notDeepEqual(afterOrbit.workspace.camera,beforeOrbit.workspace.camera,'Alt-drag over the grip orbits');
    assert.deepEqual(afterOrbit.model,beforeOrbit.model);
    await page.click('#undo');assert.deepEqual((await saved()).model,reverse.m);
    const twisted={...doc,model:tube(12,2),selected:[[0,1]],workspace:{...doc.workspace,camera:{...doc.workspace.camera,span:11}}};
    await openProject(twisted);await page.click('#split');
    assert.match(await text('#loop-origin'),/Twisted loop/);
    assert.equal(await page.inputValue('#loop-position'),'50');
    assert.ok(await page.locator('#loop-position').isDisabled());
    assert.ok(await page.locator('#loop-handle').isHidden(),'twisted cuts stay on their midpoint');
    assert.deepEqual(errors,[]);
    console.log('Passed real mouse and touch loop placement, cancellation, shape preservation, exact inputs, reversed rails, depth scrub, group selection and grouped undo/redo in Chromium.',JSON.stringify(metrics));
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
