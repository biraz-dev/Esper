// Matrix's blocks, step 4 (docs/matrix-blocks.md): backs with buttons for three pieces or more. Worked out on
// Matrix's worker with the fine check, and only when the Wall tick and the Explode slider ask for it, for an
// arrangement of three pieces or more. Two pieces keep step 3's chamfered blocks (matrix-blocks.ts).
//
// The backs follow the form a wall's thickness away (decision 13 of docs/matrix-design.md), smoothed so that a
// mother mould can lift off them. "Lift off" is read in the most cautious way the note allows:
// - The mother mould is two parts, one lifting off each way along one direction (the lift). Its parts' pulls are
//   the lift and its reverse; the lift is one of the scene's three axes, whichever leaves the least plaster.
// - All the backs together are then a solid that each part comes straight off: seen along the lift, every line
//   meets it in one stretch, its top faces up the lift and its underside down it, with the 5 degrees of draft
//   (decision 2) everywhere, the two meeting at a rim where the mother mould parts. Where the form hollows
//   inwards (under a chin, between an arm and the body) the backs fill the hollow in: more plaster there, never a
//   back the mother mould would lock on.
// - The backs stand at least a wall (25 mm) off the form everywhere, at right angles to it: the form offset by a
//   ball of the wall's radius, its top and underside then raised (and lowered) only as far as the draft asks.
//
// How it is laid out: a plan of the form seen along the lift (as matrix-blocks.ts lays the blocks), with the
// form's top and underside at each node; the offset form's top and underside (each node raised by the ball over
// its neighbours); and those drafted (each node no lower than its neighbours' height less the steepest slope 5
// degrees allows, which a drawn triangle can keep: two passes over the plan). The plaster between the form and
// the backs is shared between the pieces in a grid of cells: each cell is the piece whose surface is nearest,
// except beside a seam trusted whole, where the seam's own face parts it (as the check of the solid pieces parts
// the plaster: matrix-removal.ts).
//
// The buttons (pick 12 of the note): two a piece, shallow round hollows in the plaster's back (20 mm across and 5
// mm deep by default; sizes beside the Wall tick), so that nothing stands proud of the plaster to break off; the
// mother mould is raised to fit them. Each hollow's axis is the lift (for a button on the top of the backs) or its
// reverse (on the underside), so the mother mould's part lifts out of it; it sits only where the back faces the
// lift within 30 degrees, wholly on its own piece's back, and as far apart as the piece allows.
//
// What the backs are used for:
// - Drawn: each piece's part of the backs (with its buttons) and, beyond the wall, the faces between two pieces'
//   plaster where a hollow was filled in, as finished triangles the page only places. Its cavity face is its tiles,
//   its sides within the wall its seam ribbons, as in step 2.
// - The check of the solid pieces run on the real pieces (`checkBacks`): each piece, with its back, carried along
//   its pull past every other piece and the cast. The check of the solid pieces already carries the plaster a
//   wall deep over the surface; what the backs add is the plaster beyond it, so that is what is carried here.
import { FIN, MEET, SEAM, type Seams } from './matrix-seams';
import { removalOrder, WHY, type CastRays, type Removal, type RemovalBlock, type RemovalDoubt } from './matrix-removal';
import { PULL } from './matrix-release';
import { WEDGE_CORNER } from './matrix-blocks';

/** The backs' draft: 5 degrees (decision 2 of docs/matrix-design.md: 5 degrees on what Matrix shapes). */
export const BACK_DRAFT = 5 * Math.PI / 180;
/** The steepest a back may stand from one node of the plan to the next, as a rise for each unit across: the
 * cotangent of the draft, over the square root of two, so that no drawn triangle (two of whose sides may each
 * rise at this rate in different ways) stands steeper than 85 degrees. Each back is drafted between 5 and about 7
 * degrees. */
export const LIFT_SLOPE = 1 / Math.tan(BACK_DRAFT) / Math.SQRT2;
/** The buttons' size by default (pick 12 of the note), in millimetres: across, and deep. */
export const BUTTON_ACROSS_MM = 20, BUTTON_DEEP_MM = 5;
/** A button is never deeper than a quarter of its width across: deeper, its sides would stand too steep for the
 * mother mould to lift out of it on a back that leans (and past half, it would hold the mother mould). */
export const BUTTON_DEEPEST = .25;
/** The buttons' sizes as they may be set, in millimetres: across 10 to 40, deep 1 to 10. */
export const BUTTON_RANGE = { across: [10, 40], deep: [1, 10] } as const;

/** The buttons' size as it is made, in millimetres, from the size asked: each within its range (the size to begin
 * with where it is no number), and deep no more than `BUTTON_DEEPEST` of across. The page shows this, and the
 * worker makes this, so the two never differ. */
export function buttonSizes(asked?: { across?: unknown; deep?: unknown } | null): { across: number; deep: number } {
  const within = (value: unknown, [least, most]: readonly [number, number], fallback: number) => typeof value === 'number' && Number.isFinite(value) ? Math.min(most, Math.max(least, value)) : fallback;
  const across = within(asked?.across, BUTTON_RANGE.across, BUTTON_ACROSS_MM), deep = within(asked?.deep, BUTTON_RANGE.deep, BUTTON_DEEP_MM);
  return { across, deep: Math.min(deep, across * BUTTON_DEEPEST) };
}
/** A button sits only where the back faces the lift within 30 degrees (as names on the plaster, section 9 of the
 * design), as a slope. */
const BUTTON_FACING = Math.tan(30 * Math.PI / 180);
/** The scene's three axes, as the lift may be (x, y, z: y is up), and how the line says each. */
export const LIFTS = ['left and right', 'up and down', 'front and back'] as const;
/** The plan's nodes a side at the most: as the blocks' plan (matrix-blocks.ts), about 70; and for choosing the lift, fewer. */
const MOST_NODES = 72, CHOOSE_NODES = 28;
/** Two lifts whose backs hold plaster within this share of each other's are alike (and the pieces' pulls choose). */
const LIFT_ALIKE = 1.05;
/** A cell of the plaster grid that is no piece's: outside the backs, or inside the form. */
const OUT = 255, FORM = 254;
/** A seam's face parts the plaster for the cells within this many walls of its nearest fin. */
const SEAM_REACH = 1.5;
/** A fin's face speaks for the cells within this many spacings of it along the seam (as the check of the solid
 * pieces lets a face speak: matrix-removal.ts `SEAM_ALONG`). Further along, or past a seam's end, the face only
 * guesses where the plaster parts: what passes there is doubt, never a certain block. */
const SEAM_ALONG = 4;
/** The backs are made only where the plaster grid's cell is no more than this part of the wall: coarser, the wall
 * could not be told in it (a form about 0.6 m across or more, at a 25 mm wall). */
const WALL_CELLS = 3;
/** Why there are no backs: the form is too large for the plaster grid to hold the wall. */
export const BACKS_NOT = { size: 1 } as const;
/** A piece's test place is stopped by another piece after this many steps (of a cell) well inside it ("well":
 * the cell and all round it that piece's, so a cell and a half in); a certain block is called on `FEW` of them. */
const BLOCK_STEPS = 2, FEW = 3;
/** A test place counts as on the side of its piece that leads the way it moves when its outward normal turns from
 * that way by no more than this (a cosine just under zero, as for the blocks). */
const LEADING = -.1;

