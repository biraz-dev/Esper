import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Matrix4 } from 'three';
import { load } from './load-typescript.mjs';

// A settled volume job that a drag supersedes is dropped between helper
// rounds (src/sdf-worker.ts asks; src/volume.ts stops). The kernel must stay
// usable: the next job gives exactly what a fresh run gives.
const { repairMesh } = await load('mesh-repair');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const { executeVolumeJob, executeVolumeJobAsync, clearVolumeCaches } = await load('volume');
const { defaultVolumeSettings } = await load('volume-types');
const bytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
const rust = (await WebAssembly.instantiate(bytes)).instance.exports;
const nano = createVolumeKernel(await instantiateVolumeKernel(bytes));
const suzanne = readFileSync(new URL('../src/assets/suzanne.bin', import.meta.url));
const packed = new Float32Array(suzanne.buffer.slice(suzanne.byteOffset, suzanne.byteOffset + suzanne.byteLength));
const positions = repairMesh({ positions: Float32Array.from({ length: packed.length / 2 }, (_, i) => packed[Math.floor(i / 3) * 6 + i % 3]) }).positions;
const settings = { ...defaultVolumeSettings(2.73), voxelSize: 2.73 / 48, previewVoxelSize: 2.73 / 48, exportVoxelSize: 2.73 / 48 };
const job = x => ({ quality: 'preview', indexed: true, settings: { resolution: 1, decimation: 0 }, objects: [
  { id: 's', kind: 'sdf-volume', matrix: new Matrix4().toArray(), parameters: { blend: 0, operation: 'union' }, volume: { source: { key: 'abandon', positions }, fields: [], settings } },
  { id: 'b', kind: 'sdf-sphere', matrix: new Matrix4().makeTranslation(x, 0, 0).toArray(), parameters: { blend: .25, operation: 'union' } }] });
const digest = buffers => buffers.map(buffer => [buffer.id, createHash('sha256').update(buffer.vertices).update(buffer.index ?? new Uint8Array()).digest('hex')]);
// Helpers that do the work inline, as the SDF worker does when none can start.
const rounds = [];
const helpers = {
  async mesh(jobs) { rounds.push('chunks'); return jobs.map(chunk => nano.meshChunk(chunk)); },
  async convert(request) { rounds.push('convert'); return nano.convert(request.positions, request.settings, request.external); },
  async field(request, warm, abandoned = () => false) {
    rounds.push('field');
    if (abandoned()) throw Object.assign(new Error('Superseded SDF rebuild'), { name: 'AbortError' });
    return [{ subset: request.fine, part: nano.fieldPart(request.plan, request.keys, request.available, request.fine) }];
  },
};

test('an abandoned settled job stops at a pause and leaves the kernel as good as new', async () => {
  clearVolumeCaches();
  const expected = digest(executeVolumeJob(rust, nano, job(1.1)));
  clearVolumeCaches();
  let asked = 0;
  await assert.rejects(executeVolumeJobAsync(rust, nano, job(1.3), helpers, () => ++asked > 0), { name: 'AbortError' });
  assert(rounds.length >= 1 && asked >= 1, 'The job paused for a helper round and was asked.');
  rounds.length = 0;
  assert.deepEqual(digest(await executeVolumeJobAsync(rust, nano, job(1.1), helpers)), expected);
  assert(rounds.includes('chunks'), 'The next job ran to the end.');
});
