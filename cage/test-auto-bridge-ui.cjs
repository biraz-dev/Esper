// Run the built editor in Chrome. Optional arguments: index.html and a screenshot directory.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path');
const {pathToFileURL}=require('node:url'),{chromium}=require('playwright');

const sides=[[0,4,6,2],[1,3,7,5],[0,1,5,4],[2,6,7,3],[0,2,3,1],[4,5,7,6]];
const key=ids=>ids.slice().sort((a,b)=>a-b).join('/');
const near=(a,b,tol=1e-8)=>assert.ok(Math.abs(a-b)<tol,a+' differs from '+b);
function blocks(rows=1){
  const model={verts:[],cells:[],creases:{},blend:.18},selected=[];
  const gap=.8;
  for(const start of [-1-gap/2,gap/2]){
    const base=model.verts.length,id=(x,y,z)=>base+x+2*y+2*(rows+1)*z;
    for(let z=0;z<2;z++)for(let y=0;y<=rows;y++)for(let x=0;x<2;x++)
      model.verts.push([start+x,y-rows/2,z-.5]);
    for(let row=0;row<rows;row++)model.cells.push(Array.from({length:8},(_,i)=>id(i&1,row+(i>>1&1),i>>2)));
  }
  for(let row=0;row<rows;row++)for(let block=0;block<2;block++)
    selected.push(sides[block===0?1:0].map(i=>model.cells[block*rows+row][i]));
  return {format:'esper.cage',version:1,mode:'face',active:0,selected,model,
    workspace:{name:'Bridge gesture',preset:'box',show:true,onSurface:false,material:1,grid:false,
      camera:{target:[0,0,0],span:4,yaw:.13,pitch:0}}};
}
// Audit the exported cell incidence and the orientation of every boundary edge.
function checkJoined(doc,before,added){
  assert.equal(doc.model.cells.length,before.model.cells.length+added);
  const owners=new Map(),adjacent=doc.model.cells.map(()=>[]);
  doc.model.cells.forEach((cell,ci)=>{
    assert.equal(new Set(cell).size,8);
    sides.forEach(face=>{
      const ids=face.map(i=>cell[i]),k=key(ids);
      if(!owners.has(k))owners.set(k,{ids,owners:[]});
      owners.get(k).owners.push(ci);
    });
  });
  const boundary=new Map();
  for(const f of owners.values()){
    assert.ok(f.owners.length<=2,'a face has more than two owners');
    if(f.owners.length===2){
      const [a,b]=f.owners;adjacent[a].push(b);adjacent[b].push(a);
    }else f.ids.forEach((a,i)=>{
      const b=f.ids[(i+1)%4],k=key([a,b]);
      if(!boundary.has(k))boundary.set(k,[]);
      boundary.get(k).push(a<b?1:-1);
    });
  }
  for(const d of boundary.values())assert.ok(d.length===2&&d[0]===-d[1],'broken boundary edge');
  const seen=new Set([0]);for(const ci of seen)for(const next of adjacent[ci])seen.add(next);
  assert.equal(seen.size,doc.model.cells.length,'the two blocks should share cell faces');
  if(added)for(const end of before.selected)assert.equal(owners.get(key(end))?.owners.length,2,'endpoint must be internal');
  assert.ok(doc.selected.length>0);
  for(const face of doc.selected)assert.equal(owners.get(key(face))?.owners.length,1,'bridge selected an internal seam');
}

