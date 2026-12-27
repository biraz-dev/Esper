import { cageForm } from './cage-fields';
import type { Mesh } from 'three';
import { cageDetailOf, junctionBlendMM, type CageRecord } from './cage-record';
import { cageAwaited, cageFailure, cageGridKey, cageOwnGrid, cageShown } from './cage-volumes';
import { eyeClosed } from './object-visibility';
import { CAGE_DETAIL_LEVELS, CAGE_LEAST_ROUND, cageDetailExportNote, cageDetailHint, cageLeastRoundNote, cageDetailOfFactor, cageDetailRefusal, cageExportFactor } from './volume-quality';

// What the Inspector says of a Cage's Detail (volume-quality.ts CAGE_DETAIL_LEVELS), from the grid it shows
// (cage-volumes.ts). A settled grid comes with its size at every level for its pose (cage-build.ts), so a level too fine
// for the Cage is refused beforehand, and one that would show more than it exports is said beforehand, as To SDF says
// them; both are judged on the Cage's settled pose only, and while that is still to come (a new Cage, one dragged, one
// whose level has just changed) the list waits. Not for a hidden Cage, which takes no part, so that the Inspector asks
// nothing for it (the scene's form may still have its grid made: sdf.ts describes every shape, hidden ones too, so the
// hint promises nothing about when, and says that it is hidden for as long as it is, its grid made or not), nor for
// one whose form could not be made, which says why: a lower level can still be chosen.

/** The scale a Cage is drawn at in the scene: the cube root of its volume's scale, as fine as keeps the count of its
 * grid's nodes where it is scaled unevenly (as Bake SDF counts a converted mesh's voxels). */
export function cageScale(mesh: Mesh): number {
  mesh.updateWorldMatrix(true, false);
  return Math.cbrt(Math.abs(mesh.matrixWorld.determinant()));
}

/** The settled grid `mesh` shows, where it is its own (its record's, at its level): the one the Inspector speaks of. A
 * hidden Cage's (`hidden`) is only read, never asked for. */
function settledGrid(mesh: Mesh, hidden: boolean) {
  const built = hidden ? cageOwnGrid(mesh) : cageShown(mesh)?.built;
  return built && !built.preview && built.sizes && !cageAwaited(mesh) ? built : undefined;
}

/** What the hint says of `unseen`, those of the `selected` Cages that are hidden, for as long as they are (the step of
 * the grids made follows it, cageDetailShown): 'Hidden: it takes no part until it is shown' where every one selected is
 * hidden; among others, the hidden ones named, as the note names a Cage ('Cage A is hidden: it takes no part until it is
 * shown'), two at most and then how many more, as the page names several elsewhere (object-visibility.ts namesOf:
 * 'Cage A and 2 more are hidden'). Singular or plural by the hidden ones, not by those selected. */
function hiddenHint(unseen: readonly Mesh[], selected: number): string {
  const several = unseen.length > 1, takes = several ? 'they take no part until they are shown' : 'it takes no part until it is shown';
  if (unseen.length === selected) return `Hidden: ${takes}`;
  const names = unseen.map((mesh, i) => mesh.name || (i ? 'a Cage' : 'A Cage'));
  return `${names.length <= 2 ? names.join(' and ') : `${names[0]} and ${names.length - 1} more`} ${several ? 'are' : 'is'} hidden: ${takes}`;
}

/**
 * What the Inspector shows of the Detail of `cages`, those selected: the level they have ('mixed' where they differ);
 * whether the list waits (one whose own settled grid has not come: the hint then says that it waits for the Cage's
 * form, or for the Cages' forms where several wait); the hint otherwise (the grid's step in the scene, a span where
 * several differ, and the Shell walls that hold at the step it exports at: cageDetailHint; from the grids made, after a
 * word that the hidden ones take no part until shown, hiddenHint, said for as long as one selected is hidden); and a
 * note: a Cage whose form could not be made at its level, and why, one built below the level it has, and why, or one
 * shown finer than it exports (the first such, named where several are selected); and `round`, the words under the
 * Junction blend where a Cage's blend lies under the least round of its grid (cageLeastRoundNote). `objects`: the
 * scene's, where a Cage's groups are found.
 */
