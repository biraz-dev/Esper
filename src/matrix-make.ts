// Matrix's blocks, step 5 (docs/matrix-blocks.md): the blocks as solids you can keep. Worked out on Matrix's worker,
// only when the Make blocks button is pressed, with a fine check of its own (the same check as the one on show, so
// the solids are those the view shows). Never at rest, never while the view turns, never on the page's thread.
//
// Each piece that the exploded view slides off becomes one closed solid of plaster:
// - Two pieces (step 3's chamfered blocks): the part of the block's box on its own side of the parting, less the
//   form. The box's planes, the parting's height over the plan and the form's own field are each a distance (or
//   near one) in the block's frame, and the block is where all three are inside.
// - Three pieces or more (step 4's backs): the part of the backs between their drafted top and underside (with the
//   buttons' hollows) whose plaster is the piece's, less the form. Whose plaster a place is comes from the grid the
//   backs share it in (beside a sound seam, the seam's face; elsewhere, the nearest surface's piece), blended from
//   cell to cell so that two neighbours' faces are the same surface, seen from either side.
// Each is sampled on one lattice shared by all the pieces (so two neighbours' faces are cut from the same samples and
// match), meshed by the mesher's own sampled-field mesher (closed by construction: the lattice is padded with
// outside), then cleaned as Mesh Master cleans and checked with its print check. Edges and chamfers are as sharp as
// the lattice's step allows (about a step rounded off), and so is the cavity's detail.
import { prepareDecimation } from './mesh-master';
import { printCheck, type PrintProblem } from './print-check';
import type { BlockFrame } from './matrix-blocks';
import type { BackFrame } from './matrix-backs';
import { blockLugField, blockLugs } from './matrix-lugs';
import { spareFields, type SpareLayout } from './matrix-spare';
import type { MadeMother } from './matrix-mother-make';

/** The lattice's steps along the longest side of the pieces' box, at each Detail: Normal and Fine. The mesher takes
 * at most 8 million cells a call, so Fine stays under 200. */
export const MAKE_STEPS = { normal: 128, fine: 192 } as const;
/** A cleaned solid is decimated only as far as it moves the surface by no more than this share of the lattice's
 * step (Mesh Master's own estimate of the error): the flat faces of a block lose most of their triangles, the
 * cavity keeps its shape. A quarter: the mesh is only good to about a step at an edge anyway, and a tenth left a
 * piece with a thin wedge (the ball with two holes, at Fine) barely simplified and holding sliver triangles that the
 * simplifying would have taken away. */
export const MAKE_ERROR = .25;
/** Samples whose cheap part (box, parting, backs, sharing) is this many steps or more outside are left there: the
 * form's field is asked only nearer, where it can matter. */
const NEAR_STEPS = 2;
/** How many places the form's field is asked at in one go, between pauses. */
const FIELD_CHUNK = 65536;
/** A place of a block's cavity counts as given to the other block when it stands this many plan cells past the
 * parting (the parting is known to about a cell). */
const MISMATCH_CELLS = 2;
/** Why a solid is in doubt beyond the wall's reasons (`MadeSolid.why`, bits above matrix-wall.ts `WALL_DOUBT`'s):
 * the print check did not pass, or (two blocks) part of the piece's surface lies on the other block's side of the
 * parting, so that block's cavity holds it. */
export const MADE_DOUBT = { print: 64, parted: 128 } as const;

/** The mesher's sampled-field calls (rust/src/sdf.rs `sdf_mesh_samples`). */
export type SampleMesher = {
  memory: WebAssembly.Memory;
  sdf_alloc(count: number): number;
  sdf_free(pointer: number, count: number): void;
  sdf_mesh_samples(values: number, nx: number, ny: number, nz: number, bounds: number): number;
  sdf_result_count(): number;
  sdf_result_free(pointer: number, count: number): void;
};

/** One kept solid: welded and indexed, in the scene's units at the model's size (the page scales it to the mould's
 * size), with the print check's verdict. */
