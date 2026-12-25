import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { labFile } from './cage-grids.mjs';
import { load } from './load-typescript.mjs';
import { exportedSTL, stlTriangles, printReady, volumeOf } from './slice-export-kit.mjs';
import { wasm } from './slice-kit.mjs';

// A dragged cage can leave sheets in the engine's grid that hold nothing: a point pulled out into a spike
// thinner than a grid step, a fold, branches taken through each other leave skins buried in the clay. The
// engine's values fall to nearly nothing along such a sheet, yet its sign never changes there, so the
// sheet is no surface: the mesher makes nothing of it. Before the true pass left such sheets out
// (cage/true_distance.rs), Esper read them as surface all the same: a ball blended 8 mm off the
// surface below a spike added 78 mm³ of clay, a Shell kept about 250 mm³ of clay round a buried
// skin, and the display could stop on them. The poses are three of a reviewer's random poses (seeds
// 7, 20 and 258), each one control point moved, made as Esper's editor makes a drag's record.
//
// Seen failing, all three tests, on the pass before it left out such sheets (1,526 nodes near zero
// far from any surface on the spike, the ball adding 78.0 mm³, the Shell holding 4,271 mm³ against
// 4,013), and on two wrong cures, each built in a scratch copy: one that only stops the sheets'
// closest points (the values along the sheets kept), and one that only takes the distance read
// between coarse nodes where a value lies well below it (the coarse nodes still measuring to the
// sheets). A third, judging sides by `< 0` so that a buried skin's -0 reads as outside, passes
// here; the Rust test of the pass (cage/true_distance_tests.rs) fails on it.

const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build');
const { newCageMesh } = await load('cage-record');
const { setCageGridMaker, clearCageGrids, cagesSettled, cageBuilt } = await load('cage-volumes');
const { loadCageModule } = await load('cage-module');
const { sdfSeed, NEW_SDF, normalizeSDF, sdfFieldAtAsync } = await load('sdf');
const { needsVolumeCPU } = await load('sdf-job'), { executeSDFJob } = await load('sdf-job-executor'), { executeVolumeJob, executeFieldJob } = await load('volume');
const { instantiateVolumeKernel } = await load('volume-wasi'), { createVolumeKernel } = await load('volume-kernel');
const { NEAR_TEXELS } = await load('volume-texture');
const { defaultVolumeSettings, volumeAllowanceMB } = await load('volume-types');
const builder = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab());
const material = new THREE.MeshMatcapMaterial();

/** A lab cage with one control point moved to `point`, as Esper's editor records a drag (cage-edit.ts). */
function posed(file, id, point) {
  const model = labFile(file), next = { ...model, verts: model.verts.slice(), freeform: true };
  delete next.frozen;
  next.verts[id] = point;
  return next;
}
const SPIKE = posed('review/concave-inset-after.esper', 11, [2.33789808315397, 3.865300554887087, -2.6804112920404393]);
const CROSSED = posed('review/concave-inset-after.esper', 16, [1.2674090256281196, 0.9937045128140598, 1.2674090256281196]);
const BURIED = posed('examples/needle.esper', 16, [-0.9840291332875192, -0.9840291332875192, -1.4015566852539778]);

/**
 * The grid's nodes (or the display's texels) that read under a quarter of a step with no node of the
 * other sign within four nodes (a cube of nine a side), outside and inside, judged by the sign bit as
 * the mesher judges it: values that measure to a sheet, not to the surface.
 */
function sheetNodes({ values, dims: [nx, ny, nz], spacing }) {
  const inside = v => v < 0 || Object.is(v, -0);
  let outside = 0, buried = 0;
  for (let z = 4; z < nz - 4; z++) for (let y = 4; y < ny - 4; y++) for (let x = 4; x < nx - 4; x++) {
    const at = x + nx * (y + ny * z), v = values[at];
    if (!(Math.abs(v) < 0.25 * spacing)) continue;
    const side = inside(v);
    let near = false;
    for (let k = -4; k <= 4 && !near; k++) for (let j = -4; j <= 4 && !near; j++) for (let i = -4; i <= 4; i++) {
      if (inside(values[at + i + nx * (j + ny * k)]) !== side) { near = true; break; }
    }
    if (!near) side ? buried++ : outside++;
  }
  return { outside, buried };
}

