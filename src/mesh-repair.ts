import { repairTriangles } from './geometry-core';
import { VOLUME_TRIANGLE_LIMIT } from './volume-types';

export type MeshRepairInput = { positions: Float32Array; index?: Uint16Array | Uint32Array | null };
export type MeshRepairLimits = { maxTriangles?: number; memoryLimitMB?: number; maxHoleEdges?: number };
export type MeshRepairReport = {
  inputTriangles: number; outputTriangles: number; weldedVertices: number;
  removedInvalid: number; removedDegenerate: number; removedDuplicates: number;
  flippedFaces: number; filledHoles: number; addedTriangles: number;
  boundaryEdges: number; nonManifoldEdges: number; inconsistentEdges: number;
  unresolvedHoles: number; closed: boolean; changed: boolean; tolerance: number; warnings: string[];
};
const MAX_HOLE_EDGES = 1024;
/** As many triangles as import, Mesh Master and To SDF take, so a scan that
 * imports can be repaired and converted. Measured on a 2,018,232-triangle
 * scan: 416 bytes a triangle at the repair's peak (800 MB) and a minute's
 * work, on its own worker; the budget allows 512 a triangle, about 1 GB at the limit. */
export const REPAIR_TRIANGLE_LIMIT = VOLUME_TRIANGLE_LIMIT;
// (The budget holds the largest plain STL too, its 36 bytes a triangle of
// positions with the repair's 512: as rust/src/repair.rs BYTES_PER_TRIANGLE.)
const BYTES_PER_TRIANGLE = 512, REPAIR_MEMORY_MB = Math.ceil(REPAIR_TRIANGLE_LIMIT * (36 + BYTES_PER_TRIANGLE) / 1024 / 1024);

// Explicit repair is intentionally conservative. It fixes local topology and
// simple planar openings, while returning unresolved boundaries for inspection.
// Self-intersection repair is not attempted and the original arrays are untouched.
export function repairMesh(input: MeshRepairInput, limits: MeshRepairLimits = {}) {
  if (input.positions.length % 3 || (input.index?.length ?? input.positions.length / 3) % 3) throw new Error('Mesh repair requires complete XYZ triangles.');
  const count = input.index?.length ?? input.positions.length / 3, triangles = count / 3;
  const bounded = (value: number | undefined, fallback: number, min: number, max: number) => Number.isFinite(value) ? Math.max(min, Math.min(max, value!)) : fallback;
  const maxTriangles = Math.floor(bounded(limits.maxTriangles, REPAIR_TRIANGLE_LIMIT, 0, REPAIR_TRIANGLE_LIMIT));
  const memory = bounded(limits.memoryLimitMB, REPAIR_MEMORY_MB, 1, REPAIR_MEMORY_MB) * 1024 * 1024;
  if (triangles > maxTriangles || input.positions.byteLength + (input.index?.byteLength ?? 0) + triangles * BYTES_PER_TRIANGLE > memory)
    throw new Error(`Mesh repair takes up to ${maxTriangles.toLocaleString('en-GB')} triangles within its memory budget; this mesh has ${triangles.toLocaleString('en-GB')}. Decimate it first (Mesh Master).`);
  // The repair itself runs in Rust (rust/src/repair.rs).
  const maxHole = Math.floor(bounded(limits.maxHoleEdges, MAX_HOLE_EDGES, 0, MAX_HOLE_EDGES));
  const index = input.index ? Uint32Array.from(input.index) : null;
  const repaired = repairTriangles(input.positions, index, [maxTriangles, memory, maxHole]);
  const [inputTriangles, outputTriangles, weldedVertices, removedInvalid, removedDegenerate, removedDuplicates, flippedFaces, filledHoles,
    addedTriangles, boundaryEdges, nonManifoldEdges, inconsistentEdges, unresolvedHoles, closed, changed, tolerance] = repaired.numbers;
  const report: MeshRepairReport = { inputTriangles, outputTriangles, weldedVertices, removedInvalid, removedDegenerate, removedDuplicates,
    flippedFaces, filledHoles, addedTriangles, boundaryEdges, nonManifoldEdges, inconsistentEdges, unresolvedHoles,
    closed: !!closed, changed: !!changed, tolerance, warnings: repaired.warnings };
  return { positions: repaired.positions, report };
}
