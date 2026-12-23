import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { page } from './slice-kit.mjs';

// A Cage's Detail (volume-quality.ts CAGE_DETAIL_LEVELS) is kept as its other settings are: on the Cage, beside its
// record, and so in its row (scene-state.ts), which decides what an Undo step is and what a project saves. A change of
// it is an Undo step of its own, an Undo of anything else leaves it be, a project keeps it (project.ts; checked and
// written in Rust, rust/src/project.rs), and a copy or a Slice's pieces have it. None is kept for Balanced: a Cage saved
// before Cages had a Detail opens at Balanced, its form as it was, and a project of Balanced Cages is written as before.
//
// Seen failing before the change: the level dropped from the row (no Undo step, lost on Undo of anything else, and not
// saved), and dropped by the project's reader. The wrong cure first planned, the level kept in main.ts's own Undo
// snapshot beside a Cage's chosen points (cagePoints), leaves the row as it was before the change, and fails here the
// same way: a change of it alone is no step, and a project does not keep it.

const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build');
const { captureSceneObjects, restoreSceneObject, sceneHistoryKey } = await load('scene-state');
const { encodeProject, decodeProject } = await load('project');
const { createHistory } = await load('history');
const { newCageMesh, cageDetailOf, setCageDetail } = await load('cage-record');
const { cageForm } = await load('cage-forms');
const { setCageGridMaker, clearCageGrids, cagesSettled } = await load('cage-volumes');
const { applyObjectVisibility } = await load('object-visibility');
const { isCage } = await load('grid-shape');
const { NEW_SDF, sdfSeed } = await load('sdf');
const { CAGE_DETAIL_LEVELS } = await load('volume-quality');

const material = () => new THREE.MeshMatcapMaterial();
const defaults = { activeShading: 'white', defaultWireframe: false, spawnScale: 1 };
const cage = (form = 'box', name = 'Cage 1') => { const mesh = newCageMesh(cageForm(form), material(), 'white'); mesh.name = name; return mesh; };
const ball = () => {
  const mesh = new THREE.Mesh(sdfSeed(), material());
  mesh.name = 'Ball'; mesh.userData = { kind: 'sdf-sphere', shading: 'white', sdf: { ...NEW_SDF, radius: 15 } };
  return mesh;
};
/** A scene of `meshes`, as the page keeps one (main.ts captureScene). */
const sceneOf = meshes => ({ objects: captureSceneObjects(meshes), selected: [], points: null, curvePoints: null, polygonPoints: null, editingPivot: null, defaults });
// Where two texts first differ, -1 where they do not: a failure says where, not both texts.
const differs = (a, b) => {
  if (a === b) return -1;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return i;
};

test('a Cage\'s Detail is in its row and its project\'s text, and comes back when opened; none is written for Balanced', () => {
  const [balanced, fine, extra] = [cage('box', 'B'), cage('curl', 'F'), cage('horns', 'X')];
  setCageDetail(fine, 'fine'); setCageDetail(extra, 'extra-fine');
  const other = ball();
  // Set on a ball, a Detail is no setting of its kind: not kept.
  other.userData.cageDetail = 'fine';
  const rows = captureSceneObjects([balanced, fine, extra, other]);
  assert.deepEqual(rows.map(row => row.cageDetail), [undefined, 'fine', 'extra-fine', undefined]);
  assert.deepEqual(rows.map(row => 'cageDetail' in row), [false, true, true, false]);
  // Through the project's text (checked whole in Rust) and opened again.
  const first = encodeProject(sceneOf([balanced, fine, extra]));
  assert.ok(first.includes('"cageDetail":"fine"') && first.includes('"cageDetail":"extra-fine"') && !first.includes('"cageDetail":"balanced"'));
  const opened = decodeProject(first), restored = opened.scene.objects.map(row => restoreSceneObject(row, material()));
  assert.deepEqual(restored.map(mesh => cageDetailOf(mesh).id), ['balanced', 'fine', 'extra-fine']);
  assert.equal('cageDetail' in restored[0].userData, false);
  assert.equal(differs(encodeProject({ ...opened.scene, objects: captureSceneObjects(restored) }, opened.extras), first), -1);
  // A Cage saved before Cages had a Detail (the same text without one) opens at Balanced, and is written as it was.
  const older = first.replaceAll(',"cageDetail":"fine"', '').replaceAll(',"cageDetail":"extra-fine"', '');
  const reopened = decodeProject(older).scene.objects.map(row => restoreSceneObject(row, material()));
  assert.deepEqual(reopened.map(mesh => cageDetailOf(mesh).id), ['balanced', 'balanced', 'balanced']);
  assert.equal(differs(encodeProject(sceneOf(reopened)), older), -1);
  // A Detail Esper does not have is refused, as any setting is.
  assert.throws(() => decodeProject(first.replace('"cageDetail":"fine"', '"cageDetail":"finest"')), /Invalid Esper project: cage detail\./);
});