type Vec = [number, number, number];
const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: ArrayLike<number>): Vec => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a: ArrayLike<number>, b: ArrayLike<number>): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const AXES: Vec[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

/** The plan seen along the lift: its nodes, the form's top and underside at each (where it stands over it), the
 * offset form's (a wall off it) and the backs' (drafted). Heights along the lift; -Infinity / Infinity where none. */
export type BackPlan = {
  m: Vec; e1: Vec; e2: Vec;
  u0: number; v0: number; g: number; nu: number; nv: number;
  hit: Uint8Array; top: Float32Array; bottom: Float32Array;
  offTop: Float32Array; offBottom: Float32Array;
  upper: Float32Array; lower: Float32Array;
  /** The plaster inside the backs (form and all), in the points' units cubed. */
  volume: number;
  /** For each point, whether it is a part of the form here (a point that is no number is not). */
  usable: Uint8Array;
};

/** The plan of the form and its backs seen along `m`, at most `most` nodes a side. */
export function backPlan(points: Float32Array, count: number, m: Vec, e1: Vec, e2: Vec, wall: number, spacing: number, most: number): BackPlan {
  const U = new Float64Array(count), V = new Float64Array(count), Z = new Float64Array(count);
  let ulo = Infinity, uhi = -Infinity, vlo = Infinity, vhi = -Infinity, zlo = Infinity, zhi = -Infinity;
  const usable = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const o = i * 6;
    U[i] = points[o] * e1[0] + points[o + 1] * e1[1] + points[o + 2] * e1[2]; V[i] = points[o] * e2[0] + points[o + 1] * e2[1] + points[o + 2] * e2[2]; Z[i] = points[o] * m[0] + points[o + 1] * m[1] + points[o + 2] * m[2];
    // (A point that is no number, or has no direction, is no part of the form here.)
    if (!(Number.isFinite(U[i]) && Number.isFinite(V[i]) && Number.isFinite(Z[i]) && Number.isFinite(points[o + 3] + points[o + 4] + points[o + 5]))) continue;
    usable[i] = 1;
    if (U[i] < ulo) ulo = U[i]; if (U[i] > uhi) uhi = U[i]; if (V[i] < vlo) vlo = V[i]; if (V[i] > vhi) vhi = V[i]; if (Z[i] < zlo) zlo = Z[i]; if (Z[i] > zhi) zhi = Z[i];
  }
  if (!(uhi >= ulo)) { ulo = uhi = vlo = vhi = zlo = zhi = 0; }
  // (Beyond the form's outline: the wall, then as far as the drafted top and underside can run before they meet.)
  const reach = wall + (zhi - zlo + 2 * wall) / (2 * LIFT_SLOPE) + 3 * spacing;
  const u0 = ulo - reach, v0 = vlo - reach;
  const g = Math.max(spacing * 1.5, (uhi - ulo + 2 * reach) / (most - 1), (vhi - vlo + 2 * reach) / (most - 1), (zhi - zlo + 2 * wall + 4 * spacing) / (most - 1));
  const nu = Math.ceil((uhi - ulo + 2 * reach) / g) + 1, nv = Math.ceil((vhi - vlo + 2 * reach) / g) + 1, nodes = nu * nv;
  const hit = new Uint8Array(nodes), top = new Float32Array(nodes).fill(-Infinity), bottom = new Float32Array(nodes).fill(Infinity);
  // Where the form stands over a node, and its top and underside there: each point laid on the plan as the small
  // disc of surface it stands for, tilted as the surface is (as matrix-blocks.ts lays the blocks' plan).
  const r = Math.max(spacing * 1.25, g * .75), around = Math.ceil(r / g);
  for (let i = 0; i < count; i++) {
    if (!usable[i]) continue;
    const o = i * 6, nx = points[o + 3], ny = points[o + 4], nz = points[o + 5];
    const mu = e1[0] * nx + e1[1] * ny + e1[2] * nz, mv = e2[0] * nx + e2[1] * ny + e2[2] * nz, mz = m[0] * nx + m[1] * ny + m[2] * nz;
    const ci = Math.round((U[i] - u0) / g), cj = Math.round((V[i] - v0) / g);
    for (let dj = -around; dj <= around; dj++) for (let di = -around; di <= around; di++) {
      const ii = ci + di, jj = cj + dj;
      if (ii < 0 || jj < 0 || ii >= nu || jj >= nv) continue;
      const du = u0 + ii * g - U[i], dv = v0 + jj * g - V[i], lean = mu * du + mv * dv;
      const rise = Math.abs(mz) > 1e-3 ? -lean / mz : (Math.abs(lean) < r * 1e-3 ? 0 : Infinity);
      if (du * du + dv * dv + rise * rise > r * r) continue;
      const n = ii + nu * jj, z = Z[i] + rise;
      hit[n] = 1; if (z > top[n]) top[n] = z; if (z < bottom[n]) bottom[n] = z;
    }
  }
  // (A node the discs just missed, among nodes they covered, is covered: twice round.)
  for (let pass = 0; pass < 2; pass++) {
    const was = hit.slice();
    for (let jj = 1; jj < nv - 1; jj++) for (let ii = 1; ii < nu - 1; ii++) {
      const n = ii + nu * jj;
      if (was[n]) continue;
      let count2 = 0, hi = -Infinity, lo = Infinity;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const k = n + di + nu * dj; if ((di || dj) && was[k]) { count2++; if (top[k] > hi) hi = top[k]; if (bottom[k] < lo) lo = bottom[k]; } }
      if (count2 >= 5) { hit[n] = 1; top[n] = hi; bottom[n] = lo; }
    }
  }
  // The form offset by a ball of the wall's radius: each node's top is the highest of its neighbours' tops raised by
  // the ball over it (and the underside likewise). (A column of the form is taken as solid between its top and
  // underside: the backs fill it in anyway.)
  const kernel: number[] = [], ring = Math.floor(wall / g);
  for (let dj = -ring; dj <= ring; dj++) for (let di = -ring; di <= ring; di++) { const d2 = (di * di + dj * dj) * g * g; if (d2 <= wall * wall) kernel.push(di, dj, Math.sqrt(wall * wall - d2)); }
  const offTop = new Float32Array(nodes).fill(-Infinity), offBottom = new Float32Array(nodes).fill(Infinity);
  for (let jj = 0; jj < nv; jj++) for (let ii = 0; ii < nu; ii++) {
    const n = ii + nu * jj;
    if (!hit[n]) continue;
    const t = top[n], b = bottom[n];
    for (let k = 0; k < kernel.length; k += 3) {
      const i2 = ii + kernel[k], j2 = jj + kernel[k + 1];
      if (i2 < 0 || j2 < 0 || i2 >= nu || j2 >= nv) continue;
      const w = i2 + nu * j2, h = kernel[k + 2];
      if (t + h > offTop[w]) offTop[w] = t + h;
      if (b - h < offBottom[w]) offBottom[w] = b - h;
    }
  }
  // Drafted: no node lower than a neighbour's height less the slope the draft allows (and the underside no higher
  // than a neighbour's plus it), in two passes over the plan, as a distance is spread over a grid.
  const upper = offTop.slice(), lower = offBottom.slice(), s1 = LIFT_SLOPE * g, s2 = LIFT_SLOPE * g * Math.SQRT2;
  const spread = (from: number, to: number, step: number) => {
    if (upper[from] - step > upper[to]) upper[to] = upper[from] - step;
    if (lower[from] + step < lower[to]) lower[to] = lower[from] + step;
  };
  for (let jj = 0; jj < nv; jj++) for (let ii = 0; ii < nu; ii++) {
    const n = ii + nu * jj;
    if (ii > 0) spread(n - 1, n, s1);
    if (jj > 0) { spread(n - nu, n, s1); if (ii > 0) spread(n - nu - 1, n, s2); if (ii < nu - 1) spread(n - nu + 1, n, s2); }
  }
  for (let jj = nv - 1; jj >= 0; jj--) for (let ii = nu - 1; ii >= 0; ii--) {
    const n = ii + nu * jj;
    if (ii < nu - 1) spread(n + 1, n, s1);
    if (jj < nv - 1) { spread(n + nu, n, s1); if (ii < nu - 1) spread(n + nu + 1, n, s2); if (ii > 0) spread(n + nu - 1, n, s2); }
  }
  let volume = 0;
  for (let n = 0; n < nodes; n++) if (upper[n] > lower[n]) volume += (upper[n] - lower[n]) * g * g;
  return { m, e1, e2, u0, v0, g, nu, nv, hit, top, bottom, offTop, offBottom, upper, lower, volume, usable };
}

