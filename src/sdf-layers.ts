// A primitive group's build spread over several workers (rust/src/sdf.rs
// `sdf_build_shapes_part`, `sdf_finish_shapes`): each builds some cell layers
// along z of the same lattice, the layers join in order, and the joined
// triangles are finished (limit check, sharpening) as one build finishes its
// own. Before sharpening, each worker also works out what it can of it for
// its own layers (rust/src/sharp.rs `ahead`), which the finish reads instead
// of working out again. The result is the same bytes as building the whole
// group at once.

import { SDF_SHAPE_RECORD } from './sdf-primitives';
import { weldJoin, type Finished, type FinishOwner } from './geometry-core';

/** What every worker needs to build part of a group: its records, contour and
 * bounds as `sdf_build_shapes` reads them, the step, and its assemblies;
 * `ahead` when the joined parts are to be sharpened (each part then works
 * out what it can of that). */
export type LayersRequest = {
  data: Float32Array; count: number; contourCount: number; boundsOffset: number; step: number; assemblies: number[][];
  ahead?: boolean; outgoing?: boolean;
};
export type LayerPart = [from: number, to: number];
/** One part's triangles, before sharpening, and what its worker worked out
 * ahead for sharpening them joined (opaque words for `sdf_finish_shapes`). */
export type BuiltLayers = { triangles: Float32Array; known?: Uint32Array };

export interface LayersWasm {
  memory: WebAssembly.Memory;
  sdf_alloc(count: number): number;
  sdf_free(pointer: number, count: number): void;
  sdf_result_count(): number;
  sdf_result_status?(): number;
  sdf_result_free(pointer: number, count: number): void;
  sdf_set_assemblies?(input: number, count: number): number;
  sdf_set_export?(enabled: number): void;
  sdf_shapes_cells?(bounds: number, step: number, out: number): number;
  sdf_shapes_work?(input: number, count: number, contour: number, contourCount: number, bounds: number, step: number, out: number, layers: number): number;
  sdf_build_shapes_part?(input: number, count: number, contour: number, contourCount: number, bounds: number, step: number, from: number, to: number,
    ahead: number): number;
  sdf_known_count?(): number;
  sdf_known_take?(): number;
  sdf_known_free?(pointer: number, count: number): void;
  sdf_finish_shapes?(input: number, count: number, contour: number, contourCount: number, bounds: number, step: number,
    triangles: number, floats: number, sharpen: number, known: number, knownCount: number): number;
}

/** The ways to build a group in the calling worker: all at once, one part,
 * or parts joined in order and finished. */
export type LayerBuild = {
  whole(): Float32Array; part(part: LayerPart): BuiltLayers; join(parts: BuiltLayers[]): Float32Array;
};

/** The ways to finish a group's triangles in the calling worker (local
 * space, welded; geometry-core.ts finishTriangles): all at once, one slice,
 * or slices joined in order. */
export type LayerFinish = {
  whole(): Finished; slice(triangles: Float32Array): Finished; join(slices: Finished[]): Finished;
};

/** Workers that build a group's layers beside this one (chunk-helpers.ts). */
export interface LayerHelpers {
  /** How many workers build at once, this one included. */
  readonly count: number;
  /** The group's finished triangles: its parts (from `parts`, asked only
   * when spreading) built here and by the helpers, then joined, or built at
   * once here when that has lately been faster per cell. Either way the
   * same bytes. */
  build(request: LayersRequest, parts: () => LayerPart[], cells: number, build: LayerBuild): Promise<Float32Array>;
  /** The group's triangles in local space and welded: in slices here and by
   * the helpers (each slice finished on its own, then joined), or at once
   * here when that has lately been faster per triangle. The same bytes. */
  finish?(triangles: Float32Array, owners: FinishOwner[], finish: LayerFinish): Promise<Finished>;
}

/** Fewer triangles finish at once: messages would cost what slices save
 * (a drag preview's finish takes a few milliseconds). */
export const SPREAD_FINISH_TRIANGLES = 32_768;

/** `triangles` (21 floats each) in `count` runs of about equal length, in
 * order; each its own copy, to hand to a helper (the first one read in
 * place with `firstInPlace`, for the worker that keeps it). */
export function splitTriangles(triangles: Float32Array, count: number, firstInPlace = false): Float32Array[] {
  const total = triangles.length / 21, runs: Float32Array[] = [];
  for (let k = 0; k < count; k++) {
    const from = Math.floor(total * k / count), to = Math.floor(total * (k + 1) / count);
    runs.push(k === 0 && firstInPlace ? triangles.subarray(0, to * 21) : triangles.slice(from * 21, to * 21));
  }
  return runs;
}

