// What the cage helper does (cage-worker.ts), kept apart from it so that the
// Node tests run it as the helper does. It starts the cage engine
// (cage-module.ts) and Esper's own geometry module, and builds a Cage's grid
// from its record: the engine's settled build (or its preview while a point is
// dragged), the true pass, and the grid in a converted mesh's form, in
// millimetres (rust/src/volume/samples.rs), with the surface the lab exports as
// its triangles, which give its distances beyond the grid's band.

import { loadCageModule, type CageLabFace, type CageLabTopology, type CageLayout, type CageModel, type CageModule, type CageScripts } from './cage-module';
import { CAGE_MERGE_TWINS, CAGE_MOST, type CageEdit, type CageEdited, type CageSlide } from './cage-tools';
import { cageMerged, cageMergedBoth, cageMergeStops, cageSlidePlan, cageTwinRails, type CageMergedLoop } from './cage-merge';
import { cageOuterFaces, cagePartKey } from './cage-parts';
import type { CageRecord } from './cage-record';
import { CAGE_MM_PER_UNIT } from './grid-shape';
import { CAGE_DETAIL_LEVELS, cageDetailOfFactor, cageGridPast, type CageGridSize } from './volume-quality';
import { createVolumeKernel, type VolumeKernel } from './volume-kernel';

/** A Cage's grid as the helper sends it to the page (its two arrays transferred, not copied). */
export interface CageBuilt {
  /** Its grid in a converted mesh's form, in millimetres, its values kept as they are. */
  grid: Uint8Array;
  /** Its surface as the lab exports it, in millimetres: nine numbers a triangle. */
  triangles: Float32Array;
  /** Its grid's spacing and band, in millimetres. */
  voxel: number;
  band: number;
  /** Its grid's nodes along x, y and z, as the engine made them: its samples are their product (Stats). */
  dims: [number, number, number];
  /**
   * How many bytes the cage helper's two memories held once it was made: the cage engine's and Esper's geometry
   * module's. Each grows to fit the largest grid made and never shrinks, so this is what the helper holds (Stats).
   */
  memory: { engine: number; geometry: number };
  /** Its surface's box, in millimetres: least x, y and z, then greatest. */
  bounds: [number, number, number, number, number, number];
  /**
   * Each control point's place on its surface, as the lab's surface cage gives it (cage/surface-cage.js), in
   * millimetres, three numbers a point in the record's order; and the way out of the form there, a unit
   * vector. Both are NaN for a point with no place on the surface (one buried where branches run together).
   */
  points: Float32Array;
  normals: Float32Array;
  /**
   * Its outer edges and faces on its surface (cage-parts.ts cageOuterEdges and cageOuterFaces, in their order), in
   * millimetres: each edge as `along` places from its lower point to its higher, three numbers each, and the way out
   * of the form at its middle; each face as its middle, and the way out there. NaN for a place the surface does not
   * have (an edge may lack some of its places and keep the rest).
   */
  parts?: { along: number; edges: Float32Array; edgeNormals: Float32Array; faces: Float32Array; faceNormals: Float32Array };
  /** Its whole outer surface, patch by patch (cage-module.ts surfaceSkin), in millimetres: what a soft selection's
   * gradient is spread over (cage-tint.ts). */
  skin?: { side: number; at: Float32Array; charts: Uint32Array; corners: Int32Array };
  /** Whether the engine that built it is the SIMD build; whether this is a drag's preview. */
  simd: boolean;
  preview: boolean;
  /**
   * The factor of the Detail it was built at (volume-quality.ts CAGE_DETAIL_LEVELS); and, where that is below the
   * level asked for, why, in words that follow "Built at Fine: " (the level asked for past the limits after a drag,
   * or failing).
   */
  factor: number;
  short?: string;
  /** Settled: its grid's size at each level for its pose, as the engine works them out (CAGE_DETAIL_LEVELS' order). */
  sizes?: CageGridSize[];
  /** Settled: the deepest value its grid keeps inside at a corner of a cell its surface crosses, in millimetres
   * (cage-module.ts kept): no thinner Shell wall is named (volume-quality.ts cageDetailHint). */
  kept?: number;
  /** The bytes the helper's two heaps held once it was made, `memory`'s two together (cage-requests.ts: a helper grown
   * too large is replaced). */
  heap?: number;
  /**
   * How long its parts took, in milliseconds: the engine's build, the true pass, the grid, the surface, the
   * control points' places, and the sizes at each level.
   */
  ms: { build: number; pass: number; grid: number; surface: number; points: number; sizes?: number };
}

