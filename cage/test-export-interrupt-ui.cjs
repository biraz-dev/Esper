// Exercise actual worker bytes, File menu pointer dismissal and the active modeling prompt.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {pathToFileURL}=require('node:url'),{chromium}=require('playwright');

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined});
  try{
    const page=await browser.newPage({viewport:{width:920,height:680},acceptDownloads:true});
    const files=[],errors=[];page.on('download',file=>files.push(file));page.on('pageerror',e=>errors.push(e.message));
    await page.addInitScript(()=>{
      const Native=Worker;window.holdExport=false;window.exportReplies=[];
      window.Worker=class extends Native{
        set onmessage(handler){super.onmessage=event=>{
          if(window.holdExport)window.exportReplies.push(()=>handler.call(this,event));
          else handler.call(this,event);
        };}
      };
    });
    await page.goto(pathToFileURL(process.argv[2]||path.join(__dirname,'index.html')).href);
    await page.waitForSelector('#element:not(:empty)');await page.selectOption('#preset','box');
    const menu=()=>page.click('#file-menu summary');
    async function save(){
      const file=page.waitForEvent('download');await page.keyboard.press('Control+s');
      return JSON.parse(await fs.readFile(await (await file).path(),'utf8'));
    }
    async function open(doc,name){
      await page.locator('#project-input').setInputFiles({name:name+'.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))});
      await page.waitForFunction(n=>document.querySelector('#status').textContent==='Opened '+n+'.esper.',name);
    }
    const doc=await save();doc.workspace.camera={yaw:0,pitch:0,span:5,target:[0,0,0]};
    const source='Brush box';await open(doc,source);
    await menu();const box=await page.locator('#export-glb').boundingBox(),view=await page.locator('#viewport').boundingBox();
    const x=box.x+box.width/2,y=box.y+box.height/2;await menu();
    // A plain front view places the editable face directly below the menu item.
    doc.workspace.camera.target=[(view.x+view.width/2-x)*5/view.height,(y-view.y-view.height/2)*5/view.height,0];
    await open(doc,source);await page.click('#relax-brush');await page.selectOption('#brush-kind','inflate');
    await page.mouse.move(x,y);assert.equal(await page.getAttribute('#relax-ring','data-state'),'ready');
    await menu();let pending=page.waitForEvent('download');await page.mouse.dblclick(x,y,{delay:30});
    const reference=await fs.readFile(await (await pending).path());assert.deepEqual((await save()).model,doc.model);
    assert.deepEqual((await save()).selected,doc.selected);assert.equal(await page.isVisible('#file-menu .file-actions'),false);
    for(const [offset,wait] of [[22,0],[0,650]]){
      await menu();pending=page.waitForEvent('download');await page.click('#export-glb');if(wait)await page.waitForTimeout(wait);
      await page.mouse.click(x+offset,y);await pending;assert.notDeepEqual((await save()).model,doc.model);
      await page.click('#undo');assert.deepEqual((await save()).model,doc.model);
    }
    await page.click('#relax-done');
    // Save dismisses the same popup. Put the brush directly under that row.
    await menu();const saveBox=await page.locator('#save-project').boundingBox();await menu();
    const sx=saveBox.x+saveBox.width/2,sy=saveBox.y+saveBox.height/2;
    doc.workspace.camera.target=[(view.x+view.width/2-sx)*5/view.height,(sy-view.y-view.height/2)*5/view.height,0];
    await open(doc,'Save over brush');await page.click('#relax-brush');await page.selectOption('#brush-kind','inflate');
    await page.mouse.move(sx,sy);assert.equal(await page.getAttribute('#relax-ring','data-state'),'ready');
    await menu();pending=page.waitForEvent('download');await page.mouse.dblclick(sx,sy,{delay:20});
    const saved=JSON.parse(await fs.readFile(await (await pending).path(),'utf8'));
    assert.deepEqual((await save()).model,saved.model,'double-clicking Save must not paint through the popup');
    await page.click('#relax-done');
    for(const invalid of [false,true]){
      await open(doc,source);await page.evaluate(()=>window.holdExport=true);await menu();await page.click('#export-glb');
      await page.waitForFunction(()=>window.exportReplies.length===1);
      await open(doc,'Second box');await page.locator('#viewport').focus();await page.keyboard.press('r');await page.keyboard.press('z');
      if(invalid)await page.locator('#transform-amount').fill('1..2');
      const prompt=await page.textContent('#status'),count=files.length;
      pending=page.waitForEvent('download');await page.evaluate(()=>{window.holdExport=false;window.exportReplies.shift()();});
      const completed=await pending;assert.equal(completed.suggestedFilename(),source+'.glb');
      assert.deepEqual(await fs.readFile(await completed.path()),reference);
      assert.equal(files.length,count+1);assert.equal(await page.textContent('#status'),prompt);assert.ok(await page.isVisible('#transform-hud'));
      assert.match(await page.textContent('#export-result'),/Brush box\.glb.*Exported/);await page.keyboard.press('Escape');
    }
    assert.deepEqual(errors,[]);console.log('File export kept the active brush, fast and deliberate strokes, numeric prompts, original filename and original mesh bytes.');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
