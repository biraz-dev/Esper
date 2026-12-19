import CageWorker from './cage-worker?worker&inline';
import cageSimdUrl from './generated/cage.wasm?url';
import cagePlainUrl from './generated/cage-plain.wasm?url';
import type { CageReply, CageRequest } from './cage-worker';
import type { CageBuilt } from './cage-build';
import type { CageModel } from './cage-module';

/**
 * The cage helper (cage-worker.ts) as the page asks it for Cages' grids. Nothing starts until the first
 * is asked for; then the helper starts, with Esper's geometry module (`geometry`, its bytes) beside the
 * cage engine. A helper that fails is put away, its grids refused, and the next request starts another.
 */
export function createCageClient(geometry: Uint8Array, start: () => Worker = () => new CageWorker()) {
  let worker: Worker | null = null, serial = 0;
  const pending = new Map<number, { resolve: (built: CageBuilt) => void; reject: (error: Error) => void }>();
  // (Where the builds are: a data: URL as it is, in a page made into one file.)
  const absolute = (url: string) => url.startsWith('data:') ? url : new URL(url, location.href).href;
  function started(): Worker {
    if (worker) return worker;
    const made = start();
    made.onmessage = ({ data }: MessageEvent<CageReply>) => {
      const waiting = pending.get(data.id);
      if (!waiting) return;
      pending.delete(data.id);
      if (data.type === 'built') waiting.resolve(data.built); else waiting.reject(new Error(data.error));
    };
    made.onerror = event => {
      event.preventDefault();
      const error = new Error(event.message || 'The cage helper stopped.');
      for (const waiting of pending.values()) waiting.reject(error);
      pending.clear(); made.terminate();
      if (worker === made) worker = null;
    };
    made.postMessage({ type: 'init', simd: absolute(cageSimdUrl), plain: absolute(cagePlainUrl), geometry: geometry.slice().buffer } satisfies CageRequest);
    return worker = made;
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
export type CageClient = ReturnType<typeof createCageClient>;
