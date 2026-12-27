import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
const { volumeDescriptor, retainVolumeResult, heldVolumeGrid, sourceShadedSmooth, sourceSmoothPieces, storedVolumeSettings, volumeCrisp } = await load('volume-source');
const { createModifiers } = await load('modifiers');
const { defaultVolumeSettings, normalizeVolumeSettings, storedBand, volumeAllowanceMB, MAX_BAND_VOXELS } = await load('volume-types');
const { createSDF } = await load('sdf');
const { createVolumeKernel } = await load('volume-kernel');
const { weldPositions } = await load('mesh-data');

function model(kind = 'sdf-volume') {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
  mesh.userData = { kind, volume: defaultVolumeSettings(2) };
  return mesh;
}
function helper(kind, parent = null) {
  const mesh = new THREE.Mesh(new THREE.BufferGeometry());
  mesh.userData = { kind, parentId: parent?.uuid ?? null };
  if (kind === 'field') mesh.userData.field = { radius: 4, translation: [0, .4, 0] };
  if (kind === 'lattice') mesh.userData.lattice = { targets: null, offsets: Array(81).fill(0) };
  return mesh;
}
function result(descriptor, grid = new Uint8Array([1, 2, 3])) {
  return { source: { key: descriptor.source.key, grid }, metrics: { importMs: 123 }, appliedModifiers: [] };
}

test('volume descriptors expand and cache immutable indexed source before mesh modifiers', () => {
  const mesh = model('stl'), source = mesh.geometry, field = helper('field', mesh), objects = [mesh, field];
  const original = volumeDescriptor(mesh, objects);
  assert.equal(original.source.positions.length, source.index.count * 3);
  const position = source.getAttribute('position');
  for (let i = 0; i < source.index.count; i++) {
    const vertex = source.index.getX(i);
    assert.deepEqual(Array.from(original.source.positions.slice(i * 3, i * 3 + 3)),
      [position.getX(vertex), position.getY(vertex), position.getZ(vertex)]);
  }
  createModifiers(objects).update();
  assert.notEqual(mesh.geometry, source, 'existing Field produces a separate display geometry');
  assert.equal(volumeDescriptor(mesh, objects).source.positions, original.source.positions);
  assert.equal(volumeDescriptor(mesh, objects).source.key, original.source.key);
  field.userData.field.translation[1] = 100;
  field.position.x = 10;
  assert.equal(original.fields[0].data.translation[1], .4, 'job data is a parameter snapshot');
  assert.equal(original.fields[0].matrix[12], 0, 'job data is a matrix snapshot');
});

test('main-thread source grids survive descriptor jobs and reject stale settings results', () => {
  const mesh = model(), initial = volumeDescriptor(mesh, [mesh]), completed = result(initial);
  retainVolumeResult(mesh, completed);
  assert.equal(volumeDescriptor(mesh, [mesh]).source.grid, completed.source.grid);
  assert.deepEqual(mesh.userData.volumeMetrics, completed.metrics);
  mesh.userData.volume.previewVoxelSize *= 2;
  mesh.userData.volume.exportVoxelSize *= 3;
  assert.equal(volumeDescriptor(mesh, [mesh]).source.grid, completed.source.grid, 'quality changes reuse source conversion');
  mesh.userData.volume.voxelSize *= 2;
  const changed = volumeDescriptor(mesh, [mesh]);
  assert.notEqual(changed.source.key, initial.source.key);
  assert.equal(changed.source.grid, undefined);
  const fresh = result(changed, new Uint8Array([4, 5]));
  retainVolumeResult(mesh, fresh);
  retainVolumeResult(mesh, completed);
  assert.equal(volumeDescriptor(mesh, [mesh]).source.grid, fresh.source.grid, 'old worker completion cannot overwrite current cache');
  mesh.geometry = new THREE.BoxGeometry(3, 3, 3);
  retainVolumeResult(mesh, fresh);
  assert.equal(volumeDescriptor(mesh, [mesh]).source.grid, undefined, 'replacement source geometry invalidates conversion');
});

