// Matrix's pour opening and spare, step 3 of the mother mould (docs/matrix-mother.md, pick 16; section 10 of
// docs/matrix-design.md). Worked out on Matrix's worker with the wall, only while the Mother tick asks for it (pick
// 29); the page only places the triangles and says the words.
//
// - The opening is at the form's highest point along the scene's up (decision 6): a round opening 25 mm across, its
//   middle straight over that point, where the form's top meets the funnel's foot.
// - The spare is a funnel standing on it, 30 mm tall over the form's top, widening to 45 mm: its sides lean about 18
//   degrees from the up, so the clay left in it lifts straight out upwards. Where the plaster over the top is thicker
//   than that, the funnel is carried on up through it, its sides drafted 5 degrees, until it is clear (pick 31).
// - It is carved into the plaster pieces it crosses, each piece's share split from the next along their seams as they
//   stand where the funnel crosses them (the plaster's own sharing, sampled in 48 ways round, pick 33).
// - Where the plaster's outside stands lower than the spare's top, the plaster rises round the funnel as a collar, its
//   lip 5 mm thick at the top, its side drafted 5 degrees (pick 32). That lip is what the mother mould's hole, 10 mm
//   wider than the spare's top, fits round: the hole follows the collar's side down through the mother mould
//   (`spareHole`), so the halves lift off clear of it.
// - The filling and draining check (section 10 of the design): standing with the opening up, slip fills from below
//   and the air must rise out through the opening; turned over, the slip must run out through it. Both fail at the
//   same places: a high point of the inside other than the opening, under which air is caught while filling and in
//   which slip stays when the mould is turned over to drain. Found on the surface's points as the peaks that are
//   higher than where they would spill over into the rest (a peak's depth: its height over that spill), the deepest
//   named (`fillDrain`).
import type { BackFrame } from './matrix-backs';
import type { BlockFrame } from './matrix-blocks';
import { inBlock } from './matrix-blocks';
import type { Shell } from './matrix-wall';

/** The opening across, the spare's height over the form's top and its width there, in millimetres (pick 16); the
 * mother mould's hole is this much wider than the spare's top. */
export const SPARE_OPENING_MM = 25, SPARE_TALL_MM = 30, SPARE_TOP_MM = 45, SPARE_HOLE_MM = 10;
/** The scene's up (y), along which the opening is placed and the mould stands to be filled (decision 6). */
export const SPARE_UP = [0, 1, 0] as const;
/** The draft on what Matrix shapes (decision 2): 5 degrees, as its tangent. */
const DRAFT = Math.tan(5 * Math.PI / 180);
/** How many ways round the funnel is divided (and its shares split between pieces). */
export const SPARE_WAYS = 48;
/** A high point catches air and holds slip when it stands this much above where it would spill over (pick 34), or
 * the points' spacing where that is more (the surface is known only to its points). */
export const POCKET_MM = 2;
/** A high point counts only where the surface there faces up (its normal's rise over this): a hollow open downwards
 * (a nostril, a hollow base) has its highest point facing down, and the inside of the form is below it, not under a
 * dome. */
export const POCKET_FACING = .2;
/** The form's top is called narrower than the opening where it falls away by more than this under the opening's
 * edge: the cast then loses that much of its top to the spare. */
export const NARROW_MM = 3;
/** The filling and draining check looks at no more than about this many of the surface's points. */
const FILL_POINTS = 16000;

type Vec = [number, number, number];

/** The opening and the spare as laid on the form, before the plaster is known: its middle on the up through the
 * form's highest point, at the height of the funnel's foot (`at`); the form's highest point; how far the form falls
 * away under the opening's edge (`sag`); the opening's and the spare's radius at 30 mm (`open`, `wide`); its height
 * from the foot to 30 mm over the top (`tall`); the lip (half the hole's extra width); the millimetre. Scene units. */
export type SpareFrame = { at: Vec; highest: Vec; sag: number; open: number; wide: number; tall: number; lip: number; unit: number };

/** The opening laid on the form (`points`: place and outward normal, six floats each): at its highest point along
 * the scene's up. Null where there are no points. */
