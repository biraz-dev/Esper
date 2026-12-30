import type { Mesh } from 'three';

// Keep model transforms in world space, as the existing tools expect. Parent IDs
// define the object hierarchy; tools apply each parent's delta to its descendants.
// Render-only outline children remain independent of the modeling hierarchy.
type Lookup = { length: number; byId: Map<string, number> };
const lookups = new WeakMap<Mesh[], Lookup>();

function lookup(objects: Mesh[]): Lookup {
  const byId = new Map<string, number>();
  objects.forEach((object, index) => { if (!byId.has(object.uuid)) byId.set(object.uuid, index); });
  const value = { length: objects.length, byId };
  lookups.set(objects, value);
  return value;
}

export function parentOf<T extends Mesh>(object: Mesh, objects: T[]): T | null {
  const id = object.userData.parentId;
  if (!id) return null;
  let index = lookups.get(objects);
  if (!index || index.length !== objects.length) index = lookup(objects);
  let slot = index.byId.get(id);
  // Objects and parent IDs may be edited directly by restore/paste. Validate a
  // cached slot instead of trusting array length or requiring caller versions.
  if (slot === undefined || objects[slot]?.uuid !== id) {
    slot = lookup(objects).byId.get(id);
  }
  return slot === undefined ? null : objects[slot];
}

export function withDescendants<T extends Mesh>(selected: T[], objects: T[]): T[] {
  const included = new Set(selected);
  // Build once per traversal: O(n) even for a reverse-ordered deep chain. A
  // fresh children map also observes direct parentId mutations immediately.
  const ids = new Set(objects.map(object => object.uuid));
  const children = new Map<string, T[]>();
  for (const object of objects) {
    const parent = object.userData.parentId;
    if (!parent || !ids.has(parent)) continue;
    const siblings = children.get(parent) ?? [];
    siblings.push(object); children.set(parent, siblings);
  }
  const queue = [...included];
  for (let index = 0; index < queue.length; index++) {
    for (const child of children.get(queue[index].uuid) ?? []) {
      if (included.has(child)) continue;
      included.add(child); queue.push(child);
    }
  }
  return [...included];
}

/** Those of `chosen` that stand beneath no other of them: what one holds goes with it. */
export function topmost<T extends Mesh>(chosen: readonly T[], objects: T[]): T[] {
  const among = new Set<Mesh>(chosen);
  return chosen.filter(object => {
    for (let above = parentOf(object, objects), steps = 0; above && steps <= objects.length; above = parentOf(above, objects), steps++) if (among.has(above)) return false;
    return true;
  });
}

// Takes an object out of the scene's list. One that is not in it (a selection
// that outlived its object, say) changes nothing: a bare splice at indexOf's
// -1 would take the last object of the list in its place.
export function dropFromList<T>(object: T, objects: T[]) {
  const index = objects.indexOf(object);
  if (index >= 0) objects.splice(index, 1);
}

// Validate the whole operation first: a rejected drop must never partially parent.
export function reparent(children: Mesh[], parent: Mesh | null, objects: Mesh[]): boolean {
  if (!children.length || children.some(child => !objects.includes(child))) return false;
  if (parent && (!objects.includes(parent) || withDescendants(children, objects).includes(parent))) return false;
  if (children.every(child => parentOf(child, objects) === parent)) return false;
  for (const child of children) child.userData.parentId = parent?.uuid ?? null;
  return true; // World transforms and geometry are unchanged.
}

// Dropping onto the current parent lifts the branch beside it. Other targets
// become the new parent; validation remains centralized in reparent().
export function parentForDrop(object: Mesh, target: Mesh | null, objects: Mesh[]): Mesh | null {
  return target && parentOf(object, objects) === target ? parentOf(target, objects) : target;
}

// Row-edge drops adopt the target's parent and insert beside it. A null target
// moves the branch to the end of the scene roots (the list's empty space).
export function reorderObject<T extends Mesh>(object: T, target: T | null, before: boolean, objects: T[]): boolean {
  if (!objects.includes(object) || (target && (!objects.includes(target) || withDescendants([object], objects).includes(target)))) return false;
  const parent = target ? parentOf(target, objects) : null;
  const previousParent = parentOf(object, objects);
  const previous = [...objects];
  object.userData.parentId = parent?.uuid ?? null;
  objects.splice(objects.indexOf(object), 1);
  const index = target ? objects.indexOf(target) + (before ? 0 : 1) : objects.length;
  objects.splice(index, 0, object);
  return previousParent !== parent || previous.some((mesh, i) => mesh !== objects[i]);
}
