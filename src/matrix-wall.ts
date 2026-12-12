// Matrix's blocks, step 2 (docs/matrix-blocks.md): the plaster wall, as a shell on each piece of the exploded
// view. Worked out on Matrix's worker, with the fine check, and only when the Wall tick and the Explode slider
// ask for it: how much plaster stands over each point of the surface, where the wall cannot be had, and each
// piece's back and sides as finished triangles that the page only places.
//
// How much plaster stands over a point: the wall (25 mm), straight off the surface, as far as the plaster can go
// before it reaches the middle between this piece and any other piece's surface (the place as near the other
// piece as its own point), whatever angle the two surfaces make: the floor of a crease, a slot, a hole, an arm
// close to the body. Beyond that middle the space is the other piece's, so two pieces' backs never overlap.
// - Where that leaves under the least wall (15 mm, decision 1) the piece is flagged there, red, and the line
//   names the two pieces; between 15 and 25 mm the line says how thin. Never thinned silently, and never said or
//   drawn thicker than it is (to within the points' spacing: the other surface is known only at its points).
// - Across a gap narrower than two walls between two points of one piece (surfaces facing each other, more than
//   120 degrees apart), the plaster is that piece's own core, solid right across (the pick of question 10 of the
//   note: "a core is solid"), and nothing is flagged.
//
// What is drawn for a piece: its back (one tile a point, a wall's height off the surface, the tile grown where
// the back spreads out over a rounded form) and its sides (its seams' faces, as the Seams tick draws them, out to
// the wall, opaque). Only for a piece that comes off: one the check calls stuck, or that waits behind stuck
// ones, has no shell (it stays a striped skin on the form, as in step 1). A shell is never shown sound for a
// piece in doubt: where the check of the solid pieces is not certain of it, a seam of it has no draft or could
// not be judged, or its wall is under the least, the whole shell is striped pale, and the line says why.
import { EXPLODE, EXPLODE_STRIPES, explodePlan } from './matrix-explode';
import { seamFault, seamRibbons, SEAM, type Joggle, type Seams } from './matrix-seams';
import type { CastRays, Removal } from './matrix-removal';
import { blockFaces, blockFrame, blockMeasure, checkOutsides, faceStep, outsidesSaid, withOutsides, BLOCKS_NOT, type BlockFaces, type BlockFrame } from './matrix-blocks';
import { backFaces, backFrame, backsSaid, buttonCounts, checkBacks, excuseWedges, withBacks, LIFTS, type BackFaces, type BackFrame } from './matrix-backs';
import { motherMould, MOTHER_NOT, type MatrixMother } from './matrix-mother';
import { blockLugFaces, blockLugs } from './matrix-lugs';
import { backPlaster, blockPlaster, carveShell, collarRadius, fillDrain, holeAcross, layOutSpare, spareFrame, spareHole, spareRadius, spareShares, spareShell, type MatrixSpare, type SpareLayout } from './matrix-spare';

/** The least wall in millimetres: never under 15 mm (decision 1 of docs/matrix-design.md). */
export const WALL_LEAST_MM = 15;
/** For a core of one piece only: two surfaces of one piece face each other across a gap when their normals are
 * more opposed than this (their cosine), more than 120 degrees apart. (Between two pieces any angle counts:
 * `sharedOf`.) */
export const WALL_OPPOSED = -.5;
/** Two surfaces turn from each other (for `sharedOf`) where their normals are less alike than this (their cosine):
 * by more than about 18 degrees. */
const TURNED = .95;
/** What ends the plaster over a point (`WallMeasure.ends`): the full wall; a core of its own piece across a gap;
 * the middle of a gap shared with another piece (in a chamfered block: the other block); or, in a chamfered block
 * only, the other block met close to a seam, where the plaster is the wedge between the cavity and the seam face,
 * the seam's to judge (matrix-blocks.ts `blockMeasure`). */
export const WALL_END = { full: 0, core: 1, shared: 2, wedge: 3 } as const;
/** Why a piece's shell is striped pale (`MatrixWalls.why`, bits). */
export const WALL_DOUBT = { check: 1, seam: 2, thin: 4, noSeams: 8, size: 16 } as const;

export type WallMeasure = {
  /** For each point, how much plaster stands over it along its normal, in the points' units. */
  height: Float32Array;
  /** For each point, what ends it (`WALL_END`). */
  ends: Uint8Array;
  /** For each point, the piece across the gap (the point's own for a core), or 255 for none. */
  other: Uint8Array;
};

/** How much plaster stands over each point. `points`: position and unit outward normal, six floats each;
 * `piece`: each point's piece; `spacing`: about how far apart the points are; `wall`: the wall's thickness.
 * Straight off each point: the wall, or less where a core of its own piece ends it (`coresOf`) or where it
 * reaches the middle between it and another piece (`sharedOf`). The same answer for the same points, always. */
export function measureWalls(points: Float32Array, piece: ArrayLike<number>, spacing: number, wall: number): WallMeasure {
  const count = Math.floor(points.length / 6), height = new Float32Array(count).fill(wall), ends = new Uint8Array(count), other = new Uint8Array(count).fill(255);
  if (!count || !(spacing > 0) || !(wall > 0)) return { height, ends, other };
  coresOf(points, piece, spacing, wall, height, ends, other);
  sharedOf(points, piece, spacing, wall, height, ends, other);
  return { height, ends, other };
}

/** The cores alone (as `measureWalls` finds them, without the places shared with other pieces). */
export function measureCores(points: Float32Array, piece: ArrayLike<number>, spacing: number, wall: number): WallMeasure {
  const count = Math.floor(points.length / 6), height = new Float32Array(count).fill(wall), ends = new Uint8Array(count), other = new Uint8Array(count).fill(255);
  if (count && spacing > 0 && wall > 0) coresOf(points, piece, spacing, wall, height, ends, other);
  return { height, ends, other };
}

/** The cores: along each point's normal, the first point of the surface met within two walls that faces back (a
 * gap); where it is of the point's own piece, the plaster is that piece's across the gap, and ends here at its
 * middle. A point is met when it lies within a spacing of the line. (A gap whose far side is another piece's is
 * left to `sharedOf`, which finds its middle whatever the angle.) */