test('a converted mesh in a shell is stored with a band that holds the wall, in steps of two voxels', () => {
  const settings = defaultVolumeSettings(2), voxel = settings.voxelSize;
  assert.equal(storedBand(settings, 0), 4);
  // A wall 6.4 voxels deep, two voxels past it, and the voxel the stored distances fall short of the band.
  assert.equal(storedBand(settings, 6.4 * voxel), 10);
  assert.equal(storedBand(settings, voxel), 4, 'a thin wall keeps the band');
  assert.equal(storedBand(settings, 100 * voxel), MAX_BAND_VOXELS);
  assert.equal(storedBand({ ...settings, bandVoxels: 12 }, 6.4 * voxel), 12, 'never narrower than its own');
  assert.equal(storedBand({ ...settings, previewVoxelSize: 4 * voxel, exportVoxelSize: 3 * voxel }, 6.4 * voxel), 10,
    'preview and export detail leave it');
  // In a Shell, the descriptor (the display's and every job's) and its key take it; its own setting stays.
  const mesh = model(), shell = new THREE.Mesh(new THREE.BufferGeometry());
  shell.userData = { kind: 'null', sdf: { blend: 0, operation: 'shell', wall: 6.4 * voxel }, parentId: null };
  mesh.userData.parentId = shell.uuid;
  const objects = [shell, mesh], solid = volumeDescriptor(mesh, [mesh]), walled = volumeDescriptor(mesh, objects);
  assert.equal(solid.settings.bandVoxels, 4);
  assert.equal(walled.settings.bandVoxels, 10);
  assert.equal(volumeDescriptor(mesh, objects, [6.4 * voxel]).source.key, walled.source.key, 'given the walls, the same');
  assert.notEqual(walled.source.key, solid.source.key);
  assert.equal(mesh.userData.volume.bandVoxels, 4);
  // Its grid is kept when its result comes back for the band it was asked with.
  const completed = result(walled);
  retainVolumeResult(mesh, completed, objects);
  assert.equal(volumeDescriptor(mesh, objects).source.grid, completed.source.grid);
  // Twice as large, the wall reaches half as deep in its own units.
  mesh.scale.setScalar(2); mesh.updateMatrixWorld(true);
  assert.equal(volumeDescriptor(mesh, objects).settings.bandVoxels, 8);
  // Until that grid is made, the display draws the one held, at the same detail.
  assert.equal(volumeDescriptor(mesh, objects).source.grid, undefined);
  assert.deepEqual(heldVolumeGrid(mesh), { key: walled.source.key, grid: completed.source.grid, bandVoxels: 10 });
  mesh.userData.volume.voxelSize *= 2;
  assert.equal(heldVolumeGrid(mesh), undefined, 'not at another detail');
});

test('source grids have a global 128 MiB LRU bound even when undo retains their geometries', () => {
  const a = model(), b = model(), c = model(), d = model();
  const descriptor = mesh => volumeDescriptor(mesh, [mesh]);
  const largeA = new Uint8Array(80 * 1024 ** 2), largeB = new Uint8Array(80 * 1024 ** 2);
  retainVolumeResult(a, result(descriptor(a), largeA));
  assert.equal(descriptor(a).source.grid, largeA);
  retainVolumeResult(b, result(descriptor(b), largeB));
  assert.equal(descriptor(a).source.grid, undefined, 'a second 80 MiB grid evicts the first despite the live geometry');
  assert.equal(descriptor(b).source.grid, largeB);
  const small = new Uint8Array([7]); retainVolumeResult(c, result(descriptor(c), small));
  b.userData.volume.voxelSize *= 2;
  retainVolumeResult(b, result(descriptor(b), largeA));
  assert.equal(descriptor(c).source.grid, small, 'replacing one source key releases its previous allocation');
  assert.equal(descriptor(b).source.grid, largeA); // Touch B after C.
  const medium = new Uint8Array(48 * 1024 ** 2);
  retainVolumeResult(d, result(descriptor(d), medium));
  assert.equal(descriptor(c).source.grid, undefined, 'the least recently used grid is evicted first');
  assert.equal(descriptor(b).source.grid, largeA);
  assert.equal(descriptor(d).source.grid, medium);
  const oversized = new Uint8Array(128 * 1024 ** 2 + 1);
  retainVolumeResult(a, result(descriptor(a), oversized));
  assert.equal(descriptor(a).source.grid, undefined, 'a grid larger than the whole budget is not retained');
  assert.equal(descriptor(b).source.grid, largeA, 'an oversized result does not evict usable cache entries');
});