export function spareFrame(points: Float32Array, count: number, unit: number, spacing: number): SpareFrame | null {
  const mm = unit > 0 ? unit : 1;
  let best = -1, hi = -Infinity;
  for (let i = 0; i < count; i++) {
    const o = i * 6, y = points[o + 1];
    if (!(Number.isFinite(points[o]) && Number.isFinite(y) && Number.isFinite(points[o + 2]))) continue;
    if (y > hi) { hi = y; best = i; }
  }
  if (best < 0) return null;
  // (A flat top, or several places equally high: of the points within half a spacing (or half a millimetre) of the
  // top that join the highest one, neighbour to neighbour, the one nearest their middle.)
  {
    const near = Math.max(spacing / 2, .5 * mm), step = Math.max(2 * spacing, 1e-9), top: number[] = [];
    for (let i = 0; i < count; i++) { const o = i * 6; if (points[o + 1] >= hi - near && Number.isFinite(points[o]) && Number.isFinite(points[o + 2])) top.push(i); }
    if (top.length > 1) {
      // (Joined by cells of the plan two spacings wide: each point looks at the nine cells round its own.)
      const cells = new Map<number, number[]>(), key = (x: number, z: number) => x * 73856093 ^ z * 19349663;
      top.forEach((i, q) => { const k = key(Math.floor(points[i * 6] / step), Math.floor(points[i * 6 + 2] / step)); const list = cells.get(k); if (list) list.push(q); else cells.set(k, [q]); });
      const joined = new Uint8Array(top.length), queue = [top.indexOf(best)];
      joined[queue[0]] = 1;
      while (queue.length) {
        const a = top[queue.pop()!], cx = Math.floor(points[a * 6] / step), cz = Math.floor(points[a * 6 + 2] / step);
        for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (const q of cells.get(key(cx + dx, cz + dz)) ?? []) {
          if (!joined[q] && Math.hypot(points[top[q] * 6] - points[a * 6], points[top[q] * 6 + 2] - points[a * 6 + 2]) <= step) { joined[q] = 1; queue.push(q); }
        }
      }
      let cx = 0, cz = 0, n = 0;
      top.forEach((i, q) => { if (joined[q]) { cx += points[i * 6]; cz += points[i * 6 + 2]; n++; } });
      cx /= n; cz /= n;
      let nearest = Infinity;
      top.forEach((i, q) => { const d = Math.hypot(points[i * 6] - cx, points[i * 6 + 2] - cz); if (joined[q] && d < nearest) { nearest = d; best = i; } });
    }
  }
  const x0 = points[best * 6], z0 = points[best * 6 + 2], open = SPARE_OPENING_MM / 2 * mm, wide = SPARE_TOP_MM / 2 * mm;
  // The foot: where the form's top stands under the opening's edge, seen from above (in each of 24 ways round, the
  // highest of the upper surface there; the lowest of those); where the ring has no surface in some way (a form
  // narrower than the opening), the same over the whole opening.
  const near = Math.max(spacing, .5 * mm), ways = 24, ringTop = new Float64Array(ways).fill(-Infinity), underTop = new Float64Array(ways).fill(-Infinity);
  for (let i = 0; i < count; i++) {
    const o = i * 6;
    if (!(points[o + 4] > 0)) continue;
    const dx = points[o] - x0, dz = points[o + 2] - z0, r = Math.hypot(dx, dz), y = points[o + 1];
    if (!Number.isFinite(r) || !Number.isFinite(y) || r > open + near) continue;
    const way = Math.min(ways - 1, Math.floor((Math.atan2(dz, dx) / (2 * Math.PI) + .5) * ways));
    if (Math.abs(r - open) <= near && y > ringTop[way]) ringTop[way] = y;
    if (r > near && y > underTop[way]) underTop[way] = y;
  }
  const lowest = (tops: Float64Array) => tops.every(Number.isFinite) ? Math.min(...tops) : NaN;
  const ring = lowest(ringTop), under = lowest(underTop);
  const foot = Number.isFinite(ring) ? ring : Number.isFinite(under) ? under : hi, sag = Math.max(0, hi - foot);
  return { at: [x0, foot, z0], highest: [x0, hi, z0], sag, open, wide, tall: SPARE_TALL_MM * mm + sag, lip: SPARE_HOLE_MM / 2 * mm, unit: mm };
}

/** The plaster the spare is carved into: whether a place is in it, and whose it is there (a piece, or −1); about how
 * finely it is known. */
export type SparePlaster = { has(x: number, y: number, z: number): boolean; owner(x: number, y: number, z: number): number; cell: number;
  /** The highest the plaster reaches along the scene's up (y), from its box: nothing of it is above. */
  top: number };

