import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import ts from 'typescript';
import { load } from './load-typescript.mjs';
import { sphere, isSDF, normalizeSDF } from './slice-kit.mjs';
import { helperRunner } from './export-page-kit.mjs';

// The Inspector's Slice (Split into Two: main-create.ts cutSDF, as the page runs it) beside a Cage whose newest grid is
// still to come: its points just moved, or a Detail just chosen. It sliced whatever grid the Cage showed as each of its
// two jobs began (the final review of 22 December): the older pose, or a drag's coarse preview, made into both pieces and
// said nowhere; and where the newest grid came between the two jobs, the outside piece of one pose and the inside piece
// of another, which meet nowhere. Now the Slice waits for the Cages it takes in, as Export STL waits ("Slice · Waiting
// for Cage 1's form · Escape cancels"), Escape stopping the wait, and slices once they have come; and both pieces take
// one grid of each Cage, held while it meshes them (cage-volumes.ts holdCageGrids), though a newer grid comes between
// their jobs (a retry after the cage helper's trouble). While the helper is in trouble a Cage still drawn is sliced as
// drawn, and the line says so; one with nothing to draw is refused as before. A hidden Cage is not waited for: its grid
// is never asked for.
//
// Seen failing before the change: the older grid sliced at once, unsaid; the two pieces from two grids. Wrong cures,
// each failing here: the wait alone, nothing held (a grid that comes between the jobs splits the pieces); the hold alone,
// no wait (the older grid held and sliced); the Slice refused while a Cage's newest grid is to come, as a Cage with no
// grid is (the smaller cure the review offered: it refuses in trouble too, where the Cage is drawn); the targets read
// before the wait (a Cage with no grid then is no target, and the Slice cuts nothing of it); the hold taken before the
// wait (the older grid held through it); waiting for every Cage, hidden ones too (a hidden Cage's grid asked for).
//
// Added after the fifth round's check (22 December), which wrote three wrong cures that passed every test here: a Cage
// that is the cutter, just moved, is waited for, and both pieces are cut by its newest grid (the cutter left out of the
// Cages waited for: cut at once by the grid it showed); a hidden Cage selected beside a shown target is not waited for,
// nor its grid asked for (the selected shapes taken whatever their eyes say); and the Escape case is bounded (a wait
// that Escape does not stop, its job never handed to the page: it hung the suite, and now fails in words).
const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build');
const { cageForm } = await load('cage-forms');
const { newCageMesh, setCageDetail, cageDetailOf } = await load('cage-record');
const cageVolumes = await load('cage-volumes');
const { setCageGridMaker, clearCageGrids, cagesSettled, cageShown, cageHelperTrouble, cageDetailChanged } = cageVolumes;
const slicing = await load('sdf-slice');
const visibility = await load('object-visibility');
const { isObjectHidden, applyObjectVisibility } = visibility;
const { sdfAssemblies } = await load('sdf-scope');
const builder = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab());
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve)); };
/** Whether `work` ends within `ms`: 'ended', or 'still waiting', so that a wait nothing stops fails with words (awaited,
 * it would hang the suite). */
const ends = (work, ms = 5000) => {
  let timer;
  return Promise.race([work.then(() => 'ended'), new Promise(resolve => { timer = setTimeout(() => resolve('still waiting'), ms); })]).finally(() => clearTimeout(timer));
};
const js = source => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const between = (file, from, to) => {
  const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'), start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${file} still holds ${JSON.stringify(from.trim())}`);
  return source.slice(start, end);
};
const sliceJS = js(between('main-create.ts', '  async function cutSDF() {', '  function addModifier('));
// (Escape as the page takes it, main-arrange.ts, stopping the work under way through main-bake.ts's cancelBake.)
const escapeJS = (() => {
  const source = readFileSync(new URL('../src/main-arrange.ts', import.meta.url), 'utf8'), opening = "  window.addEventListener('keydown', event => {\n";
  const start = source.lastIndexOf(opening, source.indexOf('getGeometryCommand()!.abort();')), end = source.indexOf('    const target = event.target as HTMLElement;', start);
  assert.ok(start >= 0 && end > start, 'main-arrange.ts still opens a keydown handler with the Escape that stops the work under way');
  return js(`${between('main-bake.ts', '  function cancelBake() {', '  // A bake: a form as it is shown')}\nfunction escapeKey(event) {\n${source.slice(start + opening.length, end)}}`);
})();

