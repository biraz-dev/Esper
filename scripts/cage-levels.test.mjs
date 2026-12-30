import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// A Cage's Detail on the page (volume-quality.ts CAGE_DETAIL_LEVELS): its grid kept under its record and its level
// (cage-volumes.ts) and made by the helper at that level (cage-requests.ts, cage-build.ts, cage-module.ts); dragged at
// Balanced and settled at its own level when let go; past the limits after a drag, or where its level fails, built at
// a level below and said so (a stop in Esper's geometry module said as its own, a fresh copy of it in its place); a
// level chosen in the Inspector that cannot be made put back, the grid it had shown all along (unless a drag has begun
// since: its let-go settles as any drag's); the grids Cages show kept whatever their size, only the others counted
// against 256 MiB, and a Cage made anew by an Undo or a Redo drawn from the grid its id showed until its own comes; and
// the helper given one grid at a time, a drag's pose before every settle waiting, a Cage's settle not yet begun dropped
// for a newer pose of it, and a fresh helper in place of one grown too large, at a quiet moment after a settle, never
// between a drag's poses.
//
// Each seen failing before the change. And on wrong cures, each tried: a grid kept under its record alone (the other
// level's shown, never asked for); every grid counted against the limit, as before (Cages drawn from big grids asking
// again and again); previews made at the Cage's own level; the failure of a level chosen in the Inspector kept as the
// cage's (the Cage gone, the level left as chosen); the helper given every grid at once, as before (a pose waiting for
// the settles before it); and an engine that stopped part way used again (every build after it failing).

const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build');
const { loadCageModule } = await load('cage-module');
const { createCageRequests, CAGE_HELPER_FRESH_AFTER, CAGE_HELPER_QUIET_MS } = await load('cage-requests');
const { cageForm } = await load('cage-forms');
const { newCageMesh, setCageDetail, cageDetailOf } = await load('cage-record');
const { setCageGridMaker, clearCageGrids, cagesSettled, cageShown, cageAwaited, cageKey, cageGridKey, cageFailure, cageDetailChanged, startCageDrag, endCageDrag,
  cageHelperTrouble: trouble, CAGE_OVERTAKEN } = await load('cage-volumes');
const { captureSceneObjects, restoreSceneObject, sceneHistoryKey } = await load('scene-state');
const { createHistory } = await load('history');
const { NEW_SDF, sdfSeed } = await load('sdf');
const { createProgressiveSDF } = await load('progressive-sdf');

const material = new THREE.MeshMatcapMaterial();
const cage = (form = 'box') => newCageMesh(cageForm(form), material, 'white');
const MiB = 1024 * 1024;
/** A grid as the page keeps one: only its arrays' sizes are read; `factor`, the level it was built at. */
const built = (factor = 1, bytes = 64) => ({ grid: { byteLength: bytes }, triangles: { byteLength: 0 }, points: new Float32Array(0), normals: new Float32Array(0),
  voxel: .4 / factor, band: 13, bounds: [0, 0, 0, 1, 1, 1], factor, preview: false });
/** Lets the promises already settled run their handlers. */
const settled = () => new Promise(resolve => setImmediate(resolve));
/** A Rounded box with its first point moved by `x` lab units: a record of its own. */
const moved = (mesh, x) => { const record = mesh.userData.cage; mesh.userData.cage = { ...record, verts: record.verts.map((p, n) => n ? p : [p[0] + x, p[1], p[2]]), freeform: true }; };

test('a Cage\'s grid is kept under its record and its level: Balanced under the record\'s own key, and a level it had shown again, not made again', async () => {
  clearCageGrids();
  const asked = [];
  setCageGridMaker({ build: (model, pixel, ask) => { asked.push(ask?.factor ?? 1); return built(ask?.factor ?? 1); } });
  const box = cage();
  cageShown(box); await settled();
  const balanced = cageShown(box);
  assert.equal(balanced.key, cageKey(box.userData.cage), 'at Balanced, the key every Cage had before');
  assert.equal(balanced.built.factor, 1);
  // Fine: the Balanced grid shown until Fine's comes, then Fine's; never Balanced's under Fine.
  setCageDetail(box, 'fine');
  assert.equal(cageShown(box).built, balanced.built, 'the grid it had, while Fine\'s comes');
  await settled();
  const fine = cageShown(box);
  assert.notEqual(fine.key, balanced.key);
  assert.equal(fine.built.factor, 4 / 3, 'Balanced\'s grid shown at Fine');
  // Back to Balanced: the first grid, not made again.
  setCageDetail(box, 'balanced');
  assert.equal(cageShown(box).built, balanced.built);
  await settled();
  assert.deepEqual(asked, [1, 4 / 3]);
});

test('an Undo of a ball\'s move leaves a Cage at Fine showing its grid, not made again', async () => {
  clearCageGrids();
  let builds = 0;
  setCageGridMaker({ build: (model, pixel, ask) => { builds++; return built(ask?.factor ?? 1); } });
  const ball = new THREE.Mesh(sdfSeed(), material);
  ball.userData = { kind: 'sdf-sphere', shading: 'white', sdf: { ...NEW_SDF, radius: 15 } };
  let objects = [cage(), ball];
  setCageDetail(objects[0], 'fine');
  const defaults = { activeShading: 'white', defaultWireframe: false, spawnScale: 1 };
  const history = createHistory(() => ({ objects: captureSceneObjects(objects), defaults, selected: [], points: null, curvePoints: null, polygonPoints: null, editingPivot: null }),
    state => { objects = state.objects.map(row => restoreSceneObject(row, material)); }, sceneHistoryKey);
  await cagesSettled(objects);
  history.begin(); objects[1].position.x += 10; history.commit();
  history.undo();
  assert.equal(cageDetailOf(objects[0]).id, 'fine');
  assert.equal(cageShown(objects[0])?.built.factor, 4 / 3, 'its Fine grid shown at once');
  await settled();
  assert.equal(builds, 1);
});

test('the grids Cages show are kept whatever their size, and only the others counted against 256 MiB', async () => {
  // Four Cages at Extra fine, 40 MiB a grid, 160 MiB in all, made one a frame as the helper makes them, drawn for three
  // frames more and then exported: four grids made, none again. (Before: the grid used longest ago made way for the
  // fourth, each frame took it back from the Cage showing it and another made way, and the export made one again.)
  clearCageGrids();
  const waiting = [];
  let asked = 0;
  setCageGridMaker({ build: (model, pixel, ask) => { asked++; return new Promise(resolve => waiting.push(() => resolve(built(ask.factor, 40 * MiB)))); } });
  const cages = [0, 1, 2, 3].map(i => { const mesh = cage(); moved(mesh, i / 100); setCageDetail(mesh, 'extra-fine'); return mesh; });
  for (let frame = 0; frame < 7; frame++) {
    for (const mesh of cages) cageShown(mesh);
    waiting.shift()?.();
    await settled();
  }
  assert.ok(cages.every(mesh => cageShown(mesh)?.built.factor === 2), 'every Cage shown at Extra fine');
  assert.deepEqual(await cagesSettled(cages), []);
  assert.equal(asked, 4, 'grids made again');
  // A grid no Cage shows is counted again: the first Cage moved on seven times, a grid made for each pose and shown, its
  // grids of before (40 MiB each) go once they hold more than 256 MiB, the one used longest ago first: its second pose
  // is still kept (at 128 MiB it would have gone), its first is not.
  const first = cages[0], poses = [first.userData.cage];
  for (let step = 0; step < 7; step++) {
    moved(first, .5); poses.push(first.userData.cage);
    cageShown(first); waiting.shift()(); await settled();
    assert.equal(cageShown(first)?.built.factor, 2);
  }
  assert.equal(asked, 11);
  first.userData.cage = poses[2];
  cageShown(first); await settled();
  assert.equal(asked, 11, 'a grid no Cage shows made way for within 256 MiB');
  first.userData.cage = poses[0];
  cageShown(first); await settled();
  assert.equal(asked, 12, 'the grid no Cage shows kept past 256 MiB');
});

