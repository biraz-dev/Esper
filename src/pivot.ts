import * as THREE from 'three';

export type PivotData = { position: number[]; rotation: number[] };
export function pivotData(object: THREE.Object3D): PivotData {
  return object.userData.pivot ?? { position: [0, 0, 0], rotation: [0, 0, 0, 1] };
}
// Virtual pivot coordinates never enter the mesh geometry or its render matrix.
// Moving the model carries its pivot; editing the pivot leaves the model still.
export function worldPivotPosition(object: THREE.Object3D) {
  object.updateWorldMatrix(true, false);
  return new THREE.Vector3().fromArray(pivotData(object).position).applyMatrix4(object.matrixWorld);
}
export function worldPivotQuaternion(object: THREE.Object3D) {
  return baseQuaternion(object)
    .multiply(new THREE.Quaternion().fromArray(pivotData(object).rotation)).normalize();
}
function baseQuaternion(object: THREE.Object3D) {
  const value = object.getWorldQuaternion(new THREE.Quaternion());
  if (value.toArray().every(Number.isFinite) && value.lengthSq() > 1e-12) return value.normalize();
  return object.quaternion.toArray().every(Number.isFinite) && object.quaternion.lengthSq() > 1e-12
    ? object.quaternion.clone().normalize() : new THREE.Quaternion();
}
export function setWorldPivot(object: THREE.Object3D, position: THREE.Vector3, rotation: THREE.Quaternion): boolean {
  object.updateWorldMatrix(true, false);
  if (Math.abs(object.matrixWorld.determinant()) < 1e-12) return false;
  const local = position.clone().applyMatrix4(object.matrixWorld.clone().invert());
  const quaternion = baseQuaternion(object).invert().multiply(rotation).normalize();
  object.userData.pivot = { position: local.toArray(), rotation: quaternion.toArray() } satisfies PivotData;
  return true;
}
export function centerPivot(object: THREE.Mesh) {
  const position = object.geometry.getAttribute('position');
  if (position?.count) object.geometry.computeBoundingBox();
  const bounds = position?.count ? object.geometry.boundingBox : null;
  const center = bounds && !bounds.isEmpty() ? bounds.getCenter(new THREE.Vector3()) : new THREE.Vector3();
  const previous = pivotData(object);
  if (center.distanceToSquared(new THREE.Vector3().fromArray(previous.position)) < 1e-20 &&
    new THREE.Quaternion().fromArray(previous.rotation).angleTo(new THREE.Quaternion()) < 1e-10) return;
  object.userData.pivot = { position: center.toArray(), rotation: [0, 0, 0, 1] } satisfies PivotData;
}
