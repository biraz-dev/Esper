// Matrix's live preview, worker side (docs/matrix-design.md, stage 1b):
// for the form a job describes, its mesh (the preview mesh for a rough
// pass, the export mesh for a fine one), its field, the release classifier
// (matrix-release.ts), the best pair of halves (two blocks), the best
// arrangement found for each budget of pieces up to twelve
// (matrix-pieces.ts), and what the display needs for each: each point's
// piece and state, the trapped and tolerated areas, and a small grid of
// piece labels the display reads once a pixel.
//
// Check A only, the surface: whole pieces, the mother mould and the
// printed tooling are later stages, and the result says so.
import type { SDFJob, SDFDescriptor } from './sdf-job';
import type { SDFWasm } from './sdf';
import { descriptorField, executeSDFJob } from './sdf-job-executor';
import { executeVolumeJob, volumeFieldEvaluator, type VolumeMesherWasm } from './volume';
import type { VolumeCPU } from './volume-kernel';
import { needsVolumeCPU } from './sdf-job';
import { classifyPrepared, overlapsHeld, pause, prepareRelease, pullSet, releaseParams, savedMesh, twoBlocks, PULL, STATE, Superseded, type MatrixShare, type MatrixSpread, type MatrixWasm, type ReleaseForm } from './matrix-release';
import type { SDFBuffer } from './sdf-buffers';
import { acrossPull, normalizePins, type MatrixPins, type MatrixSeam, type MatrixStroke } from './matrix-pins';
import { arrangePiecesSteps, MATRIX_PALETTE, MOST_PIECES, SURROUND, type Arrangement } from './matrix-pieces';
import { checkRemoval, formCast, type Removal } from './matrix-removal';
import { packLabels, type PackedLabels } from './matrix-labels';
import { buildWalls, linearColour, WALL_LEAST_MM, type MatrixWalls } from './matrix-wall';
import { buttonSizes, type BackFrame } from './matrix-backs';
import type { BlockFrame } from './matrix-blocks';
import type { SpareLayout } from './matrix-spare';
import { makeSolids, type MatrixMade, type SampleMesher } from './matrix-make';
import { motherSolids } from './matrix-mother-make';
import { findSeams, layJoggle, seamsAgainstForm, seamSurface, JOGGLE, type Joggle, type Seams } from './matrix-seams';

/** What a Matrix job asks (SDFJob.matrix): a rough or a fine pass, and the
 * scene's millimetre in its own units, for the tolerances; 0 for a scene
 * without units, whose form is taken as 200 mm across. */
export type MatrixRequest = { pass: 'rough' | 'fine'; millimetre: number; allowance?: number; tolerance?: number;
  /** Pulls the user has turned (matrix-pins.ts): tested with the rest, and kept in the arrangements. */
  pins?: MatrixPins;
  /** Detail (the Matrix bar): 'fine' for a fine pass whose points stand half as far apart (about four times as
   * many) and whose labels lie on a grid twice as fine, so paint, borders and marks come in smaller steps. The
   * check takes longer; the picture is drawn no slower. Not given: Normal. A rough pass is the same either way. */
  detail?: 'fine';
  /** Check B, first version (matrix-removal.ts), off unless true, and on a fine pass only: the pieces of one
   * arrangement checked as solids of plaster, and the order they come off in, as that arrangement's `removal`.
   * `wall`: the plaster wall in millimetres (25 by default, and for anything that is not a size). `shown`: the
   * budget whose arrangement is checked (by default, and for anything that is not a number, the one shown
   * first: `fewest`, or two blocks). */
  solids?: boolean; wall?: number; shown?: number;
  /** The seams between the pieces (matrix-seams.ts; docs/matrix-seams.md, step 1), off unless true, and on a fine
   * pass only: for every arrangement answered, where its seam faces would stand and whether each has its draft,
   * as that arrangement's `seams`. Nothing is worked out for them otherwise. */
  seams?: boolean;
  /** With the seams: the joggle's sizes in millimetres (land, pitch, height, relief: matrix-seams.ts `Joggle`),
   * by which each seam's waves are laid. The guessed sizes (`JOGGLE`) if not given. */
  joggle?: Joggle;
  /** The exploded view (matrix-explode.ts; docs/matrix-blocks.md, step 1), off unless true, and on a fine pass
   * only: the answer carries the surface's points (`patches`) and, for every arrangement answered, each point's
   * piece (`body`), from which the page draws each piece's patch. Nothing is added to the answer otherwise. */
  patches?: boolean;
  /** The wall, as a shell on each piece of the exploded view (matrix-wall.ts; docs/matrix-blocks.md, step 2), off
   * unless true, and only with `patches` and `solids` on a fine pass: for the arrangement checked as solids, how
   * much plaster stands over each point, where the wall is under the least, and each piece's back and sides as
   * triangles, as that arrangement's `walls`. With two pieces, the chamfered blocks of step 3 instead (where they
   * can be made), and the check of the solid pieces run on their outsides, as `walls.removal`: the arrangement's own
   * `removal` is the same as without. With three pieces or more, the backs with buttons of step 4 for a mother
   * mould (matrix-backs.ts), and the check run on the real pieces with them, likewise as `walls.removal`.
   * `buttons`: the buttons' size in millimetres (across, deep; 20 and 5 by default). Nothing is worked out for it
   * otherwise. */
  walls?: boolean; buttons?: { across: number; deep: number };
  /** Make blocks (matrix-make.ts; docs/matrix-blocks.md, step 5), off unless true, and only with `walls`, `patches`
   * and `solids` on a fine pass: once the wall of the arrangement checked as solids is laid out, each of its pieces is
   * made a closed solid (the two blocks, or the pieces with their backs), meshed, cleaned and put to the print check,
   * as the answer's `made`. Nothing is made where a piece stays on the form, or where there are no blocks or backs. */
  make?: boolean;
  /** With `make`: two blocks are joined to their clamp lugs (the Mother tick: docs/matrix-mother.md, step 2, picks 19
   * and 20). */
  lugs?: boolean;
  /** The pour opening's spare (docs/matrix-mother.md, step 3), without the mother mould: with `make`, carved into the
   * blocks or the backs made (the Mother tick, pick 29); `mother` asks for it as well. */
  spare?: boolean;
  /** `mother`: with the wall, the mother mould's two halves over the backs of three pieces or more (matrix-mother.ts;
   * docs/matrix-mother.md, step 1), as `walls.mother`; nothing is worked out for it otherwise. With `make` and the
   * pieces with backs, its halves are kept too, each section a solid of its own, as `made.mother` (step 5). */
  mother?: boolean;
  /** With `mother`: the mould's size over the model's (Stats' size basis), at which a half too large for the printer is
   * split into sections (docs/matrix-mother.md, step 4, pick 17); 1 where not given. */
  motherScale?: number };

/** Matrix's Detail: how fine the fine check and the grid of its labels are. */
export type MatrixDetail = 'normal' | 'fine';

/** A group of nearby points the two blocks do not release: its points, its
 * worst state (STATE), its largest overlap (scene units) and its middle. */
export type MatrixArea = { points: number; state: number; overlap: number; centre: [number, number, number] };

export type MatrixCounts = { clear: number; lowDraft: number; tolerated: number; trapped: number; unresolved: number };

/** One division of the surface into pieces: each piece's pull and middle
 * (xyz each), the display's labels, the points by state, and the areas
 * not released. */
export type MatrixArrangement = {
  pieces: number;
  pulls: number[];
  centres: number[];
  /** For each piece, the part its pull plays: 0 and 1 the two blocks' (one
   * the other's opposite); 2 + n the n-th piece pull the user set
   * (matrix-pins.ts); -1 a further pull Matrix chose. */
  roles: number[];
  /** Piece labels near the surface: (state << 4) | piece, 255 for none; x fastest. (Not in an answer that is
   * `packed`.) */
  grid?: Uint8Array;
  /** Beside each label, what the display draws the border between pieces from (EDGE_*; 0 away from borders); and
   * after those, cell for cell again, the piece across that border (255: none). Twice the grid's length. (Not
   * in an answer that is `packed`.) */
  edge?: Uint8Array;
  /** `grid` and `edge` packed against the answer's `cells` (matrix-labels.ts), in their place: as the worker
   * sends them and the page keeps them. Written out whole they are the same bytes. */
  packed?: PackedLabels;
  counts: MatrixCounts;
  areas: MatrixArea[];
  /** Each piece as seen along its pull. */
  shapes: MatrixShape[];
  /** The pieces checked as solids (check B, first version), where the request asked for it (`solids`). */
  removal?: Removal;
  /** Where the seam faces between the pieces would stand, and their draft (step 1 of docs/matrix-seams.md), where the request asked for it (`seams`). */
  seams?: Seams;
  /** Each of the answer's points (`MatrixResult.patches`) by its piece, as the pieces are numbered here, where the
   * request asked for it (`patches`). */
  body?: Uint8Array;
  /** The wall of the pieces as shells (step 2 of docs/matrix-blocks.md), where the request asked for it (`walls`):
   * only on the arrangement checked as solids. */
  walls?: MatrixWalls;
};

/** A piece seen along its pull (matrix-pins.ts, acrossPull): its width and
 * height across the pull, its depth along it (how far it must be drawn to
 * come clear of itself), the lowest draft in degrees of the surface it
 * releases (NaN if it releases none), the share of its surface at low draft
 * (under the comfortable three degrees) and the share it does not release. */
export type MatrixShape = { across: [number, number]; depth: number; draft: number; low: number; held: number };

export type MatrixResult = {
  pass: 'rough' | 'fine';
  /** A lighter mesh was used: the verdicts are rough. */
  rough: boolean;
  /** The first is two blocks; the rest the best found for larger budgets. */
  arrangements: MatrixArrangement[];
  /** For each budget from 2 to 12 (indexed by budget), the arrangement shown. */
  byBudget: number[];
  /** Whether the two blocks' parting is one the user set. */
  parted: boolean;
  /** The budget shown first: the smallest whose arrangement leaves nothing trapped; with paint that no budget
   * holds free of traps, the one that holds the paint and traps least; or null (nothing within 12). */
  fewest: number | null;
  /** Where the labels' cells are (all arrangements share them). */
  origin: [number, number, number];
  cell: number;
  dims: [number, number, number];
  /** In an answer whose labels are packed (MatrixHelp.packed): the cells that carry a label, in order (x fastest).
   * All arrangements share them. */
  cells?: Int32Array;
  /** With `seams`: how far the seam faces reach from the form, in the scene's units (the plaster wall: 25 mm unless asked otherwise). */
  seamWall?: number;
  /** With `seams`: the millimetre the seams were sized by, in the scene's units (for the joggle's sizes). */
  seamUnit?: number;
  /** With `patches`: the surface's points the check looked at, position and unit outward normal, six floats
   * each (all arrangements share them: each has their pieces as its `body`). */
  patches?: Float32Array;
  /** The form's longest side (the brush is sized by it). */
  extent: number;
  /** The seams the user drew, as the check took them: each a line of points on the surface (flat xyz, lifted a
   * little off it to be drawn), broken where no surface was near. */
  seams: number[][];
  /** The user's paint and seams that no longer lie on the form (as after an edit that moved it from under them):
   * which strokes and which seams, by their place in the pins, and how many of each the check was given. A stroke
   * or a seam is adrift when more than half of it has no surface near. */
  adrift: { paint: number[]; seams: number[]; of: [number, number] };
  /** The user's pulls that follow their paint and were chosen again by this check: which (its place among the
   * user's pulls) and the direction chosen. The page keeps it as that pull's direction. */
  pulled: { pin: number; direction: [number, number, number] }[];
  points: number;
  /** What the check was done to: tolerance and point spacing in scene units. */
  tolerance: number;
  spacing: number;
  /** The overlap the check lets pass (tolerated; deeper is trapped), in scene units: 0.3 mm unless asked
   * otherwise. The display's own ray along a pull holds to the same (sdf-raymarch.ts matrixHeld). Absent from
   * an answer made before it was carried. */
  allowance?: number;
  /** Set on a fine pass done at Detail: Fine (MatrixRequest.detail); absent at Normal and on a rough pass. */
  detail?: 'fine';
  /** With `make` (MatrixRequest.make): the kept solids, or why none were made. */
  made?: MatrixMade;
  ms: number;
  /** Milliseconds by step (the classifier's own under `classify.`), and the triangles of the mesh checked. */
  timings: Record<string, number>;
  triangles: number;
  /** Helper workers that took part of the pass (0: this worker alone). */
  helpers: number;
};

