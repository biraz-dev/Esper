import * as THREE from 'three';
import { writeSTL, type SolidsWritten, type STLSurface } from './stl';
import { piecesApart, type ShapeCorners } from './solids-apart';
import { joinCorners, type Joined, type JoinPart } from './join-corners';
import { importMeshFile, type MeshFormat } from './mesh-import';
import { repairMesh, type MeshRepairReport } from './mesh-repair';
import type { MeshData, MeshInput } from './mesh-data';

/** `import`: a mesh file's bytes, an STL unless `format` says otherwise.
 * `stl`: Export STL's file of surfaces already gathered (stl.ts stlSurfaces).
 * `apart`: whether the pieces of a form Export STL writes whole lie apart in the file all the same (solids-apart.ts
 * piecesApart), and `join`: a sliced form's part's triangles joined into one surface (join-corners.ts joinCorners),
 * both done here rather than on the page. */
export type MeshTask = { kind: 'import'; bytes: ArrayBuffer; format?: MeshFormat } | { kind: 'repair'; data: MeshInput }
  | { kind: 'stl'; surfaces: STLSurface[]; memoryLimitMB: number } | { kind: 'apart'; pieces: ShapeCorners[][] }
  | { kind: 'join'; parts: JoinPart[]; ownerScale: number };
/** `note`: what an import did to the file's size (a 3MF in centimetres made millimetres). */
export type MeshResult = { data: MeshData; report?: MeshRepairReport; note?: string } | { stl: DataView<ArrayBuffer>; written?: SolidsWritten }
  | { apart: boolean } | { joined: Joined };

// Preserve existing smooth/hard shading on unchanged faces. Caps get geometric
// normals; the lookup uses bounded typed arrays instead of per-face strings.
function preserveNormals(input: MeshInput, positions: Float32Array, normals: Float32Array) {
  const source = input.normals;
  if (!source || source.length !== input.positions.length) return;
  const faces = Math.floor((input.index?.length ?? input.positions.length / 3) / 3);
  const vertex = (face: number, corner: number) => input.index?.[face * 3 + corner] ?? face * 3 + corner;
  let smooth = false;
  for (let face = 0; face < faces && !smooth; face++) for (let axis = 0; axis < 3; axis++) {
    if (source[vertex(face, 0) * 3 + axis] !== source[vertex(face, 1) * 3 + axis] ||
        source[vertex(face, 0) * 3 + axis] !== source[vertex(face, 2) * 3 + axis]) { smooth = true; break; }
  }
  if (!smooth) return;
  let capacity = 1; while (capacity < faces * 2) capacity *= 2;
  const heads = new Int32Array(capacity).fill(-1), next = new Int32Array(faces);
  const bits = new Uint32Array(input.positions.buffer, input.positions.byteOffset, input.positions.length);
  const outputBits = new Uint32Array(positions.buffer, positions.byteOffset, positions.length);
  function pointHash(points: Float32Array, values: Uint32Array, index: number) {
    let hash = 2166136261;
    for (let axis = 0; axis < 3; axis++) hash = Math.imul(hash ^ (points[index * 3 + axis] === 0 ? 0 : values[index * 3 + axis]), 16777619);
    return hash >>> 0;
  }
  function faceHash(points: Float32Array, values: Uint32Array, a: number, b: number, c: number) {
    let x = pointHash(points, values, a), y = pointHash(points, values, b), z = pointHash(points, values, c);
    if (x > y) [x, y] = [y, x]; if (y > z) [y, z] = [z, y]; if (x > y) [x, y] = [y, x];
    return Math.imul(Math.imul(x ^ y, 16777619) ^ z, 16777619) & (capacity - 1);
  }
  for (let face = 0; face < faces; face++) {
    const bucket = faceHash(input.positions, bits, vertex(face, 0), vertex(face, 1), vertex(face, 2));
    next[face] = heads[bucket]; heads[bucket] = face;
  }
  function matchingVertex(output: number, a: number, b: number, c: number) {
    for (const candidate of [a, b, c]) if ([0, 1, 2].every(axis => positions[output * 3 + axis] === input.positions[candidate * 3 + axis])) return candidate;
    return -1;
  }
  for (let face = 0; face < positions.length / 9; face++) {
    const first = face * 3, bucket = faceHash(positions, outputBits, first, first + 1, first + 2);
    for (let candidate = heads[bucket]; candidate !== -1; candidate = next[candidate]) {
      const a = vertex(candidate, 0), b = vertex(candidate, 1), c = vertex(candidate, 2);
      const matched = [matchingVertex(first, a, b, c), matchingVertex(first + 1, a, b, c), matchingVertex(first + 2, a, b, c)];
      if (matched.some(index => index < 0)) continue;
      for (let corner = 0; corner < 3; corner++) {
        const from = matched[corner] * 3, to = (first + corner) * 3;
        const x = source[from], y = source[from + 1], z = source[from + 2], length = Math.hypot(x, y, z);
        if (!Number.isFinite(length) || length < 1e-20) continue;
        const sign = x * normals[to] + y * normals[to + 1] + z * normals[to + 2] < 0 ? -1 : 1;
        normals.set([x * sign, y * sign, z * sign], to);
      }
      break;
    }
  }
}

// Shared by the CPU worker and the explicitly reported compatibility fallback.
export function executeMeshTask(task: MeshTask): MeshResult {
  if (task.kind === 'apart') return { apart: piecesApart(task.pieces) };
  if (task.kind === 'join') return { joined: joinCorners(task.parts, task.ownerScale) };
  if (task.kind === 'stl') {
    // (What the writer tells of a Slice's solids, where it wrote any.)
    const written: SolidsWritten = {}, stl = writeSTL(task.surfaces, task.memoryLimitMB, written);
    return written.order ? { stl, written } : { stl };
  }
  let geometry: THREE.BufferGeometry, report: MeshRepairReport | undefined, note: string | undefined;
  if (task.kind === 'import') ({ geometry, note } = importMeshFile(task.format ?? 'stl', task.bytes));
  else {
    const repaired = repairMesh(task.data); report = repaired.report;
    geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(repaired.positions, 3));
    geometry.computeVertexNormals();
    preserveNormals(task.data, repaired.positions, geometry.getAttribute('normal').array as Float32Array);
  }
  try {
    const positions = geometry.getAttribute('position').array as Float32Array;
    const normals = geometry.getAttribute('normal').array as Float32Array;
    const data: MeshData = { positions, normals };
    if (positions.length) {
      geometry.computeBoundingBox(); geometry.computeBoundingSphere();
      const box = geometry.boundingBox!, sphere = geometry.boundingSphere!;
      data.bounds = [...box.min.toArray(), ...box.max.toArray()];
      data.sphere = [...sphere.center.toArray(), sphere.radius];
    }
    return note ? { data, report, note } : { data, report };
  } finally { geometry.dispose(); }
}
