import MeshWorker from './mesh-worker?worker&inline';
import { executeMeshTask, type MeshTask, type MeshResult } from './mesh-job';
import type { MeshData, MeshInput } from './mesh-data';
import type { MeshRepairReport } from './mesh-repair';
import type { SolidsWritten, STLSurface } from './stl';
import type { ShapeCorners } from './solids-apart';
import type { Joined, JoinPart } from './join-corners';
import type { MeshFormat } from './mesh-import';
import { workerFailure } from './worker-stop';

// (`memory`: the helper's word that memory ran out, beside its own words for the failure: worker-stop.ts.)
type Reply = { type: 'ready' } | ({ type: 'result'; id: number } & MeshResult) | { type: 'error'; id: number; error: string; memory?: boolean };
type Pending = { id: number; task: MeshTask; resolve: (result: MeshResult) => void; reject: (error: Error) => void };
const cancelled = () => Object.assign(new Error('Mesh processing cancelled'), { name: 'AbortError' });

export function createMeshWorker(report: (message: string) => void = message => console.warn(message), module?: WebAssembly.Module) {
  let worker: Worker | null = null, ready = false, serial = 0, epoch = 0, disposed = false, unavailable = false, warned = false;
  let active: Pending | null = null;
  function stop() { epoch++; worker?.terminate(); worker = null; ready = false; }
  function cancel() { active?.reject(cancelled()); active = null; stop(); }
  function fallback() {
    stop(); unavailable = true;
    if (!warned) { warned = true; report('Background workers are unavailable. Mesh import and repair may pause the interface in this viewer.'); }
    const pending = active;
    // Yield so the progress/cancellation UI can paint before CPU work begins.
    setTimeout(() => {
      if (!pending || active !== pending || disposed) return;
      try { const result = executeMeshTask(pending.task); active = null; pending.resolve(result); }
      catch (error) { active = null; pending.reject(error instanceof Error ? error : new Error(String(error))); }
    }, 0);
  }
  function dispatch() {
    if (!worker || !ready || !active) return;
    const task = active.task;
    const transfer = task.kind === 'import' ? [task.bytes]
      : task.kind === 'stl' ? [...new Set(task.surfaces.flatMap(surface => [surface.positions.buffer, ...(surface.index ? [surface.index.buffer] : [])]))]
      : task.kind === 'apart' ? [...new Set(task.pieces.flat().map(shape => shape.positions.buffer))]
      : task.kind === 'join' ? [...new Set(task.parts.flatMap(part => [part.position, part.normal, part.index].flatMap(numbers => numbers ? [numbers.array.buffer] : [])))]
      : [...new Set([task.data.positions.buffer, ...(task.data.normals ? [task.data.normals.buffer] : []), ...(task.data.index ? [task.data.index.buffer] : [])])];
    try { worker.postMessage({ id: active.id, task }, transfer as ArrayBuffer[]); }
    catch (error) { active.reject(error instanceof Error ? error : new Error(String(error))); active = null; stop(); }
  }
  function run(task: MeshTask): Promise<MeshResult> {
    if (disposed) return Promise.reject(cancelled());
    // Each task takes ownership of its input snapshot, never the source mesh.
    if (active) cancel();
    const promise = new Promise<MeshResult>((resolve, reject) => { active = { id: ++serial, task, resolve, reject }; });
    if (unavailable) { fallback(); return promise; }
    if (worker) { dispatch(); return promise; }
    try {
      worker = new MeshWorker();
      const current = epoch;
      worker.onmessage = event => {
        if (current !== epoch || !active) return;
        const reply = event.data as Reply;
        if (reply.type === 'ready') { if (module) worker!.postMessage({ type: 'init', module }); ready = true; dispatch(); return; }
        if (reply.id !== active.id) return;
        const pending = active; active = null;
        if (reply.type === 'error') pending.reject(workerFailure(reply)); else pending.resolve(reply);
      };
      worker.onerror = event => {
        if (current !== epoch) return;
        event.preventDefault();
        if (!ready) fallback();
        else { active?.reject(new Error(event.message || 'Mesh worker failed')); active = null; stop(); }
      };
    } catch { fallback(); }
    return promise;
  }
  const meshData = (result: MeshResult) => {
    if (!('data' in result)) throw new Error('The mesh worker returned no mesh.');
    return result;
  };
  return {
    /** A mesh file's surface (an STL unless `format` says otherwise), and what was done to its size. */
    async import(bytes: ArrayBuffer, format: MeshFormat = 'stl'): Promise<{ data: MeshData; note?: string }> {
      const { data, note } = meshData(await run({ kind: 'import', bytes, format }));
      return note ? { data, note } : { data };
    },
    async repair(data: MeshInput): Promise<{ data: MeshData; report: MeshRepairReport }> {
      const result = meshData(await run({ kind: 'repair', data }));
      if (!result.report) throw new Error('The mesh worker returned no repair report.');
      return { data: result.data, report: result.report };
    },
    /** Export STL's file of `surfaces` (stl.ts stlSurfaces), written here
     * rather than on the page; the surfaces move to the worker. `written`
     * is told what the writer tells of a Slice's solids (stl.ts writeSTL). */
    async stl(surfaces: STLSurface[], memoryLimitMB: number, written?: SolidsWritten): Promise<DataView<ArrayBuffer>> {
      const result = await run({ kind: 'stl', surfaces, memoryLimitMB });
      if (!('stl' in result)) throw new Error('The mesh worker returned no STL.');
      if (written && result.written) Object.assign(written, result.written);
      return result.stl;
    },
    /** Whether the pieces of a form Export STL writes whole lie apart in the file all the same (solids-apart.ts
     * piecesApart), judged here rather than on the page. The corners handed over move to the worker (copies of the
     * meshes', export-selection.ts piecesCorners): here they are left empty. */
    async apart(pieces: ShapeCorners[][]): Promise<boolean> {
      const result = await run({ kind: 'apart', pieces });
      if (!('apart' in result)) throw new Error('The mesh worker returned no answer.');
      return result.apart;
    },
    /** A sliced form's part's triangles joined into one surface (join-corners.ts joinCorners), here rather than on the
     * page. The triangles handed over move to the worker (copies of the meshes', export-selection.ts joinedInto). */
    async join(parts: JoinPart[], ownerScale: number): Promise<Joined> {
      const result = await run({ kind: 'join', parts, ownerScale });
      if (!('joined' in result)) throw new Error('The mesh worker returned no surface.');
      return result.joined;
    },
    cancel,
    dispose() { disposed = true; cancel(); },
  };
}