/** Bilinear over a plan's nodes (x fastest); NaN off the plan. */
function bilinear(values: ArrayLike<number>, nu: number, nv: number, fx: number, fy: number): number {
  if (!(fx >= 0 && fy >= 0 && fx <= nu - 1 && fy <= nv - 1)) return NaN;
  const i = Math.min(nu - 2, Math.floor(fx)), j = Math.min(nv - 2, Math.floor(fy)), x = fx - i, y = fy - j, n = i + nu * j;
  return (values[n] * (1 - x) + values[n + 1] * x) * (1 - y) + (values[n + nu] * (1 - x) + values[n + nu + 1] * x) * y;
}

/** The backs of three pieces or more (matrix-backs.ts) as the plaster: between their drafted top and underside as
 * drawn; whose it is by their grid (a cell's own piece, or outside the backs or in the form the nearest surface's, as
 * Make blocks shares it: matrix-make.ts `backSolids`), the grid's nearest cell where the place is off it. */
export function backPlaster(frame: BackFrame, piece: ArrayLike<number>): SparePlaster {
  const { e1, e2, m, u0, v0, z0, g, nu, nv, nz, label, nearest, drawnUpper, drawnLower } = frame;
  const plan = (x: number, y: number, z: number) => [e1[0] * x + e1[1] * y + e1[2] * z, e2[0] * x + e2[1] * y + e2[2] * z, m[0] * x + m[1] * y + m[2] * z];
  let top = -Infinity;
  for (const a of [u0, u0 + (nu - 1) * g]) for (const b of [v0, v0 + (nv - 1) * g]) for (const c of [z0, z0 + (nz - 1) * g]) top = Math.max(top, e1[1] * a + e2[1] * b + m[1] * c);
  return {
    cell: g, top,
    has(x, y, z) {
      const [u, v, h] = plan(x, y, z), fx = (u - u0) / g, fy = (v - v0) / g;
      return h < bilinear(drawnUpper, nu, nv, fx, fy) && h > bilinear(drawnLower, nu, nv, fx, fy);
    },
    owner(x, y, z) {
      const [u, v, h] = plan(x, y, z), clamp = (value: number, most: number) => Math.min(most, Math.max(0, Math.round(value)));
      const c = clamp((u - u0) / g, nu - 1) + nu * (clamp((v - v0) / g, nv - 1) + nv * clamp((h - z0) / g, nz - 1));
      if (label[c] < 254) return label[c];
      const p = nearest[c];
      return p >= 0 && piece[p] < 254 ? piece[p] : -1;
    },
  };
}

/** The two chamfered blocks (matrix-blocks.ts) as the plaster: inside either block; whose it is by the side of the
 * parting it lies on (piece 1's block above it along the axis, piece 2's below). */
export function blockPlaster(frame: BlockFrame): SparePlaster {
  const { e1, e2, d, u0, v0, g, nu, nv, parting } = frame;
  let top = -Infinity;
  for (const a of [u0, u0 + (nu - 1) * g]) for (const b of [v0, v0 + (nv - 1) * g]) for (const c of [-frame.back[1], frame.back[0]]) top = Math.max(top, e1[1] * a + e2[1] * b + d[1] * c);
  return {
    cell: g, top,
    has: (x, y, z) => inBlock(frame, 0, x, y, z, 0) || inBlock(frame, 1, x, y, z, 0),
    owner(x, y, z) {
      const u = e1[0] * x + e1[1] * y + e1[2] * z, v = e2[0] * x + e2[1] * y + e2[2] * z, w = d[0] * x + d[1] * y + d[2] * z;
      const fx = Math.min(nu - 1, Math.max(0, (u - u0) / g)), fy = Math.min(nv - 1, Math.max(0, (v - v0) / g));
      return w >= bilinear(parting, nu, nv, fx, fy) ? 0 : 1;
    },
  };
}

/** The spare laid into the plaster: its frame, its top's height over the foot (`height`: at least `tall`, more where
 * the plaster is thicker), and for each of `SPARE_WAYS` ways round: whose plaster it is carved into (−1: none
 * found), and the plaster's outside height there at the collar's side (the collar rises from it to the top). */
export type SpareLayout = SpareFrame & { height: number; owners: Int16Array; outside: Float32Array; cell: number };

/** The funnel's radius at height `a` over its foot: from the opening at the foot to the spare's width at `tall`,
 * and on up, drafted 5 degrees, where it is carried through thicker plaster. */
export function spareRadius(s: SpareFrame, a: number): number {
  return a <= s.tall ? s.open + (s.wide - s.open) * Math.max(0, a) / s.tall : s.wide + (a - s.tall) * DRAFT;
}
/** The collar's outside at height `a` (and the mother mould's hole round it): the lip past the spare's top at its
 * top, drafted 5 degrees below it; above the top, the hole stays as wide as at the top. */
