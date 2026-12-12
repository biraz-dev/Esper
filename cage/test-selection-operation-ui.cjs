const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {pathToFileURL}=require('node:url'),{chromium}=require('playwright');
const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'review/concave-inset-before.esper')));
const url=pathToFileURL(path.join(__dirname,'index.html')).href;
const output=process.argv[2];
if(output)fs.mkdirSync(output,{recursive:true});
const sig=items=>items.map(ids=>ids.slice().sort((a,b)=>a-b).join('/')).sort();
async function exercise(browser,pointer,width,height){
  const context=await browser.newContext({viewport:{width,height},hasTouch:true,isMobile:width<=580});
  try{
    const page=await context.newPage(),cdp=await context.newCDPSession(page),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(url);
    await page.waitForSelector('#element:not(:empty)');
    await page.evaluate(()=>{
      window.pointers=new Set();
      document.addEventListener('pointerdown',e=>{if(e.isTrusted)window.pointers.add(e.pointerType);},true);
      const original=URL.createObjectURL;
      URL.createObjectURL=blob=>{window.saved=blob;return original.call(URL,blob);};
      HTMLAnchorElement.prototype.click=()=>{};
    });
    const doc=structuredClone(fixture);
    doc.workspace.camera={yaw:0,pitch:0,span:2.85,target:[0,0,0]};
    doc.selected=[];doc.active=-1;
    await page.locator('#project-input').setInputFiles({name:'Region.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))});
    await page.waitForFunction(()=>document.querySelector('#document-name').textContent==='Region');
    const saved=()=>page.evaluate(async()=>{
      document.querySelector('#save-project').click();return JSON.parse(await window.saved.text());
    });
    const touch=(type,points)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:points.map(([x,y],i)=>({x,y,id:i+1}))});
    const pen=(type,[x,y])=>cdp.send('Input.dispatchMouseEvent',{type,x,y,pointerType:'pen',
      button:type==='mouseMoved'?'none':'left',buttons:type==='mouseReleased'?0:1,clickCount:type==='mouseMoved'?0:1});
    async function down(p){if(pointer==='touch')await touch('touchStart',[p]);else await pen('mousePressed',p);}
    async function move(p){if(pointer==='touch')await touch('touchMove',[p]);else await pen('mouseMoved',p);}
    async function up(p){if(pointer==='touch')await touch('touchEnd',[]);else await pen('mouseReleased',p);}
    async function tap(p){await down(p);await up(p);}
    async function button(selector){
      const el=page.locator(selector);await el.scrollIntoViewIfNeeded();
      const r=await el.boundingBox();await tap([r.x+r.width/2,r.y+r.height/2]);
    }
    async function operation(op){
      await button('.selection-operation label:has([value='+op+'])');
      assert.ok(await page.locator('[name=selection-operation][value='+op+']').isChecked(),op);
    }
    async function point(x,y){
      await page.evaluate(()=>window.scrollTo(0,0));
      const r=await page.locator('#viewport').boundingBox();
      return [Math.round(r.x+r.width/2+r.height*x/doc.workspace.camera.span),
        Math.round(r.y+r.height/2-r.height*y/doc.workspace.camera.span)];
    }
    async function tapFace(i){const [x,y]=[[-.29,-.29],[-.29,.29],[.29,-.29],[.29,.29]][i];await tap(await point(x,y));}
    const element=()=>page.locator('#element').innerText();
    async function count(n){assert.equal(await page.locator('#cells').innerText(),n+' cells',await page.locator('#status').innerText());}
    async function picture(name){
      if(!output)return;
      await page.evaluate(()=>window.scrollTo(0,0));
      await page.waitForFunction(()=>document.querySelector('#solid').width>=document.querySelector('#viewport').clientWidth*.95);
      await page.screenshot({path:path.join(output,width+'-'+pointer+'-'+name+'.png')});
    }
    assert.ok(await page.getByRole('radio',{name:'Replace',exact:true}).isChecked());
    await tapFace(0);
    async function tapBackground(){
      await page.evaluate(()=>window.scrollTo(0,0));
      const r=await page.locator('#viewport').boundingBox();
      await tap([Math.round(r.x+r.width*.5),Math.round(r.y+r.height*.91)]);
    }
    await operation('add');await tapBackground();assert.equal((await saved()).selected.length,1,'additive background tap preserves selection');
    await operation('replace');await tapBackground();assert.equal((await saved()).selected.length,0,'background tap clears selection on release');
    await tapFace(0);await operation('add');await tapFace(1);await tapFace(2);
    let selected=await saved();assert.deepEqual(sig(selected.selected),sig(fixture.selected));
    await tapFace(0);assert.deepEqual(sig((await saved()).selected),sig(selected.selected),'Add is idempotent');
    await tapFace(0);const region=await element();
    await picture('selection');
    await button('#inset');await count(15);
    const caps=await element();assert.match(caps,/^3 faces/);
    await button('#extrude');await count(18);assert.match(await element(),/^3 faces/);
    await picture('extrude');
    await button('#undo');await count(15);assert.equal(await element(),caps);
    await button('#undo');await count(4);assert.equal(await element(),region);
    selected=await saved();
    await operation('subtract');await tapFace(3);
    assert.deepEqual((await saved()).selected,selected.selected);
    const p=await point(-.29,-.29),q=[p[0]+12,p[1]-8];
    await down(p);await move(q);await up(q);
    let after=await saved();assert.deepEqual(after.model,selected.model,'subtraction drag moved geometry');
    assert.deepEqual(after.selected,selected.selected,'withdrawn subtraction changed membership');
    if(pointer==='touch'){
      for(const [op,x] of [['subtract',-.29],['add',.29]]){
        await operation(op);
        const first=await point(x,.29),moved=[first[0]+10,first[1]],other=[first[0]+36,first[1]+8];
        await touch('touchStart',[first]);await touch('touchMove',[moved]);
        await touch('touchStart',[moved,other]);await touch('touchCancel',[]);
        const interrupted=await saved();
        assert.deepEqual(interrupted.model,selected.model);
        assert.deepEqual(interrupted.selected,selected.selected);
        assert.equal(interrupted.active,selected.active);
      }
      await operation('subtract');
    }
    await tapFace(2);assert.equal((await saved()).selected.length,2);
    await operation('add');await tapFace(2);
    // Drag the restored group in Add mode. Undo keeps the three-face group.
    const start=await point(.29,-.29),end=[start[0]+9,start[1]-4];
    await down(start);await move(end);await up(end);
    after=await saved();assert.notDeepEqual(after.model.verts,selected.model.verts);
    assert.deepEqual(sig(after.selected),sig(selected.selected));
    await button('#undo');assert.deepEqual((await saved()).model,selected.model);
    async function boxStart(op){
      await operation(op);
      await button('#selection-menu summary');await button('[data-select=box]');
      assert.ok(await page.locator('#box-select-layer').isVisible());
      const a=await point(.23,.23),b=await point(.34,.34);
      await down(a);await move(b);
      assert.equal(await page.locator('#selection-rectangle').getAttribute('data-operation'),op);
      return b;
    }
    let boxEnd=await boxStart('add');await up(boxEnd);assert.equal((await saved()).selected.length,4);
    boxEnd=await boxStart('subtract');await up(boxEnd);assert.deepEqual(sig((await saved()).selected),sig(selected.selected));
    if(pointer==='touch'){
      await boxStart('replace');
      const a=await point(.34,.34),b=[a[0]+35,a[1]+12],c=[b[0]+20,b[1]+4];
      await touch('touchStart',[a,b]);await touch('touchMove',[a,c]);await touch('touchEnd',[]);
      after=await saved();assert.deepEqual(after.selected,selected.selected);
      assert.deepEqual(after.model,selected.model);assert.ok(after.workspace.camera.span<selected.workspace.camera.span);
      assert.ok(!await page.locator('#box-select-layer').isVisible());
    }
    if(width>=768){
      // Compare the loop/ring operation with its Replace result on the same seed.
      await page.locator('#project-input').setInputFiles({name:'Edges.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))});
      await page.waitForFunction(()=>document.querySelector('#document-name').textContent==='Edges');
      await button('#on-surface');await button('[data-mode=edge]');
      for(const kind of ['loop','ring']){
        await operation('replace');await tap(await point(.36,0));
        const seed=(await saved()).selected[0];assert.ok(seed);
        await button('#select-'+kind);
        const run=(await saved()).selected;assert.ok(run.length>1,kind+' fixture needs several edges');
        await operation('replace');await tap(await point(0,.36));
        const other=(await saved()).selected;assert.equal(other.length,1);assert.ok(!sig(run).includes(sig(other)[0]));
        await operation('add');await tap(await point(.36,0));await button('#select-'+kind);
        assert.deepEqual(sig((await saved()).selected),sig([...other,...run]));
        await operation('subtract');await button('#select-'+kind);
        assert.deepEqual(sig((await saved()).selected),sig(other));
      }
    }
    assert.ok(await page.evaluate(name=>window.pointers.has(name),pointer));
    assert.deepEqual(errors,[]);
    const layout=await page.locator('.selection-operation').evaluate(el=>{
      const rs=[...el.querySelectorAll('span')].map(s=>({width:s.clientWidth,text:s.scrollWidth,height:s.clientHeight}));
      return {buttons:rs,scroll:document.documentElement.scrollWidth,viewport:innerWidth};
    });
    assert.ok(layout.scroll<=layout.viewport,'page overflows horizontally: '+JSON.stringify(layout));
    for(const b of layout.buttons){assert.ok(b.width>=b.text);assert.ok(b.height>=38);}
    console.log(pointer+' '+width+'×'+height+' passed region 4→15→18→15→4, tap/add/subtract, withdrawn and group drags, box operations'+
      (pointer==='touch'?', box-to-pinch handoff':'')+(width>=768?', additive/subtractive loop and ring':'')+'.');
  }finally{await context.close();}
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
  try{
    for(const [width,height] of [[1024,820],[390,844],[320,740]]){
      for(const pointer of ['touch','pen'])await exercise(browser,pointer,width,height);
    }
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
