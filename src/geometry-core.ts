// The Rust geometry module that performs mesh computation for TypeScript
// callers. The page, the worker and tests register the instance they load.
export type GeometryCore = {
  memory: WebAssembly.Memory;
  nv_alloc(bytes: number): number;
  nv_free(pointer: number, bytes: number): void;
  nv_decimate(vertices: number, count: number, reduction: number): number;
  nv_subdivide(xyz: number, count: number, maxEdge: number, maxTriangles: number): number;
  nv_measure(values: number, count: number, stride: number, index: number, indexCount: number, matrix: number, output: number): number;
  nv_print_check(positions: number, count: number, index: number, indexCount: number, sliverDegrees: number, tolerance: number, report: number, samples: number): number;
  nv_mm_prepare(positions: number, count: number, index: number, indexCount: number, minAngle: number): number;
  nv_mm_clean(positions: number, count: number, index: number, indexCount: number, minAngle: number): number;
  nv_mm_steps(output: number): number;
  nv_mm_step_for(triangles: number): number;
  nv_mm_mesh(step: number): number;
  nv_mm_take(positions: number, index: number): void;
  nv_mm_release(): void;
  nv_hollow_prepare(xyz: number, count: number, samples: number, minAngle: number): number;
  nv_hollow_info(output: number): number;
  nv_hollow_inner(thickness: number, radius: number, coarse: number): number;
  nv_hollow_inner_sizes(output: number): number;
  nv_hollow_inner_take(positions: number, normals: number, walls: number, index: number): void;
  nv_hollow_warm(thickness: number, radius: number, budget: number): number;
  nv_hollow_finish(thickness: number, radius: number, minAngle: number): number;
  nv_hollow_finished(output: number): number;
  nv_hollow_finished_take(positions: number, index: number): void;
  nv_hollow_release(): void;
  nv_weld(corners: number, count: number): number;
  nv_weld_join(vertices: number, floats: number, indices: number, indexCount: number, sizes: number, slices: number): number;
  nv_post_floats(output: number): void;
  nv_post_indices(output: number): void;
  nv_field_deform(positions: number, normals: number, count: number, frame: number, params: number): number;
  nv_lattice_deform(positions: number, normals: number, count: number, frame: number, offsets: number, x: number, y: number, z: number): number;
  nv_lattice_refit(fromX: number, fromY: number, fromZ: number, offsets: number, toX: number, toY: number, toZ: number, output: number): void;
  nv_symmetry(positions: number, normals: number, count: number, index: number, indexCount: number, frame: number, near: number): number;
  nv_deformed(positions: number, normals: number): void;
  nv_finish(vertices: number, count: number, params: number, length: number, counts: number): number;
  nv_finished_size(owner: number, sizes: number): number;
  nv_finished(owner: number, vertices: number, indices: number): number;
  nv_finished_release(): void;
  nv_array(positions: number, normals: number, count: number, index: number, indexCount: number, transforms: number, copies: number): number;
  nv_array_indices(output: number): void;
  nv_stl_clean(input: number, length: number, ranges: number, rangeCount: number, reach: number, memoryLimitMB: number): number;
  nv_stl_cleaned(output: number): void;
  nv_repair(positions: number, count: number, index: number, indexCount: number, limits: number): number;
  nv_seams(points: number, pointFloats: number, faces: number, faceCount: number, boundary: number, boundaryCount: number, tolerance: number, maxChecks: number): number;
  nv_triangle_seams(positions: number, count: number, index: number, indexCount: number): number;
  nv_repair_sizes(sizes: number): void;
  nv_repair_take(floats: number, ints: number, numbers: number, text: number): void;
  nv_error(): number;
  nv_project_decode(text: number, length: number): number;
  nv_project_validate(text: number, length: number): number;
  nv_project_message_size(): number;
  nv_project_message(output: number): void;
  nv_project_geometry_size(index: number, sizes: number): number;
  nv_project_geometry(index: number, positions: number, normals: number, indices: number): number;
  nv_project_release(): void;
  /** How many allocations the module has been refused (rust/src/lib.rs). */
  esper_alloc_refused?(): number;
};
let core: GeometryCore | undefined, renewal: (() => unknown) | undefined;
// What the copies that renewGeometryCore has put away were refused, since the module was registered.
let refusedBefore = 0;
/** The module the wrappers here call, and (`renew`) how to make a fresh copy of it, where the caller can: a worker
 * holding the compiled module (mesh-worker.ts). */
