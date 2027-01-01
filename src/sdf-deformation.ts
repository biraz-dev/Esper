import type { Mesh } from 'three';
import { normalizeField } from './field';
import { parentOf, withDescendants } from './hierarchy';
import { isInstance, isInstanceSource } from './instances';
import { bendTargets, bentBy, isCurve, isModifier, latticeData, latticeDivisions } from './modifier-objects';
import { scatterPieces } from './scatter';
import type { SDFDeformation } from './sdf-job';
import { isCuttingNull, isPanelNull, isShellNull, sdfSlicedSets } from './sdf-scope';
import { inUpdatePass, passMemo, passMemo2 } from './update-pass';

export { bendTargets, bentBy };

// (A soft Field moves its Cage's points and bends nothing, so the grouping rule does not count it: cage-fields.ts.)
const bender = (object: Mesh) => object.userData.kind === 'field' && !object.userData.field?.soft || object.userData.kind === 'lattice';
const cuts = (object: Mesh) => ['subtract', 'intersect'].includes(object.userData.sdf?.operation);
/** Whether `object` was drawn on the form after `bend` had bent it, and so is not bent by it (staysAsDrawn). */
const drawnSince = (object: Mesh, bend: Mesh) => !!(object.userData.unbentBy as string[] | undefined)?.includes(bend.uuid);
/** Whether a Field or a Lattice moves anything yet: one just made does not, until it is shaped. */
export function isShaped(bend: Mesh): boolean {
  if (bend.userData.kind === 'lattice') return latticeData(bend).offsets.some(value => value !== 0);
  const { strength, translation, rotation, scale } = normalizeField(bend.userData.field);
  return !!strength && (translation.some(value => value !== 0) || rotation.some(value => value !== 0) || scale.some(value => value !== 1));
}

/** Why `object` would change more than itself in a group of its own, where it was not asked to go, in words for the
 * footer, or null: a cutter (a shape or a group set to Subtract or Intersect) cuts all that stands in its group; a
 * Scatter with no surface picked covers what holds it, and a curve bends it; an instance with no source picked copies
 * what holds it or stands beside it. */
export function tiedToItsPlace(object: Mesh): string | null {
  const kind = object.userData.kind as string;
  if (cuts(object)) return 'cuts all that stands beside it';
  if (kind === 'scatter' && typeof object.userData.scatter?.targetId !== 'string') return 'covers what holds it';
  if (kind === 'curve' || kind === 'circle') return 'bends what holds it';
  if (kind === 'instance' && typeof object.userData.instanceSourceId !== 'string') return 'copies what holds it or stands beside it';
  return null;
}

/** What stands beside `roots` (all in one group, or all at the top) for another's sake, each with why in the footer's
 * words; in a group of its own, where it was not asked to go, it would stand there no longer. The shape that an
 * instance with no source picked copies from beside it: the first shape there (src/instances.ts), not counting the
 * roots, which go as asked (an instance among them finds what it copies where it goes; one beneath a shape copies
 * that shape, wherever it goes). And each piece of a Scatter: the shapes straight beneath it (src/scatter.ts). */
function neededInPlace<T extends Mesh>(roots: readonly T[], objects: T[]): Map<T, string> {
  const needed = new Map<T, string>(), level = roots.length ? parentOf(roots[0], objects) : null;
  const beside = objects.filter(object => parentOf(object, objects) === level && !roots.includes(object));
  if (level?.userData.kind === 'scatter') for (const piece of scatterPieces(level, objects) as T[]) if (beside.includes(piece)) needed.set(piece, `is a piece of ${level.name}`);
  if (!(level && isInstanceSource(level))) for (const copy of beside) if (isInstance(copy) && typeof copy.userData.instanceSourceId !== 'string') {
    const source = beside.find(object => object !== copy && isInstanceSource(object));
    if (source && !needed.has(source)) needed.set(source, `${copy.name} copies from beside it`);
  }
  return needed;
}

