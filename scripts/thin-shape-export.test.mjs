import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { sculptTriangles } from './sculpt-fixture.mjs';

// The owner's report: an imported figure, hollowed, with a cube laid against
// it as a thicker pad, would not export ("Volume sampling exceeds the 1024
// MiB processing budget") though memory was never near its limit. One
// lattice spans the form, and it took its step from the cube's thinnest side
// (28 steps across it, 14 at the least): a 6 mm pad asked for the whole
// 120 x 200 x 120 mm figure at 0.21 mm. Where an export would be refused, a
// thin shape now asks for 4 steps across (volume.ts volumeJob), and one
// still too thin is refused in plain words that name it (thin-shape.ts).
// What exported before is written byte for byte as before.
const { prepareVolumeConversion } = await load('volume-conversion');
const { meshSDFAsync, normalizeSDF, sdfSeed } = await load('sdf');
const { needsVolumeCPU } = await load('sdf-job');
const { executeSDFJob } = await load('sdf-job-executor');
const { executeVolumeJob } = await load('volume');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const { exportSTL, stlTriangles } = await load('stl');
const { printCheck, describePrintReport } = await load('print-check');
const { prepareDecimation } = await load('mesh-master');
const { bakeWall, bakeFailure, formatLength } = await load('hollower');
const { primitiveBounds } = await load('sdf-primitives');
const { MAX_VOLUME_MEMORY_MB } = await load('volume-types');
const { thinShapeRefusal, thinShapeSaid, softenedNote } = await load('thin-shape');

const bytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
const rust = (await WebAssembly.instantiate(bytes)).instance.exports;
const nano = createVolumeKernel(await instantiateVolumeKernel(bytes));
const runner = { async run(job) { return needsVolumeCPU(job) ? executeVolumeJob(rust, nano, job) : executeSDFJob(rust, job); } };
const meshing = { resolution: 2, decimation: 0 };

// The figure: the test sculpt made 121 x 200 x 123 mm (82 thousand
// triangles), baked hollow at Fine with a 4 mm wall, as the Hollower's Bake
// SDF leaves it.
const positions = sculptTriangles(6);
for (let i = 0; i < positions.length; i += 3) { positions[i] *= 55; positions[i + 1] *= 90; positions[i + 2] *= 55; }
const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(positions, 3));
geometry.computeVertexNormals(); geometry.computeBoundingBox();
const figure = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
figure.name = 'Figure'; figure.userData = { kind: 'stl' };
const voxelSize = 200 / 128, wall = bakeWall(4, voxelSize).wall;
const converted = await prepareVolumeConversion(figure, [figure], meshing, runner, 'convert', { voxelSize, wall });
Object.assign(figure.userData, { kind: 'sdf-volume', volume: converted.settings, volumeMetrics: converted.metrics, sdf: normalizeSDF({ blend: 0, operation: 'union', wall }) });
figure.updateMatrixWorld();

// Where a cube meets the figure's side: the highest point of that side within 10 mm of its middle.
const middle = geometry.boundingBox.getCenter(new THREE.Vector3());
let side = -Infinity;
for (let i = 0; i < positions.length; i += 3) if (Math.abs(positions[i + 1] - middle.y) < 10 && Math.abs(positions[i + 2] - middle.z) < 10) side = Math.max(side, positions[i]);
// A cube of `size` mm (a Esper cube at scale 1 is 2/√3 a side) with its middle at `x` on that side.
function cube(name, size, x, operation = 'union') {
  const mesh = new THREE.Mesh(sdfSeed(), new THREE.MeshBasicMaterial());
  mesh.name = name; mesh.userData = { kind: 'sdf-cube', sdf: { blend: 0, operation } };
  const unit = primitiveBounds('sdf-cube', mesh.userData.sdf).getSize(new THREE.Vector3()).x;
  mesh.scale.set(size[0] / unit, size[1] / unit, size[2] / unit); mesh.position.set(x, middle.y, middle.z); mesh.updateMatrixWorld();
  return mesh;
}
// A pad `thin` mm thick and 30 mm square, `sunk` mm of it in the figure's side (a quarter of it, or 4 mm:
// the side dips 3.3 mm under a pad, and one sunk less than that closes a pocket of air, a third shell).
const pad = (thin, sunk = Math.max(4, thin * .25)) => cube('Pad', [thin, 30, 30], side + thin / 2 - sunk);

