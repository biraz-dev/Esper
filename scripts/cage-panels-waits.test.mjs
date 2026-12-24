import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import ts from 'typescript';
import { load } from './load-typescript.mjs';

// Make Panels (main-make.ts makePanels, as the page runs it, its field and pieces worked out as the helper workers work
// them) beside a Cage whose newest grid is still to come. It cut the grid the Cage showed as each job began, and left a
// Cage still being made out of the form, unsaid (the final review of 22 December). Now it waits for the Cages its form
// takes in, as Export STL waits ("Make Panels · Waiting for Cage 1's form · Escape cancels"), Escape stopping the wait;
// its search for the pieces and every piece then take one grid of each Cage, though a newer one comes meanwhile
// (cage-volumes.ts holdCageGrids); a Cage the cage helper could not make just now is cut as drawn, and the line says so.
//
// Seen failing before the change: the older grid cut at once, unsaid; a Cage still being made left out ("No SDF form to
// cut"); the jobs after a newer grid came carrying it. Wrong cures, each failing here: the wait alone, nothing held (the
// pieces of two grids); the hold alone, no wait (the older grid held and cut); the Cages worked out from the form's
// shapes on show, as its targets are (a Cage still being made is not on show, so it is not waited for).
//
// Added after the fifth round's check (22 December): a row clicked in the Scene list while it waits stops it ("Make
// Panels cancelled · The selection changed while it waited · the form is as it was"). The check's wrong cure, the look
// at the selection after the wait taken away, passed every test here, and fails this one: the whole scene's form was
// cut where Cage 1 alone had been selected. The Escape case is bounded, so that a wait Escape does not stop fails in
// words.
const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build');
const { cageForm } = await load('cage-forms');
const { newCageMesh, setCageDetail, cageDetailOf } = await load('cage-record');
const cageVolumes = await load('cage-volumes');
const { setCageGridMaker, clearCageGrids, cagesSettled, cageShown, cageHelperTrouble, cageDetailChanged } = cageVolumes;
const visibility = await load('object-visibility');
const { applyObjectVisibility, isObjectHidden } = visibility;
const panelCuts = await load('panel-cuts');
const { isPanelNull, normalizePanelSDF, sdfShells, sdfAssemblies } = await load('sdf-scope');
const { isSDF, normalizeSDF, meshSDFAsync, sdfBentWhole, sdfFieldAt, sdfFieldAtAsync, sdfSeed, sdfSolidBounds } = await load('sdf');
const { bakeSDFPiece } = await load('sdf-slice');
const { executeSDFJob } = await load('sdf-job-executor');
const { needsVolumeCPU } = await load('sdf-job');
const { withDescendants, parentOf } = await load('hierarchy');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const { executeFieldJob, executeVolumeJob } = await load('volume');
const bytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
const wasm = (await WebAssembly.instantiate(bytes)).instance.exports;
const kernel = createVolumeKernel(await instantiateVolumeKernel(bytes));
const builder = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab());
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve)); };
/** Whether `work` ends within `ms`: 'ended', or 'still waiting', so that a wait nothing stops fails with words (awaited,
 * it would hang the suite). */
const ends = (work, ms = 5000) => {
  let timer;
  return Promise.race([work.then(() => 'ended'), new Promise(resolve => { timer = setTimeout(() => resolve('still waiting'), ms); })]).finally(() => clearTimeout(timer));
};
const makeSource = readFileSync(new URL('../src/main-make.ts', import.meta.url), 'utf8');
const start = makeSource.indexOf('  // Make Panels: the form cut along every Panel cut'), end = makeSource.indexOf('  // Make blocks (docs/matrix-blocks.md', start);
assert.ok(start >= 0 && end > start, 'main-make.ts still holds Make Panels before Make blocks');
// (With what main-make.ts's factory hands main.ts for the Escape, which calls it: main-arrange.ts.)
const makePanelsJS = ts.transpileModule(`${makeSource.slice(start, end)}\nconst getStopPanels = () => stopPanels;`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

/** A Cage named `name` at the middle, Blend 0: the Rounded box, 30 mm across. */
function cage(name) {
  const mesh = newCageMesh(structuredClone(cageForm('box')), new THREE.MeshMatcapMaterial(), 'white');
  mesh.userData.parentId = null; mesh.userData.sdf.blend = 0; mesh.name = name; mesh.updateMatrixWorld();
  return mesh;
}
/** A Panel cut with butt joints, level, through y 2 mm (keys are for forms of plain shapes alone). */
function panelCut() {
  const mesh = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial());
  mesh.name = 'Panel Cut 1'; mesh.userData = { kind: 'null', parentId: null, sdf: normalizePanelSDF({ operation: 'panel', joint: 'butt' }) };
  mesh.position.y = 2; mesh.updateMatrixWorld(true);
  return mesh;
}
/** `mesh`'s points on its +x side moved 10 mm further along x, as a drag leaves its record. */
const moved = mesh => {
  const record = mesh.userData.cage;
  mesh.userData.cage = { ...record, verts: record.verts.map(point => point[0] > 0 ? [point[0] + .4, point[1], point[2]] : point), freeform: true };
};
/** The cage helper making grids, its settled ones held until `open()`; in `trouble`, failing every grid as the helper's
 * trouble. */
