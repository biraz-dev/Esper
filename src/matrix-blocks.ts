// Matrix's blocks, step 3 (docs/matrix-blocks.md): chamfered blocks for two-block moulds. Worked out on Matrix's
// worker with the fine check, and only when the Wall tick and the Explode slider ask for it, for an arrangement of
// exactly two pieces. Three pieces or more keep step 2's shells (matrix-wall.ts).
//
// The block outline is pick 11 of the note: a box round the form and its wall, square to the pull, its sides
// tapered 5 degrees so that each block narrows towards its back, its edges chamfered 10 mm. Each block is the part
// of that box on its own side of the parting surface, with the form as its cavity.
//
// How the box and the parting are laid out:
// - The axis. With two pulls that stand within 45 degrees of opposite each other, the box is square to the line
//   between them (the way from piece 2's pull to piece 1's): with opposite pulls, square to both. Turned about that
//   axis to hold the form most tightly. Pulls further from opposite get no blocks (the shells of step 2 stay).
// - The parting surface is a height along the axis over the plane square to it. Over the form it lies inside the
//   form (above the form's top is piece 1's plaster, below its bottom piece 2's). Off the form it is carried out
//   from the seam faces (the ribbons the Seams tick draws, with their land and joggle, out to the wall): beyond the
//   ribbons it runs on flat, at the height of the nearest ribbons (each place's height is the average of the
//   ribbons' heights round it, the nearer weighing far more), out to the sides of the box.
// - The sides are as far out as they must be for the wall all round the form (25 mm, at right angles to each
//   tapered side), and no further. The backs likewise: a wall above the form's top and below its bottom.
//
// What the blocks are used for:
// - Drawn: each block's sides, chamfers and back, and its parting face out from the ribbons to the sides, as
//   finished triangles the page only places (the cavity face is the piece's own tiles, the ribbons its seam faces).
// - The wall measured in the block (`blockMeasure`): each point's plaster straight out until it leaves its block.
// - The check of the solid pieces run on the blocks' outsides (`checkOutsides`): each block carried along its
//   pull past the other block and the cast, so that a tall block's corner passing over the other block is seen.
import { FIN, SEAM, UNJUDGED, type Seams } from './matrix-seams';
import { removalOrder, WHY, type CastRays, type Removal, type RemovalBlock, type RemovalDoubt } from './matrix-removal';
import { PULL } from './matrix-release';

/** The sides' taper: 5 degrees (decision 2 of docs/matrix-design.md: 5 degrees on what Matrix shapes), as its tangent. */
export const BLOCK_TAPER = Math.tan(5 * Math.PI / 180);
/** The chamfers' width in millimetres (pick 11 of docs/matrix-blocks.md). Narrower where the form reaches into a corner. */
export const BLOCK_CHAMFER_MM = 10;
/** Blocks are made only where the two pulls stand within this of opposite each other (the cosine of 45 degrees). */
export const BLOCK_OPPOSED = Math.cos(45 * Math.PI / 180);
/** The least corner a seam leaves the plaster between itself and the form: 30 degrees (matrix-seams.ts `LEAN_MOST`,
 * section 7 of docs/matrix-design.md: "no thin wedge of plaster chips"), as its tangent. */
export const WEDGE_CORNER = Math.tan(30 * Math.PI / 180);
/** Why no blocks were made for two pieces: their pulls are not near enough opposite; or no seam parts them. */
export const BLOCKS_NOT = { pulls: 1, seam: 2 } as const;
/** The most nodes of the plan's grid a side: about 70, for some 5,000 nodes over the box (a cell of about 1.4 mm
 * for a ball 50 mm across, 3.5 mm for a bust 200 mm tall). Finer would add triangles to the parting face, and work
 * to the check, for nothing the eye or the check needs: the parting off the form is smooth. */
const MOST_NODES = 72;
/** How finely a block's box faces are divided (for the stripes of doubt, and the test places on them): about this
 * many times across the box's longest side. */
const FACE_PARTS = 28;
/** A block's test place counts as in the other block (or the other block's place in it) once it is this many grid
 * cells inside it (the parting is known to about a cell); and stopped after this many steps of a cell inside. */
const MARGIN_CELLS = 1.5, BLOCK_STEPS = 2;
/** A certain block is called on this many test places (as in matrix-removal.ts); fewer are in doubt. */
const FEW = 3;
/** A test place counts as on the side of its block that leads the way it moves when its outward normal turns from
 * that way by no more than this (a cosine just under zero: a little of the side that trails as well). */
const LEADING = -.1;

