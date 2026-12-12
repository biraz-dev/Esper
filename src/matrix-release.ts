// Matrix's release classifier (docs/matrix-design.md, sections 4, 5 and 18):
// for points over a form's surface and many pull directions, whether each
// point leaves the cast along each pull. Check A only, the surface: whole
// pieces, the mother mould and the printed tooling are later stages.
//
// The paths are cast against the form's mesh in Rust (rust/src/matrix.rs).
// The field (the form itself) places the points and their normals, measures
// the mesh's error, finds cells where the mesh lost or added material, and
// settles every close call; what it cannot settle stays unresolved.
//
// Every answer for a point depends only on that point, so a range of the
// points (`range`) gives the same bytes as the whole, split between workers.
import type { FinishedSolid } from './matrix-make';

/** The field of the form at world points, xyz each (sdf.ts sdfFieldAt, or
 * sdfFieldAtAsync on the workers). */
export type FieldAt = (points: Float32Array) => Float32Array | Promise<Float32Array>;

/** The Rust module's exports this needs. */
export type MatrixWasm = {
  memory: WebAssembly.Memory;
  nv_alloc(bytes: number): number;
  nv_free(pointer: number, bytes: number): void;
  nv_matrix_mesh(xyz: number, count: number): number;
  nv_matrix_mesh_info(out: number): number;
  nv_matrix_mesh_size(): number;
  nv_matrix_mesh_save(out: number): void;
  nv_matrix_mesh_load(values: number, count: number): number;
  nv_matrix_points(spacing: number, seed: number, most: number): number;
  nv_matrix_points_take(out: number): void;
  nv_matrix_signed(points: number, count: number, limit: number, out: number): number;
  nv_matrix_doubt(origin: number, step: number, nx: number, ny: number, nz: number, cells: number): number;
  nv_matrix_classify(points: number, count: number, pulls: number, pullCount: number, params: number, codes: number): number;
  nv_matrix_tasks_take(out: number): void;
  nv_matrix_task_pairs(out: number): void;
  nv_matrix_settle(verdicts: number, pairs: number, tasks: number, points: number, count: number, pulls: number, pullCount: number, params: number, codes: number): number;
  nv_matrix_resolve(verdicts: number, points: number, count: number, pulls: number, pullCount: number, codes: number): number;
  nv_matrix_overlap(points: number, count: number, pulls: number, pullCount: number, index: number, params: number, ways: number, most: number, out: number): number;
  nv_matrix_release(): void;
};

/** A point's class for one pull (rust/src/matrix.rs). */
export const PULL = { notFacing: 0, clear: 1, lowDraft: 2, blocked: 3, unresolved: 4 } as const;
/** A point's state over all pulls tested (docs/matrix-design.md section 2). */
export const STATE = { clear: 1, lowDraft: 2, tolerated: 3, trapped: 4, unresolved: 5 } as const;

export type ReleaseForm = {
  /** The form's mesh, nine floats a triangle, wound outward, at working scale (mm). */
  triangles: Float32Array;
  field: FieldAt;
  /** The field's Lipschitz bound (sdf-raymarch.ts works one out for the display). */
  lipschitz: number;
  /** How far from the surface the field is a true distance (a converted
   * mesh's is exact only near its triangles); infinite by default. */
  reach?: number;
  /** How far the field may fall short of the true distance near the surface:
   * blends round by a quarter of their width at most; 0 by default. */
  underestimate?: number;
};

export type ReleaseOptions = {
  /** Pull directions, unit, xyz each. */
  pulls: Float32Array;
  /** About how far apart the points are. */
  spacing: number;
  /** The comfortable draft and the angular tolerance at a parting line, degrees. */
  comfortable: number;
  tangent: number;
  /** Going into the form by less than this is not interference (raised to the mesh's error). */
  tolerance: number;
  /** Slip casting's tolerated overlap (0 for plaster and concrete). */
  allowance: number;
  /** Cells of the check for material the mesh lost; 0 leaves it out. */
  doubtStep: number;
  /** Sideways directions, and the largest shift, for overlaps. */
  overlapWays: number;
  overlapMost: number;
  /** Pulls tried for each point's overlap, the most facing first. */
  overlapPulls: number;
  /** The most rounds a march along one stretch takes before it is left unresolved. */
  rounds: number;
  seed: number;
  /** Most points, and the points classified in one chunk. */
  most: number;
  chunk: number;
  /** The points this run classifies, [start, end) of all; all by default.
   * Or `share` [k, n]: the k-th of n even shares, for one of n workers. */
  range?: [number, number];
  share?: [number, number];
  /** False once a newer revision has been asked for: the run stops at its next chunk. */
  current?: () => boolean;
  /** Helpers holding this prepared edit (`MatrixSpread.open`) to share the
   * rays with: the same bytes, sooner. */
  spread?: MatrixShare | null;
  /** Whether each point's state over all pulls is worked out (`states`,
   * `best`, `overlaps`): true by default; a caller that judges its own
   * arrangements (matrix-job.ts) saves the overlaps it would measure. */
  states?: boolean;
  /** Whether the module keeps the mesh held afterwards (for `overlapsHeld`);
   * the caller then lets it go (`nv_matrix_release`). False by default. */
  keep?: boolean;
};

export const DEFAULT_RELEASE: Readonly<Omit<ReleaseOptions, 'pulls'>> = {
  spacing: 2, comfortable: 3, tangent: .5, tolerance: .05, allowance: .3, doubtStep: 0,
  overlapWays: 16, overlapMost: 20, overlapPulls: 4, rounds: 4000, seed: 1, most: 200_000, chunk: 1024,
};

export type Release = {
  /** Every point (not only the range): position on the form and unit normal, six floats each. */
  points: Float32Array;
  /** The range classified. */
  range: [number, number];
  pulls: Float32Array;
  /** For the range: one byte per point and pull (PULL), point by point. */
  codes: Uint8Array;
  /** For the range: each point's state (STATE), the pull it is judged by
   * (-1 for none) and its overlap there (0 when it releases; NaN unresolved). */
  states: Uint8Array;
  best: Int32Array;
  overlaps: Float32Array;
  /** The mesh's measured error from the field, the interference tolerance
   * used, and how far each path starts off the surface. */
  meshError: number;
  tolerance: number;
  lift: number;
  /** Area each point stands for. */
  pointArea: number;
  doubtfulCells: number;
  /** Whether a lighter mesh was used, for a rough pass: its verdicts are rough. */
  rough: boolean;
  /** Field points the checks took, and milliseconds by step. */
  fieldPoints: number;
  timings: Record<string, number>;
};

