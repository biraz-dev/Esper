import type { CageBuilt } from './cage-build';
import type { CageEngineBuild } from './cage-fetch';
import type { CageModel } from './cage-module';
import type { CageEdit, CageEdited, CageSlide } from './cage-tools';
import type { CageHelperSaid, CageRequest } from './cage-worker';
import { cageHelperGone, cageHelperTrouble, cageOvertaken, type CageAsk } from './cage-volumes';

/** The most bytes the helper's two heaps (the cage engine's and Esper's geometry module's) may hold, while no Cage asks
 * for Extra fine, before a fresh helper takes its place: a heap never gives back what it has grown to. */
export const CAGE_HELPER_FRESH_AFTER = 256 * 1024 * 1024;
/** How long nothing must have been asked of a helper grown past CAGE_HELPER_FRESH_AFTER, after a settle, before it is
 * put away for a fresh one, in milliseconds. A fresh helper takes a moment to start (0.4 s in the browser), and a pose
 * asked for meanwhile waits for it: so never between a drag's poses, nor in front of a drag begun soon after letting go. */
export const CAGE_HELPER_QUIET_MS = 5000;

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
 * grid would grow them again), the helper is put away at a quiet moment, once nothing has been asked of it for
 * CAGE_HELPER_QUIET_MS after a settle, or after the page's Cages have changed (`tidy`: a Detail changed, a Cage deleted,
 * which may ask for nothing), and a fresh one started; or none, where `wanted` says no Cage is left, until a grid is
 * asked for again. (`later`: the page's timer, a stand-in in tests.)
 *
 * The first helper to fetch the engine's build sends it here once its engine has started, and every helper started
 * after is handed it (cage-fetch.ts cageHelperEngine), needing no network. A helper that could not be started, or
 * written to, is in trouble as one that stopped.
 */
export function createCageRequests(geometry: Uint8Array, start: () => Worker, builds: { simd: string; plain: string },
  fresh: () => boolean = () => false,
  later: (run: () => void, ms: number) => () => void = (run, ms) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer); },
  wanted: () => boolean = () => true) {
  type Job = { request: Exclude<CageRequest, { type: 'init' }>; owner?: string; resolve: (made: CageBuilt & CageEdited) => void; reject: (error: Error) => void };
  /** Whether a job is a settle: a grid made for good, which a drag's poses and a tool's edit go before. */
  const settles = ({ request }: Job) => request.type === 'build' && !request.pixel;
  let worker: Worker | null = null, serial = 0, running: Job | null = null, heap = 0;
  /** The engine's build the first helper to fetch it sent, its engine started: handed to every helper started after. */
  let engine: CageEngineBuild | undefined;
  /** Calls off the wait for a quiet moment, where one is under way. */
  let calm: (() => void) | undefined;
  const stir = () => { calm?.(); calm = undefined; };
  const queue: Job[] = [];
  function putAway(made: Worker, error: Error) {
    if (worker !== made) return;
    stir(); worker = null; made.terminate(); cageHelperGone();
    const owed = [...(running ? [running] : []), ...queue.splice(0)];
    running = null; heap = 0;
    for (const job of owed) job.reject(error);
  }
  function started(): Worker {
    if (worker) return worker;
    const made = worker = start();
    made.onmessage = ({ data }: MessageEvent<CageHelperSaid>) => {
      if (data.type === 'engine') { engine ??= data.engine; return; }
      if (data.type === 'error' && data.helper) { putAway(made, cageHelperTrouble(data.error)); return; }
      const job = running;
      if (worker !== made || !job || job.request.id !== data.id) return;
      running = null;
      if (data.type === 'built') { heap = data.built.heap ?? heap; job.resolve(data.built as CageBuilt & CageEdited); }
      else if (data.type === 'edited') job.resolve(data.edited as CageBuilt & CageEdited);
      else job.reject(new Error(data.error));
      // (A tool's edit, or cells asked for ahead of a pull as Shift goes down, may be all that is asked for a while: it
      // called off the wait for a quiet moment, which then begins again, as after a settle.)
      next(settles(job) || job.request.type === 'edit');
    };
    made.onerror = event => { event.preventDefault(); putAway(made, cageHelperTrouble(event.message || 'The cage helper stopped.')); };
    made.postMessage({ type: 'init', simd: builds.simd, plain: builds.plain, geometry: geometry.slice().buffer, ...(engine ? { engine } : {}) } satisfies CageRequest);
    return made;
  }
  /** The next grid waiting, given to the helper. With none just after a settle or an edit (`settled`), a helper grown too
   * large is looked at again at a quiet moment (quiet). */
  function next(settled = false) {
    if (running) return;
    const job = queue.shift();
    if (job) {
      stir(); running = job;
      // (A helper that could not be started, or written to, is put away as one in trouble: every grid it owed refused as
      // its trouble, asked for again after the wait, and the next grid asked for tries to start another.)
      try { started().postMessage(job.request); } catch (error) {
        const trouble = cageHelperTrouble(error instanceof Error ? error.message : String(error));
        if (worker) { putAway(worker, trouble); return; }
        const owed = [job, ...queue.splice(0)];
        running = null;
        for (const one of owed) one.reject(trouble);
      }
      return;
    }
    if (settled) quiet();
  }
  /** Once nothing has been asked of the helper for CAGE_HELPER_QUIET_MS, nothing being made or waiting, a helper grown
   * past CAGE_HELPER_FRESH_AFTER is put away where `fresh` allows it, and a fresh one started at once, so that the next
   * grid does not wait for it; or none, where `wanted` says no Cage is left. */
  function quiet() {
    if (running || queue.length || !worker || heap <= CAGE_HELPER_FRESH_AFTER) return;
    stir();
    calm = later(() => {
      calm = undefined;
      if (running || queue.length || !worker || heap <= CAGE_HELPER_FRESH_AFTER) return;
      const another = wanted();
      if (another && !fresh()) return;
      const made = worker;
      worker = null; heap = 0; made.terminate(); cageHelperGone();
      // (One that could not be started is tried again when a grid is asked for.)
      if (!another) return;
      try { started(); } catch { if (worker) putAway(worker, cageHelperTrouble('The cage helper could not be started.')); }
    }, CAGE_HELPER_QUIET_MS);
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
          for (const waiting of queue.filter(other => settles(other) && job.owner !== undefined && other.owner === job.owner)) {
            queue.splice(queue.indexOf(waiting), 1); waiting.reject(cageOvertaken());
          }
          const settle = queue.findIndex(settles);
          queue.splice(settle < 0 ? queue.length : settle, 0, job);
        } else queue.push(job);
        next();
      });
    },
    /** `model` after a structural edit (cage-tools.ts), the rails a Slide asks for, or the lab's refusal. It goes before
     * every settle waiting, as a pose does: the hand is waiting for it. */
    edit(model: CageModel, edit: CageEdit): Promise<CageEdited | CageSlide> {
      return new Promise<CageEdited | CageSlide>((resolve, reject) => {
        const job: Job = { request: { type: 'edit', id: ++serial, model, edit }, resolve: resolve as Job['resolve'], reject };
        const settle = queue.findIndex(settles);
        queue.splice(settle < 0 ? queue.length : settle, 0, job);
        next();
      });
    },
    /** The page's Cages have changed (a Detail changed, a Cage deleted or brought back: cage-volumes.ts cagesChanged), with
     * no grid asked for, it may be: a helper grown too large is looked at again at a quiet moment, as after a settle. */
    tidy() { quiet(); },
  };
}
