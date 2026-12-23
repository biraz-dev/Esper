import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// Matrix with nothing to check: why, for its line (sdf.ts sdfFormOutOfView). The
// form's shapes may be hidden, or isolated out of view, or there may be none;
// only then does the line ask for a shape to be added.
const { sdfAddingParts, sdfFormOutOfView, sdfFormParts, sdfSeed } = await load('sdf');
const { exitIsolation, isolateSelection, setObjectsHidden, showAll } = await load('object-visibility');

function model(kind, parameters = {}, parent = null) {
  const object = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial());
  object.userData = { kind: `sdf-${kind}`, sdf: { blend: 0, operation: 'union', ...parameters }, parentId: parent?.uuid ?? null };
  return object;
}
function group(parameters) {
  const object = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshMatcapMaterial());
  object.userData = { kind: 'null', ...(parameters ? { sdf: parameters } : {}) };
  return object;
}
/** As main.ts gives Matrix its form: none while no shape that adds to it is on view. */
const nothing = objects => !sdfAddingParts(sdfFormParts(objects), objects).length;

test('Matrix with nothing to check: the form\'s shapes hidden, isolated out of view, or none at all', () => {
  // A body, a cutter, and a cutting group's shape.
  const body = model('sphere'), cutter = model('cube', { operation: 'subtract' }), cutting = group({ blend: 0, operation: 'subtract' }), bite = model('sphere', {}, cutting);
  const objects = [body, cutter, cutting, bite];
  assert.equal(nothing(objects), false);
  // The body hidden, the cutters still on view.
  setObjectsHidden([body], true);
  assert.equal(nothing(objects), true);
  assert.equal(sdfFormOutOfView(objects), 'hidden');
  // Only the cutter isolated: the body is out of view, and Exit Isolate brings it back.
  showAll(objects); isolateSelection([cutter], objects);
  assert.equal(nothing(objects), true);
  assert.equal(sdfFormOutOfView(objects), 'isolated');
  // Hidden as well as isolated out: hidden.
  setObjectsHidden([body], true);
  assert.equal(sdfFormOutOfView(objects), 'hidden');
  exitIsolation(objects);
  assert.equal(sdfFormOutOfView(objects), 'hidden');
  // Only a cutting group's shape isolated: the same.
  showAll(objects); isolateSelection([cutting], objects);
  assert.equal(nothing(objects), true);
  assert.equal(sdfFormOutOfView(objects), 'isolated');
  // The body in a group that is hidden: hidden.
  showAll(objects);
  const bust = group(); body.userData.parentId = bust.uuid;
  setObjectsHidden([bust], true);
  assert.equal(nothing([...objects, bust]), true);
  assert.equal(sdfFormOutOfView([...objects, bust]), 'hidden');
  // No shape that adds to the form at all: a cutter alone, a cutting group's shape alone, or nothing.
  assert.equal(sdfFormOutOfView([cutter]), '');
  assert.equal(sdfFormOutOfView([cutting, bite]), '');
  assert.equal(sdfFormOutOfView([]), '');
  // Of two shapes, one hidden and one isolated out of view: Exit Isolate brings one back.
  const other = model('cylinder'), two = [body, other, cutter];
  body.userData.parentId = null; showAll(two); setObjectsHidden([body], true); isolateSelection([cutter], two);
  assert.equal(nothing(two), true);
  assert.equal(sdfFormOutOfView(two), 'isolated');
});

test('a shape that makes the form on view: nothing is out of view, whatever else is hidden or isolated', () => {
  const body = model('sphere'), other = model('cylinder'), cutter = model('cube', { operation: 'subtract' });
  const objects = [body, other, cutter];
  // Both hidden: hidden. One of them shown again: on view, though the other is hidden still.
  setObjectsHidden([body, other], true);
  assert.equal(sdfFormOutOfView(objects), 'hidden');
  setObjectsHidden([body], false);
  assert.equal(nothing(objects), false);
  assert.equal(sdfFormOutOfView(objects), '');
  // One of them isolated: it is on view, though the other is isolated out of view.
  showAll(objects); isolateSelection([body], objects);
  assert.equal(sdfFormOutOfView(objects), '');
  // Only the cutter isolated: isolated out of view, until Exit Isolate brings them back.
  isolateSelection([cutter], objects);
  assert.equal(sdfFormOutOfView(objects), 'isolated');
  exitIsolation(objects);
  assert.equal(sdfFormOutOfView(objects), '');
  // A cutter alone, then a shape added beside it.
  assert.equal(sdfFormOutOfView([cutter]), '');
  assert.equal(sdfFormOutOfView([cutter, model('sphere')]), '');
});