/** How much coarser than the preview mesh a rough pass's mesh is. Twice
 * halves a rough pass (0.50 to 0.22 s for a ball with two holes: a quarter
 * of the triangles to mesh, to build the search tree over and to cast
 * against) and finds the same pieces; its looser fit shows as a larger
 * "checked to", which the fine pass then tightens. Scenes of several
 * separate or thin shapes gain most: each is meshed at its own fineness
 * (six thin slabs: two million triangles and 5.0 s, against 1.8 s). Three
 * times was no quicker: more close calls to settle. */
const ROUGH_COARSER = 2;

/** A pass of more points than this is shared with the worker's helpers. (A fine pass always is, at either
 * Detail; a rough one's few thousand are done sooner alone.) */
const SPREAD_POINTS = 6000;

/** How many point spacings the form's diagonal is, for a fine pass at Normal; and how many times finer the
 * spacing is at Detail: Fine (twice: about four times the points, and four times the work of the check). */
const FINE_SPACINGS = 130, FINER = 2;
/** The display's grid of labels: the most cells a side at Normal (it reads its labels once a pixel), and the
 * most cells in all. Each cell is three bytes in the display's texture (its label, and two for the border), so
 * eight million cells are 24 million bytes there, and as many again for each arrangement the answer carries.
 * A grid that would be larger has its cells coarsened until it fits. (The spacing is a share of the form's
 * diagonal, so a fine pass has at most 134 cells a side at Normal and 264 at Fine, and at most 3.7 million
 * cells, a cube's: the limits are there for a caller with other spacings.) */
const GRID_SIDE = 160, GRID_CELLS = 8_000_000;
/** While the pieces are found (matrix-pieces.ts, in steps), the job pauses once this many milliseconds have gone
 * by since it last did, to hear whether it is still wanted: an edit made meanwhile then waits tens of
 * milliseconds for the worker, not the half second and more that the pieces take at Detail: Fine. (By the clock
 * and not at every step: there are hundreds of steps, most of them a millisecond's work, and a pause at each
 * would cost more than it gave. A check takes a few dozen pauses at most for it, well under a millisecond each.) */
const PIECES_SLICE_MS = 25;

/** The id of the one buffer a Matrix job returns (its `matrix`). */
export const MATRIX_RESULT = 'matrix';
const NONE = 255;

/** The form's mesh in the world, from a meshing job's buffers (six floats a
 * vertex, indexed, in each object's own space). */
function worldTriangles(objects: SDFDescriptor[], buffers: { id: string; vertices: Float32Array; index: Uint16Array | Uint32Array | null }[]): Float32Array {
  const byId = new Map(objects.map(object => [object.id, object.matrix]));
  let count = 0;
  for (const buffer of buffers) count += buffer.index ? buffer.index.length : buffer.vertices.length / 6;
  const out = new Float32Array(count * 3);
  let at = 0;
  for (const buffer of buffers) {
    const m = byId.get(buffer.id);
    if (!m) continue;
    const corners = buffer.index ? buffer.index.length : buffer.vertices.length / 6;
    for (let k = 0; k < corners; k++) {
      const v = (buffer.index ? buffer.index[k] : k) * 6, x = buffer.vertices[v], y = buffer.vertices[v + 1], z = buffer.vertices[v + 2];
      out[at++] = m[0] * x + m[4] * y + m[8] * z + m[12];
      out[at++] = m[1] * x + m[5] * y + m[9] * z + m[13];
      out[at++] = m[2] * x + m[6] * y + m[10] * z + m[14];
    }
  }
  return out.subarray(0, at);
}

/** The field's largest slope between nearby points near the mesh, with a
 * margin: a Lipschitz bound measured, at least 1. */
async function measuredSlope(field: (p: Float32Array) => Float32Array | Promise<Float32Array>, triangles: Float32Array, size: number): Promise<number> {
  let seed = 11; const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const pairs = 4000, a = new Float32Array(pairs * 6), step = size / 400, reach = size / 25;
  for (let k = 0; k < pairs; k++) {
    const t = Math.floor(random() * triangles.length / 9) * 9, d = [random() - .5, random() - .5, random() - .5], l = Math.hypot(d[0], d[1], d[2]) || 1;
    for (let i = 0; i < 3; i++) {
      a[k * 6 + i] = triangles[t + i] + (random() - .5) * reach;
      a[k * 6 + 3 + i] = a[k * 6 + i] + d[i] / l * step;
    }
  }
  const values = await field(a);
  let most = 0;
  for (let k = 0; k < pairs; k++) most = Math.max(most, Math.abs(values[k * 2] - values[k * 2 + 1]) / step);
  return Math.max(1, most * 1.2);
}

/** What the worker's helpers do for a Matrix job (sdf-worker.ts): `mesh`
 * meshes the form on them, as the worker meshes any job; `spread` shares
 * the rays and the overlaps (matrix-release.ts MatrixSpread). */
export type MatrixHelp = { /** Told how far Make blocks has gone: pieces made of all. */ progress?: (done: number, total: number) => void; mesh?: (job: SDFJob) => SDFBuffer[] | Promise<SDFBuffer[]>; spread?: MatrixSpread | null;
  /** The labels answered packed (matrix-labels.ts: `cells` once, and each arrangement's `packed`, with no `grid`
   * or `edge`). The worker asks for it: the page keeps every arrangement while Matrix is on, and whole they are
   * three bytes for every cell of the grid, each. */
  packed?: boolean };

/** Runs a Matrix job: `job.matrix` says which pass. `current` is false once
 * the job is no longer wanted. With `help`, the worker's helpers share the
 * work: the same result, sooner. */
