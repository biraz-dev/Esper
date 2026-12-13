import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import ts from 'typescript';
import { load } from './load-typescript.mjs';

const { dropToFloor, notDropped } = await load('floor');
const { applyObjectVisibility, isObjectVisible } = await load('object-visibility');
const floor = { position: new THREE.Vector3(), orientation: new THREE.Quaternion() };
const cube = y => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
  mesh.userData.kind = 'stl'; mesh.position.y = y; return mesh;
};
const childOf = (mesh, parent) => { mesh.userData.parentId = parent.uuid; return mesh; };

test('a hidden additive child does not lift visible floor contact and still travels with its parent', () => {
  const root = cube(10), child = childOf(cube(-100), root), objects = [root, child];
  child.userData.hidden = true; applyObjectVisibility(objects);
  const separation = child.position.clone().sub(root.position);
  assert.equal(dropToFloor([objects], floor), 1);
  assert.equal(root.position.y, 1);
  assert.equal(child.position.y, -109);
  assert(child.position.clone().sub(root.position).equals(separation));
  assert.equal(child.userData.parentId, root.uuid);
  assert.equal(child.visible, false);
  assert.equal(dropToFloor([objects], floor), 0);
});

test('pending inherited hide flags exclude a descendant even before its renderer visibility updates', () => {
  const root = cube(10), hidden = childOf(cube(-100), root), leaf = childOf(cube(-200), hidden);
  hidden.userData.hidden = true;
  assert.equal(leaf.visible, true, 'the test exercises flags before render synchronization');
  assert.equal(dropToFloor([[root, hidden, leaf]], floor), 1);
  assert.deepEqual([root.position.y, hidden.position.y, leaf.position.y], [1, -109, -209]);
});

test('isolation can hide the root surface while keeping a child available for floor contact', () => {
  const root = cube(-100), child = childOf(cube(10), root), objects = [root, child];
  root.userData.isolatedOut = true; applyObjectVisibility(objects);
  assert.equal(root.visible, false); assert.equal(child.visible, true);
  assert.equal(dropToFloor([objects], floor), 1);
  assert.deepEqual([root.position.y, child.position.y], [-109, 1]);
});

test('fully hidden branches and selected children hidden by an external ancestor remain unchanged', () => {
  const root = cube(10), child = childOf(cube(-100), root), objects = [root, child];
  root.userData.hidden = true; applyObjectVisibility(objects);
  assert.equal(dropToFloor([objects], floor), 0);
  assert.equal(dropToFloor([[child]], floor), 0);
  assert.deepEqual([root.position.y, child.position.y], [10, -100]);
  const hiddenByRenderer = cube(-30); hiddenByRenderer.visible = false;
  assert.equal(dropToFloor([[hiddenByRenderer]], floor), 0);
  assert.equal(hiddenByRenderer.position.y, -30);
});

test('full scene context excludes a selected child with a pending hidden ancestor outside its branch', () => {
  const parent = cube(10), child = childOf(cube(-100), parent);
  parent.userData.hidden = true;
  assert.equal(child.visible, true);
  assert.equal(dropToFloor([[child]], floor, [parent, child]), 0);
  assert.deepEqual([parent.position.y, child.position.y], [10, -100]);
});

test('tilted floor contact ignores a hidden affine child while carrying its exact transform', () => {
  const normal = new THREE.Vector3(1, 2, 3).normalize();
  const plane = { position: new THREE.Vector3(4, -3, 7), orientation: new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal) };
  const root = cube(0), child = childOf(cube(0), root);
  root.position.copy(plane.position).addScaledVector(normal, 10); root.quaternion.copy(plane.orientation);
  child.matrixAutoUpdate = false;
  child.matrix.set(2, .3, 0, 2, 0, 1, .4, -100, 0, 0, .8, 5, 0, 0, 0, 1);
  child.position.setFromMatrixPosition(child.matrix);
  child.userData.hidden = true;
  const linear = child.matrix.elements.filter((_, i) => ![12, 13, 14].includes(i));
  const separation = child.position.clone().sub(root.position);
  const vertices = Array.from(root.geometry.getAttribute('position').array);
  assert.equal(dropToFloor([[root, child]], plane), 1);
  assert(Math.abs(root.position.clone().sub(plane.position).dot(normal) - 1) < 1e-6);
  assert(child.position.clone().sub(root.position).distanceTo(separation) < 1e-6);
  assert.deepEqual(child.matrix.elements.filter((_, i) => ![12, 13, 14].includes(i)), linear);
  assert.deepEqual(child.matrix.elements.slice(12, 15), child.position.toArray());
  assert.deepEqual(Array.from(root.geometry.getAttribute('position').array), vertices);
  assert.equal(dropToFloor([[root, child]], plane), 0);
});

