const assert=require('node:assert/strict'),path=require('node:path');
const {pathToFileURL}=require('node:url'),{chromium}=require('playwright');
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
  try{
    const page=await browser.newPage({viewport:{width:1000,height:760}}),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
    const menu=page.locator('#history-menu'),trigger=page.locator('#history-menu-button');
    async function jump(i){await trigger.click();await menu.locator('[data-step="'+i+'"]').click();}
    const status=()=>page.locator('#cells').innerText();
    const selected=()=>page.locator('#element').innerText();
    await page.selectOption('#preset','box');await page.click('#inset');
    const cap=await selected();
    await page.keyboard.press('g');await page.keyboard.press('z');await page.keyboard.type('.33');await page.keyboard.press('Enter');
    await page.click('#extrude');assert.equal(await status(),'7 cells');
    const extended=await selected();
    await page.selectOption('#material','2');await page.selectOption('#preset','curl');await page.selectOption('#material','1');
    await trigger.click();
    assert.deepEqual(await menu.locator('button').allTextContents(),['Starting state','Load rounded box','Inset face','Move face','Extrude face','Load curled tentacle']);
    assert.equal(await menu.locator('[aria-current]').textContent(),'Load curled tentacle');
    await page.keyboard.press('Escape');assert.ok(await menu.isHidden());
    await jump(2);
    assert.equal(await status(),'6 cells');assert.equal(await selected(),cap);
    assert.equal(await page.inputValue('#material'),'2');
    assert.equal(await page.locator('#undo').getAttribute('title'),'Undo Inset face');
    await jump(4);assert.equal(await status(),'7 cells');assert.equal(await selected(),extended);
    await jump(5);assert.equal(await status(),'9 cells');assert.equal(await page.inputValue('#material'),'1');
    await jump(1);assert.equal(await status(),'1 cell');
    await page.click('#extrude');assert.equal(await status(),'2 cells');assert.ok(await page.isDisabled('#redo'));
    await trigger.click();assert.equal(await menu.locator('button').count(),3);
    await page.keyboard.press('Home');await page.keyboard.press('Enter');assert.equal(await status(),'9 cells');
    // Fill more than the retained undo depth using an ordinary inspector
    // control. A timeline position remains meaningful after old edits roll off.
    await page.selectOption('#preset','box');
    const blend=page.locator('#blend'),initialBlend=await blend.inputValue();
    await blend.focus();await page.keyboard.press('ArrowRight');
    const adjustedBlend=await blend.inputValue();
    assert.notEqual(adjustedBlend,initialBlend);
    await page.keyboard.press('Control+z');
    assert.equal(await blend.inputValue(),initialBlend,'Undo immediately after a slider change');
    await page.keyboard.press('Control+Shift+z');
    assert.equal(await blend.inputValue(),adjustedBlend,'Redo while the slider keeps focus');
    await page.locator('#blend').evaluate(el=>{
      for(let i=0;i<50;i++){
        el.value=String(.10+i*.01);
        el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));
      }
    });
    await page.setViewportSize({width:320,height:710});await trigger.click();
    assert.equal(await menu.locator('button').count(),46);assert.equal(await menu.locator('button').first().innerText(),'Earlier state');
    const rect=await menu.boundingBox();assert.ok(rect.x>=0&&rect.x+rect.width<=320);
    await page.keyboard.press('Home');await page.keyboard.press('Enter');assert.ok(await page.isDisabled('#undo'));
    await jump(45);assert.equal(await page.inputValue('#blend'),'0.59');
    // Restoring the single box removes every inset cap vertex. A stationary
    // pointer must drop its old hover before the outer cage repaints.
    await page.setViewportSize({width:1130,height:790});
    await page.selectOption('#preset','box');
    await page.click('[aria-label="Front view"]');
    await page.click('#on-surface');await page.click('#inset');
    const view=page.locator('#viewport'),bounds=await view.boundingBox();
    await view.focus();
    await page.mouse.move(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
    assert.equal(await view.getAttribute('data-handle'),'true');
    await page.keyboard.press('Control+z');
    assert.equal(await status(),'1 cell');
    await page.waitForFunction(()=>document.querySelector('#solid').width===document.querySelector('#viewport').clientWidth);
    assert.deepEqual(errors,[],'undo over a removed face must render completely');
    console.log('Labeled undo, multi-step history, document and material boundaries, redo branching, retained depth, keyboard and compact timeline passed.');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