/** A Cage named `name` at `at` (millimetres), Blend 0: the Rounded box. */
function cage(name, at = 0) {
  const mesh = newCageMesh(structuredClone(cageForm('box')), new THREE.MeshMatcapMaterial(), 'white');
  mesh.userData.parentId = null; mesh.userData.sdf.blend = 0; mesh.name = name; mesh.position.x = at; mesh.updateMatrixWorld();
  return mesh;
}
/** `mesh`'s points on its +x side moved 10 mm further along x, as a drag leaves its record: its surface reaches x 24.3
 * mm where it reached 15.1. */
const moved = mesh => {
  const record = mesh.userData.cage;
  mesh.userData.cage = { ...record, verts: record.verts.map(point => point[0] > 0 ? [point[0] + .4, point[1], point[2]] : point), freeform: true };
};
/** A ball 20 mm across at x 6, Blend 0, cutting through the Rounded box's +x side. */
const cutter = () => { const mesh = sphere(6, 'Cutter', 10); mesh.userData.sdf.blend = 0; return mesh; };
/** The cage helper making grids, its settled ones held until `open()` (a drag's previews come at once); in `trouble`,
 * failing every grid as the helper's trouble. `asked`: how many grids it was asked for. */
function gated() {
  let open; const gate = new Promise(resolve => { open = resolve; });
  const helper = { trouble: false, asked: 0, open: () => open() };
  helper.maker = { build: (model, pixel = 0, ask) => {
    helper.asked++;
    return helper.trouble ? Promise.reject(cageHelperTrouble('The cage helper stopped.'))
      : pixel > 0 ? builder.build(model, pixel, ask) : gate.then(() => builder.build(model, pixel, ask));
  } };
  return helper;
}
/** The Cage grids a mesher's job carries. */
const gridsOf = job => [...job.objects.map(entry => entry.volume?.source?.key), job.cut?.cutter?.volume?.source?.key].filter(Boolean);

/** The Slice of `selected` (its cutter last) as the page runs it, started: what it said (`lines`), the grids each of its
 * jobs carried (`grids`, one list a job), the pieces it made (`pieces`), Escape pressed as the page takes it
 * (`escape`), the selection changed meanwhile (`choose`), and its end (`done`). Its jobs are run by `runner` as the
 * helper workers run them. */
function slice(objects, selected, runner = helperRunner) {
  applyObjectVisibility(objects);
  const lines = [], grids = [], pieces = [];
  let chosen = [...selected];
  const work = { volumeConversionKey: null, conversionRepairing: false, meshOperation: null, ioVersion: 0, exporting: false, slicing: false, baking: null, cancelFileRead: undefined };
  const sdfWorker = { run(job, key) { grids.push(gridsOf(job)); return runner.run(job, key); }, cancel(key) { runner.cancel?.(key); } };
  const cuttingSDFs = () => {
    const models = objects.filter(isSDF), held = sdfAssemblies(models, objects);
    return new Set(models.filter(mesh => (normalizeSDF(mesh.userData.sdf).operation !== 'union' || held.has(mesh)) && !isObjectHidden(mesh, objects)));
  };
  const scope = { ...slicing, ...visibility, ...cageVolumes, isInteracting: () => false, getSelected: () => chosen, isSDF, report: line => lines.push(line), workplane: { cancel() {} },
    finishDrawing() {}, cuttingSDFs, objects, work, setSceneBusy() {}, sdf: { meshing: { resolution: 1, decimation: 0 } }, sdfWorker, THREE, setWireDisplay() {},
    arrivingWire: () => false, beginEdit() {}, selection: { select() {}, release() {} }, parentOf: () => null, isModifier: () => false, disposeSDFGuide() {},
    letGo() {}, registerObject: mesh => pieces.push(mesh), updateObjectCount() {}, modifiers: { update() {} }, commitEdit() {} };
  const names = Object.keys(scope).filter(name => /^[A-Za-z_$][\w$]*$/.test(name));
  const cutSDF = new Function(...names, `${sliceJS}\nreturn cutSDF;`)(...names.map(name => scope[name]));
  const escapeKey = new Function('getGeometryCommand', 'getMatrixPreview', 'getStopPanels', 'work', 'meshWorker', 'sdfWorker', 'report', 'boxHoldsPage',
    `${escapeJS}\nreturn escapeKey;`)(() => null, () => ({ making: false }), () => null, work, { cancel() {} }, sdfWorker, line => lines.push(line), () => false);
  return { lines, grids, pieces, work, done: cutSDF(), choose: next => { chosen = [...next]; },
    escape: () => escapeKey({ key: 'Escape', repeat: false, target: {}, preventDefault() {} }) };
}
/** How far along x a piece reaches, in millimetres (the page centres a piece's mesh on its place). */
const reach = mesh => mesh.geometry.boundingBox.max.x + mesh.position.x;
const done = 'Slice · Two independent mesh objects created · Undo restores the editable SDF sources';

