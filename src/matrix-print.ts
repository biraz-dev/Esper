// Matrix's mother mould, step 4 (docs/matrix-mother.md, picks 3, 17, 18 and 37 to 46): the printed part as it will
// print. Helpers on a half's plan (the backs' plan seen along the lift, matrix-mother.ts), each a height field: at
// each node of the plan the half runs from its inside up to its outside, in heights turned so that its outside is up.
// Printed cavity up (pick 18), a half stands on its outside: the printer's bed is a plane across its outside, and the
// height over the bed of each node's outside (`b`, its underside as it prints) is all the printing check needs, as
// every other face of a height field stands square to the bed (its sides) or faces up (its inside). Everything here
// runs on Matrix's worker.

/** The grid's sizes, in millimetres (picks 3, 37 and 38): ribs at least 6 mm wide on the plan (up to two of the plan's
 * cells more) and 12 mm deep at right angles off the inside; between the spokes from the foot, openings no more than
 * 18 mm across round it (so a ring between two spokes is a bridge well under 25 mm), and between the rings round it,
 * 30 mm along the inside; a solid band 10 mm wide round the backs' rim inside the flange, and 6 mm round each button
 * and round the hole; an opening narrower than 12 mm is filled. */
export const RIB_WIDE_MM = 6, RIB_DEEP_MM = 12, OPENING_ACROSS_MM = 18, OPENING_ALONG_MM = 30, BAND_MM = 10, KEEP_MM = 6, OPENING_LEAST_MM = 12;
/** The spokes nearest the foot: six, doubled outwards wherever the openings between them would be wider than
 * `OPENING_ACROSS_MM`. */
export const SPOKES = 6;
/** The foot (pick 41): a flat plane cut 2 mm into the outside's furthest point along the lift. */
export const FOOT_CUT_MM = 2;
/** The printing check (pick 42): no downward face leaning past 45 degrees from upright (its underside rising at
 * least as much as it reaches out), and no bridge longer than 25 mm. A little slack (2 per cent) for the plan's
 * rounding. */
export const OVERHANG = 45 * Math.PI / 180, BRIDGE_MM = 25, OVERHANG_SLACK = .02;
/** A ledge reaching out from what holds it less than this, in millimetres, prints (a line or two of the printer's). */
export const LEDGE_MM = 2;
/** The printer's limits for `printCheck` (its `bridge` and `ledge`) on a plan in the scene's units (`unit`: the
 * millimetre in them) of a part that prints at `scale` times the model's size (the mould's size: fired ÷ (1 −
 * shrinkage) for a fired-size model, 1 for a wet-size one): 25 mm of bridge and 2 of ledge as printed, so on the plan
 * each is the less as the part prints the larger. */
export function printLimits(unit = 1, scale = 1): { bridge: number; ledge: number } {
  const k = (unit > 0 ? unit : 1) / (Number.isFinite(scale) && scale > 0 ? scale : 1);
  return { bridge: BRIDGE_MM * k, ledge: LEDGE_MM * k };
}
/** The flange's chamfer underneath (pick 39): rising 1.1 for each 1 it reaches in (about 48 degrees from flat), so
 * that, laid on the plan's cells, none of its faces leans past 45 degrees. */
export const CHAMFER_RISE = 1.1;
/** Sections (picks 17, 44 and 45): a ridge along each cut, 10 mm thick on each section (20 together, as the halves'
 * flanges), standing 20 mm off the outside along the lift; a clamp place at each end and one at least every 120 mm
 * along it; cuts slid at most 15 mm to keep clear of the keys, the lugs, the buttons and the hole; at most four
 * sections along each side of the plan. */
export const RIDGE_MM = 20, RIDGE_THICK_MM = 10, CLAMP_EVERY_MM = 120, CUT_SLIDE_MM = 15, MOST_ALONG = 4;

/** A plan of nodes, NU by NV, `g` apart. */
export type Plan = { NU: number; NV: number; g: number };

