import type * as THREE from 'three';
import { importedGeometry, textChunks } from './mesh-import-shared';
import { tooManyTriangles, VOLUME_TRIANGLE_LIMIT } from './volume-types';

/** An OBJ holds more than a binary STL for the same triangles (its texture
 * and normal lines), so it is allowed twice an STL's size. */
export const OBJ_FILE_LIMIT = 256 * 1024 * 1024;
const megabytes = (bytes: number) => Math.ceil(bytes / 1024 ** 2).toLocaleString('en-GB');
const count = (value: number) => value.toLocaleString('en-GB');
const DAMAGED = 'The file may be damaged: export it again from the program that made it.';

/** Why an OBJ of `size` bytes is not imported, or null: told from its size alone. */
export function objRefusal(size: number): string | null {
  return size > OBJ_FILE_LIMIT ? `This OBJ is ${megabytes(size)} MB; Esper takes OBJ files up to ${megabytes(OBJ_FILE_LIMIT)} MB. ` +
    'Decimate it to about two million triangles (in ZBrush: Decimation Master), or export it again without textures.' : null;
}

/** A growable typed array's backing, doubled as it fills. */
function grown<T extends Float32Array | Int32Array>(array: T, needed: number): T {
  if (needed <= array.length) return array;
  const next = new (array.constructor as new (length: number) => T)(Math.max(needed, array.length * 2));
  next.set(array); return next;
}

/** An OBJ's surface as an STL's is imported: its points (`v`) and faces
 * (`f`), polygons cut into triangles as a fan from their first corner, every
 * object and group in one mesh, in the file's own numbers. Everything else
 * (texture and normal lines, materials, colours, smoothing groups, curves) is
 * left out. A damaged file is refused, saying where. */
export function importOBJ(bytes: ArrayBuffer): THREE.BufferGeometry {
  const refusal = objRefusal(bytes.byteLength);
  if (refusal) throw new Error(refusal);
  let points = new Float32Array(3 * 1024), pointCount = 0;
  let corners = new Int32Array(3 * 1024), triangles = 0;
  let line = 0, lines = 0;
  const face: number[] = [];
  for (const chunk of textChunks(new Uint8Array(bytes), 10)) {
    const rows = chunk.split('\n');
    if (rows[rows.length - 1] === '') rows.pop();
    for (let r = 0; r < rows.length; r++) {
      line = ++lines;
      let text = rows[r];
      // A backslash at a line's end carries it on to the next.
      while (/\\\r?$/.test(text) && r + 1 < rows.length) { text = text.replace(/\\\r?$/, ' ') + rows[++r]; lines++; }
      text = text.trimStart();
      const kind = text.charCodeAt(0), next = text.charCodeAt(1);
      // Only `v` and `f` followed by a space or tab; `vt`, `vn`, `vp` and the rest are not read.
      if ((kind !== 118 && kind !== 102) || (next !== 32 && next !== 9)) continue;
      const parts = text.slice(2).trim().split(/\s+/);
      if (kind === 118) {
        // A point: x y z, perhaps with a weight or a colour after; those are left out.
        const x = Number(parts[0]), y = Number(parts[1]), z = Number(parts[2]);
        if (parts.length < 3 || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z))
          throw new Error(`This OBJ's line ${count(line)} gives a point that is not three numbers. ${DAMAGED}`);
        points = grown(points, (pointCount + 1) * 3);
        points[pointCount * 3] = x; points[pointCount * 3 + 1] = y; points[pointCount * 3 + 2] = z;
        pointCount++;
        continue;
      }
      face.length = 0;
      for (const part of parts) {
        if (!part) continue;
        // A corner is `point`, `point/texture`, `point//normal` or `point/texture/normal`; only the point is read.
        const slash = part.indexOf('/'), written = slash < 0 ? part : part.slice(0, slash), index = Number(written);
        if (!Number.isInteger(index) || index === 0)
          throw new Error(`This OBJ's face on line ${count(line)} has a corner that is not a point's number ("${part.slice(0, 40)}"). ${DAMAGED}`);
        // Counted from the first point, or back from the last point before this face when negative.
        const point = index > 0 ? index - 1 : pointCount + index;
        if (point < 0 || point >= pointCount)
          throw new Error(`This OBJ's face on line ${count(line)} uses point ${count(index)}, but only ${count(pointCount)} point${pointCount === 1 ? '' : 's'} come before it. ${DAMAGED}`);
        face.push(point);
      }
      if (face.length < 3)
        throw new Error(`This OBJ's face on line ${count(line)} has ${count(face.length)} corner${face.length === 1 ? '' : 's'}; a face needs at least three. ${DAMAGED}`);
      if (triangles + face.length - 2 > VOLUME_TRIANGLE_LIMIT) throw new Error(tooManyTriangles('This OBJ', VOLUME_TRIANGLE_LIMIT, 'Esper', true));
      corners = grown(corners, (triangles + face.length - 2) * 3);
      for (let k = 1; k + 1 < face.length; k++, triangles++) {
        corners[triangles * 3] = face[0]; corners[triangles * 3 + 1] = face[k]; corners[triangles * 3 + 2] = face[k + 1];
      }
    }
  }
  if (!triangles) throw new Error(`This OBJ has no faces${pointCount ? `, only ${count(pointCount)} point${pointCount === 1 ? '' : 's'}` : ''}: Esper takes a surface made of faces.`);
  const positions = new Float32Array(triangles * 9);
  for (let i = 0; i < triangles * 3; i++) positions.set(points.subarray(corners[i] * 3, corners[i] * 3 + 3), i * 3);
  return importedGeometry(positions, 'OBJ');
}