export async function executeMatrixJob(wasm: SDFWasm, kernel: VolumeCPU | undefined, job: SDFJob & { matrix: MatrixRequest },
  current: () => boolean = () => true, help: MatrixHelp = {}): Promise<MatrixResult> {
  const started = performance.now(), request = job.matrix, rough = request.pass === 'rough';
  // Milliseconds by step (MatrixResult.timings).
  const timings: Record<string, number> = {};
  let lapped = started;
  const lap = (step: string) => { const now = performance.now(); timings[step] = (timings[step] ?? 0) + now - lapped; lapped = now; };
  const volume = needsVolumeCPU(job);
  if (volume && !kernel) throw new Error('Matrix: converted meshes need the volume kernel');
  // The mesh: for a rough pass the coarsest Detail (the preview mesh) at cells
  // twice as coarse again, as a drag is meshed; for a fine one the form's own.
  const meshJob: SDFJob = { objects: job.objects, indexed: true, quality: rough ? 'preview' : 'export',
    settings: rough ? { ...job.settings, resolution: 1 } : job.settings, ...(rough ? { interactive: ROUGH_COARSER } : {}) };
  const buffers = help.mesh ? await help.mesh(meshJob)
    : volume ? executeVolumeJob(wasm as unknown as VolumeMesherWasm, kernel!, meshJob) : executeSDFJob(wasm, meshJob);
  const triangles = worldTriangles(job.objects, buffers);
  if (!triangles.length) throw new Error('Matrix: the form has no surface');
  lap('mesh');
  // The field, as an export meshes it: converted meshes from their own grids.
  const fieldJob: SDFJob = { objects: job.objects, indexed: false, quality: 'export', settings: job.settings };
  const primitive = volume ? null : descriptorField(wasm, job.objects);
  // (Bent and converted shapes prepared once for the whole pass: each of the classifier's many calls then costs only its points.)
  const bent = primitive ? null : volumeFieldEvaluator(wasm as unknown as VolumeMesherWasm, kernel!, fieldJob);
  const field = primitive ?? ((points: Float32Array) => bent!(points, 0));
  let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < triangles.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], triangles[i + k]); hi[k] = Math.max(hi[k], triangles[i + k]); }
  const size = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  // Converted meshes' grids are distances within their band only.
  let reach = Infinity;
  for (const object of job.objects) if (object.volume) {
    const m = object.matrix, scale = Math.cbrt(Math.abs(m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5])));
    const settings = object.volume.settings;
    reach = Math.min(reach, settings.bandVoxels * (settings.exportVoxelSize || settings.voxelSize) * scale);
  }
  const blend = Math.max(0, ...job.objects.map(object => Number(object.parameters?.blend) || 0));
  const form: ReleaseForm = { triangles, field, lipschitz: await measuredSlope(field, triangles, size), reach, underestimate: blend / 4 };
  lap('field');
  const mm = request.millimetre > 0 ? request.millimetre : size / 200;
  // (Detail: Fine halves a fine pass's spacing. Everything measured in spacings below follows it: the reach of
  // neighbours, seams, paint and areas, the smallest piece in points, the grid's cells. The rough pass stays.)
  const finer = !rough && request.detail === 'fine';
  const spacing = rough ? size / 45 : finer ? size / (FINE_SPACINGS * FINER) : size / FINE_SPACINGS;
  // The pulls tested: the even spread and the square views, and any the user
  // has turned (the parting direction with its opposite, and piece pulls).
  const pins = normalizePins(request.pins), even = pullSet(rough ? 1 : 2), added: number[] = [];
  const indexOf = (d: number[]) => {
    const all = even.pulls.length / 3 + added.length / 3;
    for (let j = 0; j < all; j++) {
      const at = j < even.pulls.length / 3 ? even.pulls.subarray(j * 3, j * 3 + 3) : added.slice((j - even.pulls.length / 3) * 3, (j - even.pulls.length / 3) * 3 + 3);
      // (As near as a pull kept in single precision can be told from its own direction.)
      if (at[0] * d[0] + at[1] * d[1] + at[2] * d[2] > 1 - 1e-6) return j;
    }
    added.push(...d);
    return all;
  };
  const parting = pins.parting ? [indexOf(pins.parting), indexOf(pins.parting.map(v => -v))] as [number, number] : null;
  const piecePins = pins.pieces.map(pin => indexOf(pin.direction));
  /** How many of the pulls are Matrix's own to test (the even spread); the rest were added for what the user set. */
  const tested = even.pulls.length / 3;
  const pulls = new Float32Array(even.pulls.length + added.length), opposite = new Int32Array(pulls.length / 3).fill(-1);
  pulls.set(even.pulls); pulls.set(added, even.pulls.length); opposite.set(even.opposite);

  const matrixWasm = wasm as unknown as MatrixWasm;
  const tolerance = (request.tolerance ?? .05) * mm, allowance = (request.allowance ?? .3) * mm;
  // (The cells in which the mesh is compared with the field are a matter of the mesh, which is the same at
  // either Detail: they stay Normal's size at Fine, where halving them would ask the field eight times as often.)
  const options = { pulls, spacing, tolerance, allowance, doubtStep: (finer ? size / FINE_SPACINGS : spacing) * 2, current, chunk: 512, overlapMost: size / 5 };
  const check = () => { if (!current()) throw new Superseded(); };
  // The helpers share a pass with enough points to deal out; each is handed the prepared mesh once.
  const prepared = await prepareRelease(matrixWasm, form, { ...options, errorSamples: rough ? 6000 : 30000, share: false });
  lap('prepare');
  // The helpers share a pass with points enough to be worth handing them the
  // mesh (a rough pass's few thousand are done sooner here): each takes a
  // copy of it and its search tree, saved now from the module that holds it.
  let spread: MatrixShare | null = null;
  try {
    if (help.spread && help.spread.count > 0 && prepared.points.length / 6 > SPREAD_POINTS) {
      spread = help.spread.open({ mesh: savedMesh(matrixWasm), area: prepared.area, doubt: prepared.doubt }, pulls, releaseParams(prepared));
      lap('share');
    }
    return await arrange(spread);
  } finally {
    // The mesh was held for the overlaps: let go on the helpers and here.
    try { spread?.close(); } finally { matrixWasm.nv_matrix_release(); }
  }

  async function arrange(spread: MatrixShare | null): Promise<MatrixResult> {
    // (Each point's state over all pulls is not needed: the arrangements are judged below.)
    const release = await classifyPrepared(matrixWasm, prepared, field, { ...options, spread, states: false, keep: true }, true);
    lap('classify');
    // Two blocks: the parting the user set, or the best pair found.
    // (Not a pair that takes a pull of the user's for one of its two: that pull is a piece of theirs, and where two
    // pairs are about as good, as on a ball, a quick check and a fine one could otherwise choose differently and
    // hand the user's piece, and its paint, to a block.)
    // (Only where the other pair is about as good: a pull the user set along the form's true parting must not swing
    // the two blocks to a much worse pair.)
    const freely = parting ? null : twoBlocks(release, opposite), apart = freely && piecePins.some(pull => freely.pair.includes(pull)) ? twoBlocks(release, opposite, piecePins) : null;
    const pair = parting ?? (apart && apart.blocked + apart.unresolved <= (freely!.blocked + freely!.unresolved) * 1.25 + 1e-9 * (freely!.released + 1) ? apart : freely)?.pair;
    if (!pair) throw new Error('Matrix: no pair of opposite pulls');
    const [a, b] = pair, count = release.range[1] - release.range[0], pullCount = pulls.length / 3;
    const surface = release.points.subarray(0, count * 6);
    // The user's paint: for each point of the surface the piece it was painted onto, by the part that piece plays
    // (0 and 1 the two blocks, 2 + n the user's n-th pull), or -1. The later stroke where two overlap.
    const painted = paintedBy(pins.paint, surface, spacing, role => role < 2 ? !!parting : role - 2 < piecePins.length);
    // Drawn seams: the pairs of points they part.
    const seamed = seamCuts(pins.seams, surface, spacing * 2);
    // (Before the pieces are found: the two blocks, the paint and the seams have taken a moment at Detail: Fine.)
    await pause(); check();
    /** The two blocks, and the best found for each budget, with the user's pulls as given (an index into the pulls
     * for each of the user's pieces). Paused now and then on the way (PIECES_SLICE_MS): what it finds is the same. */
    const propose = async (pinPulls: number[]) => {
      // Two blocks: each point to the half that releases it (the more facing
      // one if both do); one neither releases to the half whose verdict is
      // unresolved, if either is, or else to the more facing.
      const piece = new Uint8Array(count);
      const facing = (i: number, j: number) => release.points[i * 6 + 3] * pulls[j * 3] + release.points[i * 6 + 4] * pulls[j * 3 + 1] + release.points[i * 6 + 5] * pulls[j * 3 + 2];
      for (let i = 0; i < count; i++) {
        const ca = release.codes[i * pullCount + a], cb = release.codes[i * pullCount + b];
        const ra = ca === PULL.clear || ca === PULL.lowDraft, rb = cb === PULL.clear || cb === PULL.lowDraft;
        const towardA = facing(i, a) >= facing(i, b);
        if (ra || rb) piece[i] = ra && (!rb || towardA) ? 0 : 1;
        else if (ca === PULL.unresolved || cb === PULL.unresolved) piece[i] = ca === PULL.unresolved ? 0 : 1;
        else piece[i] = towardA ? 0 : 1;
      }
      // Painted surface: each point under a stroke takes the pull of the stroke's piece.
      const forced = painted && Int32Array.from(painted, role => role < 0 ? -1 : role === 0 ? a : role === 1 ? b : pinPulls[role - 2] ?? -1);
      if (forced) for (let i = 0; i < count; i++) { if (forced[i] === a) piece[i] = 0; else if (forced[i] === b) piece[i] = 1; }
      // (Paint for a further piece is paint the two blocks do not hold.)
      // (Two blocks are two pieces whatever seam is drawn: a seam within a block is one they do not hold.)
      let unreleased = 0, lowDraft = 0, broken = 0;
      for (let i = 0; i < count; i++) {
        const code = release.codes[i * pullCount + (piece[i] ? b : a)];
        if (code === PULL.lowDraft) lowDraft++; else if (code !== PULL.clear) unreleased++;
        if (forced && forced[i] >= 0 && forced[i] !== (piece[i] ? b : a)) broken++;
      }
      if (seamed) for (let n = 0; n < seamed.cut.length; n += 2) if (piece[seamed.cut[n]] === piece[seamed.cut[n + 1]]) broken++;
      const halves: Arrangement = { piece, pulls: [a, b], unreleased, lowDraft, broken };

      // More pieces, for each budget up to twelve, only where two blocks leave
      // something: never worse than a smaller budget's, unless it holds more of
      // the user's paint (which is held whatever it costs).
      const chosen: Arrangement[] = new Array(MOST_PIECES + 1).fill(halves);
      if (unreleased || pinPulls.length || seamed?.cut.length) {
        // The smallest workable piece: about 15 mm square (a setting to come, from the plaster wall).
        const smallest = Math.max(4, Math.ceil(225 * mm * mm / release.pointArea));
        // (A pull begun by a stroke of the brush, Shift held, was set nowhere but on its paint: its piece is the
        // paint. A piece of Matrix's own taken up, to be painted onto or turned, has its piece where it stood.)
        const daubed = pins.pieces.map((_, n) => !!painted && painted.includes(2 + n));
        const steps = arrangePiecesSteps({ points: release.points.subarray(0, count * 6), codes: release.codes, pulls, reach: spacing * 2, pair: [a, b], smallest, pinned: pinPulls, anchors: pins.pieces.map((pin, n) => pin.begun && daubed[n] ? null : pin.anchor),
          ...(forced ? { forced } : {}), ...(seamed?.cut.length ? { cut: seamed.cut } : {}),
          // (The tidying's surroundings as wide on the form at Fine as at Normal: twice the steps between points half as far apart.)
          surround: finer ? SURROUND * FINER : SURROUND });
        let step = steps.next();
        for (let paused = performance.now(); !step.done; step = steps.next()) {
          if (performance.now() - paused < PIECES_SLICE_MS) continue;
          await pause(); check();
          paused = performance.now();
        }
        const found = step.value;
        for (const arrangement of found) if (arrangement) ownPulls(arrangement, pinPulls);
        for (let budget = 3; budget <= MOST_PIECES; budget++) {
          const next = found[budget], previous = chosen[budget - 1];
          chosen[budget] = next && (next.broken < previous.broken || (next.broken === previous.broken && (next.unreleased < previous.unreleased
            || (next.unreleased === previous.unreleased && next.pulls.length <= previous.pulls.length && next.lowDraft < previous.lowDraft)))) ? next : previous;
        }
      }
      return { chosen, forced };
    };
    /** A piece of Matrix's own must not wear a pull that only the user's turning brought to the table: it would turn
     * with the user's arrow at every check, though it is not the user's piece. It takes instead, of the pulls
     * Matrix tests of itself, the one that releases the most of it. (Once for each arrangement.) */
    const own = new Set<Arrangement>();
    const ownPulls = (arrangement: Arrangement, pinPulls: number[]) => {
      if (own.has(arrangement) || !pinPulls.some(pull => pull >= tested)) return;
      own.add(arrangement);
      const roles = pieceRoles(arrangement, pinPulls), k = arrangement.pulls.length;
      const stray = roles.map((role, q) => role === -1 && arrangement.pulls[q] >= tested);
      if (!stray.some(Boolean)) return;
      const members: number[][] = Array.from({ length: k }, () => []);
      for (let i = 0; i < count; i++) if (stray[arrangement.piece[i]]) members[arrangement.piece[i]].push(i);
      for (let q = 0; q < k; q++) {
        if (!stray[q]) continue;
        let best = -1, most = -1;
        for (let pull = 0; pull < tested; pull++) {
          let free = 0;
          for (const i of members[q]) { const code = release.codes[i * pullCount + pull]; if (code === PULL.clear) free += 2; else if (code === PULL.lowDraft) free++; }
          if (free > most) { most = free; best = pull; }
        }
        if (best >= 0) arrangement.pulls[q] = best;
      }
      let unreleased = 0, lowDraft = 0;
      for (let i = 0; i < count; i++) {
        const code = release.codes[i * pullCount + arrangement.pulls[arrangement.piece[i]]];
        if (code === PULL.lowDraft) lowDraft++; else if (code !== PULL.clear) unreleased++;
      }
      arrangement.unreleased = unreleased; arrangement.lowDraft = lowDraft;
    };
    /** The part each piece of an arrangement plays (MatrixArrangement.roles): 0 and 1 the two blocks; 2 + n the
     * piece of the user's n-th pull; -1 Matrix's own. A pull of the user's belongs to one piece, not to every patch
     * that shares its direction: the pieces its paint lies on (a piece painted for two takes the one with more),
     * and the piece of that direction that stands where the pull was set. So two pieces Matrix gave one direction
     * stay two, each to be turned or painted on its own. */
    const pieceRoles = (arrangement: Arrangement, pinPulls: number[]): number[] => {
      const k = arrangement.pulls.length, roles: number[] = arrangement.pulls.map(pull => pull === a ? 0 : pull === b ? 1 : -1), users = pins.pieces.length;
      if (!users) return roles;
      const sizes = new Int32Array(k), paint = new Int32Array(k * users), near = new Float64Array(k * users).fill(Infinity);
      for (let i = 0; i < count; i++) {
        const q = arrangement.piece[i], o = i * 6;
        sizes[q]++;
        if (painted && painted[i] >= 2) paint[q * users + painted[i] - 2]++;
        // (How near each piece comes to where each pull of its direction was set.)
        for (let n = 0; n < users; n++) {
          if (pinPulls[n] !== arrangement.pulls[q]) continue;
          const at = pins.pieces[n].anchor, d = (surface[o] - at[0]) ** 2 + (surface[o + 1] - at[1]) ** 2 + (surface[o + 2] - at[2]) ** 2;
          if (d < near[q * users + n]) near[q * users + n] = d;
        }
      }
      const has = new Uint8Array(users);
      for (let q = 0; q < k; q++) {
        if (roles[q] !== -1) continue;
        let best = -1;
        for (let n = 0; n < users; n++) if (pinPulls[n] === arrangement.pulls[q] && paint[q * users + n] > (best < 0 ? 0 : paint[q * users + best])) best = n;
        if (best >= 0) { roles[q] = 2 + best; has[best] = 1; }
      }
      // Where the pull was set: the piece of its direction that comes nearest to that place (by its nearest point:
      // the middle of a hollow piece is not on it). First each pull's own, if one comes near where it was set,
      // whether or not paint elsewhere is the pull's already (a stroke apart from the piece must not cost the pull
      // the piece it was set on); then a pull still without a piece takes the nearest of its direction wherever it
      // is (a pull turned a long way has its piece elsewhere on the form).
      const nearest = (n: number, within: number) => {
        let found = -1, least = within;
        for (let q = 0; q < k; q++) {
          if (roles[q] !== -1 || arrangement.pulls[q] !== pinPulls[n] || !sizes[q]) continue;
          if (near[q * users + n] < least) { least = near[q * users + n]; found = q; }
        }
        if (found >= 0) { roles[found] = 2 + n; has[n] |= 2; }
      };
      for (let n = 0; n < users; n++) {
        // (A pull whose painted piece stands where it was set has its piece: it takes no unpainted neighbour of its
        // direction as well.)
        let home = false;
        if (has[n]) for (let q = 0; q < k && !home; q++) home = roles[q] === 2 + n && near[q * users + n] <= (size * .15) ** 2
          // (Unless an unpainted piece of its direction stands nearer still: that is the piece it was set on.)
          && !roles.some((role, o) => role === -1 && arrangement.pulls[o] === pinPulls[n] && sizes[o] > 0 && near[o * users + n] < near[q * users + n]);
        if (!home) nearest(n, (size * .15) ** 2);
      }
      for (let n = 0; n < users; n++) if (!has[n]) nearest(n, Infinity);
      return roles;
    };
    let pinPulls = piecePins, { chosen } = await propose(pinPulls);
    // A pull that follows its paint (one taken up by painting, until its arrow is turned by hand): chosen again for
    // what its piece now holds. Of all the pulls tested (never one of the two blocks': a piece stays a piece), the
    // one that releases the most of the painted surface, provided it still releases what the piece had without
    // the paint (paint must not cost the piece its own surface: what no pull can add is left, and shows as paint
    // that asks too much), and only for a clear gain, so the pull does not waver from one check to the next. The
    // pieces are then proposed again with it, and the page is told (it keeps the pull, so the next check starts
    // from there).
    const pulled: { pin: number; direction: [number, number, number] }[] = [];
    if (pins.pieces.some(pin => pin.follows)) {
      const top = chosen[MOST_PIECES], roles = pieceRoles(top, pinPulls), next = pinPulls.slice();
      // (Clear counts two, low draft one.)
      const worth = (i: number, pull: number) => { const code = release.codes[i * pullCount + pull]; return code === PULL.clear ? 2 : code === PULL.lowDraft ? 1 : 0; };
      pins.pieces.forEach((pin, n) => {
        if (!pin.follows) return;
        const own: number[] = [], paint: number[] = [];
        for (let i = 0; i < count; i++) if (roles[top.piece[i]] === 2 + n) (painted && painted[i] === 2 + n ? paint : own).push(i);
        // (A piece with no paint, asked for its best pull, as the Best pull button does: the pull that releases
        // the most of all it holds.)
        if (!paint.length) { for (const i of own) paint.push(i); own.length = 0; }
        if (!paint.length) return;
        const score = (list: number[], pull: number) => { let total = 0; for (const i of list) total += worth(i, pull); return total; };
        const kept = score(own, pinPulls[n]), now = score(paint, pinPulls[n]);
        // (A clear gain: a fiftieth of the piece, counted as clear surface. And no loss to speak of: a hundredth of what it had.)
        const gain = Math.max(2, (own.length + paint.length) * 2 / 50), least = kept - Math.max(0, Math.floor(kept / 100));
        let best = pinPulls[n], most = now + gain - 1;
        for (let pull = 0; pull < pullCount; pull++) {
          if (pull === a || pull === b || pull === pinPulls[n]) continue;
          const free = score(paint, pull);
          if (free > most && score(own, pull) >= least) { most = free; best = pull; }
        }
        next[n] = best;
      });
      if (next.some((pull, n) => pull !== pinPulls[n])) {
        next.forEach((pull, n) => { if (pull !== pinPulls[n]) pulled.push({ pin: n, direction: [pulls[pull * 3], pulls[pull * 3 + 1], pulls[pull * 3 + 2]] }); });
        pinPulls = next; ({ chosen } = await propose(pinPulls));
      }
    }
    lap('pieces');
    // (An edit made meanwhile is heard here, as it was while the pieces were found, and between the arrangements
    // judged below, rather than at the check's end.)
    await pause(); check();

    // Each arrangement judged: its points' states, overlaps where its pulls
    // do not release them (each point and pull measured once), its areas and labels.
    const measured = new Map<number, number>(), frame = nearestGrid(release.points.subarray(0, count * 6), spacing, lo, hi, finer ? GRID_SIDE * FINER : GRID_SIDE);
    const distinct = [...new Set(chosen.slice(2))];
    // (The grid alone takes a sixth of a second at Detail: Fine.)
    await pause(); check();
    // The overlaps they need, each point and pull once, measured together (with the helpers' help).
    const need: { point: number; pull: number }[] = [];
    for (const arrangement of distinct) for (let i = 0; i < count; i++) {
      const pull = arrangement.pulls[arrangement.piece[i]], code = release.codes[i * pullCount + pull];
      if (code === PULL.clear || code === PULL.lowDraft || code === PULL.unresolved || measured.has(i * pullCount + pull)) continue;
      measured.set(i * pullCount + pull, NaN); need.push({ point: i, pull });
    }
    if (need.length) {
      const values = await overlapsHeld(matrixWasm, prepared, need, pulls, 16, size / 5, spread, check);
      need.forEach(({ point, pull }, n) => measured.set(point * pullCount + pull, values[n]));
    }
    lap('overlaps');
    /** With `solids` or `seams`: each judged arrangement's points by piece, as its pieces are numbered. */
    const bodies = new Map<MatrixArrangement, Uint8Array>();
    const judged: MatrixArrangement[] = [];
    for (const arrangement of distinct) {
      const shown = judge(arrangement);
      // (Packed at once where asked, so the whole grids of only one arrangement are held at a time.)
      if (help.packed) { shown.packed = packLabels(frame.cells, shown.grid!, shown.edge!); delete shown.grid; delete shown.edge; }
      judged.push(shown); await pause(); check();
    }
    lap('judge');
    /** A pull of the user's is one piece, in however many parts its paint has put it: the parts that play one
     * pull's part are given one number (one colour, one arrow, one line). `lead`: for each piece, the part its
     * arrow stands on (the largest), or null where nothing was in parts. */
    function united(found: Arrangement): { arrangement: Arrangement; roles: number[]; lead: Int32Array | null } {
      const given = pieceRoles(found, pinPulls), parts = found.pulls.length, to = new Int32Array(parts), first = new Map<string, number>();
      const sizes = new Int32Array(parts), daubed = new Int32Array(parts);
      for (let i = 0; i < count; i++) { const q = found.piece[i]; sizes[q]++; if (painted && painted[i] >= 0 && painted[i] === given[q]) daubed[q]++; }
      // (A block's parts too, where they are painted for it: the block's largest piece and every piece mostly
      // painted for the block. Pieces of a block that a seam divides, unpainted, stay apart.)
      const main = [-1, -1];
      for (let q = 0; q < parts; q++) if ((given[q] === 0 || given[q] === 1) && (main[given[q]] < 0 || sizes[q] > sizes[main[given[q]]])) main[given[q]] = q;
      const key = (q: number, byPull: boolean) => byPull ? `p${found.pulls[q]}` : given[q] >= 2 ? `r${given[q]}` : given[q] >= 0 && (q === main[given[q]] || daubed[q] * 2 > sizes[q]) ? `r${given[q]}` : '';
      let unitedPulls: number[] = [], roles: number[] = [], joined = false;
      // (If that still leaves more pieces than there are numbers and colours for, as with dabs for two pulls of one
      // direction: every piece of one pull is one.)
      for (const byPull of [false, true]) {
        unitedPulls = []; roles = []; joined = false; first.clear();
        for (let q = 0; q < parts; q++) {
          const name = key(q, byPull), at = name ? first.get(name) : undefined;
          if (at !== undefined) { to[q] = at; joined = true; continue; }
          to[q] = unitedPulls.length;
          if (name) first.set(name, unitedPulls.length);
          unitedPulls.push(found.pulls[q]); roles.push(given[q]);
        }
        if (unitedPulls.length <= MOST_PIECES) break;
      }
      if (!joined) return { arrangement: found, roles: given, lead: null };
      const lead = new Int32Array(unitedPulls.length).fill(-1);
      for (let q = 0; q < parts; q++) if (lead[to[q]] < 0 || sizes[q] > sizes[lead[to[q]]]) lead[to[q]] = q;
      return { arrangement: { ...found, piece: Uint8Array.from(found.piece.subarray(0, count), q => to[q]), pulls: unitedPulls }, roles, lead };
    }
    function judge(found: Arrangement): MatrixArrangement {
      const { arrangement, roles, lead } = united(found);
      const state = new Uint8Array(count), overlap = new Float32Array(count);
      const k = arrangement.pulls.length, centres = new Array<number>(k * 3).fill(0), sizes = new Array<number>(k).fill(0), stood = new Array<number>(k).fill(0);
      for (let i = 0; i < count; i++) {
        const pull = arrangement.pulls[arrangement.piece[i]], code = release.codes[i * pullCount + pull];
        if (code === PULL.clear) state[i] = STATE.clear;
        else if (code === PULL.lowDraft) state[i] = STATE.lowDraft;
        else if (code === PULL.unresolved) { state[i] = STATE.unresolved; overlap[i] = NaN; }
        const q = arrangement.piece[i]; sizes[q]++;
        // (A piece's place, where its arrow stands: the middle of its largest part.)
        if (lead && found.piece[i] !== lead[q]) continue;
        stood[q]++;
        for (let c = 0; c < 3; c++) centres[q * 3 + c] += release.points[i * 6 + c];
      }
      const counts: MatrixCounts = { clear: 0, lowDraft: 0, tolerated: 0, trapped: 0, unresolved: 0 };
      for (let i = 0; i < count; i++) {
        if (!state[i]) {
          const v = measured.get(i * pullCount + arrangement.pulls[arrangement.piece[i]])!;
          overlap[i] = v;
          state[i] = v + release.meshError <= allowance ? STATE.tolerated : v - release.meshError > allowance ? STATE.trapped : STATE.unresolved;
        }
        const s = state[i];
        if (s === STATE.clear) counts.clear++; else if (s === STATE.lowDraft) counts.lowDraft++;
        else if (s === STATE.tolerated) counts.tolerated++; else if (s === STATE.trapped) counts.trapped++; else counts.unresolved++;
      }
      // Each piece seen along its pull: its extent across and along it, its lowest draft, what it holds back.
      // (Right, up and the pull itself, nine numbers a piece; no array made for a point.)
      const frames = new Float64Array(k * 9);
      arrangement.pulls.forEach((p, q) => { const d = [...pulls.subarray(p * 3, p * 3 + 3)], across = acrossPull(d); frames.set([...across.right, ...across.up, ...d], q * 9); });
      const lo = new Float64Array(k * 3).fill(Infinity), hi = new Float64Array(k * 3).fill(-Infinity), steepest = new Float64Array(k).fill(Infinity);
      const kept = new Float64Array(k), shallow = new Float64Array(k), points = release.points;
      for (let i = 0; i < count; i++) {
        const q = arrangement.piece[i], f = q * 9, e = q * 3, o = i * 6, x = points[o], y = points[o + 1], z = points[o + 2];
        const right = x * frames[f] + y * frames[f + 1] + z * frames[f + 2], up = x * frames[f + 3] + y * frames[f + 4] + z * frames[f + 5];
        const along = x * frames[f + 6] + y * frames[f + 7] + z * frames[f + 8];
        if (right < lo[e]) lo[e] = right; if (right > hi[e]) hi[e] = right;
        if (up < lo[e + 1]) lo[e + 1] = up; if (up > hi[e + 1]) hi[e + 1] = up;
        if (along < lo[e + 2]) lo[e + 2] = along; if (along > hi[e + 2]) hi[e + 2] = along;
        const s = state[i];
        if (s === STATE.clear || s === STATE.lowDraft) {
          const facing = points[o + 3] * frames[f + 6] + points[o + 4] * frames[f + 7] + points[o + 5] * frames[f + 8];
          if (facing < steepest[q]) steepest[q] = facing;
          if (s === STATE.lowDraft) shallow[q]++;
        } else kept[q]++;
      }
      const shapes: MatrixShape[] = Array.from({ length: k }, (_, q) => sizes[q] ? {
        across: [hi[q * 3] - lo[q * 3], hi[q * 3 + 1] - lo[q * 3 + 1]], depth: hi[q * 3 + 2] - lo[q * 3 + 2],
        // (No draft to speak of where nothing of the piece releases.)
        draft: steepest[q] === Infinity ? NaN : Math.asin(Math.max(-1, Math.min(1, steepest[q]))) * 180 / Math.PI,
        low: shallow[q] / sizes[q], held: kept[q] / sizes[q],
      } : { across: [0, 0], depth: 0, draft: NaN, low: 0, held: 0 });
      // Paint its piece's pull cannot release: shown a harsh red (the display's own state; the counts above and
      // the areas keep the true one). So painting past what a pull can draw is seen at once, where it happens.
      let drawn = state;
      if (painted) for (let i = 0; i < count; i++) {
        if (painted[i] < 0 || painted[i] !== roles[arrangement.piece[i]]) continue;
        // (Trapped; or turned from its pull by too little for the mesh to measure, which the check leaves unresolved:
        // paint the pull cannot draw all the same, as the display's own band shows it during the stroke.)
        if (state[i] !== STATE.trapped) {
          if (state[i] !== STATE.unresolved) continue;
          const p = arrangement.pulls[arrangement.piece[i]] * 3, o = i * 6 + 3;
          if (release.points[o] * pulls[p] + release.points[o + 1] * pulls[p + 1] + release.points[o + 2] * pulls[p + 2] >= 0) continue;
        }
        if (drawn === state) drawn = state.slice();
        drawn[i] = OVERPAINTED;
      }
      const shown: MatrixArrangement = { pieces: k, pulls: arrangement.pulls.flatMap(p => [...pulls.subarray(p * 3, p * 3 + 3)]), roles, shapes,
        centres: centres.map((v, n) => v / Math.max(1, stood[Math.floor(n / 3)])),
        ...labelsOn(frame, release.points, arrangement.piece, drawn), counts, areas: groupAreas(release.points, state, overlap, spacing * 2.5) };
      if (request.solids === true || request.seams === true || request.patches === true) bodies.set(shown, arrangement.piece);
      return shown;
    }
    // Judged, a larger budget is still never worse than a smaller one: by
    // the paint held first, then trapped points (what the line counts), then
    // all not released.
    const index = chosen.map(arrangement => distinct.indexOf(arrangement));
    const notReleased = (n: number) => judged[n].counts.trapped + judged[n].counts.tolerated + judged[n].counts.unresolved;
    for (let budget = 3; budget <= MOST_PIECES; budget++) {
      const here = index[budget], below = index[budget - 1];
      const more = distinct[here].broken - distinct[below].broken;
      if (more > 0 || (!more && (judged[here].counts.trapped > judged[below].counts.trapped
        || (judged[here].counts.trapped === judged[below].counts.trapped && notReleased(here) > notReleased(below))))) index[budget] = below;
    }
    // Only the arrangements some budget shows are sent.
    const used = [...new Set(index.slice(2))].sort((p, q) => p - q), arrangements = used.map(n => judged[n]);
    const byBudget = index.map((n, budget) => budget < 2 ? -1 : used.indexOf(n));
    /** The smallest budget that leaves nothing trapped (the slider's start), of those that hold as much of the
     * user's paint and seams as any does: fewer pieces that give some of it up are not the answer. */
    let fewest: number | null = null;
    const held = Math.min(...index.slice(2).map(n => distinct[n].broken));
    for (let budget = 2; budget <= MOST_PIECES && fewest === null; budget++) if (distinct[index[budget]].broken === held && !arrangements[byBudget[budget]].counts.trapped) fewest = budget;
    // None of those is free of traps. With paint, the paint stands: of the budgets that hold as much of it as any,
    // the one that traps least (the fewest pieces of those), and what its pull cannot release is shown for what
    // it is, paint that asks too much. Without paint (seams only): the fewest pieces free of traps, though they
    // give some of what was drawn up.
    if (fewest === null && pins.paint?.length) {
      let least = Infinity;
      for (let budget = 2; budget <= MOST_PIECES; budget++) {
        if (distinct[index[budget]].broken !== held) continue;
        const trapped = arrangements[byBudget[budget]].counts.trapped;
        if (trapped < least) { least = trapped; fewest = budget; }
      }
    }
    for (let budget = 2; budget <= MOST_PIECES && fewest === null; budget++) if (!arrangements[byBudget[budget]].counts.trapped) fewest = budget;
    // The seams, only where asked: of every arrangement answered (the slider shows any of them without a new
    // check). The points' neighbours are found once for them all. On a fine pass only: a rough pass's points
    // stand too far apart to say which way a border runs.
    /** The surface's points as the seams are found from them: made once, for the tick's seams and for check B's. */
    let beside: ReturnType<typeof seamSurface> | null = null;
    const wall = request.wall! > 0 && request.wall! < Infinity ? request.wall! : 25;
    const sized = (value: unknown, guess: number) => typeof value === 'number' && value >= 0 && value < Infinity ? value : guess;
    const joggle: Joggle = { land: sized(request.joggle?.land, JOGGLE.land), pitch: sized(request.joggle?.pitch, JOGGLE.pitch), height: sized(request.joggle?.height, JOGGLE.height), relief: sized(request.joggle?.relief, JOGGLE.relief) };
    /** An arrangement's seams: judged where they leave the form, out along the wall, and against the form itself
     * (a riser that runs back into the form: asked of the form's own field, a few places a fin). */
    const seamsOf = async (shown: MatrixArrangement) => {
      const found = findSeams(beside ??= seamSurface(surface, spacing), bodies.get(shown)!, shown.pulls, wall * mm);
      await seamsAgainstForm(found, wall * mm, spacing, at => field(at), form.lipschitz);
      // The joggle: which stretches of each seam have draft to spare for waves, and where each fin stands on them.
      layJoggle(found, { land: joggle.land * mm, pitch: joggle.pitch * mm, height: joggle.height * mm, relief: joggle.relief * mm }, wall * mm);
      return found;
    };
    if (request.seams === true && !rough) {
      lap('labels');
      for (const shown of arrangements) { shown.seams = await seamsOf(shown); await pause(); check(); }
      lap('seams');
    }
    // Check B, first version, only where asked: the pieces of the arrangement shown, as solids of plaster.
    // (On a fine pass only: a rough pass's points stand too far apart for a 25 mm wall, and whole pieces would be
    // missed. A wall or a budget that is no number falls back to the usual one, and never stops the job.)
    const laid: { block?: BlockFrame; back?: BackFrame; spare?: SpareLayout } = {};
    let made: MatrixMade | undefined;
    if (request.solids === true && !rough) {
      lap('labels');
      const asked = Number.isFinite(request.shown) ? request.shown! : fewest ?? MOST_PIECES;
      const budget = Math.min(MOST_PIECES, Math.max(2, Math.round(asked))), shown = arrangements[byBudget[budget]];
      // (With the seams between its pieces, whether or not the Seams tick asked for them to be shown: the check
      // parts neighbours along them. docs/matrix-seams.md, step 2.)
      const seams = shown.seams ?? await seamsOf(shown);
      lap('partings');
      await pause(); check();
      shown.removal = await checkRemoval({ points: surface, piece: bodies.get(shown)!, pulls: shown.pulls, wall: wall * mm, spacing, seams,
        field, cast: formCast(matrixWasm, prepared, field, check), trapped: shown.counts.trapped, current });
      lap('removal');
      // The wall, as a shell on each piece, only where asked (the Wall tick, with the Explode slider off its rest):
      // docs/matrix-blocks.md, step 2. Of this arrangement alone, with the seams the check used.
      if (request.walls === true && request.patches === true) {
        await pause(); check();
        shown.walls = await buildWalls({ points: surface, piece: bodies.get(shown)!, pieces: shown.pieces, spacing, wall: wall * mm, least: WALL_LEAST_MM * mm, unit: mm,
          removal: shown.removal, seams, joggle: { land: joggle.land * mm, pitch: joggle.pitch * mm, height: joggle.height * mm, relief: joggle.relief * mm },
          colours: Array.from({ length: shown.pieces }, (_, k) => linearColour(MATRIX_PALETTE[k % MATRIX_PALETTE.length])), breathe: async () => { await pause(); check(); },
          // (The mother mould over the backs, only where asked: docs/matrix-mother.md, step 1.)
          ...(request.mother === true ? { mother: true, ...(typeof request.motherScale === 'number' && Number.isFinite(request.motherScale) && request.motherScale > 0 ? { motherScale: request.motherScale } : {}) } : {}),
          // (The pour opening's spare, only with the Mother tick: with the mother mould, or for Make blocks.)
          ...(request.spare === true ? { spare: true } : {}),
          // (Two pieces: chamfered blocks, and the check of the solid pieces run on their outsides: step 3. The
          // arrangement's own answer is left as it was; the blocks' answer goes with the wall.)
          ...(shown.pieces === 2 ? { blocks: { pulls: shown.pulls, cast: formCast(matrixWasm, prepared, field, check) } } : {}),
          // (Three pieces or more: backs with buttons for a mother mould, and the check run on the real pieces with
          // them: step 4. Likewise carried apart from the arrangement's own answer.)
          // (The buttons' sizes within their ranges, and never deeper than a quarter of their width, here as on the page.)
          ...(shown.pieces >= 3 ? { backs: { pulls: shown.pulls, cast: formCast(matrixWasm, prepared, field, check), buttons: buttonSizes(request.buttons) } } : {}),
          ...(request.make === true ? { laidOut: (layout: { block?: BlockFrame; back?: BackFrame; spare?: SpareLayout }) => { Object.assign(laid, layout); } } : {}) });
        lap('walls');
        // Make blocks, only where asked: every piece slides off (none stuck, none waiting behind), and the blocks or
        // the backs were laid out. Then each piece a closed solid (matrix-make.ts).
        if (request.make === true) {
          const walls = shown.walls!, stays = walls.shells.findIndex(shell => !shell);
          made = !laid.block && !laid.back ? { refused: walls.blocks && !walls.blocks.made ? 'the two pieces are shells, not blocks' : walls.backs && !walls.backs.made ? 'the form is too large for backs' : 'no blocks or backs to make' }
            : stays >= 0 ? { refused: `piece ${stays + 1} stays on the form` }
            : await makeSolids({ mesher: wasm as unknown as SampleMesher, field: points => field(points), points: surface, piece: bodies.get(shown)!, pieces: shown.pieces, ...laid, why: walls.why, lugs: request.lugs === true,
              // (The pour opening's spare carved in only with the Mother tick, as the lugs: docs/matrix-mother.md, step 3.)
              spare: laid.spare,
              detail: finer ? 'fine' : 'normal', breathe: async () => { await pause(); check(); }, progress: help.progress,
              // (Each piece finished on a helper where there are any, side by side.)
              ...(help.spread?.solid && help.spread.count > 0 ? { finish: help.spread.solid.bind(help.spread) } : {}) });
          // The mother mould's halves kept with the pieces with backs, only where asked with the Mother tick
          // (docs/matrix-mother.md, step 5): each section a solid of its own, from the halves just built over these backs.
          if (request.mother === true && laid.back && 'solids' in made) made.mother = await motherSolids(walls.mother, async () => { await pause(); check(); });
          lap('make');
        }
      }
    }
    // The exploded view's patches, only where asked: every arrangement's points by piece, and the points themselves
    // (copies: the check's own are not given away).
    const patched = request.patches === true && !rough;
    if (patched) for (const shown of arrangements) shown.body = bodies.get(shown)!.slice(0, count);
    return { pass: request.pass, rough: rough || release.rough, arrangements, byBudget, fewest, parted: !!parting, ...(patched ? { patches: surface.slice() } : {}),
      seams: seamed?.lines ?? [], pulled, ...(made ? { made } : {}),
      adrift: { paint: adriftPaint(pins.paint, release.points.subarray(0, count * 6), spacing), seams: seamed?.adrift ?? [], of: [pins.paint?.length ?? 0, pins.seams?.length ?? 0] },
      origin: frame.origin, cell: frame.cell, dims: frame.dims, ...(help.packed ? { cells: frame.cells } : {}), extent: Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]), points: count, tolerance: release.tolerance, spacing, allowance, ...(finer ? { detail: 'fine' as const } : {}), ...(request.seams === true && !rough ? { seamWall: wall * mm, seamUnit: mm } : {}), ms: performance.now() - started,
      timings: { ...timings, ...Object.fromEntries(Object.entries(release.timings).map(([step, ms]) => [`classify.${step}`, ms])) }, triangles: prepared.triangles,
      helpers: spread?.answered() ?? 0 };
  }
}

