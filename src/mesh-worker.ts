import { executeMeshTask, type MeshTask } from './mesh-job';
import { setGeometryCore } from './geometry-core';

const scope = self as unknown as {
  onmessage: (event: MessageEvent<{ id: number; task: MeshTask } | { type: 'init'; module: WebAssembly.Module }>) => void;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};
let module: WebAssembly.Module | undefined;
scope.onmessage = event => {
  // The Rust geometry module arrives compiled, ahead of any task.
  if ('module' in event.data) { module = event.data.module; setGeometryCore(new WebAssembly.Instance(module).exports); return; }
  const { id, task } = event.data;
  try {
    const result = executeMeshTask(task);
    const transfer = 'stl' in result ? [result.stl.buffer] : [...new Set([result.data.positions.buffer, result.data.normals.buffer])];
    scope.postMessage({ type: 'result', id, ...result }, transfer as ArrayBuffer[]);
  } catch (error) {
    // After a trap, the next task runs on a fresh instance of the module.
    if (error instanceof WebAssembly.RuntimeError && module) setGeometryCore(new WebAssembly.Instance(module).exports);
    scope.postMessage({ type: 'error', id, error: error instanceof Error ? error.message : String(error) });
  }
};
scope.postMessage({ type: 'ready' });
