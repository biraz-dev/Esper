import { MAX_NATIVE_VOLUME_MB, VOLUME_TRIANGLE_LIMIT, type VolumeSettings } from './volume-types';

export interface VolumeKernel {
  memory: WebAssembly.Memory;
  _initialize?(): void;
  nv_alloc(bytes: number): number;
  nv_free(pointer: number, bytes: number): void;
  nv_from_mesh(positions: number, triangles: number, voxelSize: number, bandVoxels: number, maxBytes: number): number;
  nv_from_mesh_external?(positions: number, triangles: number, voxelSize: number, bandVoxels: number, maxBytes: number): number;
  nv_from_mesh_parts?(positions: number, triangles: number, voxelSize: number, bandVoxels: number, maxBytes: number, external: number,
    first: number, step: number, parts: number, decided: number, decidedLength: number): number;
  nv_from_mesh_join?(parts: number, length: number, maxBytes: number): number;
  nv_external_runs?(positions: number, triangles: number, first: number, step: number, parts: number): number;
  nv_external_join?(runs: number, length: number): number;
  nv_external_known?(positions: number, triangles: number): number;
  nv_result_size(): number;
  nv_status(): number;
  nv_error(): number;
  nv_peak_bytes(): number;
  nv_triangle_limit?(): number;
  nv_conversion_bytes?(triangles: number, x: number, y: number, z: number, voxelSize: number, bandVoxels: number): number;
  nv_sample(grid: number, gridBytes: number, positions: number, count: number, output: number): number;
  nv_sample_extended(grid: number, gridBytes: number, triangles: number, triangleCount: number, positions: number, count: number, output: number, maxBytes: number): number;
  nv_sample_extended_capped?(grid: number, gridBytes: number, triangles: number, triangleCount: number, positions: number, count: number, output: number, maxBytes: number, caps: number, negativeCap: number): number;
  nv_keep_extension_trees?(keep: number): void;
  nv_extension_tree?(triangles: number, triangleCount: number): number;
  nv_grid_meta(grid: number, gridBytes: number, output: number): number;
  nv_grid_encloses?(grid: number, gridBytes: number): number;
  nv_grid_texture?(grid: number, gridBytes: number, maxTexels: number, maxCount: number): number;
  nv_grid_from_samples?(values: number, nx: number, ny: number, nz: number, ox: number, oy: number, oz: number, spacing: number, scale: number, maxBytes: number): number;
  nv_grid_texture_crisp?(grid: number, gridBytes: number, maxTexels: number, maxCount: number, triangles: number, triangleCount: number, degrees: number): number;
  nv_volume_add?(grid: number, gridBytes: number, triangles: number, triangleCount: number, external: number): number;
  nv_volume_drop?(id: number): void;
  nv_volume_bytes?(id: number): number;
  nv_volume_add_as?(id: number, grid: number, gridBytes: number, triangles: number, triangleCount: number, external: number): number;
  nv_field_begin?(plan: number, planLength: number, keys: number, keysLength: number, available: number, count: number): number;
  nv_field_fine?(output: number): void;
  nv_field_part?(plan: number, planLength: number, keys: number, keysLength: number, available: number, subset: number, count: number, values: number, owners: number, flags: number): number;
  nv_field_merge?(subset: number, count: number, values: number, owners: number, flags: number): number;
  nv_field_end?(metrics: number): number;
  nv_field?(plan: number, planLength: number, keys: number, keysLength: number, available: number, metrics: number): number;
  nv_field_read?(values: number, owners: number, stencil: number, count: number): number;
  nv_field_points?(plan: number, planLength: number, keys: number, keysLength: number, points: number, count: number, reach: number, output: number): number;
  nv_field_mesh?(chunk: number, count: number): number;
  nv_field_mesh_plan?(chunk: number, jobs: number): number;
  nv_field_mesh_job?(index: number, values: number, params: number): number;
  nv_field_mesh_put?(index: number, triangles: number, count: number): number;
  nv_field_mesh_assemble?(count: number): number;
  nv_mesh_chunk?(values: number, count: number, params: number): number;
  nv_mesh_chunk_take?(output: number): void;
  nv_field_triangles?(output: number, count: number): number;
  nv_field_finish?(params: number, length: number, counts: number): number;
  nv_field_output_size?(owner: number, sizes: number): number;
  nv_field_output?(owner: number, vertices: number, indices: number): number;
  nv_field_release?(): void;
  nv_field_refined?(output: number): void;
  nv_field_clear_caches?(): void;
  nv_field_let_go?(): void;
  esper_heap_bytes?(): number;
  /** How many allocations the module has been refused (rust/src/lib.rs). */
  esper_alloc_refused?(): number;
}

/** The most bytes a Cage's grid takes (gridFromSamples): the largest the cage note
 * measured is about 10 MB. */
export const SAMPLED_GRID_LIMIT = 256 * 1024 * 1024;
export type VolumeField = { capped: number; recomputed: number; fallbacks: number; skipped: number };
export type FieldOwner = { inverse: ArrayLike<number>; normal: ArrayLike<number>; mirrored: boolean };
export type FinishedField = { sampled: number; kept: number; outputs: { vertices: Float32Array; index: Uint32Array | null }[];
  /** Finer where detailed's work (rust/src/adaptive.rs), when it was asked for. */
  refined?: { marked: number; cells: number; before: number; after: number } };
