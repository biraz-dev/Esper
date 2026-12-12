// Matrix's keys and clamp lugs (docs/matrix-mother.md, step 2): the sizes of picks 13 to 15, the few shapes they are
// made of (a ring zipped into a square of the plan, a dimple's hollow, a plane fitted to a parting), and the lugs of a
// two-block mould (pick 19), on the chamfered blocks' parting faces (matrix-blocks.ts). The mother mould's own keys and
// lugs are laid out with its halves, in matrix-mother.ts. Everything here runs on Matrix's worker.
//
// A lug is where one spring clamp goes: a tab on each side of the parting, 10 mm thick each, standing 25 mm out past
// the flange (or the block's side), 30 mm wide along the rim, with a dimple on each tab's outer face for the clamp's
// pad. Lugs go in pairs set across the mould from each other, at least one every 120 mm of rim, never fewer than four,
// and only where the parting leans less than 15 degrees, so that a clamp does not slide off.
import type { BlockFrame } from './matrix-blocks';
import type { Shell } from './matrix-wall';

/** The keys between the halves (pick 13): three drafted cones on the lower half's flange, 10 mm across at the base,
 * 6 mm tall, their sides drafted 10 degrees (at the least), fitting sockets in the upper half's flange. */
export const KEY_ACROSS_MM = 10, KEY_TALL_MM = 6, KEY_DRAFT = 10 * Math.PI / 180;
/** The least a key stands proud of the flange anywhere round its foot: its 6 mm are measured from the lowest of the
 * flange under it (so 4 mm of the upper flange's 10 stay over its socket), and it goes only where the flange under
 * its foot rises 2 mm at the most (about 11 degrees of lean). */
export const KEY_LEAST_MM = 4;
/** Where the three keys go round the rim, as shares of it from the first: unevenly (gaps of 0.28, 0.33 and 0.39 of
 * the rim), so that the halves close only one way. */
export const KEYS_AT = [0, .28, .61] as const;
/** However far each key slides to find room, the three gaps between them still differ by this share of the rim. */
export const KEYS_UNEVEN = .03;
/** The clamp lugs (picks 14 and 15): 30 mm wide along the rim, standing 25 mm out, 10 mm thick each side (20 together);
 * one at least every 120 mm of rim, never fewer than four; only where the parting leans under 15 degrees. */
export const LUG_WIDE_MM = 30, LUG_OUT_MM = 25, LUG_THICK_MM = 10, LUG_EVERY_MM = 120, LUGS_LEAST = 4, LUG_LEAN = 15 * Math.PI / 180;
/** The dimple on each lug's outer face for the clamp's pad: 12 mm across, 1.5 mm deep (pick 15). */
export const DIMPLE_ACROSS_MM = 12, DIMPLE_DEEP_MM = 1.5;

/** How deep a dimple (a cap of a ball, `across` wide at its rim and `deep` at its middle) is at `r` from its middle. */
export function dimpleDepth(r: number, across: number, deep: number): number {
  const R = across / 2, rho = (R * R + deep * deep) / (2 * deep);
  return r >= R ? 0 : Math.sqrt(rho * rho - r * r) - (rho - deep);
}

/** Triangles between two closed loops round one middle, each given as (u, v) pairs going anticlockwise (the plan's
 * own way): `outer` all round `inner`. Each triangle is three indices, the outer loop's first, then the inner's from
 * `outer.length / 2` on, wound anticlockwise. Both loops must be seen from the middle one point at a time (a square
 * and a circle in it are). */
