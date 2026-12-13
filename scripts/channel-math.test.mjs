import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

const channelMath = await load('channel-math'), { applyChannels, channelValues } = channelMath;
const { reparent } = await load('hierarchy');
const { applyTransform, captureTransform } = await load('group-transform');
const { getLocatorDisplayScale } = await load('locator');
const close = (a, b) => assert(Math.abs(a - b) < 1e-7, `${a} != ${b}`);
const mesh = () => new THREE.Mesh(new THREE.BoxGeometry());

test('bulk numeric channels zero each selected object position, preserving geometry and rotation', () => {
  const objects = [mesh(), mesh()];
  objects[0].position.set(1, 2, 3); objects[1].position.set(-4, 5, -6);
  objects[0].rotation.set(.2, .3, .4);
  const sources = objects.map(object => object.geometry);
  const rotations = objects.map(object => object.quaternion.clone());
  assert(applyChannels(objects, objects, { px: 0, py: 0, pz: 0 }));
  objects.forEach((object, i) => {
    assert.deepEqual(object.position.toArray(), [0, 0, 0]);
    assert(object.quaternion.angleTo(rotations[i]) < 1e-7);
    assert.equal(object.geometry, sources[i]);
  });
  assert.equal(applyChannels(objects, objects, { px: 0, py: 0, pz: 0 }), false);
});

test('position channels retain exact affine shear and move unselected descendants once', () => {
  const parent = mesh(), child = mesh(), unrelated = mesh(), objects = [parent, child, unrelated];
  parent.rotation.z = .4; parent.position.set(2, 3, 4); child.position.set(5, 6, 7);
  applyTransform(captureTransform(parent), new THREE.Matrix4().makeScale(2, 1, 1));
  reparent([child], parent, objects);
  const before = parent.matrix.clone(), old = child.position.clone();
  const deltaX = 10 - parent.position.x;
  applyChannels([parent], objects, { px: 10 });
  for (let i = 0; i < 12; i++) close(parent.matrix.elements[i], before.elements[i]);
  close(parent.position.x, 10); close(child.position.x, old.x + deltaX);
  close(child.position.y, old.y); close(unrelated.position.x, 0);
  assert.equal(parent.matrixAutoUpdate, false);
});

test('selected parent and child receive absolute values rather than a double parent offset', () => {
  const parent = mesh(), child = mesh(), leaf = mesh(), objects = [parent, child, leaf];
  parent.position.x = 2; child.position.x = 5; leaf.position.x = 8;
  reparent([child], parent, objects); reparent([leaf], child, objects);
  applyChannels([child, parent], objects, { px: 0 });
  close(parent.position.x, 0); close(child.position.x, 0); close(leaf.position.x, 3);
});

test('rotation uses XYZ degrees and local scale edits retain sheared matrix columns', () => {
  const object = mesh(); object.rotation.set(.2, -.3, .4);
  applyTransform(captureTransform(object), new THREE.Matrix4().makeScale(2, 1, 1));
  const before = object.matrix.clone();
  const previousScale = object.scale.clone();
  applyChannels([object], [object], { sx: previousScale.x * 2 });
  for (let row = 0; row < 3; row++) close(object.matrix.elements[row], before.elements[row] * 2);
  for (let i = 4; i < 12; i++) close(object.matrix.elements[i], before.elements[i]);
  const ordinary = mesh();
  applyChannels([ordinary], [ordinary], { rx: 90, ry: 0, rz: 45 });
  close(channelValues(ordinary).rx, 90); close(channelValues(ordinary).rz, 45);
});

test('null scale fields resize only its display while position/rotation carries children', () => {
  const marker = mesh(), child = mesh(), objects = [marker, child]; marker.userData.kind = 'null';
  child.position.set(2, 3, 4); reparent([child], marker, objects);
  applyChannels([marker], objects, { sx: 4, sy: 5, sz: 6 });
  assert.deepEqual(getLocatorDisplayScale(marker).toArray(), [4, 5, 6]);
  assert.deepEqual(marker.scale.toArray(), [1, 1, 1]); assert.deepEqual(child.position.toArray(), [2, 3, 4]);
  applyChannels([marker], objects, { px: 10 }); close(child.position.x, 12);
});

