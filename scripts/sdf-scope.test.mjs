import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { boxTriangles, meshStatistics } from './volume-experiment-fixtures.mjs';

// Grouped cutters cut only inside their group (src/sdf-scope.ts, rust/src/scope.rs).
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync('cargo', ['build', '--manifest-path', 'rust/Cargo.toml', '--target', 'wasm32-unknown-unknown', '--release', '--locked'],
  { cwd: root, stdio: 'pipe' });
const wasm = (await WebAssembly.instantiate(readFileSync(new URL('../rust/target/wasm32-unknown-unknown/release/esper_geometry.wasm', import.meta.url)))).instance.exports;
const { meshSDF, sdfSeed, sdfGroups } = await load('sdf');
const { sdfAssemblies, sdfShells, sdfScopeEncode, sdfScopeGroups, sdfScopeMasks, MAX_SDF_SCOPES } = await load('sdf-scope');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const { executeVolumeJob } = await load('volume');
const kernel = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
const nano = createVolumeKernel(await instantiateVolumeKernel(kernel));
const rust = (await WebAssembly.instantiate(kernel, {})).instance.exports;

function sdf(kind, { position = [0, 0, 0], scale = [1, 1, 1], operation = 'union', parent = null } = {}) {
  const mesh = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial());
  mesh.userData = { kind: `sdf-${kind}`, sdf: { operation, blend: 0 }, parentId: parent?.uuid ?? null };
  mesh.position.fromArray(position); mesh.scale.fromArray(scale);
  return mesh;
}
function locator(parent = null) {
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  mesh.userData = { kind: 'null', parentId: parent?.uuid ?? null };
  return mesh;
}
// A null set to Subtract or Intersect: an assembly.
function cuttingNull(operation, parent = null, blend = 0) {
  const mesh = locator(parent); mesh.userData.sdf = { operation, blend };
  return mesh;
}
function volumeOf(mesh, geometry) {
  mesh.updateWorldMatrix(true, false);
  const p = geometry.getAttribute('position'), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const index = geometry.index, at = i => index ? index.getX(i) : i;
  let sum = 0;
  for (let i = 0; i < (index?.count ?? p.count); i += 3) {
    a.fromBufferAttribute(p, at(i)).applyMatrix4(mesh.matrixWorld);
    b.fromBufferAttribute(p, at(i + 1)).applyMatrix4(mesh.matrixWorld);
    c.fromBufferAttribute(p, at(i + 2)).applyMatrix4(mesh.matrixWorld);
    sum += a.dot(b.cross(c)) / 6;
  }
  return sum;
}

test('a parented cutter belongs to its parent, a cutter beneath a cutter shares its group', () => {
  const group = locator(), terrain = sdf('sphere', { parent: group }), flatten = sdf('cube', { operation: 'subtract', parent: group });
  const chained = sdf('sphere', { operation: 'subtract', parent: flatten });
  const loose = sdf('sphere'), cutLoose = sdf('sphere', { operation: 'intersect', parent: loose });
  const global = sdf('sphere', { operation: 'subtract' });
  const models = [terrain, flatten, chained, loose, cutLoose, global];
  const paths = sdfScopeGroups(models, [group, ...models]);
  assert.deepEqual(paths.get(flatten), [group.uuid]);
  assert.deepEqual(paths.get(chained), [group.uuid], 'cutters stacked under a cutter cut the same group');
  assert.deepEqual(paths.get(terrain), [group.uuid]);
  assert.deepEqual(paths.get(loose), [loose.uuid], 'a cutter beneath a shape cuts that shape');
  assert.deepEqual(paths.get(cutLoose), [loose.uuid]);
  assert.equal(paths.has(global), false, 'an ungrouped cutter cuts everything, as before');
  // A shape inside nested groups lists every cutter group, outermost first.
  const inner = locator(group), deep = sdf('cube', { parent: inner }), innerCut = sdf('cube', { operation: 'subtract', parent: inner });
  const nested = sdfScopeGroups([...models, deep, innerCut], [group, inner, ...models, deep, innerCut]);
  assert.deepEqual(nested.get(deep), [group.uuid, inner.uuid]);
  assert.deepEqual(nested.get(innerCut), [inner.uuid]);
});

