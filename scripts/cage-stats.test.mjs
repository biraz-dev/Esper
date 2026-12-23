import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// Stats' Cages line (the Cage's next round, docs/cage-in-esper.md). While the scene holds a Cage, Stats → Performance
// speaks of the Cage selected, or else the one dragged last: its Detail, its settled grid's samples, the cage helper's
// time to make that grid, how many new forms a second its last drag showed while the form on screen was behind the
// hand, and the memory the cage helper holds. So that screenshots of dragging a Cage on the owner's Chromebook say what
// a Cage costs there. (The settle's time is said to be the helper's: the owner waits for the display's textures as
// well, which it leaves out.)
//
// Seen failing before the change (there was no such line, the helper said nothing of its memory or of its grid's
// size, and nothing counted what a drag drew). And on wrong cures, each tried here:
// - the line kept once the last Cage is deleted (shown while anything is known of Cages, not while the scene holds one);
// - the drag's forms counted where the helper answers a pose, or in every frame drawn, or with the settled form drawn
//   after letting go, and its time from the press, or pauses and all (each test of a drag names more);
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
const { newCageMesh, setCageDetail } = await load('cage-record');
const { setCageGridMaker, clearCageGrids, cageShown, startCageDrag, endCageDrag, cageDrawn, cageDetailChanged } = await load('cage-volumes');
const { cagesReadout } = await load('main-stats');
const { createCageRequests } = await load('cage-requests');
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
/** The GPU display as it draws a Cage in a frame (main.ts volumeFor, then cageDrawn once the frame is drawn): the grid
 * the Cage shows now (cageShown, which asks for what it needs), drawn from that grid's own textures once they are
 * made, else from the textures made last for it, standing in. The texture helper makes them when the test says (made
 * again, they are new textures of the same grid), by default for the grid the Cage shows then. */
function display(mesh) {
  const made = new Map();
  let newest;
  return {
    make(key = cageShown(mesh)?.key) { if (key !== undefined) made.set(key, newest = { key }); },
    frame() {
      const key = cageShown(mesh)?.key, own = key === undefined ? undefined : made.get(key), textures = own ?? newest;
      if (textures) cageDrawn(mesh, textures, !!own);
    },
  };
}
/** What the Cages line says of a drag (none: nothing). */
const dragSaid = line => / · ((?:this|last) drag [^·]*) · /.exec(line)?.[1] ?? 'nothing said of drags';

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
    // (The engine holds the grid's values, four bytes a sample, at the least; and so does the geometry module, which is
    // given them to make the Cage's grid, gridFromSamples. Wrong cure caught: its memory read once, as the helper starts.)
    assert.ok(cageBytes >= 4 * samples, `${form}: the engine holds ${cageBytes} bytes for ${samples} samples`);
    assert.ok(geometryBytes >= 4 * samples, `${form}: the geometry module holds ${geometryBytes} bytes for ${samples} samples`);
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