type Vec = [number, number, number];
const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: ArrayLike<number>): Vec => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a: ArrayLike<number>, b: ArrayLike<number>): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** The two blocks of a two-block mould, laid out (`blockFrame`). Coordinates: u along `e1`, v along `e2`, z along
 * `d` (piece 1's side); each block has its own height z' = sign·z, so that its back is up, and planes a·(u, v) +
 * c·z' ≤ K that bound its box. The plan's grid holds, at each node, whether the form stands over it and the form's
 * top and bottom there, the parting's height, whether a seam's ribbon stands over it, and each block's lowest z'. */
export type BlockFrame = {
  made: true;
  d: Vec; e1: Vec; e2: Vec;
  /** The height the box is widest at: midway between the seam's lowest and highest places. */
  z0: number;
  /** For each block (piece 0, then 1): +1 or -1. */
  sign: [1, -1];
  /** For each block: its box's planes, four numbers each (a_u, a_v, c, K), all with c > 0: 8 sides, the back, 8 chamfers on the back. */
  planes: [Float64Array, Float64Array];
  /** For each block: its back's height (z'). */
  back: [number, number];
  /** The grid: its first node (u, v), its cell, its nodes a side. */
  u0: number; v0: number; g: number; nu: number; nv: number;
  hit: Uint8Array; top: Float32Array; bottom: Float32Array; parting: Float32Array; ribbon: Uint8Array;
  /** For each block: its underside's height z' at each node (the form's top or bottom where it stands, else the parting). */
  low: [Float32Array, Float32Array];
  /** The wall, the spacing, and the millimetre, in the points' units. */
  wall: number; spacing: number; unit: number;
  /** The box across at its widest (along e1, along e2), and each block's height from its widest to its back. */
  across: [number, number]; tall: [number, number];
  /** The seam's places whose line was fitted (xyz each): a wedge at a seam is measured from them (`blockMeasure`). */
  seamAt: Float32Array;
  timings: Record<string, number>;
};
export type BlockRefusal = { made: false; why: number };

export type BlockInput = {
  points: Float32Array; piece: ArrayLike<number>; pulls: ArrayLike<number>; seams: Seams | undefined;
  wall: number; spacing: number; unit: number;
  /** Called now and then in the long loops: the worker hears its messages, and the job stops if no longer wanted. */
  breathe?: () => Promise<void>;
};

/** The two blocks laid out, or why there are none. */
export async function blockFrame(input: BlockInput): Promise<BlockFrame | BlockRefusal> {
  const started = performance.now();
  const { points, piece, pulls, seams, wall, spacing, unit: mm } = input, count = Math.min(piece.length, Math.floor(points.length / 6));
  const a = unit([pulls[0], pulls[1], pulls[2]]), b = unit([pulls[3], pulls[4], pulls[5]]);
  if (!(-dot(a, b) >= BLOCK_OPPOSED)) return { made: false, why: BLOCKS_NOT.pulls };
  const d = unit([a[0] - b[0], a[1] - b[1], a[2] - b[2]]);
  // The seam: its places whose line was fitted, so that their rise is the seam's own (a place that could not be
  // judged has only a guess for a rise: round the sharp rim of a hole it may run out under the form, and it would
  // lay the parting there). Without one, no blocks: nothing says where the parting goes.
  const fins = seams?.fins, total = fins ? fins.length / FIN : 0, risen: number[] = [];
  for (let f = 0; f < total; f++) {
    const o = f * FIN, A = seams!.of[f * 2], B = seams!.of[f * 2 + 1];
    if (!((A === 0 && B === 1) || (A === 1 && B === 0)) || !(fins![o + 9] > UNJUDGED)) continue;
    if (Math.abs(Math.hypot(fins![o + 6], fins![o + 7], fins![o + 8]) - 1) < 1e-3 && [0, 1, 2, 6, 7, 8].every(k => Number.isFinite(fins![o + k]))) risen.push(f);
  }
  if (!risen.length || !count) return { made: false, why: BLOCKS_NOT.seam };
  // Two directions square to the axis, turned about it to hold the form most tightly (the least area of the
  // rectangle round the points seen along the axis, tried every 3 degrees).
  const helper: Vec = Math.abs(d[0]) < .6 ? [1, 0, 0] : Math.abs(d[1]) < .6 ? [0, 1, 0] : [0, 0, 1];
  const f1 = unit(cross(helper, d)), f2 = cross(d, f1);
  const pu = new Float64Array(count), pv = new Float64Array(count), pz = new Float64Array(count);
  for (let i = 0; i < count; i++) { const o = i * 6; pu[i] = points[o] * f1[0] + points[o + 1] * f1[1] + points[o + 2] * f1[2]; pv[i] = points[o] * f2[0] + points[o + 1] * f2[1] + points[o + 2] * f2[2]; pz[i] = points[o] * d[0] + points[o + 1] * d[1] + points[o + 2] * d[2]; }
  let best = 0, least = Infinity;
  for (let turn = 0; turn < 90; turn += 3) {
    const c = Math.cos(turn * Math.PI / 180), s = Math.sin(turn * Math.PI / 180);
    let lu = Infinity, hu = -Infinity, lv = Infinity, hv = -Infinity;
    for (let i = 0; i < count; i++) { const u = c * pu[i] + s * pv[i], v = c * pv[i] - s * pu[i]; if (u < lu) lu = u; if (u > hu) hu = u; if (v < lv) lv = v; if (v > hv) hv = v; }
    const area = (hu - lu + 2 * wall) * (hv - lv + 2 * wall);
    if (area < least - 1e-9 * least) { least = area; best = turn; }
  }
  const c0 = Math.cos(best * Math.PI / 180), s0 = Math.sin(best * Math.PI / 180);
  const e1: Vec = [c0 * f1[0] + s0 * f2[0], c0 * f1[1] + s0 * f2[1], c0 * f1[2] + s0 * f2[2]], e2 = cross(d, e1);
  const U = new Float64Array(count), V = new Float64Array(count), Z = pz;
  for (let i = 0; i < count; i++) { const o = i * 6; U[i] = dot(e1, points.subarray(o, o + 3)); V[i] = dot(e2, points.subarray(o, o + 3)); }
  let zlo = Infinity, zhi = -Infinity, slo = Infinity, shi = -Infinity;
  for (let i = 0; i < count; i++) { if (Z[i] < zlo) zlo = Z[i]; if (Z[i] > zhi) zhi = Z[i]; }
  for (const f of risen) { const z = dot(d, fins!.subarray(f * FIN, f * FIN + 3)); if (z < slo) slo = z; if (z > shi) shi = z; }
  const z0 = (slo + shi) / 2, t = BLOCK_TAPER, slant = Math.sqrt(1 + t * t), w = BLOCK_CHAMFER_MM * mm;
  // The sides: eight directions square to the axis, each as far out as the wall needs at every height.
  const dirs = Array.from({ length: 8 }, (_, j) => [Math.cos(j * Math.PI / 4), Math.sin(j * Math.PI / 4)]);
  const need = dirs.map(([x, y]) => { let most = -Infinity; for (let i = 0; i < count; i++) { const value = x * U[i] + y * V[i] + t * Math.abs(Z[i] - z0); if (value > most) most = value; } return most + wall * slant; });
  const side = need.slice();
  // (A chamfer cuts each corner by half its width, unless the form needs the corner.)
  for (let j = 1; j < 8; j += 2) side[j] = Math.max(need[j], (side[j - 1] + side[(j + 1) % 8]) / Math.SQRT2 - w / 2);
  const planes = [new Float64Array(17 * 4), new Float64Array(17 * 4)] as [Float64Array, Float64Array], back: [number, number] = [0, 0];
  for (const k of [0, 1]) {
    const sign = k === 0 ? 1 : -1, zb = (k === 0 ? zhi : -zlo) + wall, z0k = sign * z0, out = planes[k];
    back[k] = zb;
    for (let j = 0; j < 8; j++) { out[j * 4] = dirs[j][0]; out[j * 4 + 1] = dirs[j][1]; out[j * 4 + 2] = t; out[j * 4 + 3] = side[j] + t * z0k; }
    out[32] = 0; out[33] = 0; out[34] = 1; out[35] = zb;
    for (let j = 0; j < 8; j++) {
      let most = -Infinity;
      for (let i = 0; i < count; i++) { const value = (dirs[j][0] * U[i] + dirs[j][1] * V[i] + sign * Z[i]) / Math.SQRT2; if (value > most) most = value; }
      const edge = (side[j] - t * (zb - z0k) + zb) / Math.SQRT2 - w / 2, o = (9 + j) * 4;
      out[o] = dirs[j][0] / Math.SQRT2; out[o + 1] = dirs[j][1] / Math.SQRT2; out[o + 2] = 1 / Math.SQRT2; out[o + 3] = Math.max(most + wall, edge);
    }
  }
  // The plan's grid: the box at its widest, and a little more for the taper below it (a block's underside can
  // dip under the widest height by half the seam's rise and fall), in cells of a spacing and a half, or coarser
  // for a large box (never more than `MOST_NODES` a side).
  const margin = t * (shi - slo + 2 * wall) + 2 * spacing;
  const u0r = -side[4] - margin, u1r = side[0] + margin, v0r = -side[6] - margin, v1r = side[2] + margin;
  const g = Math.max(spacing * 1.5, (u1r - u0r) / (MOST_NODES - 1), (v1r - v0r) / (MOST_NODES - 1));
  const nu = Math.ceil((u1r - u0r) / g) + 1, nv = Math.ceil((v1r - v0r) / g) + 1, nodes = nu * nv;
  const hit = new Uint8Array(nodes), top = new Float32Array(nodes).fill(-Infinity), bottom = new Float32Array(nodes).fill(Infinity);
  // Where the form stands over a node, and its top and bottom there: each point laid on the grid as the small disc
  // of surface it stands for (about a spacing round it), tilted as the surface is, so that the form's outline is
  // seen whole and its height at each node is the surface's own.
  const r = Math.max(spacing * 1.25, g * .75), reach = Math.ceil(r / g);
  for (let i = 0; i < count; i++) {
    const o = i * 6, nx = points[o + 3], ny = points[o + 4], nz = points[o + 5];
    const mu = e1[0] * nx + e1[1] * ny + e1[2] * nz, mv = e2[0] * nx + e2[1] * ny + e2[2] * nz, mz = d[0] * nx + d[1] * ny + d[2] * nz;
    const ci = Math.round((U[i] - u0r) / g), cj = Math.round((V[i] - v0r) / g);
    for (let dj = -reach; dj <= reach; dj++) for (let di = -reach; di <= reach; di++) {
      const ii = ci + di, jj = cj + dj;
      if (ii < 0 || jj < 0 || ii >= nu || jj >= nv) continue;
      const du = u0r + ii * g - U[i], dv = v0r + jj * g - V[i], lean = mu * du + mv * dv;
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
      let around = 0, hi = -Infinity, lo = Infinity;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const m = n + di + nu * dj; if ((di || dj) && was[m]) { around++; if (top[m] > hi) hi = top[m]; if (bottom[m] < lo) lo = bottom[m]; } }
      if (around >= 5) { hit[n] = 1; top[n] = hi; bottom[n] = lo; }
    }
  }
  // The seam's ribbons: their places (u, v, height) at five heights out to the wall, for the parting off the form;
  // and the nodes they stand over (and those next to them), where the drawn parting face stands back behind them.
  const su: number[] = [], sv: number[] = [], sh: number[] = [], ribbon = new Uint8Array(nodes), seamAt: number[] = [];
  const mark = (x: number, y: number, z: number) => { const i = Math.round((dot(e1, [x, y, z]) - u0r) / g), j = Math.round((dot(e2, [x, y, z]) - v0r) / g); if (i >= 0 && j >= 0 && i < nu && j < nv) ribbon[i + nu * j] = 1; };
  const lay = (x: number, y: number, z: number) => { su.push(dot(e1, [x, y, z])); sv.push(dot(e2, [x, y, z])); sh.push(dot(d, [x, y, z])); };
  const inRisen = new Uint8Array(total);
  for (const f of risen) inRisen[f] = 1;
  // (How far each ribbon runs before it meets the form again, as one round a narrow hole does, crossing it: only
  // so far does it say where the parting goes. Beyond, it is inside the form, and the form's own height rules.)
  const solid = (x: number, y: number, z: number) => {
    const i = Math.round((e1[0] * x + e1[1] * y + e1[2] * z - u0r) / g), j = Math.round((e2[0] * x + e2[1] * y + e2[2] * z - v0r) / g);
    if (i < 0 || j < 0 || i >= nu || j >= nv || !hit[i + nu * j]) return false;
    const h = d[0] * x + d[1] * y + d[2] * z;
    return h > bottom[i + nu * j] + spacing && h < top[i + nu * j] - spacing;
  };
  const reachOf = new Float32Array(total);
  for (const f of risen) {
    const o = f * FIN;
    reachOf[f] = wall;
    for (let h = 2 * spacing; h <= wall; h += g / 2) if (solid(fins![o] + fins![o + 6] * h, fins![o + 1] + fins![o + 7] * h, fins![o + 2] + fins![o + 8] * h)) { reachOf[f] = h; break; }
  }
  for (const f of risen) {
    const o = f * FIN, reach = reachOf[f];
    // (A wedge is excused only beside a seam judged sound there: one without draft, or not judged, vouches for no corner.)
    if (seams!.why[f] === SEAM.sound && fins![o + 9] >= 0) seamAt.push(fins![o], fins![o + 1], fins![o + 2]);
    for (let h = 0; h <= 4; h++) lay(fins![o] + fins![o + 6] * reach * h / 4, fins![o + 1] + fins![o + 7] * reach * h / 4, fins![o + 2] + fins![o + 8] * reach * h / 4);
    const m = seams!.next[f];
    if (m >= 0 && inRisen[m]) {
      const q = m * FIN, along = Math.max(1, Math.ceil(Math.hypot(fins![q] - fins![o], fins![q + 1] - fins![o + 1], fins![q + 2] - fins![o + 2]) / (g / 2)));
      const high = Math.min(reach, reachOf[m]), steps = Math.max(2, Math.ceil(high / (g / 2)));
      for (let s = 0; s <= along; s++) for (let h = 0; h <= steps; h++) {
        const at = s / along, up = high * h / steps;
        mark(fins![o] + (fins![q] - fins![o]) * at + (fins![o + 6] + (fins![q + 6] - fins![o + 6]) * at) * up, fins![o + 1] + (fins![q + 1] - fins![o + 1]) * at + (fins![o + 7] + (fins![q + 7] - fins![o + 7]) * at) * up,
          fins![o + 2] + (fins![q + 2] - fins![o + 2]) * at + (fins![o + 8] + (fins![q + 8] - fins![o + 8]) * at) * up);
      }
    } else { const steps = Math.max(2, Math.ceil(reach / (g / 2))); for (let h = 0; h <= steps; h++) mark(fins![o] + fins![o + 6] * reach * h / steps, fins![o + 1] + fins![o + 7] * reach * h / steps, fins![o + 2] + fins![o + 8] * reach * h / steps); }
  }
  { const was = ribbon.slice(); for (let jj = 0; jj < nv; jj++) for (let ii = 0; ii < nu; ii++) if (was[ii + nu * jj]) for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const i2 = ii + di, j2 = jj + dj; if (i2 >= 0 && j2 >= 0 && i2 < nu && j2 < nv) ribbon[i2 + nu * j2] = 1; } }
  // The parting's height off the form: the ribbons' heights round each node, the nearer weighing far more (as the
  // inverse fourth power of how far, seen along the axis). Over the form: midway between its top and bottom.
  const parting = new Float32Array(nodes), samples = sh.length, soft = g * g;
  for (let n = 0; n < nodes; n++) {
    if (n % 2048 === 2047) await input.breathe?.();
    if (hit[n]) { parting[n] = (top[n] + bottom[n]) / 2; continue; }
    const x = u0r + (n % nu) * g, y = v0r + Math.floor(n / nu) * g;
    let sum = 0, weight = 0;
    for (let s = 0; s < samples; s++) { const du = su[s] - x, dv = sv[s] - y, q = du * du + dv * dv + soft, wgt = 1 / (q * q); sum += wgt * sh[s]; weight += wgt; }
    parting[n] = sum / weight;
  }
  const low: [Float32Array, Float32Array] = [new Float32Array(nodes), new Float32Array(nodes)];
  for (let n = 0; n < nodes; n++) { low[0][n] = hit[n] ? top[n] : parting[n]; low[1][n] = hit[n] ? -bottom[n] : -parting[n]; }
  return { made: true, d, e1, e2, z0, sign: [1, -1], planes, back, u0: u0r, v0: v0r, g, nu, nv, hit, top, bottom, parting, ribbon, low, wall, spacing, unit: mm,
    across: [side[0] + side[4], side[2] + side[6]], tall: [back[0] - z0, back[1] + z0], seamAt: Float32Array.from(seamAt), timings: { frame: performance.now() - started } };
}

