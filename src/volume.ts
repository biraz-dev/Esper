import * as THREE from 'three';
import { fieldGeometry } from './field';
import { latticeGeometry } from './modifier-math';
import { absorbedPrimitive, primitiveBounds, primitiveEvaluator, primitiveDistance, primitiveParameters, primitiveShape, primitiveSizes, sampledContour, validateContour, type PlacedParameters, type SDFPrimitiveParameters } from './sdf-primitives';
import { descriptorField, executeSDFJob } from './sdf-job-executor';
import type { SDFWasm } from './sdf';
import { sdfDistanceScale } from './sdf-distance';
import { bendsInto, restBox } from './sdf-warp';
import { sdfAssemblyReaches, sdfPiecesApart, sdfScopeEncode, sdfScopeReaches } from './sdf-scope';
import { decimateSDF, MAX_DECIMATION_TRIANGLES } from './sdf-decimate';
import { sdfGeometry } from './sdf-buffers';
import { subdivideTriangles } from './geometry-core';
import { drawnIn, partSurface } from './cutter-part';
import { withoutFlatTriangles } from './flat-triangles';
import { bentTriangles } from './bent-triangles';
import type { SDFBuffer } from './sdf-buffers';
import { FIELD_RESULT, type SDFDeformation, type SDFDescriptor, type SDFJob } from './sdf-job';
import type { ChunkJob, ConvertRequest, FieldPart, FieldRequest, FinishedField, VolumeCPU, VolumeField } from './volume-kernel';
import { LATTICE_OFFSET, latticeSpan, MESHER_RUNGS, normalizeVolumeSettings, tooManyTriangles, volumeMemoryLimit, DEFAULT_VOLUME_MEMORY_MB, MAX_NATIVE_VOLUME_MB, MAX_VOLUME_MEMORY_MB,
  VOLUME_TRIANGLE_LIMIT } from './volume-types';
import type { VolumeDescriptor, VolumeMetrics, VolumeResult, VolumeSettings } from './volume-types';
import { thinShapeError, type Softened } from './thin-shape';

export interface VolumeMesherWasm {
  memory: WebAssembly.Memory;
  esper_heap_bytes?(): number;
  sdf_alloc(count: number): number;
  sdf_free(pointer: number, count: number): void;
  sdf_mesh_samples(values: number, nx: number, ny: number, nz: number, bounds: number): number;
  sdf_mesh_lattice?(values: number, nx: number, ny: number, nz: number, frame: number): number;
  sdf_result_count(): number;
  sdf_result_status?(): number;
  sdf_result_free(pointer: number, count: number): void;
}
type Descriptor = SDFDescriptor & { volume?: VolumeDescriptor };
export type VolumeJob = Omit<SDFJob, 'objects' | 'cut'> & {
  objects: Descriptor[]; quality?: 'preview' | 'export'; interactive?: number; warm?: boolean; cut?: { cutter: Descriptor; inside: boolean };
  // Diagnostics and tests only: answer every far-field query exactly, or set
  // the certified cap's world-unit slack above its proven sign margin.
  exactExtension?: boolean; extensionSlack?: number;
};
// Samples sit on one world lattice: sample (x, y, z) is at (index + (x, y, z) + offset) * step.
type Grid = { bounds: THREE.Box3; dims: [number, number, number]; count: number; step: THREE.Vector3; index: [number, number, number]; offset: [number, number, number] };
// `matrix`, `inverse` and `scale`: the space its distance is taken in, and
// back. A primitive scaled unevenly along its own axes has a rigid frame
// there with the scale in its sizes (`primitive`; sdf-primitives.ts
// absorbedPrimitive); `own` is always the object's own inverse, which its
// finished triangles return by.
type Prepared = {
  descriptor: Descriptor; matrix: THREE.Matrix4; inverse: THREE.Matrix4; scale: number; own: THREE.Matrix4; primitive?: PlacedParameters;
  localBounds: THREE.Box3; bounds: THREE.Box3; grid?: Uint8Array; settings?: VolumeSettings;
  result?: VolumeResult; triangles?: Float32Array; band?: number; threshold?: number; evaluate?: (x: number, y: number, z: number) => number;
  /** The step that its Detail asks, in its own units, where its settings hold a finer one (deformPrimitive). */
  asked?: number;
};
const now = () => performance.now();
const empty = (id: string): SDFBuffer => ({ id, vertices: new Float32Array(), index: null, limited: false });
// One small completed source surface and one evaluated grid are enough for
// ordinary drags. Main-thread source-grid caching survives worker cancellation.
// Source surfaces by key: the settled one and a drag preview's coarser one.
const surfaceCache = new Map<string, Float32Array>();
let evaluatedCache: { key: string; grid: Uint8Array; bounds: THREE.Box3; triangles: Float32Array } | undefined;
const CACHE_LIMIT = 16 * 1024 * 1024;
type Retained = Set<ArrayBufferLike>;
/** Why a conversion that needs `needed` bytes is not started with `limit`
 * of them to work in; `largest` is what the largest RAM allowance would
 * give it. */
function conversionRefusal(needed: number, limit: number, largest: number): string {
  const megabytes = (bytes: number) => Math.max(0, Math.ceil(bytes / 1024 ** 2)).toLocaleString('en-GB');
  const need = `Converting this mesh at this detail needs about ${megabytes(needed)} MB`;
  if (largest >= needed && largest > limit) return `${need}, and its RAM allowance leaves ${megabytes(limit)} MB. Increase RAM allowance, or lower the detail.`;
  return needed > MAX_NATIVE_VOLUME_MB * 1024 * 1024
    ? `${need}; the converter works within ${MAX_NATIVE_VOLUME_MB.toLocaleString('en-GB')} MB, whatever the RAM allowance. Lower the detail, or decimate the mesh.`
    : `${need}, and ${megabytes(limit)} MB is free even at the largest RAM allowance. Lower the detail, decimate the mesh, or keep fewer large converted meshes in the scene.`;
}
const budgetError = (budget: number) => new Error(`Volume sampling exceeds the ${budget / 1024 ** 2} MiB processing budget. Lower detail, increase RAM allowance, or reduce the connected scene extent or number of volumes.`);

// What lies below the geometry module's heap: its stack (1 MiB) and static
// data, in the first 1.1 MiB of its memory, counted with room to spare.
const MODULE_BASE_BYTES = 2 * 1024 * 1024;
/** What the geometry module holds: its heap in use and what lies below it,
 * never more than its memory. That memory never shrinks, and in the page the
 * module also makes every plain-shape mesh (the view's, exports, Matrix):
 * counted whole, the session's largest such build made every later
 * converted export that memory limits coarser, for the rest of the session
 * (scripts/volume-session-memory.test.mjs). What it has freed it holds no
 * more, as the kernel counts its own (volume-kernel.ts memoryBytes); while
 * the module is as small as it starts, its memory is what counts. */
function moduleBytes(rust: VolumeMesherWasm) {
  const memory = rust.memory.buffer.byteLength;
  return rust.esper_heap_bytes ? Math.min(memory, rust.esper_heap_bytes() + MODULE_BASE_BYTES) : memory;
}

function workingBytes(rust: VolumeMesherWasm, nano: VolumeCPU, retained: Retained, extra: ArrayBufferView[] = []) {
  // Source/evaluated grids can alias, as can copied objects' immutable sources.
  // Count backing stores once, including cached buffers and temporary geometry.
  const buffers = new Set(retained);
  for (const view of [...extra, ...surfaceCache.values(), evaluatedCache?.grid, evaluatedCache?.triangles]) if (view) buffers.add(view.buffer);
  let bytes = moduleBytes(rust) + nano.memoryBytes;
  for (const buffer of buffers) bytes += buffer.byteLength;
  return bytes;
}

/** Lets go of all that is kept for later jobs alone, in both modules and here. What a job was refused for want of memory,
 * or how coarsely it was sampled for it, hung on what had been made before it: the same form could come out finer as the
 * first export of a session than as the second (31 December). So every place that finds memory short lets go before it
 * refuses, and before what stays (a file, the meshes that a command makes) is sampled more coarsely, and then holds what
 * the job itself holds, as it would in a session that had made nothing yet; and a job whose triangles leave Esper begins
 * so (volumeJob). (A view's lattice lets go of the fields' work alone, as ever: memoryGuard.) */
function letGo(nano: VolumeCPU, held?: Retained) {
  nano.letGo?.(); surfaceCache.clear();
  // (But not of the bent surface and its distances that the job at hand itself holds, `held`: that frees nothing while it
  // has them, and each view of a form that is short of memory would convert its bent mesh anew, though nothing changed.)
  if (!(held && evaluatedCache && held.has(evaluatedCache.grid.buffer) && held.has(evaluatedCache.triangles.buffer))) evaluatedCache = undefined;
}

/** What a conversion may take (`limit`) and what it needs, once all that is kept for later jobs is let go of where that is
 * short (convert). `said`: what the kernel itself reckons; null where it would refuse the mesh or its lattice whatever
 * the room (more than its 16 million samples), undefined where it cannot be asked. */
function conversionRoom(rust: VolumeMesherWasm, nano: VolumeCPU, positions: Float32Array, bounds: THREE.Box3, settings: VolumeSettings,
  retained: Retained, budget: number, extra: ArrayBufferView[]) {
  let working = workingBytes(rust, nano, retained, [positions, ...extra]);
  // Native conversion bounds its input/BVH/tree working data. Leave equal room
  // for heap growth and the returned JS grid instead of allocating every source
  // first and discovering an aggregate overflow only at the sampling stage.
  const allowed = (allowance: number, room: number) => Math.min(allowance, Math.floor(room / 2), MAX_NATIVE_VOLUME_MB * 1024 * 1024);
  let limit = allowed(settings.memoryLimitMB * 1024 * 1024, budget - working);
  // What the kernel reckons it needs, where it can say (at least its tree's
  // working data): said here with its numbers, before the kernel is asked,
  // whose own refusals are fixed sentences.
  const said = nano.conversionBytes?.(positions, settings, bounds.getSize(new THREE.Vector3()).toArray());
  const needed = said ?? positions.byteLength + positions.length / 9 * 512 + 2 * 1024 * 1024;
  // (Short too where the kernel's own two gigabytes would not hold the conversion beside what it keeps: it counts that
  // against them whatever it is allowed, rust/src/volume.rs prepare_conversion.)
  if (limit < needed || nano.memoryBytes + positions.byteLength + needed > MAX_NATIVE_VOLUME_MB * 1024 * 1024) {
    letGo(nano, retained); working = workingBytes(rust, nano, retained, [positions, ...extra]); limit = allowed(settings.memoryLimitMB * 1024 * 1024, budget - working);
  }
  return { allowed, working, limit, needed, said };
}

// Source meshes may carry internal shells; mesher output never does, so only
// sources leave out internal triangles (see VolumeCPU.convert). `spread`:
// helper workers convert parts of it too (a 'convert' request; the same grid).
// `bounds`: the box of `positions`, which every caller has.
function* convert(rust: VolumeMesherWasm, nano: VolumeCPU, positions: Float32Array, bounds: THREE.Box3, settings: VolumeSettings,
  retained: Retained, budget: number, extra: ArrayBufferView[] = [], source = false, spread = false): Steps<Uint8Array> {
  const { allowed, working, limit, needed } = conversionRoom(rust, nano, positions, bounds, settings, retained, budget, extra);
  if (limit < needed) {
    // A larger allowance is worth advising only where the largest would do:
    // the kernel converts within MAX_NATIVE_VOLUME_MB whatever it is given.
    const largest = MAX_VOLUME_MEMORY_MB * 1024 * 1024;
    throw new Error(conversionRefusal(needed, limit, allowed(largest, Math.max(budget, largest) - working)));
  }
  const own = { ...settings, memoryLimitMB: limit / (1024 * 1024) };
  const grid = spread && nano.canConvertParts ? (yield { type: 'convert', request: { positions, settings: own, external: source } }) as Uint8Array
    : nano.convert(positions, own, source);
  retained.add(grid.buffer);
  if (workingBytes(rust, nano, retained, extra) > budget) throw budgetError(budget);
  return grid;
}