// A drag's figure says how fast the form on screen follows the hand: the new forms drawn, over the time the form was
// behind the hand (from a pose the screen did not show yet to the screen showing the newest), so that the owner's
// pauses, or a slow hand, leave it as it is. Wrong cures caught: the time counted from the press, or from the first
// pose to the last form (pauses and all, as before), or to the release, or to now while the drag is under way; forms
// counted where the helper answers, in every frame, with the settled form drawn after letting go, or while nothing the
// hand made was waiting (the same pose's textures made again); one last-drawn kept for the whole page rather than for
// each Cage (a second Cage, still, is drawn in every frame).
test('a drag\'s new forms a second count the forms drawn, over only the time the form on screen was behind the hand', async () => {
  await withClock(async clock => {
    clearCageGrids();
    // A helper that answers every pose at once, in 30 ms of its time; the settled grid in 120 ms.
    setCageGridMaker({ build: async (model, pixel = 0) => stubBuilt(pixel ? { dims: [80, 80, 96], ms: 30, preview: true } : {}) });
    const box = cage('box', 'Rounded box'), curl = cage('curl', 'Curled tentacle'), objects = [box, curl];
    await shown(box); await shown(curl);
    // Both drawn in every frame; the tentacle never moves.
    const boxShown = display(box), curlShown = display(curl), frame = () => { boxShown.frame(); curlShown.frame(); };
    boxShown.make(); curlShown.make(); frame();
    const line = () => cagesReadout(objects, [box]), said = () => dragSaid(line());
    // Pressed, and held still for 300 ms before the first pose (nothing changes, so no frame is drawn).
    startCageDrag(box, .01);
    clock.now += 300;
    // Poses 100 ms apart, each shown 50 ms after the hand made it (its preview at once, its textures 50 ms later), each
    // frame drawn twice: the form is behind the hand for 50 ms of every 100.
    const poses = async count => {
      for (let pose = 0; pose < count; pose++) {
        moved(box); frame(); await settled();
        clock.now += 50; boxShown.make(); frame(); frame();
        clock.now += 50; frame();
      }
    };
    await poses(10);
    // (Still the settled grid's samples and time, not a preview's.)
    assert.equal(line(), 'Rounded box, one of 2 · Detail Balanced · 1.2 million samples · the helper settled it in 120 ms'
      + ' · this drag 20 new forms a second (10 in 0.5 s, pauses left out; the helper 30 ms a pose) · cage helper 96 MB');
    // Held still for 5 s, its textures made again meanwhile (for a wider reach, say: a new form drawn, of no new pose),
    // then ten more poses.
    clock.now += 2500; boxShown.make(); frame();
    clock.now += 2500; frame();
    await poses(10);
    // A last pose, answered, its textures still being made 400 ms on: the form is behind the hand, but no new form has
    // been drawn since, so the figure stands.
    moved(box); frame(); await settled();
    clock.now += 400; frame();
    assert.equal(said(), 'this drag 20 new forms a second (20 in 1.0 s, pauses left out; the helper 30 ms a pose)');
    // Let go there: the settled grid comes and is drawn, after the drag.
    endCageDrag(box); await shown(box);
    clock.now += 100; boxShown.make(); frame();
    assert.equal(said(), 'last drag 20 new forms a second (20 in 1.0 s, pauses left out; the helper 30 ms a pose)');
    // A drag that drew nothing new (the Cage drawn as meshes, say) says nothing of drags.
    startCageDrag(box, .01); moved(box); cageShown(box); await settled(); endCageDrag(box);
    assert.equal(said(), 'nothing said of drags');
  });
});