export function setGeometryCore(wasm: unknown, renew?: () => unknown) { core = wasm as GeometryCore; renewal = renew; refusedBefore = 0; }
/** After a trap (WebAssembly's stop, as when the module runs out of memory) the module is left as the stop found it,
 * and its memory never shrinks: a caller that catches one and goes on (master-verdict.ts) goes on with a fresh copy,
 * where one can be made. Whether one was. */
export function renewGeometryCore(): boolean {
  if (!renewal) return false;
  // (Read before the fresh copy is made: without room for one, the stopped copy stays, and its count with it.)
  const refused = allocationsRefused();
  core = renewal() as GeometryCore;
  refusedBefore = refused;
  return true;
}
/** How many allocations the registered module has been refused since it was registered: one refused before a trap
 * tells that the trap was the module out of memory (worker-stop.ts). A fresh copy has been refused nothing, so the
 * count goes on across a copy renewed in the middle of a request (renewGeometryCore, as the writer's verdict renews
 * it): what was refused as the request began still compares with what is refused at its end. 0 with none registered. */
export function allocationsRefused(): number {
  return refusedBefore + (core?.esper_alloc_refused?.() ?? 0);
}
function loaded() {
  if (!core) throw new Error('The Rust geometry module is not loaded.');
  return core;
}
/** The registered module, for wrappers kept in their own files (print-check.ts, mesh-master.ts). */
export const getGeometryCore = loaded;
/** What the page says when the module has no room for what it is asked to make. */
export const OUT_OF_MEMORY = 'Not enough memory for mesh processing. Lower output detail.';
/**
 * A buffer of `bytes` the module makes for the caller. When it cannot (its
 * memory budget, or the browser's, is spent) the address is 0, the bottom of
 * the module's own memory: nothing may be written there. Throws a clear error
 * instead, after `release` drops any result the module holds for this call
 * (a take given a null output releases it without copying).
 */
export function allocate(wasm: Pick<GeometryCore, 'nv_alloc'>, bytes: number, release?: () => void, message = OUT_OF_MEMORY): number {
  const pointer = wasm.nv_alloc(bytes);
  if (!pointer) { release?.(); throw new Error(message); }
  return pointer;
}
// `run` with buffers of the given sizes, all freed after; a buffer that
// cannot be made frees those before it (see allocate).
function withBuffers<T>(wasm: GeometryCore, sizes: number[], run: (pointers: number[]) => T, release?: () => void, message?: string): T {
  const pointers: number[] = [];
  try {
    for (const bytes of sizes) pointers.push(allocate(wasm, bytes, release, message));
    return run(pointers);
  } finally { pointers.forEach((pointer, i) => wasm.nv_free(pointer, sizes[i])); }
}
function upload(wasm: GeometryCore, data: Float32Array) {
  const pointer = allocate(wasm, Math.max(4, data.byteLength));
  new Float32Array(wasm.memory.buffer, pointer, data.length).set(data);
  return pointer;
}
// The welded or simplified result the module holds (rust/src/post.rs), released.
const releasePost = (wasm: GeometryCore) => () => { wasm.nv_post_floats(0); wasm.nv_post_indices(0); };
function floats(wasm: GeometryCore, count: number) {
  return withBuffers(wasm, [Math.max(4, count * 4)], ([pointer]) => {
    wasm.nv_post_floats(pointer); return new Float32Array(wasm.memory.buffer, pointer, count).slice();
  }, releasePost(wasm));
}

