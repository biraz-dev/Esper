import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import ts from 'typescript';
import { load } from './load-typescript.mjs';
import { labScripts, movablePoint } from './cage-grids.mjs';

// The drag chain of docs/cage-in-esper.md, section 4 (src/cage-volumes.ts): while a Cage's points are dragged, only
// its newest pose is worked out, by the engine's quicker preview, one at a time, so that moves never queue; each
// preview is shown by that Cage alone and kept by nobody else; at release its last pose's settled grid is asked for,
// the last preview standing in until it comes. And Escape puts back the pose it had, whose grid is kept.

const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build');
const { cageForm } = await load('cage-forms');
const { newCageMesh } = await load('cage-record');
const { setCageGridMaker, clearCageGrids, cageShown, cageKey, cagesSettled, startCageDrag, endCageDrag, cageDragging, isCagePreviewKey } = await load('cage-volumes');
const builder = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab());
const material = new THREE.MeshMatcapMaterial();

const settle = () => new Promise(resolve => setImmediate(resolve));
// (Grids are compared by identity and asserted as a yes or no: a failing comparison of two would print their megabytes.)
/** A helper that answers when told to: each build asked for waits in `asked` until `answer(i)`. Told that one came,
 * the page looks at its Cages again (`meshes`), as main.ts's modifiers.update does. */
function slowHelper(meshes = []) {
  const asked = [], told = [];
  const maker = { build: (model, pixel = 0) => new Promise((resolve, reject) => asked.push({ model, pixel, resolve, reject, answered: false })) };
  setCageGridMaker(maker, failure => { told.push(failure); for (const mesh of meshes) cageShown(mesh); });
  const answer = async (i = asked.findIndex(build => !build.answered)) => {
    const build = asked[i];
    build.answered = true;
    try { build.resolve(builder.build(build.model, build.pixel)); } catch (error) { build.reject(error); }
    await settle();
  };
  const refuse = async i => { asked[i].answered = true; asked[i].reject(new Error('This transform is outside the supported coordinate range.')); await settle(); };
  const waiting = () => asked.filter(build => !build.answered).length;
  return { asked, told, answer, refuse, waiting };
}
/** The Cage's record with point `id` moved by `step` lab units along x, `times` times over: a new record each time,
 * as the editor makes it (src/cage-edit.ts), and the Cage asked for its grid after each, as the page asks each frame. */
function drag(mesh, id, times, step = 0.01) {
  for (let i = 0; i < times; i++) {
    const record = mesh.userData.cage, verts = record.verts.slice();
    verts[id] = verts[id].map((value, axis) => axis ? value : value + step);
    const next = { ...record, verts, freeform: true };
    delete next.frozen;
    mesh.userData.cage = next;
    cageShown(mesh);
  }
}

test('while a Cage\'s points are dragged only the newest pose is worked out, one at a time, by the quicker preview', async () => {
  clearCageGrids();
  const helper = slowHelper(), mesh = newCageMesh(cageForm('curl'), material, 'white'), id = movablePoint(labScripts(), cageForm('curl'));
  cageShown(mesh); await helper.answer();
  const settled = cageShown(mesh), pixel = 4 / 340;
  assert.ok(settled && helper.asked.length === 1 && helper.asked[0].pixel === 0, 'settled first');
  startCageDrag(mesh, pixel);
  assert.equal(cageDragging(mesh), true);
  assert.ok(cageShown(mesh) === settled, 'not moved yet: as it was, nothing asked');
  assert.equal(helper.asked.length, 1);
  // Twelve moves while the helper works on the first: one build, of the first move's pose.
  drag(mesh, id, 12);
  assert.deepEqual([helper.asked.length, helper.waiting()], [2, 1], 'one build at a time');
  assert.equal(helper.asked[1].pixel, pixel, 'the quicker preview, for a pixel at the form');
  assert.ok(cageShown(mesh) === settled, 'the settled grid stands in until the first preview comes');
  // It comes: shown at once, and the newest pose (the twelfth) is asked for at once, not the eleven between, before
  // the page so much as looks again (the chain does not wait on the page).
  await helper.answer();
  assert.equal(helper.asked.length, 3, 'the newest pose asked for as the last came');
  const first = cageShown(mesh);
  assert.ok(first && first !== settled && first.built.preview, 'the first preview is shown');
  assert.ok(isCagePreviewKey(first.key) && !isCagePreviewKey(settled.key), first.key);
  assert.ok(JSON.stringify(helper.asked[2].model.verts) === JSON.stringify(mesh.userData.cage.verts), 'the newest pose');
  assert.equal(helper.told.length >= 2 && helper.told.every(failure => failure === undefined), true, 'the page told, no failure');
  // A copy of the Cage in the pose shown has no grid of it: a preview is the dragged Cage's alone.
  drag(mesh, id, 3);
  assert.equal(helper.asked.length, 3, 'still one at a time');
  await helper.answer();
  const second = cageShown(mesh);
  assert.ok(second.key !== first.key && helper.asked.length === 4);
  const copy = newCageMesh(structuredClone(helper.asked[2].model), material, 'white');
  assert.ok(cageShown(copy) === undefined, 'a copy waits for its own settled grid');
  assert.equal(helper.asked.length, 5);
  assert.equal(helper.asked[4].pixel, 0);
  await helper.answer(4);
  // Released: the last pose's settled grid is asked for, the last preview shown until it comes; the preview under
  // way when it was released, coming late, is not shown.
  endCageDrag(mesh);
  assert.equal(cageDragging(mesh), false);
  const final = mesh.userData.cage;
  assert.equal(helper.asked.length, 6, 'the settled grid asked for at release');
  assert.ok(helper.asked[5].pixel === 0 && JSON.stringify(helper.asked[5].model.verts) === JSON.stringify(final.verts), 'settled, of the last pose');
  assert.ok(cageShown(mesh) === second, 'the last preview stands in');
  await helper.answer(3);
  assert.ok(cageShown(mesh) === second, 'a preview coming after the release is dropped');
  await helper.answer(5);
  const after = cageShown(mesh);
  assert.ok(after.key === cageKey(final) && !after.built.preview, 'settled at last');
  assert.equal(helper.asked.length, 6, 'nothing more');
});

