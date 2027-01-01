import * as THREE from 'three';
import type { VolumeResult } from './volume-types';
import { weldCorners } from './geometry-core';

// `elapsedMs`: how long the worker spent on the job (see sdf.ts, EXACT_DRAG_MS). `step`: how far apart the form was
// sampled, in the world: the same for every shape of one form (a Symmetry cuts them all by it, modifiers.ts).
export type SDFBuffer = { id: string; vertices: Float32Array; index: Uint16Array | Uint32Array | null; limited: boolean; step?: number; limitReason?: string; appliedModifiers?: string[]; volume?: VolumeResult; elapsedMs?: number;
  /** A Matrix job's result (matrix-job.ts). */
  matrix?: import('./matrix-job').MatrixResult };

// Exact position + normal welding retains sharp/normal seams; the welding
// itself runs in Rust (rust/src/post.rs).
export function indexSDFGeometry(source: THREE.BufferGeometry): THREE.BufferGeometry {
  source.userData.sdfSmoothNormals = true;
  if (source.index) return source;
  const position = source.getAttribute('position'), normal = source.getAttribute('normal');
  const count = position.count;
  if (!count) return source;
  // Interleaved SDF data already has this layout; read it in place.
  const packed = position instanceof THREE.InterleavedBufferAttribute && normal instanceof THREE.InterleavedBufferAttribute &&
    position.data === normal.data && position.data.stride === 6 && position.offset === 0 && normal.offset === 3 &&
    !position.normalized && !normal.normalized && position.data.array instanceof Float32Array && position.data.array.length === count * 6;
  const corners = packed ? position.data.array as Float32Array : new Float32Array(count * 6);
  if (!packed) for (let i = 0; i < count; i++) {
    const offset = i * 6;
    corners[offset] = position.getX(i); corners[offset + 1] = position.getY(i); corners[offset + 2] = position.getZ(i);
    corners[offset + 3] = normal.getX(i); corners[offset + 4] = normal.getY(i); corners[offset + 5] = normal.getZ(i);
  }
  const welded = weldCorners(corners);
  if (!welded) return source;
  const length = welded.vertices.length / 6, indices = welded.indices;
  const buffer = new THREE.InterleavedBuffer(welded.vertices, 6);
  const result = new THREE.BufferGeometry().setAttribute('position', new THREE.InterleavedBufferAttribute(buffer, 3, 0))
    .setAttribute('normal', new THREE.InterleavedBufferAttribute(buffer, 3, 3));
  result.setIndex(new THREE.BufferAttribute(length <= 65535 ? new Uint16Array(indices) : indices, 1));
  result.userData = { ...source.userData, sdfSmoothNormals: true };
  result.boundingBox = source.boundingBox?.clone() ?? null;
  result.boundingSphere = source.boundingSphere?.clone() ?? null;
  return result;
}

export function sdfBuffer(id: string, geometry: THREE.BufferGeometry): SDFBuffer {
  const position = geometry.getAttribute('position'), normal = geometry.getAttribute('normal');
  let vertices: Float32Array;
  if (position instanceof THREE.InterleavedBufferAttribute && position.data.stride === 6 && normal instanceof THREE.InterleavedBufferAttribute && normal.data === position.data) {
    vertices = position.data.array as Float32Array;
  } else {
    vertices = new Float32Array(position.count * 6);
    for (let i = 0; i < position.count; i++) vertices.set([
      position.getX(i), position.getY(i), position.getZ(i), normal.getX(i), normal.getY(i), normal.getZ(i),
    ], i * 6);
  }
  const index = geometry.index?.array as Uint16Array | Uint32Array | undefined;
  return { id, vertices, index: index ?? null, limited: !!geometry.userData.sdfLimited,
    ...(geometry.userData.sdfStep ? { step: geometry.userData.sdfStep as number } : {}),
    ...(geometry.userData.appliedModifiers ? { appliedModifiers: [...geometry.userData.appliedModifiers] } : {}),
    ...(geometry.userData.sdfLimitReason ? { limitReason: geometry.userData.sdfLimitReason as string } : {}) };
}

