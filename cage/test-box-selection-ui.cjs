// Build first. Run with Playwright on NODE_PATH and Chromium on CHROME_BIN.
const assert=require('node:assert/strict');
const {openProjectWithShortcut}=require('./test-support/open-project.cjs');
const {chordedDrag}=require('./test-support/chorded-drag.cjs');
const fs=require('node:fs/promises'),path=require('node:path');
const {pathToFileURL}=require('node:url'),{chromium}=require('playwright');
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
  try{
    const page=await browser.newPage({viewport:{width:1080,height:760},acceptDownloads:true}),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
    await page.waitForSelector('#element:not(:empty)');
    // Inspect the chart and the ordinary single-click picker to establish
    // independent reference points for the rectangle visibility checks.
    await page.evaluate(()=>{
      const makeURL=URL.createObjectURL,clickLink=HTMLAnchorElement.prototype.click;
      URL.createObjectURL=function(blob){window.savedBlob=blob;return makeURL.call(URL,blob);};
      HTMLAnchorElement.prototype.click=function(){
        if(!this.download||window.downloadToDisk)clickLink.call(this);
      };
      const original=projectSurfaceCage;
      projectSurfaceCage=(geo,top,project,frame)=>{
        const chart=original(geo,top,project,frame);
        window.chartTest={geo,top,project,chart,frame};
        return chart;
      };
    });
    await page.selectOption('#preset','box');
    await page.waitForFunction(()=>window.chartTest?.geo.vertices.size===8);
    const view=page.locator('#viewport'),rect=page.locator('#selection-rectangle');
    const key=k=>page.keyboard.press(k),title=()=>page.locator('#element').innerText();
    const bounds=await view.boundingBox();
    const absolute=p=>[bounds.x+p[0],bounds.y+p[1]];
    const move=p=>page.mouse.move(...absolute(p));
    const boxPts=(p,half)=>[[p[0]-half,p[1]-half],[p[0]+half,p[1]+half]];
    const selectMode=m=>page.click('[data-mode="'+m+'"]');
    async function save(download=false){
      await page.evaluate(download=>{window.downloadToDisk=download;window.savedBlob=null;},download);
      const pending=download&&page.waitForEvent('download');
      await key('Control+s');
      const generated=JSON.parse(await page.evaluate(()=>window.savedBlob.text()));
      if(download)assert.deepEqual(JSON.parse(await fs.readFile(await (await pending).path(),'utf8')),generated);
      return generated;
    }
    async function box(from,to,modifier,menu=false,stop='up'){
      if(menu){await page.click('#selection-menu summary');await page.click('[data-select="box"]');}
      else await key('b');
      assert.ok(await page.locator('#box-select-layer').isVisible());
      if(modifier)await page.keyboard.down(modifier);
      await move(from);await page.mouse.down();await move(to);
      assert.ok(await rect.isVisible());assert.ok(await view.evaluate(el=>el.hasPointerCapture(1)));
      if(stop==='Escape')await key('Escape');
      if(stop==='rightClick')await page.mouse.click(...absolute(to),{button:'right'});
      if(stop==='pointercancel')await view.dispatchEvent('pointercancel',{pointerId:1});
      if(stop==='lostcapture'){
        await view.evaluate(el=>el.releasePointerCapture(1));
        await move([to[0]+1,to[1]]);
      }
      if(process.argv[2]&&menu)await page.screenshot({path:process.argv[2]});
      await page.mouse.up();if(modifier)await page.keyboard.up(modifier);
      assert.ok(!await rect.isVisible());assert.ok(!await page.locator('#box-select-layer').isVisible());
      assert.ok(!await view.evaluate(el=>el.hasPointerCapture(1)));
    }
    async function clickPoint(p,shift=false){
      if(shift)await page.keyboard.down('Shift');
      await page.mouse.click(...absolute(p));
      if(shift)await page.keyboard.up('Shift');
    }
    const signatures=xs=>xs.map(ids=>[...ids].sort((a,b)=>a-b).join('/')).sort();
    function selection(doc,ids){assert.deepEqual(signatures(doc.selected),signatures(ids));}
    function approx(a,b){assert.ok(Math.abs(a-b)<3e-5,a+' differs from '+b);}
    function checkVertices(doc,base,ids,expected){
      doc.model.verts.forEach((p,i)=>p.forEach((v,j)=>approx(v,ids.includes(i)?expected(i,j):base[i][j])));
    }
    await page.click('#on-surface');await selectMode('vertex');
    const initial=await save(),base=initial.model.verts,c=initial.workspace.camera;
    const cy=Math.cos(c.yaw),sy=Math.sin(c.yaw),cp=Math.cos(c.pitch),sp=Math.sin(c.pitch),k=bounds.height/c.span;
    const project=([x,y,z])=>[bounds.width/2+(cy*x-sy*z)*k,bounds.height/2-(-sy*sp*x+cp*y-cy*sp*z)*k];
    const points=base.map(project),a=1,b=7;
    await clickPoint(points[a]);await clickPoint(points[b],true);
    assert.match(await title(),/^2 vertices/);
    let doc=await save();selection(doc,[[a],[b]]);assert.deepEqual(doc.selected[doc.active],[b]);
    await clickPoint(points[a],true);selection(await save(),[[b]]);await clickPoint(points[a],true);
    async function colors(positions){
      await move([bounds.width*.84,bounds.height*.82]);
      return page.locator('#overlay').evaluate((el,positions)=>{
        const ctx=el.getContext('2d'),sx=el.width/el.clientWidth,sy=el.height/el.clientHeight;
        return positions.map(([x,y])=>Array.from(ctx.getImageData(Math.round(x*sx),Math.round(y*sy),1,1).data).slice(0,3));
      },positions);
    }
    assert.deepEqual(await colors([points[b],points[a]]),[[66,203,158],[157,255,223]]);
    await move(points[b]);await page.mouse.down();await move([points[b][0]+8,points[b][1]-6]);await page.mouse.up();
    doc=await save();selection(doc,[[a],[b]]);
    const right=[cy,0,-sy],up=[-sy*sp,cp,-cy*sp];
    checkVertices(doc,base,[a,b],(i,j)=>base[i][j]+(8*right[j]+6*up[j])/k);
    await key('Control+z');assert.deepEqual((await save()).model.verts,base);
    // A quick flick can travel past the drag threshold between the press
    // and release events. Its final point should move the entire group.
    const cdp=await page.context().newCDPSession(page);
    const [pressX,pressY]=absolute(points[b]).map(Math.round);
    await move(points[b]);
    await cdp.send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',buttons:1,x:pressX,y:pressY});
    await cdp.send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',buttons:0,x:pressX+14,y:pressY-9});
    const flick=await save();selection(flick,[[a],[b]]);
    assert.notDeepEqual(flick.model.verts,base);
    await key('Control+z');assert.deepEqual((await save()).model.verts,base);
    await page.mouse.move(pressX,pressY);await page.mouse.down();
    await page.mouse.move(pressX+14,pressY-9);await page.mouse.up();
    assert.deepEqual((await save()).model.verts,flick.model.verts,'release-only travel matches an ordinary drag');
    await key('Control+z');assert.deepEqual((await save()).model.verts,base);
    const center=base[a].map((v,j)=>(v+base[b][j])/2);
    for(const [op,axis,amount] of [['g','y',.12],['s','y',1.15],['r','z',12]]){
      await key(op);await key(axis);await page.keyboard.type(String(amount));await key('Enter');
      doc=await save();selection(doc,[[a],[b]]);
      const t=amount*Math.PI/180;
      checkVertices(doc,base,[a,b],(i,j)=>{
        const d=base[i].map((v,j)=>v-center[j]);
        if(op==='g')return base[i][j]+(j===1?amount:0);
        if(op==='s')return center[j]+d[j]*(j===1?amount:1);
        return center[j]+[d[0]*Math.cos(t)-d[1]*Math.sin(t),d[0]*Math.sin(t)+d[1]*Math.cos(t),d[2]][j];
      });
      await key('Control+z');
    }
    // Only the completed box enters history. Captured cancellation cannot orbit or pan.
    await box(...boxPts(points[2],42),null,true);selection(await save(),[[2]]);
    await box(...boxPts(points[3],5),'Shift');selection(await save(),[[2],[3]]);
    await box(...boxPts(points[2],5),'Control');selection(await save(),[[3]]);
    await page.evaluate(()=>{
      const pack=Cage.pack;
      window.selectionPacks=0;
      Cage.pack=(...args)=>{window.selectionPacks++;return pack(...args);};
    });
    await key('Control+z');doc=await save(true);selection(doc,[[2],[3]]);
    await key('Control+Shift+z');selection(await save(),[[3]]);
    await key('Control+z');
    assert.equal(await page.evaluate(()=>window.selectionPacks),0,'selection history keeps the displayed SDF');
    for(const stop of ['pointercancel','Escape','lostcapture','rightClick']){
      await box([30,130],[bounds.width-20,bounds.height-20],'Shift',false,stop);
      const next=await save();assert.deepEqual(next.selected,doc.selected);
      assert.deepEqual(next.workspace.camera,c);
    }
    await key('b');
    await chordedDrag(cdp,boxPts(points[2],5).map(p=>{
      const [x,y]=absolute(p);return {x,y};
    }),async()=>assert.ok(await rect.isHidden(),'the marquee finishes when the pen tip lifts'));
    selection(await save(),[[2]]);
    await key('Control+z');
    // Standard file commands work with a pending marquee. Neither the
    // resulting download nor the file picker should commit that rectangle.
    await key('b');await move([30,130]);await page.mouse.down();
    await move([bounds.width-20,bounds.height-20]);
    const duringMarquee=await save(true);await page.mouse.up();
    assert.ok(!await page.locator('#box-select-layer').isVisible());
    assert.deepEqual(duringMarquee.selected,doc.selected);
    assert.deepEqual(duringMarquee.model,doc.model);
    await key('b');
    await openProjectWithShortcut(page,cdp);
    assert.ok(!await page.locator('#box-select-layer').isVisible());
    assert.deepEqual((await save()).selected,doc.selected);
    await selectMode('vertex');
    await page.locator('#project-input').setInputFiles({name:'Box group.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))});
    await page.waitForFunction(()=>document.querySelector('#document-name').textContent==='Box group');
    const opened=await save();assert.deepEqual(opened.selected,doc.selected);assert.equal(opened.active,doc.active);
    await view.focus();await key('Numpad1');await selectMode('face');
    const mid=[bounds.width/2,bounds.height/2];
    await box(...boxPts(mid,3));selection(await save(),[[0,1,2,3],[4,5,6,7]]);
    await page.click('#on-surface');await selectMode('face');
    await page.waitForFunction(()=>window.chartTest.frame.yaw===0&&window.chartTest.frame.pitch===0);
    await box(...boxPts(mid,3));selection(await save(),[[4,5,6,7]]);
    // A narrow rectangle through a chart boundary must match ordinary per-pixel face hits.
    const probe=await page.evaluate(()=>{
      const {frame,chart,geo,project}=window.chartTest;
      const f=geo.edges.get('5/7'),p=project(geo.points[f[Math.floor(f.length/2)]]);
      const r=[Math.floor(p[0])-7,Math.floor(p[1])-5,Math.ceil(p[0])+7,Math.ceil(p[1])+5];
      const hits=new Map(),sx=frame.cols/frame.width,sy=frame.rows/frame.height;
      for(let y=Math.floor(r[1]*sy);y<=Math.floor(r[3]*sy);y++)for(let x=Math.floor(r[0]*sx);x<=Math.floor(r[2]*sx);x++){
        const item=chart.pick('face',(x+.5)/sx,(y+.5)/sy)?.item;if(item)hits.set(Cage.key(item.ids),item.ids);
      }
      return {p:p.slice(0,2),r,hits:[...hits.values()]};
    });
    assert.ok(probe.hits.length>=2);
    await box(probe.r.slice(0,2),probe.r.slice(2));selection(await save(),probe.hits);
    await selectMode('edge');
    await box(...boxPts(probe.p,2));selection(await save(),[[5,7]]);
    await selectMode('vertex');
    const all=[[8,80],[bounds.width-8,bounds.height-8]];
    await box(...all);doc=await save();selection(doc,[[4],[5],[6],[7]]);
    const surf=await page.evaluate(()=>[4,5,6,7].map(id=>{
      const {geo,project}=window.chartTest;return project(geo.points[geo.vertices.get(id)]).slice(0,2);
    }));
    const active=doc.selected[doc.active][0],other=doc.selected.find(([v])=>v!==active)[0];
    assert.deepEqual(await colors([surf[other-4],surf[active-4]]),[[66,203,158],[146,255,220]]);
    await clickPoint(surf[0]);await clickPoint(surf[1],true);selection(await save(),[[4],[5]]);
    await clickPoint(surf[0],true);selection(await save(),[[5]]);
    await key('g');await key('x');await page.keyboard.type('.09');await key('b');
    assert.ok(await page.locator('#box-select-layer').isVisible());
    assert.ok(!await page.locator('#transform-hud').isVisible());
    await key('Escape');assert.deepEqual((await save()).model.verts,base);
    await page.click('#on-surface');await box(...all);doc=await save();assert.equal(doc.selected.length,8);
    assert.deepEqual(errors,[]);
    console.log('Passed vertex click, Shift-toggle, group drag, G/R/S pivots, highlights, project round-trip, rectangle visibility, modifiers, cancellation, capture and undo.');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
