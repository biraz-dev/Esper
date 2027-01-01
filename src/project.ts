import type { MatrixPins } from './matrix-pins';
import * as THREE from 'three';
import type { ScatterData } from './scatter';
import type { CylinderParameters } from './cylinder';
import type { LatticeData } from './modifier-objects';
import type { CurveData } from './curve-geometry';
import type { FieldData } from './field';
import type { RadialData } from './radial';
import type { PivotData } from './pivot';
import type { SDFParameters, SDFMeshing } from './sdf';
import type { SDFPanelSettings, SDFShellSettings } from './sdf-scope';
import type { VolumeSettings } from './volume-types';
import type { MeshRepairReport } from './mesh-repair';
import { decodeProjectFile, validateProjectDocument } from './geometry-core';
import type { WireOverlay } from './wire-display';
import type { ImagesExtras } from './image-boards';
import type { CeramicSettings } from './ceramic';
import type { GridShapeKind } from './grid-shape';
import type { CageFile, CageRecord } from './cage-record';
import type { CageDetailId } from './volume-quality';

export type ProjectKind = 'sphere' | 'cube' | 'cylinder' | 'suzanne' | 'null' | 'stl' | 'lattice' | 'symmetry'
  | 'curve' | 'circle' | 'radial' | 'field' | 'scatter' | 'instance' | 'sdf-sphere' | 'sdf-cube' | 'sdf-cone' | 'sdf-cylinder' | 'sdf-torus' | 'sdf-polygon' | GridShapeKind;
export type ProjectShading = 'white' | 'chrome' | 'gold' | 'redClay' | 'greenClay' | 'normals' | 'silhouette' | 'ceramic';
export type ProjectObjectSnapshot = {
  id: string; parentId: string | null; name: string; kind: ProjectKind; shading: ProjectShading; hidden: boolean; isolatedOut: boolean;
  /** A ceramic surface's settings (shading 'ceramic' only; ceramic.ts). */
  ceramic?: CeramicSettings;
  /** Hidden before an isolation showed it: Exit Isolate hides it again (object-visibility.ts). */
  shownByIsolation?: true;
  /** Edges alone; `wireframeOn`: edges over the shaded or flat surface (wire-display.ts). */
  wireframe: boolean; wireframeOn?: WireOverlay;
  matrix: THREE.Matrix4Tuple; matrixAutoUpdate: boolean; geometry: THREE.BufferGeometry;
  position: THREE.Vector3Tuple; rotation: THREE.QuaternionTuple; scale: THREE.Vector3Tuple;
  displayScale: THREE.Vector3Tuple | null; cylinder: CylinderParameters | null; lattice: LatticeData | null;
  symmetrySize: number | undefined; curve: CurveData | null; radial: RadialData | null; pivot: PivotData | null;
  field: FieldData | null; fieldTargets: string[] | null; sdf: SDFParameters | SDFShellSettings | SDFPanelSettings | null; volume: VolumeSettings | null;
  instanceSourceId?: string;
  /** On what was drawn on a bent form, a cutter or a shape: the Fields and Lattices that had bent the form by then, which
   * leave it where it was drawn (main-tools.ts, sdf-deformation.ts bentBy). */
  unbentBy?: string[];
  /** A Slice's mark: the same on each of its pieces, which never blend with each other (main-tools.ts, sdf-scope.ts). */
  sliceId?: string;
  /** On the piece of a Slice that was there before it: its pieces stand in the fold where it stands (sdf-scope.ts). */
  sliceFirst?: true;
  /** On the group a bake hid its originals in (main-bake.ts stowForm): a cut is not refused for what it holds (main-tools.ts). */
  bakeOriginals?: true;
  scatter?: ScatterData;
  /** A Cage's model, the cage lab's, kept whole (a Cage's only; cage-record.ts). */
  cage?: CageRecord;
  /** A Cage's Detail, beside its record (volume-quality.ts CAGE_DETAIL_LEVELS): none for Balanced. */
  cageDetail?: CageDetailId;
  repair?: { originalGeometry: THREE.BufferGeometry; report: MeshRepairReport };
};
export type ProjectScene = {
  objects: ProjectObjectSnapshot[]; selected: string[];
  points: { id: string; indices: number[]; weights: number[] } | null;
  curvePoints: { id: string; keys: string[]; weights: number[] } | null;
  polygonPoints: { id: string; keys: string[]; weights: number[] } | null;
  editingPivot: string | null;
  /** `activeCeramic`: the ceramic new models take while the active shading is 'ceramic' (absent in older files). */
  defaults: { activeShading: ProjectShading; activeCeramic?: CeramicSettings; defaultWireframe: boolean; defaultWireframeOn?: WireOverlay; spawnScale: number };
};
export type ProjectExtras = {
  workplane?: { position: THREE.Vector3Tuple; orientation: THREE.QuaternionTuple };
  meshing?: SDFMeshing;
  /** Reference images and the mood board's pictures (image-boards.ts). */
  images?: ImagesExtras;
  /** 1: hidden cutters take no part (as every save writes now). A file
   * without it is from when a hidden cutter still cut: opened, its hidden
   * cutters are shown, so that the scene looks as it did (decodeProject). */
  hiddenRule?: 1;
  /** Matrix's pulls the user has turned (matrix-pins.ts). */
  matrix?: MatrixPins;
};