/** A built grid's arrays, which the helper moves to the page rather than copying them. */
export function cageTransfers(built: CageBuilt): ArrayBuffer[] {
  const parts = built.parts ? [built.parts.edges, built.parts.edgeNormals, built.parts.faces, built.parts.faceNormals] : [], skin = built.skin ? [built.skin.at, built.skin.charts, built.skin.corners] : [];
  return [built.grid, built.triangles, built.points, built.normals, ...parts, ...skin].map(array => array.buffer as ArrayBuffer);
}

/** What the cage helper answers a request (cage-worker.ts): the grid, or the cage after an edit, or why there is none. */
export type CageReply = { id: number } & ({ type: 'built'; built: CageBuilt } | { type: 'edited'; edited: CageEdited | CageSlide } | { type: 'error'; error: string; helper?: boolean });

/**
 * The helper's answer to a request for `request.model`'s grid, from its engine (`engine`: still starting, or
 * failed). A cage the engine refuses is refused with its reason. An engine that never started (its build not
 * fetched, say) is no fault of the cage's: the answer says so (`helper`), and the page puts this helper away and
 * starts another (cage-requests.ts).
 */
export async function cageAnswer(engine: Promise<CageBuilder> | undefined,
  request: { id: number; model: CageModel; pixel?: number; factor?: number; exact?: boolean; edit?: CageEdit }): Promise<CageReply> {
  const said = (error: unknown) => error instanceof Error ? error.message : String(error);
  let builder: CageBuilder;
  try {
    if (!engine) throw new Error('The cage helper was not started.');
    builder = await engine;
  } catch (error) {
    return { id: request.id, type: 'error', error: said(error), helper: true };
  }
  try {
    if (request.edit) return { id: request.id, type: 'edited', edited: builder.edit(request.model, request.edit) };
    return { id: request.id, type: 'built', built: builder.build(request.model, request.pixel, { factor: request.factor ?? 1, ...(request.exact ? { exact: true } : {}) }) };
  } catch (error) {
    return { id: request.id, type: 'error', error: said(error) };
  }
}

export interface CageBuilder {
  readonly simd: boolean;
  /**
   * Build `model`'s grid: settled, or while a point is dragged (`pixel`, the size of a pixel at the form
   * in the lab's units: cage-module.ts, preview), at the Detail of factor `ask.factor` (1, Balanced, unless
   * given). Throws as the lab does on a cage it refuses. A settle whose grid would be past the limits at that
   * level (cageGridPast) is built at the finest level below that fits, and one that fails there at the level
   * below, saying why (`short`); with `ask.exact` (a level chosen in the Inspector) it is built at that level or
   * not at all, and the error says why.
   */
  build(model: CageModel, pixel?: number, ask?: { factor: number; exact?: boolean }): CageBuilt;
  /** `model` after a structural edit (cage-tools.ts), by the lab's own functions. Throws, in the lab's words, where it
   * refuses. `model` itself is left as it is. */
  edit(model: CageModel, edit: CageEdit): CageEdited | CageSlide;
}

