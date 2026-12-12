import * as THREE from 'three';

// Project world X onto the surface for a deterministic roll. Near its poles,
// world Z provides a well-conditioned reference. Local +Y is the plane normal;
// X cross Y gives Z, so a world-up surface keeps the default XYZ orientation.
export function quaternionFromNormal(normal: THREE.Vector3): THREE.Quaternion {
  const y = normal.clone().normalize();
  if (!Number.isFinite(y.lengthSq()) || y.lengthSq() < 1e-12) return new THREE.Quaternion();
  const x = new THREE.Vector3(1, 0, 0).addScaledVector(y, -y.x);
  if (x.lengthSq() < 1e-6) x.set(0, 0, 1).addScaledVector(y, -y.z);
  x.normalize();
  const z = new THREE.Vector3().crossVectors(x, y).normalize();
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z)).normalize();
}

/** A surface under the pointer: a raycast's hit, or a pick of a shape drawn
 * on the GPU (sdf-raymarch.ts), which knows its normal in world space. */
export type SurfaceHit = THREE.Intersection & { worldNormal?: THREE.Vector3;
  /** A null's hit on a surface it draws (a mood board's picture): picked by its distance, as surfaces are, not before them as its strokes are. */
  drawn?: boolean };

export function frameFromIntersection(hit: SurfaceHit): {
  position: THREE.Vector3;
  orientation: THREE.Quaternion;
} | null {
  if (hit.worldNormal) {
    const normal = hit.worldNormal.clone().normalize();
    return Number.isFinite(normal.lengthSq()) && normal.lengthSq() > .5 ? { position: hit.point.clone(), orientation: quaternionFromNormal(normal) } : null;
  }
  if (!hit.face && !hit.normal) return null;
  // Prefer smooth interpolated normals. Three.js turns them toward the ray;
  // restore their outward sign before applying the inverse-transpose matrix.
  const normal = hit.normal?.clone() ?? hit.face!.normal.clone();
  if (hit.face && normal.dot(hit.face.normal) < 0) normal.negate();
  hit.object.updateWorldMatrix(true, false);
  normal.applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld));
  if (!Number.isFinite(normal.lengthSq()) || normal.lengthSq() < 1e-12) return null;
  return { position: hit.point.clone(), orientation: quaternionFromNormal(normal) };
}