function coresOf(points: Float32Array, piece: ArrayLike<number>, spacing: number, wall: number, height: Float32Array, ends: Uint8Array, other: Uint8Array): void {
  const count = height.length;
  const cell = spacing * 1.5, inverse = 1 / cell, reach = 2 * wall, near = spacing, near2 = near * near, skip = spacing * .5;
  // The points by cell: a hash of the cell, chained (as matrix-seams.ts seamSurface).
  let size = 64;
  while (size < count * 2) size *= 2;
  const head = new Int32Array(size).fill(-1), next = new Int32Array(count), cells = new Int32Array(count * 3);
  const slot = (x: number, y: number, z: number) => (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & (size - 1);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = count - 1; i >= 0; i--) {
    const x = cells[i * 3] = Math.floor(points[i * 6] * inverse), y = cells[i * 3 + 1] = Math.floor(points[i * 6 + 1] * inverse), z = cells[i * 3 + 2] = Math.floor(points[i * 6 + 2] * inverse);
    const h = slot(x, y, z);
    next[i] = head[h]; head[h] = i;
    if (x < lo[0]) lo[0] = x; if (x > hi[0]) hi[0] = x; if (y < lo[1]) lo[1] = y; if (y > hi[1]) hi[1] = y; if (z < lo[2]) lo[2] = z; if (z > hi[2]) hi[2] = z;
  }
  // (Each point is looked at once a line: the cells round one step overlap those round the next.)
  const seen = new Int32Array(count).fill(-1);
  for (let i = 0; i < count; i++) {
    const o = i * 6, px = points[o], py = points[o + 1], pz = points[o + 2], nx = points[o + 3], ny = points[o + 4], nz = points[o + 5];
    let best = Infinity, found = -1;
    for (let t = 0; t <= reach + cell && t <= best + 2 * cell; t += cell) {
      const cx = Math.floor((px + t * nx) * inverse), cy = Math.floor((py + t * ny) * inverse), cz = Math.floor((pz + t * nz) * inverse);
      // (Past the points' own box the line never comes back to it.)
      if (cx < lo[0] - 1 || cx > hi[0] + 1 || cy < lo[1] - 1 || cy > hi[1] + 1 || cz < lo[2] - 1 || cz > hi[2] + 1) break;
      for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const x = cx + dx, y = cy + dy, z = cz + dz;
        for (let j = head[slot(x, y, z)]; j >= 0; j = next[j]) {
          if (seen[j] === i || j === i || cells[j * 3] !== x || cells[j * 3 + 1] !== y || cells[j * 3 + 2] !== z) continue;
          seen[j] = i;
          const q = j * 6, vx = points[q] - px, vy = points[q + 1] - py, vz = points[q + 2] - pz, along = vx * nx + vy * ny + vz * nz;
          if (!(along > skip && along < reach && along < best)) continue;
          if (vx * vx + vy * vy + vz * vz - along * along > near2) continue;
          // (It faces back across the gap: its normal opposed to this one's, and turned towards this point.)
          if (points[q + 3] * nx + points[q + 4] * ny + points[q + 5] * nz > WALL_OPPOSED) continue;
          if (points[q + 3] * vx + points[q + 4] * vy + points[q + 5] * vz > 0) continue;
          best = along; found = j;
        }
      }
    }
    if (found < 0 || piece[found] !== piece[i]) continue;
    height[i] = Math.min(wall, best / 2);
    ends[i] = WALL_END.core;
    other[i] = piece[found];
  }
}

/** Where each point's plaster meets another piece's: straight off the point, at `t` along its normal, the place
 * is as near another piece's point `q` as its own point when t = |q − p|² / (2 n·(q − p)) (the plane midway
 * between the two points), for every `q` the normal leans towards. The least such `t` under the plaster already
 * found ends it there (`WALL_END.shared`, the other piece). Only points within the ball of radius `wall` round
 * p + wall·n can end it within the wall, so only the cells round that ball are looked at.
 * The other surface is known only at its points, about a spacing apart. Where it turns from this point's own
 * surface (a crease, a fin's side), each of its points stands for the surface half a spacing round it: it is
 * taken as far towards this point as that, within its own surface, so that the plaster is never said thicker
 * than it is by more than the gaps between the points leave unknown. (Not where the two surfaces lie as one, as
 * across an ordinary border: there it would end every border's plaster at once.) */
