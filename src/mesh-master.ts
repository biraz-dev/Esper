import { allocate, getGeometryCore } from './geometry-core';

// Mesh Master's decimator (rust/src/meshmaster.rs). It cleans a closed mesh
// of slivers, then decimates it, and keeps every step in the Rust module,
// so any triangle count is a step away. Every step keeps the mesh closed,
// manifold, unflipped and free of self-intersections; Mesh Master still
// runs the print check (print-check.ts) on what it hands out.

const REFUSALS: Record<number, string> = {
  1: 'These triangles cannot be read: not whole triangles, a corner out of range, a coordinate that is not a number, or too many (2 million).',
  2: 'A triangle repeats a corner.',
  3: 'The mesh is not closed: an edge has a hole beside it, more than two triangles on it, or two wound the same way.',
  4: 'A vertex is pinched: its triangles form more than one fan.',
};

export type Decimation = {
  /** Triangles after each step; counts[0] is the input's. */
  counts: Uint32Array;
  /** The largest error any step so far made, as a distance (from the quadrics: an estimate). */
  errors: Float32Array;
  /** The step where cleaning ended: the most triangles Mesh Master offers. */
  base: number;
  /** Triangles cleaning left with an angle under the smallest allowed (the shape needs them). */
  unfixed: number;
  /** Crossing pairs the input came with that cleaning could not undo. */
  tangled: number;
  /** The print check's tolerance for the input: every step was tested at it; check results with it. */
  tolerance: number;
  /** The last step with at least `triangles` triangles, from `base` on. */
  stepFor(triangles: number): number;
  /** The mesh after `step`: xyz per vertex, three corners per triangle. */
  mesh(step: number): { positions: Float32Array; index: Uint32Array };
  /** Lets the Rust module drop the steps. */
  release(): void;
};

// The Rust module holds one decimation at a time: the latest.
let latest = 0;

/** Cleans and decimates `positions` (with `index`, or null: every three
 * positions a triangle, equal positions one vertex). `minAngle`: the
 * smallest angle a triangle may have, in degrees. Throws for a mesh it
 * cannot take, saying why. `decimate` false: cleans and stops there (the
 * cleaned mesh, the most Mesh Master offers, is then the last step). */
export function prepareDecimation(positions: Float32Array, index: Uint32Array | null, minAngle = 10, decimate = true): Decimation {
  const wasm = getGeometryCore();
  const sizes = [Math.max(4, positions.byteLength), Math.max(4, index?.byteLength ?? 0)];
  const p = allocate(wasm, sizes[0]);
  let i = 0, steps: number;
  try {
    i = allocate(wasm, sizes[1]);
    new Float32Array(wasm.memory.buffer, p, positions.length).set(positions);
    if (index) new Uint32Array(wasm.memory.buffer, i, index.length).set(index);
    steps = (decimate ? wasm.nv_mm_prepare : wasm.nv_mm_clean)(p, positions.length, index ? i : 0, index?.length ?? 0, minAngle);
  } finally {
    wasm.nv_free(p, sizes[0]);
    if (i) wasm.nv_free(i, sizes[1]);
  }
  if (steps < 0) throw new Error(REFUSALS[-steps] ?? 'Mesh Master cannot decimate these triangles.');
  const token = ++latest;
  const bytes = (4 + 2 * steps) * 8;
  const out = allocate(wasm, bytes, () => wasm.nv_mm_release());
  let numbers: Float64Array;
  try {
    wasm.nv_mm_steps(out);
    numbers = new Float64Array(wasm.memory.buffer, out, 4 + 2 * steps).slice();
  } finally { wasm.nv_free(out, bytes); }
  const counts = Uint32Array.from(numbers.subarray(4, 4 + steps));
  const errors = Float32Array.from(numbers.subarray(4 + steps));
  const held = () => { if (token !== latest) throw new Error('Mesh Master has started on another mesh.'); };
  return {
    counts, errors, base: numbers[0], unfixed: numbers[1], tangled: numbers[2], tolerance: numbers[3],
    stepFor(triangles) { held(); return wasm.nv_mm_step_for(Math.max(0, Math.round(triangles))); },
    mesh(step) {
      held();
      const s = Math.max(0, Math.min(steps - 1, Math.floor(step)));
      const vertices = wasm.nv_mm_mesh(s), corners = counts[s] * 3;
      const sizes = [Math.max(4, vertices * 12), Math.max(4, corners * 4)];
      const pointers: number[] = [];
      try {
        for (const size of sizes) pointers.push(allocate(wasm, size, () => wasm.nv_mm_take(0, 0)));
        wasm.nv_mm_take(pointers[0], pointers[1]);
        return {
          positions: new Float32Array(wasm.memory.buffer, pointers[0], vertices * 3).slice(),
          index: new Uint32Array(wasm.memory.buffer, pointers[1], corners).slice(),
        };
      } finally { pointers.forEach((pointer, k) => wasm.nv_free(pointer, sizes[k])); }
    },
    release() { if (token === latest) wasm.nv_mm_release(); },
  };
}

// The target slider: triangle counts from the cleaned mesh's down to the
// lowest, spaced by ratio (each notch the same share fewer), as `RANGE` notches.
export const RANGE = 1000;
/** The triangle count at slider position `at` (0: the most, RANGE: the fewest). */
export function countAt(at: number, most: number, fewest: number): number {
  if (!(most > fewest) || fewest <= 0) return most;
  const t = Math.min(1, Math.max(0, at / RANGE));
  return Math.round(most * (fewest / most) ** t);
}
/** The slider position for `count` (the inverse of countAt). */
export function positionOf(count: number, most: number, fewest: number): number {
  if (!(most > fewest) || fewest <= 0) return 0;
  const c = Math.min(most, Math.max(fewest, count));
  return Math.round(RANGE * Math.log(c / most) / Math.log(fewest / most)) + 0; // + 0: never -0
}
/** The last step, from `base` on, with at least `triangles` triangles (as
 * the Rust module's step_for; counts only fall from base on). */
export function stepFor(counts: ArrayLike<number>, base: number, triangles: number): number {
  let lo = base, hi = counts.length - 1;
  if (counts[base] < triangles) return base;
  while (lo < hi) {
    const middle = (lo + hi + 1) >> 1;
    if (counts[middle] >= triangles) lo = middle; else hi = middle - 1;
  }
  return lo;
}