/** The pairs of surface points a drawn seam parts (flat, two indices a pair),
 * and the seams as taken: each stepped through at half a reach and set on
 * the surface (on the plane of the nearest point), so a line drawn quickly
 * across a curve still lies on it; broken where no surface is near. A pair is parted when
 * the two points are neighbours (within `reach`, facing the same way as the
 * surface there) on either side of a stretch of the line. */
export function seamCuts(seams: MatrixSeam[] | undefined, points: Float32Array, reach: number): { cut: Int32Array; lines: number[][]; adrift: number[] } | null {
  if (!seams?.length) return null;
  const count = points.length / 6, cells = new Map<number, number[]>();
  const key = (x: number, y: number, z: number) => ((x * 73856093) ^ (y * 19349663) ^ (z * 83492791)) | 0;
  for (let i = 0; i < count; i++) {
    const h = key(Math.floor(points[i * 6] / reach), Math.floor(points[i * 6 + 1] / reach), Math.floor(points[i * 6 + 2] / reach));
    let list = cells.get(h); if (!list) cells.set(h, list = []);
    list.push(i);
  }
  /** The points within a distance of a place. (Two cells can share a list, rarely: a point may then come twice.) */
  const around = (x: number, y: number, z: number, radius: number, each: (i: number, d2: number) => void) => {
    const x0 = Math.floor((x - radius) / reach), x1 = Math.floor((x + radius) / reach), y0 = Math.floor((y - radius) / reach), y1 = Math.floor((y + radius) / reach);
    const z0 = Math.floor((z - radius) / reach), z1 = Math.floor((z + radius) / reach), r2 = radius * radius;
    for (let cz = z0; cz <= z1; cz++) for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) {
      const list = cells.get(key(cx, cy, cz));
      if (!list) continue;
      for (let e = 0; e < list.length; e++) {
        const i = list[e];
        const dx = points[i * 6] - x, dy = points[i * 6 + 1] - y, dz = points[i * 6 + 2] - z, d2 = dx * dx + dy * dy + dz * dz;
        if (d2 <= r2) each(i, d2);
      }
    }
  };
  const cut: number[] = [], parted = new Set<number>(), lines: number[][] = [], adrift: number[] = [];
  /** One stretch of a seam, from one of its places on the surface (position and normal, six numbers) to the next: the pairs across it. */
  const part = (line: number[], a: number, b: number) => {
    const t = [line[b] - line[a], line[b + 1] - line[a + 1], line[b + 2] - line[a + 2]], length = Math.hypot(t[0], t[1], t[2]);
    if (!(length > 0)) return;
    t[0] /= length; t[1] /= length; t[2] /= length;
    // The surface's normal there, and the direction across the seam on the surface.
    const n = [line[a + 3] + line[b + 3], line[a + 4] + line[b + 4], line[a + 5] + line[b + 5]], nl = Math.hypot(n[0], n[1], n[2]);
    if (!(nl > 1e-6)) return;
    n[0] /= nl; n[1] /= nl; n[2] /= nl;
    const m = [n[1] * t[2] - n[2] * t[1], n[2] * t[0] - n[0] * t[2], n[0] * t[1] - n[1] * t[0]];
    // The points beside the stretch: which side each is on, and how far along it stands.
    const beside: number[] = [], side: number[] = [], along: number[] = [];
    around((line[a] + line[b]) / 2, (line[a + 1] + line[b + 1]) / 2, (line[a + 2] + line[b + 2]) / 2, length / 2 + reach, i => {
      const o = i * 6;
      // (As the neighbours are told: not the far side of a thin wall, but round a sharp edge, yes.)
      if (points[o + 3] * n[0] + points[o + 4] * n[1] + points[o + 5] * n[2] < -.3) return;
      const d = [points[o] - line[a], points[o + 1] - line[a + 1], points[o + 2] - line[a + 2]];
      if (Math.abs(d[0] * n[0] + d[1] * n[1] + d[2] * n[2]) > reach * 1.5) return;
      const s = d[0] * m[0] + d[1] * m[1] + d[2] * m[2];
      // (A point on the line itself is on the first side.)
      beside.push(i); side.push(Math.abs(s) < reach * 1e-5 ? 0 : s); along.push((d[0] * t[0] + d[1] * t[1] + d[2] * t[2]) / length);
    });
    // (A quarter of a reach past each end, so no pair slips through where two stretches meet at an angle.)
    const slack = reach * .25 / length, reach2 = reach * reach;
    for (let p = 0; p < beside.length; p++) for (let q = p + 1; q < beside.length; q++) {
      if ((side[p] >= 0) === (side[q] >= 0)) continue;
      const i = beside[p], j = beside[q], dx = points[i * 6] - points[j * 6], dy = points[i * 6 + 1] - points[j * 6 + 1], dz = points[i * 6 + 2] - points[j * 6 + 2];
      if (dx * dx + dy * dy + dz * dz > reach2) continue;
      const where = along[p] + side[p] / (side[p] - side[q]) * (along[q] - along[p]);
      if (where < -slack || where > 1 + slack) continue;
      const pair = Math.min(i, j) * count + Math.max(i, j);
      if (parted.has(pair)) continue;
      parted.add(pair); cut.push(i, j);
    }
  };
  for (const [index, seam] of seams.entries()) {
    // (How many places of the line were looked for on the surface, and how many found it.)
    let tried = 0, found = 0;
    // The seam's places on the surface: position and normal, six numbers each.
    let line: number[] = [];
    const end = () => {
      if (line.length >= 12) {
        for (let k = 0; k + 6 < line.length; k += 6) part(line, k, k + 6);
        // (Lifted a little off the surface, along its normal, to be drawn over it.)
        const lifted: number[] = [];
        for (let k = 0; k < line.length; k += 6) lifted.push(line[k] + line[k + 3] * reach * .2, line[k + 1] + line[k + 4] * reach * .2, line[k + 2] + line[k + 5] * reach * .2);
        lines.push(lifted);
      }
      line = [];
    };
    /** Sets a place of the drawn line on the surface. False where no surface is near: the seam ends there. */
    const step = (x: number, y: number, z: number, furthest: number): boolean => {
      let nearest = -1, least = Infinity;
      // (Near first: most of a line lies on the surface. Further only where a stretch sags off a curve.)
      for (let radius = reach; nearest < 0; radius *= 2) {
        around(x, y, z, Math.min(radius, furthest), (i, d2) => { if (d2 < least) { least = d2; nearest = i; } });
        if (radius >= furthest) break;
      }
      if (nearest < 0) { end(); return false; }
      // The place set on the surface: on the plane of the nearest point (so the line stays as smooth as it was drawn).
      const o = nearest * 6, off = (x - points[o]) * points[o + 3] + (y - points[o + 1]) * points[o + 4] + (z - points[o + 2]) * points[o + 5];
      const q = [x - off * points[o + 3], y - off * points[o + 4], z - off * points[o + 5]];
      if (line.length) {
        const k = line.length - 6, gap = Math.hypot(q[0] - line[k], q[1] - line[k + 1], q[2] - line[k + 2]);
        if (gap < reach * .25) return true;
        // (A leap, as over an edge to surface far behind it: the seam is two.)
        if (gap > reach * 3) end();
      }
      line.push(q[0], q[1], q[2], points[o + 3], points[o + 4], points[o + 5]);
      return true;
    };
    const p = seam.points;
    for (let k = 0; k + 3 < p.length; k += 3) {
      const length = Math.hypot(p[k + 3] - p[k], p[k + 4] - p[k + 1], p[k + 5] - p[k + 2]), steps = Math.max(1, Math.ceil(length / (reach / 2)));
      // (A straight stretch between two points of a curved surface sags off it: looked for that much further.)
      const furthest = reach + Math.min(length / 2, reach * 6);
      // (A stretch that leaves the surface far behind, as one straight through the form, is a leap: after two
      // places with nothing near, the rest of it is not looked at, and the seam goes on from its far end.)
      let lost = 0;
      for (let n = k ? 1 : 0; n <= steps; n++) {
        tried++;
        if (lost >= 2 && n < steps) continue;
        // (A place on a stretch is no further from the surface than from the stretch's nearer end, which is on it.)
        const far = Math.min(furthest, reach + Math.min(n, steps - n) / steps * length);
        const on = step(p[k] + (p[k + 3] - p[k]) * n / steps, p[k + 1] + (p[k + 4] - p[k + 1]) * n / steps, p[k + 2] + (p[k + 5] - p[k + 2]) * n / steps, far);
        if (on) found++;
        lost = on ? 0 : lost + 1;
      }
    }
    end();
    if (found * 2 < tried) adrift.push(index);
  }
  return { cut: Int32Array.from(cut), lines, adrift };
}

