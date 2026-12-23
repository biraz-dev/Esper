import { allocationsRefused, setGeometryCore } from './geometry-core';
import { prepareHollow, type Hollow } from './hollower';
import { printCheck } from './print-check';
import { noRoom, refusedSince, stopReply, stopsWork } from './worker-stop';

// The Hollower's worker: holds one prepared mesh (its sampled distance, in
// its own copy of the Rust module) and answers for inner surfaces and for
// the hollow mesh, so preparing and meshing never block the page.
export type HollowRequest =
  | { type: 'init'; module: WebAssembly.Module }
  | { id: number; type: 'prepare'; positions: Float32Array; samples: number }
  | { id: number; type: 'inner'; thickness: number; radius: number; coarse: boolean }
  | { id: number; type: 'finish'; thickness: number; radius: number }
  | { id: number; type: 'warm'; thickness: number; radius: number; budget: number }
  | { id: number; type: 'release' };

const scope = self as unknown as {
  onmessage: (event: MessageEvent<HollowRequest>) => void;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};
let module: WebAssembly.Module | null = null, hollow: Hollow | null = null;
// The browser's refusal, where it had no room for the module itself as the worker started: kept, and told to whatever
// is asked next as out of memory is everywhere else (below), as Mesh Master's worker does (mesh-master-worker.ts).
let unmade: unknown = null;
// A fresh copy of the module: at the start, and after a stop (worker-stop.ts).
const fresh = () => new WebAssembly.Instance(module!).exports;
scope.onmessage = event => {
  const request = event.data;
  if (request.type === 'init') {
    module = request.module;
    // (Only the browser without room is kept: anything else that stops the start goes out of the worker, as before.)
    try { setGeometryCore(fresh(), fresh); } catch (error) { if (!noRoom(error)) throw error; unmade = error; }
    return;
  }
  const { id } = request, started = performance.now(), refused = allocationsRefused();
  const ms = () => Math.round(performance.now() - started);
  try {
    if (unmade) throw unmade;
    if (request.type === 'prepare') {
      hollow?.release(); hollow = null;
      try { hollow = prepareHollow(request.positions, request.samples); } catch (error) {
        // Out of memory (its own "Not enough memory to hollow at this detail." among it: an allocation refused
        // meanwhile), or the module stopped: not a refusal of the form, but a stop (below).
        if (stopsWork(error) || refusedSince(refused)) throw error;
        scope.postMessage({ id, type: 'refused', reason: error instanceof Error ? error.message : String(error) }); return;
      }
      scope.postMessage({ id, type: 'prepared', info: hollow.info, ms: ms() });
    } else if (request.type === 'warm') {
      scope.postMessage({ id, type: 'warmed', count: hollow ? hollow.warm(request.thickness, request.radius, request.budget) : 0 });
    } else if (request.type === 'inner' || request.type === 'finish') {
      if (!hollow) throw new Error('The Hollower holds no mesh.');
      const { thickness, radius } = request;
      if (request.type === 'inner') {
        const inner = hollow.inner(thickness, radius, request.coarse);
        scope.postMessage({ id, type: 'inner', thickness, radius, coarse: request.coarse, ms: ms(), ...inner },
          [inner.positions.buffer, inner.normals.buffer, inner.walls.buffer, inner.index.buffer]);
        return;
      }
      // As it comes it usually passes; cleaned as Mesh Master cleans if not.
      let mesh = hollow.finish(thickness, radius);
      let report = printCheck(mesh.positions, mesh.index, 1);
      if (!report.passes) {
        mesh = hollow.finish(thickness, radius, 10);
        report = printCheck(mesh.positions, mesh.index, 1, mesh.tolerance);
      }
      scope.postMessage({ id, type: 'finished', thickness, radius, ms: ms(), mesh, report }, [mesh.positions.buffer, mesh.index.buffer]);
    } else {
      hollow?.release(); hollow = null;
      scope.postMessage({ id, type: 'released' });
    }
  } catch (error) {
    // Out of memory, the page's own words; after a stop, a fresh module, which holds no mesh (worker-stop.ts).
    const reply = stopReply(error, refused);
    if (reply.stopped) hollow = null;
    scope.postMessage({ id, type: 'error', ...reply });
  }
};
scope.postMessage({ type: 'ready' });
