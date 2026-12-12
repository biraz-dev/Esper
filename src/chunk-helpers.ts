import ChunkWorker from './chunk-worker?worker&inline';
import { conversionInstanceBytes, volumeBytes, type ChunkJob, type ConvertRequest, type FieldPart, type FieldRequest, type VolumeCPU } from './volume-kernel';
import type { VolumeHelpers } from './volume';
import { SMALL_SPREAD_CELLS, SPREAD_FINISH_TRIANGLES, splitTriangles, type LayerBuild, type LayerFinish, type LayerHelpers, type LayerPart,
  type LayersRequest } from './sdf-layers';
import type { Finished, FinishOwner } from './geometry-core';
import { helpersFor } from './performance-choices';
import type { MatrixSpread, RaysPart } from './matrix-release';
import type { FinishedSolid } from './matrix-make';

type Reply = { id: number; meshed?: Float32Array[]; part?: FieldPart; converted?: Uint8Array; classified?: Uint8Array; layers?: Float32Array; known?: Uint32Array;
  finished?: Finished; rays?: RaysPart; overlaps?: Float32Array; solid?: FinishedSolid; error?: string };
type Pending = { resolve: (reply: Reply) => void; reject: (error: Error) => void };
// Each helper remembers which grid it holds under each volume id: a restarted
// kernel numbers its volumes from 1 again, so ids alone could mismatch. The
// map is in order of use; the helper's copies stay within HELPER_VOLUME_BYTES.
type Helper = { worker: Worker; pending: Map<number, Pending>; volumes: Map<number, { grid: Uint8Array; bytes: number }> };
/** The pool: its work, and `close` to stop every helper (work still asked of
 * it is then done in the calling worker). */
export type ChunkHelpers = VolumeHelpers & LayerHelpers & { close(): void; matrix: MatrixSpread };
// Helpers a Matrix pass shares its rays with at most: each holds a copy of
// the pass's mesh and its search tree (some 20 MB for 130,000 triangles).
const MATRIX_HELPERS = 7;
// And their copies of one pass's mesh stay within this (about 139 bytes a
// triangle each, and as much again inside the helper's module, whose memory
// never shrinks): a million-triangle mesh is shared with one helper.
const MATRIX_HELPER_BYTES = 256 * 1024 * 1024;
const HELPER_VOLUME_BYTES = 64 * 1024 * 1024;
// Runs of block columns per instance in a conversion, dealt in turn: enough
// that each instance's share spans the form evenly.
const CONVERT_RUNS = 4;
// A conversion grows each instance it runs on to some 15 times its mesh's
// bytes (its triangles, their distance BVHs and its runs:
// conversionInstanceBytes), and an instance never returns memory: the
// helpers one conversion takes stay within this. A mesh of the most
// triangles a conversion takes (two million, 72 MB: 1,038 MiB an instance)
// is shared with one helper, and one of up to 1.2 million with two.
const CONVERT_HELPER_BYTES = 1280 * 1024 * 1024;
// Runs of a source's triangles per instance when deciding which bound it
// from outside: buried parts cluster, so each instance's share is spread.
const CLASSIFY_RUNS = 4;

