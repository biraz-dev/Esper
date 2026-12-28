import * as THREE from 'three';
import { SOFT_FIELD_NAMES, softFieldJoined, softFieldMade, type SoftChange, type SoftFieldMade, type SoftKind } from './cage-fields';
import { SOFT_LEAST_WEIGHT, distanceToStretch, softReach, softWeight, type SoftCurve } from './cage-soft';
import { FIELD_SOFT_STRETCHES, type FieldData, type WholeMember } from './field';
import { applyTransform, captureTransform } from './group-transform';
import { parentOf, withDescendants } from './hierarchy';
import { isLocator } from './locator';
import { worldPivotPosition } from './pivot';
import { besideRow, movedBy, wholeChange } from './whole-fields';

// Soft selection of whole shapes (docs/soft-selection.md, Object): with Soft on, what stands beside the chosen shapes
// and within the reach goes with them as the gizmo moves, turns or scales them, each by the falloff at its own pivot,
// and nothing is bent. What is left is a Field beside them that holds the move (whole-fields.ts), or nothing but the
// shapes where they now are. The switch, the reach and the Inspector's row are soft-spot.ts's, which asks this.

export type SoftObjectsOptions = {
  objects: THREE.Mesh[];
  /** What is chosen, where all of it can be carried and the gizmo moves it whole; or nothing. */
  getChosen: () => THREE.Mesh[] | null;
  /** What no soft move carries though it stands among the shapes (the picture board). */
  isApart?: (object: THREE.Mesh) => boolean;
  /** The copies that a drag with Shift has just made are what it moves: their originals are not to be carried. */
  isCopying: () => boolean;
  say: (words: string) => void;
  fields: {
    make: (parent: THREE.Mesh | null, made: SoftFieldMade) => THREE.Mesh;
    set: (field: THREE.Mesh, data: FieldData, matrix: THREE.Matrix4) => void;
    kept: () => void;
    /** Every shape stands where its Fields have put it (whole-fields.ts adopt). */
    settled: () => void;
  };
};
export type SoftObjectsLook = { reach: number; curve: SoftCurve; field: boolean };

type Start = ReturnType<typeof captureTransform>;
type Kept = { field: THREE.Mesh; roots: string; look: SoftObjectsLook; data: FieldData; matrix: THREE.Matrix4; kind: SoftKind; stood: Map<THREE.Mesh, { matrix: THREE.Matrix4; parent: THREE.Mesh | null }> };