export function zipLoops(outer: ArrayLike<number>, inner: ArrayLike<number>, cu: number, cv: number): number[] {
  const P = outer.length / 2, N = inner.length / 2, out: number[] = [];
  const angles = (loop: ArrayLike<number>, n: number) => {
    const a = new Float64Array(n);
    for (let i = 0; i < n; i++) { let t = Math.atan2(loop[i * 2 + 1] - cv, loop[i * 2] - cu); if (t < 0) t += 2 * Math.PI; a[i] = t; }
    let first = 0;
    for (let i = 1; i < n; i++) if (a[i] < a[first]) first = i;
    // (Unwrapped from the smallest angle on: n + 1 of them, the last the first again a turn on.)
    const unwrapped = new Float64Array(n + 1);
    for (let k = 0; k <= n; k++) { let t = a[(first + k) % n]; if (k > 0) while (t < unwrapped[k - 1] - 1e-12) t += 2 * Math.PI; if (k === n) t = a[first] + 2 * Math.PI; unwrapped[k] = t; }
    return { first, unwrapped };
  };
  const A = angles(outer, P), B = angles(inner, N);
  const x = (q: number) => q < P ? outer[q * 2] : inner[(q - P) * 2], y = (q: number) => q < P ? outer[q * 2 + 1] : inner[(q - P) * 2 + 1];
  const turn = (a: number, b: number, c: number) => (x(b) - x(a)) * (y(c) - y(a)) - (y(b) - y(a)) * (x(c) - x(a));
  let i = 0, j = 0;
  while (i < P || j < N) {
    const ai = (A.first + i) % P, bj = P + (B.first + j) % N, an = (A.first + i + 1) % P, bn = P + (B.first + j + 1) % N;
    // (The way whose next corner comes first round the middle; but where that triangle would be folded over (wound
    // the other way, as where the outer loop's step runs nearly along the line to the middle), the other way, if it
    // is not folded too.)
    let outerNext = j >= N || (i < P && A.unwrapped[i + 1] <= B.unwrapped[j + 1]);
    if (i < P && j < N && !(turn(ai, outerNext ? an : bn, outerNext ? bj : bj) > 0)) {
      const other = outerNext ? turn(ai, bn, bj) : turn(ai, an, bj);
      if (other > 0) outerNext = !outerNext;
    }
    if (outerNext) { out.push(ai, an, bj); i++; }
    else { out.push(ai, bn, bj); j++; }
  }
  return out;
}

/** The plan's cells (each named by its lowest corner, as cell steps from a node in the middle) that come within `r`
 * of that node, on a plan of cells `g` across: a disc of whole cells, whose outline in steps is seen whole from its
 * middle (each ray from it crosses the outline once). */
export function discCells(r: number, g: number): [number, number][] {
  const K = Math.ceil(r / g) + 1, out: [number, number][] = [];
  for (let j = -K; j < K; j++) for (let i = -K; i < K; i++) {
    const dx = Math.max(i, -i - 1, 0) * g, dy = Math.max(j, -j - 1, 0) * g;
    if (dx * dx + dy * dy < r * r) out.push([i, j]);
  }
  return out;
}

/** The outline of a set of cells (as `discCells` gives them): its corners in steps from the middle node, anticlockwise,
 * each cell's edges that no other cell of the set shares. */
export function discOutline(cells: [number, number][]): [number, number][] {
  const has = new Set(cells.map(([i, j]) => `${i},${j}`)), next = new Map<string, string>();
  for (const [i, j] of cells) {
    if (!has.has(`${i},${j - 1}`)) next.set(`${i},${j}`, `${i + 1},${j}`);
    if (!has.has(`${i + 1},${j}`)) next.set(`${i + 1},${j}`, `${i + 1},${j + 1}`);
    if (!has.has(`${i},${j + 1}`)) next.set(`${i + 1},${j + 1}`, `${i},${j + 1}`);
    if (!has.has(`${i - 1},${j}`)) next.set(`${i},${j + 1}`, `${i},${j}`);
  }
  const out: [number, number][] = [], start = next.keys().next().value;
  if (start === undefined) return out;
  for (let n = start; ; ) { const [i, j] = n.split(',').map(Number); out.push([i, j]); n = next.get(n)!; if (n === start || out.length > next.size) break; }
  return out;
}

/** How many ways round a key's or a dimple's rings of radius r are divided on a plan of cells `g` across: 40, or more
 * on a fine plan, so that the ring is at least as finely divided as the cells' outline round it (a coarser ring
 * than outline folds the triangles zipped between them). */
export function ringWays(r: number, g: number): number {
  return Math.max(40, Math.ceil(2 * Math.PI * r / (.75 * g)));
}

/** A plane fitted (least squares) to heights h at places (x, y) about (x0, y0): h = a + b·(x − x0) + c·(y − y0). Null
 * with fewer than three places, or all in a line. */
export function planeFit(xs: ArrayLike<number>, ys: ArrayLike<number>, hs: ArrayLike<number>, x0: number, y0: number): [number, number, number] | null {
  const n = hs.length;
  if (n < 3) return null;
  let sx = 0, sy = 0, sh = 0;
  for (let i = 0; i < n; i++) { sx += xs[i] - x0; sy += ys[i] - y0; sh += hs[i]; }
  const mx = sx / n, my = sy / n, mh = sh / n;
  let xx = 0, xy = 0, yy = 0, xh = 0, yh = 0;
  for (let i = 0; i < n; i++) { const x = xs[i] - x0 - mx, y = ys[i] - y0 - my, h = hs[i] - mh; xx += x * x; xy += x * y; yy += y * y; xh += x * h; yh += y * h; }
  const det = xx * yy - xy * xy;
  if (!(Math.abs(det) > 1e-12 * Math.max(1, xx * yy))) return null;
  const b = (xh * yy - yh * xy) / det, c = (yh * xx - xh * xy) / det;
  return [mh - b * mx - c * my, b, c];
}