// A mesh of the most triangles an import takes (two million, each corner its
// own vertex) is 36 million floats, positions and normals, and 192 million
// characters of a project's text. The same limits are in rust/src/project.rs.
export const PROJECT_FILE_LIMIT = 256 * 1024 * 1024;
export const PROJECT_FLOAT_LIMIT = 36_000_000;
const OBJECT_LIMIT = 10_000, FLOAT_LIMIT = PROJECT_FLOAT_LIMIT;
type RecordValue = Record<string, unknown>;
function fail(field: string): never { throw new Error(`Invalid Esper project: ${field}.`); }
function record(value: unknown, label: string): RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : fail(label);
}
function list(value: unknown, label: string, max = OBJECT_LIMIT): unknown[] {
  return Array.isArray(value) && value.length <= max ? value : fail(label);
}
function number(value: unknown, label: string, min = -1e30, max = 1e30): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : fail(label);
}
function integer(value: unknown, label: string, min: number, max: number): number {
  const result = number(value, label, min, max); return Number.isInteger(result) ? result : fail(label);
}
type GeometryData = { positions: string; normals: string; index: string | null; groups: { start: number; count: number; materialIndex: number }[] };
// Each geometry's data, and its JSON as a project holds it: a project's text
// joins them rather than writing their megabytes out again on every save.
// `blob`: that JSON as a Blob, once a snapshot has needed it (geometryPart),
// or `slicing` while one is made ahead (prepareProjectSnapshot).
const geometryCache = new WeakMap<THREE.BufferGeometry, {
  positions: THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
  normals: THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
  index: THREE.BufferAttribute | null; key: string; data: GeometryData; json: string; blob?: Blob; slicing?: Promise<unknown>;
}>();
function base64(data: Float32Array | Uint32Array): string {
  const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  // The browser's own encoder where it has one (the same text, some fifty
  // times faster: 12 rather than 680 ms for a 300k-triangle import's mesh).
  const native = (bytes as Uint8Array & { toBase64?: () => string }).toBase64;
  if (typeof native === 'function') return native.call(bytes);
  // Complete groups of three bytes concatenate without interior padding.
  // Encode each bounded chunk instead of retaining a full binary string too.
  const chunks: string[] = [], chunkBytes = 8190;
  for (let i = 0; i < bytes.length; i += chunkBytes) chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + chunkBytes))));
  return chunks.join('');
}
function materialGroups(value: unknown, count: number): GeometryData['groups'] {
  return list(value, 'material groups', 1024).map(group => {
    const row = record(group, 'material group'), start = integer(row.start, 'group start', 0, count);
    return { start, count: integer(row.count, 'group count', 0, count - start),
      materialIndex: integer(row.materialIndex, 'group material', 0, 1023) };
  });
}
/** A geometry's JSON as a project holds it (JSON.stringify of geometryData). */
function geometryJSON(geometry: THREE.BufferGeometry): string {
  geometryData(geometry);
  return geometryCache.get(geometry)!.json;
}
function geometryData(geometry: THREE.BufferGeometry): GeometryData {
  const positions = geometry.getAttribute('position'), normals = geometry.getAttribute('normal');
  if (!positions || !normals || positions.itemSize !== 3 || normals.itemSize !== 3 || normals.count !== positions.count || positions.count * 6 > FLOAT_LIMIT) fail('geometry attributes');
  const index = geometry.index, count = index?.array.length ?? positions.count;
  if (index && (index.itemSize !== 1 || count > FLOAT_LIMIT) || count % 3) fail('triangle indices');
  const groups = materialGroups(geometry.groups.map(group => ({ ...group, materialIndex: group.materialIndex ?? 0 })), count);
  const version = (attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) => attribute instanceof THREE.InterleavedBufferAttribute ? attribute.data.version : attribute.version;
  const key = `${version(positions)}:${version(normals)}:${geometry.index?.version}:${JSON.stringify(geometry.groups)}`;
  const cached = geometryCache.get(geometry);
  if (cached?.key === key && cached.positions === positions && cached.normals === normals && cached.index === geometry.index) return cached.data;
  // Reject invalid indices before copying the larger position/normal buffers.
  // Uint32 conversion must not truncate fractions or wrap invalid references.
  if (index) for (const value of index.array) {
    if (!Number.isInteger(value) || value < 0 || value >= positions.count) fail('triangle indices');
  }
  // Plain float attributes (an import's) are encoded as they are, once found
  // finite: the same bytes as copied out one component at a time, as others
  // (interleaved, or of other types) still are.
  const plain = (attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) =>
    attribute instanceof THREE.BufferAttribute && attribute.array instanceof Float32Array && attribute.array.length === attribute.count * 3 ? attribute.array : null;
  let position = plain(positions), normal = plain(normals);
  if (position && normal) {
    // Finite exactly when their sum is: no more than FLOAT_LIMIT Float32
    // values, finite, can overflow a double's sum.
    let sum = 0;
    for (const values of [position, normal]) for (let i = 0; i < values.length; i++) sum += values[i];
    if (!Number.isFinite(sum)) fail('nonfinite geometry');
  } else {
    position = new Float32Array(positions.count * 3); normal = new Float32Array(position.length);
    for (let i = 0; i < positions.count; i++) for (let axis = 0; axis < 3; axis++) {
      const p = positions.getComponent(i, axis), n = normals.getComponent(i, axis);
      if (!Number.isFinite(p) || !Number.isFinite(n) || !Number.isFinite(Math.fround(p)) || !Number.isFinite(Math.fround(n))) fail('nonfinite geometry');
      position[i * 3 + axis] = p; normal[i * 3 + axis] = n;
    }
  }
  const indices = index ? Uint32Array.from(index.array) : null;
  const data = { positions: base64(position), normals: base64(normal), index: indices ? base64(indices) : null,
    groups };
  geometryCache.set(geometry, { positions, normals, index: geometry.index, key, data, json: dataJSON(data) }); return data;
}
/** JSON.stringify(data)'s text, joined by hand: base64 has no character JSON
 * escapes, so each string is itself in quotes, and stringify's scan of
 * megabytes of it for escapes (110 ms for a 300k-triangle mesh) is not
 * needed. */
