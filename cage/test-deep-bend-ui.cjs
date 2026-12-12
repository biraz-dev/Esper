// Optional arguments are the offline HTML and a directory for a settled bend image.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {pathToFileURL}=require('node:url'),{chromium}=require('playwright');
const sub=(a,b)=>a.map((v,k)=>v-b[k]);
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const dot=(a,b)=>a.reduce((s,v,k)=>s+v*b[k],0);
const gap=(a,b)=>Math.hypot(...sub(a,b));
const faceOrder=[[0,4,6,2],[1,3,7,5],[0,1,5,4],[2,6,7,3],[0,2,3,1],[4,5,7,6]];
function volume(verts,cell){
  const points=cell.map(id=>sub(verts[id],verts[cell[0]]));
  return faceOrder.reduce((sum,face)=>{
    const [a,b,c,d]=face.map(i=>points[i]);
    const center=a.map((v,k)=>(v+b[k]+c[k]+d[k])/4);
    return sum+dot(center,cross(sub(c,a),sub(d,b)))/6;
  },0);
}

// This bend used to pinch the settled SDF so tightly that its fine mesh
// acquired small holes. Count oriented edges and connected components.
function assertSingleClosedShell(glb){
  const jsonEnd=20+glb.readUInt32LE(12);
  const gltf=JSON.parse(glb.toString('utf8',20,jsonEnd));
  const primitive=gltf.meshes[0].primitives[0];
  const vertices=gltf.accessors[primitive.attributes.POSITION].count;
  const indices=gltf.accessors[primitive.indices],view=gltf.bufferViews[indices.bufferView];
  const start=jsonEnd+8+(view.byteOffset||0)+(indices.byteOffset||0);
  const at=indices.componentType===5123?i=>glb.readUInt16LE(start+i*2):i=>glb.readUInt32LE(start+i*4);
  const parent=Array.from({length:vertices},(_,i)=>i),edges=new Map();
  function root(i){
    while(parent[i]!==i){parent[i]=parent[parent[i]];i=parent[i];}
    return i;
  }
  for(let i=0;i<indices.count;i+=3){
    const triangle=[at(i),at(i+1),at(i+2)];
    for(let j=0;j<3;j++){
      const v=triangle[j],w=triangle[(j+1)%3],key=Math.min(v,w)*vertices+Math.max(v,w);
      const direction=v<w?1:2,seen=edges.get(key)||0;
      assert.equal(seen&direction,0,'duplicated directed mesh edge');
      edges.set(key,seen|direction);parent[root(v)]=root(w);
    }
  }
  assert.ok([...edges.values()].every(mask=>mask===3),'export must be watertight');
  assert.equal(new Set(parent.map((_,i)=>root(i))).size,1,'the tip must remain attached');
  assert.equal(vertices-edges.size+indices.count/3,2,'Auto bend introduced a through-hole');
}