/** The plan's triangles wholly within `region`: each cell (named by its lowest node n) in two, A = n, n + 1, n + 1 +
 * NU and B = n, n + 1 + NU, n + NU, as the halves' faces are (matrix-mother.ts `cellsOf`). */
export function cellFlags(plan: Plan, region: Uint8Array): { A: Uint8Array; B: Uint8Array } {
  const { NU, NV } = plan, A = new Uint8Array(NU * NV), B = new Uint8Array(NU * NV);
  for (let j = 0; j + 1 < NV; j++) for (let i = 0; i + 1 < NU; i++) {
    const n = i + NU * j;
    if (region[n] && region[n + 1] && region[n + 1 + NU]) A[n] = 1;
    if (region[n] && region[n + 1 + NU] && region[n + NU]) B[n] = 1;
  }
  return { A, B };
}

/** Each edge of the half's triangles at node p: its other end and its length on the plan. */
export function eachEdge(plan: Plan, A: Uint8Array, B: Uint8Array, p: number, visit: (q: number, d: number) => void): void {
  const { NU, NV, g } = plan, i = p % NU, j = (p - i) / NU, D = g * Math.SQRT2;
  if (i + 1 < NU && (A[p] || (j > 0 && B[p - NU]))) visit(p + 1, g);
  if (i > 0 && (A[p - 1] || (j > 0 && B[p - 1 - NU]))) visit(p - 1, g);
  if (j + 1 < NV && (B[p] || (i > 0 && A[p - 1]))) visit(p + NU, g);
  if (j > 0 && (B[p - NU] || (i > 0 && A[p - NU - 1]))) visit(p - NU, g);
  if (i + 1 < NU && j + 1 < NV && (A[p] || B[p])) visit(p + 1 + NU, D);
  if (i > 0 && j > 0 && (A[p - 1 - NU] || B[p - 1 - NU])) visit(p - 1 - NU, D);
}

/** How far each node lies from the nearest node of `from` on the plan (a chamfer distance in two passes, at most a
 * twelfth over the true distance), through every node (or only those of `through`). */
export function planDistance(plan: Plan, from: Uint8Array, through?: Uint8Array): Float64Array {
  const { NU, NV, g } = plan, out = new Float64Array(NU * NV).fill(Infinity), D = g * Math.SQRT2;
  for (let n = 0; n < out.length; n++) if (from[n]) out[n] = 0;
  const step = (a: number, b: number, d: number) => { if (out[a] + d < out[b] && (!through || through[b])) out[b] = out[a] + d; };
  for (let j = 0; j < NV; j++) for (let i = 0; i < NU; i++) {
    const n = i + NU * j;
    if (i > 0) step(n - 1, n, g);
    if (j > 0) { step(n - NU, n, g); if (i > 0) step(n - NU - 1, n, D); if (i + 1 < NU) step(n - NU + 1, n, D); }
  }
  for (let j = NV - 1; j >= 0; j--) for (let i = NU - 1; i >= 0; i--) {
    const n = i + NU * j;
    if (i + 1 < NU) step(n + 1, n, g);
    if (j + 1 < NV) { step(n + NU, n, g); if (i + 1 < NU) step(n + NU + 1, n, D); if (i > 0) step(n + NU - 1, n, D); }
  }
  return out;
}

/** A small binary heap of nodes by a number, least first. */
export class NodeHeap {
  private keys: number[] = []; private nodes: number[] = [];
  get size(): number { return this.nodes.length; }
  push(node: number, key: number): void {
    const { keys, nodes } = this;
    let i = nodes.length;
    keys.push(key); nodes.push(node);
    while (i > 0) { const up = (i - 1) >> 1; if (keys[up] <= key) break; keys[i] = keys[up]; nodes[i] = nodes[up]; i = up; }
    keys[i] = key; nodes[i] = node;
  }
  /** The least node, and its number, taken off. */
  pop(): [number, number] {
    const { keys, nodes } = this, top: [number, number] = [nodes[0], keys[0]], key = keys.pop()!, node = nodes.pop()!;
    if (nodes.length) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let least = i, k = key;
        if (l < nodes.length && keys[l] < k) { least = l; k = keys[l]; }
        if (r < nodes.length && keys[r] < k) least = r;
        if (least === i) break;
        keys[i] = keys[least]; nodes[i] = nodes[least]; i = least;
      }
      keys[i] = key; nodes[i] = node;
    }
    return top;
  }
}