function meshBounds(positions: Float32Array) {
  const box = new THREE.Box3(), point = new THREE.Vector3();
  for (let i = 0; i < positions.length; i += 3) box.expandByPoint(point.fromArray(positions, i));
  if (box.isEmpty() || ![...box.min.toArray(), ...box.max.toArray()].every(Number.isFinite)) throw new Error('The volume source has no finite surface.');
  return box;
}
// A converted mesh's source triangles reach the worker once and are the
// same array in every later job (kept-sources.ts), as they are in tests that
// pass them again: their bounds are worked out once (9 ms each job for the
// 300k-triangle torus).
const sourceBounds = new WeakMap<Float32Array, THREE.Box3>();
function sourceMeshBounds(positions: Float32Array) {
  let box = sourceBounds.get(positions);
  if (!box) sourceBounds.set(positions, box = meshBounds(positions));
  return box.clone();
}

// Nonintegral padding avoids placing flat source faces exactly on sampling
// vertices, which otherwise introduces collapsed tetrahedra at zero crossings.
// Every grid of one voxel size samples the same world lattice, offset by fixed
// irrational fractions so flat faces avoid sample planes. Moving one object
// leaves every other sample in place, bit for bit, because coordinates come
// from global lattice indices. At least two voxels of padding remain each side.
function samplingGrid(bounds: THREE.Box3, voxelSize: number): Grid {
  if (!(voxelSize > 0) || !Number.isFinite(voxelSize)) throw new Error('Choose a positive volume voxel size.');
  const lower = bounds.min.toArray(), upper = bounds.max.toArray();
  const { index, dims } = latticeSpan(lower, upper, voxelSize);
  const coordinate = (a: number, i: number) => (index[a] + i + LATTICE_OFFSET[a]) * voxelSize;
  const count = dims[0] * dims[1] * dims[2];
  const box = new THREE.Box3(new THREE.Vector3(...[0, 1, 2].map(a => coordinate(a, 0))), new THREE.Vector3(...[0, 1, 2].map(a => coordinate(a, dims[a] - 1))));
  return { bounds: box, dims, count, step: new THREE.Vector3(voxelSize, voxelSize, voxelSize), index, offset: [...LATTICE_OFFSET] };
}

// Working bytes per sample beyond what is already held. Measured peaks of the
// Rust field and chunked mesher are 30-120 bytes per sample across previews,
// exports, Field-deformed sources and deformed primitives (the most for small
// grids, where fixed costs weigh more), plus up to about 30 in JS where a
// source is sampled there; this keeps a margin over all of them.
const SAMPLE_BYTES = 192;
function memoryGuard(rust: VolumeMesherWasm, nano: VolumeCPU, grid: Grid, retained: Retained, budget: number, outputBytes: number, stays: boolean) {
  // Includes both real Wasm heaps, JS inputs/copies and a conservative
  // surface/output allowance. This is a working-set estimate; browser process
  // overhead is reported separately by the browser benchmark.
  let estimate = workingBytes(rust, nano, retained) + outputBytes + grid.count * SAMPLE_BYTES;
  // Results kept between poses can always be dropped to make room: all that is kept for later jobs where the mesh
  // `stays` (a file, what a command makes), so that it hangs on its form alone; for a view the fields' work alone, as
  // ever. (A view that let go of all added its volumes to the kernel anew, and sent them to every helper, at each
  // drawing of a form that is short of memory: 0.29 s where 0.16 for a converted ball 164 steps across with 128 MB.
  // And the fields' work is not the normals found for the form's corners, which a view keeps as well: the kernel's
  // clearFieldCaches, not its letGo. `stays` has no default: a call that forgot it gave a view the file's rule.)
  if (estimate > budget) { if (stays) letGo(nano, retained); else nano.clearFieldCaches?.(); estimate = workingBytes(rust, nano, retained) + outputBytes + grid.count * SAMPLE_BYTES; }
  // Quality chooses spacing; available RAM determines how much sampling fits.
  // The absolute ceiling matches Rust's sampled-field mesher.
  if (!Number.isSafeInteger(grid.count) || cellsOf(grid) > MAX_SAMPLED_CELLS || estimate > budget) {
    throw budgetError(budget);
  }
  return estimate;
}

/** The RAM allowance of a plain shape that is bent, which is converted for it: To SDF's at its Detail, as a Cage's is. (With
 * 1,024 MB throughout, a pulled form came out coarser at the finest Detail than at the one before it.) */
const bentMemory = (resolution: number) => [1, 1, 2, 4][resolution - 1] * DEFAULT_VOLUME_MEMORY_MB;

/** The most cells Rust's sampled-field mesher takes. */
const MAX_SAMPLED_CELLS = 8_000_000;
/** How near the finest step that fits an export of bent plain shapes is sought (volumeJob): within half a hundredth. */
const FINEST_WITHIN = 1.005;
const cellsOf = (grid: Grid) => (grid.dims[0] - 1) * (grid.dims[1] - 1) * (grid.dims[2] - 1);

function fitsBudget(rust: VolumeMesherWasm, nano: VolumeCPU, grid: Grid, retained: Retained, budget: number, outputBytes: number, stays: boolean) {
  try { memoryGuard(rust, nano, grid, retained, budget, outputBytes, stays); return true; } catch { return false; }
}

// A lattice only a few samples thick is nearly all surface, and a triangle
// costs the kernel far more than a sample does: its heap peaked at 150 to 200
// bytes a sample for squashed converted meshes on lattices 30 and more
// samples thick, and at 450 to 490 on lattices 11 thick (about 60 a sample
// and 210 to 320 a triangle throughout), where memoryGuard's estimate let a
// job through that then ran the kernel out of its two GiB. About eight
// triangles cross each cell of a surface, counted here as the lattice's own
// faces. The further rungs of the coarsening ladder, which make such
// lattices, are held to this as well (see volumeJob); whatever the
// allowance, half the kernel's ceiling is left for its buffers to grow into.
const SURFACE_SAMPLE_BYTES = 60, SURFACE_TRIANGLE_BYTES = 330, SURFACE_CELL_TRIANGLES = 8;
function surfaceFits(rust: VolumeMesherWasm, nano: VolumeCPU, grid: Grid, retained: Retained, budget: number, outputBytes = 0) {
  const [nx, ny, nz] = grid.dims, triangles = SURFACE_CELL_TRIANGLES * 2 * (nx * ny + ny * nz + nz * nx);
  // (Of what stays, nothing kept for later jobs is left to let go of here: a rung beyond the ladder is tried only once the
  // rungs before it were over the allowance, and memoryGuard let go of it all at the first of them. A view counts what
  // is kept, as ever.)
  return workingBytes(rust, nano, retained) + outputBytes + grid.count * SURFACE_SAMPLE_BYTES + triangles * SURFACE_TRIANGLE_BYTES
    <= Math.min(budget, MAX_NATIVE_VOLUME_MB * 1024 * 1024 / 2);
}

// The world lattice is cut into fixed chunks of CHUNK cells. Each chunk is
// meshed from its own samples plus one sample around them (what gradient taps
// and zero ties read), keeping only triangles from its own cells. Chunk
// meshes depend only on those samples, so a chunk whose samples are unchanged
// reuses its triangles; corners and normals come from global lattice indices,
// so vertices on chunk borders match bit for bit from either side.
// The drag preview's coarsening when a job does not name one.
const DRAG_COARSENING = 1.5;
/** A volume's preview step: its setting, or, while dragging, at least twice the
 * stored voxel, the drag base before previews showed the stored detail. */
function previewStep(settings: { previewVoxelSize: number; voxelSize: number }, job: { interactive?: number }) {
  return job.interactive ? Math.max(settings.previewVoxelSize, settings.voxelSize * 2) : settings.previewVoxelSize;
}
let CHUNK = 16;
// Tests only: a chunk larger than any grid meshes it in one call, as before chunking.
export function setMeshChunkCells(cells: number) { CHUNK = cells; }
function rawGeometry(vertices: Float32Array) {
  const packed = new Float32Array(vertices.length / 7 * 6);
  for (let i = 0, j = 0; i < vertices.length; i += 7) for (let k = 0; k < 6; k++) packed[j++] = vertices[i + k];
  return sdfGeometry({ id: '', vertices: packed, index: null, limited: false });
}

function geometryTriangles(geometry: THREE.BufferGeometry) {
  const positions = geometry.getAttribute('position'), index = geometry.index;
  const result = new Float32Array((index?.count ?? positions.count) * 3);
  for (let i = 0; i < result.length / 3; i++) {
    const v = index ? index.getX(i) : i;
    result.set([positions.getX(v), positions.getY(v), positions.getZ(v)], i * 3);
  }
  return result;
}

// Deform a complete operand before it joins the Boolean field. Deforming the
// per-owner fragments of an already combined surface separates shared seams.
// Parameters remain the immutable source; this temporary mesh/grid lives only
// in the CPU job and uses the same sampling tiers as ordinary SDF primitives.
// A deformed primitive's undeformed mesh depends only on its kind, shape
// parameters and meshing, so recent ones are kept: dragging its deformer
// does not re-mesh it. A drag preview (`thin`) uses it simplified, like a
// Field-deformed volume's source surface, to keep revoxelization fast.
const primitiveCache = new Map<string, SDFBuffer>();
function primitiveSource(rust: VolumeMesherWasm, descriptor: Descriptor, meshing: SDFJob['settings'], thin: boolean): SDFBuffer {
  const parameters = { ...descriptor.parameters, operation: 'union' as const, blend: 0 };
  const key = JSON.stringify([descriptor.kind, parameters, meshing.resolution, thin]);
  let source = primitiveCache.get(key);
  if (source) { primitiveCache.delete(key); primitiveCache.set(key, source); return source; }
  if (!primitiveShape(descriptor.kind)) throw new Error(`Unsupported SDF primitive: ${descriptor.kind}.`);
  source = thin ? (() => {
    const full = primitiveSource(rust, descriptor, meshing, false), v = full.vertices;
    const corners = full.index ?? Uint32Array.from({ length: v.length / 6 }, (_, i) => i), soup = new Float32Array(corners.length * 7);
    corners.forEach((c, i) => { soup.set(v.subarray(c * 6, c * 6 + 6), i * 7); });
    const thinned = decimateSDF(soup, .8), packed = new Float32Array(thinned.length / 7 * 6);
    for (let i = 0, j = 0; i < thinned.length; i += 7) for (let k = 0; k < 6; k++) packed[j++] = thinned[i + k];
    return { id: descriptor.id, vertices: packed, index: null, limited: false };
  })() : executeSDFJob(rust as unknown as SDFWasm, {
    objects: [{ id: descriptor.id, kind: descriptor.kind, matrix: new THREE.Matrix4().toArray(), parameters }],
    settings: { ...meshing, decimation: 0 }, indexed: true,
  })[0];
  primitiveCache.set(key, source);
  for (const oldest of primitiveCache.keys()) if (primitiveCache.size > 4) primitiveCache.delete(oldest);
  return source;
}

/** Steps across a plain shape's thinnest side, by the scene's Detail. */
const primitiveSamples = (meshing: SDFJob['settings']) => [40, 56, 80, 112][meshing.resolution - 1];
/** How finely a bent plain shape's distances are kept, in its own units: by its size, as finely as it is meshed. */
function voxelOf(size: THREE.Vector3, meshing: SDFJob['settings']) {
  const samples = primitiveSamples(meshing);
  return Math.max(.00001, Math.min(size.x, size.y, size.z) / samples, Math.max(size.x, size.y, size.z) / (samples * 4));
}
const primitiveVoxel = (kind: string, parameters: PlacedParameters, meshing: SDFJob['settings']) => voxelOf(primitiveBounds(kind, parameters).getSize(new THREE.Vector3()), meshing);

/** What a cutter's solids can feel of it (prepareAll): where they lie, in the world, with room about them; how finely the
 * finest of them is kept (`step`); and the finest that their Details ask (`asked`: coarser than `step` where a thin pull
 * made one of them finer than its Detail). */
type Felt = { box: THREE.Box3; step: number; asked: number };
/** How many triangles the plain mesher gives a cube, and so the whole cutter of a Line cut, by the scene's Detail. */
const wholeTriangles = (meshing: SDFJob['settings']) => 48 * primitiveSamples(meshing) ** 2;