/** The frame (e1, e2, m) for lifting along the scene's axis `axis`: right-handed. */
export function liftFrame(axis: number): { m: Vec; e1: Vec; e2: Vec } {
  return { m: AXES[axis], e1: AXES[(axis + 1) % 3], e2: AXES[(axis + 2) % 3] };
}

/** One button: its piece, where its hollow's middle is on the back (xyz, before it is cut), and which way its
 * hollow opens (1: up the lift, on the backs' top; -1: down it, on their underside). */
export type BackButton = [piece: number, x: number, y: number, z: number, side: number];

/** The backs of three pieces or more, laid out (`backFrame`). */
export type BackFrame = BackPlan & {
  made: true;
  /** The scene's axis the mother mould lifts along (0, 1, 2: x, y, z). */
  axis: number;
  /** The plaster grid: cells of the plan's size, in the plan's frame, from height `z0` up, `nz` deep. For each cell:
   * its piece (or `OUT`, `FORM`), whether it lies well inside that piece (it and every cell round it its), whether
   * it lies beyond the wall (further from the surface than the check of the solid pieces carries plaster), and its
   * nearest point of the surface. */
  z0: number; nz: number; label: Uint8Array; deep: Uint8Array; far: Uint8Array; nearest: Int32Array;
  /** For each cell: whether its piece is only guessed by a seam's face beyond the stretch that face speaks for (past a
   * seam's end, or further along it than `SEAM_ALONG`): what passes there is doubt, never a certain block. */
  guess: Uint8Array;
  /** The backs as drawn: their top and underside with the buttons' hollows cut in. */
  drawnUpper: Float32Array; drawnLower: Float32Array;
  buttons: BackButton[];
  /** The pieces left with no button only because every place on their backs with room for one was kept clear of the
   * pour opening (`BackInput.avoid`, the Mother tick); absent where there is none. */
  cleared?: number[];
  /** The buttons' size, across and deep, in the points' units (deep no more than `BUTTON_DEEPEST` of across). */
  across: number; deepness: number;
  wall: number; spacing: number; unit: number;
  pieces: number;
  timings: Record<string, number>;
};

/** No backs (`BACKS_NOT`), and the form's size across that kept them from being made, in the points' units. */
export type BackRefusal = { made: false; why: number; across: number };

export type BackInput = {
  points: Float32Array; piece: ArrayLike<number>; pieces: number; pulls: ArrayLike<number>; seams: Seams | undefined;
  /** The pairs of pieces the check of the solid pieces did not trust the seam of (`Removal.flagged`): their faces
   * part none of the backs' plaster either. */
  flagged?: ArrayLike<ArrayLike<number>>;
  wall: number; spacing: number; unit: number;
  /** The buttons' size in millimetres, across and deep (`BUTTON_ACROSS_MM`, `BUTTON_DEEP_MM` by default). */
  buttons?: { across: number; deep: number };
  /** The lift, if it is not to be chosen (a test): the scene's axis. */
  axis?: number;
  /** Where the pour opening's spare and the mother mould's hole over it go (docs/matrix-mother.md, step 3): no button's
   * hollow reaches within `radius` of the scene's up through `at`, above the height of `at`. `radius` is asked of the
   * backs as laid, before their buttons are cut (the hole's width at the spare's foot). Given only with the Mother
   * tick (pick 30): without it the buttons are the wall's alone. */
  avoid?: { at: ArrayLike<number>; radius: number | ((frame: BackFrame) => number) };
  /** Called now and then in the long loops: the worker hears its messages, and the job stops if no longer wanted. */
  breathe?: () => Promise<void>;
};

