// Run after building the editor. Requires Playwright and a Chromium browser.
// Optional arguments: standalone HTML path, screenshot directory.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require('playwright');

async function main(){
  const browser=await chromium.launch({
    executablePath:process.env.CHROME_BIN||undefined,
    headless:true,args:['--no-sandbox','--disable-gpu'],
  });
  try{
    const page=await browser.newPage({viewport:{width:1120,height:810}});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.goto(pathToFileURL(process.argv[2]||path.join(__dirname,'index.html')).href);
    const field=page.locator('#extrude-distance'),range=page.locator('#extrude-range');
    const arrow=page.locator('#extrude-handle'),cells=page.locator('#cells'),element=page.locator('#element');
    async function numeric(v){await field.fill(String(v));await field.press('Enter');}
    const distance=async()=>Number(await field.inputValue());
    async function settled(){
      await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
      await page.waitForFunction(()=>{const c=document.querySelector('#solid'),v=document.querySelector('#viewport');
        return c.width===Math.round(v.clientWidth*Math.min(1,1080/Math.max(v.clientWidth,v.clientHeight)));});
    }
    async function shot(name){
      if(process.argv[3]){
        fs.mkdirSync(process.argv[3],{recursive:true});await settled();
        await page.screenshot({path:path.join(process.argv[3],name+'.png')});
      }
    }
    async function state(){await settled();return page.locator('#solid').evaluate(c=>{
      const pixels=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
      let hash=2166136261;
      for(let i=0;i<pixels.length;i+=4)hash=Math.imul(hash^pixels[i],16777619);
      return hash;
    });}
    await page.selectOption('#preset','box');
    await page.click('#on-surface');
    const picks=await page.evaluate(()=>{
      const m=Cage.box(),v=document.querySelector('#viewport').getBoundingClientRect(),k=v.height/3.4;
      function project(ids){
        const [x,y,z]=Cage.mean(ids.map(id=>m.verts[id]));
        return [v.x+v.width/2+k*(x*Math.cos(.55)-z*Math.sin(.55)),
          v.y+v.height/2-k*(-x*Math.sin(.55)*Math.sin(.32)+y*Math.cos(.32)-z*Math.cos(.55)*Math.sin(.32))];
      }
      const cuts=[];
      for(const ids of [[6,7],[5,7]]){cuts.push(project(ids));Cage.split(m,{ids});}
      const faces=Cage.topology(m).surface.filter(f=>f.fi===5);
      const diagonal=faces.find(f=>f.ids.filter(id=>faces[0].ids.includes(id)).length===1);
      return {cuts,faces:[project(faces[0].ids),project(diagonal.ids)]};
    });
    for(const pt of picks.cuts){
      await page.click('[data-mode=edge]');await page.mouse.click(...pt);await page.click('#split');
    }
    assert.equal(await cells.textContent(),'4 cells');
    await page.click('[data-mode=face]');await page.mouse.click(...picks.faces[0]);
    await page.keyboard.down('Shift');await page.mouse.click(...picks.faces[1]);await page.keyboard.up('Shift');
    assert.match(await element.textContent(),/^2 faces/);
    const roots=await element.textContent();
    await page.keyboard.press('Shift+e');assert.equal(await cells.textContent(),'6 cells',await page.textContent('#status'));
    const caps=await element.textContent(),initial=await distance();
    assert.match(caps,/^2 faces/);assert.notEqual(caps,roots);
    const initialShape=await state();
    await numeric(1.375);const editedShape=await state();
    assert.equal(await distance(),1.375);assert.notEqual(editedShape,initialShape);
    await numeric(.0001);assert.equal(await distance(),1.375);
    assert.match(await page.textContent('#status'),/fold|flatten|collapse|invert/i);
    assert.equal(await state(),editedShape);
    await page.click('#undo');assert.equal(await distance(),initial);assert.equal(await state(),initialShape);
    await page.click('#redo');assert.equal(await distance(),1.375);assert.equal(await state(),editedShape);
    const r=await range.boundingBox();
    await page.mouse.move(r.x+r.width*.45,r.y+r.height/2);await page.mouse.down();
    await page.mouse.move(r.x+r.width*.63,r.y+r.height/2,{steps:7});await page.mouse.up();
    assert.notEqual(await distance(),1.375);await page.click('#undo');assert.equal(await distance(),1.375);
    const axis=await arrow.evaluate(el=>{
      const angle=parseFloat(el.style.getPropertyValue('--angle'));
      return [Math.cos(angle),Math.sin(angle)];
    });
    const h=await arrow.boundingBox(),cx=h.x+h.width/2,cy=h.y+h.height/2;
    await page.mouse.move(cx,cy);await page.mouse.down();
    await page.mouse.move(cx+25*axis[0],cy+25*axis[1],{steps:5});await page.mouse.up();
    assert.ok(await distance()>1.40);
    await page.click('#undo');assert.equal(await distance(),1.375);assert.equal(await element.textContent(),caps);
    await page.click('#on-surface');await page.click('#fit');await shot('diagonal-extrusion');
    await page.keyboard.press('Shift+e');assert.equal(await cells.textContent(),'8 cells');
    await page.click('#undo');assert.equal(await cells.textContent(),'6 cells');
    assert.equal(await distance(),1.375);assert.equal(await element.textContent(),caps);
    await page.click('#undo');assert.equal(await distance(),initial);
    await page.click('#undo');assert.equal(await cells.textContent(),'4 cells');
    assert.equal(await element.textContent(),roots);assert.equal(await field.isVisible(),false);
    await page.selectOption('#preset','curl');await page.click('#extrude');
    await numeric(1.16);assert.equal(await cells.textContent(),'10 cells');assert.equal(await distance(),1.16);
    await page.click('#fit');await shot('tentacle-extrusion');
    assert.deepEqual(errors,[]);
    console.log('Passed diagonal region, exact and invalid distances, viewport and slider gestures, repeat extrusion, undo and redo.');
  }finally{await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