/** Cells where the mesh and the field disagree (see markDoubt). */
export type Doubt = { origin: number[]; step: number; dims: number[]; cells: Uint8Array; marked: number };

/** What one worker prepares once for an edit and hands to the others
 * (all of it plain numbers, so it can be transferred): the mesh and its
 * search tree, the points on the form, the mesh's error and the doubtful
 * cells. */
export type Prepared = {
  mesh: Float64Array;
  triangles: number;
  area: number;
  points: Float32Array;
  meshError: number;
  tolerance: number;
  lift: number;
  lipschitz: number;
  doubt: Doubt | null;
  rough: boolean;
  fieldPoints: number;
  timings: Record<string, number>;
};

/** A range's classification before its close calls are settled: the class
 * table (pending where the field must say), and for each close call its
 * place in the table and its stretch to march (eight floats: see `march`). */
export type RaysPart = { codes: Uint8Array; pairs: Uint32Array; tasks: Float32Array };

/** A worker's helpers for Matrix (chunk-helpers.ts `matrix`): `open` hands
 * them a prepared edit and gives the share of work they then take. */
export type MatrixSpread = {
  /** Helpers beside the calling worker (at most: `open` may take fewer for a large mesh). */
  count: number;
  /** Hands helpers the prepared edit (its mesh as `mesh`, see `savedMesh`), the
   * pulls and the classifier's parameters (`releaseParams`). */
  open(prepared: Pick<Prepared, 'area' | 'doubt'> & { mesh: Float64Array }, pulls: Float32Array, params: Float64Array): MatrixShare;
  /** Make blocks (matrix-make.ts `finishSolid`): one piece's triangles cleaned, decimated within `tolerance` and put to
   * the print check on a helper, the least busy; null where no helper could (the caller then does it). */
  solid?(corners: Float32Array, tolerance: number): Promise<FinishedSolid | null>;
};

/** Helpers holding one prepared edit, each on its own instance of the Rust
 * module: they cast ranges' rays and measure overlaps. They need no field:
 * the worker that has it settles what they hand back. A helper that cannot
 * answer gives null, and its piece is done by the caller. */
export type MatrixShare = {
  /** Helpers holding the edit. */
  count: number;
  /** What they were handed, for the caller to check its own against. */
  pulls: Float32Array;
  params: Float64Array;
  /** Points' rays (six floats a point; the buffer is handed over). */
  rays(helper: number, points: Float32Array): Promise<RaysPart | null>;
  /** Overlaps of points (six floats each; handed over) for one pull each (`index` into the pulls). */
  overlaps(helper: number, points: Float32Array, index: Uint32Array, ways: number, most: number): Promise<Float32Array | null>;
  /** How many of the helpers have answered a piece so far. */
  answered(): number;
  /** Lets the helpers' meshes go; what is still asked of them is refused. */
  close(): void;
};

/** How to prepare: the release options that matter here; for a rough pass
 * a lighter mesh; and the most mesh points the error is measured at.
 * (Lightening with Mesh Master's decimator was tried: 8 s for Suzanne's
 * 287,000 triangles, far too slow for every edit. The preview mesh is
 * there already.) */
export type PrepareOptions = Pick<ReleaseOptions, 'spacing' | 'tolerance' | 'doubtStep' | 'seed' | 'most'> & {
  /** For a rough pass: a lighter mesh of the same form, such as the
   * preview mesh the mesher makes while a shape is dragged. */
  lighter?: Float32Array;
  errorSamples?: number;
  current?: () => boolean;
  /** Whether the mesh and its tree are saved for other workers (`Prepared.mesh`);
   * a run that classifies on the same module needs not. True by default. */
  share?: boolean;
  /** Whether the module keeps the mesh held for `classifyPrepared(..., loaded)`;
   * false lets it go. True by default. */
  keep?: boolean;
};

/** Thrown when a newer revision stopped the run. */
/** (Named AbortError, as every superseded job is: the worker treats it as no failure.) */
export class Superseded extends Error {
  // (The words the worker's queue knows a dropped job by, sdf-worker-queue.ts: one that reads otherwise would
  // have every converted mesh sent to the worker again.)
  constructor() { super('Superseded SDF rebuild'); this.name = 'AbortError'; }
}

/** Evenly spread unit directions: an icosahedron split `level` times (12,
 * 42, 162, 642, 2562 directions), and the pairs of opposite ones. */
export function pullDirections(level: number): { pulls: Float32Array; opposite: Int32Array } {
  const t = (1 + Math.sqrt(5)) / 2;
  let vertices: number[][] = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]];
  let faces = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  const normal = (v: number[]) => { const l = Math.hypot(v[0], v[1], v[2]); return v.map(x => x / l); };
  vertices = vertices.map(normal);
  for (let k = 0; k < level; k++) {
    const middle = new Map<string, number>(), next: number[][] = [];
    const mid = (a: number, b: number) => {
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      let index = middle.get(key);
      if (index === undefined) {
        index = vertices.length; middle.set(key, index);
        vertices.push(normal(vertices[a].map((x, i) => x + vertices[b][i])));
      }
      return index;
    };
    for (const [a, b, c] of faces) {
      const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
      next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    faces = next;
  }
  return withOpposites(Float32Array.from(vertices.flat()));
}

/** The pulls tested by default: `pullDirections(level)` and the six square
 * views (docs/matrix-design.md section 6). */
export function pullSet(level: number): { pulls: Float32Array; opposite: Int32Array } {
  const base = [...pullDirections(level).pulls], axes = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  // From one split on, the icosahedron has the square views already.
  for (const axis of axes) {
    let present = false;
    for (let i = 0; i < base.length; i += 3) present ||= Math.abs(base[i] - axis[0]) + Math.abs(base[i + 1] - axis[1]) + Math.abs(base[i + 2] - axis[2]) < 1e-6;
    if (!present) base.push(...axis);
  }
  return withOpposites(Float32Array.from(base));
}

