import * as THREE from 'three';

// XYZ floats of a position/normal attribute for the Rust geometry module:
// a plain Float32 attribute is passed as is, anything else is read out.
export function attributeXYZ(attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): Float32Array {
  if (attribute instanceof THREE.BufferAttribute && attribute.array instanceof Float32Array && attribute.itemSize === 3 &&
    !attribute.normalized && attribute.array.length === attribute.count * 3) return attribute.array;
  const data = new Float32Array(attribute.count * 3);
  for (let i = 0; i < attribute.count; i++) {
    data[i * 3] = attribute.getX(i); data[i * 3 + 1] = attribute.getY(i); data[i * 3 + 2] = attribute.getZ(i);
  }
  return data;
}