/** Simplified owner-tagged triangles, or the same array when nothing changes. */
export function decimateTriangles(vertices: Float32Array, reduction: number): Float32Array {
  if (!vertices.length) return vertices;
  const wasm = loaded(), pointer = upload(wasm, vertices);
  let count: number;
  try { count = wasm.nv_decimate(pointer, vertices.length, reduction); } finally { wasm.nv_free(pointer, Math.max(4, vertices.byteLength)); }
  return count < 0 ? vertices : floats(wasm, count);
}

/** Closed triangles split, without moving their surface, until no edge exceeds
 * `maxEdge` (rust/src/post.rs): 7 floats per corner, or null past `maxTriangles`. */
export function subdivideTriangles(xyz: Float32Array, maxEdge: number, maxTriangles: number): Float32Array | null {
  if (!xyz.length) return null;
  const wasm = loaded(), pointer = upload(wasm, xyz);
  let count: number;
  try { count = wasm.nv_subdivide(pointer, xyz.length, maxEdge, maxTriangles); } finally { wasm.nv_free(pointer, Math.max(4, xyz.byteLength)); }
  return count < 0 ? null : floats(wasm, count);
}

/** Volume, surface area and bounds of triangles placed by `matrix`
 * (rust/src/post.rs `measure`); vertices are `stride` floats apart, position
 * first. Volume is positive for an outward-wound closed solid. */
export function measureTriangles(values: Float32Array, stride: number, index: Uint32Array | null, matrix: ArrayLike<number>) {
  return call([values, index, Float64Array.from(matrix as number[]), new Float64Array(8)], (wasm, [v, i, m, out]) => {
    if (wasm.nv_measure(v, values.length, stride, i, index?.length ?? 0, m, out)) throw new Error('These triangles cannot be measured.');
    const [volume, area, ...bounds] = Array.from(new Float64Array(wasm.memory.buffer, out, 8));
    return { volume, area, min: bounds.slice(0, 3), max: bounds.slice(3) };
  });
}

/** Unique position + normal corners and one index per corner, or null when all are unique. */
export function weldCorners(corners: Float32Array): { vertices: Float32Array; indices: Uint32Array } | null {
  if (!corners.length) return null;
  const wasm = loaded(), pointer = upload(wasm, corners);
  let count: number;
  try { count = wasm.nv_weld(pointer, corners.length); } finally { wasm.nv_free(pointer, Math.max(4, corners.byteLength)); }
  if (count < 0) return null;
  const vertices = floats(wasm, count), corner = corners.length / 6;
  return withBuffers(wasm, [Math.max(4, corner * 4)], ([output]) => {
    wasm.nv_post_indices(output); return { vertices, indices: new Uint32Array(wasm.memory.buffer, output, corner).slice() };
  }, releasePost(wasm));
}

type Uploadable = Float32Array | Float64Array | Uint32Array;
// Run one call with its inputs uploaded (null inputs pass a null pointer).
function call<T>(inputs: (Uploadable | null)[], run: (wasm: GeometryCore, pointers: number[]) => T): T {
  const wasm = loaded(), pointers: number[] = [];
  try {
    for (const input of inputs) {
      // An absent optional input passes a null pointer on purpose.
      if (!input) { pointers.push(0); continue; }
      const pointer = allocate(wasm, Math.max(4, input.byteLength));
      new (input.constructor as Float32ArrayConstructor)(wasm.memory.buffer, pointer, input.length).set(input as Float32Array);
      pointers.push(pointer);
    }
    return run(wasm, pointers);
  } finally { inputs.forEach((input, i) => { if (input && pointers[i]) wasm.nv_free(pointers[i], Math.max(4, input.byteLength)); }); }
}
// Returning the deformed positions and normals, or null when the deformer reports no change.
function deform(inputs: (Uploadable | null)[], run: (wasm: GeometryCore, pointers: number[]) => number) {
  const count = call(inputs, run), wasm = loaded();
  if (count <= 0) return null;
  const bytes = count * 4;
  return withBuffers(wasm, [bytes, bytes], ([a, b]) => {
    wasm.nv_deformed(a, b);
    return { positions: new Float32Array(wasm.memory.buffer, a, count).slice(), normals: new Float32Array(wasm.memory.buffer, b, count).slice() };
  }, () => releaseDeformed(wasm));
}
// The deformed (or arrayed) result the module holds (rust/src/deform.rs), released.
function releaseDeformed(wasm: GeometryCore) { wasm.nv_deformed(0, 0); wasm.nv_array_indices(0); }