// The levels Esper offers (volume-quality.ts CAGE_DETAIL_LEVELS) and those a project may hold (rust/src/project.rs
// CAGE_DETAILS, which checks every project file as it is opened) are one list, kept in two places: a project saved with
// a level the reader does not know would not open again ('Invalid Esper project: cage detail.'). Seen failing with a
// level added to Esper's list alone, with one renamed in it alone, and with one added to the reader's list alone.
test('every level a Cage can have saves and opens as itself, and the project\'s reader knows those levels and no others', () => {
  const meshes = CAGE_DETAIL_LEVELS.map((level, i) => { const mesh = cage('box', `Cage ${i + 1}`); setCageDetail(mesh, level.id); return mesh; });
  const opened = decodeProject(encodeProject(sceneOf(meshes))).scene.objects.map(row => restoreSceneObject(row, material()));
  assert.deepEqual(opened.map(mesh => cageDetailOf(mesh).id), CAGE_DETAIL_LEVELS.map(level => level.id));
  const rust = readFileSync(new URL('../rust/src/project.rs', import.meta.url), 'utf8');
  const listed = /const CAGE_DETAILS: \[&str; \d+\] = \[([^\]]*)\];/.exec(rust)?.[1];
  assert.deepEqual(listed?.split(',').map(id => id.trim().replace(/^"|"$/g, '')).filter(Boolean), CAGE_DETAIL_LEVELS.map(level => level.id));
});

test('a change of a Cage\'s Detail is one Undo step, Redo brings it back, and Undo of a ball\'s move leaves it be', () => {
  let objects = [cage(), ball()];
  const capture = () => sceneOf(objects);
  const restore = state => { objects = state.objects.map(row => restoreSceneObject(row, material())); };
  const history = createHistory(capture, restore, sceneHistoryKey);
  // Fine, then the ball moved.
  history.begin(); setCageDetail(objects[0], 'fine'); history.commit();
  assert.equal(history.canUndo, true, 'a change of the Detail alone is no step');
  history.begin(); objects[1].position.x += 10; history.commit();
  history.undo();
  assert.deepEqual([objects[1].position.x, cageDetailOf(objects[0]).id], [0, 'fine'], 'an Undo of the ball\'s move');
  history.undo();
  assert.deepEqual([cageDetailOf(objects[0]).id, 'cageDetail' in objects[0].userData], ['balanced', false]);
  assert.equal(history.canUndo, false);
  history.redo();
  assert.equal(cageDetailOf(objects[0]).id, 'fine');
  // Back to Balanced is a step too, and keeps none.
  history.begin(); setCageDetail(objects[0], 'balanced'); history.commit();
  assert.equal('cageDetail' in objects[0].userData, false);
  history.undo();
  assert.equal(cageDetailOf(objects[0]).id, 'fine');
});

test('a copy of a Cage and both pieces of a Slice through it keep its Detail', async () => {
  clearCageGrids();
  setCageGridMaker(await createCageBuilder({ simd: generated('cage.wasm') }, generated('sphere.wasm'), cageLab()));
  const box = cage();
  box.userData.sdf.blend = 0; box.scale.setScalar(1 / 25); box.updateMatrixWorld();
  setCageDetail(box, 'extra-fine');
  const objects = [box];
  await cagesSettled(objects);
  applyObjectVisibility(objects);
  const tools = page(objects);
  tools.selection.select([box]);
  const [copy] = tools.copy([box]);
  assert.equal(cageDetailOf(copy).id, 'extra-fine', 'the copy');
  objects.splice(objects.indexOf(copy), 1);
  tools.selection.select([box]);
  tools.cut(tools.pixel(.01, 2), tools.pixel(.01, -2));
  const pieces = objects.filter(isCage);
  assert.equal(pieces.length, 2, tools.reports.join('\n'));
  assert.deepEqual(pieces.map(piece => cageDetailOf(piece).id), ['extra-fine', 'extra-fine']);
});
