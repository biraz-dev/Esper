// Matrix's check B, first version (docs/matrix-check-b.md; the stage is
// docs/matrix-design.md section 8): whether each mould piece, as a solid of
// plaster, comes straight off along its pull past the cast and past every
// piece still in place, and in which order the pieces then come off.
//
// Engine only: nothing here is drawn. A piece's solid is stood in for by the
// plaster over its patch of the surface, out to the wall's thickness, along
// the surface's own normals. Beside a border whose seam has its draft
// (matrix-seams.ts; docs/matrix-seams.md, step 2) the seam's own face parts
// the two pieces' space; everywhere else, where two pieces' normals cross,
// the nearer surface has the space. A pair whose seam was judged and has no
// draft is never better than unresolved; one whose seam could not be judged
// is answered as before the seams, and the result says so. The backs and the
// mother mould are later steps, and the note says what that leaves unchecked.
//
// Three kinds of answer, kept apart: a certain block, clear, and unresolved.
// A wrong "clear" is the dangerous one (plaster is cast that will not come
// off), so a certain block is called only on strong evidence (the grid of
// cells), and everything short of it that the check can see at all is
// unresolved: a sample found in another piece's space by the surface's own
// points (`foreign`, finer than the cells), too few samples stopped, or a
// path the form's field could not settle. Unresolved is listed, never
// passed. What is too small to see (a piece over its neighbour's side by
// less than about a spacing and a half of the points) is said in the note
// and carried in the result (`spacing`); a wall too thin for the points'
// spacing makes the whole answer `coarse`, and then it is never "any order".
import { FIN, MEET, SEAM, seamFault, UNJUDGED, type Seams } from './matrix-seams';
import type { Outsides } from './matrix-blocks';
import type { BackOutsides } from './matrix-backs';
import { castRays, march, pause, releaseParams, settleRays, DEFAULT_RELEASE, PULL, Superseded, type FieldAt, type MatrixWasm, type Prepared } from './matrix-release';

/** A certain block: `blocked` cannot come off while `by` is in place (`by`
 * -1: the cast itself is in the way, so the piece never comes off as it is),
 * and the share of the blocked piece's samples that are stopped. */
export type RemovalBlock = [blocked: number, by: number, share: number];
/** Why a pair could not be called. `few`: some samples are stopped, but fewer
 * than a block is called on. `seam`: samples of the piece pass through the
 * other's space (over the border between them, or past the middle of a
 * crease or a gap), by more than can be let pass and less than the cells
 * call a block. `field`: the form's field could not settle a path past the cast. `draft`: the seam between the
 * two pieces (matrix-seams.ts) has a stretch where no lean gives both their draft, so one cannot be relied on to
 * lift off the other; said of the pair, both ways round, with a share of 0 (it is not counted in test places).
 * `wall`, `form`: the same, for a seam that has its draft where it leaves the form but loses it further out along
 * the wall, or whose ribbon runs back into the form. `meet`: the same, for a seam that runs into a meeting of
 * three pieces or more where no one line gives every seam its draft (`Removal.meetings` names the pieces).
 * `cross`: the same, for a seam whose face crosses another seam's within the wall (`Removal.crossings`).
 * `unjudged` is never a reason a pair is unresolved: it marks, in `Removal.flagged`, a seam that could not be
 * judged, whose pair was answered by the rules from before the seams. `rests`: by the rules from before the
 * seams this is a certain block; with the seams' faces it is not. It is kept in doubt, with the old block's share:
 * a seam never turns a certain block into clear (its draft is judged at the surface only, so far). `block`: for a
 * two-block mould checked as its chamfered blocks (matrix-blocks.ts `withOutsides`), a block's outside passes into
 * the other block, or the cast, on too few test places to call it a certain block; and the same for a piece of three or more checked
 * with its back (matrix-backs.ts `withBacks`). */
export const WHY = { few: 0, seam: 1, field: 2, draft: 3, unjudged: 4, rests: 5, wall: 6, form: 7, meet: 8, cross: 9, block: 10 } as const;
/** A pair that could not be called, as a `RemovalBlock` with its reason (`WHY`). */
export type RemovalDoubt = [piece: number, by: number, share: number, why: number];

/** A path of plaster samples against the form: for each sample (xyz each)
 * carried along `pull`, PULL.clear, PULL.blocked or PULL.unresolved. */
export type CastRays = (samples: Float32Array, pull: [number, number, number]) => Uint8Array | Promise<Uint8Array>;

export type RemovalInput = {
  /** The surface's points: position and unit outward normal, six floats each. */
  points: Float32Array;
  /** Each point's piece: a whole number from 0, below the number of pulls (at most 16 pieces). */
  piece: ArrayLike<number>;
  /** Each piece's pull, xyz each (made unit length here; one with no direction is refused). */
  pulls: ArrayLike<number>;
  /** The plaster wall's thickness, in the points' units. */
  wall: number;
  /** About how far apart the points are. */
  spacing: number;
  /** Heights the plaster is sampled at above each point, evenly up to the wall, besides the point itself and
   * the top of its own plaster where that is short of the wall. By default three, or more for a wall of many
   * cells: never more than `LEVEL_CELLS` cells apart. */
  levels?: number;
  /** The occupancy grid's cell (1.5 spacings by default; made larger for a grid of more than `MOST_CELLS`). */
  cell?: number;
  /** The paths of the plaster's samples against the form (`formCast`); without it only pieces are checked against pieces. */
  cast?: CastRays;
  /** The form's field: samples it finds inside the form are no plaster. Optional. */
  field?: FieldAt;
  /** The seams between the pieces of this arrangement (matrix-seams.ts `findSeams`, of these same points, pieces
   * and pulls). With them, near a border whose seam has its draft the space above the surface is parted by the
   * seam's own face, not by which surface is nearer; and a pair whose seam was judged and has a stretch without
   * draft is never better than unresolved. Where a seam could not be judged the answer is as before there were
   * seams, and `flagged` says so. Without them: as before there were seams. */
  seams?: Seams;
  /** How many of the surface's points check A still holds in this arrangement (trapped). With any, the answer
   * is never "any order": the plaster may clear, but the surface under it does not. */
  trapped?: number;
  /** False once the answer is no longer wanted. */
  current?: () => boolean;
};

export type Removal = {
  /** Certain blocks, by blocked piece and then by blocker. */
  blocks: RemovalBlock[];
  /** What could not be called: never counted as clear. */
  unresolved: RemovalDoubt[];
  /** An order in which the pieces come off, by the certain blocks, or null when there is none. */
  order: number[] | null;
  /** With no order: the pieces in a ring, each waiting on the next, and those the cast holds. */
  stuck: number[];
  /** With no order: the pieces that only wait behind the stuck ones. */
  behind: number[];
  /** Every piece is free from the start, nothing is unresolved, the look was not `coarse` and the surface check
   * holds nothing (`trapped`). */
  anyOrder: boolean;
  /** Whether `order` can be relied on: it stands whichever way the unresolved pairs turn out, the look was not
   * `coarse` and the surface check holds nothing. */
  sure: boolean;
  /** The wall is fewer than `COARSE_CELLS` cells thick: the points are too far apart for this wall, and whole
   * pieces can be missed. The blocks found still stand; "any order" and `sure` are never said. */
  coarse: boolean;
  /** The surface's points check A still holds in this arrangement, as the request gave them. */
  trapped: number;
  /** In plain words, why "any order" or `sure` is withheld though the certain blocks alone would allow it. */
  reasons: string[];
  /** With seams given: the pairs of pieces (lower number first, in order) whose seam is not one with its draft
   * all along. `WHY.draft`: judged, and without draft somewhere: the pair is unresolved for it. `WHY.unjudged`:
   * not judged somewhere (a stretch that could not be fitted or bends too sharply, or a border too short): the
   * pair's answer is the old rules', neither better nor worse for the seam. And how many test places the seams'
   * faces were asked about. */
  flagged?: [a: number, b: number, why: number][];
  parted?: number;
  /** With seams given: the meetings of three pieces or more that are not sound (matrix-seams.ts `judgeMeetings`):
   * the pieces that meet, and `MEET.draft` (no one line gives every seam there its draft: those seams' pairs are
   * unresolved for it, `WHY.meet`) or `MEET.unjudged` (it could not be judged: the pieces' seams are not used, and
   * their pairs are answered by the rules from before the seams). */
  meetings?: [pieces: number[], state: number][];
  /** With seams given: the seams whose faces cross within the wall (`Seams.crossings`); each one's pair is unresolved for it (`WHY.cross`). */
  crossings?: [a: number, b: number, c: number, d: number][];
  /** With seams given: the pairs [blocked, by] (by -1: the cast) that the rules from before the seams call a
   * certain block and the seams' faces do not: unresolved (`WHY.rests`), never clear. */
  rests?: [blocked: number, by: number][];
  /** With seams given: the test places stood in the wedges under leaning seams (for the piece each seam gives
   * its wedge to), and the fins whose face was not used because the border bends too sharply there. */
  wedged?: number;
  bent?: number;
  /** What was checked: the wall, the grid's cell, the points' spacing (a piece that goes over its neighbour's side
   * by less than about a spacing and a half is not seen), the samples carried and how many of them stand off the surface. */
  wall: number;
  cell: number;
  spacing: number;
  samples: number;
  lifted: number;
  /** Milliseconds by step. */
  timings: Record<string, number>;
  /** For a two-block mould checked as its chamfered blocks (matrix-blocks.ts `withOutsides`; only with the Wall tick
   * and the pieces apart): what the blocks' outsides found, already counted in the blocks and doubts above. */
  outsides?: Outsides;
  /** For three pieces or more checked with their backs (matrix-backs.ts `withBacks`; only with the Wall tick and
   * the pieces apart): what the real pieces, backs and all, found, already counted in the blocks and doubts above. */
  backs?: BackOutsides;
};

