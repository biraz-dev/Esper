import * as THREE from 'three';
import { parentOf, withDescendants } from './hierarchy';
import { defaultWall, UNSIZED_WALL } from './hollower';
import { isSDF, normalizeSDF, sdfGroups } from './sdf';
import { isCuttingNull, sdfAssemblies, sdfPiecePaths, sdfPiecesApart } from './sdf-scope';
import { instanceModels, instanceShows, isInstance, resolveInstanceSources } from './instances';
import { isLocator } from './locator';
import { isModifier } from './modifier-objects';
import { cageMayWait, cageWaiting } from './cage-volumes';
import { cagesTakingPart, eyeClosed, isObjectHidden } from './object-visibility';
import { panelRefusal } from './panel-refusal';
import { deformationDescriptor, scopedModifiers } from './sdf-deformation';
import { sdfDistanceScale } from './sdf-distance';
import { primitiveEvaluator } from './sdf-primitives';
import { movesSurface } from './sdf-warp';
import { isGridShape } from './grid-shape';
import { piecesApart, SOLIDS_BACK, SOLIDS_NEAR, type ShapeCorners } from './solids-apart';
import { cornersIn, joinCorners, numbersOf, packed, type Joined, type JoinPart } from './join-corners';

/** The heavy work on a sliced form's triangles, done where it is handed (Export STL: the mesh worker, off the page):
 * whether the pieces of a form written whole lie apart all the same (solids-apart.ts piecesApart), and a part's
 * triangles joined into one surface (join-corners.ts joinCorners). What is handed over is a copy, and may move. */
export type OffPage = { apart(pieces: ShapeCorners[][]): Promise<boolean>; join(parts: JoinPart[], ownerScale: number): Promise<Joined> };
const onThePage: OffPage = { apart: async pieces => piecesApart(pieces), join: async (parts, ownerScale) => joinCorners(parts, ownerScale) };

/**
 * What Export STL writes for a selection: each selected object, and for a
 * group (a null; the Group command selects the new one alone) or a modifier,
 * everything beneath it; each object once, in selection order. Nothing
 * selected: the scene. Hidden objects (their own eye closed, or an
 * ancestor's) are left out: hidden is out of the scene, for export as for
 * the view (one isolated out of view is still exported: isolation is only a
 * way of looking). A hidden SDF a shown instance copies is still read for
 * that instance (exportSDFSources). A Cage with no form is left out too, and
 * so is an instance that shows such Cages and nothing else: it shows nothing.
 * `waits`: as an export's wait asks (exportCages), a Cage with no form yet,
 * and an instance of it, counted as shown.
 */
export function exportObjects<T extends THREE.Mesh>(selected: readonly T[], objects: T[], waits = false): T[] {
  // (No instance is followed where every Cage has its form, and those that show the same but once.)
  const links = !waits && objects.some(cageMayWait) && objects.some(isInstance) ? resolveInstanceSources(objects) : undefined, known = new Map<string, boolean>();
  const bare = (mesh: T) => {
    const shows = links && isInstance(mesh) ? instanceShows(mesh, links) : '';
    if (!shows) return false;
    if (!known.has(shows)) { const models = instanceModels(mesh, objects, links); known.set(shows, models.length > 0 && models.every(cageWaiting)); }
    return known.get(shows)!;
  };
  const shown = (mesh: T) => !(waits ? eyeClosed(mesh, objects) : isObjectHidden(mesh, objects) || bare(mesh));
  if (!selected.length) return objects.filter(shown);
  return [...new Set(selected.flatMap(mesh => isModifier(mesh) || isLocator(mesh) ? withDescendants([mesh], objects) : [mesh]))].filter(shown);
}

/**
 * The SDF models those objects show, each once (instanceModels: an instance's
 * through its source, a picked group's every member, hidden ones included),
 * which export remeshes at its own detail. Not a Cage with no form, which an
 * instance among them shows: a job that held it failed, "The volume source
 * has no finite surface.", and with it the whole export, or bake, of a scene
 * where a linked copy of such a Cage stood (the last look at pull request
 * #14, 24 December). `waits`: with them, as an export's wait asks.
 */
export function exportSDFSources<T extends THREE.Mesh>(meshes: readonly T[], objects: T[], isSDF: (mesh: THREE.Mesh) => boolean, waits = false): T[] {
  const links = resolveInstanceSources(objects);
  return [...new Set(meshes.flatMap(mesh => instanceModels(mesh, objects, links).filter(model => isSDF(model) && (waits || !cageWaiting(model)))))];
}

/**
 * The Cages an export of `selected` takes in once their forms have come
 * (object-visibility.ts cagesTakingPart): those among the SDFs it writes,
 * worked out as above with a Cage still being made counted as shown (it
 * takes part once its grid has come), and those that cut what it writes.
 * Export STL, Mesh Master, the Hollower and Bake SDF wait for these before
 * they look at the scene, and name those whose forms could not be made.
 */
