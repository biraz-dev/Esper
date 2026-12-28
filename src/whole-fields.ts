import * as THREE from 'three';
import { softShareAt } from './cage-fields';
import { SOFT_LEAST_WEIGHT } from './cage-soft';
import type { FieldData, WholeMember } from './field';
import { applyTransform, captureTransform } from './group-transform';
import { parentOf, withDescendants } from './hierarchy';
import { isCurve } from './modifier-objects';
import { worldPivotPosition } from './pivot';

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

/** What stands beside `row`, in its group or at the top, that a Field can carry and that is not hidden. */
export function besideRow<T extends THREE.Mesh>(parent: THREE.Mesh | null, objects: T[]): T[] {
  return objects.filter(object => isCarried(object) && object.userData.hidden !== true && parentOf(object, objects) === parent);
}

/** Moves these rows by `change`, in the world. */
export function moveWhole(rows: readonly THREE.Mesh[], change: THREE.Matrix4) {
  for (const row of rows) { applyTransform(captureTransform(row), change); row.updateMatrixWorld(true); }
}

/** All that goes with `shape` where `field` moves it: it and what it holds. One put since into a group of its own,
 * beside the Field, goes with that group (a cut made in it stays where it is on the shape), unless the group holds
 * another shape that the Field moves by a share of its own. */
export function goesWith(shape: THREE.Mesh, field: { id: string; level: string | null; data: FieldData }, objects: THREE.Mesh[]): THREE.Mesh[] {
  const level = objects.find(object => object.uuid === field.level) ?? null, ids = new Set(field.data.whole!.map(member => member.id));
  const seen = new Set<THREE.Mesh>();
  let top: THREE.Mesh | null = shape;
  while (top && parentOf(top, objects) !== level && !seen.has(top)) { seen.add(top); top = parentOf(top, objects); }
  if (!top || seen.has(top) || top === level) top = shape;
  let held = withDescendants([top], objects);
  if (top !== shape && held.some(object => object !== shape && ids.has(object.uuid))) held = withDescendants([shape], objects);
  return held.filter(object => object.uuid !== field.id);
}