function dataJSON(data: GeometryData): string {
  const quoted = (text: string | null) => text === null ? 'null' : `"${text}"`;
  return `{"positions":${quoted(data.positions)},"normals":${quoted(data.normals)},"index":${quoted(data.index)},"groups":${JSON.stringify(data.groups)}}`;
}
/** dataJSON's text in pieces, none joined to another: read whole, a long
 * one would be written out flat and kept so. */
const dataPieces = ({ positions, normals, index, groups }: GeometryData) =>
  ['{"positions":"', positions, '","normals":"', normals, '","index":', ...(index === null ? ['null'] : ['"', index, '"']), ',"groups":', JSON.stringify(groups), '}'];
/** A geometry's JSON as a part of a snapshot's Blob (encodeProjectSnapshot):
 * a Blob of its own, made once, when it is long. A Blob of Blobs copies
 * nothing, where a Blob of the text encodes all of it on the page's thread
 * each time: 0.4 s for a million triangles, 0.8 to 1.9 s for two. */
function geometryPart(geometry: THREE.BufferGeometry): string | Blob {
  const json = geometryJSON(geometry), cached = geometryCache.get(geometry)!;
  return json.length < SNAPSHOT_PART_LIMIT ? json : cached.blob ??= new Blob(dataPieces(cached.data));
}
/** A project's text in parts: before its geometries, they, and after them; `length`, all of it. */
type ProjectParts = { head: string; geometries: THREE.BufferGeometry[]; tail: string; length: number };
function projectParts(scene: ProjectScene, extras: ProjectExtras): ProjectParts {
  const geometries: THREE.BufferGeometry[] = [], references = new Map<THREE.BufferGeometry, number>();
  const reference = (geometry: THREE.BufferGeometry) => {
    if (!references.has(geometry)) { references.set(geometry, geometries.length); geometries.push(geometry); }
    return references.get(geometry)!;
  };
  const objects = scene.objects.map(row => ({ ...row, geometry: reference(row.geometry),
    ...(row.repair ? { repair: { originalGeometry: reference(row.repair.originalGeometry), report: row.repair.report } } : {}),
  }));
  // Reject invalid metadata before serializing potentially large mesh buffers.
  // The checks are rust/src/project.rs, on the metadata with geometry by index.
  const settings = JSON.parse(validateProjectDocument(JSON.stringify({ scene: { ...scene, objects }, extras, geometries: geometries.length }))) as ProjectExtras;
  // Base64 payload alone is a lower bound on the final JSON length. Count
  // unique sources (including repair originals), using packed output widths,
  // not source buffer sizes: interleaved padding and shared references add none.
  let payloadLength = 0;
  for (const source of geometries) {
    const position = source.getAttribute('position'), normal = source.getAttribute('normal'), index = source.index;
    const vertices = position?.count, indices = index?.array.length ?? 0;
    // Malformed layouts remain the responsibility of geometryData below.
    if (!position || !normal || position.itemSize !== 3 || normal.itemSize !== 3 || normal.count !== vertices ||
      !Number.isSafeInteger(vertices) || vertices < 0 || vertices * 6 > FLOAT_LIMIT ||
      index && (index.itemSize !== 1 || !Number.isSafeInteger(indices) || indices > FLOAT_LIMIT)) continue;
    payloadLength += 2 * 4 * Math.ceil(vertices * 12 / 3) + 4 * Math.ceil(indices * 4 / 3);
    if (payloadLength > PROJECT_FILE_LIMIT) throw new Error('This project exceeds the 256 MB project-file limit.');
  }
  // JSON.stringify of the whole document, its geometries' JSON to be joined in.
  const head = JSON.stringify({ format: 'esper-project', version: 1, scene: { ...scene, objects } });
  const start = `${head.slice(0, -1)},"geometries":[`, tail = `],"extras":${JSON.stringify(settings)}}`;
  let length = start.length + tail.length + Math.max(0, geometries.length - 1);
  for (const geometry of geometries) length += geometryJSON(geometry).length;
  if (length > PROJECT_FILE_LIMIT) throw new Error('This project exceeds the 256 MB project-file limit.');
  return { head: start, geometries, tail, length };
}
// Each geometry's JSON added to the last, which copies none of their
// megabytes here (a join of them copies them all at once, and whoever
// stores or downloads the text then copies them again).
function projectText({ head, geometries, tail }: ProjectParts): string {
  let joined = '';
  for (let i = 0; i < geometries.length; i++) joined += (i ? ',' : '') + geometryJSON(geometries[i]);
  return head + joined + tail;
}
export function encodeProject(scene: ProjectScene, extras: ProjectExtras = {}): string {
  return projectText(projectParts(scene, extras));
}
/** A project's text longer than this is stored and saved as a Blob of it
 * (encodeProjectSnapshot): a browser takes no value of much over a hundred
 * megabytes any other way (Chromium refused the 189 MB text of a
 * 1.97-million-triangle sculpt as "too large", at 127 MiB, which a text with
 * one character outside Latin-1 reaches at half as many), and writing a
 * long text out each time holds the page (150 ms for a million triangles). */