/** Cage 1 at the middle, its grid made and shown, and the Cutter across its +x side; the cage helper from now on
 * `helper`'s, the page told by `told` as a grid comes (cage-volumes.ts setCageGridMaker). */
async function shown(helper, told = () => {}) {
  clearCageGrids(); setCageGridMaker(builder);
  const one = cage('Cage 1'), objects = [one, cutter()];
  await cagesSettled([one]); cageShown(one);
  setCageGridMaker(helper.maker, told);
  return { one, objects, before: cageShown(one).key };
}

test('a Slice pressed while a moved Cage\'s newest grid is still to come waits for it, says so, and slices that grid; Escape stops the wait', async () => {
  // Pressed, then the grid comes: both pieces of the new pose.
  {
    const helper = gated(), { one, objects, before } = await shown(helper);
    moved(one);
    const pressed = slice(objects, [...objects]);
    try {
      await flush();
      assert.equal(pressed.lines.at(-1), 'Slice · Waiting for Cage 1\'s form · Escape cancels', 'it says it waits, and for what');
      assert.equal(pressed.grids.length, 0, 'nothing is meshed while it waits');
    } finally { helper.open(); await pressed.done; }
    assert.equal(pressed.lines.at(-1), done);
    const after = cageShown(one).key;
    assert.notEqual(after, before);
    assert.equal(pressed.grids.length, 2);
    assert.ok(pressed.grids.every(grids => grids.length === 1 && grids[0] === after), 'both pieces from the newest grid');
    assert.equal(pressed.pieces.length, 2);
    assert.ok(reach(pressed.pieces[0]) > 20, `the outside piece reaches the new pose's x 24.3 mm (${reach(pressed.pieces[0]).toFixed(1)})`);
  }
  // Escape while it waits: nothing is sliced, and it says so.
  {
    const helper = gated(), { one, objects } = await shown(helper);
    moved(one);
    const pressed = slice(objects, [...objects]);
    try {
      await flush();
      pressed.escape();
      assert.equal(await ends(pressed.done), 'ended', 'Escape ends the wait');
    } finally { helper.open(); await pressed.done; }
    assert.equal(pressed.lines.at(-1), 'Slice cancelled · Original objects preserved');
    assert.equal(pressed.grids.length + pressed.pieces.length, 0, 'nothing meshed, nothing made');
    assert.equal(pressed.work.baking, null, 'no wait left under way');
  }
  // The selection changed while it waited (the Scene list takes clicks while the scene is held): nothing is sliced.
  {
    const helper = gated(), { one, objects } = await shown(helper);
    moved(one);
    const pressed = slice(objects, [...objects]);
    try {
      await flush();
      pressed.choose([objects[1]]);
    } finally { helper.open(); await pressed.done; }
    assert.equal(pressed.lines.at(-1), 'Slice cancelled · The selection changed while it waited · Original objects preserved');
    assert.equal(pressed.grids.length + pressed.pieces.length, 0);
  }
});

