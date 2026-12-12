// Matrix's mother mould, step 1 (docs/matrix-mother.md): the two halves of a printed mother mould over the backs of
// three pieces or more (step 4 of docs/matrix-blocks.md, matrix-backs.ts), with the parting between them, the raised
// buttons that sit in the pieces' hollows, and each half's size against the printer's bed. Worked out on Matrix's
// worker with the fine check, and only when the Mother tick, the Wall tick and the Explode slider ask for it; the page
// only places the triangles and says the words.
//
// How it is laid out, on the backs' own plan seen along the lift (matrix-backs.ts `backPlan`), widened so that the
// flange fits:
// - The backs' footprint: where their top stands above their underside. Outside it the drafted top runs on down and
//   the drafted underside on up, and the parting is their middle there: both are drafted (no step steeper than 85
//   degrees), so their middle is too, and it lies between them, so neither half can reach into the other's side.
// - The upper half: its inside is the backs' top as drawn (with the buttons' hollows cut in, so the half fills each
//   hollow: a raised button that fits it exactly), and beyond the footprint the parting, out to a flange's width. Its
//   outside is that inside grown by the skin's thickness at right angles (a ball rolled over it), and on the flange
//   the flange's thickness above the parting. The lower half the same, downwards.
// - Each half is a height field over the plan along the lift, so it comes straight off along it: nothing under its
//   inside can catch it. Its inside keeps the backs' draft (5 degrees at the least), the parting's as well.
// - Each half is closed: its inside, its outside and a side all round where the flange ends.
//
// Step 2 (docs/matrix-mother.md, picks 13 to 15) adds, on the same plan:
// - Three keys: drafted cones standing on the lower half's flange, the upper half's flange hollowed to the same
//   shape (a socket), set unevenly round the rim so that the halves close only one way. Each is a patch in a square of
//   the plan's cells: the square's rim of nodes zipped to the cone's foot, the cone's side up to its flat top. The two
//   halves have the very same patch, so each key fills its socket exactly (pick 7).
// - The clamp lugs: tabs that carry the flange on 25 mm past its edge, 30 mm wide, at least one every 120 mm of rim
//   and never fewer than four, in pairs across the mould from each other, only where the flange leans under 15
//   degrees. A tab is more of the plan (its parting a plane fitted to the flange beside it), so each half stays a
//   closed solid by the same rules as step 1. A dimple on each tab's outer face is a patch like a key's.
import { BACK_DRAFT, LIFT_SLOPE, LIFTS, type BackFrame } from './matrix-backs';
import { BAND_MM, CLAMP_EVERY_MM, CUT_SLIDE_MM, FOOT_CUT_MM, KEEP_MM, MOST_ALONG, NodeHeap, OPENING_LEAST_MM, CHAMFER_RISE, RIB_DEEP_MM, RIB_WIDE_MM, RIDGE_MM, RIDGE_THICK_MM, OPENING_ACROSS_MM, OPENING_ALONG_MM, SPOKES, cellFlags, eachEdge, faultsSaid, planDistance, printCheck, printLimits } from './matrix-print';
import { DIMPLE_ACROSS_MM, DIMPLE_DEEP_MM, KEY_ACROSS_MM, KEY_DRAFT, KEY_LEAST_MM, KEY_TALL_MM, KEYS_AT, KEYS_UNEVEN, LUG_EVERY_MM, LUG_LEAN, LUG_OUT_MM, LUG_WIDE_MM, LUGS_LEAST, discCells, discOutline, dimpleDepth, lugsSaid, planeFit, ringWays, zipLoops } from './matrix-lugs';

/** The mother mould's sizes to begin with, in millimetres (picks 3, 4 and 5 of docs/matrix-mother.md): the skin, the
 * flange's width beyond the backs' rim, and each half's flange thick (the two together 20 mm, as the clamps' lugs of
 * decision 4 of the design). */
export const MOTHER_SKIN_MM = 5, MOTHER_FLANGE_MM = 20, MOTHER_THICK_MM = 10;
/** The printer's bed and height, in millimetres (the Bambu Lab H2S, decision of section 19 of the design). */
export const PRINTER_MM = [300, 300, 350] as const;
/** Why there is no mother mould: two pieces (their blocks clamp on their own), or no backs to sit on. */
export const MOTHER_NOT = { two: 1, backs: 2 } as const;
/** What each triangle of a half is: its outside, its inside on the backs, its parting face against the other half, a
 * raised button, or its side where the flange ends; and (step 2) a key on the lower half's flange, the socket it fits
 * in the upper's, a clamp lug's outer face, and the dimple in it for the clamp's pad; and (step 4) a section's face where
 * it was cut from the next, and the foot it stands on as it prints. */
export const MOTHER_FACE = { outside: 0, inside: 1, parting: 2, button: 3, side: 4, key: 5, socket: 6, lug: 7, dimple: 8, cut: 9, foot: 10 } as const;

/** One half of the mother mould: its triangles (xyz each corner), their colours (bytes, rgb each corner) and what each
 * is (`MOTHER_FACE`); its size (across: the two sides of the plan turned so its larger side is least, `turn` degrees
 * about the lift; `turns`: the two sides, larger first, at every turn tried, 0, 3, … 87 degrees; `tall`: along the
 * lift), in the scene's units; how far it must go along the lift to clear the backs (`depth`); and how many buttons
 * it carries. Whether it fits the printer is judged over every turn (`motherFit`), never on `across` alone: a long
 * half can fit standing on end at one turn and at no other. */
export type MotherHalf = {
  positions: Float32Array; colours: Uint8Array; kinds: Uint8Array; triangles: number;
  across: [number, number]; turn: number; turns?: Float32Array; tall: number; depth: number; buttons: number;
  /** Step 4: the half as it will print (`MotherPrint`); absent for step 3's solid skin. */
  print?: MotherPrint;
};

/** Step 4 (docs/matrix-mother.md, picks 3, 17, 18 and 37 to 46): one half as it will print, cavity up on its foot.
 * `sections`: the parts it prints in (one where it is not split), each with its sides across at every turn about the
 * lift tried (`turns`, as `MotherHalf.turns`) and how tall it stands as it prints, in the scene's units, and its
 * triangles (the half's own, in the order of its sections); `cuts`: the cuts along the lift between them, and the
 * clamp places along all of them; `faults`: what the printing check found would want support (on a clamp lug's tab or
 * not, how far it reaches on the plan, in the scene's units); `split`: whether the sections were found to fit the
 * printer at the mould's size the mother mould was made for (`MatrixMother.scale`), false where even the most
 * sections tried do not. The grid: its openings, and the share of the backs' footprint they take; how much of the
 * foot it stands on (the plan's area, in the scene's units squared). */
export type MotherPrint = {
  sections: { turns: Float32Array; across: [number, number]; tall: number; triangles: number }[];
  cuts: number; clamps: number; split: boolean;
  faults: { kind: 'overhang' | 'air' | 'bridge'; reach: number; tab: boolean }[];
  /** How many of the clamp lugs' tabs on this half want support as it prints (each counted once, however cut). */
  tabs?: number;
  openings: number; open: number; foot: number;
};

/** The mother mould of one arrangement, as the answer carries it (`MatrixWalls.mother`). `lift`: the scene's axis it
 * lifts along (as the backs'); the upper half comes off along it, the lower against it. Sizes in the scene's units.
 * `doubt`: striped pale, as some piece under it is not certain. Or none, and why (`MOTHER_NOT`). */
export type MatrixMother =
  | { made: true; lift: number; skin: number; flange: number; thick: number; unit: number; halves: [MotherHalf, MotherHalf]; doubt: boolean; timings: Record<string, number>;
    /** Step 4: the mould's size over the model's that the halves were split for (`MotherInput.scale`). */
    scale?: number;
    /** Step 2: the keys (xyz of each one's middle on the parting, three each), and how many were wanted (pick 13). */
    keys: Float32Array; keysWanted: number;
    /** Of the keys not placed, how many were refused more for the flange's lean than for want of room (the rest wanted
     * room: the flange's width, the lugs or the hole left none); and whether the plan's cells are too coarse for a
     * key's cells on the flange at all (on a large form). */
    keysLean?: number; keysCoarse?: boolean;
    /** Step 2: the clamp lugs, eight numbers each: where each meets the flange's edge on the parting (xyz), the way it
     * stands out (xyz), the flange's lean there (radians), and its partner across the mould (its index, or −1). How
     * many the rules asked for, and how many of those could not go, the rim leaning 15 degrees or more there or
     * leaving no room; and the rim's length round the flange's edge, in the scene's units. */
    lugs: Float32Array; lugsWanted: number; lugsSteep: number; rim: number;
    /** Where, once the lugs have slid to where they fit, a gap between two round the rim is still over 120 mm and no
     * lug more fits in it: the widest (in the scene's units); 0 where there is none. */
    lugsGap: number;
    /** Step 3: the hole over the pour opening's spare (docs/matrix-mother.md, pick 16), across at the spare's top, and
     * whether it crosses the parting (so each half has its part of it); null where none was asked. */
    hole: { across: number; split: boolean } | null;
    /** The pieces with no button on their back (no room facing the lift, or kept clear of the pour opening): the halves
     * still close round their backs, but nothing locates them. */
    bare?: number[] }
  | { made: false; why: number };

export type MotherInput = {
  /** The sizes in millimetres (the defaults above where not given). */
  skin?: number; flange?: number; thick?: number;
  /** Each piece's colour (linear, 0 to 1 each): a raised button is drawn in the colour of the piece it locates. */
  colours?: ArrayLike<number>[];
  /** Striped pale: some piece under it is not certain. */
  doubt?: boolean;
  /** The most a clamp lug's flange may lean, in radians (15 degrees: pick 14). */
  lugLean?: number;
  /** Called now and then: the worker hears its messages, and the job stops if no longer wanted. */
  breathe?: () => Promise<void>;
  /** Step 3: the hole over the pour opening's spare (matrix-spare.ts `spareHole`): whether a place is in it, and how
   * wide it is across at the spare's top. Each half gives up every node of its plan whose stretch along the lift
   * reaches into it; on the flange, both halves alike, so that their parting faces stay the same. */
  hole?: { has(x: number, y: number, z: number): boolean; across: number };
  /** Step 4: the mould's size over the model's (Stats' size basis: pick 10), at which a half too large for the printer
   * is split (pick 17); 1 where not given. */
  scale?: number;
  /** Step 4 off: step 3's solid skin, for comparing (the page never asks for it). */
  print?: boolean;
};

/** The halves' own colours: a printed part's pale grey, the lower a shade darker; the parting face paler; doubt's stripe. */
const UPPER = [.72, .7, .66], LOWER = [.6, .58, .55], PARTING = [.93, .9, .8], PALE = [.95, .95, .92];
const LIGHT = [.35, .45, .82];
/** A key's or a dimple's patch takes the plan's cells that come within its rim and this share of a cell more: its
 * outline then stands clear of the rim all round, and on a coarse plan the patch is no wider than it must be. */
const PATCH_GAP = .1;

/** A patch of one surface of a half (0 its inside, 1 its outside) over a square of the plan's cells (each named by its
 * lowest node), in place of those cells' triangles: its own corners (u, v, height, the height turned as the half's
 * are), and its triangles as three corners each, anticlockwise on the plan: a node of the plan (≥ 0, at the
 * surface's own height there) or one of its own corners (−1 − its index); and what each triangle is. */
type Patch = { surface: 0 | 1; cells: number[]; verts: number[]; tris: number[]; kinds: number[] };

