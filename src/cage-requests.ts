import type { CageBuilt } from './cage-build';
import type { CageModel } from './cage-module';
import type { CageReply, CageRequest } from './cage-worker';
import { cageHelperTrouble, cageOvertaken, type CageAsk } from './cage-volumes';

/** The most bytes the helper's two heaps (the cage engine's and Esper's geometry module's) may hold, while no Cage asks
 * for Extra fine, before a fresh helper takes its place: a heap never gives back what it has grown to. */
export const CAGE_HELPER_FRESH_AFTER = 256 * 1024 * 1024;

/**
 * The page's side of the cage helper (cage-worker.ts), kept apart from cage-client.ts, which starts the helper,
 * so that the Node tests drive it. Nothing starts until the first grid is asked for; then `start` starts a
 * helper, which is sent Esper's geometry module (`geometry`, its bytes) and where the cage engine's builds are.
 * A helper in trouble (one that stopped, or whose engine never started: its build not fetched, say) is put away,
 * every grid it owed refused as its trouble, not the cage's (cage-volumes.ts cageHelperTrouble), and the next
 * grid asked for starts another.
 *
 * The helper is given one grid to make at a time, the others waiting here, so that a drag's pose goes before
 * every settle not yet begun, and a Cage's settle not yet begun is dropped once a newer pose of that Cage is asked
 * for (cageOvertaken): a drag begun just after letting go waits for no more than the grid being made. Where the
 * helper's heaps have grown past CAGE_HELPER_FRESH_AFTER and `fresh` allows it (no Cage at Extra fine, whose next
 * grid would grow them again), the helper is put away once it has nothing to make, and a fresh one started.
 */
export function createCageRequests(geometry: Uint8Array, start: () => Worker, builds: { simd: string; plain: string },
  fresh: () => boolean = () => false) {
  type Job = { request: Extract<CageRequest, { type: 'build' }>; owner?: string; resolve: (built: CageBuilt) => void; reject: (error: Error) => void };
  let worker: Worker | null = null, serial = 0, running: Job | null = null, heap = 0;
  const queue: Job[] = [];
  function putAway(made: Worker, error: Error) {
    if (worker !== made) return;
    worker = null; made.terminate();
    const owed = [...(running ? [running] : []), ...queue.splice(0)];
    running = null; heap = 0;
    for (const job of owed) job.reject(error);
  }
  function started(): Worker {
    if (worker) return worker;
    const made = worker = start();
    made.onmessage = ({ data }: MessageEvent<CageReply>) => {
      if (data.type === 'error' && data.helper) { putAway(made, cageHelperTrouble(data.error)); return; }
      const job = running;
      if (worker !== made || !job || job.request.id !== data.id) return;
      running = null;
      if (data.type === 'built') { heap = data.built.heap ?? heap; job.resolve(data.built); } else job.reject(new Error(data.error));
      next();
    };
    made.onerror = event => { event.preventDefault(); putAway(made, cageHelperTrouble(event.message || 'The cage helper stopped.')); };
    made.postMessage({ type: 'init', simd: builds.simd, plain: builds.plain, geometry: geometry.slice().buffer } satisfies CageRequest);
    return made;
  }
  /** The next grid waiting, given to the helper; with none, a fresh helper in place of one that has grown too large. */
  function next() {
    if (running) return;
    const job = queue.shift();
    if (job) { running = job; started().postMessage(job.request); return; }
    if (worker && heap > CAGE_HELPER_FRESH_AFTER && fresh()) {
      const made = worker;
      worker = null; heap = 0; made.terminate(); started();
    }
  }
  return {
    /** `model`'s grid: settled, or while a point is dragged (`pixel`: cage-build.ts), as `ask` says (cage-volumes.ts
     * CageAsk; Balanced, and no Cage's, unless given). */
    build(model: CageModel, pixel?: number, ask?: CageAsk): Promise<CageBuilt> {
      return new Promise<CageBuilt>((resolve, reject) => {
        // (At Balanced the request is as it was before Cages had a Detail.)
        const request = { type: 'build', id: ++serial, model, ...(pixel ? { pixel } : {}), ...(ask && ask.factor !== 1 ? { factor: ask.factor } : {}),
          ...(ask?.exact ? { exact: true } : {}) } satisfies CageRequest;
        const job: Job = { request, ...(ask?.owner ? { owner: ask.owner } : {}), resolve, reject };
        if (pixel) {
          // (A pose of a Cage overtakes that Cage's settles not yet begun, and goes before every settle waiting.)
          for (const waiting of queue.filter(other => !other.request.pixel && job.owner !== undefined && other.owner === job.owner)) {
            queue.splice(queue.indexOf(waiting), 1); waiting.reject(cageOvertaken());
          }
          const settle = queue.findIndex(other => !other.request.pixel);
          queue.splice(settle < 0 ? queue.length : settle, 0, job);
        } else queue.push(job);
        next();
      });
    },
  };
}