export type MadeSolid = {
  piece: number;
  positions: Float32Array; index: Uint32Array;
  /** Triangles as meshed, and as kept (cleaned, and decimated within `MAKE_ERROR` of a step). */
  meshed: number; triangles: number;
  /** The print check (Mesh Master's: watertight, manifold, no self-intersections): whether it passes, and how many
   * of each problem it found where it does not. */
  passes: boolean; problems: Partial<Record<PrintProblem, number>>;
  /** Its volume in the scene's units cubed (at the model's size). */
  volume: number;
  /** Why it is in doubt: matrix-wall.ts `WALL_DOUBT` bits as the wall found them, and `MADE_DOUBT`'s. 0: none. */
  why: number;
  /** For two blocks: how many points of the piece's surface its cavity gives to the other block (`MADE_DOUBT.parted`). */
  parted: number;
  /** Why no solid was made for this piece ('' when one was): nothing of it was meshed, or Mesh Master could not take
   * it (it is then not handed on raw: a raw mesh is hundreds of thousands of triangles and not print ready). The page
   * adds nothing for it, and says so. */
  failed: string;
};

/** What Make blocks made, or why it made nothing. */
export type MatrixMade = {
  /** 'blocks': step 3's two chamfered blocks; 'backs': step 4's pieces with backs. */
  kind: 'blocks' | 'backs';
  solids: MadeSolid[];
  /** The lattice's step, in the scene's units at the model's size. */
  step: number;
  /** How much coarser the lattice is than Detail asks (1: not), where the pieces' boxes would have been more than the
   * mesher takes in one call; said in the line. And, for two blocks, how many clamp lugs were joined to each. */
  coarser?: number; lugs?: number;
  /** With the Mother tick, for pieces with backs (docs/matrix-mother.md, step 5): the mother mould's halves, each
   * section of each a solid of its own (matrix-mother-make.ts `motherSolids`), or why there are none. Absent where it
   * was not asked. */
  mother?: MadeMother;
  detail: 'normal' | 'fine';
  /** Milliseconds by step: sampling (with the form's field), meshing, cleaning and checking; and `memory`, the bytes the
   * worker's module held at the most (its memory never shrinks), `lattice`, the most bytes the page's side of the
   * worker held for one piece's samples. */
  timings: Record<string, number>;
} | { refused: string };

type Vec = [number, number, number];

/** A frame a solid is sampled in: (u, v, w) in it is e1·u + e2·v + d·w in the scene. */
type Frame = { e1: Vec; e2: Vec; d: Vec };

/** The pieces' solids sampled and meshed (see the file's head). `cheap(k)` is each piece's part that is not the form,
 * as a function of (u, v, w) in `frame`, negative inside; `range(k)` the box of the frame it lies in (u0, v0, w0, u1,
 * v1, w1). `field`: the form's own field at world places (xyz), negative inside. */
