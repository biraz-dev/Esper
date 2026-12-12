import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { boxTriangles, meshStatistics, stlTriangles } from './volume-experiment-fixtures.mjs';

const { primitiveParameters, primitiveBounds, primitiveEvaluator, validateContour, DEFAULT_CONTOUR } = await load('sdf-primitives');
const { meshSDF, sdfSeed, normalizeSDF, sdfPreviewShapes, sdfFieldAt } = await load('sdf');
const { previewProgram, previewGroup, previewRefusal } = await load('sdf-raymarch');
const { exportSTL } = await load('stl');
const { executeVolumeJob } = await load('volume');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
// Like the other kernel tests, this also works before a production build on a
// fresh checkout. The build scripts leave matching generated files untouched.
const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-wasm.mjs'], { cwd: root, stdio: 'pipe' });
const wasm = (await WebAssembly.instantiate(readFileSync(new URL('../rust/target/wasm32-unknown-unknown/release/esper_geometry.wasm', import.meta.url)))).instance.exports;
function model(kind, parameters) {
  const object = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial());
  object.userData = { kind: `sdf-${kind}`, sdf: { blend: 0, operation: 'union', ...parameters } };
  return object;
}
function packedTriangles(buffer) {
  const count = buffer.index?.length ?? buffer.vertices.length / 6, positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) for (let k = 0; k < 3; k++) positions[i * 3 + k] = buffer.vertices[(buffer.index?.[i] ?? i) * 6 + k];
  return positions;
}

test('shape settings preserve legacy defaults and clamp meaningful dimensions', () => {
  assert.deepEqual(normalizeSDF({ blend: .3, operation: 'union' }), { blend: .3, operation: 'union' });
  assert.equal(primitiveParameters('sdf-cone').topRadius, 0);
  assert.equal(primitiveParameters('sdf-cylinder').topRadius, .75);
  assert.equal(primitiveParameters('sdf-torus', { majorRadius: .5, tubeRadius: 2 }).tubeRadius, .495);
  assert.equal(primitiveParameters('sdf-cylinder', { bevel: 100, height: 1 }).bevel, .3675);
  assert.equal(primitiveBounds('sdf-sphere', { radius: 2 }).max.x, 2);
  assert.deepEqual(primitiveBounds('sdf-cube', { width: 4, height: 2, depth: 3 }).getSize(new THREE.Vector3()).toArray(), [4, 2, 3]);
  const contour = structuredClone(DEFAULT_CONTOUR), normalized = normalizeSDF({ blend: 0, operation: 'subtract', height: 2, contour, hardCut: true });
  assert.equal(normalized.height, 2); assert.equal(normalized.hardCut, true); assert.deepEqual(normalized.contour, contour);
  normalized.contour[0].position[0] = 0; assert.equal(contour[0].position[0], -1, 'normalized editable contours own their arrays');
});

test('the untouched default sphere stays closed through the actual STL and NanoVDB round trip', async () => {
  const object = model('sphere', { blend: .25 }), before = structuredClone(object.userData);
  const surfaces = meshSDF(wasm, [object], { resolution: 1, decimation: 0 });
  object.geometry = surfaces.get(object);
  try {
    const output = exportSTL([object]), points = stlTriangles(new Uint8Array(output.buffer, output.byteOffset, output.byteLength));
    const stats = meshStatistics(points, 0);
    assert.equal(stats.nonManifoldEdges, 0); assert.equal(stats.degenerateTriangles, 0);
    assert(stats.signedVolume > 4.16 && stats.signedVolume < 4.2);
    const nano = createVolumeKernel(await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url))));
    assert(nano.convert(points, { voxelSize: .08, previewVoxelSize: .16, exportVoxelSize: .08, bandVoxels: 4, memoryLimitMB: 1024 }).length > 0);
    assert.deepEqual(object.userData, before);
  } finally { surfaces.forEach(geometry => geometry.dispose()); object.material.dispose(); }
});