/** Why putting `roots` in a group that nobody asked for would change more than where they stand in the list, in words
 * for the footer, or null (a soft pull over several shapes: main-arrange.ts). `moving`: all that goes. `apart`: whether
 * the form stays as it is with what goes, cutters among it, in a group of its own (sdf.ts sdfStandsApart). `key`: the
 * key that groups. G does as it is told in each of these cases. */
export function regroupingTold<T extends Mesh>(roots: readonly T[], moving: readonly T[], objects: T[], apart: () => boolean, key = 'G'): string | null {
  const level = parentOf(roots[0], objects);
  if (roots.some(root => parentOf(root, objects) !== level)) {
    // (What holds each, beneath all that holds every one of them. A shape taken out of its group would lose the bends
    // it has there: so the groups are to be chosen, not G pressed.)
    const lines = roots.map(root => { const line = [root]; for (let above = parentOf(root, objects); above; above = parentOf(above, objects)) line.unshift(above); return line; });
    let deep = 0;
    while (lines.every(line => line.length > deep + 1 && line[deep] === lines[0][deep])) deep++;
    const holders = [...new Set(lines.map(line => line[deep]))], copying = holders.filter(isModifier);
    // (No pull takes hold of a Symmetry, a Radial or a Scatter as a whole: the shapes in one are pulled by themselves.)
    return copying.length ? `${names(copying)} ${copying.length > 1 ? 'hold' : 'holds'} some of the shapes chosen and not the others: pull them one at a time`
      : `the shapes chosen stand in different groups: choose ${names(holders)} to pull all they hold together`;
  }
  if (level?.userData.kind === 'scatter') return `they are pieces of ${level.name}`;
  const stay = objects.filter(object => parentOf(object, objects) === level && !moving.includes(object));
  // (Beneath a shape or in a Shell a cutter opens that one, and within a group that cuts, it shapes what cuts: there it
  // stays. Anywhere else it may go where the form stays as it is without it.)
  const opens = (above: T) => String(above.userData.kind).startsWith('sdf-') || isShellNull(above) || isPanelNull(above) || isCuttingNull(above) || isInstance(above);
  let within = !!level && opens(level);
  for (let above = level; above && !within; above = parentOf(above, objects)) within = isCuttingNull(above);
  const tied = roots.find(root => tiedToItsPlace(root) && (cuts(root) ? within || !apart() : level || stay.some(object => !bender(object))));
  if (tied) return `${tied.name} ${tiedToItsPlace(tied)}: press ${key} to group them first, if that is what you want`;
  const copy = stay.find(object => isInstance(object) && typeof object.userData.instanceSourceId !== 'string');
  if (copy && !(level && isInstanceSource(level)) && roots.includes(stay.concat(roots).sort((a, b) => objects.indexOf(a) - objects.indexOf(b)).find(object => object !== copy && isInstanceSource(object))!)) return `${copy.name} copies one of them from beside it: press ${key} to group them first`;
  return null;
}