function sharedOf(points: Float32Array, piece: ArrayLike<number>, spacing: number, wall: number, height: Float32Array, ends: Uint8Array, other: Uint8Array): void {
  const count = height.length, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count; i++) for (let a = 0; a < 3; a++) { const v = points[i * 6 + a]; if (v < lo[a]) lo[a] = v; if (v > hi[a]) hi[a] = v; }
  // A grid of the points' box in cells of an eighth of the wall, and never under two spacings (fewer for a large
  // box), counted and sorted; for each cell, the box its points lie in and which pieces they are of.
  let cell = Math.max(wall / 8, spacing * 2);
  while (Math.ceil((hi[0] - lo[0]) / cell + 1) * Math.ceil((hi[1] - lo[1]) / cell + 1) * Math.ceil((hi[2] - lo[2]) / cell + 1) > 400_000) cell *= 1.26;
  const nx = Math.ceil((hi[0] - lo[0]) / cell) + 1, ny = Math.ceil((hi[1] - lo[1]) / cell) + 1, nz = Math.ceil((hi[2] - lo[2]) / cell) + 1;
  const start = new Int32Array(nx * ny * nz + 1), order = new Int32Array(count), at = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    at[i] = Math.floor((points[i * 6] - lo[0]) / cell) + nx * (Math.floor((points[i * 6 + 1] - lo[1]) / cell) + ny * Math.floor((points[i * 6 + 2] - lo[2]) / cell));
    start[at[i] + 1]++;
  }
  for (let c = 0; c < nx * ny * nz; c++) start[c + 1] += start[c];
  const fill = start.slice(0, nx * ny * nz);
  for (let i = 0; i < count; i++) order[fill[at[i]]++] = i;
  // (The points' places in that order, so a cell's are read together.)
  const sorted = new Float32Array(count * 6), owner = new Uint8Array(count), reach = spacing / 2;
  for (let n = 0; n < count; n++) { const i = order[n]; sorted.set(points.subarray(i * 6, i * 6 + 6), n * 6); owner[n] = piece[i]; }
  const cells = nx * ny * nz, box = new Float32Array(cells * 6), mask = new Uint32Array(cells);
  for (let c = 0; c < cells; c++) {
    if (start[c] === start[c + 1]) continue;
    box.fill(Infinity, c * 6, c * 6 + 3); box.fill(-Infinity, c * 6 + 3, c * 6 + 6);
    for (let n = start[c]; n < start[c + 1]; n++) {
      mask[c] |= 1 << (owner[n] & 31);
      for (let a = 0; a < 3; a++) { const v = sorted[n * 6 + a]; if (v < box[c * 6 + a]) box[c * 6 + a] = v; if (v > box[c * 6 + 3 + a]) box[c * 6 + 3 + a] = v; }
    }
  }
  for (let i = 0; i < count; i++) {
    const o = i * 6, px = points[o], py = points[o + 1], pz = points[o + 2], nxi = points[o + 3], nyi = points[o + 4], nzi = points[o + 5], k = piece[i];
    let best = height[i], who = -1;
    if (!(best > 0)) continue;
    // The ball that can hold such a point: centre p + best·n, radius best (it shrinks as nearer ones are found,
    // but its cells are fixed at the start).
    const cx = px + best * nxi, cy = py + best * nyi, cz = pz + best * nzi;
    const x0 = Math.max(0, Math.floor((cx - best - lo[0]) / cell)), x1 = Math.min(nx - 1, Math.floor((cx + best - lo[0]) / cell));
    const y0 = Math.max(0, Math.floor((cy - best - lo[1]) / cell)), y1 = Math.min(ny - 1, Math.floor((cy + best - lo[1]) / cell));
    const z0 = Math.max(0, Math.floor((cz - best - lo[2]) / cell)), z1 = Math.min(nz - 1, Math.floor((cz + best - lo[2]) / cell));
    const own = 1 << (k & 31);
    for (let z = z0; z <= z1; z++) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const c = x + nx * (y + ny * z);
      if (!(mask[c] & ~own)) continue;
      // (Only a cell whose box, grown by the half spacing a point may be taken towards this one, reaches into the
      // ball as it now is, and lies at least in part on the side the normal leans to.)
      const b = c * 6, sx = px + best * nxi, sy = py + best * nyi, sz = pz + best * nzi;
      const ex = Math.max(box[b] - reach - sx, 0, sx - box[b + 3] - reach), ey = Math.max(box[b + 1] - reach - sy, 0, sy - box[b + 4] - reach), ez = Math.max(box[b + 2] - reach - sz, 0, sz - box[b + 5] - reach);
      if (ex * ex + ey * ey + ez * ez >= best * best) continue;
      if ((nxi > 0 ? box[b + 3] : box[b]) * nxi + (nyi > 0 ? box[b + 4] : box[b + 1]) * nyi + (nzi > 0 ? box[b + 5] : box[b + 2]) * nzi + reach <= px * nxi + py * nyi + pz * nzi) continue;
      for (let n = start[c], to = start[c + 1]; n < to; n++) {
        if (owner[n] === k) continue;
        const q = n * 6, mx = sorted[q + 3], my = sorted[q + 4], mz = sorted[q + 5];
        let dx = sorted[q] - px, dy = sorted[q + 1] - py, dz = sorted[q + 2] - pz;
        if (mx * nxi + my * nyi + mz * nzi < TURNED) {
          // (Towards this point within its own surface, by up to half a spacing.)
          const off = dx * mx + dy * my + dz * mz, wx = -(dx - off * mx), wy = -(dy - off * my), wz = -(dz - off * mz), w = Math.hypot(wx, wy, wz);
          if (w > 1e-9) { const step = Math.min(reach, w) / w; dx += wx * step; dy += wy * step; dz += wz * step; }
        }
        const lean = dx * nxi + dy * nyi + dz * nzi;
        if (!(lean > 0)) continue;
        const d2 = dx * dx + dy * dy + dz * dz;
        // (t = d2 / (2 lean) < best, without the division.)
        if (d2 < 2 * lean * best) { best = d2 / (2 * lean); who = n; }
      }
    }
    if (who < 0) continue;
    height[i] = best; ends[i] = WALL_END.shared; other[i] = owner[who];
  }
}

/** Two pieces whose plaster meets in a gap narrower than two walls: the pieces (lower first), the least plaster
 * either has there, how many points have less than the least wall, and where the thinnest of them is (xyz). */
export type WallPair = [a: number, b: number, least: number, thin: number, x: number, y: number, z: number];

/** The pairs of pieces that share a gap, from the measure: in order of the pieces. `least`: the least wall. */
export function wallPairs(measure: WallMeasure, points: Float32Array, piece: ArrayLike<number>, least: number): WallPair[] {
  const pairs = new Map<number, WallPair>();
  for (let i = 0; i < measure.height.length; i++) {
    if (measure.ends[i] !== WALL_END.shared) continue;
    const a = Math.min(piece[i], measure.other[i]), b = Math.max(piece[i], measure.other[i]), key = a * 256 + b, h = measure.height[i];
    let pair = pairs.get(key);
    if (!pair) { pair = [a, b, Infinity, 0, 0, 0, 0]; pairs.set(key, pair); }
    if (h < least) pair[3]++;
    if (h < pair[2]) { pair[2] = h; pair[4] = points[i * 6]; pair[5] = points[i * 6 + 1]; pair[6] = points[i * 6 + 2]; }
  }
  return [...pairs.keys()].sort((p, q) => p - q).map(key => pairs.get(key)!);
}

/** A piece's shell: its back and its sides, two triangles a tile or a face, xyz each, a colour (bytes, rgb) a corner. */
export type Shell = { positions: Float32Array; colours: Uint8Array; triangles: number };

