import { setGeometryCore } from './geometry-core';
import { type Decimation } from './mesh-master';
import { prepareAsMeshMaster } from './master-verdict';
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
scope.onmessage = event => {
  const request = event.data;
  if (request.type === 'init') { setGeometryCore(new WebAssembly.Instance(request.module).exports); return; }
  const { id } = request;
  try {
    if (request.type === 'prepare') {
      decimation?.release(); decimation = null;
      // (Taken as Export STL judges the sliced solids it writes: master-verdict.ts.)
      const prepared = prepareAsMeshMaster(request.positions, request.minAngle);
      if ('refused' in prepared) { scope.postMessage({ id, type: 'refused', input: prepared.input, reason: prepared.refused }); return; }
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
    scope.postMessage({ id, type: 'error', error: error instanceof Error ? error.message : String(error) });
  }
};
scope.postMessage({ type: 'ready' });
