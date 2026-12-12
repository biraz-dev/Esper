import { allocate, getGeometryCore } from './geometry-core';

// The 3D print check (rust/src/printcheck.rs): whether triangles make a
// solid a printer can take. Mesh Master runs it before it finishes any task.

/** Problem kinds, in the order Rust reports them. */
export const PRINT_PROBLEMS = ['nonFinite', 'degenerate', 'sliver', 'duplicate', 'boundary', 'nonManifoldEdge', 'nonManifoldVertex',
  'misoriented', 'inverted', 'intersecting'] as const;
export type PrintProblem = typeof PRINT_PROBLEMS[number];
const FIELDS = 8, SAMPLES = 32;

export type PrintReport = {
  triangles: number; vertices: number; shells: number;
  /** The smallest angle of any triangle with area, in degrees. */
  minAngle: number;
  /** Signed volume (positive for an outward solid) and surface area, in the positions' units. */
  volume: number; area: number;
  sliverDegrees: number;
  /** Distances under this counted as zero (from the mesh's largest coordinate, unless given). */
  tolerance: number;
  /** How many of each problem (vertices, edges, shells, pairs or triangles: see printcheck.rs). */
  counts: Record<PrintProblem, number>;
  /** Up to 32 triangles showing each problem. */
  samples: Record<PrintProblem, number[]>;
  /** Every count zero, and at least one triangle. */
  passes: boolean;
};

/** What each problem means, for people. */
export const PRINT_PROBLEM_TEXT: Record<PrintProblem, string> = {
  nonFinite: 'points that are not numbers',
  degenerate: 'triangles with no area',
  sliver: 'sliver triangles',
  duplicate: 'repeated triangles',
  boundary: 'open edges (holes)',
  nonManifoldEdge: 'edges shared by more than two triangles',
  nonManifoldVertex: 'pinched points (bowties)',
  // (Counted as edges: one flipped triangle has three.)
  misoriented: 'edges where triangles face opposite ways',
  inverted: 'inside-out shells',
  intersecting: 'self-intersections',
};
/** The same for a count of one ("1 inside-out shell"). */
const PRINT_PROBLEM_ONE: Record<PrintProblem, string> = {
  nonFinite: 'point that is not a number',
  degenerate: 'triangle with no area',
  sliver: 'sliver triangle',
  duplicate: 'repeated triangle',
  boundary: 'open edge (hole)',
  nonManifoldEdge: 'edge shared by more than two triangles',
  nonManifoldVertex: 'pinched point (bowtie)',
  misoriented: 'edge where triangles face opposite ways',
  inverted: 'inside-out shell',
  intersecting: 'self-intersection',
};

/** Checks triangles: `positions` xyz per vertex, `index` three corners per
 * triangle, or null when every three positions are a triangle (equal
 * positions are then one vertex). `sliverDegrees`: the smallest angle a
 * triangle may have. `tolerance`: distances under it count as zero; 0 sets
 * it from the mesh's size (Mesh Master passes the one its steps were tested
 * at). Throws for a mesh too large to check (4 million triangles). */
export function printCheck(positions: Float32Array, index: Uint32Array | null, sliverDegrees = 1, tolerance = 0): PrintReport {
  const wasm = getGeometryCore();
  const report = FIELDS + 2 * PRINT_PROBLEMS.length, sampleCount = PRINT_PROBLEMS.length * SAMPLES;
  const buffers: [number, number][] = [];
  const take = (bytes: number) => { const pointer = allocate(wasm, Math.max(4, bytes)); buffers.push([pointer, Math.max(4, bytes)]); return pointer; };
  try {
    const p = take(positions.byteLength), i = index ? take(index.byteLength) : 0, r = take(report * 8), s = take(sampleCount * 4);
    new Float32Array(wasm.memory.buffer, p, positions.length).set(positions);
    if (index) new Uint32Array(wasm.memory.buffer, i, index.length).set(index);
    if (wasm.nv_print_check(p, positions.length, i, index?.length ?? 0, sliverDegrees, tolerance, r, s))
      throw new Error('These triangles cannot be checked (too many, or not whole triangles).');
    const numbers = Array.from(new Float64Array(wasm.memory.buffer, r, report));
    const samples = Array.from(new Uint32Array(wasm.memory.buffer, s, sampleCount));
    const counts = {} as Record<PrintProblem, number>, lists = {} as Record<PrintProblem, number[]>;
    PRINT_PROBLEMS.forEach((kind, k) => {
      counts[kind] = numbers[FIELDS + k];
      lists[kind] = samples.slice(k * SAMPLES, k * SAMPLES + numbers[FIELDS + PRINT_PROBLEMS.length + k]);
    });
    const [triangles, vertices, shells, minAngle, volume, area, degrees, near] = numbers;
    return { triangles, vertices, shells, minAngle, volume, area, sliverDegrees: degrees, tolerance: near, counts, samples: lists,
      passes: triangles > 0 && PRINT_PROBLEMS.every(kind => counts[kind] === 0) };
  } finally { for (const [pointer, bytes] of buffers) wasm.nv_free(pointer, bytes); }
}

/** One line for a report: "Print ready" or what keeps it from printing. */
export function describePrintReport(report: PrintReport): string {
  if (!report.triangles) return 'Nothing to print: no triangles';
  if (report.passes) return `Print ready · ${report.triangles.toLocaleString()} triangles · closed, manifold, no self-intersections`;
  const problems = PRINT_PROBLEMS.filter(kind => report.counts[kind])
    .map(kind => `${report.counts[kind].toLocaleString()} ${(report.counts[kind] === 1 ? PRINT_PROBLEM_ONE : PRINT_PROBLEM_TEXT)[kind]}`);
  return `Not print ready: ${problems.join(', ')}`;
}