/** How finely a block's box faces are divided: the tiles' half stripe (four spacings), or a 28th of the box's
 * longest side where that is more. The stripes of doubt on the blocks are twice this wide. */
export function faceStep(frame: BlockFrame): number {
  return Math.max(4 * frame.spacing, Math.max(frame.across[0], frame.across[1], frame.tall[0] + frame.tall[1]) / FACE_PARTS);
}

/** A block's box top at (u, v): the lowest of its planes there (z'). */
export function boxTop(frame: BlockFrame, k: number, u: number, v: number): number {
  const p = frame.planes[k];
  let least = Infinity;
  for (let o = 0; o < p.length; o += 4) { const z = (p[o + 3] - p[o] * u - p[o + 1] * v) / p[o + 2]; if (z < least) least = z; }
  return least;
}

/** A block's underside at (u, v) (z'), between the grid's nodes; NaN off the grid. */
export function blockLow(frame: BlockFrame, k: number, u: number, v: number): number {
  const fx = (u - frame.u0) / frame.g, fy = (v - frame.v0) / frame.g;
  if (!(fx >= 0 && fy >= 0 && fx <= frame.nu - 1 && fy <= frame.nv - 1)) return NaN;
  const i = Math.min(frame.nu - 2, Math.floor(fx)), j = Math.min(frame.nv - 2, Math.floor(fy)), x = fx - i, y = fy - j, n = i + frame.nu * j, low = frame.low[k];
  return (low[n] * (1 - x) + low[n + 1] * x) * (1 - y) + (low[n + frame.nu] * (1 - x) + low[n + frame.nu + 1] * x) * y;
}

