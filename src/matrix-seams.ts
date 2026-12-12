// Matrix stage 3, step 1: where the seam faces between pieces would stand (docs/matrix-seams.md, and section 7
// of docs/matrix-design.md for the rule). From the surface's points, each point's piece and the pieces' pulls:
// the borders between pieces, and at each place along a border a "fin": where the seam leaves the form, which
// way the parting line runs there, which way the seam face rises, and how much draft it has to spare for the two
// pieces it parts. Pure arithmetic on arrays: no page, no field, no mesh; the same in a worker and in Node.
//
// Each seam is judged where it leaves the form (`findSeams`), out along the wall (`judgeWall`), against the form
// itself (`seamsAgainstForm`), where it runs into a meeting of three pieces or more (`judgeMeetings`) and against
// the other seams' faces (`judgeCrossings`). Nothing is swept or smoothed along the line. A fault is shown,
// never mended.

/** The seam draft: five degrees (decision 2 of docs/matrix-design.md), as the sine the rule compares with. */
export const SEAM_DRAFT = Math.sin(5 * Math.PI / 180);
/** The furthest a seam face may lean from standing straight off the form: 60 degrees, which leaves the plaster
 * between the seam and the form a corner of 30 degrees, the smallest corner section 7 allows ("no thin wedge of
 * plaster chips"). A seam that would need to lie flatter than this is flagged. */
export const LEAN_MOST = 60 * Math.PI / 180;
/** The margin of a fin that could not be judged (its line could not be fitted): lower than any judged seam's. */
export const UNJUDGED = -2;
/** Why a fin is as it is (`Seams.why`).
 * - `sound`: judged, with its draft, at the form and (where the wall was judged) out along the wall.
 * - `draft`: judged where it leaves the form, and no lean gives both pieces their draft there.
 * - `few`, `crooked`, `sideless`: not judged. Too few fins of its seam near to fit the line to; fins enough, but
 *   lying on no even line or curve over any reach; or nothing to say which side is whose.
 * - `twist`: with draft at the form, but out along the wall the face between this fin and its neighbours turns
 *   until one piece has none, or the neighbours' risers close on each other and cross.
 * - `short`: with draft at the form, but its seam runs too short a way for the wall to be judged: not judged.
 * - `form`: with draft at the form, but its riser runs back into the form within the wall.
 * - `meet`: beside a meeting of three pieces or more where no one line gives every seam its draft (`judgeMeetings`).
 * - `unmet`: beside such a meeting that could not be judged; or near a sound meeting, on a seam with no sound fin
 *   far enough along for its face from the shared line to be judged out along the wall: not judged.
 * - `cross`: its face crosses another seam's face within the wall (`judgeCrossings`). */
export const SEAM = { sound: 0, draft: 1, few: 2, crooked: 3, sideless: 4, twist: 5, short: 6, form: 7, meet: 8, unmet: 9, cross: 10 } as const;
/** Floats a fin: where it leaves the form (xyz), the parting line's direction there (xyz, unit), the direction
 * the seam face rises in (xyz, unit, out of the form), and its margin: the lesser of the two pieces' draft on
 * the seam, as a sine, less the seam draft. Below zero: no lean gives both pieces their draft. */
export const FIN = 10;
/** A border of fewer fins than this is no seam: pieces that touch at a corner. */
export const SEAM_FINS = 3;
/** Points within this many spacings are neighbours here (as for the pieces themselves: matrix-pieces.ts). (The
 * check's points stand about 1.7 "spacings" apart, three spacings squared of surface to a point, so a point has
 * some four neighbours; and a border has a fin about every three spacings.) */
const REACH = 2;
/** An easy curve (a + b along + c along squared) is taken for the border over a reach only while it turns no more
 * than this from one end of the reach to the other: 30 degrees. Over more it rounds a corner off. */
const CURVE_TURN = 30 * Math.PI / 180;
/** The parting line's direction at a fin is fitted to the fins of its seam nearby: within the widest of these
 * reaches (in spacings) over which the border still runs straight, with at least so many other fins in it. A wide
 * reach evens out the scatter of the points; a narrow one follows a border that bends. */
const LINES: [reach: number, fins: number][] = [[16, 4], [12, 3], [8, 3]];
/** A border runs straight enough over a reach when its fins lie this much more spread along the fitted line than
 * across it (the ratio of the two spreads, at most). Over no reach: the fin is not judged, and shows red. */
const STRAIGHT = .12;
/** A fin's next along the seam is looked for within this many spacings, and flagged fins of one seam within this
 * of each other are one stretch. */
const LINK = 8;
/** How far out the fitted direction of the line may be, in radians: every fin is judged with its line turned
 * this far either way about the form's outward direction as well, and takes the least draft found. So doubt
 * goes red, never slate. Nine degrees: on the test surfaces (flat faces with borders at every angle, great circles
 * and small circles on a ball; points on a lattice, shaken, and scattered) the fitted direction was out by 0.6
 * degrees at the median, 2.4 for 95 in 100, 4.1 for 99 in 100 and 8.6 at the very worst (`scripts/matrix-seams.test.mjs`, "the fitted line"). */
export const LINE_DOUBT = 9 * Math.PI / 180;
/** Points whose normals turn from each other by more than this are on the far side of a thin wall, not
 * neighbours (as matrix-removal.ts `FAR_SIDE`: looser than the -0.3 of the pieces' own neighbours, so that the
 * two faces of a keen edge, down to some 45 degrees, are still beside each other and a border along the edge is found). */
const FAR_SIDE = -.7;

type Vec = [number, number, number];
const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The seam's lean at one place (the local rule of section 7).
 * - `t`: the parting line's direction (unit);
 * - `out`: the form's outward normal there;
 * - `across`: a direction across the border, from piece B's side to piece A's;
 * - `a`, `b`: the two pieces' pulls (unit).
 *
 * The seam's normal `n` points from B into A and is square to `t`; of all such it is the one that gives the
 * lesser of the two drafts (`n·a` for A, `-n·b` for B) the most, among the leans whose face still rises out of
 * the form (`r`, square to both `t` and `n`, within `LEAN_MOST` of straight off the surface). `margin` is that
 * lesser draft less the seam draft; `lean` the angle (radians) the face stands from straight off the form,
 * positive where it leans over piece B. Found exactly, not by trying angles: the best is where one piece's
 * draft is at its most, where the two are equal, or at the furthest lean. */
export function seamLean(t: ArrayLike<number>, out: ArrayLike<number>, across: ArrayLike<number>, a: ArrayLike<number>, b: ArrayLike<number>):
  { n: Vec; r: Vec; margin: number; lean: number } {
  // The plane square to the parting line: `u` across the border (B to A), `v` out of the form.
  const ut = dot(across, t), u: Vec = [across[0] - ut * t[0], across[1] - ut * t[1], across[2] - ut * t[2]];
  const ul = Math.hypot(u[0], u[1], u[2]);
  const none = { n: [0, 0, 0] as Vec, r: [out[0], out[1], out[2]] as Vec, margin: -1 - SEAM_DRAFT, lean: 0 };
  if (!(ul > 1e-9)) return none;
  u[0] /= ul; u[1] /= ul; u[2] /= ul;
  const vt = dot(out, t), vu = dot(out, u), v: Vec = [out[0] - vt * t[0] - vu * u[0], out[1] - vt * t[1] - vu * u[1], out[2] - vt * t[2] - vu * u[2]];
  const vl = Math.hypot(v[0], v[1], v[2]);
  if (!(vl > 1e-9)) return none;
  v[0] /= vl; v[1] /= vl; v[2] /= vl;
  // In that plane: A's draft is ax cos θ + ay sin θ, B's is bx cos θ + by sin θ, for a seam normal turned θ from `u` towards `v`.
  const ax = dot(a, u), ay = dot(a, v), bx = -dot(b, u), by = -dot(b, v);
  const least = (angle: number) => Math.min(ax * Math.cos(angle) + ay * Math.sin(angle), bx * Math.cos(angle) + by * Math.sin(angle));
  const equal = Math.atan2(-(ax - bx), ay - by);
  let best = -LEAN_MOST, most = least(best);
  for (const candidate of [LEAN_MOST, 0, Math.atan2(ay, ax), Math.atan2(by, bx), equal, equal + Math.PI, equal - Math.PI]) {
    if (!(candidate > -LEAN_MOST && candidate <= LEAN_MOST)) continue;
    const value = least(candidate);
    if (value > most + 1e-12) { most = value; best = candidate; }
  }
  const c = Math.cos(best), s = Math.sin(best);
  return { n: [c * u[0] + s * v[0], c * u[1] + s * v[1], c * u[2] + s * v[2]], r: [c * v[0] - s * u[0], c * v[1] - s * u[1], c * v[2] - s * u[2]], margin: most - SEAM_DRAFT, lean: best };
}

/** The seams of one arrangement of pieces. */
export type Seams = {
  /** The fins, `FIN` floats each (see `FIN`), in the order of the surface's points. */
  fins: Float32Array;
  /** For each fin, the two pieces it parts: A (the lower number) and B, a byte each. */
  of: Uint8Array;
  /** For each fin, why it is as it is (`SEAM`): sound; judged and without draft where it leaves the form; not
   * judged, for one of three reasons; or sound at the form and failing further out along the wall. */
  why: Uint8Array;
  /** For each fin, the next fin along its seam (the nearest one onward along the parting line, within a few
   * spacings), or -1 where the seam ends or breaks: the ribbon is drawn from each fin to its next. */
  next: Int32Array;
  /** For each fin that is sound, two numbers that say how much draft its face has to spare, out to the wall
   * (`judgeWall`): the least the face's normal has along either piece's pull (for A, `n·a`; for B, `-n·b`) at
   * any height and with the line's doubt, where the seam's draft asks `SEAM_DRAFT`; and how far the face has
   * narrowed at its narrowest (the way from riser to riser there, as a part of what it is at the form; 1 where
   * it does not narrow). For a fin that is not sound, or whose sides close: -1 and 0. What the joggle is laid by. */
  spare?: Float32Array;
  /** The joggle's waves (`layJoggle`): for each fin, how far the waved face stands from the plain one there, as
   * a part of half the waves' height (-1 to 1); 0 where the seam is plain. */
  wave?: Float32Array;
  /** With the joggle laid: the sizes asked leave no room for waves on any seam (the land and the waves' run in
   * together are as wide as the wall or wider), so every seam is plain for that reason alone. */
  unfit?: boolean;
  /** The seams: each a pair of pieces that share a border, lower number first, with how many fins stand along
   * it, how many stretches of it have no draft (connected runs of flagged fins, at least one of them judged and
   * found without), and how many stretches could not be judged at all (runs of fins none of whose lines could
   * be fitted: both show red). In order of the pieces. Last, once the joggle is laid: how many stretches of it
   * carry waves. */
  pairs: [a: number, b: number, fins: number, stretches: number, unjudged?: number, waved?: number][];
  /** The borders too short to judge: pairs of pieces that touch along fewer than `SEAM_FINS` fins (a corner, or
   * an island of a point or two), lower number first. They have no fins and no ribbon; the line says how many. */
  short: [a: number, b: number][];
  /** Where three pieces or more meet, and how each meeting was judged (`judgeMeetings`). With the wall judged only. */
  meetings?: Meeting[];
  /** For each fin, 1 where it stands nearer a sound meeting than the fin the meeting's face runs to along its
   * seam: there the seam's face is the one from the meeting's shared line, so the fin carries no wave. */
  zone?: Uint8Array;
  /** The seams whose faces cross within the wall (`judgeCrossings`): two seams each time, as their pieces
   * (lower number first; the lower seam first). The same seam twice where it crosses itself. */
  crossings?: [a: number, b: number, c: number, d: number][];
};

/** Why a seam (the pair `a`, `b`) is without draft, where it is: `SEAM.draft` if any of its fins has none where it
 * leaves the form; else `SEAM.twist` if any loses it further out along the wall; else `SEAM.form` if a ribbon
 * runs back into the form; else `SEAM.meet` if it is red only beside a meeting of three pieces that has no
 * draft; else `SEAM.cross` if only where it crosses another seam; `SEAM.sound` if no fin of it was judged and
 * found wanting. (Seams made without a reason for each fin are taken as without draft at the form.) */
export function seamFault(seams: Seams, a: number, b: number): number {
  // (The graver first: each fault takes the place of those after it.)
  const order: number[] = [SEAM.draft, SEAM.twist, SEAM.form, SEAM.meet, SEAM.cross, SEAM.sound];
  let found = order.length - 1;
  for (let n = 0; n < seams.fins.length / FIN; n++) {
    if (seams.of[n * 2] !== a || seams.of[n * 2 + 1] !== b || !(seams.fins[n * FIN + 9] < 0) || seams.fins[n * FIN + 9] === UNJUDGED) continue;
    const at = order.indexOf(seams.why?.[n] ?? SEAM.draft);
    found = Math.min(found, at < 0 || at === order.length - 1 ? 0 : at);
  }
  return order[found];
}

/** How many seams, how many stretches without draft, how many stretches that could not be judged, and how many
 * short borders were not judged: of the whole arrangement, or of one piece's seams. */