/** The most cells of the occupancy grid. */
export const MOST_CELLS = 6_000_000;
/** A wall of fewer cells than this is too thin for the points' spacing: the answer is `coarse`. (A crease or a
 * gap narrower than a few cells cannot be told from its neighbours, and a certain block needs `BLOCK_CELLS` of path.) */
export const COARSE_CELLS = 8;
/** The heights the plaster is sampled at are no further apart than this many cells. */
export const LEVEL_CELLS = 4;
/** How near (in spacings) a point must be to another piece's to count as beside their border. */
const BORDER_SPACINGS = 3;
/** A sample is stopped by a piece after this much of its path (in cells) through that piece's solid. */
const BLOCK_CELLS = 2;
/** A block is called on this many samples; fewer are unresolved. */
const FEW = 3;
/** Two points whose normals are more opposed than this (their cosine) are on the two sides of a thin wall, not
 * beside each other. (Looser than the -0.3 of matrix-pieces.ts' neighbours: the wall of a hole and the surface
 * round its mouth turn from each other by more than a right angle on a ball, and are still beside each other.) */
const FAR_SIDE = -.7;
/** `foreign`, in spacings. A sample is over another piece's patch within `OVER` of one of its points, sideways;
 * it is still on the seam between the two while a point of its own piece is within `BESIDE` of the place under
 * it; and it is in the other's space once it is `INSIDE` past the middle between the two surfaces. A piece's own
 * plaster ends `INSIDE` short of that middle. */
const OVER = 1.5, BESIDE = 1.5, NEARER = .5, INSIDE = .25, FACING = .5;
/** The seams' faces, in spacings. A fin's face (the plane through it that holds the parting line and the way the
 * seam rises) speaks for the places within `SEAM_ALONG` of the fin along the line, from `SEAM_BELOW` under the
 * surface out to the wall above it, and sideways: within `SEAM_SIDE` of the face, or of the upright through the
 * fin (the plane that stands straight off the surface along the line), or anywhere between the two (the wedge
 * under a seam that leans: the space that changes hands). Of the fins that speak for a place, the nearest along
 * the line. A test place is in the other piece's space once it is `SEAM_OVER` past the face on the other's side.
 * - `SEAM_OVER`, three quarters of a spacing: the face stands on a fin, and a fin stands midway between two
 *   points that may lie up to about half a spacing to either side of the border's true line; a piece's own
 *   points at the border then stand up to about that far on the wrong side of a face. Less would call pieces in
 *   doubt for the scatter of their own points; more would pass more (before the seams, a spacing and a half passed).
 * - `SEAM_ALONG`, four spacings: more than half the way from one fin to the next (a fin every three spacings or so).
 * - `SEAM_SIDE`, three spacings: as far as a point counts as beside a border here (`BORDER_SPACINGS`). Further
 *   from the face than that the face is not asked, and the rules from before the seams hold. */
const SEAM_OVER = .75, SEAM_ALONG = 4, SEAM_SIDE = 3, SEAM_BELOW = 1;
/** A flat face can stand for a seam only where the seam itself is flat enough. A fin's face is not used where the
 * seam's face (its normal: square to the fin's line and its rise) turns by more than this many degrees for each
 * spacing between that fin and another of its seam within `SEAM_BEND_REACH` spacings: five degrees a spacing,
 * twenty over the four spacings a face speaks for. A seam that turns evenly at that rate strays from a flat face
 * by seven tenths of a spacing within the face's reach, just under what `SEAM_OVER` lets pass; one that turns
 * faster strays further, and a place could be excused that should not be. There the rules from before the seams
 * hold, and the seam counts as not judged (`WHY.unjudged`). It is the face's turn that is measured, not the
 * border's: a border that winds within one flat face (two blocks parted square to their pulls) is no bend. */
const SEAM_BEND = 5, SEAM_BEND_REACH = 8;
/** Wedges are stood only where the two pieces' surfaces at the border face nearly the same way (their normals
 * within some 37 degrees of each other: this cosine). */
const WEDGE_FLAT = .8;
/** A wedge's test places stand this many spacings apart across it (from the upright towards the face), in one row
 * to a fin: about one place to six spacings squared of wedge at each height, half as thick as the surface's own
 * points. Thinner than the plaster over the surface because a wedge is a sliver beside a border: what it has to
 * show is whether its owner's plaster there meets the cast or a third piece, which rows three spacings apart
 * along the border and two across do (`scripts/matrix-removal.test.mjs`, the wedge test). */
const WEDGE_ACROSS = 2;

/** The order the pieces come off in, by the greedy search of the design
 * note: take away any piece that nothing still in place blocks, and repeat.
 * With one straight pull a piece, taking a piece away only removes
 * obstacles, so this finds an order whenever there is one.
 * `blocks`: pairs [blocked, by] (more entries are ignored); `by` below zero
 * means the piece never comes off. `pieces`: how many pieces there are (by
 * default one more than the highest named). */
export function removalOrder(blocks: ArrayLike<ArrayLike<number>>, pieces?: number): { order: number[] | null; first: number[]; stuck: number[]; behind: number[]; anyOrder: boolean } {
  let count = pieces ?? 0;
  if (pieces === undefined) for (let n = 0; n < blocks.length; n++) count = Math.max(count, blocks[n][0] + 1, blocks[n][1] + 1);
  // For each piece, what is in its way: the pieces by number, and whether the cast is.
  const by: Set<number>[] = Array.from({ length: count }, () => new Set<number>()), held = new Uint8Array(count);
  let any = false;
  for (let n = 0; n < blocks.length; n++) {
    const blocked = blocks[n][0], blocker = blocks[n][1];
    if (!(blocked >= 0 && blocked < count) || blocker === blocked || !(blocker < count)) continue;
    any = true;
    if (blocker < 0) held[blocked] = 1; else by[blocked].add(blocker);
  }
  const first: number[] = [], here = new Uint8Array(count).fill(1);
  for (;;) {
    let free = -1;
    for (let p = 0; p < count && free < 0; p++) {
      if (!here[p] || held[p]) continue;
      let blocked = false;
      for (const q of by[p]) if (here[q]) { blocked = true; break; }
      if (!blocked) free = p;
    }
    if (free < 0) break;
    here[free] = 0; first.push(free);
  }
  if (first.length === count) return { order: first, first, stuck: [], behind: [], anyOrder: !any };
  // What is left. Stuck: the pieces in a ring (each waits, through the others, on itself) and those the cast
  // holds. The rest only wait behind them, whatever else they are in the way of.
  const left: number[] = [];
  for (let p = 0; p < count; p++) if (here[p]) left.push(p);
  const n = left.length, waits = new Uint8Array(n * n);
  for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) if (by[left[a]].has(left[b])) waits[a * n + b] = 1;
  for (let k = 0; k < n; k++) for (let a = 0; a < n; a++) if (waits[a * n + k]) for (let b = 0; b < n; b++) if (waits[k * n + b]) waits[a * n + b] = 1;
  const stuck: number[] = [], behind: number[] = [];
  left.forEach((p, a) => (held[p] || waits[a * n + a] ? stuck : behind).push(p));
  return { order: null, first, stuck, behind, anyOrder: false };
}

/** The plaster's samples against the form, on a module that holds the
 * prepared mesh (as after `classifyPrepared` with `keep`): the classifier's
 * own rays, with its uncertainty rules, each sample's path along the pull
 * from where it stands. Close calls are marched through the field; what the
 * march cannot settle stays unresolved. */
export function formCast(wasm: MatrixWasm, prepared: Pick<Prepared, 'tolerance' | 'meshError' | 'lift' | 'lipschitz'>, field: FieldAt,
  check: () => void = () => {}, chunk = 4096): CastRays {
  const params = releaseParams(prepared);
  return async (samples, pull) => {
    const count = samples.length / 3, codes = new Uint8Array(count), direction = Float32Array.from(pull);
    for (let first = 0; first < count; first += chunk) {
      check();
      const n = Math.min(chunk, count - first), six = new Float32Array(n * 6);
      // (A sample stands in the open: it faces its own pull squarely, so the classifier follows its path whatever
      // the surface beneath it does.)
      for (let i = 0; i < n; i++) { six.set(samples.subarray((first + i) * 3, (first + i) * 3 + 3), i * 6); six.set(direction, i * 6 + 3); }
      const part = castRays(wasm, six, direction, params);
      if (part.pairs.length) {
        const verdicts = await march(part.tasks, async at => field(at), prepared.tolerance, prepared.lipschitz, DEFAULT_RELEASE.rounds, check);
        settleRays(wasm, part, verdicts, six, direction, params);
      }
      for (let i = 0; i < n; i++) codes[first + i] = part.codes[i] === PULL.blocked ? PULL.blocked : part.codes[i] === PULL.clear || part.codes[i] === PULL.lowDraft ? PULL.clear : PULL.unresolved;
    }
    return codes;
  };
}