/** Whether the place (x, y, z) is inside block `k` by more than `margin`. */
export function inBlock(frame: BlockFrame, k: number, x: number, y: number, z: number, margin: number): boolean {
  const u = frame.e1[0] * x + frame.e1[1] * y + frame.e1[2] * z, v = frame.e2[0] * x + frame.e2[1] * y + frame.e2[2] * z;
  const h = frame.sign[k] * (frame.d[0] * x + frame.d[1] * y + frame.d[2] * z), low = blockLow(frame, k, u, v);
  return h > low + margin && h < boxTop(frame, k, u, v) - margin;
}

/** Whether the form stands round the place (x, y, z): over the nearest node, between the form's bottom and top
 * there by more than `margin` (taken as solid between: a pocket along the axis is not seen). */
function inForm(frame: BlockFrame, x: number, y: number, z: number, margin: number): boolean {
  const { e1, e2, d } = frame, i = Math.round((e1[0] * x + e1[1] * y + e1[2] * z - frame.u0) / frame.g), j = Math.round((e2[0] * x + e2[1] * y + e2[2] * z - frame.v0) / frame.g);
  if (i < 0 || j < 0 || i >= frame.nu || j >= frame.nv) return false;
  const n = i + frame.nu * j, h = d[0] * x + d[1] * y + d[2] * z;
  return frame.hit[n] === 1 && h > frame.bottom[n] + margin && h < frame.top[n] - margin;
}

/** The faces of one block, as finished triangles and as test places. */
export type BlockFaces = {
  /** Triangles: xyz a corner, three corners each; for each triangle its outward normal (xyz) and whether it is the
   * parting face (1) or the box (0). Coloured by `buildWalls`. */
  positions: Float32Array; normals: Float32Array; parting: Uint8Array; triangles: number;
  /** Test places on the block's outside and its parting face off the form (xyz, and the outward normal, six each). */
  places: Float32Array;
};

/** One block's faces: its sides, chamfers and back (the box's planes, each a convex face, cut off below by the
 * block's underside), and its parting face off the form (from the grid's nodes; where a seam's ribbon stands over
 * it, a little back behind the ribbon, by `behind`, so that the ribbon shows in front). `step`: about how far apart
 * the box's faces are divided (for stripes, and for the test places). */