export function seamCounts(seams: Seams, piece = -1): { seams: number; stretches: number; unjudged: number; short: number; joggled?: number; unfit?: boolean; meetings?: number; unmet?: number; crossings?: number } {
  const own = (pair: ArrayLike<number | undefined>) => piece < 0 || pair[0] === piece || pair[1] === piece, mine = seams.pairs.filter(own);
  // (Where three pieces meet: those without draft, and those not judged. And the pairs of seams that cross.)
  const met = (state: number) => (seams.meetings ?? []).filter(meeting => meeting.state === state && (piece < 0 || meeting.pieces.includes(piece))).length;
  const meetings = met(MEET.draft), unmet = met(MEET.unjudged), crossings = (seams.crossings ?? []).filter(([a, b, c, d]) => piece < 0 || a === piece || b === piece || c === piece || d === piece).length;
  return { seams: mine.length, stretches: mine.reduce((sum, pair) => sum + pair[3], 0), unjudged: mine.reduce((sum, pair) => sum + (pair[4] ?? 0), 0), short: (seams.short ?? []).filter(own).length,
    // (Once the joggle is laid: how many of the seams carry waves somewhere along them.)
    ...(seams.wave ? { joggled: mine.filter(pair => (pair[5] ?? 0) > 0).length } : {}), ...(seams.unfit ? { unfit: true } : {}),
    ...(meetings ? { meetings } : {}), ...(unmet ? { unmet } : {}), ...(crossings ? { crossings } : {}) };
}

/** The count, in the Matrix line's words: "3 seams, 2 stretches without draft", "1 seam, all with draft", "no seams".
 * Whatever could not be judged is said, and then it is never "all with draft" or a bare "no seams": "2 seams, no
 * stretch found without draft, 1 stretch not judged, 1 short border not judged"; "no seams judged, 1 short
 * border not judged". `own`: said of one piece's seams ("2 seams round it, all with draft"). With the joggle
 * laid (`joggled`), how the seams register comes second: "3 seams, 2 with a joggle, 1 plain, all with draft";
 * "2 seams, each with a joggle, …"; "3 seams, all plain, …"; "1 seam with a joggle, …"; "1 seam, plain, …".
 * Where the sizes asked leave no room for waves (`unfit`): "… all plain (the land and the first wave do not fit
 * in the wall), …". Last, where three pieces meet and where seams cross: "…, 1 meeting without draft, 1 meeting
 * not judged, 1 crossing in the wall" (and with any of those it is never "all with draft"). */
export function seamsSaid(counts: { seams: number; stretches: number; unjudged?: number; short?: number; joggled?: number; unfit?: boolean; meetings?: number; unmet?: number; crossings?: number }, own = false): string {
  const short = counts.short ? `${counts.short} short border${counts.short === 1 ? '' : 's'} not judged` : '', round = own ? ' round it' : '';
  const some = (count: number | undefined, one: string, many: string) => count ? `${count} ${count === 1 ? one : many}` : '';
  const met = [some(counts.meetings, 'meeting without draft', 'meetings without draft'), some(counts.unmet, 'meeting not judged', 'meetings not judged'), some(counts.crossings, 'crossing in the wall', 'crossings in the wall')].filter(Boolean).join(', ');
  if (!counts.seams) return [short ? `no seams judged${round}, ${short}` : met ? `no seams judged${round}` : `no seams${round}`, met].filter(Boolean).join(', ');
  const unjudged = counts.unjudged ? `${counts.unjudged} stretch${counts.unjudged === 1 ? '' : 'es'} not judged` : '';
  const draft = counts.stretches ? `${counts.stretches} stretch${counts.stretches === 1 ? '' : 'es'} without draft` : unjudged || short || met ? 'no stretch found without draft' : 'all with draft';
  // How the seams register, once the joggle is laid. (Of one seam it is said with it: "1 seam with a joggle".)
  const waved = counts.joggled, many = counts.seams > 1;
  // (Plain because the sizes asked leave no room for waves: said, so that it is not taken for want of draft.)
  const why = counts.unfit ? ' (the land and the first wave do not fit in the wall)' : '';
  const joggle = waved === undefined ? '' : many ? (waved === counts.seams ? 'each with a joggle' : !waved ? `all plain${why}` : `${waved} with a joggle, ${counts.seams - waved} plain`) : waved ? 'with a joggle' : `plain${why}`;
  const first = `${counts.seams} seam${many ? 's' : ''}${round}${joggle && !many && waved && !own ? ` ${joggle}` : ''}`;
  return [first, first.endsWith(joggle) && joggle && !many ? '' : joggle, draft, unjudged, short, met].filter(Boolean).join(', ');
}

/** The surface's points as the seams are found from them: each point's neighbours (within two spacings, and not
 * the far side of a thin wall), found once for a surface and used for every arrangement of it.
 * `points`: position and unit outward normal, six floats each. */
export function seamSurface(points: Float32Array, spacing: number) {
  const count = points.length / 6, reach = spacing * REACH, reach2 = reach * reach, inverse = 1 / reach;
  // The points by the cell each stands in (a hash of the cell, chained; a cell's points are told from others' by their place).
  let size = 64;
  while (size < count * 2) size *= 2;
  const head = new Int32Array(size).fill(-1), next = new Int32Array(count), cells = new Int32Array(count * 3);
  const slot = (x: number, y: number, z: number) => (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & (size - 1);
  // (From the last point to the first, so each chain runs in the points' order.)
  for (let i = count - 1; i >= 0; i--) {
    const x = cells[i * 3] = Math.floor(points[i * 6] * inverse), y = cells[i * 3 + 1] = Math.floor(points[i * 6 + 1] * inverse), z = cells[i * 3 + 2] = Math.floor(points[i * 6 + 2] * inverse);
    const h = slot(x, y, z);
    next[i] = head[h]; head[h] = i;
  }
  const start = new Int32Array(count + 1);
  let list = new Int32Array(Math.max(64, count * 16)), filled = 0;
  for (let i = 0; i < count; i++) {
    start[i] = filled;
    const o = i * 6, cx = cells[i * 3], cy = cells[i * 3 + 1], cz = cells[i * 3 + 2];
    for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const x = cx + dx, y = cy + dy, z = cz + dz;
      for (let j = head[slot(x, y, z)]; j >= 0; j = next[j]) {
        if (j === i || cells[j * 3] !== x || cells[j * 3 + 1] !== y || cells[j * 3 + 2] !== z) continue;
        const p = j * 6, ex = points[p] - points[o], ey = points[p + 1] - points[o + 1], ez = points[p + 2] - points[o + 2];
        if (ex * ex + ey * ey + ez * ez > reach2) continue;
        if (points[o + 3] * points[p + 3] + points[o + 4] * points[p + 4] + points[o + 5] * points[p + 5] < FAR_SIDE) continue;
        if (filled === list.length) { const more = new Int32Array(list.length * 2); more.set(list); list = more; }
        list[filled++] = j;
      }
    }
  }
  start[count] = filled;
  return { points, spacing, count, start, list: list.subarray(0, filled) };
}
export type SeamSurface = ReturnType<typeof seamSurface>;

/** The seams of one arrangement: `piece` each point's piece (a whole number from 0), `pulls` each piece's pull
 * (xyz each, unit). The same answer for the same points, pieces and pulls, always.
 *
 * A fin stands where two points of different pieces are each the other's nearest across the border (so a border
 * has about one fin a spacing or two, and a point two rows back gives none). There:
 * - the place is midway between the two points;
 * - the form's outward direction is the average of the normals nearby (both pieces' points within reach of either);
 * - the parting line's direction is fitted to the border's own fins nearby (the same two pieces', on the same side of the form,
 *   over the widest of `LINES`' reaches in which the border runs straight): the direction they are most spread along, in the surface;
 * - which side is A's is told from the middle of A's points nearby and the middle of B's;
 * - the lean is `seamLean`'s, and the draft claimed is the least found with the line as fitted and turned up
 *   to `LINE_DOUBT` either way: the fit is only so good, and a seam must not be passed on the strength of it.
 * A fin with too few others of its seam nearby (a short border, a lone end), or on a border that bends too
 * tightly for any reach, is not judged: it is flagged. (The points lie scattered, about a spacing apart: two points alone, or the few round them, give the
 * border's direction to 25 degrees or so, which is no use for a rule that turns on 5.) */
