const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require('playwright');

async function main(){
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,
    headless:true,args:['--no-sandbox','--disable-gpu']});
  try{
    const page=await browser.newPage({viewport:{width:1060,height:760}});
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    await page.goto(pathToFileURL(process.argv[2]||path.join(__dirname,'index.html')).href);
    await page.waitForFunction(()=>document.body.dataset.mode==='face');
    const fixture=await page.evaluate(()=>{
      const model=Cage.box(),box=model.verts;
      model.verts=[-1.5,1.5].flatMap(x=>box.map(p=>[p[0]+x,p[1],p[2]]));
      model.cells.push(model.cells[0].map(id=>id+8));
      const faces=Cage.topology(model).surface;
      return {format:'esper.cage',version:1,model,mode:'face',active:0,
        selected:[faces.find(f=>f.ci===0&&f.fi===1).ids,faces.find(f=>f.ci===1&&f.fi===0).ids],
        workspace:{name:'Bridge fixture',preset:'box',show:true,onSurface:false,material:0,
          camera:{yaw:-.62,pitch:.2,target:[0,0,0],span:5.2}}};
    });
    async function open(selected,name,model=fixture.model,workspace=fixture.workspace){
      await page.locator('#project-input').setInputFiles({name:name+'.esper',mimeType:'application/json',
        buffer:Buffer.from(JSON.stringify({...fixture,model,selected,workspace}))});
      await page.waitForFunction(name=>document.querySelector('#status').textContent==='Opened '+name+'.esper.',name);
    }
    const apply=page.locator('#bridge-apply'),cells=page.locator('#cells'),selection=page.locator('#element');
    const [first,second]=fixture.selected;
    const emptyTangents=await page.evaluate(({model,selected})=>{
      // Twelve boundary charts use 16x16 samples. Bridging these boxes
      // increases the count to fourteen and changes the resolution to 8x8.
      model.detail={tangents:{}};
      const top=Cage.topology(model);
      const endpoints=selected.map(ids=>top.surface.find(f=>Cage.key(f.ids)===Cage.key(ids)));
      const before=Subdivision.patches(Cage.pack(model)),after=Cage.bridgeFaces(model,endpoints);
      return [before.n,after.guide.n,Object.keys(after.model.detail.tangents).length];
    },fixture);
    assert.deepEqual(emptyTangents,[16,8,0]);
    async function capture(name){
      if(!process.argv[3])return;
      await page.mouse.move(5,5);
      await page.waitForFunction(()=>{
        const canvas=document.querySelector('#solid'),v=document.querySelector('#viewport');
        return canvas.width===Math.round(v.clientWidth*Math.min(devicePixelRatio,2,Math.sqrt(4000000/(v.clientWidth*v.clientHeight))));
      });
      fs.mkdirSync(process.argv[3],{recursive:true});
      await page.screenshot({path:path.join(process.argv[3],name+'.png')});
    }
    await open([first],'First endpoint');
    const target=await page.evaluate(({point,camera})=>{
      const r=document.querySelector('#viewport').getBoundingClientRect();
      const {yaw,pitch,span}=camera,[x,y,z]=point,k=r.height/span;
      return [r.x+r.width/2+k*(x*Math.cos(yaw)-z*Math.sin(yaw)),
        r.y+r.height/2-k*(-x*Math.sin(yaw)*Math.sin(pitch)+y*Math.cos(pitch)-z*Math.cos(yaw)*Math.sin(pitch))];
    },{point:[1.5-.72,0,0],camera:fixture.workspace.camera});
    await page.click('#bridge');assert.match(await page.textContent('#bridge-prompt'),/second face/);
    await page.mouse.click(...target);
    assert.equal(await apply.isEnabled(),true,await page.textContent('#status'));
    assert.equal(await cells.textContent(),'2 cells');
    await page.keyboard.press('Escape');assert.equal(await apply.isVisible(),false);
    assert.match(await selection.textContent(),/^Face ·/);
    await open([first,second],'Both endpoints');
    await page.click('#bridge');assert.equal(await apply.isEnabled(),true,await page.textContent('#status'));
    await page.click('#undo');assert.equal(await apply.isVisible(),false);
    assert.match(await selection.textContent(),/^2 faces/);
    await page.click('#bridge');await page.keyboard.press('Enter');
    assert.equal(await cells.textContent(),'3 cells');assert.match(await selection.textContent(),/^4 faces/);
    assert.match(await page.getAttribute('#undo','title'),/Bridge faces/i);
    await page.click('#undo');assert.equal(await cells.textContent(),'2 cells');
    assert.match(await selection.textContent(),/^2 faces/);
    await page.click('#redo');assert.equal(await cells.textContent(),'3 cells');
    assert.match(await selection.textContent(),/^4 faces/);
    // Old documents could have coincident boundary quads with distinct IDs.
    // Bridge must join the shared corners without adding a zero-volume cell.
    const touching=structuredClone(fixture.model);
    for(let i=0;i<touching.verts.length;i++)touching.verts[i][0]+=i<8?.78:-.78;
    await open([first,second],'Touching boxes',touching);
    await page.click('#bridge');assert.equal(await apply.isEnabled(),true,await page.textContent('#status'));
    await apply.click();assert.equal(await cells.textContent(),'2 cells');
    await page.click('#file-menu summary');
    const weldDownload=page.waitForEvent('download');await page.click('#save-project');
    const welded=JSON.parse(fs.readFileSync(await (await weldDownload).path(),'utf8'));
    assert.equal(welded.model.verts.length,12);
    await page.click('#undo');assert.match(await selection.textContent(),/^2 faces/);
    await page.click('#redo');assert.match(await selection.textContent(),/^8 faces/);
    // The saved exterior mouths are separated by a split interface left by
    // a previous gap closure. Only that interface is stitched before boring.
    const legacy=JSON.parse(fs.readFileSync(path.join(__dirname,'test-fixtures','post-weld-interface.esper'),'utf8'));
    await open(legacy.selected,'Legacy closure',legacy.model,{...legacy.workspace,camera:{yaw:.18,pitch:1.47,span:3.2,target:[.5,.95,0]}});
    await page.click('#bridge');assert.equal(await apply.isEnabled(),true,await page.textContent('#status'));
    assert.equal(await apply.textContent(),'Apply tunnel');
    await capture('legacy-weld-tunnel-preview');
    await page.click('#bridge-cancel');assert.equal(await cells.textContent(),'4 cells');
    await page.click('#bridge');await apply.click();
    assert.equal(await cells.textContent(),'10 cells');assert.match(await selection.textContent(),/^8 faces/);
    await page.click('#undo');assert.equal(await cells.textContent(),'4 cells');
    await page.click('#redo');assert.equal(await cells.textContent(),'10 cells');
    await open([first,[0,1,5,4]],'Incompatible endpoints');
    await page.click('#bridge');assert.equal(await apply.isDisabled(),true);
    assert.match(await page.textContent('#bridge-prompt'),/two face islands/);
    await page.click('#bridge-cancel');assert.equal(await cells.textContent(),'2 cells');
    // Pick both ends of the starting box in the viewport. Through the opening
    // the SDF render has background pixels between two separated solid spans.
    await page.selectOption('#preset','box');
    await page.waitForFunction(()=>document.querySelector('#cells').textContent==='1 cell');
    if(await page.getAttribute('#on-surface','aria-pressed')==='false')await page.click('#on-surface');
    await page.click('#bridge');
    await page.click('#view-menu summary');await page.getByRole('button',{name:'Back',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('#view-name').textContent.includes('Back'));
    const center=await page.locator('#viewport').boundingBox();
    const pickBack=()=>page.mouse.click(center.x+center.width/2,center.y+center.height/2);
    const waitSpans=count=>page.waitForFunction(count=>{
      const c=document.querySelector('#solid'),r=c.getContext('2d').getImageData(0,c.height>>1,c.width,1).data;
      let solid=false,spans=0;
      for(let x=0;x<c.width;x++){const next=r[4*x+3]>128;if(next&&!solid)spans++;solid=next;}
      return spans===count&&(r[4*(c.width>>1)+3]>128)===(count===1);
    },count);
    await waitSpans(1);await pickBack();
    assert.equal(await apply.textContent(),'Apply tunnel');assert.equal(await cells.textContent(),'1 cell');
    await waitSpans(2);await capture('tunnel-preview');
    await page.click('#bridge-cancel');await waitSpans(1);assert.match(await selection.textContent(),/^Face ·/);
    await page.click('#bridge');await pickBack();await apply.click();
    assert.equal(await cells.textContent(),'4 cells');assert.match(await selection.textContent(),/^4 faces/);
    await waitSpans(2);await capture('tunnel-applied');
    await page.click('#undo');assert.equal(await cells.textContent(),'1 cell');await waitSpans(1);
    await page.click('#redo');assert.equal(await cells.textContent(),'4 cells');await waitSpans(2);
    const authoredColumn=await page.evaluate(()=>{
      const model=Cage.box();
      const plan=Cage.planLoop(model,{ids:[0,4]},null);
      const divided=Cage.positionLoop(plan,.5);
      const caps=Cage.topology(divided).surface.filter(f=>f.fi===4||f.fi===5);
      return {model:JSON.parse(JSON.stringify(divided)),selected:caps.map(f=>f.ids)};
    });
    await open(authoredColumn.selected,'Fitted two-cell column',authoredColumn.model);
    await page.click('#bridge');assert.equal(await apply.isEnabled(),true,await page.textContent('#status'));
    assert.match(await page.textContent('#bridge-prompt'),/2 cells deep/);
    await apply.click();assert.equal(await cells.textContent(),'8 cells');assert.match(await selection.textContent(),/^8 faces/);
    await page.click('#file-menu summary');
    const tunnelDownload=page.waitForEvent('download');await page.click('#save-project');
    const tunnelFile=JSON.parse(fs.readFileSync(await (await tunnelDownload).path(),'utf8'));
    assert.equal(tunnelFile.model.frozen,undefined);assert.ok(tunnelFile.model.detail);
    await open(tunnelFile.selected,'Saved tunnel',tunnelFile.model);assert.match(await selection.textContent(),/^8 faces/);
    // Two independent two-cell blocks have matching two-quad ends. Interleave
    // the input order so membership is determined by edges, not click order.
    const patches=await page.evaluate(()=>{
      const model={verts:[],cells:[],creases:{},blend:.18};
      for(const center of [-1.5,1.5]){
        const base=model.verts.length,id=(x,y,z)=>base+x+2*y+6*z;
        for(let z=0;z<2;z++)for(let y=0;y<3;y++)for(let x=0;x<2;x++)
          model.verts.push([center+(x-.5)*1.44,y-1,(z-.5)*1.16]);
        for(let y=0;y<2;y++)model.cells.push(Array.from({length:8},(_,i)=>id(i&1,y+((i>>1)&1),i>>2)));
      }
      const faces=Cage.topology(model).surface;
      const side=(ci,fi)=>faces.find(f=>f.ci===ci&&f.fi===fi).ids;
      return {model,matching:[side(0,1),side(3,0),side(1,1),side(2,0)],third:side(0,0)};
    });
    await open(patches.matching,'Patch bridge',patches.model);
    await page.click('#on-surface');
    await page.click('#bridge');assert.equal(await apply.isEnabled(),true,await page.textContent('#status'));
    assert.match(await page.textContent('#bridge-prompt'),/2 new cells/);
    await capture('bridge-preview');
    await apply.click();assert.equal(await cells.textContent(),'6 cells');
    assert.match(await selection.textContent(),/^6 faces/);
    await capture('bridge-applied');
    await page.click('#undo');assert.equal(await cells.textContent(),'4 cells');
    assert.match(await selection.textContent(),/^4 faces/);
    await open(patches.matching.slice(0,3),'Mismatched patches',patches.model);
    await page.click('#bridge');assert.equal(await apply.isDisabled(),true);
    assert.match(await page.textContent('#bridge-prompt'),/same number of faces/);
    await page.click('#bridge-cancel');
    await open([...patches.matching,patches.third],'Three islands',patches.model);
    await page.click('#bridge');assert.equal(await apply.isDisabled(),true);
    assert.match(await page.textContent('#bridge-prompt'),/exactly two face islands/);
    await page.click('#bridge-cancel');assert.equal(await cells.textContent(),'4 cells');
    const inset=await page.evaluate(model=>{
      Cage.inset(model,Cage.topology(model).surface.find(f=>f.ci===0&&f.fi===0),.25);
      return JSON.parse(JSON.stringify(model));
    },fixture.model);
    await open([first,second],'Inset bridge',inset);
    await page.click('#bridge');assert.equal(await apply.isEnabled(),true,await page.textContent('#status'));
    await apply.click();assert.equal(await cells.textContent(),'8 cells');
    await page.click('#file-menu summary');
    const download=page.waitForEvent('download');await page.click('#save-project');
    const saved=JSON.parse(fs.readFileSync(await (await download).path(),'utf8'));
    assert.equal(saved.model.frozen,undefined);
    assert.deepEqual(saved.model.detail.controlOffsets,inset.detail.controlOffsets);
    assert.equal(saved.model.detail.panels.length,inset.detail.panels.length);
    assert.equal(saved.model.cells.length,inset.cells.length+1);
    await open(saved.selected,'Saved bridge',saved.model);assert.equal(await cells.textContent(),'8 cells');
    assert.match(await selection.textContent(),/^4 faces/);
    const collapsing=await page.evaluate(()=>{
      // The fitted positions put the creased boxes in contact while their
      // authoring controls still enclose a positive-volume bridge cell.
      const verts=Array.from({length:16},(_,i)=>[(i&1)+2.5*(i>>3),(i>>1)&1,(i>>2)&1]);
      const cells=[0,8].map(start=>Array.from({length:8},(_,i)=>start+i));
      const model={verts,cells,creases:{},blend:0};
      const top=Cage.topology(model);
      for(const edge of [...top.edges.map(e=>e.ids),[1,8],[3,10],[5,12],[7,14]])model.creases[Cage.key(edge)]=1;
      const controlOffsets=verts.map((_,i)=>[i<8?0:-1.5,0,0]);
      model.detail={controlOffsets,restVertices:verts.map((p,i)=>Cage.add(p,controlOffsets[i])),
        restCreases:model.creases,panels:[],tangents:{}};
      return {model,selected:[top.surface.find(f=>f.ci===0&&f.fi===1).ids,top.surface.find(f=>f.ci===1&&f.fi===0).ids]};
    });
    await open(collapsing.selected,'Collapsed fitted wall',collapsing.model);
    await page.click('#bridge');assert.equal(await apply.isDisabled(),true);
    assert.match(await page.textContent('#bridge-prompt'),/fold|collapse/i);
    await page.click('#bridge-cancel');assert.equal(await cells.textContent(),'2 cells');
    assert.match(await selection.textContent(),/^2 faces/);
    // Moving the fitted right box entirely behind the left one gives the
    // candidate a negative enclosed volume with individually valid triangles.
    const reversed=collapsing.model;
    for(let i=8;i<16;i++){
      reversed.detail.controlOffsets[i]=[-5,0,0];
      reversed.detail.restVertices[i]=[reversed.verts[i][0]-5,...reversed.verts[i].slice(1)];
    }
    await open(collapsing.selected,'Reversed fitted volume',reversed);
    await page.click('#bridge');assert.equal(await apply.isDisabled(),true);
    assert.match(await page.textContent('#bridge-prompt'),/volume/);
    await page.click('#bridge-cancel');assert.equal(await cells.textContent(),'2 cells');
    // Inspect the live bridge on a phone, scroll across the inspector, and
    // commit from the same screen without a hardware keyboard.
    const phone=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
    await phone.goto(page.url());await phone.waitForSelector('#element:not(:empty)');
    await phone.locator('#project-input').setInputFiles({name:'Phone bridge.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(fixture))});
    await phone.waitForFunction(()=>document.querySelector('#status').textContent==='Opened Phone bridge.esper.');
    await phone.locator('#bridge').tap();
    const button=phone.locator('#bridge-apply'),bounds=await button.boundingBox();
    assert.ok(await button.isEnabled()&&bounds.y+bounds.height<=844);
    const cdp=await phone.context().newCDPSession(phone),footer=await phone.locator('footer').boundingBox(),y=footer.y+footer.height+75;
    for(const [i,dy] of [0,22,58,113,170].entries())await cdp.send('Input.dispatchTouchEvent',{
      type:i?'touchMove':'touchStart',touchPoints:[{x:285,y:y-dy,id:1}]
    });
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    // A tap during native kinetic scrolling stops the scroll. Tap Apply once
    // the inspector is resting, as a person reading the preview would.
    await phone.evaluate(()=>new Promise(resolve=>{
      let last=scrollY,still=0;
      function check(){still=scrollY===last?still+1:0;last=scrollY;if(still===3)resolve();else requestAnimationFrame(check);}
      requestAnimationFrame(check);
    }));
    assert.ok(await button.isVisible());await button.tap();assert.equal(await phone.textContent('#cells'),'3 cells');
    await phone.locator('#undo').tap();assert.equal(await phone.textContent('#cells'),'2 cells');
    await phone.close();
    assert.deepEqual(errors,[]);
    console.log('Bridge passed endpoint picking, patch preview, invalid selection, cancel, apply, undo/redo and fitted project save/reopen in Chrome.');
  }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