test('masks number groups outermost first and give memberless cutters a bit nobody has', () => {
  assert.deepEqual(sdfScopeMasks([
    { groups: ['outer', 'inner'], operator: false }, { groups: ['outer'], operator: false }, { operator: false },
    { groups: ['inner'], operator: true }, { groups: ['outer'], operator: true }, { groups: ['elsewhere'], operator: true }, { operator: true },
  ]), [3, 1, 0, 2, 1, 4, 0]);
  assert.deepEqual(sdfScopeMasks([{ operator: false }, { operator: true }]), [0, 0]);
  const many = Array.from({ length: MAX_SDF_SCOPES + 1 }, (_, i) => `group-${i}`);
  assert.throws(() => sdfScopeMasks([...many.map(id => ({ groups: [id], operator: false })), ...many.map(id => ({ groups: [id], operator: true }))]),
    /At most 24 groups/);
});

test('a grouped cutter joins only the components holding part of its group', () => {
  const group = locator(), terrain = sdf('sphere', { parent: group }), flatten = sdf('cube', { operation: 'subtract', parent: group });
  const far = sdf('sphere', { position: [100, 0, 0] }), global = sdf('sphere', { operation: 'subtract', position: [50, 0, 0] });
  const components = sdfGroups([terrain, flatten, far, global], [terrain, flatten, far, global], [group, terrain, flatten, far, global]);
  const members = components.map(component => component.map(entry => entry.mesh));
  const withTerrain = members.find(component => component.includes(terrain)), withFar = members.find(component => component.includes(far));
  assert(withTerrain.includes(flatten) && withTerrain.includes(global));
  assert(!withFar.includes(flatten) && withFar.includes(global));
});

test('flattening a grouped shape leaves room for a new shape outside the group', () => {
  // A terrain sphere flattened by a cutter in its group (the default cube is
  // 2/sqrt(3) across, so its bottom face is at 1.5 - 2/sqrt(3)); a new small
  // sphere sits where the cutter removed material.
  const group = locator();
  const terrain = sdf('sphere', { scale: [2, 2, 2], parent: group });
  const flatten = sdf('cube', { position: [0, 1.5, 0], scale: [6, 2, 6], operation: 'subtract', parent: group });
  const added = sdf('sphere', { position: [0, 1.2, 0], scale: [.5, .5, .5] });
  const scene = [group, terrain, flatten, added];
  const grouped = meshSDF(wasm, [terrain, flatten, added], { resolution: 2 }, undefined, 1, false, scene);
  try {
    const sphere = 4 / 3 * Math.PI * .125;
    assert(Math.abs(volumeOf(added, grouped.get(added)) - sphere) < sphere * .03, 'the new sphere keeps its whole volume');
    grouped.get(terrain).computeBoundingBox();
    const top = grouped.get(terrain).boundingBox.clone().applyMatrix4(terrain.matrixWorld).max.y;
    assert(Math.abs(top - (1.5 - 2 / Math.sqrt(3))) < .02, `the terrain stays flattened (top ${top})`);
  } finally { grouped.forEach(geometry => geometry.dispose()); }
  // The same cutter without a group removes the new sphere as before.
  flatten.userData.parentId = null; terrain.userData.parentId = null;
  const flat = meshSDF(wasm, [terrain, flatten, added], { resolution: 2 }, undefined, 1, false, scene);
  try { assert.equal(flat.get(added).getAttribute('position').count, 0); }
  finally { flat.forEach(geometry => geometry.dispose()); }
});

test('converted-mesh volumes follow the same group rule', () => {
  const identity = new THREE.Matrix4().toArray();
  const settings = { voxelSize: .05, bandVoxels: 4, previewVoxelSize: .1, exportVoxelSize: .075, memoryLimitMB: 128 };
  const volume = (groups) => ({ id: 'volume', kind: 'sdf-volume', matrix: identity, parameters: { blend: 0, operation: 'union' },
    volume: { settings, source: { key: 'scope-volume-box', positions: boxTriangles(2, 2, 2) }, fields: [] }, ...(groups ? { groups } : {}) });
  const cutter = (groups) => ({ id: 'cutter', kind: 'sdf-cube', parameters: { blend: 0, operation: 'subtract' },
    matrix: new THREE.Matrix4().makeScale(4, 1, 4).setPosition(0, .75, 0).toArray(), ...(groups ? { groups } : {}) });
  const filler = { id: 'filler', kind: 'sdf-sphere', parameters: { blend: 0, operation: 'union' },
    matrix: new THREE.Matrix4().makeScale(.3, .3, .3).setPosition(0, .65, 0).toArray() };
  const run = objects => executeVolumeJob(rust, nano, { objects, quality: 'export', indexed: false, settings: { resolution: 1, decimation: 0 } });
  const grouped = run([volume(['g']), cutter(['g']), filler]);
  const added = grouped.find(buffer => buffer.id === 'filler');
  assert(added.vertices.length > 0, 'the filler survives a cutter grouped with the volume');
  const positions = new Float32Array(added.vertices.length / 2);
  for (let i = 0; i < positions.length / 3; i++) positions.set(added.vertices.subarray(i * 6, i * 6 + 3), i * 3);
  const stats = meshStatistics(positions);
  assert(Math.abs(stats.dimensions[1] - 2) < .1, `the filler keeps its size (${stats.dimensions[1]})`);
  const box = grouped.find(buffer => buffer.id === 'volume');
  let top = -Infinity; for (let i = 1; i < box.vertices.length; i += 6) top = Math.max(top, box.vertices[i]);
  assert(Math.abs(top - (.75 - 1 / Math.sqrt(3))) < .05, `the volume is still cut (top ${top})`);
  const flat = run([volume(), cutter(), filler]);
  assert.equal(flat.find(buffer => buffer.id === 'filler').vertices.length, 0, 'ungrouped, the cutter removes the filler');
});

