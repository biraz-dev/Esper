// The triangles of a sliced form's part, joined into one surface for the writer
// (export-selection.ts meshExportSDFs, joinedInto): the owner's own and the
// other shapes' of the same solid, brought into the owner's space, their corners
// shared as each part shared them. The work is the same on the page and in the
// mesh worker, where Export STL has it done (mesh-worker-client.ts join): joined
// on the page, the pieces of a ball sliced at Detail 4 and moved a hair apart
// held the page up to a second.

import * as THREE from 'three';

/** How far a corner brought through another frame is joined to one already there (see joinCorners): two to the power
 * of the largest coordinate's exponent less this, sixteen times the reach of the writer's weld (rust/src/stl.rs). */
const SNAP = 18;

/** An attribute's numbers, to be read as three.js reads them: its array (an interleaved one's, with its `stride` and
 * the `offset` of the attribute's first number), its numbers a corner and whether they are normalized. */
export type AttributeNumbers = { array: THREE.TypedArray; itemSize: number; normalized: boolean; stride?: number; offset?: number };
/** A shape's triangles to be joined: its corners, turns and index (copies, handed on whole), the matrix that places it
 * in the world, and the one that brings it into the owner's space (none where it stands where the owner stands). */
export type JoinPart = { position: AttributeNumbers; normal?: AttributeNumbers; index?: AttributeNumbers; world: number[]; to: number[] | null };
/** The joined surface: its corners, turns and index, and its bounding sphere (centre, then radius) as three.js's
 * computeBoundingSphere makes it. */
export type Joined = { positions: Float32Array; normals: Float32Array; index: Uint32Array; sphere: number[] };

/** `attribute`'s numbers, copied (`copies`: arrays copied already, as the corners and turns of the mesher's own
 * share one), to be handed on whole. */
export function numbersOf(attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, copies: Map<THREE.TypedArray, THREE.TypedArray>): AttributeNumbers {
  const once = (array: THREE.TypedArray) => { let copy = copies.get(array); if (!copy) copies.set(array, copy = array.slice()); return copy; };
  if (attribute instanceof THREE.InterleavedBufferAttribute) {
    return { array: once(attribute.data.array), itemSize: attribute.itemSize, normalized: attribute.normalized, stride: attribute.data.stride, offset: attribute.offset };
  }
  return { array: once(attribute.array), itemSize: attribute.itemSize, normalized: attribute.normalized };
}
function attributeFrom({ array, itemSize, normalized, stride, offset }: AttributeNumbers): THREE.BufferAttribute | THREE.InterleavedBufferAttribute {
  return stride === undefined ? new THREE.BufferAttribute(array, itemSize, normalized)
    : new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(array, stride), itemSize, offset ?? 0, normalized);
}

/** An attribute's corners as three.js reads them (getX, getY, getZ): the array they stand in, corner i's three numbers
 * from i × `stride` + `offset` on. The attribute's own array where it holds them as they are read (alone, or beside
 * other numbers: the mesher's corners and turns share one), not a copy; any other read into one of three a corner. */
export function cornersIn(attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): { array: Float32Array | Float64Array; stride: number; offset: number; count: number } {
  if (!attribute.normalized) {
    if (attribute instanceof THREE.BufferAttribute && attribute.array instanceof Float32Array) return { array: attribute.array, stride: attribute.itemSize, offset: 0, count: attribute.count };
    if (attribute instanceof THREE.InterleavedBufferAttribute && attribute.data.array instanceof Float32Array) {
      return { array: attribute.data.array, stride: attribute.data.stride, offset: attribute.offset, count: attribute.count };
    }
  }
  const array = new Float64Array(attribute.count * 3);
  for (let i = 0; i < attribute.count; i++) { array[i * 3] = attribute.getX(i); array[i * 3 + 1] = attribute.getY(i); array[i * 3 + 2] = attribute.getZ(i); }
  return { array, stride: 3, offset: 0, count: attribute.count };
}
/** Corners read in (cornersIn) as an array of their own, three numbers a corner: one read into already, or a copy. */
export function packed({ array, stride, offset, count }: ReturnType<typeof cornersIn>): Float32Array | Float64Array {
  if (array instanceof Float64Array) return array;
  if (stride === 3 && !offset) return array.slice(0, count * 3);
  const corners = new Float32Array(count * 3);
  for (let i = 0, at = offset; i < count; i++, at += stride) { corners[i * 3] = array[at]; corners[i * 3 + 1] = array[at + 1]; corners[i * 3 + 2] = array[at + 2]; }
  return corners;
}
/** Corners read in (cornersIn) copied into `to` from corner `start` on, three numbers a corner. */
function copyCorners({ array, stride, offset, count }: ReturnType<typeof cornersIn>, to: Float32Array, start: number) {
  if (stride === 3 && !offset) { to.set(array.subarray(0, count * 3), start * 3); return; }
  for (let i = 0, at = offset, into = start * 3; i < count; i++, at += stride, into += 3) { to[into] = array[at]; to[into + 1] = array[at + 1]; to[into + 2] = array[at + 2]; }
}