test('zero scale and restoring a collapsed scale keep channel fields and matrices finite', () => {
  const object = mesh(); object.rotation.set(.3, .2, .1);
  applyChannels([object], [object], { sx: 0, sy: 0, sz: 0 });
  assert(Object.values(channelValues(object)).every(Number.isFinite));
  assert(object.matrix.elements.every(Number.isFinite));
  applyChannels([object], [object], { px: 4, sx: 1, sy: 1, sz: 1 });
  assert(Object.values(channelValues(object)).every(Number.isFinite));
  close(object.position.x, 4); assert.deepEqual(object.scale.toArray(), [1, 1, 1]);
  assert.equal(applyChannels([object], [object], { px: NaN }), false);
  // Nor one beyond what a project file holds: the scene could not be saved.
  const held = object.matrix.clone();
  assert.equal(applyChannels([object], [object], { px: 2e30 }), false);
  assert.equal(applyChannels([object], [object], { sx: -1e31 }), false);
  assert.deepEqual(object.matrix.elements, held.elements, 'a refused value changes nothing');
});

test('scrubbing moves a channel by its rate a pixel, twenty times slower with Alt, in whole steps with Ctrl', () => {
  const { scrubRate, scrubStep, scrubValue } = channelMath;
  // (Lengths in millimetres: a quarter of a millimetre a pixel, whole steps of 10 mm, a grid square.)
  assert.equal(scrubRate('px'), .25); assert.equal(scrubRate('ry'), .5); assert.equal(scrubRate('sz'), .005);
  for (const key of ['px', 'ry', 'sz']) assert.equal(scrubRate(key, true), scrubRate(key) / 20, `${key}: Alt is fine control`);
  assert.deepEqual(['px', 'rx', 'sx'].map(scrubStep), [10, 15, .1]);
  assert.equal(scrubValue('px', 1.25, 100 * scrubRate('px')), 26.25, '100 px: 25 mm');
  assert.equal(scrubValue('rz', 10, 7), 17);
  assert.equal(scrubValue('rz', 10, 7, true), 15, 'Ctrl: the nearest 15°');
  assert.equal(scrubValue('rz', 10, 40, true), 45);
  assert.equal(scrubValue('px', 3, 4, true), 10);
  assert.equal(scrubValue('sx', 1, .26, true), 1.3, 'scale in tenths, exactly');
  assert.equal(scrubValue('sx', .2, -5), .001, 'a scale never reaches zero');
  assert.equal(scrubValue('px', 0, -5), -5, 'a position goes negative freely');
});

test('scrubbing the scale of a mirrored object keeps it mirrored, and away from zero on its own side', () => {
  const { scrubRate, scrubValue } = channelMath;
  assert.equal(scrubValue('sx', -1, scrubRate('sx')), -.995, 'one pixel: a little nearer zero, still a mirror');
  assert.equal(scrubValue('sx', -1, -.2), -1.2);
  assert.equal(scrubValue('sx', -.2, 5), -.001, 'a mirrored scale never reaches zero, nor crosses it');
  assert.equal(scrubValue('sx', -1, 0, true), -1, 'Ctrl with no travel changes nothing');
  assert.equal(scrubValue('sx', -1, .26, true), -.7, 'whole steps, exactly');
  // The object itself: typed -1 mirrors it, a one-pixel scrub leaves it one.
  const object = mesh();
  applyChannels([object], [object], { sx: -1 });
  applyChannels([object], [object], { sx: scrubValue('sx', channelValues(object).sx, scrubRate('sx')) });
  close(object.scale.x, -.995);
});

