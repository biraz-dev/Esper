// Exercise a drawn path using a real mouse, precision controls and saved cage.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {chordedDrag}=require('./test-support/chorded-drag.cjs');
const {pathToFileURL}=require('node:url'),{chromium}=require('playwright');
async function drawOnPhone(browser,url){
  const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  await page.goto(url);await page.waitForSelector('#element:not(:empty)');
  await page.selectOption('#preset','box');await page.locator('#stroke-extrude').tap();
  const cdp=await page.context().newCDPSession(page);
  const trace=async(points)=>{
    for(const [i,[x,y]] of points.entries())await cdp.send('Input.dispatchTouchEvent',{
      type:i?'touchMove':'touchStart',touchPoints:[{x,y,id:1}]
    });
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  };
  const origin=await page.locator('#stroke-guide circle').boundingBox();
  const x=origin.x+origin.width/2,y=origin.y+origin.height/2;
  await trace([[0,0],[-8,-8],[-26,-27],[-55,-44],[-75,-50],[-95,-55]].map(([dx,dy])=>[x+dx,y+dy]));
  const apply=page.locator('#stroke-apply');assert.ok(await apply.isEnabled(),await page.textContent('#status'));
  const dock=await page.locator('#stroke-options').boundingBox();assert.ok(dock.y+dock.height<=844);
  // Start outside the dock in the inspector. Scrolling to see the rest of the
  // scene keeps the path and the two controls at the bottom of the phone.
  await trace([0,18,48,80,125].map(d=>[289,dock.y-12-d]));
  assert.ok(await apply.isVisible()&&await apply.isEnabled());
  for(const [name,f] of [['stroke-tip',.22],['stroke-twist',.57]]){
    const control=await page.locator('#'+name).boundingBox(),label=await page.locator('label[for="'+name+'"]').boundingBox();
    assert.ok(Math.abs(control.x-label.x)<1&&control.y+control.height<=844);
    await page.touchscreen.tap(control.x+f*control.width,control.y+control.height/2);
  }
  await apply.tap();assert.ok(Number.parseInt(await page.textContent('#cells'))>1);
  await page.locator('#undo').tap();assert.equal(Number.parseInt(await page.textContent('#cells')),1);
  await page.close();
}
async function checkTouchDock(browser,url,viewport){
  const page=await browser.newPage({viewport,hasTouch:true,isMobile:true});
  await page.goto(url);await page.waitForSelector('#element:not(:empty)');
  await page.selectOption('#preset','box');await page.locator('#stroke-extrude').tap();
  const cancel=page.locator('#stroke-cancel');
  const hit=await cancel.evaluate(el=>{
    const r=el.getBoundingClientRect(),view=document.querySelector('#viewport').getBoundingClientRect();
    const overlaps=r.left<view.right&&r.right>view.left&&r.top<view.bottom&&r.bottom>view.top;
    return r.height>=44&&!overlaps&&el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
  });
  assert.ok(hit,'Stroke controls should be reachable alongside the drawing surface');
  await cancel.tap();assert.ok(await page.locator('#stroke-options').isHidden());await page.close();
}
async function run(){
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_BIN,
    args:['--no-sandbox','--disable-gpu']});
  try{
    const page=await browser.newPage({viewport:{width:1180,height:834}}),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(pathToFileURL(process.argv[2]||path.join(__dirname,'index.html')).href);
    await page.waitForSelector('#element:not(:empty)');
    const start=page.locator('#stroke-extrude'),apply=page.locator('#stroke-apply'),tip=page.locator('#stroke-tip'),angle=page.locator('#stroke-twist');
    async function saved(){
      await page.click('#file-menu summary');
      const [file]=await Promise.all([page.waitForEvent('download'),page.click('#save-project')]);
      return JSON.parse(await fs.readFile(await file.path(),'utf8'));
    }
    async function open(document){
      await page.locator('#project-input').setInputFiles({name:'Stroke.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(document))});
      await page.waitForFunction(()=>document.querySelector('#status').textContent==='Opened Stroke.esper.');
    }
    const paint=()=>page.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))));
    async function draw(measureStill=false,chord=false){
      const seed=await page.locator('#stroke-guide circle').boundingBox(),x=seed.x+seed.width/2,y=seed.y+seed.height/2;
      const path=[[-15,-17],[-52,-58],[-91,-92],[-139,-113],[-185,-122]];
      if(chord){
        await chordedDrag(await page.context().newCDPSession(page),[{x,y},...path.map(([dx,dy])=>({x:x+dx,y:y+dy}))],
          async()=>assert.equal(await page.locator('#viewport').getAttribute('data-stroke'),'ready'));
        assert.ok(await apply.isEnabled());return;
      }
      await page.mouse.move(x,y);await page.mouse.down();
      for(const [dx,dy] of path)await page.mouse.move(x+dx,y+dy,{steps:3});
      let count;
      if(measureStill){
        await paint();count=await page.evaluate(()=>window.strokeSolves);assert.ok(count>0);
        await page.mouse.move(x-184.7,y-122);await paint();
      }
      await page.mouse.up();
      if(measureStill)assert.equal(await page.evaluate(()=>window.strokeSolves),count,'A resting stroke and its release reuse the visible sweep');
      assert.ok(await apply.isEnabled(),await page.locator('#status').textContent());
    }
    const change=async(input,value)=>{
      await input.fill(String(value));await input.dispatchEvent('input');
      await page.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))));
      assert.ok(await apply.isEnabled(),await page.locator('#status').textContent());
    };
    await page.selectOption('#preset','box');
    const base=await saved();
    await page.evaluate(()=>{
      window.strokeSolves=0;
      const prepare=StrokeExtrude.prepare;
      StrokeExtrude.prepare=(...args)=>{
        const profile=prepare(...args),build=profile.build;
        profile.build=(...pose)=>{window.strokeSolves++;return build(...pose);};
        return profile;
      };
    });
    await start.click();await draw(true);
    await change(tip,55);await change(angle,40);
    if(process.argv[3])await page.screenshot({path:process.argv[3]});
    await page.click('#stroke-cancel');assert.deepEqual((await saved()).model,base.model);
    await start.click();await draw(false,true);await change(tip,55);await change(angle,40);await apply.click();
    const edited=await saved(),count=edited.model.cells.length-base.model.cells.length;
    assert.ok(count>=2);assert.equal(edited.model.verts.length,base.model.verts.length+count*4);
    assert.deepEqual(edited.model.verts.slice(0,8),base.model.verts);assert.equal(edited.selected.length,1);
    const distance=(a,b)=>Math.hypot(...a.map((x,k)=>x-b[k]));
    const edge=(d,face)=>distance(d.model.verts[face[0]],d.model.verts[face[1]]);
    assert.ok(Math.abs(edge(edited,edited.selected[0])/edge(base,base.selected[0])-.55)<1e-8);
    await page.click('#undo');assert.deepEqual((await saved()).model,base.model);
    await page.click('#redo');assert.deepEqual((await saved()).model,edited.model);
    await open(edited);assert.deepEqual((await saved()).model,edited.model);
    // Two planar starting quads share one full edge in every new ring.
    const verts=[],cells=[],id=(x,y,z)=>x+3*y+6*z;
    for(let z=0;z<2;z++)for(let y=0;y<2;y++)for(let x=0;x<3;x++)verts.push([-.8+.8*x,-.45+.9*y,-.45+.9*z]);
    for(let x=0;x<2;x++)cells.push(Array.from({length:8},(_,k)=>id(x+(k&1),(k>>1)&1,(k>>2)&1)));
    const quads=cells.map(c=>[c[4],c[5],c[7],c[6]]),patch={...base,selected:quads,model:{...base.model,verts,cells}};
    await open(patch);await start.click();await draw();await page.keyboard.press('Enter');
    const region=await saved(),rings=(region.model.cells.length-2)/2;
    assert.ok(rings>=2&&Number.isInteger(rings));assert.equal(region.model.verts.length,verts.length+rings*6);
    assert.equal(region.selected.length,2);assert.equal(region.selected[0].filter(i=>region.selected[1].includes(i)).length,2);
    await open({...patch,selected:[quads[0]]});await page.selectOption('#symmetry-axis','0');
    await start.click();assert.ok(await angle.isDisabled());await draw();await apply.click();
    const reflected=await saved(),pairs=(reflected.model.cells.length-2)/2;
    assert.ok(pairs>=1&&Number.isInteger(pairs));assert.equal(reflected.model.verts.length,verts.length+pairs*6);
    const seam=reflected.selected[0].filter(i=>reflected.selected[1].includes(i));
    assert.equal(seam.length,2);assert.ok(seam.every(i=>Math.abs(reflected.model.verts[i][0])<1e-9));
    await open({...base,selected:[[0,2,3,1],[4,5,7,6]]});
    await start.click();assert.ok(await page.locator('#stroke-options').isHidden());
    assert.match(await page.locator('#status').textContent(),/connected patch/);
    assert.deepEqual(errors,[]);
    await drawOnPhone(browser,page.url());
    await checkTouchDock(browser,page.url(),{width:844,height:390});
    await checkTouchDock(browser,page.url(),{width:768,height:1024});
    console.log('Stroke extrusion passed curved mouse drawing, taper, twist, cancel, shared quad rings, mirrored seam, one-step undo, redo, project round-trip and disconnected selection.');
  }finally{await browser.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