/** The wall of one arrangement, as the answer carries it (`MatrixArrangement.walls`). */
export type MatrixWalls = {
  /** The wall and the least wall, and the millimetre, in the scene's units. */
  wall: number; least: number; unit: number;
  /** The pairs of pieces whose plaster meets in a gap (`wallPairs`). */
  pairs: WallPair[];
  /** For each piece, how many of its points are its own core (solid across a narrow place). */
  cores: number[];
  /** For each piece, why its shell is striped pale (`WALL_DOUBT` bits; 0: shown plain). */
  why: Uint8Array;
  /** For each piece, its shell; null for one that has none (it stays on the form: stuck, behind, unchecked). */
  shells: (Shell | null)[];
  /** Milliseconds: measuring the wall, building the shells. */
  timings: Record<string, number>;
  /** For two pieces, where blocks were asked for (`WallInput.blocks`): whether the shells are the chamfered blocks
   * of step 3, their size (across at the widest, along the box's two sides; each block's height from there to its
   * back, in the scene's units), or why not (`BLOCKS_NOT`). */
  blocks?: { made: true; across: [number, number]; tall: [number, number] } | { made: false; why: number };
  /** For three pieces or more, where backs were asked for (`WallInput.backs`): the shells are the backs of step 4,
   * for a mother mould lifting along the scene's axis `lift` (matrix-backs.ts `LIFTS`), with `buttons` on each
   * piece, `across` and `deep` (in the scene's units); and how many points' thin plaster was found to be the wedge
   * beside a sound seam (`wedges`, question 23). With the Mother tick, the pieces left with no button only because
   * their places were kept clear of the pour opening (`cleared`, matrix-backs.ts), where there are any. */
  backs?: { made: true; lift: number; buttons: number[]; across: number; deep: number; wedges: number; cleared?: number[] } | { made: false; why: number; across: number };
  /** With the blocks made and checked, or the backs: the check of the solid pieces with the blocks' outsides (or
   * the backs) added (matrix-blocks.ts `withOutsides`, matrix-backs.ts `withBacks`). The exploded view follows it
   * while they are shown. */
  removal?: Removal;
  /** Where the mother mould was asked for (`WallInput.mother`): its two halves over the backs (matrix-mother.ts;
   * docs/matrix-mother.md, step 1), or why there is none (two pieces, or no backs). */
  mother?: MatrixMother;
  /** With the two chamfered blocks made: their clamp lugs on the parting faces (docs/matrix-mother.md, step 2, pick
   * 19), each block's as triangles to place with its shell, drawn only while the Mother tick is on (pick 20); how
   * many were placed, how many the rules asked for, and how many of those could not go (the parting leaning 15
   * degrees or more there, or no room on the side); and where a gap round the rim is still over 120 mm, the widest,
   * in millimetres. Small: worked out with the blocks every time. */
  lugs?: { shells: (Shell | null)[]; placed: number; wanted: number; steep: number; gap?: number };
  /** Only where asked (`WallInput.mother` or `WallInput.spare`: the Mother tick, pick 29), with the blocks or the backs
   * made: the pour opening, the spare carved into them, and the filling and draining check (docs/matrix-mother.md, step
   * 3; matrix-spare.ts). */
  spare?: MatrixSpare;
};

/** A colour of the palette ('#rrggbb') as the page's graphics take it (linear, 0 to 1 each). */
export function linearColour(hex: string): [number, number, number] {
  const value = parseInt(hex.replace('#', ''), 16), linear = (c: number) => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
  return [linear(((value >> 16) & 255) / 255), linear(((value >> 8) & 255) / 255), linear((value & 255) / 255)];
}

export type WallInput = {
  points: Float32Array; piece: ArrayLike<number>; pieces: number; spacing: number;
  /** The wall, the least wall and the millimetre, in the points' units. */
  wall: number; least: number; unit: number;
  /** The check of the solid pieces' answer for this arrangement: without one nothing is built. */
  removal: Removal;
  /** The seams of this arrangement, as the check of the solid pieces used them (with their joggle laid). */
  seams?: Seams;
  /** The joggle's sizes in the points' units (the land is drawn on the sides). */
  joggle?: Joggle | null;
  /** Each piece's colour (linear, 0 to 1 each). */
  colours: ArrayLike<number>[];
  /** Called between steps on a large surface: the worker hears its messages, and the job stops if no longer wanted. */
  breathe?: () => Promise<void>;
  /** For two pieces: make them chamfered blocks (step 3 of docs/matrix-blocks.md), with the pieces' pulls, and the
   * check of the solid pieces run on their outsides against each other and, with `cast`, against the form. */
  blocks?: { pulls: ArrayLike<number>; cast?: CastRays };
  /** For three pieces or more: give them backs with buttons for a mother mould (step 4 of docs/matrix-blocks.md),
   * with the pieces' pulls, and the check of the solid pieces run on the real pieces with their backs against each
   * other and, with `cast`, against the form. `buttons`: their size in millimetres (across, deep). */
  backs?: { pulls: ArrayLike<number>; cast?: CastRays; buttons?: { across: number; deep: number } };
  /** Told the blocks' or the backs' layout once it is made (Make blocks, step 5 of docs/matrix-blocks.md, makes the
   * solids from it on the worker). Nothing of it goes into the answer. */
  laidOut?: (layout: { block?: BlockFrame; back?: BackFrame; spare?: SpareLayout }) => void;
  /** The mother mould over the backs (docs/matrix-mother.md, step 1): its two halves, for three pieces or more with
   * their backs made; said to be none for two pieces, or where there are no backs. Nothing of it otherwise. */
  mother?: boolean;
  /** With `mother`: the mould's size over the model's (Stats' size basis), at which a half too large for the printer is
   * split into sections (docs/matrix-mother.md, step 4, pick 17); 1 where not given. */
  motherScale?: number;
  /** The pour opening and its spare (docs/matrix-mother.md, step 3) and the filling and draining check, without the
   * mother mould (Make blocks with the Mother tick); with `mother` as well. With neither, nothing of it: the backs'
   * buttons, the shells and the check are those of the wall alone. */
  spare?: boolean;
};

/** Which pieces' shells are in doubt, and why (`WALL_DOUBT` bits): the check's own doubt (as the exploded view
 * stripes it), a seam of the piece that is not sound all along (no draft, or not judged, or a border too short to
 * judge), no seams at all to close its sides, or a wall under the least. */