/** The strokes of paint that no longer lie on the form: those of whose points fewer than half have any surface
 * within the brush's reach. (Their places in the list.) The surface is known by its sample points, a spacing
 * apart: a point of a stroke is on it if a sample lies within the reach and one spacing more, so a small brush
 * set down between samples is not taken for one in the air. */
export function adriftPaint(strokes: MatrixStroke[] | undefined, points: Float32Array, spacing: number): number[] {
  if (!strokes?.length) return [];
  const count = points.length / 6, key = (x: number, y: number, z: number) => ((x * 73856093) ^ (y * 19349663) ^ (z * 83492791)) | 0;
  // (The points in cells no smaller than the brush, a set of cells for each doubling of its reach: as for the paint itself.)
  const levels = new Map<number, { cell: number; cells: Map<number, number[]> }>();
  const cellsFor = (radius: number) => {
    const level = Math.max(1, Math.ceil(Math.log2(radius / spacing)));
    let found = levels.get(level);
    if (!found) {
      const cell = spacing * 2 ** level, cells = new Map<number, number[]>();
      for (let i = 0; i < count; i++) {
        const h = key(Math.floor(points[i * 6] / cell), Math.floor(points[i * 6 + 1] / cell), Math.floor(points[i * 6 + 2] / cell));
        let list = cells.get(h); if (!list) cells.set(h, list = []);
        list.push(i);
      }
      levels.set(level, found = { cell, cells });
    }
    return found;
  };
  const adrift: number[] = [];
  strokes.forEach((stroke, index) => {
    const r = stroke.radius + spacing, { cell, cells } = cellsFor(r), r2 = r * r, total = stroke.points.length / 3;
    let on = 0;
    for (let n = 0; n < stroke.points.length && on * 2 < total; n += 3) {
      const x = stroke.points[n], y = stroke.points[n + 1], z = stroke.points[n + 2];
      const x0 = Math.floor((x - r) / cell), x1 = Math.floor((x + r) / cell), y0 = Math.floor((y - r) / cell), y1 = Math.floor((y + r) / cell);
      const z0 = Math.floor((z - r) / cell), z1 = Math.floor((z + r) / cell);
      let near = false;
      for (let cz = z0; cz <= z1 && !near; cz++) for (let cy = y0; cy <= y1 && !near; cy++) for (let cx = x0; cx <= x1 && !near; cx++) {
        const list = cells.get(key(cx, cy, cz));
        if (!list) continue;
        for (let e = 0; e < list.length; e++) {
          const i = list[e], dx = points[i * 6] - x, dy = points[i * 6 + 1] - y, dz = points[i * 6 + 2] - z;
          if (dx * dx + dy * dy + dz * dz <= r2) { near = true; break; }
        }
      }
      if (near) on++;
    }
    if (on * 2 < total) adrift.push(index);
  });
  return adrift;
}

