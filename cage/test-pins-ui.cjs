const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {pathToFileURL}=require('node:url'),{chromium}=require('playwright');

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,headless:true,args:['--no-sandbox','--disable-gpu']});
  try{
    const page=await browser.newPage({viewport:{width:1220,height:860}}),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(pathToFileURL(process.argv[2]||path.join(__dirname,'index.html')).href);
    await page.waitForSelector('#element:not(:empty)');
    const verts=Array.from({length:24},(_,i)=>[(i&1)?.46:-.46,(i&2)?.40:-.40,(i>>2)*.7]);
    const model={verts,cells:Array.from({length:5},(_,i)=>Array.from({length:8},(_,j)=>4*i+j)),creases:{},blend:.18};
    const doc={format:'esper.cage',version:1,mode:'edge',active:0,selected:[[0,1],[1,3],[3,2],[2,0]],model,
      workspace:{name:'Pins',preset:'curl',show:true,onSurface:true,material:0,proportional:true,preserveVolume:true,falloffMode:'volume',falloffRadius:7,
        camera:{yaw:.35,pitch:.22,span:4.7,target:[0,0,1.75]}}};
    const load=async d=>{
      await page.locator('#project-input').setInputFiles({name:'Pins.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(d))});
      await page.waitForFunction(()=>document.querySelector('#status').textContent==='Opened Pins.esper.');
      await page.locator('#viewport').focus();
    };
    const save=async()=>{
      await page.click('#file-menu summary');
      const [file]=await Promise.all([page.waitForEvent('download'),page.click('#save-project')]);
      return JSON.parse(await fs.readFile(await file.path(),'utf8'));
    };
    const move=async(amount)=>{
      await page.locator('#viewport').focus();await page.keyboard.press('w');await page.keyboard.press('x');
      await page.locator('#transform-amount').fill(String(amount));
      assert.equal(await page.getAttribute('#transform-amount','aria-invalid'),'false',await page.textContent('#status'));
      await page.keyboard.press('Enter');
    };
    await load(doc);await page.click('#proportional');await page.click('#proportional');
    await page.keyboard.press('r');assert.equal(await page.getAttribute('[data-tool="r"]','aria-pressed'),'true');
    await page.click('#pin-selection');await page.click('[data-tool="g"]');
    assert.equal(await page.isVisible('#component-gizmo'),false);assert.match(await page.textContent('#status'),/pin/i);
    const root=await save();assert.deepEqual(root.model.pins,[0,1,2,3]);
    await page.evaluate(()=>{
      const pack=Cage.pack;window.pinHistoryPacks=0;
      Cage.pack=(...args)=>{window.pinHistoryPacks++;return pack(...args);};
    });
    await page.click('#undo');assert.deepEqual((await save()).model,model);
    await page.click('#redo');assert.deepEqual((await save()).model,root.model);
    assert.equal(await page.evaluate(()=>window.pinHistoryPacks),0,'pin-only history keeps the displayed surface');
    assert.ok(await page.isDisabled('#pin-selection'));assert.ok(await page.isEnabled('#unpin-selection'));
    await load({...root,mode:'face',active:0,selected:[[20,21,23,22]]});
    await page.click('#pin-selection');const ends=await save();
    assert.deepEqual(ends.model.pins,[0,1,2,3,20,21,22,23]);
    await load({...ends,mode:'edge',active:0,selected:[[12,13],[13,15],[15,14],[14,12]]});
    await move(.32);
    const bent=await save();for(const id of ends.model.pins)assert.deepEqual(bent.model.verts[id],verts[id]);
    assert.ok(Math.abs(bent.model.verts[12][0]-verts[12][0]-.32)<1e-10);
    assert.ok(bent.model.verts.slice(4,12).some((p,i)=>Math.abs(p[0]-verts[i+4][0])>.01));
    await page.click('#undo');assert.deepEqual((await save()).model,ends.model);
    // Direct, non-proportional group move with a pinned and a free control.
    await load({...ends,mode:'vertex',active:1,selected:[[0],[12]],workspace:{...ends.workspace,proportional:false}});
    await move(.16);const mixed=await save();assert.deepEqual(mixed.model.verts[0],verts[0]);
    assert.ok(Math.abs(mixed.model.verts[12][0]-verts[12][0]-.16)<1e-10);
    await page.click('#selection-menu summary');await page.click('#clear-pins');
    assert.equal((await save()).model.pins,undefined);await page.click('#undo');
    assert.deepEqual((await save()).model.pins,ends.model.pins);
    await load(root);await page.click('#unpin-selection');assert.equal((await save()).model.pins,undefined);
    await load({...root,mode:'edge',active:0,selected:[[0,1]]});await page.click('#split');
    const cut=await save(),cutPacks=await page.evaluate(()=>window.pinHistoryPacks);
    assert.equal(cut.model.pins.length,6);
    for(const [i,point] of cut.model.verts.entries())assert.equal(cut.model.pins.includes(i),Math.abs(point[2])<1e-10);
    await page.click('#undo');assert.deepEqual((await save()).model,root.model);
    assert.ok(await page.evaluate(()=>window.pinHistoryPacks)>cutPacks,'changed topology and transferred pins rebuild');
    const paired={...doc,mode:'vertex',active:0,selected:[[0]],workspace:{...doc.workspace,symmetry:{axis:0,offset:0}}};
    await load(paired);await page.click('#pin-selection');assert.deepEqual((await save()).model.pins,[0,1]);
    await load({...paired,model:{...model,pins:[1]}});
    assert.equal(await page.isEnabled('#unpin-selection'),true);
    await page.click('#unpin-selection');assert.equal((await save()).model.pins,undefined);
    const ring=[[12,13],[13,15],[15,14],[14,12]];
    await load({...paired,mode:'edge',selected:ring,model:{...model,pins:[12]}});
    await page.evaluate(()=>{
      const plan=EdgeSlideTool.plan;
      EdgeSlideTool.plan=(...args)=>{const p=plan(...args);window.slideControls=p.rails.map(([,id])=>id);return p;};
    });
    await page.click('#edge-slide');
    assert.deepEqual(await page.evaluate(()=>window.slideControls.slice().sort((a,b)=>a-b)),[14,15]);
    await page.locator('#transform-amount').fill('18');await page.keyboard.press('Enter');
    const slipped=await save();
    for(const id of [12,13])assert.deepEqual(slipped.model.verts[id],verts[id]);
    for(const id of [14,15])assert.notDeepEqual(slipped.model.verts[id],verts[id]);
    await load({...paired,mode:'edge',selected:[[13,15]],model:{...model,pins:[12,14]}});
    assert.ok(await page.isDisabled('#edge-slide'));assert.ok(await page.isEnabled('#unpin-selection'));
    await page.selectOption('#preset','horns');const horns=await save();
    assert.equal(horns.workspace.symmetry.axis,0);assert.equal(horns.model.cells.length,12);assert.equal(horns.model.pins.length,4);
    await load(horns);assert.equal(await page.inputValue('#preset'),'horns');
    assert.deepEqual(errors,[]);console.log('Root and tip pins survive bending, mixed transforms, loop cuts, Undo, release and reopening.');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