/** Field deformer (rust/src/deform.rs); params: radius, strength, translation, rotation (degrees), scale. */
export function deformField(positions: Float32Array, normals: Float32Array | null, frame: ArrayLike<number>, params: number[]) {
  return deform([positions, normals, Float64Array.from(frame), Float64Array.from(params)],
    (wasm, [p, n, f, d]) => wasm.nv_field_deform(p, n, positions.length / 3, f, d));
}
/** Lattice deformer (rust/src/deform.rs): `divisions` control points along
 * x, y and z (1 to 6 each), displaced by `offsets`, three a point. */
export function deformLattice(positions: Float32Array, normals: Float32Array, frame: ArrayLike<number>, offsets: number[],
  divisions: readonly [number, number, number] = [3, 3, 3]) {
  if (offsets.length !== divisions[0] * divisions[1] * divisions[2] * 3) throw new Error('A lattice needs three offsets for each of its points.');
  return deform([positions, normals, Float64Array.from(frame), Float64Array.from(offsets)],
    (wasm, [p, n, f, o]) => wasm.nv_lattice_deform(p, n, positions.length / 3, f, o, ...divisions));
}
/** Offsets for a lattice of `to` points a side that bend as closely as
 * `offsets` did on `from` (rust/src/deform.rs lattice_refit): exact when the
 * new points hold the old bend (3 to more, 2 to more), else least squares. */
export function refitLattice(from: readonly [number, number, number], offsets: number[], to: readonly [number, number, number]): number[] {
  const count = to[0] * to[1] * to[2] * 3;
  if (offsets.length !== from[0] * from[1] * from[2] * 3) throw new Error('A lattice needs three offsets for each of its points.');
  return call([Float64Array.from(offsets)], (wasm, [o]) => withBuffers(wasm, [count * 8], ([output]) => {
    wasm.nv_lattice_refit(...from, o, ...to, output);
    return Array.from(new Float64Array(wasm.memory.buffer, output, count));
  }));
}
/** Bilateral symmetry about the local YZ plane of `frame`; a body's own surface is cut `near` inside it, and stays closed. */
export function mirrorSymmetry(positions: Float32Array, normals: Float32Array, index: Uint32Array | null, frame: ArrayLike<number>, near = 0) {
  return deform([positions, normals, index, Float64Array.from(frame)],
    (wasm, [p, n, i, f]) => wasm.nv_symmetry(p, n, positions.length / 3, i, index?.length ?? 0, f, near));
}

export type FinishOwner = { inverse: ArrayLike<number>; normal: ArrayLike<number>; mirrored: boolean };
export type FinishedOwner = { vertices: Float32Array; index: Uint32Array | null };
export type Finished = { sampled: number; kept: number; outputs: FinishedOwner[] };
/** Simplify owner-tagged triangles, split them by owner, return each part to
 * its object space and optionally weld it (rust/src/post.rs, finish). */
export function finishTriangles(vertices: Float32Array, reduction: number, indexed: boolean, owners: FinishOwner[]): Finished {
  return finishTrianglesWith(loaded(), vertices, reduction, indexed, owners);
}