export function findSeams(surface: SeamSurface, piece: ArrayLike<number>, pulls: ArrayLike<number>, wall = 0): Seams {
  const { points, spacing, count, start, list } = surface;
  // Each point's nearest neighbour of another piece (the first found of those equally near), or -1.
  const other = new Int32Array(count).fill(-1);
  for (let i = 0; i < count; i++) {
    const o = i * 6, mine = piece[i];
    let least = Infinity;
    for (let e = start[i]; e < start[i + 1]; e++) {
      const j = list[e];
      if (piece[j] === mine) continue;
      const p = j * 6, d = (points[p] - points[o]) ** 2 + (points[p + 1] - points[o + 1]) ** 2 + (points[p + 2] - points[o + 2]) ** 2;
      if (d < least) { least = d; other[i] = j; }
    }
  }
  // The places: where it is (xyz), the form's outward direction (xyz) and the way across from B to A (xyz, not yet laid in the surface); and the pair.
  const RAW = 9, raw: number[] = [], whose: number[] = [], seen = new Int32Array(count).fill(-1), tally = new Map<number, number>();
  for (let i = 0; i < count; i++) {
    const j = other[i];
    if (j < i || other[j] !== i) continue;
    // A the lower-numbered piece, with its point `ia`; B the other, with `ib`.
    const A = Math.min(piece[i], piece[j]), B = Math.max(piece[i], piece[j]), ia = piece[i] === A ? i : j, ib = ia === i ? j : i;
    let ax = 0, ay = 0, az = 0, an = 0, bx = 0, by = 0, bz = 0, bn = 0, nx = 0, ny = 0, nz = 0;
    const take = (k: number) => {
      if (seen[k] === i) return;
      seen[k] = i;
      const q = k * 6, its = piece[k];
      if (its === A) { ax += points[q]; ay += points[q + 1]; az += points[q + 2]; an++; }
      else if (its === B) { bx += points[q]; by += points[q + 1]; bz += points[q + 2]; bn++; }
      else return;
      nx += points[q + 3]; ny += points[q + 4]; nz += points[q + 5];
    };
    take(ia); take(ib);
    for (let e = start[ia]; e < start[ia + 1]; e++) take(list[e]);
    for (let e = start[ib]; e < start[ib + 1]; e++) take(list[e]);
    const nl = Math.hypot(nx, ny, nz), pa = ia * 6, pb = ib * 6;
    if (nl > 1e-9) raw.push((points[pa] + points[pb]) / 2, (points[pa + 1] + points[pb + 1]) / 2, (points[pa + 2] + points[pb + 2]) / 2, nx / nl, ny / nl, nz / nl);
    else raw.push((points[pa] + points[pb]) / 2, (points[pa + 1] + points[pb + 1]) / 2, (points[pa + 2] + points[pb + 2]) / 2, points[pa + 3], points[pa + 4], points[pa + 5]);
    raw.push(ax / an - bx / bn, ay / an - by / bn, az / an - bz / bn);
    whose.push(A, B);
    const key = A * 256 + B; tally.set(key, (tally.get(key) ?? 0) + 1);
  }
  // The seams: the pairs of pieces with fins enough between them; the fins of the rest are dropped.
  const kept: number[] = [];
  for (let f = 0; f < whose.length / 2; f++) if (tally.get(whose[f * 2] * 256 + whose[f * 2 + 1])! >= SEAM_FINS) kept.push(f);
  const total = kept.length, result: Seams = { fins: new Float32Array(total * FIN), of: new Uint8Array(total * 2), why: new Uint8Array(total).fill(SEAM.sideless), next: new Int32Array(total).fill(-1), pairs: [], short: [] };
  // The kept fins by the cell each stands in, a seam at a time: for the line's direction, and for the stretches.
  const size = LINES[0][0] * spacing, link = LINK * spacing, cellsOf = new Map<string, number[]>(), cellAt = (n: number, k: number) => Math.floor(raw[kept[n] * RAW + k] / size);
  for (let n = 0; n < total; n++) {
    result.of[n * 2] = whose[kept[n] * 2]; result.of[n * 2 + 1] = whose[kept[n] * 2 + 1];
    const key = `${result.of[n * 2] * 256 + result.of[n * 2 + 1]}:${cellAt(n, 0)}:${cellAt(n, 1)}:${cellAt(n, 2)}`, here = cellsOf.get(key);
    if (here) here.push(n); else cellsOf.set(key, [n]);
  }
  /** Calls `each` with every other fin of the same seam within `reach` (at most a cell's side) of fin `n` and on the same side of the form, in a fixed order, and how far it is (squared). */
  const near = (n: number, reach: number, each: (m: number, d2: number) => void) => {
    const o = kept[n] * RAW, pair = result.of[n * 2] * 256 + result.of[n * 2 + 1], x = cellAt(n, 0), y = cellAt(n, 1), z = cellAt(n, 2), reach2 = reach * reach;
    for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      for (const m of cellsOf.get(`${pair}:${x + dx}:${y + dy}:${z + dz}`) ?? []) {
        if (m === n) continue;
        const q = kept[m] * RAW, d2 = (raw[q] - raw[o]) ** 2 + (raw[q + 1] - raw[o + 1]) ** 2 + (raw[q + 2] - raw[o + 2]) ** 2;
        // (Not a fin of the same two pieces' other border, on the far side of a thin part: the form faces the other way there.)
        if (d2 <= reach2 && raw[q + 3] * raw[o + 3] + raw[q + 4] * raw[o + 4] + raw[q + 5] * raw[o + 5] > 0) each(m, d2);
      }
    }
  };
  const us: number[] = [], vs: number[] = [], ds: number[] = [];
  for (let n = 0; n < total; n++) {
    const o = kept[n] * RAW, f = n * FIN, A = result.of[n * 2], B = result.of[n * 2 + 1], out: Vec = [raw[o + 3], raw[o + 4], raw[o + 5]];
    result.fins[f] = raw[o]; result.fins[f + 1] = raw[o + 1]; result.fins[f + 2] = raw[o + 2];
    result.fins[f + 6] = out[0]; result.fins[f + 7] = out[1]; result.fins[f + 8] = out[2]; result.fins[f + 9] = UNJUDGED;
    /** A direction laid in the surface here, at unit length; null if it has next to none there. */
    const laid = (x: number, y: number, z: number): Vec | null => {
      const along = x * out[0] + y * out[1] + z * out[2], g: Vec = [x - along * out[0], y - along * out[1], z - along * out[2]], l = Math.hypot(g[0], g[1], g[2]);
      return l > spacing * 1e-3 ? [g[0] / l, g[1] / l, g[2] / l] : null;
    };
    // The way across, from B's side to A's, by the points round the place (good for the side; poor for the direction).
    const rough = laid(raw[o + 6], raw[o + 7], raw[o + 8]);
    // (Nothing to say which side is whose: no draft claimed, and a fin of no width.)
    if (!rough) continue;
    // Two directions in the surface here, square to each other.
    const e1 = rough, e2: Vec = [out[1] * e1[2] - out[2] * e1[1], out[2] * e1[0] - out[0] * e1[2], out[0] * e1[1] - out[1] * e1[0]];
    // The line's direction: a line fitted to this fin and the others of its seam nearby, laid in the surface
    // (the direction they are most spread along, about their middle), over the widest reach the border runs straight in.
    us.length = 0; vs.length = 0; ds.length = 0;
    near(n, size, (m, d2) => { const k = kept[m] * RAW, x = raw[k] - raw[o], y = raw[k + 1] - raw[o + 1], z = raw[k + 2] - raw[o + 2]; us.push(x * e1[0] + y * e1[1] + z * e1[2]); vs.push(x * e2[0] + y * e2[1] + z * e2[2]); ds.push(d2); });
    let fitted = false, turn = Math.PI / 2, enough = false, du = 0, dv = 0;
    for (const [reach, least] of LINES) {
      const within = (reach * spacing) ** 2;
      let others = 0, mx = 0, my = 0;
      for (let k = 0; k < ds.length; k++) if (ds[k] <= within) { others++; mx += us[k]; my += vs[k]; }
      if (others < least) continue;
      enough = true;
      mx /= others + 1; my /= others + 1;
      let sxx = mx * mx, sxy = mx * my, syy = my * my;
      for (let k = 0; k < ds.length; k++) if (ds[k] <= within) { const u = us[k] - mx, v = vs[k] - my; sxx += u * u; sxy += u * v; syy += v * v; }
      // The way the fins are most spread along; then, along that, a curve through them (a border bends): how far
      // each lies to the side, as a + b along + c along squared, by least squares. This fin is at along = 0.
      const axis = .5 * Math.atan2(2 * sxy, sxx - syy), ca = Math.cos(axis), sa = Math.sin(axis);
      let s1 = 0, s2 = 0, s3 = 0, s4 = 0, t0 = 0, t1 = 0, t2 = 0, before = 0, after = 0;
      for (let k = 0; k < ds.length; k++) if (ds[k] <= within) { const u = us[k] * ca + vs[k] * sa, v = vs[k] * ca - us[k] * sa, uu = u * u; s1 += u; s2 += uu; s3 += uu * u; s4 += uu * uu; t0 += v; t1 += u * v; t2 += uu * v; if (u < 0) before++; else after++; }
      const count = others + 1;
      if (before < 3 || after < 3) {
        // At a border's end, with the others all but to one side: a curve would be carried on past its fins, and
        // swings. A straight line there, if the fins lie straight enough for one.
        const sum = sxx + syy, apart = Math.sqrt((sxx - syy) ** 2 + 4 * sxy * sxy);
        if (!(sum > 0) || Math.sqrt(Math.max(0, sum - apart) / (sum + apart)) > STRAIGHT) continue;
        // (And where the fin belongs: on that line, not half a spacing to one side of it by the scatter of its two points.)
        { const off = mx * sa - my * ca; du = off * sa; dv = -off * ca; }
        fitted = true; turn = axis;
        break;
      }
      const det = count * (s2 * s4 - s3 * s3) - s1 * (s1 * s4 - s3 * s2) + s2 * (s1 * s3 - s2 * s2);
      if (!(Math.abs(det) > 1e-9 * count * s2 * s4)) continue;
      const a0 = (t0 * (s2 * s4 - s3 * s3) - s1 * (t1 * s4 - s3 * t2) + s2 * (t1 * s3 - s2 * t2)) / det;
      const b0 = (count * (t1 * s4 - t2 * s3) - t0 * (s1 * s4 - s3 * s2) + s2 * (s1 * t2 - s2 * t1)) / det;
      const c0 = (count * (s2 * t2 - s3 * t1) - s1 * (s1 * t2 - s2 * t1) + t0 * (s1 * s3 - s2 * s2)) / det;
      // How well the curve holds them: what is left to the side of it, against how far they reach along.
      let left = a0 * a0;
      for (let k = 0; k < ds.length; k++) if (ds[k] <= within) { const u = us[k] * ca + vs[k] * sa, v = vs[k] * ca - us[k] * sa, off = v - a0 - b0 * u - c0 * u * u; left += off * off; }
      // (How far the curve turns from one end of the reach to the other. An easy curve stands for a border only
      // while it turns little: over a quarter turn it rounds the corner off, and the line it gives at this fin
      // is the corner's average, not the border's own. Then a narrower reach, or a circle.)
      let first = Infinity, last = -Infinity;
      for (let k = 0; k < ds.length; k++) if (ds[k] <= within) { const u = us[k] * ca + vs[k] * sa; if (u < first) first = u; if (u > last) last = u; }
      const turns = Math.abs(Math.atan(b0 + 2 * c0 * Math.max(0, last)) - Math.atan(b0 + 2 * c0 * Math.min(0, first)));
      if (turns <= CURVE_TURN && Math.sqrt(left / count) <= STRAIGHT * Math.sqrt(s2 / count - (s1 / count) ** 2)) { fitted = true; turn = axis + Math.atan(b0); du = -a0 * sa; dv = a0 * ca; break; }
      // A border that turns too far over this reach for such a curve (round a hole's rim, say): a circle through
      // the fins, which holds a border of one even bend however far round it goes. The line at this fin is then
      // square to the way to the circle's middle. (By least squares: x² + y² + D x + E y + F = 0.)
      let xx = 0, xy = 0, yy = 0, sx = 0, sy = 0, xz = 0, yz = 0, zz = 0;
      for (let k = 0; k < ds.length; k++) if (ds[k] <= within) { const x = us[k], y = vs[k], z = x * x + y * y; xx += x * x; xy += x * y; yy += y * y; sx += x; sy += y; xz += x * z; yz += y * z; zz += z; }
      const round = xx * (yy * count - sy * sy) - xy * (xy * count - sy * sx) + sx * (xy * sy - yy * sx);
      if (!(Math.abs(round) > 1e-9 * count * xx * yy)) continue;
      const D = (-xz * (yy * count - sy * sy) + xy * (yz * count - sy * zz) - sx * (yz * sy - yy * zz)) / round;
      const E = (xx * (-yz * count + sy * zz) + xz * (xy * count - sy * sx) + sx * (-xy * zz + yz * sx)) / round;
      const F = (xx * (-yy * zz + yz * sy) - xy * (-xy * zz + yz * sx) - xz * (xy * sy - yy * sx)) / round;
      const cx = -D / 2, cy = -E / 2, radius2 = cx * cx + cy * cy - F;
      // (A circle no bigger than the reach itself is no border's bend: the fins lie in a clump.)
      if (!(radius2 > (reach * spacing / 2) ** 2)) continue;
      const radius = Math.sqrt(radius2);
      let off2 = (Math.hypot(cx, cy) - radius) ** 2;
      for (let k = 0; k < ds.length; k++) if (ds[k] <= within) off2 += (Math.hypot(us[k] - cx, vs[k] - cy) - radius) ** 2;
      if (Math.sqrt(off2 / count) > STRAIGHT * Math.sqrt(s2 / count - (s1 / count) ** 2)) continue;
      { const from = Math.hypot(cx, cy), part = from > 0 ? 1 - radius / from : 0; du = cx * part; dv = cy * part; }
      fitted = true; turn = Math.atan2(cx, -cy);
      break;
    }
    // Along the line, and square to it in the surface towards A's side. (Not fitted: the points' own word for it, to draw the fin by.)
    const tx = Math.cos(turn), ty = Math.sin(turn);
    const along: Vec = [tx * e1[0] + ty * e2[0], tx * e1[1] + ty * e2[1], tx * e1[2] + ty * e2[2]];
    let across: Vec = [along[1] * out[2] - along[2] * out[1], along[2] * out[0] - along[0] * out[2], along[0] * out[1] - along[1] * out[0]];
    if (dot(across, rough) < 0) across = [-across[0], -across[1], -across[2]];
    const line: Vec = [out[1] * across[2] - out[2] * across[1], out[2] * across[0] - out[0] * across[2], out[0] * across[1] - out[1] * across[0]];
    const a: Vec = [pulls[A * 3], pulls[A * 3 + 1], pulls[A * 3 + 2]], b: Vec = [pulls[B * 3], pulls[B * 3 + 1], pulls[B * 3 + 2]];
    // The fin is set on the fitted line (never by more than a spacing): the faces between fins are then the
    // seam's, not the scatter's.
    if (fitted) {
      const far = Math.hypot(du, dv), part = far > spacing ? spacing / far : 1;
      for (let k = 0; k < 3; k++) result.fins[f + k] += part * (du * e1[k] + dv * e2[k]);
    }
    const lean = seamLean(line, out, across, a, b);
    // The draft claimed: the least over the line as fitted and turned either way by what the fit may be out.
    let margin = lean.margin;
    // (Not fitted: not judged. Less than no draft at all, so that it can be told from a seam judged and found wanting.)
    if (!fitted) margin = UNJUDGED;
    else for (const part of [-1, -.5, .5, 1]) {
      const c = Math.cos(part * LINE_DOUBT), d = Math.sin(part * LINE_DOUBT);
      const g: Vec = [c * across[0] + d * line[0], c * across[1] + d * line[1], c * across[2] + d * line[2]];
      margin = Math.min(margin, seamLean([out[1] * g[2] - out[2] * g[1], out[2] * g[0] - out[0] * g[2], out[0] * g[1] - out[1] * g[0]], out, g, a, b).margin);
    }
    result.fins[f + 3] = line[0]; result.fins[f + 4] = line[1]; result.fins[f + 5] = line[2];
    result.fins[f + 6] = lean.r[0]; result.fins[f + 7] = lean.r[1]; result.fins[f + 8] = lean.r[2]; result.fins[f + 9] = margin;
    result.why[n] = !fitted ? enough ? SEAM.crooked : SEAM.few : margin < 0 ? SEAM.draft : SEAM.sound;
  }
  // Each fin's next along its seam: the nearest of its seam's fins that lies onward along the line (the line's
  // direction keeps one sense all along a border: A's side is always to the same hand).
  for (let n = 0; n < total; n++) {
    const f = n * FIN, tx = result.fins[f + 3], ty = result.fins[f + 4], tz = result.fins[f + 5];
    let least = Infinity;
    near(n, link, (m, d2) => {
      const q = m * FIN, along = (result.fins[q] - result.fins[f]) * tx + (result.fins[q + 1] - result.fins[f + 1]) * ty + (result.fins[q + 2] - result.fins[f + 2]) * tz;
      if (along * along >= d2 * .25 && along > 0 && d2 < least) { least = d2; result.next[n] = m; }
    });
  }
  for (const key of [...tally.keys()].sort((p, q) => p - q)) if (tally.get(key)! < SEAM_FINS) result.short.push([key >> 8, key & 255]);
  if (wall > 0) { judgeWall(result, pulls, wall, spacing); judgeMeetings(result, surface, piece, pulls, wall); judgeCrossings(result, wall, spacing); }
  countSeams(result, spacing);
  return result;
}

/** How far along its seam, to either side, a fin looks for how the seam's rise changes: this many spacings, or
 * half the wall where that is more; but no further than the line keeps within `WALL_TURN` of the fin's own, nor
 * round a closed border back to where it began. The rise of two neighbouring fins differs by the scatter of the
 * points as much as by any true turn of the seam, and out at the wall that difference is carried a long way: over
 * a longer run the scatter evens out. A run of less than `WALL_LEAST` spacings in all cannot tell: not judged. */