// Undo through ten drags at Extra fine (the plan's measure, aim under 0.3 s a step). Each Undo makes the Cage anew
// (main.ts restoreScene; restoreSceneObject here), with its id but nothing shown before; its grid at each step is drawn
// at once where it is still kept, and the grids no Cage shows are kept to 256 MiB (the plan's fallback from 128 MiB, which
// held seven of the Rounded box's 18.2 MiB grids at Extra fine). One no longer kept (ten of the Open handle's 26.4 MiB
// grids are more than 256 MiB) is made again, and meanwhile the Cage shows the grid it showed before the Undo, as a Cage
// whose record changes shows the grid it had: it never goes. Seen failing before: the Rounded box's last three steps not
// drawn until made again (in the browser the review found steps 5 to 10 gone, for 0.33 to 0.40 s each). And on two wrong
// cures: the limit raised alone (the Open handle's last step not drawn), and the grid shown before kept only for the mesh
// that showed it (an Undo's Cage is another mesh: the same).
test('Undo through ten drags at Extra fine draws the Cage at every step, from its own grid where it is kept, and otherwise from the one it showed until its own comes', async () => {
  for (const [form, size, again] of [['box', 18.2, 0], ['handle', 26.4, 1]]) {
    clearCageGrids();
    let made = 0;
    setCageGridMaker({ build: (model, pixel, ask) => { made++; return built(ask?.factor ?? 1, size * MiB); } });
    let objects = [cage(form)];
    setCageDetail(objects[0], 'extra-fine');
    const defaults = { activeShading: 'white', defaultWireframe: false, spawnScale: 1 };
    const history = createHistory(() => ({ objects: captureSceneObjects(objects), defaults, selected: [], points: null, curvePoints: null, polygonPoints: null, editingPivot: null }),
      state => { objects = state.objects.map(row => restoreSceneObject(row, material)); }, sceneHistoryKey);
    await cagesSettled(objects); cageShown(objects[0]);
    // Ten drags, each leaving the Cage at a pose of its own, settled and shown.
    for (let drag = 0; drag < 10; drag++) {
      history.begin(); moved(objects[0], .05); history.commit();
      cageShown(objects[0]); await settled(); cageShown(objects[0]);
    }
    assert.equal(made, 11);
    const steps = [];
    for (let step = 1; step <= 10; step++) {
      history.undo();
      const mesh = objects[0], key = cageGridKey(mesh.userData.cage, cageDetailOf(mesh)), shown = cageShown(mesh);
      steps.push(!shown ? 'gone' : shown.key === key ? 'own' : 'before');
      await settled();
      assert.equal(cageShown(mesh)?.key, key, `${form}, Undo ${step}: its own grid once made`);
    }
    assert.deepEqual([steps.filter(word => word === 'own').length, steps.filter(word => word === 'before').length, made - 11],
      [10 - again, again, again], `${form}: ${steps.join(', ')}`);
  }
});

// A Redo while the grid of a level just chosen is still coming makes the Cage anew at that level, with nothing shown
// before (seen: not drawn until the grid came). It shows the grid it showed before the Redo meanwhile.
test('a Redo while a level\'s grid is still coming draws the Cage from the grid it showed, until that level\'s comes', async () => {
  clearCageGrids();
  const waiting = [];
  setCageGridMaker({ build: (model, pixel, ask) => (ask?.factor ?? 1) === 1 ? built(1) : new Promise(resolve => waiting.push(() => resolve(built(ask.factor)))) });
  let objects = [cage()];
  const defaults = { activeShading: 'white', defaultWireframe: false, spawnScale: 1 };
  const history = createHistory(() => ({ objects: captureSceneObjects(objects), defaults, selected: [], points: null, curvePoints: null, polygonPoints: null, editingPivot: null }),
    state => { objects = state.objects.map(row => restoreSceneObject(row, material)); }, sceneHistoryKey);
  await cagesSettled(objects); cageShown(objects[0]);
  history.begin(); setCageDetail(objects[0], 'extra-fine'); history.commit();
  assert.equal(cageShown(objects[0])?.built.factor, 1, 'chosen: the Balanced grid shown while Extra fine\'s comes');
  history.undo();
  assert.equal(cageShown(objects[0])?.built.factor, 1, 'Undo');
  history.redo();
  assert.equal(cageDetailOf(objects[0]).id, 'extra-fine');
  assert.equal(cageShown(objects[0])?.built.factor, 1, 'Redo, Extra fine\'s grid still coming: not drawn');
  waiting.shift()(); await settled();
  assert.equal(cageShown(objects[0])?.built.factor, 2);
});

test('a Cage at Fine is dragged at Balanced, as quickly as before, and settles at Fine when let go', async () => {
  clearCageGrids();
  const asked = [];
  setCageGridMaker({ build: (model, pixel, ask) => { asked.push(`${pixel ? 'pose' : 'settle'} ${ask?.factor ?? 1}`); return { ...built(ask?.factor ?? 1), preview: !!pixel }; } });
  const box = cage();
  setCageDetail(box, 'fine');
  cageShown(box); await settled();
  startCageDrag(box, .01);
  for (let i = 1; i <= 3; i++) { moved(box, .01); cageShown(box); await settled(); }
  endCageDrag(box);
  await settled();
  assert.deepEqual(asked, ['settle 1.3333333333333333', 'pose 1', 'pose 1', 'pose 1', 'settle 1.3333333333333333']);
  assert.equal(cageShown(box).built.factor, 4 / 3);
});

const builder = await createCageBuilder({ simd: generated('cage.wasm') }, generated('sphere.wasm'), cageLab());

test('through the engine, a drag\'s picture of a Cage at Fine is a Balanced Cage\'s to the bit', async () => {
  const grids = [];
  for (const level of ['balanced', 'fine']) {
    clearCageGrids(); setCageGridMaker(builder);
    const box = cage('curl');
    setCageDetail(box, level);
    await cagesSettled([box]);
    startCageDrag(box, .004);
    moved(box, .02);
    cageShown(box); await settled();
    const shown = cageShown(box);
    assert.equal(shown.built.preview, true, `${level}: the quicker preview`);
    grids.push(shown.built.grid);
    endCageDrag(box);
  }
  assert.equal(Buffer.compare(Buffer.from(grids[0].buffer, grids[0].byteOffset, grids[0].byteLength), Buffer.from(grids[1].buffer, grids[1].byteOffset, grids[1].byteLength)), 0,
    'the picture at Fine is not Balanced\'s');
});

