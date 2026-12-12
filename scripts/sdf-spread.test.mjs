import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// A primitive group's cell layers built in parts, as helper workers build
// them, joined and finished (src/sdf-layers.ts, rust/src/sdf.rs): the same
// geometry, byte for byte, as building the group at once.
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync('cargo', ['build', '--manifest-path', 'rust/Cargo.toml', '--target', 'wasm32-unknown-unknown', '--release', '--locked'],
  { cwd: root, stdio: 'pipe' });
const module = new WebAssembly.Module(readFileSync(new URL('../rust/target/wasm32-unknown-unknown/release/esper_geometry.wasm', import.meta.url)));
const wasm = new WebAssembly.Instance(module).exports;
const { meshSDF, meshSDFSpread, sdfSeed } = await load('sdf');
const { buildLayers, finishLayers, latticeCells, layerWork, splitLayers, splitTriangles, LIMIT_MESSAGE } = await load('sdf-layers');
const { SDF_SHAPE_RECORD } = await load('sdf-primitives');
const { indexSDFGeometry, sdfBuffer } = await load('sdf-buffers');
const { setGeometryCore, finishTrianglesWith } = await load('geometry-core');
setGeometryCore(wasm);

function sdf(kind, { position = [0, 0, 0], scale = [1, 1, 1], rotation = [0, 0, 0], operation = 'union', blend = .25, parent = null, extra = {} } = {}) {
  const mesh = new THREE.Mesh(sdfSeed(), new THREE.MeshBasicMaterial());
  mesh.userData = { kind: `sdf-${kind}`, sdf: { operation, blend, ...extra }, parentId: parent?.uuid ?? null };
  mesh.position.fromArray(position); mesh.scale.fromArray(scale); mesh.rotation.set(...rotation);
  return mesh;
}
function locator(extra = {}) {
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  mesh.userData = { kind: 'null', parentId: null, ...extra };
  return mesh;
}
const bytes = geometry => {
  const position = geometry.getAttribute('position');
  if (!position) return '';
  const array = position.data?.array ?? position.array;
  return Buffer.from(array.buffer, array.byteOffset, array.byteLength).toString('base64');
};
// With its index, when welded: type and bytes.
const welded = geometry => {
  const index = geometry.index?.array;
  return bytes(geometry) + (index ? `|${index.constructor.name}:${Buffer.from(index.buffer, index.byteOffset, index.byteLength).toString('base64')}` : '');
};

// Helpers that build every part here, each part in its own instance of the
// module (as helper workers do), or the group at once (as when that has been
// faster lately).
const local = { count: 3, build: async (request, parts, cells, { part, join }) => join(parts().map(part)) };
const instances = { count: 4, build: async (request, parts, cells, { join }) =>
  join(parts().map(part => buildLayers(new WebAssembly.Instance(module).exports, request, part))) };
const atOnce = { count: 2, build: async (request, parts, cells, { whole }) => whole() };
// Parts whose tables for sharpening (sdf-layers.ts BuiltLayers.known) were
// lost, all or every other one (as when a helper fails and its part is
// built again here without them): the same bytes, only slower.
const forgetful = { count: 4, build: async (request, parts, cells, { part, join }) => join(parts().map(part).map(({ triangles }) => ({ triangles }))) };
const halfForgetful = { count: 4, build: async (request, parts, cells, { join }) =>
  join(parts().map((part, i) => buildLayers(new WebAssembly.Instance(module).exports, i % 2 ? request : { ...request, ahead: false }, part))) };
// Helpers that also weld in slices (sdf.ts, the spread finish): each slice
// finished here, or in its own instance of the module, then joined; or all
// at once (as when that has been faster lately).
const slicing = { count: 4, build: instances.build, finish: async (triangles, owners, { slice, join }) => join(splitTriangles(triangles, 4).map(slice)) };
const slicingInstances = { count: 3, build: local.build, finish: async (triangles, owners, { join }) =>
  join(splitTriangles(triangles, 3).map(part => finishTrianglesWith(new WebAssembly.Instance(module).exports, part, 0, true, owners))) };
const finishingAtOnce = { count: 2, build: instances.build, finish: async (triangles, owners, { whole }) => whole() };

