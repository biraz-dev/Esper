import * as THREE from 'three';

/**
 * One geometry for an instance of a whole hierarchy: each member's current
 * surface, placed relative to the hierarchy's root, so the instance shows the
 * group as it stands wherever the instance is put. Positions and normals only;
 * indices are kept, offset per member. `grown`: how much larger a member, a
 * linked copy itself, stands than what it copies (modifiers.ts).
 */
export function mergeMembers(members: THREE.Mesh[], root: THREE.Object3D, grown: (member: THREE.Mesh) => number): THREE.BufferGeometry {
  root.updateWorldMatrix(true, false);
  const toRoot = root.matrixWorld.clone().invert();
  let vertices = 0, corners = 0;
  const parts = members.flatMap(member => {
    const position = member.geometry.getAttribute('position');
    if (!position?.count) return [];
    member.updateWorldMatrix(true, false);
    const matrix = toRoot.clone().multiply(member.matrixWorld);
    const part = { geometry: member.geometry, position, normal: member.geometry.getAttribute('normal'), index: member.geometry.index,
      matrix, normalMatrix: new THREE.Matrix3().getNormalMatrix(matrix), offset: vertices };
    vertices += position.count;
    corners += part.index ? part.index.count : position.count;
    return [part];
  });
  const positions = new Float32Array(vertices * 3), normals = new Float32Array(vertices * 3);
  const index = vertices > 65535 ? new Uint32Array(corners) : new Uint16Array(corners);
  const point = new THREE.Vector3(), direction = new THREE.Vector3();
  let corner = 0;
  for (const part of parts) {
    for (let i = 0; i < part.position.count; i++) {
      point.fromBufferAttribute(part.position, i).applyMatrix4(part.matrix).toArray(positions, (part.offset + i) * 3);
      if (part.normal) direction.fromBufferAttribute(part.normal, i).applyMatrix3(part.normalMatrix).normalize();
      else direction.set(0, 0, 0);
      direction.toArray(normals, (part.offset + i) * 3);
    }
    if (part.index) for (let i = 0; i < part.index.count; i++) index[corner++] = part.index.getX(i) + part.offset;
    else for (let i = 0; i < part.position.count; i++) index[corner++] = i + part.offset;
  }
  // A mirrored member keeps facing out: reverse its triangles' winding.
  corner = 0;
  for (const part of parts) {
    const count = part.index ? part.index.count : part.position.count;
    if (part.matrix.determinant() < 0) for (let i = corner; i < corner + count; i += 3) {
      const swap = index[i + 1]; index[i + 1] = index[i + 2]; index[i + 2] = swap;
    }
    corner += count;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  geometry.computeBoundingBox(); geometry.computeBoundingSphere();
  // (Each corner is rounded once more here, in the root's own numbers: modifiers.ts, `sdfCopied`.)
  if (members.some(member => member.geometry.userData.sdfSmoothNormals)) Object.assign(geometry.userData, { sdfSmoothNormals: true, sdfCopied: true });
  const step = Math.max(0, ...members.map(member => ((member.geometry.userData.sdfStep as number | undefined) ?? 0) * grown(member)));
  if (step) geometry.userData.sdfStep = step;
  return geometry;
}
