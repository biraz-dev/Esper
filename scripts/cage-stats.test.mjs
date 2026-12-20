import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// Stats' Cages line (the Cage's next round, docs/cage-in-esper.md). While the scene holds a Cage, Stats → Performance
// speaks of the Cage selected, or else the one dragged last: its Detail, its settled grid's samples, the cage helper's
// time to make that grid, how many new forms a second its last drag showed, and the memory the cage helper holds. So
// that screenshots of dragging a Cage on the owner's Chromebook say what a Cage costs there. (The settle's time is
// said to be the helper's: the owner waits for the display's textures as well, which it leaves out.)
//
// Seen failing before the change (there was no such line, the helper said nothing of its memory or of its grid's
// size, and nothing counted what a drag drew). And on wrong cures, each tried here:
// - the line kept once the last Cage is deleted (shown while anything is known of Cages, not while the scene holds one);
// - the drag's forms counted where the helper answers a pose (twice the forms drawn here), or in every frame drawn,
//   or with the settled form drawn after letting go;
// - a drag preview's grid taken as the Cage's settled one (its samples and time said as the settle's);
// - the figures kept by the Cage's mesh, which Undo makes afresh, rather than by its id;
// - the helper's memory added up over its grids, or kept after the helper was in trouble and put away;
// - the geometry module's memory in use reported, rather than the memory it holds (which never shrinks);
// - of several Cages selected, the first chosen spoken of rather than the last (the one the page treats as active);
// - the last drag replaced, and its Cage taken as the one dragged last, as soon as a drag begins, though it has no pose
//   (the gizmo or the Scale slider pressed and let go without moving).

const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build');
const { loadCageModule } = await load('cage-module');
const { cageForm } = await load('cage-forms');
const { newCageMesh } = await load('cage-record');
const { setCageGridMaker, clearCageGrids, cageShown, startCageDrag, endCageDrag, cageDrawn } = await load('cage-volumes');
const { cagesReadout } = await load('main-stats');
const { isCage } = await load('grid-shape');

const material = new THREE.MeshMatcapMaterial();
const MB = 1048576;
/** A Cage of one of the lab's starting forms, named as the page names a new one. */
function cage(form, name) {
  const mesh = newCageMesh(cageForm(form), material, 'white');
  mesh.name = name;
  return mesh;
}
/** A shape that is not a Cage. */
const ball = () => Object.assign(new THREE.Mesh(), { name: 'Ball', userData: { kind: 'sdf-sphere' } });
/** A grid as a stub helper sends one: `dims` nodes, made in `ms` milliseconds of the helper's time (its parts add up to
 * it), the helper's two memories then holding `memory` megabytes (the cage engine's, Esper's geometry module's). */
function stubBuilt({ dims = [100, 100, 120], ms = 120, memory = [64, 32], preview = false } = {}) {
  return {
    grid: new Uint8Array(64), triangles: new Float32Array(9), points: new Float32Array(0), normals: new Float32Array(0),
    voxel: 1, band: 13, bounds: [0, 0, 0, 1, 1, 1], simd: true, preview, dims,
    memory: { engine: memory[0] * MB, geometry: memory[1] * MB },
    ms: { build: ms / 2, pass: ms / 4, grid: ms / 8, surface: ms / 16, points: ms / 16 },
  };
}
/** Trouble in the helper, as the page's side of it marks it (cage-requests.ts). */
const trouble = message => Object.assign(new Error(message), { name: 'CageHelperTrouble' });
/** Lets the promises already settled run their handlers. */
const settled = () => new Promise(resolve => setTimeout(resolve, 0));
/** The Cage looked at as each frame looks at it, its grid's coming waited for, and looked at again (as main.ts's
 * modifiers.update does when told that a grid came). */
async function shown(mesh) { cageShown(mesh); await settled(); return cageShown(mesh); }
/** A point of the Cage moved a little: a new record, as the editor makes one each pose (cage-edit.ts). */
function moved(mesh) {
  const record = mesh.userData.cage, verts = record.verts.slice();
  verts[0] = verts[0].map((value, axis) => axis ? value : value + .01);
  mesh.userData.cage = { ...record, verts, freeform: true };
}
/** Runs `body` with the page's clock in its hands: `clock.now` is what performance.now() reads. */
async function withClock(body) {
  const real = performance.now, clock = { now: 1000 };
  performance.now = () => clock.now;
  try { await body(clock); } finally { performance.now = real; }
}