// The page's own meshing (progressive-sdf.ts) works on copies of the scene's objects, which decide whether a Cage takes
// part in what is drawn (sdf.ts asks them isObjectVisible), and are meshed from the grids they show. A Cage's copy carries
// its Detail: drawn and meshed from its grid at its own level, and no grid at another level made for it. Seen failing
// before the change: the copy, with no Detail, asked for a Balanced grid of its own as each pose was let go at Fine or
// Extra fine (the page settled twice, the Balanced build first, in front of the next drag's poses: seen in the browser),
// and was meshed from it. And on a wrong cure: the level handed to the copy but left out of what the meshing compares
// (its copy keeps the level it had when the Cage's level changes, nothing evaluated again).
test('the page\'s meshing copies a Cage\'s Detail: its copy is meshed from the grid at its level, and no other level is made for it', async () => {
  clearCageGrids();
  const asked = [];
  setCageGridMaker({ build: (model, pixel, ask) => { asked.push(ask?.factor ?? 1); return builder.build(model, pixel, ask); } });
  const box = cage();
  box.updateMatrixWorld();
  setCageDetail(box, 'extra-fine');
  const objects = [box];
  await cagesSettled(objects);
  // The meshing helper's stand-in: each job answered with a triangle for each object, when `answer` is called.
  const requests = [], runner = { run: job => new Promise((resolve, reject) => requests.push({ job, resolve, reject })), cancel() {} };
  const answer = async () => {
    for (const { job, resolve } of requests.splice(0)) resolve(job.objects.map(object => ({ id: object.id, limited: false, index: new Uint16Array([0, 1, 2]),
      vertices: new Float32Array([0, 0, 0, 0, 0, 1, .1, 0, 0, 0, 0, 1, 0, .1, 0, 0, 0, 1]) })));
    await settled();
  };
  const meshing = createProgressiveSDF({}, objects, () => {}, runner, () => {});
  /** The keys of the grids the Cage was sent to be meshed with. */
  const meshed = [];
  const sent = () => meshed.push(...requests.flatMap(({ job }) => job.objects).filter(object => object.id === box.uuid).map(object => object.volume.source.key));
  try {
    meshing.update(false); sent(); await answer(); meshing.update(false); sent(); await answer();
    assert.deepEqual(asked, [2], 'the levels made for it');
    assert.ok(meshed.length && meshed.every(key => key === cageShown(box).key), `meshed from another grid than its own: ${meshed.join(', ')}`);
    // Its level changed: the copy follows, meshed from the new level's grid.
    setCageDetail(box, 'fine');
    await cagesSettled(objects);
    meshed.length = 0;
    meshing.update(false); sent(); await answer(); meshing.update(false); sent(); await answer();
    assert.deepEqual(asked, [2, 4 / 3]);
    assert.ok(meshed.length && meshed.every(key => key === cageShown(box).key), `still meshed at the level it had: ${meshed.join(', ')}`);
  } finally { meshing.dispose(); }
});

/** The helper's own work (cage-build.ts) on an engine that is told `grow` (its grid at Extra fine `dims` nodes, past
 * the limits) or made to stop part way (`trap`: at which factors, once each). `restarts` counts its fresh engines. */
async function riggedBuilder({ grow, trap = [] } = {}) {
  const rig = { restarts: 0, trapped: [] };
  const wrap = real => ({
    get simd() { return real.simd; }, get heap() { return real.heap; },
    settle(model, detail = 1, choose) {
      if (trap.includes(detail) && !rig.trapped.includes(detail)) { rig.trapped.push(detail); throw new WebAssembly.RuntimeError('unreachable'); }
      return real.settle(model, detail, choose && (layout => choose(factor => factor === 2 && grow ? { ...layout(factor), dims: grow } : layout(factor))));
    },
    preview: (...args) => real.preview(...args), layout: factor => factor === 2 && grow ? { ...real.layout(factor), dims: grow } : real.layout(factor),
    grid: () => real.grid(), trueGrid: () => real.trueGrid(), surfacePoints: () => real.surfacePoints(), surfaceParts: () => real.surfaceParts(), surfaceSkin: () => real.surfaceSkin(), field: (...at) => real.field(...at), surface: () => real.surface(),
    restart() { rig.restarts++; return wrap(real.restart()); },
  });
  rig.builder = await createCageBuilder({ simd: generated('cage.wasm') }, generated('sphere.wasm'), cageLab(), async (...given) => wrap(await loadCageModule(...given)));
  return rig;
}

test('a pose past the limits at Extra fine is built at Fine and says why; asked for exactly, it is not built', async () => {
  const { builder: rigged } = await riggedBuilder({ grow: [300, 300, 200] });
  const made = rigged.build(cageForm('box'), 0, { factor: 2 });
  assert.equal(made.factor, 4 / 3);
  assert.equal(made.short, 'at Extra fine this pose would hold 18.0 million samples, and a Cage takes 16.8 million');
  assert.deepEqual(made.sizes.map(size => size.dims.join('x')), ['105x105x105', '130x130x130', '300x300x200']);
  assert.ok(Math.abs(made.voxel - .299) < .001, `built at Fine's step: ${made.voxel}`);
  assert.throws(() => rigged.build(cageForm('box'), 0, { factor: 2, exact: true }), { message: 'its grid would hold 18.0 million samples, and a Cage takes 16.8 million' });
  assert.equal(rigged.build(cageForm('box'), 0, { factor: 4 / 3 }).short, undefined, 'Fine fits');
});

test('an engine that stops part way at Extra fine is started afresh and the grid built at Fine, saying why', async () => {
  const rig = await riggedBuilder({ trap: [2] });
  const made = rig.builder.build(cageForm('box'), 0, { factor: 2 });
  assert.deepEqual([made.factor, made.short, rig.restarts], [4 / 3, 'Extra fine could not be made (the cage engine stopped part way, perhaps for want of memory)', 1]);
  // The fresh engine builds what it is asked after.
  assert.equal(rig.builder.build(cageForm('box'), 0, { factor: 2 }).factor, 2);
  // Asked for exactly, not built at all, and said so in plain words; at Balanced, nothing below to try.
  const strict = await riggedBuilder({ trap: [4 / 3, 1] });
  assert.throws(() => strict.builder.build(cageForm('box'), 0, { factor: 4 / 3, exact: true }), { message: 'the cage engine stopped part way, perhaps for want of memory' });
  assert.throws(() => strict.builder.build(cageForm('box'), 0, { factor: 1 }), { message: 'the cage engine stopped part way, perhaps for want of memory' });
  assert.equal(strict.restarts, 2);
  assert.equal(strict.builder.build(cageForm('box')).factor, 1);
});

// Esper's geometry module makes a Cage's grid in a converted mesh's form after the cage engine's work (cage-build.ts).
// A trap there (WebAssembly's stop, as when it runs out of memory) is its own: said so, and a fresh copy of it takes its
// place, as the page's other helpers do after a trap (chunk-worker.ts); the cage engine is not started afresh for it.
// Seen failing before: said as the cage engine's, the engine started afresh, and the retry at Fine made on the module
// that had stopped. And on two wrong cures: the words mended but the same module used again, and both started afresh.
test('a trap in Esper\'s geometry module as a Cage\'s grid is made is said as its own, and a fresh copy of it takes its place', async () => {
  const original = { instantiate: WebAssembly.instantiate, Instance: WebAssembly.Instance };
  // (The geometry module's first copy made to stop once in its grid; its fresh copies counted.)
  let traps = 1, calls = 0, fresh = 0;
  WebAssembly.instantiate = async (...args) => {
    const made = await original.instantiate.apply(WebAssembly, args);
    const exports = made.instance?.exports;
    if (!exports?.nv_grid_from_samples) return made;
    const stopping = { ...exports, nv_grid_from_samples: (...given) => {
      calls++;
      if (traps > 0) { traps--; throw new WebAssembly.RuntimeError('unreachable'); }
      return exports.nv_grid_from_samples(...given);
    } };
    return { ...made, instance: { exports: stopping } };
  };
  WebAssembly.Instance = function Instance(module, imports) {
    const made = new original.Instance(module, imports);
    if (made.exports.nv_grid_from_samples) fresh++;
    return made;
  };
  try {
    const rig = await riggedBuilder();
    const made = rig.builder.build(cageForm('box'), 0, { factor: 2 });
    assert.deepEqual([made.factor, made.short, rig.restarts, fresh, calls],
      [4 / 3, 'Extra fine could not be made (Esper\'s geometry module stopped part way, perhaps for want of memory)', 0, 1, 1]);
    // The fresh copy makes what it is asked after.
    assert.equal(rig.builder.build(cageForm('box'), 0, { factor: 2 }).factor, 2);
    assert.equal(calls, 1, 'the module that stopped used again');
  } finally { Object.assign(WebAssembly, original); }
});

