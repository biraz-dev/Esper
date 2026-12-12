// Run against the built offline editor with Playwright. An optional directory
// receives identical studio views of the same rotation, one for each setting.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {chromium} = require('playwright');

function limb() {
  const verts = Array.from({length:20}, (_,i) => [
    i & 1 ? .56 : -.56, (i >> 2) - 2, i & 2 ? .56 : -.56,
  ]);
  const cells = Array.from({length:4}, (_,ring) => Array.from({length:8}, (_,i) =>
    4*(ring + (i >> 1 & 1)) + (i & 1) + 2*(i >> 2)));
  return {format:'esper.cage', version:1, mode:'face', selected:[[16,18,19,17]], active:0,
    model:{verts,cells,blend:.24,creases:{}},
    workspace:{name:'Limb', preset:'box', show:true, onSurface:false, material:1, grid:false,
      proportional:true, falloffMode:'surface', falloffRadius:2,
      camera:{yaw:.27,pitch:.12,target:[0,0,0],span:4.9}}};
}

// Two Gauss samples on each parameter axis integrate the determinant of the
// trilinear cell exactly, including when its faces have become non-planar.
function cellVolume(points) {
  const samples = [-1,1].map(s => (1+s/Math.sqrt(3))/2);
  let volume = 0;
  for (const u of samples) for (const v of samples) for (const w of samples) {
    const jacobian = [[0,0,0],[0,0,0],[0,0,0]];
    const uvw = [u,v,w];
    for (let i=0; i<8; i++) for (let axis=0; axis<3; axis++) {
      let gradient = i & (1<<axis) ? 1 : -1;
      for (let k=0; k<3; k++) if (k!==axis) gradient *= i & (1<<k) ? uvw[k] : 1-uvw[k];
      points[i].forEach((coordinate,k) => {jacobian[axis][k] += gradient*coordinate;});
    }
    const [[a,b,c],[d,e,f],[g,h,i]] = jacobian;
    volume += (a*(e*i-f*h)+b*(f*g-d*i)+c*(d*h-e*g))/8;
  }
  return volume;
}

function errorPerCell(rest, edited) {
  return rest.cells.map(cell => {
    const before = cellVolume(cell.map(i => rest.verts[i]));
    const after = cellVolume(cell.map(i => edited.verts[i]));
    assert.ok(before>0 && after>0,'cell stays oriented');
    return Math.abs(1-after/before);
  });
}