/** A place that would want support as it prints: a downward face past 45 degrees reaching out from what holds it
 * (`overhang`), a place lower than everything round it that would start in mid-air (`air`), or a stretch held at both
 * ends but longer than a bridge may be (`bridge`). Its nodes; how far its furthest node is from what holds it, on the
 * plan (`reach`: a bridge is twice that long); and how many of its nodes are on a clamp lug's tab. */
export type PrintFault = { kind: 'overhang' | 'air' | 'bridge'; nodes: number[]; reach: number; tabs: number };

/** The printing check of one half (or section) laid cavity up on its foot (pick 42). `b`: each node's underside over
 * the bed (the bed at 0); `region`: the nodes of the half. As a height field, its only downward faces are its
 * underside's triangles; its sides stand square to the bed and its inside faces up. So:
 * - **A downward face past 45 degrees**: an underside triangle, not lying on the bed, rising less than it reaches out
 *   (its slope on the plan under one, with 2 per cent slack for the plan's rounding).
 * - **Starting in mid-air**: a node not on the bed with no node lower than it along the half's edges (the lowest of a
 *   stretch that hangs, or a level stretch's edge).
 * The nodes of such faces, and such nodes, are gathered into places (joined along the half's edges). A place held at
 * two places or more apart (each a run of good nodes touching it no higher than it is there), none of it further than
 * half a bridge (25 mm) from them, is a bridge, and prints; so does a ledge reaching out less than 2 mm from what
 * holds it (`ledge`: a line or two of the printer's, as where a face rising from the bed meets it). What is left is a
 * fault: in mid-air where it is lower than
 * everything round it, a bridge too long where held at two places, an overhang otherwise. `tab`: each node's clamp
 * lug (−1: none), to tell the tabs apart (pick 40). */
