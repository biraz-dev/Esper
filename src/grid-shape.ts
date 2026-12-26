// Shapes whose distance comes from a grid rather than a formula: a converted
// mesh (To SDF, Bake SDF), whose grid is made from the mesh it keeps, and a
// Cage, whose grid the cage engine makes from its points and cells
// (docs/cage-in-esper.md). Everywhere Esper handles one, it handles the
// other, so the page's code asks this file, not the kinds' names: only here,
// and in the few places about a converted mesh's own mesh (the list in
// scripts/grid-shape-names.test.mjs, each with its reason), may they be named.
// (No imports: everything that asks can import this file.)

/** The kinds of the shapes whose distance comes from a grid. */
export type GridShapeKind = 'sdf-volume' | 'sdf-cage';
export const GRID_SHAPE_KINDS: readonly GridShapeKind[] = ['sdf-volume', 'sdf-cage'];
/** A Cage's kind, for the code that makes one. */
export const CAGE_KIND = 'sdf-cage' satisfies GridShapeKind;
/** How many millimetres one of the cage lab's units is (question 3 of the
 * note): a Cage's own frame is the lab's, read at this size, and its
 * transform places it as any shape's does, at Scale 1 when new. */
export const CAGE_MM_PER_UNIT = 25;

type Kinded = { userData: { kind?: unknown } };

/** Whether `kind` is a distance-grid shape's. */
export function isGridShapeKind(kind: unknown): kind is GridShapeKind {
  return kind === 'sdf-volume' || kind === 'sdf-cage';
}
/** Whether `object` is a distance-grid shape: a converted mesh or a Cage. */
export function isGridShape(object: Kinded): boolean {
  return isGridShapeKind(object.userData.kind);
}
/** Whether `object` is a Cage. */
export function isCage(object: Kinded): boolean {
  return object.userData.kind === CAGE_KIND;
}
/** How the display lights a distance-grid shape's curves (volume-shading.ts): a converted mesh's smoothly where its
 * Smooth shading is ticked, since a mesh made for its flat faces must keep them; a Cage's without a tick, its form being
 * a smooth surface, and by the rule's nearest readings alone. (Lit as before, whatever curves tighter than about seven
 * cells shows flat facets a cell wide. A Cage still is where a Field bends its group, and any shape where another one
 * decides the surface.) */
export function smoothLight(object: Kinded): boolean | 'nearest' {
  return isCage(object) ? 'nearest' : (object.userData as { volume?: { smoothShading?: unknown } }).volume?.smoothShading === true;
}
