// Drive actual pointer capture, the modifier, history and portable projects.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path');
const {pathToFileURL}=require('node:url'),{chromium}=require('playwright');
(async()=>{
  const b=await chromium.launch({executablePath:process.env.CHROME_BIN});
  try{
    const p=await b.newPage({viewport:{width:1230,height:840},hasTouch:true}),errors=[];
    p.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
    p.setDefaultTimeout(8000);
    await p.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
    await p.waitForSelector('#element:not(:empty)');
    const frame=()=>p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    const click=id=>p.click('#'+id),view=p.locator('#viewport');
    const save=async()=>{
      const [f]=await Promise.all([p.waitForEvent('download'),p.keyboard.press('Control+s')]);
      return JSON.parse(await fs.readFile(await f.path(),'utf8'));
    };
    await p.selectOption('#preset','box');
    const base=await save(),box=base.model;
    const doc={...base,mode:'face',active:0,selected:[[8,10,11,9]],
      workspace:{...base.workspace,camera:{target:[0,0,0],yaw:0,pitch:0,span:3.4},show:false,proportional:false},
      model:{...box,pins:[4,12],verts:box.verts.concat(box.verts.map(([x,y,z])=>[x,y,z-2])),
        cells:box.cells.concat(box.cells.map(c=>c.map(i=>i+8)))}};
    async function open(doc,name){
      await p.locator('#project-input').setInputFiles({name:name+'.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))});
      await p.waitForFunction(n=>document.getElementById('status').textContent==='Opened '+n+'.esper.',name);
      await frame();
    }
    const active=()=>p.getAttribute('#surface-grab','aria-pressed');
    const hint=()=>p.textContent('#grab-hint');
    const screenshot=async name=>{if(process.argv[2])await p.screenshot({path:path.join(process.argv[2],name+'.png')});};
    await open(doc,'Layered');
    const v=await view.boundingBox(),x=v.x+v.width/2,y=v.y+v.height/2;
    const at=()=>p.mouse.move(x,y),pull=async()=>{await at();await p.mouse.down();await p.mouse.move(x+51,y-14,{steps:4});};
    await at();await p.keyboard.down('d');
    assert.equal(await active(),'true');
    await screenshot('grab-ready');
    await pull();
    const before=await hint();
    await p.mouse.wheel(0,-180);await frame();
    assert.notEqual(await hint(),before);
    await screenshot('grab-pull');
    await p.keyboard.up('d');assert.equal(await active(),'true','release D before mouse up');
    await p.mouse.up();await frame();assert.equal(await active(),'false');
    const moved=await save();
    assert.equal(moved.workspace.show,false);
    assert.equal(moved.workspace.proportional,false);
    assert.deepEqual(moved.selected,doc.selected);
    assert.deepEqual(moved.model.verts[4],doc.model.verts[4]);
    assert.notDeepEqual(moved.model.verts.slice(0,8),doc.model.verts.slice(0,8));
    assert.deepEqual(moved.model.verts.slice(8),doc.model.verts.slice(8));
    await p.keyboard.press('Control+z');
    assert.deepEqual((await save()).model.verts,doc.model.verts);
    await p.keyboard.press('Control+Shift+z');assert.deepEqual((await save()).model,moved.model);
    await p.keyboard.press('Control+z');
    await click('surface-grab');await pull();await p.keyboard.press('Escape');await p.mouse.up();
    assert.equal(await active(),'true');
    assert.deepEqual((await save()).model.verts,doc.model.verts);
    await p.click('#falloff-mode label:has(input[value=volume])');
    await p.fill('#falloff-radius','5');await p.press('#falloff-radius','Enter');
    await pull();await p.mouse.up();
    const through=await save();
    assert.notDeepEqual(through.model.verts.slice(8),doc.model.verts.slice(8));
    assert.deepEqual(through.model.verts[12],doc.model.verts[12]);
    await p.keyboard.press('Escape');assert.equal(await active(),'false');
    const blend=structuredClone(doc);
    blend.model.verts=box.verts.map(([x,y,z])=>[x-.32,y,z]).concat(box.verts.map(([x,y,z])=>[x+.32,y,z]));
    delete blend.model.pins;blend.model.blend=.26;
    await open(blend,'Fusion');
    await click('surface-grab');await at();await frame();
    const first=await hint();
    assert.match(first,/Branch 1 \/ 2/);
    await screenshot('grab-blend');
    await p.keyboard.press('Tab');
    assert.match(await hint(),/Branch 2 \/ 2/);
    await screenshot('grab-branch');
    await pull();await p.mouse.up();
    const second=await save();
    await p.keyboard.press('Control+z');await frame();
    await at();await frame();
    await pull();await p.mouse.up();
    const front=await save();
    function movedIsland(m){
      const delta=m.model.verts.map((q,i)=>q.some((v,j)=>v!==blend.model.verts[i][j]));
      assert.notEqual(delta.slice(0,8).some(Boolean),delta.slice(8).some(Boolean));
      return delta.slice(0,8).some(Boolean);
    }
    assert.notEqual(movedIsland(front),movedIsland(second),'Tab pulls the other branch');
    await p.keyboard.press('Control+z');await frame();
    await p.touchscreen.tap(x,y);await frame();
    assert.match(await hint(),/Branch 2 \/ 2/);
    await p.touchscreen.tap(x,y);await frame();
    assert.match(await hint(),/Branch 1 \/ 2/);
    // Tab can arrive before the queued pen hover is painted. Branch selection
    // must use the final position, and survive the next animation frame.
    await p.mouse.move(v.x+12,v.y+v.height-12);await frame();
    assert.doesNotMatch(await hint(),/Branch/);
    const immediate=await view.evaluate((el,[x,y])=>{
      for(let i=0;i<120;i++)el.dispatchEvent(new PointerEvent('pointermove',{
        pointerId:4,pointerType:'pen',isPrimary:true,bubbles:true,clientX:x+(i-119)*.25,clientY:y
      }));
      el.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',code:'Tab',bubbles:true,cancelable:true}));
      return document.querySelector('#grab-hint').textContent;
    },[x,y]);
    assert.match(immediate,/Branch 2 \/ 2/);
    await frame();assert.equal(await hint(),immediate);
    assert.deepEqual((await save()).model.verts,blend.model.verts);
    assert.deepEqual(errors,[]);
    console.log('Surface Grab passed hidden cage, held D, wheel, pins, Surface vs Volume, cancellation, history and branch switching.');
  }finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
