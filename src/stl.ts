import * as THREE from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';
import { cleanSDFSTL, type STLFaceRange } from './stl-cleanup';
import { isClosed, solidsInOrder } from './solids-apart';
import { tooManyTriangles, VOLUME_TRIANGLE_LIMIT } from './volume-types';

/** A binary STL of the most triangles taken is 96 MiB of this. */
export const STL_FILE_LIMIT = 128 * 1024 * 1024;
export const STL_TRIANGLE_LIMIT = VOLUME_TRIANGLE_LIMIT;
/** A number as three's STLLoader reads one after `vertex` (its patternFloat). */
const ASCII_NUMBER = /[\s]+([+-]?(?:\d*)(?:\.\d*)?(?:[eE][+-]?\d+)?)/.source;
const megabytes = (bytes: number) => Math.ceil(bytes / 1024 ** 2).toLocaleString('en-GB');
/** A binary STL's triangle count, from its size and its first 84 bytes; null for any other file. */
function binaryTriangles(size: number, head: ArrayBuffer): number | null {
  if (head.byteLength < 84) return null;
  const count = new DataView(head).getUint32(80, true);
  return 84 + count * 50 === size ? count : null;
}
/** Why an STL of `size` bytes is not imported, or null: told from its size
 * and its first 84 bytes (`head`), before the rest of it is read. */
export function stlRefusal(size: number, head: ArrayBuffer): string | null {
  const count = binaryTriangles(size, head);
  if (count !== null && count > STL_TRIANGLE_LIMIT) return tooManyTriangles('This STL', count, 'Esper');
  if (size > STL_FILE_LIMIT) return `This STL is ${megabytes(size)} MB; Esper takes STL files up to ${megabytes(STL_FILE_LIMIT)} MB. ` +
    'Save it as a binary STL if it is a text one, and decimate it to about two million triangles (in ZBrush: Decimation Master).';
  return null;
}

