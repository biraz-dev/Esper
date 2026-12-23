import HollowWorker from './hollower-worker?worker&inline';
import type { HollowRequest } from './hollower-worker';
import type { HollowInfo, HollowMesh, InnerSurface } from './hollower';
import type { PrintReport } from './print-check';
import { workerFailure } from './worker-stop';

export type HollowPrepared = { type: 'prepared'; info: HollowInfo; ms: number };
export type HollowRefused = { type: 'refused'; reason: string };
export type HollowInner = InnerSurface & { thickness: number; radius: number; coarse: boolean; ms: number };
export type HollowFinished = { thickness: number; radius: number; ms: number; mesh: HollowMesh; report: PrintReport };

type Reply = { id: number } & (HollowPrepared | HollowRefused | ({ type: 'inner' } & HollowInner)
  | ({ type: 'finished' } & HollowFinished) | { type: 'warmed'; count: number } | { type: 'released' } | { type: 'error'; error: string; stopped?: boolean });
const cancelled = () => Object.assign(new Error('The Hollower cancelled'), { name: 'AbortError' });
// A request as the client sends it: without the id it is given.
type Unnumbered<T> = T extends unknown ? Omit<T, 'id'> : never;

/** The Hollower's worker (hollower-worker.ts), started on first use; one
 * prepared mesh at a time. `cancel` stops it mid-task (a new one starts next). */
export function createHollower(module: WebAssembly.Module) {
  let worker: Worker | null = null, ready: Promise<void> | null = null, serial = 0;
  // Ends the wait on a worker let go before it was ready; request then refuses what waited.
  let letGo: (() => void) | null = null;
  const pending = new Map<number, { resolve: (reply: Reply) => void; reject: (error: Error) => void }>();
  function start() {
    if (worker && ready) return ready;
    const started = new HollowWorker();
    worker = started;
    ready = new Promise<void>((resolve, reject) => {
      letGo = () => resolve();
      started.onmessage = event => {
        const reply = event.data as Reply | { type: 'ready' };
        if (reply.type === 'ready') { started.postMessage({ type: 'init', module } satisfies HollowRequest); resolve(); return; }
        const waiting = pending.get(reply.id);
        if (!waiting) return;
        pending.delete(reply.id);
        if (reply.type === 'error') waiting.reject(workerFailure(reply)); else waiting.resolve(reply);
      };
      started.onerror = event => {
        event.preventDefault();
        const error = new Error(event.message || 'The Hollower\'s worker failed');
        reject(error); for (const waiting of pending.values()) waiting.reject(error);
        pending.clear(); stop();
      };
    });
    return ready;
  }
  function stop() { worker?.terminate(); letGo?.(); worker = null; ready = null; letGo = null; }
  async function request(message: Unnumbered<Extract<HollowRequest, { id: number }>>, transfer: Transferable[] = []): Promise<Reply> {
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
  const outOfTurn = () => new Error('The Hollower answered out of turn.');
  return {
    /** Samples the distance of closed triangles (nine floats each; the buffer is handed over). */
    async prepare(positions: Float32Array, samples: number): Promise<HollowPrepared | HollowRefused> {
      const reply = await request({ type: 'prepare', positions, samples }, [positions.buffer]);
      if (reply.type !== 'prepared' && reply.type !== 'refused') throw outOfTurn();
      return reply;
    },
    async inner(thickness: number, radius: number, coarse: boolean): Promise<HollowInner> {
      const reply = await request({ type: 'inner', thickness, radius, coarse });
      if (reply.type !== 'inner') throw outOfTurn();
      return reply;
    },
    /** Distances made exact ahead of a slider, at most `budget`: how many (0 when done). */
    async warm(thickness: number, radius: number, budget: number): Promise<number> {
      const reply = await request({ type: 'warm', thickness, radius, budget });
      if (reply.type !== 'warmed') throw outOfTurn();
      return reply.count;
    },
    /** The hollow mesh at full detail, and its print check. */
    async finish(thickness: number, radius: number): Promise<HollowFinished> {
      const reply = await request({ type: 'finish', thickness, radius });
      if (reply.type !== 'finished') throw outOfTurn();
      return reply;
    },
    cancel() {
      for (const waiting of pending.values()) waiting.reject(cancelled());
      pending.clear(); stop();
    },
  };
}