/** Steps across the reach of a pull that draws the clay out `REACH_DRAWN` times its reach or farther, where the Detail
 * gives fewer: an export then goes as finely as that asks, and no finer than the finest Detail does. With four (Detail 1
 * on a ball 50 mm across), a horn 10 mm wide and 25 long came out of the file 1.3 mm shorter than it was drawn, its
 * sides parted as they are now; one 5 mm wide and 10 long, 6.3 mm shorter, and 3 to 4 mm at Detail 2. With eight, both
 * 0.1 mm. That is two steps across the horn a tenth of the reach below its tip, where it is a quarter of the reach
 * broad. A shorter pull leaves the clay thicker there (0.37 of the reach drawn out twice the reach, 0.48 once, 0.65
 * half: as its length to the power of `REACH_POWER`, nearly) and asks as many fewer steps, so that each loses about as
 * much of its height, two or three hundredths of its reach; and a nudge makes no file finer. */
const REACH_STEPS = 8, REACH_DRAWN = 5, REACH_POWER = .42;
/** How much of a step a bent surface may leave the triangles it is converted from. */
const BENT_OFF = 16;
/** The step that the pulls among the bends ask at most, in the world; a Lattice asks none, nor does a turn or a scale.
 * A pull that takes hold of the horn an earlier one drew out draws it out further, and thinner: several short pulls in a
 * row leave a horn as thin as one long pull does (drawn in five, each judged by itself, it came out 6 mm short). So each
 * counts what the horn it stands on was drawn out by already, in its own reaches, and the more of it the nearer that
 * horn's tip it takes hold; what was pulled elsewhere on the form counts for nothing (ten nudges spread over a ball,
 * counted together, made its file twice as large). */
export const reachStep = (bends: readonly SDFDeformation[]) => {
  const pulls: { reach: number; from: THREE.Vector3; to: THREE.Vector3; drawn: number }[] = [];
  let least = Infinity;
  for (const bend of bends) {
    if (bend.kind !== 'field') continue;
    const matrix = new THREE.Matrix4().fromArray(bend.matrix), reach = bend.data.radius * sdfDistanceScale(matrix.clone().invert());
    const from = new THREE.Vector3().setFromMatrixPosition(matrix), to = new THREE.Vector3(...bend.data.translation).multiplyScalar(bend.data.strength).applyMatrix4(matrix);
    const own = from.distanceTo(to) / reach;
    if (!(own > 0 && Number.isFinite(own))) continue;
    // What it stands on, and how far up: the nearest place on an earlier pull's path, from where that took hold to where it drew its middle.
    let before = 0;
    for (const earlier of pulls) {
      const along = earlier.to.clone().sub(earlier.from), share = THREE.MathUtils.clamp(from.clone().sub(earlier.from).dot(along) / along.lengthSq(), 0, 1);
      if (from.distanceTo(along.multiplyScalar(share).add(earlier.from)) <= earlier.reach / 2) before = Math.max(before, share * earlier.drawn * reach / earlier.reach);
    }
    const drawn = own + before;
    pulls.push({ reach, from, to, drawn });
    least = Math.min(least, reach / Math.min(REACH_STEPS, REACH_STEPS * (drawn / REACH_DRAWN) ** REACH_POWER));
  }
  return least;
};

// `coarsening` > 1 for a drag preview: the deformed surface is revoxelized
// that many times more coarsely (its settings keep the full step, which the
// sampling lattice coarsens separately). `felt`, for a cutter: what lies
// beyond it is not made. Undefined where no deformer moved any of it (a Field
// whose sphere misses it): it is then the shape itself.
function* deformPrimitive(rust: VolumeMesherWasm, nano: VolumeCPU, descriptor: Descriptor, quality: 'preview' | 'export',
  meshing: SDFJob['settings'], matrix: THREE.Matrix4, retained: Retained, budget: number, coarsening = 1, spread = false, felt?: Felt) {
  const inverse = matrix.clone().invert(), own = sdfDistanceScale(inverse);
  const into = felt && bendsInto(felt.box, descriptor.deformation!), bends = into?.map(({ deformation }) => deformation) ?? descriptor.deformation!;
  if (!bends.length) return undefined;
  // Of a cutter longer than its solids are, what they can feel: as finely as its size asks then, and no more finely than the
  // finest of them, which sets the step of the whole form. In edges half as long (the plain mesher's are about so), and in
  // half the triangles of the whole cutter at most, which leaves the other half of its memory to the distances.
  const most = wholeTriangles(meshing), whole = primitiveVoxel(descriptor.kind, descriptor.parameters, meshing);
  const box = into && drawnIn(descriptor.kind, descriptor.parameters, restBox(felt!.box, bends).applyMatrix4(inverse));
  const fine = box && Math.max(voxelOf(box.getSize(new THREE.Vector3()), meshing), Math.min(whole, felt!.step / own));
  const part = box && partSurface(descriptor.kind, descriptor.parameters, box, into!.map(({ held }) => held.applyMatrix4(inverse)), fine! * coarsening / 2, most / 2);
  const source = part ? undefined : primitiveSource(rust, descriptor, meshing, coarsening > 1);
  // (A Lattice takes no surface without normals; none is read here.)
  const unbent = part ? new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(part.points, 3)).setAttribute('normal', new THREE.BufferAttribute(new Float32Array(part.points.length), 3))
    .setIndex(new THREE.BufferAttribute(part.index, 1)) : sdfGeometry(source!);
  const frames = bends.map(deformation => {
    const frame = new THREE.Matrix4().fromArray(deformation.matrix);
    if (!frame.elements.every(Number.isFinite) || Math.abs(frame.determinant()) < 1e-15)
      throw new Error('An SDF deformer has a singular or nonfinite transform.');
    return frame.invert().multiply(matrix);
  });
  /** As the bends leave it, one after the other; itself where none of them moves any of it (`takes`: those that do). */
  const bentAs = (rest: THREE.BufferGeometry, takes?: SDFDeformation[]) => bends.reduce((now, deformation, i) => {
    const next = deformation.kind === 'field' ? fieldGeometry(now, frames[i], deformation.data) : latticeGeometry(now, frames[i], deformation.offsets, deformation.divisions);
    if (next !== now) { takes?.push(deformation); if (now !== rest) now.dispose(); }
    return next;
  }, rest);
  const takes: SDFDeformation[] = [], geometry = bentAs(unbent, takes);
  try {
    if (geometry === unbent) return undefined;
    const finest = primitiveVoxel(descriptor.kind, descriptor.parameters, { ...meshing, resolution: 4 });
    let voxelSize = part ? fine! : quality === 'export' ? Math.max(finest, Math.min(whole, reachStep(takes) / own)) : whole;
    const places = (points: Float32Array) => {
      const rest = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(points, 3)).setAttribute('normal', new THREE.BufferAttribute(new Float32Array(points.length), 3)), now = bentAs(rest);
      const at = now.getAttribute('position').array as Float32Array; now.dispose(); rest.dispose(); return at;
    };
    const bent = geometryTriangles(geometry), room = Math.min(budget, MAX_NATIVE_VOLUME_MB * 1024 ** 2) / 2;
    // (Not a cutter's face: that is made in sides of half a step wherever a pull takes hold of it, and what it may hold is
    // counted in triangles. Parted as well, it came to six times as many for a pull 4 mm wide in its middle, with a face
    // a millimetre nearer in one trial and two further off in another: it is left as it always was.)
    let triangles = withoutFlatTriangles(quality === 'export' && !part ? bentTriangles(geometryTriangles(unbent), bent, places, voxelSize / BENT_OFF, Math.max(bent.length / 9, room / 2 / 512)) : bent), localBounds = meshBounds(triangles);
    retained.add(triangles.buffer);
    const attributes = Object.values(geometry.attributes).map(attribute =>
      attribute instanceof THREE.InterleavedBufferAttribute ? attribute.data.array : attribute.array);
    const held = [...(source ? [source.vertices] : []), ...(source?.index ? [source.index] : []), ...attributes];
    /** Its settings with that step, and as they are converted: more coarsely in a drag. */
    const settingsAt = (voxel: number) => { const kept = normalizeVolumeSettings({ voxelSize: voxel, previewVoxelSize: voxel, exportVoxelSize: voxel,
      bandVoxels: 4, memoryLimitMB: budget / 1024 ** 2 }); return { kept, made: { ...kept, voxelSize: kept.voxelSize * coarsening } }; };
    if (part) {
      // And long as a pull may have drawn it: in no more memory than the whole cutter takes, whose triangles are nearly all
      // of it (512 bytes each, and where they lie: volume-kernel.ts conversionBytes).
      const size = localBounds.getSize(new THREE.Vector3()).toArray();
      const over = () => { const bytes = nano.conversionBytes?.(triangles, normalizeVolumeSettings({ voxelSize, bandVoxels: 4 }), size); return bytes === null || bytes !== undefined && bytes > most * 550; };
      for (let tries = 0; tries < 30 && over(); tries++) voxelSize *= 1.1;
    }
    // A pull's finer step only as far as the conversion takes it, a tenth coarser at a time, and at its Detail's own step
    // as ever: a hair 1 mm wide pulled out of a plate 60 mm long asked for the finest Detail's step, which is more than
    // the converter's 16 million samples, and the plate was refused at the Details that had always exported it.
    else {
      const taken = (voxel: number) => { const { limit, needed, said } = conversionRoom(rust, nano, triangles, localBounds, settingsAt(voxel).made, retained, budget, held); return said !== null && limit >= needed; };
      while (voxelSize < whole && !taken(voxelSize)) voxelSize = Math.min(whole, voxelSize * 1.1);
      // And where even its Detail's own step is short with its sides parted (they are more triangles, and so more memory:
      // 114 MB where 108 for a plate with a hair), it is converted as it was before they were: short, but not refused.
      if (quality === 'export' && !(voxelSize < whole) && !taken(voxelSize)) {
        retained.delete(triangles.buffer); triangles = withoutFlatTriangles(bent); localBounds = meshBounds(triangles); retained.add(triangles.buffer);
      }
    }
    const { kept: settings, made } = settingsAt(voxelSize);
    const grid = yield* convert(rust, nano, triangles, localBounds, made, retained, budget, held, false, spread);
    // (Told as large as it is, or a cut near a form's edge would be named as a thin shape, that comes out softened.)
    if (part) localBounds.union(primitiveBounds(descriptor.kind, descriptor.parameters));
    // (A cutter's part asks what the Details of its solids ask, as it did before a thin pull could make a solid finer than
    // its Detail, or its own step where that is coarser. Counted as the finer step that it follows, a form with a cut that
    // a needle carries was told as sampled more coarsely than asked while it was finer than its Detail.)
    return { triangles, localBounds, grid, settings, asked: part ? Math.max(voxelSize, Math.min(whole, felt!.asked / own)) : whole };
  } finally { geometry.dispose(); }
}

/** What the footer says where a path, a Lattice, a Symmetry or a Radial array is on a Cage or a converted mesh, which
 * take Fields alone (volume-source.ts `unsupported`, the names the Scene list shows). */
export function volumeUntakenWords(names: readonly string[]): string {
  const one = names.length === 1, listed = one ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `A Cage or a converted mesh takes Fields only, so ${listed} cannot act on it. Take ${one ? names[0] : 'them'} off it, or delete ${one ? names[0] : 'them'}.`;
}

