import * as THREE from 'three';

// Outline extrusion must be smooth across coincident hard-edge vertices, while
// the visible mesh keeps its original normals. Vertices are welded by their
// rounded coordinates in an open-addressed table of typed arrays (a Map of
// buckets took 100 to 120 ms of a 300k-triangle import's selection, the
// table 75 to 90); welded vertices are numbered as they first come, so the
// result is the same.
export function createOutlineGeometry(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const positions = source.getAttribute('position'), normals = source.getAttribute('normal');
  const result = new THREE.BufferGeometry().setAttribute('position', positions).setIndex(source.index);
  // The same vertices, so the same bounds: three.js otherwise measures every
  // vertex again when it sorts the outline, once per new mesh while dragging.
  if (source.boundingSphere) result.boundingSphere = source.boundingSphere;
  if (source.userData.sdfSmoothNormals || source.userData.sdfNormals) {
    return result.setAttribute('normal', normals);
  }
  const count = positions.count, ids = new Uint32Array(count);
  const coordinates = new Float64Array(count * 3), sums = new Float64Array(count * 3);
  let size = 16;
  while (size < count * 2) size *= 2;
  const table = new Int32Array(size).fill(-1), mask = size - 1;
  let groups = 0;
  for (let i = 0; i < count; i++) {
    const x = Math.round(positions.getX(i) * 1e5), y = Math.round(positions.getY(i) * 1e5), z = Math.round(positions.getZ(i) * 1e5);
    let slot = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & mask, group = -1;
    for (let candidate = table[slot]; candidate >= 0; slot = (slot + 1) & mask, candidate = table[slot]) {
      const offset = candidate * 3;
      if (coordinates[offset] === x && coordinates[offset + 1] === y && coordinates[offset + 2] === z) { group = candidate; break; }
    }
    if (group < 0) {
      group = groups++;
      coordinates[group * 3] = x; coordinates[group * 3 + 1] = y; coordinates[group * 3 + 2] = z;
      table[slot] = group;
    }
    ids[i] = group;
    sums[group * 3] += normals.getX(i); sums[group * 3 + 1] += normals.getY(i); sums[group * 3 + 2] += normals.getZ(i);
  }
  for (let i = 0; i < groups; i++) {
    const offset = i * 3, length = Math.hypot(sums[offset], sums[offset + 1], sums[offset + 2]);
    if (length > 0) for (let axis = 0; axis < 3; axis++) sums[offset + axis] /= length;
  }
  const smooth = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const offset = ids[i] * 3;
    smooth[i * 3] = sums[offset]; smooth[i * 3 + 1] = sums[offset + 1]; smooth[i * 3 + 2] = sums[offset + 2];
  }
  return result.setAttribute('normal', new THREE.BufferAttribute(smooth, 3));
}