export function collarRadius(s: SpareLayout, a: number): number {
  return spareRadius(s, s.height) + s.lip + Math.max(0, s.height - a) * DRAFT;
}

/** A place in the spare's own terms: its height over the foot, and how far it stands from the spare's axis. */
function local(s: SpareFrame, x: number, y: number, z: number): [number, number] {
  return [y - s.at[1], Math.hypot(x - s.at[0], z - s.at[2])];
}
/** A place at height `a` over the foot, `r` from the axis, `t` radians round (from x towards z). */
function placeAt(s: SpareFrame, a: number, r: number, t: number): Vec {
  return [s.at[0] + r * Math.cos(t), s.at[1] + a, s.at[2] + r * Math.sin(t)];
}

/** The spare laid into `plaster` (see the file's head). The plaster is looked for up to the top of its box, so that
 * however thick it stands over the form the funnel is carried through it (`reach`, a few walls, is the least looked). */
export function layOutSpare(s: SpareFrame, plaster: SparePlaster, reach: number): SpareLayout {
  const above = Number.isFinite(plaster.top) ? plaster.top - s.at[1] : -Infinity;
  const most = Math.max(s.tall + Math.max(0, reach), above + plaster.cell), step = Math.max(Math.min(s.unit, plaster.cell / 2), most / 4000, 1e-6 * Math.max(1, s.tall));
  // (The plaster's outside over a place on the plan: the highest place along the up, under `most`, that is in it.)
  const outsideAt = (r: number, t: number, radius?: (a: number) => number) => {
    for (let a = most; a >= 0; a -= step) { const p = placeAt(s, a, radius ? radius(a) : r, t); if (plaster.has(p[0], p[1], p[2])) return a; }
    return -Infinity;
  };
  // The spare's top: 30 mm over the form's top, or where the plaster over the funnel ends, if higher.
  let height = s.tall;
  for (let w = 0; w < 16; w++) {
    const t = w * Math.PI / 8;
    for (const r of [0, s.open, s.wide]) height = Math.max(height, outsideAt(r, t));
  }
  const layout: SpareLayout = { ...s, height, owners: new Int16Array(SPARE_WAYS).fill(-1), outside: new Float32Array(SPARE_WAYS), cell: plaster.cell };
  for (let w = 0; w < SPARE_WAYS; w++) {
    const t = (w + .5) * 2 * Math.PI / SPARE_WAYS;
    // (The plaster's outside along the collar's side; nothing there at all, the collar stands from the foot.)
    layout.outside[w] = Math.max(0, outsideAt(0, t, a => collarRadius(layout, a)));
    // Whose: the most of the samples between the funnel and the collar's side, up its height.
    const votes = new Map<number, number>();
    for (const share of [.15, .35, .55, .75, .95]) {
      const a = share * height, p = placeAt(s, a, (spareRadius(s, a) + collarRadius(layout, a)) / 2, t), k = plaster.owner(p[0], p[1], p[2]);
      if (k >= 0) votes.set(k, (votes.get(k) ?? 0) + 1);
    }
    let most = 0;
    for (const [k, n] of votes) if (n > most || (n === most && k < layout.owners[w])) { most = n; layout.owners[w] = k; }
  }
  // (A way no piece was found for takes the nearest way's that has one.)
  if (layout.owners.some(k => k >= 0)) {
    const found = layout.owners.slice();
    for (let w = 0; w < SPARE_WAYS; w++) {
      if (found[w] >= 0) continue;
      for (let q = 1; q < SPARE_WAYS; q++) { const k = found[(w + q) % SPARE_WAYS] >= 0 ? found[(w + q) % SPARE_WAYS] : found[(w - q + SPARE_WAYS) % SPARE_WAYS]; if (k >= 0) { layout.owners[w] = k; break; } }
    }
  }
  return layout;
}

/** The pieces the spare is carved into, in order. */
export function spareShares(layout: SpareLayout): number[] {
  return [...new Set(Array.from(layout.owners).filter(k => k >= 0))].sort((p, q) => p - q);
}

/** Whether a place is in what is taken out of a piece's back for the spare: the funnel itself, or (`collar`) the
 * collar's outline as well (the plaster's own face there gives way to the collar's). */