// `coarsening` > 1 for a drag preview: a Field-deformed volume then meshes its
// source surface and revoxelizes the deformed one that many times coarser.
function* prepare(rust: VolumeMesherWasm, nano: VolumeCPU, descriptor: Descriptor, quality: 'preview' | 'export', retained: Retained,
  sources: Map<string, Uint8Array>, budget: number, meshing: SDFJob['settings'], coarsening = 1, dragging = false, spread = false, felt?: Felt): Steps<Prepared> {
  const matrix = new THREE.Matrix4().fromArray(descriptor.matrix);
  if (!matrix.elements.every(Number.isFinite) || Math.abs(matrix.determinant()) < 1e-15) throw new Error('A volume/SDF object has a singular or nonfinite transform.');
  const inverse = matrix.clone().invert(), scale = sdfDistanceScale(inverse);
  let localBounds: THREE.Box3, grid: Uint8Array | undefined, settings: VolumeSettings | undefined, result: VolumeResult | undefined, triangles: Float32Array | undefined, asked: number | undefined;
  if (descriptor.volume) {
    const volume = descriptor.volume;
    if (volume.unsupported?.length) throw new Error(volumeUntakenWords(volume.unsupported));
    settings = normalizeVolumeSettings(volume.settings);
    const metrics: VolumeMetrics = { quality, importMs: 0, deformationMs: 0, samplingMs: 0, meshingMs: 0, totalMs: 0,
      sourceBytes: 0, evaluatedBytes: 0, kernelPeakBytes: 0, estimatedPeakBytes: 0, cells: 0, triangles: 0,
      rustMemoryBytes: 0, kernelMemoryBytes: 0, sourceCached: !!volume.source.grid };
    const start = now();
    const shared = sources.get(volume.source.key), count = volume.source.positions.length / 9;
    // A mesh of too many triangles is told so with its numbers, before the kernel is asked.
    if (!shared && !volume.source.grid && count > VOLUME_TRIANGLE_LIMIT) throw new Error(tooManyTriangles('This mesh', count, 'To SDF'));
    const source = shared ?? volume.source.grid
      ?? (yield* convert(rust, nano, volume.source.positions, sourceMeshBounds(volume.source.positions), settings, retained, budget, [], !settings.nested, spread));
    sources.set(volume.source.key, source); retained.add(source.buffer);
    metrics.sourceCached ||= !!shared;
    metrics.importMs = now() - start; metrics.sourceBytes = source.byteLength;
    localBounds = sourceMeshBounds(volume.source.positions); grid = source; triangles = volume.source.positions;
    if (volume.fields.length) {
      const surfaceVoxel = settings.voxelSize * coarsening;
      const surfaceKey = JSON.stringify([volume.source.key, surfaceVoxel, settings.bandVoxels]);
      // The voxel the bent surface is converted at. A drag's is at least twice
      // the stored one even at its finest level, where nothing else tells its
      // grid from the release's: the key holds it.
      const evaluatedVoxel = (quality === 'export' ? settings.exportVoxelSize : previewStep(settings, { interactive: dragging ? coarsening : undefined })) * coarsening;
      const evaluationKey = JSON.stringify([surfaceKey, settings, quality, coarsening, evaluatedVoxel, descriptor.matrix, volume.fields]);
      const deformationStart = now();
      if (evaluatedCache?.key === evaluationKey) {
        grid = evaluatedCache.grid; localBounds = evaluatedCache.bounds.clone(); triangles = evaluatedCache.triangles; metrics.evaluatedCached = true;
        retained.add(grid.buffer); retained.add(triangles.buffer);
      } else {
        let sourceSurface = surfaceCache.get(surfaceKey);
        metrics.surfaceCached = !!sourceSurface;
        if (!sourceSurface) {
          // The Field bends the original triangles, split (without moving the
          // surface) until no edge is longer than two surface steps, three while
          // dragging: one generation from the source. Resampling the converted
          // grid into a new surface first would soften the form at every step.
          const edge = surfaceVoxel * (coarsening > 1 ? 3 : 2);
          const room = () => Math.floor(Math.max(0, budget - workingBytes(rust, nano, retained, [volume.source.positions])) / 512);
          let split = subdivideTriangles(volume.source.positions, edge, room());
          if (!split) { letGo(nano, retained); split = subdivideTriangles(volume.source.positions, edge, room()); }
          if (!split) throw budgetError(budget);
          sourceSurface = split;
          surfaceCache.delete(surfaceKey);
          if (sourceSurface.byteLength <= CACHE_LIMIT) surfaceCache.set(surfaceKey, sourceSurface);
          for (const key of surfaceCache.keys()) if (surfaceCache.size > 2) surfaceCache.delete(key);
        }
        const split = rawGeometry(sourceSurface);
        let geometry = split;
        try {
          for (const field of volume.fields) {
            const fieldMatrix = new THREE.Matrix4().fromArray(field.matrix);
            if (!fieldMatrix.elements.every(Number.isFinite) || Math.abs(fieldMatrix.determinant()) < 1e-15) throw new Error('A Field has a singular or nonfinite transform.');
            const frame = fieldMatrix.invert().multiply(matrix), next = fieldGeometry(geometry, frame, field.data);
            if (next !== geometry) { geometry.dispose(); geometry = next; }
          }
          // Where no Field moved any of it (their spheres miss it), its
          // surface is the source's own, and so are its grid and triangles,
          // as with no Field: nothing to convert again.
          if (geometry !== split) {
            triangles = withoutFlatTriangles(geometryTriangles(geometry));
            retained.add(triangles.buffer);
            if (!triangles.length) throw new Error('The source volume has no resolvable surface. Increase source detail.');
            localBounds = meshBounds(triangles);
            const attributes = Object.values(geometry.attributes).map(attribute => attribute instanceof THREE.InterleavedBufferAttribute ? attribute.data.array : attribute.array);
            grid = yield* convert(rust, nano, triangles, localBounds, { ...settings, voxelSize: evaluatedVoxel }, retained, budget,
              [sourceSurface, ...attributes], true, spread);
            evaluatedCache = grid.byteLength + triangles.byteLength <= CACHE_LIMIT ? { key: evaluationKey, grid, bounds: localBounds.clone(), triangles } : undefined;
          }
        } finally { geometry.dispose(); }
      }
      metrics.deformationMs = now() - deformationStart;
    }
    metrics.evaluatedBytes = grid.byteLength;
    result = { source: { key: volume.source.key, grid: source }, metrics, appliedModifiers: volume.fields.map(field => field.id) };
  } else {
    // A shape its deformers move nothing of (their spheres miss it) is the shape itself.
    const bent = descriptor.deformation?.length ? yield* deformPrimitive(rust, nano, descriptor, quality, meshing, matrix, retained, budget, coarsening, spread, felt) : undefined;
    if (!bent) {
      const absorbed = absorbedPrimitive(descriptor.kind, descriptor.parameters, matrix), primitive: PlacedParameters = absorbed?.parameters ?? descriptor.parameters;
      localBounds = primitiveBounds(descriptor.kind, primitive);
      const frame = absorbed?.matrix ?? matrix;
      return { descriptor, matrix: frame, inverse: absorbed ? frame.clone().invert() : inverse, scale: absorbed ? 1 : scale, own: inverse, primitive, localBounds, bounds: localBounds.clone().applyMatrix4(frame),
        evaluate: primitiveEvaluator(descriptor.kind, primitive) };
    }
    ({ localBounds, grid, settings, triangles, asked } = bent);
  }
  const meta = grid ? nano.meta(grid) : undefined;
  const band = meta ? Math.max(0, meta[7] - meta[6]) * scale : undefined, threshold = meta ? Math.max(0, meta[7] - meta[6]) : undefined;
  return { descriptor, matrix, inverse, scale, own: inverse, localBounds, bounds: localBounds.clone().applyMatrix4(matrix), grid, settings, asked, result, triangles, band, threshold, evaluate: grid ? undefined : primitiveEvaluator(descriptor.kind, descriptor.parameters) };
}

// Shared CPU formulas mirror the versioned Rust primitive records.
export function volumePrimitiveDistance(kind: string, x: number, y: number, z: number, parameters: SDFPrimitiveParameters = {}) {
  return primitiveDistance(kind, x, y, z, parameters);
}

const extendsBeyondBand = (shape: Prepared, blend: number) => !!shape.grid && blend > shape.band! + 1e-8;


function contentHash(data: Float32Array) {
  const bits = new Uint32Array(data.buffer, data.byteOffset, data.length);
  let a = 2166136261, b = 0x9747b28c;
  for (let i = 0; i < bits.length; i++) { a = Math.imul(a ^ bits[i], 16777619); b = Math.imul(b ^ bits[i], 2246822507) ^ (b >>> 15); }
  return `${bits.length}:${a >>> 0}:${b >>> 0}`;
}
// Everything a volume's samples depend on, with the hash cached per triangle array.
const hashes = new WeakMap<Float32Array, string>();
function fingerprint(shape: Prepared) {
  // The transform actually sampled with: a lone volume's rigid frame differs from its descriptor matrix.
  const { kind, parameters, volume } = shape.descriptor, matrix = shape.matrix.elements;
  let hash = shape.triangles ? hashes.get(shape.triangles) : undefined;
  if (shape.triangles && !hash) { hash = contentHash(shape.triangles); hashes.set(shape.triangles, hash); }
  return JSON.stringify([kind, matrix, parameters.operation, volume?.source.key, volume?.settings, shape.descriptor.deformation ?? null,
    volume?.fields ?? null, hash ?? null, shape.grid?.byteLength ?? 0, shape.settings ?? null]);
}


// Tests and diagnostics: forget every result kept between jobs.
export function clearVolumeCaches() {
  rigidCache.clear(); primitiveCache.clear(); surfaceCache.clear();
  // Last: after a trap the kernel itself may fail, and is then replaced anyway.
  const kernel = lastKernel; lastKernel = undefined; kernel?.clearFieldCaches();
}
let lastKernel: VolumeCPU | undefined;


/** How many times finer Finer where detailed meshes an export where it strays (rust/src/adaptive.rs). */
export const FINER_FACTOR = 2;

type FieldPlan = { component: Prepared[]; applicable: Prepared[]; cutter?: Prepared; inside?: boolean };

// The field plan as doubles, decoded by rust/src/field.rs: a header, then
// one row per operand (additive, operators, cutter), each followed by its
// sampled polygon contour. Volume cache keys travel as UTF-8 beside it.
const PRIMITIVE_CODES: Record<string, number> = { sphere: 1, cube: 2, cone: 3, cylinder: 3, torus: 4, polygon: 5 };
// `transient` for a one-off job (an export): the module keeps none of its
// operand regions or meshed chunks, which serve later poses of a drag.
// `exactNear` for a settled or export job: samples near a volume's surface
// take exact distances to its mesh, not its grid's trilinear estimate.
// `scopes`: grouped cutters' masks for the component then the operators;
// `assemblies`: rows of bit, scope bit, operation and blend after them.
// `refine`: how many times finer an export is meshed where it strays from
// the true surface (rust/src/adaptive.rs), 0 for not at all.
function fieldPlan(grid: Grid, plan: FieldPlan, blend: number, capping: boolean, slack: number, margin: number, ids: Map<Prepared, number>, transient: boolean, exactNear: boolean,
  scopes: number[], assemblies: number[][] = [], refine = 0) {
  const rows: number[] = [...grid.index, ...grid.dims, ...grid.offset, grid.step.x, grid.step.y, grid.step.z,
    blend, capping ? 1 : 0, slack, margin, plan.inside ? 1 : 0, (transient ? 1 : 0) | (exactNear ? 2 : 0) | (Math.min(7, Math.max(0, refine)) << 2), plan.component.length, plan.applicable.length, plan.cutter ? 1 : 0];
  const encoder = new TextEncoder(), keys: Uint8Array[] = [];
  let keyLength = 0;
  for (const [index, shape] of [...plan.component, ...plan.applicable, ...(plan.cutter ? [plan.cutter] : [])].entries()) {
    const { kind, parameters } = shape.descriptor;
    let code = 0, values = new Array<number>(10).fill(0), contour: number[] = [], key = new Uint8Array();
    if (shape.grid) key = encoder.encode(JSON.stringify([fingerprint(shape), grid.step.x, grid.offset]));
    else {
      const name = primitiveShape(kind)!, placed = shape.primitive ?? parameters, p = primitiveParameters(kind, placed);
      code = PRIMITIVE_CODES[name];
      values = [...primitiveSizes(kind, placed), p.sweep];
      if (name === 'polygon') { validateContour(p.contour); contour = sampledContour(p.contour).flat(); }
    }
    rows.push(code, ids.get(shape) ?? 0, ...shape.inverse.elements, shape.scale, parameters.blend,
      parameters.operation === 'subtract' ? 1 : parameters.operation === 'intersect' ? 2 : 0,
      // (1: a hard cut, read on a Subtract; 2: a Hard edge, read on an Intersect: rust/src/field.rs.)
      (parameters.hardCut ? 1 : 0) | (parameters.operation === 'intersect' && parameters.hardEdge === true ? 2 : 0),
      shape.threshold ?? 0, shape.band ?? 0, keyLength, key.length, ...values, scopes[index] ?? 0, contour.length / 2, ...contour);
    keys.push(key); keyLength += key.length;
  }
  if (assemblies.length) rows.push(assemblies.length, ...assemblies.flat());
  const bytes = new Uint8Array(keyLength);
  let at = 0;
  for (const key of keys) { bytes.set(key, at); at += key.length; }
  return { data: Float64Array.from(rows), keys: bytes };
}

