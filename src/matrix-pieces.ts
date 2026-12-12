import { PULL } from './matrix-release';

// Matrix's pieces (docs/matrix-design.md, section 6, "The steps" 4 to 6):
// more pieces only for what two blocks leave. Extra pulls are chosen
// greedily for the surface not yet released; every point then takes one
// of the chosen pulls, balancing release against seams (cheap along
// creases, dear across smooth surface); patches that do not touch are
// separate pieces; a patch below the smallest workable size joins a
// neighbour; and for each budget, pieces join their neighbours, the
// cheapest join first, until the count fits.
//
// Pure arithmetic on the classifier's table (codes, point by pull): no
// field, no mesh. Each budget's answer is a label per point.
//
// It is done in steps (`arrangePiecesSteps`), so the worker can pause between
// them and hear that the check is no longer wanted: at Detail: Fine the whole
// of it takes over half a second. Step by step or in one go (`arrangePieces`),
// the same work in the same order, and the same answer.

/** The most pieces the slider allows. */
export const MOST_PIECES = 12;

/** The pieces' colours, in order (the display and the arrows): the two
 * blocks' blue and clay first, then colours that stay apart from each other
 * and from the marks (amber low draft, orange dots, red-brown stripes, grey). */
export const MATRIX_PALETTE = ['#6f9fbf', '#d39a5b', '#93b886', '#a68bc0', '#5db5ad', '#d48fa6',
  '#b8b465', '#8794c9', '#e0cfa0', '#6f9a6a', '#c8a9d9', '#a8d8c0'] as const;

export type PiecesInput = {
  /** Every point: position and unit normal, six floats each. */
  points: Float32Array;
  /** One byte per point and pull (PULL), point by point. */
  codes: Uint8Array;
  pulls: Float32Array;
  /** Points within this distance are neighbours (about two spacings). */
  reach: number;
  /** The two blocks' pulls: the first two pieces' pulls, kept first. */
  pair: [number, number];
  /** The fewest points a piece may have (the smallest workable size). */
  smallest: number;
  /** Pulls the user set (matrix-pins.ts), after the pair: they are among
   * the chosen from the first, before any the search adds, and their pieces
   * are the last to be joined away for a budget. */
  pinned?: number[];
  /** Where each of those pulls was set (xyz, in the order of `pinned`): of
   * two of the user's pulls that release a point alike, it goes to the one
   * set nearer to it, so each keeps the piece it was set on. Null for a pull
   * begun by painting, which was set nowhere but on its paint. Given at all,
   * each of the user's pulls has its piece only where it was set and where
   * it is painted for (see `labelled`). */
  anchors?: (readonly number[] | null)[];
  /** How much a further pull is held back from surface the two blocks release (SIMPLE if not given; 0: not at
   * all, and it takes whatever it draws with better draft). */
  simple?: number;
  /** Seams the user drew (matrix-job.ts `seamCuts`): pairs of points, flat,
   * that lie on either side of one. They are not neighbours: no piece runs
   * across a seam. */
  cut?: Int32Array;
  /** Surface the user painted onto a piece: for each point the pull it
   * must take (an index into the pulls: one of the pair or the pinned), or
   * -1. It takes that pull whatever it costs, and is the last to be joined
   * away from it. */
  forced?: Int32Array;
  /** How far a point's wider surroundings reach in the last tidying of the labels, in steps from neighbour to
   * neighbour (SURROUND if not given). A thin tongue is thin by its size, not by how many points lie across it:
   * where the points stand closer (Detail: Fine), the job asks for as many more steps, so that the surroundings
   * are as wide on the form as they are at Normal. */
  surround?: number;
};

/** One budget's arrangement: each point's piece, each piece's pull, how
 * many points its pull does not release (blocked, unresolved or not facing),
 * and how much of what the user set it does not hold: painted points not in
 * the piece they were painted onto, pairs of points across a drawn seam
 * that are in one piece all the same, and points that a piece of a pull of
 * the user's has taken in beyond where that pull was set or painted (a
 * budget too small for the pieces can only be met that way). */
export type Arrangement = { piece: Uint8Array; pulls: number[]; unreleased: number; lowDraft: number; broken: number };

// What a pull costs a point: clear nothing, low draft a little, and not
// releasing it a great deal (more than any seam saves). Pulls chosen later
// cost a touch more, so the two halves keep what they release.
const COST = new Float32Array(8);
COST[PULL.notFacing] = 3.5; COST[PULL.clear] = 0; COST[PULL.lowDraft] = .4;
COST[PULL.blocked] = 3; COST[PULL.unresolved] = 2.5;
const RANK = .05, SEAM = 1, ROUNDS = 6;
/** What a further pull costs a point that one of the two blocks releases (clear, or at low draft): more than low
 * draft costs the block. So a further piece takes only what the two blocks leave, and not the band of low draft
 * along their parting as well because its own draft is better there: the simpler mould wins. (Its neighbours can
 * still bring a point over, to keep a piece whole; and paint gives a piece whatever the user wants it to have.) */
const SIMPLE = .45;
/** The last tidying of the labels: how many times over, and the share of a point's wider surroundings below which
 * its own piece is the lesser part there (a straight border gives a half; a tongue two points wide about a third). */