export const SNAPSHOT_TEXT_LIMIT = 32 * 1024 * 1024;
/** A geometry's JSON from this long is a Blob of its own in a snapshot's
 * (geometryPart): shorter ones are written out with the rest each time,
 * megabytes of them only in a scene of thousands of small meshes. */
const SNAPSHOT_PART_LIMIT = 64 * 1024;
/** The characters of one written out at a time when its Blob is made ahead (prepareProjectSnapshot). */
const SNAPSHOT_SLICE = 2 * 1024 * 1024;
/** Makes the Blobs encodeProjectSnapshot takes of `scene`'s long geometries
 * ahead of it, a slice at a time with the page's thread free in between
 * (`pause`): written out at once, a million triangles' hold it for 0.4 to
 * 1 s, as an autosave would the first time after an import. Only a head
 * start: the snapshot that follows makes what is missing, and reports what
 * fails. */
export async function prepareProjectSnapshot(scene: ProjectScene, pause: () => Promise<unknown>): Promise<void> {
  const geometries = new Set(scene.objects.flatMap(row => row.repair ? [row.geometry, row.repair.originalGeometry] : [row.geometry]));
  for (const geometry of geometries) {
    try {
      if (geometryJSON(geometry).length < SNAPSHOT_PART_LIMIT) continue;
      const cached = geometryCache.get(geometry)!;
      if (cached.blob) continue;
      // (One at a time, were a second snapshot asked for meanwhile.)
      await (cached.slicing ??= (async () => {
        const parts: (string | Blob)[] = [];
        for (const piece of dataPieces(cached.data)) {
          if (piece.length <= SNAPSHOT_SLICE) { parts.push(piece); continue; }
          for (let at = 0; at < piece.length; at += SNAPSHOT_SLICE) { parts.push(new Blob([piece.slice(at, at + SNAPSHOT_SLICE)])); await pause(); }
        }
        cached.blob ??= new Blob(parts);
        await pause();
      })().finally(() => { cached.slicing = undefined; }));
    } catch { /* encodeProjectSnapshot says what is wrong with it. */ }
  }
}
/** encodeProject's text as recovery stores it and Save project downloads it:
 * the text, or a Blob of the same text once it is long (SNAPSHOT_TEXT_LIMIT),
 * its large geometries Blobs made once. Storing or saving a large sculpt
 * again after an edit then writes out none of its megabytes on the page's
 * thread. */