test('a level chosen in the Inspector that cannot be made is put back, the grid the Cage had shown all along', async () => {
  clearCageGrids();
  const back = [];
  setCageGridMaker({ build: (model, pixel, ask) => {
    if (ask?.factor === 2) throw new Error('its grid would hold 18.0 million samples, and a Cage takes 16.8 million');
    return built(ask?.factor ?? 1);
  } }, undefined, put => { back.push(put); setCageDetail(put.mesh, put.from); });
  const box = cage();
  await cagesSettled([box]);
  const balanced = cageShown(box);
  setCageDetail(box, 'extra-fine'); cageDetailChanged(box, 'balanced', 7);
  assert.equal(cageShown(box)?.built, balanced.built);
  await settled();
  assert.deepEqual(back.map(({ mesh, ...put }) => ({ mesh: mesh === box, ...put })),
    [{ mesh: true, from: 'balanced', to: 'extra-fine', why: 'its grid would hold 18.0 million samples, and a Cage takes 16.8 million', token: 7 }]);
  assert.equal(cageDetailOf(box).id, 'balanced');
  assert.equal(cageShown(box)?.built, balanced.built, 'the Cage gone');
  assert.equal(cageFailure(box), undefined);
  // Chosen again, it is tried again; and once made, the change stands. A level set any other way (an Undo, an opened
  // project) is not put back: what cannot be made is said, as before.
  setCageDetail(box, 'extra-fine'); cageDetailChanged(box, 'balanced', 8);
  cageShown(box); await settled();
  assert.equal(back.length, 2, 'not tried again');
  setCageDetail(box, 'extra-fine');
  cageShown(box); await settled();
  assert.equal(back.length, 2, 'put back, though not chosen in the Inspector');
  assert.equal(cageFailure(box), 'its grid would hold 18.0 million samples, and a Cage takes 16.8 million');
});

// The page's meshing (progressive-sdf.ts) looks at its copies of the scene's Cages before anything looks at the Cages
// themselves (main.ts modifiers.update), so on the page a level chosen in the Inspector is mostly asked for by a copy
// first. A copy asks as the Cage it stands for would: exactly, where that Cage's level was just chosen, and what cannot
// be made is put back for the Cage itself. Before, the choice was looked up for the object asked about, the copy, for
// which none was recorded: the level was asked for as any other and built at the level below, nothing put back (the
// proofs verifier of 22 December, in the browser; the test above hands cageShown the Cage itself). A level set any other
// way is asked for as any other by the copy too. Through the engine, Extra fine refused as the helper refuses it. Seen
// failing before the change: the copy asked for the level chosen as any other, not exactly. And on wrong cures, each
// failing here: the choice found for the Cage, but still held to the copy once the level is refused (nothing put back);
// the copy handed to what puts the level back, and the choice let go of for it (kept for the Cage); and every level a
// copy asks for asked exactly (a level set otherwise asked for twice).
test('a level chosen in the Inspector is asked for exactly by the page\'s meshing too, which looks at its copy of the Cage, and put back for the Cage itself', async () => {
  clearCageGrids();
  const WHY = 'the cage engine stopped part way, perhaps for want of memory';
  const asked = [], back = [];
  setCageGridMaker({ build: (model, pixel, ask) => {
    const factor = ask?.factor ?? 1;
    asked.push(`${factor === 2 ? 'Extra fine' : factor === 1 ? 'Balanced' : 'Fine'}${ask?.exact ? ', exactly' : ''}`);
    if (factor < 2) return builder.build(model, pixel, ask);
    if (ask.exact) throw new Error(WHY);
    return { ...builder.build(model, pixel, { factor: 4 / 3 }), short: `Extra fine could not be made (${WHY})` };
  } }, undefined, put => { back.push(put); setCageDetail(put.mesh, put.from); });
  const box = cage();
  box.updateMatrixWorld();
  const objects = [box];
  await cagesSettled(objects);
  const balanced = cageShown(box);
  // The meshing helper's stand-in: each job answered with a triangle for each object, when `answer` is called.
  const requests = [], runner = { run: job => new Promise((resolve, reject) => requests.push({ job, resolve, reject })), cancel() {} };
  const answer = async () => {
    for (const { job, resolve } of requests.splice(0)) resolve(job.objects.map(object => ({ id: object.id, limited: false, index: new Uint16Array([0, 1, 2]),
      vertices: new Float32Array([0, 0, 0, 0, 0, 1, .1, 0, 0, 0, 0, 1, 0, .1, 0, 0, 0, 1]) })));
    await settled();
  };
  const meshing = createProgressiveSDF({}, objects, () => {}, runner, () => {});
  try {
    meshing.update(false); await answer(); meshing.update(false); await answer();
    // Extra fine chosen in the Inspector (main-tools.ts): the page's meshing looks first, at its copy, then the Cage.
    setCageDetail(box, 'extra-fine'); cageDetailChanged(box, 'balanced', 7);
    meshing.update(false);
    assert.equal(asked.slice(1).join('; '), 'Extra fine, exactly', 'how the meshing\'s copy asked for the level chosen');
    cageShown(box); await settled();
    assert.deepEqual(back.map(({ mesh, ...put }) => ({ mesh: mesh === box, ...put })), [{ mesh: true, from: 'balanced', to: 'extra-fine', why: WHY, token: 7 }]);
    assert.equal(cageDetailOf(box).id, 'balanced');
    meshing.update(false); await answer();
    assert.deepEqual([cageShown(box)?.built === balanced.built, cageFailure(box), asked.slice(1).join('; ')], [true, undefined, 'Extra fine, exactly']);
    // The level set any other way (an Undo, an opened project): asked for as any other, by the copy too, built at the
    // level below and said; nothing is put back.
    setCageDetail(box, 'extra-fine');
    meshing.update(false); cageShown(box); await settled();
    const shown = cageShown(box);
    assert.deepEqual([asked.slice(2).join('; '), back.length, cageDetailOf(box).id, shown?.built.factor, shown?.built.short],
      ['Extra fine', 1, 'extra-fine', 4 / 3, `Extra fine could not be made (${WHY})`]);
  } finally { meshing.dispose(); }
});