// While the hand is ahead of the screen, every new form drawn counts: a pose it has passed, drawn from its own
// textures (the helper slower than the hand) or standing in while the newest pose's are made (the textures slower),
// and the time runs on until the screen shows the newest pose, from its own textures (a pose the engine refuses is
// never shown: the time stops there, if the hand makes no other). Wrong cures caught: the time stopped at any new form,
// or at any form drawn from its own textures, or at a form drawn while the newest pose is shown though from another's
// textures; pauses taken to be the gaps of over a second between new forms (with a slow display, every gap); the time
// left running after a pose refused, through the pause after it.
test('while the hand is ahead of the screen every new form counts, and the time runs until the screen shows its newest pose', async () => {
  await withClock(async clock => {
    clearCageGrids();
    // The helper answers a pose, or refuses it, when the test says; it makes a settled grid at once.
    const asked = [];
    setCageGridMaker({ build: (model, pixel = 0) => pixel ? new Promise((resolve, reject) => asked.push({ resolve, reject })) : stubBuilt() });
    const answer = async () => { asked.shift().resolve(stubBuilt({ dims: [80, 80, 96], ms: 30, preview: true })); await settled(); };
    const refuse = async () => { asked.shift().reject(new Error('This cell would fold over.')); await settled(); };
    const box = cage('box', 'Rounded box'), boxShown = display(box);
    await shown(box); boxShown.make(); boxShown.frame();
    const said = () => dragSaid(cagesReadout([box], [box]));
    const letGo = async () => { endCageDrag(box); await shown(box); boxShown.make(); boxShown.frame(); };
    const key = () => cageShown(box).key;

    // The textures slower than the hand: poses 50 ms apart, each pose's made while the next is shown, and drawn standing
    // in for it. The hand stops after 8; its last pose's own textures come 50 ms on.
    startCageDrag(box, .01);
    const keys = [];
    for (let pose = 1; pose <= 8; pose++) {
      moved(box); boxShown.frame(); await answer(); keys.push(key());
      clock.now += 25; if (pose > 1) boxShown.make(keys[pose - 2]); boxShown.frame();
      clock.now += 25;
    }
    boxShown.make(); boxShown.frame();
    await letGo();
    assert.equal(said(), 'last drag 20 new forms a second (8 in 0.4 s, pauses left out; the helper 30 ms a pose)');

    // The helper slower than the hand: each pose answered after the next was made, and drawn from its own textures
    // while the hand is ahead. The third is the hand's last.
    startCageDrag(box, .01);
    moved(box); boxShown.frame();
    clock.now += 50; moved(box); boxShown.frame();
    clock.now += 50; await answer(); boxShown.frame();
    clock.now += 20; boxShown.make(); boxShown.frame();
    clock.now += 30; moved(box); boxShown.frame();
    clock.now += 50; await answer(); boxShown.frame();
    clock.now += 20; boxShown.make(); boxShown.frame();
    clock.now += 80; await answer(); boxShown.frame();
    clock.now += 20; boxShown.make(); boxShown.frame();
    await letGo();
    assert.equal(said(), 'last drag 9.4 new forms a second (3 in 0.3 s, pauses left out; the helper 30 ms a pose)');

    // A slow display: a pose every 100 ms for 3 s, and a new form only every 1.5 s, each of a pose long passed; the hand
    // stops at 2.9 s and its last pose is drawn at 4.5 s.
    startCageDrag(box, .01);
    const passed = [];
    for (let step = 0; step < 30; step++) {
      moved(box); boxShown.frame(); await answer(); passed.push(key());
      if (step === 15) { boxShown.make(passed[0]); boxShown.frame(); }
      clock.now += 100;
    }
    boxShown.make(passed[15]); boxShown.frame();
    clock.now += 1500; boxShown.make(); boxShown.frame();
    await letGo();
    assert.equal(said(), 'last drag 0.7 new forms a second (3 in 4.5 s, pauses left out; the helper 30 ms a pose)');

    // A pose shown 50 ms after it; the next refused by the engine, and the hand still for 2 s; then a pose shown 50 ms
    // after it.
    startCageDrag(box, .01);
    moved(box); boxShown.frame(); await answer();
    clock.now += 50; boxShown.make(); boxShown.frame();
    clock.now += 50; moved(box); boxShown.frame(); await refuse(); boxShown.frame();
    clock.now += 2000; moved(box); boxShown.frame(); await answer();
    clock.now += 50; boxShown.make(); boxShown.frame();
    await letGo();
    assert.equal(said(), 'last drag 20 new forms a second (2 in 0.1 s, pauses left out; the helper 30 ms a pose)');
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
    cageDrawn(box, textures, true);
    // A drag of the box: 4 poses, each drawn 250 ms after it was asked for.
    startCageDrag(box, .01);
    for (let pose = 1; pose <= 4; pose++) { moved(box); cageShown(box); await settled(); clock.now += 250; textures = {}; cageDrawn(box, textures, true); }
    endCageDrag(box); await shown(box);
    const before = cagesReadout(objects, []);
    assert.ok(before.startsWith('Rounded box, one of 2 · ') && before.includes(' · last drag 4 new forms a second (4 in 1.0 s'), before);
    // Its points still chosen, the gizmo pressed and let go without moving: no pose, so no drag.
    clock.now += 2000;
    startCageDrag(box, .01); clock.now += 300; cageDrawn(box, textures, true); endCageDrag(box); await shown(box);
    assert.equal(cagesReadout(objects, []), before, 'the last drag forgotten for a press that moved nothing');
    // So too on the other Cage: the box stays the one dragged last.
    startCageDrag(curl, .01); clock.now += 300; endCageDrag(curl); await shown(curl);
    assert.equal(cagesReadout(objects, []), before, 'a Cage pressed without moving taken as the one dragged last');
  });
});

