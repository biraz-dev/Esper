import type { BufferGeometry, Mesh } from 'three';
import { cageKey, cageShown } from './cage-volumes';
import { normalizeField } from './field';
import { isCage } from './grid-shape';
import { cageForm } from './cage-fields';
import { scopedModifiers } from './sdf-deformation';
import { sdfDistanceScale } from './sdf-distance';
import { sdfShells } from './sdf-scope';
import { sourceGeometry } from './modifiers';
import { shadedSmooth, smoothSource } from './smooth-source';
import { cageDetailOfFactor, VOLUME_DETAIL_PRESETS } from './volume-quality';
import { normalizeVolumeSettings, storedBand } from './volume-types';
import type { VolumeDescriptor, VolumeResult, VolumeSettings } from './volume-types';

// These immutable source buffers stay on the main thread when a worker is
// cancelled. Keep the grids of a geometry's last two settings (an undo and a
// redo between two details, or two bands, then convert nothing again) and at
// most 128 MiB globally; undo can retain old source geometries, so WeakMap
// lifetime alone is unbounded.
// `gridKeys`: the keys of the grids kept for it, the one used last at the end.
// `smoothed`: its triangles rounded (smooth-source.ts), once a volume with Smooth on has asked for them.
type SourceCache = { positions: Float32Array; smoothed?: Float32Array; gridKeys: string[] };
const sources = new WeakMap<BufferGeometry, SourceCache>();
const GRID_CACHE_LIMIT = 128 * 1024 * 1024;
// The LRU holds bytes and keys only. It cannot keep source geometries or their
// packed triangle copies alive after history and the scene release them.
const grids = new Map<string, Uint8Array>();
let gridBytes = 0;

function discardGrid(key: string) {
  gridBytes -= grids.get(key)?.byteLength ?? 0;
  grids.delete(key);
}

function retainGrid(source: SourceCache, key: string, bytes: Uint8Array) {
  // Beside the new grid, the one used last before it stays; this key's
  // earlier grid and any older one make way.
  const before = source.gridKeys.filter(other => other !== key && grids.has(other)).pop();
  for (const old of source.gridKeys) if (old !== before) discardGrid(old);
  source.gridKeys = before ? [before] : [];
  if (bytes.byteLength > GRID_CACHE_LIMIT) return;
  // Where room is short that one goes first: it is never kept at another source's cost.
  if (before && gridBytes + bytes.byteLength > GRID_CACHE_LIMIT) { discardGrid(before); source.gridKeys = []; }
  while (gridBytes + bytes.byteLength > GRID_CACHE_LIMIT) discardGrid(grids.keys().next().value!);
  source.gridKeys.push(key); grids.set(key, bytes); gridBytes += bytes.byteLength;
}

function cachedGrid(source: SourceCache, key: string) {
  const bytes = source.gridKeys.includes(key) ? grids.get(key) : undefined;
  if (!bytes) return undefined;
  grids.delete(key); grids.set(key, bytes);
  if (source.gridKeys[source.gridKeys.length - 1] !== key) source.gridKeys = [...source.gridKeys.filter(other => other !== key), key];
  return bytes;
}

function sourceCache(geometry: BufferGeometry): SourceCache {
  let cached = sources.get(geometry);
  if (cached) return cached;
  const position = geometry.getAttribute('position'), index = geometry.index;
  // Empty or incomplete restored sources must reach the worker's validation,
  // whose managed failure keeps rendering alive and reports a useful error.
  // Descriptor creation also runs while calculating each frame's signature.
  const count = position ? index?.count ?? position.count : 0;
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const vertex = index ? index.getX(i) : i;
    positions[i * 3] = position!.getX(vertex);
    positions[i * 3 + 1] = position!.getY(vertex);
    positions[i * 3 + 2] = position!.getZ(vertex);
  }
  cached = { positions, gridKeys: [] }; sources.set(geometry, cached);
  return cached;
}
// The triangles a volume of these settings is converted from: its source's
// own, or with Smooth on (VolumeSettings.smooth) those rounded: what is then
// converted, drawn, cut and baked is the smooth form, not its flat triangles.
function sourcePositions(cached: SourceCache, settings: { smooth?: boolean }) {
  return settings.smooth ? cached.smoothed ??= smoothSource(cached.positions) : cached.positions;
}

function sourceKey(geometry: BufferGeometry, settings: VolumeSettings) {
  return JSON.stringify([geometry.uuid, settings.voxelSize, settings.bandVoxels, settings.memoryLimitMB, settings.smooth ? 1 : 0]);
}

