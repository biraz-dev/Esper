const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {pathToFileURL}=require('node:url'),{chromium}=require('playwright');
const add=(a,b)=>a.map((x,i)=>x+b[i]),sub=(a,b)=>a.map((x,i)=>x-b[i]),mul=(a,s)=>a.map(x=>x*s);
const dot=(a,b)=>a.reduce((sum,x,i)=>sum+x*b[i],0),unit=a=>mul(a,1/Math.hypot(...a));
const cross=([a,b,c],[x,y,z])=>[b*z-c*y,c*x-a*z,a*y-b*x];
const near=(a,b,tol=2e-4)=>assert.ok(Math.abs(a-b)<tol,a+' differs from '+b);
function rotateBox([x,y,z]){
  const c=Math.cos(.49),s=Math.sin(.49),d=Math.cos(.31),t=Math.sin(.31);
  return [c*x+s*z,d*y+t*(s*x-c*z),t*y+d*(-s*x+c*z)];
}
const verts=Array.from({length:8},(_,i)=>rotateBox([0,1,2].map(k=>(i&(1<<k))?.72:-.72)));
const cap=[4,5,7,6],wall=[1,3,7,5],bottom=[0,2,3,1];
const yaw=.12,pitch=.16,r=[Math.cos(yaw),0,-Math.sin(yaw)],u=[-Math.sin(yaw)*Math.sin(pitch),Math.cos(pitch),-Math.cos(yaw)*Math.sin(pitch)];
const project=a=>[dot(r,a),-dot(u,a)];
const captureDir=process.argv[2];
(async()=>{
  if(captureDir)await fs.mkdir(captureDir,{recursive:true});
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
  try{
    const p=await browser.newPage({viewport:{width:1030,height:735},hasTouch:true}),errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    await p.goto(pathToFileURL(path.join(__dirname,'index.html')).href);await p.waitForSelector('#element:not(:empty)');
    await p.evaluate(()=>{
      const build=SurfaceCage.build,pack=Cage.pack,calculate=ComponentOrientation.calculate;
      SurfaceCage.build=(...args)=>window.chart=build(...args);
      Cage.pack=m=>{const result=pack(m);window.positions=m.verts;return result;};
      window.calculations=0;
      ComponentOrientation.calculate=(...args)=>{window.calculations++;return calculate(...args);};
    });
    let serial=0,original,ids;
    async function open(mode,items,{orientation='normal',onSurface=true,points=verts,active=0}={}){
      const name='Orientation '+(++serial);
      const workspace={camera:{yaw,pitch,span:3.4,target:[0,0,0]},preset:'box',show:true,onSurface,material:0};
      if(orientation)workspace.orientation=orientation;
      const doc={format:'esper.cage',version:1,workspace,mode,selected:items,active,
        model:{verts:points,cells:[[0,1,2,3,4,5,6,7]],creases:{},blend:.24}};
      await p.evaluate(()=>{window.chart=null;});
      await p.locator('#project-input').setInputFiles({name:name+'.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))});
      await p.waitForFunction(name=>document.querySelector('#document-name').textContent===name,name);
      if(onSurface)await p.waitForFunction(()=>window.chart);
      original=points;ids=new Set(items.flat());
    }
    async function saved(){
      await p.click('#file-menu summary');
      const [download]=await Promise.all([p.waitForEvent('download'),p.click('#save-project')]);
      return JSON.parse(await fs.readFile(await download.path(),'utf8'));
    }
    const positions=()=>p.evaluate(()=>window.positions);
    async function check(fn,tol){
      const actual=await positions();
      original.forEach((v,i)=>(ids.has(i)?fn(v):v).forEach((x,j)=>near(actual[i][j],x,tol)));
    }
    async function undo(){await p.click('#undo');assert.deepEqual(await positions(),original);}
    async function typed(tool,axis,value){
      await p.locator('#viewport').focus();await p.keyboard.press(tool);await p.keyboard.press(axis);
      await p.keyboard.type(String(value));await p.keyboard.press('Enter');
    }
    async function center(selector){
      const b=await p.locator(selector).last().boundingBox();return [b.x+b.width/2,b.y+b.height/2];
    }
    const grip=axis=>center('[data-gizmo-handle="'+axis+'"] .gizmo-letter circle');
    const tool=k=>p.click('[data-tool="'+k+'"]');
    // A deformed face's sampled tangent plane differs from its bilinear control patch.
    const twisted=verts.map(v=>v.slice());twisted[7]=add(twisted[7],rotateBox([.35,-.1,.48]));
    await open('face',[cap],{orientation:null,points:twisted});
    assert.equal(await p.locator('#orientation').inputValue(),'world');
    const chart=await p.evaluate(()=>{
      const {n,points,faces}=window.chart,g=faces.get('4/5/6/7'),mid=(n/2)*(n+2),stride=n+1;
      return [g[mid],g[mid-1],g[mid+1],g[mid-stride],g[mid+stride]].map(i=>points[i]);
    });
    const [pivot,left,right,lower,upper]=chart,x=unit(sub(right,left)),z=unit(cross(x,sub(upper,lower))),y=cross(z,x);
    const controlNormal=unit(cross(sub(twisted[7],twisted[4]),sub(twisted[6],twisted[5])));
    assert.ok(Math.hypot(...sub(controlNormal,z))>.015,'fixture requires a different chart and cage normal');
    await typed('g','z',.09);await check(v=>add(v,[0,0,.09]));await undo();
    await tool('g');
    if(captureDir)await p.screenshot({path:path.join(captureDir,'orientation-world.png')});
    await p.selectOption('#orientation','normal');
    const oblique=await saved();assert.equal(oblique.workspace.orientation,'normal');
    if(captureDir){
      oblique.workspace.name='Oblique chart';
      await fs.writeFile(path.join(captureDir,'orientation-oblique.esper'),JSON.stringify(oblique));
      await p.screenshot({path:path.join(captureDir,'orientation-normal.png')});
    }
    await typed('g','z',.09);await check(v=>add(v,mul(z,.09)));await undo();
    await p.click('#on-surface');await typed('g','z',.09);await check(v=>add(v,mul(controlNormal,.09)));await undo();
    await p.click('#on-surface');await tool('r');
    const c=await center('#component-gizmo'),start=await grip('Z'),ax=project(x),ay=project(y);
    const [px,py]=mul(sub(start,c),1/55),det=ax[0]*ay[1]-ax[1]*ay[0];
    const phase=Math.atan2((ax[0]*py-ax[1]*px)/det,(px*ay[1]-py*ay[0])/det)+.32;
    const end=add(c,mul(add(mul(ax,Math.cos(phase)),mul(ay,Math.sin(phase))),55));
    await p.mouse.move(...start);await p.mouse.down();await p.mouse.move(...end,{steps:7});
    const turn=Number(await p.locator('#transform-amount').getAttribute('placeholder'))*Math.PI/180;
    near(turn,.32,.02);await p.mouse.up();
    await check(v=>{const d=sub(v,pivot);return add(pivot,add(add(mul(d,Math.cos(turn)),mul(cross(z,d),Math.sin(turn))),mul(z,dot(z,d)*(1-Math.cos(turn)))));});
    await undo();await typed('s','x',1.17);await check(v=>add(v,mul(x,.17*dot(sub(v,pivot),x))));await undo();
    await tool('g');
    const beforeOrbit=await p.evaluate(()=>window.calculations),box=await p.locator('#viewport').boundingBox();
    await p.mouse.move(box.x+box.width*.8,box.y+box.height*.7);await p.mouse.down({button:'middle'});
    await p.mouse.move(box.x+box.width*.8+25,box.y+box.height*.7+10,{steps:5});await p.mouse.up({button:'middle'});
    assert.equal(await p.evaluate(()=>window.calculations),beforeOrbit,'orbit should reuse the selection frame');
    // Adjacent faces average their normals. Equal opposing faces take the active normal.
    for(const [items,active,n] of [[[cap,wall],0,[1,0,1]],[[cap,bottom],1,[0,0,-1]]]){
      await open('face',items,{active});
      const chartNormals=await p.evaluate(items=>items.map(ids=>{
        const {n,points,faces}=window.chart,g=faces.get(Cage.key(ids)),c=n/2*(n+2),s=n+1;
        return Cage.cross(Cage.add(points[g[c+1]],points[g[c-1]],-1),Cage.add(points[g[c+s]],points[g[c-s]],-1));
      }),items);
      if(active)assert.ok(dot(unit(chartNormals[0]),unit(chartNormals[1]))<-.999);
      await typed('g','z',.12);await check(v=>add(v,mul(rotateBox(unit(n)),.12)),.0015);await undo();
    }
    await open('edge',[[5,4]]);
    const edgeAxis=rotateBox([1,0,0]);
    await typed('g','x',.1);await check(v=>add(v,mul(edgeAxis,.1)),.001);await undo();
    await typed('g','z',.1);await check(v=>add(v,mul(rotateBox(unit([0,-1,1])),.1)),.0015);await undo();
    await open('vertex',[[4]]);
    const radial=rotateBox(unit([-1,-1,1])),towardZero=rotateBox([0,0,-1]),vertexX=unit(sub(towardZero,mul(radial,dot(radial,towardZero))));
    await typed('g','z',.1);await check(v=>add(v,mul(radial,.1)),.0015);await undo();
    // A finger dragging the X handle uses the same projected rail as the cage.
    await tool('g');const point=await grip('X'),line=unit(project(vertexX)),target=add(point,mul(line,21));
    const cdp=await p.context().newCDPSession(p);
    const touch=(type,pt)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:pt?[{id:1,x:pt[0],y:pt[1]}]:[]});
    await touch('touchStart',point);await touch('touchMove',target);
    const dist=Number(await p.locator('#transform-amount').getAttribute('placeholder'));
    near(dist,21*3.4/(box.height*Math.hypot(...project(vertexX))),.02);
    await touch('touchEnd');await check(v=>add(v,mul(vertexX,dist)),.004);await undo();
    await touch('touchStart',point);await touch('touchMove',target);await touch('touchCancel');
    assert.deepEqual(await positions(),original);assert.equal(await p.locator('#transform-hud').isVisible(),false);
    await p.setViewportSize({width:420,height:720});
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    assert.deepEqual(errors,[]);console.log('World / Normal transforms, chart and cage bases, rings, scale, face groups, edge and vertex rails, caching, touch cancellation, undo and project state passed.');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
