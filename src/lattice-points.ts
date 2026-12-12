import * as THREE from 'three';
import { latticeCount, latticeData, latticeDivisions, latticePoint, updateModifierDisplay } from './modifier-objects';
import { latticeRestPoint } from './modifier-math';

// Temporary, invisible world-space targets let points reuse the object gizmo.
// They never enter the scene, hierarchy, clipboard, or geometry history.
const geometry = new THREE.BufferGeometry();
geometry.boundingBox = new THREE.Box3(new THREE.Vector3(), new THREE.Vector3());
const material = new THREE.MeshBasicMaterial();

export function createLatticePointTargets(object: THREE.Mesh, indices: number[]): THREE.Mesh[] {
  object.updateWorldMatrix(true, false);
  const count = latticeCount(object);
  return [...new Set(indices)].filter(i => Number.isInteger(i) && i >= 0 && i < count).map(index => {
    const point = new THREE.Mesh(geometry, material);
    point.name = `Lattice point ${index + 1}`;
    point.userData.latticePoint = index;
    point.userData.componentOrientation = object.getWorldQuaternion(new THREE.Quaternion()).toArray();
    point.position.copy(latticePoint(object, index).applyMatrix4(object.matrixWorld));
    return point;
  });
}

export function applyLatticePointTargets(object: THREE.Mesh, targets: THREE.Mesh[]): boolean {
  object.updateWorldMatrix(true, false);
  if (Math.abs(object.matrixWorld.determinant()) < 1e-12) return false;
  const inverse = object.matrixWorld.clone().invert();
  let changed = false;
  for (const target of targets) {
    const index = target.userData.latticePoint as number;
    const current = latticePoint(object, index).applyMatrix4(object.matrixWorld);
    // Clicking a point or rotating one point about itself is not a mesh edit.
    if (current.distanceToSquared(target.position) < 1e-20) continue;
    const offset = target.position.clone().applyMatrix4(inverse).sub(latticeRestPoint(index, latticeDivisions(object)));
    offset.toArray(latticeData(object).offsets, index * 3);
    changed = true;
  }
  if (changed) updateModifierDisplay(object);
  return changed;
}