type Known = { id: string; level: string | null; matrix: THREE.Matrix4; data: FieldData; on: boolean };
const near = (a: THREE.Matrix4, b: THREE.Matrix4) => a.elements.every((value, i) => Math.abs(value - b.elements[i]) <= 1e-7 * (1 + Math.abs(b.elements[i])));
const alike = (a: FieldData, b: FieldData) => a === b || a.radius === b.radius && a.strength === b.strength && a.soft!.curve === b.soft!.curve
  && ([['translation', 3], ['rotation', 3], ['scale', 3]] as const).every(([key]) => a[key].every((value, i) => value === b[key][i]))
  && (a.soft!.core === b.soft!.core || a.soft!.core.length === b.soft!.core.length && a.soft!.core.every((value, i) => value === b.soft!.core[i]))
  && (a.whole === b.whole || a.whole!.length === b.whole!.length && a.whole!.every((member, i) => member.id === b.whole![i].id && member.share === b.whole![i].share));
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
  function update(): boolean {
    if (!known.length && !objects.some(isWholeField)) {
      if (plain.size || objects.some(object => object.userData.kind === 'field')) adopt();
      return false;
    }
    const now = read(), was = new Map(known.map(field => [field.id, field]));
    // (One not seen before stands as it was made: a gesture's, a copy with its shapes. But one that was a plain Field
    // a moment ago has yet to move them.)
    const fresh = new Set<string>();
    for (const field of now) if (!was.has(field.id)) { if (plain.has(field.id)) { was.set(field.id, { ...field, on: false }); fresh.add(field.id); } else was.set(field.id, { ...field, matrix: field.matrix.clone() }); }
    const order = known.map(field => field.id).filter(id => now.some(field => field.id === id)), kept = now.map(field => field.id).filter(id => order.includes(id));
    const changed = new Set<string>();
    for (const [id, before] of was) {
      const after = now.find(field => field.id === id);
      if (fresh.has(id) || !after || after.on !== before.on || !after.matrix.equals(before.matrix) || !alike(after.data, before.data)) changed.add(id);
    }
    if (!changed.size && order.every((id, i) => id === kept[i])) { adopt(); return false; }
    const byId = new Map(objects.map(object => [object.uuid, object]));
    // Which shapes went along with a Field that was moved (their group moved, or both chosen): it moves them there as before.
    const along = (shape: THREE.Mesh, before: Known, after: Known | undefined) => {
      const place = places.get(shape.uuid);
      if (!after || !place || near(after.matrix, before.matrix) || !(Math.abs(before.matrix.determinant()) > 1e-12) || !(Math.abs(place.determinant()) > 1e-18)) return false;
      return near(after.matrix.clone().multiply(before.matrix.clone().invert()).multiply(place), shape.matrixWorld);
    };
    for (const object of objects) object.updateWorldMatrix(true, false);
    // Each Field's shares, as they were and as they are to be. Measured anew where its reach, its falloff or its place
    // has changed, and then of all that stands beside it, too; but for what went along with it.
    const measured = new Map<string, boolean>(), shares = new Map<string, Map<string, number>>();
    for (const field of now) {
      const before = was.get(field.id)!, members = before.data.whole!.map(member => byId.get(member.id)).filter((shape): shape is THREE.Mesh => !!shape);
      const moved = !near(field.matrix, before.matrix);
      measured.set(field.id, fresh.has(field.id) || !reaches(field.data, before.data) || moved && !(members.length > 0 && members.every(shape => along(shape, before, field))));
      shares.set(field.id, new Map(field.data.whole!.map(member => [member.id, member.share])));
    }
    const shapes = new Set<THREE.Mesh>();
    for (const [id, before] of was) {
      for (const member of [...before.data.whole!, ...now.find(field => field.id === id)?.data.whole ?? []]) { const shape = byId.get(member.id); if (shape) shapes.add(shape); }
      if (measured.get(id)) for (const shape of besideRow(parentOf(byId.get(id)!, objects), objects)) if (!isApart(shape)) shapes.add(shape);
    }
    // Every shape's move is worked out before any is made.
    const moves: { rows: THREE.Mesh[]; change: THREE.Matrix4 }[] = [];
    for (const shape of shapes) {
      // Where the old Fields had brought it from, the first to act first.
      const back = new THREE.Matrix4();
      let carrier: Known | null = null;
      for (const id of known.map(field => field.id)) {
        const before = was.get(id)!, after = now.find(field => field.id === id), share = before.data.whole!.find(member => member.id === shape.uuid)?.share;
        if (share === undefined) continue;
        carrier ??= before;
        const change = before.on ? wholeChange(along(shape, before, after) ? after!.matrix : before.matrix, before.data, share * before.data.strength) : null;
        if (change) back.premultiply(change);
      }
      const undo = back.clone().invert(), at = worldPivotPosition(shape).applyMatrix4(undo), forth = new THREE.Matrix4();
      for (const field of now) {
        const own = shares.get(field.id)!;
        if (measured.get(field.id) && !along(shape, was.get(field.id)!, field)) {
          const beside = parentOf(shape, objects) === parentOf(byId.get(field.id)!, objects) && isCarried(shape) && shape.userData.hidden !== true;
          const share = beside || own.has(shape.uuid) ? wholeShare(field.matrix, field.data, at) : 0;
          if (share >= SOFT_LEAST_WEIGHT) own.set(shape.uuid, share); else own.delete(shape.uuid);
        }
        const share = own.get(shape.uuid);
        if (share === undefined) continue;
        carrier ??= field;
        const change = field.on ? wholeChange(field.matrix, field.data, share * field.data.strength) : null;
        if (change) { forth.premultiply(change); at.applyMatrix4(change); }
      }
      const change = forth.multiply(undo);
      if (change.elements.every((value, i) => Math.abs(value - IDENTITY.elements[i]) <= 1e-12) || !change.elements.every(Number.isFinite)) continue;
      // (A plain move leaves its turn and scale as they are, to the last bit.)
      if ([0, 1, 2, 4, 5, 6, 8, 9, 10].every(i => Math.abs(change.elements[i] - IDENTITY.elements[i]) <= 1e-12)) change.makeTranslation(change.elements[12], change.elements[13], change.elements[14]);
      moves.push({ rows: carrier ? goesWith(shape, carrier, objects) : withDescendants([shape], objects), change });
    }
    for (const { rows, change } of moves) moveWhole(rows, change);
    for (const field of now) if (measured.get(field.id)) {
      const own = shares.get(field.id)!, whole: WholeMember[] = objects.filter(object => own.has(object.uuid)).map(object => ({ id: object.uuid, share: own.get(object.uuid)! }));
      if (whole.length !== field.data.whole!.length || whole.some((member, i) => member.id !== field.data.whole![i].id || member.share !== field.data.whole![i].share)) byId.get(field.id)!.userData.field = { ...field.data, whole };
    }
    adopt();
    return moves.length > 0;
  }
  /** Lets go of a Field about to be removed: its shapes stay where it has put them (Collapse). */
  function release(field: THREE.Mesh) { known = known.filter(each => each.id !== field.uuid); }
  return { adopt, update, release, isApart };
}

/** What a chosen whole Field tints: each shape it moves, and all it holds, by how much of the move it takes. */
export function wholeShown(field: THREE.Mesh, objects: THREE.Mesh[]): Map<THREE.Object3D, number> {
  const data = field.userData.field as FieldData, shown = new Map<THREE.Object3D, number>();
  for (const member of data.whole ?? []) {
    const shape = objects.find(object => object.uuid === member.id);
    if (shape) for (const held of withDescendants([shape], objects)) shown.set(held, member.share * data.strength);
  }
  return shown;
}