test('a mirror typed on Y or Z stays on that axis, through later moves, and typing it again changes nothing', () => {
  const object = mesh(); object.rotation.set(.3, .2, .1); object.updateMatrix();
  const turned = channelValues(object), expected = object.matrix.clone().multiply(new THREE.Matrix4().makeScale(1, -1, 1));
  assert(applyChannels([object], [object], { sy: -1 }));
  const shows = (values, scale, rotation) => {
    ['sx', 'sy', 'sz'].forEach((key, i) => close(values[key], scale[i]));
    ['rx', 'ry', 'rz'].forEach((key, i) => close(values[key], rotation[i]));
  };
  shows(channelValues(object), [1, -1, 1], [turned.rx, turned.ry, turned.rz]);
  object.matrix.elements.forEach((value, i) => close(value, expected.elements[i]));
  assert.equal(applyChannels([object], [object], { sy: -1 }), false, 'typed again: it is so already');
  // Moved and turned with the handles, it reads the same way.
  applyTransform(captureTransform(object), new THREE.Matrix4().makeTranslation(1, 2, 3));
  shows(channelValues(object), [1, -1, 1], [turned.rx, turned.ry, turned.rz]);
  applyTransform(captureTransform(object), new THREE.Matrix4().makeRotationY(.4));
  assert(Math.abs(channelValues(object).sy + 1) < 1e-7 && Math.abs(channelValues(object).sx - 1) < 1e-7, 'turned: still -1 on Y');
  // Typing 1 takes the mirror off again.
  const plain = object.matrix.clone().multiply(new THREE.Matrix4().makeScale(1, -1, 1));
  assert(applyChannels([object], [object], { sy: 1 }));
  assert(object.matrix.determinant() > 0);
  object.matrix.elements.forEach((value, i) => close(value, plain.elements[i]));
  // On Z, and two mirrors at once (a half turn, read as typed).
  const other = mesh();
  applyChannels([other], [other], { sz: -2 });
  shows(channelValues(other), [1, 1, -2], [0, 0, 0]);
  applyChannels([other], [other], { sx: -1 });
  shows(channelValues(other), [-1, 1, -2], [0, 0, 0]);
  assert(other.matrix.determinant() > 0);
});

// A relative entry ("+10", "*= 2") and a scrub give each selected object its
// own new value, worked out from where it started (channels.ts).
test('a parent and its child each given their own new value move once, whichever was selected first', () => {
  const { applyEach, scrubValue } = channelMath;
  const family = (...xs) => {
    const objects = xs.map(x => { const object = mesh(); object.position.x = x; object.updateMatrixWorld(true); return object; });
    objects.forEach((object, i) => { if (i) reparent([object], objects[i - 1], objects); });
    return objects;
  };
  const moved = (targets, by) => targets.map(target => ({ px: channelValues(target).px + by }));
  for (const order of ['parent first', 'child first']) {
    const objects = family(0, 2), [parent, child] = objects, targets = order === 'parent first' ? [parent, child] : [child, parent];
    assert(applyEach(targets, objects, moved(targets, 10)));
    close(parent.position.x, 10); close(child.position.x, 12);
    // A scrub: every start is taken first, then each target set from its own.
    const starts = targets.map(target => channelValues(target).px);
    applyEach(targets, objects, starts.map(start => ({ px: scrubValue('px', start, 5) })));
    close(parent.position.x, 15); close(child.position.x, 17);
  }
  // Three deep, the deepest selected first.
  const chain = family(0, 2, 3), deepestFirst = [...chain].reverse();
  applyEach(deepestFirst, chain, moved(deepestFirst, 1));
  chain.forEach((object, i) => close(object.position.x, [1, 3, 4][i]));
  // A scale: the child ends at twice its own, not four times.
  const scaled = family(0, 2), doubled = [...scaled].reverse();
  applyEach(doubled, scaled, doubled.map(target => ({ sx: channelValues(target).sx * 2 })));
  close(scaled[0].scale.x, 2); close(scaled[1].scale.x, 2); close(scaled[1].position.x, 4);
  // Two cubes grouped (the group comes after them in the list), all three
  // selected: each moves 10, and a group's display size and a member's own
  // scale both change.
  const a = mesh(), b = mesh(), group = mesh(), grouped = [a, b, group]; group.userData.kind = 'null';
  a.position.x = 1; b.position.x = 3; group.position.x = 2; grouped.forEach(object => object.updateMatrixWorld(true));
  reparent([a, b], group, grouped);
  applyEach(grouped, grouped, moved(grouped, 10));
  close(a.position.x, 11); close(b.position.x, 13); close(group.position.x, 12);
  applyEach(grouped, grouped, grouped.map(target => ({ sx: channelValues(target).sx * 2 })));
  close(getLocatorDisplayScale(group).x, 2); close(a.scale.x, 2); close(b.scale.x, 2); close(a.position.x, 11);
});

