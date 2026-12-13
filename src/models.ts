import * as THREE from 'three';
import suzanneUrl from './assets/suzanne.bin?url&inline';

// Suzanne fits a ball 50 mm across, as a new shape does (Esper is millimetres).
function normalize(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  geometry.center();
  geometry.computeBoundingSphere();
  const scale = 25 / geometry.boundingSphere!.radius;
  geometry.scale(scale, scale, scale);
  return geometry;
}

export function suzanneGeometry() {
  // Local CC0 mesh: interleaved xyz positions and smooth xyz normals.
  const binary = atob(suzanneUrl.split(',')[1]);
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  const buffer = new THREE.InterleavedBuffer(new Float32Array(bytes.buffer), 6);
  const suzanne = new THREE.BufferGeometry();
  suzanne.setAttribute('position', new THREE.InterleavedBufferAttribute(buffer, 3, 0));
  suzanne.setAttribute('normal', new THREE.InterleavedBufferAttribute(buffer, 3, 3));
  // center()/scale() transform an interleaved buffer's positions and normals.
  return normalize(suzanne);
}