/** For each surface point, the piece the user's paint gives it (by the part
 * the piece plays: a stroke's role), or -1: each stroke claims the points
 * within its radius of any of its points for its piece (if `live`: the pins
 * have it), or with role -1 gives them back, and where strokes overlap the
 * later one holds. Null with no paint.
 *
 * Worked from the last stroke back, so each point is settled once and then
 * left out: paint laid over paint costs next to nothing. The points are
 * kept in cells no smaller than the brush (a set of cells for each doubling
 * of the radius), so a stroke's point looks in 27 cells at most. */
/** Two directions of surface face the same way, for the brush, when they agree at least this much (their dot
 * product): a face round a sharp edge still does; the far side of a thin part does not. */
const FACING = -.3;

export function paintedBy(strokes: MatrixStroke[] | undefined, points: Float32Array, spacing: number, live: (role: number) => boolean): Int32Array | null {
  if (!strokes?.length) return null;
  const count = points.length / 6, forced = new Int32Array(count).fill(-1), open = new Uint8Array(count).fill(1);
  let left = count;
  const key = (x: number, y: number, z: number) => ((x * 73856093) ^ (y * 19349663) ^ (z * 83492791)) | 0;
  const levels = new Map<number, { cell: number; cells: Map<number, number[]> }>();
  const cellsFor = (radius: number) => {
    const level = Math.max(1, Math.ceil(Math.log2(radius / spacing)));
    let found = levels.get(level);
    if (!found) {
      const cell = spacing * 2 ** level, cells = new Map<number, number[]>();
      for (let i = 0; i < count; i++) {
        if (!open[i]) continue;
        const h = key(Math.floor(points[i * 6] / cell), Math.floor(points[i * 6 + 1] / cell), Math.floor(points[i * 6 + 2] / cell));
        let list = cells.get(h); if (!list) cells.set(h, list = []);
        list.push(i);
      }
      levels.set(level, found = { cell, cells });
    }
    return found;
  };
  for (let s = strokes.length - 1; s >= 0 && left > 0; s--) {
    const stroke = strokes[s], pull = stroke.role < 0 ? -1 : stroke.role;
    if (stroke.role >= 0 && !live(stroke.role)) continue;
    const { cell, cells } = cellsFor(stroke.radius);
    const r = stroke.radius, r2 = r * r;
    // The brush paints a surface, not the space round it: only what faces the way the surface under the brush
    // does. So a stroke on one side of a thin part (an ear) leaves the other side alone, though it lies within the
    // brush's reach. `face`: the direction of the surface under the stroke's point, carried along the stroke.
    let face: [number, number, number] | null = null;
    const near2 = (1.5 * spacing) ** 2;
    for (let n = 0; n < stroke.points.length && left > 0; n += 3) {
      const x = stroke.points[n], y = stroke.points[n + 1], z = stroke.points[n + 2];
      const x0 = Math.floor((x - r) / cell), x1 = Math.floor((x + r) / cell), y0 = Math.floor((y - r) / cell), y1 = Math.floor((y + r) / cell);
      const z0 = Math.floor((z - r) / cell), z1 = Math.floor((z + r) / cell);
      // The surface under this point of the stroke: the nearest point of it (a stroke's point lies on the surface),
      // and, once the stroke has a direction, the nearest that faces that way (the points already painted have
      // dropped out, and the far side of a thin part must not be taken for the near one).
      {
        let found = -1, least = face ? near2 : r2;
        for (let cz = z0; cz <= z1; cz++) for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) for (const i of cells.get(key(cx, cy, cz)) ?? []) {
          if (!open[i]) continue;
          const dx = points[i * 6] - x, dy = points[i * 6 + 1] - y, dz = points[i * 6 + 2] - z, d = dx * dx + dy * dy + dz * dz;
          if (d > least) continue;
          if (face && points[i * 6 + 3] * face[0] + points[i * 6 + 4] * face[1] + points[i * 6 + 5] * face[2] < FACING) continue;
          least = d; found = i;
        }
        if (found >= 0) face = [points[found * 6 + 3], points[found * 6 + 4], points[found * 6 + 5]];
      }
      for (let cz = z0; cz <= z1; cz++) for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) {
        const list = cells.get(key(cx, cy, cz));
        if (!list?.length) continue;
        // (The points settled, here or by a later stroke, drop out of the cell.)
        let kept = 0;
        for (let e = 0; e < list.length; e++) {
          const i = list[e];
          if (!open[i]) continue;
          const dx = points[i * 6] - x, dy = points[i * 6 + 1] - y, dz = points[i * 6 + 2] - z;
          if (dx * dx + dy * dy + dz * dz <= r2 && (!face || points[i * 6 + 3] * face[0] + points[i * 6 + 4] * face[1] + points[i * 6 + 5] * face[2] >= FACING)) { forced[i] = pull; open[i] = 0; left--; }
          else list[kept++] = i;
        }
        list.length = kept;
      }
    }
  }
  return forced;
}
/** The same by the pull each stroke's piece has (`pullOf` its role; a stroke for a piece with none says nothing). */
export function paintedPulls(strokes: MatrixStroke[] | undefined, points: Float32Array, spacing: number, pullOf: (role: number) => number): Int32Array | null {
  const by = paintedBy(strokes, points, spacing, role => pullOf(role) >= 0);
  return by && Int32Array.from(by, role => role < 0 ? -1 : pullOf(role));
}