test('visible null origins ground helper branches without measuring hidden models or display proxies', () => {
  const marker = cube(10); marker.userData.kind = 'null'; marker.geometry.scale(100, 100, 100);
  const child = childOf(cube(-100), marker); child.userData.hidden = true;
  assert.equal(dropToFloor([[marker, child]], floor), 1);
  assert.deepEqual([marker.position.y, child.position.y], [0, -110]);
  marker.userData.hidden = true;
  assert.equal(dropToFloor([[marker, child]], floor), 0);
});

test('modifier displays never contribute model bounds and detached modifier-only branches remain stationary', () => {
  const root = cube(10), helper = childOf(cube(-100), root); helper.userData.kind = 'field';
  assert.equal(dropToFloor([[root, helper]], floor), 1);
  assert.deepEqual([root.position.y, helper.position.y], [1, -109]);
  const detached = cube(25); detached.userData.kind = 'lattice';
  assert.equal(dropToFloor([[detached]], floor), 0);
  assert.equal(detached.position.y, 25);
});

// Drop to Floor's footer when nothing went down (main.ts, its button's
// passage), on shapes meshed by the real mesher and with the page's undo
// history: "Already on the workplane" only where something could be measured;
// where nothing shown has a surface (a cutter, a path) or the selection is
// hidden, it says why, and still nothing moves and no undo step is added.
const { parentOf, withDescendants } = await load('hierarchy');
const { createHistory } = await load('history');
const { createSDF, sdfSeed } = await load('sdf');
const { createModifiers } = await load('modifiers');
const wasm = (await WebAssembly.instantiate(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).instance.exports;
const mainSource = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
// (Drop to Floor's button, as main-arrange.ts sets it.)
const arrangeSource = readFileSync(new URL('../src/main-arrange.ts', import.meta.url), 'utf8');
const dropPassage = ts.transpileModule(arrangeSource.slice(arrangeSource.indexOf('  floorButton.onclick ='), arrangeSource.indexOf('\n  return {')),
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
function dropButton(objects, selected, standIns = {}) {
  const system = createSDF(wasm, objects), modifiers = createModifiers(objects, () => {}, system.geometry);
  const remesh = () => { system.update(); modifiers.update(); };
  remesh();
  const status = { textContent: '' }, floorButton = {};
  const history = createHistory(() => objects.map(mesh => mesh.position.toArray()), () => {}, state => JSON.stringify(state));
  const scope = { floorButton, status, objects, getSelected: () => selected, parentOf, withDescendants, isObjectVisible, dropToFloor, notDropped, workplane: floor,
    withCurrentGeometry(label, action) { remesh(); action(); }, isInteracting: () => false, beginEdit: () => history.begin(), commitEdit: () => history.commit(),
    tools: { sync() {} }, syncPalette() {}, selection: { invalidateSurfaceHover() {} }, alignWorkplaneGrid() {}, setGrid() {},
    getPolygonEditor: () => null, getCurveEditor: () => null, getLatticeHandles: () => null, getPivotEditor: () => null, ...standIns };
  new Function(...Object.keys(scope), dropPassage)(...Object.values(scope));
  return { press() { floorButton.onclick(); return status.textContent; }, steps: () => history.mark(), dispose() { system.dispose(); modifiers.dispose(); } };
}
function sdfShape(kind, sdf, position) {
  const mesh = new THREE.Mesh(sdfSeed(), new THREE.MeshBasicMaterial());
  mesh.userData = { kind: `sdf-${kind}`, parentId: null, sdf: { blend: 0, operation: 'union', ...sdf } };
  mesh.position.fromArray(position); return mesh;
}
const heights = objects => objects.map(mesh => mesh.position.y);

test('Drop to Floor with a cutter, a path or a hidden shape picked on its own says why nothing went down, and moves nothing', () => {
  const pot = sdfShape('sphere', {}, [0, 1, 0]), cutter = sdfShape('cube', { operation: 'subtract', width: 1, height: 1, depth: 1 }, [3, 4, 0]);
  const path = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  path.userData = { kind: 'curve', parentId: null, curve: { points: [{ position: [-1, 0, 0], in: [-1.3, 0, 0], out: [-.7, 0, 0] }, { position: [1, 0, 0], in: [.7, 0, 0], out: [1.3, 0, 0] }], closed: false, copies: 8 } };
  path.position.set(-3, 3, 0);
  const hidden = sdfShape('sphere', {}, [6, 6, 0]); hidden.userData.hidden = true;
  const objects = [pot, cutter, path, hidden]; applyObjectVisibility(objects);
  for (const [pick, said] of [[cutter, 'Nothing to put down: a cutter has no surface of its own'], [path, 'Nothing to put down: a path has no surface of its own'],
    [hidden, 'Nothing to put down: the selection is hidden']]) {
    const page = dropButton(objects, [pick]), before = heights(objects);
    assert.equal(page.press(), said, `${pick.userData.kind} hanging at y ${pick.position.y}`);
    assert.deepEqual(heights(objects), before, 'nothing moved');
    assert.equal(page.steps(), 0, 'and no undo step was added');
    page.dispose();
  }
  assert.equal(cutter.geometry.getAttribute('position').count, 0, 'the cutter has no surface of its own (the mesher gives it none)');
});

test('Drop to Floor still says "Already on the workplane" of what stands on it, even beside a cutter, and everything hidden says so', () => {
  const sphere = sdfShape('sphere', {}, [0, 3, 0]), cutter = sdfShape('cube', { operation: 'subtract', width: 1, height: 1, depth: 1 }, [3, 4, 0]);
  const standing = cube(1); standing.position.x = -4;
  let objects = [sphere, cutter, standing], page = dropButton(objects, [sphere]);
  assert.equal(page.press(), 'Dropped 1 object branch onto the workplane');
  assert.equal(page.steps(), 1);
  page.dispose(); page = dropButton(objects, [standing, cutter]);
  assert.equal(page.press(), 'Already on the workplane', 'the box stands on it: the cutter beside it changes nothing of that');
  assert.deepEqual([page.steps(), cutter.position.y, standing.position.y], [0, 4, 1], 'no undo step, and both stay');
  page.dispose();
  sphere.userData.hidden = true; objects = [sphere]; applyObjectVisibility(objects); page = dropButton(objects, []);
  assert.equal(page.press(), 'Nothing to put down: everything is hidden', 'nothing selected: the whole scene, all of it hidden');
  page.dispose();
});

test('Drop to Floor\'s words for a modifier or a buried shape with nothing else shown: they show no surface', () => {
  const lattice = cube(25); lattice.userData.kind = 'lattice';
  assert.equal(dropToFloor([[lattice]], floor), 0);
  assert.equal(notDropped([[lattice]], floor), 'Nothing to put down: the selection shows no surface');
  assert.equal(notDropped([[lattice]], floor, [lattice], false), 'Nothing to put down: nothing shown has a surface');
  const buried = new THREE.Mesh(new THREE.BufferGeometry()); buried.userData = { kind: 'sdf-sphere', sdf: { blend: 0, operation: 'union' } };
  assert.equal(notDropped([[buried], [lattice]], floor), 'Nothing to put down: the selection shows no surface');
  // Where anything could be measured, nothing moved because it is on the workplane already.
  const grounded = cube(1);
  assert.equal(notDropped([[grounded], [lattice]], floor), 'Already on the workplane');
  assert.equal(lattice.position.y, 25);
});

// A press that moves nothing must not measure the form a second time only to
// choose its words: on a large sculpt that is every vertex read again, on the
// page's own thread. Counted here: each vertex read to measure a shape (the
// mesh's own position reads, a vertex's x first).
function vertexReads(mesh) {
  const positions = mesh.geometry.getAttribute('position'), getX = positions.getX.bind(positions);
  let reads = 0;
  positions.getX = vertex => { reads++; return getX(vertex); };
  return () => { const counted = reads; reads = 0; return counted; };
}

test('Drop to Floor on what already stands on the workplane measures it once, as a press that puts something down does', () => {
  // A box's 12 triangles name 36 vertices: one pass over the shape reads 36.
  const standing = cube(1), once = standing.geometry.index.count, reads = vertexReads(standing);
  let page = dropButton([standing], [standing]);
  assert.equal(page.press(), 'Already on the workplane');
  assert.equal(reads(), once, 'the standing box measured once, not again for the words');
  assert.equal(page.steps(), 0);
  page.dispose();
  // Two standing shapes and a cutter hanging beside them: each shape measured once.
  const beside = cube(1); beside.position.x = 4;
  const cutter = sdfShape('cube', { operation: 'subtract', width: 1, height: 1, depth: 1 }, [-4, 4, 0]), besideReads = vertexReads(beside);
  page = dropButton([standing, beside, cutter], [cutter, standing, beside]);
  assert.equal(page.press(), 'Already on the workplane');
  assert.deepEqual([reads(), besideReads()], [once, once]);
  page.dispose();
  // Nothing selected: the whole scene, measured once.
  page = dropButton([standing, beside, cutter], []);
  assert.equal(page.press(), 'Already on the workplane');
  assert.deepEqual([reads(), besideReads()], [once, once]);
  page.dispose();
  // A press that does put something down costs what it did: one pass. The next press finds it standing: one more.
  const hanging = cube(7), hangingReads = vertexReads(hanging);
  page = dropButton([hanging], [hanging]);
  assert.equal(page.press(), 'Dropped 1 object branch onto the workplane');
  assert.deepEqual([hangingReads(), hanging.position.y, page.steps()], [once, 1, 1]);
  assert.equal(page.press(), 'Already on the workplane');
  assert.deepEqual([hangingReads(), hanging.position.y, page.steps()], [once, 1, 1]);
  page.dispose();
});

test('Drop to Floor\'s words when nothing moves are those of a fresh measurement, whatever was pressed', () => {
  // The page's branches, as its passage finds them: what is picked (or the whole scene), each with what is under it.
  const branchesOf = (objects, selected) => (selected.length ? selected : objects).filter((mesh, _, targets) => {
    for (let parent = parentOf(mesh, objects); parent; parent = parentOf(parent, objects)) if (targets.includes(parent)) return false;
    return true;
  }).map(mesh => withDescendants([mesh], objects));
  const standing = cube(1), cutter = sdfShape('cube', { operation: 'subtract', width: 1, height: 1, depth: 1 }, [3, 4, 0]);
  const path = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  path.userData = { kind: 'curve', parentId: null, curve: { points: [{ position: [-1, 0, 0], in: [-1.3, 0, 0], out: [-.7, 0, 0] }, { position: [1, 0, 0], in: [.7, 0, 0], out: [1.3, 0, 0] }], closed: false, copies: 8 } };
  path.position.set(-3, 3, 0);
  // A group standing on the workplane by its origin, with a hidden box under it.
  const group = cube(0); group.userData.kind = 'null';
  const inside = childOf(cube(9), group); inside.userData.hidden = true;
  // A box that cannot be measured (one of its vertices is not a number): it does not stand on the workplane.
  const broken = cube(1); broken.geometry.getAttribute('position').setY(5, NaN);
  const hidden = cube(6); hidden.userData.hidden = true;
  const scenes = [
    [[standing], [standing], 'Already on the workplane'],
    [[standing, cutter, path], [], 'Already on the workplane'],
    [[cutter, path, standing], [path, cutter], 'Nothing to put down: the selection shows no surface'],
    [[group, inside], [group], 'Already on the workplane'],
    [[broken], [broken], 'Nothing to put down: the selection shows no surface'],
    [[broken, cutter], [], 'Nothing to put down: nothing shown has a surface'],
    [[cutter, broken, standing], [cutter, broken, standing], 'Already on the workplane'],
    [[cutter], [], 'Nothing to put down: a cutter has no surface of its own'],
    [[hidden, standing], [hidden], 'Nothing to put down: the selection is hidden'],
  ];
  for (const [objects, selected, said] of scenes) {
    applyObjectVisibility(objects);
    const page = dropButton(objects, selected), before = heights(objects), label = `${objects.map(mesh => mesh.userData.kind)} with ${selected.length} picked`;
    assert.equal(page.press(), said, label);
    assert.equal(page.press(), notDropped(branchesOf(objects, selected), floor, objects, selected.length > 0), `${label}: as measured afresh`);
    assert.deepEqual([heights(objects), page.steps()], [before, 0], `${label}: nothing moved, no undo step`);
    page.dispose();
  }
  // Told nothing of what was measured (a stand-in for dropToFloor that says only how many moved), the words are measured for.
  const untold = dropButton([standing], [standing], { dropToFloor: () => 0 });
  assert.equal(untold.press(), 'Already on the workplane');
  untold.dispose();
});
