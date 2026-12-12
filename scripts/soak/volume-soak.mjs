// A long session of volume jobs in Node, as the SDF worker runs them: rounds
// of drags (small and Suzanne-sized spheres, a Field, a deformed primitive),
// rigid moves, two volumes, an export, analytic shapes and a re-conversion at
// a new voxel size. After each round it prints the modules' memory, the
// distance kernel's caches (registered volumes, operand regions, meshed
// chunks, internal-triangle masks, last BVH), its live heap and each part's
// time. Memory should level off and times stay flat.
// Usage: npm run soak -- [rounds=20]
//   LIGHT=1   only a re-conversion and a short drag per round (fast)
//   UNIQUE=1  never repeat a voxel size (the hardest case for the caches)
//   NORECONVERT=1  no re-conversions
import { readFileSync } from 'node:fs';
import { Matrix4 } from 'three';
const ROOT = new URL('../../', import.meta.url);
const { load } = await import(new URL('scripts/load-typescript.mjs', ROOT));
const { repairMesh } = await load('mesh-repair');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const { executeVolumeJob } = await load('volume');
const { executeSDFJob } = await load('sdf-job-executor');
const bytes = readFileSync(new URL('src/generated/sphere.wasm', ROOT));
const rust = (await WebAssembly.instantiate(bytes)).instance.exports;
const nanoRaw = await instantiateVolumeKernel(bytes), nano = createVolumeKernel(nanoRaw);
const suz = readFileSync(new URL('src/assets/suzanne.bin', ROOT));
const packed = new Float32Array(suz.buffer.slice(suz.byteOffset, suz.byteOffset + suz.byteLength));
const raw = Float32Array.from({ length: packed.length / 2 }, (_, i) => packed[Math.floor(i / 3) * 6 + i % 3]);
const positions = repairMesh({ positions: raw }).positions;
const ROUNDS = +process.argv[2] || 20;
const settings = v => ({ voxelSize: v, previewVoxelSize: 2 * v, exportVoxelSize: v, bandVoxels: 4, memoryLimitMB: 1024 });
const vol = (id, m = new Matrix4(), fields = [], v = 2 / 96, key = 'suz') => ({ id, kind: 'sdf-volume', matrix: m.toArray(), parameters: { blend: .25, operation: 'union' },
  volume: { source: { key, positions }, fields, settings: settings(v) } });
