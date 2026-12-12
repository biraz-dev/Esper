// Recreate an artist's pinch in the bundled editor, including file I/O.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {pathToFileURL}=require('node:url'),{chromium}=require('playwright');

function checkMesh(obj){
  assert.doesNotMatch(obj,/NaN|Infinity/);
  const edges=new Map();let count=0;
  for(const line of obj.split('\n')){
    if(!line.startsWith('f '))continue;
    const face=line.slice(2).split(' ').map(s=>Number(s.split('/')[0]));
    count++;
    for(let i=0;i<face.length;i++){
      const a=face[i],b=face[(i+1)%face.length],key=Math.min(a,b)+'/'+Math.max(a,b);
      const dir=a<b?1:2,seen=edges.get(key)||0;
      assert.ok(a>0&&b>0&&a!==b&&!(seen&dir));
      edges.set(key,dir|seen);
    }
  }
  assert.ok(count>100&&[...edges.values()].every(x=>x===3),'every mesh edge has two opposing sides');
  return count;
}

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
  try{
    const p=await browser.newPage({viewport:{width:1180,height:800}}),errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    await p.goto(pathToFileURL(process.argv[2]||path.join(__dirname,'index.html')).href);
    await p.waitForSelector('#element:not(:empty)');
    const guard=p.locator('#drag-limits'),view=p.locator('#viewport'),amount=p.locator('#transform-amount');
    const tick=()=>p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    const key=k=>p.keyboard.press(k);
    async function download(id){
      await p.click('#file-menu summary');
      const [file]=await Promise.all([p.waitForEvent('download'),p.click(id)]);
      return fs.readFile(await file.path(),'utf8');
    }
    const saved=async()=>JSON.parse(await download('#save-project'));
    async function open(doc,name){
      await p.locator('#project-input').setInputFiles({name:name+'.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))});
      await p.waitForFunction(n=>document.querySelector('#status').textContent==='Opened '+n+'.esper.',name);
      await tick();await view.focus();
    }
    async function exact(k,axis,value){
      await view.focus();await key(k);if(axis)await key(axis);
      await amount.fill(String(value));assert.equal(await amount.getAttribute('aria-invalid'),'false',await p.textContent('#status'));
      await key('Enter');await tick();
    }
    assert.equal(await guard.isChecked(),false);
    await p.selectOption('#preset','box');const box=await saved();
    delete box.workspace.dragLimits;box.workspace.onSurface=false;
    box.mode='edge';box.selected=[[3,7]];box.model.creases={'2/6':.75,'3/7':.75};
    await open(box,'Pinch');
    assert.equal(await guard.isChecked(),false,'older documents allow free dragging');
    const v=await view.boundingBox(),k=v.height/box.workspace.camera.span;
    const x=v.x+v.width/2+.72*k*Math.cos(.55),y=v.y+v.height/2+.72*k*(Math.sin(.55)*Math.sin(.32)-Math.cos(.32));
    // Free movement is independent of the number of pointer samples.
    for(const steps of [1,9]){
      await p.mouse.move(x,y);await p.mouse.down();await p.mouse.move(x-2*k,y,{steps});
      assert.equal(await guard.isDisabled(),true);
      assert.equal(await p.locator('#drag-limit[data-visible]').count(),0);
      await p.mouse.up();
      const drag=await saved();
      for(const id of [3,7])assert.ok(Math.abs(drag.model.verts[id][0]-(.72-2*Math.cos(.55)))<.01);
      await p.click('#undo');assert.deepEqual((await saved()).model,box.model);
    }
    await exact('g','x',-1.8);
    const crossed=await saved();
    assert.equal(crossed.model.freeform,true);
    assert.equal(crossed.workspace.dragLimits,false);
    assert.deepEqual(crossed.model.cells,box.model.cells);
    for(const id of [3,7])assert.ok(Math.abs(crossed.model.verts[id][0]+1.08)<1e-12);
    await p.click('#undo');await p.click('#redo');assert.deepEqual((await saved()).model,crossed.model);
    await guard.check();const guarded=await saved();await open(guarded,'Reopen');
    assert.ok(await guard.isChecked());assert.deepEqual((await saved()).model,crossed.model);
    await guard.uncheck();await p.click('#on-surface');await tick();
    if(process.argv[3])await p.screenshot({path:process.argv[3]});
    const faces=checkMesh(await download('#export-obj'));
    await p.click('#relax-brush');await p.selectOption('#brush-kind','relax');
    await p.locator('#brush-global').fill('85');await tick();await p.click('#brush-global-apply');
    const softened=await saved();assert.notDeepEqual(softened.model.verts,crossed.model.verts);
    assert.deepEqual(softened.model.creases,crossed.model.creases);
    await p.click('#relax-done');await p.click('#undo');assert.deepEqual((await saved()).model,crossed.model);
    // Recover the original pose from the other side of the same crease.
    await exact('g','x',1.8);
    const back=await saved();assert.deepEqual(back.model.verts,box.model.verts);
    await exact('s','',0);
    const collapsed=await saved();assert.deepEqual(collapsed.model.verts[3],collapsed.model.verts[7]);
    await p.click('#undo');assert.deepEqual((await saved()).model,back.model);
    // A cell can flatten so completely that there is no surface to hit.
    // Reopen, pick an outer control and pull it out again with On surface on.
    const flat=structuredClone(back);
    flat.workspace.camera={yaw:0,pitch:0,span:3.4,target:[0,0,0]};
    flat.mode='vertex';flat.selected=[];flat.active=-1;
    flat.model.verts.forEach(v=>{v[2]=0;});
    await open(flat,'Flat cage');await p.click('[data-tool="select"]');
    assert.equal(await p.getAttribute('#on-surface','aria-pressed'),'true');
    await p.mouse.click(v.x+v.width/2+.72*k,v.y+v.height/2-.72*k);
    assert.match(await p.textContent('#element'),/Vertex · /);
    await exact('g','z',.8);
    const recovered=await saved();
    assert.equal(recovered.model.verts[recovered.selected[0][0]][2],.8);
    assert.equal(recovered.workspace.onSurface,true);
    await p.click('#undo');assert.deepEqual((await saved()).model,flat.model);
    // Keep the original cage intact when creating a new cell fails.
    const blocked=structuredClone(crossed);
    blocked.mode='face';blocked.selected=[[0,2,3,1]];
    await open(blocked,'Folded source');
    for(const op of ['#extrude','#inset']){
      await p.click(op);
      assert.match(await p.textContent('#status'),/Cell 1.*Relax/);
      assert.deepEqual((await saved()).model,crossed.model);
    }
    assert.deepEqual(errors,[]);
    console.log('Free edge grab, sharp pinch, save/reopen, guard switching, Relax, scale to zero and Undo passed. Closed OBJ faces:',faces);
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