const WALL_RUN = 8, WALL_LEAST = 6;
/** The run stops where the parting line has turned this far from the fin's own (its cosine: 30 degrees). Beyond
 * that the far fin's rise says nothing of the face at this one: round a ring it comes back the same. */
const WALL_TURN = Math.cos(30 * Math.PI / 180);
/** The faces between a fin and the fins this many links on along the seam are judged too, as they stand. */
const WALL_LINKS = [1, 2, 4];
/** Where the seam is not flat and the line turns more than this (its cosine: 15 degrees) between a fin and the fin
 * two links on, the wall is not judged: the lean changes faster there than fins a few spacings apart can follow. */
const WALL_SHARP = Math.cos(15 * Math.PI / 180);
/** A chord between two fins is taken for the border's direction between them only if it is at least this many spacings long. */
const WALL_CHORD = .75;
/** The heights along the wall the face is judged at: this many, evenly, out to the wall. */
const WALL_HEIGHTS = 4;
/** A change of bend in the border: the line's direction `JOIN_LINKS` links back and as many on, taken together.
 * Along a straight or an even curve the two lean as far to either side of the direction here, and together lie
 * along it; where a straight runs into a curve they are left leaning to one side, by the curve's turn over
 * those links. More than `JOIN_BEND` to one side (radians: 4 degrees) is a change of bend. The line fitted over
 * several spacings rounds such a join off (it is 9 to 12 degrees out there for corners of 12 to 21 spacings'
 * radius), and with it the lean: the fins' rise then changes evenly across the join, at the mean of the two
 * sides' rates, where in truth it changes not at all on one side and at up to twice that mean on the other. So
 * the change of rise is judged at `JOIN_MORE` times what the fins show there. */
const JOIN_LINKS = 4, JOIN_BEND = 4 * Math.PI / 180, JOIN_MORE = 2;
/** Two fins' faces are one flat face when their normals are within ten degrees of each other (this cosine). */
const FLAT = Math.cos(10 * Math.PI / 180);
/** Two faces of one seam met twice are one flat face only where each one's corners lie within this many spacings of the other's plane (`judgeCrossings`). */
const FLAT_OFF = 1;

/** Each seam judged out along its ribbon, not only where it leaves the form (docs/matrix-design.md, section 7,
 * "Curved parting lines"). The ribbon is the face swept by the fins' risers from the parting line out to `wall`.
 * Two looks at each fin that is sound at the form, and the least draft either finds:
 * - **The run.** `h` out along the riser, the face holds the riser and the way the neighbouring risers lie: the
 *   parting line's direction and `h` times how the rise changes along the seam, taken over a run of the seam
 *   (`WALL_RUN`). Its normal is judged against the two pulls as at the form: the same draft, and the same doubt
 *   in the line's direction (`LINE_DOUBT`).
 * - **The faces as they stand.** The ruled face between this fin's riser and the riser of the fin one, two and
 *   four links on: from one riser to the other at each height, its normal at either end. A change of lean over
 *   a few fins (a rounded corner) shows here, where the run would even it out. Judged with the same doubt: these
 *   are the very faces the ribbon is drawn with, and a fin's place is only as good as the points' scatter.
 * Where the rise turns about the line (the seam twists), a face's normal turns with it, and one piece loses its
 * draft. Where the risers close on each other (a seam leaning into the hollow of a curved border), they meet and
 * cross within the wall: no face beyond there. (Unless all of it is one flat face: a flat seam across a crease,
 * whose risers lean towards each other in the seam's own plane.) Either way the fin is `SEAM.twist`: red.
 * Not judged (`SEAM.short`, red, counted apart): a fin whose seam runs too short a way for the change of rise to
 * be told from the points' scatter (or stops short at a kink in the line); and one on a seam that is not flat where
 * the line turns sharply (`WALL_SHARP`: a rounded corner, a small rim).
 * Where the border's bend changes, the change of rise is taken at twice what the fins show (`JOIN_BEND`).
 * Only fins sound at the form are looked at; the others stay as they are. */
export function judgeWall(seams: Seams, pulls: ArrayLike<number>, wall: number, spacing: number): void {
  const fins = seams.fins, total = fins.length / FIN, back = new Int32Array(total).fill(-1);
  for (let n = 0; n < total; n++) if (seams.next[n] >= 0 && back[seams.next[n]] < 0) back[seams.next[n]] = n;
  const run = Math.max(WALL_RUN * spacing, wall / 2), verdict = new Float32Array(total), reason = new Uint8Array(total);
  const spare = seams.spare = new Float32Array(total * 2);
  for (let n = 0; n < total; n++) spare[n * 2] = -1;
  /** The fin reached from `n` along the seam (onward, or back), by fins whose line was fitted: once `run` away,
   * at the seam's end, or where the line has turned too far from `n`'s. And how far it is. (A closed border is
   * never gone round: its line turns right about on the way, and the walk stops at the first 30 degrees of that.) */
  let reached = 0, turned = -1;
  const walk = (n: number, links: Int32Array) => {
    let at = n, far = 0;
    const f = n * FIN;
    turned = -1;
    for (let steps = 0; steps < total; steps++) {
      const to = links[at];
      if (to < 0 || fins[to * FIN + 9] === UNJUDGED) break;
      if (fins[to * FIN + 3] * fins[f + 3] + fins[to * FIN + 4] * fins[f + 4] + fins[to * FIN + 5] * fins[f + 5] < WALL_TURN) { turned = to; break; }
      far += Math.hypot(fins[to * FIN] - fins[at * FIN], fins[to * FIN + 1] - fins[at * FIN + 1], fins[to * FIN + 2] - fins[at * FIN + 2]);
      at = to;
      if (far >= run) break;
    }
    reached = far;
    return at;
  };
  /** A fin's own face normal (square to its line and its rise, from B into A), part `a`. */
  const face = (k: number, a: number) => fins[k + 3 + (a + 1) % 3] * fins[k + 6 + (a + 2) % 3] - fins[k + 3 + (a + 2) % 3] * fins[k + 6 + (a + 1) % 3];
  const flat = (o: number, q: number) => face(o, 0) * face(q, 0) + face(o, 1) * face(q, 1) + face(o, 2) * face(q, 2) >= FLAT;
  /** The fitted fin `JOIN_LINKS` links from `n` along the seam (onward, or back); -1 if the seam does not run so far. */
  const along = (n: number, links: Int32Array) => { let at = n; for (let k = 0; k < JOIN_LINKS; k++) { at = links[at]; if (at < 0 || at === n || fins[at * FIN + 9] === UNJUDGED) return -1; } return at; };
  for (let n = 0; n < total; n++) {
    const f = n * FIN;
    if (!(fins[f + 9] >= 0)) continue;
    // Where the border's bend changes (a straight running into a curve): the fitted line rounds the change off,
    // and the fins show the rise changing at no more than half the rate it truly does just past it. There the
    // change of rise is taken at `JOIN_MORE` times what the fins show, in the run and in the faces as they stand.
    const before = along(n, back), after = along(n, seams.next);
    let more = 1;
    if (before >= 0 && after >= 0) {
      // (The two directions taken together, less their part along this fin's own line: what is left is to one side.)
      const sx = fins[after * FIN + 3] + fins[before * FIN + 3], sy = fins[after * FIN + 4] + fins[before * FIN + 4], sz = fins[after * FIN + 5] + fins[before * FIN + 5], on = sx * fins[f + 3] + sy * fins[f + 4] + sz * fins[f + 5];
      if (Math.hypot(sx - on * fins[f + 3], sy - on * fins[f + 4], sz - on * fins[f + 5]) > JOIN_BEND) more = JOIN_MORE;
    }
    const onward = walk(n, seams.next), ahead = reached, kink = turned, behind = walk(n, back), length = ahead + reached;
    // Too short a run to tell how the rise changes. Unless it was cut short only by a turn of the line within one
    // flat face (a flat seam crossing a crease or winding round a form: the face is that plane, whatever the line
    // does): then there is no change of rise to look for, and the faces as they stand are judged alone.
    const within = length < WALL_LEAST * spacing;
    if (within && !((kink >= 0 || turned >= 0) && (kink < 0 || flat(f, kink * FIN)) && (turned < 0 || flat(f, turned * FIN)))) { reason[n] = SEAM.short; continue; }
    const A = seams.of[n * 2], B = seams.of[n * 2 + 1], ax = pulls[A * 3], ay = pulls[A * 3 + 1], az = pulls[A * 3 + 2], bx = pulls[B * 3], by = pulls[B * 3 + 1], bz = pulls[B * 3 + 2];
    let least = fins[f + 9];
    // What the joggle is laid by: the least either piece has along its pull on any face judged here (at the
    // form, the draft claimed and the seam's own); and how far the face narrows.
    let low = fins[f + 9] + SEAM_DRAFT, tight = 1;
    // (And the fin's own face where it leaves the form, with the line's doubt, as the faces further out are taken.)
    for (const part of [0, -1, -.5, .5, 1]) {
      const c = Math.cos(part * LINE_DOUBT), d = Math.sin(part * LINE_DOUBT), mx = c * face(f, 0) + d * fins[f + 3], my = c * face(f, 1) + d * fins[f + 4], mz = c * face(f, 2) + d * fins[f + 5];
      low = Math.min(low, mx * ax + my * ay + mz * az, -(mx * bx + my * by + mz * bz));
    }
    /** The face at fin `k` (its riser), `h` out, whose way along there is (ex, ey, ez) before it is laid square
     * to the riser; `sense`: the way along at the form (xyz at `k + 3`, or the chord given). With `doubt`, the
     * normal is turned about the riser by what the line may be out as well. False where the risers have closed. */
    const judge = (k: number, ex: number, ey: number, ez: number, sx: number, sy: number, sz: number, doubt: boolean) => {
      const rx = fins[k + 6], ry = fins[k + 7], rz = fins[k + 8], up = ex * rx + ey * ry + ez * rz, base = sx * rx + sy * ry + sz * rz;
      ex -= up * rx; ey -= up * ry; ez -= up * rz; sx -= base * rx; sy -= base * ry; sz -= base * rz;
      const length2 = Math.hypot(ex, ey, ez), sense = Math.hypot(sx, sy, sz);
      // (The two risers have closed to a quarter of their distance at the form, or have crossed.)
      // (Or the way to the other riser lies almost along this one: they meet at the form itself.)
      if (!(sense > .2 * Math.hypot(sx + base * rx, sy + base * ry, sz + base * rz)) || !(ex * sx + ey * sy + ez * sz > .25 * sense * sense) || !(length2 > 1e-9)) return false;
      tight = Math.min(tight, (ex * sx + ey * sy + ez * sz) / (sense * sense));
      ex /= length2; ey /= length2; ez /= length2;
      // The face's normal, from B into A as the seam's own: square to the way along and to the riser.
      const nx = ey * rz - ez * ry, ny = ez * rx - ex * rz, nz = ex * ry - ey * rx;
      for (const part of doubt ? [0, -1, -.5, .5, 1] : [0]) {
        const c = Math.cos(part * LINE_DOUBT), d = Math.sin(part * LINE_DOUBT), mx = c * nx + d * ex, my = c * ny + d * ey, mz = c * nz + d * ez;
        const along = Math.min(mx * ax + my * ay + mz * az, -(mx * bx + my * by + mz * bz));
        least = Math.min(least, along - SEAM_DRAFT);
        low = Math.min(low, along);
      }
      return true;
    };
    // The run: how the rise changes for each unit along the seam, and the faces that makes with the fin's own line.
    const o = onward * FIN, q = behind * FIN, dx = more * (fins[o + 6] - fins[q + 6]) / length, dy = more * (fins[o + 7] - fins[q + 7]) / length, dz = more * (fins[o + 8] - fins[q + 8]) / length;
    const tx = fins[f + 3], ty = fins[f + 4], tz = fins[f + 5];
    for (let k = 1; k <= WALL_HEIGHTS && !within; k++) {
      const h = wall * k / WALL_HEIGHTS;
      if (judge(f, tx + h * dx, ty + h * dy, tz + h * dz, tx, ty, tz, true)) continue;
      // (Closed or crossed. Within one flat face, from one end of the run to the other, that is no fault.)
      if (!flat(o, q) || !flat(f, o) || !flat(f, q)) least = Math.min(least, -1);
      // (Excused, as one flat face whose sides close: sound, but no place for waves.)
      tight = 0;
      break;
    }
    // The faces as they stand, to the fins one, two and four links on.
    let to = n, links = 0, sharp = false;
    for (const want of WALL_LINKS) {
      while (links < want && to >= 0) { to = seams.next[to]; links++; if (to === n || (to >= 0 && fins[to * FIN + 9] === UNJUDGED)) to = -1; }
      if (to < 0) break;
      const m = to * FIN, cx = fins[m] - fins[f], cy = fins[m + 1] - fins[f + 1], cz = fins[m + 2] - fins[f + 2];
      const ex = more * (fins[m + 6] - fins[f + 6]), ey = more * (fins[m + 7] - fins[f + 7]), ez = more * (fins[m + 8] - fins[f + 8]);
      // The way from one riser to the other at the form: the chord between the two fins where they stand far
      // enough apart for it to mean anything (a fin stands within half a spacing of the border's true line: two
      // of them a spacing apart may lie any way round); for nearer ones each fin's own fitted line, that far.
      const chord = Math.hypot(cx, cy, cz), far = chord >= WALL_CHORD * spacing;
      for (let k = 1; k <= WALL_HEIGHTS; k++) {
        const h = wall * k / WALL_HEIGHTS;
        const fx = far ? cx : fins[f + 3] * chord, fy = far ? cy : fins[f + 4] * chord, fz = far ? cz : fins[f + 5] * chord;
        const gx = far ? cx : fins[m + 3] * chord, gy = far ? cy : fins[m + 4] * chord, gz = far ? cz : fins[m + 5] * chord;
        if (judge(f, fx + h * ex, fy + h * ey, fz + h * ez, fx, fy, fz, true) && judge(m, gx + h * ex, gy + h * ey, gz + h * ez, gx, gy, gz, true)) continue;
        if (!flat(f, m)) least = Math.min(least, -1);
        tight = 0;
        break;
      }
      // A border that turns sharply where the seam is not flat (a rounded corner, a small rim): the lean changes
      // faster there than fins a few spacings apart can follow. Not judged.
      if (want === 2 && !flat(f, m) && fins[m + 3] * tx + fins[m + 4] * ty + fins[m + 5] * tz < WALL_SHARP) sharp = true;
    }
    if (least < 0) { verdict[n] = least; reason[n] = SEAM.twist; }
    else if (sharp) reason[n] = SEAM.short;
    else { spare[n * 2] = low; spare[n * 2 + 1] = tight; }
  }
  for (let n = 0; n < total; n++) {
    if (reason[n] === SEAM.twist) { fins[n * FIN + 9] = Math.max(verdict[n], -1); seams.why[n] = SEAM.twist; }
    else if (reason[n] === SEAM.short) { fins[n * FIN + 9] = UNJUDGED; seams.why[n] = SEAM.short; }
  }
}