test('the grids of a source\'s last two settings are kept: an undo and a redo between them find both', () => {
  const mesh = model(), descriptor = () => volumeDescriptor(mesh, [mesh]), balanced = mesh.userData.volume.voxelSize;
  const first = result(descriptor(), new Uint8Array([1]));
  retainVolumeResult(mesh, first);
  mesh.userData.volume.voxelSize = balanced * 1.5;
  assert.equal(descriptor().source.grid, undefined, 'a new detail has no grid yet');
  const second = result(descriptor(), new Uint8Array([2]));
  retainVolumeResult(mesh, second);
  assert.equal(descriptor().source.grid, second.source.grid);
  mesh.userData.volume.voxelSize = balanced;
  assert.equal(descriptor().source.grid, first.source.grid, 'undone: the grid it had');
  mesh.userData.volume.voxelSize = balanced * 1.5;
  assert.equal(descriptor().source.grid, second.source.grid, 'redone: the other');
  // A third detail from the first: the one used last stays beside it, the other makes way.
  mesh.userData.volume.voxelSize = balanced;
  assert.equal(descriptor().source.grid, first.source.grid);
  mesh.userData.volume.voxelSize = balanced * .75;
  const third = result(descriptor(), new Uint8Array([3]));
  retainVolumeResult(mesh, third);
  assert.equal(descriptor().source.grid, third.source.grid);
  mesh.userData.volume.voxelSize = balanced * 1.5;
  assert.equal(descriptor().source.grid, undefined, 'the one used before the last two is gone');
  mesh.userData.volume.voxelSize = balanced;
  assert.equal(descriptor().source.grid, first.source.grid);
  // A grid made again for the same settings takes its earlier one's place, not the other's.
  const again = result(descriptor(), new Uint8Array([4]));
  retainVolumeResult(mesh, again);
  assert.equal(descriptor().source.grid, again.source.grid);
  mesh.userData.volume.voxelSize = balanced * .75;
  assert.equal(descriptor().source.grid, third.source.grid);
  // At one detail with two bands, the display is handed the one used last while a third is made.
  const banded = model(), wide = { ...banded.userData.volume, bandVoxels: 8 }, narrow = { ...wide, bandVoxels: 4 };
  for (const settings of [narrow, wide]) {
    banded.userData.volume = settings;
    retainVolumeResult(banded, result(volumeDescriptor(banded, [banded]), new Uint8Array([settings.bandVoxels])));
  }
  banded.userData.volume = { ...wide, bandVoxels: 12 };
  assert.deepEqual(heldVolumeGrid(banded)?.bandVoxels, 8);
  banded.userData.volume = narrow;
  assert.equal(volumeDescriptor(banded, [banded]).source.grid[0], 4);
  banded.userData.volume = { ...wide, bandVoxels: 12 };
  assert.deepEqual(heldVolumeGrid(banded)?.bandVoxels, 4);
});

test('a source\'s earlier grid is kept only where there is room: it goes before another source\'s does', () => {
  const a = model(), b = model(), descriptor = mesh => volumeDescriptor(mesh, [mesh]);
  const other = new Uint8Array(40 * 1024 ** 2), early = new Uint8Array(50 * 1024 ** 2), late = new Uint8Array(50 * 1024 ** 2);
  retainVolumeResult(a, result(descriptor(a), early));
  retainVolumeResult(b, result(descriptor(b), other));
  // (Compared by identity: a failed comparison of arrays this large would print them.)
  assert.ok(descriptor(a).source.grid === early, 'used after the other source\'s');
  const voxel = a.userData.volume.voxelSize;
  a.userData.volume.voxelSize = voxel * 2;
  retainVolumeResult(a, result(descriptor(a), late));
  assert.ok(descriptor(b).source.grid === other, 'the other source keeps its grid');
  assert.ok(descriptor(a).source.grid === late);
  a.userData.volume.voxelSize = voxel;
  assert.equal(descriptor(a).source.grid, undefined, 'its own earlier grid made the room');
});

test('field targeting follows child branches and explicit siblings on detach and reattach', () => {
  const parent = helper('null'), other = helper('null'), mesh = model(), child = model();
  mesh.userData.parentId = parent.uuid; child.userData.parentId = mesh.uuid;
  const inherited = helper('field', parent), direct = helper('field', mesh), bound = helper('field', parent);
  bound.userData.fieldTargets = [mesh.uuid];
  const unrelated = helper('field'), objects = [parent, other, mesh, child, inherited, direct, bound, unrelated];
  const ids = object => volumeDescriptor(object, objects).fields.map(field => field.id);
  assert.deepEqual(ids(mesh), [inherited.uuid, direct.uuid, bound.uuid]);
  assert.deepEqual(ids(child), [inherited.uuid, direct.uuid, bound.uuid]);
  bound.userData.parentId = other.uuid;
  direct.userData.parentId = null;
  assert.deepEqual(ids(mesh), [inherited.uuid]);
  bound.userData.parentId = parent.uuid;
  direct.userData.parentId = mesh.uuid;
  assert.deepEqual(ids(mesh), [inherited.uuid, direct.uuid, bound.uuid]);
});