/** The mother mould over the backs of `frame` (see the file's head). */
export async function motherMould(frame: BackFrame, input: MotherInput = {}): Promise<MatrixMother> {
  const started = performance.now(), timings: Record<string, number> = {};
  const mm = frame.unit > 0 ? frame.unit : 1, skin = (input.skin ?? MOTHER_SKIN_MM) * mm, flange = (input.flange ?? MOTHER_FLANGE_MM) * mm, thick = Math.max(input.thick ?? MOTHER_THICK_MM, input.skin ?? MOTHER_SKIN_MM) * mm;
  const { g, nu, nv, e1, e2, m } = frame;
  // The plan widened on every side by the flange and the skin and two nodes more, so the flange is never cut short by
  // its edge; the backs' drafted top and underside carried on into the new nodes as the draft allows.
  // (Step 2: and the lugs' reach beyond the flange.)
  const lugOut = LUG_OUT_MM * mm, lugWide = LUG_WIDE_MM * mm;
  const pad = Math.ceil((flange + lugOut + skin) / g) + 3, NU = nu + 2 * pad, NV = nv + 2 * pad, nodes = NU * NV;
  const u0 = frame.u0 - pad * g, v0 = frame.v0 - pad * g;
  const Ud = new Float64Array(nodes).fill(-Infinity), Ld = new Float64Array(nodes).fill(Infinity), DU = new Float64Array(nodes), DL = new Float64Array(nodes);
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) { const n = i + nu * j, w = i + pad + NU * (j + pad); Ud[w] = frame.upper[n]; Ld[w] = frame.lower[n]; }
  const s1 = LIFT_SLOPE * g, s2 = s1 * Math.SQRT2;
  const spread = (from: number, to: number, step: number) => {
    if (Ud[from] - step > Ud[to]) Ud[to] = Ud[from] - step;
    if (Ld[from] + step < Ld[to]) Ld[to] = Ld[from] + step;
  };
  for (let j = 0; j < NV; j++) for (let i = 0; i < NU; i++) {
    const n = i + NU * j;
    if (i > 0) spread(n - 1, n, s1);
    if (j > 0) { spread(n - NU, n, s1); if (i > 0) spread(n - NU - 1, n, s2); if (i < NU - 1) spread(n - NU + 1, n, s2); }
  }
  for (let j = NV - 1; j >= 0; j--) for (let i = NU - 1; i >= 0; i--) {
    const n = i + NU * j;
    if (i < NU - 1) spread(n + 1, n, s1);
    if (j < NV - 1) { spread(n + NU, n, s1); if (i < NU - 1) spread(n + NU + 1, n, s2); if (i > 0) spread(n + NU - 1, n, s2); }
  }
  DU.set(Ud); DL.set(Ld);
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) { const n = i + nu * j, w = i + pad + NU * (j + pad); DU[w] = frame.drawnUpper[n]; DL[w] = frame.drawnLower[n]; }
  // The footprint, and how far each node outside it lies from it on the plan (a chamfer distance, in two passes).
  const inside = new Uint8Array(nodes), away = new Float64Array(nodes).fill(Infinity);
  for (let n = 0; n < nodes; n++) if (Ud[n] > Ld[n]) { inside[n] = 1; away[n] = 0; }
  const near = (from: number, to: number, step: number) => { if (away[from] + step < away[to]) away[to] = away[from] + step; };
  for (let j = 0; j < NV; j++) for (let i = 0; i < NU; i++) {
    const n = i + NU * j;
    if (i > 0) near(n - 1, n, g);
    if (j > 0) { near(n - NU, n, g); if (i > 0) near(n - NU - 1, n, g * Math.SQRT2); if (i < NU - 1) near(n - NU + 1, n, g * Math.SQRT2); }
  }
  for (let j = NV - 1; j >= 0; j--) for (let i = NU - 1; i >= 0; i--) {
    const n = i + NU * j;
    if (i < NU - 1) near(n + 1, n, g);
    if (j < NV - 1) { near(n + NU, n, g); if (i < NU - 1) near(n + NU + 1, n, g * Math.SQRT2); if (i > 0) near(n + NU - 1, n, g * Math.SQRT2); }
  }
  // The mother mould covers the footprint and the flange beyond it (never the plan's outermost ring, so each half's
  // side stands inside the plan). Outside the footprint the parting is the middle of the drafted top and underside.
  const region = new Uint8Array(nodes), parting = new Float64Array(nodes).fill(NaN);
  let any = false;
  for (let j = 1; j < NV - 1; j++) for (let i = 1; i < NU - 1; i++) {
    const n = i + NU * j;
    if (!(away[n] <= flange + 1e-9) || !Number.isFinite(Ud[n]) || !Number.isFinite(Ld[n])) continue;
    region[n] = 1; any = true;
    if (!inside[n]) parting[n] = (Ud[n] + Ld[n]) / 2;
  }
  // (Step 2: which tab each node belongs to (−1: none); nodes a dimple's or a key's square takes; the dimples' middles; the keys.)
  // (And the shapes of the keys' and dimples' discs of cells, each size worked out once: `discOf`.)
  const discShapes = new Map<number, { cells: number[]; nodes: number[]; outline: number[] }>();
  const lugOf = new Int32Array(nodes).fill(-1), taken = new Uint8Array(nodes), dimples: number[] = [], keyList: { c: number; top: number; inner: number; at: number[] }[] = [];
  timings.plan = performance.now() - started;
  if (!any) return { made: false, why: MOTHER_NOT.backs };
  await input.breathe?.();
  // (Step 3: the nodes the hole over the spare may take, on either half, at the most: kept clear of the keys, the
  // dimples and the lugs' tabs, so the patches and tabs are never cut.)
  const holeNear = input.hole ? nearHole(input.hole) : null;
  const keysLugs = layKeysAndLugs();
  timings.keys = performance.now() - started - timings.plan;
  await input.breathe?.();
  // Which node of the backs is a button's hollow (drawn below the drafted back), and whose: the nearest button on that side.
  const buttonOf = [new Int16Array(nodes).fill(-1), new Int16Array(nodes).fill(-1)];
  for (const side of [0, 1]) {
    const list = frame.buttons.filter(button => button[4] === (side === 0 ? 1 : -1));
    if (!list.length) continue;
    const plan = list.map(([k, x, y, z]) => [k, e1[0] * x + e1[1] * y + e1[2] * z, e2[0] * x + e2[1] * y + e2[2] * z]);
    for (let n = 0; n < nodes; n++) {
      if (!inside[n] || !(side === 0 ? DU[n] < Ud[n] - 1e-9 * Math.max(1, Math.abs(Ud[n])) : DL[n] > Ld[n] + 1e-9 * Math.max(1, Math.abs(Ld[n])))) continue;
      const u = u0 + (n % NU) * g, v = v0 + Math.floor(n / NU) * g;
      let best = Infinity;
      for (const [k, bu, bv] of plan) { const d = (u - bu) ** 2 + (v - bv) ** 2; if (d < best) { best = d; buttonOf[side][n] = k; } }
    }
  }
  const halves: MotherHalf[] = [], built: { sign: number; inner: Float64Array; outer: Float64Array }[] = [];
  for (const side of [0, 1]) {
    // (Built upwards for the upper half; for the lower, on heights turned over, and turned back as its corners are placed.)
    const sign = side === 0 ? 1 : -1, inner = new Float64Array(nodes).fill(NaN), outer = new Float64Array(nodes).fill(NaN);
    for (let n = 0; n < nodes; n++) if (region[n]) inner[n] = sign * (inside[n] ? (side === 0 ? DU[n] : DL[n]) : parting[n]);
    // The outside: the inside grown by a ball of the skin's radius, sampled on the plan's triangles; on the flange, at
    // least the flange's thickness off the parting.
    await grow(inner, skin, 4, outer, n => region[n] === 1);
    for (let n = 0; n < nodes; n++) if (region[n] && !inside[n]) outer[n] = Math.max(outer[n], inner[n] + thick);
    built.push({ sign, inner, outer });
  }
  // Step 3: the hole over the spare. Each half gives up the nodes whose stretch from its inside to its outside, along
  // the lift, reaches into the hole; on the flange (outside the backs' footprint) a node either half gives up both do,
  // so the hole is split by the parting and the two parting faces stay the same.
  const regions = [region, region];
  let split = false;
  if (input.hole) {
    const cut = built.map(({ sign, inner, outer }) => {
      const gone = new Uint8Array(nodes);
      for (let n = 0; n < nodes; n++) if (region[n] && holeNear![n] && columnInHole(input.hole!, nodeU(n), nodeV(n), sign * inner[n], sign * outer[n])) gone[n] = 1;
      return gone;
    });
    for (let n = 0; n < nodes; n++) if (!inside[n] && (cut[0][n] || cut[1][n])) { cut[0][n] = cut[1][n] = 1; split = true; }
    for (const side of [0, 1]) { const own = region.slice(); for (let n = 0; n < nodes; n++) if (cut[side][n]) own[n] = 0; regions[side] = own; }
  }
  // Step 4 (picks 3, 17, 18 and 37 to 46): each half as it will print, unless asked for step 3's solid skin.
  const printing = input.print !== false, scale = Number.isFinite(input.scale) && input.scale! > 0 ? input.scale! : 1;
  for (const side of [0, 1]) {
    const { sign, inner, outer } = built[side];
    if (!printing) { halves.push(halfFaces(side, sign, inner, outer, regions[side], inside, buttonOf[side], patchesOf(side, sign, inner, outer))); continue; }
    await input.breathe?.();
    halves.push(await printedHalf(side, sign, inner, outer, regions[side]));
  }
  timings.halves = performance.now() - started - timings.plan - timings.keys;
  const { keys, keysLean, lugs, lugsWanted, lugsSteep, lugsGap, rim } = keysLugs;
  // (Whether the plan is too coarse for a key's cells on the flange at all: its disc of whole cells round its 10 mm
  // foot, and a node of the flange beyond it each side, wider than the flange, as on cells over 4 mm.)
  const keyCells = (() => { let lo = 0, hi = 0; for (const [i] of discCells(KEY_ACROSS_MM / 2 * mm + PATCH_GAP * g, g)) { lo = Math.min(lo, i); hi = Math.max(hi, i); } return hi - lo + 1; })();
  const keysCoarse = (keyCells + 1) * g > flange + 1e-9;
  return { made: true, lift: frame.axis, skin, flange, thick, unit: mm, scale, halves: halves as [MotherHalf, MotherHalf], doubt: !!input.doubt, timings,
    keys: Float32Array.from(keys.flatMap(key => key.at)), keysWanted: KEYS_AT.length, keysLean, keysCoarse, lugs: Float32Array.from(lugs), lugsWanted, lugsSteep, lugsGap, rim,
    hole: input.hole ? { across: input.hole.across, split } : null,
    bare: Array.from({ length: frame.pieces }, (_, k) => k).filter(k => !frame.buttons.some(button => button[0] === k)) };

  /** Whether the stretch along the lift over (u, v) from height `lo` to `hi` (either way round) reaches into the hole:
   * sampled at its ends and every cell's height between (at least eight places). */
  function columnInHole(hole: NonNullable<MotherInput['hole']>, u: number, v: number, lo: number, hi: number) {
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return false;
    const steps = Math.max(8, Math.ceil(Math.abs(hi - lo) / g));
    for (let q = 0; q <= steps; q++) {
      const h = lo + (hi - lo) * q / steps;
      if (hole.has(e1[0] * u + e2[0] * v + m[0] * h, e1[1] * u + e2[1] * v + m[1] * h, e1[2] * u + e2[2] * v + m[2] * h)) return true;
    }
    return false;
  }

  /** The nodes the hole may take from either half, at the most: each node of the region whose stretch from the inside
   * to as far as its outside can reach (the highest inside within the skin's reach, and the skin or the flange more)
   * meets the hole. Those and the nodes round them are taken (`taken`), so no key or dimple goes there. */
  function nearHole(hole: NonNullable<MotherInput['hole']>) {
    const near = new Uint8Array(nodes), ring = Math.ceil(skin / g) + 1, more = Math.max(skin, thick) + skin;
    for (let j = 1; j < NV - 1; j++) for (let i = 1; i < NU - 1; i++) {
      const n = i + NU * j;
      if (!region[n]) continue;
      const up = inside[n] ? DU[n] : parting[n], down = inside[n] ? DL[n] : parting[n];
      let most = up, least = down;
      for (let dj = -ring; dj <= ring; dj++) for (let di = -ring; di <= ring; di++) {
        const w = i + di + NU * (j + dj);
        if (i + di < 0 || j + dj < 0 || i + di >= NU || j + dj >= NV || !region[w]) continue;
        const a = inside[w] ? DU[w] : parting[w], b = inside[w] ? DL[w] : parting[w];
        if (a > most) most = a;
        if (b < least) least = b;
      }
      if (columnInHole(hole, nodeU(n), nodeV(n), up, most + more) || columnInHole(hole, nodeU(n), nodeV(n), least - more, down)) near[n] = 1;
    }
    for (let j = 0; j < NV; j++) for (let i = 0; i < NU; i++) {
      if (!near[i + NU * j]) continue;
      for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) if (i + di >= 0 && j + dj >= 0 && i + di < NU && j + dj < NV) taken[i + di + NU * (j + dj)] = 1;
    }
    return near;
  }

  /** A place on the plan (u, v) of node w, as every triangle's corner there has it. */
  function nodeU(w: number) { return u0 + (w % NU) * g; }
  function nodeV(w: number) { return v0 + Math.floor(w / NU) * g; }
  /** A height field over the plan's nodes at (u, v), on the plan's triangles (each cell split along n to n + 1 + NU, as
   * the halves' faces are): NaN where the triangle is not wholly in it. */
  function between(values: Float64Array, u: number, v: number) {
    const fu = (u - u0) / g, fv = (v - v0) / g, i = Math.floor(fu), j = Math.floor(fv);
    if (i < 0 || j < 0 || i >= NU - 1 || j >= NV - 1) return NaN;
    const a = fu - i, b = fv - j, w = i + NU * j;
    return a >= b ? values[w] + a * (values[w + 1] - values[w]) + b * (values[w + 1 + NU] - values[w + 1])
      : values[w] + b * (values[w + NU] - values[w]) + a * (values[w + 1 + NU] - values[w + NU]);
  }

  /** The inside grown by a ball of radius `radius` (`rings` rings of samples within its reach, 24 ways round each),
   * at each node `only` asks for, into `out`: the highest of the inside plus the ball's rise over every sample, on the
   * plan's triangles (each cell split along n to n + 1 + NU, as the backs' faces are; a triangle not wholly where the
   * inside is known gives no number, and no sample). */
  async function grow(inner: Float64Array, radius: number, rings: number, out: Float64Array, only: (n: number) => boolean) {
    const ways = 24, samples = new Float64Array(rings * ways * 3);
    for (let r = 1, q = 0; r <= rings; r++) for (let w = 0; w < ways; w++, q += 3) {
      const d = radius * r / rings, angle = (w + (r % 2) / 2) * 2 * Math.PI / ways;
      samples[q] = d * Math.cos(angle) / g; samples[q + 1] = d * Math.sin(angle) / g; samples[q + 2] = Math.sqrt(Math.max(0, radius * radius - d * d));
    }
    for (let n = 0; n < nodes; n++) {
      if ((n & 4095) === 4095) await input.breathe?.();
      if (!only(n)) continue;
      const ci = n % NU, cj = (n - ci) / NU;
      let top = inner[n] + radius;
      for (let q = 0; q < samples.length; q += 3) {
        const fu = ci + samples[q], fv = cj + samples[q + 1], i = Math.floor(fu), j = Math.floor(fv);
        if (i < 0 || j < 0 || i >= NU - 1 || j >= NV - 1) continue;
        const a = fu - i, b = fv - j, w = i + NU * j;
        const h = a >= b ? inner[w] + a * (inner[w + 1] - inner[w]) + b * (inner[w + 1 + NU] - inner[w + 1])
          : inner[w] + b * (inner[w + NU] - inner[w]) + a * (inner[w + 1 + NU] - inner[w + NU]);
        if (h + samples[q + 2] > top) top = h + samples[q + 2];
      }
      out[n] = top;
    }
  }

  /** The plan's triangles wholly within `region` (each cell, named by its lowest node n, in two: A = n, n + 1, n + 1 +
   * NU and B = n, n + 1 + NU, n + NU, both wound the plan's own way), and the edges that have no neighbour across, as
   * pairs of nodes in their triangle's winding (the region on their left). Across each edge the neighbour is known
   * (A's bottom edge: B of the cell below; its right: B of the cell to the right; B's top: A of the cell above; its
   * left: A of the cell to the left; the diagonal: the other of the same cell). */
  function cellsOf(region: Uint8Array) {
    const A = new Uint8Array(nodes), B = new Uint8Array(nodes);
    let faces = 0;
    for (let j = 0; j + 1 < NV; j++) for (let i = 0; i + 1 < NU; i++) {
      const n = i + NU * j;
      if (region[n] && region[n + 1] && region[n + 1 + NU]) { A[n] = 1; faces++; }
      if (region[n] && region[n + 1 + NU] && region[n + NU]) { B[n] = 1; faces++; }
    }
    const open: number[] = [];
    for (let j = 0; j + 1 < NV; j++) for (let i = 0; i + 1 < NU; i++) {
      const n = i + NU * j;
      if (A[n]) {
        if (!(j > 0 && B[n - NU])) open.push(n, n + 1);
        if (!(i + 2 < NU && B[n + 1])) open.push(n + 1, n + 1 + NU);
        if (!B[n]) open.push(n + 1 + NU, n);
      }
      if (B[n]) {
        if (!A[n]) open.push(n, n + 1 + NU);
        if (!(j + 2 < NV && A[n + NU])) open.push(n + 1 + NU, n + NU);
        if (!(i > 0 && A[n - 1])) open.push(n + NU, n);
      }
    }
    return { A, B, faces, open };
  }

  /** The keys, the lugs and their dimples laid out on the plan (picks 13 to 15): the lugs' tabs are added to the region,
   * their parting a plane fitted to the flange beside each. */
  function layKeysAndLugs() {
    // The rim: the outer edge of the flange, as the region's edges with no neighbour go round it (anticlockwise, the
    // region on their left), smoothed a little so that its length and the way it faces are not the cells' steps.
    const { open } = cellsOf(region);
    const from = new Map<number, number[]>();
    for (let e = 0; e < open.length / 2; e++) { const a = open[e * 2]; let list = from.get(a); if (!list) from.set(a, list = []); list.push(e); }
    const used = new Uint8Array(open.length / 2);
    let best: number[] = [], bestArea = 0;
    for (let e0 = 0; e0 < used.length; e0++) {
      if (used[e0]) continue;
      const loop: number[] = [];
      let e = e0;
      while (e >= 0 && !used[e]) {
        used[e] = 1; loop.push(open[e * 2]);
        const next = from.get(open[e * 2 + 1]) ?? [];
        e = next.find(f => !used[f]) ?? -1;
      }
      let area = 0;
      for (let k = 0; k < loop.length; k++) { const a = loop[k], b = loop[(k + 1) % loop.length]; area += nodeU(a) * nodeV(b) - nodeU(b) * nodeV(a); }
      if (area > bestArea) { bestArea = area; best = loop; }
    }
    const L = best.length, pu = new Float64Array(L), pv = new Float64Array(L);
    for (let k = 0; k < L; k++) { pu[k] = nodeU(best[k]); pv[k] = nodeV(best[k]); }
    for (let pass = 0; pass < 4; pass++) {
      const qu = pu.slice(), qv = pv.slice();
      for (let k = 0; k < L; k++) { const a = (k + L - 1) % L, b = (k + 1) % L; pu[k] = (qu[a] + 2 * qu[k] + qu[b]) / 4; pv[k] = (qv[a] + 2 * qv[k] + qv[b]) / 4; }
    }
    const arc = new Float64Array(L + 1);
    for (let k = 0; k < L; k++) arc[k + 1] = arc[k] + Math.hypot(pu[(k + 1) % L] - pu[k], pv[(k + 1) % L] - pv[k]);
    const rim = arc[L];
    // (The way along the rim at each of its places, and outwards: to its right.)
    const tu = new Float64Array(L), tv = new Float64Array(L);
    for (let k = 0; k < L; k++) { const a = (k + L - 1) % L, b = (k + 1) % L, du = pu[b] - pu[a], dv = pv[b] - pv[a], l = Math.hypot(du, dv) || 1; tu[k] = du / l; tv[k] = dv / l; }
    const at = (s: number) => {
      if (!(rim > 0)) return 0;
      const t = ((s % rim) + rim) % rim;
      let lo = 0, hi = L;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (arc[mid] <= t) lo = mid; else hi = mid; }
      return lo;
    };
    // Nodes near a rim place, each with how far along the rim and how far out from it it lies.
    const around = (k: number, reach: number, visit: (n: number, along: number, out: number) => void) => {
      const ci = Math.round((pu[k] - u0) / g), cj = Math.round((pv[k] - v0) / g), r = Math.ceil(reach / g) + 1;
      for (let j = Math.max(1, cj - r); j <= Math.min(NV - 2, cj + r); j++) for (let i = Math.max(1, ci - r); i <= Math.min(NU - 2, ci + r); i++) {
        const n = i + NU * j, du = u0 + i * g - pu[k], dv = v0 + j * g - pv[k];
        visit(n, du * tu[k] + dv * tv[k], du * tv[k] - dv * tu[k]);
      }
    };
    // At each rim place: the flange's lean beside it (a plane fitted to its parting there) and whether a tab fits.
    const planes: ([number, number, number] | null)[] = new Array(L).fill(null), lean = new Float64Array(L).fill(Infinity), room = new Uint8Array(L);
    const reach = Math.hypot(lugWide / 2, flange + lugOut) + 2 * g, needed = .6 * lugWide * lugOut / (g * g);
    for (let k = 0; k < L; k++) {
      const xs: number[] = [], ys: number[] = [], hs: number[] = [];
      let free = 0;
      around(k, reach, (n, along, out) => {
        if (Math.abs(along) > lugWide / 2) return;
        if (region[n] && !inside[n] && out <= g && out >= -flange) { xs.push(nodeU(n)); ys.push(nodeV(n)); hs.push(parting[n]); }
        if (!region[n] && out >= -flange / 2 && out <= lugOut) free++;
      });
      const plane = planeFit(xs, ys, hs, pu[k], pv[k]);
      if (plane) { planes[k] = plane; lean[k] = Math.atan(Math.hypot(plane[1], plane[2])); }
      room[k] = free >= needed ? 1 : 0;
    }
    // (Step 3: and no tab where the hole over the spare goes.)
    const clearOfHole = new Uint8Array(L).fill(1);
    if (input.hole) for (let k = 0; k < L; k++) {
      const z = planes[k]?.[0];
      if (z === undefined) continue;
      for (const along of [-lugWide / 2, 0, lugWide / 2]) for (const out of [-flange / 2, 0, lugOut / 2, lugOut]) {
        const u = pu[k] + along * tu[k] + out * tv[k], v = pv[k] + along * tv[k] - out * tu[k];
        if (columnInHole(input.hole, u, v, z - thick - skin, z + thick + skin)) clearOfHole[k] = 0;
      }
    }
    const limit = input.lugLean ?? LUG_LEAN, fits = (k: number) => lean[k] < limit && room[k] === 1 && clearOfHole[k] === 1;
    // How many lugs: one at least every 120 mm of rim, never fewer than four, an even number (in pairs). Tried from
    // eight starts along the rim; each pair (two lugs half the rim apart) slid together, as little as it needs, to
    // where both fit; where no slide lets both fit, each slid alone (unpaired); where neither, not placed. The start
    // that places most, then pairs most, then slides least, is kept.
    let wanted = Math.max(LUGS_LEAST, Math.ceil(rim / (LUG_EVERY_MM * mm) - 1e-9));
    if (wanted % 2) wanted++;
    const every = LUG_EVERY_MM * mm, spacing = rim / wanted, slide = Math.max(0, spacing / 2 - lugWide / 2 - 2 * g), steps = Math.floor(slide / g);
    type Trial = { places: [number, number][]; placed: number; paired: number; moved: number; start: number };
    let chosen: Trial | null = null;
    const find = (s: number, also?: number): number => {
      for (let q = 0; q <= steps; q++) for (const way of q ? [1, -1] : [1]) {
        const k = at(s + way * q * g);
        if (!fits(k)) continue;
        if (also !== undefined && !fits(at(also + way * q * g))) continue;
        return way * q * g;
      }
      return NaN;
    };
    for (let t = 0; t < 8 && rim > 0; t++) {
      const start = t * spacing / 8, trial: Trial = { places: [], placed: 0, paired: 0, moved: 0, start };
      for (let i = 0; i < wanted / 2; i++) {
        const a = start + i * spacing, b = a + rim / 2, both = find(a, b);
        if (Number.isFinite(both)) { trial.places.push([at(a + both), at(b + both)]); trial.placed += 2; trial.paired += 2; trial.moved += 2 * Math.abs(both); continue; }
        const one = find(a), other = find(b);
        trial.places.push([Number.isFinite(one) ? at(a + one) : -1, Number.isFinite(other) ? at(b + other) : -1]);
        if (Number.isFinite(one)) { trial.placed++; trial.moved += Math.abs(one); }
        if (Number.isFinite(other)) { trial.placed++; trial.moved += Math.abs(other); }
      }
      if (!chosen || trial.placed > chosen.placed || (trial.placed === chosen.placed && (trial.paired > chosen.paired || (trial.paired === chosen.paired && trial.moved < chosen.moved - 1e-9)))) chosen = trial;
    }
    // The tabs: more of the region, their parting the plane fitted beside each; each with its dimple, in its outer
    // face, as near the middle of the tab as its cells allow, and wholly on this tab (or the flange beside it). A tab
    // is laid only where, after the tabs before it, it still has its room; one whose dimple finds no room is taken
    // away again, and not counted.
    const dimpleReach = DIMPLE_ACROSS_MM / 2 * mm + PATCH_GAP * g;
    const discIn = (c: number, r: number, ok: (n: number) => boolean) => { const disc = discOf(c, r); return !!disc && disc.nodes.every(ok); };
    const mark = (c: number, r: number, into: Uint8Array) => { for (const n of discOf(c, r)?.nodes ?? []) into[n] = 1; };
    const nodeAt = (u: number, v: number) => Math.round((u - u0) / g) + NU * Math.round((v - v0) / g);
    const lugAt: number[] = [], partners: number[] = [];
    const tabAt = (k: number, visit: (n: number) => void) => around(k, reach, (n, along, out) => { if (!region[n] && Math.abs(along) <= lugWide / 2 && out >= -flange / 2 && out <= lugOut) visit(n); });
    const layLug = (k: number): number => {
      if (k < 0) return -1;
      let free = 0;
      tabAt(k, () => { free++; });
      if (free < needed) return -1;
      const plane = planes[k]!, id = lugAt.length, laid: number[] = [];
      tabAt(k, n => { region[n] = 1; lugOf[n] = id; parting[n] = plane[0] + plane[1] * (nodeU(n) - pu[k]) + plane[2] * (nodeV(n) - pv[k]); laid.push(n); });
      for (let out = lugOut / 2; out >= -flange / 2; out -= g / 2) {
        const c = nodeAt(pu[k] + out * tv[k], pv[k] - out * tu[k]);
        if (c < 0 || c >= nodes || lugOf[c] !== id || !discIn(c, dimpleReach, n => region[n] === 1 && !inside[n] && !taken[n] && (lugOf[n] === id || lugOf[n] < 0))) continue;
        mark(c, dimpleReach, taken);
        dimples.push(c);
        lugAt.push(k); partners.push(-1);
        return id;
      }
      for (const n of laid) { region[n] = 0; lugOf[n] = -1; parting[n] = NaN; }
      return -1;
    };
    for (const [a, b] of chosen?.places ?? []) {
      const first = layLug(a), second = layLug(b);
      if (first >= 0 && second >= 0) { partners[first] = second; partners[second] = first; }
    }
    // The gaps round the rim once the lugs have slid: where one is still over 120 mm, a lug more in its middle (slid as
    // the others are, to where it fits); where none fits, the widest gap left is said.
    const gapsOf = () => {
      const arcs = lugAt.map(k => arc[k]).sort((p, q) => p - q);
      let widest = 0, from = 0;
      for (let i = 0; i < arcs.length; i++) { const gap = i + 1 < arcs.length ? arcs[i + 1] - arcs[i] : arcs[0] + rim - arcs[i]; if (gap > widest) { widest = gap; from = arcs[i]; } }
      return { widest: arcs.length ? widest : rim, from };
    };
    let added = 0, gap = gapsOf();
    for (let tries = 0; rim > 0 && lugAt.length && gap.widest > every + 1e-9 && tries < wanted; tries++) {
      const middle = gap.from + gap.widest / 2, reachOf = Math.max(0, gap.widest / 2 - lugWide - 2 * g);
      let done = false;
      for (let q = 0; !done && q * g <= reachOf; q++) for (const way of q ? [1, -1] : [1]) {
        const k = at(middle + way * q * g);
        if (fits(k) && layLug(k) >= 0) { done = true; break; }
      }
      if (!done) break;
      added++;
      gap = gapsOf();
    }
    const lugs: number[] = [];
    lugAt.forEach((k, id) => {
      const z = planes[k]![0], point = (u: number, v: number, h: number) => [e1[0] * u + e2[0] * v + m[0] * h, e1[1] * u + e2[1] * v + m[1] * h, e1[2] * u + e2[2] * v + m[2] * h];
      lugs.push(...point(pu[k], pv[k], z), ...point(tv[k], -tu[k], 0), lean[k], partners[id]);
    });
    wanted += added;
    const lugsGap = lugAt.length && gap.widest > every + 1e-9 ? gap.widest : 0;
    // The keys: unevenly round the rim (pick 13), from midway between the first two lugs; each slid along the rim, as
    // little as it needs, to where its square of cells lies wholly on the flange, clear of the tabs and the dimples,
    // and its cone keeps its draft over the flange's lean.
    const R0 = KEY_ACROSS_MM / 2 * mm, tall = KEY_TALL_MM * mm, keyReach = R0 + PATCH_GAP * g, keyWays = ringWays(R0, g), drafted = Math.tan(KEY_DRAFT + .5 * Math.PI / 180);
    const keys: { c: number; top: number; inner: number; at: number[] }[] = [];
    const base = lugAt.length ? arc[lugAt[0]] + spacing / 2 : 0, keyed = new Uint8Array(nodes), keyArcs: number[] = [];
    // (Why the keys that do not go do not: each such key is counted as leaning where, of the places it tried, more
    // were refused for the flange's lean than for want of room for its cells (on the flange, clear of the backs, the
    // tabs, the dimples, the hole and the other keys); otherwise it is counted as finding no room. So a key on a
    // flange that leans is said to want a level place, and one on a flange too narrow for its cells, with only a few
    // places that happen to have room and lean, is said to want room.)
    let keysLean = 0;
    for (const share of KEYS_AT) {
      // (Step 3: slid up to a sixth of the rim, not a tenth, where the hole over the spare takes part of the flange.)
      const s = base + share * rim, most = Math.floor((input.hole ? .16 : .1) * rim / g);
      let done = false, leant = 0, cramped = 0;
      // (Across the flange, at its middle or a little to either side, where its cells clear the backs and the edge.)
      for (let q = 0; q <= most && !done; q++) for (const way of q ? [1, -1] : [1]) for (const inwards of [.5, .4, .6, .3, .7]) {
        if (done) break;
        const k = at(s + way * q * g), c = nodeAt(pu[k] - inwards * flange * tv[k], pv[k] + inwards * flange * tu[k]);
        // (Still unevenly round the rim once slid: the three gaps between the keys all differ by 3 per cent of the
        // rim at the least, so that the halves still close only one way.)
        if (keyArcs.length === 2) {
          const arcs = [...keyArcs, arc[k]].sort((p, q) => p - q), gaps = [arcs[1] - arcs[0], arcs[2] - arcs[1], rim - arcs[2] + arcs[0]];
          if (Math.min(Math.abs(gaps[0] - gaps[1]), Math.abs(gaps[1] - gaps[2]), Math.abs(gaps[2] - gaps[0])) < KEYS_UNEVEN * rim) continue;
        }
        if (c < 0 || c >= nodes || !discIn(c, keyReach, n => region[n] === 1 && !inside[n] && lugOf[n] < 0 && !taken[n] && !keyed[n])) { cramped++; continue; }
        // (The cone's top flat at 6 mm over the lowest of the flange under its cells, so that the upper flange, 10 mm
        // over the parting everywhere, keeps at least 4 mm over the socket (pick 26); only where the flange under its
        // foot rises no more than 2 mm, so that it stands at least 4 mm proud of it all round (pick 23). Its foot on
        // the parting; its side drafted 10 degrees at the least.)
        const cu = nodeU(c), cv = nodeV(c);
        let base = Infinity;
        for (const n of discOf(c, keyReach)!.nodes) if (parting[n] < base) base = parting[n];
        const top = base + tall;
        let low = Infinity, high = -Infinity;
        for (let w = 0; w < keyWays; w++) { const t = w * 2 * Math.PI / keyWays, h = between(parting, cu + R0 * Math.cos(t), cv + R0 * Math.sin(t)); if (h < low) low = h; if (h > high) high = h; }
        if (!(top - high >= KEY_LEAST_MM * mm)) { leant++; continue; }
        const inner = R0 - (top - low) * drafted;
        if (!Number.isFinite(inner) || inner < .4 * R0) { leant++; continue; }
        mark(c, keyReach + 2 * g, keyed);
        keyArcs.push(arc[k]);
        keys.push({ c, top, inner, at: [e1[0] * cu + e2[0] * cv + m[0] * base, e1[1] * cu + e2[1] * cv + m[1] * base, e1[2] * cu + e2[2] * cv + m[2] * base] });
        done = true;
        break;
      }
      if (!done && leant > cramped) keysLean++;
    }
    keyList.push(...keys);
    const placed = lugs.length / 8;
    return { keys, keysLean, lugs, lugsWanted: rim > 0 ? wanted : 0, lugsSteep: rim > 0 ? wanted - placed : 0, lugsGap, rim, rimU: pu, rimV: pv };
  }

  /** The patches of one half (`sign` its way along the lift, `inner` and `outer` its heights turned so that its
   * outside is up): the keys' (on its inside: a key on the lower half, a socket in the upper, the same shape) and
   * the dimples' (on its outside). */
  function patchesOf(side: number, sign: number, inner: Float64Array, outer: Float64Array): Patch[] {
    const out: Patch[] = [], R0 = KEY_ACROSS_MM / 2 * mm, keyReach = R0 + PATCH_GAP * g, keyWays = ringWays(R0, g);
    for (const key of keyList) {
      const cu = nodeU(key.c), cv = nodeV(key.c), foot: number[] = [], top: number[] = [];
      for (let w = 0; w < keyWays; w++) {
        const t = w * 2 * Math.PI / keyWays, fu = cu + R0 * Math.cos(t), fv = cv + R0 * Math.sin(t);
        // (In the scene's heights, then turned for this half: so the two halves' patches are the very same.)
        foot.push(fu, fv, sign * between(parting, fu, fv));
        top.push(cu + key.inner * Math.cos(t), cv + key.inner * Math.sin(t), sign * key.top);
      }
      out.push(ringPatch(key.c, keyReach, 0, [foot, top], [cu, cv, sign * key.top], side === 0 ? MOTHER_FACE.socket : MOTHER_FACE.key, MOTHER_FACE.parting, keyWays));
    }
    const across = DIMPLE_ACROSS_MM * mm, deep = DIMPLE_DEEP_MM * mm, dimpleReach = across / 2 + PATCH_GAP * g, dimpleWays = ringWays(across / 2, g);
    for (const c of dimples) {
      const cu = nodeU(c), cv = nodeV(c), rings: number[][] = [];
      for (const share of [1, .8, .6, .4, .2]) {
        const ring: number[] = [], r = share * across / 2;
        for (let w = 0; w < dimpleWays; w++) { const t = w * 2 * Math.PI / dimpleWays, u = cu + r * Math.cos(t), v = cv + r * Math.sin(t); ring.push(u, v, between(outer, u, v) - dimpleDepth(r, across, deep)); }
        rings.push(ring);
      }
      out.push(ringPatch(c, dimpleReach, 1, rings, [cu, cv, outer[c] - deep], MOTHER_FACE.dimple, lugOf[c] >= 0 ? MOTHER_FACE.lug : MOTHER_FACE.outside, dimpleWays));
    }
    void inner;
    return out;
  }

  /** The plan's cells that come within `r` of node c (each named by its lowest node), and their nodes: a disc of
   * whole cells, its outline in steps, which is seen whole from its middle (each ray from it crosses the outline
   * once). Null where it would reach the plan's outermost ring. */
  function discOf(c: number, r: number): { cells: number[]; nodes: number[]; outline: number[] } | null {
    const ci = c % NU, cj = (c - ci) / NU, R = Math.ceil(r / g) + 1;
    if (ci - R < 1 || cj - R < 1 || ci + R > NU - 2 || cj + R > NV - 2) return null;
    // (The disc's shape is the same wherever it is: worked out once for each size.)
    let shape = discShapes.get(r);
    if (!shape) {
      const offsets = discCells(r, g), cellsAt = offsets.map(([i, j]) => i + NU * j), seen = new Set<number>();
      for (const n of cellsAt) for (const w of [n, n + 1, n + NU, n + NU + 1]) seen.add(w);
      discShapes.set(r, shape = { cells: cellsAt, nodes: [...seen], outline: discOutline(offsets).map(([i, j]) => i + NU * j) });
    }
    return { cells: shape.cells.map(n => c + n), nodes: shape.nodes.map(n => c + n), outline: shape.outline.map(n => c + n) };
  }

  /** A patch of one surface over the disc of cells within `r` of node c (`discOf`): its outline of nodes zipped to the
   * first ring, each ring to the next, and the last to the middle. Rings: (u, v, height) for each of `W` ways round
   * (`ringWays`), anticlockwise. `kind` for all but the zip, which is `rimKind`. */
  function ringPatch(c: number, r: number, surface: 0 | 1, rings: number[][], middle: number[], kind: number, rimKind: number, W: number): Patch {
    const { cells, outline: rimNodes } = discOf(c, r)!;
    const verts: number[] = [], tris: number[] = [], kinds: number[] = [];
    for (const ring of rings) verts.push(...ring);
    verts.push(...middle);
    const vert = (r: number, w: number) => -1 - (r * W + ((w % W) + W) % W), centre = -1 - rings.length * W;
    // (The square's rim, its nodes as (u, v), zipped to the first ring.)
    const loop: number[] = [], first: number[] = [];
    for (const n of rimNodes) loop.push(nodeU(n), nodeV(n));
    for (let w = 0; w < W; w++) first.push(rings[0][w * 3], rings[0][w * 3 + 1]);
    const zipped = zipLoops(loop, first, nodeU(c), nodeV(c)), P = rimNodes.length;
    for (let t = 0; t < zipped.length; t += 3) { for (let q = 0; q < 3; q++) { const i = zipped[t + q]; tris.push(i < P ? rimNodes[i] : vert(0, i - P)); } kinds.push(rimKind); }
    for (let r = 0; r + 1 < rings.length; r++) for (let w = 0; w < W; w++) {
      tris.push(vert(r, w), vert(r, w + 1), vert(r + 1, w + 1)); kinds.push(kind);
      tris.push(vert(r, w), vert(r + 1, w + 1), vert(r + 1, w)); kinds.push(kind);
    }
    for (let w = 0; w < W; w++) { tris.push(vert(rings.length - 1, w), vert(rings.length - 1, w + 1), centre); kinds.push(kind); }
    return { surface, cells, verts, tris, kinds };
  }

  /** Step 4: one half as it will print (docs/matrix-mother.md, picks 3, 17, 18 and 37 to 46), on the half's own plan
   * (`inner` and `outer` its heights turned so that its outside is up; `base` its region, the hole taken out):
   * - the grid: ribs as spokes from its foot and rings round it, 12 mm deep, with openings between; the skin stays solid
   *   round the flange, the buttons and the hole (pick 38);
   * - where it does not fit the printer at the mould's size, cuts along the lift into sections that each fit (picks 17
   *   and 44), each with a ridge along its cuts to clamp it to the next (pick 45);
   * - for each section, cavity up: its foot, a flat plane cut into its outside (pick 41); the flange chamfered under, a
   *   little steeper than 45 degrees (pick 39); the grid carried straight down to the foot wherever it would overhang
   *   (pick 41); and the printing check of what it is then (pick 42).
   * Each section is a closed solid by step 1's own rules (a side wherever its region ends); the half's triangles are
   * its sections' in turn. */
  async function printedHalf(side: number, sign: number, inner: Float64Array, outer: Float64Array, base: Uint8Array): Promise<MotherHalf> {
    // (A rib takes at least three rows of the plan's nodes, so at least two of its cells: on a coarse plan, cells over
    // 6 mm, a rib a node wide would leave its openings touching at a corner, and the half no longer a closed solid.)
    // (The printer's bridge and ledge at the size the half prints, the mould's: on the plan, in the scene's units.)
    const limits = printLimits(mm, scale);
    const plan = { NU, NV, g }, k = scale / mm, D = g * Math.max(Math.ceil(RIB_WIDE_MM * mm / g) + 1, 3) / 2, footCut = FOOT_CUT_MM * mm;
    const inPlan = (i: number, j: number) => i >= 0 && j >= 0 && i < NU && j < NV;
    /** Where the region's triangles round a node fall into more than one group, touching only at that node (two
     * openings meeting at a corner, say), the nodes round it that `allowed` gives are added, or else the node taken
     * away, until there is none: so the half is a closed solid, every edge met once each way. */
    const unpinch = (mask: Uint8Array, allowed: (n: number) => boolean) => {
      for (let round = 0; round < 40; round++) {
        const { A, B } = cellFlags(plan, mask);
        let changed = false;
        for (let n = 0; n < nodes; n++) {
          if (!mask[n]) continue;
          const i = n % NU, j = (n - i) / NU;
          // (The six triangles round a node, in turn: each shares an edge from it with the next.)
          const fan = [A[n], B[n], i > 0 ? A[n - 1] : 0, i > 0 && j > 0 ? B[n - 1 - NU] : 0, i > 0 && j > 0 ? A[n - 1 - NU] : 0, j > 0 ? B[n - NU] : 0];
          let groups = 0;
          for (let f = 0; f < 6; f++) if (fan[f] && !fan[(f + 5) % 6]) groups++;
          if (groups < 2) continue;
          let added = false;
          for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
            if ((!di && !dj) || !inPlan(i + di, j + dj)) continue;
            const q = n + di + NU * dj;
            if (!mask[q] && allowed(q)) { mask[q] = 1; added = true; }
          }
          if (!added) mask[n] = 0;
          changed = true;
        }
        if (!changed) return;
      }
    };
    // What is what on the plan: the backs' footprint (the grid's domain), the flange (and the lugs' tabs), the nodes
    // the hole took, the buttons, and the tabs with their dimples (kept out of the flange's chamfer).
    const domain = new Uint8Array(nodes), flangeAt = new Uint8Array(nodes), holed = new Uint8Array(nodes), buttoned = new Uint8Array(nodes), tabbed = new Uint8Array(nodes);
    let holes = false;
    for (let n = 0; n < nodes; n++) {
      if (base[n] && inside[n]) domain[n] = 1;
      if (base[n] && !inside[n]) flangeAt[n] = 1;
      if (region[n] && !base[n]) { holed[n] = 1; holes = true; }
      if (buttonOf[side][n] >= 0) buttoned[n] = 1;
      if (lugOf[n] >= 0) tabbed[n] = 1;
    }
    for (const c of dimples) for (const n of discOf(c, DIMPLE_ACROSS_MM / 2 * mm + PATCH_GAP * g)?.nodes ?? []) tabbed[n] = 1;
    // (The nodes over the keys' and sockets' feet: never thinned by the flange's bevel or trim, the sockets being 6 mm
    // into its 10. Only those: the rest of a key's disc is bevelled at the flange's edge as the flange is elsewhere, so
    // that the edge beside a key does not hang flat as it prints. The chamfer and the bevel are one slope across the
    // rim's line, so a socket whose top lies inside that line, as the keys are placed, keeps more than the 4 mm of
    // pick 26 over it.)
    const keyed = new Uint8Array(nodes), keyFoot = KEY_ACROSS_MM / 2 * mm;
    for (const key of keyList) for (const n of discOf(key.c, keyFoot + PATCH_GAP * g)?.nodes ?? []) if (Math.hypot(nodeU(n) - nodeU(key.c), nodeV(n) - nodeV(key.c)) <= keyFoot + 1e-9) keyed[n] = 1;
    // (Each node of a tab, or of a dimple's disc beside it, as the printing check tells the tabs apart: its lug.)
    const tabOf = new Int32Array(nodes).fill(-1);
    for (let n = 0; n < nodes; n++) if (tabbed[n]) tabOf[n] = Math.max(0, lugOf[n]);
    // The solid skin that stays (pick 38): a band round the backs' rim inside the flange, and round each button and the hole.
    const fromFlange = planDistance(plan, flangeAt), fromButton = planDistance(plan, buttoned), fromHole = holes ? planDistance(plan, holed) : null;
    const keep = new Uint8Array(nodes);
    // (At least a cell and a half round them, so that on a coarse plan every triangle touching a button or the hole is
    // whole.)
    const kept = Math.max(KEEP_MM * mm, 1.5 * g);
    for (let n = 0; n < nodes; n++) if (domain[n] && (fromFlange[n] <= BAND_MM * mm + 1e-9 || fromButton[n] <= kept + 1e-9 || (fromHole && fromHole[n] <= kept + 1e-9))) keep[n] = 1;
    // The grid (pick 37). Its middle is the foot: the backs' furthest point along the half's own way out. Rings go
    // round it, where the distance from it along the inside (each step counted as no steeper than 45 degrees, so that
    // on a steep side, where the half is one stretch along the lift from inside to outside, they are no closer on the
    // plan than that) crosses each 30 mm of opening and a rib more. Between each ring and the next, struts stand out
    // from the middle, as many as leave openings about 18 mm across at the band's middle, set half a strut's spacing
    // round from the band's before it, as bricks are. A rib is every node within `D` of a strut's line or a ring's
    // crossing on the plan: at least 6 mm wide, up to two of the plan's cells more.
    let centre = -1;
    for (let n = 0; n < nodes; n++) if (domain[n] && (centre < 0 || inner[n] > inner[centre])) centre = n;
    const rib = new Uint8Array(nodes), along = new Float64Array(nodes).fill(Infinity);
    if (centre >= 0) {
      const heap = new NodeHeap();
      along[centre] = 0; heap.push(centre, 0);
      while (heap.size) {
        const [p, d] = heap.pop();
        if (d > along[p]) continue;
        const pi = p % NU, pj = (p - pi) / NU;
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
          if ((!di && !dj) || !inPlan(pi + di, pj + dj)) continue;
          const q = pi + di + NU * (pj + dj);
          if (!domain[q]) continue;
          const flat = g * Math.hypot(di, dj), next = d + Math.hypot(flat, Math.min(flat, Math.abs(inner[q] - inner[p])));
          if (next < along[q]) { along[q] = next; heap.push(q, next); }
        }
      }
      const reach = Math.ceil(D / g) + 1, cu = nodeU(centre), cv = nodeV(centre), gap = 2 * D + OPENING_ACROSS_MM * mm, ring = 2 * D + OPENING_ALONG_MM * mm;
      const near = (mu: number, mv: number) => {
        const ci = Math.round((mu - u0) / g), cj = Math.round((mv - v0) / g);
        for (let j = cj - reach; j <= cj + reach; j++) for (let i = ci - reach; i <= ci + reach; i++) {
          if (!inPlan(i, j)) continue;
          const n = i + NU * j;
          if (domain[n] && Math.hypot(u0 + i * g - mu, v0 + j * g - mv) <= D + 1e-9) rib[n] = 1;
        }
      };
      // (Each band's middle, on the plan: the mean distance of its nodes from the foot.)
      const bandOf = (n: number) => Math.floor(along[n] / ring), sums: number[] = [], counts: number[] = [];
      for (let n = 0; n < nodes; n++) {
        if (!domain[n] || !Number.isFinite(along[n])) continue;
        const a = bandOf(n);
        sums[a] = (sums[a] ?? 0) + Math.hypot(nodeU(n) - cu, nodeV(n) - cv); counts[a] = (counts[a] ?? 0) + 1;
      }
      for (let n = 0; n < nodes; n++) {
        if (!domain[n] || !Number.isFinite(along[n])) continue;
        const du = nodeU(n) - cu, dv = nodeV(n) - cv, r = Math.hypot(du, dv), a = bandOf(n);
        if (r <= D) rib[n] = 1;
        else {
          const N = Math.max(SPOKES, Math.round(2 * Math.PI * sums[a] / counts[a] / gap)), turn = (a % 2) * Math.PI / N;
          const angle = Math.atan2(dv, du) - turn, off = angle - Math.round(angle * N / (2 * Math.PI)) * 2 * Math.PI / N;
          if (r * Math.abs(Math.sin(off)) <= D + 1e-9) rib[n] = 1;
        }
        for (const q of [n % NU + 1 < NU ? n + 1 : -1, n + NU < nodes ? n + NU : -1]) {
          if (q < 0 || !domain[q] || !Number.isFinite(along[q])) continue;
          if (bandOf(n) !== bandOf(q)) near((nodeU(n) + nodeU(q)) / 2, (nodeV(n) + nodeV(q)) / 2);
        }
      }
    }
    // The openings: the rest of the footprint. One narrower than 12 mm (of less area than a disc that wide) is filled.
    const open = new Uint8Array(nodes), part = new Int32Array(nodes).fill(-1), parts: number[][] = [];
    for (let n = 0; n < nodes; n++) if (domain[n] && !keep[n] && !rib[n]) open[n] = 1;
    for (let n = 0; n < nodes; n++) {
      if (!open[n] || part[n] >= 0) continue;
      const list = [n];
      part[n] = parts.length;
      for (let q = 0; q < list.length; q++) {
        const p = list[q], pi = p % NU, pj = (p - pi) / NU;
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { if (!inPlan(pi + di, pj + dj)) continue; const w = p + di + NU * dj; if (open[w] && part[w] < 0) { part[w] = parts.length; list.push(w); } }
      }
      parts.push(list);
    }
    const least = Math.PI * (OPENING_LEAST_MM * mm / 2) ** 2 / (g * g);
    const fill = (list: number[]) => { for (const n of list) open[n] = 0; list.length = 0; };
    for (const list of parts) if (list.length < least) fill(list);
    const reg = base.slice();
    for (let n = 0; n < nodes; n++) if (open[n]) reg[n] = 0;
    // Everything joined to the flange: a piece of the grid the openings leave on its own (a button's solid round it,
    // say) has the openings round it filled; a scrap of rib, or a node in no triangle, is taken away.
    const scrap = (2 * RIB_WIDE_MM * mm) ** 2 / (g * g);
    for (let round = 0; round < 8; round++) {
      const { A, B } = cellFlags(plan, reg), comp = new Int32Array(nodes).fill(-1), flanged: number[] = [], sizes: number[] = [], buttons: number[] = [], members: number[][] = [];
      for (let n = 0; n < nodes; n++) {
        if (!reg[n] || comp[n] >= 0) continue;
        const id = members.length, list = [n];
        comp[n] = id;
        let f = 0, b = 0;
        for (let q = 0; q < list.length; q++) { const p = list[q]; if (!inside[p]) f++; if (buttoned[p]) b++; eachEdge(plan, A, B, p, w => { if (reg[w] && comp[w] < 0) { comp[w] = id; list.push(w); } }); }
        flanged.push(f); sizes.push(list.length); buttons.push(b); members.push(list);
      }
      let main = 0;
      for (let c = 1; c < members.length; c++) if (flanged[c] > flanged[main] || (flanged[c] === flanged[main] && sizes[c] > sizes[main])) main = c;
      let changed = false;
      for (let c = 0; c < members.length; c++) {
        if (c === main) continue;
        changed = true;
        // (Nothing of the flange is ever taken away here, so the two halves' flanges, and their parting faces, stay
        // the same whatever their grids.)
        if (sizes[c] < scrap && !buttons[c] && !flanged[c]) { for (const n of members[c]) reg[n] = 0; continue; }
        let filled = false;
        for (const p of members[c]) {
          const pi = p % NU, pj = (p - pi) / NU;
          for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
            if (!inPlan(pi + di, pj + dj)) continue;
            const q = pi + di + NU * (pj + dj);
            if (open[q]) { const list = parts[part[q]]; for (const n of list) reg[n] = 1; fill(list); filled = true; }
          }
        }
        if (!filled && !flanged[c]) for (const n of members[c]) reg[n] = 0;
      }
      if (!changed) break;
    }
    unpinch(reg, n => base[n] === 1);
    // (The openings as they are left: each a run of the footprint's nodes not in the half.)
    let openings = 0, opened = 0, footprint = 0;
    {
      const seen = new Uint8Array(nodes);
      for (let n = 0; n < nodes; n++) {
        if (!domain[n]) continue;
        footprint++;
        if (reg[n] || seen[n]) continue;
        openings++;
        const list = [n];
        seen[n] = 1;
        for (let q = 0; q < list.length; q++) {
          const p = list[q], pi = p % NU, pj = (p - pi) / NU;
          opened++;
          for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { if (!inPlan(pi + di, pj + dj)) continue; const w = p + di + NU * dj; if (domain[w] && !reg[w] && !seen[w]) { seen[w] = 1; list.push(w); } }
        }
      }
    }
    // The ribs 12 mm deep at right angles off the inside (the inside grown by a ball that size, as the skin is).
    const out = outer.slice();
    await grow(inner, RIB_DEEP_MM * mm, Math.max(4, Math.min(8, Math.ceil(RIB_DEEP_MM * mm / g))), out, n => reg[n] === 1 && domain[n] === 1 && rib[n] === 1 && !keep[n]);
    await input.breathe?.();

    // Where it is cut, if it is too large for the printer's bed (picks 17 and 44): along the plan's own rows or
    // columns, so that two sections meet on one plane exactly (each has the nodes on the cut); as few sections as fit,
    // up to four along each side; each cut slid at most 15 mm to keep clear of the buttons, and never through a key, a
    // lug's tab or dimple, or the hole. Whether a part fits is judged as it prints, cavity up on its foot: its plan at
    // some turn about the lift on the 300 × 300 bed (its height is the half's, which no cut along the lift changes).
    const fitsBed = (turns: Float32Array) => {
      const bed = [Math.max(PRINTER_MM[0], PRINTER_MM[1]), Math.min(PRINTER_MM[0], PRINTER_MM[1])];
      for (let q = 0; q + 1 < turns.length; q += 2) if (turns[q] * k <= bed[0] + 1e-6 && turns[q + 1] * k <= bed[1] + 1e-6) return true;
      return false;
    };
    const turnsOf = (mask: Uint8Array) => sizesOf(side, sign, inner, out, mask).turns;
    let imin = NU, imax = -1, jmin = NV, jmax = -1;
    for (let n = 0; n < nodes; n++) if (reg[n]) { const i = n % NU, j = (n - i) / NU; imin = Math.min(imin, i); imax = Math.max(imax, i); jmin = Math.min(jmin, j); jmax = Math.max(jmax, j); }
    let us: number[] = [], vs: number[] = [], split = true;
    if (imax >= 0 && !fitsBed(turnsOf(reg))) {
      split = false;
      // (Never through a key or a dimple, or the hole; through a button's solid or a lug's tab only where it must,
      // the buttons kept whole before the tabs: a tab cut through is shared by the two sections, its clamp over both.)
      const hard = new Uint8Array(nodes);
      for (const key of keyList) for (const n of discOf(key.c, KEY_ACROSS_MM / 2 * mm + PATCH_GAP * g)?.nodes ?? []) hard[n] = 1;
      for (const c of dimples) for (const n of discOf(c, DIMPLE_ACROSS_MM / 2 * mm + PATCH_GAP * g)?.nodes ?? []) hard[n] = 1;
      for (let n = 0; n < nodes; n++) if (holed[n]) hard[n] = 1;
      const fromHard = planDistance(plan, hard), clear = RIDGE_THICK_MM * mm + 2 * g;
      const badU = new Int32Array(NU), softU = new Int32Array(NU), badV = new Int32Array(NV), softV = new Int32Array(NV);
      for (let n = 0; n < nodes; n++) {
        if (!base[n]) continue;
        const i = n % NU, j = (n - i) / NU;
        if (fromHard[n] <= 2 * g) { badU[i]++; badV[j]++; }
        const cost = (fromButton[n] <= KEEP_MM * mm + clear ? 1000 : 0) + (fromHard[n] <= clear ? 100 : 0) + (tabbed[n] ? 10 : 0);
        softU[i] += cost; softV[j] += cost;
      }
      const place = (count: number, lo: number, hi: number, bad: Int32Array, soft: Int32Array): number[] | null => {
        const cuts: number[] = [], slide = Math.round(CUT_SLIDE_MM * mm / g), most = Math.max(slide, Math.floor((hi - lo) / (2 * count)));
        let prev = lo;
        for (let q = 1; q < count; q++) {
          const ideal = Math.round(lo + q * (hi - lo) / count);
          let best = -1, cost = Infinity;
          for (let o = 0; o <= most; o++) for (const way of o ? [1, -1] : [1]) {
            const c = ideal + way * o;
            if (c <= prev + 2 || c >= hi - 2 || bad[c]) continue;
            const here = (o > slide ? 1e9 : 0) + soft[c] + o;
            if (here < cost) { cost = here; best = c; }
          }
          if (best < 0) return null;
          cuts.push(best); prev = best;
        }
        return cuts;
      };
      for (let total = 2; total <= MOST_ALONG * MOST_ALONG && !split; total++) for (let ku = Math.min(MOST_ALONG, total); ku >= 1 && !split; ku--) {
        const kv = total / ku;
        if (!Number.isInteger(kv) || kv > MOST_ALONG) continue;
        await input.breathe?.();
        const cu = ku > 1 ? place(ku, imin, imax, badU, softU) : [], cv = kv > 1 ? place(kv, jmin, jmax, badV, softV) : [];
        if (!cu || !cv) continue;
        if (boxesOf(cu, cv).every(box => { const mask = maskOf(box); return !mask.some(Boolean) || fitsBed(turnsOf(mask)); })) { us = cu; vs = cv; split = true; }
      }
      if (!split) { us = []; vs = []; }
    }
    function boxesOf(cu: number[], cv: number[]): [number, number, number, number][] {
      const iu = [imin, ...cu, imax], jv = [jmin, ...cv, jmax], boxes: [number, number, number, number][] = [];
      for (let a = 0; a + 1 < iu.length; a++) for (let b = 0; b + 1 < jv.length; b++) boxes.push([iu[a], iu[a + 1], jv[b], jv[b + 1]]);
      return boxes;
    }
    function maskOf([i0, i1, j0, j1]: [number, number, number, number]) {
      const mask = new Uint8Array(nodes);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const n = i + NU * j; if (reg[n]) mask[n] = 1; }
      return mask;
    }

    // Each section, cavity up on its foot.
    const sections: MotherPrint['sections'] = [], made: MotherHalf[] = [], faults: MotherPrint['faults'] = [];
    const union = new Uint8Array(nodes), merged = new Float64Array(nodes).fill(-Infinity), tabsWanting = new Set<number>();
    let footArea = 0;
    for (const box of boxesOf(us, vs)) {
      const [i0, i1, j0, j1] = box, sec = maskOf(box), cutAt = new Uint8Array(nodes), o = out.slice();
      if (!sec.some(Boolean)) continue;
      const inBox = (n: number) => { const i = n % NU, j = (n - i) / NU; return i >= i0 && i <= i1 && j >= j0 && j <= j1; };
      // Its ridge along each cut (pick 45): 10 mm thick, 20 mm off the outside along the lift, no further than its foot,
      // over the backs (on the flange, the sections meet end to end, clamped at the ridge's ends beside it);
      // the openings within it filled.
      const lines: [number, number][] = [];
      if (us.includes(i0)) lines.push([0, i0]);
      if (us.includes(i1)) lines.push([0, i1]);
      if (vs.includes(j0)) lines.push([1, j0]);
      if (vs.includes(j1)) lines.push([1, j1]);
      if (lines.length) {
        let top = -Infinity;
        for (let n = 0; n < nodes; n++) if (sec[n] && o[n] > top) top = o[n];
        for (let n = 0; n < nodes; n++) {
          if (!base[n] || !inBox(n)) continue;
          const i = n % NU, j = (n - i) / NU, off = Math.min(...lines.map(([axis, at]) => Math.abs((axis === 0 ? i : j) - at) * g));
          if (off > RIDGE_THICK_MM * mm + 1e-9) continue;
          sec[n] = 1;
          if (inside[n]) o[n] = Math.max(o[n], Math.min(o[n] + RIDGE_MM * mm, top - footCut));
          if (off < 1e-9) cutAt[n] = 1;
        }
      }
      // Its foot (pick 41): a flat plane cut into the outside's furthest point.
      let F = -Infinity, low = Infinity;
      for (let n = 0; n < nodes; n++) if (sec[n]) { F = Math.max(F, o[n]); low = Math.min(low, inner[n]); }
      F -= footCut;
      for (let n = 0; n < nodes; n++) if (sec[n] && o[n] > F) o[n] = F;
      // The flange chamfered under (pick 39): inwards from its outer edge, the outside raised to a cone rising 1.1 for
      // each 1 it reaches in (about 48 degrees from flat), measured from the rim's own smoothed line (so that the plan's
      // steps leave no face past 45 degrees), until the half's outside stands over it; never past the foot, never under
      // a tab or its dimple. An opening it reaches is filled.
      const rim: number[] = [];
      for (let s = 0; s < keysLugs.rimU.length; s++) {
        const su = keysLugs.rimU[s], sv = keysLugs.rimV[s], ci = Math.round((su - u0) / g), cj = Math.round((sv - v0) / g);
        let h = -Infinity, near = Infinity;
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
          if (!inPlan(ci + di, cj + dj)) continue;
          const n = ci + di + NU * (cj + dj);
          const d = Math.hypot(nodeU(n) - su, nodeV(n) - sv);
          if (base[n] && !inside[n] && !tabbed[n] && d < near) { near = d; h = inner[n] + thick; }
        }
        rim.push(su, sv, h);
      }
      // (The flange's height along the rim taken as the highest within a few of the rim's places either way, then
      // smoothed: where the parting bumps from cell to cell, the chamfer runs over it rather than following it.)
      {
        const count = rim.length / 3, raw = Array.from({ length: count }, (_, s) => rim[s * 3 + 2]), most = raw.map((_, s) => { let h = -Infinity; for (let w = -4; w <= 4; w++) h = Math.max(h, raw[((s + w) % count + count) % count]); return h; });
        for (let s = 0; s < count; s++) {
          if (!Number.isFinite(raw[s])) continue;
          let sum = 0, n = 0;
          for (let w = -2; w <= 2; w++) { const h = most[((s + w) % count + count) % count]; if (Number.isFinite(h)) { sum += h; n++; } }
          rim[s * 3 + 2] = Math.max(raw[s], sum / n);
        }
      }
      // (From the nearest point of the rim's line, its height there and how far in from it; beyond the line, where the
      // plan's cells step out past it, the flange's edge is bevelled to the same slope, never to less than half its
      // thickness. The line goes round anticlockwise on the plan, the flange on its left.)
      let beyond = false;
      const coneAt = (n: number) => {
        const u = nodeU(n), v = nodeV(n), count = rim.length / 3;
        let best = Infinity, c = Infinity;
        for (let s = 0; s < count; s++) {
          const a = s * 3, b = ((s + 1) % count) * 3;
          if (!Number.isFinite(rim[a + 2]) || !Number.isFinite(rim[b + 2])) continue;
          const du = rim[b] - rim[a], dv = rim[b + 1] - rim[a + 1], l2 = du * du + dv * dv;
          const f = l2 > 0 ? Math.min(1, Math.max(0, ((u - rim[a]) * du + (v - rim[a + 1]) * dv) / l2)) : 0;
          const pu = rim[a] + f * du, pv = rim[a + 1] + f * dv, d = Math.hypot(u - pu, v - pv);
          if (d >= best) continue;
          best = d;
          const h = rim[a + 2] + f * (rim[b + 2] - rim[a + 2]), inward = du * (v - pv) - dv * (u - pu) > 0;
          c = h + CHAMFER_RISE * (inward ? d : -d); beyond = !inward;
        }
        return Math.min(c, F);
      };
      const filled = new Uint8Array(nodes), queue: number[] = [];
      const tryFill = (q: number) => {
        if (filled[q] || tabbed[q] || !(sec[q] || (base[q] && domain[q] && inBox(q)))) return;
        filled[q] = 1;
        const c = coneAt(q);
        if (sec[q] && !inside[q] && beyond && c < o[q]) { if (!keyed[q]) o[q] = Math.max(c, inner[q] + thick / 2); return; }
        if (!(o[q] < c - 1e-9)) return;
        o[q] = c; sec[q] = 1; queue.push(q);
      };
      if (rim.some((h, s) => s % 3 === 2 && Number.isFinite(h))) for (let n = 0; n < nodes; n++) if (sec[n] && !inside[n]) tryFill(n);
      for (let k = 0; k < queue.length; k++) {
        const p = queue[k], pi = p % NU, pj = (p - pi) / NU;
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) if ((di || dj) && inPlan(pi + di, pj + dj)) tryFill(pi + di + NU * (pj + dj));
      }
      unpinch(sec, n => base[n] === 1 && inBox(n));
      // The grid carried down to the foot wherever it would want support (pick 41): every node of the backs' footprint
      // in a place the printing check finds wanting it (but a clamp lug's tab), round by round until none is left that
      // can be (most forms take two or three rounds).
      const b = new Float64Array(nodes), trimmed = new Uint8Array(nodes);
      for (let round = 0; round < 12; round++) {
        for (let n = 0; n < nodes; n++) if (sec[n]) b[n] = F - o[n];
        let changed = false;
        for (const fault of printCheck(plan, sec, b, { tab: tabOf, ...limits }).faults) {
          if (fault.tabs > 0) continue;
          // (Where it lies under the flange's chamfer carried on, raised to it first: where the chamfer meets the outside, on a
          // coarse plan, the cells between can lean past 45 degrees.)
          let coned = false;
          if (rim.length && fault.kind !== 'air') for (const p of fault.nodes) { if (tabbed[p] || trimmed[p]) continue; const c = coneAt(p); if (c > o[p] + 1e-9) { o[p] = c; coned = changed = true; } }
          // (A lone point of the flange hanging below everything joined to it, where the chamfer meets a tab's dimple, the hole's
          // notch or the plan's steps: trimmed to just above the highest of what it joins, never under half the flange's thickness.)
          if (!coned && fault.kind === 'air') {
            const { A, B } = cellFlags(plan, sec);
            for (const p of fault.nodes) {
              if (inside[p] || tabbed[p] || keyed[p]) continue;
              let top = -Infinity;
              eachEdge(plan, A, B, p, q => { if (o[q] > top) top = o[q]; });
              const h = Math.max(top - .01 * g, inner[p] + thick / 2);
              if (Number.isFinite(top) && h < o[p] - 1e-9) { o[p] = h; trimmed[p] = 1; coned = changed = true; }
            }
          }
          if (!coned) for (const p of fault.nodes) if (inside[p] && o[p] < F) { o[p] = F; changed = true; }
        }

        if (!changed) break;
        await input.breathe?.();
      }
      // The printing check of the section as it is (pick 42).
      for (let n = 0; n < nodes; n++) if (sec[n]) { b[n] = F - o[n]; if (b[n] <= 1e-9) footArea += g * g; }
      for (const fault of printCheck(plan, sec, b, { tab: tabOf, ...limits }).faults) {
        faults.push({ kind: fault.kind, reach: fault.reach, tab: fault.tabs > 0 });
        if (fault.tabs > 0) for (const p of fault.nodes) if (lugOf[p] >= 0) tabsWanting.add(lugOf[p]);
      }
      const patches = patchesOf(side, sign, inner, o).filter(patch => patch.cells.every(c => sec[c] && sec[c + 1] && sec[c + NU] && sec[c + NU + 1]));
      const faced = halfFaces(side, sign, inner, o, sec, inside, buttonOf[side], patches, { cut: cutAt, foot: F });
      made.push(faced);
      // (How tall it stands as it prints: from its foot to the furthest of its triangles, the keys on its flange and all.)
      let nearest = Infinity;
      for (let q = 0; q < faced.triangles * 9; q += 3) nearest = Math.min(nearest, sign * (m[0] * faced.positions[q] + m[1] * faced.positions[q + 1] + m[2] * faced.positions[q + 2]));
      sections.push({ turns: faced.turns!, across: faced.across, tall: Math.max(F - low, F - nearest), triangles: faced.triangles });
      for (let n = 0; n < nodes; n++) if (sec[n]) { union[n] = 1; if (o[n] > merged[n]) merged[n] = o[n]; }
      await input.breathe?.();
    }
    // The clamp places along each cut (pick 45): one at each end and one at least every 120 mm along its ridge.
    let clamps = 0;
    for (const [axis, list] of [[0, us], [1, vs]] as const) for (const at of list) {
      let length = 0, last = -1;
      const count = axis === 0 ? NV : NU;
      for (let q = 0; q < count; q++) {
        const n = axis === 0 ? at + NU * q : q + NU * at;
        if (!union[n] || !inside[n]) { last = -1; continue; }
        if (last >= 0) length += Math.hypot(g, merged[n] - merged[last]);
        last = n;
      }
      clamps += Math.max(2, 1 + Math.ceil(length / (CLAMP_EVERY_MM * mm) - 1e-9));
    }
    const triangles = made.reduce((sum, half) => sum + half.triangles, 0), positions = new Float32Array(triangles * 9), colours = new Uint8Array(triangles * 9), kinds = new Uint8Array(triangles);
    let at = 0;
    for (const half of made) { positions.set(half.positions.subarray(0, half.triangles * 9), at * 9); colours.set(half.colours.subarray(0, half.triangles * 9), at * 9); kinds.set(half.kinds.subarray(0, half.triangles), at); at += half.triangles; }
    return { positions, colours, kinds, triangles, ...sizesOf(side, sign, inner, merged, union),
      print: { sections, cuts: us.length + vs.length, clamps: us.length + vs.length ? clamps : 0, split, faults, tabs: tabsWanting.size, openings, open: footprint ? opened / footprint : 0, foot: footArea } };
  }

  /** One half's triangles: its inside and outside over every cell of the plan wholly within its region (each cell in
   * two triangles), and a side wherever a triangle's edge has no neighbour; its size and its depth. */
  function halfFaces(side: number, sign: number, inner: Float64Array, outer: Float64Array, region: Uint8Array, inside: Uint8Array, buttons: Int16Array, patches: Patch[],
    extra: { cut?: Uint8Array; foot?: number } = {}): MotherHalf {
    // Each cell in two triangles, as the backs' faces (`cellsOf`), and the edges with no neighbour.
    const { A, B, faces, open } = cellsOf(region), sides = open.length / 2;
    // (The cells a patch takes on either surface: their triangles there are the patch's instead.)
    const skip = [new Uint8Array(nodes), new Uint8Array(nodes)];
    let skipped = 0, patched = 0;
    for (const patch of patches) { for (const n of patch.cells) { skip[patch.surface][n] = 1; skipped += (A[n] ? 1 : 0) + (B[n] ? 1 : 0); } patched += patch.kinds.length; }
    const triangles = faces * 2 - skipped + patched + sides * 2, positions = new Float32Array(triangles * 9), colours = new Uint8Array(triangles * 9), kinds = new Uint8Array(triangles);
    const own = side === 0 ? UPPER : LOWER, stripe = Math.max(g * 4, skin * 2);
    let t = 0;
    // (A corner on the plan at height h, as the scene has it: heights were turned over for the lower half.)
    const placeAt = (at: number, u: number, v: number, h: number) => {
      const z = sign * h;
      positions[at] = e1[0] * u + e2[0] * v + m[0] * z; positions[at + 1] = e1[1] * u + e2[1] * v + m[1] * z; positions[at + 2] = e1[2] * u + e2[2] * v + m[2] * z;
    };
    // (A patch's own corner, −1 − its index, or a node's: a patch is the only one to name its own corners.)
    let patchVerts: number[] = [];
    const corner = (at: number, w: number, h: number) => {
      if (w < 0) { const q = (-1 - w) * 3; placeAt(at, patchVerts[q], patchVerts[q + 1], patchVerts[q + 2]); }
      else placeAt(at, nodeU(w), nodeV(w), h);
    };
    // One triangle, its corners given in the plan's winding; `up`: whether it is to face up the lift (else it is wound
    // the other way). The plan's own winding faces up it (e1 × e2 is the lift); turned over, the lower half's heights
    // mirror it, so the upper half's outside and the lower half's inside are the ones wound the plan's way.
    const put = (a: number, ha: number, b: number, hb: number, c: number, hc: number, up: boolean, kind: number, colour: ArrayLike<number>) => {
      const o = t * 9;
      corner(o, a, ha);
      if (up) { corner(o + 3, b, hb); corner(o + 6, c, hc); } else { corner(o + 3, c, hc); corner(o + 6, b, hb); }
      const ax = positions[o + 3] - positions[o], ay = positions[o + 4] - positions[o + 1], az = positions[o + 5] - positions[o + 2];
      const bx = positions[o + 6] - positions[o], by = positions[o + 7] - positions[o + 1], bz = positions[o + 8] - positions[o + 2];
      const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx, l = Math.hypot(nx, ny, nz) || 1, facing = (nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]) / l;
      const lit = kind === MOTHER_FACE.button || kind === MOTHER_FACE.parting || kind === MOTHER_FACE.key || kind === MOTHER_FACE.socket ? .8 + .2 * Math.abs(facing)
        : (.62 + .26 * facing) * (kind === MOTHER_FACE.dimple ? .85 : 1);
      const striped = input.doubt && (kind === MOTHER_FACE.outside || kind === MOTHER_FACE.lug) && Math.floor((positions[o] + positions[o + 1] + positions[o + 2] + positions[o + 3] + positions[o + 4] + positions[o + 5] + positions[o + 6] + positions[o + 7] + positions[o + 8]) / 3 / stripe) % 2 === 0;
      const tint = striped ? PALE : colour;
      for (let q = 0; q < 9; q++) colours[o + q] = Math.round(255 * Math.min(1, Math.max(0, tint[q % 3] * lit)));
      kinds[t++] = kind;
    };
    const surfaces = (cell: number, a: number, b: number, c: number) => {
      const flat = !inside[a] && !inside[b] && !inside[c], button = buttons[a] >= 0 ? buttons[a] : buttons[b] >= 0 ? buttons[b] : buttons[c];
      const kind = flat ? MOTHER_FACE.parting : button >= 0 ? MOTHER_FACE.button : MOTHER_FACE.inside;
      const colour = kind === MOTHER_FACE.parting ? PARTING : kind === MOTHER_FACE.button ? input.colours?.[button] ?? own : own;
      // (Step 4: the foot, where all three corners stand on the printer's bed.)
      const footed = extra.foot !== undefined && outer[a] >= extra.foot - 1e-9 && outer[b] >= extra.foot - 1e-9 && outer[c] >= extra.foot - 1e-9;
      if (!skip[1][cell]) put(a, outer[a], b, outer[b], c, outer[c], sign > 0, lugOf[a] >= 0 && lugOf[b] >= 0 && lugOf[c] >= 0 ? MOTHER_FACE.lug : footed ? MOTHER_FACE.foot : MOTHER_FACE.outside, own);
      if (!skip[0][cell]) put(a, inner[a], b, inner[b], c, inner[c], sign < 0, kind, colour);
    };
    for (let n = 0; n < nodes; n++) {
      if (A[n]) surfaces(n, n, n + 1, n + 1 + NU);
      if (B[n]) surfaces(n, n, n + 1 + NU, n + NU);
    }
    // The patches: a key's or a socket's on the inside, a dimple's on the outside, wound as the surface they replace.
    for (const patch of patches) {
      patchVerts = patch.verts;
      const heights = patch.surface === 0 ? inner : outer, up = patch.surface === 0 ? sign < 0 : sign > 0;
      for (let t = 0; t < patch.kinds.length; t++) {
        const a = patch.tris[t * 3], b = patch.tris[t * 3 + 1], c = patch.tris[t * 3 + 2], kind = patch.kinds[t];
        put(a, a >= 0 ? heights[a] : 0, b, b >= 0 ? heights[b] : 0, c, c >= 0 ? heights[c] : 0, up, kind, kind === MOTHER_FACE.parting ? PARTING : own);
      }
    }
    patchVerts = [];
    // The side where the flange ends: each open edge a to b, from the inside up to the outside, facing away from its
    // triangle (as the plan's winding goes round it, outwards is to the right of a to b).
    for (let q = 0; q < open.length; q += 2) {
      const a = open[q], b = open[q + 1];
      // (In the plan's winding: a low, b low, b high; and a low, b high, a high. On turned heights the same rule as above.)
      // (Step 4: a section's face where it was cut from the next, drawn paler as the parting is.)
      const cut = !!extra.cut && extra.cut[a] === 1 && extra.cut[b] === 1, kind = cut ? MOTHER_FACE.cut : MOTHER_FACE.side, colour = cut ? PARTING : own;
      put(a, inner[a], b, inner[b], b, outer[b], sign > 0, kind, colour);
      put(a, inner[a], b, outer[b], a, outer[a], sign > 0, kind, colour);
    }
    return { positions, colours, kinds, triangles: t, ...sizesOf(side, sign, inner, outer, region) };
  }

  /** A half's size (of the nodes of `region`): along the lift, from its lowest to its highest; across, the plan turned
   * about the lift (every 3 degrees) to the tightest that fits a square bed (the larger side least, then the smaller);
   * how far it must go to clear the backs; its buttons. */
  function sizesOf(side: number, sign: number, inner: Float64Array, outer: Float64Array, region: Uint8Array) {
    let low = Infinity, high = -Infinity, backs = -Infinity;
    for (let n = 0; n < nodes; n++) {
      if (!region[n]) continue;
      if (inner[n] < low) low = inner[n];
      if (outer[n] > high) high = outer[n];
      if (inside[n]) backs = Math.max(backs, sign * (side === 0 ? Ud[n] : Ld[n]));
    }
    let best: [number, number, number] = [Infinity, Infinity, 0];
    const turns = new Float32Array(60);
    for (let degrees = 0; degrees < 90; degrees += 3) {
      const c = Math.cos(degrees * Math.PI / 180), s = Math.sin(degrees * Math.PI / 180);
      let alo = Infinity, ahi = -Infinity, blo = Infinity, bhi = -Infinity;
      for (let n = 0; n < nodes; n++) {
        if (!region[n]) continue;
        const u = u0 + (n % NU) * g, v = v0 + Math.floor(n / NU) * g, a = u * c + v * s, b = v * c - u * s;
        if (a < alo) alo = a; if (a > ahi) ahi = a; if (b < blo) blo = b; if (b > bhi) bhi = b;
      }
      const large = Math.max(ahi - alo, bhi - blo), small = Math.min(ahi - alo, bhi - blo);
      turns[degrees / 3 * 2] = large; turns[degrees / 3 * 2 + 1] = small;
      if (large < best[0] - 1e-9 || (Math.abs(large - best[0]) <= 1e-9 && small < best[1])) best = [large, small, degrees];
    }
    const count = frame.buttons.filter(button => button[4] === sign).length;
    return { across: [best[0], best[1]] as [number, number], turn: best[2], turns, tall: high - low, depth: Math.max(0, backs - low), buttons: count };
  }
}