/**
 * `model` after `edit`, as the lab makes it (cage/cage.js extrudeRegion, insetRegion and split), with the faces or
 * edges that are new, for the page to choose. The lab's functions change the model they are given, so they are given a
 * copy; what comes back is the model as the lab writes one to a file (JSON), which is what a Cage's record is.
 * - Extrude: the faces grow a cell each, by the depth the lab picks (its own first step, shortened where that would
 *   fold); the new caps are chosen. Where the new cell reaches a facing part of the cage, the lab joins the two
 *   (`joined`), and gives back the join's walls or nothing. Inward, a pocket, needs calls this build of the engine
 *   does not have: not offered.
 * - Inset: each face, or each island of faces, gets a border of `amount` of its width; the faces within are chosen. The
 *   form stays as it was: the lab keeps the surface from before (a frozen guide and its charts) until a point moves.
 * - Loop cut: a ring of new edges across `edge`, at `at` of the way along it, round every cell the loop passes; the new
 *   edges are chosen. The form stays, as with Inset. With a `twin`, a second ring across that one.
 * - Open: an Extrude before it has gone anywhere, for a face that is pulled (cage-handles.ts): the new cells with no
 *   depth yet, their end faces where the faces stood, chosen in the order asked; and for each point of theirs the one it
 *   left and the lab's own first step (`opened`). Nothing is joined to a facing part: the hand goes where it goes.
 * A cage past the record's limits (CAGE_MOST) is refused: the lab checks some of its edits for them, not all.
 *
 * The lab's own edits need every cell they touch sound, and Esper's drags fold cells freely. So an edit that is refused is
 * tried again with folded cells let be, and then with folds in the surface's own charts let be (cage-module.ts folding):
 * what the first try takes comes out as it always has. An Extrude tried again joins nothing to a facing part.
 *
 * A cage turned over as a whole (one side pushed right through the other) shows its form the right way out all the same
 * (cage/subdivision.js freeOrientation), but a new cell goes by its own cell's sense of out, which is then in: the form
 * would be lost. Its cells written the other way round are the same cage and the same form, and sound: that is what the
 * tools work on. Where it holds a surface from before (stored by its faces' own corners), as after an Inset, an Extrude is
 * refused. (To send the new cell the other way there was tried: pulled out it is right, and pulled in it takes the form away,
 * being the one cell that stands right.)
 */
export function editedCage(scripts: CageScripts, model: CageModel, edit: CageEdit, cage?: CageModule): CageEdited | CageSlide {
  if (edit.kind === 'slide' || edit.kind === 'merge') {
    if (!cage) throw new Error('Slide needs the cage engine.');
    try {
      const plan = cageSlidePlan(scripts, cage, model, edit.edges), others = edit.twins ? cageTwinRails(scripts, cage, model, plan, edit.twins) : [];
      if (edit.kind === 'slide') {
        const stops = cageMergeStops(model, plan.rails, others);
        return { ...plan, ...(others.length ? { rails: [...plan.rails, ...others], both: true as const } : {}), ...(stops.length ? { stops } : {}) };
      }
      const mine = new Set(plan.rails.map(rail => rail[1])), end = edit.side > 0 ? 2 : 0, met = others.find(rail => mine.has(rail[end]));
      // (Where nothing lies between the loop and its twin the two become one, half way between them.)
      if (met && !plan.rails.every(rail => rail[end] === edit.twins![rail[1]])) throw new Error(CAGE_MERGE_TWINS);
      const merge = (from: CageModel) => met ? cageMerged(scripts, from, plan.rails, edit.side, true) : others.length ? cageMergedBoth(scripts, from, plan.rails, others, edit.side) : cageMerged(scripts, from, plan.rails, edit.side);
      let merged: CageMergedLoop;
      try { merged = merge(model); } catch (strict) {
        // (A cage that no hand has moved is held to sound cells, and one that a merge would leave thin somewhere is refused:
        // tried again as one that a hand has moved, whose folds are let be.)
        if (model.freeform || trapped(strict)) throw strict;
        merged = merge({ ...model, freeform: true });
      }
      return { model: JSON.parse(JSON.stringify(merged.model)) as CageEdited['model'], part: 'edge', chosen: merged.edges, merged: true };
    } catch (error) { throw labFault(error); }
  }
  const over = turnedOver(model), stored = !!(model.detail || model.frozen);
  if (stored && (edit.kind === 'extrude' || edit.kind === 'open') && edit.faces.some(ids => ids.some(id => over[id]))) throw new Error('This cell would fold over.');
  const given = !stored && over.includes(true) ? setRight(model, over) : model;
  const attempt = (may?: 'cells' | 'charts') => may ? cage!.folding(may, () => tried(scripts, given, edit, true)) : tried(scripts, given, edit, false);
  try { return attempt(); } catch (strict) {
    if (!cage || trapped(strict) || strict instanceof ToolFault) throw strict;
    try { return attempt('cells'); } catch (error) {
      if (trapped(error) || error instanceof ToolFault) throw error;
      try { return attempt('charts'); } catch (last) {
        // (What stands in the way of the last try is what is said, but for two that speak of what is not so. Faces that do not
        // touch each other do not "turn too tightly" about a point: they are squeezed flat, as the first try had it. And nobody
        // was asked for "a positive extrusion distance": there is no room for one there.)
        const said = last instanceof Error ? last.message : '', apart = 'faces' in edit && edit.faces.every((ids, i) => edit.faces.every((others, j) => i === j || !ids.some(id => others.includes(id))));
        throw apart && said.includes('turn too tightly') || said.includes('positive extrusion distance') ? strict : last;
      }
    }
  }
}
/** Of each point of a cage, whether the block of cells it belongs to is turned over, as the lab tells it when it turns the form
 * the right way out: at every corner where one of its cells shows two faces outside, that cell's three edges stand the other
 * way round. (Not every cell does: after an Inset the one behind it shows one face, or none, and may stand as it did.) */