export function shellDoubts(pieces: number, state: ArrayLike<number>, seams: Seams | undefined, pairs: WallPair[]): Uint8Array {
  const why = new Uint8Array(pieces);
  for (let k = 0; k < pieces; k++) if (state[k] === EXPLODE.doubt) why[k] |= WALL_DOUBT.check;
  if (!seams) why.fill(WALL_DOUBT.noSeams);
  else {
    for (const [a, b, , stretches, unjudged] of seams.pairs) if (stretches > 0 || (unjudged ?? 0) > 0 || seamFault(seams, a, b) !== SEAM.sound) { if (a < pieces) why[a] |= WALL_DOUBT.seam; if (b < pieces) why[b] |= WALL_DOUBT.seam; }
    for (const [a, b] of seams.short ?? []) { if (a < pieces) why[a] |= WALL_DOUBT.seam; if (b < pieces) why[b] |= WALL_DOUBT.seam; }
  }
  for (const [a, b, , thin] of pairs) if (thin > 0) { if (a < pieces) why[a] |= WALL_DOUBT.thin; if (b < pieces) why[b] |= WALL_DOUBT.thin; }
  return why;
}

/** Why a shell is in doubt, in words (`WALL_DOUBT` bits): "not certain, thin wall". */
export function doubtWords(bits: number): string {
  return [bits & WALL_DOUBT.check ? 'not certain' : '', bits & WALL_DOUBT.seam ? 'a seam not sound' : '', bits & WALL_DOUBT.noSeams ? 'no seams to close its sides' : '', bits & WALL_DOUBT.thin ? 'thin wall' : '', bits & WALL_DOUBT.size ? 'no backs at this size' : ''].filter(Boolean).join(', ');
}

/** The colour of a point's back: red where its wall is under the least; striped pale where the piece is in doubt;
 * otherwise the piece's own, a little darker than its cavity face, lit by which way it faces. */
const RED = EXPLODE_STRIPES[EXPLODE.stuck], PALE = EXPLODE_STRIPES[EXPLODE.doubt];