/** The backs laid out: the lift chosen, the plan, the plaster shared out among the pieces, and the buttons. */
export async function backFrame(input: BackInput): Promise<BackFrame | BackRefusal> {
  const started = performance.now(), timings: Record<string, number> = {};
  const { points, piece, pieces, wall, spacing, unit: mm } = input, count = Math.min(piece.length, Math.floor(points.length / 6));
  // The lift: of the scene's three axes, the one whose backs hold the least plaster (seen on a coarser plan); of
  // those within a twentieth of the least, the one the pieces' pulls run along most (a piece pulled along the lift
  // has its back facing it, where its buttons can go); and up and down first, where even that is alike.
  let axis = input.axis ?? -1;
  if (!(axis >= 0 && axis <= 2)) {
    // (On a plan fine enough to tell the wall: more nodes for a large form, up to the full plan's.)
    const volumes = [0, 1, 2].map(a => {
      const { m, e1, e2 } = liftFrame(a), coarse = backPlan(points, count, m, e1, e2, wall, spacing, CHOOSE_NODES);
      return coarse.g <= wall / WALL_CELLS ? coarse.volume : backPlan(points, count, m, e1, e2, wall, spacing, MOST_NODES).volume;
    });
    const least = Math.min(...volumes), along = [0, 1, 2].map(a => { let sum = 0; for (let k = 0; k < pieces; k++) sum += Math.abs(input.pulls[k * 3 + a]) / (Math.hypot(input.pulls[k * 3], input.pulls[k * 3 + 1], input.pulls[k * 3 + 2]) || 1); return sum; });
    for (const a of [1, 0, 2]) if (volumes[a] <= least * LIFT_ALIKE && (axis < 0 || along[a] > along[axis] + 1e-6)) axis = a;
    await input.breathe?.();
  }
  timings.lift = performance.now() - started;
  const { m, e1, e2 } = liftFrame(axis), plan = backPlan(points, count, m, e1, e2, wall, spacing, MOST_NODES);
  const { u0, v0, g, nu, nv, upper, lower } = plan, nodes = nu * nv;
  timings.plan = performance.now() - started - timings.lift;
  await input.breathe?.();
  // Too large for the plaster grid to hold the wall (a cell over a third of it): no backs, and the line says so.
  if (!(g <= wall / WALL_CELLS)) return { made: false, why: BACKS_NOT.size, across: Math.max(nu, nv) * g };
  // The plaster grid: from the backs' lowest to their highest, a cell of the plan's size.
  let zlo = Infinity, zhi = -Infinity;
  for (let n = 0; n < nodes; n++) if (upper[n] > lower[n]) { if (lower[n] < zlo) zlo = lower[n]; if (upper[n] > zhi) zhi = upper[n]; }
  if (!(zhi > zlo)) { zlo = 0; zhi = 0; }
  const z0 = zlo - g, nz = Math.ceil((zhi - zlo) / g) + 3, row = nu, slab = nu * nv, cells = slab * nz;
  const PU = new Float32Array(count), PV = new Float32Array(count), PZ = new Float32Array(count), NZ = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const o = i * 6;
    if (!plan.usable[i]) { PU[i] = NaN; continue; }
    PU[i] = dot(e1, points.subarray(o, o + 3)); PV[i] = dot(e2, points.subarray(o, o + 3)); PZ[i] = dot(m, points.subarray(o, o + 3));
    NZ[i * 3] = dot(e1, points.subarray(o + 3, o + 6)); NZ[i * 3 + 1] = dot(e2, points.subarray(o + 3, o + 6)); NZ[i * 3 + 2] = dot(m, points.subarray(o + 3, o + 6));
  }
  const nearest = await nearestOf(PU, PV, PZ, count, u0, v0, z0, g, nu, nv, nz, input.breathe);
  const label = new Uint8Array(cells).fill(OUT), far = new Uint8Array(cells), reachFar = Math.max(0, wall - g);
  for (let c = 0; c < cells; c++) {
    if ((c & 65535) === 65535) await input.breathe?.();
    const i = c % row, j = Math.floor(c / row) % nv, k = Math.floor(c / slab), n = i + nu * j, z = z0 + k * g;
    const p = nearest.index[c];
    if (p >= 0 && nearest.distance[c] >= reachFar * reachFar) far[c] = 1;
    if (!(z < upper[n] && z > lower[n]) || p < 0) continue;
    const du = u0 + i * g - PU[p], dv = v0 + j * g - PV[p], dz = z - PZ[p];
    label[c] = du * NZ[p * 3] + dv * NZ[p * 3 + 1] + dz * NZ[p * 3 + 2] < 0 ? FORM : piece[p];
  }
  // Beside a seam trusted whole, its own face parts the plaster between its two pieces (as in the check of the solid
  // pieces): the plane through the fin that holds the parting line and the way the seam rises, the side its
  // first piece's pull leaves it to.
  // (Only a seam trusted whole, as the check of the solid pieces trusts it: `trustedSeams`.)
  const seams = input.seams, fins = seams?.fins, sound: number[] = [], trusted = trustedSeams(seams, input.flagged);
  if (seams && fins) for (let f = 0; f < fins.length / FIN; f++) if (trusted.has(seams.of[f * 2] * 16 + seams.of[f * 2 + 1]) && seams.of[f * 2] < pieces && seams.of[f * 2 + 1] < pieces) sound.push(f);
  const guess = new Uint8Array(cells);
  if (sound.length) {
    const FU = new Float32Array(sound.length), FV = new Float32Array(sound.length), FZ = new Float32Array(sound.length), FN = new Float32Array(sound.length * 3), FT = new Float32Array(sound.length * 3);
    // (A fin at an end of its seam: no fin follows it, or none leads to it. Its face is carried past the seam's end there.)
    const led = new Uint8Array(fins!.length / FIN);
    for (let f = 0; f < led.length; f++) if (seams!.next[f] >= 0) led[seams!.next[f]] = 1;
    const end = new Uint8Array(sound.length);
    sound.forEach((f, s) => {
      if (seams!.next[f] < 0 || !led[f]) end[s] = 1;
      const t = unit(fins!.subarray(f * FIN + 3, f * FIN + 6));
      FT[s * 3] = dot(e1, t); FT[s * 3 + 1] = dot(e2, t); FT[s * 3 + 2] = dot(m, t);
      const o = f * FIN, a = seams!.of[f * 2], b = seams!.of[f * 2 + 1];
      let n = unit(cross(fins!.subarray(o + 3, o + 6), fins!.subarray(o + 6, o + 9)));
      const pa = [input.pulls[a * 3], input.pulls[a * 3 + 1], input.pulls[a * 3 + 2]], pb = [input.pulls[b * 3], input.pulls[b * 3 + 1], input.pulls[b * 3 + 2]];
      if (dot(n, pa) - dot(n, pb) < 0) n = [-n[0], -n[1], -n[2]];
      FU[s] = dot(e1, fins!.subarray(o, o + 3)); FV[s] = dot(e2, fins!.subarray(o, o + 3)); FZ[s] = dot(m, fins!.subarray(o, o + 3));
      FN[s * 3] = dot(e1, n); FN[s * 3 + 1] = dot(e2, n); FN[s * 3 + 2] = dot(m, n);
    });
    // (The nearest fin is looked for on a grid of twice the cell: a seam's face reaches far further than that.)
    const g2 = 2 * g, nu2 = Math.ceil(nu / 2), nv2 = Math.ceil(nv / 2), nz2 = Math.ceil(nz / 2);
    const byFin = await nearestOf(FU, FV, FZ, sound.length, u0, v0, z0, g2, nu2, nv2, nz2, input.breathe), most = (SEAM_REACH * wall) ** 2;
    for (let c = 0; c < cells; c++) {
      if ((c & 65535) === 65535) await input.breathe?.();
      const own = label[c];
      if (own >= FORM) continue;
      const i = c % row, j = Math.floor(c / row) % nv, k = Math.floor(c / slab), c2 = (i >> 1) + nu2 * ((j >> 1) + nv2 * (k >> 1)), s = byFin.index[c2];
      if (s < 0 || byFin.distance[c2] > most) continue;
      const f = sound[s], a = seams!.of[f * 2], b = seams!.of[f * 2 + 1];
      if (own !== a && own !== b) continue;
      const du = u0 + i * g - FU[s], dv = v0 + j * g - FV[s], dz = z0 + k * g - FZ[s];
      label[c] = du * FN[s * 3] + dv * FN[s * 3 + 1] + dz * FN[s * 3 + 2] >= 0 ? a : b;
      // (Past the seam's end, or further along than its face speaks for: a guess.)
      if (end[s] || Math.abs(du * FT[s * 3] + dv * FT[s * 3 + 1] + dz * FT[s * 3 + 2]) > SEAM_ALONG * spacing + g) guess[c] = 1;
    }
  }
  // Well inside a piece: the cell and every cell round it that piece's.
  const deep = new Uint8Array(cells);
  for (let k = 1; k < nz - 1; k++) {
    if (k % 8 === 0) await input.breathe?.();
    for (let j = 1; j < nv - 1; j++) for (let i = 1; i < nu - 1; i++) {
      const c = i + row * j + slab * k, own = label[c];
      if (own >= FORM) continue;
      let whole = true;
      for (let dk = -1; dk <= 1 && whole; dk++) for (let dj = -1; dj <= 1 && whole; dj++) for (let di = -1; di <= 1; di++) if (label[c + di + row * dj + slab * dk] !== own) { whole = false; break; }
      if (whole) deep[c] = 1;
    }
  }
  timings.share = performance.now() - started - timings.lift - timings.plan;
  await input.breathe?.();
  const frame: BackFrame = { ...plan, made: true, axis, z0, nz, label, deep, far, guess, nearest: nearest.index, drawnUpper: upper.slice(), drawnLower: lower.slice(), buttons: [],
    across: 0, deepness: 0, wall, spacing, unit: mm, pieces, timings };
  await placeButtons(frame, piece, input.buttons, input.breathe, input.avoid);
  timings.buttons = performance.now() - started - timings.lift - timings.plan - timings.share;
  timings.frame = performance.now() - started;
  return frame;
}

/** For each cell of a grid (the plan's nodes, `nz` deep from `z0`), the nearest of the given places and the square
 * of how far it is, spread from the cells the places stand in over the grid in two passes (each cell taking the
 * nearest its earlier neighbours know of, then its later ones): near enough for sharing plaster out. */
async function nearestOf(PU: Float32Array, PV: Float32Array, PZ: Float32Array, count: number, u0: number, v0: number, z0: number, g: number, nu: number, nv: number, nz: number,
  breathe?: () => Promise<void>): Promise<{ index: Int32Array; distance: Float32Array }> {
  const row = nu, slab = nu * nv, cells = slab * nz, index = new Int32Array(cells).fill(-1), distance = new Float32Array(cells).fill(Infinity);
  for (let p = 0; p < count; p++) {
    const i = Math.round((PU[p] - u0) / g), j = Math.round((PV[p] - v0) / g), k = Math.round((PZ[p] - z0) / g);
    if (!(i >= 0 && j >= 0 && k >= 0 && i < nu && j < nv && k < nz)) continue;
    const c = i + row * j + slab * k, du = u0 + i * g - PU[p], dv = v0 + j * g - PV[p], dz = z0 + k * g - PZ[p], d2 = du * du + dv * dv + dz * dz;
    if (d2 < distance[c]) { distance[c] = d2; index[c] = p; }
  }
  // (The thirteen neighbours before a cell in the grid's order, and the thirteen after: each as its step in the
  // grid and along each side.)
  const DI: number[] = [], DJ: number[] = [], DK: number[] = [];
  for (let dk = -1; dk <= 0; dk++) for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) if (dk < 0 || dj < 0 || (dj === 0 && di < 0)) { DI.push(di); DJ.push(dj); DK.push(dk); }
  const near = DI.length;
  for (let pass = 0; pass < 2; pass++) {
    const sign = pass === 0 ? 1 : -1;
    for (let step = 0; step < cells; step++) {
      if ((step & 65535) === 65535) await breathe?.();
      const c = pass === 0 ? step : cells - 1 - step, i = c % row, j = ((c - i) / row) % nv, k = (c - i - row * j) / slab;
      const x = u0 + i * g, y = v0 + j * g, z = z0 + k * g;
      let best = distance[c], which = index[c];
      for (let q = 0; q < near; q++) {
        const i2 = i + sign * DI[q], j2 = j + sign * DJ[q], k2 = k + sign * DK[q];
        if (i2 < 0 || j2 < 0 || k2 < 0 || i2 >= nu || j2 >= nv || k2 >= nz) continue;
        const p = index[i2 + row * j2 + slab * k2];
        if (p < 0 || p === which) continue;
        const du = x - PU[p], dv = y - PV[p], dz = z - PZ[p], d2 = du * du + dv * dv + dz * dz;
        if (d2 < best) { best = d2; which = p; }
      }
      distance[c] = best; index[c] = which;
    }
  }
  return { index, distance };
}