test('the cage helper says with each grid how many samples it holds, and how much memory the helper holds', async () => {
  const builder = await createCageBuilder({ simd: generated('cage.wasm') }, generated('sphere.wasm'), cageLab());
  // (The same engine on its own, as a check of the grid's size.)
  const engine = await loadCageModule({ simd: generated('cage.wasm') }, cageLab());
  const page = 65536, held = [];
  for (const form of ['curl', 'box', 'curl']) {
    const built = builder.build(cageForm(form));
    engine.settle(cageForm(form));
    const dims = engine.trueGrid().dims, samples = built.dims[0] * built.dims[1] * built.dims[2];
    assert.equal(built.dims.join(' × '), dims.join(' × '), `${form}: the samples are the engine's grid's`);
    const { engine: cageBytes, geometry: geometryBytes } = built.memory;
    // What each WebAssembly memory holds is a whole number of its pages (what is in use is not).
    assert.ok(cageBytes > 0 && cageBytes % page === 0 && geometryBytes > 0 && geometryBytes % page === 0,
      `${form}: the memory held, in whole pages (${cageBytes}, ${geometryBytes})`);
    // (The engine holds the grid's values, four bytes a sample, at the least.)
    assert.ok(cageBytes >= 4 * samples, `${form}: the engine holds ${cageBytes} bytes for ${samples} samples`);
    if (form === 'box') assert.equal((samples / 1e6).toFixed(1), '1.2', 'the Rounded box: 1.16 million samples (the note, section 9)');
    held.push(built.memory);
  }
  // Built again after a smaller grid, the helper holds no less: its memories grow to fit the largest and never shrink.
  assert.ok(held[1].engine >= held[0].engine && held[2].engine >= held[1].engine, 'the engine\'s memory held never shrinks');
  assert.ok(held[1].geometry >= held[0].geometry && held[2].geometry >= held[1].geometry, 'the geometry module\'s memory held never shrinks');
});

test('with a Cage in the scene Stats has a Cages line, and none once the last Cage is deleted', async () => {
  clearCageGrids();
  setCageGridMaker({ build: async () => stubBuilt() });
  const box = cage('box', 'Rounded box'), other = ball();
  assert.equal(cagesReadout([other], [other]), '', 'a line with no Cage in the scene');
  await shown(box);
  assert.equal(cagesReadout([box, other], []), 'Rounded box · Detail Balanced · 1.2 million samples · the helper settled it in 120 ms · cage helper 96 MB');
  // Deleted: the figures of its grid, and the helper's memory, are still known, but the scene holds no Cage.
  assert.equal(cagesReadout([other], []), '', 'the line kept after the last Cage was deleted');
  assert.equal(cagesReadout([], []), '', 'the line kept in an empty scene');
});

test('the last drag\'s new forms a second count the forms drawn, from its first pose, not the helper\'s answers', async () => {
  await withClock(async clock => {
    clearCageGrids();
    // A helper that answers every pose at once, in 30 ms of its time; the settled grid in 120 ms.
    setCageGridMaker({ build: async (model, pixel = 0) => stubBuilt(pixel ? { dims: [80, 80, 96], ms: 30, preview: true } : {}) });
    const box = cage('box', 'Rounded box'), objects = [box];
    await shown(box);
    // Drawn at rest, then dragged: 40 poses 50 ms apart, the helper answering each (40 answers). The textures of every
    // second one are drawn (the display builds one pose's at a time: those in between are never drawn), and each
    // frame in between draws the last again.
    let textures = {};
    cageDrawn(box, textures);
    startCageDrag(box, .01);
    for (let pose = 1; pose <= 40; pose++) {
      moved(box);
      cageShown(box); await settled();
      clock.now += 50;
      if (pose % 2 === 0) textures = {};
      cageDrawn(box, textures); cageDrawn(box, textures);
      // Halfway: the drag so far, and still the settled grid's samples and time, not a preview's.
      if (pose === 20) assert.equal(cagesReadout(objects, [box]), 'Rounded box · Detail Balanced · 1.2 million samples · the helper settled it in 120 ms'
        + ' · this drag 10 new forms a second (10 in 1.0 s; the helper 30 ms a pose) · cage helper 96 MB');
    }
    // Let go: the settled grid comes and is drawn, after the drag.
    endCageDrag(box);
    await shown(box);
    clock.now += 100;
    textures = {};
    cageDrawn(box, textures);
    // 20 new forms drawn over the 2 s from the drag's first pose to its last form: 10 a second.
    assert.equal(cagesReadout(objects, [box]), 'Rounded box · Detail Balanced · 1.2 million samples · the helper settled it in 120 ms'
      + ' · last drag 10 new forms a second (20 in 2.0 s; the helper 30 ms a pose) · cage helper 96 MB');
    // A drag that drew nothing new (the Cage drawn as meshes, say) says nothing of drags.
    startCageDrag(box, .01); moved(box); cageShown(box); await settled(); cageDrawn(box, textures); endCageDrag(box);
    assert.equal(cagesReadout(objects, [box]), 'Rounded box · Detail Balanced · 1.2 million samples · the helper settled it in 120 ms · cage helper 96 MB');
  });
});

