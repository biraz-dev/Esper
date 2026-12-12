// Run against the built editor in Chrome. Optional arguments are index.html
// and an output pathname for the remote-cell witness with proportional heat.
const assert=require('node:assert/strict'),path=require('node:path');
const {pathToFileURL}=require('node:url'),{chromium}=require('playwright');
function block(model,origin,size){
  const cell=Array.from({length:8},(_,i)=>{
    model.verts.push(origin.map((v,k)=>v+size[k]*((i>>k)&1)));return model.verts.length-1;
  });
  model.cells.push(cell);return cell;
}
function scene(remote){
  const model={verts:[],cells:[],creases:{},blend:.12};
  const first=remote?block(model,[-2.05,-.9,-.38],[1.25,.7,.76]):block(model,[-.25,-.5,-.4],[.5,1,.8]);
  if(remote)block(model,[-.1,.22,-.38],[.39,.58,.76]);
  const face=[1,3,7,5].map(i=>first[i]);
  return {format:'esper.cage',version:1,model,mode:'face',active:0,selected:[face],
    workspace:{name:'Drag limit',preset:'box',show:true,onSurface:remote,material:0,grid:true,dragLimits:true,
      proportional:remote,falloffMode:'volume',falloffRadius:1.9,
      camera:{yaw:remote?.28:.22,pitch:remote?.19:0,span:remote?2.85:3.4,target:remote?[-.15,-.06,0]:[0,0,0]}}};
}
async function main(){
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox','--disable-gpu']});
  try{
    const page=await browser.newPage({viewport:{width:1220,height:810}}),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(pathToFileURL(process.argv[2]||path.join(__dirname,'index.html')).href);
    await page.waitForSelector('#element:not(:empty)');
    await page.evaluate(()=>{
      const original=Cage.pack;
      Cage.pack=(m,...args)=>{const p=original(m,...args);window.dragVerts=m.verts;return p;};
    });
    const canvas=page.locator('#drag-limit'),verts=()=>page.evaluate(()=>window.dragVerts);
    const view=await page.locator('#viewport').boundingBox();
    async function open(doc,name){
      await page.locator('#project-input').setInputFiles({name:name+'.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))});
      await page.waitForFunction(n=>document.querySelector('#status').textContent==='Opened '+n+'.esper.',name);
    }
    async function startAxis(){
      await page.click('[data-tool="g"]');
      const point=await page.locator('[data-gizmo-handle="X"] .gizmo-hit').evaluate(stem=>{
        const p=stem.getPointAtLength(stem.getTotalLength()*.73).matrixTransform(stem.getScreenCTM());
        return [p.x,p.y];
      });
      await page.mouse.move(...point);await page.mouse.down();return point;
    }
    const doc=scene(false),v=doc.model.verts,src=doc.selected[0][0],k=view.height/3.4;
    const x=view.x+view.width/2+.25*Math.cos(.22)*k,y=view.y+view.height/2;
    for(const steps of [1,12]){
      await open(doc,'Diagonal '+steps);await page.click('[data-tool="select"]');
      await page.mouse.move(x,y);await page.mouse.down();
      await page.mouse.move(x-1.12*k,y-.48*k,{steps});
      assert.equal(await canvas.getAttribute('data-cell'),'1');
      assert.equal(await canvas.getAttribute('data-face'),'1');
      assert.equal(await canvas.getAttribute('data-remote'),null);
      const p=(await verts())[src];
      assert.ok(p[1]-v[src][1]>.455,'the sideways component should survive a diagonal fold '+JSON.stringify(p));
      assert.ok(p[0]>-.25&&p[0]<-.215,'the inward component should stop at the thin cell');
      await page.mouse.move(x-1.12*k+4,y-.48*k);
      assert.ok((await verts())[src][0]>p[0]+.008,'one small reversal must immediately leave the stop');
      await page.mouse.up();await page.click('#undo');assert.deepEqual(await verts(),v);
    }
    await open(doc,'Constrained move');const axis=await startAxis();
    await page.mouse.move(axis[0]-1.15*k,axis[1]-.48*k,{steps:8});
    const constrained=(await verts())[src];
    assert.equal(constrained[1],v[src][1]);assert.equal(constrained[2],v[src][2]);
    assert.ok(constrained[0]>-.25&&constrained[0]<-.215);
    await page.keyboard.press('Escape');await page.mouse.up();assert.deepEqual(await verts(),v);
    assert.equal(await canvas.getAttribute('data-visible'),null);

    // A glancing pull on a skewed box meets two limits on the same corner.
    // One fast packet and a finely sampled stroke should reach the same bend.
    const skew=scene(false);
    skew.workspace.camera.yaw=0;skew.mode='vertex';skew.selected=[[7]];
    skew.model.verts=Array.from({length:8},(_,i)=>[
      (i&1)*.2-.1,((i>>1)&1)-.625+.25*(i&1),((i>>2)&1)-.5
    ]);
    const sx=view.x+view.width/2+.1*k,sy=view.y+view.height/2-.625*k;
    let fast;
    for(const steps of [1,60]){
      await open(skew,'Skew '+steps);await page.click('[data-tool="select"]');
      const previous=await page.getAttribute('#undo','title');
      await page.mouse.move(sx,sy);await page.mouse.down();
      await page.mouse.move(sx-74,sy+88,{steps});
      const hit=(await verts())[7];
      assert.ok((skew.model.verts[7][1]-hit[1])*k>72,'retain the legal slide past a second obstruction');
      if(fast)assert.ok(Math.hypot(...hit.map((v,i)=>v-fast[i]))*k<1,'fast and slow endpoints within one pixel');
      else fast=hit;
      await page.mouse.move(sx-69,sy+84);
      const back=(await verts())[7];
      assert.ok((back[0]-hit[0])*k>4.8&&(back[1]-hit[1])*k>3.8);
      assert.equal(await canvas.getAttribute('data-visible'),null,'pulling away clears the old limit');
      await page.mouse.move(sx,sy,{steps:8});await page.mouse.up();
      assert.deepEqual(await verts(),skew.model.verts,'returning to the grab point removes all rejected travel');
      assert.equal(await page.getAttribute('#undo','title'),previous,'a round trip does not create a move');
    }

    const distant=scene(true);await open(distant,'Distant proportional limit');const start=await startAxis();
    await page.mouse.move(start[0]+view.height*2.1/distant.workspace.camera.span,start[1],{steps:8});
    await page.waitForSelector('#drag-limit[data-visible][data-cell="2"][data-remote]',{timeout:3000});
    assert.equal(await page.locator('#transform-hud[data-remote-limit]').evaluate(el=>getComputedStyle(el,'::before').content),'none');
    // This is the projected folded cell at its current world position. The
    // selected lower cap and the remote, upper component occupy different rows.
    const bounds=await canvas.evaluate(c=>{
      const p=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
      let y0=c.height,y1=-1,count=0;
      for(let i=0;i<p.length;i+=4)if(p[i+3]&&p[i]>185&&p[i+1]>100&&p[i+2]<185){
        const y=Math.floor(i/4/c.width);y0=Math.min(y0,y);y1=Math.max(y1,y);count++;
      }
      return {count,y0,y1,h:c.height};
    });
    assert.ok(bounds.count>50&&bounds.y1<bounds.h*.53,'amber outline must sit on the distant, upper component '+JSON.stringify(bounds));
    if(process.argv[3])await page.screenshot({path:process.argv[3]});
    await page.mouse.up();await page.waitForFunction(()=>!document.querySelector('#drag-limit').hasAttribute('data-visible'));
    await page.click('#undo');assert.deepEqual(await verts(),distant.model.verts);
    assert.deepEqual(errors,[]);
    console.log('Direct glancing drags retained lateral motion at coarse and fine event rates, axis moves stayed constrained, and the remote cell was outlined with proportional heat active.');
  }finally{await browser.close();}
}
main().catch(err=>{console.error(err);process.exitCode=1;});