/** A chunk of a field to mesh: its samples and CHUNK_PARAMS parameters (rust/src/field.rs, nv_field_mesh_job). */
export type ChunkJob = { values: Float32Array; params: Float64Array };
/** How many numbers a chunk job takes: rust/src/field.rs CHUNK_PARAMS. */
export const CHUNK_PARAMS = 17;

/** Mesh one chunk on any instance of the module: owner-tagged triangles. */
export function meshChunk(wasm: VolumeKernel, job: ChunkJob): Float32Array {
  // The parameters are doubles: they start on the multiple of eight after the
  // samples, and the block asked for holds that padding too (after an odd
  // number of samples their last four bytes once lay past it).
  const offset = Math.max(8, (job.values.byteLength + 7) & ~7), bytes = offset + CHUNK_PARAMS * 8, pointer = wasm.nv_alloc(bytes);
  if (!pointer) throw new Error('Volume memory allocation failed. Lower detail or use a smaller mesh.');
  let count: number;
  try {
    const params = pointer + offset;
    new Float32Array(wasm.memory.buffer, pointer, job.values.length).set(job.values);
    new Float64Array(wasm.memory.buffer, params, CHUNK_PARAMS).set(job.params);
    count = wasm.nv_mesh_chunk!(pointer, job.values.length, params);
  } finally { wasm.nv_free(pointer, bytes); }
  if (count < 0) {
    const start = wasm.nv_error(), memory = new Uint8Array(wasm.memory.buffer);
    let end = start;
    while (end < memory.length && end < start + 1024 && memory[end]) end++;
    throw new Error(`Volume: ${new TextDecoder().decode(memory.subarray(start, end))}`);
  }
  const output = wasm.nv_alloc(Math.max(4, count * 4));
  // No buffer for the triangles: release them (a null output takes them uncopied).
  if (!output) { wasm.nv_mesh_chunk_take!(0); throw new Error('Volume memory allocation failed. Lower detail or use a smaller mesh.'); }
  try { wasm.nv_mesh_chunk_take!(output); return new Float32Array(wasm.memory.buffer, output, count).slice(); }
  finally { wasm.nv_free(output, Math.max(4, count * 4)); }
}
// Volumes the field computation can reach, kept in the module by identity:
// the most recent, up to a count and a size (grid, triangles and their
// distance BVH, about twice the triangles), so a session of re-conversions at
// new voxel sizes cannot pin memory the module never returns.
const VOLUME_LIMIT = 8, VOLUME_BYTES = 64 * 1024 * 1024;
export const volumeBytes = (grid: Uint8Array, triangles: Float32Array) => grid.byteLength + triangles.byteLength * 3;
/** What converting a mesh of `meshBytes` of coordinates grows an instance's
 * memory to at the most, and leaves it at, since an instance never returns
 * memory (chunk-helpers.ts shares a conversion with as many helpers as stay
 * within its allowance by this). Measured on sculpts with parts in grooves
 * left out of their distances, converted at one detail and then a finer:
 * 590 and then 695 MB for 47 MB of 1.31 million triangles, 893 and then
 * 1,051 MB for 71 MB of 1.97 million (12.5 and then 14.8 times; a heap peak
 * of 420 bytes a triangle); 8 times with nothing left out. (The worker's own
 * instance holds the volumes its fields read as well: with cuts and exports
 * between changes of detail, a two-million-triangle sculpt's settles at
 * 1,698 MiB, its heap never over 1,437.) */
export const conversionInstanceBytes = (meshBytes: number) => meshBytes * 15 + 8 * 1024 * 1024;

/** A capped field's samples combined on some instance (nv_field_part). */
export type FieldPart = { values: Float32Array; owners: Uint16Array; flags: Uint8Array };
/** What a helper instance needs to combine a field's samples. */
export type FieldRequest = { plan: Float64Array; keys: Uint8Array; available: number; fine: Uint32Array;
  // The lattice's first global index and dims, to deal samples out by world position.
  lattice: { index: number[]; dims: number[] };
  volumes: { id: number; grid: Uint8Array; triangles: Float32Array; external: boolean }[] };

function lastMessage(wasm: VolumeKernel) {
  const start = wasm.nv_error(), memory = new Uint8Array(wasm.memory.buffer);
  let end = start;
  while (end < memory.length && end < start + 1024 && memory[end]) end++;
  return new Error(`Volume: ${new TextDecoder().decode(memory.subarray(start, end))}`);
}
// Copy arrays into the module, run, free; null inputs pass a null pointer.
function withArrays<T>(wasm: VolumeKernel, arrays: (ArrayBufferView | null)[], run: (pointers: number[]) => T): T {
  const sizes = arrays.map(array => (Math.max(8, array?.byteLength ?? 0) + 7) & ~7), pointers: number[] = [];
  try {
    for (const [i, array] of arrays.entries()) {
      const pointer = wasm.nv_alloc(sizes[i]);
      if (!pointer) throw new Error('Volume memory allocation failed. Lower detail or use a smaller mesh.');
      pointers.push(pointer);
      if (array) new Uint8Array(wasm.memory.buffer, pointer, array.byteLength).set(new Uint8Array(array.buffer, array.byteOffset, array.byteLength));
    }
    return run(pointers);
  } finally { pointers.forEach((pointer, i) => wasm.nv_free(pointer, sizes[i])); }
}
/** What one conversion asks of each instance: the mesh, its settings (the
 * allowance each instance may use) and whether it is a source mesh; with
 * `decided`, the record of which of a source's triangles bound it from
 * outside (joinExternal), so that no instance works it out again. */