/**
 * What goes into a new group with `roots` (what was asked for, none inside another) so that nothing loses its bend: a
 * Field or a Lattice bends only its parent, or what stands beside it by name.
 *
 * `gather`: the new group is a plain one where all the roots stand (in one group, or all at the top), so that what
 * joins them is subject to all it was before: a Field or Lattice there that bends some of them by name goes in with
 * them, and so does all else it bends there, and every other Field or Lattice that bends what comes, and so on (G, the
 * cut tools). Otherwise (G across groups; Shell, Lattice, Symmetry, Radial, Scatter and Bake SDF over a selection) one
 * beside a root that bends it by name goes in only when all it bends goes in anyway, and all it holds: what stands
 * beneath it goes where it goes, and there that would be hollowed, mirrored, hidden or taken out of its group, not
 * asked for (a plain group where it stood changes nothing for what it holds). Never brought in: what is tied to
 * its place (tiedToItsPlace), nor what another needs where it stands (neededInPlace: the shape an instance with no
 * source picked copies from beside it, a piece of a Scatter); a Field or Lattice that would bring one in stays where it
 * is, and so what was not asked for keeps every bend it had. One that bends the group it stands in stays too (where the
 * new group stands in that group, it bends that too).
 *
 * Nor is a piece of a Slice brought into a new group that holds a cutter (one of the roots, hidden or not, or with
 * `cutter` the cut tools' own) unless every piece it is kept apart from goes there too. Marked pieces join with no
 * blend only while they stand in the same group, and a group with a cutter of its own counts as one (sdf-scope.ts):
 * there the piece would blend with its other side, neither of them asked for. So a set of sliced pieces comes whole or
 * not at all: the Field or Lattice that would bring one piece alone stays where it is, as one that would bring a
 * cutter does, while two that bring a piece each bring the set between them. A plain new group parts nothing, and a
 * piece comes into it as any shape does.
 *
 * `moving`: the roots that go, then what comes with them, in the order it came. `stays`: Fields and Lattices among the
 * roots that stay where they are, each with why: one that bends its group, or would take its bend from what does not
 * move, or bring in what is tied to its place or a sliced piece without its other side. `left`: those beside that stay
 * where they are, each with what it bends that moves, and so loses its bend, and why it does not come along.
 */
export function keepingBends<T extends Mesh>(roots: readonly T[], objects: T[], gather: boolean, cutter = false) {
  // `barred`: what may not come, each with why in the footer's words. From the start, what another needs where it
  // stands (only gathering brings in a shape that was not asked for). Then found by trying: first all that the bends
  // ask for; then, while a set of sliced pieces would come in part, again without what came unasked and holds a piece
  // of it. Where the first try parts no set, the answer is the first try's.
  const sets = gather && (cutter || roots.some(cuts)) ? sdfSlicedSets(objects) : [];
  const barred = gather ? neededInPlace(roots, objects) : new Map<T, string>();
  for (;;) {
    const kept = bendsKept(roots, objects, gather, barred), known = barred.size;
    const all = new Set(withDescendants(kept.moving, objects));
    const parted = sets.filter(pieces => pieces.some(piece => all.has(piece)) && !pieces.every(piece => all.has(piece)));
    if (parted.length) for (const object of kept.moving) if (!roots.includes(object)) {
      const held = new Set(withDescendants([object], objects)), set = parted.find(pieces => pieces.some(piece => held.has(piece)));
      if (set) barred.set(object, `${set.includes(object) ? '' : 'holds a sliced piece that '}would no longer be kept apart from its other side`);
    }
    if (barred.size === known) return kept;
  }
}