// Helper workers for the SDF worker, each with its own instance of the Rust
// module. Work is dealt out (chunks by sample count, largest first, to the
// least loaded; field samples in equal runs; a primitive group's cell layers
// in parts), the calling worker does its own share meanwhile, and results
// come back in order. A helper that fails leaves its share to the calling
// worker. `choice`: how many to start (Settings → Performance), or null for
// the default (performance-choices.ts). Null when no helper can start.
export function createChunkHelpers(module: WebAssembly.Module, nano: () => VolumeCPU,
  volumeAllowance = HELPER_VOLUME_BYTES, choice: number | null = null): ChunkHelpers | null {
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 1 : 1;
  const wanted = helpersFor(choice, cores);
  const helpers: Helper[] = [];
  let serial = 0, broken = false;
  try {
    for (let i = 0; i < wanted; i++) {
      const helper: Helper = { worker: new ChunkWorker(), pending: new Map(), volumes: new Map() };
      helper.worker.onmessage = (event: MessageEvent<Reply>) => {
        const entry = helper.pending.get(event.data.id);
        if (!entry) return;
        helper.pending.delete(event.data.id);
        if (event.data.error !== undefined) entry.reject(new Error(event.data.error)); else entry.resolve(event.data);
      };
      helper.worker.onerror = event => {
        event.preventDefault(); broken = true;
        for (const entry of helper.pending.values()) entry.reject(new Error(event.message || 'A volume helper failed.'));
        helper.pending.clear();
      };
      helper.worker.postMessage({ type: 'init', module });
      helpers.push(helper);
    }
  } catch { /* Nested workers unavailable: work in the calling worker. */ }
  if (!helpers.length) return null;
  // Spreading work pays only when cores are free: a busy machine (or a software
  // renderer sharing the CPU) can make it slower. Each kind of work therefore
  // measures both ways and keeps the faster; results are identical either way.
  // Primitive groups: small lattices (drag previews) and large ones apart.
  const meshing = chooser(), combining = chooser(), layering = [chooser(), chooser()], finishing = [chooser(), chooser()];
  // How each field's operands were last sampled (see `field`), the least recently used first.
  const regions = new Map<string, 'local' | 'spread'>(), decoder = new TextDecoder();
  // A helper's reply, or null when it could not answer (its share is then done here).
  const ask = (helper: Helper, message: object, transfer: Transferable[] = []) => new Promise<Reply>((resolve, reject) => {
    const id = ++serial;
    helper.pending.set(id, { resolve, reject });
    helper.worker.postMessage({ ...message, id }, transfer);
  }).catch(() => null);

  // Which of a source's triangles bound it from outside (ConvertRequest.decided):
  // runs dealt to `taken` and this worker in turn, joined; a helper that
  // fails leaves its runs to this worker.
  const classify = async (local: VolumeCPU, taken: Helper[], positions: Float32Array, count: number, runs: number) => {
    const replies = taken.map((helper, h) => ask(helper, { type: 'classify', positions, first: h + 1, step: count, parts: runs }));
    const parts = [local.externalRuns(positions, 0, count, runs)];
    (await Promise.all(replies)).forEach((reply, h) => parts.push(reply?.classified ?? local.externalRuns(positions, h + 1, count, runs)));
    return local.joinExternal(parts);
  };

  // Matrix (matrix-release.ts): each `open` is a pass; a helper answers only
  // for the pass it holds, so what is still asked for an older one is refused.
  let matrixPass = 0;
  // Make blocks' pieces, each on the helper with the fewest still to finish (they take seconds each).
  const solidsHeld = new Array<number>(helpers.length).fill(0);
  const matrix: MatrixSpread = {
    async solid(corners, tolerance) {
      if (broken) return null;
      const h = solidsHeld.indexOf(Math.min(...solidsHeld));
      solidsHeld[h]++;
      try { return (await ask(helpers[h], { type: 'matrix-solid', corners, tolerance }))?.solid ?? null; } finally { solidsHeld[h]--; }
    },
    get count() { return broken ? 0 : Math.min(helpers.filter((_, h) => !solidsHeld[h]).length, MATRIX_HELPERS); },
    open(prepared, pulls, params) {
      const pass = ++matrixPass;
      // As many helpers as keep their copies of the mesh within the allowance.
      // (Not those still finishing one of Make blocks' pieces, as after a Cancel: the pass would wait behind it.)
      const taken = broken ? [] : helpers.filter((_, h) => !solidsHeld[h]).slice(0, Math.min(MATRIX_HELPERS, Math.floor(MATRIX_HELPER_BYTES / Math.max(1, prepared.mesh.byteLength))));
      // (Each takes its own copy; no reply is awaited: a helper reads its messages in order.)
      for (const helper of taken) void ask(helper, { type: 'matrix-load', pass, mesh: prepared.mesh, area: prepared.area, doubt: prepared.doubt, pulls, params });
      const answered = new Set<number>();
      let open = true;
      return {
        count: taken.length, pulls, params,
        async rays(h, points) {
          if (!open || broken) return null;
          const rays = (await ask(taken[h], { type: 'matrix-rays', pass, points }, [points.buffer]))?.rays ?? null;
          if (rays) answered.add(h);
          return rays;
        },
        async overlaps(h, points, index, ways, most) {
          if (!open || broken) return null;
          const overlaps = (await ask(taken[h], { type: 'matrix-overlaps', pass, points, index, ways, most }, [points.buffer, index.buffer]))?.overlaps ?? null;
          if (overlaps) answered.add(h);
          return overlaps;
        },
        answered: () => answered.size,
        close() {
          if (!open) return;
          open = false;
          for (const helper of taken) void ask(helper, { type: 'matrix-release', pass });
        },
      };
    },
  };

  return {
    count: helpers.length + 1,
    matrix,
    close() {
      broken = true;
      for (const helper of helpers) {
        helper.worker.terminate();
        for (const entry of helper.pending.values()) entry.reject(new Error('The helpers were closed.'));
        helper.pending.clear();
      }
    },
    // A warm-up always spreads, so every helper's caches fill, and is not timed.
    async mesh(jobs: ChunkJob[], warm = false) {
      const units = jobs.reduce((sum, job) => sum + job.values.length, 0), started = performance.now();
      if (broken || (!warm && meshing.pick() === 'local')) {
        const meshed = jobs.map(job => nano().meshChunk(job));
        meshing.record('local', performance.now() - started, units);
        return meshed;
      }
      const loads = new Array(helpers.length + 1).fill(0), bins: number[][] = loads.map(() => []);
      const order = jobs.map((_, i) => i).sort((a, b) => jobs[b].values.length - jobs[a].values.length || a - b);
      for (const i of order) {
        const bin = loads.indexOf(Math.min(...loads));
        bins[bin].push(i); loads[bin] += jobs[i].values.length;
      }
      const replies = helpers.map((helper, h) => bins[h + 1].length ? ask(helper, { type: 'mesh', jobs: bins[h + 1].map(i => jobs[i]) }) : Promise.resolve(null));
      const meshed: Float32Array[] = new Array(jobs.length);
      for (const i of bins[0]) meshed[i] = nano().meshChunk(jobs[i]);
      const results = await Promise.all(replies);
      results.forEach((reply, h) => bins[h + 1].forEach((i, k) => { meshed[i] = reply?.meshed ? reply.meshed[k] : nano().meshChunk(jobs[i]); }));
      if (!warm) meshing.record('spread', performance.now() - started, units);
      return meshed;
    },
    // A mesh's conversion: its block columns cut into more runs than there
    // are instances, dealt in turn (helper h takes runs h + 1, h + 1 + n and
    // so on, this worker runs 0, n, …), so each takes a share of every part
    // of the form. Joined, the runs make the grid one instance makes, byte
    // for byte; a helper that fails leaves its runs to this worker. Always
    // spread: the columns are independent, and each is heavy. A large mesh
    // takes fewer helpers (CONVERT_HELPER_BYTES).
    async convert(request: ConvertRequest) {
      const local = nano(), taken = broken ? [] : helpers.slice(0, convertHelpers(request.positions.byteLength));
      if (!taken.length) return local.convert(request.positions, request.settings, request.external);
      const count = taken.length + 1, runs = count * CONVERT_RUNS;
      // Which of a source's triangles bound it from outside is decided once,
      // its runs dealt out as the columns are, unless this worker knows already.
      if (request.external && !request.decided && local.canShareExternal) {
        const decided = local.knownExternal(request.positions) ?? await classify(local, taken, request.positions, count, count * CLASSIFY_RUNS);
        request = { ...request, decided };
      }
      const replies = taken.map((helper, h) => ask(helper, { type: 'convert', request, first: h + 1, step: count, parts: runs }));
      const parts = [local.convertParts(request, 0, count, runs)];
      (await Promise.all(replies)).forEach((reply, h) => parts.push(reply?.converted ?? local.convertParts(request, h + 1, count, runs)));
      return local.joinConversion(parts, request.settings);
    },
    async field(request: FieldRequest, warm = false, abandoned: () => boolean = () => false) {
      // Exact distances near a converted mesh stay cached in the instance
      // that computed them (rust/src/field.rs volume_samples), so a field
      // combined the other way than before finds few of them: alternating,
      // as the chooser does at first, the second settled update of a sphere
      // blended into a 300k-triangle import took twice as long with three
      // helpers as on one thread. A field whose operands were last sampled
      // one way (their cache keys: a converted mesh's pose, the lattice's
      // step and offset) is combined that way again and not timed, so the
      // chooser compares fields new to both ways.
      const region = request.keys.length ? decoder.decode(request.keys) : '', held = region ? regions.get(region) : undefined;
      const started = performance.now(), mode = broken ? 'local' : warm ? 'spread' : held ?? combining.pick();
      if (region && !broken) {
        regions.delete(region); regions.set(region, mode);
        for (const old of regions.keys()) { if (regions.size <= FIELD_REGIONS) break; regions.delete(old); }
      }
      const { fine, lattice, ...shared } = request, parts = mode === 'local' ? 1 : helpers.length + 1;
      const subsets = dealSamples(fine, lattice, parts);
      const replies = helpers.map((helper, h) => {
        const subset = subsets[h + 1];
        if (!subset?.length) return Promise.resolve(null);
        const volumes = shared.volumes.filter(volume => helper.volumes.get(volume.id)?.grid !== volume.grid);
        for (const volume of shared.volumes) {
          helper.volumes.delete(volume.id);
          helper.volumes.set(volume.id, { grid: volume.grid, bytes: volumeBytes(volume.grid, volume.triangles) });
        }
        // Forget the least recently used copies beyond the allowance; the
        // helper frees them before adding this request's volumes.
        const drop: number[] = [], needed = new Set(shared.volumes.map(volume => volume.id));
        let bytes = 0;
        for (const entry of helper.volumes.values()) bytes += entry.bytes;
        for (const [id, entry] of helper.volumes) {
          if (bytes <= volumeAllowance) break;
          if (needed.has(id)) continue;
          helper.volumes.delete(id); drop.push(id); bytes -= entry.bytes;
        }
        return ask(helper, { type: 'field', request: { ...shared, volumes }, subset, drop }).then(reply => {
          // A failed helper may hold partial volumes: send them again next time.
          if (!reply) helper.volumes.clear();
          return reply;
        });
      });
      const local = nano(), pieces: { subset: Uint32Array; part: FieldPart }[] = [];
      // This worker's share, in slices with a pause between them, so a job
      // the queue abandons (a drag began) stops within one slice rather than
      // after the whole share. The merged field is the same either way.
      for (let begin = 0; begin < subsets[0].length; begin += FIELD_SLICE) {
        if (begin) { await pause(); if (abandoned()) throw superseded(); }
        const subset = subsets[0].subarray(begin, begin + FIELD_SLICE);
        pieces.push({ subset, part: local.fieldPart(shared.plan, shared.keys, shared.available, subset) });
      }
      const results = await Promise.all(replies);
      results.forEach((reply, h) => {
        const subset = subsets[h + 1];
        if (!subset?.length) return;
        pieces.push({ subset, part: reply?.part ?? local.fieldPart(shared.plan, shared.keys, shared.available, subset) });
      });
      if (!warm && !held) combining.record(mode, performance.now() - started, fine.length);
      return pieces;
    },
    // The first part here, the others one per helper (sdf-layers.ts).
    async build(request: LayersRequest, split: () => LayerPart[], cells: number, build: LayerBuild) {
      const timing = layering[cells < SMALL_SPREAD_CELLS ? 0 : 1];
      const started = performance.now(), mode = broken ? 'local' : timing.pick();
      const parts = mode === 'spread' ? split() : [];
      if (parts.length < 2 || parts.length > helpers.length + 1) {
        const triangles = build.whole();
        timing.record('local', performance.now() - started, cells);
        return triangles;
      }
      const replies = parts.slice(1).map((part, h) => ask(helpers[h], { type: 'layers', request, part }));
      const built = [build.part(parts[0])];
      const results = await Promise.all(replies);
      results.forEach((reply, h) => built.push(reply?.layers ? { triangles: reply.layers, known: reply.known } : build.part(parts[h + 1])));
      const triangles = build.join(built);
      timing.record('spread', performance.now() - started, cells);
      return triangles;
    },
    // The first slice here, the others one per helper (sdf-layers.ts).
    async finish(triangles: Float32Array, owners: FinishOwner[], finish: LayerFinish) {
      // Joining slices welds each one's distinct vertices again, from a
      // table too large to stay in cache on big meshes: those learn apart.
      const count = triangles.length / 21, started = performance.now(), timing = finishing[count < LARGE_FINISH_TRIANGLES ? 0 : 1];
      const mode = broken || count < SPREAD_FINISH_TRIANGLES ? 'local' : timing.pick();
      if (mode === 'local') {
        const finished = finish.whole();
        if (count >= SPREAD_FINISH_TRIANGLES) timing.record('local', performance.now() - started, count);
        return finished;
      }
      // Slices sent away are moved, not copied: one a helper fails is cut
      // again from `triangles` and finished here. This worker's own is read
      // in place.
      const slices = splitTriangles(triangles, helpers.length + 1, true);
      const replies = slices.slice(1).map((slice, h) => ask(helpers[h], { type: 'finish', triangles: slice, owners }, [slice.buffer]));
      const done = [finish.slice(slices[0])];
      const results = await Promise.all(replies);
      results.forEach((reply, h) => done.push(reply?.finished ?? finish.slice(splitTriangles(triangles, helpers.length + 1)[h + 1])));
      const finished = finish.join(done);
      timing.record('spread', performance.now() - started, count);
      return finished;
    },
  };
}