/** finishTriangles on a given instance of the module (a helper worker's). */
export function finishTrianglesWith(wasm: GeometryCore, vertices: Float32Array, reduction: number, indexed: boolean, owners: FinishOwner[]): Finished {
  const params = Float64Array.from([reduction, indexed ? 1 : 0, owners.length,
    ...owners.flatMap(owner => [...Array.from(owner.inverse), ...Array.from(owner.normal), owner.mirrored ? 1 : 0])]);
  const paramBytes = params.byteLength + 16, input = upload(wasm, vertices);
  let control = 0;
  try {
    control = allocate(wasm, paramBytes);
    new Float64Array(wasm.memory.buffer, control, params.length).set(params);
    if (wasm.nv_finish(input, vertices.length, control, params.length, control + params.byteLength)) throw new Error('Invalid mesh finishing parameters.');
    const [sampled, kept] = Array.from(new Uint32Array(wasm.memory.buffer, control + params.byteLength, 2));
    const outputs = owners.map((_, owner) => {
      wasm.nv_finished_size(owner, control);
      const [floats, indices] = Array.from(new Uint32Array(wasm.memory.buffer, control, 2));
      return withBuffers(wasm, [Math.max(4, floats * 4 + indices * 4)], ([pointer]) => {
        wasm.nv_finished(owner, pointer, pointer + floats * 4);
        return { vertices: new Float32Array(wasm.memory.buffer, pointer, floats).slice(),
          index: indices ? new Uint32Array(wasm.memory.buffer, pointer + floats * 4, indices).slice() : null };
      });
    });
    return { sampled, kept, outputs };
  } finally {
    wasm.nv_free(input, Math.max(4, vertices.byteLength)); if (control) wasm.nv_free(control, paramBytes); wasm.nv_finished_release();
  }
}

/** One owner's weld of consecutive slices of its corners from each slice's
 * own (finishTriangles of each slice; rust/src/post.rs, weld_join): the same
 * vertices and indices as finishing all the corners at once. */
export function weldJoin(slices: FinishedOwner[]): FinishedOwner {
  const wasm = loaded();
  const floatCount = slices.reduce((sum, slice) => sum + slice.vertices.length, 0);
  const indexCount = slices.reduce((sum, slice) => sum + (slice.index?.length ?? 0), 0);
  const corners = slices.reduce((sum, slice) => sum + (slice.index?.length ?? slice.vertices.length / 6), 0);
  const floatBytes = Math.max(4, floatCount * 4), indexBytes = Math.max(4, indexCount * 4), sizeBytes = Math.max(4, slices.length * 8);
  return withBuffers(wasm, [floatBytes, indexBytes, sizeBytes], ([vertices, indices, sizes]) => {
    let floatAt = 0, indexAt = 0;
    const sizeView = new Uint32Array(wasm.memory.buffer, sizes, slices.length * 2);
    slices.forEach((slice, k) => {
      new Float32Array(wasm.memory.buffer, vertices + floatAt * 4, slice.vertices.length).set(slice.vertices);
      if (slice.index) new Uint32Array(wasm.memory.buffer, indices + indexAt * 4, slice.index.length).set(slice.index);
      sizeView[k * 2] = slice.vertices.length; sizeView[k * 2 + 1] = slice.index?.length ?? 0;
      floatAt += slice.vertices.length; indexAt += slice.index?.length ?? 0;
    });
    const count = wasm.nv_weld_join(vertices, floatCount, indices, indexCount, sizes, slices.length);
    if (count === -2) throw new Error('Invalid welded mesh slices.');
    // Every corner unique: the slices' corners in order, as finishing does.
    if (count < 0) return { vertices: new Float32Array(wasm.memory.buffer, vertices, floatCount).slice(), index: null };
    const welded = floats(wasm, count);
    return withBuffers(wasm, [Math.max(4, corners * 4)], ([output]) => {
      wasm.nv_post_indices(output); return { vertices: welded, index: new Uint32Array(wasm.memory.buffer, output, corners).slice() };
    }, releasePost(wasm));
  });
}

/** Transformed copies of a mesh, one per 16-element transform (rust/src/deform.rs, array). */
export function arrayCopies(positions: Float32Array, normals: Float32Array | null, index: Uint32Array | null, transforms: Float64Array) {
  const copies = transforms.length / 16;
  let indices: Uint32Array | null = null;
  const result = deform([positions, normals, index, transforms], (wasm, [p, n, i, t]) => {
    const count = wasm.nv_array(p, n, positions.length / 3, i, index?.length ?? 0, t, copies);
    if (index) withBuffers(wasm, [Math.max(4, index.length * copies * 4)], ([pointer]) => {
      wasm.nv_array_indices(pointer); indices = new Uint32Array(wasm.memory.buffer, pointer, index.length * copies).slice();
    }, () => releaseDeformed(wasm));
    return count;
  });
  return result && { ...result, indices };
}