/** `pulls` and, for each, the index of its opposite (-1 for none). */
export function withOpposites(pulls: Float32Array): { pulls: Float32Array; opposite: Int32Array } {
  const count = pulls.length / 3, opposite = new Int32Array(count).fill(-1);
  for (let i = 0; i < count; i++) for (let j = 0; j < count; j++) {
    if (Math.abs(pulls[i * 3] + pulls[j * 3]) + Math.abs(pulls[i * 3 + 1] + pulls[j * 3 + 1]) + Math.abs(pulls[i * 3 + 2] + pulls[j * 3 + 2]) < 1e-6) { opposite[i] = j; break; }
  }
  return { pulls, opposite };
}

/** Pulls nearer than `angle` degrees to `pulls[index]`, refined: a small
 * cone of directions around one, for refining a promising pull. */
export function pullsAround(direction: ArrayLike<number>, angle: number, rings = 3, perRing = 8): Float32Array {
  const d = normalized([direction[0], direction[1], direction[2]]);
  const helper = Math.abs(d[0]) < .9 ? [1, 0, 0] : [0, 1, 0];
  const u = normalized(crossed(d, helper)), v = crossed(d, u), out: number[] = [...d];
  for (let ring = 1; ring <= rings; ring++) {
    const tilt = angle * ring / rings * Math.PI / 180;
    for (let k = 0; k < perRing * ring; k++) {
      const a = 2 * Math.PI * k / (perRing * ring);
      out.push(...normalized(d.map((x, i) => x * Math.cos(tilt) + (u[i] * Math.cos(a) + v[i] * Math.sin(a)) * Math.sin(tilt))));
    }
  }
  return Float32Array.from(out);
}
function normalized(v: number[]) { const l = Math.hypot(v[0], v[1], v[2]); return v.map(x => x / l); }
function crossed(a: number[], b: number[]) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }

/** Buffers in the Rust module, freed together. */
class Buffers {
  private held: [number, number][] = [];
  constructor(private wasm: MatrixWasm) {}
  floats(values: ArrayLike<number> | number): number { return this.take(values, 4, Float32Array); }
  doubles(values: ArrayLike<number>): number { return this.take(values, 8, Float64Array); }
  bytes(values: Uint8Array | number): number { return this.take(values, 1, Uint8Array); }
  ints(values: ArrayLike<number> | number): number { return this.take(values, 4, Uint32Array); }
  private take(values: ArrayLike<number> | number, size: number, kind: Float32ArrayConstructor | Float64ArrayConstructor | Uint8ArrayConstructor | Uint32ArrayConstructor): number {
    const count = typeof values === 'number' ? values : values.length, bytes = Math.max(size, count * size);
    const pointer = this.wasm.nv_alloc(bytes);
    if (!pointer) throw new Error('Matrix: the Rust module could not hold the buffer');
    this.held.push([pointer, bytes]);
    if (typeof values !== 'number') new kind(this.wasm.memory.buffer, pointer, count).set(values);
    return pointer;
  }
  view<T extends Float32Array | Uint8Array>(kind: { new(buffer: ArrayBuffer, offset: number, length: number): T }, pointer: number, count: number): T {
    return new kind(this.wasm.memory.buffer as ArrayBuffer, pointer, count);
  }
  free() { for (const [pointer, bytes] of this.held) this.wasm.nv_free(pointer, bytes); this.held = []; }
}

/** Times laps and counts field points for one run. */
function clockFor(field: FieldAt) {
  const timings: Record<string, number> = {};
  let clock = performance.now(), points = 0;
  return {
    timings,
    get fieldPoints() { return points; },
    lap(name: string) { const now = performance.now(); timings[name] = (timings[name] ?? 0) + now - clock; clock = now; },
    async field(at: Float32Array) {
      points += at.length / 3;
      const started = performance.now(), values = await field(at);
      timings.field = (timings.field ?? 0) + performance.now() - started;
      return values;
    },
  };
}

/** Prepares an edit once: the mesh (a lighter one for a rough pass) and its
 * search tree, its error, the points on the form and the doubtful cells.
 * The module keeps the mesh held, ready for `classifyPrepared`. */
export async function prepareRelease(wasm: MatrixWasm, form: ReleaseForm, options: Partial<PrepareOptions> = {}): Promise<Prepared> {
  const o = { ...DEFAULT_RELEASE, errorSamples: 60_000, ...options };
  const run = clockFor(form.field), check = () => { if (o.current && !o.current()) throw new Superseded(); };
  let source = form.triangles, rough = false;
  if (o.lighter) { source = o.lighter; rough = true; }
  const held = new Buffers(wasm);
  let finished = false;
  try {
    // Rust keeps its own copy of the triangles.
    const triangles = wasm.nv_matrix_mesh(held.floats(source), source.length);
    held.free();
    if (triangles < 0) throw new Error('Matrix: the mesh cannot be read');
    const infoPointer = held.doubles(new Float64Array(7));
    wasm.nv_matrix_mesh_info(infoPointer);
    const info = new Float64Array(wasm.memory.buffer, infoPointer, 7).slice();
    held.free();
    const box = { min: [info[1], info[2], info[3]], max: [info[4], info[5], info[6]] };
    run.lap('mesh');

    // The mesh's error: the field at its corners and the middles of its
    // triangles, with a margin, since they are not every point.
    let meshError = 0;
    for (const v of await run.field(sampleCorners(source, o.errorSamples))) meshError = Math.max(meshError, Math.abs(v));
    meshError *= 1.25;
    const tolerance = Math.max(o.tolerance, 1.5 * meshError);
    const lift = 1.5 * meshError + 1e-4 * Math.max(...box.max.map((x, i) => x - box.min[i]));
    run.lap('meshError');
    check();

    // The points, placed on the form with the field's normals.
    const count = wasm.nv_matrix_points(o.spacing, o.seed, o.most);
    if (count < 0) throw new Error('Matrix: no points');
    const taken = held.floats(count * 6);
    wasm.nv_matrix_points_take(taken);
    const raw = held.view(Float32Array, taken, count * 6).slice();
    held.free();
    const points = await placeOnField(raw, at => run.field(at), Math.max(meshError, o.spacing * 1e-3));
    run.lap('points');
    check();

    // Cells where the mesh differs from the field: lost or added material.
    const doubt = o.doubtStep > 0
      ? await markDoubt(wasm, at => run.field(at), box, o.doubtStep, meshError, tolerance, form.lipschitz, form.reach ?? Infinity, form.underestimate ?? 0)
      : null;
    if (doubt) run.lap('doubt');
    check();

    // The mesh and its tree, for the other workers.
    let mesh: Float64Array = new Float64Array(0);
    if (o.share !== false) { mesh = savedMesh(wasm); run.lap('share'); }
    finished = true;
    return { mesh, triangles, area: info[0], points, meshError, tolerance, lift, lipschitz: form.lipschitz, doubt,
      rough, fieldPoints: run.fieldPoints, timings: run.timings };
  } finally {
    held.free();
    // The held mesh goes with a failure, or when nobody will classify here.
    if (!finished || o.keep === false) wasm.nv_matrix_release();
  }
}