/** One clamp lug on a two-block mould (pick 19): on block side `side` (0, 2, 4 or 6 of the box's eight, along `a`, its
 * outward way on the plan, with `h` along the side, the plan's anticlockwise way), its middle `along` there; the
 * parting there as a plane in the frame's heights (z = plane[0] + plane[1]·(n − root) + plane[2]·(h − along), with n
 * = a·(u, v) and h = (−a_v, a_u)·(u, v)); how far it reaches on the plan (each block's tab from `start[k]`, inside
 * that block's side, out to `end`, 25 mm past the outer of the two sides); its lean in radians; and its partner
 * across the mould (an index into the list, or −1). */
export type BlockLug = { side: number; a: [number, number]; along: number; root: number; plane: [number, number, number]; start: [number, number]; end: number; lean: number; partner: number };

/** The lugs of a two-block mould: where each goes, how many the rules ask for, and how many could not go because
 * the parting leans 15 degrees or more there (or the side is too short for one). Sizes in the frame's units. */
export type BlockLugs = { lugs: BlockLug[]; wanted: number; steep: number; rim: number; wide: number; thick: number; out: number;
  /** Where a gap round the rim is still over 120 mm once the lugs have slid and no more fit: the widest; else 0. */
  gap: number };

type Vec = [number, number, number];

/** The box's outline on the plan at height z (the frame's), for block 0: a convex polygon, anticlockwise, (u, v) pairs. */
function outline(frame: BlockFrame, z: number): number[] {
  const P = frame.planes[0], big = 1e3 * (frame.across[0] + frame.across[1] + 1);
  let poly = [-big, -big, big, -big, big, big, -big, big];
  for (let j = 0; j < 8 && poly.length; j++) {
    const o = j * 4, c = P[o + 3] - P[o + 2] * z, out: number[] = [], n = poly.length / 2;
    for (let i = 0; i < n; i++) {
      const x0 = poly[i * 2], y0 = poly[i * 2 + 1], x1 = poly[((i + 1) % n) * 2], y1 = poly[((i + 1) % n) * 2 + 1];
      const f0 = P[o] * x0 + P[o + 1] * y0 - c, f1 = P[o] * x1 + P[o + 1] * y1 - c;
      if (f0 <= 0) out.push(x0, y0);
      if ((f0 < 0 && f1 > 0) || (f0 > 0 && f1 < 0)) { const s = f0 / (f0 - f1); out.push(x0 + (x1 - x0) * s, y0 + (y1 - y0) * s); }
    }
    poly = out;
  }
  return poly;
}

/** Block k's side `j` at height z (the frame's): how far out along its way it stands. */
function sideAt(frame: BlockFrame, k: number, j: number, z: number): number {
  const P = frame.planes[k], o = j * 4;
  return P[o + 3] - P[o + 2] * frame.sign[k] * z;
}

/** Where the lugs of a two-block mould go (see the file's head): on the box's four long sides, at the parting, in
 * pairs straight across the mould from each other. */