export function importSTL(bytes: ArrayBuffer): THREE.BufferGeometry {
  // The size and the binary face count, before the loader allocates vertex buffers.
  const refusal = stlRefusal(bytes.byteLength, bytes);
  if (refusal) throw new Error(refusal);
  const binary = binaryTriangles(bytes.byteLength, bytes) !== null;
  const prefix = new TextDecoder().decode(bytes.slice(0, 80));
  if (!binary && !/^\s*solid\b/.test(prefix)) throw new Error('Choose a valid binary or ASCII STL file.');
  let text: string | undefined;
  if (!binary) {
    // Counting stops at the limit: how many more a text file has is not worth reading it all for.
    const tooMany = () => new Error(tooManyTriangles('This STL', STL_TRIANGLE_LIMIT, 'Esper', true));
    text = new TextDecoder().decode(bytes).trimStart();
    // Match the loader's facet blocks before it allocates JS/typed vertex arrays.
    const facets = /facet[\s\S]*?endfacet/g;
    let faces = 0;
    while (facets.exec(text)) if (++faces > STL_TRIANGLE_LIMIT) throw tooMany();
    // A malformed facet can contain arbitrarily many vertices. Bound those too
    // rather than relying on the loader's diagnostic after allocating them.
    const vertices = /\bvertex\b/g;
    let corners = 0;
    while (vertices.exec(text)) if (++corners > STL_TRIANGLE_LIMIT * 3) throw tooMany();
    // The loader reads a facet's corners in a row (its own pattern, below),
    // so one of other than three shifts every corner after it into wrong
    // triangles; it would only tell the console. Each facet is counted here.
    const corner = new RegExp(`vertex${ASCII_NUMBER}${ASCII_NUMBER}${ASCII_NUMBER}`, 'g');
    let next = corner.exec(text);
    facets.lastIndex = 0; faces = 0;
    for (let facet; (facet = facets.exec(text));) {
      const end = facet.index + facet[0].length;
      let count = 0;
      ++faces;
      for (; next && next.index < end; next = corner.exec(text)) if (next.index >= facet.index) count++;
      if (count !== 3) throw new Error(`This STL's triangle ${faces.toLocaleString('en-GB')} has ${count.toLocaleString('en-GB')} readable corner${count === 1 ? '' : 's'}; a triangle has three. ` +
        'The file may be damaged: export it again from the program that made it.');
    }
  }
  const geometry = new STLLoader().parse(binary ? bytes : text!);
  const positions = geometry.getAttribute('position');
  if (!positions || !positions.count || positions.count % 3 !== 0 ||
    positions.array.some(value => !Number.isFinite(value))) {
    geometry.dispose();
    throw new Error('The STL contains no valid triangles or has invalid coordinates.');
  }
  // STL is triangle geometry. Keep its original size, placement, and flat normals.
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

/** One surface as Export STL writes it: its positions (three floats a
 * vertex) and triangle corners, in its world placement, and whether it is a
 * generated SDF surface (cleaned after). Copies: the scene may change while
 * a worker writes them. `solid`: the piece of a Slice it belongs to, where
 * pieces are written as solids of their own (numbered from 1; writeSTL). */
export type STLSurface = { positions: Float32Array; index: Uint32Array | Uint16Array | null; matrix: number[]; generated: boolean; solid?: number; reach?: number };

/** A binary STL of `objects` in their world placement (stlSurfaces, then
 * writeSTL), on this thread. */
export function exportSTL(objects: THREE.Mesh[], memoryLimitMB = 128): DataView<ArrayBuffer> {
  return writeSTL(stlSurfaces(objects, memoryLimitMB), memoryLimitMB);
}

// How large, in the world, the numbers are that a surface's corners are held in: the farthest along any of its own axes.
function reachOf(positions: Float32Array, matrix: THREE.Matrix4) {
  let farthest = 0; for (const value of positions) if (Math.abs(value) > farthest) farthest = Math.abs(value);
  return farthest * matrix.getMaxScaleOnAxis();
}

/** What Export STL writes of `objects`, checked: refused before copying
 * anything when there is nothing to export or it cannot fit its allowance.
 * `solidOf`: the sliced piece an object belongs to, if any (STLSurface). */
export function stlSurfaces(objects: THREE.Mesh[], memoryLimitMB = 128, solidOf?: (object: THREE.Mesh) => number | undefined): STLSurface[] {
  if (!objects.length) throw new Error('There are no objects to export.');
  const surfaces = objects.filter(object => object.userData.kind !== 'null' && object.geometry.getAttribute('position')?.count);
  if (!surfaces.length) throw new Error('The selection contains no mesh surfaces to export.');
  // A generated export needs at least its packed input and cleaned output.
  // Refuse that lower bound before STLExporter allocates its binary buffer.
  const memoryBytes = Math.max(32, Math.min(4096, Number.isFinite(memoryLimitMB) ? memoryLimitMB : 128)) * 1048576;
  const totalFaces = surfaces.reduce((sum, object) => sum + (object.geometry.index?.count ?? object.geometry.getAttribute('position').count) / 3, 0);
  if (surfaces.some(object => object.geometry.userData.sdfSmoothNormals) && (84 + totalFaces * 50) * 2 > memoryBytes)
    throw new Error('STL export exceeds its RAM allowance. Increase the allowance, reduce export detail, or decimate the mesh.');
  return surfaces.map(object => {
    object.updateWorldMatrix(true, false);
    const position = object.geometry.getAttribute('position'), positions = new Float32Array(position.count * 3);
    for (let i = 0; i < position.count; i++) { positions[i * 3] = position.getX(i); positions[i * 3 + 1] = position.getY(i); positions[i * 3 + 2] = position.getZ(i); }
    const index = object.geometry.index, solid = solidOf?.(object);
    return { positions, index: index ? (index.array instanceof Uint16Array ? Uint16Array.from(index.array) : Uint32Array.from(index.array)) : null,
      matrix: object.matrixWorld.toArray(), generated: !!object.geometry.userData.sdfSmoothNormals, ...(solid ? { solid } : {}),
      ...(object.geometry.userData.sdfCopied ? { reach: reachOf(positions, object.matrixWorld) } : {}) };
  });
}

/** What the writer tells of the solids of a Slice it wrote (writeSTL):
 * `order`, their numbers in the order the file holds them; `lost`, those Mesh
 * Master passes alone and fails as written, or with triangles turned over;
 * `near`, those left with a corner within reach of a solid before them (none,
 * where the order mends them); `open`, those that are not closed as a printing
 * slicer reads them (each by itself, before any set-back: the page then writes
 * their forms again as one solid, as drawn; main-files.ts selectionSTL). */
export type SolidsWritten = { order?: number[]; lost?: number[]; near?: number[]; open?: number[]; stopped?: boolean };

/** A binary STL of `surfaces` (stlSurfaces): STLExporter's, generated
 * surfaces then cleaned (stl-cleanup.ts). On any thread with the geometry
 * module: a worker writes a large export without holding up the page.
 *
 * The pieces of a Slice written as solids of their own (surfaces with a
 * `solid`) come after the rest, each written and cleaned as it is when
 * exported alone, so that the clean-up never makes one corner of two
 * pieces' corners, and each after the first set back from those before it
 * (solids-apart.ts): a printing slicer can then take them apart. They go in
 * the order of their numbers, unless a solid that passes Mesh Master's print
 * check alone fails it so and another order loses fewer (solidsInOrder);
 * `written` is told the order and the solids still lost. */
export function writeSTL(surfaces: STLSurface[], memoryLimitMB = 128, written?: SolidsWritten): DataView<ArrayBuffer> {
  const numbers = [...new Set(surfaces.flatMap(surface => surface.solid ? [surface.solid] : []))].sort((a, b) => a - b);
  const files: DataView<ArrayBuffer>[] = [];
  if (numbers.length) {
    const rest = surfaces.filter(surface => !surface.solid);
    if (rest.length) files.push(writeTogether(rest, memoryLimitMB));
    const solids: { number: number; file: DataView<ArrayBuffer> }[] = [];
    for (const number of numbers) {
      const file = writeTogether(surfaces.filter(surface => surface.solid === number), memoryLimitMB);
      if (file.getUint32(80, true)) solids.push({ number, file });
    }
    const alone = solids.map(({ file }) => stlTriangles(file)), kept = solidsInOrder(alone);
    for (const k of kept.order) {
      if (kept.moved[k]) rewritten(solids[k].file, alone[k], kept.placed[k]);
      files.push(solids[k].file);
    }
    if (written) {
      written.order = kept.order.map(k => solids[k].number);
      written.lost = kept.lost.map(k => solids[k].number); written.near = kept.near.map(k => solids[k].number);
      written.open = solids.flatMap(({ number }, k) => isClosed(alone[k]) ? [] : [number]);
      // (The search for a better order was cut short: the verdicts ran out, solidsInOrder.)
      if (kept.stopped) written.stopped = true;
    }
  } else files.push(writeTogether(surfaces, memoryLimitMB));
  const count = files.reduce((sum, file) => sum + file.getUint32(80, true), 0);
  if (!count) throw new Error('The generated mesh collapses at STL Float32 precision.');
  if (files.length === 1) return files[0];
  const bytes = new Uint8Array(84 + count * 50), output = new DataView(bytes.buffer);
  bytes.set(new Uint8Array(files[0].buffer, files[0].byteOffset, 80));
  output.setUint32(80, count, true);
  files.reduce((at, file) => {
    const body = new Uint8Array(file.buffer, file.byteOffset + 84, file.getUint32(80, true) * 50);
    bytes.set(body, at); return at + body.length;
  }, 84);
  return output;
}

// A binary STL's triangles that moved (`before` to `after`, nine numbers each) written into `file`: their corners, and
// each one's normal from its winding.
function rewritten(file: DataView<ArrayBuffer>, before: Float32Array, after: Float32Array) {
  for (let face = 0; face < after.length / 9; face++) {
    const at = face * 9;
    let same = true;
    for (let k = 0; k < 9 && same; k++) same = Object.is(before[at + k], after[at + k]);
    if (same) continue;
    const ux = after[at + 3] - after[at], uy = after[at + 4] - after[at + 1], uz = after[at + 5] - after[at + 2];
    const vx = after[at + 6] - after[at], vy = after[at + 7] - after[at + 1], vz = after[at + 8] - after[at + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, length = Math.hypot(x, y, z) || 1, to = 84 + face * 50;
    file.setFloat32(to, x / length, true); file.setFloat32(to + 4, y / length, true); file.setFloat32(to + 8, z / length, true);
    for (let k = 0; k < 9; k++) file.setFloat32(to + 12 + k * 4, after[at + k], true);
  }
}

// One file of `surfaces`, cleaned together (it may come out with no triangle at all).
function writeTogether(surfaces: STLSurface[], memoryLimitMB: number): DataView<ArrayBuffer> {
  const group = new THREE.Group();
  const temporary: THREE.BufferGeometry[] = [];
  const generated: STLFaceRange[] = [];
  let faceCount = 0;
  for (const surface of surfaces) {
    const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(surface.positions, 3));
    if (surface.index) geometry.setIndex(new THREE.BufferAttribute(surface.index, 1));
    temporary.push(geometry);
    const matrix = new THREE.Matrix4().fromArray(surface.matrix);
    const count = (geometry.index?.count ?? geometry.getAttribute('position').count) / 3;
    if (surface.generated) generated.push({ start: faceCount, count, ...(surface.reach ? { reach: surface.reach } : {}) });
    faceCount += count;
    // Export only model triangles, excluding outline shells, masks, and handles.
    // Lightweight proxies also leave the live scene and its selection untouched.
    const proxy = new THREE.Mesh(geometry);
    if (matrix.determinant() < 0) {
      // STL has no mirrored-front-face state. Reverse triangle indices so
      // reflected primitives still export an outward-facing solid. Positions
      // stay shared and immutable; STL computes normals from the final faces.
      const positions = geometry.getAttribute('position'), source = geometry.index;
      const corners = source?.count ?? positions.count;
      let wide = !source && positions.count > 65_536;
      if (source) for (let i = 0; i < source.count && !wide; i++) wide = source.getX(i) > 65_535;
      const indices = wide ? new Uint32Array(corners) : new Uint16Array(corners);
      for (let i = 0; i < corners; i += 3) {
        indices[i] = source?.getX(i + 1) ?? i + 1;
        indices[i + 1] = source?.getX(i) ?? i;
        indices[i + 2] = source?.getX(i + 2) ?? i + 2;
      }
      const reversed = new THREE.BufferGeometry().setAttribute('position', positions).setIndex(new THREE.BufferAttribute(indices, 1));
      proxy.geometry = reversed; temporary.push(reversed);
    }
    proxy.matrixAutoUpdate = false;
    proxy.matrix.copy(matrix);
    group.add(proxy);
  }
  group.updateMatrixWorld(true);
  try {
    const data = new STLExporter().parse(group, { binary: true });
    return generated.length ? cleanSDFSTL(data, generated, memoryLimitMB) : data;
  }
  finally { temporary.forEach(geometry => geometry.dispose()); }
}

export function downloadSTL(data: DataView<ArrayBuffer>) {
  const url = URL.createObjectURL(new Blob([data], { type: 'model/stl' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'esper.stl';
  document.body.append(link);
  link.click();
  link.remove();
  // Give the browser time to start consuming the file before releasing it.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** A binary STL's triangles as positions, nine floats each (its normals
 * and attribute words dropped), as Mesh Master takes what export writes. */
export function stlTriangles(data: DataView<ArrayBuffer>): Float32Array {
  if (data.byteLength < 84) throw new Error('The STL is too short to read.');
  const count = data.getUint32(80, true);
  if (84 + count * 50 > data.byteLength) throw new Error('The STL ends before its last triangle.');
  const positions = new Float32Array(count * 9);
  for (let t = 0; t < count; t++) {
    const at = 84 + t * 50 + 12;
    for (let k = 0; k < 9; k++) positions[t * 9 + k] = data.getFloat32(at + k * 4, true);
  }
  return positions;
}

/** A binary STL of triangles given by positions and corners (normals from
 * each triangle's winding), as Export STL writes. */
export function trianglesSTL(positions: Float32Array, index: Uint32Array): DataView<ArrayBuffer> {
  const count = index.length / 3, data = new DataView(new ArrayBuffer(84 + count * 50));
  data.setUint32(80, count, true);
  const p = (i: number, k: number) => positions[index[i] * 3 + k];
  for (let t = 0; t < count; t++) {
    const at = 84 + t * 50, c = t * 3;
    const u = [0, 1, 2].map(k => p(c + 1, k) - p(c, k)), v = [0, 1, 2].map(k => p(c + 2, k) - p(c, k));
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(n[0], n[1], n[2]) || 1;
    for (let k = 0; k < 3; k++) data.setFloat32(at + k * 4, n[k] / l, true);
    for (let corner = 0; corner < 3; corner++)
      for (let k = 0; k < 3; k++) data.setFloat32(at + 12 + corner * 12 + k * 4, p(c + corner, k), true);
  }
  return data;
}
