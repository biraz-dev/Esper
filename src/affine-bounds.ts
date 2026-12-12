import * as THREE from 'three';

class ConservativeMatrix4 extends THREE.Matrix4 {
  override getMaxScaleOnAxis(): number {
    const e = this.elements;
    const x = e[0] ** 2 + e[1] ** 2 + e[2] ** 2;
    const y = e[4] ** 2 + e[5] ** 2 + e[6] ** 2;
    const z = e[8] ** 2 + e[9] ** 2 + e[10] ** 2;
    const xy = Math.abs(e[0] * e[4] + e[1] * e[5] + e[2] * e[6]);
    const xz = Math.abs(e[0] * e[8] + e[1] * e[9] + e[2] * e[10]);
    const yz = Math.abs(e[4] * e[8] + e[5] * e[9] + e[6] * e[10]);
    // The largest row sum of AᵀA bounds its largest eigenvalue. Unlike the
    // usual longest column, this also bounds shear; orthogonal axes are exact.
    return Math.sqrt(Math.max(x + xy + xz, y + xy + yz, z + xz + yz));
  }
}

// Three.js uses this matrix method for raycast and frustum bounding spheres.
// Keep their bounds conservative without changing geometry or global prototypes.
export function configureAffineBounds(object: THREE.Object3D): void {
  if (!(object.matrixWorld instanceof ConservativeMatrix4)) {
    object.matrixWorld = new ConservativeMatrix4().copy(object.matrixWorld);
  }
}
