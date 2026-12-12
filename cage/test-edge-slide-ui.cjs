// Reopen an authored ring, then edit it through the inspector and the G G shortcut.
const assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url');
const {chromium}=require('playwright');
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
  try{
    const page=await browser.newPage({viewport:{width:1150,height:820},hasTouch:true}),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const $=s=>page.locator(s),view=$('#viewport'),field=$('#transform-amount'),hud=$('#transform-hud');
    const key=k=>page.keyboard.press(k),status=()=>$('#status').innerText();
    await page.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
    await page.waitForSelector('#element:not(:empty)');
    await page.evaluate(()=>{
      const url=URL.createObjectURL;URL.createObjectURL=blob=>{window.savedBlob=blob;return url.call(URL,blob);};
      const click=HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click=function(){if(!this.download)click.call(this);};
      const plan=EdgeSlideTool.plan;EdgeSlideTool.plan=(...args)=>{const p=plan(...args);window.slideRails=p.rails;return p;};
      const choose=EdgeSlideTool.choose;
      EdgeSlideTool.choose=(...args)=>{const track=choose(...args);window.slideTrack=track;return track;};
    });
    async function save(){await key('Control+s');return JSON.parse(await page.evaluate(()=>window.savedBlob.text()));}
    async function open(doc,name){
      await $('#project-input').setInputFiles({name:name+'.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))});
      await page.waitForFunction(n=>document.querySelector('#document-name').textContent===n,name);await view.focus();
    }
    function selection(doc,selected){return {...doc,mode:'edge',selected,active:0};}
    async function matchesRails(before,after,percent){
      const rails=await page.evaluate(()=>window.slideRails);
      for(const [m,id,p] of rails){
        const a=before.verts[id],b=before.verts[percent<0?m:p];
        assert.deepEqual(after.verts[id],a.map((v,j)=>v+Math.abs(percent/100)*(b[j]-v)));
      }
    }
    function moved(a,b){return a.verts.flatMap((p,i)=>p.some((x,j)=>x!==b.verts[i][j])?[i]:[]);}
    async function shortcut(){await view.focus();await key('g');await key('g');assert.equal(await hud.getAttribute('aria-label'),'Slide edges');}
    const curl=await save(),ring=[[12,13],[15,13],[14,15],[12,14]],curlDoc=selection(curl,ring);
    await open(curlDoc,'Existing arm loop');
    await shortcut();await field.fill('23.5');await key('Enter');
    assert.equal(await $('#undo').getAttribute('title'),'Undo Slide 4 edges');
    const slid=await save();assert.deepEqual(moved(curl.model,slid.model),[12,13,14,15]);
    const shift=slid.model.verts[12].map((x,j)=>x-curl.model.verts[12][j]);
    const dir=[-4,4].find(d=>shift.every((x,j)=>Math.abs(x-.235*(curl.model.verts[12+d][j]-curl.model.verts[12][j]))<1e-12));assert.ok(dir);
    for(const id of [12,13,14,15])for(let j=0;j<3;j++)assert.equal(slid.model.verts[id][j],curl.model.verts[id][j]+.235*(curl.model.verts[id+dir][j]-curl.model.verts[id][j]));
    await key('Control+z');assert.deepEqual((await save()).model,curl.model);await key('Control+Shift+z');assert.deepEqual((await save()).model,slid.model);
    await $('#edge-slide').click();await field.fill('101');assert.equal(await field.getAttribute('aria-invalid'),'false');
    await key('Enter');await matchesRails(slid.model,(await save()).model,101);
    await key('Control+z');await $('#drag-limits').check();
    await $('#edge-slide').click();await field.fill('-20');await field.fill('101');assert.equal(await field.getAttribute('aria-invalid'),'true');assert.ok(await $('#transform-apply').isDisabled());
    await key('Escape');assert.deepEqual((await save()).model,slid.model);
    await $('#edge-slide').click();await field.fill('-11');await key('Control+r');assert.ok(await hud.isHidden());assert.equal(await $('#loop-cut-tool').getAttribute('aria-pressed'),'true');
    await key('Escape');assert.deepEqual((await save()).model,slid.model);
    await open(selection(curl,ring.slice(0,2)),'Two edge chain');await $('#edge-slide').click();await field.fill('-13');await key('Enter');
    const part=await save();assert.deepEqual(moved(curl.model,part.model),[12,13,15]);
    for(const [name,edges,regex] of [['Branch',[...ring.slice(0,2),[13,17]],/branch/],['Pole',[[1,0],[0,2]],/pole|corner/],['Disconnected',[ring[0],ring[2]],/disconnected/]]){
      await open(selection(curl,edges),name);await $('#edge-slide').click();assert.ok(await hud.isHidden());assert.match(await status(),regex);assert.deepEqual((await save()).model,curl.model);
    }
    await page.selectOption('#preset','box');let box=await save();box.model.creases={'0/1':.65,'4/6':.3};
    await open(selection(box,[[0,1]]),'Before cut');await key('l');await $('#select-new-loop').click();const inserted=await save();assert.equal(inserted.selected.length,4);
    await open(inserted,'Reopened cut');assert.ok(await $('#loop-options').isHidden());
    await $('#edge-slide').click();await field.fill('-30');await key('Enter');const reopened=await save();
    assert.deepEqual(reopened.model.creases,inserted.model.creases);assert.deepEqual(reopened.model.cells,inserted.model.cells);
    await matchesRails(inserted.model,reopened.model,-30);assert.deepEqual(moved(inserted.model,reopened.model),[8,9,10,11]);assert.deepEqual(reopened.model.detail,inserted.model.detail);
    await key('Control+z');assert.deepEqual((await save()).model,inserted.model);
    // Touch and mouse share the seated rail picked by the actual tool, and a
    // second finger converts a tentative drag to camera navigation.
    const cdp=await page.context().newCDPSession(page);
    const dispatch=(type,points)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:points.map(([x,y],id)=>({x,y,id:id+1}))});
    async function runway(side=1){
      await $('#edge-slide').click();
      const pts=await page.evaluate(side=>{
        const {p,halves,depth,seen}=window.slideTrack,r=document.querySelector('#viewport').getBoundingClientRect();
        const q=depth?[p[0],p[1]+(side?-30:30)]:halves[side][Math.max(1,Math.round((halves[side].length-1)*.32))].p;
        return {from:[p[0]+r.x,p[1]+r.y],to:[q[0]+r.x,q[1]+r.y],seen};
      },side);assert.ok(pts.seen);return pts;
    }
    let {from,to}=await runway();await page.mouse.move(...from);await page.mouse.down();await page.mouse.move(...to,{steps:4});
    const positive=Number(await field.getAttribute('placeholder'));assert.ok(positive>0);await page.mouse.up();
    assert.ok(await hud.isHidden());assert.equal(await $('#undo').getAttribute('title'),'Undo Slide 4 edges');await matchesRails(inserted.model,(await save()).model,positive);
    await key('Control+z');assert.deepEqual((await save()).model,inserted.model);
    ({from,to}=await runway());await dispatch('touchStart',[from]);await dispatch('touchMove',[to]);await dispatch('touchCancel',[]);
    assert.ok(await hud.isHidden());assert.deepEqual((await save()).model,inserted.model);
    ({from,to}=await runway());await dispatch('touchStart',[from]);await dispatch('touchMove',[to]);await dispatch('touchStart',[to,[to[0]+60,to[1]+40]]);await dispatch('touchEnd',[]);
    assert.ok(await hud.isHidden());assert.deepEqual((await save()).model,inserted.model);
    ({from,to}=await runway());await page.mouse.move(...from);await page.mouse.down();await page.mouse.move(...to,{steps:3});
    const menu=await $('#view-menu summary').boundingBox();await page.mouse.move(menu.x+10,menu.y+6);await page.mouse.up();
    assert.ok(await hud.isHidden());assert.deepEqual((await save()).model,inserted.model);
    ({from,to}=await runway(0));await dispatch('touchStart',[from]);await dispatch('touchMove',[to]);
    const negative=Number(await field.getAttribute('placeholder'));assert.ok(negative<0);await dispatch('touchEnd',[]);
    assert.ok(await hud.isHidden());await matchesRails(inserted.model,(await save()).model,negative);
    await page.setViewportSize({width:1440,height:900});
    await open(selection(curl,[[6,7],[4,6],[4,5],[5,7]]),'Guide visibility');
    const gold=()=>$('#overlay').evaluate(c=>{
      const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let count=0;
      for(let i=0;i<d.length;i+=4)if(d[i]>225&&d[i+1]>160&&d[i+2]<165&&d[i+3]>160)count++;
      return count;
    });
    await $('#cage').click();await shortcut();assert.ok(await gold()>30,'active rails appear with the display cage hidden');
    await field.fill('21');await key('Escape');
    await page.waitForFunction(()=>{
      const c=document.querySelector('#overlay'),d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
      for(let i=3;i<d.length;i+=4)if(d[i])return false;
      return true;
    });
    assert.deepEqual((await save()).model,curl.model);
    await $('#cage').click();
    ({from}=await runway());await key('Escape');
    const palette=await $('#component-tools').boundingBox();
    await page.mouse.move(...from);await page.keyboard.down('Shift');await page.mouse.down({button:'middle'});
    await page.mouse.move(palette.x+palette.width/2,palette.y+palette.height/2,{steps:6});
    await page.mouse.up({button:'middle'});await page.keyboard.up('Shift');
    await $('#edge-slide').click();
    const anchorClear=await page.evaluate(()=>{
      const {p}=window.slideTrack,v=document.querySelector('#viewport'),r=v.getBoundingClientRect();
      const el=document.elementFromPoint(r.left+p[0],r.top+p[1]);
      return v.contains(el)&&!el.closest('#component-tools,#view-axis,#view-menu,#transform-hud');
    });
    assert.ok(anchorClear,'an exposed rail is available beside the palette');
    await key('Escape');await $('#fit').click();
    await $('#edge-slide').click();const desktopAnchor=await page.evaluate(()=>window.slideTrack.p);
    await page.setViewportSize({width:820,height:1030});
    await page.waitForFunction(p=>Math.hypot(window.slideTrack.p[0]-p[0],window.slideTrack.p[1]-p[1])>12,desktopAnchor);
    const resized=await page.evaluate(()=>window.slideTrack.p);await key('Escape');
    await $('#edge-slide').click();assert.deepEqual(await page.evaluate(()=>window.slideTrack.p),resized);
    await key('Escape');({from,to}=await runway());
    await page.mouse.move(...from);await page.mouse.down();await page.mouse.move(...to,{steps:3});
    await page.setViewportSize({width:390,height:760});await hud.waitFor({state:'hidden'});await page.mouse.up();
    assert.deepEqual((await save()).model,curl.model,'resize during active drag restores the starting cage');
    await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight));
    assert.ok((await view.boundingBox()).y<0);await $('#edge-slide').tap();
    const phone=await view.boundingBox();assert.ok(phone.y>=-1&&phone.y+phone.height<=761,'inspector action reveals the viewport');
    await key('Escape');
    assert.deepEqual(errors,[]);console.log('Existing edge slide passed on curled, partial, invalid and reopened rings, pointer, touch, cancel, undo and redo.');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