/** How many helpers share the conversion of a mesh of `meshBytes` of coordinates (CONVERT_HELPER_BYTES). */
export const convertHelpers = (meshBytes: number) => Math.floor(CONVERT_HELPER_BYTES / conversionInstanceBytes(meshBytes));
// Triangle counts from which finishing is timed apart (see `finish`).
const LARGE_FINISH_TRIANGLES = 200_000;
// Fields whose way of sampling is remembered: more than a session's poses
// and lattices in use at once (a converted mesh's settled and drag lattices).
const FIELD_REGIONS = 32;
// Samples this worker combines between pauses (about 30 ms of work).
const FIELD_SLICE = 49_152;
const superseded = () => Object.assign(new Error('Superseded SDF rebuild'), { name: 'AbortError' });
// Yield to this worker's event loop (so an 'abandon' message is read) without
// the clamping of nested timers.
function pause() {
  return new Promise<void>(resolve => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => { channel.port1.close(); resolve(); };
    channel.port2.postMessage(0);
  });
}

// Deal a field's samples to `parts` by the world 8x8x8 block they fall in, so
// the same region goes to the same instance pose after pose and its cached
// operand samples keep being reused.
function dealSamples(fine: Uint32Array, lattice: { index: number[]; dims: number[] }, parts: number): Uint32Array[] {
  if (parts === 1) return [fine];
  const [nx, ny] = lattice.dims, [ix, iy, iz] = lattice.index, owner = new Uint8Array(fine.length), counts = new Uint32Array(parts);
  // A block's hash is its column's term with its row's: the columns' worked
  // out once, a row's once per run of samples in it (a field's samples come
  // in lattice order). Its part is the hash as an unsigned number modulo the
  // parts, taken here without numbers past 2^31 (the hash halved, then its
  // low bit), which a JavaScript engine would make floating point: three to
  // four times as fast for the half million samples of a settled update.
  const columns = new Int32Array(nx);
  for (let x = 0; x < nx; x++) columns[x] = Math.imul(Math.floor((ix + x) / 8), 73856093);
  for (let j = 0; j < fine.length;) {
    const row = Math.floor(fine[j] / nx), start = row * nx, end = start + nx;
    const across = Math.imul(Math.floor((iy + row % ny) / 8), 19349663) ^ Math.imul(Math.floor((iz + Math.floor(row / ny)) / 8), 83492791);
    for (; j < fine.length; j++) {
      const i = fine[j];
      if (i < start || i >= end) break;
      const hash = columns[i - start] ^ across, part = (((hash >>> 1) % parts) * 2 + (hash & 1)) % parts;
      owner[j] = part; counts[part]++;
    }
  }
  const subsets = Array.from(counts, count => new Uint32Array(count)), filled = new Uint32Array(parts);
  for (let j = 0; j < fine.length; j++) { const part = owner[j]; subsets[part][filled[part]++] = fine[j]; }
  return subsets;
}

// Picks 'spread' or 'local' by measured time per unit of work: alternating
// for the first eight calls, then the faster recent median, re-trying the
// other way every 32nd call in case conditions changed.
function chooser() {
  const times = { local: [] as number[], spread: [] as number[] };
  let calls = 0;
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1];
  return {
    pick(): 'local' | 'spread' {
      calls++;
      if (calls <= 8 || !times.local.length || !times.spread.length) return calls % 2 ? 'spread' : 'local';
      const better = median(times.local) <= median(times.spread) ? 'local' : 'spread';
      return calls % 32 === 0 ? (better === 'local' ? 'spread' : 'local') : better;
    },
    record(mode: 'local' | 'spread', ms: number, units: number) {
      if (units <= 0) return;
      const list = times[mode];
      list.push(ms / units);
      if (list.length > 8) list.shift();
    },
  };
}