const TIDIES = 4, THIN = .4;
/** How far those surroundings reach, in steps from neighbour to neighbour, unless the input says (`surround`):
 * a point's neighbours and theirs. With neighbours two spacings off, a tongue up to about two and a half
 * spacings wide is the lesser part of them. */
export const SURROUND = 2;
/** Two neighbouring points whose normals agree at least this much (their dot product) lie on surface that runs
 * on smoothly; less, and an edge lies between them. */
const TURN = .7;
/** What any pull but the painted one costs a painted point: more than every other cost together, less than KEPT. */
const FORCED = 1e3;
/** What any other pull costs a point that a pull of the user's holds and releases, once the search adds pulls of
 * its own: the earth, as with paint. So a pull of Matrix's own, added for surface elsewhere, does not take the
 * user's piece from under their pull because its draft is better. What the user's pull cannot release is not held
 * this way: a pull that releases it may have it. */
const HELD = FORCED;
/** Added to the cost of joining away the largest piece of a pull the user set (twice this for one of the two blocks): more than any real cost. */
const KEPT = 1e9;
const releases = (code: number) => code === PULL.clear || code === PULL.lowDraft;

/** Neighbours within `reach`, by a spatial hash; not across a thin wall
 * (normals facing apart). CSR: neighbours of i are list[start[i]..start[i+1]],
 * with a seam weight each: cheap at a crease, dear on smooth surface. */
export function neighbours(points: Float32Array, reach: number, cut?: Int32Array) {
  const scan = neighbourScan(points, reach, cut);
  scan.upTo(scan.count);
  return scan.graph();
}
/** How many points have their neighbours found between two pauses (about 20 ms of work). */
const SCAN_POINTS = 8192;
/** The neighbours, found a stretch of points at a time: `upTo` finds those of the points before `end` not yet
 * done, and `graph` gives the lists once every point is. */
function neighbourScan(points: Float32Array, reach: number, cut?: Int32Array) {
  const count = points.length / 6, cells = new Map<number, number[]>();
  // (The pairs a seam parts, each by one number.)
  const parted = new Set<number>();
  if (cut) for (let n = 0; n < cut.length; n += 2) parted.add(Math.min(cut[n], cut[n + 1]) * count + Math.max(cut[n], cut[n + 1]));
  const key = (x: number, y: number, z: number) => ((x * 73856093) ^ (y * 19349663) ^ (z * 83492791)) | 0;
  const at = (i: number, k: number) => Math.floor(points[i * 6 + k] / reach);
  for (let i = 0; i < count; i++) {
    const h = key(at(i, 0), at(i, 1), at(i, 2));
    let list = cells.get(h); if (!list) cells.set(h, list = []);
    list.push(i);
  }
  // (Written straight into the lists they are returned as, grown as needed: about a dozen neighbours a point.
  // Gathered in plain arrays first, a fine check's million of them took half as long again.)
  const start = new Int32Array(count + 1), reach2 = reach * reach, cutting = parted.size > 0;
  let lists = new Int32Array(Math.max(64, count * 16)), heavy = new Float32Array(lists.length), filled = 0, done = 0;
  const upTo = (end: number) => {
    let found = lists, weights = heavy, total = filled;
    for (let i = done; i < end; i++) {
      start[i] = total;
      const cx = at(i, 0), cy = at(i, 1), cz = at(i, 2), o = i * 6;
      for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const near = cells.get(key(cx + dx, cy + dy, cz + dz));
        if (!near) continue;
        for (let e = 0; e < near.length; e++) {
          const j = near[e];
          if (j === i) continue;
          const p = j * 6, x = points[p] - points[o], y = points[p + 1] - points[o + 1], z = points[p + 2] - points[o + 2];
          if (x * x + y * y + z * z > reach2) continue;
          const facing = points[o + 3] * points[p + 3] + points[o + 4] * points[p + 4] + points[o + 5] * points[p + 5];
          if (facing < -.3) continue;
          if (cutting && parted.has(Math.min(i, j) * count + Math.max(i, j))) continue;
          if (total === found.length) {
            const more = new Int32Array(total * 2), heavier = new Float32Array(total * 2);
            more.set(found); heavier.set(weights); found = more; weights = heavier;
          }
          found[total] = j; weights[total++] = .25 + .75 * Math.max(0, facing) ** 4;
        }
      }
    }
    // (Kept between stretches, the lists as they have grown.)
    lists = found; heavy = weights; filled = total; done = Math.max(done, end);
  };
  const graph = () => { start[count] = filled; return { start, list: lists.slice(0, filled), weight: heavy.slice(0, filled) }; };
  return { count, upTo, graph };
}
type Graph = ReturnType<typeof neighbours>;
/** What the user's pulls held before the search added any of its own: for each point the one of the chosen that
 * holds it, or -1. */
type Hold = Int8Array;

/** Every point labelled with one of `chosen` (indices into the pulls): the
 * cheapest to start, then rounds in which each point weighs its own cost
 * against its neighbours' labels (seams). Deterministic. (With a pause
 * wherever there may be one: `labelSteps` does the work.) */
