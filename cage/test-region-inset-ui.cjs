// Exercise the public editing controls in the offline Chrome preview.
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {pathToFileURL}=require('node:url');
const {chromium}=require('playwright');
async function main(){
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,
    headless:true,args:['--no-sandbox','--disable-gpu']});
  try{
    const page=await browser.newPage({viewport:{width:1120,height:810}});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.goto(pathToFileURL(process.argv[2]||path.join(__dirname,'index.html')).href);
    await page.selectOption('#preset','box');
    await page.click('#on-surface');
    const points=await page.evaluate(()=>{
      const v=document.querySelector('#viewport').getBoundingClientRect(),k=v.height/3.4;
      function pixel([x,y,z]){
        return [v.x+v.width/2+k*(x*Math.cos(.55)-z*Math.sin(.55)),
          v.y+v.height/2-k*(-x*Math.sin(.55)*Math.sin(.32)+y*Math.cos(.32)-z*Math.cos(.55)*Math.sin(.32))];
      }
      return {cut:pixel([0,.72,.72]),faces:[pixel([-.36,0,.72]),pixel([.36,0,.72])]};
    });
    await page.click('[data-mode=edge]');await page.mouse.click(...points.cut);await page.click('#split');
    await page.click('[data-mode=face]');await page.mouse.click(...points.faces[0]);
    await page.keyboard.down('Shift');await page.mouse.click(...points.faces[1]);await page.keyboard.up('Shift');
    const count=()=>page.textContent('#cells'),element=()=>page.textContent('#element');
    assert.equal(await count(),'2 cells');const roots=await element();assert.match(roots,/^2 faces/);
    await page.waitForFunction(()=>{const c=document.querySelector('#solid'),v=document.querySelector('#viewport');
      return c.width===Math.round(v.clientWidth*Math.min(1,1080/Math.max(v.clientWidth,v.clientHeight)));});
    async function capture(name){
      if(!process.argv[3])return;
      fs.mkdirSync(process.argv[3],{recursive:true});
      await page.waitForFunction(()=>{const c=document.querySelector('#solid'),v=document.querySelector('#viewport');
        return c.width===Math.round(v.clientWidth*Math.min(1,1080/Math.max(v.clientWidth,v.clientHeight)));});
      await page.mouse.move(1100,790);await page.locator('#viewport').screenshot({path:path.join(process.argv[3],name+'.png')});
      if(name.startsWith('concave-')){
        await page.locator('#file-menu summary').click();
        const download=page.waitForEvent('download');await page.click('#save-project');
        await (await download).saveAs(path.join(process.argv[3],name+'.esper'));
      }
    }
    await page.click('#on-surface');
    await capture('region-inset-before');
    const pixels=()=>page.locator('#solid').evaluate(c=>c.toDataURL());
    const before=await pixels();
    await page.keyboard.press('i');
    assert.equal(await count(),'10 cells',await page.textContent('#status'));
    const caps=await element();assert.match(caps,/^2 faces/);assert.notEqual(roots,caps);
    assert.equal(await pixels(),before,'inset keeps the complete rendered field unchanged');
    const slider=page.locator('#inset-amount');
    for(const width of ['15','75','36']){
      await slider.fill(width);assert.equal(await page.textContent('#inset-value'),width+'%');
      assert.equal(await element(),caps);assert.equal(await count(),'10 cells');assert.equal(await pixels(),before);
    }
    await capture('region-inset-after');
    await page.locator('#fit').focus();await page.keyboard.press('g');await page.keyboard.press('z');
    await page.keyboard.type('.32');await page.keyboard.press('Enter');
    assert.equal(await page.locator('#transform-hud').isVisible(),false);
    await capture('region-inset-pulled');
    await page.waitForFunction(()=>document.querySelector('#solid').width===document.querySelector('#viewport').clientWidth);
    const stroke=await page.evaluate(()=>{
      const solid=document.querySelector('#solid'),overlay=document.querySelector('#overlay');
      const alpha=solid.getContext('2d').getImageData(0,0,solid.width,solid.height).data;
      const cage=overlay.getContext('2d').getImageData(0,0,overlay.width,overlay.height).data;
      let visible=0,outside=0;
      for(let i=0;i<cage.length;i+=4){
        // The pale unselected curves are distinct from the green cap handles.
        if(cage[i]<195||cage[i]>219||cage[i+1]<225||cage[i+2]<214||cage[i+3]<60)continue;
        visible++;
        if(alpha[i+3]<15)outside++;
      }
      return {visible,outside};
    });
    assert.ok(stroke.visible>100,'visible cage curves remain on the pulled region');
    assert.equal(stroke.outside,0,'curves ending at the pulled silhouette stay inside the solid');
    await page.click('#undo');assert.equal(await count(),'10 cells');assert.equal(await element(),caps);
    await page.click('#undo');assert.equal(await count(),'2 cells');assert.equal(await element(),roots);
    await page.click('#redo');assert.equal(await count(),'10 cells');assert.equal(await element(),caps);
    assert.equal(await slider.inputValue(),'36');assert.equal(await slider.isVisible(),true);
    await slider.fill('30');await page.click('#extrude');assert.equal(await count(),'12 cells',await page.textContent('#status'));
    assert.match(await element(),/^2 faces/);
    await page.click('#undo');assert.equal(await count(),'10 cells');assert.equal(await element(),caps);
    assert.equal(await slider.inputValue(),'30');
    await page.click('#undo');assert.equal(await count(),'2 cells');
    await page.click('#inset');assert.equal(await count(),'10 cells');assert.equal(await element(),caps);
    await page.click('#undo');await page.locator('#selection-menu summary').click();
    await page.locator('[data-select=all]').click();const closed=await element();
    await page.click('#inset');assert.match(await page.textContent('#status'),/perimeter/);
    assert.equal(await count(),'2 cells');assert.equal(await element(),closed);
    // Cut a 2×2 grid and select three of its four front faces through the
    // viewport. The concave corner is shared by all three resulting caps.
    await page.selectOption('#preset','box');
    if(await page.getAttribute('#on-surface','aria-pressed')==='true')await page.click('#on-surface');
    const l=await page.evaluate(()=>{
      const v=document.querySelector('#viewport').getBoundingClientRect(),k=v.height/3.4;
      function front(x,y){
        return [v.x+v.width/2+k*(x*Math.cos(.55)-.72*Math.sin(.55)),
          v.y+v.height/2-k*(-x*Math.sin(.55)*Math.sin(.32)+y*Math.cos(.32)-.72*Math.cos(.55)*Math.sin(.32))];
      }
      return {cuts:[front(0,.72),front(.72,0)],faces:[front(-.36,-.36),front(-.36,.36),front(.36,-.36)]};
    });
    for(const point of l.cuts){await page.click('[data-mode=edge]');await page.mouse.click(...point);await page.click('#split');}
    assert.equal(await count(),'4 cells',await page.textContent('#status'));
    await page.click('[data-mode=face]');await page.mouse.click(...l.faces[0]);await page.keyboard.down('Shift');
    for(const point of l.faces.slice(1))await page.mouse.click(...point);
    await page.keyboard.up('Shift');const region=await element();assert.match(region,/^3 faces/);
    await page.click('#on-surface');await page.keyboard.press('Numpad1');
    const view=await page.locator('#viewport').boundingBox();
    await page.mouse.move(view.x+.75*view.width,view.y+.7*view.height);
    await page.mouse.down();await page.mouse.move(view.x+.75*view.width-18,view.y+.7*view.height+10);await page.mouse.up();
    await page.mouse.move(view.x+view.width/2,view.y+view.height/2);await page.mouse.wheel(0,-220);
    await page.waitForFunction(()=>{const c=document.querySelector('#solid'),v=document.querySelector('#viewport');
      return c.width===Math.round(v.clientWidth*Math.min(1,1080/Math.max(v.clientWidth,v.clientHeight)));});
    await capture('concave-inset-before');const original=await pixels();
    await page.keyboard.press('i');const insetL=await element();
    assert.match(insetL,/^3 faces/);assert.equal(await count(),'15 cells',await page.textContent('#status'));
    for(const width of ['15','75','35']){
      await slider.fill(width);assert.equal(await page.textContent('#inset-value'),width+'%');
      assert.equal(await pixels(),original);assert.equal(await element(),insetL);
    }
    await capture('concave-inset-after');
    await page.click('#extrude');assert.equal(await count(),'18 cells',await page.textContent('#status'));
    assert.match(await element(),/^3 faces/);await capture('concave-inset-extruded');
    await page.click('#undo');assert.equal(await count(),'15 cells');assert.equal(await element(),insetL);
    await page.click('#undo');assert.equal(await count(),'4 cells');assert.equal(await element(),region);
    await page.click('#redo');assert.equal(await count(),'15 cells');assert.equal(await element(),insetL);
    await page.click('#redo');assert.equal(await count(),'18 cells');
    assert.deepEqual(errors,[]);
    console.log('Passed Shift-selection, I and Inset, unchanged pixels, width at both limits, one-step undo, redo, cap extrusion, closed-region rejection and the 4→15→18 cell L inset/extrusion in Chrome.');
  }finally{await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
