import * as THREE from 'three';
import { softShareAt } from './cage-fields';
import { SOFT_LEAST_WEIGHT } from './cage-soft';
import type { FieldData, WholeMember } from './field';
import { applyTransform, captureTransform } from './group-transform';
import { parentOf, withDescendants } from './hierarchy';
import { isLocator } from './locator';
import { isCurve } from './modifier-objects';
import { worldPivotPosition } from './pivot';
import { isCuttingNull, isSDFOperator } from './sdf-scope';

// Fields that move shapes whole (docs/soft-selection.md, Object): each shape in reach goes by its share of the Field's
// move, by where its own pivot stood, and is not bent. For scattering and arranging.
//
// A shape's own place (its matrix) is always the place it shows at, so that everything that reads a place (the
// display, the gizmo, a press, snapping, Align, an export, a file) has it right with nothing to know of Fields. The
// Field keeps each shape's share of its move (`whole`, by id), and by it the move can be taken back, or made anew:
// where a Field is changed, hidden, shown or deleted, the shapes it moves go from where the old one put them to where
// the new one does (`update`). A shape moved by hand keeps its share, and stays where the hand put it. One moved
// together with its Field (their group moved) is moved by it as before, there.

/** A Field that moves shapes whole. */
export const isWholeField = (object: THREE.Object3D): boolean => object.userData.kind === 'field' && !!(object.userData.field as FieldData | undefined)?.whole && !!object.userData.field.soft;

/** A kind of row that a Field can carry: a shape, a group, or what copies or mirrors what it holds; not what only
 * bends something, nor a curve, whose place says how it bends. */
export const isCarried = (object: THREE.Object3D): boolean => object.userData.kind !== 'field' && object.userData.kind !== 'lattice' && !isCurve(object);

const IDENTITY = new THREE.Matrix4();
/** What a Field standing at `matrix` does in the world to a shape that takes `weight` of its move, or null for
 * nothing. (No scale goes to nothing or past it: the shape could not be brought back.) */
export function wholeChange(matrix: THREE.Matrix4, data: FieldData, weight: number): THREE.Matrix4 | null {
  if (!(weight >= SOFT_LEAST_WEIGHT) || !(Math.abs(matrix.determinant()) > 1e-12)) return null;
  const travel = new THREE.Vector3(...data.translation as [number, number, number]).multiplyScalar(weight);
  const turns = data.rotation.some(value => value !== 0), scales = data.scale.some(value => value !== 1);
  if (!turns && !scales) {
    if (!(travel.lengthSq() > 0)) return null;
    travel.applyMatrix3(new THREE.Matrix3().setFromMatrix4(matrix));
    return new THREE.Matrix4().makeTranslation(travel.x, travel.y, travel.z);
  }
  const [rx, ry, rz] = data.rotation.map(angle => angle * weight * Math.PI / 180), scale = data.scale.map(value => 1 + weight * (Math.max(.001, value) - 1));
  const change = new THREE.Matrix4().compose(travel, new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'XYZ')), new THREE.Vector3(...scale as [number, number, number]));
  return change.premultiply(matrix).multiply(matrix.clone().invert());
}

/** How much of a Field's move a shape whose pivot stands at `at` takes, by the falloff alone (its Strength comes on top). */
export function wholeShare(matrix: THREE.Matrix4, data: FieldData, at: THREE.Vector3): number {
  if (!data.soft || !(Math.abs(matrix.determinant()) > 1e-12)) return 0;
  return softShareAt(data.soft.core, data.radius, data.soft.curve, at.clone().applyMatrix4(matrix.clone().invert()));
}

/** What stands in `parent`, or at the top, that a Field can carry and that is on show (neither hidden nor isolated out). */
export function besideRow<T extends THREE.Mesh>(parent: THREE.Mesh | null, objects: T[]): T[] {
  return objects.filter(object => isCarried(object) && object.userData.hidden !== true && object.userData.isolatedOut !== true && parentOf(object, objects) === parent);
}