test('the true pass measures past a sheet with nothing inside it and leaves the surface as the engine made it', async () => {
  const cage = await loadCageModule({ simd: generated('cage.wasm') }, cageLab());
  for (const [name, model, side] of [['a spike', SPIKE, 'outside'], ['a crossing', CROSSED, 'outside'], ['a buried skin', BURIED, 'buried']]) {
    cage.settle(model);
    const engine = cage.grid(), truer = cage.trueGrid();
    // The engine's own grid has such sheets (so the test has something to find).
    assert.ok(sheetNodes(engine)[side] > 20, `${name}: the engine's grid has ${JSON.stringify(sheetNodes(engine))}`);
    assert.deepEqual(sheetNodes(truer), { outside: 0, buried: 0 }, name);
    // The surface stays: every node keeps its sign, and every node with one of the other sign beside it
    // (any of its 26 neighbours) keeps its value to the bit, so every cell the surface passes through is
    // the engine's.
    const { values, dims: [nx, ny, nz] } = engine, bits = new Uint32Array(values.buffer, values.byteOffset, values.length);
    const trueBits = new Uint32Array(truer.values.buffer, truer.values.byteOffset, truer.values.length);
    let flipped = 0, moved = 0;
    for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      const at = x + nx * (y + ny * z);
      if (bits[at] >>> 31 !== trueBits[at] >>> 31) flipped++;
      if (bits[at] === trueBits[at]) continue;
      let beside = false;
      for (let k = -1; k <= 1 && !beside; k++) for (let j = -1; j <= 1 && !beside; j++) for (let i = -1; i <= 1; i++) {
        const X = x + i, Y = y + j, Z = z + k;
        if (X < 0 || Y < 0 || Z < 0 || X >= nx || Y >= ny || Z >= nz) continue;
        if (bits[X + nx * (Y + ny * Z)] >>> 31 !== bits[at] >>> 31) { beside = true; break; }
      }
      if (beside) moved++;
    }
    assert.equal(flipped, 0, `${name}: values changed sign`);
    assert.equal(moved, 0, `${name}: values beside the surface changed`);
  }
});

const ball = (at, radius, blend) => {
  const mesh = new THREE.Mesh(sdfSeed(), material);
  mesh.userData = { kind: 'sdf-sphere', shading: 'white', parentId: null, sdf: normalizeSDF({ ...NEW_SDF, radius, blend }) };
  mesh.position.fromArray(at); mesh.updateMatrixWorld(); return mesh;
};
const cageOf = (model, blend = 0) => {
  const mesh = newCageMesh(model, material, 'white'); mesh.userData.sdf = normalizeSDF({ ...NEW_SDF, blend }); mesh.updateMatrixWorld(); return mesh;
};
async function clay(objects) {
  assert.deepEqual(await cagesSettled(objects), []);
  const triangles = stlTriangles((await exportedSTL(objects, [], { resolution: 1 })).stl);
  assert.ok(printReady(triangles).passes, printReady(triangles).said);
  return volumeOf(triangles);
}

// It was a 2 mm ball in the first place, against the Cage by itself. For so small a shape the export takes a finer step
// than the Cage's own wherever that fits its memory, and since the engine leaves out the false beads of clay along the spike
// (it is turned inside out: the winding there is nothing or less) the Cage's box is smaller, and it does: the same Cage
// read at half the step holds 27 mm³ more. For a ball this wide the step is the Cage's own, and the two scenes hold the
// same clay to a tenth of a mm³. Seen failing on the pass before it left out such sheets (292 mm³ more on the spike), on
// the two wrong cures named above (255 and 286 mm³ more), and on the engine that still had the beads, which the ball
// blends with (36 mm³ more).
test('a ball blended near a spike thinner than the grid adds no clay to the Cage', async () => {
  clearCageGrids(); setCageGridMaker(builder);
  // A 16 mm ball with a 4 mm Blend, over 7 mm off the Cage's body: where the engine's grid has the spike's sheet, and clear of it.
  const radius = 8, blend = 4, held = at => clay([cageOf(SPIKE, blend), ball(at, radius, blend)]);
  const beside = await held([16, 18.5, -19]), clear = await held([-26, 24, -22]);
  assert.ok(Math.abs(beside - clear) < 2, `the ball on the spike makes ${(beside - clear).toFixed(1)} mm³ more than clear of it, of ${clear.toFixed(0)}`);
});

