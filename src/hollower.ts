import { allocate, getGeometryCore, type GeometryCore } from './geometry-core';
import { defaultVolumeSettings, gridSamples, MAX_GRID_SAMPLES, MAX_SAMPLED_CELLS, sampledCells, storedBand, VOLUME_TRIANGLE_LIMIT } from './volume-types';

// The Hollower's core (rust/src/hollow.rs). It samples a closed mesh's
// distance once, then makes the inner surface for any wall thickness and
// simplicity: never nearer the outer surface than the thickness, and the
// simpler the smoother, averaging away the outer surface's smaller details.

/** What preparing found: the grid, and the mesh's bounds. */
export type HollowInfo = {
  dims: [number, number, number];
  /** Between samples, in scene units. */
  step: number;
  /** The deepest a sample lies inside: no wall can be thicker. */
  deepest: number;
  min: [number, number, number];
  max: [number, number, number];
  /** Whether previews while a slider moves use a coarser grid. */
  coarse: boolean;
  bytes: number;
  /** Whether the triangles given were cleaned first (they did not pass the print check), and how many there are now. */
  cleaned: boolean;
  triangles: number;
  /** Whether those pass the print check by themselves (null: not checked); a hollow of them can pass only if they do. */
  outerPasses: boolean | null;
  /** Whether some lie inside other shells (overlapping shapes): the wall is measured from the union's outside. */
  buried: boolean;
};
/** An inner surface: corners with normals and the wall's thickness there (from the grid). */
export type InnerSurface = {
  positions: Float32Array; normals: Float32Array; walls: Float32Array; index: Uint32Array;
  /** The thinnest wall at a corner, from the grid (Infinity without a cavity). */
  thinnest: number;
  /** Cavities kept, and pockets too small to keep (left solid). */
  cavities: number; pockets: number;
};
/** The hollow mesh to hand out: the outer triangles as they came and the inner surface. */
export type HollowMesh = {
  positions: Float32Array; index: Uint32Array;
  /** Triangles of the inner surface (before any cleaning). */
  inner: number;
  /** Whether Mesh Master's cleaning ran, and what it left. */
  cleaned: boolean; unfixed: number; tangled: number;
  /** The tolerance cleaning tested at (0 without cleaning). */
  tolerance: number;
  /** The thinnest wall at a corner of the inner surface, measured exactly. */
  thinnest: number;
};
export type Hollow = {
  info: HollowInfo;
  /** The inner surface for `thickness` and simplicity `radius` (scene units). */
  inner(thickness: number, radius: number, coarse: boolean): InnerSurface;
  /** Makes up to `budget` distances exact for walls near `thickness`, so a
   * slider let go there shows full detail sooner; 0 when there is no more to do. */
  warm(thickness: number, radius: number, budget: number): number;
  /** The hollow mesh at full detail; cleaned as Mesh Master cleans when `minAngle` is above 0. */
  finish(thickness: number, radius: number, minAngle?: number): HollowMesh;
  release(): void;
};

function lastError(wasm: GeometryCore) {
  const start = wasm.nv_error(), bytes = new Uint8Array(wasm.memory.buffer);
  let end = start;
  while (end < bytes.length && bytes[end]) end++;
  return new TextDecoder().decode(bytes.subarray(start, end)) || 'The Hollower stopped.';
}
function numbers(wasm: GeometryCore, count: number, read: (pointer: number) => number): number[] {
  const pointer = allocate(wasm, count * 8);
  try {
    if (read(pointer) < 0) throw new Error('The Hollower holds no result.');
    return Array.from(new Float64Array(wasm.memory.buffer, pointer, count));
  } finally { wasm.nv_free(pointer, count * 8); }
}

// The Rust module holds one hollow at a time: the latest.
let latest = 0;

/** Prepares `triangles` (nine floats each, closed) on at most `samples`
 * samples; triangles that do not pass the print check are cleaned first, as
 * Mesh Master cleans them (no angle under `minAngle` it can fix), unless
 * `minAngle` is 0, so the hollow meshes made from them pass as they are.
 * Throws, saying why, for a mesh it cannot take. */
