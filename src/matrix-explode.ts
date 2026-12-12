// Matrix's exploded view (docs/matrix-blocks.md, step 1; docs/matrix-design.md, "What comes out"): each piece's
// patch of the surface slides off along its pull, in the removal order the check of the solid pieces found
// (matrix-removal.ts). Here, without the page: which piece slides when and how far, what stays on the form and
// why, the words for the line, and the patches themselves as small flat tiles, one for each of the check's points.
//
// It shows only what the check found. Without an answer nothing slides; a piece the check calls stuck stays on the
// form and is striped red; a piece whose answer is in doubt slides in its turn, striped pale, and the line says so.
import { removalOrder, WHY, type Removal } from './matrix-removal';

/** How a piece is shown. `slides`: it comes off in its turn. `doubt`: it comes off in its turn, but the check
 * could not be certain of it. `stuck`: the form holds it, or it is one of a ring that block each other: it stays.
 * `behind`: it only waits behind stuck pieces: it stays. `unchecked`: no answer yet: it stays. */
export const EXPLODE = { slides: 0, doubt: 1, stuck: 2, behind: 3, unchecked: 4 } as const;

/** How far beyond its own depth a piece is drawn off, as a share of the form's longest side. */
export const EXPLODE_CLEAR = .35;

export type ExplodePlan = {
  pieces: number;
  /** What the check answered: nothing yet; any order; an order (certain or not); or none. */
  answer: 'unchecked' | 'any' | 'order' | 'none';
  /** Whether the order can be relied on (as the Matrix line says: without "not certain"). */
  certain: boolean;
  /** The pieces that slide, in the order they come off. */
  order: number[];
  /** For each piece, its turn (0 first), or -1 where it stays on the form. With "any order" every turn is 0. */
  turn: Int32Array;
  /** How many turns the slider is divided into. */
  turns: number;
  /** For each piece, how it is shown (`EXPLODE`). */
  state: Uint8Array;
  /** For each piece, how far it has gone along its pull when it is fully off, in the scene's units. */
  travel: Float32Array;
};

/** The plan for an arrangement: `removal` as the check answered (none: not checked yet), how many `pieces`, each
 * piece's depth along its pull (how far it must be drawn to come clear of itself; anything that is no length
 * counts as none), and the form's longest side. */
export function explodePlan(removal: Removal | undefined, pieces: number, depths: ArrayLike<number>, extent: number): ExplodePlan {
  const turn = new Int32Array(pieces).fill(-1), state = new Uint8Array(pieces).fill(EXPLODE.unchecked), travel = new Float32Array(pieces);
  const clear = Math.max(0, extent) * EXPLODE_CLEAR;
  for (let k = 0; k < pieces; k++) { const depth = Number(depths[k]); travel[k] = (depth > 0 && depth < Infinity ? depth : 0) + clear; }
  if (!removal) return { pieces, answer: 'unchecked', certain: false, order: [], turn, turns: 0, state, travel };
  // The pieces in doubt: every one where the look was rough or the surface check still holds points (nothing can
  // be told apart there); otherwise those of the pairs that could not be called, and of the seams judged without
  // draft. (A seam that could not be judged leaves its pair's answer as it was: no doubt of its own.)
  const doubted = new Uint8Array(pieces), certain = removal.anyOrder || (!!removal.order && removal.sure);
  if (!certain) {
    if (removal.coarse || removal.trapped > 0) doubted.fill(1);
    for (const [piece, by] of removal.unresolved) { if (piece >= 0 && piece < pieces) doubted[piece] = 1; if (by >= 0 && by < pieces) doubted[by] = 1; }
    for (const [a, b, why] of removal.flagged ?? []) if (why !== WHY.unjudged) { if (a >= 0 && a < pieces) doubted[a] = 1; if (b >= 0 && b < pieces) doubted[b] = 1; }
  }
  if (removal.anyOrder) {
    const order = Array.from({ length: pieces }, (_, k) => k);
    turn.fill(0); state.fill(EXPLODE.slides);
    return { pieces, answer: 'any', certain: true, order, turn, turns: pieces ? 1 : 0, state, travel };
  }
  // With an order: one piece at a time, in that order. With none: the pieces that are free before the stuck ones
  // (by the certain blocks, as the order is found) come off in turn, and the rest stay.
  const order = (removal.order ?? removalOrder(removal.blocks, pieces).first).filter(piece => piece >= 0 && piece < pieces);
  order.forEach((piece, n) => { turn[piece] = n; state[piece] = doubted[piece] ? EXPLODE.doubt : EXPLODE.slides; });
  if (!removal.order) {
    for (const piece of removal.behind) if (piece >= 0 && piece < pieces && turn[piece] < 0) state[piece] = EXPLODE.behind;
    // (Whatever is neither free nor said to wait behind is stuck: never left unmarked.)
    for (let k = 0; k < pieces; k++) if (turn[k] < 0 && state[k] !== EXPLODE.behind) state[k] = EXPLODE.stuck;
  }
  return { pieces, answer: removal.order ? 'order' : 'none', certain, order, turn, turns: order.length, state, travel };
}