test('unsupported modifier diagnostics match lattice, curve, and ancestor array scopes', () => {
  const symmetry = helper('symmetry'), radial = helper('radial', symmetry), mesh = model();
  mesh.userData.parentId = radial.uuid;
  const lattice = helper('lattice', mesh), curve = helper('curve', mesh), unrelated = helper('lattice');
  const helperDisplay = helper('curve'); mesh.add(helperDisplay);
  const objects = [mesh, symmetry, radial, lattice, curve, unrelated];
  // (Each is named as the Scene list names it, and by no id: the footer says these words, volume.ts volumeUntakenWords.)
  Object.entries({ symmetry, radial, lattice, curve, unrelated, helperDisplay }).forEach(([name, object]) => { object.name = `The ${name}`; });
  const descriptor = volumeDescriptor(mesh, objects);
  assert.deepEqual([...descriptor.unsupported].sort(), ['The curve', 'The lattice', 'The radial', 'The symmetry']);
  // One without a name is called by what it is; and two of one name are said once.
  curve.name = ''; radial.name = '';
  assert.deepEqual([...volumeDescriptor(mesh, objects).unsupported].sort(), ['The lattice', 'The symmetry', 'the Radial array', 'the path']);
  curve.name = 'The lattice'; radial.name = 'The radial';
  assert.deepEqual([...volumeDescriptor(mesh, objects).unsupported].sort(), ['The lattice', 'The radial', 'The symmetry']);
  curve.name = 'The curve';
  lattice.userData.parentId = null;
  assert.equal(volumeDescriptor(mesh, objects).unsupported.length, 3);
});

test('empty and malformed restored sources fail in the worker boundary without breaking rendering', async () => {
  // No kernel function should be called: its input validator rejects these
  // descriptors before allocating or accessing WebAssembly memory.
  const cpu = createVolumeKernel({});
  for (const positions of [[], [0, 0, 0, 1, 1, 1]]) {
    const mesh = model();
    mesh.geometry = new THREE.BufferGeometry()
      .setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
      .setAttribute('normal', new THREE.Float32BufferAttribute(positions, 3));
    const reports = [], original = mesh.geometry;
    let calls = 0;
    const runner = { async run(job) {
      calls++;
      const descriptor = job.objects[0].volume;
      assert.equal(descriptor.source.positions.length, positions.length);
      cpu.convert(descriptor.source.positions, descriptor.settings);
      throw new Error('invalid source unexpectedly passed validation');
    } };
    const manager = createSDF({}, [mesh], message => reports.push(message), runner);
    try {
      assert.doesNotThrow(() => manager.update());
      await assert.rejects(manager.whenIdle(), /finite, closed triangle mesh/);
      assert.equal(calls, 1);
      assert(reports.some(message => /Keeping the last successful mesh/.test(message)));
      assert.equal(mesh.geometry, original, 'invalid conversion never modifies its source');
      assert.doesNotThrow(() => manager.update());
    } finally { manager.dispose(); }
  }
  const absent = model(); absent.geometry = new THREE.BufferGeometry();
  assert.equal(volumeDescriptor(absent, [absent]).source.positions.length, 0);
});

// Crisp edges changes what the display's textures hold, and nothing else:
// the grid, its key and all a job is told of the object are the same with
// the tick or without, so ticking it converts nothing and meshes nothing again.
test('Crisp edges is the converted object\'s choice, and the display\'s alone: the mesher\'s descriptor and the grid\'s key say nothing of it', () => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1).toNonIndexed());
  mesh.userData = { kind: 'sdf-volume', volume: defaultVolumeSettings(2) };
  const before = volumeDescriptor(mesh, [mesh]), text = JSON.stringify({ ...before, source: { key: before.source.key } });
  assert.equal(volumeCrisp(mesh), false);
  mesh.userData.volume = normalizeVolumeSettings({ ...mesh.userData.volume, crisp: true });
  assert.equal(mesh.userData.volume.crisp, true); assert.equal(volumeCrisp(mesh), true);
  const ticked = volumeDescriptor(mesh, [mesh]);
  assert.equal(JSON.stringify({ ...ticked, source: { key: ticked.source.key } }), text, 'what a job is told of it, to the letter');
  assert.equal('crisp' in ticked.settings, false); assert.equal('crisp' in storedVolumeSettings(mesh, [mesh]), false);
  assert.equal(ticked.source.positions, before.source.positions);
  // A flag, there only while it is on; any other value is off.
  for (const off of [false, 0, 1, 'true', undefined]) assert.equal('crisp' in normalizeVolumeSettings({ ...mesh.userData.volume, crisp: off }), false, String(off));
  // With Smooth and a hollow form's flag, each stays.
  assert.deepEqual(Object.keys(normalizeVolumeSettings({ ...mesh.userData.volume, smooth: true, nested: true })).slice(-3), ['nested', 'smooth', 'crisp']);
});

