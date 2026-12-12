import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// Buffers requested from the Rust module (src/geometry-core.ts,
// src/volume-kernel.ts). When the module cannot make one, the call fails with
// a clear error before anything is written there; buffers made before it are
// freed; a result the module holds for the call is released; and the next
// call works. Each operation is run once to count its requests, then again
// with each request in turn refused.
const core = await load('geometry-core');
const { meshChunk } = await load('volume-kernel');
const { encodeProject } = await load('project');
const real = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).exports;

// Calls that only release what the module holds: a null output to a take, or a release.
const RELEASES = new Set(['nv_post_floats', 'nv_post_indices', 'nv_deformed', 'nv_array_indices', 'nv_stl_cleaned', 'nv_repair_take',
  'nv_mesh_chunk_take', 'nv_finished_release', 'nv_project_release']);
const releasing = ([name, ...args]) => RELEASES.has(name) && args.every(arg => arg === 0);

// The module with its `failAt`th request refused (0: none), recording the
// buffers still held and every call made after the refusal.
function faulty(exports, failAt = 0) {
  const state = { requests: 0, refused: false, live: new Map(), after: [] };
  const wasm = {};
  for (const [name, value] of Object.entries(exports)) {
    if (typeof value !== 'function') { wasm[name] = value; continue; }
    wasm[name] = (...args) => {
      if (name === 'nv_alloc') {
        state.requests++;
        if (state.requests === failAt) { state.refused = true; return 0; }
        const pointer = value(...args);
        if (pointer) state.live.set(pointer, args[0]);
        return pointer;
      }
      if (name === 'nv_free') state.live.delete(args[0]);
      else if (state.refused) state.after.push([name, ...args]);
      return value(...args);
    };
  }
  return { wasm, state };
}

// A closed lat-long sphere: corners as position, normal and owner (0).
function sphere(rows = 8, columns = 12) {
  const at = (i, j) => {
    const theta = Math.PI * i / rows, phi = 2 * Math.PI * j / columns;
    return [Math.sin(theta) * Math.cos(phi), Math.cos(theta), Math.sin(theta) * Math.sin(phi)];
  };
  const corners = [];
  for (let i = 0; i < rows; i++) for (let j = 0; j < columns; j++) {
    const a = at(i, j), b = at(i + 1, j), c = at(i + 1, j + 1), d = at(i, j + 1);
    if (i > 0) corners.push(a, d, c);
    if (i < rows - 1) corners.push(a, c, b);
  }
  return corners;
}
const corners = sphere();
const owned = Float32Array.from(corners.flatMap(p => [...p, ...p, 0]));
const positionsNormals = Float32Array.from(corners.flatMap(p => [...p, ...p]));
const positions = Float32Array.from(corners.flat()), normals = Float32Array.from(corners.flat());
const identity = new THREE.Matrix4().elements, normalIdentity = new THREE.Matrix3().elements;
const owners = [{ inverse: identity, normal: normalIdentity, mirrored: false }];
// Two triangles sharing an edge, one corner of it 1e-7 off: STL cleanup welds it.
function stl() {
  const faces = [[[0, 0, 0], [1, 0, 0], [0, 1, 0]], [[1 + 1e-7, 0, 0], [1, 1, 0], [0, 1, 0]]];
  const bytes = new Uint8Array(84 + faces.length * 50), view = new DataView(bytes.buffer);
  view.setUint32(80, faces.length, true);
  faces.forEach((face, f) => face.flat().forEach((value, k) => view.setFloat32(84 + f * 50 + 12 + k * 4, value, true)));
  return bytes;
}
const project = encodeProject({ objects: [{ id: 'box', parentId: null, name: 'Box', kind: 'cube', shading: 'white', wireframe: false, hidden: false,
  isolatedOut: false, matrix: identity, matrixAutoUpdate: true, geometry: new THREE.BoxGeometry(), position: [0, 0, 0], rotation: [0, 0, 0, 1],
  scale: [1, 1, 1], displayScale: null, cylinder: null, lattice: null, curve: null, radial: null, pivot: null, field: null, fieldTargets: null, sdf: null, volume: null }],
  selected: [], points: null, curvePoints: null, polygonPoints: null, editingPivot: null, defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } });

// Each operation on the registered module (finishing on the one given).
const operations = {
  'simplify (decimate)': wasm => core.decimateTriangles(owned, .5),
  'subdivide': wasm => core.subdivideTriangles(owned, .1, 100_000),
  'measure': wasm => core.measureTriangles(positions, 3, null, identity),
  'weld corners': wasm => core.weldCorners(positionsNormals),
  'field deformer': wasm => core.deformField(positions, normals, identity, [3, 1, .2, 0, 0, 0, 30, 0, 1, 1.2, 1]),
  'lattice deformer': wasm => core.deformLattice(positions, normals, identity, Array.from({ length: 81 }, (_, i) => (i % 5) * .01)),
  'symmetry': wasm => core.mirrorSymmetry(positions, normals, null, identity),
  'finish': wasm => core.finishTrianglesWith(wasm, owned, 0, true, owners),
  'weld join': wasm => {
    const half = owned.length / 2 - (owned.length / 2) % 21;
    const slices = [owned.slice(0, half), owned.slice(half)].map(part => core.finishTrianglesWith(real, part, 0, true, owners).outputs[0]);
    return core.weldJoin(slices);
  },
  'array copies': wasm => core.arrayCopies(positions, normals, null, Float64Array.from([...identity, ...new THREE.Matrix4().makeTranslation(3, 0, 0).elements])),
  'STL cleanup': wasm => core.cleanSTL(stl(), undefined, 64),
  'STL cleanup of given faces': wasm => core.cleanSTL(stl(), [{ start: 0, count: 2 }], 64),
  'repair': wasm => core.repairTriangles(positions, null, [100_000, 64e6, 64]),
  'triangle seams': wasm => core.triangleSeams(positions, null),
  'open a project': wasm => core.decodeProjectFile(project),
};

for (const [name, run] of Object.entries(operations)) {
  test(`${name}: a refused buffer fails cleanly at every request, and the next call works`, () => {
    const counting = faulty(real);
    core.setGeometryCore(counting.wasm);
    const expected = run(counting.wasm);
    assert.equal(counting.state.live.size, 0, 'a successful call frees its buffers');
    assert(counting.state.requests > 0);
    for (let failAt = 1; failAt <= counting.state.requests; failAt++) {
      const { wasm, state } = faulty(real, failAt);
      core.setGeometryCore(wasm);
      assert.throws(() => run(wasm), /memory/i, `request ${failAt} of ${counting.state.requests}: a clear error`);
      assert(state.refused);
      assert.deepEqual(state.after.filter(call => !releasing(call)), [], `request ${failAt}: nothing written after the refusal`);
      assert.equal(state.live.size, 0, `request ${failAt}: earlier buffers freed`);
      const next = faulty(real);
      core.setGeometryCore(next.wasm);
      assert.deepEqual(run(next.wasm), expected, `request ${failAt}: the next call works`);
    }
  });
}

test('a chunk mesh too large for a buffer to take it fails cleanly and releases it', () => {
  // A stand-in module: the chunk meshes to 90 floats, then no buffer can hold them.
  const calls = [], wasm = {
    memory: new WebAssembly.Memory({ initial: 1 }),
    nv_alloc: bytes => { calls.push(['nv_alloc', bytes]); return calls.filter(([name]) => name === 'nv_alloc').length === 1 ? 64 : 0; },
    nv_free: (pointer, bytes) => calls.push(['nv_free', pointer, bytes]),
    nv_mesh_chunk: () => { calls.push(['nv_mesh_chunk']); return 90; },
    nv_mesh_chunk_take: pointer => calls.push(['nv_mesh_chunk_take', pointer]),
    nv_error: () => 0,
  };
  assert.throws(() => meshChunk(wasm, { values: new Float32Array(4), params: new Float64Array(16) }), /memory/i);
  assert.deepEqual(calls.map(([name, pointer]) => name === 'nv_mesh_chunk_take' ? `${name}(${pointer})` : name),
    ['nv_alloc', 'nv_mesh_chunk', 'nv_free', 'nv_alloc', 'nv_mesh_chunk_take(0)'], 'the take only releases the mesh');
});