// Size (dx, dy, dz): an object's own extent times its scale, along its own
// axes, in scene units (object-extent.ts).
const sdf = (kind, sdfData = {}) => { const shape = new THREE.Mesh(new THREE.BufferGeometry()); shape.userData = { kind, sdf: sdfData }; return shape; };
const sizes = object => { const v = channelValues(object); return [v.dx, v.dy, v.dz]; };
const near = (a, b) => a.forEach((value, i) => close(value, b[i]));

test('size is the object\'s own extent times its scale: turning it changes nothing', () => {
  const box = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 3)); box.scale.set(2, 1, -.5); box.updateMatrixWorld();
  near(sizes(box), [2, 2, 1.5]);
  box.rotation.set(.4, 1.1, -.7); box.updateMatrixWorld();
  near(sizes(box), [2, 2, 1.5]);
  const sphere = sdf('sdf-sphere'); sphere.scale.set(3, 3, 3);
  const [d] = sizes(sphere); assert(d > 2.9, `a sphere's diameter times its scale: ${d}`);
  const cage = sdf('lattice'); cage.userData = { kind: 'lattice', lattice: { offsets: Array(81).fill(0), targets: null } }; cage.scale.set(2, -1.5, 1);
  near(sizes(cage), [2, 1.5, 1]);
  const field = new THREE.Mesh(new THREE.BufferGeometry()); field.userData = { kind: 'field', field: { radius: 1.5 } };
  near(sizes(field), [3, 3, 3]);
  const empty = new THREE.Mesh(new THREE.BufferGeometry()); empty.userData = { kind: 'null' };
  assert(sizes(empty).every(Number.isNaN), 'a null has no size of its own');
});

test('a size sets the scale that gives it (keeping a mirror), proportionally when asked', () => {
  const box = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 4)); box.rotation.y = .6; box.updateMatrixWorld();
  const objects = [box];
  assert(applyChannels(objects, objects, { dx: 3 }));
  near(box.scale.toArray(), [3, 1, 1]);
  near(sizes(box), [3, 2, 4]);
  // Proportional: one axis as a factor on all three.
  assert(applyChannels(objects, objects, { dz: 8 }, true));
  near(box.scale.toArray(), [6, 2, 2]);
  near(sizes(box), [6, 4, 8]);
  assert(applyChannels(objects, objects, { sx: 3 }, true), 'and for a scale channel');
  near(box.scale.toArray(), [3, 1, 1]);
  close(box.rotation.y, .6);
  // A mirrored box stays mirrored (three.js keeps a mirror's sign on x, a
  // half turn making up the rest), its sizes as asked.
  const mirrored = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 4)); mirrored.scale.set(1, -1, 1); mirrored.updateMatrixWorld();
  assert(applyChannels([mirrored], [mirrored], { dy: 4 }));
  mirrored.updateMatrix();
  near(sizes(mirrored), [1, 4, 4]);
  assert(mirrored.matrix.determinant() < 0, 'still a mirror');
  // A null has no size: a size changes nothing, a position still applies.
  const empty = new THREE.Mesh(new THREE.BufferGeometry()); empty.userData = { kind: 'null' };
  assert.equal(applyChannels([empty], [empty], { dx: 5 }), false);
  assert(applyChannels([empty], [empty], { dx: 5, px: 1 }));
  assert.equal(empty.position.x, 1);
});