export function inSpare(layout: SpareLayout, x: number, y: number, z: number, collar: boolean): boolean {
  const [a, r] = local(layout, x, y, z), slack = .5 * layout.unit;
  if (a < -slack || a > layout.height + slack) return false;
  return r < (collar ? collarRadius(layout, a) : spareRadius(layout, a));
}

/** Whether a place is in the mother mould's hole over the spare (pick 16): round the collar, 10 mm wider than the
 * spare's top at its top, following the collar's draft below it, and straight on up above it. */
export function spareHole(layout: SpareLayout, x: number, y: number, z: number): boolean {
  const [a, r] = local(layout, x, y, z);
  return a >= 0 && r < collarRadius(layout, a);
}

/** The hole's width across at the spare's top: the spare's top and the lip on either side. */
export function holeAcross(layout: SpareLayout): number {
  return 2 * (spareRadius(layout, layout.height) + layout.lip);
}

/** A piece's shell carved for the spare (see `inSpare`): its triangles in the same order, those taken out moved to
 * the end, and how many they are, so that the page draws the shell whole without the Mother tick and carved with it
 * (only its draw range changes). A triangle goes where its middle is in the funnel, or (`owns`: the piece has a share
 * of the collar) all of it is within the collar's outline. */
export function carveShell(layout: SpareLayout, shell: Shell, owns = true): { shell: Shell; cut: number } {
  const { positions, colours, triangles } = shell, keep: number[] = [], out: number[] = [];
  for (let t = 0; t < triangles; t++) {
    const o = t * 9, cx = (positions[o] + positions[o + 3] + positions[o + 6]) / 3, cy = (positions[o + 1] + positions[o + 4] + positions[o + 7]) / 3, cz = (positions[o + 2] + positions[o + 5] + positions[o + 8]) / 3;
    // (Inside the collar's outline only for a piece with a share of it: another's face there is not covered by a collar.)
    const gone = inSpare(layout, cx, cy, cz, false) || (owns && [0, 1, 2].every(c => inSpare(layout, positions[o + c * 3], positions[o + c * 3 + 1], positions[o + c * 3 + 2], true)));
    (gone ? out : keep).push(t);
  }
  if (!out.length) return { shell, cut: 0 };
  const P = new Float32Array(positions.length), C = new Uint8Array(colours.length);
  [...keep, ...out].forEach((t, n) => { P.set(positions.subarray(t * 9, t * 9 + 9), n * 9); C.set(colours.subarray(t * 9, t * 9 + 9), n * 9); });
  return { shell: { positions: P, colours: C, triangles }, cut: out.length };
}

const LIGHT = [.35, .45, .82], PALE = [.95, .95, .92];

/** Piece `k`'s share of the spare, as triangles to draw with its shell: the funnel's inside, the collar's top lip and
 * its side down into the plaster, and the faces where its share meets another piece's. `colour`: the piece's own
 * (linear); `stripe`: striped pale this wide where it is in doubt (0: plain). Null where it has none. */