/** Classifies a share of a prepared edit's points (`range` or `share`)
 * for every pull: on this worker's own module, loading the prepared mesh
 * unless `loaded` says the module holds it already. The module lets the
 * mesh go afterwards. */
export async function classifyPrepared(wasm: MatrixWasm, prepared: Prepared, field: FieldAt,
  options: Partial<ReleaseOptions> & { pulls: Float32Array }, loaded = false): Promise<Release> {
  const o: ReleaseOptions = { ...DEFAULT_RELEASE, ...options };
  const run = clockFor(field), check = () => { if (o.current && !o.current()) throw new Superseded(); };
  const { points, meshError, tolerance, lift, lipschitz } = prepared;
  const held = new Buffers(wasm);
  let finished = false;
  try {
    holdPrepared(wasm, prepared, loaded);
    run.lap('load');

    // Classify the range, a chunk at a time, settling close calls with the field.
    const count = points.length / 6;
    const [start, end] = o.range ?? (o.share ? [Math.floor(count * o.share[0] / o.share[1]), Math.floor(count * (o.share[0] + 1) / o.share[1])] : [0, count]);
    const pullCount = o.pulls.length / 3, length = end - start;
    const codes = new Uint8Array(length * pullCount);
    const params = releaseParams(prepared, o);
    const spread = o.spread && o.spread.count > 0 && length > o.chunk ? o.spread : null;
    if (spread) {
      // The helpers must have been handed what this worker classifies with, or
      // an answer would depend on who took its piece.
      if (!sameNumbers(spread.pulls, o.pulls) || !sameNumbers(spread.params, params)) throw new Error('Matrix: the helpers hold other pulls or settings');
      // Ranges dealt to the helpers and this worker, whoever is free next;
      // then every close call marched here, where the field is, and settled.
      // Each answer depends only on its own point and pull, so the bytes are
      // those of the loop below.
      const firsts: number[] = [];
      for (let first = start; first < end; first += o.chunk) firsts.push(first);
      const slice = (r: number) => points.subarray(firsts[r] * 6, Math.min(end, firsts[r] + o.chunk) * 6);
      // (This worker casts its own ranges a quarter at a time, reading the helpers' replies between.)
      const mine = async (r: number, live: () => void): Promise<RaysPart> => {
        const all = slice(r), n = all.length / 6, step = Math.max(1, Math.ceil(n / LOCAL_STEPS)), cast: RaysPart[] = [];
        for (let first = 0; first < n; first += step) {
          if (first) { await pause(); live(); }
          cast.push(castRays(wasm, all.subarray(first * 6, Math.min(n, first + step) * 6), o.pulls, params));
        }
        return joinRays(cast, step * pullCount);
      };
      const parts = await deal(firsts.length, spread.count, mine, (h, r) => spread.rays(h, slice(r).slice()), check);
      run.lap('rays');
      const total = parts.reduce((sum, part) => sum + part.tasks.length, 0), tasks = new Float32Array(total);
      let at = 0;
      for (const part of parts) { tasks.set(part.tasks, at); at += part.tasks.length; }
      const verdicts = await march(tasks, at => run.field(at), tolerance, lipschitz, o.rounds, check);
      at = 0;
      parts.forEach((part, r) => {
        const n = part.tasks.length / 8;
        settleRays(wasm, part, verdicts.subarray(at, at + n), slice(r), o.pulls, params);
        at += n;
        codes.set(part.codes, (firsts[r] - start) * pullCount);
      });
      run.lap('settle');
    } else for (let first = start; first < end; first += o.chunk) {
      check();
      const last = Math.min(end, first + o.chunk), n = last - first;
      const b = new Buffers(wasm);
      try {
        const pp = b.floats(points.subarray(first * 6, last * 6)), pulls = b.floats(o.pulls), parameters = b.doubles(params);
        const codePointer = b.bytes(n * pullCount);
        const taskCount = wasm.nv_matrix_classify(pp, n, pulls, pullCount, parameters, codePointer);
        if (taskCount < 0) throw new Error('Matrix: classification failed');
        run.lap('rays');
        if (taskCount > 0) {
          const taskPointer = b.floats(taskCount * 8);
          wasm.nv_matrix_tasks_take(taskPointer);
          const verdicts = await march(b.view(Float32Array, taskPointer, taskCount * 8).slice(), at => run.field(at), tolerance, lipschitz, o.rounds, check);
          run.lap('settle');
          wasm.nv_matrix_resolve(b.bytes(verdicts), pp, n, pulls, pullCount, codePointer);
        }
        codes.set(b.view(Uint8Array, codePointer, n * pullCount), (first - start) * pullCount);
        run.lap('rays');
      } finally { b.free(); }
    }

    // Each point's state, and overlaps where nothing releases it.
    const wanted = o.states !== false ? length : 0;
    const states = new Uint8Array(wanted), best = new Int32Array(wanted).fill(-1), overlaps = new Float32Array(wanted);
    const needs: { point: number; pulls: number[] }[] = [];
    for (let i = 0; i < wanted; i++) {
      const row = codes.subarray(i * pullCount, (i + 1) * pullCount), normal = points.subarray((start + i) * 6 + 3, (start + i) * 6 + 6);
      let clear = -1, low = -1, unresolved = false;
      let lowFacing = -Infinity, clearFacing = -Infinity;
      for (let j = 0; j < pullCount; j++) {
        const facing = normal[0] * o.pulls[j * 3] + normal[1] * o.pulls[j * 3 + 1] + normal[2] * o.pulls[j * 3 + 2];
        if (row[j] === PULL.clear && facing > clearFacing) { clear = j; clearFacing = facing; }
        else if (row[j] === PULL.lowDraft && facing > lowFacing) { low = j; lowFacing = facing; }
        else if (row[j] === PULL.unresolved) unresolved = true;
      }
      if (clear >= 0) { states[i] = STATE.clear; best[i] = clear; }
      else if (low >= 0) { states[i] = STATE.lowDraft; best[i] = low; }
      else if (unresolved) { states[i] = STATE.unresolved; overlaps[i] = NaN; }
      else {
        // Blocked for every pull it faces: its overlap for the most facing few.
        const facingPulls = [...row.keys()].filter(j => row[j] === PULL.blocked)
          .map(j => ({ j, facing: normal[0] * o.pulls[j * 3] + normal[1] * o.pulls[j * 3 + 1] + normal[2] * o.pulls[j * 3 + 2] }))
          .sort((a, b) => b.facing - a.facing || a.j - b.j).slice(0, o.overlapPulls).map(entry => entry.j);
        needs.push({ point: i, pulls: facingPulls });
      }
    }
    if (needs.length) {
      const flat = needs.flatMap(need => need.pulls.map(j => ({ point: need.point, pull: j })));
      const values = overlapsOf(wasm, points, start, flat, o.pulls, params, o.overlapWays, o.overlapMost);
      let at = 0;
      for (const need of needs) {
        let least = Infinity, pull = -1;
        for (const j of need.pulls) { const v = values[at++]; if (v < least) { least = v; pull = j; } }
        overlaps[need.point] = least; best[need.point] = pull;
        // Overlaps are measured on the mesh, so within its error either way
        // of the allowance they cannot be called.
        states[need.point] = least + meshError <= o.allowance ? STATE.tolerated
          : least - meshError > o.allowance ? STATE.trapped : STATE.unresolved;
      }
      run.lap('overlap');
    }
    finished = true;
    return { points, range: [start, end], pulls: o.pulls, codes, states, best, overlaps, meshError, tolerance, lift,
      pointArea: prepared.area / count, doubtfulCells: prepared.doubt?.marked ?? 0, rough: prepared.rough,
      // A share counts its own work; the preparation is counted once, where it ran (on this module when `loaded`).
      ...(loaded
        ? { fieldPoints: prepared.fieldPoints + run.fieldPoints, timings: { ...prepared.timings, ...run.timings, field: (prepared.timings.field ?? 0) + (run.timings.field ?? 0) } }
        : { fieldPoints: run.fieldPoints, timings: run.timings }) };
  } finally {
    held.free();
    if (!o.keep || !finished) wasm.nv_matrix_release();
  }
}