/** Whether a half of these sizes (millimetres, at the mould's size) fits the printer in some pose: its three sides,
 * largest to smallest, against the printer's, largest to smallest. */
export function motherFits(sizes: ArrayLike<number>, printer: ArrayLike<number> = PRINTER_MM): boolean {
  const mine = Array.from(sizes).sort((p, q) => q - p), bed = Array.from(printer).sort((p, q) => q - p);
  return mine.every((size, k) => size <= bed[k] + 1e-6);
}

/** With the mother mould shown, how the Explode slider is shared (pick 10 of the note): the mother mould comes off
 * first, in a turn of its own, then the pieces in theirs. From the slider (0 to 1) and the pieces' turns: how far the
 * halves have gone (0 to 1 of their travel), and the slider as the pieces' own plan should read it. */
export function motherOffsets(amount: number, turns: number): { mother: number; pieces: number } {
  const at = Math.min(1, Math.max(0, Number.isFinite(amount) ? amount : 0)), share = 1 / (Math.max(0, turns) + 1);
  return { mother: Math.min(1, at / share), pieces: share >= 1 ? 0 : Math.max(0, (at - share) / (1 - share)) };
}

/** Whether a half fits the printer at the mould's size (`scale` over the model's; `unit`: the millimetre in the
 * scene's units), over every turn about the lift tried: a turn that fits, and its three
 * sides in millimetres at that turn (of the turns that fit, the one whose plan's box is smallest); where none fits, the tightest turn (`across`) and its sides. */