function turnedOver({ verts, cells }: CageModel): boolean[] {
  const outer = new Set(cageOuterFaces({ cells }).map(cagePartKey)), next = verts.map((_, id) => id), over = new Set<number>(), right = new Set<number>();
  const block = (id: number): number => { while (next[id] !== id) id = next[id]; return id; };
  for (const cell of cells) for (const id of cell) next[block(id)] = block(cell[0]);
  for (const cell of cells) for (let corner = 0; corner < 8; corner++) {
    // (The three faces at a corner: each the four corners that share one of its three bits.)
    if ([1, 2, 4].filter(bit => outer.has(cagePartKey(cell.filter((_, slot) => (slot & bit) === (corner & bit))))).length < 2) continue;
    const from = verts[cell[corner]], [u, v, w] = [1, 2, 4].map(bit => verts[cell[corner ^ bit]].map((value, axis) => (corner & bit ? -1 : 1) * (value - from[axis])));
    const turn = u[0] * (v[1] * w[2] - v[2] * w[1]) - u[1] * (v[0] * w[2] - v[2] * w[0]) + u[2] * (v[0] * w[1] - v[1] * w[0]);
    (turn < 0 ? over : right).add(block(cell[0]));
  }
  return verts.map((_, id) => over.has(block(id)) && !right.has(block(id)));
}
/** `model` with the cells that are turned over (`over`, by their points) written the other way round: corners 0 and 1 change
 * places, 2 and 3, 4 and 5, 6 and 7, and with them the places that a lab file's local widths have within those cells. */