export function exportCages<T extends THREE.Mesh>(selected: readonly T[], objects: T[]): T[] {
  return cagesTakingPart(exportSDFSources(exportObjects(selected, objects, true), objects, isSDF, true), objects, isSDF) as T[];
}

/** What an export says of sliced pieces written together: `solids`, how many
 * were written as solids of their own; `joined`, how many forms hold pieces
 * that another shape joins (each written as one solid, as drawn); `whole`, how
 * many forms with pieces apart were written as one solid all the same, as
 * drawn, as the sides of their cut could not be told (export-selection.ts
 * sidesOf); `instanced`, how many forms with pieces apart were written as one
 * solid, as drawn, as an instance exported shows those pieces together; `parts`,
 * for the writer, each such solid's shapes by id (solids numbered from 1);
 * `names`, each solid's piece as the Scene list names it. From the writer
 * (stl.ts SolidsWritten): `order`, the solids in the order written; `lost`,
 * those Mesh Master passes alone and fails as written (`order` holds only
 * the solids written: a piece whose side of the cut holds nothing is left
 * out, and the export line counts those written); `open`, those not
 * closed; `stopped`, that the search for an order with fewer of them lost was
 * cut short (solids-apart.ts ORDER_VERDICTS). Of every export, sliced or not
 * (meshExportSDFs): `refined`, what Finer where detailed did, over every job
 * of it, each job once. Asked of an export: `closing`, shapes (by id) whose forms are
 * written as one solid, as drawn, as a solid of theirs was not closed when
 * parted (main-files.ts selectionSTL); `unclosed`, how many forms were. */
export type SlicedExport = { solids: number; joined: number; whole?: number; instanced?: number; parts: Map<string, number>; names?: Map<number, string>; order?: number[]; lost?: number[]; near?: number[];
  open?: number[]; stopped?: boolean; closing?: Set<string>; unclosed?: number; refined?: Refined };
/** What Finer where detailed did (rust/src/adaptive.rs): cells marked, cells meshed twice as finely, and the triangles
 * there before and after. */
export type Refined = { marked: number; cells: number; before: number; after: number };
// (A record of its own begins its count afresh: an export written again, closingAgain, counts only its own jobs.)
export const slicedExport = (): SlicedExport => ({ solids: 0, joined: 0, parts: new Map(), names: new Map(), refined: { marked: 0, cells: 0, before: 0, after: 0 } });
/** What the export line adds for Finer where detailed: how much of the form it meshed finer (nothing where none). */
export function finerExportNote(refined: Refined | undefined): string {
  return refined?.cells ? ` · Finer where detailed: ${refined.cells.toLocaleString()} cells meshed twice as finely, ${refined.before.toLocaleString()} triangles became ${refined.after.toLocaleString()}` : '';
}
/** What to ask of an export again after `told` wrote solids that are not closed (null: none): the forms that hold
 * them, as one solid each, as drawn. */
export function closingAgain(told: SlicedExport): SlicedExport | null {
  if (!told.open?.length) return null;
  const closing = new Set<string>(told.closing);
  for (const [id, number] of told.parts) if (told.open.includes(number)) closing.add(id);
  return { ...slicedExport(), closing };
}
/** What the export line adds for sliced pieces written together (nothing where there are none). `part`: the warnings
 * alone, the advice for a file of a piece alone, or what was written alone (main-files.ts puts what was meshed coarser
 * and what may come out softened between the warnings and the advice), or all three. */
