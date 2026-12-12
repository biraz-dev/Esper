import * as THREE from 'three';

// Minimum singular value: exact uniform scale and invariant under rotation.
// A scaled SDF is a conservative distance estimate for affine/nonuniform scale.
export function sdfDistanceScale(inverse: THREE.Matrix4): number {
  const e = inverse.elements;
  const a = e[0] ** 2 + e[1] ** 2 + e[2] ** 2;
  const d = e[4] ** 2 + e[5] ** 2 + e[6] ** 2;
  const f = e[8] ** 2 + e[9] ** 2 + e[10] ** 2;
  const b = e[0] * e[4] + e[1] * e[5] + e[2] * e[6];
  const c = e[0] * e[8] + e[1] * e[9] + e[2] * e[10];
  const g = e[4] * e[8] + e[5] * e[9] + e[6] * e[10];
  const off = b * b + c * c + g * g;
  if (off < 1e-24) return 1 / Math.sqrt(Math.max(a, d, f));
  const q = (a + d + f) / 3;
  const p = Math.sqrt(((a - q) ** 2 + (d - q) ** 2 + (f - q) ** 2 + 2 * off) / 6);
  const x = (a - q) / p, y = (d - q) / p, z = (f - q) / p;
  const determinant = x * y * z + 2 * b * c * g / p ** 3 - x * (g / p) ** 2 - y * (c / p) ** 2 - z * (b / p) ** 2;
  const angle = Math.acos(THREE.MathUtils.clamp(determinant / 2, -1, 1)) / 3;
  return 1 / Math.sqrt(q + 2 * p * Math.cos(angle));
}
