import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { load } from './load-typescript.mjs';
import { boxTriangles, meshStatistics } from './volume-experiment-fixtures.mjs';

const { repairMesh } = await load('mesh-repair');
const join = (...arrays) => {
  const result = new Float32Array(arrays.reduce((sum, array) => sum + array.length, 0));
  let offset = 0;
  for (const array of arrays) { result.set(array, offset); offset += array.length; }
  return result;
};
function reversed(positions) {
  const copy = positions.slice();
  for (let i = 0; i < copy.length; i += 9) for (let axis = 0; axis < 3; axis++) {
    [copy[i + 3 + axis], copy[i + 6 + axis]] = [copy[i + 6 + axis], copy[i + 3 + axis]];
  }
  return copy;
}
function shifted(positions, x, y = 0, z = 0) {
  return Float32Array.from(positions, (value, i) => value + [x, y, z][i % 3]);
}
function closed(output, expectedVolume) {
  const stats = meshStatistics(output.positions, 0);
  assert.equal(stats.nonManifoldEdges, 0, 'Repaired Float32 coordinates themselves must close exactly.');
  assert.equal(stats.degenerateTriangles, 0);
  assert.equal(output.report.boundaryEdges, 0);
  assert.equal(output.report.nonManifoldEdges, 0);
  assert.equal(output.report.inconsistentEdges, 0);
  assert.equal(output.report.closed, true);
  if (expectedVolume !== undefined) assert(Math.abs(stats.signedVolume - expectedVolume) < Math.max(Math.abs(expectedVolume) * 1e-5, 1e-12));
  return stats;
}

test('repair leaves a closed mesh unchanged and reports a fresh independent result', () => {
  const positions = boxTriangles(2, 2, 2), before = positions.slice();
  const output = repairMesh({ positions });
  closed(output, 8);
  assert.deepEqual(positions, before);
  assert.equal(output.report.inputTriangles, 12); assert.equal(output.report.outputTriangles, 12);
  assert.equal(output.report.removedInvalid, 0); assert.equal(output.report.removedDegenerate, 0);
  assert.equal(output.report.removedDuplicates, 0); assert.equal(output.report.filledHoles, 0);
  assert.equal(output.report.flippedFaces, 0); assert.equal(output.report.changed, false);
  assert.notEqual(output.positions.buffer, positions.buffer, 'Worker output must not detach or overwrite the source.');
});

test('repair fills a simple missing cap with outward triangles and preserves the source', () => {
  const positions = boxTriangles(2, 2, 2).slice(18), before = positions.slice();
  const output = repairMesh({ positions });
  closed(output, 8);
  assert.equal(output.report.inputTriangles, 10); assert.equal(output.report.outputTriangles, 12);
  assert.equal(output.report.filledHoles, 1); assert.equal(output.report.addedTriangles, 2);
  assert.equal(output.report.unresolvedHoles, 0); assert.equal(output.report.changed, true);
  assert.deepEqual(positions, before);
});



test('repair caps a mildly warped opening with an explicit approximation warning', () => {
  const positions = boxTriangles(2, 2, 2).slice(18);
  // Move every occurrence of one boundary corner, leaving a simple loop whose
  // deviation exceeds strict planarity but remains a small part of its span.
  for (let i = 0; i < positions.length; i += 3)
    if (positions[i] === -1 && positions[i + 1] === -1 && positions[i + 2] === -1) positions[i + 2] = -.94;
  const before = positions.slice(), output = repairMesh({ positions });
  const stats = closed(output);
  assert.equal(output.report.filledHoles, 1); assert.equal(output.report.addedTriangles, 2);
  assert.equal(output.report.outputTriangles, 12);
  assert(stats.signedVolume > 7.8 && stats.signedVolume < 8.1);
  assert(output.report.warnings.some(warning => /Near-planar openings capped/i.test(warning)));
  assert.deepEqual(positions, before);
});

test('repair does not turn a lone sheet into coincident opposite faces', () => {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), before = positions.slice();
  const output = repairMesh({ positions });
  assert.equal(output.report.closed, false);
  assert.equal(output.report.filledHoles, 0);
  assert.equal(output.report.outputTriangles, 1);
  assert(output.report.boundaryEdges > 0);
  assert(output.report.warnings.some(warning => /volume|sheet|boundar|opening/i.test(warning)));
  assert.deepEqual(positions, before);
});