// Every operand is within E of an L-Lipschitz signed distance: analytic
// distances exactly, volumes within twice a voxel diagonal, all times the
// transform's distance scale and stretch. The field then moves by at most
// L r + 2E across a block of radius r, so a block center whose exact value
// exceeds this margin keeps its sign at every sample (skip_blocks in Rust).
function blockMargin(plan: FieldPlan, grid: Grid) {
  let lipschitz = 0, error = 0;
  for (const shape of [...plan.component, ...plan.applicable, ...(plan.cutter ? [plan.cutter] : [])]) {
    const e = shape.inverse.elements, stretch = Math.sqrt(e[0] ** 2 + e[1] ** 2 + e[2] ** 2 + e[4] ** 2 + e[5] ** 2 + e[6] ** 2 + e[8] ** 2 + e[9] ** 2 + e[10] ** 2);
    lipschitz = Math.max(lipschitz, shape.scale * stretch);
    if (shape.grid) error = Math.max(error, 2 * Math.sqrt(3) * shape.settings!.voxelSize * shape.scale);
  }
  const { x: sx, y: sy, z: sz } = grid.step;
  const extent = Math.max(...grid.bounds.min.toArray().map(Math.abs), ...grid.bounds.max.toArray().map(Math.abs));
  // Blocks align to the world lattice; each center sits at most two samples from any sample.
  return (lipschitz * Math.hypot(2 * sx, 2 * sy, 2 * sz) + 2 * error) * (1 + 1e-4) + 1e-6 * extent * Math.max(1, lipschitz);
}


// A lone, undeformed volume with no nearby operator or cut, whose world matrix
// is a rigid motion times a scale (no shear): the same shape sampled in its
// rigid frame, and a key covering everything its local mesh depends on.
// (Fields that moved none of it leave it undeformed: its triangles are then
// still its source's own, see `prepare`.)
function rigidVolume(shape: Prepared) {
  const bent = !!shape.descriptor.volume?.fields.length && shape.triangles !== shape.descriptor.volume.source.positions;
  if (!shape.grid || shape.descriptor.deformation?.length || bent) return undefined;
  const position = new THREE.Vector3(), quaternion = new THREE.Quaternion(), scale = new THREE.Vector3();
  shape.matrix.decompose(position, quaternion, scale);
  const rebuilt = new THREE.Matrix4().compose(position, quaternion, scale), a = rebuilt.elements, b = shape.matrix.elements;
  const size = Math.max(...b.map(Math.abs));
  if (a.some((value, i) => Math.abs(value - b[i]) > size * 1e-12) || b[3] || b[7] || b[11] || b[15] !== 1) return undefined;
  // Decomposition leaves rounding noise (0.9999999999999999) in rotated scales;
  // sampling and the key both use the scale rounded to 12 significant digits.
  scale.set(...scale.toArray().map(value => Number(value.toPrecision(12))) as [number, number, number]);
  const matrix = new THREE.Matrix4().makeScale(scale.x, scale.y, scale.z), inverse = matrix.clone().invert();
  const residual: Prepared = { ...shape, matrix, inverse, own: inverse, bounds: shape.localBounds.clone().applyMatrix4(matrix) };
  const { id, kind, parameters } = shape.descriptor;
  // Keys hash the actual triangles, not only caller-supplied source keys: once
  // for an array, which is the same from job to job (see fingerprint).
  let hash = hashes.get(shape.triangles!);
  if (!hash) hashes.set(shape.triangles!, hash = contentHash(shape.triangles!));
  // The groups, assemblies and shells it sits in change its field too: a
  // shell hollows it (sdf-scope.ts), so its mesh is no longer the solid's.
  const { groups, assemblies, shells } = shape.descriptor;
  return { shape: residual, key: [id, kind, parameters, shape.descriptor.volume?.source.key, shape.descriptor.volume?.settings, scale.toArray(),
    hash, shape.grid.byteLength, groups ?? null, assemblies ?? null, shells ?? null] };
}
/** Shapes that stand in one place (the pieces of a Slice in place: `component`), with the operators that cut them
 * (`applicable`), brought into the frame their shape is sampled in alone (rigidVolume): each piece its rigid self, each
 * operator moved and turned by the same frame's inverse. Undefined where they cannot be: the pieces not where one
 * another stand, or not rigid (bent, sheared), or an operator itself a converted or bent shape (sampled in the world's
 * frame). */
function sharedFrame(component: Prepared[], applicable: Prepared[]): Map<Prepared, Prepared> | undefined {
  if (applicable.some(shape => shape.grid)) return undefined;
  const first = component[0].matrix.elements;
  if (component.some(shape => shape.matrix.elements.some((value, i) => value !== first[i]))) return undefined;
  const alone = component.map(rigidVolume);
  if (alone.some(rigid => !rigid)) return undefined;
  const position = new THREE.Vector3(), quaternion = new THREE.Quaternion(), scale = new THREE.Vector3();
  component[0].matrix.decompose(position, quaternion, scale);
  const frame = new THREE.Matrix4().compose(position, quaternion, new THREE.Vector3(1, 1, 1)), back = frame.clone().invert();
  const into = new Map<Prepared, Prepared>(component.map((shape, i) => [shape, alone[i]!.shape]));
  for (const shape of applicable) {
    const matrix = back.clone().multiply(shape.matrix);
    into.set(shape, { ...shape, matrix, inverse: shape.inverse.clone().multiply(frame), own: shape.own.clone().multiply(frame), bounds: shape.localBounds.clone().applyMatrix4(matrix) });
  }
  return into;
}
// (`refined`: what Finer where detailed did for it, told again with it: the same finer mesh.)
type Refined = NonNullable<FinishedField['refined']>;
const rigidCache = new Map<string, SDFBuffer & { refined?: Refined }>(), RIGID_CACHE_LIMIT = 32 * 1024 * 1024;
function rememberRigid(key: string, buffer: SDFBuffer, refined?: Refined) {
  const bytes = (entry: SDFBuffer) => entry.vertices.byteLength + (entry.index?.byteLength ?? 0);
  if (bytes(buffer) > RIGID_CACHE_LIMIT) return;
  rigidCache.set(key, { ...buffer, vertices: buffer.vertices.slice(), index: buffer.index?.slice() ?? null, ...(refined?.cells ? { refined } : {}) });
  let total = 0; for (const entry of rigidCache.values()) total += bytes(entry);
  for (const [oldest, entry] of rigidCache) { if (total <= RIGID_CACHE_LIMIT) break; total -= bytes(entry); rigidCache.delete(oldest); }
}

// Only additive components that can touch share a sampling domain. Operators
// constrain every component but never connect distant positive objects.
// localeCompare without arguments compares as a default collator; reusing one
// avoids setting up collation on every call.
const collator = new Intl.Collator();
const compareIdentity = (a: Prepared, b: Prepared) => collator.compare(a.descriptor.id, b.descriptor.id);
function components(shapes: Prepared[]) {
  const groups: Prepared[][] = [];
  for (const shape of shapes) {
    let group = [shape];
    for (let i = 0; i < groups.length; i++) {
      if (!groups[i].some(a => group.some(b => {
        const blend = Math.max(a.descriptor.parameters.blend, b.descriptor.parameters.blend);
        return expanded(a, blend).intersectsBox(b.bounds) || expanded(b, blend).intersectsBox(a.bounds);
      }))) continue;
      group = [...groups.splice(i--, 1)[0], ...group]; i = -1;
    }
    groups.push(group);
  }
  // Polynomial smooth min is not associative. Use the same stable operand
  // order for live previews, selections, exports and explicit splits.
  return groups.map(group => group.sort(compareIdentity));
}
function expanded(shape: Prepared, blend: number) {
  return shape.localBounds.clone().expandByScalar(blend / shape.scale).applyMatrix4(shape.matrix);
}
// A grouped cutter reaches only its own group, an assembly's shapes the
// group their assembly is scoped to (see sdf-scope.ts).
const grouped = (operator: Pick<Prepared, 'descriptor'>, members: Prepared[]) => members.some(shape => operator.descriptor.assemblies?.length
  ? sdfAssemblyReaches(operator.descriptor.assemblies[0].scope, shape.descriptor.groups) : sdfScopeReaches(operator.descriptor.groups, shape.descriptor.groups));
// A shape in an assembly cuts as its outermost assembly does, as far as
// its own blend or any of its assemblies' reaches.
const intersects = (shape: Prepared) => (shape.descriptor.assemblies?.[0]?.operation ?? shape.descriptor.parameters.operation) === 'intersect';
const cutBlend = (shape: Prepared) => Math.max(shape.descriptor.parameters.blend, ...(shape.descriptor.assemblies ?? []).map(assembly => assembly.blend));
// A cutter that names a group, and a shape of an assembly scoped to one,
// make that group (sdf-scope.ts): its solids blend among themselves and join
// the rest as one. The group is there only while such a shape is.
const makesGroup = (shape: Prepared) => shape.descriptor.assemblies?.length ? shape.descriptor.assemblies[0].scope !== null : !!shape.descriptor.groups?.length;
/** Solids: additive shapes in no assembly (an assembly's shapes only cut, see sdf-scope.ts). */
const isSolid = ({ parameters, assemblies }: Descriptor) => parameters.operation === 'union' && !assemblies?.length;
/** A job's shapes made ready (`ready`: prepare), in the job's order. Its solids come first where a cutter is bent, so that
 * of that cutter only what they can feel is made (cutter-part.ts): the box of every form that holds a solid it may cut. Of the
 * whole form, since the two cutters of a Slice are to be drawn in alike, or its two sides would not lie against each
 * other; and with room beyond it for all that is measured from the cutter's sides: every blend there, the depth of a
 * Shell's wall, and some steps. */
function* prepareAll(objects: readonly Descriptor[], meshing: SDFJob['settings'], ready: (object: Descriptor, felt?: Felt) => Steps<Prepared>): Steps<Prepared[]> {
  const bent = (object: Descriptor) => !isSolid(object) && !!object.deformation?.length, made = new Map<Descriptor, Prepared>(), some = objects.some(bent);
  for (const object of objects) if (!some || isSolid(object)) made.set(object, yield* ready(object));
  if (some) {
    const forms = components([...made.values()]);
    const deep = Math.max(0, ...objects.flatMap(({ parameters, assemblies, shells }) => [parameters.blend, ...(assemblies ?? []).map(({ blend }) => blend), ...(shells ?? []).map(({ wall }) => wall)]));
    const feltBy = (descriptor: Descriptor): Felt | undefined => {
      const box = new THREE.Box3(); let step = Infinity, asked = Infinity;
      for (const form of forms) if (grouped({ descriptor }, form)) for (const shape of form) {
        const own = shape.settings?.voxelSize ?? primitiveVoxel(shape.descriptor.kind, shape.primitive ?? shape.descriptor.parameters, meshing);
        box.union(shape.bounds); step = Math.min(step, own * shape.scale); asked = Math.min(asked, (shape.asked ?? own) * shape.scale);
      }
      const size = box.getSize(new THREE.Vector3());
      return box.isEmpty() ? undefined : { box: box.expandByScalar(2 * deep + Math.max(size.x, size.y, size.z) / 16), step, asked };
    };
    for (const object of objects) if (!isSolid(object)) made.set(object, yield* ready(object, bent(object) ? feltBy(object) : undefined));
  }
  return objects.map(object => made.get(object)!);
}
/** The operators that apply to `component`, whose solids span `bounds` and
 * blend by `blend`, in their fixed order. A remote subtraction has no
 * effect; intersections remain global (a remote one correctly clears this
 * component instead of being ignored); an assembly that applies takes part
 * whole, its shapes blending into one. One that makes a group of the
 * component's solids stays however remote (`structural`), as the display and
 * the SDF mesher keep it (sdf.ts connected): without it the group's solids
 * would blend as if ungrouped. */
