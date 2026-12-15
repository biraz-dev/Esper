import * as THREE from 'three';
import { parentOf, withDescendants } from './hierarchy';
import { defaultWall, UNSIZED_WALL } from './hollower';
import { isSDF, normalizeSDF, sdfGroups } from './sdf';
import { isCuttingNull, sdfAssemblies, sdfPiecePaths, sdfPiecesApart } from './sdf-scope';
import { instanceModels, isInstance, resolveInstanceSources } from './instances';
import { isLocator } from './locator';
import { isModifier } from './modifier-objects';
import { isObjectHidden } from './object-visibility';
import { panelRefusal } from './panel-refusal';
import { SOLIDS_BACK, SOLIDS_NEAR } from './solids-apart';

/**
 * What Export STL writes for a selection: each selected object, and for a
 * group (a null; the Group command selects the new one alone) or a modifier,
 * everything beneath it; each object once, in selection order. Nothing
 * selected: the scene. Hidden objects (their own eye closed, or an
 * ancestor's) are left out: hidden is out of the scene, for export as for
 * the view (one isolated out of view is still exported: isolation is only a
 * way of looking). A hidden SDF a shown instance copies is still read for
 * that instance (exportSDFSources).
 */
export function exportObjects<T extends THREE.Mesh>(selected: readonly T[], objects: T[]): T[] {
  const shown = (mesh: T) => !isObjectHidden(mesh, objects);
  if (!selected.length) return objects.filter(shown);
  return [...new Set(selected.flatMap(mesh => isModifier(mesh) || isLocator(mesh) ? withDescendants([mesh], objects) : [mesh]))].filter(shown);
}

/**
 * The SDF models those objects show, each once (instanceModels: an instance's
 * through its source, a picked group's every member, hidden ones included),
 * which export remeshes at its own detail.
 */
export function exportSDFSources<T extends THREE.Mesh>(meshes: readonly T[], objects: T[], isSDF: (mesh: THREE.Mesh) => boolean): T[] {
  const links = resolveInstanceSources(objects);
  return [...new Set(meshes.flatMap(mesh => instanceModels(mesh, objects, links).filter(isSDF)))];
}

/** What an export says of sliced pieces written together: `solids`, how many
 * were written as solids of their own; `joined`, how many forms hold pieces
 * that another shape joins (each written as one solid, as drawn); `parts`,
 * for the writer, each such solid's shapes by id (solids numbered from 1);
 * `names`, each solid's piece as the Scene list names it. From the writer
 * (stl.ts SolidsWritten): `order`, the solids in the order written; `lost`,
 * those Mesh Master passes alone and fails as written. */
export type SlicedExport = { solids: number; joined: number; parts: Map<string, number>; names?: Map<number, string>; order?: number[]; lost?: number[]; near?: number[] };
export const slicedExport = (): SlicedExport => ({ solids: 0, joined: 0, parts: new Map(), names: new Map() });
/** What the export line adds for sliced pieces written together (nothing where there are none). */
export function slicedExportNote(told: SlicedExport | undefined): string {
  if (!told) return '';
  const names = (numbers: number[] | undefined) => (numbers ?? []).map(number => told.names?.get(number) ?? `piece ${number}`);
  const listed = (pieces: string[]) => pieces.length > 1 ? `${pieces.slice(0, -1).join(', ')} and ${pieces[pieces.length - 1]}` : pieces[0];
  const lost = names(told.lost), named = listed(lost);
  const near = names(told.near?.filter(number => !told.lost?.includes(number))), nearNamed = listed(near);
  return `${told.solids ? ` · ${told.solids} sliced pieces written as ${told.solids} separate solids, set ${SOLIDS_BACK} mm apart at the cut` : ''}${
    lost.length ? ` · ${named} ${lost.length > 1 ? 'fail' : 'fails'} Mesh Master's print check as written here, though ${lost.length > 1 ? 'each passes' : 'it passes'} alone: select ${lost.length > 1 ? 'each' : 'it'} and export it alone` : ''}${
    near.length ? ` · ${nearNamed} still ${near.length > 1 ? 'lie' : 'lies'} within ${SOLIDS_NEAR} mm of the piece written before ${near.length > 1 ? 'them' : 'it'}, so a slicer may join them there: select ${near.length > 1 ? 'each' : 'it'} and export it alone` : ''}${
    told.joined ? ` · Sliced pieces that another shape joins are written as one solid` : ''}`;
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
 * mesher's groups with and without sdfGroups' `piecesApart`) are meshed in
 * a job each, the first with everything else, so each comes out exactly as
 * it does exported alone, closed across its cut; `told.parts` gives the
 * writer each one's shapes (stl.ts writeSTL keeps their corners apart).
 * Pieces another shape joins (its box reaches both) stay one form, as
 * drawn, and so do pieces one exported instance shows together (its copy
 * of them is one surface, which the clean-up would join).
 */
export async function meshExportSDFs<T extends THREE.Mesh>(meshes: readonly T[], sources: T[], constraints: T[], cutters: T[], objects: T[],
  mesh: (models: T[]) => Promise<Map<THREE.Mesh, THREE.BufferGeometry>>, told?: SlicedExport): Promise<Map<THREE.Mesh, THREE.BufferGeometry>> {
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
  // `models` meshed: in one job, or with the pieces of a Slice that touch only each other in a job each.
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
    const shown = links ? meshes.filter(isInstance).map(instance => new Set<THREE.Mesh>(instanceModels(instance, objects, links))) : [];
    const later: Set<THREE.Mesh>[] = [];
    for (const group of drawn) {
      const members = new Set(solidsOf(group).map(entry => entry.mesh));
      // (A part with no piece in it, a shape that reaches neither piece, goes with the first: as drawn, it is no piece.)
      const pieces = apart.filter(part => solidsOf(part).some(entry => sdfPiecePaths(entry.groups).length)).map(part => solidsOf(part).map(entry => entry.mesh))
        .filter(part => part.length && members.has(part[0]));
      if (pieces.length < 2 || shown.some(models => pieces.filter(part => part.some(model => models.has(model))).length > 1)) continue;
      pieces.forEach((part, k) => {
        const number = ++told.solids;
        told.names?.set(number, pieceName(part[0]));
        for (const model of part) { told.parts.set(model.uuid, number); if (k) (later[k - 1] ??= new Set()).add(model); }
      });
    }
    if (!later.length) return mesh(models);
    // The first job: everything but the later pieces. A later job: its pieces, with every cutter and every cutting
    // group's shape (those cut what they reach, as in the first).
    const held = new Set<THREE.Mesh>(later.flatMap(pieces => [...pieces])), solids = new Set<THREE.Mesh>(drawn.flatMap(group => solidsOf(group).map(entry => entry.mesh)));
    const made = await mesh(models.filter(model => !held.has(model)));
    try {
      for (const own of later) {
        const more = await mesh(models.filter(model => own.has(model) || !solids.has(model)));
        for (const [model, geometry] of more) if (own.has(model)) made.set(model, geometry); else geometry.dispose();
      }
      return made;
    } catch (error) { made.forEach(geometry => geometry.dispose()); throw error; }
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