test('repair triangulates a simple concave planar opening without bridging its notch', () => {
  const outline = [[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]], values = [];
  const point = (index, z) => [...outline[index], z];
  for (let i = 0; i < outline.length; i++) {
    const next = (i + 1) % outline.length;
    values.push(...point(i, -.5), ...point(next, -.5), ...point(next, .5),
      ...point(i, -.5), ...point(next, .5), ...point(i, .5));
  }
  for (const [a, b, c] of [[0, 1, 3], [1, 2, 3], [0, 3, 5], [3, 4, 5]])
    values.push(...point(a, -.5), ...point(c, -.5), ...point(b, -.5));
  const positions = new Float32Array(values), output = repairMesh({ positions });
  closed(output, 3);
  assert.equal(output.report.filledHoles, 1); assert.equal(output.report.addedTriangles, 4);
  assert.equal(output.report.outputTriangles, 20);
});

test('repair consistently orients a reversed face and an entirely inverted closed component', () => {
  const original = boxTriangles(2, 2, 2), singleFace = original.slice();
  singleFace.set(reversed(singleFace.subarray(0, 9)), 0);
  for (const positions of [singleFace, reversed(original)]) {
    const before = positions.slice(), output = repairMesh({ positions });
    closed(output, 8); assert(output.report.flippedFaces > 0); assert.equal(output.report.changed, true);
    assert.deepEqual(positions, before);
  }
});

test('repair removes duplicate/opposite faces, nonfinite faces, and zero-area triangles', () => {
  const cube = boxTriangles(2, 2, 2), triangle = cube.subarray(0, 9);
  const positions = join(cube, triangle, reversed(triangle),
    new Float32Array([0, 0, 0, 1, 0, 0, 2, 0, 0]),
    new Float32Array([NaN, 0, 0, 1, 0, 0, 0, 1, 0]));
  const before = positions.slice(), output = repairMesh({ positions });
  closed(output, 8);
  assert.equal(output.report.removedDuplicates, 2);
  assert.equal(output.report.removedDegenerate, 1); assert.equal(output.report.removedInvalid, 1);
  assert.equal(output.report.outputTriangles, 12); assert.equal(output.report.changed, true);
  assert.deepEqual(positions, before);
});

test('repair welds a one-ULP seam without erasing a nearby distinct solid', () => {
  const cube = boxTriangles(2, 2, 2);
  for (let i = 0; i < 18; i += 3) if (cube[i] === 1) cube[i] = 1 + 2 ** -23;
  const second = shifted(boxTriangles(2, 2, 2), 2.001);
  const positions = join(cube, second), before = positions.slice();
  const output = repairMesh({ positions });
  closed(output, 16);
  assert(output.report.weldedVertices > 0); assert(output.report.tolerance > 0);
  assert.equal(output.report.outputTriangles, 24);
  const unique = new Set();
  for (let i = 0; i < output.positions.length; i += 3) unique.add(output.positions.subarray(i, i + 3).join(','));
  assert.equal(unique.size, 16);
  assert.deepEqual(positions, before);
});

function tinyTetrahedron() {
  const vertices = [[3, 0, 0], [3.00001, 0, 0], [3, .00001, 0], [3, 0, .00001]];
  return new Float32Array([[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]].flatMap(face => face.flatMap(v => vertices[v])));
}

// Simulate separately owned mesh pieces exported through Float32 local frames.
// The intended shared curved boundary develops one-ULP cracks in several axes.
function splitFrameOctahedron() {
  const values = [], frames = [[.47, -.63, .29], [-.31, .74, -.58], [0, 0, 0]];
  const middle = (a, b) => {
    const p = a.map((value, axis) => (value + b[axis]) / 2), length = Math.hypot(...p);
    return p.map(value => value / length);
  };
  let owner = 0;
  for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) {
    // Choose a consistent outward orientation before subdivision.
    const first = [[x, 0, 0], [0, y, 0], [0, 0, z]];
    if (x * y * z < 0) [first[1], first[2]] = [first[2], first[1]];
    const [p, q, r] = first, pq = middle(p, q), qr = middle(q, r), rp = middle(r, p);
    for (const face of [[p, pq, rp], [pq, q, qr], [rp, qr, r], [pq, qr, rp]]) {
      const frame = frames[owner++ % frames.length];
      for (const point of face) for (let axis = 0; axis < 3; axis++)
        values.push(Math.fround(Math.fround(Math.fround(point[axis]) - frame[axis]) + frame[axis]));
    }
  }
  return new Float32Array(values);
}