async function main(){
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox','--disable-gpu']});
  try{
    const page=await browser.newPage({viewport:{width:1100,height:780}}),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(pathToFileURL(process.argv[2]||path.join(__dirname,'index.html')).href);
    await page.waitForSelector('#element:not(:empty)');
    const toggle=page.locator('#auto-bridge'),view=page.locator('#viewport'),field=page.locator('#transform-amount');
    const hud=page.locator('#transform-hud'),cells=()=>page.textContent('#cells'),status=()=>page.textContent('#status');
    const ready=/\b(bridge|weld)\b.*\b(release|enter|confirm|apply|click|ready|join)\b|\b(release|enter|confirm|apply|click|ready|join)\b.*\b(bridge|weld)\b/i;
    async function open(doc,name){
      await page.locator('#project-input').setInputFiles({name:name+'.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))});
      await page.waitForFunction(name=>document.querySelector('#status').textContent==='Opened '+name+'.esper.',name);
      await view.focus();
    }
    async function saved(){
      await page.click('#file-menu summary');
      const [file]=await Promise.all([page.waitForEvent('download'),page.click('#save-project')]);
      return JSON.parse(await fs.readFile(await file.path(),'utf8'));
    }
    async function capture(name){
      if(!process.argv[3])return;
      await fs.mkdir(process.argv[3],{recursive:true});
      await page.screenshot({path:path.join(process.argv[3],name+'.png')});
    }
    async function beginMove(amount){
      await view.focus();await page.keyboard.press('g');await page.keyboard.press('x');
      assert.ok(await hud.isVisible(),await status());await field.fill(String(amount));
    }
    function checkRestored(doc,original){
      assert.deepEqual(doc.model.cells,original.model.cells);
      assert.deepEqual(doc.model.verts,original.model.verts);
      assert.deepEqual(doc.selected,original.selected);
      assert.equal(doc.active,original.active);
    }
    function checkTranslation(doc,original,ids,amount,tolerance=1e-8){
      const moving=new Set(ids);
      for(let i=0;i<doc.model.verts.length;i++){
        const base=original.model.verts[i],v=doc.model.verts[i];
        near(v[0],base[0]+(moving.has(i)?amount:0),tolerance);
        near(v[1],base[1],tolerance);near(v[2],base[2],tolerance);
      }
    }
    assert.equal(await toggle.isChecked(),false,'auto bridge should start off');
    const single=blocks(),amount=.67,[left,right]=single.selected;
    await open(single,'Ordinary group');await beginMove(amount);await page.keyboard.press('Enter');
    let next=await saved();assert.equal(next.model.cells.length,2);
    checkTranslation(next,single,[...left,...right],amount);
    await page.click('#undo');checkRestored(await saved(),single);
    await toggle.check();await beginMove(amount);assert.match(await status(),ready);
    assert.equal(await cells(),'2 cells','hovering a proposal must not enter it in the cage');
    await capture('01-ready');await page.keyboard.press('Enter');next=await saved();
    checkJoined(next,single,1);checkTranslation(next,single,left,amount);
    assert.equal(next.workspace.autoBridge,true);assert.equal(next.workspace.material,1);assert.equal(next.workspace.grid,false);
    await page.click('#undo');checkRestored(await saved(),single);assert.ok(await toggle.isChecked());
    await page.click('#redo');assert.deepEqual((await saved()).model.cells,next.model.cells);
    await open(next,'Saved bridge');assert.ok(await toggle.isChecked());checkJoined(await saved(),single,1);

    // Start the manual picker with one face, then switch tools in the
    // inspector. Release the left mouse over the visible, unselected end.
    const drop=blocks(),ends=drop.selected;
    drop.selected=[ends[0]];drop.workspace.camera.yaw=0;drop.workspace.camera.span=3;
    drop.model.verts.forEach((p,i)=>{p[0]+=(i<8?-.012:.012)*p[2];});
    await open(drop,'Leave manual Bridge');await page.click('#bridge');
    assert.ok(await page.isVisible('#bridge-options'));assert.ok(await page.isDisabled('#bridge-apply'));
    await toggle.check();assert.equal(await page.isVisible('#bridge-options'),false);
    assert.equal(await page.getAttribute('#bridge','aria-pressed'),'false');assert.ok(await toggle.isChecked());
    const rect=await view.boundingBox(),centerX=rect.x+rect.width/2,centerY=rect.y+rect.height/2,halfGap=.4*rect.height/3;
    await page.mouse.move(centerX-halfGap,centerY);await page.mouse.down();
    await page.mouse.move(centerX+halfGap,centerY,{steps:6});assert.match(await status(),ready);
    await page.mouse.up();next=await saved();checkJoined(next,{...drop,selected:ends},0);
    assert.equal(next.model.verts.length,12);assert.equal(next.workspace.autoBridge,true);
    await page.click('#undo');checkRestored(await saved(),drop);

    await open(single,'Retreat and cancel');await toggle.check();await beginMove(amount);
    await field.fill('.43');assert.match(await status(),ready,'small retreat should keep the join stable inside the release band');
    await field.fill('.1');assert.doesNotMatch(await status(),ready);
    await page.keyboard.press('Enter');next=await saved();
    assert.equal(next.model.cells.length,2);checkTranslation(next,single,left,.1);
    await page.click('#undo');await beginMove(amount);assert.match(await status(),ready);
    await field.fill('1..3');assert.ok(await page.isDisabled('#transform-apply'));
    assert.doesNotMatch(await status(),ready);
    await page.keyboard.press('Enter');assert.ok(await hud.isVisible());assert.equal(await cells(),'2 cells');
    await page.keyboard.press('Escape');checkRestored(await saved(),single);
    assert.ok(await page.isEnabled('#redo'),'canceling the preview discarded redo');
    await beginMove(.8);assert.match(await status(),/weld/i);await page.keyboard.press('Enter');
    next=await saved();checkJoined(next,single,0);assert.equal(next.model.verts.length,12);
    await page.click('#undo');checkRestored(await saved(),single);
    // A gap narrower than a valid connector cell seats the source on the
    // destination. Test each active side so ID order cannot decide where a
    // seam lands. The stationary corner coordinates must survive exactly.
    for(const [gap,active] of [[.013,0],[.005,1]]){
      const close={...single,active},target=close.selected[1-active];
      await open(close,'Narrow gap '+gap);await toggle.check();
      await beginMove((.8-gap)*(active?-1:1));assert.match(await status(),/weld/i);
      await page.keyboard.press('Enter');next=await saved();
      checkJoined(next,close,0);assert.equal(next.model.verts.length,12);
      const [a,b]=next.model.cells,shared=a.filter(id=>b.includes(id));
      assert.equal(shared.length,4);
      const coordinates=points=>points.sort((u,v)=>u[1]-v[1]||u[2]-v[2]);
      assert.deepEqual(coordinates(shared.map(id=>next.model.verts[id])),coordinates(target.map(id=>close.model.verts[id])));
      await page.click('#undo');checkRestored(await saved(),close);
      await page.click('#redo');assert.deepEqual((await saved()).model,next.model);
    }

    const patches=blocks(2);patches.active=3;patches.workspace.onSurface=true;
    patches.workspace.camera={target:[0,0,0],span:4.4,yaw:-.47,pitch:.23};
    await open(patches,'Two quad patches');await toggle.check();await beginMove(-amount);
    assert.match(await status(),ready);await capture('02-region-ready');
    await page.keyboard.press('Enter');next=await saved();
    checkJoined(next,patches,2);checkTranslation(next,patches,[...patches.selected[1],...patches.selected[3]],-amount);
    await page.click('#undo');checkRestored(await saved(),patches);

    const direct=blocks();direct.active=1;
    await open(direct,'Grab a different island');await toggle.check();
    const bounds=await view.boundingBox(),px=bounds.height/direct.workspace.camera.span,{yaw}=direct.workspace.camera;
    const sx=bounds.x+bounds.width/2-.4*px*Math.cos(yaw),sy=bounds.y+bounds.height/2;
    async function dragSource(){
      await page.mouse.move(sx,sy);await page.mouse.down();
      await page.mouse.move(sx+amount*px/Math.cos(yaw),sy,{steps:5});
      assert.match(await status(),ready);
    }
    await dragSource();await view.dispatchEvent('pointercancel',{pointerId:1});await page.mouse.up();
    checkRestored(await saved(),direct);
    await dragSource();await page.mouse.up();next=await saved();checkJoined(next,direct,1);
    for(const i of left)near(next.model.verts[i][0],direct.model.verts[i][0]+amount,.006);
    for(const i of right)assert.deepEqual(next.model.verts[i],direct.model.verts[i],'the ungrabbed patch moved');
    await page.click('#undo');checkRestored(await saved(),direct);

    // Clicking a visible face adds it as the second, active endpoint. The move
    // handle should then move that face, with release committing the preview.
    const targetOnly={...single,selected:[right]};
    await open(targetOnly,'Select second endpoint');await toggle.check();await view.focus();
    await page.keyboard.down('Shift');await page.mouse.click(sx,sy);await page.keyboard.up('Shift');
    const picked=await saved();assert.deepEqual(picked.selected,[right,left]);assert.equal(picked.active,1);
    await page.click('[data-tool="g"]');
    const tip=await page.locator('[data-gizmo-handle="X"] .gizmo-letter circle').last().boundingBox();
    const gx=tip.x+tip.width/2,gy=tip.y+tip.height/2;
    const endX=gx+amount*px*Math.cos(yaw);
    const rightmostTarget=Math.max(...right.map(id=>{
      const [x,,z]=picked.model.verts[id];
      return bounds.x+bounds.width/2+px*(x*Math.cos(yaw)-z*Math.sin(yaw));
    }));
    assert.ok(endX>rightmostTarget+16,'the preselected receiver must bridge even when the moving grip ends well clear of its face');
    await page.mouse.move(gx,gy);await page.mouse.down();
    await page.mouse.move(endX,gy,{steps:4});assert.match(await status(),ready);
    await page.mouse.move(gx+.08*px*Math.cos(yaw),gy,{steps:3});assert.doesNotMatch(await status(),ready);
    await page.mouse.move(endX,gy);assert.match(await status(),ready);await page.mouse.up();
    next=await saved();checkJoined(next,picked,1);checkTranslation(next,picked,left,amount,.006);
    await page.click('#undo');checkRestored(await saved(),picked);
    // Pull away through the source cell instead. The usual cage-limit
    // feedback and one-step undo still apply with a potential target selected.
    await page.check('#drag-limits');
    await page.mouse.move(gx,gy);await page.mouse.down();
    await page.mouse.move(gx-1.4*px*Math.cos(yaw),gy);assert.match(await status(),/limit/i);
    await page.mouse.up();next=await saved();assert.equal(next.model.cells.length,2);
    assert.ok(next.model.verts[left[0]][0]<-1.35&&next.model.verts[left[0]][0]>-1.4);
    for(const i of right)assert.deepEqual(next.model.verts[i],picked.model.verts[i]);
    await page.click('#undo');checkRestored(await saved(),picked);await page.click('[data-tool="select"]');

    const proportional=blocks();proportional.workspace.proportional=true;proportional.workspace.falloffMode='volume';
    proportional.workspace.falloffRadius=2;
    await open(proportional,'Proportional approach');await toggle.check();await beginMove(amount);
    assert.match(await status(),ready);await page.keyboard.press('Enter');next=await saved();checkJoined(next,proportional,1);
    for(const id of right)assert.deepEqual(next.model.verts[id],proportional.model.verts[id],'Volume falloff moved a target control');
    assert.ok(next.model.verts[0][0]>proportional.model.verts[0][0],'Volume falloff no longer reaches the source block');
    await page.click('#undo');checkRestored(await saved(),proportional);

    for(const [name,ends,reason] of [
      ['Unequal patches',patches.selected.slice(0,3),/equal|same number|same size|match.*count/i],
      ['Three islands',[...patches.selected,sides[0].map(i=>patches.model.cells[0][i])],/two.*(island|patch)|three|3.*(island|patch)/i],
    ]){
      const invalid={...patches,selected:ends,active:0};
      await open(invalid,name);await toggle.check();await view.focus();await page.keyboard.press('g');
      assert.equal(await hud.isVisible(),false);assert.match(await status(),reason);
      checkRestored(await saved(),invalid);
    }
    const singlePatch={...single,selected:[left]};
    await open(singlePatch,'Ordinary single patch');await toggle.check();await beginMove(.67);await page.keyboard.press('Enter');
    next=await saved();assert.equal(next.model.cells.length,2,'an unselected nearby target must not bridge');
    checkTranslation(next,singlePatch,left,.67);
    // A third, unselected cell occupies the last part of this gap. Both
    // selected ends are aligned, and a distance-only bridge would overlap it.
    const obstructed=blocks(),first=obstructed.model.verts.length;
    obstructed.model.cells.push(Array.from({length:8},(_,i)=>{
      obstructed.model.verts.push([.3+.04*(i&1),(i>>1&1)-.5,(i>>2)-.5]);return first+i;
    }));
    await open(obstructed,'Blocked span');await toggle.check();await beginMove(amount);
    await page.keyboard.press('Enter');next=await saved();assert.equal(next.model.cells.length,3,'bridge crossed an occupied gap');
    checkTranslation(next,obstructed,left,amount);
    // The small cell fits wholly in the travel used to seat a nearly flush
    // weld. A weld keeps the same cell count, so check its controls as well.
    const thinGap=blocks(),start=thinGap.model.verts.length;
    thinGap.model.cells.push(Array.from({length:8},(_,i)=>{
      thinGap.model.verts.push([.390+.006*(i&1),.006*((i>>1&1)-.5),.006*((i>>2)-.5)]);return start+i;
    }));
    await open(thinGap,'Obstruction inside snap distance');await toggle.check();await beginMove(.787);
    assert.match(await status(),/occupies|occupied|obstruct/i);
    await page.keyboard.press('Enter');next=await saved();
    assert.deepEqual(next.model.cells,thinGap.model.cells);
    assert.equal(next.model.verts.length,thinGap.model.verts.length,'weld swallowed an unselected cell');
    checkTranslation(next,thinGap,left,.787);
    // If a document opens with two ends already inside the capture radius,
    // a move that increases their separation must leave the join unarmed.
    const alreadyClose=blocks();
    for(let i=8;i<alreadyClose.model.verts.length;i++)alreadyClose.model.verts[i][0]-=.68;
    await open(alreadyClose,'Move away');await toggle.check();await beginMove(-.015);
    assert.doesNotMatch(await status(),ready);await page.keyboard.press('Enter');
    next=await saved();assert.equal(next.model.cells.length,2);checkTranslation(next,alreadyClose,left,-.015);
    const inset=blocks();inset.workspace.onSurface=true;
    for(let i=8;i<inset.model.verts.length;i++)inset.model.verts[i][0]-=.48;
    await open(inset,'Both inset mouths');await page.click('#inset');
    const caps=await saved();assert.equal(caps.selected.length,2);assert.equal(caps.model.cells.length,12);
    await toggle.check();await beginMove(.16);assert.match(await status(),ready);
    await page.keyboard.press('Enter');const fitted=await saved();checkJoined(fitted,caps,1);
    for(const wall of fitted.selected)assert.ok(fitted.model.detail[key(wall)],'new wall lost its fitted chart');
    assert.equal(fitted.model.frozen,undefined);await open(fitted,'Reopened inset bridge');
    const reopened=await saved();checkJoined(reopened,caps,1);assert.deepEqual(reopened.model.detail,fitted.model.detail);
    assert.deepEqual(errors,[]);
    console.log('Auto Bridge passed selected-patch approach, direct grab, gizmo, exact move, retreat, weld, two-quad span, pinned falloff, misuse, undo/redo and save/reopen.');
  }finally{await browser.close();}
}
module.exports={blocks,checkJoined,key};
if(require.main===module)main().catch(error=>{console.error(error);process.exitCode=1;});