function* label(input: PiecesInput, graph: Graph, chosen: number[], forced: Int32Array | undefined, barred?: Uint16Array, hold?: Hold): Generator<void, Uint8Array, void> {
  const labelling = labelSteps(input, graph, chosen, forced, barred, hold);
  yield;
  while (labelling.next()) yield;
  return labelling.piece;
}
/** The labelling in steps: the costs and each point's cheapest pull at once; then `next` does one step for each
 * call (the points nothing releases, then each round, then each tidying) and says whether there is more to do.
 * `piece` is the answer once there is not. The same work in the same order as when it was done in one go. */
function labelSteps(input: PiecesInput, graph: Graph, chosen: number[], forced = input.forced, barred?: Uint16Array, hold?: Hold): { piece: Uint8Array; next: () => boolean } {
  const count = input.points.length / 6, pullCount = input.pulls.length / 3, k = chosen.length;
  /** Whether the point may not take that one of the chosen (a pull of the user's, away from where it was set or painted: see `labelled`). */
  const bars = (i: number, l: number) => barred !== undefined && (barred[i] >> l & 1) === 1;
  const cost = new Float32Array(count * k);
  for (let i = 0; i < count; i++) for (let l = 0; l < k; l++) cost[i * k + l] = COST[input.codes[i * pullCount + chosen[l]]] + RANK * l;
  // The user's pulls: after the two blocks, before any the search adds, and among themselves by how near each was
  // set (within one step of rank: RANK * 2 to RANK * 3).
  const anchors = input.anchors, pinned = input.pinned;
  if (anchors?.length && pinned) {
    // (The form's size: the diagonal of the box its points fill.)
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < count; i++) for (let c = 0; c < 3; c++) { const v = input.points[i * 6 + c]; if (v < lo[c]) lo[c] = v; if (v > hi[c]) hi[c] = v; }
    const span = Math.max(Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]), 1e-9);
    for (let l = 2; l < k; l++) {
      // (A direction chosen twice: the first is the user's, the second Matrix's own; see `arrangePieces`.)
      const set = chosen.indexOf(chosen[l]) === l ? anchors.filter((at, n): at is readonly number[] => !!at && pinned[n] === chosen[l]) : [];
      if (!set.length) continue;
      for (let i = 0; i < count; i++) {
        let near = Infinity;
        for (const at of set) near = Math.min(near, Math.hypot(input.points[i * 6] - at[0], input.points[i * 6 + 1] - at[1], input.points[i * 6 + 2] - at[2]));
        cost[i * k + l] = COST[input.codes[i * pullCount + chosen[l]]] + RANK * (2 + Math.min(1, near / span));
      }
    }
  }
  // (The further pulls, for what the two blocks release already.)
  const simple = input.simple ?? SIMPLE;
  if (simple > 0 && k > 2) for (let i = 0; i < count; i++) {
    if (!releases(input.codes[i * pullCount + chosen[0]]) && !releases(input.codes[i * pullCount + chosen[1]])) continue;
    for (let l = 2; l < k; l++) cost[i * k + l] += simple;
  }
  // Painted points: the painted pull costs nothing, every other the earth.
  if (forced) for (let i = 0; i < count; i++) {
    const held = forced[i] < 0 ? -1 : chosen.indexOf(forced[i]);
    if (held >= 0) for (let l = 0; l < k; l++) cost[i * k + l] = l === held ? 0 : cost[i * k + l] + FORCED;
  }
  // (What a pull of the user's held before the search added any: its own still.)
  if (hold) for (let i = 0; i < count; i++) if (hold[i] >= 0) for (let l = 0; l < k; l++) if (l !== hold[i]) cost[i * k + l] += HELD;
  // (A pull of the user's, away from where it was set or painted: as dear as paint makes the other pulls.)
  if (barred) for (let i = 0; i < count; i++) if (barred[i]) for (let l = 2; l < k; l++) if (barred[i] >> l & 1) cost[i * k + l] += FORCED;
  const piece = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    let best = 0;
    for (let l = 1; l < k; l++) if (cost[i * k + l] < cost[i * k + best]) best = l;
    piece[i] = best;
  }
  // A point every chosen pull blocks or faces away from belongs with the surface it continues, not with
  // whichever pull blocks it a shade less ("blocked" against "faces away" says nothing about which piece it sits
  // in): it takes the piece of the nearest point that some pull does release, step by step outward, first along
  // surface that runs on smoothly and only then round an edge. So a hole one side of which a pull cannot draw
  // stays one piece, bordered at its rim, and says what it holds back, instead of being split between two. These
  // points then keep that piece through the rounds below. (A point some pull leaves unresolved is not one of
  // them: it may yet release, and stays with that pull.)
  const open = new Uint8Array(count);
  const unreleased = () => {
    const wave: number[] = [], room = new Int32Array(k);
    let any = false;
    for (let i = 0; i < count; i++) {
      if (forced && forced[i] >= 0 && chosen.includes(forced[i])) { room[piece[i]]++; continue; }
      let settled = false;
      // (A pull barred from the point, a pull of the user's away from its piece, does not count: what only it
      // releases there goes with the surface it continues, as what nothing releases does.)
      for (let l = 0; l < k && !settled; l++) { if (bars(i, l)) continue; const code = input.codes[i * pullCount + chosen[l]]; settled = releases(code) || code === PULL.unresolved; }
      if (!settled) { open[i] = 2; any = true; } else room[piece[i]]++;
    }
    // A further piece first: it is there for what the two blocks cannot release, and what is left unreleased
    // beside it is part of the same hollow or undercut. But only as much again as it has of its own (the nearest
    // first): a small piece beside a wide stretch nothing releases does not become that stretch.
    if (any) for (const [smooth, further] of [[true, true], [true, false], [false, false]]) {
      wave.length = 0;
      for (let i = 0; i < count; i++) if (open[i] < 2 && (!further || piece[i] >= 2)) wave.push(i);
      for (let head = 0; head < wave.length; head++) {
        const i = wave[head], l = piece[i];
        if (further && room[l] <= 0) continue;
        for (let e = graph.start[i]; e < graph.start[i + 1]; e++) {
          const j = graph.list[e];
          if (open[j] < 2 || bars(j, l)) continue;
          if (smooth && input.points[i * 6 + 3] * input.points[j * 6 + 3] + input.points[i * 6 + 4] * input.points[j * 6 + 4] + input.points[i * 6 + 5] * input.points[j * 6 + 5] < TURN) continue;
          if (further && --room[l] < 0) break;
          open[j] = 1; piece[j] = l; wave.push(j);
        }
      }
    }
  };
  // (A point's choice depends on its neighbours' labels alone. So after the first round only the points beside
  // one that has changed since they last chose are asked again, `again`: the others would choose as they did.
  // The same labels as asking every point every round, for about a fifth of the work.)
  const votes = new Float32Array(k), again = new Uint8Array(count).fill(1);
  /** One round: how many points changed their piece. */
  const weigh = (): number => {
    let changed = 0;
    for (let i = 0; i < count; i++) {
      if (open[i] || !again[i]) continue;
      again[i] = 0;
      votes.fill(0);
      let total = 0;
      for (let e = graph.start[i]; e < graph.start[i + 1]; e++) { votes[piece[graph.list[e]]] += graph.weight[e]; total += graph.weight[e]; }
      if (!total) continue;
      let best = piece[i], least = Infinity;
      for (let l = 0; l < k; l++) {
        const value = cost[i * k + l] + SEAM * (1 - votes[l] / total);
        if (value < least - 1e-6) { least = value; best = l; }
      }
      if (best !== piece[i]) {
        piece[i] = best; changed++;
        for (let e = graph.start[i]; e < graph.start[i + 1]; e++) again[graph.list[e]] = 1;
      }
    }
    return changed;
  };
  // A last tidying, for the simpler mould: a point of one of the two blocks at a border, in whose wider
  // surroundings (its neighbours and theirs; as many steps more where the points stand closer: `surround`) the
  // block is the lesser part, goes to the further piece that has the most of them, if that piece's pull releases it. So a thin tongue of a block beside a further piece (a block
  // reaching round the rim of a hole that has a piece of its own), or a corner of it jutting in, is taken in, and
  // the border runs on plainly. Never surface the other pull cannot release, nor painted surface, nor across a
  // drawn seam. Only the blocks give way: a further piece, however thin, is there because something needs it (or
  // the user set it), and the border between the two blocks themselves is the parting, left as it was found.
  const stamp = new Int32Array(count).fill(-1), share = new Float32Array(k), ring = new Int32Array(count);
  const surround = Math.max(1, Math.round(input.surround ?? SURROUND));
  /** One tidying (the first is 0): how many points changed their piece. */
  const tidy = (round: number): number => {
    let changed = 0;
    for (let i = 0; i < count; i++) {
      const own = piece[i];
      if (own >= 2 || open[i] || (forced && forced[i] >= 0 && chosen[own] === forced[i])) continue;
      let border = false;
      for (let e = graph.start[i]; e < graph.start[i + 1] && !border; e++) border = piece[graph.list[e]] !== own;
      if (!border) continue;
      share.fill(0);
      let total = 0, head = 0, tail = 0;
      const mark = round * count + i;
      stamp[i] = mark; ring[tail++] = i;
      for (let step = 0; step < surround; step++) for (const end = tail; head < end; head++) {
        const j = ring[head];
        for (let e = graph.start[j]; e < graph.start[j + 1]; e++) { const m = graph.list[e]; if (stamp[m] !== mark) { stamp[m] = mark; share[piece[m]]++; total++; ring[tail++] = m; } }
      }
      if (share[own] >= THIN * total) continue;
      let best = -1;
      for (let l = 2; l < k; l++) if (l !== own && share[l] > share[own] && (best < 0 || share[l] > share[best]) && releases(input.codes[i * pullCount + chosen[l]]) && !bars(i, l)) best = l;
      if (best >= 0) { piece[i] = best; changed++; }
    }
    return changed;
  };
  // The steps in their order: the points nothing releases; the rounds, until one changes nothing (ROUNDS at
  // most); and, with a further piece, the tidyings, until one changes nothing (TIDIES at most).
  let stage = 0, turn = 0;
  const next = (): boolean => {
    if (stage === 0) { unreleased(); stage = 1; return true; }
    if (stage === 1) {
      if (weigh() && ++turn < ROUNDS) return true;
      stage = 2; turn = 0;
      return k > 2;
    }
    return !!tidy(turn) && ++turn < TIDIES;
  };
  return { piece, next };
}