/** How far each piece has slid along its pull with the slider at `amount` (0 at rest to 1, everything off): one
 * piece at a time, each fully off before the next begins; with "any order", all together. */
export function explodeOffsets(plan: ExplodePlan, amount: number): Float32Array {
  const offsets = new Float32Array(plan.pieces), at = Math.min(1, Math.max(0, Number.isFinite(amount) ? amount : 0)) * plan.turns;
  for (let k = 0; k < plan.pieces; k++) if (plan.turn[k] >= 0) offsets[k] = Math.min(1, Math.max(0, at - plan.turn[k])) * plan.travel[k];
  return offsets;
}

const listed = (pieces: number[]) => { const names = pieces.map(piece => String(piece + 1)); return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`; };
const named = (pieces: number[]) => `piece${pieces.length === 1 ? '' : 's'} ${listed(pieces)}`;

/** The exploded view in the line's words. `waiting`: 'check' while no settled fine answer is on show, 'patches'
 * while the pieces' patches are being fetched; otherwise what the plan shows. Never more certain than the check. */
export function explodeSaid(plan: ExplodePlan | null, waiting: '' | 'check' | 'patches' = ''): string {
  if (waiting === 'check' || !plan) return 'Exploded view: waits for the fine check';
  if (plan.answer === 'unchecked') return 'Exploded view: waits for the check of the solid pieces';
  if (waiting === 'patches') return 'Exploded view: fetching the pieces…';
  const of = (state: number) => Array.from({ length: plan.pieces }, (_, k) => k).filter(k => plan.state[k] === state);
  const doubt = of(EXPLODE.doubt), stuck = of(EXPLODE.stuck), behind = of(EXPLODE.behind);
  const unsure = doubt.length ? `, not certain (${doubt.length === plan.pieces ? 'every piece is' : `${named(doubt)} ${doubt.length === 1 ? 'is' : 'are'}`} in doubt, striped pale)`
    : plan.certain ? '' : ', not certain';
  if (plan.answer === 'any') return 'Exploded view: the pieces slide off together, each along its pull (any order)';
  if (plan.answer === 'order') return `Exploded view: one piece at a time, in the order ${plan.order.map(piece => piece + 1).join(', ')}${unsure}`;
  const stay = [stuck.length ? `${named(stuck)} ${stuck.length === 1 ? 'stays' : 'stay'} on the form, striped red` : '',
    behind.length ? `${named(behind)} ${behind.length === 1 ? 'waits' : 'wait'} behind, striped grey` : ''].filter(Boolean).join('; ');
  return `Exploded view: no order found: ${plan.order.length ? `only ${named(plan.order)} ${plan.order.length === 1 ? 'slides' : 'slide'} off${unsure}` : 'no piece slides off'}${stay ? `; ${stay}` : ''}`;
}

type Colour = ArrayLike<number>;
/** The stripes' colours: pale for doubt, red for stuck, grey for waiting behind (0 to 1 each). */
export const EXPLODE_STRIPES: Record<number, Colour> = { [EXPLODE.doubt]: [.95, .95, .92], [EXPLODE.stuck]: [.9, .16, .13], [EXPLODE.behind]: [.45, .45, .45], [EXPLODE.unchecked]: [.45, .45, .45] };

/** The pieces' patches as flat square tiles, one for each of the check's points, lying in the surface there:
 * for each piece its triangles' corners (xyz each, two triangles a tile) and their colours (bytes, rgb each).
 * `points`: position and unit outward normal, six floats each. `body`: each point's piece. `half`: half a tile's
 * side (about three quarters of the points' spacing, so neighbours overlap and no gaps show). `colours`: each
 * piece's own (0 to 1 each). `state`: how each piece is shown (`EXPLODE`): a piece that slides is its own colour,
 * lit a little by which way each tile faces; any other is striped, the stripes `stripe` wide, and one that stays
 * on the form stands `lift` off it, so that it shows over the form. A point of no piece is left out. */
export function patchTiles(points: Float32Array, body: ArrayLike<number>, pieces: number, half: number, colours: Colour[], state: ArrayLike<number>,
  stripe = half * 8, lift = half): { positions: Float32Array; colours: Uint8Array; tiles: number }[] {
  const count = Math.min(body.length, Math.floor(points.length / 6)), tiles = new Int32Array(pieces);
  for (let i = 0; i < count; i++) if (body[i] < pieces) tiles[body[i]]++;
  const out = Array.from({ length: pieces }, (_, k) => ({ positions: new Float32Array(tiles[k] * 18), colours: new Uint8Array(tiles[k] * 18), tiles: tiles[k] }));
  const at = new Int32Array(pieces), light = [.35, .45, .82], grey: Colour = [.6, .6, .6];
  for (let i = 0; i < count; i++) {
    const k = body[i];
    if (!(k < pieces)) continue;
    const p = i * 6, x = points[p], y = points[p + 1], z = points[p + 2], nx = points[p + 3], ny = points[p + 4], nz = points[p + 5];
    // Two directions in the surface, square to the normal and to each other (from the axis the normal is furthest from).
    const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
    let ux: number, uy: number, uz: number;
    if (ax <= ay && ax <= az) { ux = 0; uy = -nz; uz = ny; } else if (ay <= az) { ux = nz; uy = 0; uz = -nx; } else { ux = -ny; uy = nx; uz = 0; }
    const ul = Math.hypot(ux, uy, uz) || 1;
    ux /= ul; uy /= ul; uz /= ul;
    const vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux;
    const how = state[k], stays = how === EXPLODE.stuck || how === EXPLODE.behind || how === EXPLODE.unchecked, off = stays ? lift : 0;
    // (Lit from one side of the scene, never dark: it is there to show the form of the patch, not to light it.)
    const shade = .72 + .28 * (nx * light[0] + ny * light[1] + nz * light[2]);
    const striped = how !== EXPLODE.slides && Math.floor((x + y + z) / stripe) % 2 === 0;
    const colour = striped ? EXPLODE_STRIPES[how] ?? grey : colours[k] ?? grey;
    const target = out[k], o = at[k];
    at[k] += 18;
    const corner = (n: number, a: number, b: number) => {
      const q = o + n * 3;
      target.positions[q] = x + off * nx + half * (a * ux + b * vx); target.positions[q + 1] = y + off * ny + half * (a * uy + b * vy); target.positions[q + 2] = z + off * nz + half * (a * uz + b * vz);
      for (let c = 0; c < 3; c++) target.colours[q + c] = Math.round(255 * Math.min(1, Math.max(0, colour[c] * shade)));
    };
    // (Wound so that the tile faces along the normal.)
    corner(0, -1, -1); corner(1, 1, -1); corner(2, 1, 1); corner(3, -1, -1); corner(4, 1, 1); corner(5, -1, 1);
  }
  return out;
}