// Wrong cure caught (with those of the header): the figures of the Cage dragged last said under the name of the one
// selected (each Cage's grid has figures of its own here).
test('the line speaks of the Cage selected, or else the one dragged last, or else the first, and names it among several', async () => {
  await withClock(async clock => {
    clearCageGrids();
    const box = cage('box', 'Rounded box'), curl = cage('curl', 'Curled tentacle'), other = ball();
    // The tentacle's settled grid smaller than the box's, and made in half the time (told apart by their cells).
    const boxCells = box.userData.cage.cells.length;
    assert.notEqual(curl.userData.cage.cells.length, boxCells, 'the two forms told apart');
    setCageGridMaker({ build: async (model, pixel = 0) => pixel ? stubBuilt({ ms: 30, preview: true })
      : stubBuilt(model.cells.length === boxCells ? {} : { dims: [40, 40, 40], ms: 60 }) });
    await shown(box); await shown(curl);
    const named = (objects, selected) => cagesReadout(objects, selected).split(' · ')[0];
    assert.equal(named([other, box, curl], []), 'Rounded box, one of 2', 'none selected, none dragged: the first');
    // The tentacle dragged: one pose, drawn 100 ms after the hand made it.
    cageDrawn(curl, {}, true);
    startCageDrag(curl, .01); moved(curl); cageShown(curl); await settled();
    clock.now += 100; cageDrawn(curl, {}, true); endCageDrag(curl); await shown(curl);
    assert.equal(named([other, box, curl], []), 'Curled tentacle, one of 2', 'none selected: the one dragged last');
    assert.equal(cagesReadout([other, box, curl], []), 'Curled tentacle, one of 2 · Detail Balanced · 64 thousand samples · the helper settled it in 60 ms'
      + ' · last drag 10 new forms a second (1 in 0.1 s, pauses left out; the helper 30 ms a pose) · cage helper 96 MB');
    assert.equal(cagesReadout([other, box, curl], [box]), 'Rounded box, one of 2 · Detail Balanced · 1.2 million samples · the helper settled it in 120 ms'
      + ' · cage helper 96 MB', 'the figures of the Cage selected');
    assert.equal(named([other, box, curl], [box]), 'Rounded box, one of 2', 'the Cage selected comes before the one dragged last');
    assert.equal(named([other, box, curl], [other]), 'Curled tentacle, one of 2', 'a shape selected that is not a Cage');
    assert.equal(named([other, box, curl], [curl, other, box]), 'Rounded box, one of 2', 'of several selected, the last chosen');
    // The one dragged last deleted: the first of those left, not the one gone.
    assert.equal(named([other, box], []), 'Rounded box', 'a Cage no longer in the scene spoken of');
  });
});

// A hidden shape is not counted (CLAUDE.md): while any Cage is shown, the line speaks only of shown ones, and counts
// only them; with every Cage hidden, it speaks of one and says it is hidden. Wrong cures caught: hidden Cages counted,
// or spoken of while another is shown (the first in the list, the one dragged last, or one selected); an eye closed on
// a group over a Cage taken as shown; a Cage made hidden said as shown.
test('a hidden Cage is not counted, nor spoken of while another is shown; with all hidden, the line says so', async () => {
  clearCageGrids();
  setCageGridMaker({ build: async () => stubBuilt() });
  const box = cage('box', 'Rounded box'), curl = cage('curl', 'Curled tentacle'), horns = cage('horns', 'Twin horns');
  const group = Object.assign(new THREE.Mesh(), { name: 'Group', userData: { kind: 'null' } });
  curl.userData.parentId = group.uuid;
  const objects = [box, group, curl, horns];
  await shown(box); await shown(curl); await shown(horns);
  const named = (selected = []) => cagesReadout(objects, selected).split(' · ')[0];
  assert.equal(named(), 'Rounded box, one of 3', 'all shown');
  // The box hidden by its eye, after it was dragged.
  startCageDrag(box, .01); moved(box); cageShown(box); await settled(); endCageDrag(box); await shown(box);
  box.userData.hidden = true;
  assert.equal(named(), 'Curled tentacle, one of 2', 'a hidden Cage dragged last, or counted');
  assert.equal(named([box]), 'Curled tentacle, one of 2', 'a hidden Cage selected');
  assert.equal(named([horns, box]), 'Twin horns, one of 2', 'a shown Cage selected with a hidden one');
  // The tentacle's group hidden: the tentacle with it.
  group.userData.hidden = true;
  assert.equal(named(), 'Twin horns', 'a Cage in a hidden group');
  // Every Cage hidden: the one dragged last, said to be hidden, of the 3 there are.
  horns.userData.hidden = true;
  assert.equal(cagesReadout(objects, []), 'Rounded box (hidden), one of 3 · Detail Balanced · 1.2 million samples · the helper settled it in 120 ms · cage helper 96 MB');
  assert.equal(cagesReadout([box], []), 'Rounded box (hidden) · Detail Balanced · 1.2 million samples · the helper settled it in 120 ms · cage helper 96 MB');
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
    // While its points are dragged, the memory each preview says, and nothing once a preview found the helper in
    // trouble. Wrong cures caught: the memory heard from settled grids only; a helper in trouble over a preview kept.
    startCageDrag(box, .01);
    memory = [100, 50]; moved(box); cageShown(box); await settled();
    assert.equal(helper(), 'cage helper 150 MB', 'the memory a drag preview said');
    failing = true; moved(box); cageShown(box); await settled();
    assert.equal(helper(), 'nothing', 'the memory of a helper put away over a drag preview');
    endCageDrag(box);
  });
});