export function prepareHollow(triangles: Float32Array, samples: number, minAngle = 10): Hollow {
  const wasm = getGeometryCore();
  const size = Math.max(4, triangles.byteLength);
  const p = allocate(wasm, size);
  let code: number;
  try {
    new Float32Array(wasm.memory.buffer, p, triangles.length).set(triangles);
    code = wasm.nv_hollow_prepare(p, triangles.length, samples, minAngle);
  } finally { wasm.nv_free(p, size); }
  if (code !== 0) throw new Error(lastError(wasm));
  const token = ++latest;
  const held = () => { if (token !== latest) throw new Error('The Hollower has started on another mesh.'); };
  const n = numbers(wasm, 20, out => wasm.nv_hollow_info(out));
  const info: HollowInfo = {
    dims: [n[0], n[1], n[2]], step: n[3], deepest: n[7],
    min: [n[8], n[9], n[10]], max: [n[11], n[12], n[13]], coarse: n[14] !== 0, bytes: n[15], cleaned: n[16] !== 0, triangles: n[17],
    outerPasses: n[18] < 0 ? null : n[18] !== 0, buried: n[19] !== 0,
  };
  return {
    info,
    inner(thickness, radius, coarse) {
      held();
      if (wasm.nv_hollow_inner(thickness, radius, coarse ? 1 : 0) < 0) throw new Error(lastError(wasm));
      const [vertices, corners, thinnest, cavities, pockets] = numbers(wasm, 5, out => wasm.nv_hollow_inner_sizes(out));
      const sizes = [vertices * 12, vertices * 12, vertices * 4, corners * 4].map(bytes => Math.max(4, bytes));
      const pointers: number[] = [];
      try {
        for (const bytes of sizes) pointers.push(allocate(wasm, bytes, () => wasm.nv_hollow_inner_take(0, 0, 0, 0)));
        wasm.nv_hollow_inner_take(pointers[0], pointers[1], pointers[2], pointers[3]);
        const memory = wasm.memory.buffer;
        return {
          positions: new Float32Array(memory, pointers[0], vertices * 3).slice(),
          normals: new Float32Array(memory, pointers[1], vertices * 3).slice(),
          walls: new Float32Array(memory, pointers[2], vertices).slice(),
          index: new Uint32Array(memory, pointers[3], corners).slice(),
          thinnest, cavities, pockets,
        };
      } finally { pointers.forEach((pointer, k) => wasm.nv_free(pointer, sizes[k])); }
    },
    warm(thickness, radius, budget) {
      held();
      return Math.max(0, wasm.nv_hollow_warm(thickness, radius, budget));
    },
    finish(thickness, radius, minAngle = 0) {
      held();
      if (wasm.nv_hollow_finish(thickness, radius, minAngle) < 0) throw new Error(lastError(wasm));
      const [vertices, corners, inner, unfixed, tangled, tolerance, thinnest, cleaned] = numbers(wasm, 8, out => wasm.nv_hollow_finished(out));
      const sizes = [vertices * 12, corners * 4].map(bytes => Math.max(4, bytes));
      const pointers: number[] = [];
      try {
        for (const bytes of sizes) pointers.push(allocate(wasm, bytes, () => wasm.nv_hollow_finished_take(0, 0)));
        wasm.nv_hollow_finished_take(pointers[0], pointers[1]);
        return {
          positions: new Float32Array(wasm.memory.buffer, pointers[0], vertices * 3).slice(),
          index: new Uint32Array(wasm.memory.buffer, pointers[1], corners).slice(),
          inner, cleaned: cleaned !== 0, unfixed, tangled, tolerance, thinnest,
        };
      } finally { pointers.forEach((pointer, k) => wasm.nv_free(pointer, sizes[k])); }
    },
    release() { if (token === latest) wasm.nv_hollow_release(); },
  };
}

// The sliders. Thickness runs from about two samples to just under the
// deepest point, spaced by ratio (each notch the same share thicker), so a
// few millimetres get as much of the slider as many centimetres; simplicity
// from 0 to 100, its radius growing with the square, so the gentle end,
// where details go, gets most of the slider.
export const RANGE = 1000;
export type ThicknessRange = { min: number; max: number; initial: number };

/** One significant digit (two when it begins with 1): 4, 0.3, 15, 1.2. */
export function roundLength(value: number): number {
  if (!(value > 0) || !Number.isFinite(value)) return value;
  const leading = value / 10 ** Math.floor(Math.log10(value));
  return Number(value.toPrecision(leading < 2 ? 2 : 1));
}

/** The wall with nothing to size it by, in millimetres: a new ball's. */
export const UNSIZED_WALL = 2.5;
/** The step a wall is rounded to where a twentieth of the form is that or more: half a millimetre. */
const WALL_STEP = 0.5;
/** How far short of a half-way size a measured one may fall and still count as on it: a thousandth of it
 * (a mesh's corners lie just inside its form: a ball or a cylinder as meshed, and as the Hollower then
 * measures it, comes out up to about 0.005% short, a twentieth of this allowance),
 * and never as much as a twentieth of a step, so that it moves no size that is nowhere near half-way,
 * however large the form. */
const HAIR = 1e-3, MOST_HAIR = 0.05;

