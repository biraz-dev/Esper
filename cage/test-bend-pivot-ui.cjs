// Run the built editor with Playwright. Optional arguments are an HTML path and a capture directory.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {pathToFileURL}=require('node:url'),{chromium}=require('playwright');

function tentacle(){
  const rings=[[-.25,-2.15,.59],[-.22,-1.55,.57],[-.18,-.90,.53],[-.11,-.25,.48],
    [.01,.40,.43],[.23,1,.38],[.56,1.54,.30],[.92,2,.22]];
  const verts=rings.flatMap(([x,y,r])=>Array.from({length:4},(_,i)=>[x+(i&1?r:-r),y,i&2?r:-r]));
  const cells=rings.slice(1).map((_,i)=>Array.from({length:8},(_,j)=>
    4*(i+(j>>1&1))+(j&1)+2*(j>>2)));
  return {format:'esper.cage',version:1,mode:'face',active:0,selected:[[28,30,31,29]],model:{verts,cells,creases:{},blend:.2},
    workspace:{name:'Tentacle bend',preset:'curl',show:true,onSurface:true,grid:true,material:1,
      proportional:true,preserveVolume:true,falloffMode:'surface',falloffRadius:3.3,
      camera:{yaw:.18,pitch:.12,target:[.02,-.05,0],span:5.25}}};
}
async function main(){
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox','--disable-gpu']});
  try{
    const page=await browser.newPage({viewport:{width:1220,height:840}}),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(pathToFileURL(process.argv[2]||path.join(__dirname,'index.html')).href);
    const view=page.locator('#viewport'),pick=page.locator('#pick-pivot'),mark=page.locator('#rotation-pivot-mark');
    const hud=page.locator('#transform-hud'),amount=page.locator('#transform-amount');
    const button=(tool)=>page.locator('[data-tool="'+tool+'"]');
    await page.waitForSelector('#element:not(:empty)');
    await page.evaluate(()=>{
      const project=projectSurfaceCage,influence=Proportional.influence;
      projectSurfaceCage=(...args)=>{window.bendFrame=args[3];return project(...args);};
      Proportional.influence=(...args)=>{
        const result=influence(...args);if(result)window.bendWeights=Array.from(result.weights);
        return result;
      };
    });
    const initial=tentacle();
    async function open(doc){
      await page.locator('#project-input').setInputFiles({name:'Tentacle bend.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))});
      await page.waitForFunction(()=>document.querySelector('#status').textContent==='Opened Tentacle bend.esper.');
      await view.focus();
    }
    async function saved(){
      await page.click('#file-menu summary');
      const [file]=await Promise.all([page.waitForEvent('download'),page.click('#save-project')]);
      return JSON.parse(await fs.readFile(await file.path(),'utf8'));
    }
    const project=pt=>page.evaluate(p=>{
      const xy=window.bendFrame.project(p),r=document.querySelector('#viewport').getBoundingClientRect();
      return [r.x+xy[0],r.y+xy[1]];
    },pt);
    const center=async el=>{const b=await el.boundingBox();return [b.x+b.width/2,b.y+b.height/2];};
    async function capture(name){
      if(!process.argv[3])return;
      await fs.mkdir(process.argv[3],{recursive:true});
      await page.waitForFunction(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)))));
      await page.screenshot({path:path.join(process.argv[3],name+'.png')});
    }
    await open(initial);
    await page.waitForFunction(()=>window.bendFrame?.yaw===.18&&window.bendWeights?.length===32);
    const weights=await page.evaluate(()=>window.bendWeights);
    assert.ok(weights.slice(0,4).every(x=>x===0)&&weights.some(x=>x>0&&x<1));
    for(const [key,tool] of [['w','g'],['e','s'],['r','r']]){
      await page.keyboard.press(key);
      assert.equal(await button(tool).getAttribute('aria-pressed'),'true');
      assert.ok(await hud.isHidden());
    }
    assert.deepEqual((await saved()).model,initial.model,'switching tools should leave the lattice alone');
    await pick.click();const point=await project([-.22,-1.28,.39]);
    await page.mouse.move(...point);assert.ok(await mark.isVisible());
    await capture('pivot-pick');
    await page.mouse.click(...point);assert.equal(await pick.getAttribute('aria-pressed'),'false');
    const before=await saved(),pivot=before.workspace.rotationPivot;
    assert.ok(pivot&&pivot[1]<-1&&pivot[2]>.25,'pick should use the actual front skin at the base');
    assert.deepEqual(before.selected,initial.selected);assert.deepEqual(before.model,initial.model);
    const origin=await center(page.locator('#component-gizmo'));
    assert.ok(Math.hypot(origin[0]-point[0],origin[1]-point[1])<1.5,'the rotation rings must be centered on the picked surface');
    const screen=await view.boundingBox();
    await pick.click();await page.mouse.click(screen.x+screen.width*.80,screen.y+screen.height*.82);
    assert.equal(await pick.getAttribute('aria-pressed'),'true','empty space should keep the picker armed');
    await page.keyboard.press('Escape');assert.deepEqual((await saved()).workspace.rotationPivot,pivot);
    await page.keyboard.press('r');await page.keyboard.press('z');await amount.fill('-24');
    assert.equal(await amount.getAttribute('aria-invalid'),'false',await page.textContent('#status'));
    assert.deepEqual(await page.evaluate(()=>window.bendWeights),weights,'influence stays seeded at the tip');
    await capture('pivot-bend');
    await page.keyboard.press('Enter');const bent=await saved();
    const theta=-24*Math.PI/180;
    for(const i of initial.selected[0]){
      const [x,y,z]=initial.model.verts[i],dx=x-pivot[0],dy=y-pivot[1],v=bent.model.verts[i];
      const expected=[pivot[0]+dx*Math.cos(theta)-dy*Math.sin(theta),pivot[1]+dx*Math.sin(theta)+dy*Math.cos(theta),z];
      for(let k=0;k<3;k++)assert.ok(Math.abs(expected[k]-v[k])<2e-9,'full-weight tip must follow the picked hinge');
    }
    assert.deepEqual(bent.model.verts.slice(0,4),initial.model.verts.slice(0,4),'fixed controls at the base must stay put');
    assert.deepEqual(bent.selected,initial.selected);assert.deepEqual(bent.workspace.rotationPivot,pivot);
    await page.click('#undo');let current=await saved();assert.deepEqual(current.model,initial.model);assert.deepEqual(current.workspace.rotationPivot,pivot);
    await page.keyboard.press('r');await page.keyboard.press('z');await amount.fill('-9');await page.keyboard.press('Escape');
    current=await saved();assert.deepEqual(current.model,initial.model);assert.deepEqual(current.workspace.rotationPivot,pivot);
    const z=await center(page.locator('[data-gizmo-handle="Z"] .gizmo-letter'));
    const dx=z[0]-origin[0],dy=z[1]-origin[1],turn=10*Math.PI/180;
    await page.mouse.move(...z);await page.mouse.down();
    await page.mouse.move(origin[0]+dx*Math.cos(turn)-dy*Math.sin(turn),origin[1]+dx*Math.sin(turn)+dy*Math.cos(turn),{steps:6});
    assert.equal(await page.locator('#transform-hud [aria-pressed=true]').textContent(),'Z');
    const ringAngle=Number(await amount.getAttribute('placeholder'));
    assert.ok(Math.abs(ringAngle)>7&&Math.abs(ringAngle)<13);
    await page.mouse.up();current=await saved();
    const tip=initial.selected[0][0],offset=initial.model.verts[tip].map((v,i)=>v-pivot[i]),thetaRing=ringAngle*Math.PI/180;
    assert.ok(Math.abs(current.model.verts[tip][0]-(pivot[0]+offset[0]*Math.cos(thetaRing)-offset[1]*Math.sin(thetaRing)))<1e-5);
    await page.click('#undo');assert.deepEqual((await saved()).model,initial.model);
    // In Auto, Rotate reaches from the selected tip to the saved hinge. The
    // same selection still gets its ordinary local radius when we switch tools.
    await open({...before,workspace:{...before.workspace,falloffRadius:null}});
    const radius=page.locator('#falloff-radius');
    const autoRadius=async()=>Number((await radius.getAttribute('placeholder')).split('·').at(-1).trim());
    await page.keyboard.press('w');const localRadius=await autoRadius();
    await page.keyboard.press('r');const bendRadius=await autoRadius();
    assert.ok(localRadius>0&&bendRadius>2*localRadius,'Auto should include the span from tip to picked base');
    await page.keyboard.press('z');await amount.fill('-90');
    assert.equal(await amount.getAttribute('aria-invalid'),'false',await page.textContent('#status'));
    await page.keyboard.press('Enter');const autoBent=await saved();
    assert.equal(autoBent.workspace.falloffRadius,null);
    assert.deepEqual(autoBent.workspace.rotationPivot,pivot);
    for(const i of before.selected[0]){
      const [x,y,z]=before.model.verts[i];
      const q=autoBent.model.verts[i];
      assert.ok(Math.hypot(q[0]-pivot[0]-(y-pivot[1]),q[1]-pivot[1]+(x-pivot[0]),q[2]-z)<1e-8);
    }
    await page.click('#undo');assert.deepEqual((await saved()).model,initial.model);
    await page.click('#clear-pivot');assert.equal(await autoRadius(),localRadius);
    await open(before);
    assert.equal(await radius.inputValue(),'3.3','a saved explicit radius always takes precedence');
    assert.ok(await mark.isVisible());
    await page.click('#clear-pivot');assert.ok(await mark.isHidden());
    assert.equal((await saved()).workspace.rotationPivot,undefined);
    await open(before);await page.selectOption('#preset','box');assert.ok(await mark.isHidden());
    await page.click('#undo');assert.deepEqual((await saved()).workspace.rotationPivot,pivot);
    // Pick the visible point beneath the Move center. The marker and center
    // now coincide, so the free handle must receive the actual mouse drag.
    await page.keyboard.press('w');
    const free=await center(page.locator('[data-gizmo-handle="free"] .gizmo-center'));
    await pick.click();await page.mouse.click(...free);assert.equal(await pick.getAttribute('aria-pressed'),'false');
    await page.keyboard.press('w');const markerCenter=await center(mark);
    assert.ok(Math.hypot(markerCenter[0]-free[0],markerCenter[1]-free[1])<1.5);
    assert.equal(await page.evaluate(([x,y])=>document.elementFromPoint(x,y)?.closest('[data-gizmo-handle]')?.dataset.gizmoHandle,free),'free');
    await page.mouse.move(...free);await page.mouse.down();await page.mouse.move(free[0]+9,free[1]-4,{steps:4});await page.mouse.up();
    assert.notDeepEqual((await saved()).model.verts,initial.model.verts);
    await page.click('#undo');assert.deepEqual((await saved()).model,initial.model);
    assert.deepEqual(errors,[]);
    console.log('Picked base bend passed W/E/R, exact Rotate, heat-map weights, fixed endpoints, cancellation, Undo, document switching and project round trip.');
  }finally{await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