test('a Slice waits for a new Cage\'s first grid, for a Cage not selected whose cut reaches what it slices, and for a Cage that is its cutter', async () => {
  // A Cage just added, its grid never made: it was refused ("Cage 1's form is still being made · Slice again in a
  // moment"); now it is waited for, and sliced.
  {
    clearCageGrids();
    const helper = gated(); setCageGridMaker(helper.maker);
    const one = cage('Cage 1'), objects = [one, cutter()];
    const pressed = slice(objects, [...objects]);
    try {
      await flush();
      assert.equal(pressed.lines.at(-1), 'Slice · Waiting for Cage 1\'s form · Escape cancels');
    } finally { helper.open(); await pressed.done; }
    assert.equal(pressed.lines.at(-1), done);
    assert.ok(pressed.grids.length === 2 && pressed.grids.every(grids => grids.length === 1 && grids[0] === cageShown(one).key), 'both pieces hold the Cage');
  }
  // Cage 2, set to Subtract and not selected, its points moved where it cuts Ball: its cut is taken from its newest grid.
  {
    const helper = gated();
    clearCageGrids(); setCageGridMaker(builder);
    const two = cage('Cage 2', 30), ball = sphere(0, 'Ball', 12), knife = cutter();
    two.userData.sdf.operation = 'subtract'; ball.userData.sdf.blend = 0;
    const objects = [ball, two, knife];
    await cagesSettled([two]); cageShown(two);
    const before = cageShown(two).key;
    setCageGridMaker(helper.maker);
    // (Its -x side moved 10 mm towards Ball.)
    const record = two.userData.cage;
    two.userData.cage = { ...record, verts: record.verts.map(point => point[0] < 0 ? [point[0] - .4, point[1], point[2]] : point), freeform: true };
    const pressed = slice(objects, [ball, knife]);
    try {
      await flush();
      assert.equal(pressed.lines.at(-1), 'Slice · Waiting for Cage 2\'s form · Escape cancels');
    } finally { helper.open(); await pressed.done; }
    assert.equal(pressed.lines.at(-1), done);
    const after = cageShown(two).key;
    assert.notEqual(after, before);
    assert.ok(pressed.grids.length === 2 && pressed.grids.every(grids => grids.includes(after) && !grids.includes(before)), 'its cut from its newest grid in both pieces');
  }
  // Cage 2 as the cutter, selected last, its points just moved: Ball is cut by its newest grid, in both pieces.
  {
    const helper = gated();
    clearCageGrids(); setCageGridMaker(builder);
    const ball = sphere(20, 'Ball', 12), two = cage('Cage 2');
    ball.userData.sdf.blend = 0;
    const objects = [ball, two];
    await cagesSettled([two]); cageShown(two);
    const before = cageShown(two).key;
    setCageGridMaker(helper.maker);
    moved(two);
    const pressed = slice(objects, [ball, two]);
    try {
      await flush();
      assert.equal(pressed.lines.at(-1), 'Slice · Waiting for Cage 2\'s form · Escape cancels');
      assert.equal(pressed.grids.length, 0, 'nothing is meshed while it waits');
    } finally { helper.open(); await pressed.done; }
    assert.equal(pressed.lines.at(-1), done);
    const after = cageShown(two).key;
    assert.notEqual(after, before);
    assert.ok(pressed.grids.length === 2 && pressed.grids.every(grids => grids.length === 1 && grids[0] === after),
      `both pieces cut by its newest grid (${pressed.grids.map(grids => grids.map(key => key === after ? 'newest' : key === before ? 'older' : 'another').join()).join(' then ')})`);
  }
});

test('both pieces of a Slice come from one grid of each Cage, though a newer one comes between their jobs; a Cage still drawn is sliced as drawn, and said', async () => {
  // The cage helper stops as Cage 1 moves: it is still drawn from its older grid. The Slice goes ahead with it as drawn,
  // and while its first piece is meshed the helper is well again and the newest grid comes (as a retry after the
  // helper's trouble lands). The page, told as it comes, draws what Cage 1 shows then (main.ts redraws: `drawn`).
  const drawn = [], helper = gated(), { one, objects, before } = await shown(helper, () => drawn.push(cageShown(one)?.key));
  helper.open(); helper.trouble = true;
  moved(one);
  assert.deepEqual(await cagesSettled([one]), [{ name: 'Cage 1', reason: 'The cage helper stopped.', drawn: true }]);
  let jobs = 0;
  const retried = { async run(job, key) {
    if (++jobs === 1) { helper.trouble = false; await cagesSettled([one]); }
    return helperRunner.run(job, key);
  }, cancel() {} };
  const pressed = slice(objects, [...objects], retried);
  await pressed.done;
  assert.equal(pressed.lines.at(-1), 'Slice · Two independent mesh objects created · Cage 1 is sliced as drawn: its newest form could not be made just now (The cage helper stopped.) · Undo restores the editable SDF sources');
  assert.equal(pressed.grids.length, 2);
  assert.ok(pressed.grids.every(grids => grids.length === 1 && grids[0] === before), `both pieces from the grid it was drawn from (${pressed.grids.map(grids => grids.join()).join(' then ')})`);
  // Once the Slice is done, the newest grid is the Cage's, and the page is told again, so it draws it: told only as it
  // came, the page drew the grid held then, and showed the older pose until something else was drawn.
  const newest = cageShown(one).key;
  assert.notEqual(newest, before);
  assert.equal(drawn.at(-1), newest, `the page told once the Slice let the grid go (it drew ${drawn.join(', then ')})`);
});