test('contours reject ambiguous extrusions and retain linear or cubic handles', () => {
  const polygon = points => points.map(position => ({ position, in: [0, 0], out: [0, 0] }));
  assert.throws(() => validateContour(polygon([[0,0], [1,1], [0,1], [1,0]])), /cross/);
  assert.throws(() => validateContour(polygon([[0,0], [1,0], [1,0], [0,1]])), /close|touch/);
  assert.throws(() => validateContour(polygon([[0,0], [1,0], [2,0]])), /area/);
  const points = structuredClone(DEFAULT_CONTOUR); points[0].out = [.4, -.2];
  validateContour(points);
  const distance = primitiveEvaluator('sdf-polygon', { contour: points, height: 2 });
  assert(distance(0, 0, 0) < 0); assert(distance(0, 2, 0) > 0);
  assert.equal(distance(0, 1, 0), 0);
});

// The editor takes a polygon's points and handles within ±1000 local units
// (validateContour), and the curve between two of them reaches up to three
// quarters of a handle further out: here to 1575 along x. Rust refused such
// an outline, so the shape stopped updating (the mesher spoke of its limits,
// Stats of groups nesting too deep) while converted meshes took it. The
// mesher, the GPU display and the field at points (Panels) take it now.
test('a curved polygon whose outline reaches past ±1000 local units is meshed, drawn and evaluated', () => {
  const contour = [
    { position: [900, 0], in: [0, 0], out: [900, 0] },
    { position: [900, 100], in: [900, 0], out: [0, 0] },
    { position: [-900, 50], in: [0, 0], out: [0, 0] },
  ];
  validateContour(contour);
  const big = model('polygon', { contour, height: 100 });
  big.material = new THREE.MeshMatcapMaterial({ matcap: new THREE.Texture() });
  // A third of the size scaled three times across: the same record, in world units (absorbedPrimitive).
  const third = contour.map(point => ({ position: point.position.map(v => v / 3), in: point.in.map(v => v / 3), out: point.out.map(v => v / 3) }));
  const small = model('polygon', { contour: third, height: 100 });
  small.scale.set(3, 1, 3); small.updateMatrixWorld();
  const distance = primitiveEvaluator('sdf-polygon', { contour, height: 100 });
  for (const [object, across] of [[big, 1], [small, 3]]) {
    const surfaces = meshSDF(wasm, [object], { resolution: 1, decimation: 0 });
    try {
      const positions = surfaces.get(object).getAttribute('position');
      let reach = -Infinity, worst = 0;
      for (let i = 0; i < positions.count; i++) {
        const x = positions.getX(i) * across, y = positions.getY(i), z = positions.getZ(i) * across;
        reach = Math.max(reach, x); worst = Math.max(worst, Math.abs(distance(x, y, z)));
      }
      assert(Math.abs(reach - 1575) < 1, `the curve's far side is meshed (it reaches ${reach})`);
      assert(worst < 1, `the surface lies on the outline (${worst} off)`);
    } finally { surfaces.forEach(geometry => geometry.dispose()); }
  }
  const [source] = sdfPreviewShapes([big], new Set([big])), program = previewProgram(wasm, source);
  assert(program, 'the GPU display has its program');
  assert.equal(previewRefusal(source, program), null);
  assert(previewGroup(source, program), 'the GPU display draws it');
  const values = sdfFieldAt(wasm, [big], [big])(Float32Array.of(1400, 0, 50, 1700, 0, 50));
  assert(values[0] < 0 && values[1] > 0, `inside the curve and beyond it: ${values}`);
});

const shaped = [
  ['sphere', { radius: .8 }],
  ['cube', { width: 1.8, height: 1.2, depth: 1.4, bevel: .12 }],
  ['cone', { bottomRadius: .9, topRadius: .2, height: 1.6, bevel: .07, sweep: 240 }],
  ['cylinder', { bottomRadius: .85, topRadius: .65, height: 1.7, bevel: .08, sweep: 270 }],
  ['torus', { majorRadius: .85, tubeRadius: .23, sweep: 225 }],
  ['polygon', { height: .8, bevel: .05, contour: [[-1,-1], [1,-1], [1,0], [0,0], [0,1], [-1,1]].map(position => ({ position, in: [0,0], out: [0,0] })) }],
];
for (const [kind, parameters] of shaped) test(`actual versioned Rust ${kind} matches the volume CPU field and exports a closed surface`, () => {
  const object = model(kind, parameters), before = structuredClone(object.userData), surfaces = meshSDF(wasm, [object], { resolution: 2 });
  try {
    const geometry = surfaces.get(object), positions = geometry.getAttribute('position');
    assert(positions.count > 300); const distance = primitiveEvaluator(`sdf-${kind}`, parameters);
    let maximum = 0;
    const packed = new Float32Array(positions.count * 3);
    for (let i = 0; i < positions.count; i++) {
      const point = [positions.getX(i), positions.getY(i), positions.getZ(i)];
      maximum = Math.max(maximum, Math.abs(distance(...point))); packed.set(point, i * 3);
    }
    assert(maximum < .03, `Rust/CPU zero surfaces differ by ${maximum}`);
    object.geometry = geometry;
    const data = exportSTL([object], 2048);
    const stats = meshStatistics(stlTriangles(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)), 0);
    assert.equal(stats.nonManifoldEdges, 0); assert.equal(stats.degenerateTriangles, 0); assert(stats.signedVolume > 0);
    assert.deepEqual(object.userData, before);
  } finally { surfaces.forEach(geometry => geometry.dispose()); object.geometry.dispose(); object.material.dispose(); }
});