// Smooth shading changes the normal the display shades by, and nothing else:
// no grid, no texture, no mesh. Ticking it converts nothing and meshes nothing.
test('Smooth shading is the converted object\'s choice, and the display\'s alone: the mesher\'s descriptor and the grid\'s key say nothing of it', () => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1).toNonIndexed());
  mesh.userData = { kind: 'sdf-volume', volume: defaultVolumeSettings(2) };
  const before = volumeDescriptor(mesh, [mesh]), text = JSON.stringify({ ...before, source: { key: before.source.key } });
  assert.equal('smoothShading' in mesh.userData.volume, false, 'off unless ticked');
  mesh.userData.volume = normalizeVolumeSettings({ ...mesh.userData.volume, smoothShading: true });
  assert.equal(mesh.userData.volume.smoothShading, true);
  const ticked = volumeDescriptor(mesh, [mesh]);
  assert.equal(JSON.stringify({ ...ticked, source: { key: ticked.source.key } }), text, 'what a job is told of it, to the letter');
  assert.equal('smoothShading' in ticked.settings, false); assert.equal('smoothShading' in storedVolumeSettings(mesh, [mesh]), false);
  assert.equal(ticked.source.positions, before.source.positions);
  // A flag, there only while it is on; any other value is off.
  for (const off of [false, 0, 1, 'true', undefined]) assert.equal('smoothShading' in normalizeVolumeSettings({ ...mesh.userData.volume, smoothShading: off }), false, String(off));
  // With the other flags, each stays.
  assert.deepEqual(Object.keys(normalizeVolumeSettings({ ...mesh.userData.volume, smooth: true, nested: true, crisp: true })).slice(-4), ['nested', 'smooth', 'crisp', 'smoothShading']);
});

// Finer where detailed changes exports alone (rust/src/adaptive.rs): no grid,
// no texture, no view. Only Export STL's job names it (SDFJob.finer), so the
// descriptor that every view, Slice, Panels and Matrix job carries says nothing.
test('Finer where detailed is the converted object\'s choice, for Export STL: its grid key, settings and descriptor say nothing of it', () => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1).toNonIndexed());
  mesh.userData = { kind: 'sdf-volume', volume: defaultVolumeSettings(2) };
  const before = volumeDescriptor(mesh, [mesh]);
  assert.equal('finer' in mesh.userData.volume, false, 'off unless ticked');
  assert.equal('finer' in before, false);
  mesh.userData.volume = normalizeVolumeSettings({ ...mesh.userData.volume, finer: true });
  const ticked = volumeDescriptor(mesh, [mesh]);
  assert.equal('finer' in ticked, false, 'the descriptor (and so every form signature) is unchanged');
  assert.equal(ticked.source.key, before.source.key, 'the same grid');
  assert.equal('finer' in ticked.settings, false); assert.equal('finer' in storedVolumeSettings(mesh, [mesh]), false);
  for (const off of [false, 0, 1, 'true', undefined]) assert.equal('finer' in normalizeVolumeSettings({ ...mesh.userData.volume, finer: off }), false, String(off));
});