/** The seams whose faces may part the backs' plaster, as pairs (a * 16 + b): as the check of the solid pieces
 * trusts them (matrix-removal.ts), only a seam judged and with its draft all along (every fin sound, no stretch
 * without draft or not judged), with no meeting of its pieces that is not sound and no crossing, and not among the
 * pairs the check flagged (`flagged`: bent, short, not judged). */
export function trustedSeams(seams: Seams | undefined, flagged?: ArrayLike<ArrayLike<number>>): Set<number> {
  const trusted = new Set<number>();
  if (!seams?.fins) return trusted;
  for (const [a, b, , without, unjudged] of seams.pairs) if (!(without > 0) && !(unjudged! > 0)) trusted.add(a * 16 + b);
  for (let f = 0; f < seams.fins.length / FIN; f++) if (seams.why[f] !== SEAM.sound || !(seams.fins[f * FIN + 9] >= 0)) trusted.delete(seams.of[f * 2] * 16 + seams.of[f * 2 + 1]);
  for (const meeting of seams.meetings ?? []) if (meeting.state !== MEET.sound) for (const a of meeting.pieces) for (const b of meeting.pieces) if (a < b) trusted.delete(a * 16 + b);
  for (const [a, b, c, d] of seams.crossings ?? []) { trusted.delete(a * 16 + b); trusted.delete(c * 16 + d); }
  for (const [a, b] of seams.short ?? []) trusted.delete(Math.min(a, b) * 16 + Math.max(a, b));
  if (flagged) for (let n = 0; n < flagged.length; n++) trusted.delete(Math.min(flagged[n][0], flagged[n][1]) * 16 + Math.max(flagged[n][0], flagged[n][1]));
  return trusted;
}

/** The cell of the plaster grid a place (xyz) stands in, or -1 off the grid. */
export function cellAt(frame: BackFrame, x: number, y: number, z: number): number {
  const { e1, e2, m, u0, v0, z0, g, nu, nv, nz } = frame;
  const i = Math.round((e1[0] * x + e1[1] * y + e1[2] * z - u0) / g), j = Math.round((e2[0] * x + e2[1] * y + e2[2] * z - v0) / g), k = Math.round((m[0] * x + m[1] * y + m[2] * z - z0) / g);
  return i < 0 || j < 0 || k < 0 || i >= nu || j >= nv || k >= nz ? -1 : i + nu * (j + nv * k);
}

/** Whose plaster a cell is: its piece; or, for a cell outside the backs or in the form, the nearest surface's. */
function ownerOf(frame: BackFrame, piece: ArrayLike<number>, c: number): number {
  if (c < 0) return -1;
  if (frame.label[c] < FORM) return frame.label[c];
  const p = frame.nearest[c];
  return p >= 0 ? piece[p] : -1;
}

/** The buttons: two a piece where its back has room (see the file's head), cut into the backs as drawn. */
async function placeButtons(frame: BackFrame, piece: ArrayLike<number>, sizes?: { across: number; deep: number }, breathe?: () => Promise<void>, avoid?: BackInput['avoid']): Promise<void> {
  const { u0, v0, g, nu, nv, upper, lower, e1, e2, m, unit: mm, pieces } = frame, nodes = nu * nv;
  const keepOut = !avoid ? 0 : typeof avoid.radius === 'number' ? avoid.radius : avoid.radius(frame);
  const made = buttonSizes(sizes), across = made.across * mm, deep = made.deep * mm;
  frame.across = across; frame.deepness = deep;
  const a = across / 2, R = (a * a + deep * deep) / (2 * deep), reach = Math.ceil((R + g) / g), sphere = Math.ceil(R / g);
  const world = (u: number, v: number, z: number): Vec => [e1[0] * u + e2[0] * v + m[0] * z, e1[1] * u + e2[1] * v + m[1] * z, e1[2] * u + e2[2] * v + m[2] * z];
  // Each node's piece on the backs' top and underside (the cell just inside), and how steeply each stands there.
  const owners = [new Int16Array(nodes).fill(-1), new Int16Array(nodes).fill(-1)], slopes = [new Float32Array(nodes).fill(Infinity), new Float32Array(nodes).fill(Infinity)];
  for (const side of [0, 1]) {
    const height = side === 0 ? upper : lower, inward = side === 0 ? -.75 * g : .75 * g;
    for (let j = 1; j < nv - 1; j++) for (let i = 1; i < nu - 1; i++) {
      const n = i + nu * j;
      if (!(upper[n] > lower[n])) continue;
      const at = world(u0 + i * g, v0 + j * g, height[n] + inward);
      owners[side][n] = ownerOf(frame, piece, cellAt(frame, at[0], at[1], at[2]));
      const su = (height[n + 1] - height[n - 1]) / (2 * g), sv = (height[n + nu] - height[n - nu]) / (2 * g);
      slopes[side][n] = Math.hypot(su, sv);
    }
  }
  // (And which pieces had a place with room that was kept clear of the pour opening.)
  const candidates: [number, number][][] = Array.from({ length: pieces }, () => []), kept = new Uint8Array(pieces);
  for (const side of [0, 1]) for (let j = reach; j < nv - reach; j++) {
    if (j % 8 === 0) await breathe?.();
    for (let i = reach; i < nu - reach; i++) {
      const n = i + nu * j, k = owners[side][n];
      if (k < 0 || k >= pieces) continue;
      // (Wholly on its own piece's back, facing the lift within 30 degrees, with the plaster under it all round.)
      let room = true;
      for (let dj = -reach; dj <= reach && room; dj++) for (let di = -reach; di <= reach; di++) {
        if ((di * di + dj * dj) * g * g > (R + g) * (R + g)) continue;
        const w = n + di + nu * dj;
        if (owners[side][w] !== k || !(slopes[side][w] <= BUTTON_FACING) || !(upper[w] - lower[w] > deep + 2 * g)) { room = false; break; }
      }
      // (Clear of the pour opening's spare and the mother mould's hole over it, along the scene's up: y.)
      if (room && avoid) {
        const p = world(u0 + i * g, v0 + j * g, (side === 0 ? upper : lower)[n]), clear = a + g;
        if (p[1] > avoid.at[1] - clear && Math.hypot(p[0] - avoid.at[0], p[2] - avoid.at[2]) < keepOut + clear) { room = false; kept[k] = 1; }
      }
      if (room) candidates[k].push([n, side]);
    }
  }
  const placed: BackButton[] = [];
  for (let k = 0; k < pieces; k++) {
    const list = candidates[k];
    if (!list.length) continue;
    const at = list.map(([n, side]) => world(u0 + (n % nu) * g, v0 + Math.floor(n / nu) * g, (side === 0 ? upper : lower)[n]));
    // (As far apart as the piece allows: the one furthest from the middle of the places it could go, then the one furthest from that.)
    const middle = [0, 1, 2].map(c => at.reduce((sum, p) => sum + p[c], 0) / at.length);
    const away = (p: Vec, q: ArrayLike<number>) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    let first = 0;
    for (let s = 1; s < at.length; s++) if (away(at[s], middle) > away(at[first], middle)) first = s;
    let second = -1;
    for (let s = 0; s < at.length; s++) if (away(at[s], at[first]) >= 1.5 * across && (second < 0 || away(at[s], at[first]) > away(at[second], at[first]))) second = s;
    for (const s of second >= 0 ? [first, second] : [first]) placed.push([k, at[s][0], at[s][1], at[s][2], list[s][1] === 0 ? 1 : -1]);
  }
  // Cut each hollow: a part of a ball, `deep` into the back at its middle and `across` wide where it meets a flat
  // back; its axis the lift (or its reverse, on the underside).
  for (const [, x, y, z, side] of placed) {
    const cu = dot(e1, [x, y, z]), cv = dot(e2, [x, y, z]), h = dot(m, [x, y, z]), ci = Math.round((cu - u0) / g), cj = Math.round((cv - v0) / g);
    for (let dj = -sphere; dj <= sphere; dj++) for (let di = -sphere; di <= sphere; di++) {
      const i = ci + di, j = cj + dj;
      if (i < 0 || j < 0 || i >= nu || j >= nv) continue;
      const r2 = (u0 + i * g - cu) ** 2 + (v0 + j * g - cv) ** 2;
      if (r2 >= R * R) continue;
      const w = i + nu * j, rise = Math.sqrt(R * R - r2);
      if (side > 0) frame.drawnUpper[w] = Math.min(frame.drawnUpper[w], h + R - deep - rise);
      else frame.drawnLower[w] = Math.max(frame.drawnLower[w], h - R + deep + rise);
    }
  }
  frame.buttons = placed;
  const cleared = Array.from({ length: pieces }, (_, k) => k).filter(k => kept[k] && !candidates[k].length);
  if (cleared.length) frame.cleared = cleared;
}