function gated() {
  let open; const gate = new Promise(resolve => { open = resolve; });
  const helper = { trouble: false, open: () => open() };
  helper.maker = { build: (model, pixel = 0, ask) => helper.trouble ? Promise.reject(cageHelperTrouble('The cage helper stopped.'))
    : pixel > 0 ? builder.build(model, pixel, ask) : gate.then(() => builder.build(model, pixel, ask)) };
  return helper;
}
/** The Cage grids a job carries (its shapes', the field's or a piece's). */
const gridsOf = job => job.objects.map(entry => entry.volume?.source?.key).filter(Boolean);

/** Make Panels pressed on the page, `objects` the scene, `selected` selected (by default nothing): what it said
 * (`lines`), the grids each job carried that carried any (`grids`), the panels it made (`made`), Escape (`escape`, as
 * main-arrange.ts calls the stop main-make.ts hands it), the selection changed meanwhile (`choose`), and its end
 * (`done`). `during(job)`: asked of each job carrying a Cage before it runs. */
function pressed(objects, during = async () => {}, selected = []) {
  applyObjectVisibility(objects);
  const lines = [], grids = [], made = [];
  let chosen = [...selected];
  const sdfWorker = {
    async run(job, key) {
      const keys = gridsOf(job);
      if (keys.length) { grids.push(keys); await during(grids.length); }
      if (job.field) return executeFieldJob(wasm, kernel, job);
      return needsVolumeCPU(job) ? executeVolumeJob(wasm, kernel, job) : executeSDFJob(wasm, job);
    },
    cancel() {},
  };
  const cuttingSDFs = () => {
    const models = objects.filter(isSDF), held = sdfAssemblies(models, objects);
    return new Set(models.filter(mesh => (normalizeSDF(mesh.userData.sdf).operation !== 'union' || held.has(mesh)) && !isObjectHidden(mesh, objects)));
  };
  const scope = { ...cageVolumes, ...visibility, ...panelCuts, THREE, objects, report: line => lines.push(line), isInteracting: () => false, getSelected: () => chosen,
    isPanelNull, isSDF, withDescendants, parentOf, cuttingSDFs, sdfBentWhole, sdfFieldAt, wasm, normalizePanelSDF, sdfFieldAtAsync, sdfWorker,
    sdf: { meshing: { resolution: 1, decimation: 0 } }, workplane: { cancel() {} }, finishDrawing() {}, setSceneBusy() {}, sdfSolidBounds, sdfShells, meshSDFAsync,
    bakeSDFPiece, setWireDisplay() {}, arrivingWire() {}, beginEdit() {}, selection: { select() {} }, setObjectsHidden() {},
    registerObject: (mesh, _, name) => { mesh.name = name; made.push(mesh); }, updateObjectCount() {}, modifiers: { update() {} }, commitEdit() {} };
  const names = Object.keys(scope).filter(name => /^[A-Za-z_$][\w$]*$/.test(name));
  const page = new Function(...names, `${makePanelsJS}\nreturn { makePanels, getStopPanels };`)(...names.map(name => scope[name]));
  return { lines, grids, made, done: page.makePanels(), escape: () => page.getStopPanels()?.(), choose: next => { chosen = [...next]; } };
}
const panelled = 'Make Panels · 2 panels, spread a little apart · the form and its cuts are hidden; Undo brings them back · Mesh Master each panel before printing';

/** Cage 1 at the middle, its grid made and shown, and Panel Cut 1 across it; the cage helper from now on `helper`'s. */
async function scene(helper) {
  clearCageGrids(); setCageGridMaker(builder);
  const one = cage('Cage 1'), objects = [one, panelCut()];
  await cagesSettled([one]); cageShown(one);
  setCageGridMaker(helper.maker);
  return { one, objects, before: cageShown(one).key };
}