export function encodeProjectSnapshot(scene: ProjectScene, extras: ProjectExtras = {}): string | Blob {
  const parts = projectParts(scene, extras);
  if (parts.length <= SNAPSHOT_TEXT_LIMIT) return projectText(parts);
  return new Blob([parts.head, ...parts.geometries.flatMap((geometry, i) => i ? [',', geometryPart(geometry)] : [geometryPart(geometry)]), parts.tail]);
}

// Opening is checked and decoded in Rust (rust/src/project.rs): the same
// checks and messages, base64 included. Nothing is built before the whole
// file has passed, so a bad file never touches the current scene.
/**
 * A geometry's bounding sphere, the one three's computeBoundingSphere gives
 * (about its box's centre, out to its farthest vertex, by the same sums in
 * the same order), read from the array itself: a sculpt's millions of
 * vertices take a fraction of the time they take read one by one through
 * the attribute.
 */
export function boundingSphereOf(positions: Float32Array): THREE.Sphere {
  let lx = Infinity, ly = Infinity, lz = Infinity, hx = -Infinity, hy = -Infinity, hz = -Infinity;
  const end = positions.length - positions.length % 3;
  for (let i = 0; i < end; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    lx = Math.min(lx, x); ly = Math.min(ly, y); lz = Math.min(lz, z);
    hx = Math.max(hx, x); hy = Math.max(hy, y); hz = Math.max(hz, z);
  }
  const empty = hx < lx || hy < ly || hz < lz;
  const cx = empty ? 0 : (lx + hx) * 0.5, cy = empty ? 0 : (ly + hy) * 0.5, cz = empty ? 0 : (lz + hz) * 0.5;
  let far = 0;
  for (let i = 0; i < end; i += 3) {
    const dx = cx - positions[i], dy = cy - positions[i + 1], dz = cz - positions[i + 2];
    far = Math.max(far, dx * dx + dy * dy + dz * dz);
  }
  return new THREE.Sphere(new THREE.Vector3(cx, cy, cz), Math.sqrt(far));
}
type DecodedObject = Omit<ProjectObjectSnapshot, 'geometry' | 'repair'> & { geometry: number; repair?: { originalGeometry: number; report: MeshRepairReport } };
type DecodedDocument = { scene: Omit<ProjectScene, 'objects'> & { objects: DecodedObject[] }; extras: ProjectExtras; groups: [number, number, number][][] };
/** An Esper project, or a file the cage lab saved (format "esper.cage", cage/project-file.js): both end in .esper.
 * Either is checked whole in Rust before anything is built (rust/src/project.rs, project/cage.rs); a cage file
 * gives its Cage's record and the name the lab gave it, nothing of the lab's view. */