/** How a meeting of three pieces or more was judged (`Meeting.state`): sound (one line out from it gives every
 * seam there its draft, out to the wall); `draft`: judged, and no line does; `unjudged`: it could not be judged. */
export const MEET = { sound: 0, draft: 1, unjudged: 2 } as const;
/** Where three pieces or more meet (docs/matrix-seams.md, question 6; section 7 of docs/matrix-design.md).
 * - `at`, `out`: the place on the form, and the form's outward direction there;
 * - `pieces`: the pieces that meet, lowest first;
 * - `pairs`: the seams that run into it (each a pair of those pieces, lower first), in turn round the place;
 * - `line`: the one line all those seams share there, running out from the place (unit; `out` where none was found);
 * - `ends`: for each of `pairs`, the fin its face runs to from the shared line (-1: none, every fin of the seam from
 *   `WALL_LEAST` spacings to the run was red already; its fins nearer the place, whose face from the shared line
 *   then cannot be judged out along the wall, are red too and not judged: `SEAM.unmet`);
 * - `far`: for each of `pairs`, how far from the place that is: nearer than this, the seam's face is the one from
 *   the shared line to that fin, not the fins' own;
 * - `margin`: the least draft found on those faces with the best line, less the seam draft (`UNJUDGED` if not judged). */
export type Meeting = { at: Vec; out: Vec; line: Vec; pieces: number[]; pairs: [a: number, b: number][]; ends: number[]; far: number[]; state: number; margin: number };
/** A seam is at a meeting when one of its fins stands within this many spacings of it; and the fins within this of a meeting that could not be judged are red. */
const MEET_NEAR = 6;
/** The points beside three pieces that are one meeting lie within this many spacings of its middle; a wider
 * patch is no single place (a sliver of a piece between two others): not judged. And two patches whose middles
 * are within this of each other are one meeting. */
const MEET_WIDE = 4;
/** How far along each seam from a meeting its face is taken to run in from the shared line: half the wall, or
 * `MEET_RUN` spacings where that is more (so that some fin of the seam always stands between `WALL_LEAST`
 * spacings and this: a fin stands every three spacings or so). */
const MEET_RUN = 12;
const meetingRun = (wall: number, spacing: number) => Math.max(MEET_RUN * spacing, wall / 2);
/** The turns of a face's normal the line's doubt is tried at (parts of `LINE_DOUBT`). */
const DOUBTS = [0, -1, -.5, .5, 1];

/** Where three pieces or more meet, found and judged (question 6 of docs/matrix-seams.md: "flag it in red like
 * any other stretch, and name the pieces"). Each seam is otherwise judged as a pair, and at a meeting the three
 * ribbons simply meet. There all the seams must share one line running out from the place, and each piece owns the
 * corner between its two seam faces: it leaves along its pull only if both those faces have their draft for it.
 *
 * **Found:** a point is beside a meeting when it has neighbours of two other pieces. Such points that are
 * neighbours, or whose patches' middles lie within `MEET_WIDE` spacings, are one meeting: its place is their
 * middle, its pieces all that they and their neighbours belong to.
 *
 * **Judged:** for each seam that runs into the place, the parting line's direction there (the fitted line of
 * its nearest fin). A line L out from the place is sought (within `LEAN_MOST` of straight off the form) that
 * gives the least of these the most:
 * - **at the place,** each seam's face is the plane of its parting line and L: its normal against the two pulls,
 *   with the seam draft and the line's doubt (`LINE_DOUBT`), as a fin is judged;
 * - **out along the wall,** each seam's face must run from L to the seam's own lean: the face between L and the
 *   riser of a sound fin half a wall along the seam (the furthest within the run `judgeWall` looks along), at
 *   `WALL_HEIGHTS` heights, its normal at either end, with the same draft and doubt; and its sides must not close.
 * (The corner each piece owns between its two faces then stays open along the line at every height judged: seen
 * along L, the piece's pull must lie within the corner for both faces to have their draft, at the form and at
 * each height, and a corner that had closed or turned inside out would leave it no such place.)
 * No such line: the meeting is `MEET.draft`, and its seams' fins within the run are red (`SEAM.meet`).
 *
 * **Not judged** (`MEET.unjudged`; its pieces' fins within `MEET_NEAR` spacings are red, `SEAM.unmet`, counted as not judged):
 * the patch is too wide to be one place; a seam there has no fitted fin near, runs through the place both ways,
 * turns too sharply for the face to its fin half a wall along, or is too short to have one; or the seams found do
 * not go round the place as its pieces do (a piece with one seam only, a border too short to be a seam).
 *
 * Kept for the rest: `Seams.meetings`, and `Seams.zone` (the fins nearer a sound meeting than the fin its face
 * runs to: their ribbon is spoken for by the face from the shared line, so they carry no wave, and it is that
 * face, not theirs, that is tried against other seams in `judgeCrossings`). */
