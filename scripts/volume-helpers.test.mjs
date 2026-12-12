import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { BufferAttribute, BufferGeometry, Matrix4 } from 'three';
import { load } from './load-typescript.mjs';

// Volume jobs can hand chunk meshing and field combining to helper workers,
// each with its own instance of the Rust module (src/chunk-helpers.ts). The
// helpers here are plain instances in this thread; the output must equal the
// sequential path byte for byte.
const { repairMesh } = await load('mesh-repair');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel, meshChunk, addVolumeAs, fieldPart, convertParts } = await load('volume-kernel');
const { executeVolumeJob, executeVolumeJobAsync, clearVolumeCaches } = await load('volume');
const bytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
const rust = (await WebAssembly.instantiate(bytes)).instance.exports;
const nano = createVolumeKernel(await instantiateVolumeKernel(bytes));
const instances = await Promise.all([0, 1].map(async () => (await WebAssembly.instantiate(bytes)).instance.exports));

const suzanne = readFileSync(new URL('../src/assets/suzanne.bin', import.meta.url));
const packed = new Float32Array(suzanne.buffer.slice(suzanne.byteOffset, suzanne.byteOffset + suzanne.byteLength));
const raw = Float32Array.from({ length: packed.length / 2 }, (_, i) => packed[Math.floor(i / 3) * 6 + i % 3]);
const geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(raw, 3));
geometry.center(); geometry.computeBoundingSphere(); geometry.scale(...Array(3).fill(1 / geometry.boundingSphere.radius));
geometry.computeBoundingBox();
const positions = repairMesh({ positions: raw }).positions;
const extent = Math.max(...geometry.boundingBox.max.clone().sub(geometry.boundingBox.min).toArray());
const settings = { voxelSize: extent / 96, previewVoxelSize: extent / 48, exportVoxelSize: extent / 48, bandVoxels: 4, memoryLimitMB: 1024 };
const grid = nano.convert(positions, settings, true);
const fieldData = translation => ({ radius: 1.2, strength: .6, translation: [translation, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
const volume = (id, matrix = new Matrix4(), fields = []) => ({ id, kind: 'sdf-volume', matrix: matrix.toArray(), parameters: { blend: .25, operation: 'union' },
  volume: { source: { key: 'helpers-suzanne', positions, grid }, fields, settings } });
// A source not converted yet: the job converts it (on the helpers too, with them).
const fresh = (id, matrix = new Matrix4()) => ({ ...volume(id, matrix), volume: { source: { key: 'helpers-fresh', positions }, fields: [], settings } });
const primitive = (id, kind, matrix, parameters = {}) => ({ id, kind, matrix: matrix.toArray(), parameters: { blend: .25, operation: 'union', ...parameters } });
const at = (x, y, z, s) => new Matrix4().makeScale(s, s, s).setPosition(x, y, z);
const digest = buffers => buffers.map(buffer => [buffer.id, createHash('sha256').update(buffer.vertices).update(buffer.index ?? new Uint8Array()).digest('hex')]);

// Helpers that split every request three ways: this instance and two others.
function helpers() {
  const sent = instances.map(() => new Map());
  let fieldRequests = 0, chunkRequests = 0, convertRequests = 0;
  return {
    get counts() { return { fieldRequests, chunkRequests, convertRequests }; },
    async convert(request) {
      convertRequests++;
      // Twelve runs dealt in turn to the three instances, joined in another order.
      const parts = [nano.convertParts(request, 0, 3, 12), ...instances.map((instance, h) => convertParts(instance, request, h + 1, 3, 12))];
      return nano.joinConversion(parts.reverse(), request.settings);
    },
    async mesh(jobs) {
      chunkRequests++;
      return jobs.map((job, i) => i % 3 === 0 ? nano.meshChunk(job) : meshChunk(instances[i % 3 - 1], job));
    },
    async field({ fine, plan, keys, available, volumes }) {
      fieldRequests++;
      const pieces = [];
      for (let p = 0; p < 3; p++) {
        const subset = fine.filter((_, j) => j % 3 === p);
        if (!subset.length) continue;
        if (p === 0) { pieces.push({ subset, part: nano.fieldPart(plan, keys, available, subset) }); continue; }
        const instance = instances[p - 1];
        for (const v of volumes) if (sent[p - 1].get(v.id) !== v.grid) { addVolumeAs(instance, v.id, v.grid, v.triangles, v.external); sent[p - 1].set(v.id, v.grid); }
        pieces.push({ subset, part: fieldPart(instance, plan, keys, available, subset) });
      }
      return pieces;
    },
  };
}

const scenes = {
  'sphere drag': k => [volume('suzanne'), primitive('ball', 'sdf-sphere', at(-.95 + k * .03, .1, 0, .35))],
  'subtract': k => [volume('suzanne'), primitive('cut', 'sdf-sphere', at(.25 + k * .01, .17, .62, .15), { operation: 'subtract', blend: .1 })],
  'primitives': k => [volume('suzanne'), primitive('torus', 'sdf-torus', at(.6, -.3 + k * .02, 0, .5), { majorRadius: .7, tubeRadius: .25 }),
    primitive('cube', 'sdf-cube', at(0, -.8, k * .02, .5), { width: 1, height: .5, depth: 1, bevel: .1 })],
  'two volumes': k => [volume('suzanne'), volume('second', at(.9 + k * .02, .2, 0, .8))],
  'field deformed': k => [volume('suzanne', new Matrix4(), [{ id: 'f', matrix: new Matrix4().toArray(), data: fieldData(.1 + k * .02) }]),
    primitive('ball', 'sdf-sphere', at(-.9, .1, 0, .3))],
  'source converted': k => [fresh('suzanne', at(k * .02, 0, 0, 1)), primitive('ball', 'sdf-sphere', at(-.95, .1, 0, .35))],
};

test('a mesh converted in parts on several instances is the grid one instance converts', () => {
  for (const external of [false, true]) for (const band of [4, 10]) {
    const request = { positions, settings: { ...settings, bandVoxels: band }, external };
    const whole = nano.convert(positions, request.settings, external);
    for (const runs of [3, 12, 500]) {
      const parts = [convertParts(instances[1], request, 2, 3, runs), nano.convertParts(request, 0, 3, runs), convertParts(instances[0], request, 1, 3, runs)];
      assert(Buffer.from(nano.joinConversion(parts, request.settings)).equals(Buffer.from(whole)), `external ${external}, band ${band}, ${runs} runs`);
    }
    // A part left out is refused.
    assert.throws(() => nano.joinConversion([nano.convertParts(request, 0, 3, 12)], request.settings), /block columns/);
  }
});

test('helper instances mesh chunks and combine field samples with byte-identical output', async () => {
  const split = helpers();
  let compared = 0, refused = 0;
  for (const [name, scene] of Object.entries(scenes)) {
    for (const extra of [{}, { interactive: 1.5 }, { quality: 'export' }, { settings: { resolution: 1, decimation: .5 } }]) {
      clearVolumeCaches();
      for (let k = 0; k < 3; k++) {
        const job = { objects: scene(k), quality: 'preview', settings: { resolution: 1, decimation: 0 }, indexed: true, ...extra };
        // A budget refusal must be the same refusal either way.
        const outcome = async run => { try { return digest(await run()); } catch (error) { return `refused: ${error.message}`; } };
        // Helpers first: the sequential run would otherwise leave every chunk cached.
        const helped = await outcome(() => executeVolumeJobAsync(rust, nano, job, split));
        const sequential = await outcome(() => executeVolumeJob(rust, nano, job));
        assert.deepEqual(helped, sequential, `${name} ${JSON.stringify(extra)} pose ${k}`);
        compared++; if (typeof sequential === 'string') refused++;
      }
    }
  }
  assert(split.counts.fieldRequests > 0 && split.counts.chunkRequests > 0 && split.counts.convertRequests > 0, JSON.stringify(split.counts));
  assert(compared > refused * 4, `${refused} of ${compared} cases were refused`);
});

test('a warm-up job leaves results unchanged', async () => {
  const split = helpers();
  clearVolumeCaches();
  const job = k => ({ objects: scenes['sphere drag'](k), quality: 'preview', settings: { resolution: 1, decimation: 0 }, indexed: true, interactive: 1.5 });
  const cold = digest(executeVolumeJob(rust, nano, job(1)));
  clearVolumeCaches();
  await executeVolumeJobAsync(rust, nano, { ...job(0), warm: true }, split);
  assert.deepEqual(digest(await executeVolumeJobAsync(rust, nano, job(1), split)), cold);
});
