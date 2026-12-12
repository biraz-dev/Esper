const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require('playwright');

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
  try{
    const page=await browser.newPage({viewport:{width:1120,height:760}});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.addInitScript(()=>{
      const instantiate=WebAssembly.instantiate.bind(WebAssembly);
      window.discProbes=0;
      WebAssembly.instantiate=async(...args)=>{
        const result=await instantiate(...args);
        if(!result.instance)return result;
        const exports={...result.instance.exports},field=exports.field;
        exports.field=(...point)=>{window.discProbes++;return field(...point);};
        return {...result,instance:{exports}};
      };
    });
    await page.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
    await page.waitForSelector('#element:not(:empty)');
    await page.selectOption('#preset','box');
    await page.click('#relax-brush');
    await page.waitForFunction(()=>document.querySelector('#solid').width===document.querySelector('#viewport').clientWidth);
    const result=await page.evaluate(async()=>{
      const view=document.querySelector('#viewport'),ring=document.querySelector('#relax-ring');
      const rect=view.getBoundingClientRect(),x=Math.floor(rect.width/2),y=Math.floor(rect.height/2);
      const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
      function move(dx){
        view.dispatchEvent(new PointerEvent('pointermove',{pointerId:1,pointerType:'pen',bubbles:true,
          clientX:rect.left+x+dx,clientY:rect.top+y}));
      }
      await frame();
      window.discProbes=0;
      move(-16);
      const initial=ring.dataset.state;
      for(let i=1;i<=96;i++)move(-16+i/3);
      await frame();
      const final=ring.getBoundingClientRect(),probes=window.discProbes;
      const dx=final.x+final.width/2-(rect.left+x+16),dy=final.y+final.height/2-(rect.top+y);
      const radius=document.querySelector('#relax-radius');
      const aspect=()=>parseFloat(ring.style.height)/parseFloat(ring.style.width);
      const oldAspect=aspect(),start=radius.valueAsNumber;
      for(let i=0;i<80;i++)view.dispatchEvent(new WheelEvent('wheel',
        {shiftKey:true,deltaY:-1,bubbles:true,cancelable:true}));
      const size={expected:Math.round(start*Math.exp(.16)),value:radius.valueAsNumber,
        diameter:parseFloat(ring.style.width),aspectDrift:Math.abs(oldAspect-aspect()),
        probes:window.discProbes-probes};
      move(0);move(1);
      view.dispatchEvent(new PointerEvent('pointerleave',{pointerId:1,pointerType:'pen'}));
      await frame();
      return {initial,probes,dx,dy,size,hidden:ring.hidden};
    });
    assert.equal(result.initial,'ready','the initial hit appears during dispatch');
    assert.ok(Math.hypot(result.dx,result.dy)<1,'the cursor reaches the newest sample by the next frame');
    assert.ok(result.hidden,'leaving the viewport invalidates a pending cursor update');
    assert.equal(result.size.value,result.size.expected,'fractional scroll accumulates before rounding');
    assert.equal(result.size.diameter,result.size.value*2);
    assert.ok(result.size.aspectDrift<.00001,'sizing preserves the projected disc');
    assert.equal(result.size.probes,0,'resizing the stationary brush reuses its surface normal');
    console.log('SDF field samples across 97 pen hover packets:',result.probes);
    assert.ok(result.probes>0&&result.probes<=12,'at most the first and final disc need field samples');
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
