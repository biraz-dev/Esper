import * as THREE from 'three';
import { wireDisplay } from './wire-display';

// The GPU display regroups the scene's SDF shapes for every frame (sdf.ts
// sdfPreviewShapes, then sdf-raymarch.ts previewProgram and previewGroup for
// each group): while only the view moves, or a still view refines, the same
// groups come out every time. This keeps the last ones while everything they
// are made from is as it was:
//  - the objects, and their order;
//  - each one's world matrix;
//  - the settings shapes are grouped and drawn by (SCENE_FIELDS: what the
//    mesher's own key reads, progressive-sdf.ts, as the grouping is the
//    mesher's), and whether each is visible;
//  - each one's look (its material, and that material's matcap, colour and
//    edges: previewGroup's material slots);
//  - what the caller adds (`extra`: the selection, say), compared by identity.
// Anything else the groups read (a converted mesh's textures, which arrive
// later) is the caller's to leave out: it then asks for no memo.

/** The settings a model's place in the SDF scene depends on (userData). */
export const SCENE_FIELDS = ['kind', 'parentId', 'instanceSourceId', 'sliceId', 'sliceFirst', 'sdf', 'volume', 'field', 'fieldTargets', 'unbentBy', 'lattice', 'curve', 'radial', 'scatter', 'hidden', 'isolatedOut', 'shading',
  // (A Cage's record and its Detail: its form. While a Cage is in the scene the display keeps no groups, main.ts; kept
  // here all the same.)
  'cage', 'cageDetail',
  // (A worker's copies carry these; scene objects have none.)
  'sdfGroups', 'sdfAssemblies', 'sdfShells'] as const;

export function createPreviewMemo<T>() {
  let objectsKept: THREE.Mesh[] = [], matrices = new Float64Array(0), settings = '', extraKept: readonly unknown[] = [], value: T | undefined, filled = false;
  // Each object's material, its matcap and its edges; its colour beside them.
  let looks: unknown[] = [], colours = new Float64Array(0);
  const row: unknown[] = new Array(SCENE_FIELDS.length + 2);
  return {
    /** `compute()`'s value, or the last one's while nothing it is made from has changed. */
    get(objects: THREE.Mesh[], extra: readonly unknown[], compute: () => T): T {
      const count = objects.length;
      let same = filled && count === objectsKept.length && extra.length === extraKept.length;
      for (let i = 0; same && i < count; i++) same = objects[i] === objectsKept[i];
      for (let i = 0; same && i < extra.length; i++) same = extra[i] === extraKept[i];
      if (matrices.length !== count * 16) { matrices = new Float64Array(count * 16); colours = new Float64Array(count * 3); looks = new Array(count * 3); same = false; }
      let parts = '';
      for (let i = 0; i < count; i++) {
        const object = objects[i], data = object.userData;
        object.updateWorldMatrix(true, false);
        const e = object.matrixWorld.elements;
        for (let j = 0, at = i * 16; j < 16; j++, at++) if (matrices[at] !== e[j]) { matrices[at] = e[j]; same = false; }
        // (Which settings it has, then their values: one left out and one set to null differ.)
        let present = 0;
        for (let k = 0; k < SCENE_FIELDS.length; k++) { const field = data[SCENE_FIELDS[k]]; row[k + 2] = field; if (field !== undefined) present |= 1 << k; }
        row[0] = present; row[1] = object.visible;
        parts += JSON.stringify(row);
        const material = object.material as THREE.Material | THREE.Material[], single = Array.isArray(material) ? null : material as THREE.MeshMatcapMaterial;
        const matcap = single?.matcap ?? null, wire = single ? wireDisplay(single) : null, colour = single?.color;
        if (looks[i * 3] !== material || looks[i * 3 + 1] !== matcap || looks[i * 3 + 2] !== wire) { looks[i * 3] = material; looks[i * 3 + 1] = matcap; looks[i * 3 + 2] = wire; same = false; }
        const r = colour?.r ?? -1, g = colour?.g ?? -1, b = colour?.b ?? -1;
        if (colours[i * 3] !== r || colours[i * 3 + 1] !== g || colours[i * 3 + 2] !== b) { colours[i * 3] = r; colours[i * 3 + 1] = g; colours[i * 3 + 2] = b; same = false; }
      }
      if (parts !== settings) { settings = parts; same = false; }
      if (same) return value as T;
      objectsKept = objects.slice(); extraKept = extra.slice();
      // (Not kept if it throws: the next call computes again.)
      filled = false; value = compute(); filled = true;
      return value;
    },
    /** Forgets what it keeps: the next call computes. */
    clear() { filled = false; value = undefined; objectsKept = []; extraKept = []; looks = []; matrices = new Float64Array(0); settings = ''; },
  };
}

// Everything a frame reads of the groups, as plain values (objects and
// textures by their ids; a material by what the shader is given of it too).
function plain(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof THREE.Mesh || value instanceof THREE.Texture) return `#${value.uuid}`;
  if (value instanceof THREE.Material) { const m = value as THREE.MeshMatcapMaterial; return [`#${m.uuid}`, m.matcap?.uuid, m.color?.r, m.color?.g, m.color?.b]; }
  if (ArrayBuffer.isView(value)) return Array.from(value as unknown as ArrayLike<number>);
  if (value instanceof Set) return [...value].map(plain);
  if (value instanceof THREE.Box3) return [...value.min.toArray(), ...value.max.toArray()];
  if (Array.isArray(value)) return value.map(plain);
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, entry]) => [key, plain(entry)]));
}
/**
 * Where kept groups differ from ones made afresh, in words (null: they are
 * the same, value for value). For the page's own check (main.ts, with
 * ?groups=check in the address, or under the browser tests' say-so): a kept
 * value that has gone stale is said, and the fresh one used.
 */
export function groupsDiffer(kept: unknown, fresh: unknown): string | null {
  const a = JSON.stringify(plain(kept)), b = JSON.stringify(plain(fresh));
  if (a === b) return null;
  let at = 0;
  while (at < a.length && a[at] === b[at]) at++;
  return `at ${at}: kept …${a.slice(Math.max(0, at - 60), at + 60)}… fresh …${b.slice(Math.max(0, at - 60), at + 60)}…`;
}