/**
 * The owner's triangles with other shapes' of the same solid (`parts`, the owner's own first where it has any) brought
 * into the owner's space (`ownerScale`: its matrix's largest scale): one surface, its corners shared as each part
 * shared them (the writer's clean-up keeps shared corners together). Shapes standing exactly where the owner stands are
 * taken as they are. A shape standing elsewhere (a copy a hair away, or another shape) has its corners brought through
 * two frames, which can leave a corner the mesher shared with the owner's surface a few units in the last place away
 * from the owner's own (3e-5 mm on a 120 mm form, bent by a Field): more than the writer welds within (two units in the
 * last place of a solid's largest coordinate), and the seam stayed open. Such a corner takes the very corner already
 * here that lies within `SNAP` of it, sixteen times the writer's weld.
 * (A shape taken as it is is copied whole, and only the corners a corner brought through another frame could take are
 * kept to be found, in arrays rather than a Map keyed by strings: the same surface, to the bit, in a tenth of the time.)
 */
export function joinCorners(given: readonly JoinPart[], ownerScale: number): Joined {
  const parts = given.map(part => ({ position: attributeFrom(part.position), normal: part.normal && attributeFrom(part.normal),
    index: part.index && attributeFrom(part.index), world: new THREE.Matrix4().fromArray(part.world), to: part.to && new THREE.Matrix4().fromArray(part.to) }));
  const corners = parts.reduce((sum, part) => sum + part.position.count, 0);
  const indices = parts.reduce((sum, part) => sum + (part.index?.count ?? part.position.count), 0);
  const positions = new Float32Array(corners * 3), normals = new Float32Array(corners * 3), index = new Uint32Array(indices);
  const point = new THREE.Vector3(), normal = new THREE.Vector3();
  // The reach of a snap, in the owner's space: SNAP of the largest coordinate in the world, by the owner's largest scale.
  // (None where every shape stands where the owner stands: nothing goes through another frame.)
  let largest = 0;
  if (parts.some(part => part.to)) for (const part of parts) {
    // (Each corner in the world as three.js's applyMatrix4 places it, to the last bit.)
    const { array, stride, offset, count } = cornersIn(part.position), e = part.world.elements;
    for (let v = 0, at = offset; v < count; v++, at += stride) {
      const x = array[at], y = array[at + 1], z = array[at + 2], w = 1 / (e[3] * x + e[7] * y + e[11] * z + e[15]);
      largest = Math.max(largest, Math.abs((e[0] * x + e[4] * y + e[8] * z + e[12]) * w), Math.abs((e[1] * x + e[5] * y + e[9] * z + e[13]) * w),
        Math.abs((e[2] * x + e[6] * y + e[10] * z + e[14]) * w));
    }
  }
  const reach = largest > 0 ? 2 ** (Math.floor(Math.log2(largest)) - SNAP) / ownerScale : 0;
  // The parts taken as they are, copied whole.
  const starts: number[] = [];
  for (const [p, part] of parts.entries()) {
    starts.push(p ? starts[p - 1] + parts[p - 1].position.count : 0);
    if (!part.to) copyCorners(cornersIn(part.position), positions, starts[p]);
  }
  // Where the corners brought through another frame land before they are joined: a corner a snap can take lies within the
  // reach of one (twice the reach, however its distance rounds). Corners further off are never taken, and are not kept.
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  if (reach > 0) for (const { position, to } of parts) {
    if (to) for (let v = 0; v < position.count; v++) {
      point.fromBufferAttribute(position, v).applyMatrix4(to);
      // (A corner that is no number takes none.)
      if (point.x < low[0]) low[0] = point.x; if (point.x > high[0]) high[0] = point.x;
      if (point.y < low[1]) low[1] = point.y; if (point.y > high[1]) high[1] = point.y;
      if (point.z < low[2]) low[2] = point.z; if (point.z > high[2]) high[2] = point.z;
    }
  }
  for (let axis = 0; axis < 3; axis++) { low[axis] -= 2 * reach; high[axis] += 2 * reach; }
  const takeable = (corner: number) => {
    const x = positions[corner * 3], y = positions[corner * 3 + 1], z = positions[corner * 3 + 2];
    return x >= low[0] && x <= high[0] && y >= low[1] && y <= high[1] && z >= low[2] && z <= high[2];
  };
  let kept = 0;
  if (reach > 0) for (const [p, { position, to }] of parts.entries()) {
    if (to) kept += position.count; else for (let v = 0; v < position.count; v++) if (takeable(starts[p] + v)) kept++;
  }
  // The corners kept, in cells of the reach: a cell's corners in the order they were placed (as a Map of lists, keyed
  // by the cell, holds them), chained in their slot of the table, each with its cell.
  let size = 16; while (size < kept * 2) size *= 2;
  const heads = new Int32Array(size).fill(-1), tails = new Int32Array(size), chained = new Int32Array(kept), next = new Int32Array(kept);
  const cells = new Float64Array(kept * 3);
  const cell = (value: number) => Math.floor(value / reach);
  const slot = (cx: number, cy: number, cz: number) => (Math.imul(cx, 73856093) ^ Math.imul(cy, 19349663) ^ Math.imul(cz, 83492791)) & (size - 1);
  let placed = 0;
  const place = (corner: number) => {
    const cx = cell(positions[corner * 3]), cy = cell(positions[corner * 3 + 1]), cz = cell(positions[corner * 3 + 2]), h = slot(cx, cy, cz);
    chained[placed] = corner; next[placed] = -1; cells[placed * 3] = cx; cells[placed * 3 + 1] = cy; cells[placed * 3 + 2] = cz;
    if (heads[h] < 0) heads[h] = placed; else next[tails[h]] = placed;
    tails[h] = placed++;
  };
  const snapped = (x: number, y: number, z: number) => {
    let best = -1, nearest = reach;
    const cx = cell(x), cy = cell(y), cz = cell(z);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const tx = cx + dx, ty = cy + dy, tz = cz + dz;
      for (let e = heads[slot(tx, ty, tz)]; e >= 0; e = next[e]) {
        if (cells[e * 3] !== tx || cells[e * 3 + 1] !== ty || cells[e * 3 + 2] !== tz) continue;
        const corner = chained[e], far = Math.hypot(positions[corner * 3] - x, positions[corner * 3 + 1] - y, positions[corner * 3 + 2] - z);
        if (far <= nearest) { nearest = far; best = corner; }
      }
    }
    return best;
  };
  let at = 0;
  for (const [p, { position, normal: turned, index: given, to }] of parts.entries()) {
    const first = starts[p], facing = to && new THREE.Matrix3().getNormalMatrix(to), mirrored = !!to && to.determinant() < 0;
    if (!to) { if (reach > 0) for (let v = 0; v < position.count; v++) if (takeable(first + v)) place(first + v); }
    else for (let v = 0; v < position.count; v++) {
      point.fromBufferAttribute(position, v).applyMatrix4(to);
      const twin = reach > 0 ? snapped(point.x, point.y, point.z) : -1, c = (first + v) * 3;
      if (twin < 0) { positions[c] = point.x; positions[c + 1] = point.y; positions[c + 2] = point.z; }
      else { positions[c] = positions[twin * 3]; positions[c + 1] = positions[twin * 3 + 1]; positions[c + 2] = positions[twin * 3 + 2]; }
      if (reach > 0) place(first + v);
    }
    if (turned) {
      if (!facing && turned.count >= position.count) copyCorners({ ...cornersIn(turned), count: position.count }, normals, first);
      else for (let v = 0; v < position.count; v++) {
        normal.fromBufferAttribute(turned, v); if (facing) normal.applyMatrix3(facing).normalize();
        normals[(first + v) * 3] = normal.x; normals[(first + v) * 3 + 1] = normal.y; normals[(first + v) * 3 + 2] = normal.z;
      }
    }
    const n = given?.count ?? position.count;
    for (let i = 0; i < n; i++) {
      // (A mirroring between the two turns each triangle over: two of its corners swapped keep it facing out.)
      const corner = mirrored && i % 3 ? i + (i % 3 === 1 ? 1 : -1) : i;
      index[at++] = first + (given ? given.getX(corner) : corner);
    }
  }
  const surface = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(positions, 3));
  surface.computeBoundingSphere();
  const { center, radius } = surface.boundingSphere!;
  return { positions, normals, index, sphere: [center.x, center.y, center.z, radius] };
}