function applicableTo(component: Prepared[], operators: Prepared[], bounds: THREE.Box3, blend: number, structural = true) {
  const near = operators.filter(shape => grouped(shape, component) && (intersects(shape) || structural && makesGroup(shape) ||
    expanded(shape, Math.max(blend, cutBlend(shape))).intersectsBox(bounds)));
  const whole = new Set(near.flatMap(shape => shape.descriptor.assemblies?.length ? [shape.descriptor.assemblies[0].id] : []));
  return operators.filter(shape => {
    const id = shape.descriptor.assemblies?.[0]?.id;
    return near.includes(shape) || id !== undefined && whole.has(id);
  }).sort(compareIdentity);
}
/** What the SDF mesher, which takes no converted mesh or bent shape, is given
 * in place of one that applicableTo kept only for the group it makes: a ball
 * beyond the component's `bounds`, out of reach as it is, with the same part
 * in the groups. Where it lies and what it is change nothing. */
function remoteStandIn(shape: Prepared, bounds: THREE.Box3, blend: number): Descriptor {
  const { id, parameters, groups, assemblies, shells } = shape.descriptor;
  const size = bounds.getSize(new THREE.Vector3()), radius = Math.max(size.x, size.y, size.z), centre = bounds.getCenter(new THREE.Vector3());
  return { id, kind: 'sdf-sphere', parameters: { blend: parameters.blend, operation: parameters.operation, ...(parameters.hardCut ? { hardCut: true } : {}),
    ...(parameters.hardEdge ? { hardEdge: true } : {}) },
    matrix: new THREE.Matrix4().makeScale(radius, radius, radius).setPosition(bounds.max.x + Math.max(blend, cutBlend(shape)) + 2 * radius, centre.y, centre.z).toArray(),
    ...(groups ? { groups } : {}), ...(assemblies ? { assemblies } : {}), ...(shells ? { shells } : {}) };
}
/** How far volumes among `current` need exact distances: the widest blend
 * there, assemblies' included, and a shell's wall, whose inner surface lies
 * that deep inside what it hollows. */
/** How far beyond a volume's band its exact distances matter: as far as the
 * blends reach, and as deep as its shells' walls. A lone shape that nothing
 * cuts blends with nothing; in a group tree (`tree`), which takes no caps,
 * its own blend would make every sample it reaches an exact query, so there
 * it reaches nowhere. (Elsewhere caps answer those samples, and on a lattice
 * coarser than its grid, the exact ones beside the band shade it.) */
const exactReach = (component: Prepared[], applicable: Prepared[], tree = false) => {
  const current = [...component, ...applicable], lone = tree && component.length === 1 && !applicable.length;
  return Math.max(0, ...(lone ? [] : current.map(cutBlend)), ...current.flatMap(shape => (shape.descriptor.shells ?? []).map(shell => shell.wall)));
};
/** The masks and assembly rows of a component's and its operators' groups (sdf-scope.ts). */
const scopesOf = (component: Prepared[], applicable: Prepared[]) => sdfScopeEncode([
  ...component.map(shape => ({ groups: shape.descriptor.groups, operator: false, shells: shape.descriptor.shells })),
  ...applicable.map(shape => ({ groups: shape.descriptor.groups, operator: shape.descriptor.parameters.operation !== 'union',
    assemblies: shape.descriptor.assemblies, shells: shape.descriptor.shells }))]);
/** Copy a plan's volumes into the kernel once: their ids, and the ids to keep (added to `keep`, where plans are asked together). */
function kernelVolumes(nano: VolumeCPU, shapes: Prepared[], keep = new Set<number>()) {
  const ids = new Map<Prepared, number>();
  for (const shape of shapes) if (shape.grid) {
    // A volume still measured from its source mesh leaves out internal triangles, as its grid did
    // (none are buried in a hollow form's nested shells).
    const external = shape.triangles === shape.descriptor.volume?.source.positions && !shape.descriptor.volume?.settings.nested;
    const id = nano.volumeId(shape.grid, shape.triangles!, keep, external); keep.add(id); ids.set(shape, id);
  }
  return { keep, ids };
}
function featureStep(shape: Prepared, quality: 'preview' | 'export') {
  const size = shape.localBounds.getSize(new THREE.Vector3());
  return Math.min(size.x, size.y, size.z) * shape.scale / (quality === 'preview' ? 14 : 28);
}
/** How thin a shape is: the length across its thinnest side. */
function thinness(shape: Prepared) {
  const size = shape.localBounds.getSize(new THREE.Vector3());
  return Math.min(size.x, size.y, size.z) * shape.scale;
}
/** The steps a thin shape is given across its thinnest side where the form
 * beside it could not be meshed otherwise (see volumeJob): its faces still
 * land where they are, its edges may come out softened. */
const THIN_STEPS = 4;

// All costly operations run synchronously inside the existing geometry worker.
// Cancellation terminates that worker; the UI keeps its last completed mesh.
/** Work a volume job can hand to helper workers; results are identical. */
export type VolumeHelpers = {
  /** Mesh planned field chunks, results in job order (see ChunkJob). */
  mesh(jobs: ChunkJob[], warm?: boolean): Promise<Float32Array[]>;
  /** Combine a capped field's remaining samples, in parts covering them all.
   * `abandoned` true between parts stops it with an AbortError. */
  field(request: FieldRequest, warm?: boolean, abandoned?: () => boolean): Promise<FieldPieces>;
  /** Convert a mesh to its grid, in parts on every instance (the grid one makes). */
  convert(request: ConvertRequest): Promise<Uint8Array>;
};
type FieldPieces = { subset: Uint32Array; part: FieldPart }[];
type HelperRequest = { type: 'chunks'; jobs: ChunkJob[] } | { type: 'field'; request: FieldRequest } | { type: 'convert'; request: ConvertRequest };
/** Work that may hand parts to helper workers on the way (HelperRequest), returning a T. */
type Steps<T> = Generator<HelperRequest, T, Float32Array[] | FieldPieces | Uint8Array>;
/** Steps run where no helper takes part: they never ask one. */
function settled<T>(steps: Steps<T>): T {
  const next = steps.next();
  if (!next.done) throw new Error('Volume work asked for helpers where there are none.');
  return next.value;
}

/** A job's field at world points (xyz each), as an export meshes its shapes:
 * each connected group of solids with the operators that apply to it,
 * combined in the kernel where the group holds a converted mesh or a bent
 * primitive (rust/src/field.rs nv_field_points) and as the SDF mesher
 * combines it where it holds neither; the least of the groups' values, and
 * Infinity with no solid. Converted meshes give exact distances to their
 * triangles within `reach` of their surfaces. A job's cut takes no part. */
export function volumeFieldAt(rust: VolumeMesherWasm, nano: VolumeCPU, job: VolumeJob, points: Float32Array, reach: number): Float32Array {
  return volumeFieldEvaluator(rust, nano, job)(points, reach);
}

/** volumeFieldAt with its shapes prepared once, for a caller that asks for
 * the same job's field many times (Matrix's checks): preparing a bent or
 * converted shape takes most of a call (about 0.6 s for a bent cube), the
 * points themselves very little. Good while the kernel holds this job's
 * volumes: until the worker's next other job. */
export function volumeFieldEvaluator(rust: VolumeMesherWasm, nano: VolumeCPU, job: VolumeJob): (points: Float32Array, reach: number) => Float32Array {
  if (!nano.canFieldPoints) throw new Error('This build cannot evaluate converted meshes at points.');
  const retained: Retained = new Set(), sources = new Map<string, Uint8Array>();
  const budget = volumeMemoryLimit(job.objects.flatMap<Partial<VolumeSettings>>(object => object.volume ? [object.volume.settings]
    : object.deformation?.length ? [{ memoryLimitMB: bentMemory(job.settings.resolution) }] : []));
  for (const object of job.objects) if (object.volume) {
    retained.add(object.volume.source.positions.buffer);
    if (object.volume.source.grid) retained.add(object.volume.source.grid.buffer);
  }
  const shapes = settled(prepareAll(job.objects, job.settings, (object, felt) => prepare(rust, nano, object, 'export', retained, sources, budget, job.settings, 1, false, false, felt)));
  const additive = shapes.filter(shape => isSolid(shape.descriptor));
  const operators = shapes.filter(shape => !additive.includes(shape));
  // Any lattice will do: the points take its place. Every part is asked once all are ready, so all their volumes are kept.
  const lattice = samplingGrid(new THREE.Box3(new THREE.Vector3(), new THREE.Vector3(1, 1, 1)), 1), keep = new Set<number>();
  const parts = components(additive).map(component => {
    const blend = Math.max(...component.map(shape => shape.descriptor.parameters.blend));
    const bounds = component.reduce((box, shape) => box.union(expanded(shape, component.length > 1 ? blend : 0)), new THREE.Box3());
    const applicable = applicableTo(component, operators, bounds, blend), current = [...component, ...applicable];
    if (current.some(shape => shape.grid)) {
      const { ids } = kernelVolumes(nano, current, keep), scoped = scopesOf(component, applicable);
      const tree = scoped.masks.some(Boolean) || scoped.assemblies.length > 0;
      const encoded = fieldPlan(lattice, { component, applicable }, exactReach(component, applicable, tree), false, 0, 0, ids, true, true, scoped.masks, scoped.assemblies);
      return (points: Float32Array, reach: number) => nano.fieldPoints(encoded.data, encoded.keys, points, reach);
    }
    const field = descriptorField(rust as unknown as SDFWasm, current.map(shape => shape.descriptor));
    return field ? (points: Float32Array) => field(points) : null;
  });
  return (points, reach) => {
    if (points.length % 3) throw new Error('Field points must be xyz triples.');
    const values = new Float32Array(points.length / 3).fill(Infinity);
    for (const part of parts) {
      const field = part?.(points, reach);
      if (field) for (let i = 0; i < values.length; i++) if (field[i] < values[i]) values[i] = field[i];
    }
    return values;
  };
}

/** A field job (SDFJob.field) as the one buffer it returns, its values at
 * the points; `nano` where the job holds a converted mesh or a bent shape. */
export function executeFieldJob(rust: VolumeMesherWasm, nano: VolumeCPU | undefined, job: VolumeJob): SDFBuffer[] {
  const { points, reach } = job.field!;
  const values = nano ? volumeFieldAt(rust, nano, job, points, reach)
    : descriptorField(rust as unknown as SDFWasm, job.objects)?.(points) ?? new Float32Array(points.length / 3).fill(Infinity);
  return [{ id: FIELD_RESULT, vertices: values, index: null, limited: false }];
}

export function executeVolumeJob(rust: VolumeMesherWasm, nano: VolumeCPU, job: VolumeJob): SDFBuffer[] {
  const steps = volumeJob(rust, nano, job, false), next = steps.next();
  if (!next.done) throw new Error('Volume chunks were requested without a mesher.');
  return next.value;
}

/** executeVolumeJob with chunk meshing handed to `mesh` (helper workers); the
 * output is identical. The kernel must not run another job meanwhile.
 * `abandoned` is asked after each helper round: a job nobody wants any more
 * stops there (an AbortError) and leaves the caches as they were. */
export async function executeVolumeJobAsync(rust: VolumeMesherWasm, nano: VolumeCPU, job: VolumeJob, helpers: VolumeHelpers,
  abandoned: () => boolean = () => false): Promise<SDFBuffer[]> {
  const steps = volumeJob(rust, nano, job, nano.canPlanChunks);
  const stop = () => Object.assign(new Error('Superseded SDF rebuild'), { name: 'AbortError' });
  try {
    let next = steps.next();
    while (!next.done) {
      const reply = next.value.type === 'chunks' ? await helpers.mesh(next.value.jobs, job.warm)
        : next.value.type === 'field' ? await helpers.field(next.value.request, job.warm, abandoned) : await helpers.convert(next.value.request);
      if (abandoned()) throw stop();
      next = steps.next(reply);
    }
    return next.value;
  } catch (error) { steps.return([]); throw error; }
}