/** keepingBends, with `barred` (what may not come, each with why) counted as tied to its place. */
function bendsKept<T extends Mesh>(roots: readonly T[], objects: T[], gather: boolean, barred: ReadonlyMap<T, string>) {
  const moving = [...roots], stays: { bend: T; why: string }[] = [], held = new Map<T, string>();
  const stay = (bend: T, why: string) => { stays.push({ bend, why }); moving.splice(moving.indexOf(bend), 1); };
  for (const root of roots) {
    const parent = parentOf(root, objects);
    // (Beneath a shape it bends that shape, the usual place of a Lattice made over one; in a group, all the group holds.)
    if (bender(root) && parent && bendTargets(root, objects).includes(parent)) stay(root, isModifier(parent) || parent.userData.kind === 'null' ? `it bends all ${parent.name} holds`
      : `it bends ${parent.name}${objects.some(object => parentOf(object, objects) === parent && !bender(object)) ? ' and all it holds' : ''}`);
  }
  // Those that bend what stands beside them, not their own group, each with what it bends.
  const sideways = new Map<T, T[]>();
  for (const bend of objects) if (bender(bend) && !stays.some(entry => entry.bend === bend)) {
    const level = parentOf(bend, objects), bent = bendTargets(bend, objects) as T[];
    if (!(level && bent.includes(level as T))) sideways.set(bend, bent);
  }
  // Those among the roots not yet known to go: until then they count as staying, so that what another brings in
  // takes them along, and all they would bring: else a shape brought in could lose the bend of one that has to stay.
  const open = new Set(roots.filter(root => sideways.has(root)));
  const going = (object: T) => moving.includes(object) && !open.has(object);
  // What comes with `bend`: what it bends that is not going yet; where gathering, every other one that bends that,
  // and what that one bends, and so on.
  const along = (bend: T) => {
    const coming = [bend];
    for (let index = 0; index < coming.length; index++) {
      const at = coming[index], bent = sideways.get(at);
      if (bent) coming.push(...bent.filter(target => !going(target) && !coming.includes(target)));
      else if (gather) for (const [other, its] of sideways) if (its.includes(at) && !going(other) && !coming.includes(other)) coming.push(other);
    }
    return coming.slice(1);
  };
  for (let grew = true; grew;) {
    grew = false;
    for (const [bend, bent] of sideways) {
      const asked = open.has(bend);
      if (stays.some(entry => entry.bend === bend) || !asked && (moving.includes(bend) || !bent.some(target => moving.includes(target)))) continue;
      // (Under something new, all that such a one holds would go with it: there one that was not asked for stays
      // where it is while it holds what is not going anyway. It is looked at again when more is known to go.)
      if (!gather && !asked && objects.some(object => parentOf(object, objects) === bend && !moving.includes(object))) continue;
      const coming = along(bend), tied = coming.find(object => tiedToItsPlace(object)) ?? coming.find(object => barred.has(object));
      const why = tied && (tiedToItsPlace(tied) ?? barred.get(tied));
      open.delete(bend);
      if (gather ? tied : coming.length) {
        // ("too" only where it bends something else as well: something that goes, or more than the one tied to its place.)
        const because = !gather || !tied ? `it bends ${names(coming)}${bent.some(target => !coming.includes(target)) ? ' too' : ''}`
          : bent.includes(tied) ? `it bends ${tied.name}${bent.length > 1 ? ' too' : ''}, which ${why}` : `it would bring ${tied.name} along, which ${why}`;
        if (asked) stay(bend, because); else held.set(bend, because);
        continue;
      }
      // (One asked for that comes along with it is known to go now.)
      for (const object of coming) open.delete(object);
      const more = [...asked ? [] : [bend], ...coming].filter(object => !moving.includes(object));
      moving.push(...more);
      if (more.length) grew = true;
    }
  }
  const left = objects.flatMap(bend => {
    const bent = sideways.get(bend);
    if (!bent || moving.includes(bend) || stays.some(entry => entry.bend === bend)) return [];
    const lost = bent.filter(target => moving.includes(target));
    return lost.length ? [{ bend, lost, why: held.get(bend) }] : [];
  });
  return { moving, stays, left };
}

/** `list`'s names, as a footer says them: "A", "A and B", "A, B and C", "A, B and 3 more". */
export function names(list: readonly { name: string }[]): string {
  const shown = list.length > 4 ? [...list.slice(0, 2).map(item => item.name), `${list.length - 2} more`] : list.map(item => item.name);
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0] ?? '';
}

/** What bends each shape now, and the Fields and Lattices there are: what changedBends compares with, after a change. */
export type Bends = { of: Map<Mesh, Mesh[]>; benders: Set<Mesh> };
export function bendsOf(objects: Mesh[]): Bends {
  // (In one pass, update-pass.ts: what each Field and Lattice bends is worked out once, not once for every shape. Every
  // command that names a changed bend reads this before and after, a move in the Scene list and Delete among them.)
  return inUpdatePass(() => ({ of: new Map(objects.filter(object => !isModifier(object) && object.userData.kind !== 'null').map(object => [object, deformers(object, objects)])),
    benders: new Set(objects.filter(bender)) }));
}

/** What a footer says of the bends that changed since `before` (bendsOf): the shapes that a Field or Lattice bent and
 * bends no longer, then those that one bends now and did not before; and how many such bends there are (0 and ''
 * where none changed). Only of a Field or Lattice that was there before: what a new one bends is what it was made for. */