/** Slices finished on their own, joined: each owner's welds joined in order
 * (geometry-core.ts weldJoin), as if finished at once. */
export function joinFinished(slices: Finished[]): Finished {
  const owners = slices[0]?.outputs.length ?? 0;
  return {
    sampled: slices.reduce((sum, slice) => sum + slice.sampled, 0),
    kept: slices.reduce((sum, slice) => sum + slice.kept, 0),
    outputs: Array.from({ length: owners }, (_, owner) => weldJoin(slices.map(slice => slice.outputs[owner]))),
  };
}

/** Lattices with fewer cells build at once: spreading them saves a
 * millisecond or two at most, and the messages can cost as much. */
export const SPREAD_CELLS = 16_384;
/** Spreading is timed apart below and above this many cells (drag previews
 * and finished updates, roughly): it can pay for one and not the other. */
export const SMALL_SPREAD_CELLS = 65_536;

export const LIMIT_MESSAGE = 'SDF sampling or triangle output limit exceeded, or the transform is degenerate. Lower SDF detail or check the transform.';

/** Assemblies (rows of bit, scope bit, operation and blend; sdf-scope.ts) for
 * the next build call, which consumes them. None clears any left over. */
export function setAssemblies(wasm: LayersWasm, rows: number[][]) {
  if (!wasm.sdf_set_assemblies) return;
  if (!rows.length) { wasm.sdf_set_assemblies(0, 0); return; }
  const data = Float32Array.from(rows.flat()), pointer = wasm.sdf_alloc(data.length);
  if (!pointer) throw new Error('Rust could not allocate the SDF assembly buffer');
  try {
    new Float32Array(wasm.memory.buffer, pointer, data.length).set(data);
    if (!wasm.sdf_set_assemblies(pointer, rows.length)) throw new Error('The subtracting groups could not be read.');
  } finally { wasm.sdf_free(pointer, data.length); }
}

/** Whether this build of the module can spread a group's layers. */
export function canSpread(wasm: LayersWasm): boolean {
  return !!wasm.sdf_shapes_cells && !!wasm.sdf_build_shapes_part && !!wasm.sdf_finish_shapes;
}

// Calls `run` with the request's data in Rust memory (records, contour,
// bounds) and `extra` floats after it.
function withData<T>(wasm: LayersWasm, request: LayersRequest, extra: number, run: (pointer: number) => T,
  failure = 'Rust could not allocate the SDF sampling buffer'): T {
  const pointer = wasm.sdf_alloc(request.data.length + extra);
  if (!pointer) throw new Error(failure);
  try {
    new Float32Array(wasm.memory.buffer, pointer, request.data.length).set(request.data);
    return run(pointer);
  } finally { wasm.sdf_free(pointer, request.data.length + extra); }
}

// The result of the last build call, copied out and freed.
function result(wasm: LayersWasm, pointer: number): Float32Array {
  const count = wasm.sdf_result_count();
  if (wasm.sdf_result_status?.()) throw new Error(LIMIT_MESSAGE);
  if (!pointer || !count) return new Float32Array();
  try { return new Float32Array(wasm.memory.buffer, pointer, count).slice(); }
  finally { wasm.sdf_result_free(pointer, count); }
}

/** The lattice's cells along x, y and z, as Rust counts them; layers are along z. */
export function latticeCells(wasm: LayersWasm, request: LayersRequest): [number, number, number] {
  return withData(wasm, request, 3, pointer => {
    const out = pointer + request.data.length * 4;
    if (!wasm.sdf_shapes_cells!(pointer + request.boundsOffset * 4, request.step, out)) throw new Error(LIMIT_MESSAGE);
    const [x, y, z] = new Float32Array(wasm.memory.buffer, out, 3);
    return [x, y, z];
  });
}

/** Roughly how much work each block of four cell layers takes to sample and
 * triangulate (rust/src/sdf.rs `layer_work`), or null when this build of the
 * module cannot tell. `cells`: the lattice's cell layers. */
export function layerWork(wasm: LayersWasm, request: LayersRequest, cells: number): Float32Array | null {
  if (!wasm.sdf_shapes_work) return null;
  const layers = Math.ceil((cells + 1) / 4);
  return withData(wasm, request, layers, pointer => {
    const out = pointer + request.data.length * 4;
    setAssemblies(wasm, request.assemblies);
    if (!wasm.sdf_shapes_work!(pointer, request.count, pointer + request.count * SDF_SHAPE_RECORD * 4, request.contourCount,
      pointer + request.boundsOffset * 4, request.step, out, layers)) return null;
    return new Float32Array(wasm.memory.buffer, out, layers).slice();
  });
}

