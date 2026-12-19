import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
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