async function sampled(input: {
  mesher: SampleMesher; field: (points: Float32Array) => Float32Array | Promise<Float32Array>; frame: Frame; whole: number[]; pieces: number[];
  cheap: (k: number) => (u: number, v: number, w: number) => number; range: (k: number) => number[]; detail: 'normal' | 'fine';
  breathe?: () => Promise<void>;
  /** Given each piece's triangles (corners, three floats each) as soon as it is meshed, before the next is begun. */
  each: (piece: number, corners: Float32Array, step: number) => Promise<void>;
}): Promise<{ step: number; coarser: number; timings: Record<string, number> }> {
  const { mesher, frame: { e1, e2, d }, whole } = input, timings: Record<string, number> = { sample: 0, field: 0, mesh: 0 };
  const longest = Math.max(whole[3] - whole[0], whole[4] - whole[1], whole[5] - whole[2]);
  const first = longest / MAKE_STEPS[input.detail];
  let h = first;
  // (One lattice for every piece: sample (i, j, k) at whole's corner plus (i, j, k) steps. Each piece's own box of it,
  // two steps of outside round it.)
  const boxOf = (k: number) => {
    const box = input.range(k), lo = [0, 1, 2].map(a => Math.floor((box[a] - whole[a]) / h) - 2), hi = [0, 1, 2].map(a => Math.ceil((box[a + 3] - whole[a]) / h) + 2);
    return { lo, hi, dims: [0, 1, 2].map(a => hi[a] - lo[a] + 1) };
  };
  // (The mesher takes at most 8 million cells a call: a coarser step for every piece where one would need more.)
  while (input.pieces.some(k => { const { dims } = boxOf(k); return (dims[0] - 1) * (dims[1] - 1) * (dims[2] - 1) > 7_900_000; })) h *= 1.05;
  // (One set of buffers for every piece, as large as the largest needs, here and in the mesher's module: given up at
  // the end. The mesher's output is taken and freed piece by piece.)
  const most = Math.max(...input.pieces.map(k => { const { dims } = boxOf(k); return dims[0] * dims[1] * dims[2]; }));
  const store = new Float32Array(most), nearStore = new Int32Array(most);
  timings.lattice = store.byteLength + nearStore.byteLength;
  const pointer = mesher.sdf_alloc(most), bounds = mesher.sdf_alloc(6);
  if (!pointer || !bounds) { if (pointer) mesher.sdf_free(pointer, most); if (bounds) mesher.sdf_free(bounds, 6); throw new Error('Matrix: not enough memory to make the blocks'); }
  try {
  for (const k of input.pieces) {
    const { lo, hi, dims } = boxOf(k);
    const [nx, ny, nz] = dims, count = nx * ny * nz, values = store.subarray(0, count), cheap = input.cheap(k);
    let started = performance.now();
    // The cheap part everywhere; the places near or inside it kept for the form's field.
    let nears = 0;
    const near2 = NEAR_STEPS * h;
    for (let z = 0; z < nz; z++) {
      if (z % 8 === 7) await input.breathe?.();
      const w = whole[2] + (lo[2] + z) * h;
      for (let y = 0; y < ny; y++) {
        const v = whole[1] + (lo[1] + y) * h, row = (z * ny + y) * nx;
        for (let x = 0; x < nx; x++) {
          const u = whole[0] + (lo[0] + x) * h, at = row + x;
          // (A value that is no number is outside; one far inside, -Infinity, stays inside, as far as a sample need be.)
          let value = cheap(u, v, w);
          if (!(value < Infinity) || Number.isNaN(value)) value = 4 * h; else if (value === -Infinity) value = -4 * h;
          // (The lattice's outermost samples are outside, whatever is there: the mesher then closes every solid.)
          const edge = x === 0 || y === 0 || z === 0 || x === nx - 1 || y === ny - 1 || z === nz - 1;
          values[at] = edge ? Math.max(value, h) : value;
          if (!edge && value < near2) nearStore[nears++] = at;
        }
      }
    }
    timings.sample += performance.now() - started; started = performance.now();
    // The form's field where it can matter, in chunks between pauses: the solid is where the cheap part is inside and the form is not.
    const near = nearStore.subarray(0, nears), places = new Float32Array(Math.min(FIELD_CHUNK, nears) * 3);
    for (let start = 0; start < nears; start += FIELD_CHUNK) {
      await input.breathe?.();
      const end = Math.min(nears, start + FIELD_CHUNK), chunk = places.subarray(0, (end - start) * 3);
      for (let n = start; n < end; n++) {
        const at = near[n], x = at % nx, y = Math.floor(at / nx) % ny, z = Math.floor(at / (nx * ny));
        const u = whole[0] + (lo[0] + x) * h, v = whole[1] + (lo[1] + y) * h, w = whole[2] + (lo[2] + z) * h, o = (n - start) * 3;
        chunk[o] = e1[0] * u + e2[0] * v + d[0] * w; chunk[o + 1] = e1[1] * u + e2[1] * v + d[1] * w; chunk[o + 2] = e1[2] * u + e2[2] * v + d[2] * w;
      }
      const form = await input.field(chunk);
      for (let n = start; n < end; n++) {
        const outside = form[n - start];
        // (Where the field says nothing it can be relied on (no number, or +Infinity: a converted mesh far from its
        // surface), the place is taken as outside the form, and its plaster stands; -Infinity is deep in the form.)
        if (outside === -Infinity) values[near[n]] = Math.max(values[near[n]], 4 * h);
        else if (Number.isFinite(outside)) values[near[n]] = Math.max(values[near[n]], -outside);
      }
    }
    // (No sample left within a thousandth of a step of the surface: one there would make a triangle of a speck, folded
    // over its neighbour at the scale of rounding, which the print check counts as a crossing.)
    const speck = h * 1e-3;
    for (let at = 0; at < count; at++) { const value = values[at]; if (value > -speck && value < speck) values[at] = value < 0 ? -speck : speck; }
    timings.field += performance.now() - started; started = performance.now();
    await input.breathe?.();
    // Meshed in the frame (the bounds are the piece's box of the lattice), then turned into the scene.
    let corners: Float32Array;
    {
      new Float32Array(mesher.memory.buffer, pointer, count).set(values);
      new Float32Array(mesher.memory.buffer, bounds, 6).set([0, 1, 2].map(a => whole[a] + lo[a] * h).concat([0, 1, 2].map(a => whole[a] + hi[a] * h)));
      const result = mesher.sdf_mesh_samples(pointer, nx, ny, nz, bounds), floats = mesher.sdf_result_count();
      if (!result) { corners = new Float32Array(0); }
      else {
        // (Seven floats a corner: place, normal and owner. The places only, turned into the scene.)
        const raw = new Float32Array(mesher.memory.buffer, result, floats), n = floats / 7;
        corners = new Float32Array(n * 3);
        for (let c = 0; c < n; c++) {
          const u = raw[c * 7], v = raw[c * 7 + 1], w = raw[c * 7 + 2];
          corners[c * 3] = e1[0] * u + e2[0] * v + d[0] * w; corners[c * 3 + 1] = e1[1] * u + e2[1] * v + d[1] * w; corners[c * 3 + 2] = e1[2] * u + e2[2] * v + d[2] * w;
        }
        mesher.sdf_result_free(result, floats);
      }
    }
    timings.mesh += performance.now() - started;
    timings.memory = Math.max(timings.memory ?? 0, mesher.memory.buffer.byteLength);
    await input.each(k, corners, h);
  }
  } finally { mesher.sdf_free(pointer, most); mesher.sdf_free(bounds, 6); }
  return { step: h, coarser: h / first, timings };
}

