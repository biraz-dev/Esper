// Optional arguments are an offline editor HTML and a directory for a mirrored cage capture.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {pathToFileURL}=require('node:url'),{chromium}=require('playwright');

async function main(){
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox','--disable-gpu']});
  try{
    const page=await browser.newPage({viewport:{width:1160,height:800}}),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(pathToFileURL(process.argv[2]||path.join(__dirname,'index.html')).href);
    await page.waitForFunction(()=>document.body.dataset.mode==='face');
    const fixtures=await page.evaluate(()=>{
      const b=Cage.box();
      function parts(centers){
        return {...b,verts:centers.flatMap(c=>b.verts.map(v=>v.map((x,k)=>x+c[k]))),
          cells:centers.map((_,j)=>b.cells[0].map(i=>i+j*8))};
      }
      function splitParts(centers){
        const verts=[],cells=[];
        for(const center of centers){
          const base=verts.length;
          for(const z of [-.72,0,.72])for(const y of [-.72,.72])for(const x of [-.72,.72]){
            verts.push([x+center[0],y+center[1],z+center[2]]);
          }
          for(const layer of [0,4])cells.push(b.cells[0].map(i=>i+base+layer));
        }
        return {...b,verts,cells};
      }
      const centers=[[-1.4,-1.3,0],[-1.4,1.3,0],[1.4,-1.3,0],[1.4,1.3,0]];
      return {b,gap:parts([[-1.32,0,0],[1.32,0,0]]),
        twin:parts(centers),pairedStrips:splitParts(centers),
        faces:Cage.faces,curl:Cage.curl()};
    });
    const {b,gap,twin,faces}=fixtures,view=page.locator('#viewport'),field=page.locator('#transform-amount');
    const side=(m,c,f)=>faces[f].map(i=>m.cells[c][i]);
    const workspace={name:'Symmetry',preset:'box',show:true,onSurface:false,material:0,grid:true,
      camera:{yaw:.52,pitch:.26,span:5.7,target:[0,0,0]}};
    async function open(model,selected,mode='face',w=workspace){
      const doc={format:'esper.cage',version:1,mode,selected,active:0,model,workspace:w};
      await page.locator('#project-input').setInputFiles({name:'Symmetry.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))});
      await page.waitForFunction(()=>document.querySelector('#status').textContent==='Opened Symmetry.esper.');
      await view.focus();
    }
    async function save(){
      await page.click('#file-menu summary');
      const [download]=await Promise.all([page.waitForEvent('download'),page.click('#save-project')]);
      return JSON.parse(await fs.readFile(await download.path(),'utf8'));
    }
    async function assertPaired(model){
      const result=await page.evaluate(async m=>{
        const el=document.querySelector('#kernel'),raw=Uint8Array.from(atob(el.textContent.trim()),c=>c.charCodeAt(0));
        const w=(await WebAssembly.instantiate(raw,{})).instance.exports;
        const map=Symmetry.plan(w,m,{axis:0,offset:0}).partners,top=Cage.topology(m);
        return {pairs:map.every((j,i)=>map[j]===i),incidence:[...top.all.values()].every(f=>f.count<=2),faces:top.surface.length};
      },model);
      assert.ok(result.pairs&&result.incidence);return result;
    }
    async function number(id,value){
      const input=page.locator(id);await input.fill(String(value));await input.press('Enter');
    }
    async function transform(key,axis,value){
      await view.focus();await page.keyboard.press(key);await page.keyboard.press(axis);await field.fill(String(value));
      assert.equal(await field.getAttribute('aria-invalid'),'false',await page.textContent('#status'));
      await field.press('Enter');
    }
    async function enable(){await page.selectOption('#symmetry-axis','0');assert.equal(await page.locator('#symmetry-axis').inputValue(),'0',await page.textContent('#status'));}
    const pick=[side(b,0,1)];
    await open(b,pick);assert.equal(await page.locator('#symmetry-position').isVisible(),false);await enable();
    await transform('w','x',.2);
    let doc=await save();assert.equal(doc.workspace.symmetry.axis,0);
    for(let i=0;i<8;i++)assert.ok(Math.abs(doc.model.verts[i][0]-Math.sign(b.verts[i][0])*.92)<1e-8);
    await assertPaired(doc.model);
    await page.click('#proportional');await page.click('#preserve-volume');
    await transform('r','z',9);await assertPaired((await save()).model);await page.click('#undo');
    await page.click('#proportional');
    await page.click('#undo');assert.deepEqual((await save()).model.verts,b.verts);
    await transform('r','z',18);doc=await save();await assertPaired(doc.model);
    assert.ok(Math.abs(doc.model.verts[1][0]-b.verts[1][0])>.1,'rotation bends the picked side');await page.click('#undo');
    await transform('e','y',1.15);await assertPaired((await save()).model);await page.click('#undo');
    await page.click('#extrude');doc=await save();assert.equal(doc.model.cells.length,3,await page.textContent('#status'));
    assert.equal(doc.selected.length,1,'the handle stays on the picked side');await assertPaired(doc.model);
    await number('#extrude-distance',.43);doc=await save();await assertPaired(doc.model);
    await open(b,pick);await enable();await page.click('#inset');doc=await save();assert.equal(doc.model.cells.length,5);
    await assertPaired(doc.model);await page.click('#undo');assert.deepEqual((await save()).model.verts,b.verts);
    await page.click('#extrude');await number('#extrude-distance',-.18);doc=await save();assert.equal(doc.model.cells.length,10);
    await assertPaired(doc.model);await number('#extrude-distance',-1.4);doc=await save();assert.equal(doc.model.cells.length,4);
    await assertPaired(doc.model);
    await open(b,[[1,3]],'edge');await enable();await page.click('#cw');
    await field.fill('.65');await field.press('Enter');doc=await save();
    assert.equal(doc.model.creases['1/3'],.65);assert.equal(doc.model.creases['0/2'],.65);
    await page.click('#undo');assert.deepEqual((await save()).model.creases,{});
    await open(b,[[0,1]],'edge',{...workspace,onSurface:true});await enable();await page.click('#split');
    doc=await save();assert.equal(doc.model.cells.length,2);await assertPaired(doc.model);
    await number('#loop-position',25);doc=await save();assert.equal(doc.model.cells.length,3);await assertPaired(doc.model);
    assert.ok(doc.model.verts.some(p=>Math.abs(p[0]-.36)<1e-8));
    assert.ok(doc.model.verts.some(p=>Math.abs(p[0]+.36)<1e-8));
    await page.click('#select-new-loop');await number('#loop-position',50);doc=await save();assert.equal(doc.selected.length,4);
    await number('#loop-position',72);doc=await save();assert.equal(doc.selected.length,8);await assertPaired(doc.model);
    await open(twin,[[16,18]],'edge');await enable();await page.click('#split');await number('#loop-position',29);
    doc=await save();assert.equal(doc.model.cells.length,6);await assertPaired(doc.model);
    await open({...b,pins:[0]},pick);await enable();await transform('w','x',.15);doc=await save();await assertPaired(doc.model);
    assert.deepEqual(doc.model.verts[0],b.verts[0]);assert.deepEqual(doc.model.verts[1],b.verts[1]);
    await open(gap,[side(gap,0,1)]);await enable();await page.click('#extrude');await number('#extrude-distance',.83);
    doc=await save();assert.equal(doc.model.cells.length,4,await page.textContent('#status'));
    assert.equal(doc.model.verts.filter(p=>Math.abs(p[0])<1e-8).length,4,'one shared center ring');
    assert.equal((await assertPaired(doc.model)).faces,18);
    await number('#extrude-distance',.2);doc=await save();assert.equal(doc.model.verts.length,24);
    assert.equal((await assertPaired(doc.model)).faces,20);
    await open(twin,[side(twin,2,3)]);await enable();await page.click('#extrude');
    await number('#extrude-distance',1.4);doc=await save();assert.equal(doc.model.cells.length,6);
    assert.equal(doc.model.verts.length,twin.verts.length,'both stationary receivers share their controls with the welded layer');
    await assertPaired(doc.model);
    await open(twin,[side(twin,2,3),side(twin,3,2)],'face',{...workspace,onSurface:true});await enable();await page.click('#bridge');
    assert.equal(await page.locator('#bridge-apply').isDisabled(),false,await page.textContent('#status'));
    if(process.argv[3]){await fs.mkdir(process.argv[3],{recursive:true});await view.screenshot({path:path.join(process.argv[3],'symmetry-bridge.png')});}
    await page.click('#bridge-apply');doc=await save();assert.equal(doc.model.cells.length,6);
    await assertPaired(doc.model);assert.equal(doc.selected.length,8);await page.click('#undo');
    assert.deepEqual((await save()).model.cells,twin.cells);
    const strips=fixtures.pairedStrips,strip=[side(strips,4,3),side(strips,5,3)];
    await open(strips,strip);await enable();await page.click('#extrude');doc=await save();
    assert.equal(doc.model.cells.length,12);assert.equal(doc.model.verts.length,60);assert.equal(doc.selected.length,2);
    await assertPaired(doc.model);await page.click('#undo');await page.click('#inset');doc=await save();
    assert.ok(doc.model.cells.length>8);assert.equal(doc.selected.length,2);await assertPaired(doc.model);
    await open(strips,strip.concat([side(strips,6,2),side(strips,7,2)]));await enable();await page.click('#bridge');
    assert.equal(await page.locator('#bridge-apply').isDisabled(),false,await page.textContent('#status'));
    await page.click('#bridge-apply');doc=await save();assert.equal(doc.model.cells.length,12);
    assert.equal(doc.model.verts.length,48);await assertPaired(doc.model);
    await open(fixtures.curl,[side(fixtures.curl,8,5)]);
    await page.selectOption('#symmetry-axis','0');
    assert.equal(await page.locator('#symmetry-axis').inputValue(),'');assert.match(await page.textContent('#status'),/match/);
    await page.selectOption('#symmetry-axis','2');assert.equal(await page.locator('#symmetry-axis').inputValue(),'2');
    assert.deepEqual(errors,[]);
    console.log('Mirrored transforms, proportional bend, pins, crease, paired extrusion and inset, bilateral cuts, shared welds, mirrored loops, double bridge, save and Undo passed.');
  }finally{await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
