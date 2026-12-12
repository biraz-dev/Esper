import type { FieldData } from './field';
import type { Softened } from './thin-shape';

export type VolumeSettings = {
  voxelSize: number; bandVoxels: number; previewVoxelSize: number; exportVoxelSize: number; memoryLimitMB: number;
  /** Its source's shells lie one inside another (a hollow form): none is
   * buried in another's solid, so its distances leave no triangle out and
   * skip looking for buried ones (seconds for a large source). */
  nested?: boolean;
  /** Its source mesh is rounded before it is converted (smooth-source.ts):
   * for a model that relied on smooth normals to look smooth. Without it
   * the mesh is converted exactly as modelled, its flat faces flat. */
  smooth?: boolean;
  /** Crisp edges: its display's near texture keeps the faces either side
   * of its source's creases apart, so a sharp edge is drawn sharp, not
   * stepped at the size of a grid cell (rust/src/volume/crisp.rs). Display
   * only: its grid, its meshes and its exports are the same with it or
   * without, so the mesher is never told of it (volume-source.ts). */
  crisp?: boolean;
  /** Smooth shading: where it alone decides the surface its normal is read
   * smoothly from the same near texture, so its curves are not lit as flat
   * facets a grid cell wide (volume-shading.ts). The normal only: its
   * surface, its grid, its textures, its meshes and its exports are the
   * same with it or without, so the mesher is never told of it either. */
  smoothShading?: boolean;
  /** Finer where detailed: its exports are meshed twice as finely in the
   * cells where the lattice's straight lines stray from the true surface
   * (creases, fine ridges), joined watertight to the rest
   * (rust/src/adaptive.rs). Export only: its grid, its textures and the view
   * are the same with it or without. */
  finer?: boolean;
};
export type VolumeField = { id: string; matrix: number[]; data: FieldData };
export type VolumeSource = { key: string; positions: Float32Array; grid?: Uint8Array };
export type VolumeDescriptor = { settings: VolumeSettings; source: VolumeSource; fields: VolumeField[]; unsupported?: string[] };
export type VolumeMetrics = {
  quality: 'preview' | 'export'; importMs: number; deformationMs: number; samplingMs: number; meshingMs: number; totalMs: number;
  sourceBytes: number; evaluatedBytes: number; kernelPeakBytes: number; estimatedPeakBytes: number; cells: number; triangles: number;
  rustMemoryBytes: number; kernelMemoryBytes: number; sourceCached: boolean;
  /** Its grid was read from the grids kept in this browser (grid-store.ts), not converted. */
  sourceStored?: boolean;
  surfaceCached?: boolean; evaluatedCached?: boolean;
  // Far-field samples answered by the certified cap, those the mesher reads
  // and were therefore recomputed exactly, and whole-field exact fallbacks.
  extensionCapped?: number; extensionRecomputed?: number; extensionFallbacks?: number;
  // Samples in blocks certified to keep one sign, filled without being combined.
  extensionSkipped?: number;
  // Lone volumes whose local mesh was reused after a rigid move.
  rigidReused?: number;
  /** Finer where detailed, in an export (rust/src/adaptive.rs): cells found
   * straying, cells meshed finer, and triangles before and after. */
  refined?: { marked: number; cells: number; before: number; after: number };
  // How much coarser than the chosen detail the scene was sampled to fit
  // (absent when it fit), and what it had to fit: the RAM allowance, or the
  // mesher's 8 million cells (which no allowance raises).
  coarsened?: number;
  coarsenedFor?: 'memory' | 'cells';
  // Thin shapes beside it that were sampled more coarsely than they asked
  // for, so that it could be meshed at all (thin-shape.ts).
  softened?: Softened;
};
export type VolumeResult = {
  // `grid` is left out of what the worker returns when the page sent it
  // (kept-sources.ts): the page holds it already.
  source: { key: string; grid?: Uint8Array }; metrics: VolumeMetrics; appliedModifiers: string[];
  // A conversion-only job's (SDFJob.convertOnly): false when the grid holds
  // nothing inside, so its mesh has no surface at its detail.
  encloses?: boolean;
};