test('a null set to Subtract makes the SDFs beneath it one assembly, cutting inside its own group', () => {
  const group = locator(), assembly = cuttingNull('subtract', group), inner = cuttingNull('intersect', assembly, .2);
  const a = sdf('sphere', { parent: assembly }), b = sdf('cube', { parent: inner }), cut = sdf('cube', { operation: 'subtract', parent: assembly });
  const solid = sdf('sphere', { parent: group }), loose = sdf('sphere');
  const models = [a, b, cut, solid, loose], hierarchy = [group, assembly, inner, ...models];
  const held = sdfAssemblies(models, hierarchy);
  assert.deepEqual(held.get(a), [{ id: assembly.uuid, scope: group.uuid, operation: 'subtract', blend: 0 }]);
  assert.deepEqual(held.get(b).map(entry => entry.id), [assembly.uuid, inner.uuid], 'assemblies list outermost first');
  assert.deepEqual(held.get(b)[1], { id: inner.uuid, scope: assembly.uuid, operation: 'intersect', blend: .2 }, 'a nested assembly cuts the one around it');
  assert.deepEqual(held.get(cut).map(entry => entry.id), [assembly.uuid]);
  assert(!held.has(solid) && !held.has(loose), 'shapes outside an assembly stay solids');
  const paths = sdfScopeGroups(models, hierarchy);
  assert.deepEqual(paths.get(a), [group.uuid, assembly.uuid]);
  assert.deepEqual(paths.get(b), [group.uuid, assembly.uuid, inner.uuid]);
  assert.deepEqual(paths.get(cut), [assembly.uuid], 'a cutter inside an assembly shapes the assembly');
  assert.deepEqual(paths.get(solid), [group.uuid]);
  // Set back to Add it is an ordinary group again.
  assembly.userData.sdf = { operation: 'union', blend: 0 };
  assert.deepEqual(sdfAssemblies(models, hierarchy).get(b).map(entry => entry.id), [inner.uuid]);
  assert(!sdfAssemblies(models, hierarchy).has(a));
});

test('assemblies encode as the rows Rust reads; one without shapes here drops out', () => {
  const subtract = { id: 'a', scope: 'g', operation: 'subtract', blend: .5 };
  assert.deepEqual(sdfScopeEncode([{ groups: ['g'], operator: false }, { groups: ['g', 'a'], operator: false, assemblies: [subtract] }]),
    { masks: [1, 3], assemblies: [[2, 1, 1, .5]] });
  const everything = { id: 'a', scope: null, operation: 'intersect', blend: 0 }, hard = { id: 'b', scope: null, operation: 'subtract', blend: 0, hardCut: true };
  assert.deepEqual(sdfScopeEncode([{ operator: false }, { groups: ['a'], operator: false, assemblies: [everything] },
    { groups: ['b'], operator: false, assemblies: [hard] }]), { masks: [0, 1, 2], assemblies: [[1, 0, 2, 0], [2, 0, 3, 0]] });
  // Only a cutter inside it here: the assembly has no shape, and the cutter cuts nothing.
  assert.deepEqual(sdfScopeEncode([{ operator: false }, { groups: ['a'], operator: true, assemblies: [everything] }]),
    { masks: [0, 1], assemblies: [] });
});

