import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// A Hard edge on a cutter set to Intersect (docs/hard-edge-cutter.md): the
// plug a Circle or Poly slice keeps is cut with no blend, after the form's
// own blends, as the cup's hard cutter removes it, so the two pieces are
// exact opposites. Off (no `hardEdge`), everything is as it was, to the bit.
const bytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
const wasm = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
const { meshSDF, sdfSeed, sdfFieldAt, normalizeSDF, sdfPreviewShapes, isSDF, SDF_OPERATIONS } = await load('sdf');
const { previewGroup, previewProgram, specializedProgram, programKey } = await load('sdf-raymarch');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const { executeVolumeJob, clearVolumeCaches } = await load('volume');
const { encodeProject, decodeProject } = await load('project');
const nano = createVolumeKernel(await instantiateVolumeKernel(bytes));

const white = new THREE.MeshMatcapMaterial({ matcap: new THREE.Texture() });
function shape(kind, id, position, sdf) {
  const mesh = new THREE.Mesh(sdfSeed(), white); mesh.uuid = id;
  mesh.userData = { kind: `sdf-${kind}`, shading: 'white', sdf };
  mesh.position.fromArray(position); mesh.updateMatrixWorld();
  return mesh;
}
// Two balls blended by the usual 0.25, and a cylinder through both, off centre: its rim crosses blended surface.
const form = () => [shape('sphere', 'a', [-.3, 0, 0], { operation: 'union', blend: .25 }), shape('sphere', 'b', [.3, 0, 0], { operation: 'union', blend: .25 })];
const cutter = (operation, extra = {}) => shape('cylinder', 'cutter', [.2, 0, 0], { operation, blend: 0, bottomRadius: .3, topRadius: .3, height: 4, ...extra });
// The pieces as a Slice makes them: the cup's cutter a hard Subtract; the plug's an Intersect carrying the same mark.
const cup = () => [...form(), cutter('subtract', { hardCut: true })];
const plug = (extra = {}) => [...form(), cutter('intersect', { hardCut: true, ...extra })];

function hash(surfaces) {
  const h = createHash('sha256');
  for (const [mesh, geometry] of [...surfaces].sort((x, y) => x[0].uuid < y[0].uuid ? -1 : 1)) {
    h.update(mesh.uuid);
    for (const name of ['position', 'normal']) {
      const a = geometry.getAttribute(name);
      if (a) h.update(Buffer.from(a.array.buffer, a.array.byteOffset, a.array.byteLength));
    }
  }
  return h.digest('hex');
}
function volume(surfaces) {
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  let sum = 0;
  for (const [mesh, geometry] of surfaces) {
    mesh.updateWorldMatrix(true, false);
    const p = geometry.getAttribute('position');
    for (let i = 0; p && i < p.count; i += 3) {
      a.fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld); b.fromBufferAttribute(p, i + 1).applyMatrix4(mesh.matrixWorld);
      c.fromBufferAttribute(p, i + 2).applyMatrix4(mesh.matrixWorld);
      sum += a.dot(b.cross(c)) / 6;
    }
  }
  return sum;
}
const meshed = objects => meshSDF(wasm, objects, { resolution: 3 });

test('Hard edge is kept by normalizeSDF only when ticked, as true', () => {
  assert.equal(normalizeSDF({ operation: 'intersect', blend: 0, hardEdge: true }).hardEdge, true);
  for (const value of [false, 1, 'true', undefined]) assert.equal('hardEdge' in normalizeSDF({ operation: 'intersect', blend: 0, hardEdge: value }), false, String(value));
  // Hard edge belongs to an Intersect: on any other operation it is not kept, so it cannot come back out of sight.
  for (const operation of ['union', 'subtract']) assert.equal('hardEdge' in normalizeSDF({ operation, blend: 0, hardEdge: true }), false, operation);
});