/** Groups the points not released into areas: those within `reach` of one
 * another belong together. */
export function groupAreas(points: Float32Array, state: Uint8Array, overlap: Float32Array, reach: number): MatrixArea[] {
  const loose: number[] = [];
  for (let i = 0; i < state.length; i++) if (state[i] >= STATE.tolerated) loose.push(i);
  // (Each by its place in `loose`, and kept in cells a reach wide, by a number: with a text for each cell and a
  // map for the groups, a fine check's few thousand points took five times as long, for each arrangement.)
  const parent = Int32Array.from(loose, (_, n) => n);
  const find = (n: number): number => { while (parent[n] !== n) n = parent[n] = parent[parent[n]]; return n; };
  const key = (x: number, y: number, z: number) => ((x * 73856093) ^ (y * 19349663) ^ (z * 83492791)) | 0;
  const cell = (i: number, k: number) => Math.floor(points[i * 6 + k] / reach);
  const buckets = new Map<number, number[]>();
  loose.forEach((i, n) => { const h = key(cell(i, 0), cell(i, 1), cell(i, 2)); let list = buckets.get(h); if (!list) buckets.set(h, list = []); list.push(n); });
  // (Plainly within reach or plainly out of it by the squared distance, with a margin far wider than any
  // rounding; only a pair at the very edge of the reach is measured as before. The same groups to the last point.)
  const within = reach * reach * .999999, beyond = reach * reach * 1.000001;
  loose.forEach((i, n) => {
    const x = cell(i, 0), y = cell(i, 1), z = cell(i, 2);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const list = buckets.get(key(x + dx, y + dy, z + dz));
      if (!list) continue;
      for (let e = 0; e < list.length; e++) {
        const m = list[e], j = loose[m];
        if (j <= i) continue;
        const ex = points[i * 6] - points[j * 6], ey = points[i * 6 + 1] - points[j * 6 + 1], ez = points[i * 6 + 2] - points[j * 6 + 2], squared = ex * ex + ey * ey + ez * ez;
        if (squared > beyond || (squared >= within && !(Math.hypot(ex, ey, ez) <= reach))) continue;
        parent[find(n)] = find(m);
      }
    }
  });
  const areas = new Map<number, { points: number; state: number; overlap: number; sum: number[] }>();
  for (let n = 0; n < loose.length; n++) {
    const i = loose[n], r = find(n), area = areas.get(r) ?? { points: 0, state: 0, overlap: 0, sum: [0, 0, 0] };
    area.points++;
    // Trapped over unresolved over tolerated.
    const rank = (s: number) => s === STATE.trapped ? 3 : s === STATE.unresolved ? 2 : 1;
    if (rank(state[i]) > rank(area.state || STATE.tolerated) || !area.state) area.state = state[i];
    if (Number.isFinite(overlap[i])) area.overlap = Math.max(area.overlap, overlap[i]);
    for (let k = 0; k < 3; k++) area.sum[k] += points[i * 6 + k];
    areas.set(r, area);
  }
  return [...areas.values()].map(area => ({ points: area.points, state: area.state, overlap: area.overlap,
    centre: area.sum.map(v => v / area.points) as [number, number, number] }))
    .sort((p, q) => q.points - p.points);
}

/** For each cell of a grid near the surface, the nearest point within two
 * and a half cells (-1 for none), and the list of the cells that have one.
 * At most `side` cells a side (160 unless given: the display reads its labels once a pixel; twice that at
 * Detail: Fine) and GRID_CELLS cells in all, for the memory the display's texture takes: a grid that would be
 * larger has coarser cells. */
export function nearestGrid(points: Float32Array, spacing: number, lo: number[], hi: number[], side = GRID_SIDE) {
  let cell = spacing;
  const pad = () => 2 * cell;
  const dimsFor = () => [0, 1, 2].map(k => Math.max(1, Math.ceil((hi[k] - lo[k] + 2 * pad()) / cell)));
  const fits = () => { const [w, h, d] = dimsFor(); return Math.max(w, h, d) <= side && w * h * d <= GRID_CELLS; };
  while (!fits()) cell *= 1.25;
  const dims = dimsFor() as [number, number, number], origin = [0, 1, 2].map(k => lo[k] - pad()) as [number, number, number];
  const nearest = new Int32Array(dims[0] * dims[1] * dims[2]).fill(-1), best = new Float32Array(nearest.length).fill(Infinity);
  // (A cell's centre lies up to 0.87 of a cell off the surface, and a point
  // of the surface up to about 0.7 of a spacing from the nearest point: 1.5
  // left gaps, seen as speckles. The nearest point still wins each cell.)
  const reach = 2.5 * Math.max(cell, spacing), span = Math.ceil(reach / cell), count = points.length / 6;
  // (Most of a point's cells are plainly out of reach, or plainly further than the point a cell already has:
  // those are told by the squared distance, with a margin far wider than any rounding, and only the rest are
  // measured as before. So the grid is the same to the last bit, for about an eighth of the time.)
  const [w, h, d] = dims, [ox, oy, oz] = origin, far = reach * reach * 1.000001;
  for (let i = 0; i < count; i++) {
    const px = points[i * 6], py = points[i * 6 + 1], pz = points[i * 6 + 2];
    const cx = Math.floor((px - ox) / cell), cy = Math.floor((py - oy) / cell), cz = Math.floor((pz - oz) / cell);
    const x0 = Math.max(0, cx - span), x1 = Math.min(w - 1, cx + span), y0 = Math.max(0, cy - span), y1 = Math.min(h - 1, cy + span);
    for (let z = Math.max(0, cz - span), z1 = Math.min(d - 1, cz + span); z <= z1; z++) {
      const ez = oz + (z + .5) * cell - pz, zz = ez * ez;
      if (zz > far) continue;
      for (let y = y0; y <= y1; y++) {
        const ey = oy + (y + .5) * cell - py, yz = ey * ey + zz;
        if (yz > far) continue;
        for (let x = x0, at = x0 + w * (y + h * z); x <= x1; x++, at++) {
          const ex = ox + (x + .5) * cell - px, squared = ex * ex + yz, had = best[at];
          if (squared > far || squared >= had * had * 1.000001) continue;
          const distance = Math.hypot(ex, ey, ez);
          if (distance > reach) continue;
          if (distance < had) { best[at] = distance; nearest[at] = i; }
        }
      }
    }
  }
  // The cells with a point near, in order: what the labels of each arrangement are written from.
  let labelled = 0;
  for (let at = 0; at < nearest.length; at++) if (nearest[at] >= 0) labelled++;
  const cells = new Int32Array(labelled);
  for (let at = 0, n = 0; at < nearest.length; at++) if (nearest[at] >= 0) cells[n++] = at;
  return { nearest, cells, origin, cell, dims, distance: best, spacing };
}

/** Set on the label of a cell near where two pieces meet: there the display
 * works out the border (and draws its line) from the cells round the point. */
export const BORDER = 128;
/** A state the display alone has (after STATE's own): surface painted for a piece that its pull cannot release.
 * Drawn a harsh red. The counts, the areas and the line keep the true state, trapped. */
export const OVERPAINTED = 6;
/** The byte kept beside each label for the border (see `edgesOn`): bit 0, the border here is worked out the
 * plain way; bit 1, the cell's own piece is the lower-numbered of the two that meet; the six bits above, which
 * side of the smooth border the cell's centre lies on and how far (1 to 63; 32 on the border). */
export const EDGE_PLAIN = 1, EDGE_LOW = 2;
/** How many cells round a cell are weighed for the smooth border; how far from the border (as a share, 1 = no
 * other piece in reach) a cell still has it worked out (the share changes by two fifths from one cell to the
 * next, so the border, and its line, lie within the cells nearer than about a half); and how much of a third piece
 * makes a meeting of three. */
const EDGE_REACH = 2, EDGE_NEAR = .6, EDGE_THIRD = .15;
/** How many times over the border's values are evened out along it (see `edgesOn`). */
const EDGE_EVEN = 2;

/** The grid the labels are written on (nearestGrid). */
type LabelFrame = { nearest: Int32Array; cells: Int32Array; dims: number[]; distance: Float32Array; cell: number; spacing: number };
/** What is made once for a frame, whatever the pieces: where each cell is in its `cells` (-1: not labelled);
 * whether any labelled cell has, within two cells along an axis, one whose surface faces the other way (a thin
 * wall: without one, no cell need be asked which way it faces); and how far from its nearest point a cell may
 * be and still be drawn (a point of the surface lies in it: within 0.87 of a cell of its centre, and about 0.7
 * of a spacing from the nearest point). */
const frames = new WeakMap<object, { index: Int32Array; walls: boolean; drawn: number }>();
function frameFacts(frame: LabelFrame, points: Float32Array) {
  let facts = frames.get(frame);
  if (!facts) {
    const { nearest, cells } = frame, [w, h] = frame.dims, slab = w * h, d = nearest.length / slab;
    const index = new Int32Array(nearest.length).fill(-1);
    for (let n = 0; n < cells.length; n++) index[cells[n]] = n;
    let walls = false;
    /** Whether the cell at `to` is labelled and its surface faces away from the surface whose normal is at `a`. */
    const apart = (a: number, to: number) => {
      if (index[to] < 0) return false;
      const b = nearest[to] * 6 + 3;
      return points[a] * points[b] + points[a + 1] * points[b + 1] + points[a + 2] * points[b + 2] < -.3;
    };
    for (let n = 0; n < cells.length && !walls; n++) {
      const at = cells[n], a = nearest[at] * 6 + 3, x = at % w, y = (at / w | 0) % h, z = at / slab | 0;
      for (let step = 1; step <= 2 && !walls; step++) {
        walls = (x + step < w && apart(a, at + step)) || (y + step < h && apart(a, at + step * w)) || (z + step < d && apart(a, at + step * slab));
      }
    }
    facts = { index, walls, drawn: .87 * frame.cell + .75 * frame.spacing };
    frames.set(frame, facts);
  }
  return facts;
}

