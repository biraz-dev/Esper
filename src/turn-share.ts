import * as THREE from 'three';

// A share of a turn (soft selection, docs/soft-selection.md): a point carried along at weight w by a turn goes round
// the same axis by w times the angle, as Maya turns it, and so keeps its distance from the axis. A straight line
// between where it was and where the whole turn would put it (what Paint's weights do) draws it inward: by 29% of
// that distance at a quarter turn and half weight.
//
// The angle is the one the hand has turned through since the gesture began, not the one a matrix shows: a matrix
// knows a turn of 200 degrees only as 160 the other way, and a whole turn as none, so a point at half weight would
// leap across the axis as the gizmo passed a half turn and snap home at a whole one. A gesture therefore keeps a
// memory (TurnMemory, one for each thing it turns: turnMemory), and each reading is taken as the turn nearest the
// one before it: the same way round, and as many whole turns on.

/** What a gesture remembers of its turn so far: the axis, the angle the hand has come to (past a half turn, past
 * whole turns, either way round), and the centre it was last told about. */
export type TurnMemory = { axis: THREE.Vector3 | null; angle: number; centre: THREE.Vector3 | null };
const memories = new WeakMap<object, TurnMemory>();
/** The memory kept for `gesture` (what a gesture began with: it lives as long as that does). */
export function turnMemory(gesture: object): TurnMemory {
  let memory = memories.get(gesture);
  if (!memory) memories.set(gesture, memory = { axis: null, angle: 0, centre: null });
  return memory;
}

/** `linear` read as a pure turn (no scale, no mirror): its axis and angle, the shorter way round (the axis is null
 * where it turns nothing); or null where it is no pure turn. */
function read(linear: THREE.Matrix3): { axis: THREE.Vector3 | null; angle: number } | null {
  const m = linear.elements, x = new THREE.Vector3(m[0], m[1], m[2]), y = new THREE.Vector3(m[3], m[4], m[5]), z = new THREE.Vector3(m[6], m[7], m[8]);
  const off = (value: number) => Math.abs(value) > 1e-9;
  if (off(x.lengthSq() - 1) || off(y.lengthSq() - 1) || off(z.lengthSq() - 1) || off(x.dot(y)) || off(y.dot(z)) || off(z.dot(x)) || !(linear.determinant() > 0)) return null;
  const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().setFromMatrix3(linear));
  const angle = 2 * Math.acos(Math.min(1, Math.abs(q.w)));
  // (A whole turn of a tilted gizmo comes back as one of up to 1e-7, about an axis that is only rounding.)
  if (!(angle > 1e-6)) return { axis: null, angle: 0 };
  return { axis: new THREE.Vector3(q.x, q.y, q.z).multiplyScalar(q.w < 0 ? -1 : 1).normalize(), angle };
}

/** The axis and angle of a pure turn, the shorter way round, or null: `linear` is then a scale, or nothing at all. */
export function turnOf(linear: THREE.Matrix3): { axis: THREE.Vector3; angle: number } | null {
  const turn = read(linear);
  return turn?.axis ? { axis: turn.axis, angle: turn.angle } : null;
}

/** The turn `linear` as the gesture that `memory` is of has come to it: the reading nearest the one before, which
 * may be past a half turn or many whole ones; the memory then holds it. Without a memory, the shorter way round.
 * Null where `linear` is no pure turn, or no turn at all with none before it. */
export function turnFollowed(linear: THREE.Matrix3, memory?: TurnMemory | null): { axis: THREE.Vector3; angle: number } | null {
  const turn = read(linear);
  if (!turn) return null;
  let axis = turn.axis, angle = turn.angle;
  if (memory?.axis) {
    // (The same way round as before: the other axis with the angle's sign changed is the same turn. Then as many
    // whole turns on as bring it nearest the angle before.)
    if (!axis) axis = memory.axis.clone();
    else if (axis.dot(memory.axis) < 0) { axis = axis.clone().negate(); angle = -angle; }
    angle += 2 * Math.PI * Math.round((memory.angle - angle) / (2 * Math.PI));
  }
  if (!axis) return null;
  if (memory) { memory.axis = axis.clone(); memory.angle = angle; }
  return { axis, angle };
}

/** `weight`'s share of the turn `linear`: the same axis, the angle times the weight. Null where it is no pure turn. */
export function turnShare(linear: THREE.Matrix3, weight: number, memory?: TurnMemory | null): THREE.Matrix3 | null {
  const turn = turnFollowed(linear, memory);
  return turn ? new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationAxis(turn.axis, turn.angle * weight)) : null;
}

/** `weight`'s share of a turn about a point, `delta` (a gizmo's change: a turn about its pivot): about the same
 * centre and axis, by the angle times the weight. Null where `delta` is no pure turn (a move, a scale). */
export function turnShareAbout(delta: THREE.Matrix4, weight: number, memory?: TurnMemory | null): THREE.Matrix4 | null {
  const turn = turnFollowed(new THREE.Matrix3().setFromMatrix4(delta), memory);
  if (!turn) return null;
  const { axis, angle } = turn, travel = new THREE.Vector3().setFromMatrixPosition(delta);
  const along = axis.clone().multiplyScalar(travel.dot(axis)), across = travel.clone().sub(along);
  let centre: THREE.Vector3;
  if (Math.abs(Math.sin(angle / 2)) > 1e-7) {
    // The turn's centre, in the plane across its axis: (I - R) c = across, so c = (across + cot(angle / 2) axis x across) / 2.
    centre = across.clone().add(axis.clone().cross(across).multiplyScalar(1 / Math.tan(angle / 2))).multiplyScalar(.5);
    if (memory) memory.centre = centre.clone();
  } else if (memory?.centre && Math.abs(angle) > 1) centre = memory.centre;   // (Whole turns: the matrix shows no centre, the gesture knows it.)
  else return null;
  const there = centre.clone().addScaledVector(along, weight);
  return new THREE.Matrix4().makeTranslation(there.x, there.y, there.z).multiply(new THREE.Matrix4().makeRotationAxis(axis, angle * weight))
    .multiply(new THREE.Matrix4().makeTranslation(-centre.x, -centre.y, -centre.z));
}