/** The classifier's parameters for a prepared edit (rust/src/matrix.rs
 * `Settings::read`): the comfortable draft and the tangent tolerance in
 * degrees, then the edit's own tolerance, mesh error, lift and slope. */
export function releaseParams(prepared: Pick<Prepared, 'tolerance' | 'meshError' | 'lift' | 'lipschitz'>,
  options: Pick<ReleaseOptions, 'comfortable' | 'tangent'> = DEFAULT_RELEASE): Float64Array {
  return Float64Array.from([options.comfortable, options.tangent, prepared.tolerance, prepared.meshError, prepared.lift, prepared.lipschitz]);
}

/** Makes a module hold a prepared edit: its mesh and tree (unless `loaded`
 * says it holds them already) and its doubtful cells. */
export function holdPrepared(wasm: MatrixWasm, prepared: Pick<Prepared, 'mesh' | 'area' | 'doubt'>, loaded = false) {
  const held = new Buffers(wasm);
  try {
    if (!loaded) {
      if (wasm.nv_matrix_mesh_load(held.doubles(prepared.mesh), prepared.mesh.length) < 0) throw new Error('Matrix: the prepared mesh cannot be read');
      held.free();
    }
    // The module must hold this edit's mesh: its area tells.
    const infoPointer = held.doubles(new Float64Array(7));
    if (wasm.nv_matrix_mesh_info(infoPointer) < 0 || new Float64Array(wasm.memory.buffer, infoPointer, 1)[0] !== prepared.area) {
      throw new Error('Matrix: the module does not hold the prepared mesh');
    }
    held.free();
    const d = prepared.doubt;
    if (wasm.nv_matrix_doubt(held.doubles(d?.origin ?? [0, 0, 0]), d?.step ?? 1, d?.dims[0] ?? 0, d?.dims[1] ?? 0, d?.dims[2] ?? 0, held.bytes(d?.cells ?? new Uint8Array(1))) < 0) {
      throw new Error('Matrix: the doubtful cells could not be held');
    }
  } finally { held.free(); }
}

/** Points' rays for every pull on the mesh a module holds (six floats a
 * point): their classes, pending where the field must settle a close call,
 * and those calls. No field is asked: any instance holding the mesh will do. */
export function castRays(wasm: MatrixWasm, points: Float32Array, pulls: Float32Array, params: Float64Array): RaysPart {
  const b = new Buffers(wasm);
  try {
    const n = points.length / 6, pullCount = pulls.length / 3;
    const codePointer = b.bytes(n * pullCount);
    const taskCount = wasm.nv_matrix_classify(b.floats(points), n, b.floats(pulls), pullCount, b.doubles(params), codePointer);
    if (taskCount < 0) throw new Error('Matrix: classification failed');
    const taskPointer = b.floats(taskCount * 8), pairPointer = b.ints(taskCount);
    if (taskCount) { wasm.nv_matrix_tasks_take(taskPointer); wasm.nv_matrix_task_pairs(pairPointer); }
    return { codes: b.view(Uint8Array, codePointer, n * pullCount).slice(), pairs: new Uint32Array(wasm.memory.buffer, pairPointer, taskCount).slice(),
      tasks: b.view(Float32Array, taskPointer, taskCount * 8).slice() };
  } finally { b.free(); }
}

/** Settles a range's pending classes from its close calls' verdicts
 * (`march`), in place: as the module that cast them would (rust/src/matrix.rs `settle`). */
export function settleRays(wasm: MatrixWasm, part: RaysPart, verdicts: Uint8Array, points: Float32Array, pulls: Float32Array, params: Float64Array) {
  if (!part.pairs.length) return;
  const b = new Buffers(wasm);
  try {
    const n = points.length / 6, pullCount = pulls.length / 3, codePointer = b.bytes(part.codes);
    if (wasm.nv_matrix_settle(b.bytes(verdicts), b.ints(part.pairs), part.pairs.length, b.floats(points), n, b.floats(pulls), pullCount, b.doubles(params), codePointer) < 0) {
      throw new Error('Matrix: the close calls could not be settled');
    }
    part.codes.set(b.view(Uint8Array, codePointer, n * pullCount));
  } finally { b.free(); }
}