export function decodeEsperFile(text: string | Uint8Array): { project: { scene: ProjectScene; extras: ProjectExtras } } | { cageFile: CageFile } {
  if (text.length > PROJECT_FILE_LIMIT) throw new Error('Choose a Esper project smaller than 256 MB.');
  const decoded = decodeProjectFile(text), document = JSON.parse(decoded.document) as DecodedDocument | { cageFile: CageFile };
  return 'cageFile' in document ? { cageFile: document.cageFile } : { project: projectOf(decoded.geometries, document) };
}
/** An Esper project's scene and settings: a cage file is refused, as any file that is no project is. */
export function decodeProject(text: string | Uint8Array): { scene: ProjectScene; extras: ProjectExtras } {
  const file = decodeEsperFile(text);
  return 'project' in file ? file.project : fail('file format');
}
function projectOf(decodedGeometries: ReturnType<typeof decodeProjectFile>['geometries'], document: DecodedDocument): { scene: ProjectScene; extras: ProjectExtras } {
  const geometries = decodedGeometries.map((data, i) => {
    const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(data.positions, 3))
      .setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
    if (data.index) geometry.setIndex(new THREE.BufferAttribute(data.index, 1));
    for (const [start, count, material] of document.groups[i]) geometry.addGroup(start, count, material);
    geometry.boundingSphere = boundingSphereOf(data.positions); return geometry;
  });
  const objects = document.scene.objects.map(({ geometry, repair, ...row }): ProjectObjectSnapshot => ({ ...row,
    symmetrySize: row.symmetrySize, geometry: geometries[geometry],
    ...(repair ? { repair: { originalGeometry: geometries[repair.originalGeometry], report: repair.report } } : {}) }));
  // A file from before hidden cutters stopped cutting: its hidden cutters
  // (SDFs and nulls set to Subtract or Intersect) are shown, to cut as they
  // did, and so are the hidden SDFs beneath such a null (a cutting group's
  // shapes cut then whatever their eyes, as cutters: sdf-scope.ts
  // sdfAssemblies). (One hidden only by a hidden parent stays so, and no
  // longer cuts.)
  if (document.extras.hiddenRule !== 1) {
    const cuts = (object: ProjectObjectSnapshot) => {
      const operation = (object.sdf as { operation?: string } | null)?.operation;
      return operation === 'subtract' || operation === 'intersect';
    };
    const byId = new Map(objects.map(object => [object.id, object]));
    const parentOf = (object: ProjectObjectSnapshot) => object.parentId === null ? undefined : byId.get(object.parentId);
    const inCuttingGroup = (object: ProjectObjectSnapshot) => {
      const seen = new Set([object]);
      for (let parent = parentOf(object); parent && !seen.has(parent); parent = parentOf(parent)) {
        if (parent.kind === 'null' && cuts(parent)) return true;
        seen.add(parent);
      }
      return false;
    };
    for (const object of objects) {
      if (object.hidden && (object.kind === 'null' || object.kind.startsWith('sdf-')) && cuts(object)) object.hidden = false;
      else if (object.hidden && object.kind.startsWith('sdf-') && inCuttingGroup(object)) object.hidden = false;
    }
  }
  return { scene: { ...document.scene, objects }, extras: document.extras };
}

