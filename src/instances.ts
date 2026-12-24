import type { Mesh } from 'three';
import { withDescendants } from './hierarchy';
import { GRID_SHAPE_KINDS } from './grid-shape';

const helpers = new Set(['null', 'lattice', 'symmetry', 'radial', 'curve', 'circle', 'field', 'scatter']);
const models = new Set(['sphere', 'cube', 'cylinder', 'suzanne', 'stl', 'instance', 'sdf-sphere', 'sdf-cube', 'sdf-cone', 'sdf-cylinder', 'sdf-torus', 'sdf-polygon', ...GRID_SHAPE_KINDS]);

export function isInstance(object: Mesh): boolean { return object.userData.kind === 'instance'; }

// Known model kinds remain valid sources even if a modifier currently produces
// an empty result. This keeps a link stable as the source's shape changes.
export function isInstanceSource(object: Mesh): boolean {
  return !helpers.has(object.userData.kind) &&
    (models.has(object.userData.kind) || !!object.geometry.getAttribute('position')?.count);
}

// Links follow the outliner, not saved object IDs. A model parent wins; within a
// helper group (or at scene root), the first eligible sibling is the source.
// A dangling parent is unresolved rather than accidentally adopting a root mesh.
export function instanceSource(instance: Mesh, objects: Mesh[]): Mesh | null {
  if (!isInstance(instance) || !objects.includes(instance)) return null;
  // A picked source overrides the outliner rule. It may be any object, a
  // group included; one that contains the instance itself cannot be used.
  const picked = instance.userData.instanceSourceId;
  if (typeof picked === 'string') {
    const source = objects.find(object => object.uuid === picked);
    if (!source || source === instance || withDescendants([source], objects).includes(instance)) return null;
    return source;
  }
  const parentId = instance.userData.parentId ?? null;
  const parent = parentId ? objects.find(object => object.uuid === parentId) : null;
  if (parentId && !parent) return null;
  if (parent && parent !== instance && isInstanceSource(parent)) return parent;
  return objects.find(object => object !== instance &&
    (object.userData.parentId ?? null) === parentId && isInstanceSource(object)) ?? null;
}

// Return immediate links, retaining instance chains for dependency evaluation.
// A cycle, and any chain that leads into one, has no renderable source. No
// recursion touches geometry, transforms, materials, or the original hierarchy.
export function resolveInstanceSources(objects: Mesh[]): Map<Mesh, Mesh | null> {
  const result = new Map<Mesh, Mesh | null>();
  const visiting = new Set<Mesh>();
  function visit(instance: Mesh): Mesh | null {
    if (result.has(instance)) return result.get(instance)!;
    if (visiting.has(instance)) return null;
    visiting.add(instance);
    let source = instanceSource(instance, objects);
    // Every instance inside a picked hierarchy must resolve too.
    if (source && instanceMembers(instance, source, objects).some(member => isInstance(member) && !visit(member))) source = null;
    visiting.delete(instance);
    result.set(instance, source);
    return source;
  }
  for (const object of objects) if (isInstance(object)) visit(object);
  return result;
}

/** What `instance` shows of its `source`: the source alone, or, for a picked
 * group (an object with children, or a helper such as a null), every model in
 * its hierarchy. Helpers are left out; hidden members stay, as a hidden single
 * source does, so the original can be hidden while its instances show. The
 * outliner link always shows the one source, as it always has. */
export function instanceMembers(instance: Mesh, source: Mesh, objects: Mesh[]): Mesh[] {
  if (!isHierarchySource(instance, source, objects)) return [source];
  return withDescendants([source], objects).filter(mesh => mesh !== instance && (isInstanceSource(mesh) || isInstance(mesh)));
}

/**
 * The models `mesh` stands for, each once, in order: itself when it is not an
 * instance; for an instance, what it shows of its source (instanceMembers: a
 * picked group's every model, hidden ones included), followed through the
 * instances among them. An instance whose source is missing or in a cycle
 * stands for none. Exact commands, hidden-source meshing and export all walk
 * dependencies with this (progressive-sdf.ts, sdf.ts, export-selection.ts).
 */
export function instanceModels<T extends Mesh>(mesh: T, objects: T[], links: Map<Mesh, Mesh | null> = resolveInstanceSources(objects)): T[] {
  const models: T[] = [], seen = new Set<Mesh>();
  const visit = (object: T) => {
    if (seen.has(object)) return;
    seen.add(object);
    if (!isInstance(object)) { models.push(object); return; }
    const source = links.get(object);
    if (source) for (const member of instanceMembers(object, source, objects)) visit(member as T);
  };
  visit(mesh);
  return models;
}

/** What `instance` shows, told from what another shows: of two for which this is the same, instanceModels finds the same
 * models. Its source, and whether it picked that (the whole of a group then) or follows the outliner to it alone. ''
 * where it shows nothing. */
export function instanceShows(instance: Mesh, links: Map<Mesh, Mesh | null>): string {
  const source = links.get(instance);
  return !source ? '' : instance.userData.instanceSourceId === source.uuid ? source.uuid : `${source.uuid} alone`;
}

/** Whether `instance` shows a whole picked hierarchy rather than one object. */
export function isHierarchySource(instance: Mesh, source: Mesh, objects: Mesh[]): boolean {
  return instance.userData.instanceSourceId === source.uuid && withDescendants([source], objects).length > 1;
}