// The volume worker passes bounds = false for geometry it only transforms,
// welds and packs; transfer drops bounds, and the receiver computes its own.
export function sdfGeometry(buffer: SDFBuffer, bounds = true): THREE.BufferGeometry {
  const invalid = () => new Error('The worker returned invalid SDF geometry.');
  const { vertices, index } = buffer;
  if (!(vertices instanceof Float32Array) || vertices.length % 6) throw invalid();
  const count = vertices.length / 6;
  if (index != null) {
    if (!(index instanceof Uint16Array || index instanceof Uint32Array) || index.length % 3) throw invalid();
    for (let i = 0; i < index.length; i++) if (index[i] >= count) throw invalid();
  } else if (count % 3) throw invalid();
  // Validate and bound in one pass over the raw floats: three.js's bounding
  // sphere reads through attribute accessors, several times slower, on every
  // preview update. The result is the same sphere (box centre, farthest point).
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < vertices.length; i += 6) {
    const x = vertices[i], y = vertices[i + 1], z = vertices[i + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(vertices[i + 3]) ||
      !Number.isFinite(vertices[i + 4]) || !Number.isFinite(vertices[i + 5])) throw invalid();
    minX = Math.min(minX, x); minY = Math.min(minY, y); minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); maxZ = Math.max(maxZ, z);
  }
  for (const modifiers of [buffer.appliedModifiers, buffer.volume?.appliedModifiers]) {
    if (modifiers !== undefined && (!Array.isArray(modifiers) || modifiers.some(id => typeof id !== 'string'))) throw invalid();
  }
  // A volume's grid is left out when the page sent it (kept-sources.ts).
  if (buffer.volume && (typeof buffer.volume.source?.key !== 'string' || !(buffer.volume.source.grid === undefined || buffer.volume.source.grid instanceof Uint8Array))) throw invalid();
  const interleaved = new THREE.InterleavedBuffer(buffer.vertices, 6);
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.InterleavedBufferAttribute(interleaved, 3, 0))
    .setAttribute('normal', new THREE.InterleavedBufferAttribute(interleaved, 3, 3));
  if (buffer.index) geometry.setIndex(new THREE.BufferAttribute(buffer.index, 1));
  geometry.userData = { sdfLimited: buffer.limited, sdfSmoothNormals: true };
  if (buffer.step! > 0 && Number.isFinite(buffer.step)) geometry.userData.sdfStep = buffer.step;
  if (buffer.limitReason) geometry.userData.sdfLimitReason = buffer.limitReason;
  if (buffer.appliedModifiers) geometry.userData.appliedModifiers = [...buffer.appliedModifiers];
  if (Number.isFinite(buffer.elapsedMs) && buffer.elapsedMs! >= 0) geometry.userData.elapsedMs = buffer.elapsedMs;
  if (buffer.volume) {
    geometry.userData.appliedModifiers = buffer.volume.appliedModifiers;
  }
  if (bounds) {
    // An empty geometry gets three.js's result too: centre 0, radius 0.
    const sphere = new THREE.Sphere(new THREE.Vector3(), 0);
    if (count) {
      const cx = (minX + maxX) * 0.5, cy = (minY + maxY) * 0.5, cz = (minZ + maxZ) * 0.5;
      let radius = 0;
      for (let i = 0; i < vertices.length; i += 6) {
        const dx = cx - vertices[i], dy = cy - vertices[i + 1], dz = cz - vertices[i + 2];
        radius = Math.max(radius, dx * dx + dy * dy + dz * dz);
      }
      sphere.center.set(cx, cy, cz); sphere.radius = Math.sqrt(radius);
    }
    geometry.boundingSphere = sphere;
  }
  return geometry;
}