// Matrix's line as the page has it (main.ts): its form, and why there is none, from the scene.
globalThis.window = { addEventListener() {}, removeEventListener() {} };
const { createMatrixPreview } = await load('matrix-preview');
const { NO_PINS } = await load('matrix-pins');
const { sdfFormSignature, sdfJobObjects } = await load('sdf');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const element = () => ({ dataset: {}, style: {}, hidden: false, textContent: '', value: '', parentElement: null, setAttribute() {}, addEventListener() {}, removeEventListener() {} });
/** Matrix on a scene whose objects the test changes: the line, and the checks asked for (none ever answers). */
function matrixOn(scene) {
  const line = element(), asked = [];
  let pins = NO_PINS;
  const canvas = { ...element(), getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }), clientWidth: 800, clientHeight: 600, setPointerCapture() {}, releasePointerCapture() {} };
  const parts = () => sdfFormParts(scene.objects);
  const preview = createMatrixPreview({
    runner: { run(job) { asked.push(job.matrix.pass); return new Promise(() => {}); }, cancel() {}, abandon() {}, dispose() {} },
    scene: new THREE.Scene(), invalidate() {},
    form: () => { const shown = parts(); return sdfAddingParts(shown, scene.objects).length ? { objects: sdfJobObjects(shown, scene.objects), settings: {} } : null; },
    outOfView: () => sdfFormOutOfView(scene.objects),
    signature: () => `${sdfFormSignature(parts(), scene.objects)}#{}#mm`,
    millimetre: () => 1, units: () => 'mm', nearest: () => null, button: element(), line, covers: [],
    pins: () => pins, setPins(next) { pins = next; },
    canDrag: () => true, idle: () => true, bars: [], camera: () => new THREE.PerspectiveCamera(), canvas, proposeButton: element(), slider: element(), sliderRow: element(), sliderValue: element(), fewestButton: element(),
    chips: Array.from({ length: 12 }, element), chipsRow: element(), lookButton: element(), lookAlong() {},
    mergeButton: element(), lockButton: element(), bestButton: element(), seamButton: element(), straysButton: element(), paintButton: element(), brush: { ...element(), value: '4' }, brushRow: element(), surfaceAt: () => null,
  });
  return { preview, line, asked };
}
/** The line before a change, in the frame that sees it (main.ts calls observe() as it draws), and once the check is begun. */
async function frames(matrix, change) {
  const before = matrix.line.textContent;
  change(); matrix.preview.observe();
  const frame = matrix.line.textContent;
  await sleep(0);
  return { before, frame, after: matrix.line.textContent };
}

test('Matrix\'s line in the frame the form comes back: its words stand until the check is begun, and never tell of shapes isolated out of view where none are', async () => {
  const body = model('sphere'), cutter = model('cube', { operation: 'subtract' });
  // Every shape that makes the form hidden, then one shown again.
  const shown = { objects: [body, cutter] }, a = matrixOn(shown);
  setObjectsHidden([body], true);
  a.preview.setEnabled(true); a.preview.observe(); await sleep(5);
  const back = await frames(a, () => setObjectsHidden([body], false));
  assert.equal(back.before, 'Matrix · nothing to check: the shapes that make the form are hidden (show them)');
  assert.equal(back.frame, back.before);
  assert.equal(back.after, 'Matrix · working out the pieces…');
  a.preview.dispose();
  // Only the cutter isolated, then Exit Isolate.
  const isolated = { objects: [body, cutter] }, b = matrixOn(isolated);
  isolateSelection([cutter], isolated.objects);
  b.preview.setEnabled(true); b.preview.observe(); await sleep(5);
  const left = await frames(b, () => exitIsolation(isolated.objects));
  assert.equal(left.before, 'Matrix · nothing to check: the shapes that make the form are isolated out of view (Exit Isolate shows them)');
  assert.equal(left.frame, left.before);
  assert.equal(left.after, 'Matrix · working out the pieces…');
  b.preview.dispose();
  // Nothing in the scene, then a shape added.
  const added = { objects: [] }, c = matrixOn(added);
  c.preview.setEnabled(true); c.preview.observe(); await sleep(5);
  const first = await frames(c, () => { added.objects = [model('sphere')]; });
  assert.equal(first.before, 'Matrix · nothing to check: add a shape');
  assert.equal(first.frame, first.before);
  assert.equal(first.after, 'Matrix · working out the pieces…');
  c.preview.dispose();
  // Matrix turned on after a shape was added while it was off, with nothing in the scene before.
  const later = { objects: [] }, d = matrixOn(later);
  d.preview.setEnabled(true); d.preview.observe(); await sleep(5);
  d.preview.setEnabled(false);
  later.objects = [model('sphere')];
  d.preview.setEnabled(true);
  assert.equal(d.line.textContent, 'Matrix · nothing to check: add a shape');
  const on = await frames(d, () => {});
  assert.equal(on.frame, 'Matrix · nothing to check: add a shape');
  assert.equal(on.after, 'Matrix · working out the pieces…');
  assert.deepEqual(d.asked, ['rough']);
  d.preview.dispose();
});