test('boundary seam stitching closes Float32 frame cracks while retaining legitimate microscopic geometry', () => {
  const curved = splitFrameOctahedron(), tiny = tinyTetrahedron(), positions = join(curved, tiny), before = positions.slice();
  assert(meshStatistics(curved, 0).nonManifoldEdges > 0, 'The fixture must contain real coordinate cracks.');
  const output = repairMesh({ positions });
  closed(output);
  assert(output.report.tolerance > 1e-7, 'Report the accepted boundary precision rather than understating seam motion.');
  assert(output.report.weldedVertices > 0);
  assert.equal(output.report.outputTriangles, positions.length / 9);
  assert.equal(output.report.filledHoles, 0); assert.equal(output.report.addedTriangles, 0);
  assert.equal(output.report.removedDegenerate, 0); assert.equal(output.report.removedDuplicates, 0);
  assert.equal(output.report.flippedFaces, 0);
  assert.deepEqual(output.positions.slice(curved.length), tiny);
  assert.deepEqual(positions, before);
});

test('broader boundary precision never joins already closed nearby solids', () => {
  const positions = join(boxTriangles(2, 2, 2), shifted(boxTriangles(2, 2, 2), 2 + 2 ** -22), tinyTetrahedron());
  const before = positions.slice(), output = repairMesh({ positions });
  closed(output, 16);
  assert.equal(output.report.weldedVertices, 0); assert.equal(output.report.changed, false);
  assert.equal(output.report.outputTriangles, 28);
  assert.deepEqual(output.positions, before); assert.deepEqual(positions, before);
});

test('repair keeps disconnected solids outward and preserves an enclosed cavity', () => {
  const separate = join(boxTriangles(2, 2, 2), shifted(reversed(boxTriangles(2, 2, 2)), 5));
  closed(repairMesh({ positions: separate }), 16);
  const hollow = join(boxTriangles(4, 4, 4), reversed(boxTriangles(2, 2, 2)));
  for (const positions of [hollow, reversed(hollow)]) {
    const output = repairMesh({ positions });
    closed(output, 56);
    assert.equal(output.report.filledHoles, 0, 'A cavity is a closed inner shell, not a hole to fill.');
  }
});

test('repair reports unresolved nonmanifold junctions and ambiguous nonplanar holes', () => {
  const cube = boxTriangles(2, 2, 2);
  const nonmanifold = join(cube, new Float32Array([-1, -1, -1, 1, -1, -1, 0, -2, -1]));
  const before = nonmanifold.slice(), output = repairMesh({ positions: nonmanifold });
  assert.equal(output.report.closed, false); assert(output.report.nonManifoldEdges > 0);
  assert.deepEqual(nonmanifold, before);
  const missingTwoAdjacentFaces = join(cube.subarray(18, 36), cube.subarray(54));
  const ambiguous = repairMesh({ positions: missingTwoAdjacentFaces });
  assert.equal(ambiguous.report.closed, false); assert(ambiguous.report.boundaryEdges > 0);
  assert(ambiguous.report.unresolvedHoles > 0);
  assert(ambiguous.report.warnings.length > 0);
});


test('repair preserves tiny disconnected geometry when another component is far from the origin', () => {
  const tiny = boxTriangles(.001, .001, .001), distant = shifted(boxTriangles(2, 2, 2), 1_000_000);
  const output = repairMesh({ positions: join(tiny, distant) });
  closed(output);
  assert.equal(output.report.outputTriangles, 24);
  const nearOrigin = output.positions.filter((_, i) => Math.abs(output.positions[i - i % 3]) < .01);
  assert.equal(nearOrigin.length, tiny.length, 'The complete microscopic component must survive.');
  assert.equal(output.report.removedDegenerate, 0);
});

test('repair accepts indexed source buffers without mutating their vertices or indices', () => {
  const soup = boxTriangles(2, 2, 2), vertices = [], indices = [], ids = new Map();
  for (let i = 0; i < soup.length; i += 3) {
    const point = Array.from(soup.subarray(i, i + 3)), key = point.join(',');
    if (!ids.has(key)) { ids.set(key, vertices.length / 3); vertices.push(...point); }
    indices.push(ids.get(key));
  }
  const positions = new Float32Array(vertices), index = new Uint16Array(indices);
  const originalPositions = positions.slice(), originalIndex = index.slice();
  closed(repairMesh({ positions, index }), 8);
  assert.deepEqual(positions, originalPositions); assert.deepEqual(index, originalIndex);
});