/** Parts of whole blocks of four layers, at most `workers` of them and none
 * under eight layers (one part when it is not worth it), with about equal
 * `work` each (per block, as layerWork gives it), or equal layers without it. */
export function splitLayers(layers: number, workers: number, work?: ArrayLike<number>): LayerPart[] {
  const blocks = Math.ceil(layers / 4), parts = Math.min(workers, Math.floor(blocks / 2));
  if (parts < 2) return [[0, layers]];
  // Prefix sums of the blocks' weights; each part ends where they come
  // nearest its share, keeping two blocks for it and each part after it.
  const prefix = [0];
  for (let b = 0; b < blocks; b++) prefix.push(prefix[b] + (work ? 1 + Math.max(0, work[b] || 0) : 1));
  const edges = [0];
  for (let k = 1; k < parts; k++) {
    const share = k * prefix[blocks] / parts;
    let b = prefix.findIndex(sum => sum >= share);
    if (share - prefix[b - 1] < prefix[b] - share) b--;
    edges.push(Math.min(Math.max(b, edges[k - 1] + 2), blocks - 2 * (parts - k)));
  }
  return edges.map((from, k) => [from * 4, k + 1 < parts ? edges[k + 1] * 4 : layers] as LayerPart);
}

/** The triangles of one part's layers, before sharpening, with what the
 * part works out ahead for sharpening when the request asks. A part of a
 * build that leaves Esper (`request.outgoing`) is built as outgoing: the
 * care such a build takes changes the mesher's own triangles, not only
 * their sharpening, so its parts must know (scripts/slice-apart-outgoing.test.mjs). */
export function buildLayers(wasm: LayersWasm, request: LayersRequest, [from, to]: LayerPart): BuiltLayers {
  return withData(wasm, request, 0, pointer => {
    setAssemblies(wasm, request.assemblies);
    if (request.outgoing) wasm.sdf_set_export?.(1);
    let built: number;
    try {
      built = wasm.sdf_build_shapes_part!(pointer, request.count, pointer + request.count * SDF_SHAPE_RECORD * 4, request.contourCount,
        pointer + request.boundsOffset * 4, request.step, from, to, request.ahead ? 1 : 0);
    } finally { if (request.outgoing) wasm.sdf_set_export?.(0); }
    // Taken first, so a refused build does not keep it.
    const known = takeKnown(wasm);
    return { triangles: result(wasm, built), ...(known ? { known } : {}) };
  });
}

// What the last part build worked out ahead, copied out and freed.
function takeKnown(wasm: LayersWasm): Uint32Array | undefined {
  const count = wasm.sdf_known_count?.() ?? 0;
  if (!count || !wasm.sdf_known_take || !wasm.sdf_known_free) return undefined;
  const pointer = wasm.sdf_known_take();
  if (!pointer) return undefined;
  try { return new Uint32Array(wasm.memory.buffer, pointer, count).slice(); }
  finally { wasm.sdf_known_free(pointer, count); }
}

/** Parts joined in order and finished as one build: refused above the
 * output limit, sharpened unless `sharpen` is false, reading what the parts
 * worked out ahead. */
export function finishLayers(wasm: LayersWasm, request: LayersRequest, parts: BuiltLayers[], sharpen: boolean): Float32Array {
  const floats = parts.reduce((sum, part) => sum + part.triangles.length, 0);
  const words = sharpen ? parts.reduce((sum, part) => sum + (part.known?.length ?? 0), 0) : 0;
  return withData(wasm, request, floats + words, pointer => {
    const triangles = pointer + request.data.length * 4, memory = new Float32Array(wasm.memory.buffer, triangles, floats);
    let at = 0;
    for (const part of parts) { memory.set(part.triangles, at); at += part.triangles.length; }
    const known = triangles + floats * 4, table = new Uint32Array(wasm.memory.buffer, known, words);
    at = 0;
    for (const part of parts) if (words && part.known) { table.set(part.known, at); at += part.known.length; }
    setAssemblies(wasm, request.assemblies);
    // Triangles that leave Esper take the care along a Slice's cut (SDFJob.outgoing).
    if (request.outgoing) wasm.sdf_set_export?.(1);
    let finished: number;
    try {
      finished = wasm.sdf_finish_shapes!(pointer, request.count, pointer + request.count * SDF_SHAPE_RECORD * 4, request.contourCount,
        pointer + request.boundsOffset * 4, request.step, triangles, floats, sharpen ? 1 : 0, words ? known : 0, words);
    } finally { if (request.outgoing) wasm.sdf_set_export?.(0); }
    return result(wasm, finished);
  }, LIMIT_MESSAGE); // Parts too large to join are over the output limit too.
}
