import type * as THREE from 'three';
import { decodeEsperFile, type ProjectExtras, type ProjectScene } from './project';
import { captureSceneObjects } from './scene-state';
import { CAGE_FILE_LIMIT, newCageMesh, type CageFile } from './cage-record';

// The cage lab's own files (cage/project-file.js), which end in .esper as
// Esper's projects do (docs/cage-in-esper.md, question 7): Open makes a new
// scene holding the cage, and Import adds it to the scene. Both read the file
// whole, and check it, before anything is made (project.ts decodeEsperFile).

/** The name a Cage from a file takes: the one the lab gave it, else the file's own, without its ending. */
export function cageName(file: CageFile, fileName: string): string {
  return (file.name ?? fileName.replace(/\.esper$/i, '')).slice(0, 512) || 'Cage';
}

/** What Import says of an Esper project, which is Open project's. */
const A_PROJECT = 'This is an Esper project: open it with Open project.';

/** Why Import does not read a .esper file of `size` bytes, told before it is read from its first bytes (`head`):
 * an Esper project (its format comes first, project.ts), whatever its size; or larger than a cage file can be. */
export function cageFileRefusal(size: number, head?: Uint8Array | ArrayBuffer): string | null {
  const start = head ? new TextDecoder().decode(head instanceof Uint8Array ? head : new Uint8Array(head)) : '';
  if (/^\s*\{\s*"format"\s*:\s*"esper-project"/.test(start)) return A_PROJECT;
  return size > CAGE_FILE_LIMIT ? 'This cage file exceeds the cage lab\'s 24 MB limit.' : null;
}

/** Import's reading of a .esper file: the cage the lab saved in it, and the name its Cage takes. An Esper project
 * is Open project's. */
export function importedCage(bytes: Uint8Array, fileName: string): { file: CageFile; name: string } {
  const read = decodeEsperFile(bytes);
  if (!('cageFile' in read)) throw new Error(A_PROJECT);
  return { file: read.cageFile, name: cageName(read.cageFile, fileName) };
}

/** Open's document for a cage file: a new scene holding its Cage alone, made as a new Cage is (`material`, in
 * the active shading), at the origin and selected, with the scene's `defaults` as they are. Its extras give no
 * workplane and no Detail, so both stay as they are; nor pictures, nor Matrix's turned pulls, which a new scene
 * has none of. */
export function openedCage(file: CageFile, fileName: string, material: THREE.MeshMatcapMaterial,
  defaults: ProjectScene['defaults']): { scene: ProjectScene; extras: ProjectExtras } {
  const mesh = newCageMesh(file.cage, material, defaults.activeShading);
  mesh.name = cageName(file, fileName);
  const [row] = captureSceneObjects([mesh]);
  return {
    scene: { objects: [row], selected: [row.id], points: null, curvePoints: null, polygonPoints: null, editingPivot: null, defaults },
    extras: { hiddenRule: 1 },
  };
}