/** Physical pieces: connected patches of one label. */
function patches(graph: Graph, label: Uint8Array) {
  const count = label.length, patch = new Int32Array(count).fill(-1), stack: number[] = [];
  let n = 0;
  for (let s = 0; s < count; s++) {
    if (patch[s] >= 0) continue;
    patch[s] = n; stack.push(s);
    while (stack.length) {
      const i = stack.pop()!;
      for (let e = graph.start[i]; e < graph.start[i + 1]; e++) {
        const j = graph.list[e];
        if (patch[j] < 0 && label[j] === label[s]) { patch[j] = n; stack.push(j); }
      }
    }
    n++;
  }
  return { patch, count: n };
}

/** Joins pieces, cheapest join first, recording the arrangement at each
 * count from MOST_PIECES down to 3. `chosen` are the pulls; `piece` labels
 * points by index into `chosen`.
 *
 * What it gives back does the joining, one join for each call, and says whether there is more to do: the work
 * can then be paused between two joins (`arrangePiecesSteps`). */
function joinDown(input: PiecesInput, graph: Graph, chosen: number[], labels: Uint8Array, forced: Int32Array | undefined,
  record: (count: number, arrangement: Arrangement) => void, held?: Int8Array): () => boolean {
  const count = labels.length, pullCount = input.pulls.length / 3, k = chosen.length;
  const { patch, count: n } = patches(graph, labels);
  // Per patch: its pull (index into chosen), its points, and its cost under each chosen pull.
  const pull = new Int32Array(n), size = new Int32Array(n), sums = new Float64Array(n * k), alive = new Uint8Array(n).fill(1);
  const parent = Int32Array.from({ length: n }, (_, i) => i);
  const find = (q: number): number => { while (parent[q] !== q) q = parent[q] = parent[parent[q]]; return q; };
  for (let i = 0; i < count; i++) {
    const q = patch[i]; pull[q] = labels[i]; size[q]++;
    // (A painted point costs the earth under any pull but its own: its patch joins another pull's last.)
    const held = forced && forced[i] >= 0 ? chosen.indexOf(forced[i]) : -1;
    for (let l = 0; l < k; l++) sums[q * k + l] += COST[input.codes[i * pullCount + chosen[l]]] + (held >= 0 && l !== held ? FORCED : 0);
  }
  const touching: Set<number>[] = Array.from({ length: n }, () => new Set());
  for (let i = 0; i < count; i++) for (let e = graph.start[i]; e < graph.start[i + 1]; e++) {
    const a = patch[i], b = patch[graph.list[e]];
    if (a !== b) { touching[a].add(b); touching[b].add(a); }
  }
  // Patches that face each other across a drawn seam: not neighbours, but a patch too small to be a piece may
  // still join one of them (a sliver the seam and another border leave over is part of what lies across the seam).
  const across: Set<number>[] | null = input.cut?.length ? Array.from({ length: n }, () => new Set<number>()) : null;
  if (across && input.cut) for (let e = 0; e < input.cut.length; e += 2) {
    const a = patch[input.cut[e]], b = patch[input.cut[e + 1]];
    if (a !== b) { across[a].add(b); across[b].add(a); }
  }
  const kept = new Set(input.pinned ?? []);
  let living = n;
  // The user's pulls, where each has its piece only where it was set or painted (`held`, from `labelled`): another
  // piece is joined into one of theirs only when the budget leaves nothing else, and what it brings is counted as
  // not held. (A patch too small to be a piece is different: it must join something, and is the piece's if it
  // joins it.)
  const users = chosen.map((p, l) => !!held && l >= 2 && chosen.indexOf(p) === l && kept.has(p)), gift = new Uint8Array(n);
  let sizing = true;
  // A patch painted for its own pull is the user's, whatever its size: it is not joined away for being small, and
  // all such patches of one pull are parts of one piece (the pull's), counted once against the budget.
  const mine = new Uint8Array(n), parts = new Int32Array(k);
  if (forced) for (let i = 0; i < count; i++) if (forced[i] >= 0 && forced[i] === chosen[labels[i]]) mine[patch[i]] = 1;
  // (And so is the patch a pull of the user's keeps where it was set, however little of it the pull releases.)
  if (held) for (let i = 0; i < count; i++) if (held[i] >= 0 && held[i] === labels[i]) mine[patch[i]] = 1;
  for (let q = 0; q < n; q++) if (mine[q]) parts[pull[q]]++;
  // (With the pull's largest patch, where its arrow stands, painted or not: that one is counted, its painted
  // parts are not.)
  const pieces = () => {
    let total = living;
    for (let l = 0; l < k; l++) {
      if (!parts[l]) continue;
      let largest = -1;
      for (let q = 0; q < n; q++) if (alive[q] && pull[q] === l && (largest < 0 || size[q] > size[largest])) largest = q;
      total -= parts[l] - (largest >= 0 && mine[largest] ? 1 : 0);
    }
    return total;
  };
  const join = (q: number, r: number) => {
    // q's points take r's pull; q becomes part of r.
    if (mine[q]) { parts[pull[q]]--; if (pull[r] === pull[q] && !mine[r]) { mine[r] = 1; parts[pull[r]]++; } }
    if (sizing) gift[q] = 1;
    parent[q] = r; alive[q] = 0; living--; size[r] += size[q];
    for (let l = 0; l < k; l++) sums[r * k + l] += sums[q * k + l];
    for (const t of touching[q]) { const u = find(t); if (u !== r) { touching[r].add(u); touching[u].add(r); } }
    touching[r].delete(q);
    if (across) { for (const t of across[q]) { const u = find(t); if (u !== r) { across[r].add(u); across[u].add(r); } } across[r].delete(q); }
  };
  // Pieces that give up last when a budget must be met: the largest piece of
  // each pull the user set, and, after those, the largest of each of the two
  // blocks. (Only the largest: a pull's lesser patches join as any piece
  // does, and into a piece of their own pull freely.)
  const guard = new Float64Array(k);
  chosen.forEach((p, l) => { guard[l] = l < 2 ? 2 * KEPT : kept.has(p) && chosen.indexOf(p) === l ? KEPT : 0; });
  const lead = new Int32Array(k);
  /** The cheapest join there is, and what it costs. `anywhere` (the pass for patches too small to be pieces): one
   * may also join a patch across a seam, and one that touches nothing joins the cheapest piece there is. */
  const cheapest = (only?: (q: number) => boolean, anywhere = false): [number, number, number] | null => {
    // (Set inside `consider`: typed so the compiler does not narrow it to null.)
    let best = null as [number, number, number] | null, least = Infinity;
    lead.fill(-1);
    for (let q = 0; q < n; q++) if (alive[q] && guard[pull[q]] && (lead[pull[q]] < 0 || size[q] > size[lead[pull[q]]])) lead[pull[q]] = q;
    const cost = (q: number, r: number) => sums[q * k + pull[r]] - sums[q * k + pull[q]]
      // (Ties: the smaller piece joins.)
      + 1e-6 * size[q] + (lead[pull[q]] === q && pull[r] !== pull[q] ? guard[pull[q]] : 0)
      + (!only && users[pull[r]] && pull[q] !== pull[r] ? KEPT / 2 : 0);
    const each = (q: number, visit: (r: number) => void) => {
      const to = (r: number) => { if (r !== q && alive[r]) visit(r); };
      if (anywhere && !touching[q].size && !across?.[q].size) { for (let r = 0; r < n; r++) to(r); }
      else { for (const t of touching[q]) to(find(t)); if (anywhere && across) for (const t of across[q]) to(find(t)); }
    };
    // Two patches too small to be pieces that together make one: joined to each other, they spare the second its
    // own join, so that is taken off the price. (Otherwise the half of a hole one pull releases and the half
    // another does would each be given to a block that releases neither, one after the other.)
    let alone: Float64Array | null = null;
    if (anywhere && only) {
      alone = new Float64Array(n).fill(Infinity);
      for (let q = 0; q < n; q++) if (alive[q] && only(q)) each(q, r => { alone![q] = Math.min(alone![q], cost(q, r)); });
    }
    for (let q = 0; q < n; q++) {
      if (!alive[q] || (only && !only(q))) continue;
      each(q, r => {
        let value = cost(q, r);
        if (alone && only!(r) && size[q] + size[r] >= input.smallest && alone[r] < Infinity) value -= alone[r];
        if (value < least) { least = value; best = [q, r, value]; }
      });
    }
    return best;
  };
  // Pieces below the smallest workable size join a neighbour, whatever it costs.
  // (One with no neighbour at all, a stray few points, joins the cheapest piece anywhere: it is part of it.)
  const small = (q: number) => size[q] < input.smallest && !mine[q];
  // Pieces numbered so their colours hold from one budget to the next: the
  // largest piece of each chosen pull in the order chosen (the two blocks'
  // halves first), then the rest, largest first.
  const snapshot = (): Arrangement => {
    const roots = [...new Set(Array.from(patch, q => find(q)))];
    const lead = new Map<number, number>();
    for (const root of roots) { const held = lead.get(pull[root]); if (held === undefined || size[root] > size[held]) lead.set(pull[root], root); }
    const order = [...[...lead.entries()].sort((a, b) => a[0] - b[0]).map(entry => entry[1]),
      ...roots.filter(root => lead.get(pull[root]) !== root).sort((a, b) => size[b] - size[a] || a - b)];
    const index = new Map(order.map((root, n) => [root, n])), pulls = order.map(root => chosen[pull[root]]);
    const piece = new Uint8Array(count);
    // (Counted against all the paint, the part too small to hold included.)
    let unreleased = 0, lowDraft = 0, broken = 0;
    const painted = input.forced;
    for (let i = 0; i < count; i++) {
      const root = find(patch[i]);
      piece[i] = index.get(root)!;
      const code = input.codes[i * pullCount + chosen[pull[root]]];
      if (!releases(code)) unreleased++; else if (code === PULL.lowDraft) lowDraft++;
      if (painted && painted[i] >= 0 && painted[i] !== chosen[pull[root]]) broken++;
      else if (held && users[pull[root]] && held[i] !== pull[root] && !gift[patch[i]]) broken++;
    }
    const cut = input.cut;
    if (cut) for (let n = 0; n < cut.length; n += 2) if (piece[cut[n]] === piece[cut[n + 1]]) broken++;
    return { piece, pulls, unreleased, lowDraft, broken };
  };
  return () => {
    if (sizing) {
      const step = cheapest(small, true);
      if (step) { join(step[0], step[1]); return true; }
      // The small ones are all joined: the pieces as they stand, and then one join for each budget below.
      sizing = false;
      // (Three pieces at least: two are the two blocks, judged on their own.)
      if (pieces() <= MOST_PIECES && pieces() >= 3) record(pieces(), snapshot());
    }
    if (pieces() <= 3) return false;
    const step = cheapest();
    // (No join left but one of the two blocks into the other, as when what remains are islands closed off by
    // seams, which touch nothing: the budget is not met that way.)
    if (!step || step[2] >= 2 * KEPT) return false;
    join(step[0], step[1]);
    if (pieces() <= MOST_PIECES) record(pieces(), snapshot());
    return true;
  };
}