test('a ticked Intersect keeps exactly what is inside it, with no blend at the cut; unticked it rounds the rim as before', () => {
  const points = [];
  for (let i = 0; i <= 24; i++) for (let j = 0; j <= 24; j++) for (let k = 0; k <= 24; k++) points.push(-1.5 + i * .125, -1.5 + j * .125, -1.5 + k * .125);
  // Near the rim too: where the cylinder's side meets the form, round about.
  for (let t = 0; t < 64; t++) for (const y of [.75, .8, .85, -.8]) { const angle = t * Math.PI / 32; points.push(.2 + .3 * Math.cos(angle), y, .3 * Math.sin(angle)); }
  const at = Float32Array.from(points);
  const solid = form(), F = sdfFieldAt(wasm, solid, solid)(at);
  const alone = [cutter('union')], C = sdfFieldAt(wasm, alone, alone)(at);
  const ticked = plug({ hardEdge: true }), hard = sdfFieldAt(wasm, ticked, ticked)(at);
  const soft = plug(), rounded = sdfFieldAt(wasm, soft, soft)(at);
  let differs = 0;
  for (let i = 0; i < at.length / 3; i++) {
    assert.equal(hard[i], Math.max(F[i], C[i]), `the hard intersection at point ${i}`);
    if (rounded[i] - Math.max(F[i], C[i]) > .01) differs++;
    assert(rounded[i] >= Math.max(F[i], C[i]) - 1e-6, 'a rounded cut only takes away');
  }
  assert(differs > 20, `unticked, the rim is rounded (${differs} points)`);
});

test('the cup and a ticked plug add up to the form; today\'s rounded plug falls short of its hole', () => {
  const base = volume(meshed(form())), hole = volume(meshed(cup()));
  const square = volume(meshed(plug({ hardEdge: true }))), rounded = volume(meshed(plug()));
  assert(Math.abs(base - hole - square) < 2e-3 * base, `ticked: ${base} = ${hole} + ${square}`);
  assert(base - hole - rounded > .02, `unticked, a ring is missing, as before: ${base - hole - rounded}`);
  assert(square > rounded, 'the square plug fills its hole');
});

test('nothing ticked: meshes as they were before the tick existed, to the bit', () => {
  // Hashed before Hard edge was built, on these scenes.
  assert.equal(hash(meshed(form())), '14651aa50565d85d8aea1acb75e341b20884bd5bedd73365c133bde68e77c6b1');
  assert.equal(hash(meshed(cup())), '09075d46c504f8888c77bd84f090655b7d5d918876720d6205b38e1994fde5d9');
  assert.equal(hash(meshed(plug())), '20ce1b065cf62632d93718a849461917f1f5b2510ade8ab9fe8f44237f6e5ddc', 'a plug with the old hidden mark on its Intersect stays rounded');
  // The tick means nothing on a Subtract or an Add; nor does an unticked one.
  assert.equal(hash(meshed(plug({ hardEdge: false }))), hash(meshed(plug())));
  assert.equal(hash(meshed([...form(), cutter('subtract', { hardCut: true, hardEdge: true })])), hash(meshed(cup())));
  assert.equal(hash(meshed([...form(), cutter('subtract', { hardEdge: true })])), hash(meshed([...form(), cutter('subtract')])));
  const added = form(); added[1].userData.sdf.hardEdge = true;
  assert.equal(hash(meshed(added)), hash(meshed(form())));
  // A ticked one does change the plug.
  assert.notEqual(hash(meshed(plug({ hardEdge: true }))), hash(meshed(plug())));
});

test('the GPU display draws a ticked cutter as a cut with no blend; an unticked scene\'s shader code is as it was', () => {
  const drawn = objects => { const [source] = sdfPreviewShapes(objects, new Set(objects)); return previewGroup(source, previewProgram(wasm, source)); };
  const soft = drawn(plug()), hard = drawn(plug({ hardEdge: true }));
  // Pinned before Hard edge was built.
  assert.equal(programKey(soft), '0 1.0.0S 1.1.0S 3.2.3.2 ');
  assert.equal(createHash('sha256').update(specializedProgram(soft).code).digest('hex'), '2805aa228d26d3bd6b0ebfd5c7939070f37a443b145052c49dca52cd2adff0af');
  assert.equal(programKey(hard), '0 1.0.0S 1.1.0S 3.2.3.4 ', 'its own code: the cut is operation 4');
  assert.equal(hard.head[2 * 4 + 1], 4);
  assert.match(specializedProgram(hard).code, /k = 0\.0; other = d;/, 'kept inside, with no blend');
  assert.doesNotMatch(specializedProgram(soft).code, /k = 0\.0; other = d;/);
});