// The gizmo's press, or the Scale slider's, begins a drag of the points chosen (cage-handles.ts begin), and its
// release ends it, though nothing moved. Wrong cure caught: the last drag replaced as such a drag begins.
test('a gizmo or the Scale slider pressed and let go without moving keeps the last drag, and its Cage as the one dragged last', async () => {
  await withClock(async clock => {
    clearCageGrids();
    setCageGridMaker({ build: async (model, pixel = 0) => stubBuilt(pixel ? { ms: 30, preview: true } : {}) });
    const box = cage('box', 'Rounded box'), curl = cage('curl', 'Curled tentacle'), objects = [box, curl];
    await shown(box); await shown(curl);
    let textures = {};
    cageDrawn(box, textures);
    // A drag of the box: 4 poses, each drawn 250 ms after it was asked for.
    startCageDrag(box, .01);
    for (let pose = 1; pose <= 4; pose++) { moved(box); cageShown(box); await settled(); clock.now += 250; textures = {}; cageDrawn(box, textures); }
    endCageDrag(box); await shown(box);
    const before = cagesReadout(objects, []);
    assert.ok(before.startsWith('Rounded box, one of 2 · ') && before.includes(' · last drag 4 new forms a second (4 in 1.0 s'), before);
    // Its points still chosen, the gizmo pressed and let go without moving: no pose, so no drag.
    clock.now += 2000;
    startCageDrag(box, .01); clock.now += 300; cageDrawn(box, textures); endCageDrag(box); await shown(box);
    assert.equal(cagesReadout(objects, []), before, 'the last drag forgotten for a press that moved nothing');
    // So too on the other Cage: the box stays the one dragged last.
    startCageDrag(curl, .01); clock.now += 300; endCageDrag(curl); await shown(curl);
    assert.equal(cagesReadout(objects, []), before, 'a Cage pressed without moving taken as the one dragged last');
  });
});

test('the line speaks of the Cage selected, or else the one dragged last, or else the first, and names it among several', async () => {
  clearCageGrids();
  setCageGridMaker({ build: async () => stubBuilt() });
  const box = cage('box', 'Rounded box'), curl = cage('curl', 'Curled tentacle'), other = ball();
  await shown(box); await shown(curl);
  const named = (objects, selected) => cagesReadout(objects, selected).split(' · ')[0];
  assert.equal(named([other, box, curl], []), 'Rounded box, one of 2', 'none selected, none dragged: the first');
  startCageDrag(curl, .01); moved(curl); cageShown(curl); await settled(); endCageDrag(curl);
  assert.equal(named([other, box, curl], []), 'Curled tentacle, one of 2', 'none selected: the one dragged last');
  assert.equal(named([other, box, curl], [box]), 'Rounded box, one of 2', 'the Cage selected comes before the one dragged last');
  assert.equal(named([other, box, curl], [other]), 'Curled tentacle, one of 2', 'a shape selected that is not a Cage');
  assert.equal(named([other, box, curl], [curl, other, box]), 'Rounded box, one of 2', 'of several selected, the last chosen');
  // The one dragged last deleted: the first of those left, not the one gone.
  assert.equal(named([other, box], []), 'Rounded box', 'a Cage no longer in the scene spoken of');
});

