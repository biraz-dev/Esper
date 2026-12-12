const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs/promises');
const {pathToFileURL}=require('node:url');
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
  try{
    const page=await browser.newPage({viewport:{width:1180,height:850}}),errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    await page.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
    await page.waitForFunction(()=>document.querySelector('#cells').textContent==='9 cells');
    const doc=await page.evaluate(()=>{
      const m=Cage.box(),other=Cage.box();
      m.verts.push(...other.verts.map(p=>[p[0]+.42,p[1]+.21,p[2]]));m.cells.push(other.cells[0].map(i=>i+8));
      const w={preset:'box',name:'Falloff',onSurface:false,show:true,grid:false,material:1,camera:{target:[0,0,0],span:3.9,pitch:.22,yaw:.54}};
      return JSON.parse(CageProject.write(m,w,'vertex',[{ids:[0]}],{ids:[0]}));
    });
    async function load(scene){
      await page.locator('#project-input').setInputFiles({name:'Falloff.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(scene))});
      await page.waitForFunction(()=>document.querySelector('#status').textContent==='Opened Falloff.esper.');
      await page.locator('#viewport').focus();
    }
    async function saved(){
      await page.click('#file-menu summary');
      const [file]=await Promise.all([page.waitForEvent('download'),page.click('#save-project')]);
      return JSON.parse(await fs.readFile(await file.path(),'utf8'));
    }
    const op=async(k,axis,value)=>{
      await page.locator('#viewport').focus();await page.keyboard.press(k);await page.keyboard.press(axis);
      await page.locator('#transform-amount').fill(value.toString());await page.keyboard.press('Enter');
    };
    const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-10,a+' vs '+b);
    const base=doc.model.verts;
    const surfaceWeight=(i,seed)=>{
      const bits=(i^seed),steps=(bits&1)+(bits>>1&1)+(bits>>2&1);
      return smooth([0,1,Math.SQRT2,1+Math.SQRT2][steps]/2);
    };
    function smooth(relative){const t=Math.max(0,1-relative);return t*t*(3-2*t);}
    const surface=page.getByRole('radio',{name:'Surface',exact:true});
    const volume=page.getByRole('radio',{name:'Volume',exact:true});
    await load(doc);await page.keyboard.press('o');assert.ok(await page.isChecked('#proportional'));
    assert.ok(await page.isVisible('#falloff-line'));assert.match(await page.getAttribute('#falloff-radius','placeholder'),/2.88/);
    await page.locator('#falloff-radius').fill('2.88');await page.keyboard.press('Enter');
    await op('g','x',.16);
    let next=await saved();
    for(let i=0;i<16;i++){
      const gain=i<8?surfaceWeight(i,0):0;
      near(next.model.verts[i][0],base[i][0]+gain*.16);assert.deepEqual(next.model.verts[i].slice(1),base[i].slice(1));
    }
    assert.equal(next.workspace.proportional,true);assert.equal(next.workspace.falloffRadius,2.88);
    await page.click('#undo');assert.deepEqual((await saved()).model.verts,base);
    assert.ok(await surface.isChecked());
    await volume.check();await op('g','x',.16);
    const spatial=await saved();assert.equal(spatial.workspace.falloffMode,'volume');
    for(let i=0;i<16;i++){
      const distance=Math.hypot(...base[i].map((x,j)=>x-base[0][j]));
      near(spatial.model.verts[i][0],base[i][0]+.16*smooth(distance/2.88));
    }
    assert.ok(spatial.model.verts[8][0]>base[8][0]+.1,'Volume reaches the nearby separate island');
    await page.click('#undo');assert.deepEqual((await saved()).model.verts,base);
    await load(spatial);assert.ok(await volume.isChecked(),'saved document reopens in Volume mode');
    await load(doc);await page.keyboard.press('o');assert.ok(await surface.isChecked(),'legacy file defaults to Surface');
    await page.locator('#falloff-radius').fill('2.88');await page.keyboard.press('Enter');
    // A lone selected vertex supplies the pivot; its neighbors travel along
    // partial circular arcs about it, including on the axis-constrained tool.
    await op('r','z',24);
    next=await saved();
    near(next.model.verts[1][0],base[0][0]+1.44*Math.cos(Math.PI/15));
    near(next.model.verts[1][1],base[0][1]+1.44*Math.sin(Math.PI/15));
    assert.deepEqual(next.model.verts.slice(8),base.slice(8));
    await page.click('#undo');await op('s','x',1.2);
    next=await saved();near(next.model.verts[1][0],base[0][0]+1.44*1.1);
    await page.click('#undo');
    // Expanding the radius mid-preview reaches a new control on the first
    // island. The physically intersecting, disconnected island remains rigid.
    await page.locator('#viewport').focus();await page.keyboard.press('g');await page.keyboard.press('z');
    await page.locator('#transform-amount').fill('0.08');
    for(const id of ['#orientation','#proportional','#falloff-radius','#falloff-mode input[value=volume]'])assert.ok(await page.isDisabled(id));
    await page.locator('#orientation').evaluate(el=>{el.value='normal';el.dispatchEvent(new Event('change'));});
    assert.equal(await page.inputValue('#orientation'),'world','a captured coordinate system cannot be changed by a deferred event');
    const box=await page.locator('#viewport').boundingBox();
    await page.mouse.move(box.x+box.width*.74,box.y+box.height*.7);await page.mouse.wheel(0,-160);
    await page.waitForFunction(()=>Number(document.querySelector('#falloff-radius').value)>3.5);
    await page.keyboard.press('Enter');next=await saved();
    assert.ok(next.model.verts[3][2]>base[3][2]);assert.deepEqual(next.model.verts.slice(8),base.slice(8));
    await page.click('#undo');assert.deepEqual((await saved()).model.verts,base);
    await page.locator('#proportional').uncheck();await op('g','x',.16);
    next=await saved();assert.deepEqual(next.model.verts.slice(1),base.slice(1));
    await load(next);assert.equal(await page.isChecked('#proportional'),false);
    // The old file schema has no falloff state; a real control-cage drag
    // still calculates displacement along a connected lattice on each frame.
    const single=structuredClone(doc);single.model.verts=base.slice(0,8);single.model.cells=single.model.cells.slice(0,1);
    single.selected=[[7]];single.active=0;single.workspace.proportional=true;single.workspace.falloffRadius=2.88;
    await load(single);
    const r=await page.locator('#viewport').boundingBox(),{yaw,pitch,span}=single.workspace.camera;
    const [sx,sy,sz]=base[7],gain=r.height/span;
    const x=r.x+r.width/2+gain*(Math.cos(yaw)*sx-Math.sin(yaw)*sz);
    const y=r.y+r.height/2-gain*(-Math.sin(yaw)*Math.sin(pitch)*sx+Math.cos(pitch)*sy-Math.cos(yaw)*Math.sin(pitch)*sz);
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+16,y-6,{steps:5});await page.mouse.up();
    next=await saved();const d=next.model.verts[7].map((v,i)=>v-base[7][i]);
    assert.ok(Math.hypot(...d)>.02);
    for(let i=0;i<8;i++)for(let j=0;j<3;j++)near(next.model.verts[i][j],base[i][j]+d[j]*surfaceWeight(i,7));
    await page.click('#undo');assert.deepEqual((await saved()).model.verts,base.slice(0,8));
    await volume.check();
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+16,y-6,{steps:5});await page.mouse.up();
    next=await saved();
    const shift=next.model.verts[7].map((v,i)=>v-base[7][i]);
    assert.ok(Math.hypot(...shift)>.02);
    for(let i=0;i<8;i++){
      const gain=smooth(Math.hypot(...base[i].map((v,j)=>v-base[7][j]))/2.88);
      for(let j=0;j<3;j++)near(next.model.verts[i][j],base[i][j]+shift[j]*gain);
    }
    // Check a fitted face, where changing the affected controls also changes
    // the subdivision response at the grabbed point. The same final radius
    // and pointer position must give the same pose regardless of wheel timing.
    const skin=structuredClone(single);
    skin.mode='face';skin.selected=[[4,5,7,6]];
    Object.assign(skin.workspace,{onSurface:true,preserveVolume:true,falloffMode:'surface',falloffRadius:.9,
      camera:{yaw:0,pitch:0,span:3,target:[0,0,0]}});
    const start=[r.x+r.width/2+12,r.y+r.height/2-7],end=[start[0]+34,start[1]-9];
    async function holdFace(){
      await page.mouse.move(...start);await page.mouse.down();await page.mouse.move(...end,{steps:4});
    }
    const radiusField=page.locator('#falloff-radius');
    await load(skin);await page.mouse.move(...start);await page.mouse.down();await page.mouse.wheel(0,-150);
    await page.waitForFunction(()=>Number(document.querySelector('#falloff-radius').value)>1.15);
    await page.mouse.up();
    const heldStill=await saved();
    assert.deepEqual(heldStill.model.verts,skin.model.verts);assert.deepEqual(heldStill.workspace.camera,skin.workspace.camera);
    await load(skin);
    await page.evaluate(()=>{
      window.beforeWheelProbe=Cage.pack;
      Cage.pack=m=>{const packed=window.beforeWheelProbe(m);window.wheelPose=m.verts;return packed;};
    });
    await holdFace();const narrowPose=await page.evaluate(()=>window.wheelPose);
    await page.mouse.wheel(0,-410);await page.waitForFunction(()=>Number(document.querySelector('#falloff-radius').value)>1.9);
    const widePose=await page.evaluate(()=>window.wheelPose),wideRadius=Number(await radiusField.inputValue());
    assert.notDeepEqual(widePose,narrowPose,'the held pose must respond before the next mouse move');
    await page.mouse.wheel(0,410);await page.waitForFunction(()=>Number(document.querySelector('#falloff-radius').value)<1);
    const roundTrip=await page.evaluate(()=>window.wheelPose);
    roundTrip.forEach((p,i)=>p.forEach((v,j)=>near(v,narrowPose[i][j])));
    await page.mouse.wheel(0,-410);await page.waitForFunction(()=>Number(document.querySelector('#falloff-radius').value)>1.9);
    await page.mouse.up();const wheelEdit=await saved();
    assert.deepEqual(wheelEdit.workspace.camera,skin.workspace.camera);
    await page.click('#undo');assert.deepEqual((await saved()).model.verts,skin.model.verts);
    skin.workspace.falloffRadius=wideRadius;
    await load(skin);await holdFace();await page.mouse.up();
    const presetRadius=await saved();
    presetRadius.model.verts.forEach((p,i)=>p.forEach((v,j)=>near(v,wheelEdit.model.verts[i][j])));
    await page.evaluate(()=>{Cage.pack=window.beforeWheelProbe;delete window.beforeWheelProbe;delete window.wheelPose;});
    // A direct grab can cross the entire box in one input sample. Keep the
    // visible valid pose on release and let a small reversal move immediately.
    await load(single);await page.locator('#proportional').uncheck();
    await page.check('#drag-limits');
    await page.evaluate(()=>{
      const pack=Cage.pack;
      Cage.pack=model=>{
        const result=pack(model);
        window.lastGrabVerts=structuredClone(model.verts);
        return result;
      };
    });
    const grabVerts=()=>page.evaluate(()=>window.lastGrabVerts);
    async function pullAcross(){
      await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x,y+2.5*gain);
      assert.match(await page.textContent('#status'),/limit reached/i);
      const clamped=await grabVerts();
      assert.ok(clamped[7][1]<base[7][1]-.01);
      assert.deepEqual(clamped.slice(0,7),base.slice(0,7));
      return clamped;
    }
    const clamped=await pullAcross();await page.mouse.up();
    assert.deepEqual((await saved()).model.verts,clamped);
    await page.click('#undo');assert.deepEqual((await saved()).model.verts,base.slice(0,8));
    await pullAcross();await page.mouse.move(x,y+2.5*gain-7);
    assert.ok((await grabVerts())[7][1]>clamped[7][1]+.005,'reversing should move the selection on the first sample');
    await page.keyboard.press('Escape');await page.mouse.up();
    assert.deepEqual((await saved()).model.verts,base.slice(0,8));
    assert.ok(await page.isEnabled('#redo'),'canceling a direct grab preserves the redo branch');
    // Lift one whole tip of a U. Its opposite lip is one unit across the
    // gap and five units around the exterior. Both edits use the same radius.
    const folded=structuredClone(single);
    folded.model.verts=Array.from({length:32},(_,i)=>[i%4-1.5,(i>>2)%4-1.5,(i>>4)-.5]);
    folded.model.cells=[];
    for(let row=0;row<3;row++)for(let col=0;col<3;col++)if(!row||col!==1){
      folded.model.cells.push(Array.from({length:8},(_,i)=>col+4*row+(i&1)+4*(i>>1&1)+16*(i>>2)));
    }
    folded.mode='face';folded.selected=[[12,13,29,28]];folded.workspace.falloffRadius=2;
    folded.workspace.onSurface=true;folded.workspace.camera={yaw:.16,pitch:.15,span:4.9,target:[0,.25,0]};
    await load(folded);
    // Read the shaded material underneath the cage. The composited colors must
    // follow visible geometry even with every wire hidden.
    await page.locator('#proportional').uncheck();await page.click('#cage');
    await page.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))));
    await page.waitForFunction(()=>document.querySelector('#solid').width===document.querySelector('#viewport').clientWidth);
    await page.evaluate(()=>{
      const canvas=document.querySelector('#solid'),ctx=canvas.getContext('2d');
      const pixels=()=>ctx.getImageData(0,0,canvas.width,canvas.height).data,base=pixels();
      window.heatStats=()=>{
        const now=pixels(),result={hot:0,gold:0,changed:0,opposite:0,alphaChanged:0};
        for(let i=0;i<now.length;i+=4){
          if(now[i+3]!==base[i+3])result.alphaChanged++;
          if(now[i]===base[i]&&now[i+1]===base[i+1]&&now[i+2]===base[i+2])continue;
          result.changed++;
          const x=i/4%canvas.width;
          if(x>canvas.width*.56)result.opposite++;
          if(now[i]>3*now[i+1])result.hot++;
          if(now[i+1]>.7*now[i]&&now[i+1]>2*now[i+2])result.gold++;
        }
        return result;
      };
    });
    const stats=()=>page.evaluate(()=>heatStats());
    async function captureHeat(name){
      if(!process.argv[2])return;
      await fs.mkdir(process.argv[2],{recursive:true});
      await page.locator('#viewport').screenshot({path:path.join(process.argv[2],'heat-'+name+'.png')});
    }
    await page.locator('#proportional').check();
    const along=await stats();
    assert.ok(along.hot>500&&along.gold>500,'heat covers the skin with red and yellow');
    assert.equal(along.opposite,0,'the opposite arm retains its studio material in Surface mode');
    assert.equal(along.alphaChanged,0);
    await captureHeat('surface');
    await volume.check();const spatialColor=await stats();
    assert.ok(spatialColor.opposite>500,'Volume colors the facing arm across the gap');
    assert.equal(spatialColor.alphaChanged,0);
    await captureHeat('volume');
    await page.locator('#falloff-radius').fill('0.5');await page.keyboard.press('Enter');
    assert.equal((await stats()).opposite,0,'a smaller radius removes the opposite hotspot');
    const repaints=await page.evaluate(()=>{
      const ctx=document.querySelector('#solid').getContext('2d'),put=ctx.putImageData;
      let count=0;ctx.putImageData=function(...args){count++;return put.apply(this,args);};
      try{
        const radius=document.querySelector('#falloff-radius');
        const set=value=>{radius.value=value;radius.dispatchEvent(new Event('change',{bubbles:true}));};
        set('.001');count=0;set('.002');
        const same=count;set('2');
        return {same,expanded:count};
      }finally{ctx.putImageData=put;}
    });
    assert.equal(repaints.same,0,'radius edits inside the same control neighborhood keep the heat frame');
    assert.ok(repaints.expanded>0,'reaching another control immediately updates the heat frame');
    await page.locator('#proportional').uncheck();assert.equal((await stats()).changed,0,'exact material restoration');
    await page.click('#cage');await page.locator('#proportional').check();
    await page.locator('#falloff-radius').fill('2');await page.keyboard.press('Enter');
    for(const [mode,oppositeLift] of [[surface,0],[volume,.3]]){
      await mode.check();await mode.focus();await page.keyboard.press('g');await page.keyboard.press('y');
      await page.locator('#transform-amount').fill('0.6');await page.keyboard.press('Enter');
      const moved=await saved();
      for(const id of folded.selected[0])near(moved.model.verts[id][1],2.1);
      near(moved.model.verts[30][1],1.5+oppositeLift);
      if(process.argv[2]){
        await fs.mkdir(process.argv[2],{recursive:true});
        await page.locator('#viewport').screenshot({path:path.join(process.argv[2],oppositeLift?'volume.png':'surface.png')});
      }
      await page.click('#undo');assert.deepEqual((await saved()).model.verts,folded.model.verts);
    }
    assert.deepEqual(errors,[]);console.log('Surface and Volume proportional transforms, direct drag, falloff wheel, opposing island isolation, precision, project settings and undo passed.');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