// The helper workers' path (rust/src/field.rs): a converted ball blended with a primitive one.
function icosphere(levels) {
  const t = (1 + Math.sqrt(5)) / 2, unit = p => { const l = Math.hypot(...p); return p.map(x => x / l); };
  let v = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map(unit);
  let f = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  for (let level = 0; level < levels; level++) {
    const mid = new Map(), next = [];
    const middle = (a, b) => { const key = a < b ? `${a},${b}` : `${b},${a}`; if (!mid.has(key)) { mid.set(key, v.length); v.push(unit([0, 1, 2].map(k => v[a][k] + v[b][k]))); } return mid.get(key); };
    for (const [a, b, c] of f) { const ab = middle(a, b), bc = middle(b, c), ca = middle(c, a); next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]); }
    f = next;
  }
  return Float32Array.from(f.flatMap(face => face.flatMap(i => v[i])));
}
const voxel = 2 / 40, positions = icosphere(4);
const settings = { voxelSize: voxel, previewVoxelSize: voxel, exportVoxelSize: voxel, bandVoxels: 4, memoryLimitMB: 2048 };
const grid = nano.convert(positions, settings, true);
function volumeJob(cutterParameters) {
  const ball = { id: 'a', kind: 'sdf-volume', matrix: new THREE.Matrix4().makeTranslation(-.3, 0, 0).toArray(), parameters: { blend: .25, operation: 'union' },
    volume: { source: { key: 'hard-edge-ball', positions, grid }, fields: [], settings } };
  const other = { id: 'b', kind: 'sdf-sphere', matrix: new THREE.Matrix4().makeTranslation(.3, 0, 0).toArray(), parameters: { blend: .25, operation: 'union' } };
  const objects = [ball, other];
  if (cutterParameters) objects.push({ id: 'cutter', kind: 'sdf-cylinder', matrix: new THREE.Matrix4().makeTranslation(.2, 0, 0).toArray(),
    parameters: { blend: 0, bottomRadius: .3, topRadius: .3, height: 4, ...cutterParameters } });
  clearVolumeCaches();
  return executeVolumeJob(wasm, nano, { objects, quality: 'export', settings: { resolution: 1, decimation: 0 }, indexed: true });
}
const bufferVolume = buffers => buffers.reduce((sum, { vertices, index }) => {
  const at = i => new THREE.Vector3(vertices[i * 6], vertices[i * 6 + 1], vertices[i * 6 + 2]);
  const corner = index ? t => index[t] : t => t, corners = index ? index.length : vertices.length / 6;
  for (let t = 0; t < corners; t += 3) sum += at(corner(t)).dot(at(corner(t + 1)).cross(at(corner(t + 2)))) / 6;
  return sum;
}, 0);
const bufferHash = buffers => { const h = createHash('sha256'); for (const { vertices, index } of buffers) { h.update(Buffer.from(vertices.buffer, vertices.byteOffset, vertices.byteLength)); if (index) h.update(Buffer.from(index.buffer, index.byteOffset, index.byteLength)); } return h.digest('hex'); };

test('with a converted mesh blended in, a ticked plug is square and fills its hole; unticked it is as it was', () => {
  const base = bufferVolume(volumeJob()), hole = bufferVolume(volumeJob({ operation: 'subtract', hardCut: true }));
  const square = bufferVolume(volumeJob({ operation: 'intersect', hardCut: true, hardEdge: true }));
  const soft = volumeJob({ operation: 'intersect', hardCut: true }), rounded = bufferVolume(soft);
  // (At this grid the two cut faces, each meshed on its own, lie a few hundredths of a voxel apart; a finer grid closes it.)
  assert(Math.abs(base - hole - square) < 1e-3 * base, `ticked: ${base} = ${hole} + ${square}`);
  assert(base - hole - rounded > .008, `unticked, a ring is missing, as before: ${base - hole - rounded}`);
  assert(Math.abs(base - hole - square) < (base - hole - rounded) / 3);
  // Hashed before Hard edge was built, then again when an export with a converted mesh kept its
  // samples off zero (rust/src/sdf.rs kept_off_zero: its surface moves at most 0.015 of a step).
  assert.equal(bufferHash(soft), 'abdd24cc6a9e7877c1f943a763a20728c32dd1223a5ecfa5ef297f8c8b1b6e5a');
  assert.equal(bufferHash(volumeJob({ operation: 'intersect', hardCut: true, hardEdge: false })), bufferHash(soft));
  assert.equal(bufferHash(volumeJob({ operation: 'subtract', hardCut: true, hardEdge: true })), bufferHash(volumeJob({ operation: 'subtract', hardCut: true })));
});