// A sphere of radius 2 in a group, and an assembly in that group holding two
// spheres of radius 0.6 sunk into its top at x = -0.7 and 0.7.
function assemblyScene(operation = 'subtract') {
  const group = locator(), solid = sdf('sphere', { scale: [2, 2, 2], parent: group });
  const assembly = cuttingNull(operation, group);
  const left = sdf('sphere', { position: [-.7, 1.7, 0], scale: [.6, .6, .6], parent: assembly });
  const right = sdf('sphere', { position: [.7, 1.7, 0], scale: [.6, .6, .6], parent: assembly });
  return { group, solid, assembly, left, right, scene: [group, assembly, solid, left, right] };
}
function solidVolume(models, scene, solid) {
  const output = meshSDF(wasm, models, { resolution: 2 }, undefined, 1, false, scene);
  try {
    for (const [mesh, geometry] of output) if (mesh !== solid && mesh.userData.sdf.operation === 'union') {
      if (!scene.some(object => object.uuid === mesh.userData.parentId && object.userData.sdf)) continue;
      assert.equal(geometry.getAttribute('position').count, 0, 'an assembly\'s shapes have no surface of their own');
    }
    return volumeOf(solid, output.get(solid));
  } finally { output.forEach(geometry => geometry.dispose()); }
}

test('an assembly cuts as one shape: like its shapes as cutters, more where they blend, nothing when empty', () => {
  const { group, solid, assembly, left, right, scene } = assemblyScene();
  const whole = 4 / 3 * Math.PI * 8, cut = solidVolume([solid, left, right], scene, solid);
  // Each removes a lens of 0.583 (spheres of radius 2 and 0.6, centres 1.84 apart).
  assert(Math.abs(whole - cut - 2 * .583) < .05, `the assembly cuts two lenses from the sphere (${cut} of ${whole})`);
  // Unblended, it cuts exactly as the same shapes would as cutters in the group.
  for (const shape of [left, right]) { shape.userData.sdf.operation = 'subtract'; shape.userData.parentId = group.uuid; }
  const cutters = solidVolume([solid, left, right], scene, solid);
  assert(Math.abs(cutters - cut) < 1e-9 * whole, `as cutters ${cutters}, as an assembly ${cut}`);
  for (const shape of [left, right]) { shape.userData.sdf.operation = 'union'; shape.userData.parentId = assembly.uuid; }
  // Its shapes blend into one first, so the bridge between them cuts too.
  for (const shape of [left, right]) shape.userData.sdf.blend = .5;
  const blended = solidVolume([solid, left, right], scene, solid);
  assert(blended < cut - .01, `blended shapes cut more (${blended} vs ${cut})`);
  // An assembly with no SDFs in it does nothing.
  const empty = cuttingNull('subtract', group);
  assert(Math.abs(solidVolume([solid], [...scene, empty], solid) - whole) < whole * .02);
});

test('a subtracting group inside another cuts that one\'s shape', () => {
  // A slab removes the sphere above y = 0.5; a ball subtracted from the slab
  // (an assembly inside the assembly) leaves that much of the sphere standing.
  const unit = 2 / Math.sqrt(3), group = locator(), solid = sdf('sphere', { scale: [2, 2, 2], parent: group });
  const outer = cuttingNull('subtract', group), inner = cuttingNull('subtract', outer);
  const slab = sdf('cube', { position: [0, 1.5, 0], scale: [6 / unit, 2 / unit, 6 / unit], parent: outer });
  const ball = sdf('sphere', { position: [0, 1.4, 0], scale: [.5, .5, .5], parent: inner });
  const scene = [group, outer, inner, solid, slab, ball], below = 4 / 3 * Math.PI * 8 - Math.PI * 1.5 ** 2 * (6 - 1.5) / 3;
  const nested = solidVolume([solid, slab, ball], scene, solid);
  assert(Math.abs(nested - below - 4 / 3 * Math.PI * .125) < .05 * below, `the ball of the sphere stays (${nested})`);
  inner.userData.sdf.operation = 'union';
  const plain = solidVolume([solid, slab, ball], scene, solid);
  assert(Math.abs(plain - below) < .03 * below, `as an ordinary group inside, the ball cuts too (${plain} of ${below})`);
});

test('an assembly reaches only its group; at the root it cuts every SDF it meets', () => {
  const { solid, assembly, left, right, scene } = assemblyScene();
  // A loose sphere around the right-hand shape, outside the group.
  const loose = sdf('sphere', { position: [4, 2, 0], scale: [1, 1, 1] });
  right.position.set(4, 2, 0); right.scale.setScalar(1.2);
  const models = [solid, left, right, loose], ball = 4 / 3 * Math.PI;
  const output = meshSDF(wasm, models, { resolution: 2 }, undefined, 1, false, [...scene, loose]);
  try { assert(Math.abs(volumeOf(loose, output.get(loose)) - ball) < ball * .03, 'outside the group the loose sphere is whole'); }
  finally { output.forEach(geometry => geometry.dispose()); }
  assembly.userData.parentId = null;
  const global = meshSDF(wasm, models, { resolution: 2 }, undefined, 1, false, [...scene, loose]);
  try { assert.equal(global.get(loose).getAttribute('position').count, 0, 'at the root the assembly removes it'); }
  finally { global.forEach(geometry => geometry.dispose()); }
});

