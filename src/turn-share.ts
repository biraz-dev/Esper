import * as THREE from 'three';

// A share of a turn (soft selection, docs/soft-selection.md): a point carried along at weight w by a turn goes round
// the same axis by w times the angle, as Maya turns it, and so keeps its distance from the axis. A straight line
// between where it was and where the whole turn would put it (what Paint's weights do) draws it inward: by 29% of
// that distance at a quarter turn and half weight.

/** The axis and angle of a pure turn (no scale, no mirror), or null: `linear` is then a scale, or nothing at all. */
export function turnOf(linear: THREE.Matrix3): { axis: THREE.Vector3; angle: number } | null {
  const m = linear.elements, x = new THREE.Vector3(m[0], m[1], m[2]), y = new THREE.Vector3(m[3], m[4], m[5]), z = new THREE.Vector3(m[6], m[7], m[8]);
  const off = (value: number) => Math.abs(value) > 1e-9;
  if (off(x.lengthSq() - 1) || off(y.lengthSq() - 1) || off(z.lengthSq() - 1) || off(x.dot(y)) || off(y.dot(z)) || off(z.dot(x)) || !(linear.determinant() > 0)) return null;
  const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().setFromMatrix3(linear));
  const angle = 2 * Math.acos(Math.min(1, Math.abs(q.w)));
  if (!(angle > 1e-9)) return null;
  return { axis: new THREE.Vector3(q.x, q.y, q.z).multiplyScalar(q.w < 0 ? -1 : 1).normalize(), angle };
}

/** `weight`'s share of the turn `linear`: the same axis, the angle times the weight. Null where it is no pure turn. */
export function turnShare(linear: THREE.Matrix3, weight: number): THREE.Matrix3 | null {
  const turn = turnOf(linear);
  return turn ? new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationAxis(turn.axis, turn.angle * weight)) : null;
}

/** `weight`'s share of a turn about a point, `delta` (a gizmo's change: a turn about its pivot): about the same
 * centre and axis, by the angle times the weight. Null where `delta` is no pure turn (a move, a scale). */
export function turnShareAbout(delta: THREE.Matrix4, weight: number): THREE.Matrix4 | null {
  const turn = turnOf(new THREE.Matrix3().setFromMatrix4(delta));
  if (!turn) return null;
  const { axis, angle } = turn, travel = new THREE.Vector3().setFromMatrixPosition(delta);
  const along = axis.clone().multiplyScalar(travel.dot(axis)), across = travel.clone().sub(along);
  // The turn's centre, in the plane across its axis: (I - R) c = across, so c = (across + cot(angle / 2) axis x across) / 2.
  const centre = across.clone().add(axis.clone().cross(across).multiplyScalar(1 / Math.tan(angle / 2))).multiplyScalar(.5);
  const there = centre.clone().addScaledVector(along, weight);
  return new THREE.Matrix4().makeTranslation(there.x, there.y, there.z).multiply(new THREE.Matrix4().makeRotationAxis(axis, angle * weight))
    .multiply(new THREE.Matrix4().makeTranslation(-centre.x, -centre.y, -centre.z));
}