/** Bilinear over a plan's nodes (x fastest), clamped to the plan. */
function bilinear(values: ArrayLike<number>, nu: number, nv: number, fx: number, fy: number): number {
  const cx = Math.min(nu - 1, Math.max(0, fx)), cy = Math.min(nv - 1, Math.max(0, fy));
  const i = Math.min(nu - 2, Math.floor(cx)), j = Math.min(nv - 2, Math.floor(cy)), x = cx - i, y = cy - j, n = i + nu * j;
  return (values[n] * (1 - x) + values[n + 1] * x) * (1 - y) + (values[n + nu] * (1 - x) + values[n + nu + 1] * x) * y;
}

/** The pour opening's spare carved into a piece's part (docs/matrix-mother.md, step 3): the collar's outline added
 * where `own` (negative on the piece's side of the parting, or its share of the plaster) allows, and the funnel taken
 * out; and a piece's box widened to take in the collar, in the frame's terms. */
function withSpare(spare: SpareLayout | undefined, frame: Frame) {
  if (!spare) return null;
  const fields = spareFields(spare), [x0, y0, z0, x1, y1, z1] = fields.box, { e1, e2, d } = frame;
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const x of [x0, x1]) for (const y of [y0, y1]) for (const z of [z0, z1]) {
    const at = [e1[0] * x + e1[1] * y + e1[2] * z, e2[0] * x + e2[1] * y + e2[2] * z, d[0] * x + d[1] * y + d[2] * z];
    for (let a = 0; a < 3; a++) { box[a] = Math.min(box[a], at[a]); box[a + 3] = Math.max(box[a + 3], at[a]); }
  }
  return {
    /** The part's value with the spare: the collar joined where `own` is inside, the funnel taken out. */
    carve(value: number, u: number, v: number, w: number, own: number) {
      const x = e1[0] * u + e2[0] * v + d[0] * w, y = e1[1] * u + e2[1] * v + d[1] * w, z = e1[2] * u + e2[2] * v + d[2] * w;
      return Math.max(Math.min(value, Math.max(fields.collar(x, y, z), own)), -fields.cavity(x, y, z));
    },
    /** A piece's box (u0, v0, w0, u1, v1, w1) taken out to the collar's: every piece's, as the field's own sharing (not
     * the view's ways round) says whose each part of the collar is. */
    widen(_k: number, range: number[]) {
      return [Math.min(range[0], box[0]), Math.min(range[1], box[1]), Math.min(range[2], box[2]), Math.max(range[3], box[3]), Math.max(range[4], box[4]), Math.max(range[5], box[5])];
    },
  };
}