export function slicedExportNote(told: SlicedExport | undefined, part: 'warnings' | 'advice' | 'written' | 'all' = 'all'): string {
  if (!told) return '';
  const names = (numbers: number[] | undefined) => (numbers ?? []).map(number => told.names?.get(number) ?? `piece ${number}`);
  const listed = (pieces: string[], and = 'and') => pieces.length > 1 ? `${pieces.slice(0, -1).join(', ')} ${and} ${pieces[pieces.length - 1]}` : pieces[0];
  const lost = names(told.lost), named = listed(lost);
  const near = names(told.near?.filter(number => !told.lost?.includes(number))), nearNamed = listed(near);
  // What exporting such a piece by itself gives: a file of it alone, meshed without the other pieces' shapes, so where
  // it blends with another shape it can come out a little otherwise than in this file (each part's job here holds the
  // whole form, and a fillet takes the largest Blend folded before it). Said once, naming every piece it is for (the
  // third review: it was said twice), after what was meshed coarser and what may come out softened (main-files.ts):
  // said straight after its warning, in 187 characters, it pushed those out of the footer's view (the fourth round's
  // check). The warnings themselves come first.
  const advised = [...lost, ...near];
  const advice = advised.length ? ` · For a file of ${listed(advised, 'or')} alone, select it and export it: meshed alone, it can differ a little where it blends; check it in Mesh Master` : '';
  // (The solids written: a piece whose side of the cut holds nothing is left out of the file. Before the writer has
  // told, the pieces parted.)
  const solids = told.order?.length ?? told.solids;
  // What the owner must act on first, as the footer shows about 190 characters (the whole line on hover): a piece that
  // fails the print check, pieces that would not close, a cut that could not be followed, a piece a slicer may join to
  // another; then (main-files.ts) what was meshed coarser or may come out softened, the advice for a file of a piece
  // alone, and what was written; the search cut short last.
  const warnings = `${
    lost.length ? ` · ${named} ${lost.length > 1 ? 'fail' : 'fails'} Mesh Master's print check in this file, though ${lost.length > 1 ? 'each passes' : 'it passes'} before being set apart at the cut` : ''}${
    // (Not "as one solid": the form as drawn can be open too.)
    told.unclosed ? ` · Sliced pieces that would not close as separate solids are written as drawn, which may be open too` : ''}${
    told.whole ? ` · Sliced pieces whose cut could not be followed are written as one solid, as drawn` : ''}${
    near.length ? ` · ${nearNamed} still ${near.length > 1 ? 'lie' : 'lies'} within ${SOLIDS_NEAR} mm of the piece written before ${near.length > 1 ? 'them' : 'it'}, so a slicer may join them there` : ''}`;
  const written = `${
    solids > 1 ? ` · ${solids} sliced pieces written as ${solids} separate solids, set ${SOLIDS_BACK} mm apart at the cut` : ''}${
    told.joined ? ` · Sliced pieces that another shape joins are written as one solid` : ''}${
    told.instanced ? ` · Sliced pieces that an instance shows together are written as one solid, as drawn` : ''}${
    // (The search tries some orders, not all, bound or not: solids-apart.ts solidsInOrder.)
    told.stopped ? ' · The search for an order with fewer failing pieces was cut short, to save time' : ''}`;
  return part === 'warnings' ? warnings : part === 'advice' ? advice : part === 'written' ? written : warnings + advice + written;
}

/** What Mesh Master and the Hollower say when the pieces of a Slice are handed to them together (`count`: how many
 * solids Export STL would write them as): they take one piece at a time (panel-refusal.ts). */
export function onePieceAtATime(count: number, panel: 'Mesh Master' | 'The Hollower'): Error & { detail: string } {
  return panelRefusal(`${panel} takes one sliced piece at a time, and ${count} sliced pieces are here together.`,
    `Select one piece and open ${panel === 'The Hollower' ? 'the Hollower' : panel} again. Export STL writes them together, as separate solids.`);
}

/** How many solids Export STL would write the sliced pieces among `sources` as (none parted: 0), worked out by
 * meshExportSDFs's own parting with nothing meshed (the arguments are its own). Mesh Master and the Hollower ask it
 * before they take a form. */
export async function slicedSolidCount<T extends THREE.Mesh>(meshes: readonly T[], sources: T[], constraints: T[], cutters: T[], objects: T[]): Promise<number> {
  if (!sources.length) return 0;
  const told = slicedExport();
  await meshExportSDFs(meshes, sources, constraints, cutters, objects, async () => new Map(), told);
  return told.solids;
}

/**
 * Export's surfaces for `sources` (exportSDFSources of the exported
 * `meshes`) and the cutters that constrain them (`constraints`), meshed by
 * `mesh` (meshSDFAsync at export detail). `cutters`: every cutter that may
 * cut what is exported (main.ts cuttingSDFs, less those a bake spares).
 * A source only an instance brings in (a hidden original, or one not
 * selected) is meshed apart from the shapes exported themselves, with the
 * cutters shown, when it meets one of them, as the display meshes a hidden
 * source on its own: meshed together, each took its share of the other's
 * surface, and both were written open. A cutter shown that only an
 * instance brings in stays with the shapes exported, and cuts them as on
 * screen (left out, a Circle-cut hole beneath an instanced tile, the tile
 * and its instance exported, left the tile whole). So do the shown
 * models of an instance one of whose models is exported itself: they are
 * meshed with that one, joined as the screen draws them (a Body and its
 * child Knob, instanced, exported with the Body: the Knob meshed apart
 * made the instance's copy a whole Body and a whole Knob overlapping).
 * Otherwise all go to the mesher in one job, as ever.
 *
 * With `told` (Export STL: SlicedExport), the pieces of a Slice exported
 * together are solids of their own: pieces that touch only each other (the
 * mesher's groups with and without sdfGroups' `piecesApart`) are written as
 * drawn, piece by piece. Each part (a piece, with what joins it alone) is
 * meshed in a job of its own that holds the whole form, every shape in its
 * place in the fold, so each fillet takes the Blend it is drawn with (the
 * largest met so far: a job without the other piece's shapes folded with a
 * smaller one, and its file was not what was drawn); a hard cut at the top
 * keeps that part's side of the Slice (sidesOf), after all else: the job
 * meshes as the form's own does (the care along the cut too), and away from
 * the cut its triangles are the form's own, bit for bit. Every triangle on
 * that side is that part's solid,
 * whichever shape owns it. `told.parts` gives the writer each solid's shapes
 * (stl.ts writeSTL keeps their corners apart). Where the sides cannot be
 * told, the form is one solid, as drawn (`told.whole`), unless its pieces
 * lie apart in the file all the same (solids-apart.ts piecesApart).
 * `offPage` judges that, and joins each part's triangles into one surface
 * (join-corners.ts joinCorners): Export STL hands both to the mesh worker.
 * Pieces another shape joins (its box reaches both) stay one form, as
 * drawn, and so do pieces one exported instance shows together (its copy
 * of them is one surface, which the clean-up would join).
 */
export async function meshExportSDFs<T extends THREE.Mesh>(meshes: readonly T[], sources: T[], constraints: T[], cutters: T[], objects: T[],
  meshJob: (models: T[]) => Promise<Map<THREE.Mesh, THREE.BufferGeometry>>, told?: SlicedExport,
  offPage: OffPage = onThePage): Promise<Map<THREE.Mesh, THREE.BufferGeometry>> {
  // Each job meshed: what Finer where detailed did in it, added once to what the export says (every converted shape
  // of a job carries the job's total, meshSDFAsync; a parted form is meshed in a job for each part).
  const mesh = async (models: T[]) => {
    const made = await meshJob(models);
    const job = [...made.values()].find(geometry => geometry.userData.refined)?.userData.refined as Refined | undefined;
    if (told && job?.cells) {
      const sum = told.refined ?? { marked: 0, cells: 0, before: 0, after: 0 };
      told.refined = { marked: sum.marked + job.marked, cells: sum.cells + job.cells, before: sum.before + job.before, after: sum.after + job.after };
    }
    return made;
  };
  const exported = new Set<THREE.Mesh>(meshes), cutting = new Set<THREE.Mesh>(cutters), joined = new Set<THREE.Mesh>();
  const isBrought = (model: THREE.Mesh) => !exported.has(model) && !cutting.has(model) && !joined.has(model);
  const links = sources.some(isBrought) || told && meshes.some(isInstance) ? resolveInstanceSources(objects) : undefined;
  // The shown models of an instance exported that shows a model exported itself.
  if (sources.some(isBrought)) {
    for (const instance of meshes.filter(isInstance)) {
      const models = instanceModels(instance, objects, links);
      if (models.some(model => exported.has(model))) for (const model of models) if (!isObjectHidden(model, objects)) joined.add(model);
    }
  }
  // A piece as the Scene list names it: the object a Slice marked, nearest above a shape of it (or the shape).
  const pieceName = (model: THREE.Mesh) => {
    for (let at: THREE.Mesh | null = model; at; at = parentOf(at, objects)) if (typeof at.userData.sliceId === 'string') return at.name;
    return model.name;
  };
  // `models` meshed: in one job, or with the pieces of a Slice that touch only each other as solids of their own.
  const sliced = !!told && objects.some(object => typeof object.userData.sliceId === 'string');
  const run = async (models: T[]) => {
    // (No Slice's mark in the scene: nothing to part, and nothing worked out for it.)
    if (!told || !sliced) return mesh(models);
    const solidsOf = (group: { mesh: THREE.Mesh; operation: number; assemblies?: unknown[]; groups?: string[] }[]) => group.filter(entry => entry.operation === 0 && !entry.assemblies?.length);
    const drawn = sdfGroups(models, objects, objects, true, true), apart = sdfGroups(models, objects, objects, true, true, true);
    for (const group of apart) {
      const solids = solidsOf(group) as typeof group;
      if (solids.some((entry, i) => solids.slice(i + 1).some(other => sdfPiecesApart(entry.groups, other.groups)))) told.joined++;
    }
    if (apart.length === drawn.length) return mesh(models);
    // Forms written whole as their cut could not be followed: each one's pieces (asked again once meshed).
    const wholes: THREE.Mesh[][][] = [];
    const settled = async (made: Map<THREE.Mesh, THREE.BufferGeometry>) => {
      // (Pieces that lie apart in the file all the same, as a Field holds pieces moved far apart in one form, are not
      // written as one solid: a slicer takes them apart. The line speaks only of those that touch.)
      try {
        for (const pieces of wholes) {
          const corners = piecesCorners(made, pieces, objects);
          if (corners && await offPage.apart(corners)) told!.whole = told!.whole! - 1;
        }
        return made;
      } catch (error) { made.forEach(geometry => geometry.dispose()); throw error; }
    };
    const shown = links ? meshes.filter(isInstance).map(instance => new Set<THREE.Mesh>(instanceModels(instance, objects, links))) : [];
    // Each form parted: its shapes, its parts (a piece with what joins it alone), the side of the cut each part keeps,
    // and the part each shape is written in (one that reaches neither piece: the first, as drawn, it is no piece).
    const parted: { members: Set<THREE.Mesh>; parts: THREE.Mesh[][]; sides: Side[][]; partOf: Map<THREE.Mesh, number> }[] = [];
    for (const group of drawn) {
      const entries = solidsOf(group), members = new Set(entries.map(entry => entry.mesh));
      const split = apart.filter(part => solidsOf(part).some(entry => sdfPiecePaths(entry.groups).length)).map(part => solidsOf(part))
        .filter(part => part.length && members.has(part[0].mesh));
      const pieces = split.map(part => part.map(entry => entry.mesh));
      if (pieces.length < 2) continue;
      // (An instance exported shows two of its pieces: its copy of them is one surface. One solid, as drawn.)
      if (shown.some(models => pieces.filter(part => part.some(model => models.has(model))).length > 1)) { told.instanced = (told.instanced ?? 0) + 1; continue; }
      // (A form a solid of which was not closed when parted: one solid, as drawn.)
      if (told.closing && [...members].some(model => told.closing!.has(model.uuid))) { told.unclosed = (told.unclosed ?? 0) + 1; continue; }
      const sides = sidesOf(split, entries, objects, cutters);
      if (!sides) { told.whole = (told.whole ?? 0) + 1; wholes.push(pieces); continue; }
      const partOf = new Map<THREE.Mesh, number>(entries.map(entry => [entry.mesh, 0]));
      pieces.forEach((part, k) => {
        const number = ++told.solids;
        // (Named after a shape of the piece itself: the part's first shape by id can be one that joins it alone, a handle.)
        told.names?.set(number, pieceName(split[k].find(entry => sdfPiecePaths(entry.groups).length)?.mesh ?? part[0]));
        for (const model of part) partOf.set(model, k);
      });
      const first = told.solids - pieces.length + 1;
      for (const [model, k] of partOf) told.parts.set(model.uuid, first + k);
      parted.push({ members, parts: pieces, sides, partOf });
    }
    if (!parted.length) return settled(await mesh(models));
    // Everything else in one job, as ever. Then each part of a form parted: the whole form as drawn, every shape of it
    // in its place in the fold, cut at the side of the Slice that part keeps (hard cuts at the top, after all the form's
    // own: the form's own field there, bit for bit). Its triangles are that part's solid, whichever shape owns them.
    const held = new Set<THREE.Mesh>(parted.flatMap(form => [...form.members])), solids = new Set<THREE.Mesh>(drawn.flatMap(group => solidsOf(group).map(entry => entry.mesh)));
    const made = await mesh(models.filter(model => !held.has(model)));
    try {
      for (const form of parted) {
        for (const [k, part] of form.parts.entries()) {
          // (With every cutter and every cutting group's shape, as the form as drawn has them.)
          const keeping = form.sides[k].map(sideCutter) as T[];
          const more = await mesh([...models.filter(model => form.members.has(model) || !solids.has(model)), ...keeping]);
          // Another part's shape's triangles here (on the cut, where the pieces tie) are given to a shape of this part
          // that stands exactly where that shape stands, so that they keep their very corners (a Slice's pieces are
          // copies of one another, in one place); failing one, to its copy a hair away (the same kind of shape, turned
          // and sized alike, moved a hundredth of its size at most: a piece moved a hair), whose corners theirs then
          // take where they meet (joinedInto); failing that, to this part's piece, or its first shape.
          const foreign = new Map<THREE.Mesh, [THREE.Mesh, THREE.BufferGeometry][]>();
          const piece = part.find(model => typeof model.userData.sliceId === 'string') ?? part[0];
          for (const [model, geometry] of more) {
            if (!form.members.has(model)) { geometry.dispose(); continue; }
            if (form.partOf.get(model) === k) { made.get(model)?.dispose(); made.set(model as T, geometry); continue; }
            model.updateWorldMatrix(true, false);
            const at = model.matrixWorld.elements, away = (mine: THREE.Mesh) => Math.hypot(...[12, 13, 14].map(i => mine.matrixWorld.elements[i] - at[i]));
            const copies = part.filter(mine => mine.userData.kind === model.userData.kind && samePlace(mine, model)).sort((a, b) => away(a) - away(b));
            const owner = part.find(mine => { mine.updateWorldMatrix(true, false); return mine.matrixWorld.equals(model.matrixWorld); }) ?? copies[0] ?? piece;
            foreign.set(owner, [...(foreign.get(owner) ?? []), [model, geometry]]);
          }
          for (const [owner, theirs] of foreign) {
            const own = made.get(owner as T);
            made.set(owner as T, await joinedInto(owner, own, theirs, offPage.join));
            own?.dispose(); theirs.forEach(([, geometry]) => geometry.dispose());
          }
        }
      }
    } catch (error) { made.forEach(geometry => geometry.dispose()); throw error; }
    return settled(made);
  };
  const brought = new Set<THREE.Mesh>(sources.filter(isBrought));
  // (A group of the mesher's holding one brought in and a solid meshed with
  // the shapes exported: grouped as the display draws them, with converted
  // meshes and bent shapes apart, a bent one by all its deformers can move
  // it. A hidden cutter brought in parts them too, so that it cuts nothing
  // shown, as on screen: in one job, a hidden Circle-cut hole beneath an
  // instanced tile cut the tile.)
  const meets = brought.size > 0 && sdfGroups([...sources, ...constraints], objects, objects, true, true).some(group =>
    group.some(entry => brought.has(entry.mesh)) && group.some(entry => !brought.has(entry.mesh) && entry.operation === 0 && !entry.assemblies?.length));
  if (!meets) return run([...sources, ...constraints]);
  const shown = await run([...sources.filter(model => !brought.has(model)), ...constraints]);
  try {
    const apart = await run([...sources.filter(model => brought.has(model)), ...cutters]);
    for (const [model, geometry] of apart) if (brought.has(model)) shown.set(model, geometry); else geometry.dispose();
    return shown;
  } catch (error) { shown.forEach(geometry => geometry.dispose()); throw error; }
}

/** A side of a Slice's cut that a part keeps: inside a cutter's solid, or outside it. Both pieces of a pair are judged
 * by the one cutter that stands for the pair, so the sides of a form's parts never overlap and leave nothing out. */
type Side = { cutter: THREE.Mesh; inside: boolean };

/** The pieces of a form written whole (`pieces`: each piece's shapes), meshed (`made`), as solids-apart.ts piecesApart
 * judges whether they lie apart in the file all the same: each shape's corners as meshed, and the matrix that places
 * them. None where a shape's triangles are missing (nothing meshed: Mesh Master's count), or move after meshing (bent
 * whole, or under a Symmetry, a Radial array, a lattice): there it cannot be told. The corners are copies, three numbers
 * a corner, that can be handed on whole (Export STL's mesh worker takes them, mesh-worker-client.ts apart). */
function piecesCorners(made: Map<THREE.Mesh, THREE.BufferGeometry>, pieces: THREE.Mesh[][], objects: THREE.Mesh[]): ShapeCorners[][] | null {
  for (const model of pieces.flat()) {
    const geometry = made.get(model);
    if (!geometry || geometry.userData.preBooleanDeformation === false || scopedModifiers(model, objects).some(modifier => modifier.userData.kind !== 'field')) return null;
    model.updateWorldMatrix(true, false);
  }
  return pieces.map(part => part.map(model => ({ positions: packed(cornersIn(made.get(model)!.getAttribute('position'))), matrix: model.matrixWorld.elements.slice() })));
}

/** A cutter's shape and size, whatever it does with them (its operation, hard cut or edge, and blend left out). */
function cutterShape(cutter: THREE.Mesh): string {
  const sdf = { ...(cutter.userData.sdf ?? {}) } as Record<string, unknown>;
  for (const key of ['operation', 'hardCut', 'hardEdge', 'blend']) delete sdf[key];
  return JSON.stringify([cutter.userData.kind, ...Object.keys(sdf).sort().map(key => [key, sdf[key]])]);
}
/** Whether two cutters stand in the same place, turned and sized alike: to a millionth of their size, and moved by a
 * hundredth of it at most (a piece moved a hair; the pair's first cutter then stands for both, so what lies between
 * the two is one piece's and the form is still written whole). */
function samePlace(a: THREE.Mesh, b: THREE.Mesh): boolean {
  a.updateWorldMatrix(true, false); b.updateWorldMatrix(true, false);
  const p = a.matrixWorld.elements, q = b.matrixWorld.elements;
  const size = Math.max(Math.hypot(p[0], p[1], p[2]), Math.hypot(p[4], p[5], p[6]), Math.hypot(p[8], p[9], p[10]));
  return p.every((value, i) => Math.abs(value - q[i]) <= size * (i >= 12 ? 1e-2 : 1e-6));
}

/** Whether what bends a Slice's cutter moves any of its surface: then clay of its piece may lie over the cut. A pull at
 * a piece's far end does not, and the cut lies there as it was drawn. */
function cutMoved(cutter: THREE.Mesh, objects: THREE.Mesh[]): boolean {
  const bends = deformationDescriptor(cutter, objects);
  if (!bends) return false;
  if (isGridShape(cutter)) return true;
  cutter.updateWorldMatrix(true, false);
  const inverse = cutter.matrixWorld.clone().invert(), scale = sdfDistanceScale(inverse), distance = primitiveEvaluator(cutter.userData.kind, normalizeSDF(cutter.userData.sdf));
  return movesSurface(bends, point => { const { x, y, z } = point.applyMatrix4(inverse); return Math.abs(distance(x, y, z)) * scale; });
}

/**
 * The sides of the cut each part keeps (`parts`: the form's parts, each a piece with what joins it alone; `form`: all
 * the form's solids), or null where they cannot be told and the form is written as one solid, as drawn. A piece keeps
 * the side of each of its own cutters that has a twin under another piece of its Slice: the same shape in the same
 * place, cutting the other way (Slice gives the piece that was there a cutter that takes away, and the other side the
 * same shape set to keep: a Line's box, a Circle's cylinder, a Poly's prism); a piece of a piece keeps the sides of
 * both. Null where a piece has no such cutter (one moved, turned, deleted or hidden), where one part holds two pieces
 * of one Slice, where a pull reaches a piece's own cut (cutMoved: the piece may lie on the other's side), where the
 * sides would overlap or leave something out, or where the form's solids are not all copied or bent whole alike after
 * meshing (a Symmetry, a Radial array, a lattice: triangles move from one solid's shape to another's).
 */
function sidesOf(parts: { mesh: THREE.Mesh; groups?: string[] }[][], form: { mesh: THREE.Mesh }[], objects: THREE.Mesh[], cutters: THREE.Mesh[]): Side[][] | null {
  const after = (mesh: THREE.Mesh) => scopedModifiers(mesh, objects).filter(modifier => modifier.userData.kind !== 'field').map(modifier => modifier.uuid).join(' ');
  if (new Set(form.map(entry => after(entry.mesh))).size > 1) return null;
  const byId = new Map(objects.map(object => [object.uuid, object]));
  const keeps = (cutter: THREE.Mesh) => cutter.userData.sdf?.operation === 'intersect';
  const plain = cutters.filter(cutter => isSDF(cutter) && ['subtract', 'intersect'].includes(cutter.userData.sdf?.operation) && typeof cutter.userData.parentId === 'string');
  // Cutters twinned, gathered into classes, each class standing for one cut (its first by id).
  const root = new Map<THREE.Mesh, THREE.Mesh>();
  const find = (cutter: THREE.Mesh): THREE.Mesh => { let at = cutter; while (root.has(at) && root.get(at) !== at) at = root.get(at)!; return at; };
  const join = (a: THREE.Mesh, b: THREE.Mesh) => { const x = find(a), y = find(b); if (x === y) { root.set(x, x); return; } const [low, high] = x.uuid < y.uuid ? [x, y] : [y, x]; root.set(low, low); root.set(high, low); };
  const sides: { cutter: THREE.Mesh; inside: boolean }[][] = [];
  for (const part of parts) {
    const pieces = [...new Set(part.flatMap(entry => sdfPiecePaths(entry.groups).map(level => level.piece.replace(/^piece /, ''))))].map(id => byId.get(id));
    if (pieces.some(piece => !piece) || pieces.some((piece, i) => pieces.slice(i + 1).some(other => other!.userData.sliceId === piece!.userData.sliceId))) return null;
    const own: { cutter: THREE.Mesh; inside: boolean }[] = [];
    for (const piece of pieces as THREE.Mesh[]) {
      const found = own.length;
      for (const cutter of plain.filter(cutter => cutter.userData.parentId === piece.uuid)) {
        const twins = plain.filter(other => other !== cutter && keeps(other) !== keeps(cutter) && other.userData.parentId !== piece.uuid
          && byId.get(other.userData.parentId)?.userData.sliceId === piece.userData.sliceId && cutterShape(other) === cutterShape(cutter) && samePlace(cutter, other));
        if (!twins.length) continue;
        for (const twin of twins) join(cutter, twin);
        own.push({ cutter, inside: keeps(cutter) });
      }
      if (own.length === found) return null;
    }
    sides.push(own);
  }
  // (Each piece's own cutter is asked, not only the one that stands for the pair: a pull on one piece after the Slice
  // carries that piece's cutter along, and the other's stays.)
  if (sides.some(own => own.some(side => cutMoved(side.cutter, objects)))) return null;
  const standing = sides.map(own => own.map(side => ({ cutter: find(side.cutter), inside: side.inside })));
  const cuts = [...new Set(standing.flat().map(side => side.cutter))];
  if (cuts.length > 10) return null;
  // Every way a point can lie to the cuts is kept by exactly one part.
  for (let way = 0; way < 2 ** cuts.length; way++) {
    const keeping = standing.filter(own => own.every(side => (way >> cuts.indexOf(side.cutter) & 1) === (side.inside ? 1 : 0))).length;
    if (keeping !== 1) return null;
  }
  return standing;
}

/** A side of a cut as a cutter of its own, at the top of the form: the cutter that stands for it, unscoped, cutting
 * hard, in exactly its place. */
function sideCutter(side: Side): THREE.Mesh {
  const { cutter, inside } = side;
  cutter.updateWorldMatrix(true, false);
  const made = new THREE.Mesh();
  const sdf = { ...(cutter.userData.sdf ?? {}) };
  delete sdf.hardCut; delete sdf.hardEdge;
  made.userData = { kind: cutter.userData.kind, parentId: null, sdf: { ...sdf, blend: 0, operation: inside ? 'intersect' : 'subtract', ...(inside ? { hardEdge: true } : { hardCut: true }) } };
  made.name = `${cutter.name} · side`;
  made.matrixAutoUpdate = false; made.matrix.copy(cutter.matrixWorld); made.matrixWorld.copy(cutter.matrixWorld);
  return made;
}

/** `own` (the owner's triangles) with `foreign` triangles (other shapes' of the same solid) brought into the owner's
 * space: one surface, its corners shared as each part shared them (join-corners.ts joinCorners, done by `join`: Export
 * STL's mesh worker, off the page, which is handed copies of the triangles). (Exported for its test.) */
export async function joinedInto(owner: THREE.Mesh, own: THREE.BufferGeometry | undefined, foreign: [THREE.Mesh, THREE.BufferGeometry][],
  join: OffPage['join']): Promise<THREE.BufferGeometry> {
  owner.updateWorldMatrix(true, false);
  const back = owner.matrixWorld.clone().invert(), parts = ([...(own ? [[owner, own]] : []), ...foreign] as [THREE.Mesh, THREE.BufferGeometry][])
    .filter(([, geometry]) => geometry.getAttribute('position'));
  const copies = new Map<THREE.TypedArray, THREE.TypedArray>();
  const handed = parts.map(([model, geometry]): JoinPart => {
    model.updateWorldMatrix(true, false);
    const turned = geometry.getAttribute('normal');
    return { position: numbersOf(geometry.getAttribute('position'), copies), ...(turned ? { normal: numbersOf(turned, copies) } : {}),
      ...(geometry.index ? { index: numbersOf(geometry.index, copies) } : {}), world: model.matrixWorld.elements.slice(),
      // (None where it stands exactly where the owner stands: taken as it is.)
      to: model === owner || model.matrixWorld.equals(owner.matrixWorld) ? null : back.clone().multiply(model.matrixWorld).elements.slice() };
  });
  const { positions, normals, index, sphere } = await join(handed, owner.matrixWorld.getMaxScaleOnAxis());
  const joined = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(positions, 3)).setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  joined.setIndex(new THREE.BufferAttribute(index, 1));
  joined.userData = { ...(own ?? foreign[0][1]).userData };
  // (As computeBoundingSphere makes it, where the surface was joined.)
  joined.boundingSphere = new THREE.Sphere(new THREE.Vector3(sphere[0], sphere[1], sphere[2]), sphere[3]);
  return joined;
}

/**
 * What an SDF shell or a bake is made of: the selected objects, or with
 * nothing selected the scene's top-level ones that are not hidden (hidden is
 * out of the scene: a hidden mesh refused the Shell, and hidden shapes went
 * into it; one isolated out of view stays in) and hold something Export STL
 * writes other than a null or a modifier, as Bake SDF takes them (the mood
 * board, a Panel cut and an empty group went into a new Shell). A bake gives
 * `opened`, this same answer from before its meshing (the Hollower's: from
 * when it was opened): the selection changes meanwhile (the Hollower's own
 * Bake mesh selects the baked mesh, a click in the Scene list another
 * object), and what it hides is the form it baked, less anything no longer
 * in the scene.
 */
export function shellForm<T extends THREE.Mesh>(selected: readonly T[], objects: T[], opened?: readonly T[]): T[] {
  if (opened) return opened.filter(mesh => objects.includes(mesh));
  if (selected.length) return [...selected];
  const written = new Set(exportObjects([], objects).filter(mesh => !isLocator(mesh) && !isModifier(mesh)));
  return objects.filter(mesh => !parentOf(mesh, objects) && !isObjectHidden(mesh, objects) && withDescendants([mesh], objects).some(object => written.has(object)));
}

/**
 * A new shell's wall (main-arrange.ts: Shell; main-tools.ts: a null set to
 * Shell in the Inspector, while it has no wall yet): what the one rule gives
 * (hollower.ts defaultWall, as the Hollower starts: a twentieth of the
 * smallest side, to the nearest half millimetre; under 10 mm of smallest
 * side, to one significant figure) for the box of the SDFs set to Add that
 * `group` holds, or 2.5 mm with none. `bounds`: a shape's world box. Those
 * that add to the form (a shape in a null set to Subtract or Intersect below
 * `group` is set to Add too, but only bites, and a large bite made the wall
 * many times as thick), or with none adding, all of them. Only a cutting
 * group below `group` bites the shell: not `group` itself (the Inspector
 * works the wall out while a cutting group being set to Shell is still set
 * to Subtract), nor one the shell sits in (whose bite is the whole shell:
 * every shape in it was taken for a bite, and the wall fell back to all of
 * them, a bite below included). Of those, the ones shown (a hidden one
 * takes no part: a large one hidden beside a small form made its wall many
 * times as thick), or with none shown, all of them.
 */
export function defaultShellWall<T extends THREE.Mesh>(group: T, objects: T[], bounds: (mesh: T) => THREE.Box3): number {
  const inside = withDescendants([group], objects);
  const held = inside.filter(mesh => mesh !== group && isSDF(mesh) && normalizeSDF(mesh.userData.sdf).operation === 'union');
  const below = new Set(inside.filter(object => object !== group && isCuttingNull(object)).map(object => object.uuid));
  const assemblies = sdfAssemblies(held, objects);
  const adding = held.filter(mesh => !(assemblies.get(mesh) ?? []).some(assembly => below.has(assembly.id))), shapes = adding.length ? adding : held;
  const boxOf = (meshes: T[]) => {
    const box = new THREE.Box3();
    for (const mesh of meshes) { mesh.updateWorldMatrix(true, false); box.union(bounds(mesh)); }
    return box;
  };
  const shown = boxOf(shapes.filter(mesh => !isObjectHidden(mesh, objects)));
  const box = shown.isEmpty() ? boxOf(shapes) : shown;
  // (No shapes to size it by: 2.5 mm, a new ball's wall. The rule gives the same for shapes with no thickness.)
  if (box.isEmpty()) return UNSIZED_WALL;
  return defaultWall(box.getSize(new THREE.Vector3()).toArray());
}