test('Hard edge is saved and opened with the project; one saved without it opens without it', () => {
  const object = (id, sdf) => ({ id, parentId: null, name: id, kind: 'sdf-cylinder', shading: 'white', wireframe: false, hidden: false, isolatedOut: false,
    matrix: new THREE.Matrix4().toArray(), matrixAutoUpdate: true, geometry: sdfSeed(), position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1],
    displayScale: null, cylinder: null, lattice: null, symmetrySize: undefined, curve: null, radial: null, pivot: null,
    field: null, fieldTargets: null, sdf, volume: null });
  const ticked = { operation: 'intersect', blend: 0, hardCut: true, hardEdge: true }, old = { operation: 'intersect', blend: 0, hardCut: true };
  const scene = { objects: [object('ticked', ticked), object('old', old)], selected: [], points: null, curvePoints: null, polygonPoints: null, editingPivot: null,
    defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } };
  const text = encodeProject(scene), restored = decodeProject(text).scene.objects;
  assert.deepEqual(restored[0].sdf, { blend: 0, operation: 'intersect', hardCut: true, hardEdge: true });
  assert.deepEqual(restored[1].sdf, { blend: 0, operation: 'intersect', hardCut: true }, 'an old one gains nothing');
  assert.equal(JSON.parse(text).scene.objects[1].sdf.hardEdge, undefined);
  const modify = change => { const data = JSON.parse(text); change(data.scene.objects[0].sdf); return JSON.stringify(data); };
  assert.equal('hardEdge' in decodeProject(modify(sdf => sdf.hardEdge = false)).scene.objects[0].sdf, false, 'unticked is not written');
  assert.throws(() => decodeProject(modify(sdf => sdf.hardEdge = 'yes')), /hard SDF edge/);
});

// The Inspector's changes (main-tools.ts objectOptions.onChange), run on their own.
const toolsSource = readFileSync(new URL('../src/main-tools.ts', import.meta.url), 'utf8');
function inspector(objects) {
  const from = '  setObjectOptions(createOptions({', to = '  setPivotEditor(createPivotEditor(';
  const start = toolsSource.indexOf(from), end = toolsSource.indexOf(to, start);
  assert.ok(start >= 0 && end > start);
  // (With main.ts's setter for the panel and the getters, as main.ts hands them to main-tools.ts.)
  const handed = `const setObjectOptions = value => { objectOptions = value; }, beginEdit = () => history?.begin(), getSelected = () => selected,
    getLatticeHandles = () => latticeHandles, getPickingInstance = () => pickingInstance, setPickingInstance = value => { pickingInstance = value; },
    getProjectSession = () => projectSession;\n`;
  const js = handed + ts.transpileModule(toolsSource.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  let options = null;
  const scope = { objects, selected: [], objectOptions: null, createOptions: given => { options = given; return {}; }, isSDF, normalizeSDF, SDF_OPERATIONS, THREE,
    isLocator: () => false, updateSDFGuide() {}, colorSDFGuide() {}, outliner: { sync() {} }, modifiers: { update() {} }, syncPalette() {}, commitEdit() {}, cutSDF() {}, makePanelsReady: () => false, updateModifierDisplay() {} };
  new Function(...Object.keys(scope), js)(...Object.values(scope));
  return options;
}
test('in the Inspector, Hard edge ticks and unticks a cutter; a Blend set on it unticks it, as Blend clears a hard cut', () => {
  const [, , keeps] = plug(), options = inspector([keeps]);
  options.onChange(keeps, { hardEdge: 1 });
  assert.equal(keeps.userData.sdf.hardEdge, true);
  assert.deepEqual(keeps.userData.sdf, normalizeSDF({ operation: 'intersect', blend: 0, bottomRadius: .3, topRadius: .3, height: 4, hardCut: true, hardEdge: true }));
  options.onChange(keeps, { hardEdge: 0 });
  assert.equal('hardEdge' in keeps.userData.sdf, false);
  options.onChange(keeps, { hardEdge: 1 }); options.onChange(keeps, { blend: .1 });
  assert.equal('hardEdge' in keeps.userData.sdf, false, 'the blend asked for shows at once');
  assert.equal(keeps.userData.sdf.blend, .1);
  // Ticked, then set to Subtract and back to Intersect: the tick, out of sight meanwhile, does not return.
  options.onChange(keeps, { blend: 0 }); options.onChange(keeps, { hardEdge: 1 });
  options.onChange(keeps, { operation: SDF_OPERATIONS.indexOf('subtract') });
  assert.equal('hardEdge' in keeps.userData.sdf, false);
  options.onChange(keeps, { operation: SDF_OPERATIONS.indexOf('intersect') });
  assert.equal('hardEdge' in keeps.userData.sdf, false);
});

// (A Line slice's other cutter is made the same way since 14 December, the owner's choice A of
// docs/slice-pieces-apart.md: scripts/slice-same-box.test.mjs makes all three through the cut tools' own code.)
test('a new Slice ticks Hard edge on the cutter that keeps its other piece (the owner\'s word, 12 December)', () => {
  assert.match(toolsSource, /\n {8}twin\.userData\.sdf = \{ \.\.\.twin\.userData\.sdf, operation: 'intersect', hardEdge: true \};/);
});