test('repair retains the exact closed Rust sphere without reorienting or patching it', async () => {
  const bytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
  const wasm = (await WebAssembly.instantiate(bytes)).instance.exports;
  const count = wasm.sphere_vertex_count(), pointer = wasm.sphere_create(1);
  let positions;
  try {
    const packed = new Float32Array(wasm.memory.buffer, pointer, count * 6);
    positions = Float32Array.from({ length: count * 3 }, (_, i) => packed[Math.floor(i / 3) * 6 + i % 3]);
  } finally { wasm.sphere_free(pointer); }
  const before = positions.slice(), output = repairMesh({ positions });
  const stats = closed(output);
  assert(stats.signedVolume > 4.1 && stats.signedVolume < 4.2);
  assert.equal(output.report.outputTriangles, positions.length / 9);
  assert.equal(output.report.filledHoles, 0); assert.equal(output.report.flippedFaces, 0);
  assert.deepEqual(positions, before);
});


test('repair closes the actual Suzanne source and the result converts to genuine NanoVDB', async () => {
  const bytes = readFileSync(new URL('../src/assets/suzanne.bin', import.meta.url));
  const packed = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const positions = Float32Array.from({ length: packed.length / 2 }, (_, i) => packed[Math.floor(i / 3) * 6 + i % 3]);
  const before = positions.slice(), output = repairMesh({ positions });
  closed(output);
  assert.equal(output.report.inputTriangles, 3936);
  assert.equal(output.report.outputTriangles, 4012);
  assert.equal(output.report.filledHoles, 4); assert.equal(output.report.addedTriangles, 76);
  assert.deepEqual(positions, before);
  const { instantiateVolumeKernel } = await load('volume-wasi');
  const { createVolumeKernel } = await load('volume-kernel');
  const kernel = createVolumeKernel(await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url))));
  const grid = kernel.convert(output.positions, {
    voxelSize: .05, bandVoxels: 4, previewVoxelSize: .1, exportVoxelSize: .075, memoryLimitMB: 128,
  });
  assert(grid.byteLength > 0);
  assert.equal(new DataView(grid.buffer, grid.byteOffset, grid.byteLength).getBigUint64(0, true), 0x0000000131474a53n);
});

test('repair rejects impossible input sizes and budgets before allocating topology work', () => {
  const positions = boxTriangles(2, 2, 2);
  assert.throws(() => repairMesh({ positions }, { maxTriangles: 2 }), /limit|budget|triangles/i);
  assert.throws(() => repairMesh({ positions: new Float32Array(200_000 * 9) }, { memoryLimitMB: 1 }), /limit|budget|memory/i);
  assert.throws(() => repairMesh({ positions: new Float32Array(8) }), /triangles|complete|XYZ/i);
  assert.throws(() => repairMesh({ positions: new Float32Array(2_000_001 * 9) }, { maxTriangles: NaN, memoryLimitMB: NaN }), /takes up to 2,000,000 triangles/);
  // Exactly two million, as a plain STL holds them, is within the budget (all degenerate here: quick).
  assert.doesNotThrow(() => repairMesh({ positions: new Float32Array(2_000_000 * 9) }));
});

test('capping an opening is held to the same budget as the whole repair', async () => {
  // A torn ball of 8,192 triangles: 4.5 MB is room for 512 bytes a triangle
  // with its positions, but not for the 768 the caps once assumed.
  const { sphereForm } = await import('./matrix-forms.mjs');
  const positions = sphereForm(50, 5).triangles, triangles = positions.length / 9;
  assert.equal(triangles, 8_192);
  assert(triangles * (36 + 512) < 4.5 * 1024 * 1024 && triangles * (36 + 768) > 4.5 * 1024 * 1024);
  const { report } = repairMesh({ positions: positions.slice(9) }, { memoryLimitMB: 4.5 });
  assert.equal(report.filledHoles, 1);
  assert(report.closed, JSON.stringify(report));
});

test('a scan of half a million triangles repairs: past the old 200,000 limit, up to the two million import and To SDF take', async () => {
  const { sphereForm } = await import('./matrix-forms.mjs');
  const positions = sphereForm(50, 8).triangles;
  assert.equal(positions.length / 9, 524_288);
  // A torn copy: one triangle missing, and one doubled.
  const torn = new Float32Array(positions.length);
  torn.set(positions.subarray(9)); torn.set(positions.subarray(9, 18), positions.length - 9);
  const { report } = repairMesh({ positions: torn });
  assert.equal(report.inputTriangles, 524_288);
  assert.equal(report.removedDuplicates, 1);
  assert.equal(report.filledHoles, 1);
  assert(report.closed, JSON.stringify(report));
});