export function cageDetailShown(cages: readonly Mesh[], objects: readonly Mesh[] = cages): { value: string; waits: boolean; hint: string; note?: string; round?: string } {
  const hidden = cages.map(mesh => eyeClosed(mesh, objects as Mesh[])), grids = cages.map((mesh, i) => settledGrid(mesh, hidden[i]));
  const levels = new Set(cages.map(mesh => cageDetailOf(mesh).id)), failures = cages.map(mesh => cageFailure(mesh));
  const value = levels.size === 1 ? [...levels][0] : 'mixed';
  // (The list waits while a Cage selected still waits for its form: the hint says so, of one or of several.)
  const waiting = cages.filter((_, i) => !grids[i] && failures[i] === undefined && !hidden[i]).length;
  if (!cages.length || waiting) return { value, waits: true, hint: waiting > 1 ? 'Waits for the Cages\' forms' : 'Waits for the Cage\'s form' };
  const made = cages.flatMap((mesh, i) => grids[i] ? [{ mesh, built: grids[i]! }] : []);
  // (Blend and least round both as the Junction blend box counts millimetres: before the Cage's scale.)
  const round = cageLeastRoundNote(made.map(({ mesh, built }) => ({ blend: junctionBlendMM(mesh.userData.cage as CageRecord), least: CAGE_LEAST_ROUND * built.voxel })));
  let hint = '';
  if (made.length) {
    const steps = made.map(({ mesh, built }) => built.voxel * cageScale(mesh));
    // (The walls that hold, at the step each exports at: its grid's, unless the mesher takes it coarser, as its
    // note says.)
    const exported = made.map(({ built }, i) => steps[i] * cageExportFactor(built.bounds.slice(0, 3), built.bounds.slice(3), built.voxel));
    // (And no thinner than the deepest value any keeps beside its surface, in the scene.)
    const kept = made.map(({ mesh, built }) => (built.kept ?? 0) * cageScale(mesh));
    hint = cageDetailHint(Math.min(...steps), Math.max(...steps), { wallStep: Math.max(...exported), kept: Math.max(...kept) });
  }
  // (The hidden ones are said to take no part for as long as they are hidden, the step of the grids made after it:
  // before, the words went as soon as a grid was made, which the scene's own form has made at once.)
  if (hidden.some(Boolean)) hint = [hiddenHint(cages.filter((_, i) => hidden[i]), cages.length), hint].filter(Boolean).join(' · ');
  for (const [i, mesh] of cages.entries()) {
    const built = grids[i], level = cageDetailOf(mesh), why = failures[i];
    // (A form that could not be made, in the words an export says of it, object-visibility.ts cagesLeftOut: the list
    // stays free, so that a lower level can be chosen.)
    if (why !== undefined) {
      const whose = cages.length > 1 ? `${mesh.name || 'A Cage'}'s form` : 'Its form';
      return { value, waits: false, hint, round, note: `${whose} could not be made at ${level.label} (${why.replace(/\.$/, '')}).` };
    }
    if (!built) continue;
    const said = built.factor < level.factor && built.short ? `Built at ${cageDetailOfFactor(built.factor)?.label ?? 'a lower Detail'}: ${built.short}.`
      : cageDetailExportNote(built.bounds.slice(0, 3), built.bounds.slice(3), built.sizes!, level.id);
    if (said) return { value, waits: false, hint, round, note: cages.length > 1 ? `${mesh.name || 'A Cage'}: ${said}` : said };
  }
  return { value, waits: false, hint, round };
}

/** Why `cages` cannot all take the level `id`, naming the one refused where several are selected; nothing where they
 * can. (While one's settled grid has not come its size is not known, and the list waits; a hidden one's is not asked
 * for here, and the level chosen is tried when its grid is made.) `objects`: as cageDetailShown. */
export function cageDetailRefusalOf(cages: readonly Mesh[], id: string, objects: readonly Mesh[] = cages): string | undefined {
  if (!CAGE_DETAIL_LEVELS.some(level => level.id === id)) return undefined;
  for (const mesh of cages) {
    const built = settledGrid(mesh, eyeClosed(mesh, objects as Mesh[]));
    const why = built && cageDetailRefusal(built.sizes!, id, cages.length > 1 ? mesh.name || 'one of these Cages' : 'this Cage');
    if (why) return why;
  }
  return undefined;
}

/** The key of the grid each of `cages` is made at: its record's content at its level (cage-volumes.ts cageGridKey).
 * Words said under Detail speak of the Cages as they were when said, and go once one of these changes (options.ts):
 * an Undo, a drag, a Junction blend or another level. Nothing is asked for. */
export function cageDetailKeys(cages: readonly Mesh[]): string[] {
  return cages.map(mesh => mesh.userData.cage ? cageGridKey(cageForm(mesh), cageDetailOf(mesh)) : '');
}