/** A converted mesh's settings as it is stored: its own, the band wide
 * enough for the deepest shell wall around it (storedBand), so the grid
 * holds the wall's inner surface. `walls`: those shells' walls in scene
 * units, found in `objects` when not given. The display and every job ask
 * the same, so they share one stored grid. */
export function storedVolumeSettings(mesh: Mesh, objects: Mesh[], walls?: number[]): VolumeSettings {
  if (isCage(mesh)) return cageSettings(mesh);
  // (Without Crisp edges and Smooth shading, which change no grid and no mesh: a job that knew of them would be another job, and mesh again.
  // Nor Finer where detailed, which changes Export STL alone: its job names the ticked objects, SDFJob.finer.)
  const { crisp: _display, smoothShading: _shading, finer: _finer, ...settings } = normalizeVolumeSettings(mesh.userData.volume);
  const deepest = Math.max(0, ...(walls ?? (sdfShells([mesh], objects).get(mesh) ?? []).map(shell => shell.wall)));
  if (!(deepest > 0)) return settings;
  mesh.updateWorldMatrix(true, false);
  const bandVoxels = storedBand(settings, deepest / sdfDistanceScale(mesh.matrixWorld.clone().invert()));
  return bandVoxels === settings.bandVoxels ? settings : { ...settings, bandVoxels };
}

/** Whether a converted mesh's display keeps its source's creases crisp (VolumeSettings.crisp, the Inspector's Crisp edges). */
export const volumeCrisp = (mesh: Mesh): boolean => normalizeVolumeSettings(mesh.userData.volume).crisp === true;

/** Whether a mesh's source was shaded smooth (smooth-source.ts shadedSmooth): then Convert to SDF rounds it at first. */
export function sourceShadedSmooth(mesh: Mesh): boolean {
  const geometry = sourceGeometry(mesh), normal = geometry.getAttribute('normal'), index = geometry.index;
  if (!normal) return false;
  const positions = sourceCache(geometry).positions, normals = new Float32Array(positions.length);
  for (let i = 0; i < positions.length / 3; i++) {
    const vertex = index ? index.getX(i) : i;
    normals[i * 3] = normal.getX(vertex); normals[i * 3 + 1] = normal.getY(vertex); normals[i * 3 + 2] = normal.getZ(vertex);
  }
  return shadedSmooth(positions, normals);
}
/** What Smooth does to a converted mesh: the pieces each side of its triangles is split into, 1 where nothing is rounded. */
export function sourceSmoothPieces(mesh: Mesh): number {
  const cached = sourceCache(sourceGeometry(mesh)), smoothed = sourcePositions(cached, { smooth: true });
  return smoothed === cached.positions || !cached.positions.length ? 1 : Math.round(Math.sqrt(smoothed.length / cached.positions.length));
}

/** The triangles a converted mesh's descriptor carries (volumeDescriptor),
 * for its display's textures before it is converted (`smooth`: as it will
 * be converted, where it has no settings yet). */
export function volumeSourcePositions(mesh: Mesh, smooth = normalizeVolumeSettings(mesh.userData.volume).smooth === true): Float32Array {
  return sourcePositions(sourceCache(sourceGeometry(mesh)), { smooth });
}

/** What a modifier with no name is called where a converted mesh or a Cage cannot take it. */
const UNNAMED: Record<string, string> = { lattice: 'the Lattice', symmetry: 'the Symmetry', radial: 'the Radial array', curve: 'the path', circle: 'the path' };
/** A Cage's settings, from the grid it shows (cage-volumes.ts): shown, meshed and exported at its grid's own spacing,
 * as a converted mesh is at its Detail; its band its grid's whatever its walls (deeper ones are measured to its
 * triangles, as deep blends are). Its triangles are its surface alone, none buried in another to leave out
 * (`nested`). Its RAM allowance is To SDF's at the level of the same name as its grid's (Balanced's the usual one,
 * Fine's and Extra fine's more), as its Detail follows To SDF's levels: a Cage has no box of its own for it. Before it
 * has a grid (it takes no part until then), the usual ones. */
function cageSettings(mesh: Mesh): VolumeSettings {
  const built = cageShown(mesh)?.built, level = built && cageDetailOfFactor(built.factor);
  const memoryLimitMB = VOLUME_DETAIL_PRESETS.find(preset => preset.id === level?.id)?.memoryMB;
  return normalizeVolumeSettings(built && { voxelSize: built.voxel, previewVoxelSize: built.voxel, exportVoxelSize: built.voxel,
    bandVoxels: Math.round(built.band / built.voxel), nested: true, ...(memoryLimitMB ? { memoryLimitMB } : {}) });
}
const NO_TRIANGLES = new Float32Array(0);