export function blockFaces(frame: BlockFrame, k: number, step: number, behind: number): BlockFaces {
  const tris: number[] = [], norms: number[] = [], kinds: number[] = [], places: number[] = [];
  const { e1, e2, d, g, nu, nv, u0, v0 } = frame, sign = frame.sign[k], P = frame.planes[k], planes = P.length / 4;
  const world = (u: number, v: number, z: number, out: number[]) => { const h = sign * z; out.push(e1[0] * u + e2[0] * v + d[0] * h, e1[1] * u + e2[1] * v + d[1] * h, e1[2] * u + e2[2] * v + d[2] * h); };
  const normalOf = (a: number, b: number, c: number): Vec => unit([e1[0] * a + e2[0] * b + d[0] * sign * c, e1[1] * a + e2[1] * b + d[1] * sign * c, e1[2] * a + e2[2] * b + d[2] * sign * c]);
  const triangle = (corners: number[], normal: Vec, kind: number) => { tris.push(...corners); norms.push(...normal); kinds.push(kind); };
  let floor = Infinity;
  for (let n = 0; n < frame.low[k].length; n++) if (frame.low[k][n] < floor) floor = frame.low[k][n];
  floor -= 2 * g;
  /** A convex polygon (x, y pairs) clipped to a·x + b·y ≤ c. */
  const clip = (poly: number[], a: number, b: number, c: number) => {
    const out: number[] = [], n = poly.length / 2;
    for (let i = 0; i < n; i++) {
      const x0 = poly[i * 2], y0 = poly[i * 2 + 1], x1 = poly[((i + 1) % n) * 2], y1 = poly[((i + 1) % n) * 2 + 1];
      const f0 = a * x0 + b * y0 - c, f1 = a * x1 + b * y1 - c;
      if (f0 <= 0) out.push(x0, y0);
      if ((f0 < 0 && f1 > 0) || (f0 > 0 && f1 < 0)) { const s = f0 / (f0 - f1); out.push(x0 + (x1 - x0) * s, y0 + (y1 - y0) * s); }
    }
    return out;
  };
  const big = 1e3 * (frame.across[0] + frame.across[1] + frame.back[0] + frame.back[1] + 1);
  // The sides and the chamfers on the back: each face is a plane a·(u, v) + c·z' = K. Its points are
  // (u, v) = n·(α − β·z') + h·s, with n its direction square to the axis, h along it, and z' up: s and z' are the
  // face's own coordinates, and every other plane bounds it as a line in them.
  for (let j = 0; j < planes; j++) {
    if (j === 8) continue;
    const o = j * 4, size = Math.hypot(P[o], P[o + 1]), nx = P[o] / size, ny = P[o + 1] / size, hx = -ny, hy = nx;
    const alpha = P[o + 3] / size, beta = P[o + 2] / size;
    let poly = [-big, floor, big, floor, big, frame.back[k] + 1, -big, frame.back[k] + 1];
    for (let i = 0; i < planes && poly.length; i++) {
      if (i === j) continue;
      const q = i * 4, along = P[q] * nx + P[q + 1] * ny;
      poly = clip(poly, P[q] * hx + P[q + 1] * hy, P[q + 2] - beta * along, P[q + 3] - alpha * along);
    }
    if (poly.length < 6) continue;
    const normal = normalOf(P[o], P[o + 1], P[o + 2]);
    const at = (s: number, z: number): [number, number] => [nx * (alpha - beta * z) + hx * s, ny * (alpha - beta * z) + hy * s];
    // Stations along the face, a step apart and at its corners; at each, the face from where it leaves the block's
    // underside up to its top edge.
    const xs = poly.filter((_, i) => i % 2 === 0), lo = Math.min(...xs), hi = Math.max(...xs);
    const stations = new Set<number>([...xs]);
    for (let s = Math.ceil(lo / step) * step; s < hi; s += step) stations.add(s);
    const sorted = [...stations].sort((p, q) => p - q);
    const span = (s: number): [number, number] | null => {
      let a = Infinity, b = -Infinity;
      const n = poly.length / 2;
      for (let i = 0; i < n; i++) {
        const x0 = poly[i * 2], y0 = poly[i * 2 + 1], x1 = poly[((i + 1) % n) * 2], y1 = poly[((i + 1) % n) * 2 + 1];
        if ((x0 - s) * (x1 - s) > 0) continue;
        if (Math.abs(x1 - x0) < 1e-12) { a = Math.min(a, y0, y1); b = Math.max(b, y0, y1); continue; }
        const y = y0 + (y1 - y0) * (s - x0) / (x1 - x0);
        if (y < a) a = y; if (y > b) b = y;
      }
      if (!(b > a)) return null;
      // (Cut off below by the underside: the lowest height of the face there that is in the block.)
      const above = (z: number) => { const [u, v] = at(s, z), l = blockLow(frame, k, u, v); return !Number.isFinite(l) || z >= l; };
      if (!above(b)) return null;
      if (above(a)) return [a, b];
      let x = a, y = b;
      for (let n2 = 0; n2 < 24; n2++) { const m = (x + y) / 2; if (above(m)) y = m; else x = m; }
      return [y, b];
    };
    const spans = sorted.map(span);
    for (let n = 0; n + 1 < sorted.length; n++) {
      const p = spans[n], q = spans[n + 1];
      if (!p || !q) continue;
      const rows = Math.max(1, Math.ceil(Math.max(p[1] - p[0], q[1] - q[0]) / step));
      for (let r = 0; r < rows; r++) {
        const corner = (s: number, sp: [number, number], f: number, out: number[]) => { const z = sp[0] + (sp[1] - sp[0]) * f, [u, v] = at(s, z); world(u, v, z, out); };
        const c: number[] = [];
        corner(sorted[n], p, r / rows, c); corner(sorted[n + 1], q, r / rows, c); corner(sorted[n + 1], q, (r + 1) / rows, c); corner(sorted[n], p, (r + 1) / rows, c);
        triangle([...c.slice(0, 3), ...c.slice(3, 6), ...c.slice(6, 9)], normal, 0);
        triangle([...c.slice(0, 3), ...c.slice(6, 9), ...c.slice(9, 12)], normal, 0);
      }
      for (let r = 0; r <= rows; r++) { const z = p[0] + (p[1] - p[0]) * r / rows, [u, v] = at(sorted[n], z), out: number[] = []; world(u, v, z, out); places.push(...out, ...normal); }
    }
  }
  // The back: flat, square to the axis, its outline the other planes at its height; divided into squares.
  {
    let poly = [-big, -big, big, -big, big, big, -big, big];
    const zb = frame.back[k];
    for (let i = 0; i < planes && poly.length; i++) if (i !== 8) poly = clip(poly, P[i * 4], P[i * 4 + 1], P[i * 4 + 3] - P[i * 4 + 2] * zb);
    if (poly.length >= 6) {
      const xs = poly.filter((_, i) => i % 2 === 0), ys = poly.filter((_, i) => i % 2 === 1), normal = normalOf(0, 0, 1);
      for (let x = Math.min(...xs); x < Math.max(...xs); x += step) for (let y = Math.min(...ys); y < Math.max(...ys); y += step) {
        let cell = [x, y, x + step, y, x + step, y + step, x, y + step];
        for (let i = 0; i < planes && cell.length; i++) if (i !== 8) cell = clip(cell, P[i * 4], P[i * 4 + 1], P[i * 4 + 3] - P[i * 4 + 2] * zb);
        if (cell.length < 6) continue;
        // (Where the parting rises to the back, the back is left open there rather than drawn through it.)
        if (cell.some((value, i) => i % 2 === 0 && !(blockLow(frame, k, value, cell[i + 1]) < zb))) continue;
        const corners: number[] = [];
        for (let i = 0; i < cell.length; i += 2) world(cell[i], cell[i + 1], zb, corners);
        for (let i = 1; i + 1 < cell.length / 2; i++) triangle([...corners.slice(0, 3), ...corners.slice(i * 3, i * 3 + 3), ...corners.slice(i * 3 + 3, i * 3 + 6)], normal, 0);
        places.push(...corners.slice(0, 3), ...normal);
      }
    }
  }
  // The parting face off the form: from the grid, each cell whose nodes are all off the form, cut at the block's
  // sides where they cross it.
  const low = frame.low[k], inside = new Float32Array(nu * nv);
  for (let n = 0; n < nu * nv; n++) inside[n] = boxTop(frame, k, u0 + (n % nu) * g, v0 + Math.floor(n / nu) * g) - low[n];
  const height = (n: number) => low[n] + (frame.ribbon[n] ? behind : 0);
  for (let j = 0; j + 1 < nv; j++) for (let i = 0; i + 1 < nu; i++) {
    const corners = [i + nu * j, i + 1 + nu * j, i + 1 + nu * (j + 1), i + nu * (j + 1)];
    if (corners.some(n => frame.hit[n]) || corners.every(n => !(inside[n] > 0))) continue;
    const poly: number[] = [];
    for (let c = 0; c < 4; c++) {
      const n = corners[c], m = corners[(c + 1) % 4], fn = inside[n], fm = inside[m];
      const at = (n2: number): Vec => [u0 + (n2 % nu) * g, v0 + Math.floor(n2 / nu) * g, height(n2)];
      if (fn > 0) poly.push(...at(n));
      if ((fn > 0) !== (fm > 0)) {
        // (Where the block's side crosses the edge: found exactly, as the side is steep and the box's top is no
        // straight line between two nodes. The underside along an edge is a straight line.)
        const a = at(n), b = at(m), la = low[n], lb = low[m];
        let lo = 0, hi = 1;
        for (let k2 = 0; k2 < 24; k2++) { const s = (lo + hi) / 2, u = a[0] + (b[0] - a[0]) * s, v = a[1] + (b[1] - a[1]) * s; if ((boxTop(frame, k, u, v) - (la + (lb - la) * s) > 0) === (fn > 0)) lo = s; else hi = s; }
        const s = (lo + hi) / 2;
        poly.push(a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s, la + (lb - la) * s);
      }
    }
    if (poly.length < 9) continue;
    // (Its outward normal: down from the block, tilted as the parting slopes.)
    const n0 = corners[0], gu = (low[corners[1]] - low[n0] + low[corners[2]] - low[corners[3]]) / (2 * g), gv = (low[corners[3]] - low[n0] + low[corners[2]] - low[corners[1]]) / (2 * g);
    const normal = normalOf(gu, gv, -1), out: number[] = [];
    for (let c = 0; c < poly.length; c += 3) world(poly[c], poly[c + 1], poly[c + 2], out);
    for (let c = 1; c + 1 < poly.length / 3; c++) triangle([...out.slice(0, 3), ...out.slice(c * 3, c * 3 + 3), ...out.slice(c * 3 + 3, c * 3 + 6)], normal, 1);
    if (!frame.ribbon[n0] && inside[n0] > 0) { const at: number[] = []; world(u0 + i * g, v0 + j * g, low[n0], at); places.push(...at, ...normal); }
  }
  return { positions: Float32Array.from(tris), normals: Float32Array.from(norms), parting: Uint8Array.from(kinds), triangles: kinds.length, places: Float32Array.from(places) };
}

