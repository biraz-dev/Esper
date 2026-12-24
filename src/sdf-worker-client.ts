import SDFWorker from './sdf-worker?worker&inline';
import { createSDFWorkerQueue } from './sdf-worker-queue';
import { compatibleSDFRunner } from './sdf-compatible-runner';
import { executeSDFJob } from './sdf-job-executor';
import { instantiateVolumeKernel } from './volume-wasi';
import { createVolumeKernel, type VolumeCPU } from './volume-kernel';
import { executeFieldJob, executeVolumeJob, type VolumeMesherWasm } from './volume';
import { setGeometryCore } from './geometry-core';
import type { SDFJob, SDFRunner } from './sdf-job';
import { needsVolumeCPU } from './sdf-job';
import type { SDFWasm } from './sdf';

const hasVolume = needsVolumeCPU;
const aborted = () => Object.assign(new Error('Superseded SDF rebuild'), { name: 'AbortError' });

// `helpers`: how many helper workers the worker meshes with (null: its default).
// `store`: whether it keeps converted meshes' grids in this browser (grid-store.ts).
export function createSDFWorker(bytes: Uint8Array, onComplete: () => void, onFallback: (message: string) => void = message => console.warn(message),
  helpers: () => number | null = () => null, store: () => boolean = () => false): SDFRunner {
  let wasm: Promise<SDFWasm> | undefined, nano: Promise<VolumeCPU> | undefined;
  let disposed = false, warnedFallback = false, serial = 0;
  const versions = new Map<string, number>();
  const guards = new WeakMap<SDFJob, { key: string; version: number }>();
  function checkCurrent(job: SDFJob) {
    const guard = guards.get(job);
    if (disposed || (guard && versions.get(guard.key) !== guard.version)) throw aborted();
  }
  const worker = createSDFWorkerQueue(bytes, () => new SDFWorker(), onComplete, helpers, store);
  const runner = compatibleSDFRunner(worker, async job => {
    checkCurrent(job);
    // Matrix's checks take seconds: on this thread they would freeze the page.
    if (job.matrix) throw new Error('Matrix needs background workers, which this browser does not allow here');
    if (!warnedFallback) {
      warnedFallback = true;
      onFallback('Background workers are unavailable. CPU geometry processing may pause the interface in this viewer.');
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    checkCurrent(job);
    // (A copy that could not be made is forgotten, as the kernel's is below, and the next job tries again: kept in the
    // copy's place, the failure of a browser without room failed every later job until the page was loaded again.)
    wasm ??= WebAssembly.instantiate(bytes.slice()).then(result => { setGeometryCore(result.instance.exports); return result.instance.exports as unknown as SDFWasm; })
      .catch(error => { wasm = undefined; throw error; });
    const rust = await wasm; checkCurrent(job);
    if (!hasVolume(job)) return job.field ? executeFieldJob(rust as unknown as VolumeMesherWasm, undefined, job) : executeSDFJob(rust, job);
    nano ??= instantiateVolumeKernel(bytes).then(createVolumeKernel).catch(error => { nano = undefined; throw error; });
    const cpu = await nano; checkCurrent(job);
    try { return job.field ? executeFieldJob(rust as unknown as VolumeMesherWasm, cpu, job) : executeVolumeJob(rust as unknown as VolumeMesherWasm, cpu, job); }
    catch (error) { nano = undefined; throw error; }
  }, onComplete);

  function invalidate(key: string) { versions.delete(key); }
  function cancel(key: string) { invalidate(key); runner.cancel?.(key); }
  return {
    async run(job, key, progress) {
      if (disposed) throw aborted();
      invalidate(key);
      const version = ++serial; versions.set(key, version);
      let dispatched = false;
      try {
        if (disposed || versions.get(key) !== version) throw aborted();
        job = { ...job }; guards.set(job, { key, version });
        dispatched = true;
        const result = await runner.run(job, key, progress);
        checkCurrent(job); return result;
      } finally {
        if (versions.get(key) === version) versions.delete(key);
        if (!dispatched && !disposed) onComplete();
      }
    },
    cancel,
    warm() { if (!disposed) runner.warm?.(); },
    drop(key: string) { invalidate(key); runner.drop?.(key); },
    abandon(key: string) { invalidate(key); runner.abandon?.(key); },
    dispose() {
      disposed = true; versions.clear(); runner.dispose?.();
    },
  };
}
