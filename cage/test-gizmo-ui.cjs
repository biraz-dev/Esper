// Build the editor, then run with Playwright. Optional output directory for viewport captures.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {pathToFileURL}=require('node:url'),{chromium}=require('playwright');
const directory=process.argv[2];
if(directory)fs.mkdirSync(directory,{recursive:true});
async function main(){
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox','--disable-gpu']});
  try{
    const p=await browser.newPage({viewport:{width:1120,height:770}}),errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    await p.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
    await p.waitForSelector('#element:not(:empty)');
    await p.evaluate(()=>{
      const build=SurfaceCage.build,pack=Cage.pack;
      SurfaceCage.build=(...args)=>{const geo=build(...args);window.chart=geo;return geo;};
      Cage.pack=m=>{const result=pack(m);window.edited=structuredClone(m.verts);return result;};
    });
    const verts=()=>p.evaluate(()=>window.edited);
    const tool=k=>p.click('[data-tool="'+k+'"]');
    const snap=async name=>{if(directory)await p.screenshot({path:path.join(directory,name+'.png')});};
    const viewport=()=>p.locator('#viewport').boundingBox();
    async function center(){
      const {x,y,width,height}=await p.locator('#component-gizmo').boundingBox();return [x+width/2,y+height/2];
    }
    async function grip(axis){
      const sel=axis==='free'?'.gizmo-center':'.gizmo-letter circle';
      const {x,y,width,height}=await p.locator('[data-gizmo-handle="'+axis+'"] '+sel).last().boundingBox();
      return [x+width/2,y+height/2];
    }
    async function start(axis){
      const pt=await grip(axis);
      assert.equal(await p.evaluate(([x,y])=>document.elementFromPoint(x,y)?.closest('[data-gizmo-handle]')?.dataset.gizmoHandle,pt),axis);
      await p.mouse.move(...pt);await p.mouse.down();
      assert.equal(await p.locator('#transform-hud [aria-pressed=true]').allTextContents().then(x=>x.join('')),axis==='free'?'':axis,'pointerdown chose a different axis');
      return pt;
    }
    async function drag(axis,dx,dy){
      const pt=await start(axis);await p.mouse.move(pt[0]+dx,pt[1]+dy,{steps:4});
      const value=Number(await p.locator('#transform-amount').getAttribute('placeholder'));
      await p.mouse.up();assert.equal(await p.locator('#transform-hud').isVisible(),false);return value;
    }
    function approx(a,b,tolerance=3e-4){assert.ok(Math.abs(a-b)<tolerance,a+' differs from '+b);}
    function checkMove(base,next,d,ids=[4,5,6,7]){
      for(let i=0;i<base.length;i++)for(let j=0;j<3;j++)approx(next[i][j],base[i][j]+(ids.includes(i)?d[j]:0));
    }
    async function undo(base){
      await p.click('#undo');assert.deepEqual(await verts(),base);
    }
    await p.selectOption('#preset','box');const base=await verts();
    await tool('g');await p.waitForSelector('#component-gizmo .gizmo-center');
    const chart=await center(),boxView=await viewport();
    const chartPoint=await p.evaluate(()=>{const grid=window.chart.faces.get('4/5/6/7');return window.chart.points[grid[Math.floor(grid.length/2)]];});
    const scale=boxView.height/3.4,[cx,cy,cz]=chartPoint;
    approx(chart[0],boxView.x+boxView.width/2+scale*(cx*Math.cos(.55)-cz*Math.sin(.55)),.5);
    approx(chart[1],boxView.y+boxView.height/2-scale*(-cx*Math.sin(.55)*Math.sin(.32)+cy*Math.cos(.32)-cz*Math.cos(.55)*Math.sin(.32)),.5);
    await snap('01-move-on-surface');
    await p.click('#on-surface');const hull=await center();
    assert.ok(Math.hypot(hull[0]-chart[0],hull[1]-chart[1])>4,'evaluated chart pivot should differ from hull pivot');
    const amount=await drag('X',22,3);checkMove(base,await verts(),[amount,0,0]);await undo(base);
    const {height}=await viewport(),pixel=3.4/height,r=[Math.cos(.55),0,-Math.sin(.55)],u=[-Math.sin(.55)*Math.sin(.32),Math.cos(.32),-Math.cos(.55)*Math.sin(.32)];
    await drag('free',16,-13);checkMove(base,await verts(),r.map((v,j)=>(16*v+13*u[j])*pixel));await undo(base);
    await tool('r');await snap('02-rotate-oblique');
    // Project a known world Z ring turn into the oblique orthographic camera.
    const c=await center(),pt=await start('Z'),x=(pt[0]-c[0])/55,y=(pt[1]-c[1])/55;
    const phase=Math.atan2((Math.sin(.55)*Math.sin(.32)*x/Math.cos(.55)-y)/Math.cos(.32),x/Math.cos(.55));
    const angle=19*Math.PI/180,theta=phase+angle;
    const mid=phase+angle/2;
    await p.mouse.move(c[0]+55*Math.cos(.55)*Math.cos(mid),c[1]+55*(Math.sin(.55)*Math.sin(.32)*Math.cos(mid)-Math.cos(.32)*Math.sin(mid)));
    const sweep=p.locator('#component-gizmo .gizmo-sweep'),halfSweep=await sweep.getAttribute('d');
    await p.mouse.move(c[0]+55*Math.cos(.55)*Math.cos(theta),c[1]+55*(Math.sin(.55)*Math.sin(.32)*Math.cos(theta)-Math.cos(.32)*Math.sin(theta)),{steps:8});
    const measured=Number(await p.locator('#transform-amount').getAttribute('placeholder'));
    assert.notEqual(await sweep.getAttribute('d'),halfSweep,'the sweep tracks rotation while the handles stay in place');
    approx(measured,19,.5);await snap('03-rotate-active');await p.mouse.up();
    assert.equal(await sweep.count(),0,'release clears the active sweep');
    const rotated=await verts(),a=measured*Math.PI/180;
    for(let i=4;i<8;i++){
      approx(rotated[i][0],base[i][0]*Math.cos(a)-base[i][1]*Math.sin(a));
      approx(rotated[i][1],base[i][0]*Math.sin(a)+base[i][1]*Math.cos(a));
    }
    await undo(base);
    await tool('s');
    const uniform=await drag('free',16,0);approx(uniform,1.25);
    for(let i=4;i<8;i++){approx((await verts())[i][0],base[i][0]*uniform);approx((await verts())[i][1],base[i][1]*uniform);}
    await undo(base);
    const factor=await drag('X',12,0);
    for(let i=4;i<8;i++){approx((await verts())[i][0],base[i][0]*factor);approx((await verts())[i][1],base[i][1]);}
    await undo(base);await snap('04-scale');
    await tool('g');await p.click('#view-name');await p.getByRole('button',{name:'Front',exact:true}).click();
    const depth=await drag('Z',0,-20);approx(depth,20*pixel);checkMove(base,await verts(),[0,0,depth]);await undo(base);
    const thickness=base[4][2]-base[0][2],field=p.locator('#transform-amount');
    const overshoot=Math.ceil(thickness/pixel)+35;
    await p.check('#drag-limits');
    async function pressAgainstOppositeFace(steps){
      const [x,y]=await start('Z');
      await p.mouse.move(x,y+overshoot,{steps});
      const shape=await verts(),remaining=shape[4][2]-shape[0][2];
      assert.ok(remaining>0&&remaining<thickness*.04,'the face approaches the opposite wall without crossing it');
      assert.equal(await field.getAttribute('aria-invalid'),'false','the displayed pointer pose can be applied');
      assert.equal(await field.getAttribute('aria-describedby'),'status');
      assert.equal(await p.locator('#transform-hud[data-limited]').count(),1);
      assert.match(await p.textContent('#status'),/limit/i);
      approx(Number(await field.getAttribute('placeholder')),shape[4][2]-base[4][2]);
      return {x,y:y+overshoot,shape};
    }
    const coarse=await pressAgainstOppositeFace(1);
    await snap('05-front-depth-limit');
    await p.mouse.up();assert.deepEqual(await verts(),coarse.shape,'release keeps the displayed limit pose');await undo(base);
    const fine=await pressAgainstOppositeFace(21);
    approx(fine.shape[4][2],coarse.shape[4][2],pixel*.5);
    await p.mouse.move(fine.x,fine.y-5);
    const reversed=await verts();
    approx(reversed[4][2]-fine.shape[4][2],5*pixel,pixel*.5);
    assert.doesNotMatch(await p.textContent('#status'),/limit/i);
    assert.equal(await p.locator('#transform-hud[data-limited]').count(),0);
    await p.mouse.move(fine.x,fine.y-overshoot,{steps:5});
    assert.deepEqual(await verts(),base,'an axis drag returns home after hitting a stop');
    await p.keyboard.press('Escape');await p.mouse.up();assert.deepEqual(await verts(),base);
    await start('Z');await p.mouse.up();await field.fill(String(-2*thickness));
    assert.equal(await field.getAttribute('aria-invalid'),'true');
    assert.ok(await p.locator('#transform-apply').isDisabled());
    await p.keyboard.press('Enter');assert.ok(await field.isVisible());
    await p.keyboard.press('Escape');assert.deepEqual(await verts(),base);
    const down=await start('Z');await p.mouse.move(down[0],down[1]-16,{steps:3});
    const angleCss=await p.locator('#transform-anchor').evaluate(el=>parseFloat(el.style.getPropertyValue('--angle')));
    approx(angleCss,-Math.PI/2);await snap('05-front-depth');await p.keyboard.press('Escape');await p.mouse.up();assert.deepEqual(await verts(),base);
    let dot=await start('X');await p.mouse.move(dot[0]+19,dot[1],{steps:3});
    await p.locator('#viewport').dispatchEvent('pointercancel',{pointerId:1});await p.mouse.up();assert.deepEqual(await verts(),base);
    // Chrome dispatches pen input with a different pointer ID and the same capture lifecycle.
    const cdp=await p.context().newCDPSession(p),pen=await grip('X');
    async function stylus(type,x,button,buttons){
      await cdp.send('Input.dispatchMouseEvent',{type,x,y:pen[1],button,buttons,pointerType:'pen',force:buttons?.55:0});
    }
    await stylus('mouseMoved',pen[0],'none',0);await stylus('mousePressed',pen[0],'left',1);
    // Button-up can carry one last position with no intervening move.
    await stylus('mouseMoved',pen[0]+15,'none',1);await stylus('mouseReleased',pen[0]+22,'left',0);
    checkMove(base,await verts(),[22*pixel,0,0]);await undo(base);
    // Lifting the pen while holding its side button ends the same drag.
    await stylus('mouseMoved',pen[0],'none',0);await stylus('mousePressed',pen[0],'left',1);
    await stylus('mouseMoved',pen[0]+15,'none',1);await stylus('mousePressed',pen[0]+15,'right',3);
    await stylus('mouseReleased',pen[0]+22,'left',2);
    assert.equal(await field.isVisible(),false);
    await stylus('mouseMoved',pen[0]+56,'none',2);await stylus('mouseReleased',pen[0]+56,'right',0);
    checkMove(base,await verts(),[22*pixel,0,0]);await undo(base);
    // The same ownership applies to direct surface grabs and middle-button orbit.
    await tool('select');
    const viewCenter=[boxView.x+boxView.width/2,boxView.y+boxView.height/2];
    for(const [owner,other] of [['left','middle'],['middle','left']]){
      await p.mouse.move(...viewCenter);await p.mouse.down({button:owner});
      await p.mouse.move(viewCenter[0]+18,viewCenter[1]);
      await p.mouse.down({button:other});await p.mouse.up({button:owner});
      assert.equal(await p.locator('#viewport').getAttribute('data-dragging'),null);
      const released=await verts();
      await p.mouse.move(viewCenter[0]+44,viewCenter[1]+12);await p.mouse.up({button:other});
      assert.deepEqual(await verts(),released);
      if(owner==='left'){assert.notDeepEqual(released,base);await undo(base);}
    }
    await p.getByRole('button',{name:'Front view',exact:true}).click();
    await tool('r');const edgeOnAngle=await drag('X',0,10);approx(edgeOnAngle,10/55*180/Math.PI);
    const edgeOn=await verts(),tilt=edgeOnAngle*Math.PI/180;
    for(let i=4;i<8;i++)approx(edgeOn[i][2],base[i][2]+base[i][1]*Math.sin(tilt));
    await undo(base);
    const ringRadius=55,fullTurn=2*Math.PI*ringRadius;
    async function rotateThroughFold(steps){
      const [x,y]=await start('X');
      await p.mouse.move(x,y-fullTurn,{steps});
      const angle=Number(await field.getAttribute('placeholder'));
      assert.ok(angle < -10 && angle > -180,'a complete turn must stop at the first cage fold, got '+angle);
      assert.equal(await p.locator('#transform-hud[data-limited]').count(),1);
      const shape=await verts();
      approx(shape[4][1],base[4][1]*Math.cos(angle*Math.PI/180));
      approx(shape[4][2],base[4][2]+base[4][1]*Math.sin(angle*Math.PI/180));
      return {angle,x,y:y-fullTurn};
    }
    const coarseTurn=await rotateThroughFold(1);
    await snap('05-front-rotation-limit');await p.mouse.up();await undo(base);
    const fineTurn=await rotateThroughFold(72);
    approx(fineTurn.angle,coarseTurn.angle,.5);
    await p.mouse.move(fineTurn.x,fineTurn.y+3);
    approx(Number(await field.getAttribute('placeholder')),fineTurn.angle+3/ringRadius*180/Math.PI,.15);
    assert.equal(await p.locator('#transform-hud[data-limited]').count(),0);
    await p.mouse.up();await undo(base);
    await tool('s');
    const [sx,sy]=await start('free');await p.mouse.move(sx-128,sy);
    const stoppedScale=Number(await field.getAttribute('placeholder'));
    assert.ok(stoppedScale>0&&stoppedScale<.2,'pointer scale stopped before crossing zero, got '+stoppedScale);
    assert.equal(await p.locator('#transform-hud[data-limited]').count(),1);
    await p.mouse.move(sx-124,sy);
    approx(Number(await field.getAttribute('placeholder')),stoppedScale+4/64);
    await p.mouse.move(sx,sy,{steps:6});
    assert.deepEqual(await verts(),base,'returning through a scale stop restores unit scale');
    await p.mouse.move(sx-20,sy);
    approx(Number(await field.getAttribute('placeholder')),1-20/64);
    await p.mouse.up();await undo(base);await tool('g');
    await start('X');await p.mouse.up();await p.locator('#transform-amount').fill('.125');await p.keyboard.press('Enter');
    checkMove(base,await verts(),[.125,0,0]);await undo(base);
    await p.keyboard.press('g');await p.keyboard.press('z');await p.keyboard.type('.15');await p.keyboard.press('Enter');
    checkMove(base,await verts(),[0,0,.15]);await undo(base);
    // A level 45-degree orbit projects +X and +Z onto the same screen ray.
    const viewRect=await viewport(),ox=viewRect.x+viewRect.width*.72,oy=viewRect.y+viewRect.height*.73;
    await p.mouse.move(ox,oy);await p.mouse.down({button:'middle'});
    await p.mouse.move(ox+87,oy,{steps:6});await p.mouse.up({button:'middle'});
    for(const kind of ['g','s']){
      await tool(kind);const x=await grip('X'),z=await grip('Z');
      assert.ok(Math.hypot(x[0]-z[0],x[1]-z[1])>24,'coincident projections need separately targetable grips');
      for(const axis of ['X','Z']){
        await start(axis);await p.keyboard.press('Escape');await p.mouse.up();
      }
    }
    await tool('r');
    const rim=await p.locator('[data-gizmo-handle=X] .gizmo-stroke:not(.gizmo-back)').evaluate(path=>{
      const p=path.getPointAtLength(path.getTotalLength()*.67).matrixTransform(path.getScreenCTM());
      return [p.x,p.y];
    });
    await p.mouse.move(...rim);await p.mouse.down();
    assert.equal(await p.locator('#transform-hud [aria-pressed=true]').innerText(),'X','a rear arc obscured the nearer X arc');
    await p.keyboard.press('Escape');await p.mouse.up();
    await p.mouse.move(...await grip('X'));
    assert.ok(await p.locator('[data-gizmo-handle=X] .gizmo-stroke:not(.gizmo-back)').evaluate(el=>parseFloat(getComputedStyle(el).strokeWidth)>3),
      'hovering the letter must highlight its rotation ring');
    // Select another face away from the handles, and check ordinary camera orbit with a tool active.
    await p.selectOption('#preset','curl');await p.selectOption('#material','1');await tool('r');await p.click('#on-surface');
    await snap('06-curl-rotate');
    await p.selectOption('#preset','box');await tool('select');await p.keyboard.press('Shift+e');
    assert.equal(await p.textContent('#cells'),'2 cells');
    await tool('g');const oblique=await viewport();
    const beforeGroup=await verts(),top=await p.textContent('#element');
    const chosen=await p.evaluate(()=>{
      const b=document.querySelector('#viewport').getBoundingClientRect();
      return {x:b.x+b.width/2,y:b.y+b.height/2,w:b.width,h:b.height};
    });
    // The upper-right wall is distinct from the selected tip of the extrusion.
    let found=false;
    await p.keyboard.down('Shift');
    for(const [ox,oy] of [[.14,0],[.08,-.06],[.03,-.11],[-.09,-.10]]){
      await p.mouse.click(chosen.x+ox*oblique.height,chosen.y+oy*oblique.height);
      if((await p.textContent('#element')).includes(' faces')){found=true;break;}
    }
    await p.keyboard.up('Shift');assert.ok(found,'expected multiple selected faces, started with '+top);
    const ids=await p.evaluate(()=>Array.from(document.querySelector('#element').textContent.matchAll(/\d+/g),m=>Number(m[0])));
    assert.ok(ids[0]>=2);
    const groupAmount=await drag('X',12,0),next=await verts();
    assert.ok(next.filter((v,i)=>Math.abs(v[0]-beforeGroup[i][0]-groupAmount)<3e-4).length>4);
    await undo(beforeGroup);await snap('07-group');
    await p.setViewportSize({width:512,height:720});await snap('08-compact');
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    assert.deepEqual(errors,[]);
    console.log('Passed chart anchoring, projected ring rotation, free and axis drags, scale, depth guides, pointer limits and reversal, pen input, cancellation, exact entry, group transforms and one-step undo.');
  }finally{await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1});