export function createSoftObjects(options: SoftObjectsOptions) {
  const { objects, getChosen, isApart, isCopying, say, fields } = options;
  let look: SoftObjectsLook = { reach: 0, curve: 'smooth', field: true }, on = false;
  let kept: Kept | null = null;
  type Gesture = { roots: THREE.Mesh[]; starts: Start[]; held: Start | null; core: number[]; centre: THREE.Vector3; carried: { shape: THREE.Mesh; share: number; rows: Start[] }[]; join: Kept | null; made: object; joined: object;
    now: { matrix: THREE.Matrix4; data: FieldData; kind: SoftKind; joined: boolean } | null };
  let gesture: Gesture | null = null;

  /** The topmost of what is chosen: what one holds goes with it. */
  function roots(): THREE.Mesh[] {
    const chosen = getChosen();
    if (!chosen) return [];
    const all = new Set(chosen);
    return chosen.filter(object => { for (let at = parentOf(object, objects), steps = 0; at && steps <= objects.length; at = parentOf(at, objects), steps++) if (all.has(at)) return false; return true; });
  }
  const names = (list: readonly THREE.Mesh[]) => list.map(object => object.uuid).join();
  /** The Field that the next nudge may join: the same shapes, settings and Field, and nothing moved or put elsewhere since. */
  const joinable = (top: readonly THREE.Mesh[]) => kept && look.field && kept.look.reach === look.reach && kept.look.curve === look.curve && kept.roots === names(top)
    && objects.includes(kept.field) && kept.field.userData.hidden !== true && kept.field.userData.field === kept.data && kept.field.matrixWorld.equals(kept.matrix)
    && objects.filter(object => object.userData.kind === 'field' && !!object.userData.field?.whole).at(-1) === kept.field
    && [...kept.stood].every(([shape, { matrix, parent }]) => objects.includes(shape) && shape.matrixWorld.equals(matrix) && parentOf(shape, objects) === parent) ? kept : null;
  /** What would go along with the chosen shapes now, each with its share. */
  function carried(top = roots()): Map<THREE.Mesh, number> {
    const found = new Map<THREE.Mesh, number>();
    if (!on || !top.length || top.length > FIELD_SOFT_STRETCHES || !(look.reach > 0)) return found;
    const join = joinable(top);
    if (join) {
      const chosen = new Set(top.map(object => object.uuid));
      for (const member of join.data.whole!) { const shape = objects.find(object => object.uuid === member.id); if (shape && !chosen.has(member.id)) found.set(shape, member.share); }
      return found;
    }
    // (One that holds something chosen, in a group beside another chosen shape, cannot go one way and it another.)
    const holding = new Set(top), hearts = top.map(object => worldPivotPosition(object).toArray());
    for (const object of top) for (let at = parentOf(object, objects); at && !holding.has(at); at = parentOf(at, objects)) holding.add(at);
    for (const parent of new Set(top.map(object => parentOf(object, objects)))) for (const shape of besideRow(parent, objects)) {
      if (holding.has(shape) || isApart?.(shape)) continue;
      const at = worldPivotPosition(shape).toArray(), share = Math.max(...hearts.map(heart => softWeight(distanceToStretch(at, heart, heart), softReach(look.reach), look.curve)));
      if (share >= SOFT_LEAST_WEIGHT) found.set(shape, share);
    }
    return found;
  }

  function begin() {
    if (gesture || !on || isCopying()) return;
    const top = roots();
    if (!top.length) return;
    const join = joinable(top), along = carried(top);
    if (!along.size) return;
    const starts = top.map(captureTransform), core = top.flatMap(object => { const at = worldPivotPosition(object).toArray(); return [...at, ...at, 1]; });
    const centre = new THREE.Vector3();
    for (let k = 0; k < core.length; k += 7) centre.add(new THREE.Vector3(core[k], core[k + 1], core[k + 2]));
    // (A group has no size to read a scale from: what it holds has.)
    const held = top.every(isLocator) ? withDescendants(top, objects).find(object => !isLocator(object) && Math.abs(object.matrix.determinant()) > 1e-15) : undefined;
    gesture = { roots: top, starts, held: held ? captureTransform(held) : null, core, centre: centre.divideScalar(top.length), join, made: {}, joined: {}, now: null,
      carried: [...along].map(([shape, share]) => ({ shape, share, rows: withDescendants([shape], objects).map(captureTransform) })) };
  }
  /** The one change that all the chosen shapes have made since the gesture began, or null where there is none such. */
  function changeOf({ starts, held }: Gesture): THREE.Matrix4 | null {
    const first = held ?? starts.find(({ mesh, matrix }) => !isLocator(mesh) && Math.abs(matrix.determinant()) > 1e-15) ?? starts.find(({ matrix }) => Math.abs(matrix.determinant()) > 1e-15);
    if (!first) return null;
    const matrixOf = (mesh: THREE.Mesh) => { if (mesh.matrixAutoUpdate) mesh.updateMatrix(); return mesh.matrix; };
    const change = matrixOf(first.mesh).clone().multiply(first.matrix.clone().invert());
    if (!change.elements.every(Number.isFinite)) return null;
    for (const { mesh, matrix } of starts) {
      const wanted = change.clone().multiply(matrix).elements, has = matrixOf(mesh).elements;
      // (A group has no scale of its own, only its place.)
      for (let i = isLocator(mesh) ? 12 : 0; i < 15; i++) if (Math.abs(wanted[i] - has[i]) > 1e-6 * (1 + Math.abs(wanted[i]))) return null;
    }
    return change;
  }
  function apply() {
    if (!gesture) return;
    const { join, core, centre, carried: along } = gesture, delta = changeOf(gesture);
    gesture.now = null;
    if (delta && names(roots()) === names(gesture.roots)) {
      const change: SoftChange = { linear: new THREE.Matrix3().setFromMatrix4(delta), travel: new THREE.Vector3().setFromMatrixPosition(delta) };
      const still = change.linear.elements.every((value, i) => Math.abs(value - (i % 4 === 0 ? 1 : 0)) <= 1e-12);
      if (still) change.linear.identity();
      if (!still || change.travel.length() > 1e-9) {
        const joined = join ? softFieldJoined(join.matrix, join.data, change, gesture.joined, join.kind) : null;
        if (joined) gesture.now = { ...joined, kind: join!.kind, joined: true };
        if (!exact(gesture.now, join, delta)) {
          const made = softFieldMade(change, core, centre, look.reach, look.curve, gesture.made);
          gesture.now = made ? { ...made, joined: false } : null;
          if (!exact(gesture.now, join, delta)) gesture.now = null;
        }
      }
    }
    const now = gesture.now;
    for (const { share, rows } of along) {
      let change = now ? wholeChange(now.matrix, now.data, share) : null;
      // (A Field that this nudge joins has moved them already: from there to where it now has them.)
      if (now?.joined) { const was = wholeChange(join!.matrix, join!.data, share); if (was) change = (change ?? new THREE.Matrix4()).multiply(was.invert()); }
      for (const row of rows) applyTransform(row, change ?? new THREE.Matrix4());
    }
  }
  /** Whether a Field so made moves the chosen shapes just as they have gone: its size is never nothing nor mirrored. */
  function exact(now: Gesture['now'], join: Kept | null, delta: THREE.Matrix4): boolean {
    if (!now) return false;
    const change = wholeChange(now.matrix, now.data, 1) ?? new THREE.Matrix4(), was = now.joined ? wholeChange(join!.matrix, join!.data, 1) : null;
    if (was) change.multiply(was.invert());
    return change.elements.every((value, i) => Math.abs(value - delta.elements[i]) <= 1e-6 * (1 + Math.abs(delta.elements[i])));
  }
  /** The gesture given up: what went along goes back, and nothing is left. */
  function cancel() {
    if (!gesture) return;
    for (const { rows } of gesture.carried) for (const row of rows) applyTransform(row, new THREE.Matrix4());
    gesture = null; kept = null;
  }
  function end() {
    if (!gesture) return;
    const { now, roots: top, carried: along, join } = gesture;
    gesture = null;
    for (const object of objects) object.updateWorldMatrix(true, false);
    if (!now) { kept = null; fields.settled(); return; }
    const count = `${along.length} more shape${along.length === 1 ? '' : 's'}`;
    if (!look.field) { kept = null; fields.settled(); say(`Soft selection · ${count} went along`); return; }
    const chosen = new Set(top.map(object => object.uuid)), share = new Map(along.map(({ shape, share }) => [shape.uuid, share]));
    // (A nudge that a Field takes leaves its shares as they were; a new Field holds the chosen shapes whole.)
    const level = parentOf(top[0], objects), whole: WholeMember[] = now.joined ? join!.data.whole! : objects.flatMap(object => chosen.has(object.uuid) ? [{ id: object.uuid, share: 1, ...(parentOf(object, objects) === level ? {} : { deep: true as const }) }] : share.has(object.uuid) ? [{ id: object.uuid, share: share.get(object.uuid)!, ...(parentOf(object, objects) === level ? {} : { deep: true as const }) }] : []);
    const data: FieldData = { ...now.data, whole };
    let field: THREE.Mesh;
    if (now.joined) { field = join!.field; fields.set(field, data, now.matrix); } else field = fields.make(level, { matrix: now.matrix, data, kind: now.kind });
    field.updateWorldMatrix(true, false);
    kept = { field, roots: names(top), look: { ...look }, data, matrix: field.matrixWorld.clone(), kind: now.kind, stood: new Map([...top, ...along.map(({ shape }) => shape)].map(shape => [shape, { matrix: shape.matrixWorld.clone(), parent: parentOf(shape, objects) }])) };
    fields.kept(); fields.settled();
    say(now.joined ? `${field.name || 'Field'} · This nudge joined it · Select it in the Scene list to change, hide or delete it`
      : `${field.name || SOFT_FIELD_NAMES[now.kind]} · A Field holds this move of ${top.length === 1 ? top[0].name || 'the shape' : `${top.length} shapes`} and ${count} · Select it in the Scene list to change, hide or delete it`);
  }

  return {
    get active() { return !!gesture; },
    /** Whether a drag of what is chosen is a soft one, also where nothing stands near enough to go along. */
    get softens() { return on && !isCopying() && roots().length > 0; },
    set(next: SoftObjectsLook & { on: boolean }) { ({ on } = next); look = { reach: next.reach, curve: next.curve, field: next.field }; },
    begin, apply, cancel, end, roots,
    /** All that these marks' shapes hold, by the share each goes by. */
    shown(marks: { shape: THREE.Mesh; share: number }[]): Map<THREE.Object3D, number> {
      const whole = marks.map(({ shape, share }) => ({ id: shape.uuid, share, deep: true as const }));
      return new Map([...movedBy({ whole }, null, objects)].map(([object, member]) => [object, member.share]));
    },
    /** Each shape that goes along, by its share, and where its pivot shows; the chosen ones at 1. */
    marks(): { shape: THREE.Mesh; share: number; at: THREE.Vector3 }[] {
      const top = gesture?.roots ?? roots();
      if (!on || !top.length) return [];
      const along: [THREE.Mesh, number][] = gesture ? gesture.carried.map(({ shape, share }) => [shape, share]) : [...carried(top)];
      return [...top.map(shape => [shape, 1] as [THREE.Mesh, number]), ...along].map(([shape, share]) => ({ shape, share, at: worldPivotPosition(shape) }));
    },
  };
}
