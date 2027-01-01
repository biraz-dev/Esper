import * as THREE from 'three';
import { deformLattice, mirrorSymmetry } from './geometry-core';
import { attributeXYZ } from './attribute-data';

/** Control points along a lattice's x, y and z, 1 to LATTICE_AXIS_MAX each. */
export type LatticeDivisions = [number, number, number];
export const LATTICE_AXIS_MAX = 6;
export const DEFAULT_LATTICE_DIVISIONS: Readonly<LatticeDivisions> = [3, 3, 3];
/** A lattice axis size as typed: a whole number of points, 1 to 6 (0, or
 * anything below one, counts as one: no bend along that axis; past 6, 6). */
export function latticeAxisSize(value: number) {
  return Number.isFinite(value) ? Math.min(LATTICE_AXIS_MAX, Math.max(1, Math.round(value))) : DEFAULT_LATTICE_DIVISIONS[0];
}
/** Where point `i` of `count` rests along its axis, -0.5 to 0.5: where it
 * pulls hardest (its B-spline's Greville point, rust/src/deform.rs
 * lattice_axis), so a cage of rest points is exactly no bend. Up to three
 * points are evenly spaced; with more, the end pairs sit closer together,
 * as the pieces between the ends are uniform. One point sits in the middle. */
export function latticeAxisRest(i: number, count: number) {
  if (count <= 1) return 0;
  if (count <= 3) return i / (count - 1) - .5;
  const pieces = count - 2, knot = (k: number) => Math.min(1, Math.max(0, (k - 2) / pieces));
  return (knot(i + 1) + knot(i + 2)) / 2 - .5;
}
/** Point `i` of a lattice's cage at rest: z varies fastest, then y, then x. */
export function latticeRestPoint(i: number, [nx, ny, nz]: Readonly<LatticeDivisions> = DEFAULT_LATTICE_DIVISIONS) {
  return new THREE.Vector3(latticeAxisRest(Math.floor(i / (ny * nz)), nx), latticeAxisRest(Math.floor(i / nz) % ny, ny), latticeAxisRest(i % nz, nz));
}

// Quadratic B-spline FFD. Store displacements from the regular cage: zero
// displacements are exactly identity, including when the cage is transformed.
export function latticeGeometry(source: THREE.BufferGeometry, frame: THREE.Matrix4, offsets: number[],
  divisions: Readonly<LatticeDivisions> = DEFAULT_LATTICE_DIVISIONS) {
  if (Math.abs(frame.determinant()) < 1e-12 || !offsets.some(value => value !== 0)) return source;
  // Offsets that do not fit the lattice's size bend nothing. Creating,
  // resizing, undo and the project reader keep them matched; this keeps a
  // mismatch from failing every frame where meshes are bent.
  if (offsets.length !== divisions[0] * divisions[1] * divisions[2] * 3) return source;
  // B-spline FFD with analytic normals, in Rust (rust/src/deform.rs).
  const positions = source.getAttribute('position'), normals = source.getAttribute('normal');
  const deformed = deformLattice(attributeXYZ(positions), attributeXYZ(normals), frame.elements, offsets, divisions)
    ?? { positions: new Float32Array(), normals: new Float32Array() };
  const output = deformed.positions, shading = deformed.normals;
  // A bend past what 32-bit floats hold (offsets near 1e30, only in an
  // edited file) bends nothing, rather than making a surface of NaNs.
  for (let i = 0; i < output.length; i++) if (!Number.isFinite(output[i])) return source;
  const result = new THREE.BufferGeometry();
  result.setAttribute('position', new THREE.BufferAttribute(output, 3));
  result.setAttribute('normal', new THREE.BufferAttribute(shading, 3));
  result.setIndex(source.index?.clone() ?? null);
  result.computeBoundingSphere();
  return result;
}

// Clip actual triangles to local +X, then reflect them across the local YZ
// plane. This produces one bilateral surface, rather than overlapping copies
// of the entire mesh. No caps, welding, or source-geometry edits are performed.
// `near` above 0: a form's own surface, which is closed and comes out closed, cut this far inside the plane.
export function symmetryGeometry(source: THREE.BufferGeometry, frame: THREE.Matrix4, near = 0) {
  if (Math.abs(frame.determinant()) < 1e-12) return source;
  // Clipping and reflection run in Rust (rust/src/deform.rs).
  const positions = source.getAttribute('position'), normals = source.getAttribute('normal');
  const index = source.index ? Uint32Array.from(source.index.array) : null;
  const mirrored = mirrorSymmetry(attributeXYZ(positions), attributeXYZ(normals), index, frame.elements, near);
  const points = mirrored?.positions ?? new Float32Array(), shading = mirrored?.normals ?? new Float32Array();
  const result = new THREE.BufferGeometry();
  result.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
  result.setAttribute('normal', new THREE.Float32BufferAttribute(shading, 3));
  result.computeBoundingSphere();
  return result;
}