function* volumeJob(rust: VolumeMesherWasm, nano: VolumeCPU, job: VolumeJob, planned: boolean): Steps<SDFBuffer[]> {
  const started = now(), quality = job.quality ?? 'preview';
  const retained: Retained = new Set(), sources = new Map<string, Uint8Array>();
  const descriptors = [...job.objects, ...(job.cut ? [job.cut.cutter] : [])];
  const budget = volumeMemoryLimit(descriptors.flatMap<Partial<VolumeSettings>>(object => object.volume ? [object.volume.settings]
    : object.deformation?.length ? [{ memoryLimitMB: bentMemory(job.settings.resolution) }] : []));
  for (const object of descriptors) if (object.volume) {
    retained.add(object.volume.source.positions.buffer);
    if (object.volume.source.grid) retained.add(object.volume.source.grid.buffer);
  }
  // What leaves Esper begins with nothing kept, so that a file hangs on its form alone and not on what the session made
  // before it. (Each part of a sliced form is a job of its own, and adds its volumes anew.)
  if (job.outgoing || workingBytes(rust, nano, retained) > budget) letGo(nano);
  if (workingBytes(rust, nano, retained) > budget) throw budgetError(budget);
  // A drag preview samples more coarsely (the job's factor, 1 to 4); release refines the result.
  const coarsening = job.interactive && quality === 'preview'
    ? Math.max(1, Math.min(4, Number.isFinite(job.interactive) ? job.interactive : DRAG_COARSENING)) : 1;
  // With helpers, conversions are spread over them too.
  const spread = planned && nano.canConvertParts;
  // To SDF (SDFJob.convertOnly): the sources converted, nothing meshed. The
  // page commits on the grids; the update that follows meshes them.
  if (job.convertOnly) {
    const converted: SDFBuffer[] = [];
    for (const object of job.objects) {
      const output = empty(object.id);
      if (object.volume) {
        const { result } = yield* prepare(rust, nano, { ...object, volume: { ...object.volume, fields: [] } }, quality, retained, sources, budget, job.settings, 1, false, spread);
        Object.assign(result!.metrics, { totalMs: now() - started, kernelPeakBytes: nano.peakBytes,
          rustMemoryBytes: rust.memory.buffer.byteLength, kernelMemoryBytes: nano.memoryBytes });
        output.volume = { ...result!, encloses: nano.encloses(result!.source.grid!) };
      }
      converted.push(output);
    }
    return converted;
  }
  const shapes = yield* prepareAll(job.objects, job.settings, (object, felt) => prepare(rust, nano, object, quality, retained, sources, budget, job.settings, coarsening, !!job.interactive, spread, felt));
  const additive = shapes.filter(shape => isSolid(shape.descriptor));
  if (!additive.length) return job.objects.map(object => ({ ...empty(object.id),
    ...(object.deformation?.length ? { appliedModifiers: object.deformation.map(deformation => deformation.id) } : {}) }));
  const cutter = job.cut ? yield* prepare(rust, nano, job.cut.cutter, quality, retained, sources, budget, job.settings, 1, false, spread) : undefined;
  const operators = shapes.filter(shape => !additive.includes(shape));
  const outputs = new Map<string, SDFBuffer>();
  let samplingMs = 0, meshingMs = 0, cells = 0, triangleCount = 0, estimatedPeak = 0, outputBytes = 0, coarsened = 1;
  // What made the lattice coarser: the RAM allowance, or the mesher's cells.
  let coarsenedFor: 'memory' | 'cells' | undefined;
  // Thin shapes sampled more coarsely than they asked for, so that the form beside them could be meshed.
  let softened: Softened | undefined;
  let refined = { marked: 0, cells: 0, before: 0, after: 0 };
  let extensionCapped = 0, extensionRecomputed = 0, extensionFallbacks = 0, extensionSkipped = 0, rigidReused = 0;

  for (const connected of components(additive)) {
    // A lone volume moved or rotated rigidly keeps its local-space mesh: it is
    // sampled with only its residual scale, so the mesh does not depend on
    // where it sits, and an unchanged scale reuses the previous result.
    const reaches = (shape: Prepared) => operators.some(operator => grouped(operator, [shape]) && (intersects(operator) ||
      expanded(operator, Math.max(shape.descriptor.parameters.blend, cutBlend(operator))).intersectsBox(expanded(shape, 0)))) ||
      !!cutter && (job.cut!.inside || cutter.bounds.intersectsBox(expanded(shape, 0)));
    const rigid = connected.length === 1 && !reaches(connected[0]) ? rigidVolume(connected[0]) : undefined;
    let component = rigid ? [rigid.shape] : connected;
    // A drag changes the mesh too, and the key says how: its preview step, and
    // exact distances near the surface only at its finest level (see fieldPlan).
    const cacheKey = rigid && JSON.stringify([rigid.key, quality, job.settings, job.indexed, job.exactExtension ?? false, job.extensionSlack ?? null,
      previewStep(rigid.shape.settings!, job), coarsening === 1, job.finer?.includes(connected[0].descriptor.id) ?? false]);
    const cached = cacheKey ? rigidCache.get(cacheKey) : undefined;
    if (cached) {
      rigidCache.delete(cacheKey!); rigidCache.set(cacheKey!, cached);
      const { refined: kept, ...entry } = cached, buffer = { ...entry, vertices: entry.vertices.slice(), index: entry.index?.slice() ?? null };
      outputs.set(buffer.id, buffer); outputBytes += buffer.vertices.byteLength + (buffer.index?.byteLength ?? 0);
      triangleCount += (buffer.index?.length ?? buffer.vertices.length / 6) / 3; rigidReused++;
      if (kept) refined = { marked: refined.marked + kept.marked, cells: refined.cells + kept.cells, before: refined.before + kept.before, after: refined.after + kept.after };
      continue;
    }
    const additiveBlend = Math.max(...component.map(shape => shape.descriptor.parameters.blend));
    // Pieces of one Slice never blend with each other, so where every shape of the form is such a piece, it is one
    // shape cut, as before the Slice, and its box needs no room for a Blend (only for what leaves Esper: the view is
    // unchanged; src/sdf.ts planGroup does the same for shapes that are not converted).
    const apart = job.outgoing === true && !rigid && component.length > 1
      && component.every((shape, i) => component.slice(i + 1).every(other => sdfPiecesApart(shape.descriptor.groups, other.descriptor.groups)));
    let bounds = component.reduce((box, shape) => box.union(expanded(shape, component.length > 1 && !apart ? additiveBlend : 0)), new THREE.Box3());
    // A lone volume in its own frame (`rigid`) is no longer where the scene has
    // it, while the operators and the cut still are: tested against it there
    // they would cut it wherever they happen to lie about the origin. `reaches`
    // found, in the scene, that none of them touches it.
    let applicable = rigid ? [] : applicableTo(component, operators, bounds, additiveBlend);
    // Operators kept only for the group they make are out of reach: none of
    // their surface is sampled here, so they neither set the sampling step
    // nor call for the kernel where every shape within reach is analytic.
    let reaching = rigid ? applicable : applicableTo(component, operators, bounds, additiveBlend, false);
    // And where those pieces stand in one place, they are sampled in their shape's own frame, as it is alone (`rigid`),
    // their cutters brought into it: on the lattice the shape had before the Slice (sampled in the world's frame, a
    // turned shape's box is larger, and its lattice another and often coarser).
    const framed = apart && !cutter ? sharedFrame(component, applicable) : undefined;
    if (framed) {
      const into = (shape: Prepared) => framed.get(shape)!;
      component = component.map(into); applicable = applicable.map(into); reaching = reaching.map(into);
      bounds = component.reduce((box, shape) => box.union(shape.bounds), new THREE.Box3());
    }
    const remote = (shape: Prepared) => applicable.includes(shape) && !reaching.includes(shape);
    const current = [...component, ...applicable];
    const currentCutter = !rigid && cutter && (job.cut!.inside || cutter.bounds.intersectsBox(bounds)) ? cutter : undefined;
    const currentVolumes = [...current, ...(currentCutter ? [currentCutter] : [])].filter(shape => shape.grid && !remote(shape));
    if (!currentVolumes.length) {
      // Distant analytic objects retain the existing analytic feature resolution,
      // even when another component elsewhere in the scene contains a volume.
      const start = now();
      const analytic = executeSDFJob(rust as unknown as SDFWasm, { ...job,
        objects: current.map(shape => shape.grid ? remoteStandIn(shape, bounds, additiveBlend) : shape.descriptor),
        cut: currentCutter ? job.cut : undefined });
      meshingMs += now() - start;
      for (const buffer of analytic) {
        outputs.set(buffer.id, buffer); outputBytes += buffer.vertices.byteLength + (buffer.index?.byteLength ?? 0);
        triangleCount += (buffer.index?.length ?? buffer.vertices.length / 6) / 3;
      }
      continue;
    }
    const scoped = scopesOf(component, applicable), scopes = scoped.masks;
    const blend = exactReach(component, applicable, scopes.some(Boolean) || scoped.assemblies.length > 0);
    // A deformed primitive is sampled as its undeformed twin would be: beside
    // a real volume it only must not be missed (its feature step, measured on
    // the deformed shape), so it no longer makes the whole component as fine
    // as its own revoxelization; with no real volume its voxel sets the step.
    const deformedPrimitive = (shape: Prepared) => !!shape.grid && !shape.descriptor.volume;
    const sourceVolumes = currentVolumes.filter(shape => !deformedPrimitive(shape));
    const finest = (step: (shape: Prepared) => number) => Math.min(...(sourceVolumes.length ? sourceVolumes : currentVolumes).map(shape => step(shape) * shape.scale));
    const volumeStep = finest(shape => quality === 'export' ? shape.settings!.exportVoxelSize : previewStep(shape.settings!, job));
    // The step that the rungs below are counted from: the Detail's own, as ever, and not the finer one that a small pull
    // asks (`asked`). Counted from that, the coarsest rung lay too low for a large form with a small pulled shape on it: a
    // block 200 mm long with a knob 5 mm across, pulled, was refused at the two Details that had always written it (at
    // 1.5 mm, twelve times the knob's eighth of a millimetre at Detail 1; sixteen times the pull's sixteenth is 1 mm).
    const ownStep = quality === 'export' ? finest(shape => shape.asked ?? shape.settings!.exportVoxelSize) : volumeStep;
    // Small analytic operands must not disappear between coarse volume samples.
    // Refuse an impossible dense grid instead of silently omitting their shape.
    const analytic = [...current, ...(currentCutter ? [currentCutter] : [])]
      .filter(shape => !remote(shape) && (!shape.grid || (sourceVolumes.length && deformedPrimitive(shape))));
    const analyticStep = Math.min(...analytic.map(shape => featureStep(shape, quality)));
    // A rigidly moved lone volume reuses its mesh instead and stays at full preview.
    // `relaxed`: analytic shapes sampled that much more coarsely.
    const stepAt = (factor: number, relaxed = 1) => Math.min(ownStep * factor, analyticStep * relaxed) * (rigid ? 1 : coarsening);
    let grid = samplingGrid(bounds, Math.min(volumeStep, analyticStep) * (rigid ? 1 : coarsening));
    // Volumes are sampled at their chosen detail where that fits the RAM
    // allowance. A scene too large for it (a small converted mesh beside
    // large primitives) is sampled more coarsely rather than refused, and the
    // result says how much coarser (see `coarsened`). One lattice spans the
    // form, so an export's small analytic shapes alone (28 steps across their
    // smallest side) can make it too fine for the mesher: they are then
    // sampled as a preview samples them (14 across), not refused.
    const relaxations = quality === 'export' ? [[1, 1.5], [1, 2], [1.5, 2], [2, 2], [3, 2], [4, 2]] : [];
    // Beyond four times coarser, tried only where all of the above still does
    // not fit (so whatever fitted before is sampled as before): a volume
    // squashed thin along one axis takes its step from that axis on all
    // three, and at a tenth is already a hundred times the cells of its
    // unsquashed self. Sixteen times coarser is then no coarser than its
    // voxel along the other two. Such a lattice is thin, so one of these
    // rungs' (`beyond`) must also fit as a surface does.
    const ladder = [...MESHER_RUNGS.map(factor => [factor, 1]), ...relaxations];
    const further = [6, 8, 12, 16].map(factor => [factor, quality === 'export' ? 2 : 1]);
    let beyond = false;
    const stays = quality === 'export';
    const fits = () => fitsBudget(rust, nano, grid, retained, budget, outputBytes, stays) && (!beyond || surfaceFits(rust, nano, grid, retained, budget, outputBytes));
    // (First of all the Detail's own step, where a pull's finer one was tried and did not fit.)
    for (const [factor, relaxed] of [[1, 1], ...ladder, ...further]) {
      if (fits()) break;
      if (stepAt(factor, relaxed) > grid.step.x) { grid = samplingGrid(bounds, stepAt(factor, relaxed)); beyond = factor > 4; }
    }
    // Where none of that fits, a shape is thin for the form beside it (a cube
    // as a pad 6 mm thin on a 200 mm figure asked for the whole figure at
    // 0.2 mm, 0.4 at the least, and its export was refused whatever the
    // detail and the allowance). Then, and only then (so whatever fitted
    // before is sampled as before), such shapes ask for THIN_STEPS across
    // their thinnest side, and the form is sampled at its own detail where
    // that fits, down the same rungs where it does not.
    const sparing = (quality === 'export' ? 28 : 14) / THIN_STEPS, RUNGS = [1, 1.5, 2, 3, 4, 6, 8, 12, 16];
    let spared = false;
    if (analytic.length && !fits()) for (const factor of RUNGS) {
      if (fits()) break;
      if (stepAt(factor, sparing) > grid.step.x) { grid = samplingGrid(bounds, stepAt(factor, sparing)); beyond = factor > 4; spared = true; }
    }
    // A form whose only volumes are plain shapes that are bent has no RAM allowance to raise, and nothing tells that it
    // was sampled more coarsely. So where its own Detail does not fit, what leaves as its mesh goes as finely as does:
    // at the finest step between its own and the rung that fitted, and not at that rung. By the rungs alone a finer
    // Detail could come out coarser than the one before it: a head of six shapes at 0.38 mm at Detail 2, 0.40 at 3 and
    // 0.42 at 4, where 0.31 fits the mesher's cells whatever the Detail. Never more finely than its own Detail asks,
    // though a thin plain shape beside it asks for more: at a low Detail the file stays as light as it was. (A form
    // with a converted mesh or a Cage in it keeps the rungs, which the Inspector reckons with: volume-quality.ts.)
    // (Where its own step fitted, or a finer one that a thin shape asked for, there is nothing between to look for, and
    // the lattice stays as it is. So it does where no rung fitted, for then nothing finer does. And a form with no bent
    // shape in it has no Detail of its own here: its `volumeStep` is endless.)
    if (quality === 'export' && !sourceVolumes.length) {
      let low = volumeStep * (rigid ? 1 : coarsening), high = grid.step.x;
      for (let turn = 0; turn < 12 && high > low * FINEST_WITHIN; turn++) {
        const fitted = grid, middle = Math.sqrt(low * high);
        grid = samplingGrid(bounds, middle);
        if (fits()) high = middle; else { low = middle; grid = fitted; }
      }
    }
    if (spared) {
      const beside = (sourceVolumes[0] ?? currentVolumes[0]).descriptor.id, thinnest = analytic.reduce((a, b) => thinness(b) < thinness(a) ? b : a);
      if (!fits()) {
        // Still too thin, where the form without it would fit: said of the
        // shape, with the least it would need (the finest lattice that fits, found by halving).
        const fitsAt = (step: number, surface: boolean) => {
          const lattice = samplingGrid(bounds, step);
          return fitsBudget(rust, nano, lattice, retained, budget, outputBytes, stays) && (!surface || surfaceFits(rust, nano, lattice, retained, budget, outputBytes));
        };
        const alone = RUNGS.find(factor => fitsAt(ownStep * factor * coarsening, factor > 4));
        if (alone) {
          let low = grid.step.x, high = ownStep * alone * coarsening;
          for (let i = 0; i < 12 && high > low * 1.005; i++) { const middle = Math.sqrt(low * high); if (fitsAt(middle, alone > 4)) high = middle; else low = middle; }
          throw thinShapeError({ id: thinnest.descriptor.id, beside, thin: thinness(thinnest), from: high * THIN_STEPS / coarsening,
            ...(thinnest.descriptor.parameters.operation === 'union' ? {} : { cuts: true }) });
        }
      } else {
        // Those given fewer steps than an export gives at its most relaxed (a preview: than it gives).
        const wanted = quality === 'export' ? 2 : 1;
        const soft = analytic.filter(shape => featureStep(shape, quality) * wanted * coarsening < grid.step.x * (1 - 1e-9)).sort((a, b) => thinness(a) - thinness(b));
        if (soft.length) softened = { ids: [...new Set([...(softened?.ids ?? []), ...soft.map(shape => shape.descriptor.id)])], beside: softened?.beside ?? beside,
          thin: Math.min(softened?.thin ?? Infinity, thinness(soft[0])) };
      }
    }
    // (Spared, the form's own detail is what it is measured against.)
    // (And so is the Detail's own step where a small pull was given a finer one.)
    const asked = spared ? ownStep * coarsening : stepAt(1);
    if (grid.step.x > asked * (1 + 1e-9)) coarsenedFor ??= cellsOf(samplingGrid(bounds, asked)) > MAX_SAMPLED_CELLS ? 'cells' : 'memory';
    coarsened = Math.max(coarsened, grid.step.x / asked);
    estimatedPeak = Math.max(estimatedPeak, memoryGuard(rust, nano, grid, retained, budget, outputBytes, stays));
    if (!fits()) throw budgetError(budget);
    const samplingStart = now();
    const plan: FieldPlan = { component, applicable, cutter: job.cut && currentCutter ? currentCutter : undefined, inside: job.cut?.inside };
    // Volumes are copied into the kernel once; the field is computed there.
    const { keep, ids } = kernelVolumes(nano, [...plan.component, ...plan.applicable, ...(plan.cutter ? [plan.cutter] : [])]);
    // Certified caps assume every operator cuts the whole component.
    const capping = !job.exactExtension && !scopes.some(Boolean) && !scoped.assemblies.length && component.some(shape => extendsBeyondBand(shape, blend));
    const slack = Number.isFinite(job.extensionSlack) ? Math.max(0, job.extensionSlack!) : Math.sqrt(3) * Math.max(grid.step.x, grid.step.y, grid.step.z);
    // Blocks are skipped by the field's Lipschitz bound: with caps, or for a
    // group tree (which takes none), √2 wider where shells round cuts (rust/src/sdf.rs round_max).
    const tree = !capping && (scopes.some(Boolean) || scoped.assemblies.length > 0);
    const rounded = scoped.assemblies.some(row => row[2] === 4) ? Math.SQRT2 * (1 + 1e-6) : 1;
    const margin = capping ? blockMargin(plan, grid) : tree ? blockMargin(plan, grid) * rounded : 0;
    // Finer where detailed: an export with a converted mesh ticked for it.
    const refine = quality === 'export' && coarsening === 1 && [...plan.component, ...plan.applicable].some(shape => job.finer?.includes(shape.descriptor.id)) ? FINER_FACTOR : 0;
    const encoded = fieldPlan(grid, plan, blend, capping, slack, margin, ids, quality === 'export', coarsening === 1, scopes, scoped.assemblies, refine);
    lastKernel = nano;
    const available = budget - workingBytes(rust, nano, retained) - outputBytes;
    // With helpers, a capped field's samples are combined on every instance.
    const fine = planned && nano.canSplitField ? nano.fieldBegin(encoded.data, encoded.keys, available) : null;
    let field: VolumeField;
    if (fine) {
      const pieces = (fine.length ? yield { type: 'field', request: {
        plan: encoded.data, keys: encoded.keys, available, fine, lattice: { index: [...grid.index], dims: [...grid.dims] },
        volumes: nano.volumeSources().filter(volume => keep.has(volume.id)) } } : []) as FieldPieces;
      for (const { subset, part } of pieces) nano.fieldMerge(subset, part);
      field = nano.fieldEnd();
    } else field = nano.field(encoded.data, encoded.keys, available);
    extensionSkipped += field.skipped; extensionCapped += field.capped;
    extensionRecomputed += field.recomputed; extensionFallbacks += field.fallbacks;
    samplingMs += now() - samplingStart;
    const meshingStart = now();
    // Meshed in the kernel in world-aligned chunks, simplified, split by
    // owner (cut walls belong to their target), returned to each object's
    // space and welded there.
    const [nx, ny, nz] = grid.dims;
    const owners = component.map(shape => ({
      inverse: shape.own.elements, normal: new THREE.Matrix3().getNormalMatrix(shape.own).elements, mirrored: shape.own.determinant() < 0 }));
    let finished: FinishedField;
    if (planned) {
      const jobs = nano.fieldMeshPlan(CHUNK), meshed = (jobs.length ? yield { type: 'chunks', jobs } : []) as Float32Array[];
      finished = nano.fieldMeshFinish(meshed, job.settings.decimation, !!job.indexed, owners);
    } else finished = nano.fieldFinish(CHUNK, job.settings.decimation, !!job.indexed, owners);
    if (finished.refined?.cells) refined = { marked: refined.marked + finished.refined.marked, cells: refined.cells + finished.refined.cells,
      before: refined.before + finished.refined.before, after: refined.after + finished.refined.after };
    const before = finished.sampled * 21, kept = finished.kept * 21;
    const limited = job.settings.decimation > 0 && kept > before * (1 - job.settings.decimation) + 42;
    const limitReason = limited ? before / 21 > MAX_DECIMATION_TRIANGLES
      ? `Simplification skipped: ${Math.round(before / 21).toLocaleString()} triangles exceeds its ${MAX_DECIMATION_TRIANGLES.toLocaleString()}-triangle limit. Reduce output detail first.`
      : 'Simplification stopped early to preserve the surface and its connections.' : undefined;
    for (const [i, shape] of component.entries()) {
      const { vertices, index } = finished.outputs[i];
      const buffer: SDFBuffer = { id: shape.descriptor.id, vertices,
        index: index ? vertices.length / 6 <= 65535 ? new Uint16Array(index) : index : null, limited, step: grid.step.x, ...(limitReason ? { limitReason } : {}) };
      outputs.set(buffer.id, buffer);
      if (cacheKey) rememberRigid(cacheKey, buffer, finished.refined);
      outputBytes += buffer.vertices.byteLength + (buffer.index?.byteLength ?? 0);
    }
    meshingMs += now() - meshingStart; cells += (nx - 1) * (ny - 1) * (nz - 1); triangleCount += finished.kept;
  }
  return shapes.map(shape => {
    const output = outputs.get(shape.descriptor.id) ?? empty(shape.descriptor.id);
    if (shape.descriptor.deformation?.length) output.appliedModifiers = shape.descriptor.deformation.map(deformation => deformation.id);
    if (shape.result) {
      Object.assign(shape.result.metrics, { samplingMs, meshingMs, totalMs: now() - started, cells, triangles: triangleCount,
        extensionCapped, extensionRecomputed, extensionFallbacks, extensionSkipped, rigidReused,
        ...(coarsened > 1 + 1e-9 ? { coarsened, ...(coarsenedFor ? { coarsenedFor } : {}) } : {}), ...(softened ? { softened } : {}), ...(refined.cells ? { refined } : {}),
        kernelPeakBytes: nano.peakBytes, estimatedPeakBytes: Math.max(estimatedPeak, shape.result.metrics.estimatedPeakBytes),
        rustMemoryBytes: rust.memory.buffer.byteLength, kernelMemoryBytes: nano.memoryBytes });
      output.volume = shape.result;
    }
    return output;
  });
}
