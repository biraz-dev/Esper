import { decimateTriangles } from './geometry-core';
// Conservative mesh simplification, after SDF sampling and before surface
// ownership is split between objects. Every collapse uses an existing endpoint;
// no new point can drift away from the sampled surface. Material seams, open
// borders and sharp creases stay fixed. The requested reduction is a target,
// not a promise: unsafe collapses are skipped rather than damaging topology.
export const MAX_DECIMATION_TRIANGLES = 250_000;
export function decimateSDF(vertices: Float32Array, reduction: number): Float32Array {
  // Implemented in Rust (rust/src/post.rs), with identical results.
  return decimateTriangles(vertices, reduction);
}