test('scrubbing a size moves it as a length, in whole steps of 10 mm with Ctrl, never to zero', () => {
  const { scrubRate, scrubStep, scrubValue } = channelMath;
  assert.equal(scrubRate('dx'), .25); assert.equal(scrubStep('dy'), 10);
  assert.equal(scrubValue('dz', .5, -2), .001);
  assert.equal(scrubValue('dx', 13, 4, true), 20);
});

// A sheared object keeps its matrix as it is, and a project is saved only
// with an exactly affine one (bottom row 0, 0, 0, 1). The channel box and a
// turned gizmo build their change with an inverse, whose last element can
// come out one rounding step away from 1.
const { captureScaleGroup, applyScaleGroup } = await load('group-transform');
const { captureSceneObjects } = await load('scene-state');
const { encodeProject } = await load('project');
const saved = objects => ({ objects: captureSceneObjects(objects), selected: [], points: null, curvePoints: null, polygonPoints: null, editingPivot: null,
  defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } });
const cube = () => { const shape = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshMatcapMaterial()); shape.userData = { kind: 'cube', shading: 'white' }; return shape; };
const bottomRow = object => [3, 7, 11, 15].map(i => object.matrix.elements[i]);
const deg = THREE.MathUtils.degToRad;

test('a turned object squashed with the scale handles, then given a typed position, still saves', () => {
  const pot = cube(); pot.rotation.set(deg(110), deg(45), deg(205)); pot.position.set(-1.8, -.55, 1.7); pot.updateMatrixWorld(true);
  // As the scale tool does it with workplane axes: Y to 0.6 about the object.
  const pivot = new THREE.Object3D(); pivot.position.copy(pot.position); pivot.updateMatrix();
  const inverse = pivot.matrix.clone().invert(), starts = captureScaleGroup([pot], [pot]);
  pivot.scale.set(1, .6, 1); pivot.updateMatrix();
  applyScaleGroup(starts, pivot.matrix.clone().multiply(inverse), pivot.scale);
  assert.equal(pot.matrixAutoUpdate, false, 'sheared: its matrix is kept as it is');
  assert.doesNotThrow(() => encodeProject(saved([pot])), 'the squash itself saves');
  assert(applyChannels([pot], [pot], { px: 1 }));
  assert.deepEqual(bottomRow(pot), [0, 0, 0, 1], 'an affine matrix, exactly');
  assert.doesNotThrow(() => encodeProject(saved([pot])));
});

test('a turned child of a turned parent, the parent\'s scale typed, still saves', () => {
  const parent = cube(), child = cube(), objects = [parent, child];
  parent.rotation.set(deg(100), deg(175), deg(320)); child.rotation.set(0, deg(150), deg(270)); child.position.set(-1.28, .55, .69);
  parent.updateMatrixWorld(true); child.updateMatrixWorld(true);
  reparent([child], parent, objects);
  assert(applyChannels([parent], objects, { sx: 3 }));
  assert.equal(child.matrixAutoUpdate, false, 'sheared by its parent\'s scale');
  assert.deepEqual(bottomRow(child), [0, 0, 0, 1], 'an affine matrix, exactly');
  assert.doesNotThrow(() => encodeProject(saved(objects)));
});

test('a size or proportional entry whose scale would pass what a project file holds is refused, as a typed one is', () => {
  const small = cube(); small.geometry = new THREE.BoxGeometry(.5, .5, .5); small.scale.set(1, .5, 1); small.updateMatrix();
  const held = small.matrix.clone();
  assert.equal(applyChannels([small], [small], { dx: 1e30 }), false, 'a size of 1e30 on half a unit: a scale of 2e30');
  assert.equal(applyChannels([small], [small], { sy: 1e30 }, true), false, 'proportional: X and Z would be 2e30');
  assert.deepEqual(small.matrix.elements, held.elements, 'a refused entry changes nothing');
  assert.doesNotThrow(() => encodeProject(saved([small])), 'and the scene still saves');
  // At the limit itself it is taken.
  assert(applyChannels([small], [small], { dx: 5e29 }));
  assert.doesNotThrow(() => encodeProject(saved([small])));
});