// A Cage on show whose form is still being made is not hidden (cage-volumes.ts): Matrix said "the shapes that make the
// form are hidden (show them)" of it, as of one hidden by its eye. Now it says that the form is still being made, by
// name, and as plainly when the cage helper falls into trouble meanwhile, though the form's signature is unchanged; one
// whose form could not be made is said so, never to be still being made (object-visibility.ts formlessSaid, sdf.ts
// sdfFormOutOfView). Once the form comes, the check begins. (Wrong cures this catches: the words changed in sdf.ts alone,
// the line still saying hidden; every Cage with no grid said to be still being made; the line left as it was when only
// the words change.)
test('Matrix\'s line where the form is a Cage with no form yet: still being made, or could not be made, never hidden', async () => {
  const { readFileSync } = await import('node:fs');
  const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
  const { cageLab } = await import('../src/generated/cage-scripts.js');
  const { createCageBuilder } = await load('cage-build');
  const { setCageGridMaker, clearCageGrids, cagesSettled, cageHelperTrouble } = await load('cage-volumes');
  const { newCageMesh } = await load('cage-record');
  const { cageForm } = await load('cage-forms');
  const builder = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab());
  const cage = () => Object.assign(newCageMesh(cageForm('box'), new THREE.MeshMatcapMaterial(), 'white'), { name: 'Cage 1' });
  const nothing = 'Matrix · nothing to check: ';
  // Still being made: the cage helper never answers.
  clearCageGrids(); setCageGridMaker({ build: () => new Promise(() => {}) });
  const coming = { objects: [cage()] }, a = matrixOn(coming);
  a.preview.setEnabled(true); a.preview.observe(); await sleep(5);
  assert.equal(a.line.textContent, `${nothing}Cage 1's form is still being made`);
  // The cage helper falls into trouble: the line says so at the next frame.
  clearCageGrids(); setCageGridMaker({ build: () => { throw cageHelperTrouble('The cage helper stopped.'); } });
  await cagesSettled(coming.objects);
  a.preview.observe(); await sleep(5);
  assert.equal(a.line.textContent, `${nothing}the cage helper could not make Cage 1's form just now`);
  // Its form comes: the check begins.
  clearCageGrids(); setCageGridMaker(builder);
  await cagesSettled(coming.objects);
  const made = await frames(a, () => {});
  assert.equal(made.before, `${nothing}the cage helper could not make Cage 1's form just now`);
  assert.equal(made.after, 'Matrix · working out the pieces…');
  a.preview.dispose();
  // Its form refused: said so, never still being made.
  clearCageGrids(); setCageGridMaker({ build: () => { throw new Error('This cell would fold over.'); } });
  const refused = { objects: [cage()] };
  await cagesSettled(refused.objects);
  const b = matrixOn(refused);
  b.preview.setEnabled(true); b.preview.observe(); await sleep(5);
  assert.equal(b.line.textContent, `${nothing}Cage 1's form could not be made, and a shape with no form takes no part`);
  b.preview.dispose();
  setCageGridMaker(undefined); clearCageGrids();
});