// Export STL of `models` as the page does it: meshed at export quality, then written and cleaned.
async function exported(models, quality = 'export') {
  const surfaces = await meshSDFAsync(models, meshing, undefined, runner, quality === 'preview', quality, quality, models);
  if (quality === 'preview') { surfaces.forEach(surface => surface.dispose()); return null; }
  const proxies = models.map(model => {
    const proxy = new THREE.Mesh(surfaces.get(model)); proxy.userData = { kind: model.userData.kind };
    model.matrixWorld.decompose(proxy.position, proxy.quaternion, proxy.scale); proxy.updateMatrixWorld(); return proxy;
  });
  const stl = exportSTL(proxies, MAX_VOLUME_MEMORY_MB);
  surfaces.forEach(surface => surface.dispose());
  return stl;
}
const sha = stl => createHash('sha256').update(new Uint8Array(stl.buffer, stl.byteOffset, stl.byteLength)).digest('hex');
const refusal = async (models, quality) => { try { await exported(models, quality); } catch (error) { return error.message; } return null; };
// Mesh Master's cleaning, then its print check.
function cleanedCheck(stl) {
  const decimation = prepareDecimation(stlTriangles(stl), null);
  try { const { positions: cleaned, index } = decimation.mesh(decimation.base); return printCheck(cleaned, index, 1, decimation.tolerance); }
  finally { decimation.release(); }
}
const name = id => [figure, ...named].find(mesh => mesh.uuid === id)?.name, named = [];
const length = formatLength;

// Written by the page as it was before thin shapes were spared (commit eeddd3a),
// then again when an export with a converted mesh kept its samples off zero
// (rust/src/sdf.rs kept_off_zero), which moves its surface by at most 0.015 of
// a step (THIN_SHAPE_HASHES=1 prints them).
const BEFORE = {
  figure: '427c5f3f9cbbad04998c993724c2990fbefa4f1bde5b09418b585da338753b1f',
  thickPad: 'f90df33d7a82bace69deac8c25ec319268cb662933072c13e38d9ae173f31633',
};

test('a form with no thin shape exports byte for byte as before', async () => {
  const alone = await exported([figure]);
  if (process.env.THIN_SHAPE_HASHES) console.log('figure', sha(alone));
  else assert.equal(sha(alone), BEFORE.figure);
  assert.equal(figure.userData.volumeMetrics.softened, undefined);
  // A 16 mm pad was not refused: it was, and is, given 14 steps across.
  const thick = await exported([figure, pad(16)]);
  if (process.env.THIN_SHAPE_HASHES) console.log('thickPad', sha(thick));
  else assert.equal(sha(thick), BEFORE.thickPad);
  assert.equal(figure.userData.volumeMetrics.softened, undefined);
  assert.equal(softenedNote(figure.userData.volumeMetrics.softened, name, length), '');
});

test('a 6 mm pad on the hollow figure exports, its faces where the cube\'s are, and passes the print check after cleaning', async () => {
  const shape = pad(6); named.push(shape);
  const stl = await exported([figure, shape]);
  const corners = stlTriangles(stl), face = side + 2;
  // Its outer face, and how far that face lies flat each way: out to the cube's four sides, 15 mm from its middle.
  let far = -Infinity, wide = 0, deep = 0;
  for (let i = 0; i < corners.length; i += 3) {
    const y = Math.abs(corners[i + 1] - middle.y), z = Math.abs(corners[i + 2] - middle.z);
    if (y < 10 && z < 10) far = Math.max(far, corners[i]);
    if (corners[i] > face - .02) { wide = Math.max(wide, y); deep = Math.max(deep, z); }
  }
  assert.ok(Math.abs(far - face) < .01, `outer face ${far}, the cube's ${face}`);
  assert.ok(Math.abs(wide - 15) < .01 && Math.abs(deep - 15) < .01, `the face is flat out to ${wide} and ${deep} of 15 mm`);
  // The form is meshed at its own detail, and the line says which shape may come out softened.
  const metrics = figure.userData.volumeMetrics;
  assert.equal(metrics.coarsened, undefined);
  assert.deepEqual(metrics.softened.ids, [shape.uuid]);
  assert.equal(softenedNote(metrics.softened, name, length), ' · Pad is thin beside Figure (6 mm across its thinnest side) and may come out softened: check it in Mesh Master before printing');
  // After Mesh Master's cleaning it passes the print check, as the figure without the pad does.
  const report = cleanedCheck(stl);
  assert.equal(report.passes, true, describePrintReport(report));
  assert.equal(report.shells, 2);
  const plain = cleanedCheck(await exported([figure]));
  assert.equal(plain.passes, true, describePrintReport(plain));
  // The mesh display (Draw meshes) draws it too.
  assert.equal(await refusal([figure, shape], 'preview'), null);
});