test('a Cage in a Shell group with a skin buried in it keeps the clay of its own surface converted', async () => {
  clearCageGrids(); setCageGridMaker(builder);
  const shelled = stand => {
    const group = new THREE.Mesh(new THREE.BufferGeometry(), material);
    group.userData = { kind: 'null', shading: 'white', parentId: null, sdf: { operation: 'shell', blend: 0, wall: 1.2 } };
    group.updateMatrixWorld();
    stand.userData.parentId = group.uuid;
    return [group, stand];
  };
  const probe = cageOf(BURIED);
  await cagesSettled([probe]);
  // The Cage's surface as a To SDF mesh at its usual Detail (a 1.2 mm wall is 2.5 of the Cage's steps).
  const built = cageBuilt(probe), surface = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(built.triangles.slice(), 3));
  surface.computeBoundingBox();
  const size = surface.boundingBox.getSize(new THREE.Vector3()), settings = defaultVolumeSettings(Math.max(size.x, size.y, size.z));
  settings.memoryLimitMB = volumeAllowanceMB(built.triangles.length / 9, 0);
  const converted = new THREE.Mesh(surface, material);
  converted.userData = { kind: 'sdf-volume', shading: 'white', parentId: null, volume: settings, sdf: normalizeSDF({ ...NEW_SDF, blend: 0 }) };
  converted.updateMatrixWorld();
  const own = await clay(shelled(converted)), cage = await clay(shelled(cageOf(BURIED)));
  // Measured: 4,018 mm³ against 4,013; 6% more round the buried skin before.
  assert.ok(Math.abs(cage / own - 1) < 0.01, `the Cage's Shell holds ${cage.toFixed(0)} mm³ against ${own.toFixed(0)}`);
});

// The display's near texture of each pose, as the page builds it from the Cage's grid (volume-kernel.ts
// texture), against the mesher's distances at its texels (as the geometry worker answers a field job): the
// display reads what the mesher reads, so it has no sheet to stop on where the mesher makes no surface
// (a ray marched over the display stops where its values come near zero, sign change or not). Measured: the
// texels within two steps of the surface match the mesher's distances to 8 ten-thousandths of a step (their
// half floats), and no sign differs where neither reads zero. Seen failing on the pass before it left out such sheets: the textures held
// 1,527, 1,457 and 79 texels of sheet, the mesher reading the same values there.
test('the display reads the mesher\'s distances from a Cage\'s grid, and so has no sheet to stop on', async () => {
  const kernel = createVolumeKernel(await instantiateVolumeKernel(generated('sphere.wasm')));
  // (As the geometry worker answers: a field job by executeFieldJob, the kernel loaded where the job needs it, sdf-worker.ts.)
  const runner = { async run(job) { return job.field ? executeFieldJob(wasm, needsVolumeCPU(job) ? kernel : undefined, job) : needsVolumeCPU(job) ? executeVolumeJob(wasm, kernel, job) : executeSDFJob(wasm, job); } };
  for (const [name, model] of [['a spike', SPIKE], ['a crossing', CROSSED], ['a buried skin', BURIED]]) {
    clearCageGrids(); setCageGridMaker(builder);
    const cage = cageOf(model);
    assert.deepEqual(await cagesSettled([cage]), []);
    const near = kernel.texture(cageBuilt(cage).grid, NEAR_TEXELS, 2048), [nx, ny, nz] = near.counts, step = near.spacing;
    const values = Float32Array.from(near.texels, bits => THREE.DataUtils.fromHalfFloat(bits) * near.band);
    assert.deepEqual(sheetNodes({ values, dims: near.counts, spacing: step }), { outside: 0, buried: 0 }, name);
    // Every fifth texel within two steps of the surface, where the Cage stands.
    const texels = [], points = [], at = new THREE.Vector3();
    for (let z = 1; z < nz - 1; z++) for (let y = 1; y < ny - 1; y++) for (let x = 1; x < nx - 1; x++) {
      const t = x + nx * (y + ny * z);
      if (t % 5 || !(Math.abs(values[t]) < 2 * step)) continue;
      at.set(near.origin[0] + x * step, near.origin[1] + y * step, near.origin[2] + z * step).applyMatrix4(cage.matrixWorld);
      texels.push(t); points.push(at.x, at.y, at.z);
    }
    const mesher = await sdfFieldAtAsync([cage], [cage], runner)(Float32Array.from(points), 0);
    let worst = 0, signs = 0;
    texels.forEach((t, i) => { worst = Math.max(worst, Math.abs(values[t] - mesher[i])); if (values[t] && mesher[i] && (values[t] < 0) !== (mesher[i] < 0)) signs++; });
    assert.ok(texels.length > 5000 && worst < 2e-3 * step && signs === 0, `${name}: ${texels.length} texels, the farthest ${(worst / step).toExponential(2)} of a step from the mesher's, ${signs} of the other sign`);
  }
});