// An export (and Bake SDF, Mesh Master, the Hollower: cagesSettled) waiting while a level chosen in the Inspector is
// still coming takes the Cage at that level once its grid comes; and where that grid cannot be made, at the level put
// back, whose grid the Cage had shown all along and which goes into the file: not named as left out (the review of the
// joined branch, 21 December: Export STL pressed while Extra fine was coming wrote Cage 1 at Balanced, and said "Cage 1
// was left out: its form could not be made (its grid would hold 18.0 million samples, and a Cage takes 16.8 million)"),
// but as taken at that level, and why (since 24 December: until then it was not named at all).
// Put back both ways the page has known (main.ts putCageDetailBack): set on the Cage; and undone, the Cage made anew in
// its place, as it was until 24 December where the choice was still the last step. Seen failing before the change:
// named as left out where the choice was undone. And on a wrong cure: a Cage whose chosen level is still coming taken
// at the level it came from (the export went on before the chosen level's grid came). (A cure that names no Cage whose
// chosen level was refused, the Cage taken as it shows, passes here: the grid it goes back to is the one it showed, and
// kept.)
test('an export waiting for a level chosen in the Inspector takes the Cage at that level once made, or at the level put back, not naming it as left out', async () => {
  const PAST = 'its grid would hold 18.0 million samples, and a Cage takes 16.8 million';
  for (const [chosen, way] of [['fine', 'made'], ['extra-fine', 'undone'], ['extra-fine', 'set']]) {
    clearCageGrids();
    const asked = [], waiting = [], box = cage();
    let live = box;
    setCageGridMaker({ build: (model, pixel, ask) => new Promise((resolve, reject) => waiting.push(() => {
      asked.push(`${ask?.factor ?? 1}${ask?.exact ? ' exact' : ''}`);
      if ((ask?.factor ?? 1) === 2) reject(new Error(PAST)); else resolve(built(ask?.factor ?? 1));
    })) }, undefined, ({ mesh, from }) => {
      if (way === 'set') { setCageDetail(mesh, from); return; }
      // (Undone: the Cage made anew in its place at the level it had, the one the export was given left as it was.)
      live = cage(); live.uuid = mesh.uuid; live.userData.cage = mesh.userData.cage; setCageDetail(live, from);
    });
    cageShown(box); waiting.shift()(); await settled();
    const balanced = cageShown(box);
    setCageDetail(box, chosen); cageDetailChanged(box, 'balanced', 1);
    cageShown(box);
    // Export pressed while the chosen level's grid is coming: it waits for that grid.
    let left;
    const exported = cagesSettled([box]).then(answer => { left = answer; });
    await settled();
    assert.equal(left, undefined, `${chosen}: the export went on before the grid chosen came`);
    waiting.shift()(); await exported;
    assert.deepEqual(left, way === 'made' ? [] : [{ name: box.name, reason: PAST, back: { chosen: 'Extra fine', now: 'Balanced' } }], `${chosen}, ${way}`);
    const shows = cageShown(live);
    if (way === 'made') assert.deepEqual([cageDetailOf(box).id, shows.built.factor], ['fine', 4 / 3]);
    else assert.deepEqual([cageDetailOf(live).id, shows.built === balanced.built], ['balanced', true], way);
    assert.deepEqual(asked, ['1', `${chosen === 'fine' ? 4 / 3 : 2} exact`], `${chosen}, ${way}: asked again`);
  }
});

// A level chosen for several Cages is one step, taken back whole where one of them cannot be made at it (main.ts
// putCageDetailBack): the others go back too, though their own grids came, and are taken at the level they went back to.
// So each is answered for, with the reason of the one refused, whether that one was waited for or not (an export of the
// other alone). Seen failing before the changes of 24 December: neither named; then the other alone named with no
// reason. Wrong cures, each run and failing here: the refused Cage alone named; the others named without the reason; the
// reason taken from any Cage of the wait whose form could not be made (Cage 3's, in the helper's trouble).
test('a level chosen for two Cages that goes back for both, the second refused: a wait answers for each it waited for, taken at the level it went back to', async () => {
  const PAST = 'its grid would hold 18.0 million samples, and a Cage takes 16.8 million', back = { chosen: 'Extra fine', now: 'Balanced' }, seen = {};
  for (const waited of ['both', 'the first alone', 'a third in the helper\'s trouble, and the first']) {
    clearCageGrids();
    const one = cage(), two = cage(), three = cage(), answers = {}; one.name = 'Cage 1'; two.name = 'Cage 2'; three.name = 'Cage 3'; moved(two, .2);
    const at = mesh => mesh.userData.cage.verts[0][0];
    // (Put back as main.ts putCageDetailBack puts it back, and answers: the step whole, and each Cage it went back for.)
    setCageGridMaker({ build: (model, pixel, ask) => model.verts[0][0] === at(three) && at(three) !== at(one) ? Promise.reject(trouble('The cage helper stopped.'))
      : (ask?.factor ?? 1) === 1 ? Promise.resolve(built(1)) : new Promise((resolve, reject) => {
        if (model.verts[0][0] === at(two)) answers.two = () => reject(new Error(PAST)); else answers.one = () => resolve(built(2));
      }) }, undefined, ({ from }) => { for (const mesh of [one, two]) setCageDetail(mesh, from); return [one, two]; });
    for (const mesh of [one, two, three]) cageShown(mesh);
    await settled();
    for (const mesh of [one, two, three]) cageShown(mesh);
    for (const mesh of [one, two]) setCageDetail(mesh, 'extra-fine');
    for (const mesh of [one, two]) { cageDetailChanged(mesh, 'balanced', 1); cageShown(mesh); }
    // (Cage 3's points moved, and the helper in trouble over them.)
    if (waited.startsWith('a third')) moved(three, .4);
    const wait = cagesSettled(waited === 'both' ? [one, two] : waited === 'the first alone' ? [one] : [three, one]);
    answers.two(); await settled(); answers.one();
    seen[waited] = { left: await wait, levels: [one, two].map(mesh => cageDetailOf(mesh).id) };
  }
  const levels = ['balanced', 'balanced'], first = { name: 'Cage 1', reason: PAST, back };
  assert.deepEqual(seen, { both: { left: [first, { name: 'Cage 2', reason: PAST, back }], levels }, 'the first alone': { left: [first], levels },
    'a third in the helper\'s trouble, and the first': { left: [{ name: 'Cage 3', reason: 'The cage helper stopped.', drawn: true }, first], levels } });
});

// The Cage changed since a level was chosen for it: a blend typed, say. That level then goes back during a wait, for the
// grid asked for as it was chosen cannot be made, or another Cage's, chosen in the same step; and the Cage's grid at the
// level it goes back to, as the Cage is now, has never been asked for. The wait ended with that one still to come, and
// answered "Cage 1 is written at Balanced" of the form it had before the blend (the review of the joined branch's mends,
// 24 December; seen failing before the change, both ways). Wrong cures, each run and failing here: that grid asked for,
// but not waited for; and waited for only where the level chosen for the Cage itself was still on its way at the press.
test('a Cage changed after a level was chosen for it, the level going back during a wait, is waited for as it is now at the level it goes back to', async () => {
  const PAST = 'its grid would hold 18.0 million samples, and a Cage takes 16.8 million', seen = {};
  for (const refused of ['Cage 1', 'Cage 2']) {
    clearCageGrids();
    const one = cage(), two = cage(), both = [one, two], asked = [], steps = []; one.name = 'Cage 1'; two.name = 'Cage 2'; moved(two, .2);
    setCageGridMaker({ build: (model, pixel, ask) => new Promise((resolve, reject) => {
      const name = model.verts[0][0] === two.userData.cage.verts[0][0] ? 'Cage 2' : 'Cage 1';
      // (Asked for as it was chosen, exactly, a level past the limits is refused; as any other grid, built at the level below.)
      asked.push({ what: `${name}${model.blend === .3 ? ', blended' : ''}, at ${{ 1: 'Balanced', 2: 'Extra fine' }[ask.factor]}`,
        answer: () => ask.exact && name === refused ? reject(new Error(PAST)) : resolve(built(ask.exact ? ask.factor : Math.min(ask.factor, 4 / 3))) });
    }) }, undefined, ({ from }) => { for (const mesh of both) setCageDetail(mesh, from); return both; });
    const answer = async what => { const at = asked.findIndex(entry => entry.what === what); assert.ok(at >= 0, `${what}: not asked for`); asked.splice(at, 1)[0].answer(); await settled(); };
    for (const mesh of both) { cageShown(mesh); await answer(`${mesh.name}, at Balanced`); cageShown(mesh); }
    for (const mesh of both) setCageDetail(mesh, 'extra-fine');
    for (const mesh of both) { cageDetailChanged(mesh, 'balanced', 1); cageShown(mesh); }
    // (Where Cage 2's is the one refused, Cage 1's own has come before the blend is typed and the export pressed.)
    if (refused === 'Cage 2') { await answer('Cage 1, at Extra fine'); assert.equal(cageShown(one).built.factor, 2); }
    one.userData.cage = { ...one.userData.cage, blend: .3 };
    let left; const wait = cagesSettled([one]).then(answered => { left = answered; }), step = async what => { await answer(what); steps.push(`${what}: ${left ? 'over' : 'waiting'}`); };
    await settled();
    if (refused === 'Cage 1') await step('Cage 1, at Extra fine');
    await step('Cage 2, at Extra fine'); await step('Cage 1, blended, at Extra fine');
    if (!left) await step('Cage 1, blended, at Balanced');
    await wait;
    seen[refused] = { steps, left, still: cageAwaited(one), newest: cageShown(one).key === cageKey(one.userData.cage) };
  }
  const steps = ['Cage 2, at Extra fine: waiting', 'Cage 1, blended, at Extra fine: waiting', 'Cage 1, blended, at Balanced: over'];
  const wanted = { left: [{ name: 'Cage 1', reason: PAST, back: { chosen: 'Extra fine', now: 'Balanced' } }], still: false, newest: true };
  assert.deepEqual(seen, { 'Cage 1': { steps: ['Cage 1, at Extra fine: waiting', ...steps], ...wanted }, 'Cage 2': { steps, ...wanted } });
});