/** The wall of one arrangement: measured, judged and built (see the file's head). */
export async function buildWalls(input: WallInput): Promise<MatrixWalls> {
  const { points, piece, pieces, spacing, wall, least } = input, count = Math.min(piece.length, Math.floor(points.length / 6));
  const timings: Record<string, number> = {};
  let lapped = performance.now();
  const lap = (step: string) => { const now = performance.now(); timings[step] = (timings[step] ?? 0) + now - lapped; lapped = now; };
  // Two pieces, asked as blocks: the chamfered blocks laid out, their faces, and the check of the solid pieces run
  // on their outsides (matrix-blocks.ts). Where they cannot be made, the shells as before, and the line says why.
  const frame = input.blocks && pieces === 2 ? await blockFrame({ points: points.subarray(0, count * 6), piece, pulls: input.blocks.pulls, seams: input.seams, wall, spacing, unit: input.unit, breathe: input.breathe }) : null;
  let faces: [BlockFaces, BlockFaces] | null = null, removal = input.removal, checked: Removal | undefined;
  // (The stripes of doubt: as the tiles' on a shell; on a block's large faces, twice as far as its faces are divided.)
  let stripe = spacing * 8;
  if (frame?.made) {
    Object.assign(timings, frame.timings); lapped = performance.now();
    await input.breathe?.();
    const behind = (input.joggle ? input.joggle.height / 2 : 0) + spacing / 2;
    const step = faceStep(frame);
    stripe = 2 * step;
    faces = [blockFaces(frame, 0, step, behind), blockFaces(frame, 1, step, behind)];
    lap('faces');
    await input.breathe?.();
    // (Only where an order was found: blocks the check already calls stuck stay on the form whatever their outsides do.)
    if (input.removal.order) {
      const outsides = await checkOutsides(frame, faces, points.subarray(0, count * 6), piece, input.blocks!.pulls, input.blocks!.cast, input.breathe);
      removal = checked = withOutsides(input.removal, outsides);
      lap('outsides');
    }
  }
  // Three pieces or more, asked with backs: the backs laid out for a mother mould, with their buttons, their faces,
  // and the check of the solid pieces run on the real pieces with them (matrix-backs.ts).
  // (The pour opening at the form's top, only with the Mother tick (pick 30): the backs' buttons then keep clear of its
  // spare and the mother mould's hole over it, as wide as that hole is at the spare's foot (the spare laid into the
  // backs before their buttons are cut). Without the tick nothing of it, and the backs are the wall's alone.)
  const casting = input.spare === true || input.mother === true, opening = casting ? spareFrame(points, count, input.unit, spacing) : null;
  const avoid = opening ? { at: opening.at, radius: (made: BackFrame) => collarRadius(layOutSpare(opening, backPlaster(made, piece), 4 * wall), 0) } : undefined;
  const laid = input.backs && pieces >= 3 && !frame ? await backFrame({ points: points.subarray(0, count * 6), piece, pieces, pulls: input.backs.pulls, seams: input.seams, wall, spacing, unit: input.unit,
    buttons: input.backs.buttons, flagged: input.removal.flagged, breathe: input.breathe, ...(avoid ? { avoid } : {}) }) : null;
  // (Too large to be worked out to the full wall: the shells of step 2, every one in doubt, and the line says why.)
  const backed: BackFrame | null = laid?.made ? laid : null;
  let pieceBacks: BackFaces[] | null = null;
  if (backed) {
    Object.assign(timings, Object.fromEntries(Object.entries(backed.timings).map(([step, ms]) => [`backs.${step}`, ms]))); lapped = performance.now();
    await input.breathe?.();
    pieceBacks = await backFaces(backed, piece, input.breathe);
    stripe = Math.max(spacing * 8, backed.g * 4);
    lap('faces');
    await input.breathe?.();
    if (input.removal.order) {
      const found = await checkBacks(backed, pieceBacks, points.subarray(0, count * 6), piece, input.backs!.pulls, input.backs!.cast, input.breathe);
      removal = checked = withBacks(input.removal, found);
      lap('outsides');
    }
  }
  const measure = frame?.made ? blockMeasure(frame, points.subarray(0, count * 6), piece, measureCores(points.subarray(0, count * 6), piece, spacing, wall)) : measureWalls(points.subarray(0, count * 6), piece, spacing, wall);
  // (With the backs, the seams' faces part the plaster: beside a sound seam, the thin wedge is the seam's to judge.)
  const wedges = backed ? excuseWedges(measure, points, piece, input.seams, spacing, wall, input.removal.flagged) : 0;
  lap('measure');
  await input.breathe?.();
  const pairs = wallPairs(measure, points, piece, least), cores = new Array<number>(pieces).fill(0);
  for (let i = 0; i < count; i++) if (measure.ends[i] === WALL_END.core && piece[i] < pieces) cores[piece[i]]++;
  // Which pieces come off (as the exploded view has them), and which are in doubt.
  const plan = explodePlan(removal, pieces, [], 0), why = shellDoubts(pieces, plan.state, input.seams, pairs);
  if (laid && !laid.made) for (let k = 0; k < pieces; k++) why[k] |= WALL_DOUBT.size;
  const shells: (Shell | null)[] = [];
  // The backs: a tile a point, as the cavity face's (matrix-explode.ts patchTiles), a wall's height off it and facing
  // out. Grown where the back spreads (over a rounded form the backs' points stand further apart than the
  // surface's), by how far its neighbours' backs stand from its own for each spacing they stand apart on the surface.
  const half = spacing, light = [.35, .45, .82];
  const spread = frame?.made || backed ? null : backSpread(points, count, measure.height, spacing);
  const tiles = new Int32Array(pieces);
  for (let i = 0; i < count; i++) if (piece[i] < pieces) tiles[piece[i]]++;
  for (let k = 0; k < pieces; k++) {
    if (plan.turn[k] < 0) { shells.push(null); continue; }
    const sides = input.seams ? seamRibbons(input.seams, wall, spacing * 1.5, k, undefined, undefined, input.joggle ?? null) : null;
    // (A block: its box and parting face, and a red tile only where its wall is thin. A shell: a tile on its back for every point.)
    const block: BlockFaces | BackFaces | null = faces ? faces[k] : pieceBacks ? pieceBacks[k] : null;
    let backs = tiles[k];
    if (block) { backs = 0; for (let i = 0; i < count; i++) if (piece[i] === k && measure.ends[i] === WALL_END.shared && measure.height[i] < least) backs++; }
    const sideFaces = sides?.faces ?? 0, triangles = backs * 2 + sideFaces * 2 + (block?.triangles ?? 0);
    const positions = new Float32Array(triangles * 9), colours = new Uint8Array(triangles * 9), own = input.colours[k] ?? [.6, .6, .6], doubt = why[k] !== 0;
    let at = 0;
    for (let i = 0; i < count; i++) {
      if (piece[i] !== k) continue;
      if (block && !(measure.ends[i] === WALL_END.shared && measure.height[i] < least)) continue;
      const p = i * 6, h = measure.height[i], nx = points[p + 3], ny = points[p + 4], nz = points[p + 5];
      const x = points[p] + h * nx, y = points[p + 1] + h * ny, z = points[p + 2] + h * nz, size = half * (spread ? spread[i] : 1);
      const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
      let ux: number, uy: number, uz: number;
      if (ax <= ay && ax <= az) { ux = 0; uy = -nz; uz = ny; } else if (ay <= az) { ux = nz; uy = 0; uz = -nx; } else { ux = -ny; uy = nx; uz = 0; }
      const ul = Math.hypot(ux, uy, uz) || 1;
      ux /= ul; uy /= ul; uz /= ul;
      const vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux;
      const shade = .62 + .26 * (nx * light[0] + ny * light[1] + nz * light[2]);
      const thin = measure.ends[i] === WALL_END.shared && h < least;
      const colour = thin ? RED : doubt && Math.floor((x + y + z) / stripe) % 2 === 0 ? PALE : own;
      const lit = thin ? 1 : shade;
      const corner = (a: number, b: number) => {
        positions[at] = x + size * (a * ux + b * vx); positions[at + 1] = y + size * (a * uy + b * vy); positions[at + 2] = z + size * (a * uz + b * vz);
        for (let c = 0; c < 3; c++) colours[at + c] = Math.round(255 * Math.min(1, Math.max(0, colour[c] * lit)));
        at += 3;
      };
      corner(-1, -1); corner(1, -1); corner(1, 1); corner(-1, -1); corner(1, 1); corner(-1, 1);
    }
    // The sides: its seams' faces (slate, the land paler, red where the seam has no draft or was not judged).
    if (sides && sideFaces) {
      positions.set(sides.positions, at);
      for (let n = 0; n < sides.colours.length; n++) colours[at + n] = Math.round(255 * Math.min(1, Math.max(0, sides.colours[n])));
      at += sides.positions.length;
    }
    // The block's box and its parting face off the form: its own colour, lit by which way each faces, striped pale
    // where it is in doubt (the stripes as the tiles', by where each triangle lies).
    if (block) {
      positions.set(block.positions, at);
      for (let n = 0; n < block.triangles; n++) {
        const q = n * 9, cx = (block.positions[q] + block.positions[q + 3] + block.positions[q + 6]) / 3, cy = (block.positions[q + 1] + block.positions[q + 4] + block.positions[q + 7]) / 3, cz = (block.positions[q + 2] + block.positions[q + 5] + block.positions[q + 8]) / 3;
        const colour = doubt && Math.floor((cx + cy + cz) / stripe) % 2 === 0 ? PALE : own;
        const lit = .62 + .26 * (block.normals[n * 3] * light[0] + block.normals[n * 3 + 1] * light[1] + block.normals[n * 3 + 2] * light[2]) + (block.parting[n] ? .06 : 0);
        for (let c = 0; c < 9; c++) colours[at + q + c] = Math.round(255 * Math.min(1, Math.max(0, colour[c % 3] * lit)));
      }
    }
    shells.push({ positions, colours, triangles });
  }
  lap('shells');
  // The pour opening and its spare (step 3 of docs/matrix-mother.md), only with the Mother tick (pick 29), and only
  // into the blocks or the backs: carved into them (each shell's triangles inside it moved to its end, for the page to
  // leave undrawn with the tick and draw without it), each piece's share of it to draw with the shell, and the
  // filling and draining check. Where the pieces are only shells, nothing of it.
  let spare: MatrixSpare | undefined, spareLaid: SpareLayout | undefined;
  const plaster = !opening ? null : frame?.made ? blockPlaster(frame) : backed ? backPlaster(backed, piece) : null;
  if (opening && plaster) {
    await input.breathe?.();
    const filled = fillDrain(points, count, spacing, input.unit, opening);
    const cut = new Array<number>(pieces).fill(0), shares: (Shell | null)[] = new Array(pieces).fill(null);
    const layout = spareLaid = layOutSpare(opening, plaster, 4 * wall), owning = new Set(spareShares(layout));
    for (let k = 0; k < pieces; k++) {
      if (!shells[k]) continue;
      // (Only a piece that has a share of the collar gives up its own back's face inside the collar's outline.)
      const carved = carveShell(layout, shells[k]!, owning.has(k));
      shells[k] = carved.shell; cut[k] = carved.cut;
      shares[k] = spareShell(layout, k, input.colours[k] ?? [.6, .6, .6], why[k] !== 0 ? stripe : 0);
    }
    let collar = 0;
    for (const outside of layout.outside) collar = Math.max(collar, layout.height - outside);
    spare = { at: opening.at, sag: opening.sag, across: 2 * opening.open, tall: layout.height - opening.sag, widest: 2 * spareRadius(layout, layout.height),
      collar, hole: holeAcross(layout), carved: true, pieces: spareShares(layout).filter(k => k < pieces && !!shells[k]), shells: shares, cut,
      pockets: filled.pockets, apart: filled.apart, unit: input.unit > 0 ? input.unit : 1 };
    lap('spare');
  }
  if (frame?.made) input.laidOut?.({ block: frame, ...(spareLaid ? { spare: spareLaid } : {}) });
  else if (backed) input.laidOut?.({ back: backed, ...(spareLaid ? { spare: spareLaid } : {}) });
  // The mother mould over the backs, only where asked: striped pale where any piece under it is not certain, or stays.
  let mother: MatrixMother | undefined;
  if (input.mother === true) {
    await input.breathe?.();
    mother = pieces < 3 ? { made: false, why: MOTHER_NOT.two } : !backed ? { made: false, why: MOTHER_NOT.backs }
      : await motherMould(backed, { colours: input.colours, doubt: why.some(bits => bits !== 0) || Array.from(plan.state).some(state => state !== EXPLODE.slides), breathe: input.breathe, ...(input.motherScale ? { scale: input.motherScale } : {}),
        ...(spareLaid ? { hole: { has: (x: number, y: number, z: number) => spareHole(spareLaid!, x, y, z), across: holeAcross(spareLaid) } } : {}) });
    lap('mother');
  }
  // The blocks' clamp lugs (pick 19), with them: drawn by the page only while the Mother tick is on.
  let lugs: MatrixWalls['lugs'];
  if (frame?.made) {
    const found = blockLugs(frame);
    lugs = { shells: [0, 1].map(k => plan.turn[k] < 0 ? null : blockLugFaces(frame, found, k, input.colours[k] ?? [.6, .6, .6])).map(shell => shell && shell.triangles ? { positions: shell.positions, colours: shell.colours, triangles: shell.triangles } : null),
      placed: found.lugs.length, wanted: found.wanted, steep: found.steep, gap: found.gap / (input.unit > 0 ? input.unit : 1) };
    lap('lugs');
  }
  const blocks = frame ? (frame.made ? { made: true as const, across: frame.across, tall: frame.tall } : { made: false as const, why: frame.why }) : undefined;
  const backing = backed ? { made: true as const, lift: backed.axis, buttons: buttonCounts(backed), across: backed.across, deep: backed.deepness, wedges, ...(backed.cleared?.length ? { cleared: backed.cleared.slice() } : {}) }
    : laid && !laid.made ? { made: false as const, why: laid.why, across: laid.across } : undefined;
  return { wall, least, unit: input.unit, pairs, cores, why, shells, timings, ...(blocks ? { blocks } : {}), ...(backing ? { backs: backing } : {}), ...(checked ? { removal: checked } : {}), ...(mother ? { mother } : {}), ...(lugs ? { lugs } : {}), ...(spare ? { spare } : {}) };
}