function lastError(wasm: GeometryCore) {
  const start = wasm.nv_error(), bytes = new Uint8Array(wasm.memory.buffer);
  let end = start;
  while (end < bytes.length && bytes[end]) end++;
  return new TextDecoder().decode(bytes.subarray(start, end));
}
/** Binary STL precision cleanup (rust/src/stl.rs); null when nothing changes. */
export function cleanSTL(input: Uint8Array, ranges: { start: number; count: number; reach?: number }[] | undefined, memoryLimitMB: number): Uint8Array | null {
  const wasm = loaded();
  const pairs = ranges ? Uint32Array.from(ranges.flatMap(range => [range.start, range.count])) : null, reach = Float64Array.from(ranges ?? [], range => range.reach ?? 0);
  // Without ranges, a null pointer on purpose: every face.
  const sizes = [Math.max(4, input.byteLength), ...(pairs ? [Math.max(4, pairs.byteLength), reach.byteLength + 16] : [])];
  return withBuffers(wasm, sizes, ([source, rangePointer = 0, reachBase = 0]) => {
    const reachPointer = reachBase && Math.ceil(reachBase / 8) * 8;
    new Uint8Array(wasm.memory.buffer, source, input.byteLength).set(input);
    if (pairs) new Uint32Array(wasm.memory.buffer, rangePointer, pairs.length).set(pairs);
    if (pairs) new Float64Array(wasm.memory.buffer, reachPointer, reach.length).set(reach);
    const length = wasm.nv_stl_clean(source, input.byteLength, rangePointer, pairs ? pairs.length / 2 : 0, reachPointer, memoryLimitMB);
    if (length < 0) throw new Error(lastError(wasm));
    if (length === 0) return null;
    return withBuffers(wasm, [length], ([output]) => {
      wasm.nv_stl_cleaned(output); return new Uint8Array(wasm.memory.buffer, output, length).slice();
    }, () => wasm.nv_stl_cleaned(0));
  });
}

// Take the result rust/src/repair.rs stashed: floats, ints, numbers and text.
function takeRepair(wasm: GeometryCore) {
  const release = () => wasm.nv_repair_take(0, 0, 0, 0);
  const counts = withBuffers(wasm, [16], ([sizes]) => {
    wasm.nv_repair_sizes(sizes); return Array.from(new Uint32Array(wasm.memory.buffer, sizes, 4));
  }, release);
  const [floats, ints, numbers, text] = counts, bytes = 8 + numbers * 8 + floats * 4 + ints * 4 + text;
  return withBuffers(wasm, [bytes], ([base]) => {
    const n = base + (8 - base % 8) % 8, f = n + numbers * 8, i = f + floats * 4, t = i + ints * 4;
    wasm.nv_repair_take(f, i, n, t);
    return { floats: new Float32Array(wasm.memory.buffer, f, floats).slice(), ints: new Int32Array(wasm.memory.buffer, i, ints).slice(),
      numbers: Array.from(new Float64Array(wasm.memory.buffer, n, numbers)), text: new TextDecoder().decode(new Uint8Array(wasm.memory.buffer, t, text)) };
  }, release);
}
/** Mesh repair after validation (rust/src/repair.rs); limits: maxTriangles, memory bytes, maxHoleEdges. */
export function repairTriangles(positions: Float32Array, index: Uint32Array | null, limits: [number, number, number]) {
  return call([positions, index, Float64Array.from(limits)], (wasm, [p, i, l]) => {
    if (wasm.nv_repair(p, positions.length, i, index?.length ?? 0, l) < 0) throw new Error(lastError(wasm));
    const result = takeRepair(wasm);
    return { positions: result.floats, numbers: result.numbers, warnings: result.text ? result.text.split('\n') : [] };
  });
}
/** Boundary-only precision weld; mapping is null when nothing is joined. */
export function boundarySeams(points: Float64Array, faces: Uint32Array, boundary: Uint32Array, tolerance: number, maxChecks: number) {
  return call([points, faces, boundary], (wasm, [p, f, b]) => {
    const welded = wasm.nv_seams(p, points.length, f, faces.length / 3, b, boundary.length / 2, tolerance, maxChecks);
    const result = takeRepair(wasm);
    return { mapping: welded > 0 ? result.ints : null, welded, warning: result.text || undefined };
  });
}
/** Position-only seam stitching of complete triangles; positions are null when unchanged. */
export function triangleSeams(positions: Float32Array, index: Uint32Array | null) {
  return call([positions, index], (wasm, [p, i]) => {
    const welded = wasm.nv_triangle_seams(p, positions.length, i, index?.length ?? 0);
    const result = takeRepair(wasm);
    return { positions: welded > 0 ? result.floats : null, welded, reason: result.text || undefined };
  });
}