// Yields to the worker's event loop (so helpers' replies and an 'abandon'
// are read) without the clamping of nested timers.
export function pause() {
  return new Promise<void>(resolve => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => { channel.port1.close(); resolve(); };
    channel.port2.postMessage(0);
  });
}

/** Steps this worker does one of its own pieces in, yielding between: a
 * helper's reply is then read, and its next piece sent, within a quarter
 * of a piece's time (a helper waiting on a whole piece here stood idle a
 * fifth of the time). */
const LOCAL_STEPS = 4;

/** Ranges' rays cast one after another, as one range's: `stride` the class
 * table's length for each but the last (its points times the pulls). */
function joinRays(parts: RaysPart[], stride: number): RaysPart {
  if (parts.length === 1) return parts[0];
  const total = (pick: (part: RaysPart) => { length: number }) => parts.reduce((sum, part) => sum + pick(part).length, 0);
  const codes = new Uint8Array(total(part => part.codes)), pairs = new Uint32Array(total(part => part.pairs)), tasks = new Float32Array(total(part => part.tasks));
  let c = 0, p = 0, t = 0;
  parts.forEach((part, k) => {
    codes.set(part.codes, c); c += part.codes.length;
    for (let i = 0; i < part.pairs.length; i++) pairs[p + i] = part.pairs[i] + k * stride;
    p += part.pairs.length;
    tasks.set(part.tasks, t); t += part.tasks.length;
  });
  return { codes, pairs, tasks };
}

/** `count` pieces of work dealt to `helpers` helpers and this worker,
 * whoever is free next: `local` does one here (calling `live` after each
 * pause of its own: it throws once the deal has stopped), `remote` asks a
 * helper (null: it could not, so the piece is done here and that helper is
 * left out). The results, in the pieces' order. Once any piece fails (a
 * newer edit, most often), no loop takes or does another. */
async function deal<T>(count: number, helpers: number, local: (piece: number, live: () => void) => T | Promise<T>,
  remote: (helper: number, piece: number) => Promise<T | null>, check: () => void): Promise<T[]> {
  const results: T[] = new Array(count);
  let next = 0, stopped = false;
  const live = () => { if (stopped) throw new Superseded(); check(); };
  const guarded = async (loop: () => Promise<void>) => { try { await loop(); } catch (error) { stopped = true; throw error; } };
  const here = async () => {
    while (next < count) {
      live();
      const piece = next++;
      results[piece] = await local(piece, live);
      await pause();
    }
  };
  const there = async (helper: number) => {
    while (next < count) {
      live();
      const piece = next++, result = await remote(helper, piece);
      live();
      if (result === null) { results[piece] = await local(piece, live); return; }
      results[piece] = result;
    }
  };
  // The helpers are asked first: their pieces run while this worker does its
  // own. Each helper has two pieces in hand, so it never waits for this
  // worker to finish a piece of its own before it is given its next.
  await Promise.all([...Array.from({ length: helpers * 2 }, (_, k) => guarded(() => there(k % helpers))), guarded(here)]);
  return results;
}

