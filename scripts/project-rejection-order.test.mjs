import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
const { encodeProject, decodeProject, PROJECT_FILE_LIMIT } = await load('project');
function fixture() {
  const geometry = new THREE.BufferGeometry()
    .setAttribute('position', new THREE.BufferAttribute(new Float32Array([0,0,0, 1,0,0, 0,1,0]), 3))
    .setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0,0,1, 0,0,1, 0,0,1]), 3));
  const object = { id: 'model', parentId: null, name: 'model', kind: 'stl', shading: 'white', wireframe: false, hidden: false, isolatedOut: false,
    matrix: new THREE.Matrix4().toArray(), matrixAutoUpdate: true, geometry, position: [0,0,0], rotation: [0,0,0,1], scale: [1,1,1],
    displayScale: null, cylinder: null, lattice: null, curve: null, radial: null, pivot: null, field: null, fieldTargets: null, sdf: null, volume: null };
  return { geometry, scene: { objects: [object], selected: [], points: null, curvePoints: null, polygonPoints: null, editingPivot: null,
    defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } } };
}
function countReads(geometry) {
  let reads = 0;
  for (const attribute of Object.values(geometry.attributes)) {
    const read = attribute.getComponent.bind(attribute);
    attribute.getComponent = (...args) => { reads++; return read(...args); };
  }
  return () => reads;
}

test('invalid scene metadata and settings reject before reading mesh components', () => {
  for (const mode of ['metadata', 'extras']) {
    const { scene, geometry } = fixture(), reads = countReads(geometry);
    if (mode === 'metadata') scene.objects[0].name = null;
    assert.throws(() => encodeProject(scene, mode === 'extras' ? { meshing: { resolution: 'invalid', decimation: 0 } } : {}), /object name|resolution/);
    assert.equal(reads(), 0, mode); geometry.dispose();
  }
});

test('invalid original index rejects before reading or copying position and normal buffers', () => {
  const { scene, geometry } = fixture(), reads = countReads(geometry);
  geometry.setIndex(new THREE.BufferAttribute(new Float64Array([NaN, 1, 2]), 1));
  assert.throws(() => encodeProject(scene), /triangle indices/);
  assert.equal(reads(), 0); geometry.dispose();
});

test('invalid decoded settings reject before base64 buffers are decoded', () => {
  const { scene, geometry } = fixture(), data = JSON.parse(encodeProject(scene));
  data.extras = { meshing: { resolution: 'invalid', decimation: 0 } };
  const original = globalThis.atob; let calls = 0;
  globalThis.atob = (...args) => { calls++; return original(...args); };
  try { assert.throws(() => decodeProject(JSON.stringify(data)), /resolution/); assert.equal(calls, 0); }
  finally { globalThis.atob = original; geometry.dispose(); }
});

test('early validation preserves the project document format and exact valid geometry bytes', () => {
  const { scene, geometry } = fixture(), extras = { meshing: { resolution: 2, decimation: 0 } };
  const encoded = encodeProject(scene, extras), packed = attribute => Buffer.from(attribute.array.buffer).toString('base64');
  const expected = JSON.stringify({ format: 'esper-project', version: 1,
    scene: { ...scene, objects: scene.objects.map(object => ({ ...object, geometry: 0 })) },
    geometries: [{ positions: packed(geometry.getAttribute('position')), normals: packed(geometry.getAttribute('normal')), index: null, groups: [] }],
    extras: { meshing: extras.meshing } });
  assert.equal(encoded, expected);
  const restored = decodeProject(encoded);
  assert.deepEqual(Array.from(restored.scene.objects[0].geometry.getAttribute('position').array), Array.from(geometry.getAttribute('position').array));
  assert.deepEqual(restored.extras, extras);
  assert.equal(encodeProject(scene, extras), encoded);
  restored.scene.objects[0].geometry.dispose(); geometry.dispose();
});

test('oversized project text is rejected before JSON parsing or geometry decoding', () => {
  const parse = JSON.parse, decode = globalThis.atob; let parses = 0, decodes = 0;
  JSON.parse = (...args) => { parses++; return parse(...args); };
  globalThis.atob = (...args) => { decodes++; return decode(...args); };
  try {
    assert.throws(() => decodeProject(' '.repeat(PROJECT_FILE_LIMIT + 1)), /smaller than 256 MB/);
    assert.equal(parses, 0); assert.equal(decodes, 0);
  } finally { JSON.parse = parse; globalThis.atob = decode; }
});
