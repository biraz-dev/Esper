import * as THREE from 'three';

export type SnapWorkplane = { position: THREE.Vector3; orientation: THREE.Quaternion };

// The visible grid has half-unit cells. Round in its coordinate frame rather
// than world axes, so translated and surface-aligned workplanes behave alike.
export function snapToWorkplaneGrid(point: THREE.Vector3, workplane: SnapWorkplane, spacing = .5) {
  if (!Number.isFinite(spacing) || spacing <= 0) return point.clone();
  const local = point.clone().sub(workplane.position).applyQuaternion(workplane.orientation.clone().invert());
  for (const axis of ['x', 'y', 'z'] as const) local[axis] = Math.round(local[axis] / spacing) * spacing;
  return local.applyQuaternion(workplane.orientation).add(workplane.position);
}

// Keep the gesture's original tangent direction as much as possible. Local +Y
// follows the normal, while a projected +X (or +Z near its pole) prevents roll.
export function alignToSurface(start: THREE.Quaternion, normal: THREE.Vector3) {
  const y = normal.clone().normalize();
  if (!Number.isFinite(y.lengthSq()) || y.lengthSq() < 1e-12) return start.clone();
  const x = new THREE.Vector3(1, 0, 0).applyQuaternion(start);
  x.addScaledVector(y, -x.dot(y));
  if (x.lengthSq() < 1e-8) {
    const z = new THREE.Vector3(0, 0, 1).applyQuaternion(start);
    x.crossVectors(y, z);
    if (x.lengthSq() < 1e-8) x.set(1, 0, 0).addScaledVector(y, -y.x);
  }
  x.normalize();
  const z = new THREE.Vector3().crossVectors(x, y).normalize();
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z)).normalize();
}

export const stableSurfaceAlignment = alignToSurface;

export function worldSurfaceNormal(hit: THREE.Intersection): THREE.Vector3 | null {
  if (!hit.normal && !hit.face) return null;
  const normal = hit.normal?.clone() ?? hit.face!.normal.clone();
  // Three's interpolated normal faces the ray; recover its outward sign first.
  if (hit.face && normal.dot(hit.face.normal) < 0) normal.negate();
  hit.object.updateWorldMatrix(true, false);
  normal.applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld));
  return Number.isFinite(normal.lengthSq()) && normal.lengthSq() > 1e-12 ? normal : null;
}