/**
 * The wall a new hollow form starts with, in millimetres, for a form `extent`
 * in size: the one rule (the owner's pick of 13 December), read by a new
 * Shell (export-selection.ts defaultShellWall: the Shell command, and a null
 * set to Shell in the Inspector) and by the Hollower's slider (thicknessRange,
 * within what it can reach). Only for a new shell or hollow: a wall that is
 * set is never worked out again.
 * - A twentieth of the smallest side, to the nearest half millimetre: 2.5 for
 *   a ball 50 mm across, 3 at 60, 3.5 at 70, 5 for a 10 cm pot, 15 at 300.
 *   A size half-way between two goes up (45 mm: 2.5), and so does one
 *   measured a hair short of it (HAIR), so a form sized by its own box and by
 *   its mesh starts at one wall. (To one significant figure, as it was, a new
 *   ball began at 3 mm through Shell, its own 2.5 rounded up, and at 2 mm
 *   through the Hollower, whose mesh measures a hair under 50.)
 * - Where that twentieth is under half a millimetre (a form under 10 mm in
 *   its smallest side), as it was: to one significant figure (roundLength),
 *   so a tiny form still gets a wall in proportion, never none. There too a
 *   half-way size goes up, and one measured a hair short of it (a 5 mm ball:
 *   0.3 mm through Shell and through the Hollower, which began it at 0.2).
 * - With nothing to size it by (no side, or a smallest side that is no size:
 *   nothing, less than nothing, endless or no number), UNSIZED_WALL.
 * So never 0, never negative and never NaN.
 */
export function defaultWall(extent: readonly number[]): number {
  const twentieth = Math.min(...extent) / 20;
  if (!(twentieth > 0) || !Number.isFinite(twentieth)) return UNSIZED_WALL;
  if (twentieth < WALL_STEP) return roundLength(twentieth * (1 + HAIR));
  const steps = twentieth / WALL_STEP;
  return Math.floor(steps + 0.5 + Math.min(steps * HAIR, MOST_HAIR)) * WALL_STEP;
}

/** The thickness the slider can reach, and where it starts (defaultWall). */
export function thicknessRange(info: HollowInfo): ThicknessRange {
  const min = info.step * 1.5;
  const max = Math.max(min * 1.01, info.deepest * 0.95);
  const initial = Math.min(max, Math.max(min, defaultWall(info.max.map((v, k) => v - info.min[k]))));
  return { min, max, initial };
}
export function thicknessAt(at: number, range: ThicknessRange): number {
  const t = Math.min(1, Math.max(0, at / RANGE));
  return range.min * (range.max / range.min) ** t;
}
export function positionOfThickness(thickness: number, range: ThicknessRange): number {
  const t = Math.min(range.max, Math.max(range.min, thickness));
  return Math.round(RANGE * Math.log(t / range.min) / Math.log(range.max / range.min)) + 0;
}
/** The simplicity radius for `percent` (0 to 100): up to the deepest point's depth. */
export function simplicityRadius(percent: number, info: HollowInfo): number {
  const s = Math.min(100, Math.max(0, percent)) / 100;
  return s * s * info.deepest;
}

/** The voxel size for the Hollower's form baked as an SDF (a volume, as To
 * SDF makes): To SDF's Fine detail, the longest side over 128 (the Inspector
 * then names it, and Extra fine or Balanced are a choice away), a little
 * coarser than the Hollower's own measure. */
export function hollowVoxelSize(extent: [number, number, number]): number {
  const longest = Math.max(...extent);
  return Math.max(.00001, (Number.isFinite(longest) && longest > 0 ? longest : 20) / 128);
}

/** The thinnest wall a baked SDF holds, in its voxels: a thinner one's
 * cavity is lost between its grid's samples, and it exports solid (a wall
 * of 0.7 voxel did; one of 1.8 held). */
export const BAKE_WALL_VOXELS = 2;

/** The voxel size a bake takes: Fine (hollowVoxelSize), or as fine as the
 * finest To SDF object in the form (`held`: its voxel in scene units), so a
 * sculpt keeps its detail through a bake. `lowered`: that is finer than one
 * grid of the whole form is of use, and it takes the finest that is: what
 * the mesher takes whole (sampledCells: finer, the object was shown with its
 * meshes drawn and exported 1.5 times coarser than it was stored, two
 * seconds an update) and the converter takes at all (gridSamples; `wall`,
 * its own, widens the band it stores). */
