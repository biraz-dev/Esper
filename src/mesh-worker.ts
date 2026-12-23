import { executeMeshTask, type MeshTask } from './mesh-job';
import { allocationsRefused, setGeometryCore } from './geometry-core';
import { ranOutOfMemory } from './worker-stop';

const scope = self as unknown as {
  onmessage: (event: MessageEvent<{ id: number; task: MeshTask } | { type: 'init'; module: WebAssembly.Module }>) => void;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};
let module: WebAssembly.Module | undefined;
// A fresh copy of the module: after a trap, and for the writer's verdict when one stops inside it (master-verdict.ts).
const fresh = () => new WebAssembly.Instance(module!).exports;
scope.onmessage = event => {
  // The Rust geometry module arrives compiled, ahead of any task.
  if ('module' in event.data) { module = event.data.module; setGeometryCore(fresh(), fresh); return; }
  const { id, task } = event.data, refused = allocationsRefused();
  try {
    const result = executeMeshTask(task);
    const transfer = 'stl' in result ? [result.stl.buffer] : 'apart' in result ? []
      : 'joined' in result ? [result.joined.positions.buffer, result.joined.normals.buffer, result.joined.index.buffer]
      : [...new Set([result.data.positions.buffer, result.data.normals.buffer])];
    scope.postMessage({ type: 'result', id, ...result }, transfer as ArrayBuffer[]);
  } catch (error) {
    // Whether memory ran out (worker-stop.ts), asked of the module that answered. The helper answers in the failure's
    // own words, as To SDF shows them, and says so beside them: Export STL, Import, Repair and the panels then say it
    // in theirs.
    const memory = ranOutOfMemory(error, refused);
    // After a trap, the next task runs on a fresh instance of the module.
    if (error instanceof WebAssembly.RuntimeError && module) setGeometryCore(fresh(), fresh);
    scope.postMessage({ type: 'error', id, error: error instanceof Error ? error.message : String(error), ...(memory ? { memory } : {}) });
  }
};
scope.postMessage({ type: 'ready' });
