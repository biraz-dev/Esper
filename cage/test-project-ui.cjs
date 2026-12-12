// Run with Playwright on NODE_PATH and an installed Chromium on CHROME_BIN.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {waitForStorage}=require('./test-support/storage.cjs');
async function delayedReads(page,text){
  await page.evaluate(()=>{
    const read=File.prototype.text;
    File.prototype.text=async function(){
      const data=await read.call(this);
      if(this.name!=='Slow.esper')return data;
      return new Promise(resolve=>{window.finishOpen=()=>{delete window.finishOpen;resolve(data);};});
    };
  });
  const file=name=>page.locator('#project-input').setInputFiles({name,mimeType:'application/json',buffer:Buffer.from(text)});
  const start=async()=>{await file('Slow.esper');await page.waitForFunction(()=>!!window.finishOpen);};
  const finish=()=>page.evaluate(()=>window.finishOpen());
  await start();await page.selectOption('#preset','box');await finish();
  assert.equal(await page.textContent('#cells'),'1 cell');
  await start();await page.click('#inset');await finish();
  assert.equal(await page.textContent('#document-name'),'Cage study');assert.equal(await page.textContent('#cells'),'6 cells');
  await start();await page.click('#undo');await finish();
  assert.equal(await page.textContent('#cells'),'1 cell');
  await start();await page.click('#stroke-extrude');
  const origin=await page.locator('#stroke-guide circle').boundingBox(),x=origin.x+origin.width/2,y=origin.y+origin.height/2;
  await page.mouse.move(x,y);await page.mouse.down();
  for(const [dx,dy] of [[-18,-20],[-62,-62],[-120,-95],[-160,-105]])await page.mouse.move(x+dx,y+dy);
  await page.waitForFunction(()=>!document.querySelector('#stroke-apply').disabled);
  await finish();await page.mouse.up();
  assert.ok(await page.isVisible('#stroke-options'),'a late read must leave the drawn stroke in hand');
  await page.click('#stroke-apply');await page.click('#undo');
  assert.equal(await page.textContent('#cells'),'1 cell');
  await page.evaluate(data=>{
    CageRecovery.get=()=>new Promise(resolve=>{window.finishRecovery=()=>resolve(data);});
  },text);
  await page.locator('#file-menu summary').click();await page.click('#recover-project');
  await page.waitForFunction(()=>!!window.finishRecovery);await file('Newer.esper');
  await page.waitForFunction(()=>document.title==='Esper · Newer');
  await page.evaluate(()=>window.finishRecovery());
  assert.equal(await page.textContent('#document-name'),'Newer');
  assert.equal(await page.textContent('#status'),'Opened Newer.esper.');
  await page.click('#undo');assert.equal(await page.title(),'Esper · Cage study');
  await start();await page.keyboard.down('Alt');await page.mouse.move(x,y);await page.mouse.down();
  await page.mouse.move(x+16,y+9);await finish();await page.mouse.up();await page.keyboard.up('Alt');
  assert.equal(await page.title(),'Esper · Slow','looking around while waiting still opens the chosen file');
}
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
 try{
  const context=await browser.newContext({viewport:{width:1080,height:740},acceptDownloads:true});
  const page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const tick=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const title=()=>page.locator('#element').innerText();
  async function fileAction(id){await page.locator('#file-menu summary').click();await page.locator('#'+id).click();}
  async function grab(id){
    const [d]=await Promise.all([page.waitForEvent('download'),fileAction(id)]);
    return fs.readFile(await d.path(),'utf8');
  }
  const supply=async text=>page.locator('#project-input').setInputFiles({name:'Ridge.esper',mimeType:'application/json',buffer:Buffer.from(text)});
  await page.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
  await page.selectOption('#preset','box');await page.click('#inset');await page.locator('#slide').fill('0.75');
  await page.click('#selection-menu summary');await page.click('[data-select="grow"]');
  assert.match(await title(),/^5 faces/);
  await page.keyboard.press('Control+NumpadSubtract');
  assert.match(await title(),/^Face ·/);
  await page.selectOption('#material','2');await tick();
  const selection=await title(),text=await grab('save-project'),doc=JSON.parse(text);
  assert.equal(doc.workspace.material,2);assert.equal(doc.model.cells.length,6);
  await page.selectOption('#preset','curl');assert.equal(await page.textContent('#cells'),'9 cells');
  await page.click('#undo');await tick();assert.equal(await title(),selection);
  await page.click('#redo');await tick();assert.equal(await page.textContent('#cells'),'9 cells');
  await supply(text);await page.waitForFunction(()=>document.querySelector('#document-name').textContent==='Ridge');
  assert.equal(await page.textContent('#cells'),'6 cells');assert.equal(await title(),selection);
  assert.equal(await page.locator('#material').inputValue(),'2');
  await page.click('#undo');await tick();assert.equal(await page.textContent('#cells'),'9 cells');
  await page.click('#redo');await tick();assert.equal(await title(),selection);
  await supply('{"bad":true}');await page.waitForFunction(()=>document.querySelector('#status').textContent.includes('Choose a Esper'));
  assert.equal(await title(),selection);assert.equal(await page.textContent('#cells'),'6 cells');
  const obj=await grab('export-obj');assert.match(obj,/^# Esper/);assert.ok(obj.includes('\nvn '));assert.ok(obj.includes('\nf '));
  const [binaryMesh]=await Promise.all([page.waitForEvent('download'),fileAction('export-glb')]);
  assert.equal(binaryMesh.suggestedFilename(),'Ridge.glb');
  const glb=await fs.readFile(await binaryMesh.path());
  assert.equal(glb.toString('ascii',0,4),'glTF');assert.equal(glb.length,glb.readUInt32LE(8));
  const scene=JSON.parse(glb.toString('utf8',20,20+glb.readUInt32LE(12)));
  assert.equal(scene.accessors[0].count,(obj.match(/^v /gm)||[]).length);
  const [volume]=await Promise.all([page.waitForEvent('download'),fileAction('export-nrrd')]);
  assert.equal(volume.suggestedFilename(),'Ridge.nrrd');
  const bytes=await fs.readFile(await volume.path());
  const headerEnd=bytes.indexOf('\n\n')+2,header=bytes.subarray(0,headerEnd).toString('ascii');
  assert.match(header,/^NRRD0005\n/);
  assert.equal(bytes.length-headerEnd,header.match(/\nsizes: (.+)\n/)[1].split(' ').reduce((n,k)=>n*Number(k),4));
  // A background export owns a different kernel instance. Verify the
  // complete normals and field against a direct evaluation of the saved edit.
  const hashes=await page.evaluate(async model=>{
    const embedded=id=>Uint8Array.from(atob(document.querySelector(id).textContent),c=>c.charCodeAt(0));
    const simd=embedded('#kernel');
    const w=(await WebAssembly.instantiate(WebAssembly.validate(simd)?simd:embedded('#kernel-portable'))).instance.exports;
    const pack=Cage.pack(model),samples=Subdivision.samples(pack),ptr=w.input_ptr(samples.data.length);
    new Float32Array(w.memory.buffer,ptr,samples.data.length).set(samples.data);
    w.prepare(samples.triangles,pack.contacts.length,model.blend);
    async function digest(length){
      const bytes=new Uint8Array(w.memory.buffer,w.export_buffer_ptr(),length).slice();
      return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
    }
    return [await digest(w.export_obj_density(false)),await digest(w.export_nrrd())];
  },doc.model);
  const digest=data=>require('node:crypto').createHash('sha256').update(data).digest('hex');
  assert.deepEqual([digest(obj),digest(bytes)],hashes,'background OBJ and NRRD match the settled project');
  const faceCount=file=>(file.match(/^f /gm)||[]).length;
  await page.locator('#file-menu summary').click();
  await page.selectOption('#mesh-density','fine');
  const pendingDownload=page.waitForEvent('download');
  await page.evaluate(()=>{
    document.querySelector('#export-obj').click();
    const preset=document.querySelector('#preset');
    preset.value='curl';preset.dispatchEvent(new Event('change',{bubbles:true}));
  });
  assert.equal(await page.textContent('#cells'),'9 cells','editing continues during export');
  const fine=await pendingDownload;
  assert.equal(fine.suggestedFilename(),'Ridge.obj','file belongs to the snapshot at export time');
  const fineCount=faceCount(await fs.readFile(await fine.path(),'utf8'));
  assert.ok(Math.abs(fineCount/faceCount(obj)-4)<.1,'fine export resamples the saved ridge');
  await page.click('#undo');await tick();assert.equal(await title(),selection);
  await page.evaluate(()=>{
    document.querySelector('#export-obj').click();
    document.querySelector('#cancel-export').click();
  });
  await page.waitForFunction(()=>document.querySelector('#status').textContent==='Mesh export canceled.');
  assert.equal(await page.isEnabled('#export-obj'),true);
  await page.waitForFunction(()=>sessionStorage.getItem('esper.cage.tab'));
  await waitForStorage(page,async()=>{
    const db=await new Promise(r=>{const req=indexedDB.open('esper-cage');req.onsuccess=()=>r(req.result);});
    const item=await new Promise(r=>{const req=db.transaction('sessions').objectStore('sessions').get(sessionStorage.getItem('esper.cage.tab'));req.onsuccess=()=>r(req.result);});db.close();
    return item&&JSON.parse(item.text).workspace.name==='Ridge';
  });
  await page.reload();await page.waitForFunction(()=>document.querySelector('#document-name').textContent==='Ridge');
  assert.equal(await title(),selection);assert.equal(await page.textContent('#cells'),'6 cells');
  await page.click('#extrude');await tick();assert.equal(await page.textContent('#cells'),'7 cells',await page.textContent('#status'));
  await page.getByRole('button',{name:'Top view',exact:true}).click();await tick();
  assert.equal(await page.textContent('#view-name'),'Top orthographic');
  await page.keyboard.press('Numpad1');await tick();
  assert.equal(await page.textContent('#view-name'),'Front orthographic');assert.equal(await page.getAttribute('body','data-mode'),'face');
  await page.keyboard.press('Control+Numpad3');await tick();assert.equal(await page.textContent('#view-name'),'Left orthographic');
  await page.locator('#frame-selection').click();await tick();
  await page.locator('#grid').click();assert.equal(await page.getAttribute('#grid','aria-pressed'),'false');
  await page.selectOption('#material','3');await page.locator('#light-angle').fill('62');
  const diagnostic=JSON.parse(await grab('save-project'));
  assert.equal(diagnostic.workspace.lightAngle,62);assert.equal(diagnostic.workspace.material,3);
  await page.reload();
  await page.waitForFunction(()=>document.querySelector('#light-angle').value==='62');
  assert.equal(await page.inputValue('#material'),'3');assert.equal(await page.isHidden('#reflection-help'),false);
  await page.selectOption('#material','1');await page.locator('#light-angle').fill('0');
  await page.locator('#lighting-options summary').click();
  await page.locator('#grid').click();await page.selectOption('#preset','curl');await tick();
  if(process.argv[2])await page.screenshot({path:process.argv[2]});
  // A browser that denies IndexedDB can still restore this tab from its
  // session journal, including changes made to the same model object.
  const local=await browser.newContext({viewport:{width:960,height:720}});
  await local.addInitScript(()=>Object.defineProperty(window,'indexedDB',{get(){throw Error('Unavailable');}}));
  const fallback=await local.newPage();fallback.on('pageerror',e=>errors.push(e.message));
  await fallback.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
  await fallback.selectOption('#preset','box');
  await fallback.locator('#blend').fill('0.41');
  await fallback.waitForFunction(()=>JSON.parse(sessionStorage.getItem('esper.cage.pending'))?.model.blend===.41);
  await fallback.locator('#select-border').click();await fallback.locator('#crease').fill('0.72');
  await fallback.waitForFunction(()=>Object.values(JSON.parse(sessionStorage.getItem('esper.cage.pending')).model.creases).filter(v=>v===.72).length===4);
  await fallback.reload();await fallback.waitForFunction(()=>document.querySelector('#cw').textContent==='0.72');
  assert.equal(await fallback.inputValue('#blend'),'0.41');
  assert.equal(await fallback.isEnabled('#recover-project'),true);
  // A window may be left with limits enabled after an earlier crossing.
  // The journal must preserve that pose as well as the next drag preference.
  const crossed=await fallback.evaluate(()=>{
    const doc=JSON.parse(sessionStorage.getItem('esper.cage.pending'));
    doc.workspace.dragLimits=true;
    doc.workspace.symmetry={axis:2,offset:0};
    doc.model.freeform=true;
    doc.model.creases={'2/6':.75,'3/7':.75};
    doc.model.pins=[0,4];
    for(const id of [3,7])doc.model.verts[id][0]=-1.35;
    doc.selected=[[3,7]];doc.active=0;doc.mode='edge';
    return doc;
  });
  await fallback.locator('#project-input').setInputFiles({name:'Crossed.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(crossed))});
  await fallback.waitForFunction(()=>JSON.parse(sessionStorage.getItem('esper.cage.pending'))?.model.freeform===true);
  await fallback.reload();
  await fallback.waitForFunction(()=>document.querySelector('#document-name').textContent==='Crossed');
  assert.ok(await fallback.isChecked('#drag-limits'));
  assert.equal(await fallback.inputValue('#symmetry-axis'),'2');
  assert.equal(await fallback.inputValue('#crease'),'0.75');
  await fallback.uncheck('#drag-limits');
  await fallback.waitForFunction(()=>JSON.parse(sessionStorage.getItem('esper.cage.pending'))?.workspace.dragLimits===false);
  assert.deepEqual(await fallback.evaluate(()=>JSON.parse(sessionStorage.getItem('esper.cage.pending')).model),crossed.model);
  await local.close();
  // A readable older database record can coexist with a newer journal
  // when a write transaction fails. The Recover command must see the edit.
  const mixed=await browser.newContext();
  const journal=await mixed.newPage();journal.on('pageerror',e=>errors.push(e.message));
  await journal.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
  await journal.selectOption('#preset','box');
  await journal.waitForFunction(()=>sessionStorage.getItem('esper.cage.tab'));
  await journal.evaluate(()=>{
    const transaction=IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction=function(stores,mode,...rest){
      if(mode==='readwrite')throw new DOMException('Storage is full','QuotaExceededError');
      return transaction.call(this,stores,mode,...rest);
    };
  });
  await journal.locator('#inset').click();
  await journal.waitForFunction(()=>JSON.parse(sessionStorage.getItem('esper.cage.pending'))?.model.cells.length===6);
  const stamp=await journal.evaluate(()=>sessionStorage.getItem('esper.cage.pending.time'));
  await journal.locator('#file-menu summary').click();await journal.locator('#recover-project').click();
  await journal.waitForFunction(()=>document.querySelector('#status').textContent==='Recovered the last local session.');
  assert.equal(await journal.textContent('#cells'),'6 cells','Recover uses the latest committed journal');
  await journal.waitForFunction(old=>sessionStorage.getItem('esper.cage.pending.time')!==old,stamp);
  const other=await mixed.newPage();
  await other.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
  await other.selectOption('#preset','curl');
  await other.waitForFunction(()=>sessionStorage.getItem('esper.cage.tab'));
  await journal.locator('#file-menu summary').click();await journal.locator('#recover-project').click();
  await journal.waitForFunction(()=>document.querySelector('#cells').textContent==='9 cells');
  await mixed.close();
  await delayedReads(page,text);
  assert.deepEqual(errors,[]);console.log('Chrome save, edited project reopen, background standard/fine OBJ download, cancel, snapshot isolation, preset/file undo and redo, bad load and reload recovery passed.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