test('the helper\'s memory is what its last grid said, and nothing once the helper was in trouble', async () => {
  await withClock(async clock => {
    clearCageGrids();
    let memory = [64, 32], failing = false;
    setCageGridMaker({ build: async () => { if (failing) throw trouble('The cage helper stopped.'); return stubBuilt({ memory }); } });
    const box = cage('box', 'Rounded box'), objects = [box];
    const helper = () => cagesReadout(objects, [box]).split(' · ').find(part => part.startsWith('cage helper')) ?? 'nothing';
    await shown(box);
    assert.equal(helper(), 'cage helper 96 MB');
    memory = [80, 40]; moved(box); await shown(box);
    assert.equal(helper(), 'cage helper 120 MB', 'not the last grid\'s memory');
    // The helper in trouble is put away, and its memory with it: until another has made a grid, nothing is said of it.
    failing = true; moved(box); await shown(box);
    assert.equal(helper(), 'nothing', 'the memory of a helper put away');
    assert.ok(cagesReadout(objects, [box]).includes('1.2 million samples · the helper settled it in 120 ms'), 'the grid it shows meanwhile');
    failing = false; memory = [16, 8]; clock.now += 1001; await shown(box);
    assert.equal(helper(), 'cage helper 24 MB', 'the new helper\'s');
  });
});

test('a Cage made afresh by Undo keeps its figures; one whose form is still being made, or could not be made, says so', async () => {
  await withClock(async clock => {
    clearCageGrids();
    setCageGridMaker({ build: async (model, pixel = 0) => stubBuilt(pixel ? { ms: 30, preview: true } : {}) });
    const box = cage('box', 'Rounded box');
    await shown(box);
    let textures = {};
    cageDrawn(box, textures);
    startCageDrag(box, .01);
    for (let pose = 1; pose <= 4; pose++) { moved(box); cageShown(box); await settled(); clock.now += 250; textures = {}; cageDrawn(box, textures); }
    endCageDrag(box); await shown(box);
    const before = cagesReadout([box], []);
    assert.ok(before.includes('last drag 4 new forms a second (4 in 1.0 s; the helper 30 ms a pose)'), before);
    // Undo makes every mesh afresh from the scene's rows, under the same id (scene-state.ts).
    const again = newCageMesh(box.userData.cage, material, 'white');
    again.uuid = box.uuid; again.name = box.name;
    assert.equal(cagesReadout([again], []), before, 'the figures lost with the mesh Undo made afresh');
    // A new Cage whose form has not come yet, and one the engine refused.
    setCageGridMaker({ build: () => new Promise(() => {}) });
    const curl = cage('curl', 'Curled tentacle');
    cageShown(curl); await settled();
    assert.equal(cagesReadout([curl], []), 'Curled tentacle · Detail Balanced · its form is still being made');
    setCageGridMaker({ build: () => { throw new Error('This cell would fold over.'); } });
    const folded = cage('horns', 'Twin horns');
    cageShown(folded); await settled();
    assert.equal(cagesReadout([folded], []), 'Twin horns · Detail Balanced · its form could not be made');
  });
});

// The frame loop's word to cage-volumes (src/main.ts, after the GPU display has drawn a frame), cut out and run: what
// each Cage drawn was drawn from. It looks only at what the display drew from textures (`volumesShown`: the converted
// meshes and Cages drawn, a few), never at every object, which would cost each frame in scenes without a Cage.
// Wrong cure caught: every object looked at for a Cage, before or after asking whether the scene holds one.
test('after each frame drawn, the page says what each Cage was drawn from, looking only at what was drawn from textures', async () => {
  const { default: ts } = await import('typescript');
  const source = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  const from = source.indexOf('      // (What each Cage drawn was drawn from'), to = source.indexOf('    } else if (raymarch.shown) raymarch.hide();', from);
  assert.ok(from > 0 && to > from, 'main.ts holds the frame loop\'s word to cage-volumes');
  const passage = ts.transpileModule(source.slice(from, to), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const box = cage('box', 'Rounded box'), torus = Object.assign(new THREE.Mesh(), { name: 'Torus', userData: { kind: 'sdf-volume' } });
  const told = [];
  const scope = {
    volumesShown: new Map([[torus.uuid, { volume: { name: 'the torus\'s textures' }, own: true, mesh: torus }],
      [box.uuid, { volume: { name: 'the box\'s textures' }, own: true, mesh: box }]]),
    objects: new Proxy([ball(), torus, box], { get: (_, key) => { throw new Error(`every object looked at (${String(key)})`); } }),
    isCage, cageDrawn: (mesh, textures) => told.push(`${mesh.name}: ${textures.name}`),
  };
  new Function(...Object.keys(scope), passage)(...Object.values(scope));
  assert.equal(told.join(' | '), 'Rounded box: the box\'s textures');
});
