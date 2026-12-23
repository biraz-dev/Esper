import { allocationsRefused, setGeometryCore } from './geometry-core';
import { type Decimation } from './mesh-master';
import { prepareAsMeshMaster } from './master-verdict';
import { printCheck } from './print-check';
import { noRoom, refusedSince, stopReply } from './worker-stop';

// Mesh Master's worker: holds one decimation (every step of it, in its own
// copy of the Rust module) and answers for the mesh after a step and for
// its print check, so preparing (seconds) and checking never block the page.
export type MasterRequest =
  | { type: 'init'; module: WebAssembly.Module }
  | { id: number; type: 'prepare'; positions: Float32Array; minAngle: number }
  | { id: number; type: 'mesh'; step: number }
  | { id: number; type: 'check'; step: number }
  | { id: number; type: 'release' };

const scope = self as unknown as {
  onmessage: (event: MessageEvent<MasterRequest>) => void;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};
let module: WebAssembly.Module | null = null, decimation: Decimation | null = null;
// The browser's refusal, where it had no room for the module itself as the worker started. Nothing had been asked yet,
// so there was nobody to answer: it is kept, and told to whatever is asked next as out of memory is everywhere else
// (below). Left to go out of the worker, it reached the panel in the browser's words for it: "Mesh Master stopped:
// Uncaught RangeError: WebAssembly.Instance(): Out of memory: Cannot allocate Wasm memory for new instance".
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
  const { id } = request, refused = allocationsRefused();
  try {
    if (unmade) throw unmade;
    if (request.type === 'prepare') {
      decimation?.release(); decimation = null;
      // (Taken as Export STL judges the sliced solids it writes: master-verdict.ts.)
      const prepared = prepareAsMeshMaster(request.positions, request.minAngle);
      if ('refused' in prepared) {
        // Refused once the module was refused an allocation: out of memory (below), not a refusal of the mesh.
        if (refusedSince(refused)) throw new Error(prepared.refused);
        scope.postMessage({ id, type: 'refused', input: prepared.input, reason: prepared.refused });
        return;
      }
      decimation = prepared.decimation;
      const { input } = prepared;
      // Copies go: the decimation reads its own counts for every mesh after.
      const { base, unfixed, tangled, tolerance } = decimation;
      const counts = decimation.counts.slice(), errors = decimation.errors.slice();
      scope.postMessage({ id, type: 'prepared', input, counts, errors, base, unfixed, tangled, tolerance }, [counts.buffer, errors.buffer]);
    } else if (request.type === 'mesh' || request.type === 'check') {
      if (!decimation) throw new Error('Mesh Master holds no mesh.');
      const mesh = decimation.mesh(request.step);
      if (request.type === 'mesh') scope.postMessage({ id, type: 'mesh', step: request.step, ...mesh }, [mesh.positions.buffer, mesh.index.buffer]);
      else scope.postMessage({ id, type: 'check', step: request.step, report: printCheck(mesh.positions, mesh.index, 1, decimation.tolerance) });
    } else {
      decimation?.release(); decimation = null;
      scope.postMessage({ id, type: 'released' });
    }
  } catch (error) {
    // Out of memory, the page's own words; after a stop, a fresh module, which holds no mesh (worker-stop.ts).
    const reply = stopReply(error, refused);
    if (reply.stopped) decimation = null;
    scope.postMessage({ id, type: 'error', ...reply });
  }
};
scope.postMessage({ type: 'ready' });