const scenes = {
  'a cube and a sphere (the older records when built at once)': () => [sdf('cube'), sdf('sphere', { position: [.6, .3, 0], scale: [.7, .7, .7] })],
  'shaped primitives': () => [sdf('cylinder', { extra: { bevel: .05, sweep: 270 } }), sdf('torus', { position: [.8, 0, 0], rotation: [.4, .2, 0] }),
    sdf('cone', { position: [-.6, .4, 0], scale: [.8, 1.2, .8] })],
  'a polygon with a hole cutter': () => [sdf('polygon', { blend: 0, extra: { height: .6, contour: [
    { position: [-1, -1], in: [0, 0], out: [0, 0] }, { position: [1, -1], in: [0, 0], out: [0, 0] },
    { position: [1.2, .8], in: [0, 0], out: [0, 0] }, { position: [-.8, 1], in: [0, 0], out: [0, 0] }] } }),
    sdf('cylinder', { operation: 'subtract', blend: 0, scale: [.3, 2, .3] })],
  'a slab with many holes': () => [sdf('cube', { scale: [3, .6, 3], blend: 0 }),
    ...Array.from({ length: 12 }, (_, i) => sdf('cylinder', { operation: 'subtract', blend: 0,
      position: [((i % 4) - 1.5) * .7, 0, (Math.floor(i / 4) - 1) * .7], scale: [.15, 1, .15] }))],
};
function grouped() {
  const group = locator(), assembly = locator({ sdf: { operation: 'subtract', blend: .05 } });
  assembly.userData.parentId = group.uuid;
  const solid = sdf('sphere', { scale: [2, 2, 2], parent: group });
  const members = [[-1.1, 1.55], [0, 1.85], [1.1, 1.55]].map(([x, y]) => sdf('sphere', { position: [x, y, 0], scale: [.62, .62, .62], blend: .45, parent: assembly }));
  const flatten = sdf('cube', { position: [0, -1.8, 0], scale: [5, 1, 5], operation: 'subtract', blend: 0, parent: group });
  const loose = sdf('sphere', { position: [2.3, 0, 0], scale: [.6, .6, .6] });
  return { objects: [solid, ...members, flatten, loose], hierarchy: [group, assembly, solid, ...members, flatten, loose] };
}

async function same(name, objects, hierarchy, settings, coarsening, interactive, cut) {
  const whole = meshSDF(wasm, objects, settings, cut, coarsening, interactive, hierarchy);
  for (const helpers of [local, instances, atOnce, forgetful, halfForgetful]) {
    const spread = await meshSDFSpread(wasm, objects, settings, cut, coarsening, interactive, helpers, hierarchy);
    let surfaces = 0;
    for (const mesh of objects) {
      assert.equal(bytes(spread.get(mesh)), bytes(whole.get(mesh)), `${name}: ${mesh.userData.kind}, ${helpers.count} workers`);
      if (bytes(whole.get(mesh))) surfaces++;
    }
    assert(surfaces > 0, `${name} has surfaces`);
    spread.forEach(geometry => geometry.dispose());
  }
  whole.forEach(geometry => geometry.dispose());
  // Welded, the finish in slices too.
  const atOnceWelded = meshSDF(wasm, objects, settings, cut, coarsening, interactive, hierarchy, true);
  for (const helpers of [slicing, slicingInstances, finishingAtOnce]) {
    const spread = await meshSDFSpread(wasm, objects, settings, cut, coarsening, interactive, helpers, hierarchy, true);
    for (const mesh of objects) {
      assert.equal(welded(spread.get(mesh)), welded(atOnceWelded.get(mesh)), `${name}, welded: ${mesh.userData.kind}, ${helpers.count} workers`);
    }
    spread.forEach(geometry => geometry.dispose());
  }
  atOnceWelded.forEach(geometry => geometry.dispose());
}

