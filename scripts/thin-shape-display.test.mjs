import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { boxTriangles } from './volume-experiment-fixtures.mjs';

// A small shape against a large converted form (a sphere 2 mm across on the
// side of a 100 x 80 x 60 mm box): the mesh display once kept its last mesh
// and said the form was over its memory budget. Since thin shapes are spared
// (volume.ts volumeJob: 4 steps across instead of 14) the form is meshed,
// with the shape softened. That mesh is a fair picture, measured here, and
// it is never shown silently: the status line names the shape, in the words
// an export uses (thin-shape.ts softenedSaid).
const { prepareVolumeConversion } = await load('volume-conversion');
const { createSDF, normalizeSDF, sdfSeed } = await load('sdf');
const { needsVolumeCPU } = await load('sdf-job');
const { executeSDFJob } = await load('sdf-job-executor');
const { executeVolumeJob } = await load('volume');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const { formatLength } = await load('hollower');
const { softenedSaid, softenedNote } = await load('thin-shape');

const bytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
const rust = (await WebAssembly.instantiate(bytes)).instance.exports;
const nano = createVolumeKernel(await instantiateVolumeKernel(bytes));
const runner = { async run(job) { return needsVolumeCPU(job) ? executeVolumeJob(rust, nano, job) : executeSDFJob(rust, job); } };
const meshing = { resolution: 1, decimation: 0 };

const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(boxTriangles(100, 80, 60), 3));
geometry.computeVertexNormals(); geometry.computeBoundingBox();
const form = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
form.name = 'Large volume'; form.userData = { kind: 'stl' };
const converted = await prepareVolumeConversion(form, [form], meshing, runner, 'convert');
Object.assign(form.userData, { kind: 'sdf-volume', volume: converted.settings, volumeMetrics: converted.metrics, sdf: normalizeSDF({ blend: 0, operation: 'union' }) });
form.updateMatrixWorld();
const sphere = new THREE.Mesh(sdfSeed(), new THREE.MeshBasicMaterial());
sphere.name = 'SDF Sphere 1'; sphere.userData = { kind: 'sdf-sphere', sdf: normalizeSDF({ blend: 0, operation: 'union' }) };
const objects = [form, sphere];
const name = id => objects.find(mesh => mesh.uuid === id)?.name, length = value => formatLength(value, 'mm');
const SAID = 'SDF Sphere 1 is thin beside Large volume (2 mm across its thinnest side) and may come out softened: check it in Mesh Master before printing';

test('the display says which shape its mesh shows softened, once, in the export\'s words', async () => {
  const said = [];
  const sdf = createSDF(rust, objects, message => said.push(message), runner, softened => softenedSaid(softened, name, length));
  sdf.setMeshing(meshing);
  const at = async x => { sphere.position.set(x, 0, 0); sphere.updateMatrixWorld(); await sdf.whenIdle(); sdf.update(); };
  // The world positions of a shape's displayed mesh.
  const points = mesh => {
    const position = sdf.geometry(mesh).getAttribute('position'), result = [], point = new THREE.Vector3();
    for (let i = 0; i < position.count; i++) result.push(point.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld).clone());
    return result;
  };
  try {
    // Apart, each is meshed at its own detail and nothing is said.
    await at(57);
    assert.deepEqual(said, []);
    assert(points(sphere).length > 0 && points(form).length > 0);

    // Against the form's side (the sphere's middle 0.6 mm out of it): meshed, and said.
    await at(50.6);
    assert.deepEqual(said, [`SDF · ${SAID}`]);
    assert(points(sphere).length > 0, 'the sphere keeps a surface of its own');
    // A fair picture: the bump stands as far out as the sphere does, and what
    // stands clear of the form's side lies on the sphere to a few hundredths
    // of its 2 mm (softened where it meets the side, where the worst lies).
    const bump = [...points(sphere), ...points(form)].filter(point => point.x > 50.1);
    const off = bump.map(point => Math.abs(point.distanceTo(sphere.position) - 1));
    const reach = Math.max(...bump.map(point => point.x)), mean = off.reduce((a, b) => a + b, 0) / off.length, worst = Math.max(...off);
    if (process.env.THIN_SHAPE_NUMBERS) console.log({ points: bump.length, reach, mean, worst });
    assert(bump.length > 100, `the bump is meshed (${bump.length} points)`);
    assert(Math.abs(reach - 51.6) < .06, `the bump reaches ${reach}, the sphere 51.6`);
    assert(mean < .02, `mean distance from the sphere ${mean}`);
    assert(worst < .35, `worst distance from the sphere ${worst}`);

    // Moved along the side, the same shape is not named again; taken away and brought back, it is.
    await at(50.7);
    assert.equal(said.length, 1);
    await at(57);
    assert.equal(said.length, 1);
    await at(50.6);
    assert.deepEqual(said, [`SDF · ${SAID}`, `SDF · ${SAID}`]);
    assert(said.every(message => !/budget|Keeping the last successful mesh/.test(message)));
  } finally { sdf.dispose(); }
});

test('the display and the export say it in the same words', () => {
  const softened = { ids: [sphere.uuid], beside: form.uuid, thin: 2 };
  assert.equal(softenedSaid(softened, name, length), SAID);
  assert.equal(softenedNote(softened, name, length), ` · ${SAID}`);
  assert.equal(softenedSaid(undefined, name, length), '');
  assert.equal(softenedNote({ ids: [], beside: form.uuid, thin: 2 }, name, length), '');
});