export function spareShell(layout: SpareLayout, k: number, colour: ArrayLike<number>, stripe = 0): Shell | null {
  const W = SPARE_WAYS, owners = layout.owners;
  if (!owners.some(owner => owner === k)) return null;
  const { height, tall } = layout, unit = layout.unit;
  // Heights: up the funnel to 30 mm over the top, then on up to the spare's top, about every 3 mm.
  const rings: number[] = [], below = Math.max(4, Math.ceil(Math.min(tall, height) / (3 * unit))), above = height > tall ? Math.max(1, Math.ceil((height - tall) / (3 * unit))) : 0;
  for (let i = 0; i <= below; i++) rings.push(Math.min(tall, height) * i / below);
  for (let i = 1; i <= above; i++) rings.push(tall + (height - tall) * i / above);
  const out: number[] = [], tints: number[] = [];
  const put = (a: Vec, b: Vec, c: Vec, shade: number) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz);
    if (!(l > 0)) return;
    const lit = (.62 + .26 * (nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]) / l) * shade;
    const pale = stripe > 0 && Math.floor((a[0] + b[0] + c[0] + a[1] + b[1] + c[1] + a[2] + b[2] + c[2]) / 3 / stripe) % 2 === 0;
    out.push(...a, ...b, ...c);
    for (let q = 0; q < 3; q++) for (let ch = 0; ch < 3; ch++) tints.push(Math.round(255 * Math.min(1, Math.max(0, (pale ? PALE : colour)[ch] * lit))));
  };
  const quad = (a: Vec, b: Vec, c: Vec, d: Vec, shade: number) => { put(a, b, c, shade); put(a, c, d, shade); };
  for (let w = 0; w < W; w++) {
    if (owners[w] !== k) continue;
    const t0 = w * 2 * Math.PI / W, t1 = (w + 1) * 2 * Math.PI / W;
    // The funnel's inside, facing in towards its axis (wound so: up, then round the other way).
    for (let i = 0; i + 1 < rings.length; i++) {
      const a = rings[i], b = rings[i + 1], ra = spareRadius(layout, a), rb = spareRadius(layout, b);
      quad(placeAt(layout, a, ra, t0), placeAt(layout, b, rb, t0), placeAt(layout, b, rb, t1), placeAt(layout, a, ra, t1), .82);
    }
    // The collar's lip at the spare's top, facing up, and its side down to a little inside the plaster's outside.
    const top = spareRadius(layout, height), rim = collarRadius(layout, height);
    quad(placeAt(layout, height, top, t0), placeAt(layout, height, top, t1), placeAt(layout, height, rim, t1), placeAt(layout, height, rim, t0), 1);
    const low = Math.max(0, layout.outside[w] - Math.max(2 * unit, 1.5 * layout.cell));
    if (layout.outside[w] < height - 1e-9 * Math.max(1, height)) {
      const r0 = collarRadius(layout, low);
      quad(placeAt(layout, low, r0, t0), placeAt(layout, low, r0, t1), placeAt(layout, height, rim, t1), placeAt(layout, height, rim, t0), 1);
    }
    // Where its share meets another piece's: the face between the funnel and the collar's side, at the way's edge,
    // facing out of this share (so that the pieces, apart, are closed there).
    for (const [edge, t, next] of [[0, t0, (w + W - 1) % W], [1, t1, (w + 1) % W]] as const) {
      if (owners[next] === k) continue;
      const corners = [0, Math.min(tall, height), height].filter((a, i, list) => i === 0 || a > list[i - 1]);
      for (let i = 0; i + 1 < corners.length; i++) {
        const a = corners[i], b = corners[i + 1];
        const p = [placeAt(layout, a, spareRadius(layout, a), t), placeAt(layout, a, collarRadius(layout, a), t), placeAt(layout, b, collarRadius(layout, b), t), placeAt(layout, b, spareRadius(layout, b), t)];
        if (edge === 0) quad(p[0], p[1], p[2], p[3], .92); else quad(p[0], p[3], p[2], p[1], .92);
      }
    }
  }
  return { positions: Float32Array.from(out), colours: Uint8Array.from(tints), triangles: out.length / 9 };
}

/** The spare's fields for Make blocks, at world places: the funnel (negative inside, open upwards and closed at its
 * foot) and the collar's outline (negative inside, from the foot to the spare's top), each near a distance; and the
 * box (lo xyz, hi xyz) the collar stands in. */
export function spareFields(layout: SpareLayout): { cavity(x: number, y: number, z: number): number; collar(x: number, y: number, z: number): number; box: [number, number, number, number, number, number] } {
  const lean = Math.cos(Math.atan((layout.wide - layout.open) / layout.tall)), reach = collarRadius(layout, 0);
  return {
    cavity(x, y, z) { const [a, r] = local(layout, x, y, z); return Math.max((r - spareRadius(layout, a)) * lean, -a); },
    collar(x, y, z) { const [a, r] = local(layout, x, y, z); return Math.max(r - collarRadius(layout, a), a - layout.height, -a); },
    box: [layout.at[0] - reach, layout.at[1], layout.at[2] - reach, layout.at[0] + reach, layout.at[1] + layout.height, layout.at[2] + reach],
  };
}

/** What the filling and draining check found (section 10 of the design): the high points other than the opening that
 * catch air while the mould fills and hold slip when it is turned over to drain, deepest first (x, y, z of each peak,
 * and how far it stands over where it spills: four numbers each); and how many parts of the form the opening does
 * not reach at all (separate pieces of surface, or a hollow closed inside). */
export type FillCheck = { pockets: Float32Array; apart: number };

/** The filling and draining check on the surface's points (place and outward normal, six floats each), standing with
 * the scene's up up. Points within `spacing` twice over and not facing each other across a gap are neighbours; from
 * the highest down, each joins the high points its neighbours already reach; where two meet, the lower peak spills
 * there, and is a pocket if it stands over that by more than `POCKET_MM` (or the spacing). Peaks in the opening are
 * the opening's own. */