async function main() {
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN});
  try {
    const page = await browser.newPage({viewport:{width:1120,height:800}});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
    await page.waitForSelector('#element:not(:empty)');
    const view = page.locator('#viewport'), toggle = page.locator('#preserve-volume');
    const amount = page.locator('#transform-amount'), hud = page.locator('#transform-hud');
    let serial = 0;
    async function open(doc) {
      const name = 'Limb-'+(++serial)+'.esper';
      await page.locator('#project-input').setInputFiles({name,mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))});
      await page.waitForFunction(name=>document.querySelector('#status').textContent==='Opened '+name+'.',name);
      await view.focus();
    }
    async function saved() {
      await page.click('#file-menu summary');
      const [file] = await Promise.all([page.waitForEvent('download'),page.click('#save-project')]);
      return JSON.parse(await fs.readFile(await file.path(),'utf8'));
    }
    async function transform(tool,axis,value,commit=true) {
      await view.focus(); await page.keyboard.press(tool);
      if (axis) await page.keyboard.press(axis);
      await amount.fill(String(value));
      assert.equal(await amount.getAttribute('aria-invalid'),'false',await page.textContent('#status'));
      await page.keyboard.press(commit?'Enter':'Escape');
      assert.equal(await hud.isVisible(),false);
    }
    const rest = limb();
    async function compare(tool,axis,value) {
      const runs = [];
      for (const preserve of [false,true]) {
        await open(rest); await toggle.setChecked(preserve);
        await transform(tool,axis,value); runs.push(await saved());
      }
      return runs;
    }
    function verifyEndpoints(a,b) {
      assert.deepEqual(a.model.verts.slice(0,8),rest.model.verts.slice(0,8));
      assert.deepEqual(b.model.verts.slice(0,8),rest.model.verts.slice(0,8));
      assert.deepEqual(b.model.verts.slice(16),a.model.verts.slice(16),'full-weight cap follows the exact gesture');
      assert.deepEqual(a.selected,b.selected);
    }
    function verifyImprovement(a,b,label) {
      verifyEndpoints(a,b);
      const off = errorPerCell(rest.model,a.model), on = errorPerCell(rest.model,b.model);
      assert.ok(Math.max(...off)>.005,label+' needs measurable baseline volume change');
      assert.ok(Math.max(...on)<Math.max(...off)*.75,label+' '+JSON.stringify({off,on}));
      console.log(label+' worst cell volume error '+(100*Math.max(...off)).toFixed(3)+'% → '+(100*Math.max(...on)).toFixed(3)+'%');
    }
    await open(rest); assert.equal(await toggle.isChecked(),false,'older project defaults off');
    const [plain,corrected] = await compare('r','y',100);
    verifyImprovement(plain,corrected,'100° twist');
    await page.click('#undo'); assert.deepEqual((await saved()).model.verts,rest.model.verts);
    await page.click('#redo'); assert.deepEqual((await saved()).model.verts,corrected.model.verts);
    await open(corrected); assert.ok(await toggle.isChecked(),'preference survives project reload');
    await view.focus(); await page.keyboard.press('r'); await page.keyboard.press('y');
    assert.ok(await toggle.isDisabled(),'gesture captures the setting until completion');
    await amount.fill('-15'); await page.keyboard.press('Escape');
    assert.deepEqual((await saved()).model.verts,corrected.model.verts);
    async function capturePair(off,on,prefix='') {
      if (!process.argv[2]) return;
      await fs.mkdir(process.argv[2],{recursive:true});
      for (const [name,doc] of [['regular',off],['preserved',on]]) {
        const studio = structuredClone(doc);
        Object.assign(studio.workspace,{proportional:false,show:false,onSurface:true});
        await open(studio);
        await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
        await page.waitForFunction(()=>document.querySelector('#solid').width===document.querySelector('#viewport').clientWidth);
        await view.screenshot({path:path.join(process.argv[2],prefix+name+'.png')});
      }
    }
    await capturePair(plain,corrected);
    const [bend,keptBend] = await compare('r','z',80);
    verifyImprovement(bend,keptBend,'80° bend');
    await capturePair(bend,keptBend,'bend-');
    const [move,keptMove] = await compare('g','y',.65);
    verifyImprovement(move,keptMove,'Axial pull');
    const [scale,keptScale] = await compare('s','x',1.35);
    verifyImprovement(scale,keptScale,'Single-axis scale');
    for (let i=0; i<scale.model.verts.length; i++)
      assert.ok(Math.abs(scale.model.verts[i][0]-keptScale.model.verts[i][0])<1e-10,'authored scale axis');
    const [plane,keptPlane] = await compare('s','Shift+z',1.15);
    verifyImprovement(plane,keptPlane,'Plane scale');
    for (let i=0; i<plane.model.verts.length; i++)
      assert.deepEqual(keptPlane.model.verts[i].slice(0,2),plane.model.verts[i].slice(0,2),'authored scale plane');
    const [uniform,keptUniform] = await compare('s',null,1.16);
    assert.deepEqual(keptUniform.model.verts,uniform.model.verts,'uniform scale retains the requested size');
    await open(rest); await toggle.check(); await view.focus();
    await page.keyboard.press('r'); await page.keyboard.press('y'); await amount.fill('48');
    const bounds = await view.boundingBox();
    await page.mouse.move(bounds.x+bounds.width*.8,bounds.y+bounds.height*.6);
    await page.mouse.wheel(0,-160);
    await page.waitForFunction(()=>Number(document.querySelector('#falloff-radius').value)>2.1);
    await page.keyboard.press('Enter');
    const resized = await saved();
    const resizedRest = structuredClone(rest);
    Object.assign(resizedRest.workspace,{preserveVolume:true,falloffRadius:resized.workspace.falloffRadius});
    await open(resizedRest); await transform('r','y',48);
    assert.deepEqual((await saved()).model.verts,resized.model.verts,'resizing falloff rebuilds from the gesture rest pose');
    // A real control drag uses the pointer direction in the image plane.
    // Drag the frontmost tip corner up to stretch the transition ring.
    const vertex = structuredClone(rest); vertex.mode='vertex'; vertex.selected=[[19]];
    vertex.workspace.falloffMode='volume'; vertex.workspace.falloffRadius=2.4;
    const dragged = [];
    for (const preserve of [false,true]) {
      await open(vertex); await toggle.setChecked(preserve);
      const r = await view.boundingBox(), {yaw,pitch,span} = vertex.workspace.camera;
      const [x,y,z] = vertex.model.verts[19], k=r.height/span;
      const px=r.x+r.width/2+k*(x*Math.cos(yaw)-z*Math.sin(yaw));
      const py=r.y+r.height/2-k*(y*Math.cos(pitch)-Math.sin(pitch)*(x*Math.sin(yaw)+z*Math.cos(yaw)));
      await page.mouse.move(px,py); await page.mouse.down(); await page.mouse.move(px,py-35,{steps:5}); await page.mouse.up();
      dragged.push(await saved()); await page.click('#undo');
      assert.deepEqual((await saved()).model.verts,rest.model.verts);
    }
    const [lo,hi] = dragged;
    assert.deepEqual(lo.model.verts[19],hi.model.verts[19]);
    assert.ok(lo.model.verts[19][1]>rest.model.verts[19][1]+.1);
    assert.deepEqual(hi.model.verts.slice(0,4),rest.model.verts.slice(0,4),'zero-weight base remains pinned');
    const before = Math.max(...errorPerCell(rest.model,lo.model));
    const after = Math.max(...errorPerCell(rest.model,hi.model));
    assert.ok(after<before*.75,'direct drag corrects the rendered and saved model');
    assert.deepEqual(errors,[]);
    console.log('Preserve Volume passed browser checks for rotate, translate, scale, direct drag, history, preview cancellation and project reload.');
  } finally {await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