export function motherFit(half: MotherHalf, unit = 1, scale = 1, printer: ArrayLike<number> = PRINTER_MM): { fits: boolean; turn: number; sides: [number, number, number] } {
  const k = scale / (unit > 0 ? unit : 1), at = (large: number, small: number): [number, number, number] => [large * k, small * k, half.tall * k];
  let found: { fits: boolean; turn: number; sides: [number, number, number] } | null = null;
  const turns = half.turns ?? Float32Array.of(half.across[0], half.across[1]);
  for (let q = 0; q + 1 < turns.length; q += 2) {
    const sides = at(turns[q], turns[q + 1]);
    if (motherFits(sides, printer) && (!found || sides[0] * sides[1] < found.sides[0] * found.sides[1] - 1e-9)) found = { fits: true, turn: half.turns ? q / 2 * 3 : half.turn, sides };
  }
  return found ?? { fits: false, turn: half.turn, sides: at(half.across[0], half.across[1]) };
}

/** The mother mould in the line's words, after the wall's: what it is, its buttons, its keys and clamp lugs (or, for
 * two pieces, the blocks' own lugs, `blockLugs`), each half's size at the mould's
 * size (`scale`: the mould's size over the model's, fired ÷ (1 − shrinkage) for a fired-size model, 1 for a wet-size
 * one), and whether each fits the printer. `waiting`: 'mother' while it is being fetched. */