export function blockLugs(frame: BlockFrame): BlockLugs {
  const mm = frame.unit > 0 ? frame.unit : 1, wide = LUG_WIDE_MM * mm, out = LUG_OUT_MM * mm, thick = LUG_THICK_MM * mm, every = LUG_EVERY_MM * mm;
  const { u0, v0, g, nu, nv, parting, hit } = frame, poly = outline(frame, frame.z0), corners = poly.length / 2;
  // The outline's edges, with where each starts round the rim; and each long side's stretch along it.
  let rim = 0;
  const starts: number[] = [], span: ([number, number] | null)[] = [null, null, null, null, null, null, null, null], arcOf: number[] = new Array(8).fill(0);
  for (let i = 0; i < corners; i++) {
    const x0 = poly[i * 2], y0 = poly[i * 2 + 1], x1 = poly[((i + 1) % corners) * 2], y1 = poly[((i + 1) % corners) * 2 + 1];
    starts.push(rim);
    for (let j = 0; j < 8; j += 2) {
      const a = [frame.planes[0][j * 4], frame.planes[0][j * 4 + 1]], s = sideAt(frame, 0, j, frame.z0), tol = 1e-6 * (Math.abs(s) + frame.across[0] + frame.across[1]);
      if (Math.abs(a[0] * x0 + a[1] * y0 - s) < tol && Math.abs(a[0] * x1 + a[1] * y1 - s) < tol && Math.hypot(x1 - x0, y1 - y0) > tol) {
        span[j] = [-a[1] * x0 + a[0] * y0, -a[1] * x1 + a[0] * y1]; arcOf[j] = rim;
      }
    }
    rim += Math.hypot(x1 - x0, y1 - y0);
  }
  // (Each lug's middle stays this far from its side's ends, so that it stands wholly on the long side.)
  const keep = wide / 2 + 2 * mm;
  const usable = (j: number): [number, number] | null => {
    const p = span[j], q = span[(j + 4) % 8];
    if (!p || !q) return null;
    const lo = Math.max(p[0] + keep, -(q[1] - keep)), hi = Math.min(p[1] - keep, -(q[0] + keep));
    return hi >= lo ? [lo, hi] : null;
  };
  // The parting about a place: a plane fitted to the grid's nodes just inside the side, off the form.
  const fit = (j: number, along: number): { plane: [number, number, number]; lean: number; root: number } | null => {
    const a = [frame.planes[0][j * 4], frame.planes[0][j * 4 + 1]], root = sideAt(frame, 0, j, frame.z0);
    const xs: number[] = [], ys: number[] = [], hs: number[] = [];
    // (Only the nodes near the place: a window round it on the plan.)
    const pu = a[0] * root - a[1] * along, pv = a[1] * root + a[0] * along, r = Math.hypot(wide / 2, Math.max(20 * mm, 3 * g)) + g;
    const i0 = Math.max(0, Math.floor((pu - r - u0) / g)), i1 = Math.min(nu - 1, Math.ceil((pu + r - u0) / g)), j0 = Math.max(0, Math.floor((pv - r - v0) / g)), j1 = Math.min(nv - 1, Math.ceil((pv + r - v0) / g));
    for (let jj = j0; jj <= j1; jj++) for (let ii = i0; ii <= i1; ii++) {
      const n = ii + nu * jj, u = u0 + ii * g, v = v0 + jj * g, along2 = -a[1] * u + a[0] * v, across = a[0] * u + a[1] * v;
      if (hit[n] || !Number.isFinite(parting[n]) || Math.abs(along2 - along) > wide / 2 || across > root || across < root - Math.max(20 * mm, 3 * g)) continue;
      xs.push(across); ys.push(along2); hs.push(parting[n]);
    }
    const plane = planeFit(xs, ys, hs, root, along);
    return plane ? { plane, lean: Math.atan(Math.hypot(plane[1], plane[2])), root } : null;
  };
  // How many on each side (the same on a side and the one across from it), one at least every 120 mm of rim.
  const pairs = [0, 2].map(j => usable(j));
  const count = [0, 2].map((j, p) => pairs[p] ? Math.max(1, Math.ceil(Math.max(span[j]![1] - span[j]![0], span[j + 4]![1] - span[j + 4]![0]) / every)) : 0);
  const placesOf = () => {
    const at: { j: number; along: number }[] = [];
    [0, 2].forEach((j, p) => {
      const range = pairs[p];
      if (!range) return;
      for (let i = 0; i < count[p]; i++) { const along = range[0] + (i + .5) * (range[1] - range[0]) / count[p]; at.push({ j, along }, { j: j + 4, along: -along }); }
    });
    return at;
  };
  // (More where a gap round the rim is still over 120 mm: on the pair of sides whose lugs stand furthest apart.)
  for (let round = 0; round < 24; round++) {
    const arcs = placesOf().map(({ j, along }) => arcOf[j] + along - span[j]![0]).sort((p, q) => p - q);
    if (!arcs.length) break;
    let worst = 0, at = 0;
    for (let i = 0; i < arcs.length; i++) { const gap = i + 1 < arcs.length ? arcs[i + 1] - arcs[i] : arcs[0] + rim - arcs[i]; if (gap > worst) { worst = gap; at = i; } }
    if (worst <= every + 1e-9) break;
    const sideOf = (arc: number) => { let best = 0; for (let j = 0; j < 8; j += 2) if (span[j] && arc >= arcOf[j] - 1e-9) best = j; return best; };
    const p0 = sideOf(arcs[at]) % 4 === 0 ? 0 : 1, p1 = sideOf(arcs[(at + 1) % arcs.length]) % 4 === 0 ? 0 : 1;
    const spread = (p: number) => pairs[p] ? (pairs[p]![1] - pairs[p]![0]) / count[p] : -1;
    const p = p0 === p1 ? p0 : spread(p0) >= spread(p1) ? p0 : p1;
    if (!pairs[p] || (pairs[p]![1] - pairs[p]![0]) / (count[p] + 1) < wide + 4 * mm) break;
    count[p]++;
  }
  // Each pair slid along its sides (both by the same), as little as it needs, to where the parting leans under 15
  // degrees at both; where it never does, that pair is not placed.
  const slideAll = () => {
  const lugs: BlockLug[] = [];
  let wanted = 0, steep = 0;
  [0, 2].forEach((j, p) => {
    if (!pairs[p]) { wanted += 2 * Math.max(1, count[p] || 1); steep += 2 * Math.max(1, count[p] || 1); return; }
    const [lo, hi] = pairs[p]!, gap = (hi - lo) / count[p], reach = Math.max(0, gap / 2 - wide / 2 - 2 * mm), step = Math.max(g, 2 * mm);
    for (let i = 0; i < count[p]; i++) {
      wanted += 2;
      const middle = lo + (i + .5) * gap;
      let done = false;
      for (let tries = 0; !done && tries * step <= reach + 1e-9; tries++) for (const sign of tries ? [1, -1] : [1]) {
        if (done) break;
        const along = Math.min(hi, Math.max(lo, middle + sign * tries * step)), mine = fit(j, along), theirs = fit(j + 4, -along);
        if (!mine || !theirs || !(mine.lean < LUG_LEAN) || !(theirs.lean < LUG_LEAN)) continue;
        const first = lugs.length;
        for (const [side, at, found] of [[j, along, mine], [j + 4, -along, theirs]] as const) {
          const a: [number, number] = [frame.planes[0][side * 4], frame.planes[0][side * 4 + 1]], z = found.plane[0];
          const s = [sideAt(frame, 0, side, z), sideAt(frame, 1, side, z)];
          // (Each block's tab starts inside its own side by as much as the side's taper over the tab's thickness and
          // the parting's tilt across it, and a little more: so the tab is joined to its block all along.)
          const rise = thick + Math.abs(found.plane[1]) * (out + 5 * mm) + Math.abs(found.plane[2]) * wide / 2, taper = frame.planes[0][side * 4 + 2];
          lugs.push({ side, a, along: at, root: found.root, plane: found.plane, start: [s[0] - taper * rise - mm, s[1] - taper * rise - mm], end: Math.max(s[0], s[1]) + out, lean: found.lean, partner: -1 });
        }
        lugs[first].partner = first + 1; lugs[first + 1].partner = first;
        done = true;
      }
      if (!done) steep += 2;
    }
  });
  return { lugs, wanted, steep };
  };
  // Measured again once they have slid (two pairs sliding apart can leave a gap of nearly two spacings): where a gap
  // round the rim is over 120 mm, one more pair on the sides beside it, and all slid again; where no more fit, the
  // widest gap is kept, and said.
  const arcOfLug = (lug: BlockLug) => arcOf[lug.side] + lug.along - span[lug.side]![0];
  let placed = slideAll(), gap = 0;
  for (let round = 0; round < 24; round++) {
    const arcs = placed.lugs.map(arcOfLug).sort((p, q) => p - q);
    gap = 0;
    if (!arcs.length) break;
    let at = 0;
    for (let i = 0; i < arcs.length; i++) { const each = i + 1 < arcs.length ? arcs[i + 1] - arcs[i] : arcs[0] + rim - arcs[i]; if (each > gap) { gap = each; at = i; } }
    if (gap <= every + 1e-9) { gap = 0; break; }
    const sideOf = (arc: number) => { let best = 0; for (let j = 0; j < 8; j += 2) if (span[j] && arc >= arcOf[j] - 1e-9) best = j; return best; };
    const p0 = sideOf(arcs[at]) % 4 === 0 ? 0 : 1, p1 = sideOf(arcs[(at + 1) % arcs.length]) % 4 === 0 ? 0 : 1;
    const roomy = (p: number) => !!pairs[p] && (pairs[p]![1] - pairs[p]![0]) / (count[p] + 1) >= wide + 4 * mm;
    const p = roomy(p0) && (!roomy(p1) || (pairs[p0]![1] - pairs[p0]![0]) / count[p0] >= (pairs[p1]![1] - pairs[p1]![0]) / count[p1]) ? p0 : roomy(p1) ? p1 : -1;
    if (p < 0) break;
    count[p]++;
    placed = slideAll();
  }
  return { ...placed, rim, wide, thick, out, gap };
}