// Keep each ring seam exact; STL commonly contains highly tessellated planar
// openings even when the missing surface itself is straightforward to repair.
function openCylinder(edges, offset = 0) {
  const bottom = [], top = [], values = [];
  for (let i = 0; i < edges; i++) {
    const angle = i / edges * Math.PI * 2;
    const x = Math.fround(Math.cos(angle) + offset), y = Math.fround(Math.sin(angle));
    bottom.push([x, y, -1]); top.push([x, y, 1]);
  }
  for (let i = 0; i < edges; i++) {
    const next = (i + 1) % edges;
    values.push(...bottom[i], ...bottom[next], ...top[next],
      ...bottom[i], ...top[next], ...top[i], offset, 0, -1, ...bottom[next], ...bottom[i]);
  }
  return new Float32Array(values);
}

test('repair closes a 430-edge simple cap and the result converts to genuine NanoVDB', async () => {
  const positions = openCylinder(430), before = positions.slice();
  const output = repairMesh({ positions });
  closed(output, 430 * Math.sin(2 * Math.PI / 430));
  assert.equal(output.report.filledHoles, 1); assert.equal(output.report.addedTriangles, 428);
  assert.equal(output.report.outputTriangles, 1718); assert.deepEqual(positions, before);
  const { instantiateVolumeKernel } = await load('volume-wasi');
  const { createVolumeKernel } = await load('volume-kernel');
  const kernel = createVolumeKernel(await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url))));
  const grid = kernel.convert(output.positions, { voxelSize: .05, bandVoxels: 4, previewVoxelSize: .1, exportVoxelSize: .075, memoryLimitMB: 128 });
  assert.equal(new DataView(grid.buffer, grid.byteOffset, grid.byteLength).getBigUint64(0, true), 0x0000000131474a53n);
  const samples = kernel.sample(grid, new Float32Array([0, 0, 0, 0, 0, 1.25]));
  assert(samples[0] < 0); assert(samples[1] > 0);
});

test('430 boundary edges can describe two openings rather than one hole', () => {
  const positions = join(openCylinder(215), openCylinder(215, 4)), before = positions.slice();
  const limited = repairMesh({ positions }, { maxHoleEdges: 128 });
  assert.equal(limited.report.boundaryEdges, 430); assert.equal(limited.report.unresolvedHoles, 2);
  assert.equal(limited.report.closed, false); assert.equal(limited.report.changed, false);
  assert(limited.report.warnings.some(warning => /Opening skipped: 215 edges exceed the 128-edge cap limit/.test(warning)));
  const repaired = repairMesh({ positions }); closed(repaired);
  assert.equal(repaired.report.filledHoles, 2); assert.equal(repaired.report.addedTriangles, 426);
  assert.deepEqual(positions, before);
});

test('simple openings at the 1024-edge limit close without weakening the cap checks', () => {
  const positions = openCylinder(1024), before = positions.slice(), output = repairMesh({ positions });
  closed(output, 1024 * Math.sin(2 * Math.PI / 1024));
  assert.equal(output.report.filledHoles, 1); assert.equal(output.report.outputTriangles, 4094);
  assert.deepEqual(positions, before);
});

test('oversized openings and deliberately smaller limits report their actual refusal reason', () => {
  const positions = openCylinder(1025), before = positions.slice();
  const output = repairMesh({ positions }, { maxHoleEdges: 5000 });
  assert.equal(output.report.closed, false); assert.equal(output.report.boundaryEdges, 1025);
  assert.equal(output.report.unresolvedHoles, 1); assert.equal(output.report.changed, false);
  assert(output.report.warnings.some(warning => /Opening skipped: 1025 edges exceed the 1024-edge cap limit/.test(warning)));
  assert.deepEqual(output.positions, before); assert.deepEqual(positions, before);
  const limited = repairMesh({ positions: openCylinder(430) }, { maxHoleEdges: 128 });
  assert.equal(limited.report.boundaryEdges, 430); assert.equal(limited.report.unresolvedHoles, 1);
  assert(limited.report.warnings.some(warning => /Opening skipped: 430 edges exceed the 128-edge cap limit/.test(warning)));
});

test('a shared cap-work budget bounds many large openings and explains incomplete repair', () => {
  const positions = join(...Array.from({ length: 8 }, (_, i) => openCylinder(1024, i * 3))), before = positions.slice();
  const output = repairMesh({ positions });
  assert.equal(output.report.closed, false);
  assert(output.report.filledHoles > 0 && output.report.filledHoles < 8);
  assert(output.report.boundaryEdges >= 1024); assert(output.report.unresolvedHoles > 0);
  assert(output.report.warnings.some(warning => /Opening skipped: triangulation work budget exceeded/.test(warning)));
  assert.deepEqual(positions, before, 'Even a partial proposal must leave the original input untouched.');
});