test('new cylinder and torus fields cut real NanoVDB sources and preserve closed output', async () => {
  const nano = createVolumeKernel(await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url))));
  const positions = boxTriangles(2, 2, 2), original = positions.slice(), matrix = new THREE.Matrix4().toArray();
  const volume = { id: 'volume', kind: 'sdf-volume', matrix, parameters: { blend: 0, operation: 'union' }, volume: {
    settings: { voxelSize: .1, previewVoxelSize: .1, exportVoxelSize: .1, bandVoxels: 4, memoryLimitMB: 2048 },
    source: { key: 'new-primitives-box', positions }, fields: [],
  } };
  for (const [kind, parameters] of [['cylinder', { bottomRadius: .3, topRadius: .3, height: 4 }], ['torus', { majorRadius: .7, tubeRadius: .25 }]]) {
    const cutter = { id: kind, kind: `sdf-${kind}`, matrix, parameters: { blend: 0, operation: 'subtract', ...parameters } };
    const output = executeVolumeJob(wasm, nano, { objects: [volume, cutter], quality: 'export', indexed: false, settings: { resolution: 2, decimation: 0 } });
    const stats = meshStatistics(packedTriangles(output.find(buffer => buffer.id === 'volume')), 0);
    assert.equal(stats.nonManifoldEdges, 0); assert.equal(stats.degenerateTriangles, 0);
    assert(stats.signedVolume < 7.9 && stats.signedVolume > 6.8, `${kind} removes material from the source box`);
    assert.equal(output.find(buffer => buffer.id === kind).vertices.length, 0);
    assert.deepEqual(positions, original);
  }
});

test('hard screen cuts stay planar after ordinary soft volume operators', async () => {
  const nano = createVolumeKernel(await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url))));
  const matrix = new THREE.Matrix4().toArray();
  const volume = { id: 'volume', kind: 'sdf-volume', matrix, parameters: { blend: .25, operation: 'union' }, volume: {
    settings: { voxelSize: .08, previewVoxelSize: .08, exportVoxelSize: .08, bandVoxels: 4, memoryLimitMB: 1024 },
    source: { key: 'hard-cut-box', positions: boxTriangles(2, 2, 2) }, fields: [],
  } };
  const cutter = { id: 'hard', kind: 'sdf-cube', matrix: new THREE.Matrix4().makeTranslation(2, 0, 0).toArray(), parameters: {
    operation: 'subtract', blend: 0, hardCut: true, width: 4, height: 4, depth: 4,
  } };
  const intersection = { id: 'soft', kind: 'sdf-sphere', matrix: new THREE.Matrix4().makeTranslation(-.5,0,0).toArray(), parameters: {
    operation: 'intersect', blend: .25, radius: 1,
  } };
  const output = executeVolumeJob(wasm, nano, { objects: [volume, cutter, intersection], indexed: false, quality: 'export', settings: { resolution: 2, decimation: 0 } });
  const packed = packedTriangles(output.find(buffer => buffer.id === 'volume')), stats = meshStatistics(packed, 0);
  assert.equal(stats.nonManifoldEdges, 0); assert.equal(stats.degenerateTriangles, 0); assert(Math.abs(stats.max[0]) < 1e-5);
  let boundary = 0;
  for (let i = 0; i < packed.length; i += 3) if (Math.abs(packed[i]) < 1e-5 && Math.hypot(packed[i+1], packed[i+2]) > .78) boundary++;
  assert(boundary > 15, 'the final cut remains planar near the soft intersection rim');
});