/** For each piece, how many buttons it has. */
export function buttonCounts(frame: BackFrame): number[] {
  const counts = new Array<number>(frame.pieces).fill(0);
  for (const [k] of frame.buttons) counts[k]++;
  return counts;
}

/** The faces of one piece's back, as finished triangles and as test places (as matrix-blocks.ts `BlockFaces`):
 * `parting` marks the faces between two pieces' plaster beyond the wall (1) apart from the back itself (0). */
export type BackFaces = {
  positions: Float32Array; normals: Float32Array; parting: Uint8Array; triangles: number;
  /** Test places on the piece's back and its faces beyond the wall (xyz, and the outward normal, six each). */
  places: Float32Array;
};

/** Every piece's back: the backs' top and underside as drawn (each cell of the plan in two triangles, cut where the
 * two meet at the rim), each triangle given to the piece whose plaster is just inside it; and beyond the wall, the
 * faces of the plaster grid between two pieces' cells. */
export async function backFaces(frame: BackFrame, piece: ArrayLike<number>, breathe?: () => Promise<void>): Promise<BackFaces[]> {
  const { u0, v0, g, nu, nv, e1, e2, m, drawnUpper: U, drawnLower: L, label, far, z0, nz, pieces } = frame;
  const tris: number[][] = Array.from({ length: pieces }, () => []), norms: number[][] = Array.from({ length: pieces }, () => []), kinds: number[][] = Array.from({ length: pieces }, () => []), places: number[][] = Array.from({ length: pieces }, () => []);
  const world = (u: number, v: number, z: number, out: number[]) => { out.push(e1[0] * u + e2[0] * v + m[0] * z, e1[1] * u + e2[1] * v + m[1] * z, e1[2] * u + e2[2] * v + m[2] * z); };
  const toWorld = (a: number, b: number, c: number): Vec => [e1[0] * a + e2[0] * b + m[0] * c, e1[1] * a + e2[1] * b + m[1] * c, e1[2] * a + e2[2] * b + m[2] * c];
  // (A triangle of the plan: its three nodes' (u, v), and the top and underside there, cut to where the top is above the underside.)
  const cut = (corners: number[]): number[] => {
    const out: number[] = [];
    for (let c = 0; c < 3; c++) {
      const n = corners[c], q = corners[(c + 1) % 3], fn = U[n] - L[n], fq = U[q] - L[q];
      const at = (w: number) => [u0 + (w % nu) * g, v0 + Math.floor(w / nu) * g];
      if (fn > 0) out.push(...at(n), U[n], L[n]);
      if ((fn > 0) !== (fq > 0) && Number.isFinite(fn) && Number.isFinite(fq)) {
        const s = fn / (fn - fq), [au, av] = at(n), [bu, bv] = at(q), h = U[n] + (U[q] - U[n]) * s;
        out.push(au + (bu - au) * s, av + (bv - av) * s, h, h);
      }
    }
    return out;
  };
  for (let j = 0; j + 1 < nv; j++) {
    if (j % 8 === 7) await breathe?.();
    for (let i = 0; i + 1 < nu; i++) {
      const n = i + nu * j;
      for (const corners of [[n, n + 1, n + 1 + nu], [n, n + 1 + nu, n + nu]]) {
        if (corners.every(w => !(U[w] - L[w] > 0))) continue;
        const poly = cut(corners);
        if (poly.length < 12) continue;
        for (const side of [0, 1]) {
          const corner = (c: number): Vec => [poly[c * 4], poly[c * 4 + 1], poly[c * 4 + 2 + side]];
          for (let c = 1; c + 1 < poly.length / 4; c++) {
            const p0 = corner(0), p1 = corner(c), p2 = corner(c + 1);
            let normal = cross([p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]], [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]]);
            const length = Math.hypot(...normal);
            if (!(length > 1e-12)) continue;
            // (Facing up the lift on the top, down it on the underside.)
            if ((normal[2] < 0) !== (side === 1)) normal = [-normal[0], -normal[1], -normal[2]];
            normal = unit(normal);
            const mu = (p0[0] + p1[0] + p2[0]) / 3, mv = (p0[1] + p1[1] + p2[1]) / 3, mz = (p0[2] + p1[2] + p2[2]) / 3;
            const inside = toWorld(mu - normal[0] * .75 * g, mv - normal[1] * .75 * g, mz - normal[2] * .75 * g), k = ownerOf(frame, piece, cellAt(frame, inside[0], inside[1], inside[2]));
            if (k < 0 || k >= pieces) continue;
            const corners3: number[] = [];
            for (const p of [p0, p1, p2]) world(p[0], p[1], p[2], corners3);
            const outward = toWorld(normal[0], normal[1], normal[2]), centre = toWorld(mu, mv, mz);
            tris[k].push(...corners3); norms[k].push(...outward); kinds[k].push(0);
            places[k].push(...centre, ...outward);
          }
        }
      }
    }
  }
  // Beyond the wall, the faces between two pieces' plaster: each a square of the grid between two cells, given to
  // both pieces, facing out of each.
  const row = nu, slab = nu * nv;
  for (let k = 0; k < nz; k++) {
    if (k % 8 === 7) await breathe?.();
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
      const c = i + row * j + slab * k, a = label[c];
      if (a >= FORM) continue;
      for (const [di, dj, dk] of [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) {
        if (i + di >= nu || j + dj >= nv || k + dk >= nz) continue;
        const w = c + di + row * dj + slab * dk, b = label[w];
        if (b >= FORM || b === a || !(far[c] || far[w])) continue;
        const cu = u0 + (i + di / 2) * g, cv = v0 + (j + dj / 2) * g, cz = z0 + (k + dk / 2) * g, h = g / 2;
        // (Two directions across the face.)
        const s: Vec = dk ? [1, 0, 0] : [0, 0, 1], t: Vec = di ? [0, 1, 0] : dj ? [1, 0, 0] : [0, 1, 0];
        const quad: number[] = [];
        for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) world(cu + (s[0] * x + t[0] * y) * h, cv + (s[1] * x + t[1] * y) * h, cz + (s[2] * x + t[2] * y) * h, quad);
        const along = toWorld(di, dj, dk), centre = toWorld(cu, cv, cz);
        for (const [who, sign] of [[a, 1], [b, -1]]) {
          if (who >= pieces) continue;
          const outward: Vec = [along[0] * sign, along[1] * sign, along[2] * sign];
          tris[who].push(...quad.slice(0, 9), ...quad.slice(0, 3), ...quad.slice(6, 12));
          norms[who].push(...outward, ...outward); kinds[who].push(1, 1);
          places[who].push(...centre, ...outward);
        }
      }
    }
  }
  return tris.map((list, k) => ({ positions: Float32Array.from(list), normals: Float32Array.from(norms[k]), parting: Uint8Array.from(kinds[k]), triangles: kinds[k].length, places: Float32Array.from(places[k]) }));
}

