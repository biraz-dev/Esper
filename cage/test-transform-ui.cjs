// Run after building, with Playwright available. Optional HTML and screenshot paths.
const assert=require('node:assert/strict'),path=require('node:path');
const {pathToFileURL}=require('node:url'),{chromium}=require('playwright');
async function main(){
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox','--disable-gpu']});
  try{
    const p=await browser.newPage({viewport:{width:1080,height:765}}),errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    await p.goto(pathToFileURL(process.argv[2]||path.join(__dirname,'index.html')).href);
    await p.waitForSelector('#element:not(:empty)');
    // Observe accepted cage packs at the normal model/renderer boundary.
    await p.evaluate(()=>{const original=Cage.pack;Cage.pack=m=>{
      const packed=original(m);window.testVertices=structuredClone(m.verts);return packed;
    };});
    const vertices=()=>p.evaluate(()=>window.testVertices),cells=()=>p.textContent('#cells');
    const key=k=>p.keyboard.press(k),hud=p.locator('#transform-hud'),field=p.locator('#transform-amount');
    const approx=(a,b)=>assert.ok(Math.abs(a-b)<2e-6,a+' differs from '+b);
    async function reset(){await p.selectOption('#preset','curl');await p.selectOption('#preset','box');await p.locator('#fit').focus();}
    async function op(which,axis,num){
      await key(which);if(axis)await key(axis);assert.ok(await hud.isVisible());
      await p.keyboard.type(String(num));await key('Enter');assert.equal(await hud.isVisible(),false);
    }
    await reset();
    const base=await vertices();
    await op('g','z',.31);
    let v=await vertices();for(let i=0;i<8;i++)for(let j=0;j<3;j++)approx(v[i][j],base[i][j]+(i>=4&&j===2?.31:0));
    await p.click('#undo');assert.deepEqual(await vertices(),base);
    await op('g','x',.000000021);
    v=await vertices();
    for(let i=0;i<8;i++)for(let j=0;j<3;j++){
      assert.equal(v[i][j],base[i][j]+(i>=4&&j===0?.000000021:0),'typed move keeps f64 control precision');
    }
    await p.click('#undo');assert.deepEqual(await vertices(),base);
    await op('r','z',-30);
    v=await vertices();for(let i=4;i<8;i++){
      const a=-Math.PI/6,[x,y,z]=base[i];
      approx(v[i][0],x*Math.cos(a)-y*Math.sin(a));approx(v[i][1],x*Math.sin(a)+y*Math.cos(a));approx(v[i][2],z);
    }
    await p.click('#undo');assert.deepEqual(await vertices(),base);
    await op('s','x',1.25);
    v=await vertices();for(let i=0;i<8;i++)for(let j=0;j<3;j++)approx(v[i][j],base[i][j]*(i>=4&&j===0?1.25:1));
    await p.click('#undo');assert.deepEqual(await vertices(),base);
    await p.check('#drag-limits');
    await key('g');await key('z');await p.keyboard.type('-10');
    assert.equal(await field.getAttribute('aria-invalid'),'true');await key('Enter');assert.ok(await hud.isVisible());
    await key('Escape');assert.deepEqual(await vertices(),base);
    await key('s');await field.fill('1..3');assert.equal(await field.getAttribute('aria-invalid'),'true');
    await field.fill('1e999');assert.equal(await field.getAttribute('aria-invalid'),'true');
    await field.fill('0');assert.equal(await field.getAttribute('aria-invalid'),'true');
    await key('Escape');assert.deepEqual(await vertices(),base);
    await key('r');await key('y');await p.keyboard.type('15');
    if(process.argv[3])await p.screenshot({path:process.argv[3]});
    await key('Control+z');assert.equal(await hud.isVisible(),false);assert.deepEqual(await vertices(),base);
    await p.click('#on-surface');
    const pt=await p.locator('#viewport').evaluate(el=>{
      const r=el.getBoundingClientRect(),k=r.height/3.4;
      return [r.x+r.width/2-k*.72*Math.sin(.55),r.y+r.height/2+k*.72*Math.cos(.55)*Math.sin(.32)];
    });
    async function drag(){
      await p.mouse.move(...pt);await p.mouse.down();await p.mouse.move(pt[0]+20,pt[1]+12,{steps:5});
      assert.notDeepEqual(await vertices(),base);
    }
    for(const stop of ['Escape','pointercancel','Control+z']){
      await drag();
      if(stop==='pointercancel')await p.locator('#viewport').dispatchEvent('pointercancel',{pointerId:1});
      else await key(stop);
      await p.mouse.move(pt[0]+38,pt[1]+19);await p.mouse.up();
      assert.deepEqual(await vertices(),base);assert.equal(await cells(),'1 cell');
    }
    await key('Shift+e');assert.equal(await cells(),'2 cells');
    await p.evaluate(()=>{for(let i=0;i<5;i++)window.dispatchEvent(new KeyboardEvent('keydown',{key:'e',shiftKey:true,repeat:true,bubbles:true}));});
    assert.equal(await cells(),'2 cells');await p.click('#undo');assert.deepEqual(await vertices(),base);
    await drag();await p.selectOption('#preset','curl');await p.mouse.move(pt[0]+40,pt[1]+25);await p.mouse.up();
    assert.equal(await cells(),'9 cells');assert.equal((await vertices()).length,40);
    assert.deepEqual(errors,[]);
    console.log('Passed precision transforms, negative rotation, invalid numerics, fold rejection, gesture rollback, preset interruption and key repeat.');
  }finally{await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