/** A lug's tab on block k in the frame's own terms: at (n, h) on its plan, the parting's height there, and whether
 * the tab is on the parting's upper side (block 0) or under it. */
const lugPlane = (lug: BlockLug, n: number, h: number) => lug.plane[0] + lug.plane[1] * (n - lug.root) + lug.plane[2] * (h - lug.along);

/** The blocks' own parting at (u, v): bilinear over the plan's nodes, clamped to it (as Make blocks samples it). */
function partingAt(frame: BlockFrame, u: number, v: number): number {
  const { nu, nv, parting } = frame, fx = Math.min(nu - 1, Math.max(0, (u - frame.u0) / frame.g)), fy = Math.min(nv - 1, Math.max(0, (v - frame.v0) / frame.g));
  const i = Math.min(nu - 2, Math.floor(fx)), j = Math.min(nv - 2, Math.floor(fy)), x = fx - i, y = fy - j, n = i + nu * j;
  return (parting[n] * (1 - x) + parting[n + 1] * x) * (1 - y) + (parting[n + nu] * (1 - x) + parting[n + nu + 1] * x) * y;
}

/** Where block k's tab meets the parting at (n, h) on its plan: the fitted plane; but inside the box (short of the
 * outer of the two sides), never past the blocks' own parting there, so that the tab stays on its own block's side
 * of it and never reaches into the other block (the plane is fitted to that parting, and differs from it by the
 * fit's error). */
