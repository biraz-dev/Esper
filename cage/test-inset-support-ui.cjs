const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {pathToFileURL}=require('node:url'),{chromium}=require('playwright');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});try{
  const p=await browser.newPage({viewport:{width:1100,height:780}}),errors=[];p.on('pageerror',e=>errors.push(e.message));
  await p.goto(pathToFileURL(path.join(__dirname,'index.html')).href);await p.waitForSelector('#element:not(:empty)');
  const doc=await p.evaluate(()=>{
    const model=Cage.box(),top=Cage.topology(model),end=top.surface.find(f=>f.fi===5),side=top.surface.find(f=>f.fi===0);
    Cage.inset(model,end,.25);
    return {format:'esper.cage',version:1,mode:'face',active:0,selected:[side.ids],model,
      workspace:{name:'Inset carrier',preset:'box',show:true,onSurface:true,material:0,camera:{yaw:-.4,pitch:.17,span:3.4,target:[0,0,0]}}};
  });
  async function load(doc,name){
    await p.locator('#project-input').setInputFiles({name:name+'.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))});
    await p.waitForFunction(n=>document.querySelector('#status').textContent==='Opened '+n+'.esper.',name);
    await p.locator('#viewport').focus();
  }
  async function save(){
    await p.click('#file-menu summary');const [f]=await Promise.all([p.waitForEvent('download'),p.click('#save-project')]);
    return JSON.parse(await fs.readFile(await f.path(),'utf8'));
  }
  async function move(amount){
    await p.locator('#viewport').focus();await p.keyboard.press('w');await p.keyboard.press('x');await p.locator('#transform-amount').fill(String(amount));
    return (await p.getAttribute('#transform-amount','aria-invalid'))==='false';
  }
  for(const prop of [false,true]){
    await load({...doc,workspace:{...doc.workspace,proportional:prop,falloffMode:'surface',falloffRadius:.05}},'Support '+prop);
    assert.ok(await move(.65),await p.textContent('#status'));await p.keyboard.press('Enter');
    const moved=await save();assert.deepEqual(moved.model.cells,doc.model.cells);
    for(const id of doc.selected[0])assert.ok(Math.abs(moved.model.verts[id][0]-doc.model.verts[id][0]-.65)<1e-10);
    for(const id of [1,3,5,7])assert.deepEqual(moved.model.verts[id],doc.model.verts[id]);
    assert.ok(moved.model.verts[12][0]-doc.model.verts[12][0]>.5);
    await p.click('#undo');assert.deepEqual((await save()).model,JSON.parse(JSON.stringify(doc.model)));
    assert.ok(await move(2),'an inset can cross when limits are off');await p.keyboard.press('Escape');
    await p.check('#drag-limits');
    assert.equal(await move(2),false,'the real fold must still be refused');await p.keyboard.press('Escape');
  }
  await load(doc,'Drag side');await p.click('[data-tool="g"]');
  const grip=await p.locator('[data-gizmo-handle="X"] .gizmo-hit').evaluate(stem=>{
    const q=stem.getPointAtLength(.75*stem.getTotalLength()).matrixTransform(stem.getScreenCTM());return [q.x,q.y];
  });
  await p.mouse.move(...grip);await p.mouse.down();await p.mouse.move(grip[0]+105,grip[1],{steps:10});await p.mouse.up();
  const dragged=await save();assert.ok(dragged.model.verts[0][0]-doc.model.verts[0][0]>.32);
  assert.deepEqual(dragged.model.verts[1],doc.model.verts[1]);
  await load({...doc,model:{...doc.model,pins:[12]}},'Pinned detail');
  assert.ok(await move(.65));await p.keyboard.press('Enter');
  assert.deepEqual((await save()).model.verts[12],doc.model.verts[12]);
  await p.click('#undo');await p.check('#drag-limits');
  assert.equal(await move(.65),false,'the pinned rim still limits the move');await p.keyboard.press('Escape');
  const extruded=await p.evaluate(doc=>{
    const m=Cage.box(),t=Cage.topology(m),end=t.surface.find(f=>f.fi===5),side=t.surface.find(f=>f.fi===0);
    Cage.extrude(m,end,.1);return {...doc,model:m,selected:[side.ids]};
  },doc);
  await load(extruded,'Surface extrusion');assert.ok(await move(.65));await p.keyboard.press('Enter');
  const moved=await save();
  const tips=extruded.model.verts.map((v,i)=>i>=8&&v[0]<0?i:null).filter(i=>i!==null);
  for(const id of tips)assert.ok(Math.abs(moved.model.verts[id][0]-extruded.model.verts[id][0]-.65)<1e-10);
  assert.deepEqual(errors,[]);console.log('Inset carrier moved 0.65 with direct and Surface influence, opposite face stayed fixed, shallow extrusion followed, pins and inversion still blocked.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
