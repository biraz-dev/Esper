import * as THREE from 'three';

export type MeshInput = { positions: Float32Array; normals?: Float32Array; index?: Uint16Array | Uint32Array | null };
export type MeshData = {
  positions: Float32Array; normals: Float32Array;
  bounds?: [number, number, number, number, number, number];
  sphere?: [number, number, number, number];
};

// Snapshot only immutable source attributes. These owned copies may be
// transferred to a worker without detaching scene, history or clipboard buffers.
function copyAttribute(attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) {
  if (attribute instanceof THREE.BufferAttribute && attribute.array instanceof Float32Array && !attribute.normalized) return attribute.array.slice();
  const output = new Float32Array(attribute.count * 3);
  for (let i = 0; i < attribute.count; i++) output.set([attribute.getX(i), attribute.getY(i), attribute.getZ(i)], i * 3);
  return output;
}
export function dataFromGeometry(geometry: THREE.BufferGeometry): MeshInput {
  const attribute = geometry.getAttribute('position'), normal = geometry.getAttribute('normal');
  if (!attribute || attribute.itemSize !== 3) throw new Error('The mesh needs XYZ positions.');
  const positions = copyAttribute(attribute), index = geometry.index?.array;
  return { positions, normals: normal?.itemSize === 3 && normal.count === attribute.count ? copyAttribute(normal) : undefined,
    index: index ? index instanceof Uint16Array ? index.slice() : Uint32Array.from(index) : null };
}

export function geometryFromMeshData(data: MeshData): THREE.BufferGeometry {
  if (data.positions.length % 3 || data.positions.length !== data.normals.length) throw new Error('The mesh worker returned invalid geometry.');
  const geometry = new THREE.BufferGeometry()
    .setAttribute('position', new THREE.BufferAttribute(data.positions, 3))
    .setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
  if (data.bounds) geometry.boundingBox = new THREE.Box3(new THREE.Vector3(...data.bounds.slice(0, 3)), new THREE.Vector3(...data.bounds.slice(3, 6)));
  if (data.sphere) geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(...data.sphere.slice(0, 3)), data.sphere[3]);
  return geometry;
}

/** Triangle corners (three floats each) as distinct vertices, in the order
 * they are first met, and the vertex of each corner. Corners are one vertex
 * where their floats are the same bit for bit, so the index gives every
 * corner back exactly; a closed mesh keeps about a sixth of them. */
export function weldPositions(corners: Float32Array): { positions: Float32Array; index: Uint32Array } {
  const count = Math.floor(corners.length / 3), bits = new Uint32Array(corners.buffer, corners.byteOffset, count * 3);
  let size = 16;
  while (size < count * 2) size *= 2;
  const slots = new Int32Array(size).fill(-1), kept = new Uint32Array(count * 3), index = new Uint32Array(count);
  let vertices = 0;
  for (let corner = 0; corner < count; corner++) {
    const x = bits[corner * 3], y = bits[corner * 3 + 1], z = bits[corner * 3 + 2];
    // (Round coordinates end in zero bits: the high bits are mixed down before the table's mask.)
    let slot = Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca6b) ^ Math.imul(z, 0xc2b2ae35);
    slot = Math.imul(slot ^ slot >>> 15, 0x2c1b3c6d); slot = (slot ^ slot >>> 12) & size - 1;
    for (;; slot = slot + 1 & size - 1) {
      const vertex = slots[slot];
      if (vertex < 0) { slots[slot] = index[corner] = vertices; kept[vertices * 3] = x; kept[vertices * 3 + 1] = y; kept[vertices * 3 + 2] = z; vertices++; break; }
      if (kept[vertex * 3] === x && kept[vertex * 3 + 1] === y && kept[vertex * 3 + 2] === z) { index[corner] = vertex; break; }
    }
  }
  return { positions: new Float32Array(kept.buffer, 0, vertices * 3).slice(), index };
}
