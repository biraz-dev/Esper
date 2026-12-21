import type { Mesh } from 'three';
import { cageDetailOf } from './cage-record';
import { cageAwaited, cageShown } from './cage-volumes';
import { CAGE_DETAIL_LEVELS, cageDetailExportNote, cageDetailHint, cageDetailOfFactor, cageDetailRefusal, cageExportFactor } from './volume-quality';

// What the Inspector says of a Cage's Detail (volume-quality.ts CAGE_DETAIL_LEVELS), from the grid it shows
// (cage-volumes.ts). A settled grid comes with its size at every level for its pose (cage-build.ts), so a level too fine
// for the Cage is refused beforehand, and one that would show more than it exports is said beforehand, as To SDF says
// them; both are judged on the Cage's settled pose only, and while that is still to come (a new Cage, one dragged, one
// whose level has just changed) the list waits.

/** The scale a Cage is drawn at in the scene: the cube root of its volume's scale, as fine as keeps the count of its
 * grid's nodes where it is scaled unevenly (as Bake SDF counts a converted mesh's voxels). */
export function cageScale(mesh: Mesh): number {
  mesh.updateWorldMatrix(true, false);
  return Math.cbrt(Math.abs(mesh.matrixWorld.determinant()));
}

/** The settled grid `mesh` shows, where it is its own (its record's, at its level): the one the Inspector speaks of. */
function settledGrid(mesh: Mesh) {
  const built = cageShown(mesh)?.built;
  return built && !built.preview && built.sizes && !cageAwaited(mesh) ? built : undefined;
}

/**
 * What the Inspector shows of the Detail of `cages`, those selected: the level they have ('mixed' where they differ);
 * whether the list waits (one whose own settled grid has not come); the hint (the grid's step in the scene, a span where
 * several differ, and the Shell walls that hold at the step it exports at, warning where its own branches meet:
 * cageDetailHint); and a note: a Cage built below the level it has, and why,
 * or one shown finer than it exports (the first such, named where several are selected).
 */
export function cageDetailShown(cages: readonly Mesh[]): { value: string; waits: boolean; hint: string; note?: string } {
  const levels = new Set(cages.map(mesh => cageDetailOf(mesh).id)), grids = cages.map(settledGrid);
  const value = levels.size === 1 ? [...levels][0] : 'mixed';
  if (!cages.length || grids.some(built => !built)) return { value, waits: true, hint: 'Waits for the Cage\'s form' };
  const steps = grids.map((built, i) => built!.voxel * cageScale(cages[i]));
  // (The walls that hold, at the step each exports at: its grid's, unless the mesher takes it coarser, as its note says.)
  const exported = grids.map((built, i) => steps[i] * cageExportFactor(built!.bounds.slice(0, 3), built!.bounds.slice(3), built!.voxel));
  const hint = cageDetailHint(Math.min(...steps), Math.max(...steps),
    { wallStep: Math.max(...exported), meets: grids.some(built => (built!.contacts ?? 0) > 0), several: cages.length > 1 });
  for (const [i, mesh] of cages.entries()) {
    const built = grids[i]!, level = cageDetailOf(mesh);
    const said = built.factor < level.factor && built.short ? `Built at ${cageDetailOfFactor(built.factor)?.label ?? 'a lower Detail'}: ${built.short}.`
      : cageDetailExportNote(built.bounds.slice(0, 3), built.bounds.slice(3), built.sizes!, level.id);
    if (said) return { value, waits: false, hint, note: cages.length > 1 ? `${mesh.name || 'A Cage'}: ${said}` : said };
  }
  return { value, waits: false, hint };
}

/** Why `cages` cannot all take the level `id`, naming the one refused where several are selected; nothing where they
 * can. (While one's settled grid has not come its size is not known, and the list waits.) */
export function cageDetailRefusalOf(cages: readonly Mesh[], id: string): string | undefined {
  if (!CAGE_DETAIL_LEVELS.some(level => level.id === id)) return undefined;
  for (const mesh of cages) {
    const built = settledGrid(mesh);
    const why = built && cageDetailRefusal(built.sizes!, id, cages.length > 1 ? mesh.name || 'one of these Cages' : 'this Cage');
    if (why) return why;
  }
  return undefined;
}