export const VOLUME_MEMORY_LIMIT = 256 * 1024 * 1024;
export const DEFAULT_VOLUME_MEMORY_MB = 1024;
export const MAX_VOLUME_MEMORY_MB = 4096;
// Aggregate JS/Rust/NanoVDB work can use more than one WASM32 heap. Each native
// call still stays below two GiB; four GiB would wrap to zero in a u32 ABI.
export const MAX_NATIVE_VOLUME_MB = 2048;
/** The most triangles a mesh converts with (rust/src/volume.rs
 * TRIANGLE_LIMIT), and so the most an STL is imported with. */
export const VOLUME_TRIANGLE_LIMIT = 2_000_000;
/** The allowance (MiB) a conversion of `triangles` is given: a ceiling, not
 * an allocation, with room for the expanded triangles, the native tree, both
 * WASM heaps and the grid that comes back; never under `atLeast`. */
export function volumeAllowanceMB(triangles: number, atLeast = 0): number {
  const required = Math.max(4 * (triangles * 548 + 2 * 1024 ** 2) / 1024 ** 2, atLeast);
  return [DEFAULT_VOLUME_MEMORY_MB, DEFAULT_VOLUME_MEMORY_MB * 2, MAX_VOLUME_MEMORY_MB].find(allowance => allowance >= required) ?? MAX_VOLUME_MEMORY_MB;
}
/** Why a mesh of `triangles` is not taken, and what to do about it. `what`
 * names it ("This STL"), `taker` who takes fewer ("To SDF"); `atLeast` when
 * only that it has more than `triangles` is known. */
export function tooManyTriangles(what: string, triangles: number, taker: string, atLeast = false): string {
  const count = (value: number) => value.toLocaleString('en-GB');
  return `${what} has ${atLeast ? 'more than ' : ''}${count(triangles)} triangles; ${taker} takes up to ${count(VOLUME_TRIANGLE_LIMIT)}. ` +
    'Decimate it to about two million first (in ZBrush: Decimation Master). That still holds more detail than To SDF\'s grid stores.';
}
/** The widest band a volume is stored with, in voxels (the Inspector's limit too). */
export const MAX_BAND_VOXELS = 16;
/** The most samples a converted mesh's grid spans, and the most along one
 * side (rust/src/volume.rs: CELL_LIMIT, and its 4096 a side). */
export const MAX_GRID_SAMPLES = 16 * 1024 * 1024, MAX_GRID_SIDE = 4096;
/** The samples the grid of a source `extent` in size spans at `voxel`, stored
 * with `band` voxels either side of its surface: the converter pads its box
 * by the band and two voxels more (and reads the voxel as a float32).
 * Infinity for one it refuses by its side. */
export function gridSamples(extent: readonly number[], voxel: number, band: number): number {
  const step = Math.fround(voxel), sides = extent.map(size => Math.ceil(size / step) + 2 * (band + 2) + 1);
  return sides.some(side => !(side <= MAX_GRID_SIDE)) ? Infinity : sides.reduce((count, side) => count * side, 1);
}
/** The most cells Rust's sampled-field mesher takes (volume.ts keeps its
 * own copy, MAX_SAMPLED_CELLS): a volume whose lattice spans more is shown
 * and exported sampled more coarsely than it is stored. */
export const MAX_SAMPLED_CELLS = 8_000_000;
/** The most cells the mesher's lattice spans of a lone volume `extent` in
 * size at `voxel`, wherever it stands: two voxels of padding either side,
 * and its ends rounded outward to the lattice (volume.ts samplingGrid). */
export function sampledCells(extent: readonly number[], voxel: number): number {
  return extent.reduce((count, size) => count * (Math.ceil(size / voxel) + 5), 1);
}
/** The mesher's lattice over a box at `voxel` (volume.ts samplingGrid is
 * made of this): samples at (index + i + LATTICE_OFFSET) * voxel along each
 * axis, i from 0 to dims - 1, with at least two voxels of padding each side.
 * The offset keeps samples off the planes a modelled form's faces lie on. */