/** What the display needs to draw the border between pieces as a smooth line and not along the cells' faces: a
 * byte for each cell (EDGE_*), and BORDER set in `grid` on the cells where the border is worked out.
 *
 * The labels step from cell to cell, so a border running at a slant is a staircase however the picture blends
 * between cells. Here each cell near a border weighs the cells round it (within two): the share of its own piece
 * against the other's says which side of a smooth border its centre lies on, and how far. The display reads that
 * blended between cells, and draws the border where it crosses from one side to the other. Only the drawing:
 * every label is the piece its point is in.
 *
 * Worked out the plain way instead (the display asks the eight cells round the point, as it did before): where
 * three pieces meet, beside a thin wall (cells facing the other way have no say, and must not be blended in),
 * and a first cell too deep in its piece to be near the smooth border. (The piece across the border is kept for
 * each cell too, after the border's bytes: the display reads it where the smooth border puts a point of one
 * piece's cell in the other piece.) And all round a piece that the smooth border would take more than half of (a
 * strip a cell or two wide): that piece is drawn as it is. */
function edgesOn(frame: LabelFrame, points: Float32Array, piece: Uint8Array, grid: Uint8Array, plain: boolean): Uint8Array {
  const { nearest, cells } = frame, [w, h] = frame.dims, slab = w * h, d = nearest.length / slab, total = cells.length;
  // (The bytes for the border, and after them, cell for cell, the piece across it: 255 where there is none.)
  const edge = new Uint8Array(2 * nearest.length).fill(255, nearest.length), { index, walls, drawn } = frameFacts(frame, points), now = new Uint8Array(total), sizes = new Int32Array(256);
  let mixed = false;
  // (A piece's size: its cells that can be drawn.)
  for (let n = 0; n < total; n++) { now[n] = piece[nearest[cells[n]]]; if (frame.distance[cells[n]] <= drawn) sizes[now[n]]++; if (now[n] !== now[0]) mixed = true; }
  // (Nothing to do with one piece, which is most checks' first arrangement on a plain form.)
  if (!mixed) return edge;
  const facing = (a: number, b: number) => !walls || points[a] * points[b] + points[a + 1] * points[b + 1] + points[a + 2] * points[b + 2] >= -.3;
  // The cells with another piece beside them (one of the six faces, on the same side of a wall).
  const first: number[] = [], isFirst = new Uint8Array(total);
  for (let n = 0; n < total; n++) {
    const at = cells[n], own = now[n], a = nearest[at] * 6 + 3, x = at % w, y = (at / w | 0) % h, z = at / slab | 0;
    let m: number;
    if ((x > 0 && (m = index[at - 1]) >= 0 && now[m] !== own && facing(a, nearest[at - 1] * 6 + 3))
      || (x + 1 < w && (m = index[at + 1]) >= 0 && now[m] !== own && facing(a, nearest[at + 1] * 6 + 3))
      || (y > 0 && (m = index[at - w]) >= 0 && now[m] !== own && facing(a, nearest[at - w] * 6 + 3))
      || (y + 1 < h && (m = index[at + w]) >= 0 && now[m] !== own && facing(a, nearest[at + w] * 6 + 3))
      || (z > 0 && (m = index[at - slab]) >= 0 && now[m] !== own && facing(a, nearest[at - slab] * 6 + 3))
      || (z + 1 < d && (m = index[at + slab]) >= 0 && now[m] !== own && facing(a, nearest[at + slab] * 6 + 3))) { first.push(n); isFirst[n] = 1; }
  }
  const asTheyAre = () => { edge.fill(0, 0, nearest.length); for (const n of first) { grid[cells[n]] |= BORDER; edge[cells[n]] = EDGE_PLAIN; } return edge; };
  if (plain || !first.length) return asTheyAre();
  // A cell looked at: the other piece it meets (255: none in reach), the side and distance of its centre (+1 deep
  // in the lower-numbered piece, -1 deep in the higher), and whether its border can be drawn smooth at all.
  const other = new Uint8Array(total).fill(255), side = new Float32Array(total), seen = new Uint8Array(total);
  const tally = new Float32Array(256), met = new Uint8Array(256), R = EDGE_REACH, SEEN = 1, ROUGH = 2;
  const look = (n: number) => {
    const at = cells[n], own = now[n], a = nearest[at] * 6 + 3, x = at % w, y = (at / w | 0) % h, z = at / slab | 0;
    const nx = points[a], ny = points[a + 1], nz = points[a + 2];
    let pieces = 0, wall = false;
    const x0 = Math.max(-R, -x), x1 = Math.min(R, w - 1 - x), y0 = Math.max(-R, -y), y1 = Math.min(R, h - 1 - y), z0 = Math.max(-R, -z), z1 = Math.min(R, d - 1 - z);
    for (let dz = z0; dz <= z1; dz++) for (let dy = y0; dy <= y1; dy++) {
      const row = at + w * dy + slab * dz;
      for (let dx = x0; dx <= x1; dx++) {
        const m = index[row + dx];
        if (m < 0) continue;
        if (walls) {
          const b = nearest[row + dx] * 6 + 3;
          if (nx * points[b] + ny * points[b + 1] + nz * points[b + 2] < -.3) { if (dx >= -1 && dx <= 1 && dy >= -1 && dy <= 1 && dz >= -1 && dz <= 1) wall = true; continue; }
        }
        const q = now[m];
        if (!tally[q]) met[pieces++] = q;
        tally[q]++;
      }
    }
    let best = 255, most = 0, third = 0;
    for (let v = 0; v < pieces; v++) {
      const q = met[v], weight = tally[q];
      if (q !== own) { if (weight > most || (weight === most && q < best)) { third = Math.max(third, most); most = weight; best = q; } else third = Math.max(third, weight); }
    }
    const mine = tally[own];
    for (let v = 0; v < pieces; v++) tally[met[v]] = 0;
    seen[n] = wall ? ROUGH : SEEN;
    if (best === 255) return;
    other[n] = best;
    side[n] = (own < best ? mine - most : most - mine) / (mine + most);
    if (third > EDGE_THIRD * (mine + most)) seen[n] = ROUGH;
  };
  // From the first cells outward, as far as the smooth border may run.
  const band: number[] = [], queued = isFirst.slice(), queue = first.slice();
  const round = (n: number, visit: (m: number) => void) => {
    const at = cells[n], a = nearest[at] * 6 + 3, x = at % w, y = (at / w | 0) % h, z = at / slab | 0;
    for (let dz = z > 0 ? -1 : 0; dz <= (z + 1 < d ? 1 : 0); dz++) for (let dy = y > 0 ? -1 : 0; dy <= (y + 1 < h ? 1 : 0); dy++) for (let dx = x > 0 ? -1 : 0; dx <= (x + 1 < w ? 1 : 0); dx++) {
      const to = at + dx + w * dy + slab * dz, m = index[to];
      if (m >= 0 && m !== n && facing(a, nearest[to] * 6 + 3)) visit(m);
    }
  };
  for (let head = 0; head < queue.length; head++) {
    const n = queue[head];
    if (!seen[n]) look(n);
    // (A cell too far from the surface for a point of it to lie in is never drawn: it only lends its value to
    // the cells beside it.)
    if (frame.distance[cells[n]] > drawn) { if (isFirst[n]) band.push(n); continue; }
    const near = other[n] !== 255 && Math.abs(side[n]) <= EDGE_NEAR;
    if (!near && !isFirst[n]) continue;
    band.push(n);
    if (!near) { seen[n] = ROUGH; continue; }
    round(n, m => { if (!seen[m]) look(m); if (!queued[m]) { queued[m] = 1; queue.push(m); } });
  }
  // The border evened out: each cell's value becomes the mean of its own and those of the cells round it that
  // speak of the same two pieces (a cell deep in one of the two counts as wholly that piece's), twice over. The
  // labels along a border wander by a point or so from side to side (two pulls release such surface about alike),
  // and the border drawn from them wandered with them; this draws the line through the middle of that. Only the
  // drawing: every label is still the piece its point is in.
  for (let pass = 0; pass < EDGE_EVEN; pass++) {
    const next = side.slice();
    for (const n of queue) {
      if (!seen[n] || other[n] === 255) continue;
      const low = Math.min(now[n], other[n]), high = Math.max(now[n], other[n]);
      let sum = 2 * side[n], weight = 2;
      round(n, m => {
        if (other[m] === 255) { if (now[m] === low) { sum++; weight++; } else if (now[m] === high) { sum--; weight++; } }
        else if (seen[m] && Math.min(now[m], other[m]) === low && Math.max(now[m], other[m]) === high) { sum += side[m]; weight++; }
      });
      next[n] = sum / weight;
    }
    side.set(next);
  }
  // A cell of the band is drawn smooth if every cell round it speaks of the same two pieces (the display blends
  // their values). One round it with no other piece in reach is deep in its own: it is given the pair.
  const smooth = new Uint8Array(total);
  for (const n of band) {
    if (seen[n] !== SEEN || frame.distance[cells[n]] > drawn) continue;
    let agreed = true;
    round(n, m => {
      if (!agreed) return;
      if (other[m] === 255) {
        if (now[m] !== now[n]) { agreed = false; return; }
        other[m] = other[n]; side[m] = now[m] < other[m] ? 1 : -1;
      } else if (!((now[m] === now[n] && other[m] === other[n]) || (now[m] === other[n] && other[m] === now[n]))) agreed = false;
    });
    if (agreed) smooth[n] = 1;
  }
  // Would the smooth border take most of a piece away (a strip a cell or two wide)? Then that piece's borders are
  // worked out the plain way, and it is drawn as it is.
  const lost = new Int32Array(256);
  for (const n of band) if (smooth[n] && (side[n] > 0) !== (now[n] < other[n])) lost[now[n]]++;
  for (let q = 0; q < 256; q++) if (lost[q] * 2 > sizes[q]) for (const n of band) if (now[n] === q || other[n] === q) smooth[n] = 0;
  for (let n = 0; n < total; n++) {
    if (!seen[n] || other[n] === 255) continue;
    edge[cells[n]] = (Math.max(1, Math.min(63, Math.round(side[n] * 31) + 32)) << 2) | (now[n] < other[n] ? EDGE_LOW : 0);
    edge[nearest.length + cells[n]] = other[n];
  }
  for (const n of band) { grid[cells[n]] |= BORDER; if (!smooth[n]) edge[cells[n]] |= EDGE_PLAIN; }
  return edge;
}

/** The labels, (state << 4) | piece, 255 where no point is near, with BORDER on the cells near where two pieces
 * meet; and beside them the bytes the display draws the border from (see `edgesOn`; `plain`: the plain way). */
export function labelsOn(frame: LabelFrame, points: Float32Array, piece: Uint8Array, state: Uint8Array, plain = false) {
  const { nearest, cells } = frame;
  const grid = new Uint8Array(nearest.length).fill(NONE);
  for (let n = 0; n < cells.length; n++) { const at = cells[n], i = nearest[at]; grid[at] = (state[i] << 4) | piece[i]; }
  return { grid, edge: edgesOn(frame, points, piece, grid, plain) };
}

/** A grid of labels near the surface, (state << 4) | piece (with BORDER
 * near where two pieces meet), from the nearest point within two and a half
 * cells; 255 elsewhere. And the bytes for the border beside them. */
export function labelGrid(points: Float32Array, piece: Uint8Array, state: Uint8Array, spacing: number, lo: number[], hi: number[], plain = false) {
  const frame = nearestGrid(points, spacing, lo, hi);
  return { ...labelsOn(frame, points, piece, state, plain), origin: frame.origin, cell: frame.cell, dims: frame.dims };
}
