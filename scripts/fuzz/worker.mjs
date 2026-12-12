// A worker for scripts/fuzz/kernels.mjs: runs each job on the real Rust
// module and, after it, two known jobs whose output must not change (a
// change means the job left the module's state corrupted).
import { parentPort } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const ROOT = new URL('../../', import.meta.url);
const { load } = await import(new URL('scripts/load-typescript.mjs', ROOT));
const { executeSDFJob } = await load('sdf-job-executor');
const { repairMesh } = await load('mesh-repair');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const { executeVolumeJob } = await load('volume');
const bytes = readFileSync(new URL('src/generated/sphere.wasm', ROOT));
const rust = (await WebAssembly.instantiate(bytes)).instance.exports;
const nano = createVolumeKernel(await instantiateVolumeKernel(bytes));
const suz = readFileSync(new URL('src/assets/suzanne.bin', ROOT));
const packed = new Float32Array(suz.buffer.slice(suz.byteOffset, suz.byteOffset + suz.byteLength));
const raw = Float32Array.from({ length: packed.length / 2 }, (_, i) => packed[Math.floor(i / 3) * 6 + i % 3]);
const suzanne = repairMesh({ positions: raw }).positions;
const hash = out => createHash('sha256').update(Buffer.concat(out.flatMap(b => [Buffer.from(b.id), Buffer.from(b.vertices.buffer, b.vertices.byteOffset, b.vertices.byteLength)]))).digest('hex').slice(0, 12);
const I = [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
const canaryJobs = {
  sdf: { objects: [{ id: 'c', kind: 'sdf-sphere', matrix: I, parameters: { blend: .2, operation: 'union' } },
    { id: 'd', kind: 'sdf-cube', matrix: [1,0,0,0,0,1,0,0,0,0,1,0,.6,0,0,1], parameters: { blend: .2, operation: 'union' } }], settings: { resolution: 1, decimation: 0 }, indexed: true },
  volume: { objects: [{ id: 'v', kind: 'sdf-volume', matrix: I, parameters: { blend: .25, operation: 'union' }, volume: { source: { key: 'canary', positions: suzanne }, fields: [],
    settings: { voxelSize: 2/96, previewVoxelSize: 2/48, exportVoxelSize: 2/96, bandVoxels: 4, memoryLimitMB: 1024 } } },
    { id: 'b', kind: 'sdf-sphere', matrix: [.4,0,0,0,0,.4,0,0,0,0,.4,0,-.9,.1,0,1], parameters: { blend: .25, operation: 'union' } }], quality: 'preview', settings: { resolution: 1, decimation: 0 }, indexed: true },
};
const run = job => job.objects.some(o => o.kind === 'sdf-volume' || o.deformation?.length) ? executeVolumeJob(rust, nano, job) : executeSDFJob(rust, job);
const canary = () => { const r = {}; for (const [k, j] of Object.entries(canaryJobs)) { try { r[k] = hash(run(j)); } catch (e) { r[k] = 'ERR ' + e.message.slice(0, 80); } } return r; };
const baseline = canary();
parentPort.postMessage({ baseline });
let cur = -1; console.error = (...a) => process.stdout.write(`CONSOLE #${cur} ${String(a[0]).slice(0, 90)}\n`);
parentPort.on('message', ({ job, n }) => { cur = n;
  if (job.useSuzanne) for (const o of job.objects) if (o.volume?.source.positions === 'SUZ') o.volume.source.positions = suzanne;
  const t = performance.now(); let outcome;
  try { const out = run(job); const bad = out.some(b => [...b.vertices].some(v => !Number.isFinite(v))); outcome = bad ? 'NONFINITE-OUTPUT' : 'ok'; }
  catch (e) { outcome = (e instanceof WebAssembly.RuntimeError ? 'TRAP ' : 'threw ') + String(e.message).slice(0, 100); }
  const ms = performance.now() - t, after = canary();
  const poisoned = JSON.stringify(after) !== JSON.stringify(baseline);
  parentPort.postMessage({ n, outcome, ms, poisoned: poisoned ? after : null });
});