/** Check B, first version: which pieces are in which pieces' way, what the
 * cast holds, and the order the pieces come off in. See the file's head and
 * docs/matrix-check-b.md for what stands in for a piece's solid. */
export async function checkRemoval(input: RemovalInput): Promise<Removal> {
  const { points, piece, wall, spacing } = input, count = points.length / 6, pieces = input.pulls.length / 3;
  // What comes in is looked at first: a piece with no pull, or a pull with no direction, would otherwise send a
  // sample nowhere for ever, or pass as clear.
  if (!Number.isInteger(pieces) || pieces < 1) throw new Error('Matrix: the removal check needs a pull for each piece');
  if (pieces > 16) throw new Error('Matrix: more pieces than the removal check holds');
  if (!(wall > 0 && wall < Infinity) || !(spacing > 0 && spacing < Infinity)) throw new Error('Matrix: the removal check needs a wall and a spacing');
  if (!Number.isInteger(count) || piece.length < count) throw new Error('Matrix: the removal check needs six numbers and a piece for each point');
  const pulls = new Float64Array(pieces * 3);
  for (let q = 0; q < pieces; q++) {
    const x = +input.pulls[q * 3], y = +input.pulls[q * 3 + 1], z = +input.pulls[q * 3 + 2], length = Math.hypot(x, y, z);
    if (!(length > 1e-9 && length < Infinity)) throw new Error(`Matrix: piece ${q}'s pull has no direction`);
    pulls[q * 3] = x / length; pulls[q * 3 + 1] = y / length; pulls[q * 3 + 2] = z / length;
  }
  for (let i = 0; i < count; i++) {
    const q = piece[i];
    if (!Number.isInteger(q) || q < 0 || q >= pieces) throw new Error(`Matrix: a point of the surface belongs to piece ${q}, which has no pull`);
  }
  for (let n = 0; n < points.length; n++) if (!Number.isFinite(points[n])) throw new Error('Matrix: a point of the surface is not a number');
  const check = () => { if (input.current && !input.current()) throw new Superseded(); };
  const timings: Record<string, number> = {};
  let lapped = performance.now();
  const lap = (step: string) => { const now = performance.now(); timings[step] = (timings[step] ?? 0) + now - lapped; lapped = now; };
  /** Between steps: the worker reads its messages (a newer request, an 'abandon'), and the check stops if this
   * answer is no longer wanted. (The time away is kept apart, as `pause`: it is whatever else was waiting.) */
  const breathe = async () => { const from = performance.now(); await pause(); const away = performance.now() - from; timings.pause = (timings.pause ?? 0) + away; lapped += away; check(); };
  check();

  // The grid: the points' box grown by the wall, in cells of about a spacing and a half.
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count; i++) for (let a = 0; a < 3; a++) { const v = points[i * 6 + a]; if (v < lo[a]) lo[a] = v; if (v > hi[a]) hi[a] = v; }
  if (!count) { lo.fill(0); hi.fill(0); }
  let cell = input.cell! > 0 && input.cell! < Infinity ? input.cell! : spacing * 1.5, nx = 0, ny = 0, nz = 0;
  for (;; cell *= 1.26) {
    [nx, ny, nz] = lo.map((v, a) => Math.ceil((hi[a] - v + 2 * wall) / cell) + 4);
    if (nx * ny * nz <= MOST_CELLS) break;
  }
  const ox = lo[0] - wall - 2 * cell, oy = lo[1] - wall - 2 * cell, oz = lo[2] - wall - 2 * cell, inverse = 1 / cell, row = nx, slab = nx * ny;
  const cells = nx * ny * nz;
  // The heights sampled: three, or more where the wall is many cells thick.
  const levels = Math.min(64, Math.max(1, Math.round(input.levels! > 0 ? input.levels! : Math.max(3, Math.ceil(wall / (LEVEL_CELLS * cell))))));

  // The points by the cell each stands in.
  const head = new Int32Array(cells).fill(-1), next = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    const o = i * 6, c = Math.floor((points[o] - ox) * inverse) + row * Math.floor((points[o + 1] - oy) * inverse) + slab * Math.floor((points[o + 2] - oz) * inverse);
    next[i] = head[c]; head[c] = i;
  }
  // The borders between pieces: which points stand beside one, and the direction the plaster stands off each point in.
  const { beside, normals } = borders(points, piece, spacing, { head, next, ox, oy, oz, inverse, nx, ny, nz });
  lap('borders');
  await breathe();
  // The seams' faces, where there are seams: for each cell, the fins whose face speaks for places in it.
  const fins = input.seams?.fins, finPieces = input.seams?.of, finCount = fins ? fins.length / FIN : 0;
  /** For each cell the first of its fins' entries, or -1; an entry is a fin and the next entry. */
  const seamHead = finCount ? new Int32Array(cells).fill(-1) : null;
  let seamList = new Int32Array(finCount ? 1 << 16 : 0), seamEntries = 0;
  /** Each fin's face: the way from piece B's side to piece A's, square to the face (xyz); the form's outward
   * direction at the fin (xyz: that of the surface's nearest point); and the way from B's side to A's in the surface (xyz). */
  const finNormal = new Float32Array(finCount * 3), finOut = new Float32Array(finCount * 3), finAcross = new Float32Array(finCount * 3);
  /** The surface's point nearest the spot (x, y, z), among those in the cells round it, or -1; `only`: of that piece. */
  const alongsideAny = (x: number, y: number, z: number, only = -1) => {
    const centre = Math.min(nx - 2, Math.max(1, Math.floor((x - ox) * inverse))) + row * Math.min(ny - 2, Math.max(1, Math.floor((y - oy) * inverse)))
      + slab * Math.min(nz - 2, Math.max(1, Math.floor((z - oz) * inverse)));
    let found = -1, least = Infinity;
    for (let dz = -slab; dz <= slab; dz += slab) for (let dy = -row; dy <= row; dy += row) for (let dx = -1; dx <= 1; dx++) {
      for (let j = head[centre + dz + dy + dx]; j >= 0; j = next[j]) {
        if (only >= 0 && piece[j] !== only) continue;
        const p = j * 6, vx = points[p] - x, vy = points[p + 1] - y, vz = points[p + 2] - z, d2 = vx * vx + vy * vy + vz * vz;
        if (d2 < least) { least = d2; found = j; }
      }
    }
    return found;
  };
  /** For each fin: whether its face is used (the seam has its draft there, and the border runs straight enough
   * for a flat face); and how many fins with draft were set aside for a border that bends. */
  const sound = new Uint8Array(finCount), bentPairs = new Set<number>();
  let bent = 0;
  // The seams the meetings and crossings speak against (matrix-seams.ts `judgeMeetings`, `judgeCrossings`), as
  // pairs of pieces. `failed`: those that run into a meeting of three pieces with no draft, or cross another
  // seam: never better than unresolved, with that reason. `unmet`: those, and every pair of the pieces of a
  // meeting that could not be judged: their faces are not used.
  const failed = new Map<number, number>(), unmet = new Set<number>();
  for (const meeting of input.seams?.meetings ?? []) {
    if (meeting.state === MEET.draft) for (const [a, b] of meeting.pairs) failed.set(a * 16 + b, WHY.meet);
    if (meeting.state !== MEET.sound) for (const a of meeting.pieces) for (const b of meeting.pieces) if (a < b) unmet.add(a * 16 + b);
  }
  for (const [a, b, c, d] of input.seams?.crossings ?? []) for (const key of [a * 16 + b, c * 16 + d]) { if (!failed.has(key)) failed.set(key, WHY.cross); unmet.add(key); }
  const judgeBends = () => {
    const reach = SEAM_BEND_REACH * spacing, reach2 = reach * reach, rate = SEAM_BEND * Math.PI / 180 / spacing;
    // (The fins by the cell each stands in, a seam at a time, in cells as wide as the reach: a fin is compared
    // with those in its own cell and the ones round it, not with every fin there is.)
    const near = new Map<string, number[]>(), at = (f: number, k: number) => Math.floor(fins![f * FIN + k] / reach);
    for (let f = 0; f < finCount; f++) {
      const key = `${finPieces![f * 2] * 16 + finPieces![f * 2 + 1]}:${at(f, 0)}:${at(f, 1)}:${at(f, 2)}`, here = near.get(key);
      if (here) here.push(f); else near.set(key, [f]);
    }
    for (let f = 0; f < finCount; f++) {
      const o = f * FIN;
      if (!(fins![o + 9] >= 0)) continue;
      sound[f] = 1;
      // (Whether any other fitted fin of its seam is near enough to show how the border runs here. With none, as
      // for a lone fin among ones that could not be judged, nothing shows it runs straight: set aside too.)
      let vouched = false;
      const pair = finPieces![f * 2] * 16 + finPieces![f * 2 + 1], cx = at(f, 0), cy = at(f, 1), cz = at(f, 2);
      for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) for (const m of near.get(`${pair}:${cx + dx}:${cy + dy}:${cz + dz}`) ?? []) {
        const q = m * FIN;
        // (Against the fins whose own line was fitted: one that could not be judged has only a rough guess for a line.)
        if (m === f || fins![q + 9] === UNJUDGED) continue;
        const ex = fins![q] - fins![o], ey = fins![q + 1] - fins![o + 1], ez = fins![q + 2] - fins![o + 2], d2 = ex * ex + ey * ey + ez * ez;
        if (d2 > reach2) continue;
        // (A fin with no line of its own says nothing of the turn; nor one on the far side of a thin part, whose rise points the other way.)
        // How far the other fin's face is turned from this one's: between their normals (each square to its
        // line and its rise, from B into A). Not between their lines: a border may wind as it likes within one
        // flat face (two blocks parted square to their pulls, round a ball or across a crease), and a flat face
        // then stands for it exactly.
        const face = (k: number, a: number) => fins![k + 3 + (a + 1) % 3] * fins![k + 6 + (a + 2) % 3] - fins![k + 3 + (a + 2) % 3] * fins![k + 6 + (a + 1) % 3];
        const along = face(o, 0) * face(q, 0) + face(o, 1) * face(q, 1) + face(o, 2) * face(q, 2);
        if (!(Math.hypot(fins![q + 3], fins![q + 4], fins![q + 5]) > .5) || fins![o + 6] * fins![q + 6] + fins![o + 7] * fins![q + 7] + fins![o + 8] * fins![q + 8] < -.5) continue;
        vouched = true;
        if (Math.acos(Math.max(-1, Math.min(1, along))) > rate * Math.sqrt(d2)) sound[f] = 0;
      }
      if (!vouched) sound[f] = 0;
      if (!sound[f]) { bent++; bentPairs.add(finPieces![f * 2] * 16 + finPieces![f * 2 + 1]); }
    }
    // A seam's faces are used only if the whole of it was judged and has its draft: every fin, none set aside. A
    // seam judged in part parts nothing by its faces: its two pieces are judged throughout by the rules from
    // before the seams, so that their answer is exactly what it was, and the result says the seam was not judged.
    const partly = new Set<number>(bentPairs);
    for (let f = 0; f < finCount; f++) if (!(fins![f * FIN + 9] >= 0)) partly.add(finPieces![f * 2] * 16 + finPieces![f * 2 + 1]);
    for (const [a, b, , without, unjudged] of input.seams?.pairs ?? []) if (without > 0 || unjudged! > 0) partly.add(a * 16 + b);
    // (Nor the seams of a meeting of three pieces that has no draft or was not judged, nor seams that cross
    // another: whether or not a fin of theirs was turned red for it.)
    for (const key of unmet) partly.add(key);
    for (let f = 0; f < finCount; f++) if (partly.has(finPieces![f * 2] * 16 + finPieces![f * 2 + 1])) sound[f] = 0;
  };
  /** The wedges under leaning seams: test places (xyz each) stood between the upright through the border and the
   * seam's face, for the piece the seam gives that space to; that piece; the point of its surface each stands by
   * (-1 once the place is found to be no plaster); and the piece the wedge lies over. */
  let wedgeAt = new Float32Array(0), wedges = 0;
  const wedgeOwner: number[] = [], wedgeBase: number[] = [], wedgeOver: number[] = [];
  /** For each cell, the pieces (a bit each) one of whose wedges fills it: their own ground there, beside what the
   * surface's normals claimed. Kept apart from the claims, which stay as the surface made them: what a wedge's
   * owner may pass through is its own affair, and takes nothing from what any other piece's claim there shows. */
  const wedgeMask = finCount ? new Uint16Array(cells) : null;
  const standWedges = () => {
    const at: number[] = [];
    for (let f = 0; f < finCount; f++) {
      if (!sound[f]) continue;
      const o = f * FIN, n = f * 3, slope = finSlope[f];
      if (!(Math.abs(slope) > 1e-6)) continue;
      // (The face leans towards A's side: the wedge lies over A's patch and is B's. Towards B's: A's.)
      const A = finPieces![f * 2], B = finPieces![f * 2 + 1], owner = slope > 0 ? B : A, over = slope > 0 ? A : B;
      const base = alongsideAny(fins![o], fins![o + 1], fins![o + 2], owner), under = alongsideAny(fins![o], fins![o + 1], fins![o + 2], over);
      if (base < 0 || under < 0) continue;
      // Only where the two pieces lie side by side on one face. Across a crease the nearer surface parts them, as
      // before; and above a sharp outside edge there is no one upright to measure a lean from: the open wedge
      // there is left as it was (docs/matrix-check-b.md).
      if (normals[base * 3] * normals[under * 3] + normals[base * 3 + 1] * normals[under * 3 + 1] + normals[base * 3 + 2] * normals[under * 3 + 2] < WEDGE_FLAT) continue;
      // At the heights the plaster is tested at; from half a spacing inside the upright to half a spacing short
      // of the face (a neighbouring fin's face stands up to a spacing off this one's, by the scatter of the
      // points: a place hard against this face would be called over that one), `WEDGE_ACROSS` spacings apart;
      // one row of them to a fin, so about every three spacings along the border.
      // The whole of the wedge is the owner's, not only where its test places stand: every cell of it, from the
      // upright to the face and two spacings to either side of the fin along the border, so that the owner's
      // places are carried through their own plaster all the way up.
      for (let h = 0; h <= wall + cell / 4; h += cell / 2) for (let w = 0, reach = Math.abs(slope * h), way = Math.sign(slope); w <= reach; w += cell / 2) for (let u = -2 * spacing; u <= 2 * spacing; u += cell / 2) {
        const x = Math.floor((fins![o] + fins![o + 3] * u + finOut[n] * h + finAcross[n] * way * w - ox) * inverse), y = Math.floor((fins![o + 1] + fins![o + 4] * u + finOut[n + 1] * h + finAcross[n + 1] * way * w - oy) * inverse),
          z = Math.floor((fins![o + 2] + fins![o + 5] * u + finOut[n + 2] * h + finAcross[n + 2] * way * w - oz) * inverse);
        if (x >= 1 && y >= 1 && z >= 1 && x < nx - 1 && y < ny - 1 && z < nz - 1) wedgeMask![x + row * y + slab * z] |= 1 << owner;
      }
      for (let l = 1; l <= levels; l++) {
        const h = wall * l / levels, reach = Math.abs(slope * h) - spacing / 2, way = Math.sign(slope);
        for (let w = spacing / 2; w < reach; w += WEDGE_ACROSS * spacing) {
          at.push(fins![o] + finOut[n] * h + finAcross[n] * way * w, fins![o + 1] + finOut[n + 1] * h + finAcross[n + 1] * way * w, fins![o + 2] + finOut[n + 2] * h + finAcross[n + 2] * way * w);
          wedgeOwner.push(owner); wedgeBase.push(base); wedgeOver.push(over);
        }
      }
    }
    wedgeAt = Float32Array.from(at); wedges = wedgeOwner.length;
  };
  const finSlope = new Float32Array(finCount);
  const stampSeams = () => {
    const along = SEAM_ALONG * spacing, side = SEAM_SIDE * spacing, below = SEAM_BELOW * spacing, step = cell / 2, last = new Int32Array(cells).fill(-1);
    for (let f = 0; f < finCount; f++) {
      const o = f * FIN, tx = fins![o + 3], ty = fins![o + 4], tz = fins![o + 5], rx = fins![o + 6], ry = fins![o + 7], rz = fins![o + 8];
      // (Square to the line and to the rise, from B into A.)
      const ax = ty * rz - tz * ry, ay = tz * rx - tx * rz, az = tx * ry - ty * rx;
      finNormal[f * 3] = ax; finNormal[f * 3 + 1] = ay; finNormal[f * 3 + 2] = az;
      // (A fin with no line, one that could not be judged at all, has no face: it speaks for nowhere.)
      if (!(Math.abs(Math.hypot(ax, ay, az) - 1) < 1e-3)) continue;
      // The form's outward direction there: the rise, set upright in the plane square to the line. (The rise
      // leans at most 60 degrees from it, towards one piece or the other; which way up is told by the surface's
      // nearest point.) And the way across, in the surface, from B to A.
      const near = alongsideAny(fins![o], fins![o + 1], fins![o + 2]);
      let nx0 = rx, ny0 = ry, nz0 = rz;
      if (near >= 0) { const along0 = normals[near * 3] * tx + normals[near * 3 + 1] * ty + normals[near * 3 + 2] * tz; nx0 = normals[near * 3] - along0 * tx; ny0 = normals[near * 3 + 1] - along0 * ty; nz0 = normals[near * 3 + 2] - along0 * tz; }
      const length = Math.hypot(nx0, ny0, nz0);
      if (!(length > .25)) continue;
      nx0 /= length; ny0 /= length; nz0 /= length;
      // (Across: square to the line and to the outward direction, on the same hand as the face's own normal.)
      let gx = ty * nz0 - tz * ny0, gy = tz * nx0 - tx * nz0, gz = tx * ny0 - ty * nx0;
      if (gx * ax + gy * ay + gz * az < 0) { gx = -gx; gy = -gy; gz = -gz; }
      finOut[f * 3] = nx0; finOut[f * 3 + 1] = ny0; finOut[f * 3 + 2] = nz0; finAcross[f * 3] = gx; finAcross[f * 3 + 1] = gy; finAcross[f * 3 + 2] = gz;
      // How far the face leans across the surface for each unit of height: the places it speaks for lie between
      // the upright and the face, and `side` beyond either.
      const slope = -(nx0 * ax + ny0 * ay + nz0 * az) / Math.max(.3, gx * ax + gy * ay + gz * az);
      finSlope[f] = slope;
      for (let u = -along; u <= along + step / 2; u += step) for (let h = -below; h <= wall + step / 2; h += step) for (let w = Math.min(0, slope * h) - side; w <= Math.max(0, slope * h) + side + step / 2; w += step) {
        const x = (fins![o] + tx * u + nx0 * h + gx * w - ox) * inverse, y = (fins![o + 1] + ty * u + ny0 * h + gy * w - oy) * inverse, z = (fins![o + 2] + tz * u + nz0 * h + gz * w - oz) * inverse;
        if (!(x >= 0 && y >= 0 && z >= 0 && x < nx && y < ny && z < nz)) continue;
        const c = Math.floor(x) + row * Math.floor(y) + slab * Math.floor(z);
        if (last[c] === f) continue;
        last[c] = f;
        if (seamEntries * 2 + 2 > seamList.length) { const more = new Int32Array(seamList.length * 2); more.set(seamList); seamList = more; }
        seamList[seamEntries * 2] = f; seamList[seamEntries * 2 + 1] = seamHead![c]; seamHead![c] = seamEntries++;
      }
    }
  };
  if (seamHead) { judgeBends(); stampSeams(); standWedges(); lap('seams'); await breathe(); }
  /** What the seams' faces say of the place (x, y, z) in cell `c`, for plaster of piece `q`: `seamSaid`, the
   * other pieces (a bit each) whose seam with q has a face that speaks for the place, the nearest fin along the
   * line being one with its draft; and `seamOver`, those of them on whose side of that face the place is by more
   * than `over`. (Where the nearest fin has no draft, was not judged, or stands where the border bends too sharply
   * for a flat face, its face says nothing.) */
  let seamSaid = 0, seamOver = 0, parted = 0;
  const seamNear = new Float64Array(16);
  const askSeams = (x: number, y: number, z: number, c: number, q: number, over: number) => {
    seamSaid = 0; seamOver = 0;
    let found = 0;
    const along = SEAM_ALONG * spacing, side = SEAM_SIDE * spacing, below = SEAM_BELOW * spacing;
    for (let e = seamHead![c]; e >= 0; e = seamList[e * 2 + 1]) {
      const f = seamList[e * 2], A = finPieces![f * 2], B = finPieces![f * 2 + 1];
      if (A !== q && B !== q) continue;
      const o = f * FIN, n = f * 3, ex = x - fins![o], ey = y - fins![o + 1], ez = z - fins![o + 2];
      const u = Math.abs(ex * fins![o + 3] + ey * fins![o + 4] + ez * fins![o + 5]), h = ex * finOut[n] + ey * finOut[n + 1] + ez * finOut[n + 2];
      // (How far on A's side of the face; turned about for a place of A's, to how far on the other's side. And
      // how far on A's side of the upright through the fin.)
      const v = ex * finNormal[n] + ey * finNormal[n + 1] + ez * finNormal[n + 2], a = A === q ? B : A, beyond = A === q ? -v : v;
      const w = ex * finAcross[n] + ey * finAcross[n + 1] + ez * finAcross[n + 2];
      if (u > along || h < -below || h > wall || (Math.abs(v) > side && Math.abs(w) > side && v * w > 0)) continue;
      if (found >> a & 1 && u >= seamNear[a]) continue;
      found |= 1 << a; seamNear[a] = u;
      if (sound[f]) { seamSaid |= 1 << a; if (beyond > over) seamOver |= 1 << a; else seamOver &= ~(1 << a); }
      else { seamSaid &= ~(1 << a); seamOver &= ~(1 << a); }
    }
    if (seamSaid) parted++;
  };
  /** The plaster `h` above point `i`, into `out` at `n`. */
  const above = (i: number, h: number, out: Float32Array, n: number) => {
    out[n * 3] = points[i * 6] + normals[i * 3] * h; out[n * 3 + 1] = points[i * 6 + 1] + normals[i * 3 + 1] * h; out[n * 3 + 2] = points[i * 6 + 2] + normals[i * 3 + 2] * h;
  };

  // Each point's normal, followed out to the wall in half cells. First, for
  // each cell, the lowest height any normal passes it at (about how far the
  // cell is from the surface) and the point whose normal that is; and the
  // same for the lowest normal of another piece than that one's. Then each
  // piece lays claim to the cells its normals pass, up to where another
  // normal passes clearly lower: beyond that the space is nearer another
  // part of the surface, and is that part's.
  const steps = Math.max(1, Math.ceil(wall / (cell / 2))), rise = wall / steps, slack = Math.round(cell * 1.5 / rise);
  const NO = 0xffff;
  if (steps >= NO) throw new Error('Matrix: the wall is too thick for the removal check');
  /** For each cell: the step its lowest normal passes it at and that normal's point; and the same for the lowest
   * normal of another piece. */
  const low = new Uint16Array(cells).fill(NO), foot = new Int32Array(cells).fill(-1), low2 = new Uint16Array(cells).fill(NO), foot2 = new Int32Array(cells).fill(-1);
  /** For each cell: the pieces that lay claim to it; those that do with a normal from well inside their patch;
   * and, for the claims made from beside a border, the pieces across those borders. */
  const claim = new Uint16Array(cells), inner = new Uint16Array(cells), across = new Uint16Array(cells);
  /** How high each point's plaster is its own piece's. */
  const top = new Float32Array(count);
  // (The long loops below are plain functions of their own, each called once: a loop in this function's own
  // body, which waits between its steps, is run several times slower the first times the check is asked.)
  const layClaims = () => {
    for (let i = 0; i < count; i++) {
      const o = i * 6, m = i * 3, px = (points[o] - ox) * inverse, py = (points[o + 1] - oy) * inverse, pz = (points[o + 2] - oz) * inverse;
      const dx = normals[m] * rise * inverse, dy = normals[m + 1] * rise * inverse, dz = normals[m + 2] * rise * inverse, q = piece[i];
      for (let k = 0; k <= steps; k++) {
        const c = Math.floor(px + dx * k) + row * Math.floor(py + dy * k) + slab * Math.floor(pz + dz * k), first = foot[c];
        if (first < 0) { low[c] = k; foot[c] = i; }
        else if (piece[first] === q) { if (k < low[c]) { low[c] = k; foot[c] = i; } }
        else if (k < low[c]) { low2[c] = low[c]; foot2[c] = first; low[c] = k; foot[c] = i; }
        else if (k < low2[c]) { low2[c] = k; foot2[c] = i; }
      }
    }
    for (let i = 0; i < count; i++) {
      const o = i * 6, m = i * 3, px = (points[o] - ox) * inverse, py = (points[o + 1] - oy) * inverse, pz = (points[o + 2] - oz) * inverse;
      const dx = normals[m] * rise * inverse, dy = normals[m + 1] * rise * inverse, dz = normals[m + 2] * rise * inverse;
      const bit = 1 << piece[i], near = beside[i];
      for (let k = 0; k <= steps; k++) {
        const c = Math.floor(px + dx * k) + row * Math.floor(py + dy * k) + slab * Math.floor(pz + dz * k);
        if (k > low[c] + slack) break;
        claim[c] |= bit;
        if (near) across[c] |= near; else inner[c] |= bit;
        top[i] = k * rise;
      }
    }
  };
  layClaims();
  // (A wedge's place outside the grid is no place.)
  for (let k = 0; k < wedges; k++) {
    const x = Math.floor((wedgeAt[k * 3] - ox) * inverse), y = Math.floor((wedgeAt[k * 3 + 1] - oy) * inverse), z = Math.floor((wedgeAt[k * 3 + 2] - oz) * inverse);
    if (!(x >= 1 && y >= 1 && z >= 1 && x < nx - 1 && y < ny - 1 && z < nz - 1)) wedgeBase[k] = -1;
  }
  lap('solids');
  await breathe();

  // Whose space a place is, finer than the cells: by the surface's own points near the place. The cell says
  // where on the surface to look (under the normals that pass it); the points there say how far each piece's
  // surface is.
  /** For each piece: how near its nearest point found is to the place (squared), and which point. */
  const nearest = new Float64Array(16), nearestPoint = new Int32Array(16);
  /** For each piece whose face was looked at: the spot on that face straight under the place (xyz), and (16
   * numbers each) how near each piece's nearest point is to that spot (squared), and which point. */
  const spot = new Float64Array(48), under = new Float64Array(256), underPoint = new Int32Array(256);
  /** The points of the surface under the place (x, y, z) by point `f`'s face: for each piece, its nearest to the
   * place so far, and its nearest to the spot under the place. */
  const look = (x: number, y: number, z: number, f: number) => {
    const o = f * 6, m = f * 3, up = (x - points[o]) * normals[m] + (y - points[o + 1]) * normals[m + 1] + (z - points[o + 2]) * normals[m + 2];
    const ux = x - up * normals[m], uy = y - up * normals[m + 1], uz = z - up * normals[m + 2], face = piece[f] * 16;
    const centre = Math.min(nx - 2, Math.max(1, Math.floor((ux - ox) * inverse))) + row * Math.min(ny - 2, Math.max(1, Math.floor((uy - oy) * inverse)))
      + slab * Math.min(nz - 2, Math.max(1, Math.floor((uz - oz) * inverse)));
    spot[piece[f] * 3] = ux; spot[piece[f] * 3 + 1] = uy; spot[piece[f] * 3 + 2] = uz;
    under.fill(Infinity, face, face + 16);
    for (let dz = -slab; dz <= slab; dz += slab) for (let dy = -row; dy <= row; dy += row) for (let dx = -1; dx <= 1; dx++) {
      for (let j = head[centre + dz + dy + dx]; j >= 0; j = next[j]) {
        const p = j * 6, a = piece[j];
        let vx = points[p] - x, vy = points[p + 1] - y, vz = points[p + 2] - z, d2 = vx * vx + vy * vy + vz * vz;
        if (d2 < nearest[a]) { nearest[a] = d2; nearestPoint[a] = j; }
        vx = points[p] - ux; vy = points[p + 1] - uy; vz = points[p + 2] - uz; d2 = vx * vx + vy * vy + vz * vz;
        if (d2 < under[face + a]) { under[face + a] = d2; underPoint[face + a] = j; }
      }
    }
  };
  /** Piece `q`'s point nearest the spot (x, y, z), among those in the cells round it, or -1; `besideAt`: how near (squared). */
  let besideAt = Infinity;
  const alongside = (x: number, y: number, z: number, q: number) => {
    const centre = Math.min(nx - 2, Math.max(1, Math.floor((x - ox) * inverse))) + row * Math.min(ny - 2, Math.max(1, Math.floor((y - oy) * inverse)))
      + slab * Math.min(nz - 2, Math.max(1, Math.floor((z - oz) * inverse)));
    let found = -1;
    besideAt = Infinity;
    for (let dz = -slab; dz <= slab; dz += slab) for (let dy = -row; dy <= row; dy += row) for (let dx = -1; dx <= 1; dx++) {
      for (let j = head[centre + dz + dy + dx]; j >= 0; j = next[j]) {
        if (piece[j] !== q) continue;
        const p = j * 6, vx = points[p] - x, vy = points[p + 1] - y, vz = points[p + 2] - z, d2 = vx * vx + vy * vy + vz * vz;
        if (d2 < besideAt) { besideAt = d2; found = j; }
      }
    }
    return found;
  };
  const wall2 = wall * wall, over2 = (OVER * spacing) ** 2, beside2 = (BESIDE * spacing) ** 2, nearer = NEARER * spacing, inside = INSIDE * spacing;
  const same2 = (spacing / 4) ** 2, turned2 = FACING * FACING;
  /** Whether point `j` of the surface and the point at `o` (its normal at `m`) face each other, as the two sides
   * of a crease or a gap do: they turn from each other, and each stands clear above the other's face. (Side by
   * side on one face they turn little; round an outside edge each stands below the other's face.) `strict`:
   * turning alone is enough, for finding where a piece's own plaster ends: at the very bottom of a crease the
   * two faces' points stand hardly above each other, and the plaster must still end at the middle there. */
  const faces = (j: number, o: number, m: number, strict: boolean) => {
    const tx = normals[j * 3] - normals[m], ty = normals[j * 3 + 1] - normals[m + 1], tz = normals[j * 3 + 2] - normals[m + 2];
    return tx * tx + ty * ty + tz * tz > turned2 && (strict || (points[o] - points[j * 6]) * tx + (points[o + 1] - points[j * 6 + 1]) * ty + (points[o + 2] - points[j * 6 + 2]) * tz > inside * 2);
  };
  /** The other pieces (a bit each) whose space the place (x, y, z), in cell `c`, is in by more than `margin`,
   * for plaster of piece `q` that stands on point `i`. The place is in piece a's space when it is within the
   * wall of a's surface and over a's patch (not out beyond its edge, where the space is nobody's yet), and:
   * - where q's surface and a's face each other (a crease, a gap): it is nearer a's face than q's, past the
   *   middle between them by `margin`;
   * - where they lie side by side (a seam across one face, or round an outside edge): the spot under it on a's
   *   face is well away from q's own surface, and it is past the middle between the two nearest points by `margin`. */
  const foreign = (x: number, y: number, z: number, c: number, q: number, i: number, margin: number, wide: boolean) => {
    nearest.fill(Infinity);
    const first = foot[c], second = foot2[c];
    /** The pieces whose face has been looked at. */
    let from = 0;
    if (first >= 0) { look(x, y, z, first); from |= 1 << piece[first]; }
    if (second >= 0) { look(x, y, z, second); from |= 1 << piece[second]; }
    // (None of q's normals passes this cell among the lowest: q's own surface is looked for from the cells next
    // to it. `wide`: so is every other piece's, for a place whose own cell the normals may have missed.)
    const want = wide ? 0xffff : 1 << q;
    if (want & ~from) search: for (let dz = -slab; dz <= slab; dz += slab) for (let dy = -row; dy <= row; dy += row) for (let dx = -1; dx <= 1; dx++) {
      const n = c + dz + dy + dx;
      for (let f = foot[n], slot = 0; slot < 2 && f >= 0; f = foot2[n], slot++) {
        const bit = 1 << piece[f];
        if (!(bit & want & ~from)) continue;
        look(x, y, z, f); from |= bit;
        if (!wide) break search;
      }
    }
    // The nearest of q's own surface: at least the point the plaster stands on.
    let own = i, ex = x - points[i * 6], ey = y - points[i * 6 + 1], ez = z - points[i * 6 + 2], own2 = ex * ex + ey * ey + ez * ez;
    if (nearest[q] < own2) { own2 = nearest[q]; own = nearestPoint[q]; }
    const p = own * 6, pn = own * 3;
    let mask = 0, said = 0;
    // Beside a border whose seam has its draft, the seam's own face parts the space: the place is the other
    // piece's once it is past the face, wherever the two surfaces lie; and short of that it is not the other's
    // for lying over its patch. (`margin` below zero: asked where a piece's own plaster ends. It ends at the face.)
    if (seamHead && seamHead[c] >= 0) { askSeams(x, y, z, c, q, margin < 0 ? 0 : SEAM_OVER * spacing); said = seamSaid; mask = seamOver; }
    for (let a = 0; a < pieces; a++) {
      const other2 = nearest[a];
      if (a === q || !(other2 <= wall2)) continue;
      const o = nearestPoint[a] * 6, m = nearestPoint[a] * 3;
      const up = (x - points[o]) * normals[m] + (y - points[o + 1]) * normals[m + 1] + (z - points[o + 2]) * normals[m + 2];
      // (Under a's surface, or out beyond the edge of its patch: not in a's plaster.)
      if (up < -inside || other2 - up * up > over2) continue;
      // The spot under the place on a's face, and q's point nearest that spot (already found, if a's face was
      // looked at from the same spot).
      const sx = x - up * normals[m], sy = y - up * normals[m + 1], sz = z - up * normals[m + 2];
      ex = sx - spot[a * 3]; ey = sy - spot[a * 3 + 1]; ez = sz - spot[a * 3 + 2];
      let local: number, mine2: number;
      if (from >> a & 1 && ex * ex + ey * ey + ez * ez <= same2) { mine2 = under[a * 16 + q]; local = mine2 < Infinity ? underPoint[a * 16 + q] : -1; }
      else { local = alongside(sx, sy, sz, q); mine2 = besideAt; }
      if (local < 0) { local = own; ex = sx - points[p]; ey = sy - points[p + 1]; ez = sz - points[p + 2]; mine2 = ex * ex + ey * ey + ez * ez; }
      if (faces(own, o, m, wide) && (local === own || faces(local, o, m, wide))) {
        // Facing: how much nearer a's face the place is than q's, as a depth past the middle between the two
        // faces. (Heights above the faces themselves, which do not shift with where the nearest points happen
        // to lie; out beyond the edge of q's own patch, how far q's nearest point is.)
        const tx = normals[pn] - normals[m], ty = normals[pn + 1] - normals[m + 1], tz = normals[pn + 2] - normals[m + 2];
        const high = (x - points[p]) * normals[pn] + (y - points[p + 1]) * normals[pn + 1] + (z - points[p + 2]) * normals[pn + 2];
        const mine = own2 - high * high <= over2 ? Math.max(0, high) : Math.sqrt(own2);
        if (mine - up > margin * Math.sqrt(tx * tx + ty * ty + tz * tz)) mask |= 1 << a;
        continue;
      }
      // (Side by side, and the seam between the two has spoken for this place.)
      if (said >> a & 1) continue;
      // Side by side. (q's own surface is within reach of the spot, or as near it as a's: the two are at their
      // seam, or the place is out over the edge between them.)
      if (mine2 <= beside2 || Math.sqrt(mine2) - Math.sqrt(Math.max(0, other2 - up * up)) <= nearer) continue;
      // (How far past the middle between the two nearest points.)
      const between = Math.hypot(points[o] - points[p], points[o + 1] - points[p + 1], points[o + 2] - points[p + 2]);
      if (own2 - other2 > 2 * between * margin) mask |= 1 << a;
    }
    return mask;
  };
  // A piece's own plaster ends where the space becomes another piece's: the claims above run a cell or so past
  // that (their slack), so each point whose plaster ends among another piece's cells is brought back to the
  // highest place that is still its own. That place is the piece's real outer skin there, and is carried.
  const place = new Float32Array(3);
  /** Whether another piece than `bit`'s claims cell `c` or one next to it. */
  const shared = (c: number, bit: number) => {
    for (let dz = -slab; dz <= slab; dz += slab) for (let dy = -row; dy <= row; dy += row) for (let dx = -1; dx <= 1; dx++) if (claim[c + dz + dy + dx] & ~bit) return true;
    return false;
  };
  const cellAt = (at: Float32Array) => Math.floor((at[0] - ox) * inverse) + row * Math.floor((at[1] - oy) * inverse) + slab * Math.floor((at[2] - oz) * inverse);
  const findTops = () => {
    for (let i = 0; i < count; i++) {
      if (!(top[i] > 0)) continue;
      const q = piece[i], bit = 1 << q;
      const mine = (h: number) => {
        above(i, h, place, 0);
        const c = cellAt(place);
        // (Past the face of a seam that has its draft the place is the other piece's, whether or not that piece's
        // own plaster, standing straight off its surface, reaches there: a seam that leans over this piece takes
        // the space under it.)
        if (seamHead && seamHead[c] >= 0) { askSeams(place[0], place[1], place[2], c, q, 0); if (seamOver) return false; }
        return !shared(c, bit) || !foreign(place[0], place[1], place[2], c, q, i, -inside, true);
      };
      if (mine(top[i])) continue;
      let good = 0, bad = top[i];
      for (let k = Math.round(top[i] / rise) - 1; k >= 1; k--) { if (mine(k * rise)) { good = k * rise; break; } bad = k * rise; }
      for (let n = 0; n < 3; n++) { const middle = (good + bad) / 2; if (mine(middle)) good = middle; else bad = middle; }
      top[i] = good;
    }
  };
  findTops();
  lap('tops');
  await breathe();

  // The samples carried: every point; the plaster above it at each level below the top of its own; and that top.
  const gap = rise / 4, regular = new Uint8Array(count), lift = new Uint8Array(count);
  let lifted = 0;
  for (let i = 0; i < count; i++) {
    let n = 0;
    while (n < levels && wall * (n + 1) / levels < top[i] - gap) n++;
    regular[i] = n; lift[i] = n + (top[i] > gap ? 1 : 0); lifted += lift[i];
  }
  /** The height of point `i`'s sample `n` (from 1; sample 0 is the point itself). */
  const height = (i: number, n: number) => n <= regular[i] ? wall * n / levels : top[i];
  if (input.field && lifted) {
    // Plaster the form's own field finds inside the form is none: a normal that has met the form again ends there.
    const at = new Float32Array(lifted * 3);
    let n = 0;
    for (let i = 0; i < count; i++) for (let l = 1; l <= lift[i]; l++) above(i, height(i, l), at, n++);
    const values = await input.field(at);
    n = 0; lifted = 0;
    for (let i = 0; i < count; i++) {
      const had = lift[i];
      for (let l = 1; l <= had; l++) if (!(values[n + l - 1] > 0)) { lift[i] = l - 1; break; }
      n += had; lifted += lift[i];
    }
    lap('field');
    await breathe();
  }

  if (input.field && wedges) {
    const values = await input.field(wedgeAt);
    for (let k = 0; k < wedges; k++) if (!(values[k] > 0)) wedgeBase[k] = -1;
    lap('field');
    await breathe();
  }
  let wedged = 0;
  for (let k = 0; k < wedges; k++) if (wedgeBase[k] >= 0) wedged++;

  // Each sample carried along its piece's pull, half a cell at a time, until
  // it is out of the grid. Two things are kept for each other piece.
  // Certain: the steps through cells the other piece claims from well inside
  // its patch (or from beside a border that is not this piece's), where the
  // sample's own piece claims neither the cell nor one next to it; enough of
  // those and the sample is stopped. In doubt: any such step, or any place
  // the surface's own points put in the other's space (`foreign`); a sample
  // in doubt and not stopped makes the pair unresolved.
  const carried = new Int32Array(pieces), stopped = new Int32Array(pieces * pieces), ran = new Int32Array(pieces * pieces);
  const sure = new Float32Array(pieces), half = cell / 2, blockSteps = BLOCK_CELLS * 2, most = 2 * (nx + ny + nz) + 8;
  const own = (c: number, bit: number) => {
    for (let dz = -slab; dz <= slab; dz += slab) for (let dy = -row; dy <= row; dy += row) for (let dx = -1; dx <= 1; dx++) if (claim[c + dz + dy + dx] & bit || (wedgeMask && wedgeMask[c + dz + dy + dx] & bit)) return true;
    return false;
  };
  const start = new Float32Array(3);
  /** Points `from` to `to` carried. */
  /** The place in `start` carried, as plaster of piece `q` that stands by point `i` of its surface. `spare`: the
   * pieces (a bit each) whose claims are not counted towards a certain block for this place: for a place in a
   * wedge, the piece the wedge lies over, whose normals claimed that space before the seam gave it away. (Whether
   * the place is in that piece's space is still asked of the seam's face and the surfaces.) */
  const carryPlace = (q: number, i: number, spare = 0) => {
    const bit = 1 << q;
    const sx = pulls[q * 3] * half * inverse, sy = pulls[q * 3 + 1] * half * inverse, sz = pulls[q * 3 + 2] * half * inverse;
    {
      {
        carried[q]++;
        let x = (start[0] - ox) * inverse, y = (start[1] - oy) * inverse, z = (start[2] - oz) * inverse;
        let met = false, doubt = 0;
        // (The grid has two cells to spare on every side: a cell's neighbours are always within it. A sample is out
        // of the grid within `most` steps, whichever way it goes.)
        for (let step = 0; step < most; step++, x += sx, y += sy, z += sz) {
          if (!(x >= 1 && y >= 1 && z >= 1 && x < nx - 1 && y < ny - 1 && z < nz - 1)) break;
          const c = Math.floor(x) + row * Math.floor(y) + slab * Math.floor(z), others = claim[c] & ~bit;
          if (!others) continue;
          // (In a cell that is this piece's own ground, by its surface's normals or by a wedge a seam gives it,
          // no other piece's claim is counted towards a block.)
          if (!(claim[c] & bit) && !(wedgeMask && wedgeMask[c] & bit)) {
            // (Only the claims that count: from well inside, or from beside a border not this piece's.)
            const certain = (across[c] & bit ? others & inner[c] : others) & ~spare;
            if (certain && !own(c, bit)) {
              if (!met) { met = true; sure.fill(0); }
              for (let a = 0; a < pieces; a++) if (certain >> a & 1) sure[a] += 1;
              doubt |= certain;
            }
          }
          if (others & ~doubt) {
            // (On this piece's own wedge, where the seams' faces speak for every other piece that claims the cell,
            // their word is all there is to ask: the surfaces' points are not searched. A wedge stands only where
            // the two pieces lie side by side on one face, so there is no crease here for the surfaces to judge.)
            if (wedgeMask && wedgeMask[c] & bit) {
              askSeams(ox + x * cell, oy + y * cell, oz + z * cell, c, q, SEAM_OVER * spacing);
              if (!(others & ~doubt & ~seamSaid)) { doubt |= seamOver; continue; }
            }
            doubt |= foreign(ox + x * cell, oy + y * cell, oz + z * cell, c, q, i, inside, false);
          }
        }
        if (doubt) for (let a = 0; a < pieces; a++) if (doubt >> a & 1) { if (met && sure[a] >= blockSteps) stopped[q * pieces + a]++; else ran[q * pieces + a]++; }
      }
    }
  };
  /** Points `from` to `to` carried: each point, and the plaster above it. */
  const carry = (from: number, to: number) => {
    for (let i = from; i < to; i++) for (let l = 0; l <= lift[i]; l++) { above(i, l ? height(i, l) : 0, start, 0); carryPlace(piece[i], i); }
  };
  /** The wedges' places `from` to `to` carried, each as its owner's plaster. */
  const carryWedges = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (wedgeBase[k] >= 0) { start[0] = wedgeAt[k * 3]; start[1] = wedgeAt[k * 3 + 1]; start[2] = wedgeAt[k * 3 + 2]; carryPlace(wedgeOwner[k], wedgeBase[k], 1 << wedgeOver[k]); }
  };
  for (let from = 0; from < count; from += 2048) { carry(from, Math.min(count, from + 2048)); lap('pieces'); await breathe(); }
  for (let from = 0; from < wedges; from += 4096) { carryWedges(from, Math.min(wedges, from + 4096)); lap('pieces'); await breathe(); }
  lap('pieces');

  // The plaster above the surface against the cast. (The surface itself is check A's, with its allowance.)
  const held = new Int32Array(pieces), open = new Int32Array(pieces);
  if (input.cast && lifted + wedged) for (let q = 0; q < pieces; q++) {
    let n = 0;
    for (let i = 0; i < count; i++) if (piece[i] === q) n += lift[i];
    for (let k = 0; k < wedges; k++) if (wedgeBase[k] >= 0 && wedgeOwner[k] === q) n++;
    if (!n) continue;
    const at = new Float32Array(n * 3);
    n = 0;
    for (let i = 0; i < count; i++) if (piece[i] === q) for (let l = 1; l <= lift[i]; l++, n++) above(i, height(i, l), at, n);
    for (let k = 0; k < wedges; k++) if (wedgeBase[k] >= 0 && wedgeOwner[k] === q) { at[n * 3] = wedgeAt[k * 3]; at[n * 3 + 1] = wedgeAt[k * 3 + 1]; at[n * 3 + 2] = wedgeAt[k * 3 + 2]; n++; }
    const codes = await input.cast(at, [pulls[q * 3], pulls[q * 3 + 1], pulls[q * 3 + 2]]);
    for (let k = 0; k < n; k++) { if (codes[k] === PULL.blocked) held[q]++; else if (codes[k] !== PULL.clear) open[q]++; }
    await breathe();
  }
  lap('cast');

  // The answer: certain blocks, what could not be called, and the order.
  const blocks: RemovalBlock[] = [], unresolved: RemovalDoubt[] = [];
  for (let q = 0; q < pieces; q++) {
    const all = Math.max(1, carried[q]), share = (n: number) => n / all;
    if (held[q] >= FEW) blocks.push([q, -1, share(held[q])]); else if (held[q]) unresolved.push([q, -1, share(held[q]), WHY.few]);
    if (open[q]) unresolved.push([q, -1, share(open[q]), WHY.field]);
    for (let a = 0; a < pieces; a++) {
      const n = stopped[q * pieces + a], along = ran[q * pieces + a];
      if (n >= FEW) blocks.push([q, a, share(n)]);
      else if (n) unresolved.push([q, a, share(n + along), WHY.few]);
      else if (along) unresolved.push([q, a, share(along), WHY.seam]);
    }
  }
  // A seam never turns a certain block into clear. Where any seam's faces were used, the whole check is made once
  // more by the rules from before the seams (the same points, pulls, wall and cast; no seams), and every certain
  // block it finds that is not a block here is kept, unresolved, with its share there (`WHY.rests`): by the seam
  // the piece passes, but the seam's draft is judged where it leaves the form only, and the block is not let go
  // on the strength of that. (Where no face was used the two checks are the same, and it is not made twice.)
  const rests: [number, number][] = [];
  if (input.seams && sound.some(used => used === 1)) {
    lap('order');
    const old = await checkRemoval({ ...input, seams: undefined });
    for (const [q, a, share] of old.blocks) if (!blocks.some(block => block[0] === q && block[1] === a)) { unresolved.push([q, a, share, WHY.rests]); rests.push([q, a]); }
    lapped = performance.now(); timings.old = (timings.old ?? 0) + Object.values(old.timings).reduce((sum, ms) => sum + ms, 0);
  }
  // A seam judged, with a stretch where no lean gives both pieces their draft: its two pieces are never better
  // than unresolved, each of the other (which of the two cannot lift off the seam is not told).
  // A seam not judged (a stretch whose line could not be fitted, one set aside for a border that bends, or a
  // border too short to have fins) changes nothing: the rules from before the seams held there, and the pair's
  // answer is theirs. It is only told (`flagged`, with `WHY.unjudged`), so that the line can say what the answer rests on.
  const flagged: [number, number, number][] = [], reasons: string[] = [];
  const meetings = (input.seams?.meetings ?? []).filter(meeting => meeting.state !== MEET.sound).map(meeting => [meeting.pieces.slice(), meeting.state] as [number[], number]);
  const crossings = (input.seams?.crossings ?? []).map(crossing => crossing.slice() as [number, number, number, number]);
  for (const [q, a] of rests) reasons.push(a < 0 ? `the form holds piece ${q + 1} unless its seams are right` : `piece ${q + 1} passes piece ${a + 1} only by the seam between them`);
  for (const [a, b, , without, unjudged] of input.seams?.pairs ?? []) {
    if (!(a >= 0 && b >= 0 && a < pieces && b < pieces)) continue;
    if (without > 0 || failed.has(a * 16 + b)) {
      // (Which fault: none where it leaves the form, lost further out along the wall, or a ribbon in the form;
      // or, with none of those, a meeting of three pieces without draft, or a crossing with another seam.)
      const fault = seamFault(input.seams!, a, b), met = failed.get(a * 16 + b);
      const why = fault === SEAM.twist ? WHY.wall : fault === SEAM.form ? WHY.form : fault === SEAM.meet ? WHY.meet : fault === SEAM.cross ? WHY.cross : fault === SEAM.sound && met !== undefined ? met : WHY.draft;
      flagged.push([a, b, why]);
      for (const [x, y] of [[a, b], [b, a]]) if (!blocks.some(block => block[0] === x && block[1] === y)) unresolved.push([x, y, 0, why]);
      reasons.push(`the seam between pieces ${a + 1} and ${b + 1} ${why === WHY.wall ? 'loses its draft further out' : why === WHY.form ? 'runs back into the form' : why === WHY.meet ? 'runs into a meeting of pieces that has no draft' : why === WHY.cross ? 'crosses another seam in the wall' : 'has no draft'}`);
    } else if (unjudged! > 0 || bentPairs.has(a * 16 + b) || unmet.has(a * 16 + b)) flagged.push([a, b, WHY.unjudged]);
  }
  for (const [a, b] of input.seams?.short ?? []) if (a >= 0 && b >= 0 && a < pieces && b < pieces) flagged.push([a, b, WHY.unjudged]);
  flagged.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const certain = removalOrder(blocks, pieces);
  let order = certain.order, settled = true;
  if (order && unresolved.length) {
    // An order that also stands if every unresolved pair turns out a block, where there is one.
    const cautious = removalOrder([...blocks, ...unresolved], pieces);
    if (cautious.order) order = cautious.order; else settled = false;
  }
  // What keeps the answer from being relied on, whatever the blocks say.
  const coarse = wall < COARSE_CELLS * cell, trapped = input.trapped! > 0 ? Math.round(input.trapped!) : 0;
  if (coarse) reasons.unshift(`the points are too far apart for this wall (${(wall / spacing).toFixed(1)} spacings thick): a rough look only`);
  if (trapped) reasons.splice(coarse ? 1 : 0, 0, `the surface check still holds ${trapped} point${trapped === 1 ? '' : 's'}`);
  lap('order');
  return { blocks, unresolved, order, stuck: certain.stuck, behind: certain.behind,
    anyOrder: certain.anyOrder && !unresolved.length && !coarse && !trapped, sure: settled && !coarse && !trapped, coarse, trapped, reasons,
    ...(input.seams ? { flagged, rests, parted, wedged, bent, ...(meetings.length ? { meetings } : {}), ...(crossings.length ? { crossings } : {}) } : {}),
    wall, cell, spacing, samples: carried.reduce((sum, n) => sum + n, 0), lifted, timings };
}