/** What the check found on the real pieces with their backs: for each piece `k` as it comes off and each other
 * piece `j` (`[k * pieces + j]`), how many test places were stopped in `j`'s plaster and how many only touched it;
 * for each piece, how many the cast stopped or could not settle, and how many were carried; how many began well
 * inside another piece (where the plaster's sharing is only roughly known: in doubt); and the milliseconds. */
export type BackOutsides = {
  pieces: number;
  stopped: number[]; touched: number[]; held: number[]; open: number[]; places: number[];
  unplaced: number;
  timings: Record<string, number>;
};

/** The check of the solid pieces run on the real pieces, with their backs (step 4 of the note: "the check runs on
 * the real backs"). Each piece is carried along its pull with every other piece in place: its back, its faces
 * beyond the wall and its cavity are carried along the pull and stopped where they pass well into another piece's
 * plaster; and every other piece's are carried the opposite way into it (the same motion seen from the other
 * piece). Only where one of the two is the backs' own (the place, or the plaster it passes into, lies beyond the
 * wall): the plaster a wall deep is the check of the solid pieces' own, which parts it more finely by the seams.
 * The back and its faces beyond the wall are carried against the cast as well. A place that begins well inside
 * another piece is doubt, never clear. Never more than doubt where too few places are stopped. */
