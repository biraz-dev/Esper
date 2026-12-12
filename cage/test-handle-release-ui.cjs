// A fast pen flick can deliver the final position on pointerup, even when
// no move packet arrived between pressing and lifting.
const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require('playwright');

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
  try{
    const page=await browser.newPage({viewport:{width:1120,height:810}});
    const cdp=await page.context().newCDPSession(page),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
    const tools=[
      {button:'extrude',handle:'extrude-handle',field:'extrude-distance'},
      {button:'inset',handle:'inset-handle',field:'inset-amount'},
      {button:'split',handle:'loop-handle',field:'loop-position'},
    ];
    for(const {button,handle,field} of tools){
      async function flick(intermediate,held=false,pointerType='pen',secondaryCancel=false){
        await page.selectOption('#preset','box');
        if(button==='split')await page.click('#select-border');
        await page.click('#'+button);
        const grip=page.locator('#'+handle);
        await grip.waitFor({state:'visible'});
        const {x,y,dx,dy}=await grip.evaluate(el=>{
          const r=el.getBoundingClientRect(),angle=parseFloat(el.style.getPropertyValue('--angle'));
          return {x:r.left+r.width/2,y:r.top+r.height/2,dx:Math.cos(angle),dy:Math.sin(angle)};
        });
        const value=page.locator('#'+field),start=Number(await value.inputValue());
        const packet=(type,d,button,buttons)=>cdp.send('Input.dispatchMouseEvent',{type,pointerType,button,
          buttons,x:x+dx*d,y:y+dy*d,clickCount:type==='mouseMoved'?0:1});
        await packet('mousePressed',0,'left',1);
        if(secondaryCancel){
          await packet('mouseMoved',12,'none',1);
          assert.notEqual(Number(await value.inputValue()),start);
          await packet('mousePressed',12,'right',3);await packet('mouseReleased',16,'left',2);
          await packet('mouseReleased',28,'right',0);
          assert.equal(Number(await value.inputValue()),start,button+' restores the grip on a secondary cancel');
          return;
        }
        if(held)await packet('mousePressed',0,'middle',5);
        if(intermediate)await packet('mouseMoved',12,'none',held?5:1);
        await packet('mouseReleased',12,'left',held?4:0);
        const end=Number(await value.inputValue());
        assert.notEqual(end,start,button+' must use the release position');
        if(held){
          await packet('mouseMoved',28,'none',4);await packet('mouseReleased',28,'middle',0);
          assert.equal(Number(await value.inputValue()),end,button+' must finish on primary release');
        }
        return end;
      }
      const expected=await flick(true),actual=await flick(false);
      assert.equal(actual,expected,button+' agrees across input packet rates');
      for(const pointerType of ['pen','mouse'])assert.equal(await flick(false,true,pointerType),expected,
        button+' uses the primary release position with a second button held');
      await flick(false,false,'pen',true);
    }
    assert.deepEqual(errors,[]);
    console.log('Extrusion, inset and loop grips passed release-only travel and chorded pen/mouse releases, including secondary cancellation.');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
