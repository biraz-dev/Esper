// The inspection mesh must agree with the downloadable GLB, and inspection
// must leave the authored controls, selection and working camera alone.
const {chromium}=require('playwright'),{pathToFileURL}=require('node:url');
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs/promises');
(async()=>{
  const b=await chromium.launch({executablePath:process.env.CHROME_BIN,args:['--disable-gpu']});
  try{
    const p=await b.newPage({viewport:{width:1220,height:810}});
    const errors=[];p.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
    p.setDefaultTimeout(15000);
    await p.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
    await p.waitForSelector('#element:not(:empty)');
    const click=id=>p.click('#'+id);
    const screenshot=async name=>{if(process.argv[2])await p.screenshot({path:path.join(process.argv[2],name+'.png')});};
    const download=async action=>{
      const [f]=await Promise.all([p.waitForEvent('download'),action()]);
      return fs.readFile(await f.path());
    };
    const project=async()=>JSON.parse(await download(()=>p.keyboard.press('Control+s')));
    const start=async()=>{await p.click('#file-menu summary');await click('preview-mesh');};
    const ready=()=>p.waitForSelector('#mesh-preview[data-ready]');
    const stats=()=>p.textContent('#inspect-stats');
    const image=()=>p.evaluate(()=>{
      const c=document.querySelector('#mesh-preview canvas');
      const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
      let n=0,sum=0,amber=0;
      for(let i=0;i<d.length;i+=4)if(d[i+3]){
        n++;sum+=d[i];if(d[i]>d[i+1]+25)amber++;
      }
      return {n,sum,amber};
    });
    const repaint=()=>p.waitForTimeout(500);
    const original=await project();
    await start();await ready();
    console.log(await stats());await screenshot('mesh-smooth');
    const smooth=await image();
    assert.ok(smooth.n>5000);
    await click('inspect-wire');await repaint();
    const wire=await image();
    assert.equal(wire.n,smooth.n);assert.ok(wire.sum<smooth.sum*.98);
    await screenshot('mesh-wire');
    // Some drivers report travel only in the release packet. Compare
    // against the same orbit with intermediate events, including the case
    // where the primary button lifts while a second button remains held.
    const releaseOnly=async chord=>{
      await p.mouse.move(560,430);await p.mouse.down();
      await p.locator('#mesh-preview canvas').evaluate((el,chord)=>{
        el.dispatchEvent(new PointerEvent(chord?'pointermove':'pointerup',{
          pointerId:1,pointerType:'mouse',button:0,buttons:chord?2:0,
          clientX:630,clientY:490,bubbles:true
        }));
      },chord);
      if(chord)await p.mouse.move(679,550);
      await p.mouse.up();await repaint();
      const moved=await image();
      assert.notEqual(moved.sum,wire.sum);
      await click('inspect-reset');await repaint();
      return moved;
    };
    const pen=await releaseOnly(false);
    assert.deepEqual(await releaseOnly(true),pen,'a secondary button must not extend a finished orbit');
    await p.mouse.move(560,430);await p.mouse.down();await p.mouse.move(630,490,{steps:4});await p.mouse.up();
    await repaint();
    assert.equal((await image()).sum,pen.sum,'a release-only sample applies the same camera travel');
    await p.mouse.wheel(0,-300);await repaint();
    assert.notEqual((await image()).sum,wire.sum);
    await click('inspect-reset');await repaint();assert.deepEqual(await image(),wire);
    const count=async()=>Number((await stats()).split(' triangles')[0].replace(/\D/g,''));
    const standard=await count();
    await p.selectOption('#inspect-density','fine');await ready();
    assert.ok(await count()>standard);
    const file=await download(async()=>{
      await click('inspect-save');
      await p.keyboard.press('Escape');
    });
    const json=JSON.parse(file.toString('utf8',20,20+file.readUInt32LE(12)));
    assert.equal(json.accessors[json.meshes[0].primitives[0].indices].count,3*await count());
    await p.waitForSelector('#mesh-preview',{state:'hidden'});
    assert.deepEqual(await project(),original);
    await p.click('#file-menu summary');
    assert.equal(await p.inputValue('#mesh-density'),'fine');
    const exported=await download(()=>click('export-glb'));
    assert.ok(file.equals(exported),'inspection saves the same GLB bytes as normal export');
    await p.selectOption('#preset','box');
    const doc=await project();
    const m=doc.model;doc.selected=[];doc.active=-1;m.freeform=true;m.blend=0;
    for(const z of [.76,.82,1.12,1.32,1.39]){
      const last=m.cells.at(-1),i=m.verts.length;
      m.verts.push(...m.verts.slice(4,8).map(([x,y])=>[x*.01,y*.01,z]));
      m.cells.push([...last.slice(4),i,i+1,i+2,i+3]);
    }
    doc.workspace.camera={target:[0,0,.3],yaw:Math.PI/2,pitch:.14,span:2.5};
    await p.locator('#project-input').setInputFiles({name:'Needle.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))});
    await p.waitForFunction(()=>document.querySelector('#status').textContent==='Opened Needle.esper.');
    await start();await ready();await click('inspect-wire');await repaint();
    assert.match(await stats(),/refined/);
    console.log(await stats());
    assert.ok((await image()).amber>5);
    await screenshot('mesh-risk');
    await click('inspect-risk');await repaint();assert.equal((await image()).amber,0);
    await p.setViewportSize({width:360,height:650});await repaint();
    await screenshot('mesh-mobile');
    await click('inspect-close');
    // Closing while an extraction is in flight cannot poison a reopened worker.
    await start();await p.keyboard.press('Escape');
    await start();await ready();
    assert.match(await stats(),/refined/);
    await click('inspect-close');
    assert.ok(!await p.isVisible('#mesh-preview'));
    assert.deepEqual(errors,[]);
    console.log('Preview passed extract, orbit, wheel, wire, risk marking, Fine GLB byte matching, reset, dismissal and project isolation.');
  }finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
