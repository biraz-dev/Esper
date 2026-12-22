import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import ts from 'typescript';
import { load } from './load-typescript.mjs';
import { helperRunner } from './export-page-kit.mjs';

// A command that reads its targets' surfaces (main.ts withCurrentGeometry: Drop to Floor here, as the page runs it,
// main-arrange.ts's handler over the display's own meshes) beside a Cage whose newest grid is still to come. It read
// the surface meshed from the grid the Cage still showed: a Cage whose lowest points had just been dragged 10 mm down
// was put down by its pose before, and once its grid came it stood 9.2 mm below the workplane (the final review of 22
// December). Now the command waits for such a Cage among its targets first ("Drop to Floor · Waiting for Cage 1's form
// · Escape cancels"), Escape stopping the wait; one the cage helper could not make just now is taken as drawn, and said.
//
// Seen failing before the change: the Cage put down 9.2 mm low. Wrong cures, each failing here: waiting for the Cages
// the display is meshing (the progressive display's own wait: it meshes the grid the Cage shows, which is the older
// one); refusing while a Cage's newest form is to come (the helper's trouble then refuses a Cage drawn plainly on the
// screen, where the export takes it as drawn: the lead's pick 6).
const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build');
const { cageForm } = await load('cage-forms');
const { newCageMesh } = await load('cage-record');
const { setCageGridMaker, clearCageGrids, cagesSettled, cageShown, cageHelperTrouble, cageOwnGrid } = await load('cage-volumes');
const { cagesBeforeCommand, isObjectVisible } = await load('object-visibility');
const { createProgressiveSDF } = await load('progressive-sdf');
const { createModifiers } = await load('modifiers');
const { dropToFloor, notDropped } = await load('floor');
const { parentOf, withDescendants } = await load('hierarchy');
const builder = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab());
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve)); };
const js = source => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const mainSource = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
const adapterJS = js(mainSource.slice(mainSource.indexOf('  async function withCurrentGeometry('), mainSource.indexOf('  function setSceneBusy(')));
const arrangeSource = readFileSync(new URL('../src/main-arrange.ts', import.meta.url), 'utf8');
const floorJS = js(arrangeSource.slice(arrangeSource.indexOf('  floorButton.onclick ='), arrangeSource.indexOf('\n  return {', arrangeSource.indexOf('  floorButton.onclick ='))));