test('Make Panels pressed while a moved Cage\'s newest grid is still to come waits for it, says so, and cuts that grid; Escape stops the wait, and so does a row clicked meanwhile', async () => {
  {
    const helper = gated(), { one, objects, before } = await scene(helper);
    moved(one);
    const press = pressed(objects);
    try {
      await flush();
      assert.equal(press.lines.at(-1), 'Make Panels · Waiting for Cage 1\'s form · Escape cancels');
      assert.equal(press.grids.length, 0, 'nothing is worked out while it waits');
    } finally { helper.open(); await press.done; }
    assert.equal(press.lines.at(-1), panelled);
    const newest = cageShown(one).key;
    assert.notEqual(newest, before);
    assert.ok(press.grids.length > 2 && press.grids.every(keys => keys.length === 1 && keys[0] === newest), 'the search and both pieces from the newest grid');
  }
  {
    const helper = gated(), { one, objects } = await scene(helper);
    moved(one);
    const press = pressed(objects);
    try {
      await flush();
      press.escape();
      assert.equal(await ends(press.done), 'ended', 'Escape ends the wait');
    } finally { helper.open(); await press.done; }
    assert.equal(press.lines.at(-1), 'Make Panels cancelled · the form is as it was');
    assert.equal(press.grids.length + press.made.length, 0, 'nothing worked out, nothing made');
  }
  // The selection changed while it waited (the Scene list takes clicks while the scene is held): Cage 1 selected at
  // the press, and a click on nothing meanwhile, which would have it cut the whole scene's form. Nothing is cut.
  {
    const helper = gated(), { one, objects } = await scene(helper);
    moved(one);
    const press = pressed(objects, undefined, [one]);
    try {
      await flush();
      assert.equal(press.lines.at(-1), 'Make Panels · Waiting for Cage 1\'s form · Escape cancels');
      press.choose([]);
    } finally { helper.open(); await press.done; }
    assert.equal(press.lines.at(-1), 'Make Panels cancelled · The selection changed while it waited · the form is as it was');
    assert.equal(press.grids.length + press.made.length, 0, 'nothing worked out, nothing made');
  }
});

test('Make Panels waits for a new Cage\'s first grid, and cuts it: it was left out of the form, unsaid', async () => {
  clearCageGrids();
  const helper = gated(); setCageGridMaker(helper.maker);
  const one = cage('Cage 1'), objects = [one, panelCut()];
  const press = pressed(objects);
  try {
    await flush();
    assert.equal(press.lines.at(-1), 'Make Panels · Waiting for Cage 1\'s form · Escape cancels');
  } finally { helper.open(); await press.done; }
  assert.equal(press.lines.at(-1), panelled);
  assert.equal(press.made.length, 2);
});

// (24 December: as an export says it. Passed before; a wrong version, run and failing here: the level not said.)
test('Make Panels pressed while a level of Detail is on its way that cannot be made cuts the Cage at the level it goes back to, and says so', async () => {
  const { one, objects, before } = await scene(gated()), why = 'its grid would hold 18.0 million samples';
  let refuse; const told = new Promise(resolve => { refuse = resolve; });
  setCageGridMaker({ build: () => told.then(() => { throw new Error(why); }) }, undefined, ({ mesh, from }) => { setCageDetail(mesh, from); return [mesh]; });
  setCageDetail(one, 'extra-fine'); cageDetailChanged(one, 'balanced', 1); cageShown(one);
  const press = pressed(objects);
  let waited; try { await flush(); waited = press.lines.at(-1); } finally { refuse(); }
  assert.equal(await ends(press.done, 20_000), 'ended');
  assert.deepEqual({ waited, line: press.lines.at(-1), level: cageDetailOf(one).id, grids: [...new Set(press.grids.flat())] },
    { waited: 'Make Panels · Waiting for Cage 1\'s form · Escape cancels', level: 'balanced', grids: [before],
      line: panelled.replace(' · the form', ` · Cage 1 is cut into panels at Balanced: Extra fine could not be made (${why}) · the form`) });
});

test('the search for the pieces and every piece take one grid of each Cage, though a newer one comes meanwhile; a Cage still drawn is cut as drawn, and said', async () => {
  // The cage helper stops as Cage 1 moves: it is still drawn from its older grid. Make Panels goes ahead with it as
  // drawn, and while the first job is worked out the helper is well again and the newest grid comes.
  const helper = gated(), { one, objects, before } = await scene(helper);
  helper.open(); helper.trouble = true;
  moved(one);
  assert.deepEqual((await cagesSettled([one])).map(left => left.drawn), [true]);
  const press = pressed(objects, async count => { if (count === 1) { helper.trouble = false; await cagesSettled([one]); } });
  await press.done;
  assert.equal(press.lines.at(-1), 'Make Panels · 2 panels, spread a little apart · Cage 1 is cut into panels as drawn: its newest form could not be made just now (The cage helper stopped.) · the form and its cuts are hidden; Undo brings them back · Mesh Master each panel before printing');
  assert.notEqual(cageShown(one).key, before, 'the newest grid came');
  assert.ok(press.grids.length > 2 && press.grids.every(keys => keys.length === 1 && keys[0] === before),
    `every job from the grid it was drawn from (${[...new Set(press.grids.flat())].join(', ')})`);
});
