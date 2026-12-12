// Switch tools while a radius is being typed, a modifier is held or a
// gesture is canceled. The next tool should be ready at the current pointer.
const assert=require('node:assert/strict'),fs=require('node:fs/promises');
const path=require('node:path'),{pathToFileURL}=require('node:url');
const {chromium}=require('playwright');
(async()=>{
  const b=await chromium.launch({executablePath:process.env.CHROME_BIN});
  try{
    const p=await b.newPage({viewport:{width:1270,height:840},hasTouch:true}),errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    await p.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
    await p.waitForSelector('#element:not(:empty)');
    const key=k=>p.keyboard.press(k),hold=()=>p.keyboard.down('d'),release=()=>p.keyboard.up('d');
    const click=id=>p.click('#'+id),active=id=>p.getAttribute('#'+id,'aria-pressed');
    const grab=()=>click('surface-grab'),radius=p.locator('#falloff-radius');
    await p.selectOption('#preset','box');
    await click('proportional');await radius.fill('2.1');await key('Enter');
    await grab();await radius.fill('0.375');await p.click('button[data-tool=r]');
    assert.equal(await radius.inputValue(),'2.1','clicking Rotate must not assign the Grab radius to selection transforms');
    await hold();assert.equal(await radius.inputValue(),'0.375');
    await radius.fill('0.58');await release();
    assert.equal(await radius.inputValue(),'2.1','releasing D must commit to the tool that owns the field');
    const [file]=await Promise.all([p.waitForEvent('download'),key('Control+s')]);
    const original=JSON.parse(await fs.readFile(await file.path(),'utf8'));
    assert.equal(original.workspace.falloffRadius,2.1);
    const v=await p.locator('#viewport').boundingBox(),x=v.x+v.width/2,y=v.y+v.height/2;
    async function pull(){
      await p.mouse.move(x,y);await p.mouse.down();await p.mouse.move(x+54,y-10,{steps:3});
    }
    await click('relax-brush');await hold();await pull();
    await release();await hold();await p.mouse.up();
    assert.equal(await active('surface-grab'),'true','second hold extends the temporary Grab');
    await release();assert.equal(await active('relax-brush'),'true');
    await click('relax-done');await key('Control+z');
    await grab();assert.equal(await radius.inputValue(),'0.58');
    // Read the drawn center after the pointer stops. An extra move would
    // mask an incorrect jump back to the start of the drag.
    for(const action of ['Alt','Escape','Control+z']){
      if(action==='Alt')await p.keyboard.down('Alt');
      await pull();
      if(action!=='Alt')await key(action);
      await p.mouse.up();
      if(action==='Alt')await p.keyboard.up('Alt');
      await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      await p.waitForFunction(([x,y])=>{
        const c=document.querySelector('#overlay'),r=c.getBoundingClientRect();
        const i=Math.floor((x-r.left)*c.width/r.width),j=Math.floor((y-r.top)*c.height/r.height);
        return c.getContext('2d').getImageData(i,j,1,1).data[3]>200;
      },[x+54,y-10],{timeout:3000});
    }
    const cdp=await p.context().newCDPSession(p);
    const touch=(type,touchPoints)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints});
    await touch('touchStart',[{x,y}]);await touch('touchMove',[{x:x+40,y}]);await touch('touchCancel',[]);
    assert.equal(await active('surface-grab'),'true','a lost stroke keeps the persistent tool');
    // A radius expressed in the old document's units would be unusable
    // in a new file three orders of magnitude smaller or larger.
    for(const scale of [0.001,1000]){
      const doc=structuredClone(original),name='Scale'+scale+'.esper';
      doc.model.verts=doc.model.verts.map(pt=>pt.map(t=>t*scale));
      doc.workspace.camera.span*=scale;
      await p.locator('#project-input').setInputFiles({name,mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))});
      await p.waitForFunction(n=>document.querySelector('#status').textContent==='Opened '+n+'.',name);
      await grab();assert.equal(await radius.inputValue(),'','new documents should start in Auto');
      await key('Control+z');await grab();assert.equal(await radius.inputValue(),'0.58','Undo restores the prior document radius');
    }
    await p.selectOption('#preset','curl');await grab();assert.equal(await radius.inputValue(),'');
    assert.deepEqual(errors,[]);
    console.log('Grab handoff, separate radii, D re-entry, brush restoration, cursor position, touch cancellation and document history passed.');
  }finally{await b.close();}
})().catch(error=>{console.error(error);process.exitCode=1});