/** The labels for the chosen pulls, and the paint they hold: all of it. A dab away from the rest of its piece is
 * the user's too (it is kept as a part of that pull's piece, however small: see `joinDown`).
 *
 * A pull the user set has its piece where it was set and where they painted for it, and nowhere else. Of the
 * patches it wins it keeps the one nearest each place it was set (wherever that now is: a pull turned a long way
 * may hold surface far from its arrow's old place), and the points painted for it. A pull begun by painting was
 * set nowhere else: it keeps its paint alone. What else it won is labelled again without it, as if it were not
 * among the chosen there. So setting a pull changes nothing away from it: surface the other pieces release stays
 * theirs, and surface nothing else releases is left for the search, which may choose that same direction again
 * as a pull of Matrix's own (see `arrangePieces`), for a piece of Matrix's own that the user can join, turn or
 * paint as any other. */
function* labelled(input: PiecesInput, graph: Graph, chosen: number[], hold?: Hold): Generator<void, { labels: Uint8Array; forced: Int32Array | undefined; held?: Int8Array }, void> {
  const forced = input.forced;
  let labels = yield* label(input, graph, chosen, forced, undefined, hold);
  yield;
  const anchors = input.anchors, pinned = input.pinned, k = chosen.length, count = labels.length;
  if (!anchors?.length || !pinned || k <= 2) return { labels, forced };
  // (The user's pulls among the chosen, and where each was set.)
  const sets: (readonly number[])[][] = [];
  let users = 0;
  for (let l = 2; l < k; l++) {
    sets[l] = chosen.indexOf(chosen[l]) === l ? anchors.filter((at, a): at is readonly number[] => !!at && pinned[a] === chosen[l]) : [];
    if (chosen.indexOf(chosen[l]) === l && pinned.includes(chosen[l])) users |= 1 << l;
  }
  if (!users) return { labels, forced };
  // A pull is barred from the points of its own patches that it does not keep, and those are labelled again (twice
  // over at most: what one pull gives up, another of the user's set beside it may take, and keep).
  const barred = new Uint16Array(count), held = new Int8Array(count);
  for (let pass = 0; ; pass++) {
    const { patch, count: n } = patches(graph, labels), home = new Uint8Array(n);
    for (let l = 2; l < k; l++) for (const at of sets[l] ?? []) {
      let nearest = -1, least = Infinity;
      for (let i = 0; i < count; i++) {
        if (labels[i] !== l) continue;
        const x = input.points[i * 6] - at[0], y = input.points[i * 6 + 1] - at[1], z = input.points[i * 6 + 2] - at[2], d = x * x + y * y + z * z;
        if (d < least) { least = d; nearest = i; }
      }
      if (nearest >= 0) home[patch[nearest]] = 1;
    }
    let strays = false;
    held.fill(-1);
    for (let i = 0; i < count; i++) {
      const own = labels[i];
      if ((users >> own & 1) === 0) continue;
      if (home[patch[i]] || (forced && forced[i] === chosen[own])) held[i] = own; else { barred[i] |= 1 << own; strays = true; }
    }
    if (!strays || pass === 2) return { labels, forced, held };
    yield;
    labels = yield* label(input, graph, chosen, forced, barred, hold);
    yield;
  }
}