// A fresh helper put in the place of one grown past 256 MiB (cage-requests.ts CAGE_HELPER_FRESH_AFTER) holds none of
// what the old one held: nothing is said of the helper's memory until the fresh one has made a grid, as after the
// helper's trouble (the review of the joined branch, 21 December: Stats said "cage helper 320 MB" of the fresh helper
// until its first grid came). Nor once a helper with nothing to make stops, and is put away. Seen failing before the
// change: 320 MB said of the fresh helper, and 35 MB of the one that stopped. And on wrong cures, each failing here:
// the figure forgotten as the helper grows past 256 MiB, before it is replaced (nothing said of the 320 MB it holds);
// Stats told only as a fresh helper takes the old one's place, not as one is put away for its trouble (35 MB said of
// the one that stopped). (A fresh helper said to hold 0 MB reads the same in Stats, which says nothing of a helper
// holding nothing.)
test('nothing is said of the helper\'s memory once it is put away, for a fresh one or with nothing to make, until another has made a grid', async () => {
  clearCageGrids();
  const started = [], waits = [];
  const start = () => {
    const helper = { sent: [], stopped: false, postMessage(message) { this.sent.push(message); }, terminate() { this.stopped = true; } };
    started.push(helper); return helper;
  };
  // (A helper answers the grid it was given last, its two heaps then holding `memory` megabytes; the page's timer for
  // the quiet moment runs when the test says.)
  const answer = (helper, memory) => {
    const request = helper.sent.at(-1);
    helper.onmessage({ data: { id: request.id, type: 'built', built: { ...stubBuilt({ memory }), heap: (memory[0] + memory[1]) * MB } } });
  };
  const later = run => { const wait = { run, off: false }; waits.push(wait); return () => { wait.off = true; }; };
  setCageGridMaker(createCageRequests(new Uint8Array(8), start, { simd: 'simd.wasm', plain: 'plain.wasm' }, () => true, later));
  const box = cage('box', 'Rounded box'), objects = [box];
  const helper = () => cagesReadout(objects, [box]).split(' · ').find(part => part.startsWith('cage helper')) ?? 'nothing';
  const wrong = [], expect = (step, wanted) => { if (helper() !== wanted) wrong.push(`${step}: ${helper()}`); };
  try {
    cageShown(box); answer(started[0], [300, 20]); await settled(); cageShown(box);
    expect('its grid made', 'cage helper 320 MB');
    // The quiet moment after the settle: the helper put away, and a fresh one started.
    for (const wait of waits.splice(0)) if (!wait.off) wait.run();
    assert.deepEqual([started.length, started[0].stopped], [2, true]);
    expect('put away for a fresh one', 'nothing');
    setCageDetail(box, 'fine'); cageShown(box); answer(started[1], [15, 20]); await settled(); cageShown(box);
    expect('the fresh one\'s first grid made', 'cage helper 35 MB');
    // The fresh helper stops with nothing to make: put away, and its memory with it.
    started[1].onerror({ preventDefault() {}, message: 'The cage helper stopped.' });
    expect('stopped with nothing to make', 'nothing');
  } finally { setCageGridMaker(undefined); }
  assert.equal(wrong.length, 0, wrong.join('\n'));
});