test('layers split into whole blocks, about evenly, and only when worth it', () => {
  assert.deepEqual(splitLayers(100, 4), [[0, 24], [24, 52], [52, 76], [76, 100]]);
  assert.deepEqual(splitLayers(100, 4, new Float32Array(26)), [[0, 24], [24, 52], [52, 76], [76, 100]], 'equal work, equal layers');
  assert.deepEqual(splitLayers(10, 4), [[0, 10]], 'too few layers to share');
  assert.deepEqual(splitLayers(17, 4), [[0, 12], [12, 17]], 'two parts of at least two blocks');
  const valid = (parts, layers) => {
    assert.equal(parts[0][0], 0); assert.equal(parts.at(-1)[1], layers);
    parts.forEach(([from, to], i) => { assert(to - from >= Math.min(8, layers)); if (i) assert.equal(from, parts[i - 1][1]); if (i < parts.length - 1) assert.equal(to % 4, 0); });
  };
  for (const [layers, workers] of [[37, 3], [400, 7], [9, 2], [16, 4]]) valid(splitLayers(layers, workers), layers);
  // Detail in the middle (a row of holes): the middle parts narrow, and the
  // most any part holds comes down, whatever the work looks like.
  const middle = Float32Array.from({ length: 35 }, (_, b) => b >= 13 && b < 21 ? 400 : 20);
  const weighed = splitLayers(135, 3, middle), even = splitLayers(135, 3);
  valid(weighed, 135);
  const most = parts => Math.max(...parts.map(([from, to]) => { let sum = 0; for (let b = from / 4; b < Math.ceil(to / 4); b++) sum += 1 + middle[b]; return sum; }));
  assert(most(weighed) < .7 * most(even), `${JSON.stringify(weighed)} against ${JSON.stringify(even)}`);
  for (const work of [Float32Array.from({ length: 101 }, (_, b) => b === 0 ? 1e6 : 0), Float32Array.from({ length: 101 }, (_, b) => b > 95 ? 1e6 : 0),
    Float32Array.from({ length: 101 }, (_, b) => (b * 7919) % 13)]) valid(splitLayers(400, 7, work), 400);
});

test('triangles split into whole triangles in order, each a copy unless the first is read in place', () => {
  const triangles = Float32Array.from({ length: 21 * 10 }, (_, i) => i);
  for (const firstInPlace of [false, true]) {
    const runs = splitTriangles(triangles, 3, firstInPlace);
    assert.deepEqual(runs.map(run => run.length / 21), [3, 3, 4]);
    assert.deepEqual(Array.from(runs.flatMap(run => Array.from(run))), Array.from(triangles));
    runs.forEach((run, k) => assert.equal(run.buffer === triangles.buffer, firstInPlace && k === 0));
  }
  assert.deepEqual(splitTriangles(new Float32Array(), 2, true).map(run => run.length), [0, 0]);
});

// The request a spread build sends for a scene (one part built at once).
async function requestOf(objects) {
  let captured;
  const capture = { count: 4, build: async (request, parts, cells, { whole }) => { captured = request; return whole(); } };
  (await meshSDFSpread(wasm, objects, { resolution: 2, decimation: 0 }, undefined, 1, false, capture)).forEach(geometry => geometry.dispose());
  return captured;
}

test('a group\'s work by layers is what the lattice holds: more by its holes', async () => {
  const request = await requestOf(scenes['a slab with many holes']());
  const [, , z] = latticeCells(wasm, request), work = layerWork(wasm, request, z);
  assert.equal(work.length, Math.ceil((z + 1) / 4));
  const middle = work[Math.floor(work.length / 2)], end = Math.max(work[1], work.at(-2));
  assert(middle > 1.5 * end, `holes in the middle weigh more (${middle} against ${end})`);
});

test('parts too large to join are refused with the output-limit message one build gives', () => {
  const request = { data: new Float32Array(SDF_SHAPE_RECORD + 6), count: 1, contourCount: 0, boundsOffset: SDF_SHAPE_RECORD, step: .1, assemblies: [] };
  assert.throws(() => finishLayers({ ...wasm, sdf_alloc: () => 0 }, request, [{ triangles: new Float32Array(21) }], true), { message: LIMIT_MESSAGE });
});

test('each part works out ahead what sharpening its layers will read, only when the joined parts are sharpened', async () => {
  const objects = scenes['a slab with many holes']();
  const parts = async (settings, interactive) => {
    let seen;
    const capture = { count: 4, build: async (request, split, cells, { part, join }) => { seen = { request, built: split().map(part) }; return join(seen.built); } };
    (await meshSDFSpread(wasm, objects, settings, undefined, 1, interactive, capture)).forEach(geometry => geometry.dispose());
    return seen;
  };
  const settled = await parts({ resolution: 2, decimation: 0 }, false);
  assert.equal(settled.request.ahead, true);
  assert(settled.built.length >= 3, 'spread over several parts');
  // Every part holds rims of holes: Hermite data for some vertices, and
  // which cells beside them stray, in words for sdf_finish_shapes.
  for (const { triangles, known } of settled.built) {
    assert(triangles.length > 0 && known instanceof Uint32Array, 'a table with each part');
    const [vertices, cells] = known;
    assert(vertices > 0, 'Hermite data for its creases');
    assert.equal(known.length, 2 + vertices * 16 + cells * 4, 'the words of one table');
  }
  // A fast-drag preview is not sharpened: nothing to work out ahead.
  const preview = await parts({ resolution: 1, decimation: 0, fastDrag: true }, true);
  assert.equal(preview.request.ahead, false);
  assert(preview.built.every(part => part.known === undefined));
});