/** For each point, how much larger its back's tile is drawn than its cavity tile (1 to 3): the most its
 * neighbours' backs (at this point's height) stand further apart than the neighbours themselves. */
export function backSpread(points: Float32Array, count: number, height: Float32Array, spacing: number): Float32Array {
  const spread = new Float32Array(count).fill(1), reach = spacing * 2, inverse = 1 / reach;
  let size = 64;
  while (size < count * 2) size *= 2;
  const head = new Int32Array(size).fill(-1), next = new Int32Array(count), cells = new Int32Array(count * 3);
  const slot = (x: number, y: number, z: number) => (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & (size - 1);
  for (let i = 0; i < count; i++) {
    const x = cells[i * 3] = Math.floor(points[i * 6] * inverse), y = cells[i * 3 + 1] = Math.floor(points[i * 6 + 1] * inverse), z = cells[i * 3 + 2] = Math.floor(points[i * 6 + 2] * inverse);
    const h = slot(x, y, z);
    next[i] = head[h]; head[h] = i;
  }
  for (let i = 0; i < count; i++) {
    const o = i * 6, h = height[i];
    let most = 1;
    for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const x = cells[i * 3] + dx, y = cells[i * 3 + 1] + dy, z = cells[i * 3 + 2] + dz;
      for (let j = head[slot(x, y, z)]; j >= 0; j = next[j]) {
        if (j === i || cells[j * 3] !== x || cells[j * 3 + 1] !== y || cells[j * 3 + 2] !== z) continue;
        const q = j * 6, ex = points[q] - points[o], ey = points[q + 1] - points[o + 1], ez = points[q + 2] - points[o + 2], d2 = ex * ex + ey * ey + ez * ez;
        if (d2 > reach * reach || d2 < spacing * spacing * .09) continue;
        // (Not the far side of a thin part.)
        if (points[o + 3] * points[q + 3] + points[o + 4] * points[q + 4] + points[o + 5] * points[q + 5] < 0) continue;
        const bx = ex + h * (points[q + 3] - points[o + 3]), by = ey + h * (points[q + 4] - points[o + 4]), bz = ez + h * (points[q + 5] - points[o + 5]);
        const ratio = Math.sqrt((bx * bx + by * by + bz * bz) / d2);
        if (ratio > most) most = ratio;
      }
    }
    spread[i] = Math.min(3, most);
  }
  return spread;
}