export function motherSaid(mother: MatrixMother | undefined, scale = 1, waiting: '' | 'mother' = '', blockLugs?: { placed: number; wanted: number; steep: number; gap?: number }): string {
  if (waiting === 'mother' || !mother) return 'Mother: fetching…';
  if (!mother.made) return mother.why === MOTHER_NOT.two ? `Mother: none for two pieces (the blocks clamp on their own${blockLugs ? `; on their parting faces ${lugsSaid(blockLugs.placed, blockLugs.wanted, blockLugs.steep, undefined, { gap: blockLugs.gap })}` : ''})` : 'Mother: none without backs';
  const unit = mother.unit > 0 ? mother.unit : 1, k = Number.isFinite(scale) && scale > 0 ? scale : 1;
  // (Each half at the turn about the lift that fits the printer, where one does: its real sides there.)
  const fitted = mother.halves.map(half => motherFit(half, unit, k)), sizes = fitted.map(fit => fit.sides);
  const said = (each: number[]) => each.map(value => Math.round(value)).join(' × ');
  const fits = fitted.map(fit => fit.fits), names = ['upper', 'lower'];
  const buttons = mother.halves[0].buttons + mother.halves[1].buttons;
  const fitting = fits.every(Boolean) ? `each fits the printer's ${PRINTER_MM.join(' × ')} mm`
    : `${fits.map((fit, n) => fit ? '' : names[n]).filter(Boolean).join(' and ')} ${fits.filter(fit => !fit).length === 2 ? 'do' : 'does'} not fit the printer's ${PRINTER_MM.join(' × ')} mm (to be split, a later step)`;
  const at = k === 1 ? 'at the model\'s size (it is the wet size)' : `at the mould's size (× ${k.toFixed(3)} for the clay's shrinkage)`;
  if (mother.halves.every(half => half.print)) return printedSaid(mother, k, at, buttons);
  return `Mother: two printed halves lifting off ${LIFTS[mother.lift] ?? ''}, ${Math.round(mother.skin / unit)} mm skin, parting flange ${Math.round(mother.flange / unit)} mm wide; ${buttons ? `${buttons} raised button${buttons === 1 ? '' : 's'} into the pieces' hollows` : 'no buttons'}; ${lugsSaid(mother.lugs.length / 8, mother.lugsWanted, mother.lugsSteep, { placed: mother.keys.length / 3, wanted: mother.keysWanted, lean: mother.keysLean, coarse: mother.keysCoarse }, { paired: Array.from({ length: mother.lugs.length / 8 }, (_, i) => mother.lugs[i * 8 + 7]).filter(partner => partner >= 0).length, gap: (mother.lugsGap ?? 0) / unit })}${mother.hole ? `; a hole ${Math.round(mother.hole.across / unit)} mm across over the spare${mother.hole.split ? ', split by the parting' : ''}` : ''}${bareSaid(mother.bare)}; ${at} the upper half is ${said(sizes[0])} mm and the lower ${said(sizes[1])} mm: ${fitting}${mother.doubt ? '; striped pale (the pieces under it are not all certain)' : ''}`;
}