test('a group built in parts is the same geometry as built at once', async () => {
  for (const [name, make] of Object.entries(scenes)) {
    const objects = make();
    await same(`${name}, finished`, objects, objects, { resolution: 2, decimation: 0 }, 1, false);
  }
  const { objects, hierarchy } = grouped();
  await same('grouped cutters and a subtracting group, finished', objects, hierarchy, { resolution: 2, decimation: 0 }, 1, false);
  // Smooth cutting groups at a size other than 1 (their blends in the
  // group's units for every worker; sdf-scope.test.mjs checks the shape).
  for (const operation of ['subtract', 'intersect']) {
    const U = 4, group = locator({ sdf: { operation, blend: .2 * U } }), solid = sdf('sphere', { scale: [U / 2, U / 2, U / 2], blend: 0 });
    const cutter = operation === 'subtract' ? sdf('sphere', { position: [U, 0, 0], scale: [U / 2, U / 2, U / 2], blend: 0, parent: group })
      : sdf('sphere', { position: [-U / 2, 0, 0], scale: [U, U, U], blend: 0, parent: group });
    await same(`a smooth cutting group (${operation}) at size ${U}`, [solid, cutter], [group, solid, cutter], { resolution: 2, decimation: 0 }, 1, false);
  }
});

test('drag previews, fast drag, simplification and the slice cutter are the same in parts', async () => {
  const pair = scenes['a cube and a sphere (the older records when built at once)']();
  await same('drag preview', pair, pair, { resolution: 3, decimation: 0 }, 2, true);
  await same('fast drag (no sharpening)', pair, pair, { resolution: 1, decimation: 0, fastDrag: true }, 1, true);
  const shaped = scenes['shaped primitives']();
  await same('simplified', shaped, shaped, { resolution: 2, decimation: .5 }, 1, false);
  const target = sdf('sphere', { scale: [1.5, 1.5, 1.5] }), cutter = sdf('cube', { position: [.4, 0, 0], scale: [2, 4, 4] });
  for (const inside of [false, true]) await same(`slice, ${inside ? 'inside' : 'outside'}`, [target], [target], { resolution: 2, decimation: 0 }, 1, false, { cutter, inside });
});

test('welding in Rust\'s finish gives the buffers indexing afterwards gave', async () => {
  const digest = buffer => [buffer.id, Buffer.from(buffer.vertices.buffer, buffer.vertices.byteOffset, buffer.vertices.byteLength).toString('base64'),
    buffer.index ? `${buffer.index.constructor.name}:${Buffer.from(buffer.index.buffer, buffer.index.byteOffset, buffer.index.byteLength).toString('base64')}` : null,
    buffer.limited, buffer.limitReason ?? null];
  const before = output => [...output].map(([mesh, raw]) => { const geometry = indexSDFGeometry(raw); return digest(sdfBuffer(mesh.uuid, geometry)); });
  const after = output => [...output].map(([mesh, geometry]) => digest(sdfBuffer(mesh.uuid, geometry)));
  const { objects, hierarchy } = grouped();
  for (const [name, scene, tree, settings, coarsening, interactive] of [
    ['shaped primitives', scenes['shaped primitives'](), null, { resolution: 2, decimation: 0 }, 1, false],
    ['a slab with many holes, simplified', scenes['a slab with many holes'](), null, { resolution: 1, decimation: .5 }, 1, false],
    ['grouped cutters, drag preview', objects, hierarchy, { resolution: 2, decimation: 0 }, 2, true]]) {
    const expected = before(meshSDF(wasm, scene, settings, undefined, coarsening, interactive, tree ?? scene));
    assert.deepEqual(after(meshSDF(wasm, scene, settings, undefined, coarsening, interactive, tree ?? scene, true)), expected, name);
    assert.deepEqual(after(await meshSDFSpread(wasm, scene, settings, undefined, coarsening, interactive, instances, tree ?? scene, true)), expected, `${name}, spread`);
    assert(expected.some(entry => entry[2]?.startsWith('Uint16Array')) || expected.some(entry => entry[2]?.startsWith('Uint32Array')), `${name} is indexed`);
  }
});
