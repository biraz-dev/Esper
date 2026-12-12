// Run against the offline editor. A second argument captures the edited fixture.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {chordedDrag}=require('./test-support/chorded-drag.cjs');
const {pathToFileURL}=require('node:url'),{chromium}=require('playwright');
const sides=[[0,4,6,2],[1,3,7,5],[0,1,5,4],[2,6,7,3],[0,2,3,1],[4,5,7,6]];
function study(){
  const model={verts:[],cells:[],creases:{},blend:.18};
  for(const [lo,hi] of [[[-2.5,-.4,-.43],[2.5,.4,.43]],[[-1.6,.04,-.36],[-.84,1.5,.36]],[[.84,.04,-.36],[1.6,1.5,.36]]]){
    const base=model.verts.length;
    for(let i=0;i<8;i++){
      model.verts.push([0,1,2].map(k=>i&(1<<k)?hi[k]:lo[k]));
      for(const b of [1,2,4])if(!(i&b))model.creases[(base+i)+'/'+(base+i+b)]=1;
    }
    model.cells.push(Array.from({length:8},(_,i)=>base+i));
  }
  return {format:'esper.cage',version:1,mode:'face',selected:[],active:-1,model,
    workspace:{show:false,preset:'box',grid:false,material:0,onSurface:true,camera:{yaw:.15,pitch:.32,span:4.1,target:[0,.37,0]}}};
}
function weldStudy(){
  const doc=study(),m={verts:[],cells:[],creases:{},blend:.18};
  for(let i=0;i<2;i++){
    const base=m.verts.length;
    for(let j=0;j<8;j++){const ring=(j&1)+i,c=[[-1.6,-.25,.54],[0,0,.50],[1.35,1.05,.27]][ring];m.verts.push([c[0],c[1]+(j&2?c[2]:-c[2]),j&4?c[2]:-c[2]]);}
    m.cells.push(Array.from({length:8},(_,j)=>base+j));
  }
  doc.model=m;doc.selected=[sides[1].map(i=>m.cells[0][i]),sides[0].map(i=>m.cells[1][i])];doc.active=0;doc.workspace.camera.span=3.85;return doc;
}
function pairedWelds(source){
  const doc=structuredClone(source),m=source.model,n=m.verts.length;
  const left=m.verts.map(([x,y,z])=>[x-2.3,y,z]);
  doc.selected=[];doc.active=-1;
  doc.workspace.camera={yaw:0,pitch:.26,span:6.1,target:[0,.3,0]};
  doc.model={verts:left.concat(left.map(([x,y,z])=>[-x,y,z])),creases:{},blend:.18,
    cells:m.cells.concat(m.cells.map(cell=>cell.map((_,i)=>n+cell[i^1]))),
    junctions:{welds:m.junctions.welds.concat(m.junctions.welds.map(r=>r.map(edge=>edge.map(i=>i+n))))}};
  return doc;
}
function grid(bytes){
  const begin=bytes.indexOf('\n\n')+2,header=bytes.toString('ascii',0,begin);
  const sizes=header.match(/^sizes: (.*)$/m)[1].split(' ').map(Number),x0=Number(header.match(/space origin: \(([^,]+)/)[1]);
  const step=Number(header.match(/space directions: \(([^,]+)/)[1]);
  return {sizes,x0,step,bytes:bytes.subarray(begin)};
}
async function main(){
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox','--disable-gpu']});
 try{
  const page=await browser.newPage({viewport:{width:1260,height:850}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  if(process.env.PORTABLE_JUNCTION==='1')await page.addInitScript(()=>{
    const validate=WebAssembly.validate.bind(WebAssembly);
    WebAssembly.validate=()=>{WebAssembly.validate=validate;return false;};
  });
  await page.goto(pathToFileURL(process.argv[2]||path.join(__dirname,'index.html')).href);await page.waitForSelector('#element:not(:empty)');
  const knob=page.locator('.junction-knob'),width=page.locator('#junction-width'),tool=page.locator('#junction-tool');
  async function open(doc,name){await page.locator('#project-input').setInputFiles({name:name+'.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))});await page.waitForFunction(n=>document.querySelector('#status').textContent==='Opened '+n+'.esper.',name);}
  async function file(id){await page.click('#file-menu summary');const [d]=await Promise.all([page.waitForEvent('download'),page.click(id)]);return fs.readFile(await d.path());}
  async function saved(){return JSON.parse(await file('#save-project'));}
  async function drag(handle,dx,cancel=false){const b=await handle.boundingBox(),x=b.x+b.width/2,y=b.y+b.height/2;
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+dx,y,{steps:5});if(cancel)await page.keyboard.press('Escape');await page.mouse.up();}
  async function waitHandles(n){await page.waitForFunction(n=>document.querySelectorAll('#junction-overlay[data-ready=true] .junction-knob').length===n,n);}
  const source=study();await open(source,'Twin joins');const originalGrid=grid(await file('#export-nrrd'));
  await tool.click();await waitHandles(2);const left=(await knob.nth(0).boundingBox()).x<(await knob.nth(1).boundingBox()).x?0:1;
  const originalHandle=await knob.nth(left).elementHandle(),transform=await originalHandle.getAttribute('transform');
  await page.mouse.move(440,350);await page.mouse.wheel(0,-32);
  await page.waitForFunction(({node,old})=>node.isConnected&&node.getAttribute('transform')!==old,{node:originalHandle,old:transform});
  const grip=await knob.nth(left).boundingBox(),center={x:grip.x+grip.width/2,y:grip.y+grip.height/2};
  await chordedDrag(await page.context().newCDPSession(page),[center,{x:center.x+140,y:center.y}]);
  await waitHandles(2);
  const changed=await saved();const edit=changed.model.junctions.widths[0];assert.ok(edit.width>.50&&edit.width<.56);
  assert.deepEqual(changed.model.verts,source.model.verts);assert.equal(changed.model.blend,source.model.blend);
  const updatedGrid=grid(await file('#export-nrrd'));assert.deepEqual(updatedGrid.sizes,originalGrid.sizes);assert.equal(originalGrid.x0,updatedGrid.x0);
  let leftChange=0,rightChange=0;
  for(let i=0;i<originalGrid.bytes.length/4;i++){
    const x=originalGrid.x0+i%originalGrid.sizes[0]*originalGrid.step,delta=Math.abs(updatedGrid.bytes.readFloatLE(i*4)-originalGrid.bytes.readFloatLE(i*4));
    if(x<-.4)leftChange=Math.max(leftChange,delta);else if(x>.45)rightChange=Math.max(rightChange,delta);
  }
  assert.ok(leftChange>.025,'the edited fillet changed by '+leftChange);assert.equal(rightChange,0,'every voxel on the far side is unchanged');
  await page.click('#undo');await waitHandles(2);assert.deepEqual((await saved()).model,source.model,'one Undo should restore only this edit');
  await page.click('#redo');await waitHandles(2);assert.deepEqual((await saved()).model,changed.model);
  await drag(knob.nth(left),-70,true);await waitHandles(2);assert.deepEqual((await saved()).model,changed.model);
  await open(changed,'Saved width');await tool.click();await waitHandles(2);await knob.nth(left).click();await width.fill('.31');await width.press('Enter');
  await page.waitForFunction(()=>document.querySelector('#junction-reset').hidden===false);assert.equal((await saved()).model.junctions.widths[0].width,.31);
  await width.fill('9');await width.press('Enter');
  assert.equal(await width.inputValue(),'0.31');assert.match(await page.locator('#status').textContent(),/between 0 and 0.65/);
  await page.click('#junction-reset');await waitHandles(2);assert.equal((await saved()).model.junctions?.widths?.length??0,0);
  await page.selectOption('#symmetry-axis','0');await tool.click();await waitHandles(2);
  await drag(knob.nth(left),60);await waitHandles(2);
  const mirrored=await saved(),pairWidths=mirrored.model.junctions.widths;
  assert.equal(pairWidths.length,2);assert.equal(pairWidths[0].width,pairWidths[1].width);
  assert.deepEqual(pairWidths.map(r=>Math.max(...r.cells)).sort(),[1,2]);
  await page.click('#undo');await waitHandles(2);assert.equal((await saved()).model.junctions?.widths?.length??0,0);
  const centered=study(),cm=centered.model;cm.blend=0;cm.cells.pop();cm.verts.length=16;
  for(const vertex of cm.verts.slice(8))vertex[0]+=1.22;
  cm.creases=Object.fromEntries(Object.entries(cm.creases).filter(([key])=>+key.split('/')[1]<16));
  await open(centered,'Center seam');await page.selectOption('#symmetry-axis','0');await tool.click();await waitHandles(1);
  const hardGrid=grid(await file('#export-nrrd'));await drag(knob,100);await waitHandles(1);
  const centerEdit=await saved();assert.equal(centerEdit.model.junctions.widths.length,1);assert.equal(centerEdit.model.junctions.widths[0].width,.25);
  const roundedGrid=grid(await file('#export-nrrd'));assert.ok(!hardGrid.bytes.equals(roundedGrid.bytes));
  const unequal=study();unequal.model.creases=Object.fromEntries(Object.entries(unequal.model.creases).filter(([key])=>+key.split('/')[0]<16));
  await open(unequal,'Unequal contacts');await page.selectOption('#symmetry-axis','0');await tool.click();await waitHandles(2);
  await drag(knob.nth(left),60);
  assert.match(await page.locator('#status').textContent(),/matching junction across the symmetry plane/);
  assert.deepEqual((await saved()).model,unequal.model);
  const weld=weldStudy();await open(weld,'Weld');await page.click('#bridge');await page.click('#bridge-apply');
  const sewn=await saved();assert.equal(sewn.model.cells.length,2);assert.equal(sewn.model.junctions.welds.length,1);assert.equal(sewn.model.junctions.welds[0].length,4);
  const softGrid=grid(await file('#export-nrrd'));
  await tool.click();await waitHandles(1);await drag(knob,-120);await waitHandles(1);const sharp=await saved();
  for(const edge of sewn.model.junctions.welds[0])assert.ok(Math.abs(sharp.model.creases[edge.join('/')]-0.60)<.001);
  assert.deepEqual(sharp.model.cells,sewn.model.cells);const rimGrid=grid(await file('#export-nrrd'));
  assert.ok(!rimGrid.bytes.equals(softGrid.bytes),'changing weld softness must change the exported surface');
  await page.click('#undo');await waitHandles(1);assert.deepEqual((await saved()).model,sewn.model);
  const twins=pairedWelds(sewn);await open(twins,'Twin welds');await page.selectOption('#symmetry-axis','0');await tool.click();await waitHandles(2);
  await drag(knob.first(),-100);await waitHandles(2);const creased=await saved();
  for(const rim of twins.model.junctions.welds)for(const edge of rim)assert.ok(Math.abs(creased.model.creases[edge.join('/')]-0.5)<.001);
  await page.click('#undo');await waitHandles(2);assert.deepEqual((await saved()).model,twins.model);
  if(process.argv[3]){
    const illustrated=structuredClone(changed);illustrated.workspace.camera.span=4.9;
    await page.setViewportSize({width:1260,height:960});await open(illustrated,'Twin joins');await tool.click();await waitHandles(2);
    await knob.nth(left).click();await width.scrollIntoViewIfNeeded();await page.screenshot({path:process.argv[3]});
  }
  assert.deepEqual(errors,[]);console.log('Local and mirrored contact/weld handles, cancel, Undo/Redo, numeric validation and save/reopen passed. Exported SDF change at selected and remote joins:',leftChange,rightChange);
 }finally{await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