test('a Cage made afresh by Undo keeps its figures; one whose form is still being made, or could not be made, says so', async () => {
  await withClock(async clock => {
    clearCageGrids();
    setCageGridMaker({ build: async (model, pixel = 0) => stubBuilt(pixel ? { ms: 30, preview: true } : {}) });
    const box = cage('box', 'Rounded box');
    await shown(box);
    let textures = {};
    cageDrawn(box, textures, true);
    startCageDrag(box, .01);
    for (let pose = 1; pose <= 4; pose++) { moved(box); cageShown(box); await settled(); clock.now += 250; textures = {}; cageDrawn(box, textures, true); }
    endCageDrag(box); await shown(box);
    const before = cagesReadout([box], []);
    assert.ok(before.includes('last drag 4 new forms a second (4 in 1.0 s, pauses left out; the helper 30 ms a pose)'), before);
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

// The figures a Cage keeps by its id are of the settled grid it showed last: said only while it still shows that grid
// (its record's new one coming, or, made afresh, that grid standing in for its own). Wrong cures caught: the kept
// figures said whenever the record's own grid has not come (a Cage refused, or made afresh in a pose not yet made with
// nothing of its id's kept to stand in, takes no part, and the line looked healthy), or said whenever the Cage's mesh
// showed that grid once (refused since); and never said (while the Cage shows it).
test('a Cage whose new form could not be made says so, and one made afresh in a pose not yet made that it is being made', async () => {
  clearCageGrids();
  let refusing = false, answering = true, bytes = 64;
  setCageGridMaker({ build: () => !answering ? new Promise(() => {})
    : refusing ? Promise.reject(new Error('The cage has reached its limit of 512 local contact widths.'))
    : { ...stubBuilt(), grid: { byteLength: bytes } } });
  const box = cage('box', 'Rounded box');
  await shown(box);
  const shows = 'Rounded box · Detail Balanced · 1.2 million samples · the helper settled it in 120 ms · cage helper 96 MB';
  assert.equal(cagesReadout([box], []), shows);
  // Its record changed (its Junction blend, say) to one the engine refuses: it takes no part, and the line says why.
  refusing = true; moved(box); await shown(box);
  assert.equal(cageShown(box), undefined, 'the Cage refused takes part');
  assert.equal(cagesReadout([box], []), 'Rounded box · Detail Balanced · its form could not be made · cage helper 96 MB');
  // Changed again, its new grid coming: meanwhile it shows the grid it had, and the line that grid's figures.
  refusing = false; answering = false; moved(box); await shown(box);
  assert.ok(cageShown(box), 'the Cage shows the grid it had');
  assert.equal(cagesReadout([box], []), shows, 'the figures of the grid it shows');
  // Made afresh under the same id in that pose (a project opened again, say): until its grid comes it shows the grid a
  // Cage of its id showed last, which is still kept, and the line that grid's figures. (So since Detail on a Cage,
  // cage-volumes.ts standIn: before, it took no part, as below.)
  const again = newCageMesh(box.userData.cage, material, 'white');
  again.uuid = box.uuid; again.name = box.name;
  cageShown(again); await settled();
  assert.ok(cageShown(again), 'the Cage made afresh shows nothing, though the grid its id showed last is kept');
  assert.equal(cagesReadout([again], []), shows, 'the figures of the grid standing in');
  // That grid made way for (no Cage shows it, each showing its drag's preview, and another Cage's grid filling the 256
  // MiB kept of those no Cage shows): one made afresh now takes no part until its own grid comes, and the line says so.
  answering = true;
  for (const mesh of [box, again]) { startCageDrag(mesh, .01); moved(mesh); cageShown(mesh); }
  await settled();
  bytes = 300 * MB; await shown(cage('curl', 'Curled tentacle'));
  answering = false;
  const afresh = newCageMesh(box.userData.cage, material, 'white');
  afresh.uuid = box.uuid; afresh.name = box.name;
  cageShown(afresh); await settled();
  assert.equal(cageShown(afresh), undefined, 'the Cage made afresh takes part before its grid has come');
  assert.equal(cagesReadout([afresh], []), 'Rounded box · Detail Balanced · its form is still being made · cage helper 96 MB');
  for (const mesh of [box, again]) endCageDrag(mesh);
});

// The line's Detail is the level of the settled grid its figures are of: the level the Cage has, or, where that grid
// was made at another, that one, with the level the Cage has beside it (a Cage built coarser for its limits, or one
// whose level was just chosen, its new grid still coming). Seen failing before (every Cage said to be at Balanced).
// Wrong cures caught: the level the Cage has named, whatever its grid's; the grid's level named alone; the figures kept
// of the grid it shows named at the level the Cage has now, not at their own.
test('the line names the Detail of the grid its figures are of, and the level chosen beside it where that differs', async () => {
  clearCageGrids();
  // A helper that builds at the level asked, or where that is past `finest`, at the finest under it (cage-build.ts);
  // while `holding`, its grids come when the test lets them. Each level's grid is told apart by its samples and time.
  let finest = 2, holding = false;
  const waiting = [], sizes = new Map([[1, {}], [4 / 3, { dims: [133, 133, 160], ms: 300 }], [2, { dims: [200, 200, 240], ms: 960 }]]);
  setCageGridMaker({ build: (model, pixel = 0, ask = { factor: 1 }) => {
    const factor = Math.min(ask.factor, finest), made = { ...stubBuilt(sizes.get(factor)), factor };
    return holding ? new Promise(resolve => waiting.push(() => resolve(made))) : Promise.resolve(made);
  } });
  const line = mesh => cagesReadout([mesh], []);
  // At Fine, its grid made at Fine.
  const box = cage('box', 'Rounded box');
  setCageDetail(box, 'fine'); await shown(box);
  assert.equal(line(box), 'Rounded box · Detail Fine · 2.8 million samples · the helper settled it in 300 ms · cage helper 96 MB');
  // At Extra fine, past the limits: made at Fine.
  finest = 4 / 3;
  const curl = cage('curl', 'Curled tentacle');
  setCageDetail(curl, 'extra-fine'); await shown(curl);
  assert.equal(line(curl), 'Curled tentacle · Detail Fine (Extra fine chosen) · 2.8 million samples · the helper settled it in 300 ms · cage helper 96 MB');
  // Extra fine chosen in the Inspector for the box: while its grid comes, the box shows its grid at Fine, and the line
  // that grid's figures; then Extra fine's.
  finest = 2; holding = true;
  setCageDetail(box, 'extra-fine'); cageDetailChanged(box, 'fine'); await shown(box);
  assert.equal(line(box), 'Rounded box · Detail Fine (Extra fine chosen) · 2.8 million samples · the helper settled it in 300 ms · cage helper 96 MB');
  holding = false; waiting.shift()(); await shown(box);
  assert.equal(line(box), 'Rounded box · Detail Extra fine · 9.6 million samples · the helper settled it in 960 ms · cage helper 96 MB');
  // Its form still being made: the level it has.
  holding = true;
  const horns = cage('horns', 'Twin horns');
  setCageDetail(horns, 'extra-fine'); await shown(horns);
  assert.equal(line(horns), 'Twin horns · Detail Extra fine · its form is still being made · cage helper 96 MB');
});

// The frame loop's word to cage-volumes (src/main.ts, after the GPU display has drawn a frame), cut out and run: what
// each Cage drawn was drawn from, and whether those were its own textures or others standing in while its own are made
// (a drag's time behind the hand ends only with its own). It looks only at what the display drew from textures
// (`volumesShown`: the converted meshes and Cages drawn, a few), never at every object, which would cost each frame in
// scenes without a Cage. Wrong cures caught: every object looked at for a Cage, before or after asking whether the
// scene holds one; textures standing in taken as the Cage's own.
test('after each frame drawn, the page says what each Cage was drawn from, looking only at what was drawn from textures', async () => {
  const { default: ts } = await import('typescript');
  const source = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  const from = source.indexOf('      // (What each Cage drawn was drawn from'), to = source.indexOf('    } else if (raymarch.shown) raymarch.hide();', from);
  assert.ok(from > 0 && to > from, 'main.ts holds the frame loop\'s word to cage-volumes');
  const passage = ts.transpileModule(source.slice(from, to), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const box = cage('box', 'Rounded box'), curl = cage('curl', 'Curled tentacle');
  const torus = Object.assign(new THREE.Mesh(), { name: 'Torus', userData: { kind: 'sdf-volume' } });
  const told = [];
  const scope = {
    volumesShown: new Map([[torus.uuid, { volume: { name: 'the torus\'s textures' }, own: true, mesh: torus }],
      [box.uuid, { volume: { name: 'the box\'s textures' }, own: true, mesh: box }],
      [curl.uuid, { volume: { name: 'textures made for an earlier pose' }, own: false, mesh: curl }]]),
    objects: new Proxy([ball(), torus, box, curl], { get: (_, key) => { throw new Error(`every object looked at (${String(key)})`); } }),
    isCage, cageDrawn: (mesh, textures, own) => told.push(`${mesh.name}: ${textures.name}${own === true ? ', its own' : own === false ? ', standing in' : ''}`),
  };
  new Function(...Object.keys(scope), passage)(...Object.values(scope));
  assert.equal(told.join(' | '), 'Rounded box: the box\'s textures, its own | Curled tentacle: textures made for an earlier pose, standing in');
});