function setRight(model: CageModel, over: readonly boolean[]): CageModel {
  const turned = model.cells.map(cell => over[cell[0]]), { widths } = (model.junctions ?? {}) as NonNullable<CageRecord['junctions']>;
  return { ...model, cells: model.cells.map((cell, i) => turned[i] ? cell.map((_, corner) => cell[corner ^ 1]) : cell),
    ...(widths ? { junctions: { ...model.junctions as CageRecord['junctions'], widths: widths.map(rule => ({ ...rule, uvw: rule.uvw.map(([u, v, w], i) => [turned[rule.cells[i]] ? 1 - u : u, v, w]) as typeof rule.uvw })) } } : {}) };
}
/** One try of an edit that adds cells (editedCage), on a copy of `model`; `again`: after a refusal, with folds let be. */
function tried({ Cage }: CageScripts, model: CageModel, edit: Exclude<CageEdit, { kind: 'slide' | 'merge' }>, again: boolean): CageEdited {
  const had = model.verts.length;
  let next: CageModel, top: CageLabTopology;
  try { next = Cage.checkpoint(model); top = Cage.topology(next) as CageLabTopology; } catch (error) { throw labFault(error); }
  // (A cage that has taken a fold is one whose folds are let be from then on, as a drag's is: else the engine, which has
  // to make its form, refuses the cell that the edit was let make.)
  if (again || edit.kind === 'open') next.freeform = true;
  const faces = (list: number[][], doing: string): CageLabFace[] => list.map(ids => {
    const face = top.all.get(Cage.key(ids));
    if (!face || face.count !== 1) throw new Error(`Choose faces of the cage's outside to ${doing}.`);
    return { ci: face.ci, fi: face.fi, ids: face.ids };
  });
  let part: CageEdited['part'], chosen: number[][], joined = false, opened: CageEdited['opened'];
  try {
    if (edit.kind === 'open' || edit.kind === 'extrude' && again) {
      const { caps, distance, frame } = Cage.beginExtrusion(next, faces(edit.faces, 'extrude'));
      part = 'face'; chosen = caps.map(face => [...face.ids]);
      if (edit.kind === 'open') {
        opened = frame.corners.map(({ source, cap, dir }) => ({ source, cap, step: dir.map(value => value * distance) as [number, number, number] }));
        next.verts = next.verts.slice(); for (const { source, cap } of opened) next.verts[cap] = [...next.verts[source]];
      }
    } else if (edit.kind === 'extrude') {
      part = 'face'; chosen = Cage.extrudeRegion(next, faces(edit.faces, 'extrude')).map(face => [...face.ids]);
      // (Where the new cell reaches a facing part of the cage, the lab joins the two: what it gives back is then the
      // join's walls, of points the cage had, or nothing.)
      joined = !chosen.length || chosen.some(ids => ids.some(id => id < had));
    } else if (edit.kind === 'inset') { part = 'face'; chosen = Cage.insetRegion(next, faces(edit.faces, 'inset'), edit.amount).map(face => [...face.ids]); }
    else {
      const cut = (edge: readonly number[]) => Cage.split(next, { ids: [...edge] }, edit.at), first = cut(edit.edge), outer = () => (Cage.topology(next) as CageLabTopology).edges;
      // (The twin's ring, if the first did not go round through it: its edge is then in two already. Only the first
      // ring is given back: where the second crosses it, by the points of both.)
      const { twin } = edit, second = twin && outer().some(({ ids }) => ids.every(id => twin.includes(id))) ? cut(twin) : Infinity;
      part = 'edge';
      chosen = outer().filter(({ ids }) => ids.every(id => id >= first) && ids.some(id => id < second)).map(({ ids }) => [...ids]);
    }
  } catch (error) { throw labFault(error); }
  if (next.cells.length > CAGE_MOST.cells || next.verts.length > CAGE_MOST.verts) {
    throw new Error(`This would take the cage past ${CAGE_MOST.cells} cells or ${CAGE_MOST.verts} points, the most a cage holds.`);
  }
  return { model: JSON.parse(JSON.stringify(next)) as CageEdited['model'], part, chosen, ...(joined ? { joined: true as const } : {}), ...(opened ? { opened } : {}) };
}
/** What the lab threw, as it is said: its own refusal as it worded it; a fault of the code itself (a TypeError and the
 * like, which is no refusal) in a line that says so. */
function labFault(error: unknown): unknown {
  const name = (error as { name?: unknown } | null)?.name;
  if (name !== 'TypeError' && name !== 'RangeError' && name !== 'ReferenceError') return error;
  return new ToolFault(`The tool failed inside the cage's own code, and nothing was changed (${(error as Error).message}).`);
}
/** A fault of the code itself, which no second try would mend. */
class ToolFault extends Error {}

/** A grid's size in millimetres, from the engine's layout. */
const sizeOf = (layout: CageLayout): CageGridSize => ({ dims: layout.dims, step: layout.spacing * CAGE_MM_PER_UNIT });
/** A level's name, from its factor. */
const labelOf = (factor: number) => cageDetailOfFactor(factor)?.label ?? `a Detail ${factor.toFixed(2)} times Balanced's`;
/** An engine that stopped part way (its build ran out of memory, say): it cannot be trusted after. */
const trapped = (error: unknown) => error instanceof WebAssembly.RuntimeError;
/** Why a build failed, in plain words: an engine that stopped part way is said so, not by its trap's name. */
const failed = (error: unknown) => trapped(error) ? 'the cage engine stopped part way, perhaps for want of memory'
  : error instanceof Error ? error.message : String(error);
/** Esper's geometry module stopped part way as it made a Cage's grid in a converted mesh's form (made): its own trap,
 * not the cage engine's. */
class GeometryStopped extends Error {
  constructor() { super('Esper\'s geometry module stopped part way, perhaps for want of memory'); }
}

