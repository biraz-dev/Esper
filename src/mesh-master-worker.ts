import { setGeometryCore } from './geometry-core';
import { prepareDecimation, type Decimation } from './mesh-master';
import { printCheck } from './print-check';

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
let decimation: Decimation | null = null;
const INSIDE_OUT = 'The mesh is inside out: a surface faces inwards, or one solid sits inside another with both facing out. Repair Mesh turns a single inside-out mesh the right way out; a solid inside another wants moving out of it, or joining to it.';
scope.onmessage = event => {
  const request = event.data;
  if (request.type === 'init') { setGeometryCore(new WebAssembly.Instance(request.module).exports); return; }
  const { id } = request;
  try {
    if (request.type === 'prepare') {
      decimation?.release(); decimation = null;
      // What it was given, checked as it came (export's triangles).
      const input = printCheck(request.positions, null);
      // Inside out with nothing crossing: decimating keeps every shell as
      // it faces, so no count could pass. (Where shells cross, which is
      // inside which is unsure until cleaning has undone what it can.)
      if (input.counts.inverted && !input.counts.intersecting) {
        scope.postMessage({ id, type: 'refused', input, reason: INSIDE_OUT });
        return;
      }
      try { decimation = prepareDecimation(request.positions, null, request.minAngle); }
      catch (error) { scope.postMessage({ id, type: 'refused', input, reason: error instanceof Error ? error.message : String(error) }); return; }
      // Inside out where something crossed (folded specks): the cleaned mesh
      // tells, once cleaning has undone what it could. Inside out with
      // nothing crossing then, no count could pass either.
      if (input.counts.inverted) {
        const { positions, index } = decimation.mesh(decimation.base);
        const cleaned = printCheck(positions, index, 1, decimation.tolerance);
        if (cleaned.counts.inverted && !cleaned.counts.intersecting) {
          decimation.release(); decimation = null;
          scope.postMessage({ id, type: 'refused', input, reason: INSIDE_OUT });
          return;
        }
      }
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
    scope.postMessage({ id, type: 'error', error: error instanceof Error ? error.message : String(error) });
  }
};
scope.postMessage({ type: 'ready' });