// A Cage and its duplicate share a grid still coming, though the level was chosen in the Inspector for the one alone, as
// where it is copied and pasted just after the choice. Refused, the level goes back for that one; the other's grid is asked for
// again, as any other, and built at the level below. The wait took the refusal for the other's answer as well: an export
// left the duplicate out of the file, and said so, though it came on show a moment later; and where the form of both had
// just been changed (a blend typed with both selected), a command read the other's as it was before (24 December, from
// the reviewer's random scenes). Seen failing before the change, both ways. Wrong cures, each run and failing here: asked
// for again, but not waited for; and only where the other had nothing to show.
test('a wait for a Cage that shares a level\'s grid with the Cage it was chosen for goes on, that level refused, to the grid made for it alone', async () => {
  const PAST = 'its grid would hold 18.0 million samples, and a Cage takes 16.8 million', seen = {};
  for (const shown of [false, true]) {
    clearCageGrids();
    const one = cage(), two = cage(), asked = []; one.name = 'Cage 1'; two.name = 'Cage 2';
    setCageGridMaker({ build: (model, pixel, ask) => (ask?.factor ?? 1) === 1 ? built(1) : new Promise((resolve, reject) => {
      asked.push({ exact: !!ask.exact, answer: () => ask.exact ? reject(new Error(PAST)) : resolve(built(4 / 3)) });
    }) }, undefined, ({ mesh, from }) => { setCageDetail(mesh, from); return [mesh]; });
    for (const mesh of shown ? [one, two] : [one]) cageShown(mesh);
    await settled();
    for (const mesh of shown ? [one, two] : [one]) cageShown(mesh);
    // (Both blended: of one form still, not the one shown.)
    if (shown) for (const mesh of [one, two]) mesh.userData.cage = { ...mesh.userData.cage, blend: .3 };
    setCageDetail(two, 'extra-fine');
    setCageDetail(one, 'extra-fine'); cageDetailChanged(one, 'balanced', 1);
    cageShown(one); cageShown(two);
    let left; const wait = cagesSettled([one, two]).then(answer => { left = answer; }), asks = [], over = [];
    await settled();
    for (let i = 0; i < 4 && asked.length; i++) { const { exact, answer } = asked.shift(); asks.push(exact ? 'exactly' : 'as any other'); answer(); await settled(); over.push(!!left); }
    await wait;
    seen[shown ? 'shown before' : 'just made'] = { asks, over, left, shows: cageShown(two)?.built.factor, newest: cageShown(two)?.key.startsWith(cageKey(two.userData.cage)) };
  }
  const wanted = { asks: ['exactly', 'as any other'], over: [false, true], left: [{ name: 'Cage 1', reason: PAST, back: { chosen: 'Extra fine', now: 'Balanced' } }], shows: 4 / 3, newest: true };
  assert.deepEqual(seen, { 'just made': wanted, 'shown before': wanted });
});

// An export waiting for a Cage's settle that a newer pose of that Cage drops before it is begun (cage-requests.ts
// cageOvertaken) asks for that grid again, and goes on once it has come, rather than naming the Cage as left out ("A
// newer pose of this Cage came first."). Not reached on the page today, the review of the joined branch found (21
// December: no pose comes while an export holds the scene), and held by no test: a guard, held here, the pose asked
// for while the export waits through the page's own asking of the helper. Seen failing with the asking again taken out
// of cagesSettled: the Cage named as left out.
test('an export waiting for a Cage\'s settle that a newer pose of it drops asks for that grid again', async () => {
  clearCageGrids();
  const { started, start, answer } = helpers();
  setCageGridMaker(createCageRequests(new Uint8Array(8), start, { simd: 'simd.wasm', plain: 'plain.wasm' }));
  const other = cage(), box = cage();
  moved(other, .2);
  // The helper makes the other Cage's grid; the box's settle waits behind it, and an export waits for that.
  cageShown(other); cageShown(box);
  let left;
  const exported = cagesSettled([box]).then(answer => { left = answer; });
  // A pose of the box, its points dragged: its settle, not yet begun, dropped.
  startCageDrag(box, .01); moved(box, .1); cageShown(box); await settled();
  const [helper] = started, sent = () => helper.sent.slice(1).map(message => `${message.pixel ? 'pose' : 'settle'} ${message.factor ?? 1}`);
  for (let i = 0; i < 3; i++) { answer(helper); await settled(); }
  await exported;
  assert.deepEqual(left, []);
  assert.deepEqual(sent(), ['settle 1', 'pose 1', 'settle 1'], 'the box\'s grid asked for again after the pose');
});

// An export of a Cage whose grid was made way for while the Cage still shows it takes that grid as it is, not made
// again (cagesSettled, keptAgain). Not reached on the page today, the review of the joined branch found (a grid a Cage
// shows is never made way for: keep), and held by no test: a guard, held here, the grid forgotten as if made way for
// by clearCageGrids, the tests' own. Seen failing with keptAgain taken out of cagesSettled: the grid made again.
test('an export takes the grid a Cage still shows as it is, though it was made way for, not made again', async () => {
  clearCageGrids();
  let builds = 0;
  setCageGridMaker({ build: (model, pixel, ask) => { builds++; return built(ask?.factor ?? 1); } });
  const box = cage();
  cageShown(box); await settled();
  const shown = cageShown(box);
  clearCageGrids();
  assert.deepEqual(await cagesSettled([box]), []);
  assert.deepEqual([builds, cageShown(box).built === shown.built], [1, true]);
});

/** Stand-ins for the helper (a Worker), as the page starts them: what each was sent, and whether it was put away. */
function helpers() {
  const started = [];
  const start = () => {
    const helper = { sent: [], stopped: false, postMessage(message) { this.sent.push(message); }, terminate() { this.stopped = true; } };
    started.push(helper); return helper;
  };
  /** The helper answers the grid it was given last, of `heap` bytes in all. */
  const answer = (helper, heap = 0) => {
    const request = helper.sent.at(-1);
    helper.onmessage({ data: { id: request.id, type: 'built', built: { ...built(request.factor ?? 1), preview: !!request.pixel, heap } } });
  };
  return { started, start, answer };
}