/** Whether a part of a half fits the printer as it prints (pick 43): cavity up on its foot, its plan at some turn about
 * the lift tried (`turns`: larger and smaller side at each, in the scene's units) on the 300 × 300 bed, and `tall` (as
 * it prints) under the printer's 350. Its sides in millimetres at the mould's size (`scale`; `unit`: the millimetre in
 * the scene's units) at the turn that fits taking least room on the bed, or, where none fits the bed, the turn whose
 * larger side is least; and whether the bed and the height each are enough. */
export function motherPoseFit(turns: ArrayLike<number>, tall: number, unit = 1, scale = 1, printer: ArrayLike<number> = PRINTER_MM): { fits: boolean; bed: boolean; high: boolean; sides: [number, number, number] } {
  const k = scale / (unit > 0 ? unit : 1), large = Math.max(printer[0], printer[1]), small = Math.min(printer[0], printer[1]);
  let found: [number, number] | null = null, least: [number, number] = [Infinity, Infinity];
  for (let q = 0; q + 1 < turns.length; q += 2) {
    const a = turns[q] * k, b = turns[q + 1] * k;
    if (a <= large + 1e-6 && b <= small + 1e-6 && (!found || a * b < found[0] * found[1] - 1e-9)) found = [a, b];
    if (a < least[0] - 1e-9 || (Math.abs(a - least[0]) <= 1e-9 && b < least[1])) least = [a, b];
  }
  const high = tall * k <= printer[2] + 1e-6, [a, b] = found ?? least;
  return { fits: !!found && high, bed: !!found, high, sides: [a, b, tall * k] };
}