test('Escape during a drag puts back the pose it had, shown at once from its kept grid', async () => {
  clearCageGrids();
  const helper = slowHelper(), mesh = newCageMesh(cageForm('box'), material, 'white'), start = mesh.userData.cage;
  cageShown(mesh); await helper.answer();
  const settled = cageShown(mesh);
  startCageDrag(mesh, 0.01);
  drag(mesh, 0, 4);
  await helper.answer();
  assert.ok(cageShown(mesh) !== settled && helper.asked.length === 3);
  // (The editor puts the record it had back, the same object: src/cage-handles.ts, cancelTransform.)
  mesh.userData.cage = start;
  endCageDrag(mesh);
  assert.ok(cageShown(mesh)?.built === settled.built, 'as it was, at once');
  assert.equal(helper.asked.length, 3, 'nothing built for it');
  await helper.answer();
  assert.ok(cageShown(mesh)?.built === settled.built, 'the preview under way is dropped');
});

test('a pose the engine refuses while dragging leaves the last one shown, and the drag goes on to the newest', async () => {
  clearCageGrids();
  const helper = slowHelper(), mesh = newCageMesh(cageForm('box'), material, 'white');
  cageShown(mesh); await helper.answer();
  const settled = cageShown(mesh);
  startCageDrag(mesh, 0.01);
  drag(mesh, 0, 1);
  // (The helper says no.)
  await helper.refuse(1);
  assert.ok(cageShown(mesh) === settled, 'the last one shown');
  assert.ok(helper.told.every(failure => failure === undefined), 'not said while dragging: the settled build says it if it fails too');
  drag(mesh, 0, 1);
  assert.equal(helper.asked.length, 3, 'the next pose is asked for');
  await helper.answer();
  assert.ok(cageShown(mesh).built.preview);
  endCageDrag(mesh);
});

test('a Cage changed again before its new grid has come asks for its newest record only, once that grid comes', async () => {
  clearCageGrids();
  const mesh = newCageMesh(cageForm('box'), material, 'white'), helper = slowHelper([mesh]);
  cageShown(mesh); await helper.answer();
  // Junction blend typed five times over (main-tools.ts: a new record each time), the page asking each time.
  for (const blend of [0.1, 0.12, 0.14, 0.16, 0.18]) { mesh.userData.cage = { ...mesh.userData.cage, blend }; cageShown(mesh); }
  assert.deepEqual([helper.asked.length, helper.waiting()], [2, 1], 'the first change asked for, the rest wait for it');
  await helper.answer();
  assert.equal(helper.asked.length, 3, 'the newest asked for as that one came');
  assert.equal(helper.asked[2].model.blend, 0.18);
  await helper.answer();
  assert.equal(cageShown(mesh)?.key, cageKey(mesh.userData.cage));
  assert.equal(helper.asked.length, 3, 'the three between never built');
  // An export waits for the grid of the record it exports, whatever the Cage waits for.
  mesh.userData.cage = { ...mesh.userData.cage, blend: 0.2 }; cageShown(mesh);
  mesh.userData.cage = { ...mesh.userData.cage, blend: 0.22 };
  const exported = cagesSettled([mesh]);
  assert.equal(helper.asked.length, 5);
  await helper.answer(); await helper.answer();
  assert.deepEqual(await exported, []);
});