/**
 * The control points' places, in millimetres, and the way out at each: the field's slope there, measured across
 * half a grid step either way (`step`, in the lab's units).
 */
function places(surface: ([number, number, number] | null)[], field: (x: number, y: number, z: number) => number, step: number) {
  const points = new Float32Array(3 * surface.length).fill(NaN), normals = new Float32Array(3 * surface.length).fill(NaN);
  const d = step / 2;
  surface.forEach((point, id) => {
    if (!point) return;
    const [x, y, z] = point;
    const slope = [field(x + d, y, z) - field(x - d, y, z), field(x, y + d, z) - field(x, y - d, z), field(x, y, z + d) - field(x, y, z - d)];
    const length = Math.hypot(...slope);
    for (let axis = 0; axis < 3; axis++) {
      points[3 * id + axis] = point[axis] * CAGE_MM_PER_UNIT;
      normals[3 * id + axis] = length > 0 ? slope[axis] / length : 0;
    }
  });
  return { points, normals };
}

/**
 * Start the helper's work: the cage engine from its builds (the SIMD one where this WebAssembly takes it),
 * with a fresh set of the lab's scripts, and Esper's geometry module from its bytes. Either stopping part way (a
 * trap, as when it runs out of memory) is replaced by a fresh copy of itself, and only that one: the other goes on.
 */