export type ConvertRequest = { positions: Float32Array; settings: VolumeSettings; external: boolean; decided?: Uint8Array };
const allowance = (settings: VolumeSettings) => {
  // Each native WASM32 call stays below two GiB; four would wrap to zero.
  const limit = Math.floor(Math.min(settings.memoryLimitMB, MAX_NATIVE_VOLUME_MB) * 1024 * 1024);
  if (!Number.isFinite(limit) || limit <= 0) throw new Error('Choose a positive volume RAM allowance.');
  return limit;
};
// A result the module made (nv_result_size long), copied out and freed.
function taken(wasm: VolumeKernel, result: number) {
  const bytes = wasm.nv_result_size();
  if (!result || !bytes) throw lastMessage(wasm);
  try { return new Uint8Array(wasm.memory.buffer, result, bytes).slice(); } finally { wasm.nv_free(result, bytes); }
}
/** Parts of a conversion, on any instance of the module: of the mesh's block
 * columns cut into `parts` runs, runs `first`, `first + step` and so on
 * (rust/src/volume.rs nv_from_mesh_parts). Join every part with joinConversion. */
export function convertParts(wasm: VolumeKernel, request: ConvertRequest, first: number, step: number, parts: number): Uint8Array {
  const { positions, settings, external, decided } = request, limit = allowance(settings);
  return withArrays(wasm, [positions, decided ?? null], ([pointer, record]) => taken(wasm, wasm.nv_from_mesh_parts!(pointer, positions.length / 9,
    settings.voxelSize, settings.bandVoxels, limit, external ? 1 : 0, first, step, parts, decided ? record : 0, decided?.byteLength ?? 0)));
}
/** Which of a source mesh's triangles bound it from outside, decided for
 * runs `first`, `first + step` and so on of its triangles cut into `parts`
 * runs, on any instance (rust/src/volume.rs nv_external_runs). Join every
 * run with joinExternal. */
export function externalRuns(wasm: VolumeKernel, positions: Float32Array, first: number, step: number, parts: number): Uint8Array {
  return withArrays(wasm, [positions], ([pointer]) => taken(wasm, wasm.nv_external_runs!(pointer, positions.length / 9, first, step, parts)));
}

/** Register a volume under the id another instance gave it. */
export function addVolumeAs(wasm: VolumeKernel, id: number, grid: Uint8Array, triangles: Float32Array, external: boolean) {
  withArrays(wasm, [grid, triangles], ([g, t]) => {
    if (wasm.nv_volume_add_as!(id, g, grid.byteLength, t, triangles.length / 9, external ? 1 : 0)) throw lastMessage(wasm);
  });
}
/** Combine a capped field's samples `subset` on any instance holding its volumes. */
export function fieldPart(wasm: VolumeKernel, plan: Float64Array, keys: Uint8Array, available: number, subset: Uint32Array): FieldPart {
  const count = subset.length;
  return withArrays(wasm, [plan, keys, subset, new Float32Array(count), new Uint16Array(count), new Uint8Array(count)], ([p, k, s, v, o, f]) => {
    if (wasm.nv_field_part!(p, plan.length, k, keys.byteLength, available, s, count, v, o, f)) throw lastMessage(wasm);
    return { values: new Float32Array(wasm.memory.buffer, v, count).slice(), owners: new Uint16Array(wasm.memory.buffer, o, count).slice(),
      flags: new Uint8Array(wasm.memory.buffer, f, count).slice() };
  });
}