function lugBase(frame: BlockFrame, lug: BlockLug, k: number, n: number, h: number, out: number): number {
  const z = lugPlane(lug, n, h);
  if (n >= lug.end - out) return z;
  const real = partingAt(frame, lug.a[0] * n - lug.a[1] * h, lug.a[1] * n + lug.a[0] * h);
  return frame.sign[k] > 0 ? Math.max(z, real) : Math.min(z, real);
}

/** Block k's lugs as triangles (xyz each corner, three corners a triangle; colours bytes, rgb each corner): each a
 * closed box from the parting 10 mm into block k's side of it, its outer face with the dimple. `kinds`: 0 the tab,
 * 1 the dimple, 2 its parting face. */
export function blockLugFaces(frame: BlockFrame, found: BlockLugs, k: number, colour: ArrayLike<number>): Shell & { kinds: Uint8Array } {
  const { e1, e2, d } = frame, sign = frame.sign[k], mm = frame.unit > 0 ? frame.unit : 1, light = [.35, .45, .82];
  const across = DIMPLE_ACROSS_MM * mm, deep = DIMPLE_DEEP_MM * mm, R = across / 2;
  const tris: number[] = [], kinds: number[] = [];
  for (const lug of found.lugs) {
    const [ax, ay] = lug.a, hx = -ay, hy = ax, n0 = lug.start[k], n1 = lug.end, h0 = lug.along - found.wide / 2, h1 = lug.along + found.wide / 2;
    // (A place on the plan in the lug's own terms (n out, h along) and a height z' up from the parting into the block.)
    const world = (n: number, h: number, up: number): Vec => {
      const u = ax * n + hx * h, v = ay * n + hy * h, z = (up === 0 ? lugBase(frame, lug, k, n, h, found.out) : lugPlane(lug, n, h)) + sign * up;
      return [e1[0] * u + e2[0] * v + d[0] * z, e1[1] * u + e2[1] * v + d[1] * z, e1[2] * u + e2[2] * v + d[2] * z];
    };
    // The rim of the tab on the plan, anticlockwise in (n, h), divided about every 5 mm, the same on both faces.
    const loop: number[] = [], parts = (length: number) => Math.max(2, Math.ceil(length / (5 * mm)));
    const edge = (na: number, ha: number, nb: number, hb: number) => { const m = parts(Math.hypot(nb - na, hb - ha)); for (let s = 0; s < m; s++) loop.push(na + (nb - na) * s / m, ha + (hb - ha) * s / m); };
    edge(n0, h0, n1, h0); edge(n1, h0, n1, h1); edge(n1, h1, n0, h1); edge(n0, h1, n0, h0);
    const L = loop.length / 2;
    // (Turned over for block 1, whose up is the frame's down: what is anticlockwise seen from its up is then wound
    // the other way in the scene.)
    const emit = (a: Vec, b: Vec, c: Vec, facingUp: boolean, kind: number) => {
      const flip = facingUp !== (sign > 0);
      tris.push(...a, ...(flip ? c : b), ...(flip ? b : c)); kinds.push(kind);
    };
    // The parting face (down into the parting, from block k's side): a fan from the middle.
    const mid: [number, number] = [(n0 + n1) / 2, lug.along];
    for (let i = 0; i < L; i++) { const i2 = (i + 1) % L; emit(world(mid[0], mid[1], 0), world(loop[i2 * 2], loop[i2 * 2 + 1], 0), world(loop[i * 2], loop[i * 2 + 1], 0), true, 2); }
    // The outer face, its dimple's rim zipped into the tab's rim, then rings in to its middle.
    const centre: [number, number] = [Math.max(n0 + R + 2 * mm, n1 - found.out / 2), lug.along], rings = [1, .8, .6, .4, .2], ways = 32;
    const ring = (r: number) => { const at: number[] = []; for (let w = 0; w < ways; w++) { const t = w * 2 * Math.PI / ways; at.push(centre[0] + r * Math.cos(t), centre[1] + r * Math.sin(t)); } return at; };
    const top = (n: number, h: number) => found.thick - dimpleDepth(Math.hypot(n - centre[0], h - centre[1]), across, deep);
    const first = ring(R), zipped = zipLoops(loop, first, centre[0], centre[1]), both = [...loop, ...first];
    for (let t = 0; t < zipped.length; t += 3) {
      const p = [0, 1, 2].map(c => { const q = zipped[t + c]; return world(both[q * 2], both[q * 2 + 1], top(both[q * 2], both[q * 2 + 1])); });
      emit(p[0], p[1], p[2], true, 0);
    }
    for (let r = 0; r < rings.length; r++) {
      const outer = ring(R * rings[r]), inner = r + 1 < rings.length ? ring(R * rings[r + 1]) : null;
      for (let w = 0; w < ways; w++) {
        const w2 = (w + 1) % ways, at = (loopAt: number[], q: number) => world(loopAt[q * 2], loopAt[q * 2 + 1], top(loopAt[q * 2], loopAt[q * 2 + 1]));
        if (inner) { emit(at(outer, w), at(outer, w2), at(inner, w2), true, 1); emit(at(outer, w), at(inner, w2), at(inner, w), true, 1); }
        else emit(at(outer, w), at(outer, w2), world(centre[0], centre[1], found.thick - deep), true, 1);
      }
    }
    // Its sides: from the parting face's rim up to the outer face's, facing out.
    for (let i = 0; i < L; i++) {
      const i2 = (i + 1) % L, a = [loop[i * 2], loop[i * 2 + 1]], b = [loop[i2 * 2], loop[i2 * 2 + 1]];
      const a0 = world(a[0], a[1], 0), b0 = world(b[0], b[1], 0), a1 = world(a[0], a[1], top(a[0], a[1])), b1 = world(b[0], b[1], top(b[0], b[1]));
      emit(a0, b0, b1, true, 0); emit(a0, b1, a1, true, 0);
    }
  }
  const triangles = kinds.length, positions = Float32Array.from(tris), colours = new Uint8Array(triangles * 9);
  for (let t = 0; t < triangles; t++) {
    const o = t * 9, ux = positions[o + 3] - positions[o], uy = positions[o + 4] - positions[o + 1], uz = positions[o + 5] - positions[o + 2];
    const vx = positions[o + 6] - positions[o], vy = positions[o + 7] - positions[o + 1], vz = positions[o + 8] - positions[o + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz) || 1;
    const lit = (.62 + .26 * (nx * light[0] + ny * light[1] + nz * light[2]) / l) * (kinds[t] === 1 ? .85 : 1);
    for (let c = 0; c < 9; c++) colours[o + c] = Math.round(255 * Math.min(1, Math.max(0, colour[c % 3] * lit)));
  }
  return { positions, colours, triangles, kinds: Uint8Array.from(kinds) };
}

