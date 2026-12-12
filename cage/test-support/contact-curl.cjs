const assert=require('node:assert/strict');

// Evaluated in the editor page. Keep the source and camera identical when
// comparing surface color, brush ownership and cage selection at a self-contact.
function contactCurl(){
  const model=Cage.curl(),tip=Cage.topology(model).surface.find(f=>f.ci===model.cells.length-1&&f.fi===5);
  return {format:'esper.cage',version:1,model,mode:'face',selected:[tip.ids],active:0,
    workspace:{name:'Contact',preset:'curl',show:true,onSurface:true,grid:false,material:1,proportional:true,
      preserveVolume:true,falloffRadius:3.3,falloffMode:'surface',rotationPivot:[-1.28,-.76,.34],
      camera:{yaw:0,pitch:0,span:4.5,target:[-.1,.2,0]}}};
}
async function bendContact(page,doc,angle){
  const name='Bend '+angle+'.esper';
  await page.locator('#project-input').setInputFiles({name,mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))});
  await page.waitForFunction(n=>document.querySelector('#status').textContent==='Opened '+n+'.',name);
  await page.locator('#viewport').focus();
  await page.keyboard.press('r');await page.keyboard.press('z');
  await page.locator('#transform-amount').fill(String(angle));
  assert.equal(await page.getAttribute('#transform-amount','aria-invalid'),'false');
  await page.keyboard.press('Enter');
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  await page.waitForFunction(()=>{
    const c=document.querySelector('#solid'),v=document.querySelector('#viewport');
    return c.width===v.clientWidth&&c.height===v.clientHeight;
  });
}
module.exports={contactCurl,bendContact};
