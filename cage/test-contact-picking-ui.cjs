const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {pathToFileURL}=require('node:url'),{chromium}=require('playwright');
const {contactCurl,bendContact}=require('./test-support/contact-curl.cjs');
const sorted=ids=>ids.slice().sort((a,b)=>a-b);
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
  try{
    const page=await browser.newPage({viewport:{width:1320,height:840},deviceScaleFactor:1});
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    await page.goto(pathToFileURL(process.argv[2]||path.join(__dirname,'index.html')).href);
    await page.waitForSelector('#element:not(:empty)');
    const doc=await page.evaluate(contactCurl),view=page.locator('#viewport');
    async function save(){
      await page.click('#file-menu summary');
      const [download]=await Promise.all([page.waitForEvent('download'),page.click('#save-project')]);
      return JSON.parse(await fs.readFile(await download.path(),'utf8'));
    }
    async function sample(x,y,ids){
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      await page.waitForFunction(()=>{
        const solid=document.querySelector('#solid'),view=document.querySelector('#viewport');
        return solid.width===view.clientWidth&&solid.height===view.clientHeight;
      });
      const r=await view.boundingBox(),click=()=>page.mouse.click(r.x+x,r.y+y);
      await click();
      const before=await save();
      assert.deepEqual(before.selected.map(sorted),[ids],'visible face at '+[x,y]);
      await page.click('#relax-brush');await page.selectOption('#brush-kind','inflate');
      await page.locator('#brush-radius-number').fill('16');await page.keyboard.press('Enter');
      await click();await page.click('#relax-done');
      const after=await save(),changed=after.model.verts.flatMap((p,i)=>
        p.some((v,k)=>v!==before.model.verts[i][k])?[i]:[]);
      assert.ok(changed.length&&changed.every(i=>ids.includes(i)),'Inflate moved '+changed+' at '+[x,y]);
      await view.focus();await page.keyboard.press('Control+z');
      assert.deepEqual((await save()).model,before.model,'Undo restores the starting skin');
    }
    // Two exposed receiving faces and the rounded fillet where neither
    // underlying sheet alone reaches the actual SDF hit.
    for(const [angle,samples] of [
      [-77,[[516,539,[4,6,8,10]],[548,459,[6,7,10,11]],[509,532,[4,6,8,10]],[576,447,[10,11,14,15]]]],
      [-87,[[519,551,[34,35,38,39]],[538.31,542.43,[33,35,37,39]]]],
      [-96,[[580.31,446.43,[30,31,34,35]]]],
      [-101,[[486,566,[36,37,38,39]],[500,572,[34,35,38,39]]]],
    ]){
      await bendContact(page,doc,angle);await page.uncheck('#proportional');await page.click('[data-tool="select"]');
      for(const point of samples)await sample(...point);
    }
    assert.deepEqual(errors,[]);
    console.log('Exposed shank, blended waist and emerging tip retained the correct face and brush controls.');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