export function changedBends(before: Bends, objects: Mesh[]): { words: string; count: number } {
  const lost = new Map<Mesh, Mesh[]>(), gained = new Map<Mesh, Mesh[]>();
  const note = (changed: Map<Mesh, Mesh[]>, bend: Mesh, shape: Mesh) => changed.set(bend, [...changed.get(bend) ?? [], shape]);
  inUpdatePass(() => {
    for (const [shape, was] of before.of) if (objects.includes(shape)) {
      const now = deformers(shape, objects);
      for (const bend of was) if (!now.includes(bend) && objects.includes(bend)) note(lost, bend, shape);
      for (const bend of now) if (!was.includes(bend) && before.benders.has(bend)) note(gained, bend, shape);
    }
  });
  const said = (changed: Map<Mesh, Mesh[]>, how: string) => [...changed].map(([bend, shapes]) => `${names(shapes)} ${shapes.length > 1 ? 'are' : 'is'} ${how} ${bend.name}`);
  return { words: [...said(lost, 'no longer bent by'), ...said(gained, 'now bent by')].join(' · '),
    count: [...lost.values(), ...gained.values()].reduce((sum, shapes) => sum + shapes.length, 0) };
}

/** The footer's words for the bends lost or gained since `before` (bendsOf), with the key that puts them back, or ''. */
export function changedBendsLine(before: Bends, objects: Mesh[], undo: string): string {
  const { words, count } = changedBends(before, objects);
  return count ? `${words} · ${undo} puts ${count > 1 ? 'them' : 'it'} back` : '';
}

/**
 * Before `removed` leave the scene, what they hold moving up into their places (Ungroup, Delete): each Field or Lattice
 * that bends one of them, as its parent or by name, is set to bend by name what that one held, which comes to stand
 * beside it; so it bends just what it bent before. Nothing moves. One whose aims leave nothing behind is left as it is,
 * but for one that bent the group it stood in and comes to stand in another: that one is set to bend nothing.
 * A name it keeps for a shape that stands elsewhere stays in its list, where it stood: moved back beside it, that
 * shape is bent again, as before.
 */
export function reaimAtRemoved(removed: readonly Mesh[], objects: Mesh[]): void {
  const gone = new Set(removed);
  const standing = (object: Mesh) => { let parent = parentOf(object, objects); while (parent && gone.has(parent)) parent = parentOf(parent, objects); return parent; };
  for (const bend of objects) if (bender(bend) && !gone.has(bend)) {
    const named: string[] | null = bend.userData.kind === 'lattice' ? latticeData(bend).targets : bend.userData.fieldTargets ?? null;
    const parent = parentOf(bend, objects), aims = named === null ? parent ? [parent] : [] : bendTargets(bend, objects), place = standing(bend);
    const held = (aim: Mesh) => {
      const beneath = new Set(withDescendants([aim], objects));
      return objects.filter(object => beneath.has(object) && object !== bend && !gone.has(object) && !bender(object) && !drawnSince(object, bend) && standing(object) === place);
    };
    const aimAt = (targets: string[]) => {
      if (bend.userData.kind === 'lattice') bend.userData.lattice = { ...bend.userData.lattice, targets };
      else bend.userData.fieldTargets = targets;
    };
    if (!aims.some(aim => gone.has(aim) && held(aim).length)) {
      // One that bent the group it stood in, which held nothing for it to name: where another group stands above, it
      // would come to bend that one and all it holds, which nobody chose. It is aimed at nothing, and bends nothing,
      // as before. (At the top there is nothing it could come to bend: there it is left as it was, and bends a group
      // again once it is put into one. A shape that goes with all it holds leaves its name behind, as it always has.)
      if (named === null && parent && gone.has(parent) && place) aimAt([]);
      continue;
    }
    const live = new Map(aims.map(aim => [aim.uuid, aim]));
    const targets = [...new Set((named ?? [...live.keys()]).flatMap(id => { const aim = live.get(id); return aim && gone.has(aim) ? held(aim).map(object => object.uuid) : [id]; }))];
    aimAt(targets);
  }
}