test('an Intersect assembly keeps only what lies inside its shapes', () => {
  const { solid, left, right, scene } = assemblyScene('intersect');
  // One box over the top half (the default cube is 2/sqrt(3) across): what is
  // left of the sphere is that half.
  const unit = 2 / Math.sqrt(3);
  left.position.set(0, 2, 0); left.scale.set(6 / unit, 4 / unit, 6 / unit); left.userData.kind = 'sdf-cube';
  right.position.set(0, 3, 0); right.scale.set(.1, .1, .1);
  const kept = solidVolume([solid, left, right], scene, solid), half = 2 / 3 * Math.PI * 8;
  assert(Math.abs(kept - half) < half * .03, `the top half is kept (${kept} of ${half})`);
});

test('converted-mesh volumes are cut by assemblies too', () => {
  const identity = new THREE.Matrix4().toArray();
  const settings = { voxelSize: .05, bandVoxels: 4, previewVoxelSize: .1, exportVoxelSize: .075, memoryLimitMB: 128 };
  const assembly = { id: 'assembly', scope: null, operation: 'subtract', blend: 0 };
  const volume = { id: 'volume', kind: 'sdf-volume', matrix: identity, parameters: { blend: 0, operation: 'union' },
    volume: { settings, source: { key: 'assembly-volume-box', positions: boxTriangles(2, 2, 2) }, fields: [] } };
  // The assembly: two slabs that together cover the top of the box.
  const slab = (id, x) => ({ id, kind: 'sdf-cube', parameters: { blend: 0, operation: 'union' }, groups: ['assembly'], assemblies: [assembly],
    matrix: new THREE.Matrix4().makeScale(2, 1, 4).setPosition(x, .75, 0).toArray() });
  const run = objects => executeVolumeJob(rust, nano, { objects, quality: 'export', indexed: false, settings: { resolution: 1, decimation: 0 } });
  const buffers = run([volume, slab('left', -.9), slab('right', .9)]);
  for (const id of ['left', 'right']) assert.equal(buffers.find(buffer => buffer.id === id).vertices.length, 0, 'assembly shapes have no surface');
  const box = buffers.find(buffer => buffer.id === 'volume');
  let top = -Infinity; for (let i = 1; i < box.vertices.length; i += 6) top = Math.max(top, box.vertices[i]);
  assert(Math.abs(top - (.75 - 1 / Math.sqrt(3))) < .05, `the volume is cut (top ${top})`);
  // Without a volume the worker meshes primitives directly: the same cut.
  const sphere = { id: 'sphere', kind: 'sdf-sphere', matrix: identity, parameters: { blend: 0, operation: 'union' } };
  const ball = run([sphere, slab('left', -.9), slab('right', .9)]).find(buffer => buffer.id === 'sphere');
  let peak = -Infinity; for (let i = 1; i < ball.vertices.length; i += 6) peak = Math.max(peak, ball.vertices[i]);
  assert(Math.abs(peak - (.75 - 1 / Math.sqrt(3))) < .05, `the sphere is cut (top ${peak})`);
});

// A null set to Shell: the SDFs beneath it hollowed to its wall.
function shellNull(wall, parent = null) {
  const mesh = locator(parent); mesh.userData.sdf = { operation: 'shell', blend: 0, wall };
  return mesh;
}

test('shells encode as the rows Rust reads, outermost first; one without shapes here drops out', () => {
  const shell = { id: 's', wall: .2 }, inner = { id: 't', wall: .1 };
  assert.deepEqual(sdfScopeEncode([{ groups: ['s'], operator: false, shells: [shell] }]), { masks: [1], assemblies: [[1, 0, 4, .2]] });
  assert.deepEqual(sdfScopeEncode([{ groups: ['s', 't'], operator: false, shells: [shell, inner] }, { groups: ['s'], operator: true, shells: [shell] }]),
    { masks: [3, 1], assemblies: [[1, 0, 4, .2], [2, 0, 4, .1]] });
  // Only a cutter in it here: nothing to hollow, and the cutter cuts nothing.
  assert.deepEqual(sdfScopeEncode([{ operator: false }, { groups: ['s'], operator: true, shells: [shell] }]), { masks: [0, 1], assemblies: [] });
});

