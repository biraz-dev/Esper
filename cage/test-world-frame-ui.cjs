// Exercise picking and authoring through the shipped offline editor.
const assert=require('node:assert/strict');
const {readFile}=require('node:fs/promises');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require('playwright');

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
  try{
    const page=await browser.newPage({viewport:{width:960,height:720}}),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
    await page.waitForFunction(()=>document.querySelector('#cells').textContent==='9 cells');
    async function save(){
      await page.click('#file-menu summary');
      const [download]=await Promise.all([page.waitForEvent('download'),page.click('#save-project')]);
      return JSON.parse(await readFile(await download.path(),'utf8'));
    }
    let referenceSpan;
    for(const offset of [[0,0,0],[2e6,-1e6,5e5],[-5e8,2.5e8,-1.25e8]]){
      const model=await page.evaluate(offset=>{
        const m=Cage.box();
        m.verts=m.verts.map(p=>p.map((x,i)=>x+offset[i]));
        return m;
      },offset);
      const workspace={preset:'box',show:true,onSurface:true,material:0,grid:false,
        camera:{target:offset,span:3.3,pitch:0,yaw:0}};
      const doc={format:'esper.cage',version:1,model,workspace,mode:'face',selected:[],active:-1};
      await page.locator('#project-input').setInputFiles({name:'world.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))});
      await page.waitForFunction(()=>document.querySelector('#status').textContent==='Opened world.esper.');
      await page.click('#fit');
      const fitted=await save(),camera=fitted.workspace.camera;
      assert.deepEqual(fitted.model.verts,model.verts);
      if(referenceSpan===undefined)referenceSpan=camera.span;
      assert.ok(Math.abs(camera.span-referenceSpan)<2e-5,'fit span');
      assert.ok(camera.target.every((x,i)=>Math.abs(x-offset[i])<1e-5),'world camera target');
      await page.waitForFunction(()=>{
        const c=document.querySelector('#solid');
        return c.width>1&&c.getContext('2d').getImageData(c.width>>1,c.height>>1,1,1).data[3]===255;
      });
      const rect=await page.locator('#viewport').boundingBox(),x=rect.x+rect.width/2,y=rect.y+rect.height/2;
      await page.mouse.click(x,y);
      const picked=await save();
      assert.deepEqual(picked.selected,[[4,5,7,6]],'exact surface pick selects front face');
      await page.locator('#fit').focus();
      await page.keyboard.press('g');await page.keyboard.press('z');await page.keyboard.type('.003125');await page.keyboard.press('Enter');
      const moved=await save();
      for(let i=0;i<8;i++)assert.deepEqual(moved.model.verts[i],model.verts[i].map((v,k)=>v+(i>=4&&k===2?.003125:0)),'typed world edit');
      await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+18,y+5,{steps:4});await page.mouse.up();
      const dragged=await save();
      assert.ok(dragged.model.verts[4][0]>moved.model.verts[4][0]+.01,'on-surface drag moves world handles');
      await page.click('#undo');assert.deepEqual((await save()).model.verts,moved.model.verts);
      if(offset[0]<0){
        await page.click('#file-menu summary');
        const [download]=await Promise.all([page.waitForEvent('download'),page.click('#export-glb')]);
        const glb=await readFile(await download.path()),length=glb.readUInt32LE(12);
        const scene=JSON.parse(glb.subarray(20,20+length));
        assert.deepEqual(scene.nodes[0].translation,offset,'export worker places GLB at authored controls');
      }
    }
    for(const side of ['Top','Bottom']){
      await page.click('#view-menu summary');await page.getByRole('button',{name:side,exact:true}).click();
      const atPole=await save(),sign=side==='Top'?1:-1;
      const rect=await page.locator('#viewport').boundingBox(),x=rect.x+rect.width/2,y=rect.y+rect.height/2;
      await page.keyboard.down('Alt');await page.mouse.move(x,y);await page.mouse.down();
      await page.mouse.move(x+8,y);await page.mouse.up();await page.keyboard.up('Alt');
      assert.equal((await save()).workspace.camera.pitch,sign*Math.PI/2,'a horizontal orbit preserves the pole view');
      await page.keyboard.down('Alt');await page.mouse.move(x,y);await page.mouse.down();
      await page.mouse.move(x,y+15*sign);await page.mouse.move(x,y+12*sign);await page.mouse.up();await page.keyboard.up('Alt');
      const reversed=await save();
      assert.ok(Math.abs(reversed.workspace.camera.pitch-sign*(Math.PI/2-.027))<1e-9,'pitch responds immediately on reversal');
      assert.deepEqual(reversed.selected,atPole.selected);
    }
    assert.deepEqual(errors,[]);
    console.log('World-space reopen, fitted camera, surface pick, typed translation, direct drag, undo and GLB export passed.');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
