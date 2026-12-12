import * as THREE from 'three';
import { indexSDFGeometry } from './sdf-buffers';
import { arrayCopies } from './geometry-core';
import { attributeXYZ } from './attribute-data';

export const ARRAY_VERTEX_LIMIT = 2_000_000;
// Keep the former two-million position/normal-corner memory ceiling. Indexed
// copies spend this allowance on shared vertices plus triangle indices.
export const ARRAY_BYTE_LIMIT = ARRAY_VERTEX_LIMIT * 6 * Float32Array.BYTES_PER_ELEMENT;
export type ArrayCost = {
  requestedCopies: number; sourceVertices: number; outputVertices: number;
  outputIndices: number; outputBytes: number; maxCopies: number; exceeded: boolean;
};
type Attribute = THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
type Prepared = { position: Attribute; normal?: Attribute; positionVersion: number; normalVersion?: number; geometry: THREE.BufferGeometry };
const prepared = new WeakMap<THREE.BufferGeometry, Prepared>();
const version = (attribute?: Attribute) => attribute instanceof THREE.InterleavedBufferAttribute ? attribute.data.version : attribute?.version;

function arraySource(source: THREE.BufferGeometry) {
  if (source.index) return source;
  const position = source.getAttribute('position'), normal = source.getAttribute('normal');
  if (!position?.count || position.count > ARRAY_VERTEX_LIMIT || !normal) return source;
  const cached = prepared.get(source);
  if (cached && cached.position === position && cached.normal === normal &&
    cached.positionVersion === version(position) && cached.normalVersion === version(normal)) return cached.geometry;
  // Reuse exact position+normal indexing, preserving hard normal seams. The
  // wrapper borrows attributes so this never alters source buffers or metadata.
  const wrapper = new THREE.BufferGeometry().setAttribute('position', position).setAttribute('normal', normal);
  const indexed = indexSDFGeometry(wrapper);
  const geometry = indexed === wrapper ? source : indexed;
  if (geometry !== source) geometry.userData = { ...source.userData };
  prepared.set(source, { position, normal, positionVersion: version(position)!, normalVersion: version(normal), geometry });
  return geometry;
}

function cost(source: THREE.BufferGeometry, copies: number) {
  const sourceVertices = source.getAttribute('position')?.count ?? 0;
  const outputVertices = sourceVertices * copies;
  const outputIndices = source.index ? source.index.count * copies : 0;
  const outputBytes = outputVertices * 24 + outputIndices * (outputVertices <= 65_536 ? 2 : 4);
  return { sourceVertices, outputVertices, outputIndices, outputBytes };
}

export function arrayCost(source: THREE.BufferGeometry, copies: number): ArrayCost {
  const input = arraySource(source), requestedCopies = Number.isFinite(copies) ? Math.max(1, Math.min(64, Math.round(copies))) : 1;
  const fits = (amount: number) => {
    const { outputVertices, outputBytes } = cost(input, amount);
    return outputVertices <= ARRAY_VERTEX_LIMIT && outputBytes <= ARRAY_BYTE_LIMIT;
  };
  let maxCopies = 0;
  if (input.getAttribute('position')?.count) while (maxCopies < 64 && fits(maxCopies + 1)) maxCopies++;
  return { requestedCopies, ...cost(input, requestedCopies), maxCopies, exceeded: !fits(requestedCopies) };
}

// Positions and normals are transformed once per unique vertex per copy.
// Indexed inputs retain their topology; reflected transforms reverse indices.
export function arrayGeometry(source: THREE.BufferGeometry, copies: number,
  transformAt: (copy: number, transform: THREE.Matrix4) => void): THREE.BufferGeometry {
  const input = arraySource(source), estimate = arrayCost(source, copies);
  const position = input.getAttribute('position'), normal = input.getAttribute('normal');
  const corners = input.index?.count ?? position?.count ?? 0;
  if (!position?.count || !corners || corners % 3 || estimate.exceeded) return source;
  // Copies are transformed in Rust (rust/src/deform.rs, array).
  const transforms = new Float64Array(estimate.requestedCopies * 16), transform = new THREE.Matrix4();
  for (let copy = 0; copy < estimate.requestedCopies; copy++) { transformAt(copy, transform); transforms.set(transform.elements, copy * 16); }
  const copied = arrayCopies(attributeXYZ(position), normal ? attributeXYZ(normal) : null,
    input.index ? Uint32Array.from(input.index.array) : null, transforms)!;
  const positions = copied.positions, normals = normal ? copied.normals : null;
  const indices = copied.indices ? estimate.outputVertices <= 65_536 ? new Uint16Array(copied.indices) : copied.indices : null;
  const result = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(positions, 3));
  if (indices) result.setIndex(new THREE.BufferAttribute(indices, 1));
  if (normals) result.setAttribute('normal', new THREE.BufferAttribute(normals, 3)); else result.computeVertexNormals();
  result.userData = { ...source.userData };
  result.computeBoundingSphere();
  return result;
}

/** How many copies of `source` fit within the array memory limit. */
export function copiesThatFit(source: THREE.BufferGeometry): number {
  const input = arraySource(source), one = cost(input, 1);
  if (!one.sourceVertices) return 0;
  return Math.max(0, Math.min(Math.floor(ARRAY_VERTEX_LIMIT / one.sourceVertices), Math.floor(ARRAY_BYTE_LIMIT / Math.max(1, one.outputBytes))));
}

// Copies of `source` at any number of transforms (each in its own frame),
// merged; the caller keeps the count within copiesThatFit. Empty input or no
// transforms give an empty geometry.
export function transformedCopies(source: THREE.BufferGeometry, transforms: THREE.Matrix4[]): THREE.BufferGeometry {
  const input = arraySource(source);
  const position = input.getAttribute('position'), normal = input.getAttribute('normal');
  const corners = input.index?.count ?? position?.count ?? 0;
  if (!position?.count || !corners || corners % 3 || !transforms.length) {
    const empty = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([], 3));
    empty.setAttribute('normal', new THREE.Float32BufferAttribute([], 3));
    empty.userData = { ...source.userData };
    return empty;
  }
  const flat = new Float64Array(transforms.length * 16);
  transforms.forEach((matrix, i) => flat.set(matrix.elements, i * 16));
  const copied = arrayCopies(attributeXYZ(position), normal ? attributeXYZ(normal) : null,
    input.index ? Uint32Array.from(input.index.array) : null, flat)!;
  const vertices = position.count * transforms.length;
  const result = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(copied.positions, 3));
  if (copied.indices) result.setIndex(new THREE.BufferAttribute(vertices <= 65_536 ? new Uint16Array(copied.indices) : copied.indices, 1));
  if (normal) result.setAttribute('normal', new THREE.BufferAttribute(copied.normals, 3)); else result.computeVertexNormals();
  result.userData = { ...source.userData };
  result.computeBoundingSphere();
  return result;
}