/** The wall in a block: for each point, how much of its own block's plaster stands over it along its normal (up to
 * the wall), and what ends it (matrix-wall.ts `WallMeasure`): the full wall; the form met again across a gap (a
 * core: solid plaster across, pick 10 of the note); or the other block (`ends` 2, the other piece). Where the other
 * block is met close to a seam, so that the plaster there is the wedge between the cavity and the seam face, that
 * wedge is the seam's to judge (its corner is never under 30 degrees where its lean was fitted: section 7), and
 * the point's end is `wedge` (3): not thin. Measured from the seam's nearest fitted place, a point `s` away has a
 * wedge of s·tan 30° of plaster over it at the least (less a cell of the plan, to which the parting is known);
 * plaster under that (and under the wall) is not a wedge, and
 * is measured as it is. `cores`: the points step 2's measure finds solid across a gap of their own piece. */
export function blockMeasure(frame: BlockFrame, points: Float32Array, piece: ArrayLike<number>, cores: { height: Float32Array; ends: Uint8Array }): { height: Float32Array; ends: Uint8Array; other: Uint8Array } {
  const count = Math.min(piece.length, Math.floor(points.length / 6)), { wall, spacing } = frame;
  const height = new Float32Array(count).fill(wall), ends = new Uint8Array(count), other = new Uint8Array(count).fill(255);
  // (The parting off the form is known to about a cell of the plan, and a point to about a spacing: a wedge is
  // allowed the larger of the two short of its line.)
  const step = Math.max(frame.g / 2, spacing / 2), margin = spacing / 2, slack = Math.max(frame.g, spacing), seam = frame.seamAt, places = seam.length / 3;
  // (The seam's places by cell, for the nearest one to each point.)
  const cell = Math.max(wall, spacing), grid = new Map<string, number[]>();
  for (let s = 0; s < places; s++) { const key = `${Math.floor(seam[s * 3] / cell)},${Math.floor(seam[s * 3 + 1] / cell)},${Math.floor(seam[s * 3 + 2] / cell)}`; const list = grid.get(key); if (list) list.push(s); else grid.set(key, [s]); }
  const nearestSeam = (x: number, y: number, z: number) => {
    let best = Infinity;
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
    for (let dz = -2; dz <= 2; dz++) for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) for (const s of grid.get(`${cx + dx},${cy + dy},${cz + dz}`) ?? []) {
      const ex = seam[s * 3] - x, ey = seam[s * 3 + 1] - y, ez = seam[s * 3 + 2] - z, d2 = ex * ex + ey * ey + ez * ez;
      if (d2 < best) best = d2;
    }
    return Math.sqrt(best);
  };
  for (let i = 0; i < count; i++) {
    const k = piece[i];
    if (k !== 0 && k !== 1) continue;
    if (cores.ends[i] === 1) { ends[i] = 1; other[i] = k; height[i] = Math.min(wall, cores.height[i]); continue; }
    const o = i * 6, px = points[o], py = points[o + 1], pz = points[o + 2], nx = points[o + 3], ny = points[o + 4], nz = points[o + 5];
    for (let h = step; h <= wall + 1e-9; h += step) {
      const x = px + nx * h, y = py + ny * h, z = pz + nz * h;
      // (The form met again: only clear of the point's own disc on the plan, two cells or spacings out.)
      if (h > 2 * Math.max(spacing, frame.g) && inForm(frame, x, y, z, Math.max(spacing, frame.g / 2))) { ends[i] = 1; other[i] = k; height[i] = h; break; }
      if (inBlock(frame, 1 - k, x, y, z, margin)) {
        height[i] = h; other[i] = 1 - k;
        // (A wedge at a seam: its corner is the seam's to judge. Only near a seam judged sound, only as thick as a
        // 30-degree wedge from it, and only where the parting the plaster meets does stand at 30 degrees or more to
        // the cavity there, less 5 degrees for the plan's roughness: the corner between the cavity and the parting
        // is the angle between this point's normal and the parting's own.)
        ends[i] = h >= WEDGE_CORNER * nearestSeam(px, py, pz) - slack && partingCorner(frame, 1 - k, x, y, z, nx, ny, nz) >= WEDGE_LEAST ? 3 : 2;
        break;
      }
    }
  }
  return { height, ends, other };
}

