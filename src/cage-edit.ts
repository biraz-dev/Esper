import * as THREE from 'three';
import type { CageRecord } from './cage-record';
import { CAGE_MM_PER_UNIT } from './grid-shape';
import { turnMemory, turnShare } from './turn-share';

// Moving a Cage's points (docs/cage-in-esper.md, section 4): the record a gesture on its handles makes, worked out
// from where the handles began and where they are, as the lab's own transform moves its points
// (cage/editor.js, transformedModel). Kept apart from the editor (cage-handles.ts) so that it is tested alone.

/** A Cage's control point `id` in the world: its record's point (the lab's units) through its transform (millimetres). */
export function cagePointWorld(mesh: THREE.Object3D, record: CageRecord, id: number, target = new THREE.Vector3()): THREE.Vector3 {
  const [x, y, z] = record.verts[id];
  return target.set(x, y, z).multiplyScalar(CAGE_MM_PER_UNIT).applyMatrix4(mesh.matrixWorld);
}

/** Where a gesture on a Cage's points began: its record, and for each handle its point, where the handle was and where
 * the point was (both in the world), and its selection weight. */
export type CageGestureStart = {
  record: CageRecord;
  handles: { id: number; handle: THREE.Vector3; point: THREE.Vector3; weight: number; soft?: boolean }[];
};

/** The ids of a record's points that stay where they are: its pins (cage/editor.js, movableIds). */
export const pinnedPoints = (record: CageRecord): Set<number> => new Set((record.pins ?? []).map(Number));

/**
 * The record with its points moved as their handles have moved since `start`, the gesture's handles in the same
 * order: each handle's place now (`at`) and, for a turn or a scale, the turn and scale it took (`linear`, the
 * gizmo's own, the same for every handle). Each point moves by its handle's move; with two handles or more, it is
 * also turned and scaled about its handle as the gizmo turned and scaled them, by its weight: so every point goes
 * to v + w (T(v) - v), T the gizmo's change, as the lab moves its points. One handle alone only moves: turning or
 * scaling one point about itself is no edit (as a Lattice point's). A pinned point stays. A handle that a soft
 * selection carries along (`soft`) takes its weight's share of a turn's angle, not of the straight way to where the
 * whole turn would put it (turn-share.ts), as its handle itself was moved (transform-math.ts); `start`'s entry for
 * it, which lasts the gesture, keeps the angle the hand has come to, past a half turn and past whole ones.
 *
 * Nothing moved: the record itself (the same object). Otherwise a new record, as the lab's drag makes it: a new list
 * of points (the rest the same arrays), folds allowed (freeform, as Esper's drags are free) and a frozen guide
 * dropped, so that the move shows.
 */
export function movedCage(mesh: THREE.Object3D, start: CageGestureStart, now: { at: THREE.Vector3; linear?: THREE.Matrix3 }[]): CageRecord {
  mesh.updateWorldMatrix(true, false);
  if (Math.abs(mesh.matrixWorld.determinant()) < 1e-12) return start.record;
  const inverse = mesh.matrixWorld.clone().invert(), pinned = pinnedPoints(start.record), alone = start.handles.length === 1;
  const identity = new THREE.Matrix3();
  let verts: [number, number, number][] | undefined;
  start.handles.forEach((entry, i) => {
    const { id, handle, point, weight, soft } = entry;
    const { at, linear } = now[i] ?? {};
    if (!at || pinned.has(id)) return;
    // (A carried point's turn so far: after a whole turn the gizmo's own change is none, and its share is still some.)
    const memory = soft && weight < 1 ? turnMemory(entry) : null;
    const turned = !alone && linear && (!linear.equals(identity) || !!memory?.axis && Math.abs(memory.angle) > 1);
    if (at.distanceToSquared(handle) < 1e-20 && !turned) return;
    const moved = point.clone().add(at).sub(handle);
    if (turned) {
      // (v + (p' - p) + w (L - I)(v - p): the point's offset from its handle turned and scaled, by its weight.)
      const offset = point.clone().sub(handle), share = memory ? turnShare(linear!, weight, memory) : null;
      if (share) moved.add(offset.clone().applyMatrix3(share).sub(offset));
      else moved.addScaledVector(offset.clone().applyMatrix3(linear!).sub(offset), weight);
    }
    const local = moved.applyMatrix4(inverse).divideScalar(CAGE_MM_PER_UNIT);
    if (!local.toArray().every(Number.isFinite)) return;
    verts ??= start.record.verts.slice() as [number, number, number][];
    verts[id] = [local.x, local.y, local.z];
  });
  if (!verts) return start.record;
  const next: CageRecord = { ...start.record, verts, freeform: true };
  delete next.frozen;
  return next;
}