/** The borders between pieces, from the points beside them (within three
 * spacings of another piece's point, on the same side of the form: not the
 * far side of a thin wall). `grid`: the points by the cell each stands in.
 * - `beside`: for each point, the other pieces it stands beside (a bit each).
 * - `normals`: the direction the plaster stands off each point in, xyz each:
 *   its normal, and beside a border the average of its own piece's normals
 *   nearby. A point on a sharp edge, whose own normal may point anywhere
 *   between the two faces, then stands off its own piece's face, and a
 *   single such point does not lay a line of plaster across its neighbour's way. */
function borders(points: Float32Array, piece: ArrayLike<number>, spacing: number,
  grid: { head: Int32Array; next: Int32Array; ox: number; oy: number; oz: number; inverse: number; nx: number; ny: number; nz: number }) {
  const { head, next, ox, oy, oz, inverse, nx, ny, nz } = grid, reach = spacing * BORDER_SPACINGS, reach2 = reach * reach, span = Math.ceil(reach * inverse);
  const count = points.length / 6, beside = new Uint16Array(count), normals = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const o = i * 6, mine = piece[i];
    const cx = Math.floor((points[o] - ox) * inverse), cy = Math.floor((points[o + 1] - oy) * inverse), cz = Math.floor((points[o + 2] - oz) * inverse);
    const x0 = Math.max(0, cx - span), x1 = Math.min(nx - 1, cx + span), y0 = Math.max(0, cy - span), y1 = Math.min(ny - 1, cy + span);
    let mask = 0, sx = 0, sy = 0, sz = 0;
    for (let z = Math.max(0, cz - span), z1 = Math.min(nz - 1, cz + span); z <= z1; z++) for (let y = y0; y <= y1; y++) {
      const base = nx * (y + ny * z);
      for (let x = x0; x <= x1; x++) for (let j = head[base + x]; j >= 0; j = next[j]) {
        const p = j * 6, dx = points[p] - points[o], dy = points[p + 1] - points[o + 1], dz = points[p + 2] - points[o + 2];
        if (dx * dx + dy * dy + dz * dz > reach2) continue;
        if (points[o + 3] * points[p + 3] + points[o + 4] * points[p + 4] + points[o + 5] * points[p + 5] < FAR_SIDE) continue;
        if (piece[j] === mine) { sx += points[p + 3]; sy += points[p + 4]; sz += points[p + 5]; } else mask |= 1 << piece[j];
      }
    }
    beside[i] = mask;
    // (The point is one of its own neighbours, so the sum is never empty; a sum that cancels keeps the point's own.)
    const length = mask ? Math.hypot(sx, sy, sz) : 0;
    if (length > .25) { normals[i * 3] = sx / length; normals[i * 3 + 1] = sy / length; normals[i * 3 + 2] = sz / length; }
    else {
      // (Made unit length: a longer one would carry the plaster out beyond the wall, and beyond the grid.)
      const own = Math.hypot(points[o + 3], points[o + 4], points[o + 5]) || 1;
      normals[i * 3] = points[o + 3] / own; normals[i * 3 + 1] = points[o + 4] / own; normals[i * 3 + 2] = points[o + 5] / own;
    }
  }
  return { beside, normals };
}