/** The two blocks' parts that are not the form: inside the box's planes, and on the block's own side of the parting;
 * with `lugs`, joined to their clamp lugs (docs/matrix-mother.md, step 2, pick 19: cast in plaster with the blocks);
 * with `spare`, the pour opening's spare carved into them (step 3). */
export function blockSolids(frame: BlockFrame, lugs = false, spare?: SpareLayout) {
  const { u0, v0, g, nu, nv, parting } = frame;
  let partLo = Infinity, partHi = -Infinity;
  for (let n = 0; n < parting.length; n++) { if (parting[n] < partLo) partLo = parting[n]; if (parting[n] > partHi) partHi = parting[n]; }
  // (With the lugs, each block's part of the lattice is widened on the plan to take them in, and in height by a lug's
  // thickness; the lattice's step stays the blocks' own, so the cavity is as fine as without them.)
  const found = lugs ? blockLugs(frame) : null, fields = found && found.lugs.length ? [0, 1].map(k => blockLugField(frame, found, k)) : null, lugCount = found ? found.lugs.length : 0;
  const whole = [u0, v0, -frame.back[1], u0 + (nu - 1) * g, v0 + (nv - 1) * g, frame.back[0]];
  const cheap = (k: number) => {
    const P = frame.planes[k], planes = P.length / 4, sign = frame.sign[k], norms = new Float64Array(planes), lug = fields?.[k].field;
    for (let p = 0; p < planes; p++) norms[p] = Math.hypot(P[p * 4], P[p * 4 + 1], P[p * 4 + 2]);
    return (u: number, v: number, w: number) => {
      const z = sign * w;
      let most = sign * (bilinear(parting, nu, nv, (u - u0) / g, (v - v0) / g) - w);
      for (let p = 0; p < planes; p++) { const o = p * 4, value = (P[o] * u + P[o + 1] * v + P[o + 2] * z - P[o + 3]) / norms[p]; if (value > most) most = value; }
      const joined = lug ? Math.min(most, lug(u, v, w)) : most;
      return carved ? carved.carve(joined, u, v, w, sign * (bilinear(parting, nu, nv, (u - u0) / g, (v - v0) / g) - w)) : joined;
    };
  };
  const carved = withSpare(spare, { e1: frame.e1, e2: frame.e2, d: frame.d });
  // (Each block's part of the lattice taken down (block 0) or up (block 1) only as far as its tabs reach.)
  if (fields) { partLo = Math.min(partLo, fields[0].heights[0]); partHi = Math.max(partHi, fields[1].heights[1]); }
  const range = (k: number) => {
    const box = k === 0 ? [whole[0], whole[1], Math.max(whole[2], partLo), whole[3], whole[4], whole[5]] : [whole[0], whole[1], whole[2], whole[3], whole[4], Math.min(whole[5], partHi)];
    const lug = fields?.[k].box;
    if (lug) { box[0] = Math.min(box[0], lug[0]); box[1] = Math.min(box[1], lug[1]); box[3] = Math.max(box[3], lug[2]); box[4] = Math.max(box[4], lug[3]); }
    return carved ? carved.widen(k, box) : box;
  };
  return { frame: { e1: frame.e1, e2: frame.e2, d: frame.d }, whole, cheap, range, lugs: lugCount };
}

/** For two blocks, how many of each piece's points lie on the other block's side of the parting by more than
 * `MISMATCH_CELLS` plan cells: that block's cavity takes them, not their own piece's. */