test('a null set to Shell hollows the SDFs beneath it to its wall, and a cutter inside opens it', () => {
  // A sphere of radius 2 in a shell with a 0.4 wall: a ball of radius 1.6 less.
  const shell = shellNull(.4), solid = sdf('sphere', { scale: [2, 2, 2], parent: shell });
  assert.deepEqual(sdfShells([solid], [shell, solid]).get(solid), [{ id: shell.uuid, wall: .4 }]);
  const whole = 4 / 3 * Math.PI * 8, hollow = whole - 4 / 3 * Math.PI * 1.6 ** 3;
  const output = meshSDF(wasm, [solid], { resolution: 2 }, undefined, 1, false, [shell, solid]);
  try {
    const volume = volumeOf(solid, output.get(solid));
    assert(Math.abs(volume - hollow) < hollow * .02, `the wall's volume (${volume} of ${hollow})`);
  } finally { output.forEach(geometry => geometry.dispose()); }
  // A smooth cutter in it removes a cap of the wall, rim rounded: less material, still closed.
  const cutter = sdf('sphere', { position: [0, 2, 0], scale: [.8, .8, .8], operation: 'subtract', parent: shell });
  cutter.userData.sdf.blend = .3;
  const opened = meshSDF(wasm, [solid, cutter], { resolution: 2 }, undefined, 1, false, [shell, solid, cutter]);
  try {
    const volume = volumeOf(solid, opened.get(solid));
    assert(volume < hollow - .05 && volume > hollow - 1, `opened (${volume} of ${hollow})`);
  } finally { opened.forEach(geometry => geometry.dispose()); }
  // Set back to an ordinary group, the sphere is solid again.
  shell.userData.sdf = { operation: 'union', blend: 0 };
  const solidAgain = meshSDF(wasm, [solid], { resolution: 2 }, undefined, 1, false, [shell, solid]);
  try { assert(Math.abs(volumeOf(solid, solidAgain.get(solid)) - whole) < whole * .02); }
  finally { solidAgain.forEach(geometry => geometry.dispose()); }
});

test('an additive SDF with a wall of its own is a shell of itself: hollow, opened by a cutter that reaches it, solid without it', () => {
  // A sphere of radius 2 with its own 0.4 wall: a ball of radius 1.6 less.
  const solid = sdf('sphere', { scale: [2, 2, 2] });
  solid.userData.sdf.wall = .4;
  assert.deepEqual(sdfShells([solid], [solid]).get(solid), [{ id: solid.uuid, wall: .4 }]);
  assert.deepEqual(sdfScopeGroups([solid], [solid]).get(solid), [solid.uuid]);
  const whole = 4 / 3 * Math.PI * 8, hollow = whole - 4 / 3 * Math.PI * 1.6 ** 3;
  const output = meshSDF(wasm, [solid], { resolution: 2 }, undefined, 1, false, [solid]);
  try {
    const volume = volumeOf(solid, output.get(solid));
    assert(Math.abs(volume - hollow) < hollow * .02, `the wall's volume (${volume} of ${hollow})`);
  } finally { output.forEach(geometry => geometry.dispose()); }
  // Inside a Shell group too, its own wall is the innermost.
  const shell = shellNull(.2), inside = sdf('sphere', { parent: shell });
  inside.userData.sdf.wall = .1;
  assert.deepEqual(sdfShells([inside], [shell, inside]).get(inside), [{ id: shell.uuid, wall: .2 }, { id: inside.uuid, wall: .1 }]);
  // A cutter at the root reaches it and opens the wall; so does one parented to it.
  for (const parent of [null, solid]) {
    const cutter = sdf('sphere', { position: [0, 2, 0], scale: [.8, .8, .8], operation: 'subtract', parent });
    cutter.userData.sdf.blend = .3;
    const opened = meshSDF(wasm, [solid, cutter], { resolution: 2 }, undefined, 1, false, [solid, cutter]);
    try {
      const volume = volumeOf(solid, opened.get(solid));
      assert(volume < hollow - .05 && volume > hollow - 1, `opened (${volume} of ${hollow})`);
    } finally { opened.forEach(geometry => geometry.dispose()); }
  }
  // A cutter keeps no wall: only additive SDFs are hollowed by themselves.
  const cutter = sdf('sphere', { operation: 'subtract' }); cutter.userData.sdf.wall = .4;
  assert.equal(sdfShells([cutter], [cutter]).size, 0);
  // Without the wall, solid again.
  delete solid.userData.sdf.wall;
  assert.equal(sdfShells([solid], [solid]).size, 0);
});