/** Cage 1, the Rounded box, at the middle, Blend 0. */
function cage() {
  const mesh = newCageMesh(structuredClone(cageForm('box')), new THREE.MeshMatcapMaterial(), 'white');
  mesh.userData.parentId = null; mesh.userData.sdf.blend = 0; mesh.name = 'Cage 1'; mesh.updateMatrixWorld();
  return mesh;
}
/** `mesh`'s lower points moved 10 mm down, as a drag leaves its record. */
const lowered = mesh => {
  const record = mesh.userData.cage;
  mesh.userData.cage = { ...record, verts: record.verts.map(point => point[1] < 0 ? [point[0], point[1] - .4, point[2]] : point), freeform: true };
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
/** The lowest point of `mesh`'s own grid's surface, in the world, in millimetres. */
const lowest = mesh => cageOwnGrid(mesh).bounds[1] + mesh.position.y;

/** Cage 1 at the middle, its grid made, shown and meshed by the display; then Drop to Floor pressed with it selected, as
 * the page runs it, the cage helper `helper`'s from the press: what it said (`lines`), Escape (`escape`), its end. */
async function dropped(helper, before = () => {}) {
  clearCageGrids(); setCageGridMaker(builder);
  const one = cage(), objects = [one];
  await cagesSettled(objects); cageShown(one);
  const display = createProgressiveSDF({}, objects, () => {}, helperRunner, () => {}), meshes = createModifiers(objects, () => {}, display.geometry, display.sharedEvaluation);
  display.update(false); await display.whenIdle(); meshes.update();
  setCageGridMaker(helper.maker);
  await before(one);
  const lines = [], status = { textContent: '' }, selected = [one], floorButton = {};
  const report = line => { status.textContent = line; lines.push(line); };
  const workplane = { position: new THREE.Vector3(), orientation: new THREE.Quaternion() };
  const page = new Function('sdf', 'selected', 'workplane', 'meshModifiers', 'report', 'setSceneBusy', 'objects', 'withDescendants', 'cagesBeforeCommand', 'document',
    `let geometryCommand = null, sceneBusy = false, busyRevision = 0; ${adapterJS}; return { withCurrentGeometry, stop: () => geometryCommand?.abort() };`)(
    display, selected, workplane, meshes, report, () => {}, objects, withDescendants, cagesBeforeCommand, { querySelector: () => status });
  let pending;
  const dependencies = { floorButton, withCurrentGeometry: (...asked) => pending = page.withCurrentGeometry(...asked), isInteracting: () => false, objects,
    getSelected: () => selected, parentOf, beginEdit() {}, dropToFloor, notDropped, workplane, commitEdit() {}, tools: { sync() {} }, syncPalette() {},
    selection: { invalidateSurfaceHover() {} }, alignWorkplaneGrid() {}, setGrid() {}, status, withDescendants, isObjectVisible,
    getPolygonEditor: () => null, getCurveEditor: () => null, getLatticeHandles: () => null, getPivotEditor: () => null };
  new Function(...Object.keys(dependencies), floorJS)(...Object.values(dependencies));
  floorButton.onclick();
  return { one, lines, status, escape: page.stop, done: pending.finally(() => display.dispose()) };
}

test('Drop to Floor on a Cage whose lowest points were just moved down waits for its newest grid, and puts that on the workplane; Escape stops the wait', async () => {
  {
    const helper = gated(), press = await dropped(helper, lowered);
    try {
      await flush();
      assert.equal(press.lines.at(-1), 'Drop to Floor · Waiting for Cage 1\'s form · Escape cancels');
      assert.equal(press.one.position.y, 0, 'not moved while it waits');
    } finally { helper.open(); await press.done; }
    assert.equal(press.status.textContent, 'Dropped 1 object branch onto the workplane');
    assert.ok(Math.abs(lowest(press.one)) < .05, `its newest lowest point on the workplane (${lowest(press.one).toFixed(2)} mm)`);
  }
  {
    const helper = gated(), press = await dropped(helper, lowered);
    try {
      await flush();
      press.escape();
      await press.done;
    } finally { helper.open(); await press.done; }
    assert.equal(press.status.textContent, 'Drop to Floor: Stopped while the Cages\' forms were being made');
    assert.equal(press.one.position.y, 0, 'not moved');
  }
});

test('Drop to Floor on a Cage the cage helper could not make anew just now puts it down as drawn, and says so', async () => {
  const helper = gated();
  helper.trouble = true;
  const press = await dropped(helper, async one => {
    lowered(one);
    assert.deepEqual((await cagesSettled([one])).map(left => left.drawn), [true]);
  });
  await press.done;
  assert.equal(press.status.textContent, 'Dropped 1 object branch onto the workplane · Cage 1 is taken as drawn: its newest form could not be made just now (The cage helper stopped.)');
  // (As drawn: its grid before, 15.1 mm below its middle, on the workplane.)
  assert.ok(Math.abs(cageShown(press.one).built.bounds[1] + press.one.position.y) < .05, `as drawn, on the workplane (${press.one.position.y.toFixed(2)} mm up)`);
});

test('Drop to Floor of a Cage whose grid has come waits for nothing, and says nothing more', async () => {
  const helper = gated(), press = await dropped(helper);
  await press.done;
  assert.ok(!press.lines.some(line => line.includes('Waiting for Cage 1')), press.lines.join('\n'));
  assert.equal(press.status.textContent, 'Dropped 1 object branch onto the workplane');
  assert.ok(Math.abs(lowest(press.one)) < .05);
});
