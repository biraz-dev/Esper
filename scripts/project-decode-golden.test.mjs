import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// Opening a project, pinned: a rich project (every object kind, selections,
// a repair report, a Bézier polygon, settings) and 400 seeded random damages
// of it, each with its outcome: the exact error, or a hash of everything
// decoded. The outcomes were recorded with the TypeScript decoder that
// rust/src/project.rs replaced. Regenerate with UPDATE_PROJECT_GOLDEN=1 only
// for an intended format change, and say so in its commit.
const fixture = new URL('./project-decode-golden.json', import.meta.url);
const { encodeProject, decodeProject } = await load('project');
const identity = () => new THREE.Matrix4().toArray();
function object(id, kind = 'cube', geometry = new THREE.BoxGeometry()) {
  return { id, parentId: null, name: id, kind, shading: 'white', wireframe: false, hidden: false, isolatedOut: false,
    matrix: identity(), matrixAutoUpdate: true, geometry, position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1],
    displayScale: null, cylinder: null, lattice: null, symmetrySize: undefined, curve: null, radial: null, pivot: null,
    field: null, fieldTargets: null, sdf: null, volume: null };
}
function project() {
  const shared = new THREE.BoxGeometry();
  const data = [object('sdf', 'sdf-cone'), object('cylinder', 'cylinder'), object('cage', 'lattice'), object('field', 'field'),
    object('path', 'curve'), object('circle', 'circle'), object('radial', 'radial'), object('null', 'null'), object('linked', 'instance', shared), object('mirror', 'symmetry', shared),
    object('volume', 'sdf-volume', new THREE.TorusGeometry(1, .3, 8, 12)), object('poly', 'sdf-polygon'), object('fixed', 'stl', new THREE.SphereGeometry(1, 6, 4).toNonIndexed())];
  data[0].sdf = { operation: 'subtract', blend: .6, radius: .5, bevel: .1, sweep: 270, hardCut: true };
  data[1].cylinder = { topRadius: 0, bottomRadius: .8, height: 2, facets: 32, topBevel: 0, bottomBevel: .1, sweep: 270 };
  data[1].matrix = new THREE.Matrix4().compose(new THREE.Vector3(1, -2, 3), new THREE.Quaternion().setFromEuler(new THREE.Euler(.1, .2, .3)), new THREE.Vector3(-1, 2, .5)).toArray();
  data[1].matrixAutoUpdate = false; data[1].pivot = { position: [.2, .3, .4], rotation: [0, 0, 0, 1] };
  data[2].lattice = { offsets: Array.from({ length: 81 }, (_, i) => (i % 7) * .01 - .02), targets: ['sdf', 'old-deleted-target'] }; data[2].parentId = 'sdf';
  data[3].field = { radius: 4, strength: .8, translation: [0, .6, 0], rotation: [0, 30, 0], scale: [1, 1.5, 1] }; data[3].fieldTargets = ['sdf'];
  data[3].name = '<b>"quoted" \\ name</b> ✓';
  const curve = { points: [{ position: [0, 0, 0], in: [-1, 0, 0], out: [1, 0, 0] }, { position: [2, 0, 0], in: [2, 0, 0], out: [2, 0, 0] }], closed: false, copies: 8 };
  data[4].curve = curve; data[4].hidden = true; data[5].curve = { ...curve, circle: 2, closed: true };
  data[6].radial = { count: 12, radius: 3 }; data[7].displayScale = [2, 3, 4]; data[8].parentId = 'sdf'; data[9].symmetrySize = 2;
  data[10].sdf = { operation: 'union', blend: 0 }; data[10].volume = { voxelSize: .25, bandVoxels: 4, previewVoxelSize: .5, exportVoxelSize: .25, memoryLimitMB: 128 };
  data[11].sdf = { operation: 'union', blend: .1, height: 1, bevel: .05, contour: [{ position: [-1, -1], in: [0, 0], out: [.3, -.2] }, { position: [1, -1], in: [0, 0], out: [0, 0] },
    { position: [1, 1], in: [0, 0], out: [0, 0] }, { position: [-1, 1], in: [0, .2], out: [0, 0] }] };
  data[12].repair = { originalGeometry: new THREE.SphereGeometry(1, 5, 3), report: { inputTriangles: 12, outputTriangles: 12, weldedVertices: 4, removedInvalid: 0,
    removedDegenerate: 0, removedDuplicates: 2, flippedFaces: 1, filledHoles: 1, addedTriangles: 2, boundaryEdges: 0, nonManifoldEdges: 0, inconsistentEdges: 0,
    unresolvedHoles: 0, closed: true, changed: true, tolerance: .000001, warnings: ['Only simple planar boundaries were filled.'] } };
  const scene = { objects: data, selected: ['cage', 'path'], points: { id: 'cage', indices: [0, 13, 26], weights: [1, .5, .2] }, curvePoints: null,
    polygonPoints: { id: 'poly', keys: ['0:position', '3:in'], weights: [1, .5] }, editingPivot: 'cylinder', defaults: { activeShading: 'gold', defaultWireframe: true, spawnScale: 1.5 } };
  // (A file from before Esper was millimetres, as recorded: its scene unit, which a project no longer keeps, written
  // in after the mesh detail where saving put it. Opened, it is left out.)
  const document = JSON.parse(encodeProject(scene, { meshing: { resolution: 3, decimation: .45 }, workplane: { position: [1, 2, 3], orientation: [0, 0, 0, 1] } }));
  const { workplane, meshing, ...rest } = document.extras;
  return JSON.stringify({ ...document, extras: { workplane, meshing, units: 'mm', ...rest } });
}
// Key order carries no meaning; hash a sorted form.
const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
// Everything decoded, geometry by identity order and buffers.
function outcome(text) {
  let document;
  try { document = decodeProject(text); } catch (error) { return error.message; }
  const table = [], ref = geometry => { let i = table.indexOf(geometry); if (i < 0) { i = table.length; table.push(geometry); } return i; };
  const objects = document.scene.objects.map(({ geometry, repair, ...row }) => ({ ...row, symmetrySize: row.symmetrySize ?? null, geometry: ref(geometry),
    repair: repair ? { originalGeometry: ref(repair.originalGeometry), report: repair.report } : null }));
  const hash = createHash('sha256').update(JSON.stringify(canonical({ scene: { ...document.scene, objects }, extras: document.extras })));
  for (const geometry of table) {
    for (const array of [geometry.getAttribute('position').array, geometry.getAttribute('normal').array, geometry.index?.array ?? new Uint32Array()]) hash.update(new Uint8Array(array.buffer, array.byteOffset, array.byteLength));
    hash.update(JSON.stringify(canonical(geometry.groups)));
  }
  return `ok ${hash.digest('hex').slice(0, 24)}`;
}
function cases() {
  const base = project(), texts = [base];
  let seed = 3; const r = () => (seed = (seed * 16807) % 2147483647) / 2147483647, pick = list => list[Math.floor(r() * list.length)];
  const nasty = [null, -1, 0, 1e308, '', 'x'.repeat(600), [], {}, true, 1.5, 2 ** 31, -0.0001, [1, 2], 5e-324, '0:position', 'QUJD', 'A===', 1, 'union', 'lattice', 'cage', 2, 26, 27, .999, 1.0005];
  const leaves = (node, path = [], out = []) => { out.push(path); if (node && typeof node === 'object') for (const k of Object.keys(node)) leaves(node[k], [...path, k], out); return out; };
  for (let t = 0; t < 400; t++) {
    const doc = JSON.parse(base), all = leaves(doc).filter(path => path.length && !(path[0] === 'geometries' && path.length > 3 && r() < .9));
    for (let m = 0, n = 1 + Math.floor(r() * 3); m < n; m++) {
      const path = pick(all); let parent = doc;
      for (const key of path.slice(0, -1)) parent = parent?.[key];
      if (!parent || typeof parent !== 'object') continue;
      const key = path.at(-1), op = r();
      if (op < .12) delete parent[key];
      else if (op < .2 && typeof parent[key] === 'number') parent[key] = -parent[key];
      else if (op < .26 && typeof parent[key] === 'string' && parent[key].length > 8) parent[key] = parent[key].slice(0, 5) + pick(['', '=', ' ', '!']) + parent[key].slice(9);
      else if (op < .3 && typeof parent[key] === 'number') parent[key] += (r() - .5) * 1e-3;
      else parent[key] = structuredClone(pick(nasty));
    }
    let text = JSON.stringify(doc);
    if (r() < .04) text = text.slice(0, Math.floor(r() * text.length));
    if (r() < .03) text = text.replace('"version":1', pick(['"version":1.0', '"version":"1"', '"version":2']));
    texts.push(text);
  }
  return texts;
}

test('project files open, or are refused, exactly as recorded', () => {
  const actual = cases().map(outcome);
  if (process.env.UPDATE_PROJECT_GOLDEN || !existsSync(fixture)) { writeFileSync(fixture, JSON.stringify(actual, null, 1) + '\n'); return; }
  const expected = JSON.parse(readFileSync(fixture, 'utf8'));
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < actual.length; i++) assert.equal(actual[i], expected[i], `case ${i}`);
  assert(expected.filter(entry => entry.startsWith('ok ')).length > 20, 'enough files open');
});