test('a converted mesh in a shell is hollowed deeper than its stored band, as an SDF cube is', () => {
  // A box of side 2 (its grid holds distances 0.2 from its surface) in a
  // shell with a 0.5 wall: a box of side 1 less, 7 of 8.
  const identity = new THREE.Matrix4().toArray();
  const settings = { voxelSize: .05, bandVoxels: 4, previewVoxelSize: .1, exportVoxelSize: .075, memoryLimitMB: 128 };
  const shell = { id: 'shell', wall: .5 };
  const volume = { id: 'volume', kind: 'sdf-volume', matrix: identity, parameters: { blend: 0, operation: 'union' }, groups: ['shell'], shells: [shell],
    volume: { settings, source: { key: 'shell-volume-box', positions: boxTriangles(2, 2, 2) }, fields: [] } };
  const run = objects => executeVolumeJob(rust, nano, { objects, quality: 'export', indexed: false, settings: { resolution: 1, decimation: 0 } });
  const material = buffer => {
    const positions = new Float32Array(buffer.vertices.length / 2);
    for (let i = 0, v = 0; i < buffer.vertices.length; i += 6, v += 3) positions.set(buffer.vertices.subarray(i, i + 3), v);
    return meshStatistics(positions).signedVolume;
  };
  const box = material(run([volume]).find(buffer => buffer.id === 'volume'));
  assert(Math.abs(box - 7) < .15, `the converted box's wall (${box} of 7)`);
  const unit = 2 / Math.sqrt(3);
  const cube = { id: 'cube', kind: 'sdf-cube', matrix: new THREE.Matrix4().makeScale(2 / unit, 2 / unit, 2 / unit).toArray(),
    parameters: { blend: 0, operation: 'union' }, groups: ['shell'], shells: [shell] };
  // Its mesh is in its own space: sqrt(3) times smaller across.
  const analytic = material(run([cube]).find(buffer => buffer.id === 'cube')) * Math.sqrt(3) ** 3;
  assert(Math.abs(analytic - 7) < .1, `the SDF cube's wall (${analytic} of 7)`);
});

test('a lone converted mesh reused as it moves is remeshed when a shell takes it in or lets it go', () => {
  // A lone volume moved rigidly keeps its mesh (volume.ts rigidVolume): that
  // cache must tell it shelled from solid, both ways.
  const settings = { voxelSize: .05, bandVoxels: 4, previewVoxelSize: .1, exportVoxelSize: .075, memoryLimitMB: 128 };
  const source = { key: 'rigid-shell-box', positions: boxTriangles(2, 2, 2) };
  const at = x => new THREE.Matrix4().makeTranslation(x, 0, 0).toArray();
  const solid = x => ({ id: 'volume', kind: 'sdf-volume', matrix: at(x), parameters: { blend: 0, operation: 'union' }, volume: { settings, source, fields: [] } });
  const shelled = x => ({ ...solid(x), groups: ['shell'], shells: [{ id: 'shell', wall: .5 }] });
  const run = object => executeVolumeJob(rust, nano, { objects: [object], quality: 'export', indexed: false, settings: { resolution: 1, decimation: 0 } })
    .find(buffer => buffer.id === 'volume');
  const material = buffer => {
    const positions = new Float32Array(buffer.vertices.length / 2);
    for (let i = 0, v = 0; i < buffer.vertices.length; i += 6, v += 3) positions.set(buffer.vertices.subarray(i, i + 3), v);
    return meshStatistics(positions).signedVolume;
  };
  assert(Math.abs(material(run(solid(0))) - 8) < .15, 'solid');
  assert(Math.abs(material(run(shelled(.3))) - 7) < .15, 'shelled once moved');
  assert(Math.abs(material(run(solid(.6))) - 8) < .15, 'solid again');
  assert(Math.abs(material(run(shelled(.9))) - 7) < .15, 'and shelled again');
});