test('a 4 mm slot cut through the wall exports', async () => {
  // A cutter 4 mm thin, 30 mm tall, reaching 15 mm into the figure's side: a vent through the 4 mm wall.
  const slot = cube('Vent', [30, 4, 30], side, 'subtract'); named.push(slot);
  const stl = await exported([figure, slot]);
  const corners = stlTriangles(stl);
  // Nothing of the form is left inside the slot, and its two faces lie where the cutter's are.
  let below = 0, above = 0;
  for (let i = 0; i < corners.length; i += 3) {
    const y = corners[i + 1] - middle.y;
    if (corners[i] < side - 10 || Math.abs(corners[i + 2] - middle.z) > 10 || Math.abs(y) > 3) continue;
    assert.ok(Math.abs(y) > 2 - .01, `a corner inside the slot, ${y} from its middle`);
    if (Math.abs(y + 2) < .01) below++; else if (Math.abs(y - 2) < .01) above++;
  }
  assert.ok(below > 10 && above > 10, `${below} and ${above} corners on the slot's faces`);
  assert.deepEqual(figure.userData.volumeMetrics.softened.ids, [slot.uuid]);
});

test('a shape still too thin is refused in plain words that name it', async () => {
  const shape = pad(1); shape.name = 'Sliver'; named.push(shape);
  for (const quality of ['export', 'preview']) {
    const message = await refusal([figure, shape], quality);
    const thin = thinShapeRefusal(message);
    assert.ok(thin, message);
    assert.equal(thin.id, shape.uuid); assert.equal(thin.beside, figure.uuid);
    assert.ok(Math.abs(thin.thin - 1) < 1e-6);
    // What it needs: more than it has, and no more than the 6 mm that exports.
    assert.ok(thin.from > 1 && thin.from < 6, `from ${thin.from}`);
    const said = thinShapeSaid(new Error(message), name, length).message;
    assert.match(said, /^Sliver is only 1 mm across its thinnest side: beside Figure a shape needs about \d(\.\d+)? mm or more to be meshed\. Make it thicker \(it can sink into the form\), or hide it to go on without it\.$/);
    assert.doesNotMatch(said, /MiB|budget|RAM|[0-9a-f]{8}-[0-9a-f]{4}/);
    // Bake SDF passes it on as it is (hollower.ts bakeFailure).
    assert.equal(bakeFailure(said), said);
  }
  // A shape just over what the words ask for does export.
  const from = thinShapeRefusal(await refusal([figure, shape], 'export')).from;
  assert.equal(await refusal([figure, pad(from * 1.02)], 'export'), null);
  // A cutter too thin (a 1 mm slot) is asked to be wider.
  const slot = cube('Vent', [30, 1, 30], side, 'subtract'); named.push(slot);
  const cut = thinShapeSaid(new Error(await refusal([figure, slot], 'export')), name, length).message;
  assert.match(cut, /^Vent is only 1 mm across its thinnest side: beside Figure a shape needs about \d(\.\d+)? mm or more to be meshed\. Make it wider, or hide it to go on without it\.$/);
});

test('the words for a thin shape', () => {
  const words = id => ({ a: 'Pad', b: 'Figure', c: 'Vent', d: 'Rib' })[id];
  // Any other failure is passed on as it is: the same error.
  const other = new Error('Volume sampling exceeds the 1024 MiB processing budget.');
  assert.equal(thinShapeSaid(other, words, length), other);
  assert.equal(thinShapeRefusal(other.message), null);
  assert.equal(thinShapeRefusal('Thin shape: not what the worker writes'), null);
  const abort = Object.assign(new Error('cancelled'), { name: 'AbortError' });
  assert.equal(thinShapeSaid(abort, words, length), abort);
  // Shapes whose names are not to be had (removed since) are still spoken of.
  const lost = thinShapeSaid(new Error(`Thin shape: ${JSON.stringify({ id: 'x', beside: 'y', thin: 2, from: 3.31 })}`), words, length).message;
  assert.equal(lost, 'A shape is only 2 mm across its thinnest side: beside the converted form a shape needs about 3.4 mm or more to be meshed. Make it thicker (it can sink into the form), or hide it to go on without it.');
  // Rounded up to two figures however large: in millimetres, as Esper is.
  const said = (thin, from) => thinShapeSaid(new Error(`Thin shape: ${JSON.stringify({ id: 'a', beside: 'b', thin, from })}`), words, formatLength).message;
  assert.match(said(.2, .331), /^Pad is only 0\.2 mm across its thinnest side: beside Figure a shape needs about 0\.34 mm or more/);
  assert.match(said(20, 33.1), /^Pad is only 20 mm across its thinnest side: beside Figure a shape needs about 34 mm or more/);
  assert.match(said(2, 3.4), /needs about 3\.4 mm or more/);
  assert.equal(softenedNote(undefined, words, length), '');
  assert.equal(softenedNote({ ids: ['a', 'c'], beside: 'b', thin: 2.5 }, words, length),
    ' · Pad and Vent are thin beside Figure (2.5 mm across the thinnest side) and may come out softened: check it in Mesh Master before printing');
  assert.equal(softenedNote({ ids: ['a', 'c', 'd', 'x'], beside: 'y', thin: 2.5 }, words, length),
    ' · Pad and 3 more are thin beside the converted form (2.5 mm across the thinnest side) and may come out softened: check it in Mesh Master before printing');
});