// The latest recovery snapshot, plus a few earlier versions: before a save
// replaces the latest, a copy of it is kept (at most every two minutes, the
// newest few), so an edit autosaved over good work, or a reload after it,
// still leaves that work restorable. Writes are serialized so an older async
// transaction cannot overwrite a newer scene; failed writes leave the previous
// valid snapshot intact and reject for the UI to report. Keeping a version is
// best effort and never blocks the latest snapshot.
export const RECOVERY_VERSIONS = 6, RECOVERY_VERSION_SPACING_MS = 120_000;
const RECOVERY_VERSION_LIMIT = 16 * 1024 * 1024;
// Beside the latest snapshot, its writer's mark: a few characters naming the
// tab that wrote it and that tab's count of writes. Every write of the latest
// snapshot, a clear among them, writes a new mark in the same transaction.
const RECOVERY_WRITER = 'writer';
// A snapshot is a project's text, or a Blob of it (encodeProjectSnapshot),
// stored and read back as it is: a Blob's megabytes are read only when it
// is restored.
export function createProjectRecovery(factory: IDBFactory | undefined = globalThis.indexedDB, now: () => number = Date.now) {
  let connection: Promise<IDBDatabase> | null = null, queue: Promise<unknown> = Promise.resolve(), kept = -Infinity;
  // The snapshot this store last read or wrote, and the writer's mark read or
  // written with it: null if none was stored with it (as before marks were),
  // undefined if neither is known. (This store is its page's tab, named once.)
  let latest: string | Blob | null = null, mark: string | null | undefined, writes = 0;
  const tab = `${Date.now().toString(36)}.${Math.random().toString(36).slice(2)}`;
  const snapshotOf = (stored: unknown) => typeof stored === 'string' || stored instanceof Blob ? stored : null;
  const markOf = (writer: unknown) => typeof writer === 'string' ? writer : null;
  function open(): Promise<IDBDatabase> {
    if (!factory) return Promise.reject(new Error('Browser project recovery is unavailable. Use Save project.'));
    if (connection) return connection;
    const opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open('esper-project-recovery', 2);
      let rejected = false;
      const failed = (error: Error | DOMException) => { rejected = true; reject(error); };
      request.onupgradeneeded = () => {
        for (const name of ['snapshots', 'versions']) if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name);
      };
      request.onsuccess = () => {
        const database = request.result;
        // Blocked opens can still succeed after the caller has already failed.
        // They must not leak a connection or replace a later retry.
        if (rejected) { database.close(); return; }
        database.onversionchange = () => { database.close(); if (connection === opening) connection = null; };
        resolve(database);
      };
      request.onerror = () => failed(request.error ?? new Error('Project recovery could not open browser storage.'));
      request.onblocked = () => failed(new Error('Project recovery is blocked by another open Esper window.'));
    });
    connection = opening;
    void opening.catch(() => { if (connection === opening) connection = null; });
    return opening;
  }

  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = queue.then(operation); queue = next.catch(() => {}); return next;
  }
  const finished = (transaction: IDBTransaction, message: string) => new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = transaction.onerror = () => reject(transaction.error ?? new Error(message));
  });
  // Records of the snapshots store, read in one transaction.
  const read = (database: IDBDatabase, ...keys: string[]) => new Promise<unknown[]>((resolve, reject) => {
    const store = database.transaction('snapshots', 'readonly').objectStore('snapshots'), results: unknown[] = [];
    let waiting = keys.length;
    keys.forEach((key, index) => {
      const request = store.get(key);
      request.onsuccess = () => { results[index] = request.result; if (--waiting === 0) resolve(results); };
      request.onerror = () => reject(request.error ?? new Error('Project recovery could not be read.'));
    });
  });
  // Keep the latest snapshot as a version before it is replaced. While the
  // writer's mark stored is the one this store last read or wrote, the
  // snapshot stored is the one held here, and only the mark is read. When
  // another tab has saved its own work over it since, or neither is known,
  // the snapshot is read as it is stored, with its mark.
  // (A long one, a Blob among them, is not kept.)
  async function keepVersion(database: IDBDatabase, text: string | Blob) {
    const time = now();
    if (time - kept < RECOVERY_VERSION_SPACING_MS) return;
    try {
      const [writer] = await read(database, RECOVERY_WRITER);
      if (mark === undefined || markOf(writer) !== mark) {
        const [stored, storedWriter] = await read(database, 'latest', RECOVERY_WRITER);
        latest = snapshotOf(stored); mark = markOf(storedWriter);
      }
      const previous = latest;
      if (typeof previous !== 'string' || previous === text || previous.length > RECOVERY_VERSION_LIMIT) return;
      kept = time;
      const transaction = database.transaction('versions', 'readwrite'), versions = transaction.objectStore('versions');
      versions.put(previous, time);
      const keys = versions.getAllKeys();
      keys.onsuccess = () => { for (const key of [...keys.result].sort((a, b) => Number(b) - Number(a)).slice(RECOVERY_VERSIONS)) versions.delete(key); };
      await finished(transaction, 'Project version could not be kept.');
    } catch { /* Storage may be full: the latest snapshot still saves below. */ }
  }
  function write(text: string | Blob | null) {
    return enqueue(async () => {
      const database = await open();
      if (text !== null) await keepVersion(database, text);
      const written = `${tab} ${++writes}`;
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction('snapshots', 'readwrite'), store = transaction.objectStore('snapshots');
        if (text === null) store.delete('latest'); else store.put(text, 'latest');
        store.put(written, RECOVERY_WRITER);
        transaction.oncomplete = () => { latest = text; mark = written; resolve(); };
        transaction.onabort = transaction.onerror = () => reject(transaction.error ?? new Error('Project recovery could not be saved. Use Save project.'));
      });
    });
  }
  return {
    // Whether this browser has IndexedDB at all. Without it every read and save fails as unavailable, and
    // nothing is ever kept. (Where it is there but will not open, as in Chrome with site data blocked, this
    // is still true: an open that fails can succeed later.)
    available: Boolean(factory),
    save(text: string | Blob) {
      if (typeof text === 'string' ? text.length > PROJECT_FILE_LIMIT : !(text instanceof Blob) || text.size > PROJECT_FILE_LIMIT)
        return Promise.reject(new Error('Project recovery exceeds the 256 MB limit. Use Save project.'));
      return write(text);
    },
    load() {
      return enqueue(async () => {
        const [stored, writer] = await read(await open(), 'latest', RECOVERY_WRITER);
        // (With none stored, as before marks were, not known: the first save
        // reads the snapshot again, in case a tab on an older build saved since.)
        mark = typeof writer === 'string' ? writer : undefined;
        return latest = snapshotOf(stored);
      });
    },
    // Times of the kept earlier versions, newest first.
    versions() {
      return enqueue(async () => {
        const database = await open();
        return new Promise<number[]>((resolve, reject) => {
          const request = database.transaction('versions', 'readonly').objectStore('versions').getAllKeys();
          request.onsuccess = () => resolve([...request.result].map(Number).filter(Number.isFinite).sort((a, b) => b - a));
          request.onerror = () => reject(request.error ?? new Error('Project versions could not be read.'));
        });
      });
    },
    version(time: number) {
      return enqueue(async () => {
        const database = await open();
        return new Promise<string | null>((resolve, reject) => {
          const request = database.transaction('versions', 'readonly').objectStore('versions').get(time);
          request.onsuccess = () => resolve(typeof request.result === 'string' ? request.result : null);
          request.onerror = () => reject(request.error ?? new Error('Project version could not be read.'));
        });
      });
    },
    clear: () => write(null),
    close() { connection?.then(database => database.close(), () => {}); connection = null; },
  };
}