export function judgeMeetings(seams: Seams, surface: SeamSurface, piece: ArrayLike<number>, pulls: ArrayLike<number>, wall: number): void {
  const { points, spacing, count, start, list } = surface, fins = seams.fins, total = fins.length / FIN;
  const meetings: Meeting[] = seams.meetings = [], zone = seams.zone = new Uint8Array(total);
  // The points beside two other pieces, and the patches of them that are neighbours.
  const parent = new Int32Array(count).fill(-1);
  for (let i = 0; i < count; i++) {
    const mine = piece[i];
    let first = -1;
    for (let e = start[i]; e < start[i + 1]; e++) { const p = piece[list[e]]; if (p === mine) continue; if (first < 0) first = p; else if (p !== first) { parent[i] = i; break; } }
  }
  const root = (n: number) => { while (parent[n] !== n) { parent[n] = parent[parent[n]]; n = parent[n]; } return n; };
  for (let i = 0; i < count; i++) if (parent[i] >= 0) for (let e = start[i]; e < start[i + 1]; e++) { const j = list[e]; if (j < i && parent[j] >= 0) { const a = root(i), b = root(j); if (a !== b) parent[Math.max(a, b)] = Math.min(a, b); } }
  type Patch = { sum: number[]; points: number[]; pieces: Set<number> };
  const patches = new Map<number, Patch>();
  for (let i = 0; i < count; i++) {
    if (parent[i] < 0) continue;
    const at = root(i);
    let patch = patches.get(at);
    if (!patch) patches.set(at, patch = { sum: [0, 0, 0, 0, 0, 0], points: [], pieces: new Set() });
    for (let k = 0; k < 6; k++) patch.sum[k] += points[i * 6 + k];
    patch.points.push(i); patch.pieces.add(piece[i]);
    for (let e = start[i]; e < start[i + 1]; e++) patch.pieces.add(piece[list[e]]);
  }
  // (Patches whose middles are near each other, on the same side of the form, are one: in the points' order.)
  const found = [...patches.values()];
  for (let a = 0; a < found.length; a++) for (let b = a + 1; b < found.length; b++) {
    const p = found[a], q = found[b], np = p.points.length, nq = q.points.length;
    if (Math.hypot(p.sum[0] / np - q.sum[0] / nq, p.sum[1] / np - q.sum[1] / nq, p.sum[2] / np - q.sum[2] / nq) > MEET_WIDE * spacing) continue;
    if (p.sum[3] * q.sum[3] + p.sum[4] * q.sum[4] + p.sum[5] * q.sum[5] < FAR_SIDE * Math.hypot(p.sum[3], p.sum[4], p.sum[5]) * Math.hypot(q.sum[3], q.sum[4], q.sum[5])) continue;
    for (let k = 0; k < 6; k++) p.sum[k] += q.sum[k];
    p.points.push(...q.points); for (const its of q.pieces) p.pieces.add(its);
    found.splice(b, 1); b = a;
  }
  const run = meetingRun(wall, spacing);
  const fitted = (n: number) => seams.why[n] !== SEAM.few && seams.why[n] !== SEAM.crooked && seams.why[n] !== SEAM.sideless;
  const unsound = (n: number) => { if (seams.spare) { seams.spare[n * 2] = -1; seams.spare[n * 2 + 1] = 0; } };
  for (const patch of found) {
    const n = patch.points.length, M: Vec = [patch.sum[0] / n, patch.sum[1] / n, patch.sum[2] / n], length = Math.hypot(patch.sum[3], patch.sum[4], patch.sum[5]);
    const out: Vec = length > 1e-9 ? [patch.sum[3] / length, patch.sum[4] / length, patch.sum[5] / length] : [0, 0, 1];
    const pieces = [...patch.pieces].sort((a, b) => a - b);
    const meeting: Meeting = { at: M, out, line: out, pieces, pairs: [], ends: [], far: [], state: MEET.unjudged, margin: UNJUDGED };
    meetings.push(meeting);
    // The fins of these pieces' seams within the run of the place, on its side of the form: by seam, with how far each is.
    const around = new Map<number, number[]>(), away = new Float64Array(total);
    for (let f = 0; f < total; f++) {
      const A = seams.of[f * 2], B = seams.of[f * 2 + 1];
      if (!patch.pieces.has(A) || !patch.pieces.has(B)) continue;
      const o = f * FIN, d = Math.hypot(fins[o] - M[0], fins[o + 1] - M[1], fins[o + 2] - M[2]);
      if (d > run || fins[o + 6] * out[0] + fins[o + 7] * out[1] + fins[o + 8] * out[2] < -.5) continue;
      away[f] = d;
      const key = A * 256 + B, here = around.get(key);
      if (here) here.push(f); else around.set(key, [f]);
    }
    /** Not judged: every fin of these pieces' seams that stands by the place (within `MEET_NEAR` spacings) and was sound is red, and counted as not judged. */
    const unjudged = () => { for (const here of around.values()) for (const f of here) if (fins[f * FIN + 9] >= 0 && away[f] <= MEET_NEAR * spacing) { fins[f * FIN + 9] = UNJUDGED; seams.why[f] = SEAM.unmet; unsound(f); } };
    // (Too wide a patch to be one place, or one whose points face every way.)
    let wide = !(length > .2 * n);
    for (const i of patch.points) if (Math.hypot(points[i * 6] - M[0], points[i * 6 + 1] - M[1], points[i * 6 + 2] - M[2]) > MEET_WIDE * spacing) wide = true;
    // (A wide patch is not judged all along it: every fin of its pieces' seams that stands near any of its points, not only those near its middle.)
    if (wide) for (let f = 0; f < total; f++) {
      const o = f * FIN, key = seams.of[f * 2] * 256 + seams.of[f * 2 + 1];
      if (!patch.pieces.has(seams.of[f * 2]) || !patch.pieces.has(seams.of[f * 2 + 1])) continue;
      for (const i of patch.points) if (Math.hypot(points[i * 6] - fins[o], points[i * 6 + 1] - fins[o + 1], points[i * 6 + 2] - fins[o + 2]) <= MEET_NEAR * spacing) {
        // (By the patch, however far from its middle.)
        const here = around.get(key);
        if (!here) around.set(key, [f]); else if (!here.includes(f)) here.push(f);
        away[f] = 0;
        break;
      }
    }
    // The seams that run into the place: for each, the parting line's direction there, which way it runs off
    // from the place, and the sound fin its face runs to from the shared line.
    type Arm = { A: number; B: number; here: number[]; t: Vec; sigma: number; d: Vec; angle: number; end: number; c: Vec; r: Vec; a: Vec; b: Vec };
    const arms: Arm[] = [];
    let judged = !wide && pieces.length >= 3;
    // Two directions in the surface at the place, square to each other: the second a quarter turn from the first, counter-clockwise seen from outside.
    const seed: Vec = Math.abs(out[0]) < .7 ? [1, 0, 0] : [0, 1, 0], sd = dot(seed, out), e1: Vec = [seed[0] - sd * out[0], seed[1] - sd * out[1], seed[2] - sd * out[2]], l1 = Math.hypot(e1[0], e1[1], e1[2]);
    e1[0] /= l1; e1[1] /= l1; e1[2] /= l1;
    const e2: Vec = [out[1] * e1[2] - out[2] * e1[1], out[2] * e1[0] - out[0] * e1[2], out[0] * e1[1] - out[1] * e1[0]];
    for (const key of [...around.keys()].sort((p, q) => p - q)) {
      if (!judged) break;
      const here = around.get(key)!;
      let nearest = -1, any = false;
      for (const f of here) { if (away[f] > MEET_NEAR * spacing) continue; any = true; if (fitted(f) && (nearest < 0 || away[f] < away[nearest])) nearest = f; }
      // (A seam of these pieces that passes within the run but not by the place is not one of the meeting's.)
      if (!any) continue;
      if (nearest < 0) { judged = false; break; }
      const o = nearest * FIN, t: Vec = [fins[o + 3], fins[o + 4], fins[o + 5]];
      // Which way the seam runs off from the place, by its fitted fins near.
      let along = 0;
      for (const f of here) if (fitted(f)) along += (fins[f * FIN] - M[0]) * t[0] + (fins[f * FIN + 1] - M[1]) * t[1] + (fins[f * FIN + 2] - M[2]) * t[2];
      if (!(Math.abs(along) > spacing)) { judged = false; break; }
      const sigma = along > 0 ? 1 : -1, d: Vec = [sigma * t[0], sigma * t[1], sigma * t[2]];
      // The fin its face runs to: the furthest sound one within the run that lies off along the seam's own
      // direction (within some 37 degrees: further round a bend, a flat face from the shared line cannot stand for it).
      let end = -1, far = false, sound = false, through = false;
      for (const f of here) {
        const q = f * FIN, on = (fins[q] - M[0]) * d[0] + (fins[q + 1] - M[1]) * d[1] + (fins[q + 2] - M[2]) * d[2];
        if (fitted(f) && away[f] > 2 * spacing && on < -.5 * away[f]) through = true;
        if (away[f] < WALL_LEAST * spacing) continue;
        far = true;
        if (!(fins[q + 9] >= 0)) continue;
        sound = true;
        if (on >= .8 * away[f] && (end < 0 || away[f] > away[end])) end = f;
      }
      // (It runs through the place both ways; or it is too short for a fin so far along; or it bends away.)
      if (through || !far || (sound && end < 0)) { judged = false; break; }
      const A = key >> 8, B = key & 255, q = end * FIN;
      arms.push({ A, B, here, t, sigma, d, angle: Math.atan2(dot(d, e2), dot(d, e1)), end,
        c: end < 0 ? [0, 0, 0] : [fins[q] - M[0], fins[q + 1] - M[1], fins[q + 2] - M[2]], r: end < 0 ? [0, 0, 0] : [fins[q + 6], fins[q + 7], fins[q + 8]],
        a: [pulls[A * 3], pulls[A * 3 + 1], pulls[A * 3 + 2]], b: [pulls[B * 3], pulls[B * 3 + 1], pulls[B * 3 + 2]] });
    }
    // The seams must go round the place as its pieces do: as many seams as pieces, each piece between two of
    // them, and each corner the same piece's by the seam before it and by the seam after. (Counter-clockwise seen
    // from outside: the piece to the left of a seam running off from the place is its A where the fin's line
    // runs towards the place, its B where it runs away.)
    arms.sort((p, q) => p.angle - q.angle);
    if (judged && arms.length !== pieces.length) judged = false;
    for (let k = 0; judged && k < arms.length; k++) {
      const arm = arms[k], after = arms[(k + 1) % arms.length], left = arm.sigma < 0 ? arm.A : arm.B, right = after.sigma < 0 ? after.B : after.A;
      if (left !== right) judged = false;
    }
    if (!judged) { unjudged(); continue; }
    meeting.pairs = arms.map(arm => [arm.A, arm.B]); meeting.ends = arms.map(arm => arm.end); meeting.far = arms.map(arm => arm.end < 0 ? run : away[arm.end]);
    /** The least draft a face has along either pull of its seam, less the seam draft: the face that holds the
     * way along (ex, ey, ez; laid square to the riser here) and the riser (rx, ry, rz), its normal turned by the
     * line's doubt. With `closing`, `sx…` is the way along at the form, to tell sides that have closed (then -1). */
    const faced = (arm: Arm, ex: number, ey: number, ez: number, rx: number, ry: number, rz: number, sx: number, sy: number, sz: number, closing: boolean) => {
      const whole = Math.hypot(ex, ey, ez), up = ex * rx + ey * ry + ez * rz;
      ex -= up * rx; ey -= up * ry; ez -= up * rz;
      const size = Math.hypot(ex, ey, ez);
      if (closing) {
        const base = sx * rx + sy * ry + sz * rz, full = Math.hypot(sx, sy, sz);
        sx -= base * rx; sy -= base * ry; sz -= base * rz;
        const sense = Math.hypot(sx, sy, sz);
        if (!(sense > .2 * full) || !(ex * sx + ey * sy + ez * sz > .25 * sense * sense)) return -1;
      }
      // (The way along lies almost along the riser itself: no face to speak of.)
      if (!(size > .3 * whole)) return -1;
      ex /= size; ey /= size; ez /= size;
      const nx = ey * rz - ez * ry, ny = ez * rx - ex * rz, nz = ex * ry - ey * rx;
      let least = Infinity;
      for (const part of DOUBTS) {
        const c = Math.cos(part * LINE_DOUBT), s = Math.sin(part * LINE_DOUBT), mx = c * nx + s * ex, my = c * ny + s * ey, mz = c * nz + s * ez;
        least = Math.min(least, mx * arm.a[0] + my * arm.a[1] + mz * arm.a[2], -(mx * arm.b[0] + my * arm.b[1] + mz * arm.b[2]));
      }
      return least - SEAM_DRAFT;
    };
    /** How good the line (lx, ly, lz) is: the least any face of the meeting has to spare with it (-1: a face's sides close). Given up early once it is under `beat`. */
    const worth = (lx: number, ly: number, lz: number, beat: number) => {
      let least = Infinity;
      for (const arm of arms) {
        // At the place: the plane of the parting line and the shared line.
        least = Math.min(least, faced(arm, arm.t[0], arm.t[1], arm.t[2], lx, ly, lz, 0, 0, 0, false));
        if (least < beat) return least;
      }
      for (const arm of arms) {
        if (arm.end < 0) continue;
        // Out along the wall: the face from the shared line to the seam's own riser at its fin, at either end.
        const s = arm.sigma, cx = s * arm.c[0], cy = s * arm.c[1], cz = s * arm.c[2];
        for (let k = 1; k <= WALL_HEIGHTS; k++) {
          const h = wall * k / WALL_HEIGHTS, ex = cx + s * h * (arm.r[0] - lx), ey = cy + s * h * (arm.r[1] - ly), ez = cz + s * h * (arm.r[2] - lz);
          least = Math.min(least, faced(arm, ex, ey, ez, lx, ly, lz, cx, cy, cz, true), faced(arm, ex, ey, ez, arm.r[0], arm.r[1], arm.r[2], cx, cy, cz, true));
          if (least < beat) return least;
        }
      }
      return least;
    };
    // The line: sought over the directions within `LEAN_MOST` of straight off the form, coarsely and then closer about the best.
    const lineAt = (x: number, y: number): Vec => { const lean = Math.hypot(x, y), s = lean > 1e-9 ? Math.sin(lean) / lean : 1, c = Math.cos(lean); return [s * (x * e1[0] + y * e2[0]) + c * out[0], s * (x * e1[1] + y * e2[1]) + c * out[1], s * (x * e1[2] + y * e2[2]) + c * out[2]]; };
    let best = -Infinity, bx = 0, by = 0;
    const tryAt = (x: number, y: number) => {
      if (Math.hypot(x, y) > LEAN_MOST + 1e-9) return;
      const line = lineAt(x, y), value = worth(line[0], line[1], line[2], best);
      if (value > best) { best = value; bx = x; by = y; }
    };
    tryAt(0, 0);
    for (let ring = 1; ring <= 6; ring++) for (let k = 0; k < 12; k++) tryAt(ring * LEAN_MOST / 6 * Math.cos(k * Math.PI / 6), ring * LEAN_MOST / 6 * Math.sin(k * Math.PI / 6));
    for (let step = LEAN_MOST / 12; step > LEAN_MOST / 200; step /= 2) for (let again = 0; again < 4; again++) {
      const was = best, x = bx, y = by;
      for (let k = 0; k < 8; k++) tryAt(x + step * Math.cos(k * Math.PI / 4), y + step * Math.sin(k * Math.PI / 4));
      if (!(best > was)) break;
    }
    meeting.margin = Math.max(-1, best);
    if (best >= 0) {
      meeting.state = MEET.sound; meeting.line = lineAt(bx, by);
      // (The fins nearer the place than the fin each face runs to: spoken for by that face.)
      arms.forEach((arm, k) => {
        if (arm.end >= 0) { for (const f of arm.here) if (away[f] < meeting.far[k]) zone[f] = 1; return; }
        // A seam with no sound fin far enough along to run its face to (all red from `WALL_LEAST` spacings out):
        // the face from the shared line to it was judged at the place only, never out along the wall. Doubt goes
        // red: its fins nearer the place, sound as pairs, are red and not judged (they are not left slate, and
        // claim no face of their own against the other seams).
        for (const f of arm.here) if (fins[f * FIN + 9] >= 0) { fins[f * FIN + 9] = UNJUDGED; seams.why[f] = SEAM.unmet; unsound(f); }
      });
    } else {
      meeting.state = MEET.draft;
      // No line gives every seam its draft: the seams are red from the place as far as the run. (A fin there
      // that was not judged is now: the meeting it runs into was, and has none.)
      for (const arm of arms) for (const f of arm.here) if (fins[f * FIN + 9] >= 0 || fins[f * FIN + 9] === UNJUDGED) { fins[f * FIN + 9] = -1; seams.why[f] = SEAM.meet; unsound(f); }
    }
  }
}

/** Whether the stretch from p to q passes through the triangle a, b, c. */
function pierces(p: Float64Array, q: Float64Array, a: Float64Array, b: Float64Array, c: Float64Array): boolean {
  const dx = q[0] - p[0], dy = q[1] - p[1], dz = q[2] - p[2], e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2], e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
  const hx = dy * e2z - dz * e2y, hy = dz * e2x - dx * e2z, hz = dx * e2y - dy * e2x, det = e1x * hx + e1y * hy + e1z * hz;
  if (Math.abs(det) < 1e-12) return false;
  const sx = p[0] - a[0], sy = p[1] - a[1], sz = p[2] - a[2], u = (sx * hx + sy * hy + sz * hz) / det;
  if (u < 0 || u > 1) return false;
  const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x, v = (dx * qx + dy * qy + dz * qz) / det;
  if (v < 0 || u + v > 1) return false;
  const t = (e2x * qx + e2y * qy + e2z * qz) / det;
  return t >= 0 && t <= 1;
}

/** Two different seams whose faces cross each other within the wall: the plaster between them has no sound
 * shape there. Both are marked red where they cross (`SEAM.cross`), and the seams are told (`Seams.crossings`).
 *
 * The faces tried are the seams' faces as they stand, each the two triangles the ribbon is drawn with:
 * - from each sound fin to its next along the seam, from the form out to `wall` along their risers;
 * - but near a sound meeting of three pieces (`judgeMeetings`), where the seams' ribbons start together from one
 *   place and each leans its own way, the face tried is the one from the meeting's shared line to the fin each
 *   seam's face runs to; the fins nearer the meeting than that are left out. Those faces share the line, and
 *   are tried against each other away from it. So the ribbons of a meeting lying close together are not taken
 *   for a crossing, and a crossing further along is still found.
 * Faces of different seams are tried against each other; and faces of one seam that stand more than the run
 * (half the wall, or twelve spacings) apart at the form (a seam that comes back on itself: the two borders of a handle). Fins that are red
 * already claim no face, and are not tried. Any touch counts (doubt goes red), but for two faces of one seam
 * that lie in one plane within ten degrees (`FLAT`), its pieces to the same sides: those are one flat face met
 * twice, not a crossing. Two different seams are never excused so. */