export const LATTICE_OFFSET: readonly [number, number, number] = [.173, .319, .437];
export function latticeSpan(lower: readonly number[], upper: readonly number[], voxel: number) {
  const index = lower.map((v, a) => Math.floor((v - 2 * voxel) / voxel - LATTICE_OFFSET[a])) as [number, number, number];
  const dims = upper.map((v, a) => Math.max(2, Math.ceil((v + 2 * voxel) / voxel - LATTICE_OFFSET[a]) - index[a] + 1)) as [number, number, number];
  return { index, dims };
}
/** The cells the mesher's lattice spans of a box where it stands, at `voxel`:
 * of a converted mesh on its own, its source's box in its own space (it is
 * meshed there, however it is moved and turned). */
export function meshedCells(lower: readonly number[], upper: readonly number[], voxel: number): number {
  return latticeSpan(lower, upper, voxel).dims.reduce((cells, count) => cells * (count - 1), 1);
}
/** How much coarser the mesher steps, in turn, where a lattice is past its
 * cells (volume.ts volumeJob's ladder: its first rungs). */
export const MESHER_RUNGS = [1.5, 2, 3, 4] as const;
export function defaultVolumeSettings(longestExtent = 20): VolumeSettings {
  const voxelSize = Math.max(.00001, (Number.isFinite(longestExtent) && longestExtent > 0 ? longestExtent : 20) / 96);
  // Shown and exported at the stored detail; drags sample at least twice as
  // coarsely (see volume.ts), so dragging stays as quick as before.
  return { voxelSize, bandVoxels: 4, previewVoxelSize: voxelSize, exportVoxelSize: voxelSize, memoryLimitMB: DEFAULT_VOLUME_MEMORY_MB };
}
export function normalizeVolumeSettings(input: Partial<VolumeSettings> = {}): VolumeSettings {
  const finite = (value: number | undefined, fallback: number, min: number, max: number) =>
    Number.isFinite(value) ? Math.max(min, Math.min(max, value!)) : fallback;
  const voxelSize = finite(input.voxelSize, .5, .00001, 100_000);
  return {
    voxelSize, bandVoxels: Math.round(finite(input.bandVoxels, 4, 2, MAX_BAND_VOXELS)),
    // (Twice the stored step where none is given, and no coarser than a project keeps.)
    previewVoxelSize: finite(input.previewVoxelSize, Math.min(100_000, voxelSize * 2), voxelSize, 100_000),
    exportVoxelSize: finite(input.exportVoxelSize, voxelSize, voxelSize, 100_000),
    memoryLimitMB: finite(input.memoryLimitMB, DEFAULT_VOLUME_MEMORY_MB, 32, MAX_VOLUME_MEMORY_MB),
    ...(input.nested === true ? { nested: true } : {}),
    ...(input.smooth === true ? { smooth: true } : {}),
    ...(input.crisp === true ? { crisp: true } : {}),
    ...(input.smoothShading === true ? { smoothShading: true } : {}),
    ...(input.finer === true ? { finer: true } : {}),
  };
}

/** The band a volume is stored with: its own, or wide enough to hold a shell
 * wall `depth` deep in its own units, the wall's inner surface and the two
 * voxels the mesher reads around it (at the stored detail) inside the stored
 * distances, which hold to a voxel short of the band: the wall is then
 * sampled from the grid rather than by exact queries to its triangles. In
 * steps of two voxels, so that editing the wall seldom converts the volume
 * again (conversion takes longer as the band widens), and from the stored
 * voxel alone, so that changing the preview or export detail never does; at
 * most MAX_BAND_VOXELS, beyond which exact queries reach the rest. */
export function storedBand(settings: VolumeSettings, depth: number): number {
  if (!(depth > 0) || !Number.isFinite(depth)) return settings.bandVoxels;
  const needed = Math.ceil((depth / settings.voxelSize + 3) / 2) * 2;
  return Math.max(settings.bandVoxels, Math.min(MAX_BAND_VOXELS, needed));
}

// Old projects used a per-conversion allowance below the fixed 256 MiB job
// budget. Preserve that floor; larger allowances now raise the whole job limit.
export function volumeMemoryLimit(settings: readonly Partial<VolumeSettings>[]): number {
  return Math.max(VOLUME_MEMORY_LIMIT, ...settings.map(value => normalizeVolumeSettings(value).memoryLimitMB * 1024 * 1024));
}