/** The least corner a wedge is excused at, measured on the plan: 30 degrees less 5 for its roughness. */
const WEDGE_LEAST = 25 * Math.PI / 180;

/** The corner (radians, 0 to 90 degrees) between a direction (nx, ny, nz) and the parting face of block `j`'s
 * underside at (x, y, z): the angle between the direction and the face's normal, from the underside's slope there. */
function partingCorner(frame: BlockFrame, j: number, x: number, y: number, z: number, nx: number, ny: number, nz: number): number {
  const { e1, e2, d, g } = frame, u = e1[0] * x + e1[1] * y + e1[2] * z, v = e2[0] * x + e2[1] * y + e2[2] * z;
  const du = (blockLow(frame, j, u + g / 2, v) - blockLow(frame, j, u - g / 2, v)) / g, dv = (blockLow(frame, j, u, v + g / 2) - blockLow(frame, j, u, v - g / 2)) / g;
  if (!Number.isFinite(du) || !Number.isFinite(dv)) return 0;
  const sign = frame.sign[j], m = unit([e1[0] * du + e2[0] * dv - d[0] * sign, e1[1] * du + e2[1] * dv - d[1] * sign, e1[2] * du + e2[2] * dv - d[2] * sign]);
  return Math.acos(Math.min(1, Math.abs(m[0] * nx + m[1] * ny + m[2] * nz)));
}

/** What the check found on the blocks' outsides: for each block (as it comes off, the other in place), how many of
 * the test places were stopped by the other block, how many only touched it, how many the cast stopped or could not
 * settle, and how many were carried; and the milliseconds it took. */
export type Outsides = {
  stopped: [number, number]; touched: [number, number]; held: [number, number]; open: [number, number]; places: [number, number];
  /** Test places that began inside the other block (where the two blocks' outlines are only roughly known): not carried. */
  unplaced: number;
  timings: Record<string, number>;
};

/** The check of the solid pieces on the blocks' outsides (approved 21 November: "check two-block moulds as chamfered
 * blocks once the blocks are drawn"). Each block is carried along its pull with the other in place: the leading side
 * of its outside, its parting face off the form and its cavity are carried along the pull and stopped where they
 * pass into the other block; and the other block's leading side is carried the opposite way into it (the same
 * motion seen from the other block). The block's outside and parting face are carried against the cast as well,
 * where their path can reach the form at all. Never more than doubt where too few places are stopped. */