function sameNumbers(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** The mesh a module holds and its search tree, as plain numbers for other
 * instances (`holdPrepared`): what `prepareRelease` saves with `share`,
 * taken later, once a caller knows the helpers are worth handing it to. */
export function savedMesh(wasm: MatrixWasm): Float64Array {
  const held = new Buffers(wasm);
  try {
    const size = wasm.nv_matrix_mesh_size(), saved = held.doubles(new Float64Array(size));
    wasm.nv_matrix_mesh_save(saved);
    return new Float64Array(wasm.memory.buffer, saved, size).slice();
  } finally { held.free(); }
}

/** Overlaps of a prepared edit's points for given pulls on a module that
 * holds its mesh (`classifyPrepared` with `keep`), shared with the helpers
 * that hold it too. The same values as `pairOverlaps`. */
export async function overlapsHeld(wasm: MatrixWasm, prepared: Prepared, pairs: { point: number; pull: number }[], pulls: Float32Array,
  ways = DEFAULT_RELEASE.overlapWays, most = DEFAULT_RELEASE.overlapMost, spread: MatrixShare | null = null, check: () => void = () => {}): Promise<Float32Array> {
  const params = releaseParams(prepared);
  if (!spread || spread.count < 1 || pairs.length <= OVERLAP_PIECE) return overlapsOf(wasm, prepared.points, 0, pairs, pulls, params, ways, most);
  if (!sameNumbers(spread.pulls, pulls) || !sameNumbers(spread.params, params)) throw new Error('Matrix: the helpers hold other pulls or settings');
  const pieces = Math.ceil(pairs.length / OVERLAP_PIECE), part = (piece: number) => pairs.slice(piece * OVERLAP_PIECE, (piece + 1) * OVERLAP_PIECE);
  const mine = async (piece: number, live: () => void) => {
    const all = part(piece), step = Math.ceil(OVERLAP_PIECE / LOCAL_STEPS), out = new Float32Array(all.length);
    for (let first = 0; first < all.length; first += step) {
      if (first) { await pause(); live(); }
      out.set(overlapsOf(wasm, prepared.points, 0, all.slice(first, first + step), pulls, params, ways, most), first);
    }
    return out;
  };
  const values = await deal(pieces, spread.count, mine, (helper, piece) => {
    const mine = part(piece), chosen = new Float32Array(mine.length * 6);
    mine.forEach((pair, k) => chosen.set(prepared.points.subarray(pair.point * 6, pair.point * 6 + 6), k * 6));
    return spread.overlaps(helper, chosen, Uint32Array.from(mine, pair => pair.pull), ways, most);
  }, check);
  const out = new Float32Array(pairs.length);
  values.forEach((part, piece) => out.set(part, piece * OVERLAP_PIECE));
  return out;
}
/** Pairs measured in one piece of a shared overlap run (about 50 ms of work). */
const OVERLAP_PIECE = 128;

/** Overlaps of points (six floats each) for one pull each (`index` into
 * `pulls`), on the mesh a module holds: a helper's share of `overlapsHeld`. */
export function overlapsAt(wasm: MatrixWasm, points: Float32Array, index: Uint32Array, pulls: Float32Array, params: Float64Array, ways: number, most: number): Float32Array {
  const b = new Buffers(wasm);
  try {
    const out = b.floats(index.length);
    if (wasm.nv_matrix_overlap(b.floats(points), index.length, b.floats(pulls), pulls.length / 3, b.ints(index), b.doubles(params), ways, most, out) < 0) throw new Error('Matrix: overlaps failed');
    return b.view(Float32Array, out, index.length).slice();
  } finally { b.free(); }
}

/** Overlaps of prepared points for given pulls (`pulls` the pull list the
 * indices refer to): the mesh loaded, measured, and let go again. */
export function pairOverlaps(wasm: MatrixWasm, prepared: Prepared, pairs: { point: number; pull: number }[], pulls: Float32Array,
  ways = DEFAULT_RELEASE.overlapWays, most = DEFAULT_RELEASE.overlapMost): Float32Array {
  const held = new Buffers(wasm);
  try {
    if (wasm.nv_matrix_mesh_load(held.doubles(prepared.mesh), prepared.mesh.length) < 0) throw new Error('Matrix: the prepared mesh cannot be read');
    held.free();
    const params = Float64Array.from([DEFAULT_RELEASE.comfortable, DEFAULT_RELEASE.tangent, prepared.tolerance, prepared.meshError, prepared.lift, prepared.lipschitz]);
    return overlapsOf(wasm, prepared.points, 0, pairs, pulls, params, ways, most);
  } finally { held.free(); wasm.nv_matrix_release(); }
}

/** Prepares and classifies on one module: every point (or `range` /
 * `share`) for every pull, the states found, and what it took. */
export async function classifyRelease(wasm: MatrixWasm, form: ReleaseForm,
  options: Partial<ReleaseOptions> & Partial<PrepareOptions> & { pulls: Float32Array }): Promise<Release> {
  try {
    const prepared = await prepareRelease(wasm, form, { ...options, share: false });
    return await classifyPrepared(wasm, prepared, form.field, options, true);
  } catch (error) {
    wasm.nv_matrix_release();
    throw error;
  }
}

/** Marches each task's stretch (eight floats: start, direction, from, to)
 * through the field, all in step, a batch of points a round: blocked when
 * the path goes into the form by more than `tolerance`; clear when it
 * certainly does not; unresolved otherwise, or after `rounds` rounds.
 * Steps are the field's value over its Lipschitz bound where that is
 * larger (no surface is nearer), and never more than a quarter of the
 * tolerance over the bound near or inside the form, so between two points
 * the field can fall at most an eighth of the tolerance below them. */
export async function march(tasks: Float32Array, field: (points: Float32Array) => Promise<Float32Array>, tolerance: number,
  lipschitz: number, rounds: number, check: () => void = () => {}): Promise<Uint8Array> {
  const count = tasks.length / 8, verdicts = new Uint8Array(count), t = new Float64Array(count), least = new Float64Array(count).fill(Infinity);
  const fine = tolerance / (4 * lipschitz), dip = lipschitz * fine / 2;
  let active: number[] = [];
  for (let k = 0; k < count; k++) { t[k] = tasks[k * 8 + 6]; active.push(k); }
  for (let round = 0; active.length && round < rounds; round++) {
    if (round % 64 === 63) check();
    const at = new Float32Array(active.length * 3);
    active.forEach((k, i) => { for (let a = 0; a < 3; a++) at[i * 3 + a] = tasks[k * 8 + a] + tasks[k * 8 + 3 + a] * t[k]; });
    const values = await field(at), next: number[] = [];
    active.forEach((k, i) => {
      const v = Number.isFinite(values[i]) ? values[i] : -Infinity;
      least[k] = Math.min(least[k], v);
      if (v < -tolerance) { verdicts[k] = PULL.blocked; return; }
      const to = tasks[k * 8 + 7];
      if (t[k] >= to) { verdicts[k] = least[k] - dip >= -tolerance ? PULL.clear : PULL.unresolved; return; }
      t[k] = Math.min(to, t[k] + Math.max(v / lipschitz, fine));
      next.push(k);
    });
    active = next;
  }
  for (const k of active) verdicts[k] = PULL.unresolved;
  return verdicts;
}

/** Overlaps of points (`start` + point, into `points`) for one pull each. */
export function overlapsOf(wasm: MatrixWasm, points: Float32Array, start: number, pairs: { point: number; pull: number }[],
  pulls: Float32Array, params: Float64Array, ways: number, most: number): Float32Array {
  const b = new Buffers(wasm);
  try {
    const chosen = new Float32Array(pairs.length * 6);
    pairs.forEach((pair, k) => chosen.set(points.subarray((start + pair.point) * 6, (start + pair.point) * 6 + 6), k * 6));
    const out = b.floats(pairs.length);
    if (wasm.nv_matrix_overlap(b.floats(chosen), pairs.length, b.floats(pulls), pulls.length / 3,
      b.ints(pairs.map(pair => pair.pull)), b.doubles(params), ways, most, out) < 0) throw new Error('Matrix: overlaps failed');
    return b.view(Float32Array, out, pairs.length).slice();
  } finally { b.free(); }
}

/** Up to `most` of the mesh's corners and triangle middles, xyz each, evenly through the list. */
function sampleCorners(triangles: Float32Array, most: number): Float32Array {
  const count = triangles.length / 9, take = Math.min(count, Math.ceil(most / 2)), out = new Float32Array(take * 6);
  for (let k = 0; k < take; k++) {
    const t = Math.floor(k * count / take) * 9;
    out.set(triangles.subarray(t, t + 3), k * 6);
    for (let a = 0; a < 3; a++) out[k * 6 + 3 + a] = (triangles[t + a] + triangles[t + 3 + a] + triangles[t + 6 + a]) / 3;
  }
  return out;
}

/** Points moved onto the field's surface by a Newton step, with the
 * field's unit normals (a gradient of central differences `h` wide); a
 * point whose gradient vanishes keeps the mesh's normal. */
async function placeOnField(raw: Float32Array, field: (points: Float32Array) => Promise<Float32Array>, h: number): Promise<Float32Array> {
  const count = raw.length / 6, probe = new Float32Array(count * 7 * 3);
  const offsets = [[0, 0, 0], [h, 0, 0], [-h, 0, 0], [0, h, 0], [0, -h, 0], [0, 0, h], [0, 0, -h]];
  for (let i = 0; i < count; i++) for (let k = 0; k < 7; k++) for (let a = 0; a < 3; a++) {
    probe[(i * 7 + k) * 3 + a] = raw[i * 6 + a] + offsets[k][a];
  }
  const values = await field(probe), out = new Float32Array(raw.length);
  for (let i = 0; i < count; i++) {
    const v = values.subarray(i * 7, i * 7 + 7);
    const g = [(v[1] - v[2]) / (2 * h), (v[3] - v[4]) / (2 * h), (v[5] - v[6]) / (2 * h)];
    const g2 = g[0] * g[0] + g[1] * g[1] + g[2] * g[2], gl = Math.sqrt(g2);
    if (!(gl > 1e-6) || !Number.isFinite(v[0])) { out.set(raw.subarray(i * 6, i * 6 + 6), i * 6); continue; }
    for (let a = 0; a < 3; a++) {
      out[i * 6 + a] = raw[i * 6 + a] - v[0] * g[a] / g2;
      out[i * 6 + 3 + a] = g[a] / gl;
    }
  }
  return out;
}

/** Marks the cells where the mesh and the field disagree about where the
 * surface is: near either surface, the field's value against the mesh's
 * distance. The field never says a surface is farther than it is by more
 * than its Lipschitz bound allows, so a field much nearer than the mesh is
 * material the mesh lost, and a mesh much nearer than the field can be is
 * material it added. Returns the cells marked. */
async function markDoubt(wasm: MatrixWasm, field: (points: Float32Array) => Promise<Float32Array>, box: { min: number[]; max: number[] },
  step: number, meshError: number, tolerance: number, lipschitz: number, reach: number, underestimate: number): Promise<Doubt> {
  const origin = box.min.map(v => v - 2 * step);
  const dims = box.max.map((v, i) => Math.max(1, Math.ceil((v + 2 * step - origin[i]) / step)));
  const [nx, ny, nz] = dims, corners = (nx + 1) * (ny + 1) * (nz + 1);
  const positions = new Float32Array(corners * 3);
  let at = 0;
  for (let k = 0; k <= nz; k++) for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
    positions[at++] = origin[0] + i * step; positions[at++] = origin[1] + j * step; positions[at++] = origin[2] + k * step;
  }
  // Only where the field is a distance to be compared.
  const near = Math.min(step * Math.sqrt(3), reach), values = await field(positions);
  const chosen: number[] = [];
  for (let c = 0; c < corners; c++) if (Math.abs(values[c]) < near) chosen.push(c);
  const b = new Buffers(wasm);
  try {
    const pts = new Float32Array(chosen.length * 3);
    chosen.forEach((c, k) => pts.set(positions.subarray(c * 3, c * 3 + 3), k * 3));
    const out = b.floats(chosen.length);
    if (chosen.length) wasm.nv_matrix_signed(b.floats(pts), chosen.length, 2 * near, out);
    const mesh = chosen.length ? b.view(Float32Array, out, chosen.length).slice() : new Float32Array();
    const cells = new Uint8Array(nx * ny * nz), threshold = 2 * meshError + tolerance;
    chosen.forEach((c, k) => {
      const f = Math.abs(values[c]), m = Math.abs(mesh[k]);
      // Inside one and outside the other: whatever the field's shortfall.
      const sides = (values[c] < -threshold && mesh[k] > threshold) || (values[c] > threshold && mesh[k] < -threshold);
      // Lost: the field's surface is nearer than the mesh's, by more than a
      // blend can make the field fall short. Added: the mesh's surface is
      // nearer than the field's can be.
      if (!(sides || f < m - threshold - underestimate || m + threshold < f / lipschitz)) return;
      const i = c % (nx + 1), j = Math.floor(c / (nx + 1)) % (ny + 1), kk = Math.floor(c / ((nx + 1) * (ny + 1)));
      for (let dz = -1; dz <= 0; dz++) for (let dy = -1; dy <= 0; dy++) for (let dx = -1; dx <= 0; dx++) {
        const x = i + dx, y = j + dy, z = kk + dz;
        if (x >= 0 && y >= 0 && z >= 0 && x < nx && y < ny && z < nz) cells[x + nx * (y + ny * z)] = 1;
      }
    });
    let marked = 0;
    for (const c of cells) marked += c;
    return { origin, step, dims: [nx, ny, nz], cells, marked };
  } finally { b.free(); }
}

