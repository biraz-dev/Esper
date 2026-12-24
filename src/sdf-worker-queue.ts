import type { SDFBuffer } from './sdf-buffers';
import type { SDFJob, SDFRunner } from './sdf-job';
import { createSourceSender } from './kept-sources';
import { noRoom, workerFailure } from './worker-stop';

// (`memory`: the worker's word that memory ran out, beside its own words for the failure: worker-stop.ts.)
type Response = { type: 'ready' } | { type: 'result'; id: number; buffers: SDFBuffer[] } | { type: 'error'; id: number | null; error: string; memory?: boolean }
  | { type: 'progress'; id: number; done: number; total: number };
type WorkerLike = Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror' | 'onmessageerror'>;
type Pending = { id: number; key: string; job: SDFJob; resolve: (result: SDFBuffer[]) => void; reject: (error: Error) => void; progress?: (done: number, total: number) => void };
// What a superseded job fails with, here and in the worker (volume.ts, chunk-helpers.ts).
const SUPERSEDED = 'Superseded SDF rebuild';
const aborted = () => Object.assign(new Error(SUPERSEDED), { name: 'AbortError' });

// At most one active job and one latest queued job per group. Superseded
// edits reject immediately, but let active work finish to keep Wasm and volume
// caches warm. Explicit cancellation still terminates unwanted CPU work.
// `helpers`: the helper count each job asks the worker for (null: its default).
export function createSDFWorkerQueue(bytes: Uint8Array, factory: () => WorkerLike, onComplete: () => void,
  helpers: () => number | null = () => null, store: () => boolean = () => false): SDFRunner {
  let worker: WorkerLike | null = null, ready = false, active: Pending | null = null, serial = 0, epoch = 0, disposed = false;
  // The job the worker was last asked to drop (an `abandon`).
  let abandoned = 0;
  const queue = new Map<string, Pending>();
  // Converted meshes' triangles and grids go to a worker once; later jobs
  // name them (kept-sources.ts). A new worker holds none.
  const sources = createSourceSender();
  function stop() { epoch++; worker?.terminate(); worker = null; ready = false; sources.reset(); }
  // (`unavailable`: a worker that could not start stands for a browser without workers, where the page does the work
  // itself from then on: sdf-compatible-runner.ts.)
  function failed(error: Error, unavailable = !ready) {
    if (unavailable) Object.assign(error, { workerUnavailable: true });
    active?.reject(error); active = null;
    for (const pending of queue.values()) pending.reject(error);
    queue.clear(); stop(); onComplete();
  }
  function pump() {
    if (disposed || active || !queue.size) return;
    if (!worker) { begin(); return; }
    if (!ready) return;
    const pending = queue.values().next().value!; queue.delete(pending.key); active = pending;
    try {
      const { job, drop } = sources.send(pending.job);
      // (`store`: whether the worker may keep and read back converted meshes' grids, grid-store.ts.)
      worker.postMessage({ type: 'mesh', id: pending.id, job, helpers: helpers(), ...(drop.length ? { drop } : {}), ...(store() ? { store: true } : {}) });
    } catch (error) { failed(error instanceof Error ? error : new Error(String(error))); }
  }
  // The worker, started where there is none: it says when it is ready, and the queue goes on then.
  function begin() {
    if (disposed || worker) return;
    {
      // The copy of the module that the worker is sent, made before the worker: without room for it in the browser no
      // worker is started, the jobs that wait fail as out of memory (the browser's own failure: worker-stop.ts), and
      // the next job tries again. That is no browser without workers either. (Made after the worker and outside any
      // try, its failure left a worker never started, and every later job waiting behind it.)
      let source: ArrayBuffer;
      try { source = bytes.slice().buffer; } catch (error) { failed(error instanceof Error ? error : new Error(String(error)), !noRoom(error)); return; }
      try { worker = factory(); } catch (error) { failed(error instanceof Error ? error : new Error(String(error))); return; }
      const current = epoch;
      worker.onmessage = event => {
        if (current !== epoch) return;
        const response = event.data as Response | null;
        // Structured cloning can succeed for an invalid protocol envelope, so
        // messageerror alone cannot prevent an active request from hanging.
        const validID = (id: unknown) => Number.isSafeInteger(id) && (id as number) > 0;
        if (!response || typeof response !== 'object' || !(
          response.type === 'ready' ||
          (response.type === 'result' && validID(response.id) && Array.isArray(response.buffers)) ||
          (response.type === 'error' && (response.id === null || validID(response.id)) && typeof response.error === 'string') ||
          (response.type === 'progress' && validID(response.id) && Number.isFinite(response.done) && Number.isFinite(response.total))
        )) {
          failed(new Error('Invalid SDF worker response')); return;
        }
        if (response.type === 'ready') { ready = true; pump(); return; }
        // (How far the active job has gone: told to whoever asked, and nothing else changes.)
        if (response.type === 'progress') { if (active && response.id === active.id) active.progress?.(response.done, response.total); return; }
        if (response.type === 'error' && response.id === null) {
          // A worker for whose module the browser had no room has said so (worker-stop.ts). That is no browser without
          // workers: the page would have no room for its own copy of the module either, and kept that failure for
          // every later job. Its jobs fail as out of memory, and the next job starts another worker.
          failed(workerFailure(response), !ready && response.memory !== true); return;
        }
        // After a failed job the next sends every source again, whatever the
        // worker still holds. A job it dropped because it was asked to has not
        // failed: the worker took its sources in before it began, and keeps
        // them, so the drag that follows need not send them again.
        if (response.type === 'error' && !(response.id === abandoned && response.error === SUPERSEDED)) sources.reset();
        if (!active || response.id !== active.id) return;
        if (response.type === 'error') active.reject(workerFailure(response)); else active.resolve(response.buffers);
        active = null; pump(); onComplete();
      };
      worker.onmessageerror = () => {
        if (current !== epoch) return;
        failed(new Error('Unable to decode SDF worker response'));
      };
      worker.onerror = event => {
        if (current !== epoch) return;
        event.preventDefault();
        failed(new Error(event.message || 'SDF worker failed'));
      };
      try { worker.postMessage({ type: 'init', bytes: source }, [source]); }
      catch (error) { failed(error instanceof Error ? error : new Error(String(error))); }
    }
  }
  function cancel(key: string) {
    const queued = queue.get(key); if (queued) { queued.reject(aborted()); queue.delete(key); }
    if (active?.key === key) { active.reject(aborted()); active = null; stop(); }
    pump();
  }
  return {
    run(job, key, progress) {
      if (disposed) return Promise.reject(new Error('SDF worker has been disposed'));
      const queued = queue.get(key);
      if (queued) queued.reject(aborted());
      // Map.set preserves the waiting group's position when its edit changes.
      // Do not restart a worker on every pointer event. Its obsolete result
      // resolves an already rejected promise and cannot reach the viewport.
      if (active?.key === key) {
        active.reject(aborted());
        // A drag that starts while the last release's settled result is still
        // being made would wait for it. Ask the worker to drop that job at its
        // next pause instead; its caches stay warm. Previews are never dropped
        // this way, or a fast drag would never finish one.
        if (job.interactive && !active.job.interactive && ready && abandoned !== active.id) {
          try { worker?.postMessage({ type: 'abandon', id: active.id }); abandoned = active.id; } catch { /* The result is ignored anyway. */ }
        }
      }
      const result = new Promise<SDFBuffer[]>((resolve, reject) => queue.set(key, { id: ++serial, key, job, resolve, reject, ...(progress ? { progress } : {}) }));
      pump(); return result;
    },
    cancel,
    // (Ahead of a job that is on its way, as when a project file has just been chosen: the worker takes a
    // quarter of a second to start, which the job then does not wait for.)
    warm: begin,
    drop(key) { const queued = queue.get(key); if (queued) { queued.reject(aborted()); queue.delete(key); } },
    abandon(key) {
      const queued = queue.get(key); if (queued) { queued.reject(aborted()); queue.delete(key); }
      // (The worker answers the dropped job as superseded; the queue goes on then.)
      if (active?.key === key && ready && abandoned !== active.id) {
        active.reject(aborted());
        try { worker?.postMessage({ type: 'abandon', id: active.id }); abandoned = active.id; } catch { /* Its result is ignored anyway. */ }
      }
    },
    dispose() {
      disposed = true; active?.reject(aborted()); active = null;
      for (const pending of queue.values()) pending.reject(aborted()); queue.clear(); stop();
    },
  };
}