/** All that a Field moves, each object with the member it goes with: the nearest of the shapes the Field moves that holds
 * it, or is it. A shape put since into a group of its own with what cuts it (a cut makes such a group) takes those
 * cutters along, so that the cut stays where it is on the shape; any other thing in a group with it stays. */
export function movedBy(data: Pick<FieldData, 'whole'>, level: THREE.Mesh | null, objects: THREE.Mesh[]): Map<THREE.Mesh, WholeMember> {
  const members = new Map(data.whole!.map(member => [member.id, member])), found = new Map<THREE.Mesh, WholeMember | null>(), moved = new Map<THREE.Mesh, WholeMember>();
  for (const object of objects) {
    const path: THREE.Mesh[] = [];
    let at: THREE.Mesh | null = object, owner: WholeMember | null = null;
    while (at && !path.includes(at)) {
      const known = found.get(at);
      if (known !== undefined) { owner = known; break; }
      path.push(at);
      const own = members.get(at.uuid);
      if (own) { owner = own; break; }
      at = parentOf(at, objects);
    }
    for (const each of path) found.set(each, owner);
    if (owner) moved.set(object, owner);
  }
  for (const shape of objects) {
    const member = members.get(shape.uuid);
    if (!member || member.deep || parentOf(shape, objects) === level) continue;
    const path: THREE.Mesh[] = [];
    let top = parentOf(shape, objects);
    while (top && top !== level && !path.includes(top)) { path.push(top); top = parentOf(top, objects); }
    if (top !== level || !path.length || !path.every(isLocator)) continue;
    const rest = withDescendants([path.at(-1)!], objects).filter(object => found.get(object) !== member && !path.includes(object));
    const cuts = (object: THREE.Mesh) => { for (let at: THREE.Mesh | null = object; at && !path.includes(at); at = parentOf(at, objects)) if (isSDFOperator(at) || isCuttingNull(at)) return true; return false; };
    if (rest.every(object => !found.get(object) && cuts(object))) for (const object of [...path, ...rest]) if (!moved.has(object)) moved.set(object, member);
  }
  return moved;
}

type Known = { id: string; level: string | null; matrix: THREE.Matrix4; data: FieldData; on: boolean };
const near = (a: THREE.Matrix4, b: THREE.Matrix4) => a.elements.every((value, i) => Math.abs(value - b.elements[i]) <= 1e-7 * (1 + Math.abs(b.elements[i])));
const alike = (a: FieldData, b: FieldData) => a === b || a.radius === b.radius && a.strength === b.strength && a.soft!.curve === b.soft!.curve
  && ([['translation', 3], ['rotation', 3], ['scale', 3]] as const).every(([key]) => a[key].every((value, i) => value === b[key][i]))
  && (a.soft!.core === b.soft!.core || a.soft!.core.length === b.soft!.core.length && a.soft!.core.every((value, i) => value === b.soft!.core[i]))
  && (a.whole === b.whole || a.whole!.length === b.whole!.length && a.whole!.every((member, i) => member.id === b.whole![i].id && member.share === b.whole![i].share && member.deep === b.whole![i].deep));
const reaches = (a: FieldData, b: FieldData) => a.radius === b.radius && a.soft!.curve === b.soft!.curve
  && (a.soft!.core === b.soft!.core || a.soft!.core.length === b.soft!.core.length && a.soft!.core.every((value, i) => value === b.soft!.core[i]));