const listed = (pieces: number[]) => { const names = pieces.map(piece => String(piece + 1)); return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`; };
const named = (pieces: number[]) => `piece${pieces.length === 1 ? '' : 's'} ${listed(pieces)}`;
/** A size in whole millimetres: a measured one rounded down (never said thicker than it is), a set one to the nearest. */
const millimetres = (value: number, unit: number, set = false) => `${Math.max(0, set ? Math.round(value / unit) : Math.floor(value / unit + 1e-6))} mm`;

/** The wall in the line's words, after the exploded view's: "Wall: 25 mm all round"; "Wall: under 15 mm between
 * pieces 2 and 3 near Cylinder (6 mm at the least), marked red"; "Wall: down to 19 mm between pieces 1 and 3";
 * and what is not drawn or not sound: "no wall for piece 2 (it stays on the form)", "pieces 1 and 3 striped pale
 * (a seam not sound)". `near`: the name of the shape nearest a place, or null. Never more than was found. */
export function wallSaid(walls: MatrixWalls | undefined, waiting: '' | 'check' | 'walls' = '', near: (at: [number, number, number]) => string | null = () => null): string {
  if (waiting === 'check' || waiting === 'walls' || !walls) return waiting === 'walls' ? 'Wall: fetching…' : 'Wall: waits for the fine check';
  const pieces = walls.shells.length, unit = walls.unit > 0 ? walls.unit : 1, parts: string[] = [];
  const thin = walls.pairs.filter(pair => pair[3] > 0), short = walls.pairs.filter(pair => pair[3] === 0 && pair[2] < walls.wall - 1e-6 * walls.wall);
  const place = (pair: WallPair) => { const name = near([pair[4], pair[5], pair[6]]); return name ? ` near ${name}` : ''; };
  const some = <T>(list: T[], say: (each: T) => string) => list.length > 2 ? `${list.slice(0, 2).map(say).join('; ')}; and ${list.length - 2} more` : list.map(say).join('; ');
  if (thin.length) parts.push(`under ${millimetres(walls.least, unit, true)} ${some(thin, pair => `between pieces ${pair[0] + 1} and ${pair[1] + 1}${place(pair)} (${millimetres(pair[2], unit)} at the least)`)}, marked red`);
  if (short.length) parts.push(`down to ${some(short, pair => `${millimetres(pair[2], unit)} between pieces ${pair[0] + 1} and ${pair[1] + 1}`)}`);
  if (!parts.length) parts.push(`${millimetres(walls.wall, unit, true)} all round`);
  // (Two pieces asked as blocks: what they are, how large, and what their outsides found; or why they are shells.)
  const blocks = walls.blocks;
  if (blocks?.made) {
    const found = outsidesSaid(walls.removal?.outsides), whole = (value: number) => String(Math.max(0, Math.round(value / unit)));
    parts.unshift(`two chamfered blocks, ${whole(blocks.across[0])} × ${whole(blocks.across[1])} mm across, ${whole(blocks.tall[0])} and ${whole(blocks.tall[1])} mm tall${walls.removal?.outsides ? `; ${found || 'their outsides meet nothing as they come off'}` : ''}`);
  } else if (blocks) parts.unshift(`shells, not blocks (${blocks.why === BLOCKS_NOT.pulls ? 'the two pulls are not near enough opposite' : 'no seam parts the two pieces'})`);
  // (Three pieces or more with their backs: the mother mould's lift, the buttons, and what the real pieces met.)
  const backs = walls.backs;
  if (backs && !backs.made) parts.unshift(`shells, not backs (the form is too large, ${millimetres(backs.across, unit, true)} across with its backs, for them to be worked out to the full wall)`);
  else if (backs) {
    const found = backsSaid(walls.removal?.backs), shown = Array.from({ length: pieces }, (_, k) => k).filter(k => walls.shells[k]);
    const by = (n: number) => shown.filter(k => (backs.buttons[k] ?? 0) === n), two = by(2), one = by(1), none = shown.filter(k => !(backs.buttons[k] > 0));
    // (A piece with none: no room on its back facing the lift, or, with the Mother tick, its places kept clear of the pour opening.)
    const cleared = none.filter(k => backs.cleared?.includes(k)), crowded = none.filter(k => !backs.cleared?.includes(k));
    const sized = `${millimetres(backs.across, unit, true)} across and ${millimetres(backs.deep, unit, true)} deep`;
    const buttons = !shown.length ? '' : !one.length && !none.length ? `two buttons on each piece, ${sized}`
      : `buttons ${sized}: ${[two.length ? `two on ${named(two)}` : '', one.length ? `one on ${named(one)}` : '', crowded.length ? `none on ${named(crowded)} (no room on ${crowded.length === 1 ? 'its back' : 'their backs'} facing the lift)` : '', cleared.length ? `none on ${named(cleared)} (kept clear of the pour opening)` : ''].filter(Boolean).join(', ')}`;
    parts.unshift([`backs for a mother mould in two parts lifting off ${LIFTS[backs.lift] ?? ''}`, buttons, walls.removal?.backs ? found || 'the pieces with their backs meet nothing as they come off' : ''].filter(Boolean).join('; '));
  }
  const cored = walls.cores.map((n, k) => n > 0 ? k : -1).filter(k => k >= 0);
  if (cored.length) parts.push(`${named(cored)} ${cored.length === 1 ? 'is' : 'are'} solid across a narrow place`);
  const none = Array.from({ length: pieces }, (_, k) => k).filter(k => !walls.shells[k]);
  if (none.length) parts.push(`no wall for ${named(none)} (${none.length === 1 ? 'it stays' : 'they stay'} on the form)`);
  const reasons = doubtWords;
  const doubted = Array.from({ length: pieces }, (_, k) => k).filter(k => walls.shells[k] && walls.why[k]);
  if (doubted.length) {
    // (Grouped by their reasons, so the line stays short.)
    const groups = new Map<number, number[]>();
    for (const k of doubted) { const group = groups.get(walls.why[k]); if (group) group.push(k); else groups.set(walls.why[k], [k]); }
    parts.push(`${[...groups].map(([bits, group]) => `${named(group)} striped pale (${reasons(bits)})`).join('; ')}`);
  }
  return `Wall: ${parts.join('; ')}`;
}