// Match the editable graph's child/sibling bindings. Render decorations are
// Object3D children, not modeling objects, and never enter this stack.
export function scopedModifiers(mesh: Mesh, objects: Mesh[]): Mesh[] {
  // The scene's lattices, Fields and curves, and what each lattice or Field
  // bends, worked out once per update pass (update-pass.ts).
  const candidates = passMemo('scoped-modifiers', objects, () => ({
    // (A soft Field bends no clay: it moves the points of the Cage it stands under, cage-fields.ts, and the Cage's
    // form is made with that move in it. So it is none of a shape's deformers, in the display, a bake or an export.)
    deformers: objects.filter(object => object.userData.kind === 'lattice' || object.userData.kind === 'field' && !object.userData.field?.soft),
    curves: objects.filter(isCurve),
  }));
  const stack: Mesh[] = [];
  for (const modifier of candidates.deformers) {
    const bent = passMemo2('modifier-targets', objects, modifier, () => bentBy(modifier, objects));
    if (bent.has(mesh)) stack.push(modifier);
  }
  stack.push(...candidates.curves.filter(modifier => parentOf(modifier, objects) === mesh));
  const visited = new Set<Mesh>();
  for (let parent = parentOf(mesh, objects); parent && !visited.has(parent); parent = parentOf(parent, objects)) {
    visited.add(parent);
    if (parent.userData.kind === 'symmetry' || parent.userData.kind === 'radial') stack.push(parent);
  }
  return stack.filter(modifier => {
    modifier.updateWorldMatrix(true, false);
    return !(Math.abs(modifier.matrixWorld.determinant()) < 1e-12);
  });
}

/** The lattices and Fields bending an SDF, in order, whatever their current settings. */
export function deformers(mesh: Mesh, objects: Mesh[]): Mesh[] {
  return scopedModifiers(mesh, objects).filter(modifier => modifier.userData.kind === 'lattice' || modifier.userData.kind === 'field');
}

/** `mesh`, just drawn on a form as that shows and put into the scene, stays where it was drawn: what bends it there by
 * now does not (bentBy). (One that is not shaped yet has not made the form what it is, and bends both once it is.) */
export function staysAsDrawn(mesh: Mesh, objects: Mesh[]): void {
  const bending = deformers(mesh, objects).filter(isShaped);
  if (bending.length) mesh.userData.unbentBy = bending.map(bend => bend.uuid);
}

/** How far, in world units, a lattice moves any point: no farther than its
 * farthest moved cage point (its weights are positive and sum to one). */
export function latticeReach(lattice: Mesh): number {
  lattice.updateWorldMatrix(true, false);
  const e = lattice.matrixWorld.elements, offsets = latticeData(lattice).offsets;
  let reach = 0;
  for (let i = 0; i + 2 < offsets.length; i += 3) {
    const [x, y, z] = [offsets[i], offsets[i + 1], offsets[i + 2]];
    reach = Math.max(reach, Math.hypot(e[0] * x + e[4] * y + e[8] * z, e[1] * x + e[5] * y + e[9] * z, e[2] * x + e[6] * y + e[10] * z));
  }
  return reach;
}

export function deformationDescriptor(mesh: Mesh, objects: Mesh[]): SDFDeformation[] | undefined {
  return passMemo2('deformation-descriptor', objects, mesh, () => describeDeformation(mesh, objects));
}
function describeDeformation(mesh: Mesh, objects: Mesh[]): SDFDeformation[] | undefined {
  const result: SDFDeformation[] = [];
  for (const modifier of deformers(mesh, objects)) if (isShaped(modifier)) {
    const common = { id: modifier.uuid, matrix: modifier.matrixWorld.toArray() };
    result.push(modifier.userData.kind === 'field' ? { ...common, kind: 'field', data: normalizeField(modifier.userData.field) }
      : { ...common, kind: 'lattice', offsets: [...latticeData(modifier).offsets], divisions: [...latticeDivisions(modifier)] });
  }
  return result.length ? result : undefined;
}