// The display's textures for a Cage (main.ts volumeFor, cut out of main.ts and run with stand-ins for what it
// reaches): its settled grid's are kept by the browser, as a converted mesh's are; a drag preview's are shown once
// and kept by nobody, whether found ready or made now. Seen failing on volumeFor with either of its two
// `!isCagePreviewKey(...)` made `true` (a reviewer's mutants: the previews' textures then kept), and on one that
// keeps no Cage's textures at all.
const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
function volumeForText() {
  const from = main.indexOf('  const volumeFor = (mesh: THREE.Mesh'), to = main.indexOf('  // Which of `textures`, sent in the frame just drawn', from);
  assert.ok(from >= 0 && to > from, 'main.ts still has volumeFor where it was');
  return `${ts.transpileModule(main.slice(from, to), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText}\nreturn volumeFor;`;
}
test('the display keeps a Cage\'s settled textures in the browser and never a drag preview\'s', () => {
  const body = volumeForText();
  /** Whether the browser is to keep the textures volumeFor asks for, for a Cage whose grid is under `key`. */
  const kept = (key, state) => {
    const asked = [];
    const reaches = {
      volumeDescriptor: () => ({ settings: { voxelSize: 0.5, bandVoxels: 13 }, source: { key, grid: new Uint8Array(4), positions: new Float32Array(9) } }),
      objects: [], volumeCrisp: () => false, crispKey: shown => shown, gridsAsked: new Set(), sourceGeometry: () => ({ uuid: 'its geometry' }), displayConversions: new Map(),
      // (get's last argument: whether the browser keeps them, volume-textures.ts.)
      volumeTextures: { state: () => state, building: () => false, get: (...given) => { asked.push(given.at(-1)); return {}; } },
      volumesHeld: new Set(), heldVolumeGrid: () => undefined, isCagePreviewKey, sdf: { drawn: new Set() }, convertForDisplay() {},
    };
    new Function(...Object.keys(reaches), body)(...Object.values(reaches))({ uuid: 'a cage' }, 1);
    return asked;
  };
  for (const state of ['ready', 'wanted']) {
    assert.deepEqual(kept('cage:0123456789abcdef:420', state), [true], `its settled grid's, ${state}`);
    assert.deepEqual(kept('cage-preview:cage:0123456789abcdef:420:0.01', state), [false], `a drag preview's, ${state}`);
  }
});

// What the display builds its larger programs by, ahead of the form that needs them (sdf-raymarch.ts `grids`): how many
// different textures the frame has asked for. (Wrong versions seen to fail here: every copy counted; those still being made
// left out, as in a project just opened, whose first frame then built those programs; one that no program could draw counted.)
test('the page counts the Cages and converted meshes that a frame asks for, copies once, and those still being made too', () => {
  const body = volumeForText(), gridsAsked = new Set();
  const reaches = { volumeDescriptor: ({ key, unsupported }) => ({ settings: { voxelSize: .5, bandVoxels: 13 }, source: { key, positions: new Float32Array(9) }, unsupported }), objects: [], volumeCrisp: mesh => !!mesh.crisp, crispKey: (key, crisp) => crisp ? `${key} crisp` : key,
    sourceGeometry: () => ({ uuid: 'its geometry' }), displayConversions: new Map(), volumeTextures: { state: () => 'none', building: () => false, get: () => undefined }, volumesHeld: new Set(), heldVolumeGrid: () => undefined, isCagePreviewKey, sdf: { drawn: new Set() }, convertForDisplay() {}, gridsAsked };
  const ask = new Function(...Object.keys(reaches), body)(...Object.values(reaches));
  for (const [i, mesh] of [{ key: 'a' }, { key: 'a' }, { key: 'b' }, { key: 'b', crisp: true }, { key: 'c', unsupported: ['a Radial'] }].entries()) assert.ok(!ask({ uuid: `shape ${i}`, ...mesh }, 1), 'none is there yet');
  assert.deepEqual([...gridsAsked], ['a', 'b', 'b crisp']);
  // Anew with every frame, and told to the display.
  assert.match(main, /volumesShown\.clear\(\); gridsAsked\.clear\(\);/); assert.match(main, /createRaymarchPreview\(scene, renderer, \{[^\n]* grids: \(\) => gridsAsked\.size,/);
});