export async function createCageBuilder(builds: { simd?: BufferSource; plain?: BufferSource }, geometry: Uint8Array | ArrayBuffer,
  scripts: CageScripts, load: (builds: { simd?: BufferSource; plain?: BufferSource }, scripts: CageScripts) => Promise<CageModule> = loadCageModule,
): Promise<CageBuilder> {
  let cage = await load(builds, scripts);
  // (Compiled once, so that a fresh copy is made at once where one stops part way, as the page's other helpers make
  // theirs after a trap: chunk-worker.ts, sdf-worker.ts.)
  const geometryModule = await WebAssembly.instantiate(geometry instanceof Uint8Array ? geometry.slice().buffer : geometry, {});
  let kernel = geometryModule.instance.exports as unknown as VolumeKernel, nano = createVolumeKernel(kernel);
  /** Runs `step`. Where the engine, or Esper's geometry module, stops part way it cannot be trusted after: a fresh one
   * takes its place before anything else is built, and the error says which stopped, in plain words. */
  function guarded<T>(step: () => T): T {
    try { return step(); } catch (error) {
      if (error instanceof GeometryStopped) {
        kernel = new WebAssembly.Instance(geometryModule.module, {}).exports as unknown as VolumeKernel;
        nano = createVolumeKernel(kernel);
        throw new Error(error.message);
      }
      if (!trapped(error)) throw error;
      cage = cage.restart();
      throw new Error(failed(error));
    }
  }
  /** The grid the engine has just been asked for (`make`: a settle or a preview, which says which it made, and at
   * what factor), its true pass, its grid in a converted mesh's form, its surface and its points' places; settled, its
   * sizes at every level. */
  function made(make: () => { preview: boolean; factor: number }, settled: boolean): CageBuilt {
    const start = performance.now();
    const { preview, factor } = make();
    const built = performance.now();
    const sampled = cage.trueGrid();
    const passed = performance.now();
    const origin = [0, 1, 2].map(axis => sampled.frame[axis] + sampled.origin[axis]) as [number, number, number];
    let grid: Uint8Array;
    try { grid = nano.gridFromSamples(sampled.values, sampled.dims, origin, sampled.spacing, CAGE_MM_PER_UNIT); } catch (error) {
      throw trapped(error) ? new GeometryStopped() : error;
    }
    const gridded = performance.now();
    const triangles = cage.surface();
    const bounds: CageBuilt['bounds'] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = 0; i < triangles.length; i++) {
      // (Its box from the corners as kept, in single precision.)
      triangles[i] *= CAGE_MM_PER_UNIT;
      const value = triangles[i], axis = i % 3;
      if (value < bounds[axis]) bounds[axis] = value;
      if (value > bounds[axis + 3]) bounds[axis + 3] = value;
    }
    const surfaced = performance.now();
    // (After the grid and its surface, which they leave as they were.)
    const { points, normals } = places(cage.surfacePoints(), cage.field, sampled.spacing);
    // Its outer edges and faces, where the surface has them (cage-parts.ts, in its order): each edge as `along`
    // places, lower point first, with the way out at its middle; each face as its middle and the way out there.
    const laid = cage.surfaceParts(), along = laid.edges.find(Boolean)?.length ?? 0;
    const edges = new Float32Array(3 * along * laid.edges.length).fill(NaN);
    laid.edges.forEach((edge, e) => edge?.forEach((at, i) => { if (at) for (let axis = 0; axis < 3; axis++) edges[3 * (along * e + i) + axis] = at[axis] * CAGE_MM_PER_UNIT; }));
    const middles = places(laid.edges.map(edge => edge ? edge[along >> 1] : null), cage.field, sampled.spacing);
    const faces = places(laid.faces, cage.field, sampled.spacing);
    const parts = { along, edges, edgeNormals: middles.normals, faces: faces.points, faceNormals: faces.normals };
    const skin = cage.surfaceSkin();
    for (let i = 0; i < skin.at.length; i++) skin.at[i] *= CAGE_MM_PER_UNIT;
    const band = new DataView(grid.buffer, grid.byteOffset, grid.byteLength).getFloat32(24, true);
    const placed = performance.now();
    // (Settled, its sizes at every level for this pose, for the Inspector's refusals and export note.)
    const sizes = settled ? CAGE_DETAIL_LEVELS.map(level => sizeOf(cage.layout(level.factor))) : undefined;
    // (What the helper's two memories hold now, the engine's and Esper's geometry module's: Stats says it, and a helper
    // grown too large is replaced, cage-requests.ts.)
    const memory = { engine: cage.heap, geometry: kernel.memory.buffer.byteLength };
    return { grid, triangles, points, normals, parts, skin, voxel: sampled.spacing * CAGE_MM_PER_UNIT, band, dims: sampled.dims, bounds, simd: cage.simd, preview,
      factor, ...(sizes ? { sizes, kept: (cage.kept ?? 0) * CAGE_MM_PER_UNIT } : {}),
      memory, heap: memory.engine + memory.geometry,
      ms: { build: built - start, pass: passed - built, grid: gridded - passed, surface: surfaced - gridded, points: placed - surfaced,
        ...(sizes ? { sizes: performance.now() - placed } : {}) } };
  }
  return {
    get simd() { return cage.simd; },
    edit: (model, edit) => guarded(() => editedCage(scripts, model, edit, cage)),
    build(model, pixel = 0, ask = { factor: 1 }) {
      if (pixel > 0) return guarded(() => made(() => ({ preview: cage.preview(model, pixel, ask.factor) === 'preview', factor: ask.factor }), false));
      // A settle: at the level asked for, or below it where its grid would be past the limits there (worked out once
      // the cage is sampled, before anything is built), and, not where `exact`, at the level below one that fails.
      const asked = ask.factor;
      let trying = asked, short: string | undefined;
      const choose = (layout: (factor: number) => CageLayout) => {
        const past = cageGridPast(sizeOf(layout(asked)));
        if (!past) return asked;
        if (ask.exact) throw new Error(`its grid would ${past}`);
        short = `at ${labelOf(asked)} this pose would ${past}`;
        const fits = [...CAGE_DETAIL_LEVELS].reverse().find(level => level.factor < asked && !cageGridPast(sizeOf(layout(level.factor))));
        return trying = fits?.factor ?? CAGE_DETAIL_LEVELS[0].factor;
      };
      try {
        const built = guarded(() => made(() => ({ preview: false, factor: cage.settle(model, asked, choose) }), true));
        return short ? { ...built, short } : built;
      } catch (error) {
        const below = [...CAGE_DETAIL_LEVELS].reverse().find(level => level.factor < trying);
        if (ask.exact || !below) throw error;
        const built = guarded(() => made(() => ({ preview: false, factor: cage.settle(model, below.factor) }), true));
        return { ...built, short: [short, `${labelOf(trying)} could not be made (${error instanceof Error ? error.message : String(error)})`].filter(Boolean).join('; ') };
      }
    },
  };
}