// A level chosen in the Inspector is made exactly, or put back (cageDetailChanged). A drag begun before its grid has
// come is another matter: the pose let go is settled as any drag's is, at the finest level that fits, the level kept and
// what was built said (CageBuilt `short`). Seen failing before: the pose let go was asked for exactly, refused past the
// limits, and the level put back (and, where the chosen level could not be made for the pose before the drag, put back
// in the middle of the drag). And on two wrong cures: the choice let go of at the drag's end, not its start (the second
// case: put back in the middle of the drag), and the let-go settle asked for as a drag's only while the drag is on
// record (it has ended by then).
test('a drag let go while a level chosen in the Inspector is still coming settles as any drag does, the level kept', async () => {
  for (const before of ['made', 'refused']) {
    clearCageGrids();
    const back = [], asked = [], waiting = [], box = cage(), first = box.userData.cage;
    const PAST = 'its grid would hold 18.0 million samples, and a Cage takes 16.8 million';
    setCageGridMaker({ build: (model, pixel, ask) => new Promise((resolve, reject) => waiting.push(() => {
      asked.push(`${pixel ? 'pose' : 'settle'} ${ask?.factor ?? 1}${ask?.exact ? ' exact' : ''}`);
      // At Extra fine the pose dragged to is past the limits, and so (in the second case) is the one before.
      const past = (ask?.factor ?? 1) === 2 && (model.verts[0][0] !== first.verts[0][0] || before === 'refused');
      if (pixel) resolve({ ...built(1), preview: true });
      else if (!past) resolve(built(ask?.factor ?? 1));
      else if (ask.exact) reject(new Error(PAST));
      else resolve({ ...built(4 / 3), short: `at Extra fine this pose would ${PAST.replace('its grid would ', '')}` });
    })) }, undefined, put => { back.push(put); setCageDetail(put.mesh, put.from); });
    cageShown(box); waiting.shift()(); await settled();
    setCageDetail(box, 'extra-fine'); cageDetailChanged(box, 'balanced', 1);
    cageShown(box);
    // Before its grid comes, a point dragged: its pose asked for; then the Inspector's grid answered, and the pose.
    startCageDrag(box, .01); moved(box, .1); cageShown(box);
    waiting.shift()(); await settled();
    waiting.shift()(); await settled(); cageShown(box);
    endCageDrag(box);
    waiting.shift()(); await settled();
    assert.deepEqual(back.map(put => `${put.to} put back to ${put.from}: ${put.why}`), [], `${before}: the level put back`);
    assert.equal(cageDetailOf(box).id, 'extra-fine');
    const shown = cageShown(box);
    assert.deepEqual([shown.built.factor, shown.built.short], [4 / 3, 'at Extra fine this pose would hold 18.0 million samples, and a Cage takes 16.8 million']);
    assert.deepEqual(asked, ['settle 1', 'settle 2 exact', 'pose 1', 'settle 2'], before);
  }
});

test('the helper is given one grid at a time: a drag\'s pose goes before the settles waiting, and drops its own Cage\'s', async () => {
  const { started, start, answer } = helpers(), model = cageForm('box');
  const requests = createCageRequests(new Uint8Array(8), start, { simd: 'simd.wasm', plain: 'plain.wasm' });
  const done = [], track = (name, promise) => promise.then(() => done.push(name), error => done.push(`${name}: ${error.name}`));
  track('A settles', requests.build(model, 0, { factor: 4 / 3, owner: 'A' }));
  track('B settles', requests.build(model, 0, { factor: 1, owner: 'B' }));
  track('A settles again', requests.build(model, 0, { factor: 2, owner: 'A' }));
  track('export', requests.build(model, 0, { factor: 2 }));
  const [helper] = started, sent = () => helper.sent.slice(1).map(message => `${message.pixel ? 'pose' : 'settle'} ${message.factor ?? 1}`);
  assert.deepEqual(sent(), ['settle 1.3333333333333333'], 'given more than one at a time');
  // A pose of A: before every settle waiting, and A's settle not yet begun dropped; the one being made goes on.
  track('A\'s pose', requests.build(model, .01, { factor: 1, owner: 'A' }));
  await settled();
  assert.deepEqual(done, [`A settles again: ${CAGE_OVERTAKEN}`]);
  for (let i = 0; i < 4; i++) { answer(helper); await settled(); }
  assert.deepEqual(sent(), ['settle 1.3333333333333333', 'pose 1', 'settle 1', 'settle 2']);
  assert.deepEqual(done.slice(1), ['A settles', 'A\'s pose', 'B settles', 'export']);
  // At Balanced the request is as it was before Cages had a Detail.
  assert.deepEqual(Object.keys(helper.sent[3]).sort(), ['id', 'model', 'type']);
});

/** A stand-in for the page's timers (cage-requests.ts `later`): each wait kept, run when `quiet` says the time has
 * passed, unless called off. */
function clock() {
  const waits = [];
  return {
    waits,
    later: (run, ms) => { const wait = { run, ms, off: false }; waits.push(wait); return () => { wait.off = true; }; },
    quiet: () => { for (const wait of waits.splice(0)) if (!wait.off) wait.run(); },
  };
}

// The quiet moment (cage-requests.ts CAGE_HELPER_QUIET_MS) is told by the stand-in for the page's timers. Seen failing
// before: put away as soon as it had nothing to make.
test('a helper grown past 256 MiB is put away once nothing has been asked of it for a while after a settle, while no Cage is at Extra fine, and a fresh one started', async () => {
  for (const [heap, allowed, fresh] of [[CAGE_HELPER_FRESH_AFTER + 1, true, true], [CAGE_HELPER_FRESH_AFTER, true, false], [CAGE_HELPER_FRESH_AFTER + 1, false, false]]) {
    const { started, start, answer } = helpers(), model = cageForm('box'), time = clock();
    const requests = createCageRequests(new Uint8Array(8), start, { simd: 'simd.wasm', plain: 'plain.wasm' }, () => allowed, time.later);
    const first = requests.build(model), second = requests.build(model);
    answer(started[0], heap); await first; time.quiet();
    assert.equal(started.length, 1, 'put away with a grid still to make');
    answer(started[0], heap); await second;
    assert.equal(started.length, 1, 'put away at once');
    assert.deepEqual(time.waits.map(wait => wait.ms), heap > CAGE_HELPER_FRESH_AFTER ? [CAGE_HELPER_QUIET_MS] : []);
    time.quiet();
    assert.deepEqual([started[0].stopped, started.length], [fresh, fresh ? 2 : 1], `${heap} bytes, ${allowed ? 'no Cage at Extra fine' : 'a Cage at Extra fine'}`);
    if (fresh) {
      assert.equal(started[1].sent[0].type, 'init', 'the fresh helper starts its engine at once');
      const third = requests.build(model);
      answer(started[1]);
      assert.equal((await third).factor, 1);
    }
  }
});

// A helper put away between two poses of a drag, or just as a drag begins after letting go, keeps the drag's next
// picture waiting while a fresh one starts (0.4 s in the browser). Seen failing before: the helper put away whenever it
// had nothing to make, between two poses too. And on two wrong cures: put away just after a settle (in front of a drag
// begun soon after letting go), and after any answer once a while has passed (in the middle of a drag held still).
test('a helper grown past 256 MiB is not put away during a drag, nor in front of a drag begun soon after letting go', async () => {
  const { started, start, answer } = helpers(), model = cageForm('box'), time = clock(), big = CAGE_HELPER_FRESH_AFTER + 1;
  const requests = createCageRequests(new Uint8Array(8), start, { simd: 'simd.wasm', plain: 'plain.wasm' }, () => true, time.later);
  const pose = () => requests.build(model, .01, { factor: 1, owner: 'A' }), settle = () => requests.build(model, 0, { factor: 1, owner: 'A' });
  // A drag's poses, one at a time, each answered before the next is asked for: nothing waiting between them, and a while
  // may pass between two (the point held still).
  for (let i = 0; i < 3; i++) {
    const asked = pose(); answer(started[0], big); await asked; time.quiet();
    assert.equal(started.length, 1, 'put away during the drag');
  }
  // Let go, and a drag begun soon after: its poses go to the helper as it is.
  const letGo = settle(); answer(started[0], big); await letGo;
  // (Cells asked for as Shift goes down over a face, and no pull made of them: the wait begins again.)
  const cells = requests.edit(model, { kind: 'open', faces: [] }); started[0].onmessage({ data: { id: started[0].sent.at(-1).id, type: 'edited', edited: { model } } }); await cells;
  assert.deepEqual(time.waits.map(wait => wait.off), [true, false], 'called off by the edit, and begun again after it');
  const next = pose();
  assert.equal(started.length, 1, 'put away in front of a drag begun after letting go');
  answer(started[0], big); await next; time.quiet();
  assert.equal(started.length, 1, 'put away during the second drag');
  // Let go again, and nothing asked for a while: put away, and a fresh helper started.
  const last = settle(); answer(started[0], big); await last;
  assert.equal(started.length, 1);
  time.quiet();
  assert.deepEqual([started[0].stopped, started.length], [true, 2]);
});

