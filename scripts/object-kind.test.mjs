import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// What the Scene list's icons say of each object (src/object-kind.ts), the
// view's Guides switch (src/guides-view.ts), and the voxels the Hollower's
// Bake SDF takes (src/hollower.ts).
const { objectKindIcon } = await load('object-kind');
const { guidesShown, setGuidesShown, isGuideObject, hideGuideObjects } = await load('guides-view');
const { hollowVoxelSize } = await load('hollower');
const { volumeDetailId } = await load('volume-quality');
const { GLYPHS } = await load('graphite-icons');
const { DEFAULT_KEYMAP } = await load('hotkeys');

function object(kind, sdf, parent = null) {
  const mesh = new THREE.Mesh();
  mesh.userData = { kind, parentId: parent?.uuid ?? null, ...(sdf ? { sdf } : {}) };
  return mesh;
}

test('each kind of object has its own icon, and what cuts says so', () => {
  const icon = (...given) => objectKindIcon(...given);
  // A mesh, whatever made it.
  for (const kind of ['stl', 'sphere', 'cube', 'cylinder', 'suzanne']) assert.deepEqual([icon(object(kind)).icon, icon(object(kind)).type], ['wireframe', 'mesh']);
  // An SDF primitive: its shape.
  for (const shape of ['sphere', 'cube', 'cone', 'cylinder', 'torus', 'polygon']) {
    const found = icon(object(`sdf-${shape}`, { operation: 'union', blend: 0 }));
    assert.deepEqual([found.icon, found.type, found.operation], [shape, 'primitive', '']);
  }
  // An SDF object made from a mesh (To SDF, the Hollower's Bake SDF).
  const volume = icon(object('sdf-volume', { operation: 'union', blend: 0, wall: .08 }));
  assert.deepEqual([volume.icon, volume.type], ['convert-sdf', 'volume']);
  assert.match(volume.label, /To SDF/); assert.match(volume.label, /hollow/);
  assert.doesNotMatch(icon(object('sdf-volume', { operation: 'union', blend: 0 })).label, /hollow/);
  // What cuts.
  assert.equal(icon(object('sdf-cylinder', { operation: 'subtract', blend: 0 })).operation, 'subtract');
  assert.equal(icon(object('sdf-cube', { operation: 'intersect', blend: 0 })).operation, 'intersect');
  // Nulls, by what they do to the SDFs inside them.
  const group = object('null'), child = object('sdf-sphere', { operation: 'union', blend: 0 }, group);
  assert.equal(icon(group, [group, child]).icon, 'group');
  assert.equal(icon(object('null'), []).icon, 'locator');
  assert.equal(icon(object('null', { operation: 'shell', wall: .1 })).icon, 'shell');
  assert.equal(icon(object('null', { operation: 'panel' })).icon, 'panel-cut');
  assert.deepEqual([icon(object('null', { operation: 'subtract', blend: 0 })).icon, icon(object('null', { operation: 'subtract', blend: 0 })).operation], ['subtract', 'subtract']);
  // Deformers, paths, arrays, instances.
  for (const [kind, glyph] of [['lattice', 'lattice'], ['field', 'field'], ['symmetry', 'symmetry'], ['radial', 'radial'], ['scatter', 'scatter'], ['curve', 'bezier'], ['circle', 'circle']]) {
    assert.deepEqual([icon(object(kind)).icon, icon(object(kind)).type], [glyph, 'modifier']);
  }
  assert.equal(icon(object('instance')).icon, 'instance');
  // Every icon named is one the icon set has.
  const kinds = ['stl', 'sdf-sphere', 'sdf-cube', 'sdf-cone', 'sdf-cylinder', 'sdf-torus', 'sdf-polygon', 'sdf-volume', 'null', 'lattice', 'field', 'symmetry', 'radial', 'scatter', 'curve', 'circle', 'instance'];
  for (const kind of kinds) assert(Object.hasOwn(GLYPHS, icon(object(kind)).icon), kind);
  for (const operation of ['shell', 'panel', 'subtract', 'intersect']) assert(Object.hasOwn(GLYPHS, icon(object('null', { operation })).icon), operation);
});

test('with Guides off, guides sit out the draws and come back after them; the form stays', () => {
  assert.equal(guidesShown(), true);
  const cross = new THREE.LineSegments(); cross.userData.locatorDisplay = true;
  const frame = new THREE.LineLoop(); frame.name = 'Board frame';
  const picture = new THREE.Mesh(); picture.name = 'Board picture';
  const nullObject = object('null'); nullObject.add(cross, frame, picture);
  const lattice = object('lattice'), path = object('curve'), sphere = object('sdf-sphere', { operation: 'union' }), mesh = object('stl'), array = object('radial');
  const hiddenLattice = object('lattice'); hiddenLattice.visible = false;
  const objects = [nullObject, lattice, path, sphere, mesh, array, hiddenLattice];
  assert.deepEqual(objects.map(isGuideObject), [true, true, true, false, false, false, true]);
  // On: nothing is hidden.
  assert.deepEqual(hideGuideObjects(objects), []);
  setGuidesShown(false);
  try {
    const hidden = hideGuideObjects(objects);
    // A null's cross and a board's frame, not the board's pictures; a cage; a path. Not the form, nor an array's copies.
    assert.deepEqual(new Set(hidden), new Set([cross, frame, lattice, path]));
    assert.deepEqual([cross.visible, frame.visible, picture.visible, nullObject.visible], [false, false, true, true]);
    assert.deepEqual([lattice.visible, path.visible, sphere.visible, mesh.visible, array.visible], [false, false, true, true, true]);
    // The caller shows them again: what was hidden before stays hidden.
    for (const item of hidden) item.visible = true;
    assert.equal(hiddenLattice.visible, false);
    assert(!hidden.includes(hiddenLattice));
  } finally { setGuidesShown(true); }
  assert.equal(guidesShown(), true);
});

test('Bake SDF takes To SDF\'s Fine detail: the longest side over 128', () => {
  assert.equal(hollowVoxelSize([3.2, 2, 1.7]), 3.2 / 128);
  assert.equal(hollowVoxelSize([1, 100, 1]), 100 / 128);
  // The Inspector names it Fine.
  assert.equal(volumeDetailId(3.2, { voxelSize: hollowVoxelSize([3.2, 2, 1.7]) }), 'fine');
  assert(hollowVoxelSize([0, 0, 0]) > 0);
});

test('H is Form only by default, and no other command has it', () => {
  assert.deepEqual(DEFAULT_KEYMAP['form-only'], ['H']);
  assert.equal(Object.entries(DEFAULT_KEYMAP).filter(([, keys]) => keys.includes('H')).length, 1);
});
