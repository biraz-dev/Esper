import * as THREE from 'three';

/** A file's text in pieces of about `size` bytes, each ending just after a
 * `cut` byte (a line's end, a tag's end), so a piece never splits a line or a
 * tag; a large scan is never held as one string (a string has a limit, and
 * the file is already in memory once as bytes). A line that ends in a
 * backslash (carried on, in an OBJ) is not cut after. */
export function* textChunks(bytes: Uint8Array, cut: number, size = 16 * 1024 * 1024): Generator<string> {
  const decoder = new TextDecoder();
  const carried = (at: number) => cut === 10 && (bytes[at - 1] === 92 || (bytes[at - 1] === 13 && bytes[at - 2] === 92));
  for (let start = 0; start < bytes.length;) {
    let end = Math.min(bytes.length, start + size);
    if (end < bytes.length) {
      let at = bytes.lastIndexOf(cut, end - 1);
      while (at >= start && carried(at)) at = at > start ? bytes.lastIndexOf(cut, at - 1) : -1;
      if (at < start) {
        at = bytes.indexOf(cut, end);
        while (at >= 0 && carried(at)) at = bytes.indexOf(cut, at + 1);
      }
      end = at < 0 ? bytes.length : at + 1;
    }
    yield decoder.decode(bytes.subarray(start, end), { stream: end < bytes.length });
    start = end;
  }
}

/** An imported surface as importSTL gives one: its triangles one after
 * another (nine numbers each), in the file's placement, with flat normals.
 * `what` names the file's kind for the refusal. */
export function importedGeometry(positions: Float32Array, what: string): THREE.BufferGeometry {
  if (!positions.length || !positions.every(Number.isFinite))
    throw new Error(`This ${what} has points too far out for Esper to hold. The file may be damaged: export it again from the program that made it.`);
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}