// Where the ray from the origin along +x first meets the mesh, in the mesh's own space.// Where the ray from the origin along +x first meets the mesh, in the mesh's own space.
function axisCrossing(geometry) {
  const p = geometry.getAttribute('position'), index = geometry.index, at = i => index ? index.getX(i) : i;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), direction = new THREE.Vector3(1, 0, 0);
  let nearest = Infinity;
  for (let i = 0; i < (index?.count ?? p.count); i += 3) {
    a.fromBufferAttribute(p, at(i)); b.fromBufferAttribute(p, at(i + 1)); c.fromBufferAttribute(p, at(i + 2));
    const e1 = b.clone().sub(a), e2 = c.clone().sub(a), h = direction.clone().cross(e2), det = e1.dot(h);
    if (Math.abs(det) < 1e-12) continue;
    const s = a.clone().negate(), u = s.dot(h) / det;
    if (u < 0 || u > 1) continue;
    const q = s.clone().cross(e1), v = direction.dot(q) / det;
    if (v < 0 || u + v > 1) continue;
    const t = e2.dot(q) / det;
    if (t > 0) nearest = Math.min(nearest, t);
  }
  return nearest;
}
// At size U: an additive sphere of radius U/2 at the origin, and a null set to
// Subtract (or Intersect) holding a sphere that touches it at (U/2, 0, 0): of
// the same radius at (U, 0, 0), or of radius U at (-U/2, 0, 0) inside which
// it sits. Ordinary blends are 0, the group's `blend` (0.2U unless given).
function touchingCut(U, operation, { blend = .2 * U, hardCut = false } = {}) {
  const solid = sdf('sphere', { scale: [U / 2, U / 2, U / 2] }), group = cuttingNull(operation, null, blend);
  if (hardCut) group.userData.sdf.hardCut = true;
  const cutter = operation === 'subtract' ? sdf('sphere', { position: [U, 0, 0], scale: [U / 2, U / 2, U / 2], parent: group })
    : sdf('sphere', { position: [-U / 2, 0, 0], scale: [U, U, U], parent: group });
  return { solid, models: [solid, cutter], scene: [group, solid, cutter] };
}

test('a smooth cutting group blends by its width in scene units, at any size', () => {
  // On the axis both distances are x - U/2 near the contact; their smooth max
  // is k/4 more, so the surface is at x = U/2 - 0.2U/4 = 0.45U (0.9 in the
  // solid's own space, which is scaled by U/2). At (0.4U, 0, 0) the field is -0.05U.
  for (const operation of ['subtract', 'intersect']) {
    const volumes = [];
    for (const U of [.25, .5, 1, 2, 8]) {
      const { solid, models, scene } = touchingCut(U, operation);
      const output = meshSDF(wasm, models, { resolution: 2 }, undefined, 1, false, scene);
      try {
        const crossing = axisCrossing(output.get(solid));
        assert(Math.abs(crossing - .9) < .01, `${operation}, U = ${U}: the surface crosses the axis at ${crossing * U / 2}, not ${.45 * U}`);
        volumes.push(volumeOf(solid, output.get(solid)) / U ** 3);
      } finally { output.forEach(geometry => geometry.dispose()); }
    }
    // Scaled with everything else, the cut is the same shape.
    for (const volume of volumes) assert(Math.abs(volume / volumes[2] - 1) < 1e-3, `${operation}: ${volumes.join(', ')}`);
  }
});

test('a hard cut ignores its blend at any size', () => {
  for (const U of [.25, 4]) {
    const { solid, models, scene } = touchingCut(U, 'subtract', { hardCut: true });
    const output = meshSDF(wasm, models, { resolution: 2 }, undefined, 1, false, scene);
    try { assert(Math.abs(axisCrossing(output.get(solid)) - 1) < .01, `U = ${U}: the touching point stays`); }
    finally { output.forEach(geometry => geometry.dispose()); }
  }
});

test('nested smooth cutting groups keep their shape when everything is scaled', () => {
  // The nested scene above, at size U, with blends on both groups.
  const at = U => {
    const unit = 2 / Math.sqrt(3), group = locator(), solid = sdf('sphere', { scale: [2 * U, 2 * U, 2 * U], parent: group });
    const outer = cuttingNull('subtract', group, .3 * U), inner = cuttingNull('subtract', outer, .2 * U);
    const slab = sdf('cube', { position: [0, 1.5 * U, 0], scale: [6 * U / unit, 2 * U / unit, 6 * U / unit], parent: outer });
    const ball = sdf('sphere', { position: [0, 1.4 * U, 0], scale: [.5 * U, .5 * U, .5 * U], parent: inner });
    return solidVolume([solid, slab, ball], [group, outer, inner, solid, slab, ball], solid) / U ** 3;
  };
  const one = at(1);
  for (const U of [.3, 3]) assert(Math.abs(at(U) / one - 1) < 1e-3, `U = ${U}: ${at(U)} vs ${one}`);
});

test('a smooth cut wider than its group is no error: it takes all it reaches', () => {
  // A 5-unit blend is a valid setting; on shapes 0.004 across it is 1250
  // group units wide, and the cut's smooth max is positive throughout the sphere.
  const { solid, models, scene } = touchingCut(.004, 'subtract', { blend: 5 });
  const output = meshSDF(wasm, models, { resolution: 2 }, undefined, 1, false, scene);
  try { assert.equal(output.get(solid).getAttribute('position').count, 0); }
  finally { output.forEach(geometry => geometry.dispose()); }
});