export function fillDrain(points: Float32Array, count: number, spacing: number, unit: number, spare: SpareFrame | null): FillCheck {
  const mm = unit > 0 ? unit : 1;
  let order: number[] = [];
  for (let i = 0; i < count; i++) { const o = i * 6; if (Number.isFinite(points[o]) && Number.isFinite(points[o + 1]) && Number.isFinite(points[o + 2]) && Number.isFinite(points[o + 4])) order.push(i); }
  if (!order.length) return { pockets: new Float32Array(0), apart: 0 };
  // (More points than `FILL_POINTS`: one a cell of a grid that leaves about that many, the spacing theirs. A pocket
  // shallower than the spacing is not told anyway.)
  if (order.length > FILL_POINTS) {
    const cell = spacing * Math.sqrt(order.length / FILL_POINTS), fewer: number[] = [];
    let size = 64;
    while (size < order.length * 2) size *= 2;
    const keys = new Int32Array(size * 3), used = new Uint8Array(size);
    for (const i of order) {
      const x = Math.floor(points[i * 6] / cell), y = Math.floor(points[i * 6 + 1] / cell), z = Math.floor(points[i * 6 + 2] / cell);
      let h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & (size - 1);
      while (used[h] && !(keys[h * 3] === x && keys[h * 3 + 1] === y && keys[h * 3 + 2] === z)) h = (h + 1) & (size - 1);
      if (used[h]) continue;
      used[h] = 1; keys[h * 3] = x; keys[h * 3 + 1] = y; keys[h * 3 + 2] = z; fewer.push(i);
    }
    order = fewer; spacing = cell;
  }
  const reach = 2 * Math.max(spacing, 1e-9), inverse = 1 / reach, deep = Math.max(POCKET_MM * mm, spacing);
  const height = new Float64Array(count);
  for (const i of order) height[i] = points[i * 6 + 1];
  order.sort((p, q) => height[q] - height[p]);
  // (The points by cell, chained.)
  let size = 64;
  while (size < order.length * 2) size *= 2;
  const head = new Int32Array(size).fill(-1), next = new Int32Array(count).fill(-1), cells = new Int32Array(count * 3);
  const slot = (x: number, y: number, z: number) => (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & (size - 1);
  for (const i of order) {
    const x = cells[i * 3] = Math.floor(points[i * 6] * inverse), y = cells[i * 3 + 1] = Math.floor(points[i * 6 + 1] * inverse), z = cells[i * 3 + 2] = Math.floor(points[i * 6 + 2] * inverse);
    const h = slot(x, y, z);
    next[i] = head[h]; head[h] = i;
  }
  const parent = new Int32Array(count).fill(-1), peak = new Int32Array(count).fill(-1), size2 = new Int32Array(count);
  const find = (i: number) => { let r = i; while (parent[r] !== r) r = parent[r]; while (parent[i] !== r) { const up = parent[i]; parent[i] = r; i = up; } return r; };
  const inOpening = (i: number) => !!spare && points[i * 6 + 1] >= spare.at[1] - spacing && Math.hypot(points[i * 6] - spare.at[0], points[i * 6 + 2] - spare.at[2]) <= spare.open + spacing;
  const pockets: [number, number][] = [], roots = new Int32Array(64);
  for (const p of order) {
    parent[p] = p; peak[p] = p; size2[p] = 1;
    const o = p * 6, cx = cells[p * 3], cy = cells[p * 3 + 1], cz = cells[p * 3 + 2];
    let found = 0;
    for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const x = cx + dx, y = cy + dy, z = cz + dz;
      for (let q = head[slot(x, y, z)]; q >= 0; q = next[q]) {
        if (q === p || parent[q] < 0 || cells[q * 3] !== x || cells[q * 3 + 1] !== y || cells[q * 3 + 2] !== z) continue;
        const r = q * 6, ex = points[r] - points[o], ey = points[r + 1] - points[o + 1], ez = points[r + 2] - points[o + 2];
        if (ex * ex + ey * ey + ez * ez > reach * reach) continue;
        // (Not the far side of a thin part, or a surface facing this one across a gap.)
        if (points[r + 3] * points[o + 3] + points[r + 4] * points[o + 4] + points[r + 5] * points[o + 5] < -.5) continue;
        const root = find(q);
        let seen = false;
        for (let n = 0; n < found; n++) if (roots[n] === root) { seen = true; break; }
        if (!seen && found < roots.length) roots[found++] = root;
      }
    }
    if (!found) continue;
    let best = -1;
    for (let n = 0; n < found; n++) { const r = roots[n]; if (best < 0 || height[peak[r]] > height[peak[best]]) best = r; }
    for (let n = 0; n < found; n++) {
      const r = roots[n];
      if (r === best) continue;
      const depth = height[peak[r]] - height[p];
      if (depth > deep && !inOpening(peak[r]) && points[peak[r] * 6 + 4] > POCKET_FACING) pockets.push([peak[r], depth]);
      parent[r] = best; size2[best] += size2[r];
    }
    parent[p] = best; size2[best]++;
  }
  // The parts the opening does not reach: whatever is left apart from the highest point's, if more than a few points.
  const main = find(order[0]), few = Math.max(10, order.length / 1000);
  let apart = 0;
  for (const i of order) if (parent[i] === i && i !== main && size2[i] >= few) apart++;
  pockets.sort((p, q) => q[1] - p[1]);
  const out = new Float32Array(pockets.length * 4);
  pockets.forEach(([i, depth], n) => { out.set([points[i * 6], points[i * 6 + 1], points[i * 6 + 2], depth], n * 4); });
  return { pockets: out, apart };
}