export function partedPoints(frame: BlockFrame, points: Float32Array, piece: ArrayLike<number>): [number, number] {
  const out: [number, number] = [0, 0], count = Math.min(piece.length, Math.floor(points.length / 6)), margin = MISMATCH_CELLS * frame.g;
  for (let i = 0; i < count; i++) {
    const k = piece[i];
    if (k !== 0 && k !== 1) continue;
    const o = i * 6, x = points[o], y = points[o + 1], z = points[o + 2];
    if (!(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z))) continue;
    const u = frame.e1[0] * x + frame.e1[1] * y + frame.e1[2] * z, v = frame.e2[0] * x + frame.e2[1] * y + frame.e2[2] * z, w = frame.d[0] * x + frame.d[1] * y + frame.d[2] * z;
    const part = bilinear(frame.parting, frame.nu, frame.nv, (u - frame.u0) / frame.g, (v - frame.v0) / frame.g);
    if (frame.sign[k] * (w - part) < -margin) out[k]++;
  }
  return out;
}

/** The backs' pieces' parts that are not the form: between the backs' top and underside (buttons cut), and the
 * piece's own plaster by the backs' grid; with `spare`, the pour opening's spare carved into them (step 3). */
export function backSolids(frame: BackFrame, piece: ArrayLike<number>, spare?: SpareLayout) {
  const { u0, v0, z0, g, nu, nv, nz, label, nearest, drawnUpper, drawnLower } = frame, slab = nu * nv;
  // Each cell's piece: its own; or, outside the backs or in the form, the nearest surface's (so that the sharing
  // carries on smoothly past the backs and into the form, which cut it off).
  const owner = new Uint8Array(label.length).fill(255);
  for (let c = 0; c < label.length; c++) {
    if (label[c] < 254) owner[c] = label[c];
    else { const p = nearest[c]; if (p >= 0 && piece[p] < 254) owner[c] = piece[p]; }
  }
  // Where a node has no backs over it, its top far below and its underside far above (so the solid ends there).
  let zlo = Infinity, zhi = -Infinity;
  for (let n = 0; n < slab; n++) if (drawnUpper[n] > drawnLower[n]) { if (drawnLower[n] < zlo) zlo = drawnLower[n]; if (drawnUpper[n] > zhi) zhi = drawnUpper[n]; }
  const upper = new Float32Array(slab), lower = new Float32Array(slab);
  for (let n = 0; n < slab; n++) {
    const has = drawnUpper[n] > drawnLower[n] && Number.isFinite(drawnUpper[n]) && Number.isFinite(drawnLower[n]);
    upper[n] = has ? drawnUpper[n] : zlo - 4 * g; lower[n] = has ? drawnLower[n] : zhi + 4 * g;
  }
  const whole = [u0, v0, z0, u0 + (nu - 1) * g, v0 + (nv - 1) * g, z0 + (nz - 1) * g];
  const weights = new Float64Array(256);
  const cheap = (k: number) => (u: number, v: number, w: number) => {
    const fx = (u - u0) / g, fy = (v - v0) / g, between = Math.max(bilinear(lower, nu, nv, fx, fy) - w, w - bilinear(upper, nu, nv, fx, fy));
    // The sharing: each piece's weight here, blended from the eight cells round it; this piece's part is where its
    // weight is the most. (Two neighbours' parts are then the same surface: the one's value is the other's turned.)
    const cx = Math.min(nu - 1, Math.max(0, fx)), cy = Math.min(nv - 1, Math.max(0, fy)), cz = Math.min(nz - 1, Math.max(0, (w - z0) / g));
    const i = Math.min(nu - 2, Math.floor(cx)), j = Math.min(nv - 2, Math.floor(cy)), l = Math.min(nz - 2, Math.floor(cz)), x = cx - i, y = cy - j, z = cz - l;
    const touched: number[] = [];
    let own = 0, other = 0;
    for (let c = 0; c < 8; c++) {
      const dx = c & 1, dy = (c >> 1) & 1, dz = c >> 2, wgt = (dx ? x : 1 - x) * (dy ? y : 1 - y) * (dz ? z : 1 - z);
      const o = owner[i + dx + nu * (j + dy) + slab * (l + dz)];
      if (!weights[o]) touched.push(o);
      weights[o] += wgt;
    }
    for (const o of touched) { if (o === k) own = weights[o]; else if (weights[o] > other) other = weights[o]; weights[o] = 0; }
    const sharing = (other - own) * g / 2;
    return carved ? carved.carve(Math.max(between, sharing), u, v, w, sharing) : Math.max(between, sharing);
  };
  const carved = withSpare(spare, { e1: frame.e1, e2: frame.e2, d: frame.m });
  // Each piece's box: the cells that are its, with a cell round them.
  const boxes = new Map<number, number[]>();
  for (let c = 0; c < label.length; c++) {
    const k = label[c];
    if (k >= 254) continue;
    const i = c % nu, j = Math.floor(c / nu) % nv, l = Math.floor(c / slab);
    let box = boxes.get(k);
    if (!box) boxes.set(k, box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
    box[0] = Math.min(box[0], i); box[1] = Math.min(box[1], j); box[2] = Math.min(box[2], l); box[3] = Math.max(box[3], i); box[4] = Math.max(box[4], j); box[5] = Math.max(box[5], l);
  }
  const range = (k: number) => {
    const box = boxes.get(k);
    if (!box) return whole;
    const own = [u0 + (box[0] - 1) * g, v0 + (box[1] - 1) * g, z0 + (box[2] - 1) * g, u0 + (box[3] + 1) * g, v0 + (box[4] + 1) * g, z0 + (box[5] + 1) * g];
    return carved ? carved.widen(k, own) : own;
  };
  return { frame: { e1: frame.e1, e2: frame.e2, d: frame.m }, whole, cheap, range };
}

/** A piece finished (`finishSolid`): or, with `failed`, why it could not be (and nothing of it). */
export type FinishedSolid = { positions: Float32Array; index: Uint32Array; meshed: number; passes: boolean; problems: Partial<Record<PrintProblem, number>>; volume: number; failed: string };

/** Corners (three floats each, every three a triangle) welded, cleaned as Mesh Master cleans, decimated only within
 * `tolerance`, and put to its print check. */
export function finishSolid(corners: Float32Array, tolerance: number): FinishedSolid {
  const meshed = corners.length / 9, none = (failed: string): FinishedSolid => ({ positions: new Float32Array(0), index: new Uint32Array(0), meshed, passes: false, problems: {}, volume: 0, failed });
  if (!meshed) return none('nothing of it was meshed');
  let positions: Float32Array, index: Uint32Array, checkAt: number;
  try {
    const decimation = prepareDecimation(corners, null, 10);
    try {
      let step = decimation.base;
      for (let s = decimation.base + 1; s < decimation.counts.length; s++) { if (decimation.errors[s] <= tolerance) step = s; else break; }
      ({ positions, index } = decimation.mesh(step));
      checkAt = decimation.tolerance;
    } finally { decimation.release(); }
  } catch (error) {
    // (A trap in the module is the worker's to recover from: it starts a fresh instance. Anything else is Mesh Master
    // refusing the triangles: the piece is not made, rather than handed on raw.)
    if (error instanceof WebAssembly.RuntimeError) throw error;
    return none(`it could not be closed (${error instanceof Error ? error.message : String(error)})`);
  }
  const report = printCheck(positions, index, 1, checkAt);
  const problems: Partial<Record<PrintProblem, number>> = {};
  for (const [kind, n] of Object.entries(report.counts)) if (n) problems[kind as PrintProblem] = n;
  return { positions, index, meshed, passes: report.passes, problems, volume: report.volume, failed: '' };
}

export type MakeInput = {
  mesher: SampleMesher;
  field: (points: Float32Array) => Float32Array | Promise<Float32Array>;
  points: Float32Array; piece: ArrayLike<number>; pieces: number;
  /** The frame step 3 or step 4 laid out (one of the two). */
  block?: BlockFrame; back?: BackFrame;
  /** For each piece, why its shell is in doubt (matrix-wall.ts `MatrixWalls.why`). */
  why: ArrayLike<number>;
  /** Two blocks: joined to their clamp lugs (with the Mother tick on: docs/matrix-mother.md, step 2, picks 19 and 20). */
  lugs?: boolean;
  /** The pour opening's spare, carved into every piece it crosses (with the Mother tick on: docs/matrix-mother.md,
   * step 3, pick 29). */
  spare?: SpareLayout;
  detail: 'normal' | 'fine';
  breathe?: () => Promise<void>;
  progress?: (done: number, total: number) => void;
  /** A helper to finish a piece on (matrix-release.ts `MatrixSpread.solid`), so that pieces are finished side by side
   * while the next is sampled; null from it, or none given, and the piece is finished here. */
  finish?: (corners: Float32Array, tolerance: number) => Promise<FinishedSolid | null>;
};

/** The pieces as kept solids (see the file's head). */
export async function makeSolids(input: MakeInput): Promise<MatrixMade> {
  const started = performance.now();
  const layout = input.block ? blockSolids(input.block, input.lugs === true, input.spare) : input.back ? backSolids(input.back, input.piece, input.spare) : null;
  if (!layout) return { refused: 'no blocks or backs to make' };
  const pieces = Array.from({ length: input.pieces }, (_, k) => k);
  const parted = input.block ? partedPoints(input.block, input.points, input.piece) : null;
  const solids: MadeSolid[] = [], finishing: Promise<void>[] = [];
  let finished = 0, helped = 0, local = 0;
  input.progress?.(0, pieces.length);
  const sampledAt = performance.now();
  const made = await sampled({ mesher: input.mesher, field: input.field, ...layout, pieces, detail: input.detail, breathe: input.breathe,
    each: async (k, corners, step) => {
      await input.breathe?.();
      // (Cleaned, decimated within a quarter of a step, and checked: Mesh Master's own steps. On a helper where there
      // is one, while the next piece is sampled here; here otherwise, one call that cannot pause.)
      const tolerance = MAKE_ERROR * step;
      // (Nothing meshed: nothing to finish, and nothing to send.)
      if (!corners.length) {
        solids.push({ piece: k, positions: new Float32Array(0), index: new Uint32Array(0), meshed: 0, triangles: 0, passes: false, problems: {}, volume: 0, why: input.why[k] ?? 0, parted: 0, failed: 'nothing of it was meshed' });
        input.progress?.(++finished, pieces.length);
        return;
      }
      const job = (async () => {
        let done = input.finish ? await input.finish(corners, tolerance) : null;
        if (done) helped++; else { const at = performance.now(); done = finishSolid(corners, tolerance); local += performance.now() - at; }
        const away = parted ? parted[k] : 0;
        let why = input.why[k] ?? 0;
        if (!done.passes && !done.failed) why |= MADE_DOUBT.print;
        if (away > 0) why |= MADE_DOUBT.parted;
        solids.push({ piece: k, positions: done.positions, index: done.index, meshed: done.meshed, triangles: done.index.length / 3, passes: done.passes, problems: done.problems, volume: done.volume, why, parted: away, failed: done.failed });
        input.progress?.(++finished, pieces.length);
      })();
      // (Its failure is taken by `Promise.all(finishing)` once the sampling is done, or by the await here: marked handled
      // meanwhile, so that a piece failed on a helper while the next is sampled is no unhandled rejection.)
      finishing.push(job); job.catch(() => {});
      if (!input.finish) await job;
    } });
  const sampling = performance.now() - sampledAt;
  // (Waiting on the helpers, the job still listens: given up meanwhile, it stops here, and what the helpers still finish
  // is let go when it comes.)
  let all = false, failure: unknown = null;
  void Promise.all(finishing).then(() => { all = true; }, error => { failure = error ?? new Error('Matrix: a piece could not be finished'); all = true; });
  while (!all) { await new Promise(resolve => setTimeout(resolve, 20)); await input.breathe?.(); }
  if (failure) throw failure;
  solids.sort((a, b) => a.piece - b.piece);
  // (`finish`: the pieces finished here; `waited`: what finishing took after the sampling was done; `helped`: pieces a helper finished.)
  const timings: Record<string, number> = { ...made.timings, finish: local, waited: performance.now() - sampledAt - sampling, helped, all: performance.now() - started };
  return { kind: input.block ? 'blocks' : 'backs', solids, step: made.step, ...(made.coarser > 1 + 1e-9 ? { coarser: made.coarser } : {}), ...('lugs' in layout && typeof layout.lugs === 'number' && layout.lugs > 0 ? { lugs: layout.lugs } : {}), detail: input.detail, timings };
}