export type DecodedGeometry = { positions: Float32Array; normals: Float32Array; index: Uint32Array | null };
// Run a project call on UTF-8 text; its message is the result, or the error.
// (A file's own bytes are handed over as they are: read as text first, 31 MB
// took 0.07 s to become a string and 0.1 s to become bytes again. Text read
// from a file loses a byte order mark; so do its bytes here.)
function projectCall(name: 'nv_project_decode' | 'nv_project_validate', text: string | Uint8Array) {
  const wasm = loaded(), unreadable = 'Not enough memory to read this project.';
  const marked = typeof text !== 'string' && text[0] === 0xef && text[1] === 0xbb && text[2] === 0xbf;
  const bytes = typeof text === 'string' ? new TextEncoder().encode(text) : marked ? text.subarray(3) : text;
  const status = withBuffers(wasm, [Math.max(1, bytes.length)], ([pointer]) => {
    new Uint8Array(wasm.memory.buffer, pointer, bytes.length).set(bytes); return wasm[name](pointer, bytes.length);
  }, undefined, unreadable);
  const length = wasm.nv_project_message_size();
  const message = withBuffers(wasm, [Math.max(1, length)], ([output]) => {
    wasm.nv_project_message(output); return new TextDecoder().decode(new Uint8Array(wasm.memory.buffer, output, length));
  }, () => wasm.nv_project_release(), unreadable);
  if (status) { wasm.nv_project_release(); throw new Error(message); }
  return { wasm, message };
}

/** A project file checked and decoded in Rust (rust/src/project.rs): the
 * normalized document as JSON and each geometry's buffers. Throws the
 * file's first problem. */
export function decodeProjectFile(text: string | Uint8Array): { document: string; geometries: DecodedGeometry[] } {
  const { wasm, message } = projectCall('nv_project_decode', text);
  try {
    const geometries: DecodedGeometry[] = [];
    for (let i = 0; ; i++) {
      // The finally below releases the decoded project on any failure.
      const counts = withBuffers(wasm, [24], ([sizes]) => wasm.nv_project_geometry_size(i, sizes) ? null
        : Array.from(new Float64Array(wasm.memory.buffer, sizes, 3)), undefined, 'Not enough memory to read this project.');
      if (!counts) break;
      const [positions, normals, indices] = counts, bytes = Math.max(4, (positions + normals + Math.max(0, indices)) * 4);
      withBuffers(wasm, [bytes], ([buffer]) => {
        wasm.nv_project_geometry(i, buffer, buffer + positions * 4, buffer + (positions + normals) * 4);
        geometries.push({ positions: new Float32Array(wasm.memory.buffer, buffer, positions).slice(),
          normals: new Float32Array(wasm.memory.buffer, buffer + positions * 4, normals).slice(),
          index: indices < 0 ? null : new Uint32Array(wasm.memory.buffer, buffer + (positions + normals) * 4, indices).slice() });
      }, undefined, 'Not enough memory to read this project.');
    }
    return { document: message, geometries };
  } finally { wasm.nv_project_release(); }
}

/** encodeProject's checks in Rust, on `{ scene, extras, geometries: count }`
 * as JSON; returns the normalized extras as JSON. Throws the first problem. */
export function validateProjectDocument(json: string): string {
  const { wasm, message } = projectCall('nv_project_validate', json);
  wasm.nv_project_release();
  return message;
}
