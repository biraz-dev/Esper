import { boundarySeams, triangleSeams } from './geometry-core';

type Triangle = readonly [number, number, number];
type BoundaryEdge = readonly [number, number];
type SeamResult = { mapping?: Int32Array; weldedVertices: number; warning?: string };

// A second, boundary-only weld handles Float32 cracks without increasing the
// general weld tolerance, which could erase legitimate microscopic triangles.
// Nothing is applied unless the complete proposal preserves every face and
// edge. The work runs in Rust (rust/src/repair.rs).
export function stitchBoundarySeams(points: number[], faces: readonly Triangle[], boundary: readonly BoundaryEdge[], tolerance: number, maxChecks = 8_000_000): SeamResult {
  if (!boundary.length) return { weldedVertices: 0 };
  const seams = boundarySeams(Float64Array.from(points), Uint32Array.from(faces.flat()), Uint32Array.from(boundary.flat()), tolerance, maxChecks);
  if (seams.mapping) return { mapping: seams.mapping, weldedVertices: seams.welded };
  return { weldedVertices: 0, ...(seams.warning ? { warning: seams.warning } : {}) };
}

// Position-only adapter for generated triangle soups and indexed meshes. Corner
// order, indices, and separate normal/UV attributes remain exactly as supplied.
export function stitchTriangleSeams(positions: Float32Array, index?: Uint16Array | Uint32Array | null, memoryLimitMB = 128) {
  const unchanged = (reason?: string) => ({ positions, weldedVertices: 0, ...(reason ? { warning: `Precision seams skipped: ${reason}` } : {}) });
  const corners = index?.length ?? positions.length / 3;
  if (positions.length % 3 || corners % 3) return unchanged('complete triangles required.');
  // Include the possible output copy and source-to-point IDs, even when an
  // indexed buffer contains many unused vertices.
  const memoryBytes = Math.max(32, Math.min(4096, Number.isFinite(memoryLimitMB) ? memoryLimitMB : 128)) * 1048576;
  if (positions.byteLength * (2 + 1 / 3) + (index?.byteLength ?? 0) + corners / 3 * 768 > memoryBytes)
    return unchanged('CPU memory budget exceeded.');
  const seams = triangleSeams(positions, index ? Uint32Array.from(index) : null);
  return seams.positions ? { positions: seams.positions, weldedVertices: seams.welded } : unchanged(seams.reason);
}