export function printCheck(plan: Plan, region: Uint8Array, b: Float64Array, options: { bridge?: number; ledge?: number; tab?: Int32Array } = {}): { bad: Uint8Array; faults: PrintFault[] } {
  const { NU, NV, g } = plan, nodes = NU * NV, { A, B } = cellFlags(plan, region), bad = new Uint8Array(nodes);
  const bridge = options.bridge ?? BRIDGE_MM, ledge = options.ledge ?? LEDGE_MM, bed = 1e-6 * Math.max(1, g), least = Math.tan(Math.PI / 2 - OVERHANG) * (1 - OVERHANG_SLACK);
  // The underside's triangles past 45 degrees: each corner of one is part of a place that wants support. But a
  // triangle that only cuts across a crease where two faces each steep enough meet, the crease rising into the part
  // (the flange's chamfer where it turns a corner of its edge, say: each layer there grows into the corner from both
  // faces), is the plan's triangles' doing, not the surface's, and is let be: one leaning no more than 70 degrees from
  // upright, with each of its corners on a steep triangle too, and every triangle beside it lower beyond it.
  const plane = (p: number, q: number, r: number) => {
    const pi = p % NU, pj = (p - pi) / NU, qi = q % NU, qj = (q - qi) / NU, ri = r % NU, rj = (r - ri) / NU;
    // (The plane through the three on the plan: its slope from two edges.)
    const ax = (qi - pi) * g, ay = (qj - pj) * g, az = b[q] - b[p], bx = (ri - pi) * g, by = (rj - pj) * g, bz = b[r] - b[p];
    const cross = ax * by - ay * bx;
    if (Math.abs(cross) < 1e-12) return null;
    return [(az * by - bz * ay) / cross, (ax * bz - bx * az) / cross];
  };
  const steep = new Uint8Array(nodes), shallow: [number, number, number, number, number[]][] = [], crease = Math.tan(20 * Math.PI / 180);
  const face = (p: number, q: number, r: number, beside: number[]) => {
    if (b[p] <= bed && b[q] <= bed && b[r] <= bed) return;
    const at = plane(p, q, r);
    if (!at) return;
    const s = Math.hypot(at[0], at[1]);
    if (s >= least) { steep[p] = steep[q] = steep[r] = 1; return; }
    shallow.push([p, q, r, s, beside]);
  };
  for (let n = 0; n < nodes; n++) {
    // (Each with the far corner of each triangle beside it, across each of its edges, where there is one.)
    if (A[n]) face(n, n + 1, n + 1 + NU, [n >= NU && B[n - NU] ? n - NU : -1, n + 2 + NU < nodes && B[n + 1] ? n + 2 + NU : -1, B[n] ? n + NU : -1]);
    if (B[n]) face(n, n + 1 + NU, n + NU, [A[n] ? n + 1 : -1, n + 1 + 2 * NU < nodes && A[n + NU] ? n + 1 + 2 * NU : -1, n > 0 && A[n - 1] ? n - 1 : -1]);
  }
  for (const [p, q, r, s, beside] of shallow) {
    if (s >= crease && steep[p] && steep[q] && steep[r]) {
      const at = plane(p, q, r)!, pi = p % NU, pj = (p - pi) / NU, others = beside.filter(o => o >= 0);
      const below = others.every(o => { const oi = o % NU, oj = (o - oi) / NU; return b[o] < b[p] + at[0] * (oi - pi) * g + at[1] * (oj - pj) * g - .05 * g; });
      if (others.length >= 2 && below) continue;
    }
    for (const n of [p, q, r]) if (b[n] > bed) bad[n] = 1;
  }
  // The nodes not on the bed with nothing lower along the half's edges (a node in no triangle is no part of it).
  for (let n = 0; n < nodes; n++) {
    if (!region[n] || b[n] <= bed) continue;
    let lower = false, any = false;
    eachEdge(plan, A, B, n, q => { any = true; if (b[q] < b[n] - bed) lower = true; });
    if (any && !lower) bad[n] = 1;
  }
  // (A clamp lug's tab, and what wants support where it joins the flange, is a place of its own: what else wants
  // support beside it is told apart from it, and not taken for the tab's.)
  const tabLike = new Uint8Array(nodes);
  if (options.tab) {
    for (let n = 0; n < nodes; n++) if (region[n] && options.tab[n] >= 0) tabLike[n] = 1;
    for (let n = 0; n < nodes; n++) if (bad[n] && !tabLike[n]) eachEdge(plan, A, B, n, q => { if (options.tab![q] >= 0) tabLike[n] = 2; });
  }
  const isTab = (n: number) => tabLike[n] > 0;
  // Each place: its nodes joined along the half's edges, what holds it, how far it reaches from that.
  const faults: PrintFault[] = [], seen = new Uint8Array(nodes);
  for (let start = 0; start < nodes; start++) {
    if (!bad[start] || seen[start] || !region[start]) continue;
    const part: number[] = [start];
    seen[start] = 1;
    for (let k = 0; k < part.length; k++) eachEdge(plan, A, B, part[k], q => { if (bad[q] && !seen[q] && isTab(q) === isTab(start)) { seen[q] = 1; part.push(q); } });
    const inPart = new Set(part), holders = new Set<number>();
    let lowest = Infinity, round = Infinity;
    for (const p of part) {
      if (b[p] < lowest) lowest = b[p];
      eachEdge(plan, A, B, p, (q, d) => {
        if (inPart.has(q)) return;
        if (b[q] < round) round = b[q];
        if (!bad[q] && b[q] <= b[p] + .25 * d) holders.add(q);
      });
    }
    // (The places it is held at: runs of holders joined along the half's edges.)
    const placed = new Set<number>(), runs: number[][] = [];
    for (const h of holders) {
      if (placed.has(h)) continue;
      const run = [h];
      placed.add(h);
      for (let k = 0; k < run.length; k++) eachEdge(plan, A, B, run[k], q => { if (holders.has(q) && !placed.has(q)) { placed.add(q); run.push(q); } });
      runs.push(run);
    }
    const places = runs.length;
    // (How far each of its nodes is from what holds it, through it, on the plan.)
    let reach = holders.size ? 0 : Infinity;
    const far = new Map<number, number>(), done = new Set<number>(), heap = new NodeHeap();
    for (const h of holders) heap.push(h, 0);
    while (heap.size) {
      const [p, d] = heap.pop();
      if (done.has(p)) continue;
      done.add(p);
      if (inPart.has(p) && d > reach) reach = d;
      eachEdge(plan, A, B, p, (q, step) => { if (inPart.has(q) && !done.has(q) && d + step < (far.get(q) ?? Infinity)) { far.set(q, d + step); heap.push(q, d + step); } });
    }
    const air = lowest < round - bed, spans = places >= 2 && across(part, runs);
    if (!air && ((spans && reach <= bridge / 2 + 1e-9) || reach < ledge)) continue;
    const tabs = tabLike[start] ? part.filter(p => options.tab![p] >= 0).length || part.length : 0;
    faults.push({ kind: air ? 'air' : spans ? 'bridge' : 'overhang', nodes: part, reach: Number.isFinite(reach) ? reach : 0, tabs });
  }
  // (Widest first.)
  faults.sort((p, q) => q.reach - p.reach);

  /** Whether a place is held from opposite sides, as a bridge is: from each of its nodes, the nearest holds of two of
   * the places it is held at lie more than 135 degrees apart. Held only from one side (a shelf off a wall, however
   * its wall is broken), it is an overhang. */
  function across(part: number[], runs: number[][]): boolean {
    for (const p of part) {
      const pi = p % NU, pj = (p - pi) / NU, ways: [number, number][] = [];
      for (const run of runs) {
        let best = Infinity, way: [number, number] = [0, 0];
        for (const h of run) { const hi = h % NU, hj = (h - hi) / NU, d = (hi - pi) ** 2 + (hj - pj) ** 2; if (d < best) { best = d; way = [hi - pi, hj - pj]; } }
        const l = Math.hypot(way[0], way[1]);
        if (l > 0) ways.push([way[0] / l, way[1] / l]);
      }
      let opposite = false;
      for (let a = 0; a < ways.length && !opposite; a++) for (let c = a + 1; c < ways.length; c++) if (ways[a][0] * ways[c][0] + ways[a][1] * ways[c][1] < -Math.SQRT1_2) { opposite = true; break; }
      if (!opposite) return false;
    }
    return true;
  }
  void NV;
  return { bad, faults };
}