/** Block k's lugs as a field over the frame's (u, v, w) (w along the frame's axis), negative inside: for Make blocks
 * (matrix-make.ts), which joins them to the block. Infinity where there are none. Also how far out they reach on the
 * plan from the frame's middle, and their box on the plan (u, v least, then most), so that the lattice covers them. */
export function blockLugField(frame: BlockFrame, found: BlockLugs, k: number): { field: (u: number, v: number, w: number) => number; reach: number; box: [number, number, number, number]; heights: [number, number] } {
  const sign = frame.sign[k], mm = frame.unit > 0 ? frame.unit : 1, across = DIMPLE_ACROSS_MM * mm, deep = DIMPLE_DEEP_MM * mm, R = across / 2, rho = (R * R + deep * deep) / (2 * deep);
  const lugs = found.lugs.map(lug => {
    const centre: [number, number] = [Math.max(lug.start[k] + R + 2 * mm, lug.end - found.out / 2), lug.along];
    // (The dimple as a ball whose cap below the outer face is the hollow; the face's tilt is under 15 degrees.)
    const face = lugPlane(lug, centre[0], centre[1]) + sign * found.thick, ballAt = face + sign * (rho - deep);
    const u = lug.a[0] * centre[0] - lug.a[1] * centre[1], v = lug.a[1] * centre[0] + lug.a[0] * centre[1];
    return { lug, ball: [u, v, ballAt] as Vec, slant: Math.sqrt(1 + lug.plane[1] ** 2 + lug.plane[2] ** 2) };
  });
  let reach = 0;
  const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity], heights: [number, number] = [Infinity, -Infinity];
  for (const { lug } of lugs) for (const h of [lug.along - found.wide / 2, lug.along + found.wide / 2]) for (const n of [lug.start[k], lug.end]) {
    reach = Math.max(reach, Math.hypot(n, h));
    // (The heights along the frame's axis the tab takes: from its plane to its outer face, at each corner; the plane
    // is flat, so its corners bound it.)
    for (const up of [0, found.thick]) { const z = lugPlane(lug, n, h) + sign * up; heights[0] = Math.min(heights[0], z); heights[1] = Math.max(heights[1], z); }
    const u = lug.a[0] * n - lug.a[1] * h, v = lug.a[1] * n + lug.a[0] * h;
    box[0] = Math.min(box[0], u); box[1] = Math.min(box[1], v); box[2] = Math.max(box[2], u); box[3] = Math.max(box[3], v);
  }
  const field = (u: number, v: number, w: number) => {
    let least = Infinity;
    for (const { lug, ball, slant } of lugs) {
      const n = lug.a[0] * u + lug.a[1] * v, h = -lug.a[1] * u + lug.a[0] * v, z = lugPlane(lug, n, h);
      // (Off the parting into the block by up to the tab's thickness, between its ends on the plan, across its width.)
      const up = sign * (w - z) / slant;
      let value = Math.max(-up, up - found.thick / slant, lug.start[k] - n, n - lug.end, Math.abs(h - lug.along) - found.wide / 2);
      // (Inside the box, on its own block's side of the blocks' parting there too.)
      if (n < lug.end - found.out && value < least) value = Math.max(value, sign * (partingAt(frame, u, v) - w));
      if (value < least) {
        const hollow = rho - Math.hypot(u - ball[0], v - ball[1], w - ball[2]);
        value = Math.max(value, hollow);
      }
      if (value < least) least = value;
    }
    return least;
  };
  return { field, reach, box, heights };
}

