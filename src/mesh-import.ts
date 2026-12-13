import type * as THREE from 'three';
import { importSTL, stlRefusal } from './stl';
import { importOBJ, objRefusal } from './obj';
import { import3MF, threeMFRefusal } from './three-mf';

/** The mesh files Import takes: all three become the same imported mesh,
 * its surface only. */
export type MeshFormat = 'stl' | 'obj' | '3mf';
/** The kind of mesh file `name` is, by its ending; anything else is read as an STL, as before. */
export function meshFormat(name: string): MeshFormat {
  const ending = /\.([^.]+)$/.exec(name)?.[1].toLowerCase();
  return ending === 'obj' ? 'obj' : ending === '3mf' ? '3mf' : 'stl';
}
/** A file's name without its mesh ending, for the Scene list. */
export function meshFileName(name: string): string {
  return name.replace(/\.(stl|obj|3mf)$/i, '');
}
/** Why a mesh file of `size` bytes is not imported, or null: told from its
 * size and its first 84 bytes (`head`), before the rest of it is read. */
export function meshFileRefusal(format: MeshFormat, size: number, head: ArrayBuffer): string | null {
  return format === 'obj' ? objRefusal(size) : format === '3mf' ? threeMFRefusal(size) : stlRefusal(size, head);
}
/** A mesh file's surface (importSTL's, importOBJ's, import3MF's), and what
 * was done to its size, if anything. */
export function importMeshFile(format: MeshFormat, bytes: ArrayBuffer): { geometry: THREE.BufferGeometry; note?: string } {
  if (format === 'obj') return { geometry: importOBJ(bytes) };
  if (format === '3mf') return import3MF(bytes);
  return { geometry: importSTL(bytes) };
}