/** The faults of a half's (or its sections') printing check in the line's words: '' where it prints without support;
 * otherwise "; the upper half would want support: past 45 degrees in 2 places (the widest reaching 14 mm out), in
 * mid-air in 1, a bridge longer than 25 mm in 1 (40 mm)". The clamp lugs' tabs are said apart (pick 40). `unit`: the
 * millimetre in the scene's units; `scale`: the mould's size over the model's. */
export function faultsSaid(name: string, faults: { kind: PrintFault['kind']; reach: number; tab: boolean }[], unit = 1, scale = 1): string {
  const k = scale / (unit > 0 ? unit : 1), parts: string[] = [];
  const of = (kind: PrintFault['kind']) => faults.filter(fault => fault.kind === kind && !fault.tab);
  const places = (n: number) => `${n} place${n === 1 ? '' : 's'}`;
  const over = of('overhang'), air = of('air'), long = of('bridge');
  if (over.length) parts.push(`past 45 degrees in ${places(over.length)} (the widest reaching ${Math.max(1, Math.round(Math.max(...over.map(f => f.reach)) * k))} mm out)`);
  if (air.length) parts.push(`in mid-air in ${places(air.length)}`);
  if (long.length) parts.push(`a bridge longer than ${BRIDGE_MM} mm in ${places(long.length)} (${Math.round(2 * Math.max(...long.map(f => f.reach)) * k)} mm)`);
  return parts.length ? `the ${name} would want support: ${parts.join(', ')}` : '';
}
