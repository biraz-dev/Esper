import * as THREE from 'three';
import { withDescendants } from './hierarchy';
import { isLocator, getLocatorDisplayScale, setLocatorDisplayScale } from './locator';

export function captureTransform(mesh: THREE.Mesh) {
  if (mesh.matrixAutoUpdate) mesh.updateMatrix();
  return {
    mesh, matrix: mesh.matrix.clone(), geometry: mesh.geometry,
    displayScale: isLocator(mesh) ? getLocatorDisplayScale(mesh) : undefined,
  };
}

// Half turns about X, Y and Z, exactly.
const HALF_TURNS = [new THREE.Quaternion(1, 0, 0, 0), new THREE.Quaternion(0, 1, 0, 0), new THREE.Quaternion(0, 0, 1, 0)];

/** Three.js puts a mirror on X as it takes a matrix apart: a scale of -1 on
 * Y comes back as -1 on X and a half turn about Z. This reads the same
 * matrix with the signs where `signs` has them (as typed, or as they were)
 * when it can: no axis flat, and as many mirrors. Two signs changed are a
 * half turn about the third axis. Whether it changed anything. */
export function keepScaleSigns(mesh: THREE.Object3D, signs: THREE.Vector3): boolean {
  const want = signs.toArray().map(Math.sign), have = mesh.scale.toArray().map(Math.sign);
  if (![...want, ...have].every(sign => sign === 1 || sign === -1)) return false;
  const changed = [0, 1, 2].filter(axis => want[axis] !== have[axis]);
  if (changed.length !== 2) return false;
  mesh.quaternion.multiply(HALF_TURNS[3 - changed[0] - changed[1]]);
  for (const axis of changed) mesh.scale.setComponent(axis, -mesh.scale.getComponent(axis));
  return true;
}

// An axis scale in a rotated workplane can shear an object. Preserve the exact
// affine transform in its matrix, never in its shared geometry. Decomposed TRS
// fields remain available to the editor; ordinary TRS transforms still auto-update.
export function applyTransform(start: ReturnType<typeof captureTransform>, delta: THREE.Matrix4) {
  const matrix = delta.clone().multiply(start.matrix);
  // A product of affine matrices is affine. A change built with an inverse
  // (the channel box, a turned gizmo) can carry a last element one rounding
  // step away from 1, which a sheared object would keep, and a project is
  // saved only with the exact bottom row.
  matrix.elements[3] = matrix.elements[7] = matrix.elements[11] = 0; matrix.elements[15] = 1;
  const mesh = start.mesh;
  if (!matrix.elements.every(Number.isFinite)) return;
  const previousRotation = mesh.quaternion.clone(), previousScale = mesh.scale.clone();
  matrix.decompose(mesh.position, mesh.quaternion, mesh.scale);
  // A singular matrix has no unique rotation decomposition. Three may return
  // identity/unit scale, so explicitly retain the collapsed editing channels.
  if (matrix.determinant() === 0 || !mesh.quaternion.toArray().every(Number.isFinite)) {
    const rotation = new THREE.Quaternion();
    delta.decompose(new THREE.Vector3(), rotation, new THREE.Vector3());
    mesh.quaternion.copy(rotation.toArray().every(Number.isFinite) ? rotation.multiply(previousRotation) : previousRotation);
    const e = matrix.elements;
    mesh.scale.set(Math.hypot(e[0], e[1], e[2]) * (Math.sign(previousScale.x) || 1),
      Math.hypot(e[4], e[5], e[6]) * (Math.sign(previousScale.y) || 1), Math.hypot(e[8], e[9], e[10]) * (Math.sign(previousScale.z) || 1));
  } else if (!isLocator(mesh)) keepScaleSigns(mesh, previousScale); // A mirror stays on the axis it was on.
  mesh.quaternion.normalize();
  // A null is a rigid transform. Ancestor edits can move/rotate it, but never
  // put geometric scale or shear into its transform or its descendants' pivot.
  if (isLocator(mesh)) {
    mesh.scale.setScalar(1);
    mesh.matrixAutoUpdate = true;
    mesh.updateMatrix();
    mesh.matrixWorldNeedsUpdate = true;
    return;
  }
  const composed = new THREE.Matrix4().compose(mesh.position, mesh.quaternion, mesh.scale);
  mesh.matrixAutoUpdate = composed.elements.every((value, i) => Math.abs(value - matrix.elements[i]) < 1e-8 * (1 + Math.abs(matrix.elements[i])));
  if (mesh.matrixAutoUpdate) mesh.updateMatrix();
  else mesh.matrix.copy(matrix);
  mesh.matrixWorldNeedsUpdate = true;
}

// A selected null's scale is display-only. Descendants are scaled only through
// a selected model ancestor or their own explicit selection, never through a
// selected null. Snapshot both kinds once so handle updates are not cumulative.
export function captureScaleGroup(selected: THREE.Mesh[], objects: THREE.Mesh[]) {
  return {
    transforms: withDescendants(selected.filter(mesh => !isLocator(mesh)), objects).map(captureTransform),
    displays: selected.filter(isLocator).map(captureTransform),
  };
}

export function applyScaleGroup(
  start: ReturnType<typeof captureScaleGroup>, delta: THREE.Matrix4, factors: THREE.Vector3,
) {
  for (const transform of start.transforms) applyTransform(transform, delta);
  for (const display of start.displays) {
    setLocatorDisplayScale(display.mesh, display.displayScale!.clone().multiply(factors));
  }
}