/** How many of the points `left` unreleased a pull would release, counting only groups large enough to make a
 * piece. (`mark`, -1 throughout, and `stack`, empty, are its working room, and are left as they were found.) */
function freedBy(input: PiecesInput, graph: Graph, left: number[], pull: number, mark: Int32Array, stack: number[]): number {
  const pullCount = input.pulls.length / 3;
  for (const i of left) mark[i] = releases(input.codes[i * pullCount + pull]) ? 0 : -1;
  let freed = 0;
  for (const s of left) {
    if (mark[s] !== 0) continue;
    let group = 0;
    mark[s] = 1; stack.push(s);
    while (stack.length) {
      const i = stack.pop()!; group++;
      for (let e = graph.start[i]; e < graph.start[i + 1]; e++) { const j = graph.list[e]; if (mark[j] === 0) { mark[j] = 1; stack.push(j); } }
    }
    if (group >= input.smallest) freed += group;
  }
  for (const i of left) mark[i] = -1;
  return freed;
}

/** The best arrangement found for each budget from 3 to MOST_PIECES (index
 * by budget; 0 to 2 unused: two blocks are the classifier's own): the most
 * of the user's pulls held first, then the most of their paint, then the
 * fewest unreleased points, then fewer pieces, then less low draft. */
export function arrangePieces(input: PiecesInput): (Arrangement | null)[] {
  const steps = arrangePiecesSteps(input);
  for (;;) { const step = steps.next(); if (step.done) return step.value; }
}
/** How many pulls are weighed for the next piece between two pauses. */
const SEARCH_PULLS = 16;
/** `arrangePieces` in steps: it yields wherever the work may be paused, or dropped, and returns what
 * `arrangePieces` does. A step is 30 ms of work at most at Detail: Fine (a stretch of the neighbours, a round of
 * the labelling), and most are far less (a join, a few pulls weighed). Nothing is done differently for being
 * paused.
 *
 * (The heavy loops stay in plain functions, called from here: run inside this one, which is paused and taken up
 * again, they were a tenth slower.) */