export function bakeVoxelSize(extent: [number, number, number], held = Infinity, wall = 0): { voxel: number; lowered: boolean } {
  const fine = hollowVoxelSize(extent), wanted = held > 0 && held < fine ? held : fine;
  const fits = (voxel: number) => sampledCells(extent, voxel) <= MAX_SAMPLED_CELLS && gridSamples(extent, voxel,
    storedBand({ ...defaultVolumeSettings(), voxelSize: voxel }, wall > 0 ? Math.max(wall, BAKE_WALL_VOXELS * voxel) : 0)) <= MAX_GRID_SAMPLES;
  if (wanted === fine || fits(wanted)) return { voxel: wanted, lowered: false };
  let finer = wanted, coarser = fine;
  for (let i = 0; i < 40; i++) { const between = (finer + coarser) / 2; if (fits(between)) coarser = between; else finer = between; }
  // (A hair coarser than the limit itself: the converter measures the form in float32.)
  return { voxel: Math.min(fine, coarser * 1.000001), lowered: true };
}

/** The wall a bake at `voxel` gives for the wall asked: that, or two voxels
 * where it is thinner (`raised`; rounded up to three digits, as its field
 * then shows it). A wall of 0 is none: solid. Null when the form would keep
 * no cavity its grid can hold inside that wall: under two voxels across
 * (`deepest`: how deep its deepest point lies, where that was measured). */
export function bakeWall(asked: number, voxel: number, deepest = Infinity): { wall: number; raised: boolean } | null {
  if (!(asked > 0)) return { wall: 0, raised: false };
  const floor = BAKE_WALL_VOXELS * voxel, raised = asked < floor, digits = 10 ** (2 - Math.floor(Math.log10(floor)));
  const wall = raised ? Math.ceil(floor * digits - 1e-9) / digits : asked;
  return deepest - wall < voxel ? null : { wall, raised };
}

/** The mesher's refusal of a form past its limits at the detail asked (sdf-layers.ts LIMIT_MESSAGE). */
export const MESHER_LIMIT = /sampling or triangle output limit/;

/** Why a form of `triangles` triangles is too much for one bake, or null
 * where the converter takes it. `volumes`: the To SDF objects in it, named
 * (a ball at Fine exports about 460,000 by itself), or ''. */
export function bakeTriangleRefusal(triangles: number, volumes: string): string | null {
  const count = (value: number) => value.toLocaleString('en-GB');
  return triangles <= VOLUME_TRIANGLE_LIMIT ? null
    : `the form's mesh has ${count(triangles)} triangles, the converter takes ${count(VOLUME_TRIANGLE_LIMIT)} · bake fewer objects at once${volumes ? `, or lower Detail on ${volumes}` : ''}`;
}

/** Why a bake failed, in a bake's words: `message` is the mesher's, the STL
 * writer's or the converter's, which speak of a source mesh that whoever
 * bakes SDF shapes never saw. One it does not know is given back as it is. */
export function bakeFailure(message: string): string {
  return /no mesh surfaces|no objects to export|collapses at STL/.test(message) ? 'nothing of the form is left to bake (its cutters take it all away)'
    : /no resolvable volume surface/.test(message) ? 'the form is thinner than a voxel everywhere, so nothing of it would be left'
    : /closed and consistently wound|degenerate triangle|no reliable enclosed volume/.test(message) ? 'the form\'s surface is not closed, so it has no inside to fill (a mirror or an array can leave it open)'
    : MESHER_LIMIT.test(message) ? 'the mesher cannot take this form even at its lowest detail (it is very large, or very thin for its size)'
    : /exceeds|within the conversion limit/.test(message) ? 'the form is too large or too detailed for one bake (its grid, or the memory it needs, passes what the converter takes): bake it in parts'
    : message;
}

/** A length for people, in millimetres (Esper is millimetres): "4 mm", "0.254 mm", "123 mm". */
export function formatLength(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const magnitude = Math.abs(value);
  const digits = magnitude >= 100 ? 0 : magnitude >= 10 ? 1 : magnitude >= 1 ? 2 : 3;
  const text = Number(value.toFixed(digits)).toLocaleString(undefined, { maximumFractionDigits: digits });
  return `${text} mm`;
}

/** The wall-thickness colour of a corner: pale where the wall is as thin
 * as asked, deepening to terracotta at 1.6 times that and beyond (walls
 * that uneven dry and fire unevenly). */
export function wallColour(wall: number, thickness: number, out: number[] = [0, 0, 0]): number[] {
  const t = Math.min(1, Math.max(0, (wall - thickness) / Math.max(0.6 * thickness, 1e-9)));
  const pale = [0.94, 0.9, 0.82], deep = [0.78, 0.36, 0.2];
  for (let k = 0; k < 3; k++) out[k] = pale[k] + (deep[k] - pale[k]) * t;
  return out;
}