/** The pour opening and spare as the answer carries it (`MatrixWalls.spare`). Sizes in the scene's units. */
export type MatrixSpare = {
  /** The opening's middle at the form's top (xyz), and how far the form falls away under its edge. */
  at: [number, number, number]; sag: number;
  /** The opening across; the spare's height over the form's top, and its width at its top; how much the plaster
   * rises round it as a collar at the most; the mother mould's hole across. */
  across: number; tall: number; widest: number; collar: number; hole: number;
  /** Whether it is carved into the pieces (only into blocks or backs: shells of step 2 are not solid enough to carve),
   * the pieces it is carved into, each piece's share to draw with its shell (null: none), and for each piece's shell how
   * many triangles at its end are taken out for it (`carveShell`). */
  carved: boolean; pieces: number[]; shells: (Shell | null)[]; cut: number[];
  /** The filling and draining check (`fillDrain`). */
  pockets: Float32Array; apart: number;
  unit: number;
};

const listed = (pieces: number[]) => { const names = pieces.map(k => String(k + 1)); return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`; };

/** The pour opening, the spare and the filling and draining check in the line's words: "Pour: opening 25 mm across at
 * the top, spare 30 mm tall widening to 45 mm, carved into pieces 1, 2 and 3; fills and drains"; or where air would be
 * caught. `near`: the name of the shape nearest a place, or null. */
export function spareSaid(spare: MatrixSpare | undefined, near: (at: [number, number, number]) => string | null = () => null): string {
  if (!spare) return 'Pour: fetching…';
  const unit = spare.unit > 0 ? spare.unit : 1, mm = (value: number) => `${Math.max(0, Math.round(value / unit))} mm`;
  const tall = Math.round(spare.tall / unit), carried = tall > SPARE_TALL_MM ? ' (carried up through the plaster)' : '';
  const where = !spare.carved ? 'not carved (the pieces are shells, not blocks or backs)' : !spare.pieces.length ? 'carved into no piece that comes off (the pieces it crosses stay on the form)'
    : `carved into piece${spare.pieces.length === 1 ? '' : 's'} ${listed(spare.pieces)}`;
  const parts = [`opening ${mm(spare.across)} across at the top, spare ${tall} mm tall${carried} widening to ${mm(spare.widest)}, ${where}`];
  if (spare.sag > NARROW_MM * unit) parts.push(`the form's top is narrower than the opening: the cast loses ${mm(spare.sag)} of it to the spare`);
  const count = spare.pockets.length / 4;
  if (count) {
    const named = (n: number) => { const at: [number, number, number] = [spare.pockets[n * 4], spare.pockets[n * 4 + 1], spare.pockets[n * 4 + 2]], name = near(at); return `${name ? `near ${name}, ` : ''}${mm(spare.pockets[n * 4 + 3])} deep`; };
    const shown = Math.min(count, 2), rest = count - shown;
    parts.push(count === 1 ? `air would be caught at a high point (${named(0)}), and slip held there when it drains`
      : `air would be caught at ${count} high points (${Array.from({ length: shown }, (_, n) => named(n)).join('; ')}${rest ? `; and ${rest} more` : ''}), and slip held there when it drains`);
  }
  if (spare.apart) parts.push(`${spare.apart} part${spare.apart === 1 ? '' : 's'} of the form the opening does not reach`);
  if (!count && !spare.apart) parts.push('fills and drains');
  return `Pour: ${parts.join('; ')}`;
}