export function volumeDescriptor(mesh: Mesh, objects: Mesh[], walls?: number[]): VolumeDescriptor {
  const settings = storedVolumeSettings(mesh, objects, walls), modifiers = scopedModifiers(mesh, objects);
  let source: VolumeDescriptor['source'];
  if (isCage(mesh)) {
    // A Cage's source is the grid it shows, made by the cage helper, under that grid's key, with the surface the lab
    // exports as its triangles: the same arrays for every copy of it. (None yet: it takes no part.)
    const shown = cageShown(mesh);
    source = { key: shown?.key ?? cageKey(cageForm(mesh)), positions: shown?.built.triangles ?? NO_TRIANGLES, grid: shown?.built.grid };
  } else {
    const geometry = sourceGeometry(mesh), cached = sourceCache(geometry), key = sourceKey(geometry, settings);
    source = { key, positions: sourcePositions(cached, settings), grid: cachedGrid(cached, key) };
  }
  return {
    settings,
    source,
    // A Field at rest (no transform yet) or of no strength bends nothing, so
    // it takes no part, as on any shape (sdf-deformation.ts): bending the
    // triangles by it anyway split them finer and converted them again.
    fields: modifiers.filter(modifier => modifier.userData.kind === 'field').map(modifier => ({
      id: modifier.uuid, matrix: [...modifier.matrixWorld.elements], data: normalizeField(modifier.userData.field),
    })).filter(({ data }) => !(!data.strength || data.translation.every(value => value === 0) && data.rotation.every(value => value === 0)
      && data.scale.every(value => value === 1))),
    // (By the names the Scene list shows: the mesher's refusal is read in the footer, volumeUntakenWords.)
    // One without a name (an old or outside file may hold one) is called by what it is; a name is said once.
    unsupported: [...new Set(modifiers.filter(modifier => modifier.userData.kind !== 'field')
      .map(modifier => String(modifier.name || UNNAMED[String(modifier.userData.kind)] || modifier.userData.kind)))],
  };
}

/** For the display while a volume's grid is made again for a new band (its
 * shells changed, and the mesher waits for an edit to end): the grid held for
 * its source at the same detail, whatever its band (the one used last, of
 * two), and that band. The display's own textures reach as deep as its
 * shells need regardless. */
export function heldVolumeGrid(mesh: Mesh): { key: string; grid: Uint8Array; bandVoxels: number } | undefined {
  const geometry = sourceGeometry(mesh), keys = sources.get(geometry)?.gridKeys ?? [];
  const settings = normalizeVolumeSettings(mesh.userData.volume);
  for (let i = keys.length - 1; i >= 0; i--) {
    const key = keys[i], grid = grids.get(key);
    if (!grid) continue;
    const [uuid, voxelSize, bandVoxels, memoryLimitMB, smooth] = JSON.parse(key) as [string, number, number, number, number];
    if (uuid === geometry.uuid && voxelSize === settings.voxelSize && memoryLimitMB === settings.memoryLimitMB && !!smooth === !!settings.smooth) return { key, grid, bandVoxels };
  }
  return undefined;
}

// How converted meshes' grids came to the page this session: read from the
// ones kept in this browser, or converted (for Stats, and for tests).
const counts = { stored: 0, converted: 0 };
export const gridCounts = (): Readonly<typeof counts> => counts;
// (And when the last of them came, whichever way: Stats' Last project opened times an opening's grids by it.)
let countedAt = -Infinity;
export const gridCountedAt = () => countedAt;

export function retainVolumeResult(mesh: Mesh, result: VolumeResult, objects: Mesh[] = [mesh]) {
  // (A Cage's grid is the page's own already: only what meshing it took is kept, for the export's word on it.)
  if (isCage(mesh)) {
    if (result.source.key === cageShown(mesh)?.key) mesh.userData.volumeMetrics = { ...result.metrics };
    return;
  }
  if (result.source.grid && (result.metrics.sourceStored || !result.metrics.sourceCached)) {
    if (result.metrics.sourceStored) counts.stored++; else counts.converted++;
    countedAt = performance.now();
  }
  const geometry = sourceGeometry(mesh), settings = storedVolumeSettings(mesh, objects);
  // A completed old job must not replace a newer source conversion/settings.
  if (result.source.key !== sourceKey(geometry, settings)) return;
  // No grid: the worker had it from this page, which keeps its own (kept-sources.ts).
  if (result.source.grid) retainGrid(sourceCache(geometry), result.source.key, result.source.grid);
  mesh.userData.volumeMetrics = { ...result.metrics };
}