/** Whether a mother mould made for the printer at another mould's size (`MatrixMother.scale`) must be made again at
 * `scale` (Stats' size basis changed, pick 46): where a half was cut into sections, or a part of it would no longer lie
 * on the bed at this size. Not where it was made at this size, nor without the printing step. */
export function motherResplit(mother: MatrixMother | undefined, scale: number): boolean {
  if (!mother?.made || mother.scale === undefined || !(scale > 0) || Math.abs(mother.scale - scale) <= 1e-9) return false;
  const unit = mother.unit > 0 ? mother.unit : 1;
  return mother.halves.some(half => !!half.print && (half.print.sections.length > 1 || half.print.sections.some(section => !motherPoseFit(section.turns, section.tall, unit, scale).bed)));
}

/** The mother mould's line as it will print (step 4): the grid, the buttons, keys and lugs, the hole, each half's size
 * as it prints and its sections, whether each fits the printer, and what the printing check found. */
function printedSaid(mother: Extract<MatrixMother, { made: true }>, k: number, at: string, buttons: number): string {
  const unit = mother.unit > 0 ? mother.unit : 1, names = ['upper', 'lower'], said = (each: number[]) => each.map(value => Math.round(value)).join(' × ');
  const prints = mother.halves.map(half => half.print!), openings = prints.reduce((sum, print) => sum + print.openings, 0);
  const lugWords = lugsSaid(mother.lugs.length / 8, mother.lugsWanted, mother.lugsSteep, { placed: mother.keys.length / 3, wanted: mother.keysWanted, lean: mother.keysLean, coarse: mother.keysCoarse }, { paired: Array.from({ length: mother.lugs.length / 8 }, (_, i) => mother.lugs[i * 8 + 7]).filter(partner => partner >= 0).length, gap: (mother.lugsGap ?? 0) / unit });
  // (Each half as it prints, and its sections.)
  const again = motherResplit(mother, k);
  const halves = mother.halves.map((half, n) => {
    const print = prints[n], tall = Math.max(...print.sections.map(section => section.tall)), whole = motherPoseFit(half.turns ?? [half.across[0], half.across[1]], tall, unit, k);
    const parts = print.sections.map(section => motherPoseFit(section.turns, section.tall, unit, k));
    const largest = parts.reduce((most, part) => part.sides[0] * part.sides[1] > most.sides[0] * most.sides[1] ? part : most, parts[0]);
    const cut = print.sections.length > 1 ? ` (in ${print.sections.length} sections cut along the lift, the largest ${said(largest.sides)} mm, clamped along ${print.cuts === 1 ? 'the cut' : `${print.cuts} cuts`} at ${print.clamps} places)` : '';
    return { size: `${said(whole.sides)} mm${cut}`, parts, split: print.sections.length > 1, found: print.split };
  });
  const wrong = halves.map((half, n) => {
    if (half.parts.every(part => part.fits)) return '';
    const tall = half.parts.find(part => !part.high), bed = half.parts.some(part => !part.bed);
    const words: string[] = [];
    if (bed) words.push(`does not fit the printer's ${PRINTER_MM[0]} × ${PRINTER_MM[1]} bed${again ? ' (split for another size: asked again)' : !half.found ? ` even in ${MOST_ALONG * MOST_ALONG} sections` : ''}`);
    if (tall) words.push(`is too tall to print cavity up (${Math.round(tall.sides[2])} mm; the printer takes ${PRINTER_MM[2]})`);
    return `the ${names[n]} half ${words.join(' and ')}`;
  }).filter(Boolean);
  const fitting = wrong.length ? wrong.join('; ') : `${halves.some(half => half.split) ? 'each section' : 'each'} fits the printer's ${PRINTER_MM.join(' × ')} mm`;
  // (What the printing check found: the lugs' tabs apart, pick 40.)
  const faults = prints.map((print, n) => faultsSaid(`${names[n]} half`, print.faults, unit, k)).filter(Boolean);
  // (Each half's own tabs that want support, each counted once: those of its lugs.)
  const tabs = prints.map(print => print.tabs ?? print.faults.filter(fault => fault.tab).length), anyTabs = tabs.some(Boolean);
  const counted = tabs[0] === tabs[1] ? `${tabs[0]} on each half` : `${tabs[0]} on the upper half and ${tabs[1]} on the lower`;
  const printing = faults.length ? `${faults.join('; ')}${anyTabs ? `; and the clamp lugs' tabs want a little support under each` : ''}`
    : `each prints without support${anyTabs ? ` but for its clamp lugs' tabs (${counted}: a little support under each)` : ''}`;
  const solid = `a solid ${Math.round(mother.skin / unit)} mm skin round the flange${mother.hole ? ', the buttons and the hole' : ' and the buttons'}`;
  return `Mother: two printed halves lifting off ${LIFTS[mother.lift] ?? ''}, an open grid of ribs ${RIB_WIDE_MM} mm wide and ${RIB_DEEP_MM} mm deep with ${openings} opening${openings === 1 ? '' : 's'} (${solid}), parting flange ${Math.round(mother.flange / unit)} mm wide, chamfered under; ${buttons ? `${buttons} raised button${buttons === 1 ? '' : 's'} into the pieces' hollows` : 'no buttons'}; ${lugWords}${mother.hole ? `; a hole ${Math.round(mother.hole.across / unit)} mm across over the spare${mother.hole.split ? ', split by the parting' : ''}` : ''}${bareSaid(mother.bare)}; printed cavity up on a flat foot, ${at} the upper half is ${halves[0].size} and the lower ${halves[1].size}: ${fitting}; ${printing}${mother.doubt ? '; striped pale (the pieces under it are not all certain)' : ''}`;
}

/** The pieces with no button, in the line's words: "; no button on piece 3 (the halves still close round its back and
 * hold it, but nothing keeps it from shifting along it)". '' where every piece has one. */
function bareSaid(bare: number[] | undefined): string {
  if (!bare?.length) return '';
  const names = bare.map(k => String(k + 1)), listed = names.length < 2 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`, one = bare.length === 1;
  return `; no button on piece${one ? '' : 's'} ${listed} (the halves still close round ${one ? 'its back' : 'their backs'} and hold ${one ? 'it' : 'them'}, but nothing keeps ${one ? 'it' : 'them'} from shifting along ${one ? 'it' : 'them'})`;
}

/** The least the inside of a half may lean from square to the lift: the backs' draft (5 degrees). For tests. */
export const MOTHER_DRAFT = BACK_DRAFT;