export async function checkBacks(frame: BackFrame, faces: BackFaces[], points: Float32Array, piece: ArrayLike<number>, pulls: ArrayLike<number>,
  cast?: CastRays, breathe?: () => Promise<void>): Promise<BackOutsides> {
  const started = performance.now(), count = Math.min(piece.length, Math.floor(points.length / 6)), P = frame.pieces;
  const out: BackOutsides = { pieces: P, stopped: new Array(P * P).fill(0), touched: new Array(P * P).fill(0), held: new Array(P).fill(0), open: new Array(P).fill(0), places: new Array(P).fill(0), unplaced: 0, timings: {} };
  const { label, deep, far, guess, g, nu, nv, nz, e1, e2, m, u0, v0, z0 } = frame, most = nu + nv + nz, slab = nu * nv;
  // Each piece's cells, as a box of the grid (i, j, k ranges), and all pieces' together: a path that never comes
  // into a piece's box never meets it, and is only walked where it is in the box.
  const boxes = Array.from({ length: P + 1 }, () => [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
  for (let c = 0; c < label.length; c++) {
    const who = label[c];
    if (who >= P) continue;
    const at = [c % nu, Math.floor(c / nu) % nv, Math.floor(c / slab)];
    for (const box of [boxes[who], boxes[P]]) for (let a = 0; a < 3; a++) { if (at[a] < box[a]) box[a] = at[a]; if (at[a] > box[a + 3]) box[a + 3] = at[a]; }
  }
  // Each piece's test places: its back and faces beyond the wall (beyond the wall: 1), then its cavity (the
  // surface's points, facing into the form).
  const sets = Array.from({ length: P }, (_, k) => {
    const list: number[] = [], f = faces[k]?.places ?? new Float32Array(0), beyond: number[] = [];
    for (let n = 0; n < f.length; n++) list.push(f[n]);
    for (let n = 0; n < f.length / 6; n++) beyond.push(1);
    for (let i = 0; i < count; i++) if (piece[i] === k) { const o = i * 6; list.push(points[o], points[o + 1], points[o + 2], -points[o + 3], -points[o + 4], -points[o + 5]); beyond.push(0); }
    return { all: Float32Array.from(list), beyond: Uint8Array.from(beyond), outside: f.length / 6 };
  });
  const seen = new Int32Array(P);
  /** A place of piece `own`, carried along `dir`: into which piece (`into`, or any other where -1) it passes well,
   * and for how many steps (here, per piece, in `seen`). -2 where it begins well inside another piece. */
  const carry = (x: number, y: number, z: number, dir: Vec, own: number, into: number, beyond: boolean, touchedOut: number[]): number => {
    const c0 = cellAt(frame, x, y, z);
    // (Carried from another piece into k, only a start inside k itself speaks for the pair.)
    if (c0 >= 0 && deep[c0] && label[c0] !== own && label[c0] < P && (into < 0 || label[c0] === into)) { touchedOut.push(label[c0]); return -2; }
    // (Only the steps that lie in the box of what it could meet, in the grid's own terms.)
    const box = boxes[into < 0 ? P : into], start = [(e1[0] * x + e1[1] * y + e1[2] * z - u0) / g, (e2[0] * x + e2[1] * y + e2[2] * z - v0) / g, (m[0] * x + m[1] * y + m[2] * z - z0) / g];
    const step = [dot(e1, dir), dot(e2, dir), dot(m, dir)];
    let first = 1, last = most;
    for (let a = 0; a < 3; a++) {
      const lo = box[a] - .5, hi = box[a + 3] + .5;
      if (Math.abs(step[a]) < 1e-12) { if (start[a] < lo || start[a] > hi) return -1; continue; }
      let t0 = (lo - start[a]) / step[a], t1 = (hi - start[a]) / step[a];
      if (t0 > t1) [t0, t1] = [t1, t0];
      first = Math.max(first, Math.ceil(t0)); last = Math.min(last, Math.floor(t1));
    }
    let stoppedBy = -1;
    for (let s = first; s <= last; s++) {
      const i = Math.round(start[0] + step[0] * s), j = Math.round(start[1] + step[1] * s), k = Math.round(start[2] + step[2] * s);
      if (i < 0 || j < 0 || k < 0 || i >= nu || j >= nv || k >= nz) continue;
      const c = i + nu * j + slab * k, who = label[c];
      if (!deep[c] || who >= P || who === own || (into >= 0 && who !== into) || !(beyond || far[c])) continue;
      // (Plaster a seam's face only guesses is shared so: passing into it is doubt, never a certain block.)
      if (guess[c]) { if (seen[who] === 0 && !touchedOut.includes(who)) touchedOut.push(who); continue; }
      if (seen[who] === 0 && !touchedOut.includes(who)) touchedOut.push(who);
      if (++seen[who] >= BLOCK_STEPS) { stoppedBy = who; break; }
    }
    return stoppedBy;
  };
  const pullOf = (k: number) => unit([pulls[k * 3], pulls[k * 3 + 1], pulls[k * 3 + 2]]);
  let steps = 0;
  for (let k = 0; k < P; k++) {
    const pull = pullOf(k), back: Vec = [-pull[0], -pull[1], -pull[2]];
    // Piece k's places along its pull, into any other piece; and each other piece's places the opposite way, into k.
    const runs: [number, Vec, number][] = [[k, pull, -1]];
    // (Into a piece with no plaster at all, nothing can pass.)
    if (boxes[k][0] <= boxes[k][3]) for (let j = 0; j < P; j++) if (j !== k) runs.push([j, back, k]);
    for (const [own, dir, into] of runs) {
      const { all, beyond } = sets[own];
      for (let n = 0, place = 0; n < all.length; n += 6, place++) {
        if (++steps % 8192 === 0) await breathe?.();
        if (all[n + 3] * dir[0] + all[n + 4] * dir[1] + all[n + 5] * dir[2] < LEADING) continue;
        const touched: number[] = [];
        const by = carry(all[n], all[n + 1], all[n + 2], dir, own, into, beyond[place] === 1, touched);
        // (Which pair a place speaks for: k blocked by the piece it met, or, carried from another piece into k, by that piece.)
        const pair = (other: number) => into < 0 ? k * P + other : k * P + own;
        if (by === -2) { out.unplaced++; out.touched[pair(touched[0])]++; touched.length = 0; }
        else if (by >= 0) out.stopped[pair(by)]++;
        else for (const other of touched) out.touched[pair(other)]++;
        out.places[k]++;
        for (const other of touched) seen[other] = 0;
      }
    }
    // Against the cast: the piece's back and its faces beyond the wall (its cavity is the check's own), where the
    // path can reach the form at all.
    if (cast) {
      const at: number[] = [], { all, outside } = sets[k];
      for (let n = 0; n < outside * 6; n += 6) if (all[n + 3] * pull[0] + all[n + 4] * pull[1] + all[n + 5] * pull[2] >= LEADING) at.push(all[n], all[n + 1], all[n + 2]);
      if (at.length) {
        const codes = await cast(Float32Array.from(at), pull);
        for (let n = 0; n < codes.length; n++) { if (codes[n] === PULL.blocked) out.held[k]++; else if (codes[n] !== PULL.clear) out.open[k]++; }
      }
    }
    await breathe?.();
  }
  out.timings.backs = performance.now() - started;
  return out;
}

/** The check of the solid pieces with the real backs added (as matrix-blocks.ts `withOutsides` for two blocks): a
 * piece stopped by another on `FEW` test places or more is a certain block; on fewer, or only touching, the pair is
 * in doubt (`WHY.block`); and the same against the cast. Nothing the check found before is taken away: the backs
 * can only add. The order and what can be relied on are found again from the whole. */
export function withBacks(removal: Removal, backs: BackOutsides): Removal {
  const P = backs.pieces, blocks: RemovalBlock[] = removal.blocks.map(block => [...block] as RemovalBlock), unresolved: RemovalDoubt[] = removal.unresolved.map(doubt => [...doubt] as RemovalDoubt);
  const reasons = removal.reasons.slice();
  const has = (q: number, by: number) => blocks.some(block => block[0] === q && block[1] === by);
  for (let k = 0; k < P; k++) {
    const all = Math.max(1, backs.places[k]);
    for (let j = 0; j < P; j++) {
      if (j === k) continue;
      const stopped = backs.stopped[k * P + j], touched = backs.touched[k * P + j];
      if (stopped >= FEW) { if (!has(k, j)) blocks.push([k, j, stopped / all]); }
      else if (stopped + touched > 0 && !has(k, j)) {
        unresolved.push([k, j, (stopped + touched) / all, WHY.block]);
        reasons.push(`piece ${k + 1}, with its back, may touch piece ${j + 1} as it comes off`);
      }
    }
    if (backs.held[k] >= FEW) { if (!has(k, -1)) blocks.push([k, -1, backs.held[k] / all]); }
    else if (backs.held[k] + backs.open[k] > 0 && !has(k, -1)) {
      unresolved.push([k, -1, (backs.held[k] + backs.open[k]) / all, WHY.block]);
      reasons.push(`the form may hold piece ${k + 1} by its back`);
    }
  }
  const certain = removalOrder(blocks, P);
  let order = certain.order, settled = true;
  if (order && unresolved.length) {
    const cautious = removalOrder([...blocks, ...unresolved], P);
    if (cautious.order) order = cautious.order; else settled = false;
  }
  return { ...removal, blocks, unresolved, order, stuck: certain.stuck, behind: certain.behind, reasons,
    anyOrder: certain.anyOrder && !unresolved.length && !removal.coarse && !removal.trapped, sure: settled && !removal.coarse && !removal.trapped, backs };
}

/** What the backs added to the check, in the line's words: '' where nothing; else, e.g., "piece 2, with its back,
 * meets piece 3 as it comes off", "the form may hold piece 1 by its back". Three at the most, then how many more. */
export function backsSaid(backs: BackOutsides | undefined): string {
  if (!backs) return '';
  const said: string[] = [], P = backs.pieces;
  for (let k = 0; k < P; k++) {
    const met: number[] = [], maybe: number[] = [];
    for (let j = 0; j < P; j++) {
      if (j === k) continue;
      const stopped = backs.stopped[k * P + j], touched = backs.touched[k * P + j];
      if (stopped >= FEW) met.push(j); else if (stopped + touched > 0) maybe.push(j);
    }
    const listed = (list: number[]) => list.length < 2 ? `piece ${list[0] + 1}` : `pieces ${list.slice(0, -1).map(j => j + 1).join(', ')} and ${list[list.length - 1] + 1}`;
    if (met.length) said.push(`piece ${k + 1}, with its back, meets ${listed(met)} as it comes off`);
    if (maybe.length) said.push(`piece ${k + 1}, with its back, may touch ${listed(maybe)} as it comes off`);
    if (backs.held[k] >= FEW) said.push(`the form holds piece ${k + 1} by its back`);
    else if (backs.held[k] + backs.open[k] > 0) said.push(`the form may hold piece ${k + 1} by its back`);
  }
  return said.length > 3 ? `${said.slice(0, 3).join('; ')}; and ${said.length - 3} more` : said.join('; ');
}

/** The least corner a wedge is excused at: 30 degrees (section 7 of the design) less 5 for how roughly the plaster's
 * middle is known (as matrix-blocks.ts). */
const WEDGE_LEAST = 25 * Math.PI / 180;

/** Question 23 of the note for three pieces or more, on the terms step 3 settled it for two blocks (pick 29): where
 * a point's plaster, measured straight out (matrix-wall.ts `measureWalls`), ends against another piece's close to a
 * seam between the two that is trusted whole (`trustedSeams`) (within the seam's distance times tan 30 degrees, less a spacing, to
 * which the measure is known), and the seam's face stands at 30 degrees or more to the surface there (25, for its
 * roughness), the plaster is the wedge between the cavity and the seam's face, which the seam judges: its end
 * becomes `wedge` (3), not thin. Everywhere else the measure stands. Changes `measure` in place; returns how many
 * points were excused. */
export function excuseWedges(measure: { height: Float32Array; ends: Uint8Array; other: Uint8Array }, points: Float32Array, piece: ArrayLike<number>, seams: Seams | undefined, spacing: number, wall: number,
  flagged?: ArrayLike<ArrayLike<number>>): number {
  const fins = seams?.fins;
  if (!seams || !fins) return 0;
  // (Only a seam trusted whole, as the backs trust it: `trustedSeams`.)
  const trusted = trustedSeams(seams, flagged);
  // (The sound fins by cell, as far as a wedge can reach: a wall's height over tan 30 degrees.)
  const cell = (wall + spacing) / WEDGE_CORNER, grid = new Map<string, number[]>();
  for (let f = 0; f < fins.length / FIN; f++) {
    if (!trusted.has(seams.of[f * 2] * 16 + seams.of[f * 2 + 1])) continue;
    const key = `${Math.floor(fins[f * FIN] / cell)},${Math.floor(fins[f * FIN + 1] / cell)},${Math.floor(fins[f * FIN + 2] / cell)}`, list = grid.get(key);
    if (list) list.push(f); else grid.set(key, [f]);
  }
  if (!grid.size) return 0;
  let excused = 0;
  const count = Math.min(measure.height.length, piece.length);
  for (let i = 0; i < count; i++) {
    if (measure.ends[i] !== 2) continue;
    const o = i * 6, a = Math.min(piece[i], measure.other[i]), b = Math.max(piece[i], measure.other[i]), x = points[o], y = points[o + 1], z = points[o + 2];
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
    let best = Infinity, which = -1;
    for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) for (const f of grid.get(`${cx + dx},${cy + dy},${cz + dz}`) ?? []) {
      if (seams.of[f * 2] !== a || seams.of[f * 2 + 1] !== b) continue;
      const d2 = (fins[f * FIN] - x) ** 2 + (fins[f * FIN + 1] - y) ** 2 + (fins[f * FIN + 2] - z) ** 2;
      if (d2 < best) { best = d2; which = f; }
    }
    if (which < 0 || measure.height[i] < WEDGE_CORNER * Math.sqrt(best) - spacing) continue;
    const q = which * FIN, face = unit(cross(fins.subarray(q + 3, q + 6), fins.subarray(q + 6, q + 9)));
    if (Math.acos(Math.min(1, Math.abs(face[0] * points[o + 3] + face[1] * points[o + 4] + face[2] * points[o + 5]))) < WEDGE_LEAST) continue;
    measure.ends[i] = 3; excused++;
  }
  return excused;
}