// (24 December: until then the pieces were cut at the level it went back to with nothing said of it, as an export's were.)
test('a Slice pressed while a level of Detail is on its way that cannot be made slices the Cage at the level it goes back to, and says so', async () => {
  const helper = gated(), { one, objects } = await shown(helper), at = cageShown(one).key, why = 'its grid would hold 18.0 million samples';
  let refuse; const told = new Promise(resolve => { refuse = resolve; });
  setCageGridMaker({ build: () => told.then(() => { throw new Error(why); }) }, () => {}, ({ mesh, from }) => { setCageDetail(mesh, from); return [mesh]; });
  setCageDetail(one, 'extra-fine'); cageDetailChanged(one, 'balanced', 1); cageShown(one);
  const pressed = slice(objects, [...objects]);
  let waited; try { await flush(); waited = pressed.lines.at(-1); } finally { refuse(); }
  assert.equal(await ends(pressed.done, 20_000), 'ended');
  assert.deepEqual({ waited, line: pressed.lines.at(-1), level: cageDetailOf(one).id, pieces: pressed.pieces.length, grids: pressed.grids },
    { waited: 'Slice · Waiting for Cage 1\'s form · Escape cancels', line: done.replace(' · Undo', ` · Cage 1 is sliced at Balanced: Extra fine could not be made (${why}) · Undo`), level: 'balanced', pieces: 2, grids: [[at], [at]] });
});

test('a Slice is not held up by a hidden Cage, nor asks for its grid; a Cage with nothing to draw while the helper is in trouble is refused as before', async () => {
  {
    clearCageGrids();
    const helper = gated(); setCageGridMaker(helper.maker); helper.open();
    const hidden = cage('Cage 3', 60), ball = sphere(0, 'Ball', 12), knife = cutter();
    hidden.userData.hidden = true; ball.userData.sdf.blend = 0;
    const pressed = slice([ball, hidden, knife], [ball, knife]);
    await pressed.done;
    assert.equal(pressed.lines.at(-1), done);
    assert.equal(helper.asked, 0, 'the hidden Cage\'s grid is not asked for');
  }
  // The hidden Cage selected too, beside Ball and the cutter: it is left out and named, as any hidden target is, and
  // neither waited for nor asked for (the gate stays shut: a wait for it would not end).
  {
    clearCageGrids();
    const helper = gated(); setCageGridMaker(helper.maker);
    const hidden = cage('Cage 3', 60), ball = sphere(0, 'Ball', 12), knife = cutter();
    hidden.userData.hidden = true; ball.userData.sdf.blend = 0;
    const pressed = slice([ball, hidden, knife], [ball, hidden, knife]);
    try {
      const ended = await ends(pressed.done, 20_000);
      assert.deepEqual({ ended, waits: pressed.lines.filter(line => line.includes('Waiting')), said: pressed.lines.at(-1), asked: helper.asked },
        { ended: 'ended', waits: [], said: 'Slice · Two independent mesh objects created · Cage 3 is hidden and was left out · Undo restores the editable SDF sources', asked: 0 });
    } finally { helper.open(); await pressed.done; }
  }
  {
    clearCageGrids();
    const helper = gated(); setCageGridMaker(helper.maker); helper.trouble = true;
    const one = cage('Cage 1'), objects = [one, cutter()];
    await cagesSettled([one]);
    const pressed = slice(objects, [...objects]);
    await pressed.done;
    assert.equal(pressed.lines.at(-1), 'Slice: the cage helper could not make Cage 1\'s form just now · Slice again later');
    assert.equal(pressed.grids.length, 0);
  }
});