test('Smooth is the converted object\'s choice: off, its triangles go to the converter as modelled; on, rounded; each with its own grid key', () => {
  const ball = new THREE.IcosahedronGeometry(1, 1).toNonIndexed();
  const mesh = new THREE.Mesh(ball);
  mesh.userData = { kind: 'sdf-volume', volume: defaultVolumeSettings(2) };
  const plain = volumeDescriptor(mesh, [mesh]);
  assert.equal(plain.settings.smooth, undefined);
  assert.equal(plain.source.positions.length, 80 * 9, 'as modelled: its eighty flat triangles');
  mesh.userData.volume = normalizeVolumeSettings({ ...mesh.userData.volume, smooth: true });
  const round = volumeDescriptor(mesh, [mesh]);
  assert.equal(round.settings.smooth, true);
  assert.equal(round.source.positions.length, 80 * 16 * 9, 'rounded: each triangle sixteen');
  assert.notEqual(round.source.key, plain.source.key, 'a grid of the one is not a grid of the other');
  assert.equal(volumeDescriptor(mesh, [mesh]).source.positions, round.source.positions, 'rounded once');
  assert.equal(sourceSmoothPieces(mesh), 4);
  // Off again: the same array as before.
  mesh.userData.volume = normalizeVolumeSettings({ ...mesh.userData.volume, smooth: false });
  assert.equal(volumeDescriptor(mesh, [mesh]).source.positions, plain.source.positions);
  assert.equal('smooth' in mesh.userData.volume, false, 'a flag: there only while it is on');
  // Flat-shaded as it is, it would not be rounded at conversion; with the sphere's normals it would.
  ball.computeVertexNormals();
  assert.equal(sourceShadedSmooth(mesh), false);
  ball.setAttribute('normal', ball.getAttribute('position').clone());
  assert.equal(sourceShadedSmooth(mesh), true);
});

test('a conversion\'s allowance is for the triangles converted: Smooth\'s several times as many get the next step up, never less than asked', () => {
  // (About 2 KiB a triangle and 8 MiB besides, in steps of 1, 2 and 4 GiB.)
  assert.equal(volumeAllowanceMB(1_000), 1024);
  assert.equal(volumeAllowanceMB(40_000), 1024);
  // The same mesh with each triangle in sixteen: past the first step.
  assert.equal(volumeAllowanceMB(40_000 * 16), 2048);
  assert.equal(volumeAllowanceMB(2_000_000), 4096);
  assert.equal(volumeAllowanceMB(1_000, 2048), 2048);
  assert.equal(volumeAllowanceMB(40_000 * 16, 4096), 4096);
  assert.equal(volumeAllowanceMB(1e9), 4096);
});

test('a bake\'s source mesh is welded where its corners coincide, and the converter is given the same corners back, bit for bit', () => {
  // A cube's twelve triangles, corners apart as an STL holds them, a face of it at zero and two of that face's
  // coordinates negative zeros. (Still the cube: one with a corner moved would be a coarse mesh with something
  // to round, which the converter is given rounded, smooth-source.ts.)
  const flat = new THREE.BoxGeometry(2, 2, 2).translate(1, 0, 0).toNonIndexed().getAttribute('position').array.slice();
  const zeros = []; for (let i = 0; i < flat.length && zeros.length < 2; i += 3) if (flat[i] === 0) zeros.push(i);
  for (const i of zeros) flat[i] = -0;
  const { positions, index } = weldPositions(flat);
  assert.equal(index.length, 36);
  assert(positions.length / 3 <= 10, `${positions.length / 3} vertices: the cube's eight, and the zeros apart by sign`);
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(positions, 3)).setIndex(new THREE.BufferAttribute(index, 1));
  const mesh = new THREE.Mesh(geometry);
  mesh.userData = { kind: 'sdf-volume', volume: defaultVolumeSettings(2) };
  const given = volumeDescriptor(mesh, [mesh]).source.positions;
  assert.deepEqual(new Uint32Array(given.buffer), new Uint32Array(flat.buffer), 'the same bits, the sign of a zero included');
  // Vertices in the order they are first met, each corner's its own.
  assert.deepEqual([...index.subarray(0, 3)], [0, 1, 2]);
  for (let corner = 0; corner < index.length; corner++) for (let axis = 0; axis < 3; axis++) assert(Object.is(positions[index[corner] * 3 + axis], flat[corner * 3 + axis]));
  // Round coordinates on a lattice, as many as a mesh has: every corner found again, none confused with another.
  const lattice = new Float32Array(3 * 60_000);
  for (let i = 0; i < 60_000; i++) lattice.set([i % 40, Math.floor(i / 40) % 25, Math.floor(i / 1000) * 0.5], i * 3);
  const twice = new Float32Array(lattice.length * 2); twice.set(lattice); twice.set(lattice, lattice.length);
  const again = weldPositions(twice);
  assert.equal(again.positions.length, lattice.length);
  assert.deepEqual(again.positions, lattice);
  assert.deepEqual(again.index.subarray(60_000), again.index.subarray(0, 60_000));
  assert.deepEqual(weldPositions(new Float32Array()), { positions: new Float32Array(), index: new Uint32Array() });
});