async function checkObliqueFold(page,doc,center){
  const axis=[.39,.58,.71],pivot=[-1.2805699260486783,-.7567193284932834,.34319174837737626];
  const camera={yaw:Math.atan2(axis[0],axis[2]),pitch:Math.asin(axis[1]/Math.hypot(...axis)),span:5.5,target:pivot};
  const model={...doc,workspace:{...doc.workspace,camera,rotationPivot:pivot,dragLimits:true}};
  await page.locator('#project-input').setInputFiles({name:'Oblique.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(model))});
  await page.waitForFunction(()=>document.querySelector('#status').textContent==='Opened Oblique.esper.');
  const hud=page.locator('#transform-hud'),amount=page.locator('#transform-amount');
  let slowStop;
  for(const slow of [true,false]){
    await page.click('[data-tool="r"]');
    const origin=await center(page.locator('#component-gizmo'));
    const handle=await center(page.locator('[data-gizmo-handle="Z"] .gizmo-letter'));
    const [dx,dy]=sub(handle,origin);
    const turn=angle=>{
      const t=-angle*Math.PI/180,c=Math.cos(t),s=Math.sin(t);
      return page.mouse.move(origin[0]+dx*c-dy*s,origin[1]+dx*s+dy*c);
    };
    // Releasing the axis constraint while holding the ring gives the
    // screen-facing Rotate View gesture around the oblique camera axis.
    await page.mouse.move(...handle);await page.mouse.down();await page.keyboard.press('z');
    assert.equal(await hud.locator('[aria-pressed="true"]').count(),0);
    for(let a=8;a<=144;a+=8)await turn(-a);
    await turn(-147);
    assert.ok(Math.abs(Number(await amount.getAttribute('placeholder'))+147)<.12);
    // -160 is a legal endpoint. The path crosses an approximately nine-degree
    // interval that would invert a cell. One 13-degree event must find it too.
    if(slow)for(let a=148;a<160;a++)await turn(-a);
    await turn(-160);
    const accepted=Number(await amount.getAttribute('placeholder'));
    assert.ok(await hud.evaluate(el=>el.hasAttribute('data-limited')),'a fast drag crossed the fold');
    assert.match(await page.textContent('#status'),/cell 7/i);
    assert.ok(Math.abs(accepted+149)<.15);
    if(slow)slowStop=accepted;
    else assert.ok(Math.abs(accepted-slowStop)<.15,'pointer speed changed the stop');
    await turn(-158);
    assert.ok(Math.abs(Number(await amount.getAttribute('placeholder'))-accepted-2)<.12);
    assert.ok(!await hud.evaluate(el=>el.hasAttribute('data-limited')));
    await page.mouse.up();await page.click('#undo');
  }
}

async function main(){
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox','--disable-gpu']});
  try{
    const page=await browser.newPage({viewport:{width:1220,height:840}}),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto(pathToFileURL(process.argv[2]||path.join(__dirname,'index.html')).href);
    await page.waitForSelector('#element:not(:empty)');
    const view=page.locator('#viewport'),amount=page.locator('#transform-amount');
    const doc=await page.evaluate(()=>{
      const project=projectSurfaceCage,measure=Proportional.influence,pack=Cage.pack;
      projectSurfaceCage=(...args)=>{window.bendView=args[3];return project(...args);};
      Proportional.influence=(...args)=>{
        const result=measure(...args);if(result)window.bendWeights=Array.from(result.weights);return result;
      };
      Cage.pack=(m,...args)=>{const result=pack(m,...args);window.bendVerts=m.verts;return result;};
      const model=Cage.curl(),tip=Cage.topology(model).surface.find(f=>f.ci===model.cells.length-1&&f.fi===5);
      return {format:'esper.cage',version:1,model,mode:'face',active:0,selected:[tip.ids],
        workspace:{name:'Deep bend',preset:'curl',onSurface:true,show:true,grid:false,material:1,
          proportional:true,preserveVolume:true,falloffRadius:3.3,falloffMode:'surface',
          camera:{yaw:0,pitch:0,span:4.5,target:[-.1,.2,0]}}};
    });
    async function saved(){
      await page.click('#file-menu summary');
      const [file]=await Promise.all([page.waitForEvent('download'),page.click('#save-project')]);
      return JSON.parse(await fs.readFile(await file.path(),'utf8'));
    }
    await page.locator('#project-input').setInputFiles({name:'Deep bend.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))});
    await page.waitForFunction(()=>document.querySelector('#status').textContent==='Opened Deep bend.esper.'&&window.bendView?.yaw===0&&window.bendWeights?.length===40);
    await page.click('#pick-pivot');
    const basePixel=await page.evaluate(()=>{
      const [x,y]=bendView.project([-1.28,-.76,.34]),b=document.querySelector('#viewport').getBoundingClientRect();return [b.x+x,b.y+y];
    });
    await page.mouse.click(...basePixel);
    const rest=await saved(),pivot=rest.workspace.rotationPivot,weights=await page.evaluate(()=>window.bendWeights);
    assert.ok(pivot&&weights.some(w=>w===0)&&weights.some(w=>w>0&&w<1));
    const radius=Math.max(...doc.model.verts.map(p=>gap(p,pivot)));
    const center=async el=>{
      await el.waitFor({state:'visible'});
      const b=await el.boundingBox();
      return [b.x+b.width/2,b.y+b.height/2];
    };
    const origin=await center(page.locator('#component-gizmo'));
    const handle=await center(page.locator('[data-gizmo-handle="Z"] .gizmo-letter'));
    const [dx,dy]=sub(handle,origin);
    function at(angle){
      const theta=-angle*Math.PI/180,c=Math.cos(theta),s=Math.sin(theta);
      return [origin[0]+c*dx-s*dy,origin[1]+s*dx+c*dy];
    }
    for(const sign of [-1,1]){
      let previous=doc.model.verts,previousAngle=0;
      await page.mouse.move(...handle);await page.mouse.down();
      // The same hinge used to stop at -64 and +122 degrees. Small samples
      // detect a stalled ring or a vertex jumping when a solver takes over.
      for(let turn=4;turn<=180;turn+=2){
        const desired=sign*turn;
        await page.mouse.move(...at(desired));
        const current=await page.evaluate(()=>({angle:Number(document.querySelector('#transform-amount').placeholder),verts:bendVerts}));
        assert.ok(Math.abs(current.angle-desired)<.15,'ring stopped at '+current.angle+' instead of '+desired);
        const step=Math.max(...current.verts.map((q,i)=>gap(q,previous[i])));
        assert.ok(step<2.1*radius*Math.abs(desired-previousAngle)*Math.PI/180,'control jumped '+step+' at '+desired);
        previous=current.verts;previousAngle=desired;
      }
      await page.mouse.move(...at(sign*178));
      const angle=Number(await amount.getAttribute('placeholder'));
      assert.ok(Math.abs(angle-178*sign)<.15,'the first reverse sample should move back immediately');
      const held=await page.evaluate(()=>bendVerts);await page.mouse.up();
      const bent=await saved(),theta=angle*Math.PI/180;
      assert.deepEqual(bent.model.verts,held,'release should commit exactly the visible pose');
      assert.deepEqual(bent.model.cells,rest.model.cells);assert.deepEqual(bent.selected,rest.selected);
      assert.deepEqual(bent.workspace.rotationPivot,pivot);
      for(let i=0;i<weights.length;i++){
        const r=rest.model.verts[i],q=bent.model.verts[i];
        if(weights[i]===0)assert.deepEqual(q,r);
        if(weights[i]===1){
          const [x,y]=sub(r,pivot);
          assert.ok(gap(q,[pivot[0]+x*Math.cos(theta)-y*Math.sin(theta),pivot[1]+x*Math.sin(theta)+y*Math.cos(theta),r[2]])<4e-6);
        }
      }
      const ratios=rest.model.cells.map(c=>volume(bent.model.verts,c)/volume(rest.model.verts,c));
      assert.ok(Math.min(...ratios)>.82&&Math.max(...ratios)<1.2,'local volume ratios '+ratios.join(', '));
      await page.click('#undo');assert.deepEqual((await saved()).model,rest.model);
      await view.focus();await page.keyboard.press('r');await page.keyboard.press('z');await amount.fill(String(angle));
      assert.equal(await amount.getAttribute('aria-invalid'),'false',await page.textContent('#status'));
      await page.keyboard.press('Enter');const exact=await saved();
      assert.ok(Math.max(...exact.model.verts.map((q,i)=>gap(q,bent.model.verts[i])))<5e-5,'typed and dragged poses should coincide');
      if(sign<0){await page.click('#undo');assert.deepEqual((await saved()).model,rest.model);}
    }
    if(process.argv[3]){
      await fs.mkdir(process.argv[3],{recursive:true});
      await page.locator('#proportional').uncheck();await page.click('#cage');await page.click('[data-tool="select"]');
      await page.mouse.move(0,0);
      await page.evaluate(()=>{
        const paint=CanvasRenderingContext2D.prototype.putImageData;
        CanvasRenderingContext2D.prototype.putImageData=function(...args){
          if(this.canvas.id==='solid'&&this.canvas.width===document.querySelector('#viewport').clientWidth)window.bendSettled=true;
          return paint.apply(this,args);
        };
      });
      await page.click('#fit');await page.waitForFunction(()=>window.bendSettled);
      await page.screenshot({path:path.join(process.argv[3],'deep-bend.png')});
    }
    // Auto has a wider range around this picked pivot. Before it accounted
    // for that reach, the thin upper segment sprouted holes at a right angle.
    const auto={...doc,workspace:{...doc.workspace,rotationPivot:pivot,falloffRadius:null}};
    await page.locator('#project-input').setInputFiles({name:'Auto bend.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(auto))});
    await page.waitForFunction(()=>document.querySelector('#status').textContent==='Opened Auto bend.esper.');
    await view.focus();await page.keyboard.press('r');await page.keyboard.press('z');await amount.fill('90');
    assert.equal(await amount.getAttribute('aria-invalid'),'false',await page.textContent('#status'));
    await page.keyboard.press('Enter');await page.click('#file-menu summary');await page.selectOption('#mesh-density','fine');
    const [glb]=await Promise.all([page.waitForEvent('download'),page.click('#export-glb')]);
    assertSingleClosedShell(await fs.readFile(await glb.path()));
    await checkObliqueFold(page,doc,center);
    assert.deepEqual(errors,[]);
    console.log('Half-turns passed travel, reversal, release, pins, volume, exact entry and Undo. The fine Auto mesh stayed closed. Fast and slow oblique drags stopped at the same fold.');
  }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
