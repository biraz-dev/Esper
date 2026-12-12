// Paired timing of far-field distance extension on the shipped Suzanne.
// Run alone: node scripts/volume-extension-report.mjs [rounds] [baseline.wasm]
// Modes run in one process, rotating order every round after warmup:
//   exact  - current kernel, every far-field query exact (exactExtension)
//   capped - current kernel with certified far-field caps (the default)
//   v9     - an optional older NanoVDB build, every query exact
// Output bytes must match across modes in every round. Times are CPU and wall
// milliseconds of complete executeVolumeJob calls; worker transfer, rendering
// and GPU work are excluded, so these are not browser frame times.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cpus } from 'node:os';
import { BufferAttribute, BufferGeometry, Matrix4 } from 'three';
import { load } from './load-typescript.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
execFileSync(process.execPath, ['scripts/build-wasm.mjs'], { cwd: root, stdio: 'pipe' });
const { repairMesh } = await load('mesh-repair');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const { executeVolumeJob } = await load('volume');
const rust = (await WebAssembly.instantiate(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).instance.exports;
const kernel = async bytes => createVolumeKernel(await instantiateVolumeKernel(bytes));
const current = await kernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)));
const baseline = process.argv[3] ? await kernel(readFileSync(process.argv[3])) : undefined;

const bytes = readFileSync(new URL('../src/assets/suzanne.bin', import.meta.url));
const packed = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
const raw = Float32Array.from({ length: packed.length / 2 }, (_, i) => packed[Math.floor(i / 3) * 6 + i % 3]);
const geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(raw, 3));
geometry.center(); geometry.computeBoundingSphere(); geometry.scale(...Array(3).fill(1 / geometry.boundingSphere.radius));
geometry.computeBoundingBox();
const positions = repairMesh({ positions: raw }).positions;
const extent = Math.max(...geometry.boundingBox.max.clone().sub(geometry.boundingBox.min).toArray());
const settings = { voxelSize: extent / 96, previewVoxelSize: extent / 48, exportVoxelSize: extent / 48, bandVoxels: 4, memoryLimitMB: 1024 };
const grid = current.convert(positions, settings);
const suzanne = { id: 'suzanne', kind: 'sdf-volume', matrix: new Matrix4().toArray(), parameters: { blend: .25, operation: 'union' },
  volume: { source: { key: 'report', positions, grid }, fields: [], settings } };
const scenes = {
  // The archived benchmark: a 0.35-scale sphere near Suzanne's side.
  'archived-0.35': x => [suzanne, { id: 'ball', kind: 'sdf-sphere',
    matrix: new Matrix4().makeScale(.35, .35, .35).setPosition(-.7254 + x, 0, 0).toArray(), parameters: { blend: .25, operation: 'union' } }],
  // The default SDF sphere, about Suzanne's size, moving through her.
  'default-sphere': x => [suzanne, { id: 'sphere', kind: 'sdf-sphere',
    matrix: new Matrix4().setPosition(-1 + x * 5, .1, 0).toArray(), parameters: { blend: .25, operation: 'union' } }],
};
const modes = { exact: [current, true], capped: [current, false], ...(baseline ? { v9: [baseline, true] } : {}) };
const rounds = Number(process.argv[2] ?? 8);
const run = (objects, [nano, exactExtension]) => {
  const cpu = process.cpuUsage(), start = performance.now();
  const buffers = executeVolumeJob(rust, nano, { objects, quality: 'preview', settings: { resolution: 1, decimation: 0 }, indexed: true, exactExtension });
  const wall = performance.now() - start, used = process.cpuUsage(cpu);
  const hash = createHash('sha256'); for (const buffer of buffers) { hash.update(buffer.vertices); if (buffer.index) hash.update(buffer.index); }
  return { wall, cpu: (used.user + used.system) / 1000, hash: hash.digest('hex'), metrics: buffers.find(buffer => buffer.volume).volume.metrics };
};
const median = values => { const sorted = [...values].sort((a, b) => a - b), middle = sorted.length >> 1; return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2; };

console.log(JSON.stringify({ node: process.version, cpu: cpus()[0]?.model, execArgv: process.execArgv, rounds, modes: Object.keys(modes) }));
for (const [name, scene] of Object.entries(scenes)) {
  const names = Object.keys(modes), samples = Object.fromEntries(names.map(mode => [mode, []]));
  for (let warm = 0; warm < 2; warm++) for (const mode of names) run(scene(0), modes[mode]);
  for (let round = 0; round < rounds; round++) {
    const objects = scene(round * .01), order = names.map((_, i) => names[(i + round) % names.length]);
    const results = Object.fromEntries(order.map(mode => [mode, run(objects, modes[mode])]));
    if (new Set(names.map(mode => results[mode].hash)).size !== 1) throw new Error(`${name} round ${round}: outputs differ between modes.`);
    for (const mode of names) samples[mode].push(results[mode]);
    console.log(JSON.stringify({ scene: name, round, order, cpuMs: Object.fromEntries(names.map(mode => [mode, +results[mode].cpu.toFixed(1)])),
      cells: results.capped.metrics.cells, capped: results.capped.metrics.extensionCapped, recomputed: results.capped.metrics.extensionRecomputed,
      fallbacks: results.capped.metrics.extensionFallbacks }));
  }
  const summary = { scene: name, summary: true, identicalOutputs: rounds };
  for (const mode of names) Object.assign(summary, { [`${mode}CpuMedian`]: +median(samples[mode].map(r => r.cpu)).toFixed(1), [`${mode}WallMedian`]: +median(samples[mode].map(r => r.wall)).toFixed(1) });
  for (const reference of names.filter(mode => mode !== 'capped')) {
    const ratios = samples.capped.map((result, i) => result.cpu / samples[reference][i].cpu);
    Object.assign(summary, { [`cappedOver_${reference}_median`]: +median(ratios).toFixed(3), [`cappedOver_${reference}_range`]: [+Math.min(...ratios).toFixed(3), +Math.max(...ratios).toFixed(3)] });
  }
  console.log(JSON.stringify(summary));
}