function sameBytes(a: ArrayBufferView, b: ArrayBufferView) {
  if (a.byteLength !== b.byteLength) return false;
  const aligned = a.byteOffset % 4 === 0 && b.byteOffset % 4 === 0 && a.byteLength % 4 === 0;
  const x = aligned ? new Int32Array(a.buffer, a.byteOffset, a.byteLength / 4) : new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const y = aligned ? new Int32Array(b.buffer, b.byteOffset, b.byteLength / 4) : new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

export function createVolumeKernel(wasm: VolumeKernel) {
  const error = () => {
    const start = wasm.nv_error(), bytes = new Uint8Array(wasm.memory.buffer);
    let end = start;
    while (end < bytes.length && end < start + 1024 && bytes[end]) end++;
    return new Error(`Volume: ${new TextDecoder().decode(bytes.subarray(start, end)) || `CPU operation failed (${wasm.nv_status()})`}`);
  };
  function allocate(bytes: number) {
    const pointer = wasm.nv_alloc(bytes);
    if (!pointer) throw new Error('Volume memory allocation failed. Lower detail or use a smaller mesh.');
    return pointer;
  }
  function upload(bytes: Uint8Array) {
    const pointer = allocate(bytes.byteLength);
    new Uint8Array(wasm.memory.buffer, pointer, bytes.byteLength).set(bytes);
    return pointer;
  }
  // Each volume keeps its own copy of its grid's bytes: the array a job
  // passed may since have been transferred away (a worker returns its
  // result's grid that way), leaving the map's key empty.
  const volumes = new Map<Uint8Array, { bytes: Uint8Array; triangles: Float32Array; id: number; external: boolean }>();
  function call<T>(bytes: number, run: (pointer: number) => T): T {
    const pointer = allocate(bytes);
    try { return run(pointer); } finally { wasm.nv_free(pointer, bytes); }
  }
  // Simplify, split by owner, return each part to its object space and
  // optionally weld it, after the field was meshed.
  function finishMeshed(reduction: number, indexed: boolean, owners: FieldOwner[]): FinishedField {
    const [marked, cells, before, after] = wasm.nv_field_refined ? call(56, pointer => {
      wasm.nv_field_refined!(pointer);
      return Array.from(new Float64Array(wasm.memory.buffer, pointer, 7));
    }) : [0, 0, 0, 0, 0, 0, 0];
    const params = Float64Array.from([reduction, indexed ? 1 : 0, owners.length,
      ...owners.flatMap(owner => [...Array.from(owner.inverse), ...Array.from(owner.normal), owner.mirrored ? 1 : 0])]);
    const [sampled, kept] = call(params.byteLength + 16, pointer => {
      new Float64Array(wasm.memory.buffer, pointer, params.length).set(params);
      const counts = pointer + params.byteLength;
      if (wasm.nv_field_finish!(pointer, params.length, counts)) throw error();
      return Array.from(new Uint32Array(wasm.memory.buffer, counts, 2));
    });
    const outputs = owners.map((_, owner) => {
      const [floats, indices] = call(8, pointer => {
        if (wasm.nv_field_output_size!(owner, pointer)) throw error();
        return Array.from(new Uint32Array(wasm.memory.buffer, pointer, 2));
      });
      return call(Math.max(4, floats * 4 + indices * 4), pointer => {
        if (wasm.nv_field_output!(owner, pointer, pointer + floats * 4)) throw error();
        return { vertices: new Float32Array(wasm.memory.buffer, pointer, floats).slice(),
          index: indices ? new Uint32Array(wasm.memory.buffer, pointer + floats * 4, indices).slice() : null };
      });
    });
    return { sampled, kept, outputs, ...(cells ? { refined: { marked, cells, before, after } } : {}) };
  }
  return {
    // Heap in use where the module reports it: its linear memory never
    // shrinks, but freed field buffers are reused, not retained.
    get memoryBytes() { return wasm.esper_heap_bytes ? wasm.esper_heap_bytes() + 1024 * 1024 : wasm.memory.buffer.byteLength; },
    /** How many allocations the kernel's module has been refused since it was made: one refused while a job ran tells
     * that the job ran out of memory, whatever it said (worker-stop.ts). */
    get refused() { return wasm.esper_alloc_refused?.() ?? 0; },
    get hasField() { return !!wasm.nv_field; },
    // The module's id for a grid and its closed triangles, copied in once.
    volumeId(grid: Uint8Array, triangles: Float32Array, keep: Set<number> = new Set(), external = false): number {
      let known = volumes.get(grid);
      // Jobs reach a worker as copies, so a volume is also recognized by its
      // bytes; it then keeps its id, distance BVH and helper copies, and is
      // found by this job's arrays next: its grid and its triangles, which
      // the job's other shapes may hand again (the pieces of a sliced Cage
      // share one grid and one set of triangles: keeping the triangles it
      // was added with, the next piece's dropped it while the first one's
      // plan still named it). Triangles of the same bytes in another array
      // are the same volume too.
      if (!known) for (const [stored, entry] of volumes) {
        if (entry.external === external && sameBytes(entry.bytes, grid) && sameBytes(entry.triangles, triangles)) {
          volumes.delete(stored); volumes.set(grid, entry); known = entry; entry.triangles = triangles; break;
        }
      }
      if (known && known.triangles !== triangles && known.external === external && sameBytes(known.triangles, triangles)) known.triangles = triangles;
      if (known?.triangles === triangles && known.external === external) { volumes.delete(grid); volumes.set(grid, known); return known.id; }
      if (known) { wasm.nv_volume_drop!(known.id); volumes.delete(grid); }
      const id = call(grid.byteLength, gridPointer => {
        new Uint8Array(wasm.memory.buffer, gridPointer, grid.byteLength).set(grid);
        return call(Math.max(4, triangles.byteLength), trianglePointer => {
          new Float32Array(wasm.memory.buffer, trianglePointer, triangles.length).set(triangles);
          return wasm.nv_volume_add!(gridPointer, grid.byteLength, trianglePointer, triangles.length / 9, external ? 1 : 0);
        });
      });
      if (!id) throw error();
      volumes.set(grid, { bytes: grid.slice(), triangles, id, external });
      // What each volume holds in the module, BVH included once built.
      const held = (entry: { bytes: Uint8Array; triangles: Float32Array; id: number }) =>
        wasm.nv_volume_bytes?.(entry.id) || volumeBytes(entry.bytes, entry.triangles);
      let bytes = 0;
      for (const entry of volumes.values()) bytes += held(entry);
      for (const [oldest, entry] of volumes) {
        if (volumes.size <= VOLUME_LIMIT && bytes <= VOLUME_BYTES) break;
        if (keep.has(entry.id) || entry.id === id) continue;
        bytes -= held(entry); wasm.nv_volume_drop!(entry.id); volumes.delete(oldest);
      }
      return id;
    },
    // One component's field on its lattice, kept in the module for
    // fieldMesh; see rust/src/field.rs.
    field(plan: Float64Array, keys: Uint8Array, available: number): VolumeField {
      const metrics = call(plan.byteLength + Math.max(1, keys.byteLength) + 48, pointer => {
        new Float64Array(wasm.memory.buffer, pointer, plan.length).set(plan);
        const keyPointer = pointer + plan.byteLength, metricsPointer = keyPointer + ((Math.max(1, keys.byteLength) + 7) & ~7);
        new Uint8Array(wasm.memory.buffer, keyPointer, keys.byteLength).set(keys);
        if (wasm.nv_field!(pointer, plan.length, keyPointer, keys.byteLength, available, metricsPointer)) throw error();
        return Array.from(new Float64Array(wasm.memory.buffer, metricsPointer, 5));
      });
      return { capped: metrics[0], recomputed: metrics[1], fallbacks: metrics[2], skipped: metrics[3] };
    },
    // Triangles of the last field (21 floats each, owner-tagged), meshed in
    // world-aligned chunks of `chunk` cells.
    fieldMesh(chunk: number): Float32Array {
      const length = call(8, pointer => {
        if (wasm.nv_field_mesh!(chunk, pointer)) throw error();
        return new Uint32Array(wasm.memory.buffer, pointer, 1)[0];
      });
      return call(Math.max(4, length * 4), pointer => {
        if (wasm.nv_field_triangles!(pointer, length)) throw error();
        return new Float32Array(wasm.memory.buffer, pointer, length).slice();
      });
    },
    // Mesh, simplify, split by owner, return each part to its object space
    // and optionally weld it, all in the module; see rust/src/field.rs.
    fieldFinish(chunk: number, reduction: number, indexed: boolean, owners: FieldOwner[]): FinishedField {
      try {
        call(8, pointer => { if (wasm.nv_field_mesh!(chunk, pointer)) throw error(); });
        return finishMeshed(reduction, indexed, owners);
      } finally { wasm.nv_field_release?.(); }
    },
    get canPlanChunks() { return !!wasm.nv_field_mesh_plan; },
    // fieldFinish in steps, so chunks can be meshed elsewhere: plan, put each
    // chunk's triangles, then finish. Results equal fieldFinish.
    fieldMeshPlan(chunk: number): ChunkJob[] {
      const count = call(8, pointer => {
        if (wasm.nv_field_mesh_plan!(chunk, pointer)) throw error();
        return new Uint32Array(wasm.memory.buffer, pointer, 1)[0];
      });
      return Array.from({ length: count }, (_, i) => call(CHUNK_PARAMS * 8, paramsPointer => {
        if (wasm.nv_field_mesh_job!(i, 0, paramsPointer)) throw error();
        const params = new Float64Array(wasm.memory.buffer, paramsPointer, CHUNK_PARAMS).slice();
        const length = params[0] * params[1] * params[2];
        const values = call(Math.max(4, length * 4), pointer => {
          if (wasm.nv_field_mesh_job!(i, pointer, paramsPointer)) throw error();
          return new Float32Array(wasm.memory.buffer, pointer, length).slice();
        });
        return { values, params };
      }));
    },
    fieldMeshFinish(meshed: Float32Array[], reduction: number, indexed: boolean, owners: FieldOwner[]): FinishedField {
      try {
        meshed.forEach((triangles, i) => call(Math.max(4, triangles.byteLength), pointer => {
          new Float32Array(wasm.memory.buffer, pointer, triangles.length).set(triangles);
          if (wasm.nv_field_mesh_put!(i, pointer, triangles.length)) throw error();
        }));
        if (wasm.nv_field_mesh_assemble!(0)) throw error();
        return finishMeshed(reduction, indexed, owners);
      } finally { wasm.nv_field_release?.(); }
    },
    meshChunk(job: ChunkJob) { return meshChunk(wasm, job); },
    get canSplitField() { return !!wasm.nv_field_begin; },
    // field() in steps, so the samples can be combined on several instances:
    // the samples left to combine, or null when the field is not capped (then
    // call field()). Merge every part, then fieldEnd(). Results equal field().
    fieldBegin(plan: Float64Array, keys: Uint8Array, available: number): Uint32Array | null {
      const count = withArrays(wasm, [plan, keys, null], ([p, k, c]) => {
        const status = wasm.nv_field_begin!(p, plan.length, k, keys.byteLength, available, c);
        if (status < 0) throw error();
        return status ? -1 : new Uint32Array(wasm.memory.buffer, c, 1)[0];
      });
      if (count < 0) return null;
      return call(Math.max(4, count * 4), pointer => { wasm.nv_field_fine!(pointer); return new Uint32Array(wasm.memory.buffer, pointer, count).slice(); });
    },
    fieldPart(plan: Float64Array, keys: Uint8Array, available: number, subset: Uint32Array) { return fieldPart(wasm, plan, keys, available, subset); },
    fieldMerge(subset: Uint32Array, part: FieldPart) {
      withArrays(wasm, [subset, part.values, part.owners, part.flags], ([s, v, o, f]) => {
        if (wasm.nv_field_merge!(s, subset.length, v, o, f)) throw error();
      });
    },
    fieldEnd(): VolumeField {
      const metrics = call(48, pointer => {
        if (wasm.nv_field_end!(pointer)) throw error();
        return Array.from(new Float64Array(wasm.memory.buffer, pointer, 5));
      });
      return { capped: metrics[0], recomputed: metrics[1], fallbacks: metrics[2], skipped: metrics[3] };
    },
    get canFieldPoints() { return !!wasm.nv_field_points; },
    get canConvertParts() { return !!wasm.nv_from_mesh_parts && !!wasm.nv_from_mesh_join; },
    convertParts(request: ConvertRequest, first: number, step: number, parts: number) { return convertParts(wasm, request, first, step, parts); },
    get canShareExternal() { return !!wasm.nv_external_runs && !!wasm.nv_external_join && !!wasm.nv_external_known; },
    externalRuns(positions: Float32Array, first: number, step: number, parts: number) { return externalRuns(wasm, positions, first, step, parts); },
    // One record (ConvertRequest.decided) from every run of one source
    // (externalRuns), in any order.
    joinExternal(runs: Uint8Array[]): Uint8Array {
      const length = runs.reduce((sum, run) => sum + run.byteLength, 0), all = new Uint8Array(length);
      let at = 0;
      for (const run of runs) { all.set(run, at); at += run.byteLength; }
      return withArrays(wasm, [all], ([pointer]) => taken(wasm, wasm.nv_external_join!(pointer, length)));
    },
    // This instance's record for a source it has converted, or null.
    knownExternal(positions: Float32Array): Uint8Array | null {
      return withArrays(wasm, [positions], ([pointer]) => {
        const result = wasm.nv_external_known!(pointer, positions.length / 9);
        return result ? taken(wasm, result) : null;
      });
    },
    // The grid of every part of one conversion (convertParts), in any order:
    // the grid convert() makes, byte for byte.
    joinConversion(parts: Uint8Array[], settings: VolumeSettings): Uint8Array {
      const length = parts.reduce((sum, part) => sum + part.byteLength, 0), all = new Uint8Array(length);
      let at = 0;
      for (const part of parts) { all.set(part, at); at += part.byteLength; }
      return withArrays(wasm, [all], ([pointer]) => taken(wasm, wasm.nv_from_mesh_join!(pointer, length, allowance(settings))));
    },
    // A plan's field at world points (xyz each), as field() combines it;
    // volumes exact to their triangles within `reach` of their surfaces
    // (see nv_field_points in rust/src/field.rs).
    fieldPoints(plan: Float64Array, keys: Uint8Array, points: Float32Array, reach: number): Float32Array {
      const count = points.length / 3;
      return withArrays(wasm, [plan, keys, points, new Float32Array(count)], ([p, k, q, out]) => {
        if (wasm.nv_field_points!(p, plan.length, k, keys.byteLength, q, count, reach, out)) throw error();
        return new Float32Array(wasm.memory.buffer, out, count).slice();
      });
    },
    // The volumes a field may reference, for helper instances (addVolumeAs).
    volumeSources() { return [...volumes.values()].map(entry => ({ id: entry.id, grid: entry.bytes, triangles: entry.triangles, external: entry.external })); },
    clearFieldCaches() { wasm.nv_field_clear_caches?.(); },
    /** Lets go of all that is kept for later jobs alone: what its fields have worked out, and the volumes they read, which
     * the next job that reads them adds again. */
    letGo() {
      // (With the normals found for the last form's corners, which the clearing above keeps for a view: rust/src/field.rs
      // let_go. An engine from before that call clears what it can.)
      if (wasm.nv_field_let_go) wasm.nv_field_let_go(); else wasm.nv_field_clear_caches?.();
      for (const { id } of volumes.values()) wasm.nv_volume_drop?.(id);
      volumes.clear();
    },
    get peakBytes() { return Number(wasm.nv_peak_bytes()); },
    /** What convert() of `positions` at `settings` is reckoned to hold at
     * most, the module's copy of the mesh included (rust/src/volume.rs
     * nv_conversion_bytes): so that a job can say what a conversion needs
     * before asking for it. Null where the module cannot say, or would
     * refuse the mesh or its lattice for another reason (it says which).
     * `size`: the mesh's extent along each axis, where the caller has it
     * (reading it from 1.3 million triangles is 27 ms). */
    conversionBytes(positions: Float32Array, settings: VolumeSettings, size?: ArrayLike<number>): number | null {
      if (!wasm.nv_conversion_bytes || !positions.length) return null;
      if (!size) {
        const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < positions.length; i += 3) for (let axis = 0; axis < 3; axis++) {
          const value = positions[i + axis];
          if (value < low[axis]) low[axis] = value;
          if (value > high[axis]) high[axis] = value;
        }
        size = high.map((value, axis) => value - low[axis]);
      }
      const bytes = wasm.nv_conversion_bytes(positions.length / 9, size[0], size[1], size[2], settings.voxelSize, settings.bandVoxels);
      // With the record of its outer parts, a byte or so a triangle, that helpers are handed.
      return bytes > 0 ? positions.byteLength + positions.length / 9 * 2 + bytes : null;
    },
    // `external` for a source mesh: distances leave out its internal triangles
    // (eye-socket caps, eyeball backs); see classify_internal in rust/src/volume.rs.
    convert(positions: Float32Array, settings: VolumeSettings, external = false): Uint8Array {
      if (!positions.length || positions.length % 9 || !positions.every(Number.isFinite)) throw new Error('Choose a finite, closed triangle mesh.');
      // The allowance covers several JS/WASM heaps. Each native WASM32 call
      // stays below two GiB; passing four GiB through size_t would wrap to zero.
      const limit = Math.floor(Math.min(settings.memoryLimitMB, MAX_NATIVE_VOLUME_MB) * 1024 * 1024);
      if (!Number.isFinite(limit) || limit <= 0) throw new Error('Choose a positive volume RAM allowance.');
      const pointer = allocate(positions.byteLength);
      let result = 0, bytes = 0;
      try {
        new Float32Array(wasm.memory.buffer, pointer, positions.length).set(positions);
        result = (external && wasm.nv_from_mesh_external ? wasm.nv_from_mesh_external : wasm.nv_from_mesh)(
          pointer, positions.length / 9, settings.voxelSize, settings.bandVoxels, limit);
        bytes = wasm.nv_result_size();
        if (!result || !bytes || wasm.nv_status()) throw error();
        return new Uint8Array(wasm.memory.buffer, result, bytes).slice();
      } finally {
        if (result && bytes) wasm.nv_free(result, bytes);
        wasm.nv_free(pointer, positions.byteLength);
      }
    },
    sample(grid: Uint8Array, positions: Float32Array): Float32Array {
      if (positions.length % 3) throw new Error('Volume sample positions must be XYZ triples.');
      const count = positions.length / 3, batch = Math.min(count, 16_384), output = new Float32Array(count);
      if (!count) return output;
      const source = upload(grid);
      let point = 0, values = 0;
      try {
        point = allocate(batch * 12); values = allocate(batch * 4);
        for (let offset = 0; offset < count; offset += batch) {
          const length = Math.min(batch, count - offset);
          new Float32Array(wasm.memory.buffer, point, length * 3).set(positions.subarray(offset * 3, (offset + length) * 3));
          if (wasm.nv_sample(source, grid.byteLength, point, length, values)) throw error();
          output.set(new Float32Array(wasm.memory.buffer, values, length), offset);
        }
        return output;
      } finally {
        if (point) wasm.nv_free(point, batch * 12);
        if (values) wasm.nv_free(values, batch * 4);
        wasm.nv_free(source, grid.byteLength);
      }
    },
    // Optional caps in local units, one per point for positive samples and one
    // for every negative sample, bound far-field queries; see
    // nv_sample_extended_capped. Kernels without that export answer exactly,
    // which every cap contract also accepts.
    /** Whether each extension keeps its triangles' tree for the next on the
     * same (rust/src/volume.rs keep_extension_tree): the display's texture
     * worker, which builds again for each new reach or band of one source. */
    keepExtensionTrees(keep: boolean) { wasm.nv_keep_extension_trees?.(keep ? 1 : 0); },
    /** Builds and keeps the tree extensions on `triangles` use, before the
     * grid they extend is made (with keepExtensionTrees). */
    prepareExtension(triangles: Float32Array) {
      if (!wasm.nv_extension_tree || !triangles.length || triangles.length % 9) return;
      let mesh = 0;
      try {
        mesh = allocate(triangles.byteLength);
        new Float32Array(wasm.memory.buffer, mesh, triangles.length).set(triangles);
        if (wasm.nv_extension_tree(mesh, triangles.length / 9)) throw error();
      } finally { if (mesh) wasm.nv_free(mesh, triangles.byteLength); }
    },
    sampleExtended(grid: Uint8Array, positions: Float32Array, triangles: Float32Array, memoryLimitMB = 128, caps?: Float32Array, negativeCap = NaN): Float32Array {
      if (positions.length % 3) throw new Error('Volume sample positions must be XYZ triples.');
      if (!triangles.length || triangles.length % 9) throw new Error('Distance extension requires complete source triangles.');
      const count = positions.length / 3;
      if (!count) return new Float32Array();
      if (caps && caps.length !== count) throw new Error('Distance caps must supply one value per sample point.');
      const capped = (!!caps || !Number.isNaN(negativeCap)) && !!wasm.nv_sample_extended_capped;
      const limit = (Number.isFinite(memoryLimitMB) ? Math.max(0, Math.min(MAX_NATIVE_VOLUME_MB, memoryLimitMB)) : 128) * 1024 * 1024;
      // One native call builds one BVH for all samples. Account for its working
      // storage before uploading, rather than rebuilding a BVH per 16K batch.
      const workingBytes = grid.byteLength + positions.byteLength + count * (capped && caps ? 8 : 4) + triangles.byteLength + triangles.length / 9 * 512;
      if (count > 16 * 1024 * 1024 || triangles.length / 9 > VOLUME_TRIANGLE_LIMIT || workingBytes > limit)
        throw new Error(`Distance extension exceeds the ${Math.floor(limit / 1024 ** 2)} MiB CPU budget. Lower detail, increase RAM allowance, or use a smaller mesh.`);
      const source = upload(grid);
      let mesh = 0, points = 0, values = 0, bounds = 0;
      try {
        mesh = allocate(triangles.byteLength); points = allocate(positions.byteLength); values = allocate(count * 4);
        new Float32Array(wasm.memory.buffer, mesh, triangles.length).set(triangles);
        new Float32Array(wasm.memory.buffer, points, positions.length).set(positions);
        if (capped) {
          if (caps) { bounds = allocate(count * 4); new Float32Array(wasm.memory.buffer, bounds, count).set(caps); }
          if (wasm.nv_sample_extended_capped!(source, grid.byteLength, mesh, triangles.length / 9, points, count, values, limit, bounds, negativeCap)) throw error();
        } else if (wasm.nv_sample_extended(source, grid.byteLength, mesh, triangles.length / 9, points, count, values, limit)) throw error();
        return new Float32Array(wasm.memory.buffer, values, count).slice();
      } finally {
        if (mesh) wasm.nv_free(mesh, triangles.byteLength);
        if (points) wasm.nv_free(points, positions.byteLength);
        if (values) wasm.nv_free(values, count * 4);
        if (bounds) wasm.nv_free(bounds, count * 4);
        wasm.nv_free(source, grid.byteLength);
      }
    },
    /** Whether the grid holds any node inside (rust/src/volume.rs
     * Grid::encloses): without one, its mesh has no surface at its detail.
     * A module too old to tell answers true. */
    encloses(grid: Uint8Array): boolean {
      if (!wasm.nv_grid_encloses) return true;
      const source = upload(grid);
      try {
        const found = wasm.nv_grid_encloses(source, grid.byteLength);
        if (found < 0) throw error();
        return found === 1;
      } finally { wasm.nv_free(source, grid.byteLength); }
    },
    meta(grid: Uint8Array): number[] {
      const source = upload(grid); let output = 0;
      try {
        output = allocate(32);
        if (wasm.nv_grid_meta(source, grid.byteLength, output)) throw error();
        return Array.from(new Float32Array(wasm.memory.buffer, output, 8));
      } finally { wasm.nv_free(source, grid.byteLength); if (output) wasm.nv_free(output, 32); }
    },
    /** A grid of distances sampled elsewhere, in a converted mesh's form (rust/src/volume/samples.rs): a Cage's,
     * `values` one a node, x fastest, `dims` nodes from `origin`, `spacing` apart, everything times `scale`. Its
     * values are kept as they are: nothing measured from triangles replaces them near its surface. */
    gridFromSamples(values: Float32Array, dims: readonly [number, number, number], origin: readonly [number, number, number],
      spacing: number, scale: number, maxBytes = SAMPLED_GRID_LIMIT): Uint8Array {
      if (!wasm.nv_grid_from_samples) throw new Error('This geometry module makes no grid of a cage.');
      // (The module reads as many values as the counts ask for.)
      if (values.length !== dims[0] * dims[1] * dims[2]) throw new Error('Volume: The cage\'s grid is not a grid of distances.');
      const pointer = allocate(Math.max(4, values.byteLength));
      try {
        new Float32Array(wasm.memory.buffer, pointer, values.length).set(values);
        const result = wasm.nv_grid_from_samples(pointer, dims[0], dims[1], dims[2], origin[0], origin[1], origin[2], spacing, scale, maxBytes);
        if (!result) throw error();
        return taken(wasm, result);
      } finally { wasm.nv_free(pointer, Math.max(4, values.byteLength)); }
    },
    /** The grid's stored values as a 3D texture for the GPU display, at most
     * `maxTexels` texels and `maxCount` along each axis (rust/src/volume.rs
     * Grid::texture): where its first texel's node is, the spacing between
     * texels, their counts, the band, and the texels, half floats of value
     * over band, x fastest. */
    texture(grid: Uint8Array, maxTexels: number, maxCount: number): GridTexture {
      if (!wasm.nv_grid_texture) throw new Error('This geometry module draws no volume textures.');
      const source = upload(grid);
      let result = 0, bytes = 0;
      try {
        result = wasm.nv_grid_texture(source, grid.byteLength, maxTexels, maxCount);
        if (!result) throw error();
        bytes = wasm.nv_result_size();
        const [x, y, z, spacing, nx, ny, nz, band] = new Float32Array(wasm.memory.buffer, result, 8);
        return { origin: [x, y, z], spacing, counts: [nx, ny, nz], band, texels: new Uint16Array(wasm.memory.buffer, result + 32, (bytes - 32) / 2).slice() };
      } finally {
        if (result && bytes) wasm.nv_free(result, bytes);
        wasm.nv_free(source, grid.byteLength);
      }
    },
    /** `texture`, with the faces either side of the source's creases kept
     * apart (Crisp edges; rust/src/volume/crisp.rs): `triangles` the grid's
     * source, a crease wherever its faces turn more than `degrees` from one
     * another. Two half floats a texel then (`channels` 2), which
     * `crispJoin` makes one value of; the texture as `texture` gives it
     * where the source has no crease it can hold, or the module is too old
     * to look for any. */
    crispTexture(grid: Uint8Array, maxTexels: number, maxCount: number, triangles: Float32Array, degrees: number): GridTexture {
      if (!wasm.nv_grid_texture_crisp || !triangles.length || triangles.length % 9) return this.texture(grid, maxTexels, maxCount);
      const source = upload(grid);
      let mesh = 0, result = 0, bytes = 0;
      try {
        mesh = allocate(triangles.byteLength);
        new Float32Array(wasm.memory.buffer, mesh, triangles.length).set(triangles);
        result = wasm.nv_grid_texture_crisp(source, grid.byteLength, maxTexels, maxCount, mesh, triangles.length / 9, degrees);
        if (!result) throw error();
        bytes = wasm.nv_result_size();
        const [x, y, z, spacing, nx, ny, nz, band] = new Float32Array(wasm.memory.buffer, result, 8);
        const texels = new Uint16Array(wasm.memory.buffer, result + 32, (bytes - 32) / 2).slice();
        return { origin: [x, y, z], spacing, counts: [nx, ny, nz], band, texels, ...(texels.length === 2 * nx * ny * nz ? { channels: 2 as const } : {}) };
      } finally {
        if (result && bytes) wasm.nv_free(result, bytes);
        if (mesh) wasm.nv_free(mesh, triangles.byteLength);
        wasm.nv_free(source, grid.byteLength);
      }
    },
  };
}
/** A grid as a 3D texture (VolumeCPU.texture): texel (i, j, k) holds the value at
 * origin + (i, j, k) * spacing, over band, as a half float; x varies fastest.
 * `channels` 2 (Crisp edges, VolumeCPU.crispTexture): two half floats a
 * texel, which `crispJoin` makes one value of. */
export type GridTexture = { origin: [number, number, number]; spacing: number; counts: [number, number, number]; band: number; texels: Uint16Array; channels?: 2 };
/** The one value of a Crisp edges texel's two (after they are blended
 * across a cell, each on its own): the larger of two faces' distances
 * beside a convex crease, the smaller beside a concave one, and the first
 * itself wherever the second is within one of it. The display's shader
 * does the same (sdf-raymarch.ts volumeDistances). */
export const crispJoin = (first: number, second: number) => Math.min(Math.max(first, second - 1), second + 1);
export type VolumeCPU = ReturnType<typeof createVolumeKernel>;