export function* arrangePiecesSteps(input: PiecesInput): Generator<void, (Arrangement | null)[], void> {
  const count = input.points.length / 6, pullCount = input.pulls.length / 3;
  const scan = neighbourScan(input.points, input.reach, input.cut);
  yield;
  for (let end = 0; end < count;) { end = Math.min(count, end + SCAN_POINTS); scan.upTo(end); yield; }
  const graph = scan.graph();
  const best: (Arrangement | null)[] = new Array(MOST_PIECES + 1).fill(null);
  const chosen = [...input.pair, ...(input.pinned ?? []).filter((p, n, all) => !input.pair.includes(p) && all.indexOf(p) === n)].slice(0, MOST_PIECES);
  // The pulls the user set come first: of two arrangements within a budget, the one holding more of them
  // (an arrangement of fewer pieces that had to give one up must not displace one with room for it).
  const wanted = chosen.slice(2), held = (a: Arrangement) => { let n = 0; for (const p of wanted) if (a.pulls.includes(p)) n++; return n; };
  const better = (a: Arrangement, b: Arrangement | null) => {
    if (!b) return true;
    const more = wanted.length ? held(a) - held(b) : 0;
    if (more) return more > 0;
    if (a.broken !== b.broken) return a.broken < b.broken;
    return a.unreleased < b.unreleased
      || (a.unreleased === b.unreleased && (a.pulls.length < b.pulls.length || (a.pulls.length === b.pulls.length && a.lowDraft < b.lowDraft)));
  };
  let hold: Hold | undefined;
  for (;;) {
    const { labels, forced, held: kept } = yield* labelled(input, graph, chosen, hold);
    // (What the user's pulls hold and release, before the search has added anything.)
    if (!hold && kept) { hold = kept.slice(); for (let i = 0; i < count; i++) if (hold[i] >= 0 && !releases(input.codes[i * pullCount + chosen[hold[i]]])) hold[i] = -1; }
    const join = joinDown(input, graph, chosen, labels, forced, (pieces, arrangement) => {
      // An arrangement of n pieces serves every budget from n up.
      for (let budget = Math.max(3, pieces); budget <= MOST_PIECES; budget++) if (better(arrangement, best[budget])) best[budget] = arrangement;
    }, kept);
    yield;
    while (join()) yield;
    yield;
    if (chosen.length >= MOST_PIECES) break;
    // The next pull: the one releasing the most of what is left unreleased,
    // counting only groups large enough to make a piece (scattered points
    // would make pieces that are joined away again).
    const left: number[] = [];
    // (Not painted surface: it is its pull's whatever else would release it, so no further pull is added for it.)
    for (let i = 0; i < count; i++) if (!releases(input.codes[i * pullCount + chosen[labels[i]]]) && !(forced && forced[i] >= 0 && forced[i] === chosen[labels[i]])) left.push(i);
    let next = -1, most = 0;
    const mark = new Int32Array(count).fill(-1), stack: number[] = [];
    for (let p = 0; p < pullCount; p++) {
      if (p % SEARCH_PULLS === SEARCH_PULLS - 1) yield;
      // (A direction the user set is theirs only where they set or painted it: for surface elsewhere that nothing
      // chosen releases, Matrix may choose the same direction once more, as its own.)
      const at = chosen.indexOf(p);
      if (at >= 0 && !(at >= 2 && at === chosen.lastIndexOf(p) && input.anchors?.some((_, n) => input.pinned?.[n] === p))) continue;
      const freed = freedBy(input, graph, left, p, mark, stack);
      if (freed > most) { most = freed; next = p; }
    }
    if (next < 0 || most < input.smallest) break;
    chosen.push(next);
  }
  return best;
}