/** The lugs and keys in the line's words: "3 keys between the halves, 8 clamp lugs in opposite pairs", with what could
 * not be placed. `keys.lean`: of the keys not placed, how many were refused for the flange's lean rather than for
 * want of room (all of them, where not given); `keys.coarse`: the plan too coarse for a key's cells on the flange (a
 * large form), said where room was the reason; `paired`: how many of the lugs stand in opposite pairs (all, where not given); `gap`: where a gap
 * round the rim is still over 120 mm, the widest, in millimetres. */
export function lugsSaid(lugs: number, wanted: number, steep: number, keys?: { placed: number; wanted: number; lean?: number; coarse?: boolean }, more: { paired?: number; gap?: number } = {}): string {
  const missing = keys ? keys.wanted - keys.placed : 0, lean = keys ? Math.min(missing, keys.lean ?? missing) : 0, rest = keys?.placed ? 'the rest' : 'them';
  const coarse = keys?.coarse ? ': the plan is coarse on a form this large' : '';
  // (The lean's words as they always were; "them" where no key went, in the newer words.)
  const why = lean === missing ? 'no room on the flange level enough for the rest' : lean === 0 ? `no room left on the flange for ${rest}${coarse}` : `no room on the flange, or none level enough, for ${rest}${coarse}`;
  const keyWords = keys ? (keys.placed === keys.wanted ? `${keys.placed} key${keys.placed === 1 ? '' : 's'} between the halves` : `${keys.placed} of ${keys.wanted} keys between the halves (${why})`) : '';
  const paired = Math.min(lugs, more.paired ?? lugs);
  const pairs = paired === lugs && lugs > 1 ? ' in opposite pairs' : paired > 0 ? ` (${paired} in opposite pairs)` : '';
  const lugWords = lugs === 0 ? (wanted ? `no clamp lugs: wherever they would go the rim leans 15 degrees or more, or leaves no room` : 'no clamp lugs')
    : `${lugs} clamp lug${lugs === 1 ? '' : 's'}${pairs}${steep > 0 ? ` (${steep} more could not go: the rim leans 15 degrees or more there, or leaves no room)` : ''}`
      + `${lugs > 0 && more.gap && more.gap > LUG_EVERY_MM ? `, ${Math.round(more.gap)} mm apart round the rim at the most (more than ${LUG_EVERY_MM})` : ''}`;
  return [keyWords, lugWords].filter(Boolean).join(', ');
}
