import type { SDFWasm } from './sdf';
import type { SDFJob } from './sdf-job';
import { needsVolumeCPU } from './sdf-job';
import { executeSDFJob, executeSDFJobSpread } from './sdf-job-executor';
import { instantiateVolumeKernel } from './volume-wasi';
import { createVolumeKernel, type VolumeCPU } from './volume-kernel';
import { clearVolumeCaches, executeFieldJob, executeVolumeJob, executeVolumeJobAsync, type VolumeMesherWasm } from './volume';
import { createChunkHelpers, type ChunkHelpers } from './chunk-helpers';
import { allocationsRefused, setGeometryCore } from './geometry-core';
import { noRoom, ranOutOfMemory } from './worker-stop';
import { createSourceKeeper } from './kept-sources';
import { contentDigest, createGridStore, distrustGrids, keepGrids, storedGrids, type GridLookup, type GridStore } from './grid-store';
import { executeMatrixJob, MATRIX_RESULT, type MatrixRequest } from './matrix-job';

// A mesh request's `helpers`: how many helper workers to mesh with (Settings
// → Performance), or null for the default.
// `drop`: tokens of sources the page sent earlier that this worker may forget (kept-sources.ts).
// `store`: whether converted meshes' grids are kept in this browser and read back (grid-store.ts).
type Request = { type: 'init'; bytes: ArrayBuffer } | { type: 'mesh'; id: number; job: SDFJob; helpers?: number | null; drop?: string[]; store?: boolean } | { type: 'abandon'; id: number };
const scope = self as unknown as { onmessage: (event: MessageEvent<Request>) => void; onmessageerror: () => void; postMessage(message: unknown, transfer?: Transferable[]): void };
scope.onmessageerror = () => scope.postMessage({ type: 'error', id: null, error: 'Unable to decode SDF worker request' });
let wasm: SDFWasm, moduleBytes: ArrayBuffer, nano: Promise<VolumeCPU> | undefined;
// Helper workers mesh a volume job's chunks, and primitive groups' cell
// layers, on more cores (chunk-helpers.ts); `helperChoice` is the count they
// were started for. A job asking for another count replaces them before it
// starts (only one job runs at a time, so none is waiting on them).
let compiled: WebAssembly.Module | undefined, helpers: ChunkHelpers | null | undefined, kernel: VolumeCPU | undefined;
let helperChoice: number | null = null;
// Jobs the queue no longer wants (a drag superseded a settled result). The
// running job stops at its next pause between helper rounds.
const abandoned = new Set<number>();
// Converted meshes' triangles and grids the page has sent: a job names those
// it sent before (kept-sources.ts), and finds the same arrays here each time,
// with what the kernel and the caches worked out from them.
const sources = createSourceKeeper();
// The grids kept in this browser, opened with the first job that may use
// them, and the digest of the kernel that makes them (a grid another kernel
// made is never read: its key differs).
let grids: GridStore | undefined, kernelDigest: Promise<string | null> | undefined;
scope.onmessage = async event => {
  const request = event.data;
  if (request.type === 'abandon') { abandoned.add(request.id); return; }
  let lookup: GridLookup | undefined;
  // What its modules had been refused as the request began (worker-stop.ts): its own, and the volume kernel's, a copy
  // of its own (`held`: the one there was then; a job may start another).
  const refused = allocationsRefused(), held = kernel, heldRefused = held?.refused ?? 0;
  try {
    if (request.type === 'init') {
      moduleBytes = request.bytes;
      const { instance, module } = await WebAssembly.instantiate(request.bytes);
      compiled = module;
      wasm = instance.exports as unknown as SDFWasm; setGeometryCore(wasm); scope.postMessage({ type: 'ready' }); return;
    }
    // Ids only grow: an abandon that arrived after its job ended is obsolete.
    for (const id of abandoned) if (id < request.id) abandoned.delete(id);
    sources.resolve(request.job, request.drop);
    const job = request.job, volume = needsVolumeCPU(job);
    if (volume && !nano) nano = instantiateVolumeKernel(moduleBytes).then(createVolumeKernel).catch(error => { nano = undefined; throw error; });
    let buffers;
    const started = performance.now();
    // Volume chunks use `kernel`, which a volume job loads before it meshes.
    const choice = typeof request.helpers === 'number' && Number.isFinite(request.helpers) ? request.helpers : null;
    if (helpers !== undefined && choice !== helperChoice) { helpers?.close(); helpers = undefined; }
    if (helpers === undefined && compiled) { helpers = createChunkHelpers(compiled, () => kernel!, undefined, choice); helperChoice = choice; }
    // A field job asks for values at points, not meshes (SDFJob.field).
    if (volume) kernel = await nano!;
    // A converted mesh the job holds without its grid takes the one kept in
    // this browser, read while the kernel started; whatever fails there, it is converted.
    // (Not for Matrix: its failures say nothing of a grid, and it keeps none.)
    if (volume && request.store && !job.field && !job.matrix) {
      const kept = grids ??= createGridStore(), reads = kernel!;
      lookup = await storedGrids(job, kept, kernelDigest ??= contentDigest(moduleBytes), grid => reads.meta(grid)).catch(() => undefined);
    }
    if (job.matrix) {
      // Matrix's live preview: stops at its next chunk once abandoned.
      // Its helpers mesh the form, as below, and share the rays and the overlaps.
      const shared = helpers, held = wasm;
      // (Its labels packed: the page keeps every arrangement, and writes out only the one it shows.)
      const result = await executeMatrixJob(wasm, volume ? kernel : undefined, job as SDFJob & { matrix: MatrixRequest }, () => !abandoned.has(request.id), { ...(shared ? {
        mesh: (meshJob: SDFJob) => volume ? executeVolumeJobAsync(held as unknown as VolumeMesherWasm, kernel!, meshJob, shared, () => abandoned.has(request.id)) : executeSDFJobSpread(held, meshJob, shared),
        spread: shared.matrix,
      } : {}), packed: true,
        // (Make blocks says how far it has gone: pieces made of all.)
        progress: (done: number, total: number) => scope.postMessage({ type: 'progress', id: request.id, done, total }) });
      buffers = [{ id: MATRIX_RESULT, vertices: new Float32Array(0), index: null, limited: false, matrix: result }];
    } else if (job.field) {
      buffers = executeFieldJob(wasm as unknown as VolumeMesherWasm, volume ? kernel : undefined, job);
    } else if (volume) {
      buffers = helpers ? await executeVolumeJobAsync(wasm as unknown as VolumeMesherWasm, kernel!, job, helpers, () => abandoned.has(request.id))
        : executeVolumeJob(wasm as unknown as VolumeMesherWasm, kernel!, job);
    } else buffers = helpers ? await executeSDFJobSpread(wasm, job, helpers) : executeSDFJob(wasm, job);
    const elapsedMs = performance.now() - started;
    for (const buffer of buffers) buffer.elapsedMs = elapsedMs;
    // (Before the grids are transferred below: the store copies what it keeps at once.)
    if (lookup && grids && request.store) keepGrids(job, buffers, lookup, grids);
    // Several outputs can share a retained source volume. Transfer each backing
    // buffer once, alongside the ordinary viewport geometry buffers. A grid
    // the page sent stays here, kept for the next job, and is not sent back.
    const transfer = new Set<ArrayBuffer>(), sent = buffers.map(buffer => buffer.volume && sources.holds(buffer.volume.source.grid)
      ? { ...buffer, volume: { ...buffer.volume, source: { key: buffer.volume.source.key } } } : buffer);
    for (const buffer of sent) {
      transfer.add(buffer.vertices.buffer as ArrayBuffer);
      if (buffer.index) transfer.add(buffer.index.buffer as ArrayBuffer);
      if (buffer.volume?.source.grid) transfer.add(buffer.volume.source.grid.buffer as ArrayBuffer);
      if (buffer.matrix) {
        if (buffer.matrix.cells) transfer.add(buffer.matrix.cells.buffer as ArrayBuffer);
        if (buffer.matrix.patches) transfer.add(buffer.matrix.patches.buffer as ArrayBuffer);
        for (const arrangement of buffer.matrix.arrangements) {
          for (const bytes of [arrangement.grid, arrangement.edge, arrangement.packed?.labels, arrangement.packed?.bordered, arrangement.packed?.border, arrangement.seams?.fins, arrangement.seams?.of, arrangement.seams?.next, arrangement.seams?.why, arrangement.seams?.spare, arrangement.seams?.wave, arrangement.body]) if (bytes) transfer.add(bytes.buffer as ArrayBuffer);
          // (And the pieces' shells, where the wall was asked for: docs/matrix-blocks.md, step 2.)
          for (const shell of arrangement.walls?.shells ?? []) if (shell) { transfer.add(shell.positions.buffer as ArrayBuffer); transfer.add(shell.colours.buffer as ArrayBuffer); }
          // (And the mother mould's halves, where it was asked for: docs/matrix-mother.md, step 1.)
          const mother = arrangement.walls?.mother;
          if (mother?.made) for (const half of mother.halves) { transfer.add(half.positions.buffer as ArrayBuffer); transfer.add(half.colours.buffer as ArrayBuffer); transfer.add(half.kinds.buffer as ArrayBuffer); }
          // (And the blocks' clamp lugs: step 2 of the same note.)
          for (const shell of arrangement.walls?.lugs?.shells ?? []) if (shell) { transfer.add(shell.positions.buffer as ArrayBuffer); transfer.add(shell.colours.buffer as ArrayBuffer); }
        }
        // (And the solids Make blocks made: docs/matrix-blocks.md, step 5.)
        const made = buffer.matrix.made;
        if (made && 'solids' in made) for (const solid of made.solids) { transfer.add(solid.positions.buffer as ArrayBuffer); transfer.add(solid.index.buffer as ArrayBuffer); }
        // (And the mother mould's sections kept with them: docs/matrix-mother.md, step 5.)
        if (made && 'solids' in made && made.mother && 'sections' in made.mother) for (const section of made.mother.sections) { transfer.add(section.positions.buffer as ArrayBuffer); transfer.add(section.index.buffer as ArrayBuffer); transfer.add(section.turns.buffer as ArrayBuffer); }
      }
    }
    scope.postMessage({ type: 'result', id: request.id, buffers: sent }, [...transfer]);
  } catch (error) {
    // Whether memory ran out (worker-stop.ts), asked of the modules that answered, before a fresh one takes a stopped
    // one's place: the mesher's own, or the volume kernel's, refused an allocation since the request began (a kernel
    // started for this job, since it was made). The worker answers in the failure's own words, as Bake SDF, To SDF,
    // Slice and the display show them, and says so beside them: Export STL and the panels then say it in theirs.
    // (Not of a job dropped because it was asked to.)
    let memory = !(error instanceof Error && error.name === 'AbortError')
      && (ranOutOfMemory(error, refused) || (!!kernel && kernel.refused > (kernel === held ? heldRefused : 0)));
    // A job that failed on a grid read from the store: that record is not read again.
    if (lookup && grids && !(error instanceof Error && error.name === 'AbortError')) distrustGrids(lookup, grids);
    // A trapped CPU operation may leave native temporary allocations alive.
    // Start the next volume request with a fresh kernel instance instead.
    if (request.type === 'mesh' && needsVolumeCPU(request.job) && !(error instanceof Error && error.name === 'AbortError')) nano = undefined;
    // A trap (a Rust panic or an out-of-bounds access) can leave the mesher's
    // caches half-written too: continue on a fresh instance with empty caches,
    // so one failed edit never breaks the ones after it.
    // Without room in the browser for the fresh instance, the worker cannot go on (`gone`), and its answer still
    // goes: with no id, as when it could not read a request, so that its queue fails the jobs that wait, puts it away
    // and starts another worker for the next job (sdf-worker-queue.ts). That is the browser out of memory, whatever
    // had stopped the module. (The fresh instance was made outside any try of its own, before the answer: no answer
    // went, and the job waited for ever.)
    let gone = false;
    if (error instanceof WebAssembly.RuntimeError && compiled) {
      try { clearVolumeCaches(); } catch { /* The old instance is discarded below. */ }
      nano = undefined;
      try { wasm = new WebAssembly.Instance(compiled).exports as unknown as SDFWasm; setGeometryCore(wasm); }
      catch (failure) { gone = true; memory ||= noRoom(failure); }
    }
    scope.postMessage({ type: 'error', id: request.type === 'mesh' && !gone ? request.id : null,
      error: error instanceof Error ? error.message : String(error), ...(memory ? { memory } : {}) });
  } finally { if (request.type === 'mesh') abandoned.delete(request.id); }
};
