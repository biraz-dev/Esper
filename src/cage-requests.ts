import type { CageBuilt } from './cage-build';
import type { CageModel } from './cage-module';
import type { CageReply, CageRequest } from './cage-worker';
import { cageHelperTrouble } from './cage-volumes';

/**
 * The page's side of the cage helper (cage-worker.ts), kept apart from cage-client.ts, which starts the helper,
 * so that the Node tests drive it. Nothing starts until the first grid is asked for; then `start` starts a
 * helper, which is sent Esper's geometry module (`geometry`, its bytes) and where the cage engine's builds are.
 * A helper in trouble (one that stopped, or whose engine never started: its build not fetched, say) is put away,
 * every grid it owed refused as its trouble, not the cage's (cage-volumes.ts cageHelperTrouble), and the next
 * grid asked for starts another.
 */
export function createCageRequests(geometry: Uint8Array, start: () => Worker, builds: { simd: string; plain: string }) {
  let worker: Worker | null = null, serial = 0;
  const pending = new Map<number, { resolve: (built: CageBuilt) => void; reject: (error: Error) => void }>();
  function putAway(made: Worker, error: Error) {
    if (worker !== made) return;
    worker = null; made.terminate();
    for (const waiting of pending.values()) waiting.reject(error);
    pending.clear();
  }
  function started(): Worker {
    if (worker) return worker;
    const made = worker = start();
    made.onmessage = ({ data }: MessageEvent<CageReply>) => {
      if (data.type === 'error' && data.helper) { putAway(made, cageHelperTrouble(data.error)); return; }
      const waiting = pending.get(data.id);
      if (!waiting) return;
      pending.delete(data.id);
      if (data.type === 'built') waiting.resolve(data.built); else waiting.reject(new Error(data.error));
    };
    made.onerror = event => { event.preventDefault(); putAway(made, cageHelperTrouble(event.message || 'The cage helper stopped.')); };
    made.postMessage({ type: 'init', simd: builds.simd, plain: builds.plain, geometry: geometry.slice().buffer } satisfies CageRequest);
    return made;
  }
  return {
    /** `model`'s grid: settled, or while a point is dragged (`pixel`: cage-build.ts). */
    build(model: CageModel, pixel?: number): Promise<CageBuilt> {
      const id = ++serial;
      return new Promise<CageBuilt>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        started().postMessage({ type: 'build', id, model, ...(pixel ? { pixel } : {}) } satisfies CageRequest);
      });
    },
  };
}