export async function checkOutsides(frame: BlockFrame, faces: [BlockFaces, BlockFaces], points: Float32Array, piece: ArrayLike<number>, pulls: ArrayLike<number>,
  cast?: CastRays, breathe?: () => Promise<void>): Promise<Outsides> {
  const started = performance.now(), count = Math.min(piece.length, Math.floor(points.length / 6));
  const margin = MARGIN_CELLS * frame.g, step = frame.g;
  const out: Outsides = { stopped: [0, 0], touched: [0, 0], held: [0, 0], open: [0, 0], places: [0, 0], unplaced: 0, timings: {} };
  // The test places of each block: its outside, its parting face off the form, and its cavity (the surface's points, facing into the form).
  const placesOf = (k: number) => {
    const list: number[] = [];
    const f = faces[k].places;
    for (let n = 0; n < f.length; n++) list.push(f[n]);
    for (let i = 0; i < count; i++) if (piece[i] === k) { const o = i * 6; list.push(points[o], points[o + 1], points[o + 2], -points[o + 3], -points[o + 4], -points[o + 5]); }
    return { all: Float32Array.from(list), outside: f.length / 6 };
  };
  const sets = [placesOf(0), placesOf(1)];
  // How far a path may run: out of the plan's grid seen along the axis, or past the far end of the box.
  const span = Math.hypot(frame.nu * frame.g, frame.nv * frame.g, frame.back[0] + frame.back[1]), most = Math.ceil(span / step) + 2;
  const uOf = (x: number, y: number, z: number) => frame.e1[0] * x + frame.e1[1] * y + frame.e1[2] * z, vOf = (x: number, y: number, z: number) => frame.e2[0] * x + frame.e2[1] * y + frame.e2[2] * z;
  const lowest = [0, 1].map(k => { let least = Infinity; for (const value of frame.low[k]) if (value < least) least = value; return least; });
  /** Steps of a path (from x, along dir) inside block `k` by more than the margin; -1 if it begins inside. */
  const carry = (x: number, y: number, z: number, dir: Vec, k: number) => {
    if (inBlock(frame, k, x, y, z, margin)) return -1;
    const rise = frame.sign[k] * dot(frame.d, dir);
    let inside = 0;
    for (let s = 1; s <= most; s++) {
      const px = x + dir[0] * step * s, py = y + dir[1] * step * s, pz = z + dir[2] * step * s;
      const u = uOf(px, py, pz), v = vOf(px, py, pz), h = frame.sign[k] * (frame.d[0] * px + frame.d[1] * py + frame.d[2] * pz);
      if (u < frame.u0 || v < frame.v0 || u > frame.u0 + (frame.nu - 1) * frame.g || v > frame.v0 + (frame.nv - 1) * frame.g) break;
      if ((h > frame.back[k] && rise >= 0) || (h < lowest[k] && rise <= 0)) break;
      if (inBlock(frame, k, px, py, pz, margin)) { inside++; if (inside >= BLOCK_STEPS) break; }
    }
    return inside;
  };
  // The form's box, a spacing larger: a path that never comes into it never meets the cast.
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count; i++) for (let a = 0; a < 3; a++) { const value = points[i * 6 + a]; if (value < lo[a]) lo[a] = value; if (value > hi[a]) hi[a] = value; }
  for (let a = 0; a < 3; a++) { lo[a] -= frame.spacing; hi[a] += frame.spacing; }
  const meets = (x: number, y: number, z: number, dir: Vec) => {
    let enter = 0, leave = Infinity;
    const at = [x, y, z];
    for (let a = 0; a < 3; a++) {
      if (Math.abs(dir[a]) < 1e-12) { if (at[a] < lo[a] || at[a] > hi[a]) return false; continue; }
      let t0 = (lo[a] - at[a]) / dir[a], t1 = (hi[a] - at[a]) / dir[a];
      if (t0 > t1) [t0, t1] = [t1, t0];
      if (t0 > enter) enter = t0; if (t1 < leave) leave = t1;
    }
    return enter <= leave;
  };
  for (const k of [0, 1]) {
    const j = 1 - k, pull = unit([pulls[k * 3], pulls[k * 3 + 1], pulls[k * 3 + 2]]), back: Vec = [-pull[0], -pull[1], -pull[2]];
    let stopped = 0, touched = 0, carried = 0;
    // Block k's leading places, along its pull, into block j; and block j's leading places, the other way, into block k.
    for (const [set, dir, into] of [[sets[k], pull, j], [sets[j], back, k]] as [typeof sets[0], Vec, number][]) {
      const all = set.all;
      for (let n = 0; n < all.length; n += 6) {
        if (n % 12288 === 12282) await breathe?.();
        if (all[n + 3] * dir[0] + all[n + 4] * dir[1] + all[n + 5] * dir[2] < LEADING) continue;
        const inside = carry(all[n], all[n + 1], all[n + 2], dir, into);
        // (A place that begins inside the other block, where the two outlines are only roughly known, is in doubt:
        // never counted clear.)
        if (inside < 0) { out.unplaced++; carried++; touched++; continue; }
        carried++;
        if (inside >= BLOCK_STEPS) stopped++; else if (inside > 0) touched++;
      }
      await breathe?.();
    }
    out.stopped[k] = stopped; out.touched[k] = touched; out.places[k] = carried;
    // Against the cast: the block's outside and parting face (its cavity is the surface's own check's), where the path can reach the form.
    if (cast) {
      const at: number[] = [], all = sets[k].all;
      for (let n = 0; n < sets[k].outside * 6; n += 6) {
        if (all[n + 3] * pull[0] + all[n + 4] * pull[1] + all[n + 5] * pull[2] < LEADING) continue;
        if (meets(all[n], all[n + 1], all[n + 2], pull)) at.push(all[n], all[n + 1], all[n + 2]);
      }
      if (at.length) {
        const codes = await cast(Float32Array.from(at), pull);
        for (let n = 0; n < codes.length; n++) { if (codes[n] === PULL.blocked) out.held[k]++; else if (codes[n] !== PULL.clear) out.open[k]++; }
      }
      await breathe?.();
    }
  }
  out.timings.outsides = performance.now() - started;
  return out;
}

/** The check of the solid pieces with the blocks' outsides added: a block stopped by the other block on `FEW` test
 * places or more is a certain block; on fewer, or only touching it, the pair is in doubt (`WHY.block`); and the same
 * against the cast. Nothing the check found before is taken away: the blocks can only add. The order and what can be
 * relied on are found again from the whole, as matrix-removal.ts finds them. */
export function withOutsides(removal: Removal, outsides: Outsides): Removal {
  const blocks: RemovalBlock[] = removal.blocks.map(block => [...block] as RemovalBlock), unresolved: RemovalDoubt[] = removal.unresolved.map(doubt => [...doubt] as RemovalDoubt);
  const reasons = removal.reasons.slice(), pieces = 2;
  const has = (q: number, by: number) => blocks.some(block => block[0] === q && block[1] === by);
  for (const k of [0, 1]) {
    const j = 1 - k, all = Math.max(1, outsides.places[k]);
    if (outsides.stopped[k] >= FEW) { if (!has(k, j)) blocks.push([k, j, outsides.stopped[k] / all]); }
    else if (outsides.stopped[k] + outsides.touched[k] > 0 && !has(k, j)) {
      unresolved.push([k, j, (outsides.stopped[k] + outsides.touched[k]) / all, WHY.block]);
      reasons.push(`piece ${k + 1}'s block may touch piece ${j + 1}'s as it comes off`);
    }
    if (outsides.held[k] >= FEW) { if (!has(k, -1)) blocks.push([k, -1, outsides.held[k] / all]); }
    else if (outsides.held[k] + outsides.open[k] > 0 && !has(k, -1)) {
      unresolved.push([k, -1, (outsides.held[k] + outsides.open[k]) / all, WHY.block]);
      reasons.push(`the form may hold piece ${k + 1}'s block`);
    }
  }
  const certain = removalOrder(blocks, pieces);
  let order = certain.order, settled = true;
  if (order && unresolved.length) {
    const cautious = removalOrder([...blocks, ...unresolved], pieces);
    if (cautious.order) order = cautious.order; else settled = false;
  }
  return { ...removal, blocks, unresolved, order, stuck: certain.stuck, behind: certain.behind, reasons,
    anyOrder: certain.anyOrder && !unresolved.length && !removal.coarse && !removal.trapped, sure: settled && !removal.coarse && !removal.trapped, outsides };
}

/** What the blocks' outsides added to the check, in the line's words: '' where nothing; else, e.g., "piece 2's
 * block meets piece 1's as it comes off", "the form may hold piece 1's block". */
export function outsidesSaid(outsides: Outsides | undefined): string {
  if (!outsides) return '';
  const said: string[] = [];
  for (const k of [0, 1]) {
    const j = 1 - k;
    if (outsides.stopped[k] >= FEW) said.push(`piece ${k + 1}'s block meets piece ${j + 1}'s as it comes off`);
    else if (outsides.stopped[k] + outsides.touched[k] > 0) said.push(`piece ${k + 1}'s block may touch piece ${j + 1}'s as it comes off`);
    if (outsides.held[k] >= FEW) said.push(`the form holds piece ${k + 1}'s block`);
    else if (outsides.held[k] + outsides.open[k] > 0) said.push(`the form may hold piece ${k + 1}'s block`);
  }
  return said.join('; ');
}