export function judgeCrossings(seams: Seams, wall: number, spacing: number): void {
  const fins = seams.fins, total = fins.length / FIN, zone = seams.zone, run = meetingRun(wall, spacing);
  const crossings: [number, number, number, number][] = seams.crossings = [];
  // The faces: four corners each (two at the form, then the two at the wall above them, going round), the seam,
  // and whose it is: a fin's (0 or more), or a meeting's face (-1 less its place among `from`).
  const corners: number[] = [], keys: number[] = [], whose: number[] = [], from: [meeting: number, pair: number][] = [];
  const add = (key: number, who: number, p: ArrayLike<number>, po: number, pr: ArrayLike<number>, pro: number, q: ArrayLike<number>, qo: number, qr: ArrayLike<number>, qro: number) => {
    for (let k = 0; k < 3; k++) corners.push(p[po + k]);
    for (let k = 0; k < 3; k++) corners.push(q[qo + k]);
    for (let k = 0; k < 3; k++) corners.push(q[qo + k] + wall * qr[qro + k]);
    for (let k = 0; k < 3; k++) corners.push(p[po + k] + wall * pr[pro + k]);
    keys.push(key); whose.push(who);
  };
  for (let n = 0; n < total; n++) {
    const m = seams.next[n];
    if (m < 0 || !(fins[n * FIN + 9] >= 0) || !(fins[m * FIN + 9] >= 0) || zone?.[n] || zone?.[m]) continue;
    add(seams.of[n * 2] * 256 + seams.of[n * 2 + 1], n, fins, n * FIN, fins, n * FIN + 6, fins, m * FIN, fins, m * FIN + 6);
  }
  (seams.meetings ?? []).forEach((meeting, at) => {
    if (meeting.state !== MEET.sound) return;
    meeting.ends.forEach((end, k) => {
      if (end < 0 || !(fins[end * FIN + 9] >= 0)) return;
      from.push([at, k]);
      add(meeting.pairs[k][0] * 256 + meeting.pairs[k][1], -from.length, meeting.at, 0, meeting.line, 0, fins, end * FIN, fins, end * FIN + 6);
    });
  });
  const count = keys.length, all = Float64Array.from(corners), boxes = new Float64Array(count * 6);
  for (let i = 0; i < count; i++) for (let k = 0; k < 3; k++) {
    let low = Infinity, high = -Infinity;
    for (let c = 0; c < 4; c++) { const value = all[i * 12 + c * 3 + k]; if (value < low) low = value; if (value > high) high = value; }
    boxes[i * 6 + k] = low; boxes[i * 6 + 3 + k] = high;
  }
  // Each face's own direction. A ribbon's face: its two fins' own (square to the fitted line and the rise, as
  // the wall's judgement takes them: the corners themselves stand a hair off the seam by the points' scatter, and
  // over a face a few millimetres long that turns it by degrees). A meeting's face: square to its two cuts across.
  const facing = new Float64Array(count * 3);
  for (let i = 0; i < count; i++) {
    let nx = 0, ny = 0, nz = 0;
    if (whose[i] >= 0) for (const n of [whose[i], seams.next[whose[i]]]) {
      const f = n * FIN;
      nx += fins[f + 4] * fins[f + 8] - fins[f + 5] * fins[f + 7]; ny += fins[f + 5] * fins[f + 6] - fins[f + 3] * fins[f + 8]; nz += fins[f + 3] * fins[f + 7] - fins[f + 4] * fins[f + 6];
    } else {
      const o = i * 12, ux = all[o + 6] - all[o], uy = all[o + 7] - all[o + 1], uz = all[o + 8] - all[o + 2], vx = all[o + 9] - all[o + 3], vy = all[o + 10] - all[o + 4], vz = all[o + 11] - all[o + 5];
      nx = uy * vz - uz * vy; ny = uz * vx - ux * vz; nz = ux * vy - uy * vx;
    }
    const size = Math.hypot(nx, ny, nz) || 1;
    facing[i * 3] = nx / size; facing[i * 3 + 1] = ny / size; facing[i * 3 + 2] = nz / size;
  }
  const corner = (i: number, c: number) => all.subarray(i * 12 + c * 3, i * 12 + c * 3 + 3);
  /** Whether every corner of face j lies within `FLAT_OFF` spacings of face i's plane (through i's middle, square
   * to its own direction): the two are one flat face, apart from the points' scatter. Faces that lie within ten
   * degrees of each other but stand further off than that somewhere pass through each other's plane within the
   * wall, at a slant: a true crossing, however shallow. */
  const reach = FLAT_OFF * spacing;
  const onePlane = (i: number, j: number) => {
    const o = i * 12, mx = (all[o] + all[o + 3] + all[o + 6] + all[o + 9]) / 4, my = (all[o + 1] + all[o + 4] + all[o + 7] + all[o + 10]) / 4, mz = (all[o + 2] + all[o + 5] + all[o + 8] + all[o + 11]) / 4;
    for (let c = 0; c < 4; c++) {
      const q = j * 12 + c * 3;
      if (Math.abs((all[q] - mx) * facing[i * 3] + (all[q + 1] - my) * facing[i * 3 + 1] + (all[q + 2] - mz) * facing[i * 3 + 2]) > reach) return false;
    }
    return true;
  };
  /** Whether any edge of face i (its four sides and the cut across it) passes through either triangle of face j.
   * `shared`: the two are faces of one meeting, and share its line (the side from corner 3 to corner 0): then
   * that side is not tried, and the sides and the cut that start on it are tried from a tenth of the way along. */
  const start = new Float64Array(3);
  const through = (i: number, j: number, shared: boolean) => {
    const a = corner(j, 0), b = corner(j, 1), c = corner(j, 2), d = corner(j, 3);
    for (const [first, second] of [[0, 1], [1, 2], [3, 2], [0, 3], [0, 2]]) {
      if (shared && second === 3) continue;
      let p = corner(i, first);
      const q = corner(i, second);
      if (shared && first !== 1) { for (let k = 0; k < 3; k++) start[k] = p[k] + .1 * (q[k] - p[k]); p = start; }
      if (pierces(p, q, a, b, c) || pierces(p, q, a, c, d)) return true;
    }
    return false;
  };
  const crossed = new Uint8Array(count), told = new Set<string>();
  for (let i = 0; i < count; i++) for (let j = i + 1; j < count; j++) {
    if (keys[i] === keys[j]) {
      // One seam: only two of its ribbon's faces that stand well apart at the form.
      if (whose[i] < 0 || whose[j] < 0) continue;
      if (Math.hypot(all[i * 12] + all[i * 12 + 3] - all[j * 12] - all[j * 12 + 3], all[i * 12 + 1] + all[i * 12 + 4] - all[j * 12 + 1] - all[j * 12 + 4], all[i * 12 + 2] + all[i * 12 + 5] - all[j * 12 + 2] - all[j * 12 + 5]) <= 2 * run) continue;
    }
    // (Two faces of one meeting share its line, and touch there: they are tried away from it.)
    const shared = keys[i] !== keys[j] && whose[i] < 0 && whose[j] < 0 && from[-1 - whose[i]][0] === from[-1 - whose[j]][0];
    let apart = false;
    for (let k = 0; k < 3; k++) if (boxes[i * 6 + k] > boxes[j * 6 + 3 + k] || boxes[j * 6 + k] > boxes[i * 6 + 3 + k]) apart = true;
    // (Two faces of one seam in one plane, within ten degrees, with its pieces to the same sides, do not cross:
    // they are the same flat face met twice, as where a flat seam's wall from under a chin laps its wall from the
    // chest. The points' scatter alone would have them pierce. Two different seams so close to one plane are
    // tried all the same: where they cross, the piece between them is pinched to nothing, however shallow the
    // angle; and where one seam's pieces stand to opposite sides, the plaster cannot be both.)
    if (apart || (keys[i] === keys[j] && facing[i * 3] * facing[j * 3] + facing[i * 3 + 1] * facing[j * 3 + 1] + facing[i * 3 + 2] * facing[j * 3 + 2] >= FLAT && onePlane(i, j) && onePlane(j, i))) continue;
    if (!(through(i, j, shared) || through(j, i, shared))) continue;
    crossed[i] = crossed[j] = 1;
    const low = Math.min(keys[i], keys[j]), high = Math.max(keys[i], keys[j]), name = `${low}:${high}`;
    if (!told.has(name)) { told.add(name); crossings.push([low >> 8, low & 255, high >> 8, high & 255]); }
  }
  crossings.sort((p, q) => p[0] - q[0] || p[1] - q[1] || p[2] - q[2] || p[3] - q[3]);
  const red = (n: number) => { if (n >= 0 && fins[n * FIN + 9] >= 0) { fins[n * FIN + 9] = -1; seams.why[n] = SEAM.cross; if (seams.spare) { seams.spare[n * 2] = -1; seams.spare[n * 2 + 1] = 0; } } };
  for (let i = 0; i < count; i++) {
    if (!crossed[i]) continue;
    if (whose[i] >= 0) { red(seams.next[whose[i]]); red(whose[i]); continue; }
    // A meeting's face: the fin it runs to, and the seam's fins nearer the meeting than that.
    const [at, k] = from[-1 - whose[i]], meeting = seams.meetings![at], end = meeting.ends[k];
    red(end);
    for (let n = 0; n < total; n++) {
      if (!zone?.[n] || seams.of[n * 2] !== meeting.pairs[k][0] || seams.of[n * 2 + 1] !== meeting.pairs[k][1]) continue;
      if (Math.hypot(fins[n * FIN] - meeting.at[0], fins[n * FIN + 1] - meeting.at[1], fins[n * FIN + 2] - meeting.at[2]) <= meeting.far[k]) red(n);
    }
  }
}

/** The risers of the fins that are sound so far, against the form: a fin whose riser runs back into the form
 * within the wall (a ribbon that rises from one part of the surface into another) is marked `SEAM.form`, red, and
 * the seams are counted again. `inside(at)`: for each place (xyz each), the form's own field there (above zero
 * outside the form, below it inside); `slope`: how fast that field changes at most for each unit moved (1 for a
 * true distance; a field that changes faster would otherwise over-read a depth, one that changes slower
 * under-read it: the depth is the field's value divided by this). The riser is tested every spacing from one
 * spacing out to the wall, and counts as in the form once a place is a quarter of a spacing deep: a riser that
 * leans along a hollow surface dips a hair under it by the points' scatter. So a part of the form a spacing and
 * a half thick or more that crosses a riser is found; a thinner one may pass between two places. Whether any changed. */
export async function seamsAgainstForm(seams: Seams, wall: number, spacing: number, inside: (at: Float32Array) => ArrayLike<number> | Promise<ArrayLike<number>>, slope = 1): Promise<boolean> {
  const fins = seams.fins, total = fins.length / FIN, sound: number[] = [];
  for (let n = 0; n < total; n++) if (fins[n * FIN + 9] >= 0) sound.push(n);
  const steps = Math.max(1, Math.floor(wall / spacing));
  if (!sound.length) return false;
  const at = new Float32Array(sound.length * steps * 3);
  // (From the wall inwards, a spacing apart: the last place is the top of the wall itself.)
  sound.forEach((n, i) => { for (let k = 0; k < steps; k++) for (let a = 0; a < 3; a++) at[(i * steps + k) * 3 + a] = fins[n * FIN + a] + (wall - k * spacing) * fins[n * FIN + 6 + a]; });
  const values = await inside(at), deep = -spacing / 4 * (slope > 0 ? slope : 1);
  let changed = false;
  sound.forEach((n, i) => {
    let deepest = Infinity;
    for (let k = 0; k < steps; k++) deepest = Math.min(deepest, values[i * steps + k]);
    if (deepest < deep) { fins[n * FIN + 9] = -1; seams.why[n] = SEAM.form; changed = true; }
  });
  if (changed) countSeams(seams, spacing);
  return changed;
}

/** The seams counted from their fins as they now stand: for each pair, its stretches without draft and its
 * stretches not judged (`Seams.pairs`). Flagged fins of one seam within `LINK` spacings of each other are one
 * stretch, joined through one another; a stretch with a fin in it that was judged and found without draft (at the
 * form, along the wall or against the form) is one without draft; a stretch of fins none of which could be
 * judged is said as that. The pairs too short to be seams keep their place in `short`. */
