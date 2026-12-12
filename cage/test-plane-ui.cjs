const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {pathToFileURL}=require('node:url'),{chromium}=require('playwright');

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
  try{
    const p=await browser.newPage({viewport:{width:1160,height:820}}),errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    await p.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
    await p.waitForSelector('#element:not(:empty)');
    await p.evaluate(()=>{
      const pack=Cage.pack,axes=ComponentOrientation.calculate;
      Cage.pack=m=>{window.edit=structuredClone(m.verts);return pack(m);};
      ComponentOrientation.calculate=(...args)=>window.axes=axes(...args);
    });
    const verts=()=>p.evaluate(()=>window.edit),key=k=>p.keyboard.press(k);
    const close=(actual,expected,epsilon=1e-12)=>assert.ok(Math.abs(actual-expected)<epsilon,actual+' != '+expected);
    async function enter(text){await p.locator('#transform-amount').fill(text);await key('Enter');}
    async function rollback(base){await p.click('#undo');assert.deepEqual(await verts(),base);}
    function translation(base,end,delta,selected=[4,5,6,7]){
      base.forEach((pt,i)=>pt.forEach((v,k)=>close(end[i][k],v+(selected.includes(i)?delta[k]:0))));
    }
    await p.selectOption('#preset','box');const base=await verts();await p.click('#on-surface');
    await key('g');await key('Shift+z');assert.equal(await p.locator('#transform-hud [aria-pressed=true]').innerText(),'XY');
    for(const k of ['0','.','1',',','-','0','.','0','6'])await key(k);
    await key('Enter');translation(base,await verts(),[.1,-.06,0]);await rollback(base);
    await key('s');await p.selectOption('#transform-constraint','plane');await enter('1.125');
    const enlarged=await verts();for(let i=0;i<8;i++)for(let j=0;j<3;j++)close(enlarged[i][j],i<4||j===2?base[i][j]:base[i][j]*1.125);
    await rollback(base);
    await key('g');await key('Shift+x');await p.locator('#transform-amount').fill('0.2,,3');
    assert.equal(await p.locator('#transform-apply').isEnabled(),false);await key('Escape');assert.deepEqual(await verts(),base);
    for(const activation of ['Enter','Space']){
      await p.locator('#viewport').focus();await key('g');await key('Tab');
      assert.equal(await p.locator('#transform-constraint').evaluate(e=>e===document.activeElement),true);
      await p.selectOption('#transform-constraint','plane');await p.locator('#transform-amount').fill('.07, -.04');
      await p.locator('#transform-cancel').focus();await key(activation);assert.deepEqual(await verts(),base);
      assert.equal(await p.locator('#transform-hud').isHidden(),true);
    }
    await p.locator('#viewport').focus();await key('g');await key('Shift+z');await p.locator('#transform-amount').fill('.07, -.04');
    await p.locator('#transform-constraint').focus();await key('Escape');assert.deepEqual(await verts(),base);
    await p.click('[data-tool=g]');await p.waitForSelector('[data-gizmo-handle=XY] .gizmo-plane');
    const face=await p.locator('[data-gizmo-handle=XY] .gizmo-plane').boundingBox();
    const x=face.x+face.width/2,y=face.y+face.height/2;
    assert.equal(await p.evaluate(([x,y])=>document.elementFromPoint(x,y).closest('[data-gizmo-handle]')?.dataset.gizmoHandle,[x,y]),'XY');
    await p.mouse.move(x,y);await p.mouse.down();await p.mouse.move(x+22,y-11,{steps:3});await p.mouse.up();
    const moved=await verts(),delta=moved[4].map((v,j)=>v-base[4][j]);
    close(delta[2],0);assert.ok(Math.abs(delta[0])>.01&&Math.abs(delta[1])>.01);translation(base,moved,delta);await rollback(base);
    await p.click('#file-menu summary');
    await Promise.all([p.waitForEvent('download'),p.click('#save-project')]);
    await p.mouse.move(x,y);await p.mouse.down();await p.mouse.move(x+21,y-9);
    await key('Escape');await p.mouse.up();assert.deepEqual(await verts(),base,'Escape after File > Save cancels the captured drag');
    // At exact grazing incidence only Y on the YZ plane projects onto screen.
    await key('Numpad1');await p.mouse.move(440,350);await key('g');await key('Shift+x');
    await p.mouse.move(460,331);await key('Enter');const grazing=await verts();
    close(grazing[4][0],base[4][0]);close(grazing[4][2],base[4][2]);assert.ok(grazing[4][1]>base[4][1]);await rollback(base);
    const oblique=await fs.readFile(path.join(__dirname,'review/orientation-oblique.esper'));
    for(const [yaw,pitch] of [[.78,-.60],[-.78,.60],[-.78,-.60]]){
      const fixture=JSON.parse(oblique),name='projection-'+yaw+'-'+pitch;
      Object.assign(fixture.workspace.camera,{yaw,pitch});fixture.workspace.orientation='world';
      await p.locator('#project-input').setInputFiles({name:name+'.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(fixture))});
      await p.waitForFunction(name=>document.getElementById('document-name').textContent===name,name);
      await p.click('[data-tool=g]');await p.waitForSelector('.gizmo-plane');
      const grips=await p.locator('.gizmo-plane').evaluateAll(paths=>paths.map(path=>{
        const r=path.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
        return [path.parentElement.dataset.gizmoHandle,hit?.closest('[data-gizmo-handle]')?.dataset.gizmoHandle];
      }));
      assert.ok(grips.length>1);
      for(const [visible,picked] of grips)assert.equal(picked,visible,'visible plane center at '+name);
    }
    await p.locator('#project-input').setInputFiles({name:'oblique.esper',mimeType:'application/json',buffer:oblique});
    await p.waitForFunction(()=>document.getElementById('document-name').textContent==='oblique');
    const doc=JSON.parse(oblique),ids=doc.selected[doc.active],before=doc.model.verts;
    await p.selectOption('#orientation','normal');await p.click('[data-tool=g]');await p.waitForFunction(()=>!!window.axes);
    await key('g');await key('Shift+z');const [u,v,n]=await p.evaluate(()=>window.axes);
    await enter('.072, -.037');const offset=u.map((a,j)=>.072*a-.037*v[j]);
    close(offset.reduce((s,a,j)=>s+a*n[j],0),0);translation(before,await verts(),offset,ids);await rollback(before);
    await p.setViewportSize({width:320,height:740});await key('s');await key('Shift+y');
    const fits=await p.locator('#transform-hud').evaluate(el=>[...el.children].filter(e=>!e.hidden).every(e=>{const r=e.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth;}));
    assert.equal(fits,true);await key('Escape');await key('o');
    assert.ok(await p.locator('#falloff-radius').isVisible());
    assert.ok(await p.locator('#material').evaluate(el=>el.getBoundingClientRect().right<=innerWidth),'shading fits beside proportional controls');
    assert.deepEqual(errors,[]);
    console.log('Plane grips, exact two-axis moves, planar scale, grazing views, surface tangent axes, narrow layout, cancellation and undo passed.');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
