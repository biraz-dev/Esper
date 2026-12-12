const {chromium}=require('playwright');
const assert=require('node:assert/strict'),path=require('node:path');
const {pathToFileURL}=require('node:url');
const {waitForStorage}=require('./test-support/storage.cjs');

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
  const url=pathToFileURL(path.join(__dirname,'index.html')).href;
  try{
    // A second window can already be open when the first checkpoint arrives.
    {
      const context=await browser.newContext();
      const first=await context.newPage(),second=await context.newPage();
      for(const page of [first,second]){
        await page.goto(url);await page.waitForSelector('#element:not(:empty)');
      }
      assert.ok(await second.isDisabled('#recover-project'));
      await first.selectOption('#preset','box');await first.click('#inset');
      await waitForStorage(first,async()=>JSON.parse(await CageRecovery.get(false))?.model.cells.length===6);
      await first.close();await second.click('#file-menu summary');
      await second.click('#recover-project',{timeout:4000});
      await second.waitForFunction(()=>document.querySelector('#cells').textContent==='6 cells');
      await second.click('#undo');
      assert.equal(await second.textContent('#cells'),'9 cells');
      await context.close();
    }
    // Keep a write pending while a newer project is saved elsewhere. A
    // reload should restore this window, while Recover should find the other.
    {
      const context=await browser.newContext();
      const first=await context.newPage(),second=await context.newPage();
      await first.goto(url);await first.selectOption('#preset','box');
      await first.waitForFunction(()=>!!sessionStorage.getItem('esper.cage.tab'));
      await first.evaluate(()=>{
        CageRecovery.put=()=>{window.waitingForDisk=true;return new Promise(()=>{});};
      });
      await first.click('#inset');await first.waitForFunction(()=>window.waitingForDisk);
      await second.goto(url);await second.selectOption('#preset','horns');
      await waitForStorage(second,async()=>JSON.parse(await CageRecovery.get(false))?.workspace.preset==='horns');
      await first.reload();await first.waitForFunction(()=>document.querySelector('#cells').textContent==='6 cells');
      assert.equal(await first.evaluate(async()=>JSON.parse(await CageRecovery.get(false)).workspace.preset),'horns');
      await first.click('#file-menu summary');await first.click('#recover-project');
      await first.waitForFunction(()=>document.title==='Esper · Twin horns');
      await first.click('#undo');
      assert.equal(await first.textContent('#cells'),'6 cells');
      await context.close();
    }
    for(const fallback of [false,true]){
      const context=await browser.newContext(),page=await context.newPage(),errors=[];
      page.on('pageerror',e=>errors.push(e.message));
      if(fallback)await page.addInitScript(()=>Object.defineProperty(window,'indexedDB',{get(){throw Error('Unavailable');}}));
      await page.goto(url);await page.selectOption('#preset','box');
      await page.waitForFunction(fallback=>sessionStorage.getItem(fallback?'esper.cage.pending':'esper.cage.tab'),fallback);
      const journal=await page.evaluate(()=>{
        const el=id=>document.getElementById(id);
        el('inset').click();
        window.dispatchEvent(new KeyboardEvent('keydown',{key:'g'}));
        window.dispatchEvent(new KeyboardEvent('keydown',{key:'x'}));
        const field=el('transform-amount');field.value='.125';field.dispatchEvent(new Event('input',{bubbles:true}));
        if(el('transform-hud').hidden||el('transform-apply').disabled)throw Error('Expected a live valid transform.');
        window.dispatchEvent(new Event('pagehide'));
        return JSON.parse(sessionStorage.getItem('esper.cage.pending'));
      });
      assert.equal(journal.model.cells.length,6,'immediate departure retains the committed inset');
      assert.ok(journal.model.frozen,'the following provisional transform must not enter recovery');
      await page.reload();await page.waitForFunction(()=>document.querySelector('#cells').textContent==='6 cells');
      assert.equal(await page.locator('#transform-hud').isHidden(),true);
      const recovered=await page.evaluate(()=>{
        document.getElementById('extrude').click();
        const original=+document.getElementById('extrude-distance').value;
        const range=document.getElementById('extrude-range');range.value='.21';
        range.dispatchEvent(new Event('input',{bubbles:true}));
        // The background tab can remain inside a live edit past the debounce.
        return {original,preview:+document.getElementById('extrude-distance').value};
      });
      assert.equal(recovered.preview,.21);assert.notEqual(recovered.original,.21);
      await waitForStorage(page,async({fallback,height})=>{
        let text;
        if(fallback)text=sessionStorage.getItem('esper.cage.pending');
        else{
          const db=await new Promise(r=>{const q=indexedDB.open('esper-cage');q.onsuccess=()=>r(q.result);});
          const row=await new Promise(r=>{const q=db.transaction('sessions').objectStore('sessions').get(sessionStorage.getItem('esper.cage.tab'));q.onsuccess=()=>r(q.result);});
          db.close();text=row?.text;
        }
        if(!text)return false;
        const {model}=JSON.parse(text);
        return model.cells.length===7&&Math.abs(Math.max(...model.verts.map(v=>v[2]))-height)<1e-6;
      },{fallback,height:.72+recovered.original});
      assert.equal(+await page.locator('#extrude-distance').inputValue(),.21);
      assert.deepEqual(errors,[]);await context.close();
    }
    // A checkpoint can temporarily lose both its database and its journal.
    // When storage recovers, departure alone must protect that same edit.
    {
      const context=await browser.newContext(),page=await context.newPage();
      await page.goto(url);await page.selectOption('#preset','box');
      await page.waitForFunction(()=>!!sessionStorage.getItem('esper.cage.tab'));
      await page.evaluate(()=>{
        window.blockRecovery=true;
        const tx=IDBDatabase.prototype.transaction,put=Storage.prototype.setItem;
        IDBDatabase.prototype.transaction=function(stores,mode,...args){
          if(window.blockRecovery&&mode==='readwrite')throw new DOMException('Storage unavailable','UnknownError');
          return tx.call(this,stores,mode,...args);
        };
        Storage.prototype.setItem=function(key,value){
          if(window.blockRecovery&&key==='esper.cage.pending')throw new DOMException('Journal full','QuotaExceededError');
          return put.call(this,key,value);
        };
      });
      await page.click('#inset');
      await page.waitForFunction(()=>document.querySelector('#status').textContent.includes('Use Save project'));
      const notice=page.locator('#recovery-notice');
      await page.click('#file-menu summary');assert.ok(await notice.isVisible());
      await page.evaluate(()=>{window.blockRecovery=false;});
      await page.reload();await page.waitForFunction(()=>document.querySelector('#cells').textContent==='6 cells');
      assert.ok(await notice.isHidden());await context.close();
    }
    // The native preset menu accepts keyboard input while Wasm starts.
    {
      const context=await browser.newContext(),page=await context.newPage();
      await page.addInitScript(()=>{
        if(!sessionStorage.getItem('pause-kernel'))return;
        const instantiate=WebAssembly.instantiate.bind(WebAssembly);
        WebAssembly.instantiate=async(...args)=>{
          await new Promise(resolve=>{window.resumeKernel=resolve;});return instantiate(...args);
        };
      });
      await page.goto(url);await page.waitForSelector('#element:not(:empty)');
      await page.selectOption('#preset','handle');
      await waitForStorage(page,async()=>JSON.parse(await CageRecovery.get(false))?.workspace.preset==='handle');
      await page.evaluate(()=>sessionStorage.setItem('pause-kernel','yes'));
      await page.reload();await page.waitForFunction(()=>!!window.resumeKernel);
      await page.locator('#preset').focus();await page.keyboard.press('Home');await page.keyboard.press('ArrowDown');
      assert.equal(await page.inputValue('#preset'),'box');
      await page.evaluate(()=>{sessionStorage.removeItem('pause-kernel');window.resumeKernel();});
      await waitForStorage(page,async()=>JSON.parse(await CageRecovery.get(false))?.workspace.preset==='box');
      assert.equal(await page.textContent('#cells'),'1 cell');
      await page.reload();await page.waitForFunction(()=>document.querySelector('#cells').textContent==='1 cell');
      assert.equal(await page.inputValue('#preset'),'box');
      const burst=await page.evaluate(async()=>{
        const current=JSON.parse(await CageRecovery.get(false)),puts=[];
        const write=IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put=function(row,...args){
          if(this.name==='sessions')puts.push(JSON.parse(row.text).workspace.name);
          return write.call(this,row,...args);
        };
        try{
          const saved=await Promise.all(['One','Two','Three','Four'].map(name=>{
            current.workspace.name=name;return CageRecovery.put(JSON.stringify(current));
          }));
          return {puts,saved,latest:JSON.parse(await CageRecovery.get(false)).workspace.name};
        }finally{IDBObjectStore.prototype.put=write;}
      });
      assert.deepEqual(burst,{puts:['One','Four'],saved:[true,true,true,true],latest:'Four'});
      await context.close();
    }
    // Keep the camera moving until another database reader sees the edit.
    {
      const context=await browser.newContext(),page=await context.newPage();
      await page.goto(url);await page.waitForSelector('#element:not(:empty)');
      await page.selectOption('#preset','box');
      const storedCells=async count=>JSON.parse(await CageRecovery.get(false))?.model.cells.length===count;
      await waitForStorage(page,storedCells,1);
      await page.click('#inset');
      await page.evaluate(()=>{
        const view=document.querySelector('#viewport'),rect=view.getBoundingClientRect();
        let ticks=0;
        window.navigationTimer=setInterval(()=>view.dispatchEvent(new WheelEvent('wheel',{
          bubbles:true,cancelable:true,deltaY:++ticks%2?8:-8,clientX:rect.x+rect.width/2,clientY:rect.y+rect.height/2
        })),60);
      });
      try{await waitForStorage(page,storedCells,6);}
      finally{await page.evaluate(()=>clearInterval(window.navigationTimer));await context.close();}
    }
    // Hold only the prior-session read. The user may already be working in
    // the fresh scene when a slow storage device returns the old project.
    const page=await browser.newPage();
    await page.addInitScript(()=>{
      if(!sessionStorage.getItem('test-delay-restore'))return;
      const get=IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get=function(key){
        const req=get.call(this,key);
        if(this.name!=='sessions')return req;
        const delayed={};
        req.onsuccess=()=>{const saved=req.result;window.completeRestore=()=>{delayed.result=saved;delayed.onsuccess();};};
        req.onerror=()=>delayed.onerror?.();return delayed;
      };
    });
    await page.goto(url);await page.selectOption('#preset','box');
    await page.waitForFunction(()=>!!sessionStorage.getItem('esper.cage.tab'));
    await page.evaluate(()=>sessionStorage.setItem('test-delay-restore','1'));
    await page.reload();await page.waitForFunction(()=>!!window.completeRestore);
    await page.selectOption('#material','2');
    await page.evaluate(()=>window.completeRestore());
    await page.waitForFunction(()=>!document.getElementById('recover-project').disabled);
    assert.equal(await page.locator('#cells').innerText(),'9 cells');
    assert.equal(await page.inputValue('#material'),'2');
    // Inspecting an older model's history must leave the other window's
    // more recently edited document at the top of Recover last session.
    const context=await browser.newContext(),older=await context.newPage(),newer=await context.newPage();
    await older.goto(url);await older.selectOption('#preset','curl');await older.click('#inset');
    await waitForStorage(older,async()=>JSON.parse(await CageRecovery.get(false))?.model.cells.length===14);
    await newer.goto(url);await newer.selectOption('#preset','horns');
    await newer.waitForFunction(()=>!!sessionStorage.getItem('esper.cage.tab'));
    const fresh=await context.newPage();
    await fresh.goto(url);await fresh.waitForFunction(()=>!document.getElementById('recover-project').disabled);
    await fresh.click('#history-menu-button');await fresh.keyboard.press('Escape');await fresh.waitForTimeout(550);
    assert.equal(await fresh.evaluate(()=>sessionStorage.getItem('esper.cage.tab')),null,'An untouched new window leaves saved projects in place');
    await fresh.close();
    await older.bringToFront();
    await older.evaluate(()=>{
      const put=CageRecovery.put;window.recoveryPayloads=0;
      CageRecovery.put=text=>{window.recoveryPayloads++;return put(text);};
    });
    await older.click('#history-menu-button');await older.keyboard.press('Escape');
    await older.waitForTimeout(550);
    assert.equal(await older.evaluate(()=>window.recoveryPayloads),0,'Reading history leaves the committed checkpoint untouched');
    await older.focus('#viewport');await older.keyboard.press('g');await older.keyboard.press('x');
    await older.fill('#transform-amount','.125');await older.keyboard.press('Escape');
    await older.waitForTimeout(550);
    assert.equal(await older.evaluate(()=>window.recoveryPayloads),0,'Canceling a preview keeps the newer window first');
    await older.click('#file-menu summary');await older.click('#recover-project');
    await older.waitForFunction(()=>document.title==='Esper · Twin horns');
    await older.waitForFunction(()=>window.recoveryPayloads===1);
    await older.getByRole('button',{name:'Top view',exact:true}).click();
    await older.waitForFunction(()=>window.recoveryPayloads===2);
    const sessionId=await older.evaluate(()=>sessionStorage.getItem('esper.cage.tab'));
    await older.reload();
    await older.waitForFunction(()=>document.querySelector('#view-name').textContent==='Top orthographic');
    await older.click('#grid');
    await waitForStorage(older,async()=>JSON.parse(await CageRecovery.get(false))?.workspace.grid===true);
    assert.equal(await older.evaluate(()=>sessionStorage.getItem('esper.cage.tab')),sessionId,'An app reload retains its recovery slot');
    const popupEvent=older.waitForEvent('popup');
    await older.evaluate(()=>{window.open(location.href,'_blank');});
    const copy=await popupEvent;
    await copy.waitForFunction(()=>document.title==='Esper · Twin horns');
    await copy.selectOption('#preset','box');
    await copy.waitForFunction(id=>sessionStorage.getItem('esper.cage.tab')!==id,sessionId);
    await older.reload();await older.waitForFunction(()=>document.title==='Esper · Twin horns');
    await context.close();
    console.log('Committed edits recover during unfinished transforms and sliders through IndexedDB and the journal. Slow startup recovery preserves a new interaction.');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