export function countSeams(seams: Seams, spacing: number): void {
  const fins = seams.fins, total = fins.length / FIN, link = LINK * spacing, link2 = link * link;
  const cellsOf = new Map<string, number[]>(), cellAt = (n: number, k: number) => Math.floor(fins[n * FIN + k] / link), key = (n: number) => seams.of[n * 2] * 256 + seams.of[n * 2 + 1];
  const tally = new Map<number, number>();
  for (let n = 0; n < total; n++) {
    tally.set(key(n), (tally.get(key(n)) ?? 0) + 1);
    if (!(fins[n * FIN + 9] < 0)) continue;
    const at = `${key(n)}:${cellAt(n, 0)}:${cellAt(n, 1)}:${cellAt(n, 2)}`, here = cellsOf.get(at);
    if (here) here.push(n); else cellsOf.set(at, [n]);
  }
  const parent = new Int32Array(total).map((_, n) => n);
  const root = (n: number) => { while (parent[n] !== n) { parent[n] = parent[parent[n]]; n = parent[n]; } return n; };
  for (let n = 0; n < total; n++) {
    if (!(fins[n * FIN + 9] < 0)) continue;
    const x = cellAt(n, 0), y = cellAt(n, 1), z = cellAt(n, 2);
    for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) for (const m of cellsOf.get(`${key(n)}:${x + dx}:${y + dy}:${z + dz}`) ?? []) {
      if (m >= n) continue;
      // (Not across a thin part: the two faces' fins rise opposite ways.)
      if (fins[m * FIN + 6] * fins[n * FIN + 6] + fins[m * FIN + 7] * fins[n * FIN + 7] + fins[m * FIN + 8] * fins[n * FIN + 8] < -.5) continue;
      if ((fins[m * FIN] - fins[n * FIN]) ** 2 + (fins[m * FIN + 1] - fins[n * FIN + 1]) ** 2 + (fins[m * FIN + 2] - fins[n * FIN + 2]) ** 2 <= link2) parent[root(m)] = root(n);
    }
  }
  const judged = new Uint8Array(total);
  for (let n = 0; n < total; n++) if (fins[n * FIN + 9] < 0 && fins[n * FIN + 9] !== UNJUDGED) judged[root(n)] = 1;
  const stretches = new Map<number, number>(), unjudged = new Map<number, number>();
  for (let n = 0; n < total; n++) if (fins[n * FIN + 9] < 0 && root(n) === n) { const into = judged[n] ? stretches : unjudged; into.set(key(n), (into.get(key(n)) ?? 0) + 1); }
  seams.pairs = [...tally.keys()].sort((p, q) => p - q).map(pair => [pair >> 8, pair & 255, tally.get(pair)!, stretches.get(pair) ?? 0, unjudged.get(pair) ?? 0]);
}

/** The joggle and the bearing land of a seam face (docs/matrix-seams.md, step 3), in the lengths the seams are
 * in: the land's width at the cavity edge; the waves' pitch, ridge to ridge along the parting line, and their
 * height, hollow to ridge; and the relief beyond the land (kept for the blocks: far too small to draw). */
export type Joggle = { land: number; pitch: number; height: number; relief: number };
/** The sizes guessed until the seam test kit is cast, in millimetres. */
export const JOGGLE: Joggle = { land: 4, pitch: 30, height: 3, relief: .2 };
/** The waves run in from nothing at the land's edge to their full height over this part of a pitch, as half a
 * wave does along the line: so the waved face is nowhere steeper that way than along the line. */
export const JOGGLE_RUN_IN = .25;

/** How steep the waved face is at its steepest, against the plain face (radians): a rounded wave of `height`
 * from hollow to ridge and `pitch` from ridge to ridge, half the height times a sine, is steepest midway up its
 * flank, by pi times the height over the pitch. (17.4 degrees for 3 mm in 30.) */
export function joggleFlank(joggle: { pitch: number; height: number }): number {
  return joggle.pitch > 0 && joggle.height > 0 ? Math.atan(Math.PI * joggle.height / joggle.pitch) : 0;
}

/** Whether a face with `low` along the pulls and narrowed to `tight` (a fin's two numbers in `Seams.spare`) has
 * draft to spare for waves that steep. The waved face's normal stands off the plain face's by the flank's angle
 * at most, to any side (ridges run out along the riser, and run in after the land no steeper), so the waved
 * face keeps the seam's draft against a pull wherever the plain face has the seam's draft and the flank's angle
 * together: 5 and 17.4 degrees, 22.4. Where the face narrows as it rises, the waves are pressed together and
 * their flanks steeper by as much. */
export function joggleFits(low: number, tight: number, flank: number): boolean {
  if (!(tight > 0) || !(flank > 0)) return false;
  const steep = Math.atan(Math.tan(flank) / Math.min(1, tight)), need = Math.asin(SEAM_DRAFT) + steep;
  return need < Math.PI / 2 && low >= Math.sin(need);
}

/** Lays the joggle along the seams: which stretches carry waves, and where each fin stands on its wave
 * (`Seams.wave`), with how many waved stretches each seam has (the last number of its `pairs`).
 * - A fin can carry waves if it is sound all the way out and has draft to spare for them (`joggleFits`, from
 *   what `judgeWall` kept).
 * - A stretch is a run of such fins, each the next of the one before. It carries waves if it is at least one
 *   pitch long; then it holds a whole number of waves, no shorter than the pitch asked, rising from nothing at
 *   either end (or running right round a closed border). Shorter stretches stay plain.
 * - With no height or no pitch, or a wall too thin for the land and the waves' run in, every seam is plain.
 * - A fin that two fins run into is plain, and ends the stretches on either side of it.
 * Whatever is red, not judged or in doubt is plain: a wave is never laid where the draft is not known to spare.
 * `Seams.unfit` says when the sizes themselves leave no room for waves. */
export function layJoggle(seams: Seams, joggle: Joggle, wall: number): void {
  const fins = seams.fins, total = fins.length / FIN, flank = joggleFlank(joggle), spare = seams.spare;
  // (Seams judged without the wall have nothing kept to lay a joggle by: none is laid, and none is said.)
  if (!spare) return;
  const wave = seams.wave = new Float32Array(total);
  for (const pair of seams.pairs) { pair[4] ??= 0; pair[5] = 0; }
  // (Waves asked for, and no room for them: the land and the waves' run in reach the wall or pass it.)
  seams.unfit = flank > 0 && !(joggle.land + JOGGLE_RUN_IN * joggle.pitch < wall);
  if (!(flank > 0) || seams.unfit) return;
  const fits = new Uint8Array(total), fed = new Uint8Array(total), done = new Uint8Array(total);
  // (Beside a meeting of three pieces the seam's face runs in from the meeting's shared line, and its draft to
  // spare there was not kept: plain, as all doubt is. Beside one that failed or was not judged the fins are red.)
  for (let n = 0; n < total; n++) if (fins[n * FIN + 9] >= 0 && !seams.zone?.[n] && joggleFits(spare[n * 2], spare[n * 2 + 1], flank)) fits[n] = 1;
  // Where two fins have the same next (each takes its nearest onward: on a border that wavers they run together),
  // that fin is left plain, and so the stretches end there, each on the plain face. Were one stretch to run into
  // the middle of another's wave, the face between them would step by as much as half the waves' height from one
  // fin to the next, far steeper than any flank that was judged. After this every stretch is a single file.
  for (let n = 0; n < total; n++) { const to = seams.next[n]; if (fits[n] && to >= 0 && fits[to]) fed[to]++; }
  for (let n = 0; n < total; n++) if (fed[n] > 1) fits[n] = 0;
  fed.fill(0);
  for (let n = 0; n < total; n++) if (fits[n] && seams.next[n] >= 0 && fits[seams.next[n]]) fed[seams.next[n]] = 1;
  const step = (n: number, m: number) => Math.hypot(fins[m * FIN] - fins[n * FIN], fins[m * FIN + 1] - fins[n * FIN + 1], fins[m * FIN + 2] - fins[n * FIN + 2]);
  const waved = new Map<number, number>(), chain: number[] = [], far: number[] = [];
  /** The stretch that begins at `head`: its fins in turn, and how far along each stands. */
  const lay = (head: number) => {
    chain.length = 0; far.length = 0;
    let at = head, length = 0, closed = false;
    for (;;) {
      chain.push(at); far.push(length); done[at] = 1;
      const to = seams.next[at];
      if (to < 0 || !fits[to]) break;
      length += step(at, to);
      if (to === head) { closed = true; break; }
      if (done[to]) break;
      at = to;
    }
    const waves = Math.floor(length / joggle.pitch);
    if (waves < 1) return;
    for (let k = 0; k < chain.length; k++) wave[chain[k]] = Math.sin(2 * Math.PI * waves * far[k] / length);
    // (An open stretch ends on the plain face: its last fin stands a whole number of waves along.)
    if (!closed) wave[chain[chain.length - 1]] = 0;
    const key = seams.of[head * 2] * 256 + seams.of[head * 2 + 1];
    waved.set(key, (waved.get(key) ?? 0) + 1);
  };
  // Open stretches from their first fin; then what is left: closed borders, from any fin of theirs.
  for (let n = 0; n < total; n++) if (fits[n] && !fed[n]) lay(n);
  for (let n = 0; n < total; n++) if (fits[n] && !done[n]) lay(n);
  for (const pair of seams.pairs) pair[5] = waved.get(pair[0] * 256 + pair[1]) ?? 0;
}

/** The ribbons to draw for an arrangement's seams: a see-through face from each fin to the next along its seam,
 * from the form out to `wall` along each fin's rising direction (a fin with none before or after it: a face of
 * its own, `half` to either side along the parting line). Six corners a face (two triangles), xyz each, and a
 * colour for each corner: `slate` at a fin whose seam has its draft, `red` at one that has none. With `piece`
 * (0 or more), only that piece's seams.
 *
 * With `joggle` (and the joggle laid, `layJoggle`): each face is cut across at the land's edge, and the band
 * from the form to there is the land's own colour where the seam is sound. Where the seam carries waves, the
 * face beyond the land is cut across three times more as the waves run in, and each corner stands off the plain
 * face by its fin's place on the wave; ridges are drawn lighter and hollows darker, so the waves read as
 * stripes running out to the wall (the ribbons are drawn without light). Two faces from fin to fin where the
 * seam is plain, five where it is waved. */
export function seamRibbons(seams: Seams, wall: number, half: number, piece = -1, slate: Vec = [.44, .5, .56], red: Vec = [.9, .16, .13],
  joggle: Joggle | null = null, land: Vec = [.56, .74, .92], tone = .2): { positions: Float32Array; colours: Float32Array; faces: number } {
  const total = seams.fins.length / FIN, fins = seams.fins, shown = (n: number) => piece < 0 || seams.of[n * 2] === piece || seams.of[n * 2 + 1] === piece;
  const joined = new Uint8Array(total), wave = joggle ? seams.wave : undefined;
  // The heights a face is cut across at: plain, and waved.
  const edge = joggle && joggle.land > 0 && joggle.land < wall ? joggle.land : 0, runIn = joggle ? JOGGLE_RUN_IN * joggle.pitch : 0;
  const plain = edge ? [0, edge, wall] : [0, wall], rows = wave && edge + runIn < wall ? [...(edge ? [0] : []), edge, edge + runIn / 3, edge + runIn * 2 / 3, edge + runIn, wall] : plain;
  const waved = (n: number, m: number) => !!wave && rows !== plain && (wave[n] !== 0 || wave[m] !== 0) && fins[n * FIN + 9] >= 0 && fins[m * FIN + 9] >= 0;
  let faces = 0;
  for (let n = 0; n < total; n++) if (shown(n) && seams.next[n] >= 0) { joined[n] = joined[seams.next[n]] = 1; faces += (waved(n, seams.next[n]) ? rows : plain).length - 1; }
  for (let n = 0; n < total; n++) if (shown(n) && !joined[n]) faces += plain.length - 1;
  const positions = new Float32Array(faces * 18), colours = new Float32Array(faces * 18);
  let o = 0;
  /** A corner: at fin `n`, `side` halves along its line and `up` along its rise; on the land's band or beyond
   * it; and, on a waved face, moved off the plain one by the fin's place on the wave, as far as the waves have
   * run in at that height. */
  const corner = (n: number, side: number, up: number, band: boolean, lift: boolean) => {
    const f = n * FIN, sound = fins[f + 9] >= 0, colour = !sound ? red : band ? land : slate;
    const part = lift && sound && up > edge ? wave![n] * (up >= edge + runIn ? 1 : .5 - .5 * Math.cos(Math.PI * (up - edge) / runIn)) : 0, off = joggle ? part * joggle.height / 2 : 0;
    // (The face's normal: square to the line and the rise.)
    const nx = fins[f + 4] * fins[f + 8] - fins[f + 5] * fins[f + 7], ny = fins[f + 5] * fins[f + 6] - fins[f + 3] * fins[f + 8], nz = fins[f + 3] * fins[f + 7] - fins[f + 4] * fins[f + 6];
    const normal = [nx, ny, nz], shade = sound && !band ? part * tone : 0;
    for (let k = 0; k < 3; k++) { positions[o + k] = fins[f + k] + side * half * fins[f + 3 + k] + up * fins[f + 6 + k] + off * normal[k]; colours[o + k] = Math.min(1, Math.max(0, colour[k] + shade)); }
    o += 3;
  };
  for (let n = 0; n < total; n++) {
    if (!shown(n)) continue;
    const m = seams.next[n];
    if (m >= 0) {
      const lift = waved(n, m), cuts = lift ? rows : plain;
      for (let k = 0; k + 1 < cuts.length; k++) {
        const low = cuts[k], high = cuts[k + 1], band = edge > 0 && high <= edge;
        corner(n, 0, low, band, lift); corner(m, 0, low, band, lift); corner(m, 0, high, band, lift); corner(n, 0, low, band, lift); corner(m, 0, high, band, lift); corner(n, 0, high, band, lift);
      }
    } else if (!joined[n]) for (let k = 0; k + 1 < plain.length; k++) {
      const low = plain[k], high = plain[k + 1], band = edge > 0 && high <= edge;
      corner(n, -1, low, band, false); corner(n, 1, low, band, false); corner(n, 1, high, band, false); corner(n, -1, low, band, false); corner(n, 1, high, band, false); corner(n, -1, high, band, false);
    }
  }
  return { positions, colours, faces };
}