const prim = (id, kind, m, p = {}) => ({ id, kind, matrix: m.toArray(), parameters: { blend: .25, operation: 'union', ...p } });
const at = (x, y, z, s) => new Matrix4().makeScale(s, s, s).setPosition(x, y, z);
const field = t => ({ id: 'f', matrix: new Matrix4().toArray(), data: { radius: 1.2, strength: .6, translation: [t, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } });
// Source grids come back from the worker and are reused by later jobs, as in the app.
const grids = new Map();
function run(job) {
  job = structuredClone(job);
  for (const o of job.objects) if (o.volume) { const g = grids.get(o.volume.source.key + JSON.stringify(o.volume.settings)); if (g) o.volume.source.grid = g; }
  const out = job.objects.some(o => o.volume || o.deformation?.length) ? executeVolumeJob(rust, nano, job) : executeSDFJob(rust, job);
  for (const b of out) if (b.volume) for (const o of job.objects) if (o.id === b.id && o.volume) {
    // The app keeps one grid per object: forget this source's earlier ones.
    for (const k of grids.keys()) if (k.startsWith(o.volume.source.key + '{')) grids.delete(k);
    grids.set(o.volume.source.key + JSON.stringify(o.volume.settings), structuredClone(b.volume.source.grid));
  }
  return out;
}
const base = { quality: 'preview', settings: { resolution: 1, decimation: 0 }, indexed: true };
function round(r) {
  const t0 = performance.now(), times = {};
  const time = (name, f) => { const t = performance.now(); try { f(); } catch (e) { times[name + '!'] = e.message.slice(0, 40); } times[name] = (times[name] ?? 0) + performance.now() - t; };
  if (process.env.LIGHT) time('reconvert', () => run({ ...base, objects: [vol('s', new Matrix4(), [], 2 / (50 + r * .37), 'suz')] }));
  time('smallDrag', () => { for (let k = 0; k < 10; k++) run({ ...base, interactive: k < 9 ? 2 : undefined, objects: [vol('s'), prim('b', 'sdf-sphere', at(-.95 + k * .02, .1, 0, .35))] }); });
  if (process.env.LIGHT) return { ms: performance.now() - t0, times };
  time('bigDrag', () => { for (let k = 0; k < 6; k++) run({ ...base, interactive: k < 5 ? 2 : undefined, objects: [vol('s'), prim('b', 'sdf-sphere', at(-1.1 + k * .03, .1, 0, 1))] }); });
  time('fieldDrag', () => { for (let k = 0; k < 5; k++) run({ ...base, interactive: k < 4 ? 2 : undefined, objects: [vol('s', new Matrix4(), [field(.1 + k * .03)]), prim('b', 'sdf-sphere', at(-.9, .1, 0, .3))] }); });
  time('rigid', () => { for (let k = 0; k < 6; k++) run({ ...base, objects: [vol('s', new Matrix4().makeRotationY(k * .1).setPosition(k * .05, 0, 0))] }); });
  // A new voxel size each round: a fresh conversion and a new source grid.
  if (!process.env.NORECONVERT) time('reconvert', () => run({ ...base, objects: [vol('s', new Matrix4(), [], 2 / (process.env.UNIQUE ? 50 + r * .37 : 60 + (r % 30)), 'suz')] }));
  time('deformed', () => { for (let k = 0; k < 4; k++) run({ ...base, interactive: k < 3 ? 2 : undefined, objects: [vol('s'), { ...prim('d', 'sdf-sphere', at(-.9, .1, 0, .4)), deformation: [{ id: 'fd', kind: 'field', matrix: new Matrix4().toArray(), data: field(k * .05).data }] }] }); });
  time('twoVolumes', () => { for (let k = 0; k < 3; k++) run({ ...base, objects: [vol('s'), vol('t', at(.9 + k * .03, .2, 0, .8))] }); });
  time('export', () => run({ ...base, quality: 'export', objects: [vol('s'), prim('b', 'sdf-sphere', at(-.9, .1, 0, .4))] }));
  time('analytic', () => { for (let k = 0; k < 10; k++) run({ ...base, objects: [prim('a', 'sdf-cube', at(0, 0, 0, 1), { bevel: .1 }), prim('c', 'sdf-torus', at(.5 + k * .02, 0, 0, .6))] }); });
  return { ms: performance.now() - t0, times };
}
const mb = n => (n / 1048576).toFixed(1);
function caches() { const p = nanoRaw.nv_alloc(40); nanoRaw.nv_cache_bytes(p); const v = Array.from(new Float64Array(nanoRaw.memory.buffer, p, 5)); nanoRaw.nv_free(p, 40);
  return ['vol', 'opr', 'chk', 'shl', 'bvh'].map((k, i) => `${k} ${mb(v[i])}`).join(' '); }
for (let r = 0; r < ROUNDS; r++) {
  const { ms, times } = round(r);
  if (global.gc) global.gc();
  const errs = Object.entries(times).filter(([k]) => k.endsWith('!'));
  console.log(`round ${String(r).padStart(2)} ${ms.toFixed(0).padStart(6)}ms | rust mem ${mb(rust.memory.buffer.byteLength)} live ${mb(rust.esper_heap_bytes())} | kernel mem ${mb(nanoRaw.memory?.buffer.byteLength ?? 0)} [${caches()}] live ${mb(nanoRaw.esper_heap_bytes?.() ?? 0)} | js heap ${mb(process.memoryUsage().heapUsed)} buffers ${mb(process.memoryUsage().arrayBuffers - rust.memory.buffer.byteLength - nanoRaw.memory.buffer.byteLength)} | ${Object.entries(times).filter(([k]) => !k.endsWith('!')).map(([k, v]) => `${k} ${v.toFixed(0)}`).join(' ')}${errs.length ? ' ERR ' + JSON.stringify(errs) : ''}`);
}