/** For each pair of opposite pulls, how much of the surface the two release
 * as two blocks, and the best pair: the least trapped and unresolved area,
 * then the least low draft. Points are those of `release.range`. */
export function twoBlocks(release: Release, opposite: Int32Array, taken: readonly number[] = []): { pair: [number, number]; released: number; lowDraft: number; blocked: number; unresolved: number } | null {
  const pullCount = release.pulls.length / 3, length = release.range[1] - release.range[0], codes = release.codes;
  // The pairs, by their first pull; and what each leaves, counted point by point, so that each point's classes
  // (a row of the table, side by side in memory) are read once for all the pairs: a third of the time of going
  // through the whole table once for each pair.
  const pairs: number[] = [];
  for (let a = 0; a < pullCount; a++) { const b = opposite[a]; if (!(b < 0 || b < a || taken.includes(a) || taken.includes(b))) pairs.push(a, b); }
  const tally = new Int32Array(pairs.length * 2);
  for (let i = 0; i < length; i++) {
    const row = i * pullCount;
    for (let p = 0; p < pairs.length; p += 2) {
      const ca = codes[row + pairs[p]], cb = codes[row + pairs[p + 1]];
      if (ca === PULL.clear || cb === PULL.clear) tally[p * 2]++;
      else if (ca === PULL.lowDraft || cb === PULL.lowDraft) { tally[p * 2]++; tally[p * 2 + 1]++; }
      else if (ca === PULL.unresolved || cb === PULL.unresolved) tally[p * 2 + 3]++;
      else tally[p * 2 + 2]++;
    }
  }
  let best: ReturnType<typeof twoBlocks> = null;
  for (let p = 0; p < pairs.length; p += 2) {
    const a = pairs[p], b = pairs[p + 1], released = tally[p * 2], lowDraft = tally[p * 2 + 1], blocked = tally[p * 2 + 2], unresolved = tally[p * 2 + 3];
    const better = !best || blocked + unresolved < best.blocked + best.unresolved
      || (blocked + unresolved === best.blocked + best.unresolved && lowDraft < best.lowDraft);
    if (better) best = { pair: [a, b], released, lowDraft, blocked, unresolved };
  }
  return best;
}