// A Detail change or a deletion that leaves no Cage at Extra fine may ask the helper for nothing (the grids wanted are
// kept), so no settle comes to begin the quiet moment, and the helper stayed grown past 256 MiB for the session (the
// final review of 22 December, loading finding 0). The page now asks for the same check then (cage-volumes.ts
// cagesChanged: from the Inspector's Detail, cageDetailChanged, and from every change of the scene's objects, main.ts:
// a deletion, Undo and Redo, an opened project or a new scene), with the same guards: at a quiet moment, nothing being
// made or waiting, the wait called off by anything asked meanwhile. Where no Cage is left, the helper is put away and
// none started, until a Cage asks for a grid again, which starts one as the first did. Wired as the page wires it, the
// page's Cages read by the two tests main.ts gives (cage-client.ts). Seen failing before the change: the grown helper
// kept after the Detail change, the first step to fail. And on wrong cures, each failing here: the check made at once,
// not at a quiet moment; the wait not called off by a drag's pose asked meanwhile (put away in the middle of the drag);
// a fresh helper started with no Cage left; the check asked for after a deletion but not after a Detail change.
test('a helper grown past 256 MiB is let go at a quiet moment once a Detail change or a deletion leaves no Cage at Extra fine, and with no Cage left none is started until one asks', async () => {
  const { cagesChanged } = await load('cage-volumes');
  clearCageGrids();
  const { started, start, answer } = helpers(), time = clock(), big = CAGE_HELPER_FRESH_AFTER + 1;
  const one = cage(), two = cage('curl'), objects = [one, two];
  const fresh = () => !objects.some(object => cageDetailOf(object).id === 'extra-fine'), wanted = () => objects.length > 0;
  setCageGridMaker(createCageRequests(new Uint8Array(8), start, { simd: 'simd.wasm', plain: 'plain.wasm' }, fresh, time.later, wanted));
  const asked = helper => helper.sent.filter(message => message.type === 'build').length;
  try {
    // Both at Balanced, then the first at Extra fine: each grid made, the helper growing past 256 MiB with the last.
    for (const mesh of objects) { cageShown(mesh); answer(started[0]); await settled(); }
    setCageDetail(one, 'extra-fine'); cageDetailChanged(one, 'balanced'); cageShown(one);
    // (A grid asked for calls off any wait for a quiet moment under way.)
    assert.ok(time.waits.every(wait => wait.off), 'a wait left standing with a grid asked for');
    answer(started[0], big); await settled();
    time.quiet();
    assert.deepEqual([started.length, started[0].stopped], [1, false], 'put away with a Cage at Extra fine');
    // Back to Balanced, whose grid is kept: nothing asked of the helper, and at the quiet moment after, it is let go and a
    // fresh one started at once.
    setCageDetail(one, 'balanced'); cageDetailChanged(one, 'extra-fine');
    assert.ok(cageShown(one)); assert.equal(asked(started[0]), 3);
    assert.equal(started[0].stopped, false, 'put away at once, not at a quiet moment');
    time.quiet();
    assert.deepEqual([started[0].stopped, started.length, started[1]?.sent[0].type], [true, 2, 'init'], 'kept after the Detail change');
    // The second at Extra fine: the fresh helper grows, and is kept at the quiet moment after. The page's Cages told of a
    // change (main.ts, cagesChanged) while a grid is on its way, or just before one is asked for: nothing done.
    setCageDetail(two, 'extra-fine'); cageDetailChanged(two, 'balanced'); cageShown(two);
    cagesChanged(); time.quiet();
    assert.equal(started[1].stopped, false, 'put away with a grid on its way');
    answer(started[1], big); await settled();
    time.quiet();
    assert.equal(started[1].stopped, false, 'put away with a Cage at Extra fine');
    // The second Cage deleted, after its grid's quiet moment: let go at the quiet moment after the deletion.
    objects.splice(objects.indexOf(two), 1); cagesChanged();
    assert.equal(started[1].stopped, false, 'put away at once');
    time.quiet();
    assert.deepEqual([started[1].stopped, started.length], [true, 3], 'kept after the deletion');
    // The last Cage deleted, its helper grown (by a new pose at Extra fine): let go, and none started in its place.
    moved(one, .1); setCageDetail(one, 'extra-fine'); cageDetailChanged(one, 'balanced'); cageShown(one); answer(started[2], big); await settled();
    assert.equal(asked(started[2]), 1);
    objects.length = 0; cagesChanged();
    time.quiet();
    assert.deepEqual([started[2].stopped, started.length], [true, 3], 'a helper left, or started, with no Cage');
    // A Cage added: it starts one, as the first did.
    const three = cage('handle'); objects.push(three);
    cageShown(three);
    assert.deepEqual([started.length, started[3].sent.map(message => message.type)], [4, ['init', 'build']]);
    answer(started[3]); await settled();
    assert.ok(cageShown(three));
  } finally { setCageGridMaker(undefined); }
  // A drag begun after such a change: its pose calls off the wait, and no quiet moment begins with a pose (cage-requests.ts
  // CAGE_HELPER_QUIET_MS), so the helper is not put away in the middle of the drag; once it is let go, it is.
  {
    const { started, start, answer } = helpers(), time = clock(), model = cageForm('box');
    let allowed = false;
    const requests = createCageRequests(new Uint8Array(8), start, { simd: 'simd.wasm', plain: 'plain.wasm' }, () => allowed, time.later, () => true);
    const grown = requests.build(model); answer(started[0], big); await grown; time.quiet();
    allowed = true; requests.tidy();
    const pose = requests.build(model, .01, { factor: 1, owner: 'A' }); answer(started[0], big); await pose;
    time.quiet();
    assert.equal(started.length, 1, 'put away in the middle of a drag');
    const letGo = requests.build(model, 0, { factor: 1, owner: 'A' }); answer(started[0], big); await letGo;
    time.quiet();
    assert.deepEqual([started[0].stopped, started.length], [true, 2]);
  }
  // (main.ts gives the helper both tests, and tells the page's Cages of every change of its objects, Undo and Redo of a
  // Detail chosen among them: each comes through updateObjectCount.)
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  assert.match(main, /createCageClient\(bytes, undefined,\s*\(\) => !objects\.some\(object => isCage\(object\) && cageDetailOf\(object\)\.id === finest\), \(\) => objects\.some\(object => isCage\(object\)\)\)/);
  assert.match(main, /function updateObjectCount\(\) \{\n(?:\s*\/\/[^\n]*\n)*\s*cagesChanged\(\);/);
  assert.match(main, /function restoreScene\([^]*?\n    updateObjectCount\(\);[^]*?\n  \}\n/);
});
