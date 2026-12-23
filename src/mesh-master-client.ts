import MasterWorker from './mesh-master-worker?worker&inline';
import type { MasterRequest } from './mesh-master-worker';
import type { PrintReport } from './print-check';
import { workerFailure } from './worker-stop';

/** What preparing found: the input's check, then every step's triangle count and error. */
export type MasterPrepared = {
  type: 'prepared'; input: PrintReport;
  counts: Uint32Array; errors: Float32Array; base: number; unfixed: number; tangled: number; tolerance: number;
};
/** The input could not be decimated: why, and its check. */
export type MasterRefused = { type: 'refused'; input: PrintReport; reason: string };
export type MasterMesh = { step: number; positions: Float32Array; index: Uint32Array };

type Reply = { id: number } & (MasterPrepared | MasterRefused | ({ type: 'mesh' } & MasterMesh)
  | { type: 'check'; step: number; report: PrintReport } | { type: 'released' } | { type: 'error'; error: string; stopped?: boolean });
const cancelled = () => Object.assign(new Error('Mesh Master cancelled'), { name: 'AbortError' });
// A request as the client sends it: without the id it is given.
type Unnumbered<T> = T extends unknown ? Omit<T, 'id'> : never;

/** Mesh Master's worker (mesh-master-worker.ts), started on first use; one
 * decimation at a time. `cancel` stops it mid-task (a new one starts next). */
export function createMeshMaster(module: WebAssembly.Module) {
  let worker: Worker | null = null, ready: Promise<void> | null = null, serial = 0;
  // Ends the wait on a worker let go before it was ready; request then refuses what waited.
  let letGo: (() => void) | null = null;
  const pending = new Map<number, { resolve: (reply: Reply) => void; reject: (error: Error) => void }>();
  function start() {
    if (worker && ready) return ready;
    const started = new MasterWorker();
    worker = started;
    ready = new Promise<void>((resolve, reject) => {
      letGo = () => resolve();
      started.onmessage = event => {
        const reply = event.data as Reply | { type: 'ready' };
        if (reply.type === 'ready') { started.postMessage({ type: 'init', module } satisfies MasterRequest); resolve(); return; }
        const waiting = pending.get(reply.id);
        if (!waiting) return;
        pending.delete(reply.id);
        if (reply.type === 'error') waiting.reject(workerFailure(reply)); else waiting.resolve(reply);
      };
      started.onerror = event => {
        event.preventDefault();
        const error = new Error(event.message || 'Mesh Master\'s worker failed');
        reject(error); for (const waiting of pending.values()) waiting.reject(error);
        pending.clear(); stop();
      };
    });
    return ready;
  }
  function stop() { worker?.terminate(); letGo?.(); worker = null; ready = null; letGo = null; }
  async function request(message: Unnumbered<Extract<MasterRequest, { id: number }>>, transfer: Transferable[] = []): Promise<Reply> {
    const starting = start();
    await starting;
    // Its worker was let go while this waited (cancel): refused as cancelled,
    // as the requests it already had are, and sent to no worker, not even the next.
    if (starting !== ready) throw cancelled();
    const id = ++serial;
    return new Promise<Reply>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      worker!.postMessage({ ...message, id }, transfer);
    });
  }
  return {
    /** Cleans and decimates triangles (nine floats each; the buffer is handed over). */
    async prepare(positions: Float32Array, minAngle = 10): Promise<MasterPrepared | MasterRefused> {
      const reply = await request({ type: 'prepare', positions, minAngle }, [positions.buffer]);
      if (reply.type !== 'prepared' && reply.type !== 'refused') throw new Error('Mesh Master answered out of turn.');
      return reply;
    },
    async mesh(step: number): Promise<MasterMesh> {
      const reply = await request({ type: 'mesh', step });
      if (reply.type !== 'mesh') throw new Error('Mesh Master answered out of turn.');
      return reply;
    },
    /** The print check of the mesh after `step`, at the tolerance its steps were tested at. */
    async check(step: number): Promise<PrintReport> {
      const reply = await request({ type: 'check', step });
      if (reply.type !== 'check') throw new Error('Mesh Master answered out of turn.');
      return reply.report;
    },
    async release() { if (worker) await request({ type: 'release' }); },
    cancel() {
      for (const waiting of pending.values()) waiting.reject(cancelled());
      pending.clear(); stop();
    },
  };
}
