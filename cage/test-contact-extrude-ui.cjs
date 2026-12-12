const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require('playwright');

async function main(){
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,
    headless:true,args:['--no-sandbox','--disable-gpu']});
  try{
    const page=await browser.newPage({viewport:{width:1100,height:780}});
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    await page.goto(pathToFileURL(process.argv[2]||path.join(__dirname,'index.html')).href);
    await page.waitForFunction(()=>document.body.dataset.mode==='face');
    const field=page.locator('#extrude-distance'),handle=page.locator('#extrude-handle');
    const status=()=>page.textContent('#status'),count=()=>page.textContent('#cells');
    async function open(name,gap,camera={yaw:0,pitch:0,span:6,target:[0,0,0]}){
      const data=await page.evaluate(({name,gap,camera})=>{
        const boxes=gap===null?[0]:[-(gap+1)/2,(gap+1)/2];
        const model={verts:[],cells:[],creases:{},blend:.18};
        for(const x of boxes){
          const start=model.verts.length;
          for(let i=0;i<8;i++)model.verts.push([x+(i&1)-.5,((i>>1)&1)-.5,((i>>2)&1)-.5]);
          model.cells.push(Array.from({length:8},(_,i)=>start+i));
        }
        const face=Cage.topology(model).surface.find(f=>f.ci===0&&f.fi===(gap===null?5:1));
        return {format:'esper.cage',version:1,mode:'face',selected:[face.ids],active:0,model,
          workspace:{name,preset:'box',show:true,onSurface:true,material:0,camera}};
      },{name,gap,camera});
      await page.locator('#project-input').setInputFiles({name:name+'.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
      await page.waitForFunction(name=>document.querySelector('#status').textContent==='Opened '+name+'.esper.',name);
      await page.locator('#viewport').focus();
    }
    async function numeric(d){
      await field.fill(String(d));await field.press('Enter');
      await page.locator('#viewport').focus();
    }
    async function saved(){
      await page.click('#file-menu summary');
      const result=page.waitForEvent('download');await page.click('#save-project');
      return JSON.parse(fs.readFileSync(await (await result).path(),'utf8'));
    }
    async function capture(name,held=false){
      if(!process.argv[3])return;
      if(!held)await page.mouse.move(5,5);
      await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
      await page.waitForFunction(()=>{
        const c=document.querySelector('#solid'),v=document.querySelector('#viewport');
        return c.width===v.clientWidth;
      });
      fs.mkdirSync(process.argv[3],{recursive:true});
      await page.screenshot({path:path.join(process.argv[3],name+'.png')});
    }
    async function moveHandle(){
      const g=await handle.evaluate(el=>{
        const r=el.getBoundingClientRect(),angle=parseFloat(el.style.getPropertyValue('--angle'));
        return {x:r.x+r.width/2,y:r.y+r.height/2,ax:Math.cos(angle),ay:Math.sin(angle),
          px:document.querySelector('#viewport').clientHeight/6};
      });
      await page.mouse.move(g.x,g.y);await page.mouse.down();
      return delta=>page.mouse.move(g.x+g.ax*delta*g.px,g.y+g.ay*delta*g.px,{steps:8});
    }
    const centerSolid=expected=>page.waitForFunction(solid=>{
      const c=document.querySelector('#solid');
      return (c.getContext('2d').getImageData(c.width>>1,c.height>>1,1,1).data[3]>128)===solid;
    },expected);
    // Hold immediately before actual contact. Reversing a few hundredths
    // stays inside the approach band but must remove the cue immediately.
    const preview=page.locator('#extrusion-contact');
    for(const cut of [false,true]){
      const kind=cut?'Cut through':'Weld',contact=cut?-1:1.6,direction=cut?-1:1;
      await open(kind+' prediction',cut?null:1.6,
        {yaw:cut?.72:-.3,pitch:.22,span:cut?2.35:3.6,target:[0,0,0]});
      await page.click('#extrude');
      const start=cut?-.48:.95;
      await numeric(start);assert.equal(await preview.isVisible(),false);
      const handleMove=await moveHandle();
      await handleMove(direction*.08);
      const gain=(Number(await field.inputValue())-start)/(direction*.08);
      assert.ok(gain>0);
      const to=d=>handleMove((d-start)/gain);
      await to(contact-direction*.085);
      await preview.waitFor({state:'visible'});assert.equal(await preview.textContent(),kind);
      assert.doesNotMatch(await status(),/welded at contact|through-cut/i);
      await capture(cut?'cut-contact-preview':'weld-contact-preview',true);
      await to(contact-direction*.105);assert.equal(await preview.isVisible(),false);
      await capture(cut?'cut-contact-retreat':'weld-contact-retreat',true);
      await to(contact-direction*.07);await preview.waitFor({state:'visible'});
      await page.mouse.up();assert.equal(await preview.isVisible(),false);
      const ordinary=await saved();
      if(cut)assert.equal(ordinary.selected.length,1,'the blind pocket still has a floor');
      else assert.equal(ordinary.model.verts.length,20,'the moving and receiving controls are still separate');
      await numeric(contact+direction*.2);
      assert.match(await status(),cut?/through-cut/i:/welded at contact/i);
      assert.equal(await preview.isVisible(),false);
      const applied=await saved();
      if(cut)assert.equal(applied.selected.length,4);
      else assert.equal(applied.model.verts.length,16);
    }
    await open('Slider contact',1.6);await page.click('#extrude');await numeric(.95);
    for(const cageVisible of [true,false]){
      if(!cageVisible)await page.click('#cage');
      const track=await page.locator('#extrude-range').evaluate(el=>{
        const r=el.getBoundingClientRect();
        return {x:r.left+8,y:r.top+r.height/2,width:r.width-16,min:Number(el.min),max:Number(el.max)};
      });
      const at=v=>[track.x+(v-track.min)/(track.max-track.min)*track.width,track.y];
      await page.mouse.move(...at(.95));await page.mouse.down();await page.mouse.move(...at(1.51),{steps:6});
      await page.waitForFunction(()=>{const d=document.querySelector('#extrude-distance').valueAsNumber;return d>1.46&&d<1.56;});
      await preview.waitFor({state:'visible'});assert.equal(await preview.textContent(),'Weld');
      if(!cageVisible){
        await capture('weld-contact-cage-hidden',true);
        await page.mouse.move(...at(1.48),{steps:2});assert.equal(await preview.isVisible(),false);
        await page.mouse.move(...at(1.52),{steps:2});await preview.waitFor({state:'visible'});
      }
      await page.keyboard.press('Escape');await page.mouse.up();
      assert.equal(await preview.isVisible(),false);assert.equal(Number(await field.inputValue()),.95);
      assert.equal((await saved()).model.verts.length,20);
      if(!cageVisible){
        await page.mouse.move(...at(.95));await page.mouse.down();await page.mouse.move(...at(1.51),{steps:6});
        await preview.waitFor({state:'visible'});await open('Replace pending contact',null);await page.mouse.up();
        assert.equal(await preview.isVisible(),false);assert.equal(await count(),'1 cell');
      }
    }
    await open('Weld across gap',1.6);
    await page.keyboard.press('Shift+e');assert.equal(await count(),'3 cells');
    assert.equal((await saved()).model.verts.length,20);
    const move=await moveHandle();await move(1);
    assert.match(await status(),/weld/i);assert.equal(await handle.isVisible(),true);
    await move(.95);
    assert.ok(Number(await field.inputValue())<1.59,'reverse motion immediately releases a weld after overshoot');
    await page.keyboard.down('Shift');const coarse=Number(await field.inputValue());
    await move(.75);await page.keyboard.up('Shift');
    const fine=Number(await field.inputValue());
    assert.ok(coarse-fine>.01&&coarse-fine<.04,'Shift refines travel from the current pointer position');
    await move(.1);await page.mouse.up();assert.equal((await saved()).model.verts.length,20);
    await numeric(2.3);assert.match(await status(),/weld/i);
    assert.equal((await saved()).model.verts.length,16);
    await page.click('#undo');assert.equal((await saved()).model.verts.length,20);
    await page.click('#redo');assert.equal((await saved()).model.verts.length,16);
    await numeric(0);assert.equal(await count(),'2 cells');assert.equal(Number(await field.inputValue()),0);
    await numeric(.3);assert.equal((await saved()).model.verts.length,20);
    await open('Weld on shortcut',.55);await page.keyboard.press('Shift+e');
    assert.match(await status(),/weld/i);assert.equal((await saved()).model.verts.length,16);
    await page.click('#undo');assert.equal(await count(),'2 cells');
    // Both arms move into the same gap. At half a cell of travel they should
    // become one connected cell sharing a third side with the existing floor.
    const fork=await page.evaluate(()=>{
      const model={verts:[],cells:[],creases:{},blend:.18},ids=new Map();
      for(const [x,y] of [[0,0],[1,0],[2,0],[0,1],[2,1]]){
        model.cells.push(Array.from({length:8},(_,i)=>{
          const p=[x+(i&1),y+((i>>1)&1),(i>>2)&1],k=p.join('/');
          if(!ids.has(k)){ids.set(k,model.verts.length);model.verts.push(p);}
          return ids.get(k);
        }));
      }
      const faces=Cage.topology(model).surface;
      return {format:'esper.cage',version:1,mode:'face',model,active:1,
        selected:[faces.find(f=>f.ci===3&&f.fi===1).ids,faces.find(f=>f.ci===4&&f.fi===0).ids],
        workspace:{name:'Closing fork',preset:'box',show:true,onSurface:true,material:0,
          camera:{yaw:.32,pitch:.26,span:5,target:[1.5,1,.5]}}};
    });
    await page.locator('#project-input').setInputFiles({name:'fork.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(fork))});
    await page.waitForFunction(()=>document.querySelector('#status').textContent==='Opened fork.esper.');
    await page.click('#extrude');assert.match(await status(),/weld/i);
    assert.equal(Number(await field.inputValue()),.5);
    const closed=await saved();assert.equal(closed.model.cells.length,6);
    assert.equal(closed.model.verts.length,fork.model.verts.length);
    await numeric(.2);assert.equal(await count(),'7 cells');
    await numeric(.6);assert.equal(await count(),'6 cells');
    const junction=await page.evaluate(workspace=>{
      const model={verts:[],cells:[],creases:{},blend:.12};
      for(const [x,y] of [[-1,0],[1,0],[0,1]]){
        const start=model.verts.length;
        model.cells.push(Array.from({length:8},(_,i)=>{
          model.verts.push([x+(i&1),y+((i>>1)&1),(i>>2)-.5]);return start+i;
        }));
      }
      const selected=Cage.topology(model).surface.filter(f=>(f.ci===0&&f.fi===1)||(f.ci===1&&f.fi===0));
      return {format:'esper.cage',version:1,model,mode:'face',active:1,selected:selected.map(f=>f.ids),
        workspace:{...workspace,camera:{yaw:.38,pitch:.28,span:3.7,target:[.5,1,0]}}};
    },fork.workspace);
    await page.locator('#project-input').setInputFiles({name:'Junction.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(junction))});
    await page.waitForFunction(()=>document.querySelector('#status').textContent==='Opened Junction.esper.');
    await page.click('#extrude');assert.match(await status(),/weld/i);
    const unified=await saved();assert.equal(unified.model.verts.length,20);
    await page.click('#bridge');assert.match(await page.textContent('#bridge-prompt'),/pick two exterior faces/i);
    for(const side of ['Top','Bottom']){
      await page.click('#view-menu summary');await page.getByRole('button',{name:side,exact:true}).click();
      await page.waitForFunction(side=>document.querySelector('#view-name').textContent.includes(side),side);
      const bounds=await page.locator('#viewport').boundingBox();
      await page.mouse.click(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
    }
    assert.match(await page.textContent('#bridge-prompt'),/2 cells deep/);
    await page.click('#bridge-apply');await centerSolid(false);
    assert.equal(await count(),'10 cells');const opened=await saved();assert.equal(opened.selected.length,8);
    await page.click('#undo');assert.equal(await count(),'4 cells');await centerSolid(true);
    await page.click('#redo');assert.equal(await count(),'10 cells');await centerSolid(false);
    const cavity=await page.evaluate(workspace=>{
      const model={verts:[],cells:[],creases:{},blend:.18};
      for(let z=0;z<=3;z++)for(let y=0;y<=3;y++)for(let x=0;x<=3;x++)model.verts.push([x,y,z]);
      const roots=[];
      for(let z=0;z<3;z++)for(let y=0;y<3;y++)for(let x=0;x<3;x++){
        if(x===1&&y===1&&z===1)continue;
        if(y===1&&z===1)roots.push([model.cells.length,x===0?1:0]);
        model.cells.push(Array.from({length:8},(_,i)=>x+(i&1)+4*(y+((i>>1)&1))+16*(z+(i>>2))));
      }
      const faces=Cage.topology(model).surface;
      return {format:'esper.cage',version:1,mode:'face',model,active:0,workspace,
        selected:roots.map(([ci,fi])=>faces.find(f=>f.ci===ci&&f.fi===fi).ids)};
    },fork.workspace);
    await page.locator('#project-input').setInputFiles({name:'cavity.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(cavity))});
    await page.waitForFunction(()=>document.querySelector('#status').textContent==='Opened cavity.esper.');
    await page.click('#extrude');assert.match(await status(),/weld/i);
    assert.equal(await count(),'27 cells');assert.equal((await saved()).selected.length,0);
    assert.equal(await handle.isVisible(),true);await numeric(.18);assert.equal(await count(),'28 cells');
    await page.click('#undo');assert.equal(await count(),'27 cells');assert.equal(await field.isVisible(),true);
    await page.click('#undo');assert.equal(await count(),'26 cells');assert.equal(await field.isVisible(),false);
    await open('Inward extrusion',null);await page.keyboard.press('Shift+e');
    await numeric(-.32);assert.match(await status(),/pocket|recess/i);
    await page.locator('#extrude-range').fill('-0.44');assert.equal(Number(await field.inputValue()),-.44);
    await page.click('#undo');assert.equal(Number(await field.inputValue()),-.32);
    await centerSolid(true);
    const pocket=await saved();
    assert.equal(pocket.selected.length,1);assert.ok(pocket.model.cells.length>1);
    const inward=await moveHandle();await inward(-1.1);
    assert.match(await status(),/through/i);await centerSolid(false);
    await inward(-1.00);
    assert.match(await status(),/pocket|recess/i,'small reverse steps restore the floor after passing the exit');
    await centerSolid(true);await inward(-1.16);await centerSolid(false);
    await page.keyboard.press('Escape');await page.mouse.up();
    assert.equal(Number(await field.inputValue()),-.32);await centerSolid(true);
    await numeric(-1.5);assert.match(await status(),/through/i);
    await centerSolid(false);
    const bore=await saved();assert.equal(bore.selected.length,4);
    await page.click('#undo');assert.equal(Number(await field.inputValue()),-.32);await centerSolid(true);
    await page.click('#redo');await centerSolid(false);
    await numeric(.4);await centerSolid(true);assert.equal(await count(),'2 cells');
    const insetDoc=await page.evaluate(()=>{
      const model=Cage.box(),front=Cage.topology(model).surface.find(f=>f.fi===5);
      const cap=Cage.inset(model,front,.26);
      return CageProject.write(model,{name:'Inset study',preset:'box',show:true,onSurface:true,material:0,
        camera:{yaw:.16,pitch:.12,span:2.6,target:[0,0,0]}},'face',[cap],cap);
    });
    await page.locator('#project-input').setInputFiles({name:'Inset study.esper',mimeType:'application/json',buffer:Buffer.from(insetDoc)});
    await page.waitForFunction(()=>document.querySelector('#status').textContent==='Opened Inset study.esper.');
    await page.click('#extrude');await numeric(-.36);
    assert.match(await status(),/pocket|recess/i);
    await capture('inset-pocket');
    await numeric(-2);assert.match(await status(),/through/i);
    await capture('inset-through');
    await open('Decimal contact',0.1);
    const translated=await saved();
    const origin=65536.55;
    translated.model.verts=translated.model.verts.map(([x,y,z])=>[x+origin,y,z]);
    translated.workspace.camera.target=[origin,0,0];
    await page.locator('#project-input').setInputFiles({name:'Translated.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(translated))});
    await page.waitForFunction(()=>document.querySelector('#status').textContent==='Opened Translated.esper.');
    await page.click('#extrude');await numeric(.09999999);
    assert.equal((await saved()).model.verts.length,20);
    await numeric(.1);assert.match(await status(),/weld/i);assert.equal((await saved()).model.verts.length,16);
    await numeric(.09999999);assert.equal((await saved()).model.verts.length,20);
    assert.deepEqual(errors,[]);
    console.log('Signed extrusion passed free and welded drag, automatic and typed weld, zero, pocket, through-cut, cancel and undo/redo in Chrome.');
  }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
