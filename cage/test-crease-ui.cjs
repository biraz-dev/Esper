const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path');
const {pathToFileURL}=require('node:url');

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
  try{
    const p=await browser.newPage({viewport:{width:1150,height:780}}),errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    await p.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
    await p.waitForSelector('#element:not(:empty)');
    const original=await p.evaluate(()=>{
      const m=Cage.box(),top=Cage.topology(m),selected=top.edges.slice(0,4);
      selected.forEach((edge,i)=>m.creases[Cage.key(edge.ids)]=[.01,.26,.47,.95][i]);
      const w={preset:'box',show:true,onSurface:true,material:1,camera:{target:[0,0,0],pitch:.3,yaw:.5,span:3.4}};
      return CageProject.write(m,w,'edge',selected,selected[1]);
    });
    await p.locator('#project-input').setInputFiles({name:'Creases.esper',mimeType:'application/json',buffer:Buffer.from(original)});
    await p.waitForFunction(()=>document.querySelector('#cw').textContent==='Mixed');
    const keys=Object.keys(JSON.parse(original).model.creases),initial=[.01,.26,.47,.95];
    async function read(){
      await p.click('#file-menu summary');
      const [f]=await Promise.all([p.waitForEvent('download'),p.click('#save-project')]);
      const doc=JSON.parse(await fs.readFile(await f.path(),'utf8'));
      assert.deepEqual(doc.selected,JSON.parse(original).selected);
      return keys.map(k=>Number((doc.model.creases[k]||0).toFixed(8)));
    }
    const field=p.locator('#transform-amount'),hud=p.locator('#transform-hud');
    await p.mouse.move(250,250);await p.keyboard.press('Shift+e');assert.ok(await hud.isVisible());
    assert.equal(await p.locator('#transform-hud [data-axis]:visible').count(),0);
    await p.mouse.move(286,250,{steps:4});await p.mouse.click(286,250);
    assert.deepEqual(await read(),[.21,.46,.67,1],'mouse offsets each weight and clamps at one');
    await p.click('#undo');assert.deepEqual(await read(),initial);
    await p.click('#cw');assert.equal(await field.evaluate(el=>el===document.activeElement),true);
    await field.fill('.33333');await p.keyboard.press('Enter');
    assert.deepEqual(await read(),Array(4).fill(.33333));assert.equal(await p.textContent('#cw'),'0.33');
    await p.click('#undo');assert.deepEqual(await read(),initial);await p.click('#redo');
    await p.click('#cw');await field.fill('.72');await field.fill('2');await p.keyboard.press('Enter');
    assert.equal(await field.getAttribute('aria-invalid'),'true');assert.ok(await hud.isVisible());
    await p.keyboard.press('Escape');assert.deepEqual(await read(),Array(4).fill(.33333));
    await p.click('#cw');await field.fill('0');await p.keyboard.press('Enter');
    assert.deepEqual(await read(),Array(4).fill(0));
    assert.deepEqual(errors,[]);
    console.log('Viewport crease offsets, mixed-edge clamping, absolute precision, reset, invalid entry, undo/redo and cancellation passed.');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
