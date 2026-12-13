import * as THREE from 'three';
import { parentOf, withDescendants } from './hierarchy';
import { defaultWall, UNSIZED_WALL } from './hollower';
import { isSDF, normalizeSDF, sdfGroups } from './sdf';
import { isCuttingNull, sdfAssemblies } from './sdf-scope';
import { instanceModels, isInstance, resolveInstanceSources } from './instances';
import { isLocator } from './locator';
import { isModifier } from './modifier-objects';
import { isObjectHidden } from './object-visibility';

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
 */
export async function meshExportSDFs<T extends THREE.Mesh>(meshes: readonly T[], sources: T[], constraints: T[], cutters: T[], objects: T[],
  mesh: (models: T[]) => Promise<Map<THREE.Mesh, THREE.BufferGeometry>>): Promise<Map<THREE.Mesh, THREE.BufferGeometry>> {
  const exported = new Set<THREE.Mesh>(meshes), cutting = new Set<THREE.Mesh>(cutters), joined = new Set<THREE.Mesh>();
  const isBrought = (model: THREE.Mesh) => !exported.has(model) && !cutting.has(model) && !joined.has(model);
  // The shown models of an instance exported that shows a model exported itself.
  if (sources.some(isBrought)) {
    const links = resolveInstanceSources(objects);
    for (const instance of meshes.filter(isInstance)) {
      const models = instanceModels(instance, objects, links);
      if (models.some(model => exported.has(model))) for (const model of models) if (!isObjectHidden(model, objects)) joined.add(model);
    }
  }
  const brought = new Set<THREE.Mesh>(sources.filter(isBrought));
  // (A group of the mesher's holding one brought in and a solid meshed with
  // the shapes exported: grouped as the display draws them, with converted
  // meshes and bent shapes apart, a bent one by all its deformers can move
  // it. A hidden cutter brought in parts them too, so that it cuts nothing
  // shown, as on screen: in one job, a hidden Circle-cut hole beneath an
  // instanced tile cut the tile.)
  const meets = brought.size > 0 && sdfGroups([...sources, ...constraints], objects, objects, true, true).some(group =>
    group.some(entry => brought.has(entry.mesh)) && group.some(entry => !brought.has(entry.mesh) && entry.operation === 0 && !entry.assemblies?.length));
  if (!meets) return mesh([...sources, ...constraints]);
  const shown = await mesh([...sources.filter(model => !brought.has(model)), ...constraints]);
  try {
    const apart = await mesh([...sources.filter(model => brought.has(model)), ...cutters]);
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