/** (`isApart`: what stands among the shapes and is none, the picture board.) */
export function createWholeFields(objects: THREE.Mesh[], isApart: (object: THREE.Mesh) => boolean = () => false) {
  // The whole Fields as the scene last had them, in the list's order; the Fields there that moved none whole; and
  // where each shape they move stood then.
  let known: Known[] = [], plain = new Set<string>(), places = new Map<string, THREE.Matrix4>();
  const read = (): Known[] => objects.filter(isWholeField).map(field => {
    field.updateWorldMatrix(true, false);
    return { id: field.uuid, level: parentOf(field, objects)?.uuid ?? null, matrix: field.matrixWorld, data: field.userData.field as FieldData, on: field.userData.hidden !== true };
  });
  /** Takes the scene as it stands: every shape is where its Fields have put it (Undo, an opened project, a gesture's end). */
  function adopt() {
    known = read().map(field => ({ ...field, matrix: field.matrix.clone() }));
    plain = new Set(objects.filter(object => object.userData.kind === 'field' && !isWholeField(object)).map(field => field.uuid));
    places = new Map();
    if (!known.length) return;
    const ids = new Set(known.flatMap(field => field.data.whole!.map(member => member.id)));
    for (const object of objects) if (ids.has(object.uuid)) { object.updateWorldMatrix(true, false); places.set(object.uuid, object.matrixWorld.clone()); }
  }
  /** Puts the shapes where their Fields now have them, after any change of a Field. Whether anything moved. Called
   * at every frame and before each step of Undo is kept, so it asks little where nothing has changed. */
  function move(): boolean {
    if (!known.length && !objects.some(isWholeField)) {
      if (plain.size || objects.some(object => object.userData.kind === 'field')) adopt();
      return false;
    }
    const now = read(), was = new Map(known.map(field => [field.id, field])), after = new Map(now.map(field => [field.id, field]));
    // (One not seen before stands as it was made: a gesture's, a copy with its shapes. But one that was a plain Field
    // a moment ago has yet to move them.)
    const fresh = new Set<string>();
    for (const field of now) if (!was.has(field.id)) {
      if (plain.has(field.id)) fresh.add(field.id);
      was.set(field.id, { ...field, matrix: field.matrix.clone(), on: field.on && !fresh.has(field.id) });
    }
    const order = known.map(field => field.id).filter(id => after.has(id)), kept = now.map(field => field.id).filter(id => order.includes(id));
    const same = (before: Known) => { const field = after.get(before.id); return !!field && !fresh.has(before.id) && field.on === before.on && field.matrix.equals(before.matrix) && alike(field.data, before.data); };
    if ([...was.values()].every(same) && order.every((id, i) => id === kept[i])) { adopt(); return false; }
    const byId = new Map(objects.map(object => [object.uuid, object])), levelOf = (field: Known) => field.level ? byId.get(field.level) ?? null : null;
    for (const object of objects) object.updateWorldMatrix(true, false);
    // Which shapes went along with a Field that was moved (their group moved, or both chosen): it moves them there as
    // before. (A group has no size: only its place tells.)
    const along = (id: string, before: Known) => {
      const field = after.get(before.id), place = places.get(id), shape = byId.get(id);
      if (!field || !place || !shape || near(field.matrix, before.matrix) || !(Math.abs(before.matrix.determinant()) > 1e-12) || !(Math.abs(place.determinant()) > 1e-18)) return false;
      const gone = field.matrix.clone().multiply(before.matrix.clone().invert()).multiply(place);
      return isLocator(shape) ? near(new THREE.Matrix4().copyPosition(gone), new THREE.Matrix4().copyPosition(shape.matrixWorld)) : near(gone, shape.matrixWorld);
    };
    /** `made` with one Field's move after it, for every object that the Field moves. */
    const add = (made: Map<THREE.Mesh, THREE.Matrix4>, field: Known, matrixOf: (id: string) => THREE.Matrix4) => {
      const changes = new Map<string, THREE.Matrix4 | null>();
      for (const [object, member] of movedBy(field.data, levelOf(field), objects)) {
        if (!changes.has(member.id)) changes.set(member.id, field.on ? wholeChange(matrixOf(member.id), field.data, member.share * field.data.strength) : null);
        const change = changes.get(member.id), so = made.get(object) ?? new THREE.Matrix4();
        if (change) so.premultiply(change);
        made.set(object, so);
      }
    };
    // Where the old Fields had brought each object from, the first to act first; and so its way back.
    const back = new Map<THREE.Mesh, THREE.Matrix4>(), forth = new Map<THREE.Mesh, THREE.Matrix4>();
    for (const before of was.values()) add(back, before, id => along(id, before) ? after.get(before.id)!.matrix : before.matrix);
    const undo = new Map([...back].map(([object, change]) => [object, change.invert()]));
    for (const field of now) {
      // Its shares are measured anew where its reach, its falloff or its place has changed, and then of all that stands
      // beside it, too; but for what went along with it.
      const before = was.get(field.id)!, own = new Map(field.data.whole!.map(member => [member.id, member])), here = before.data.whole!.filter(member => byId.has(member.id));
      if (fresh.has(field.id) || !reaches(field.data, before.data) || !near(field.matrix, before.matrix) && !(here.length > 0 && here.every(member => along(member.id, before)))) {
        const holding = new Set<THREE.Mesh>();
        for (const id of own.keys()) for (let at = byId.has(id) ? parentOf(byId.get(id)!, objects) : null; at && !holding.has(at); at = parentOf(at, objects)) holding.add(at);
        const beside = new Set(besideRow(levelOf(field), objects).filter(shape => !isApart(shape) && !holding.has(shape))), whole: WholeMember[] = [];
        for (const shape of objects) {
          const member = own.get(shape.uuid);
          if (!member && !beside.has(shape)) continue;
          if (member && along(shape.uuid, before)) { whole.push(member); continue; }
          const at = worldPivotPosition(shape);
          if (undo.has(shape)) at.applyMatrix4(undo.get(shape)!);
          if (forth.has(shape)) at.applyMatrix4(forth.get(shape)!);
          const share = wholeShare(field.matrix, field.data, at);
          if (share >= SOFT_LEAST_WEIGHT) whole.push({ ...member, id: shape.uuid, share });
        }
        if (!alike(field.data, { ...field.data, whole })) { field.data = { ...field.data, whole }; byId.get(field.id)!.userData.field = field.data; }
      }
      add(forth, field, () => field.matrix);
    }
    // Every object's move is worked out before any is made.
    let moved = false;
    for (const object of new Set([...undo.keys(), ...forth.keys()])) {
      const change = (forth.get(object) ?? new THREE.Matrix4()).multiply(undo.get(object) ?? IDENTITY);
      if (change.elements.every((value, i) => Math.abs(value - IDENTITY.elements[i]) <= 1e-12) || !change.elements.every(Number.isFinite)) continue;
      // (A plain move leaves its turn and scale as they are, to the last bit.)
      if ([0, 1, 2, 4, 5, 6, 8, 9, 10].every(i => Math.abs(change.elements[i] - IDENTITY.elements[i]) <= 1e-12)) change.makeTranslation(change.elements[12], change.elements[13], change.elements[14]);
      applyTransform(captureTransform(object), change); object.updateMatrixWorld(true); moved = true;
    }
    adopt();
    return moved;
  }
  // (What moved as a step of Undo was kept is told at the next frame, which sets the gizmo and the boxes right.)
  let untold = false;
  function update(): boolean { const moved = move() || untold; untold = false; return moved; }
  function keep() { untold = move() || untold; }
  /** Lets go of a Field about to be removed: its shapes stay where it has put them (Collapse). */
  function release(field: THREE.Mesh) { known = known.filter(each => each.id !== field.uuid); }
  return { adopt, update, keep, release, isApart };
}

/** What a chosen whole Field tints: each shape it moves, and all it holds, by how much of the move it takes. */
export function wholeShown(field: THREE.Mesh, objects: THREE.Mesh[]): Map<THREE.Object3D, number> {
  const data = field.userData.field as FieldData;
  return new Map([...movedBy(data, parentOf(field, objects), objects)].map(([object, member]) => [object, member.share * data.strength]));
}

/** After a Slice: the other side of each piece goes on with the Fields that move the piece (`copies` by their originals' ids). They stand
 * where the Fields have put it: `adopt()` is to follow. */
export function shareWithCopies(copies: readonly THREE.Mesh[], objects: THREE.Mesh[]) {
  const made = new Map(copies.map(copy => [copy.userData.sourceId as string, copy.uuid])), fresh = new Set(copies);
  for (const field of objects) if (isWholeField(field) && !fresh.has(field)) {
    const data = field.userData.field as FieldData, more = data.whole!.flatMap(member => made.has(member.id) ? [{ ...member, id: made.get(member.id)! }] : []);
    if (more.length) field.userData.field = { ...data, whole: [...data.whole!, ...more] };
  }
}
