import * as THREE from 'three';
import { withoutPieces, type MatrixHold, type MatrixPins } from './matrix-pins';

// What the user sets on a form holds to the shape it was set on (docs/
// matrix-design.md, section 12): each stroke of paint, each seam and each
// pull of the user's remembers the Scene-list shape under it and where that
// shape stood. When the shape is moved, turned or scaled, what was set on
// it is carried along; when the shape is deleted, what was set on it goes
// with it (nothing is left over to clear; an Undo of the deletion brings
// both back, the pins being part of what is undone). The pins themselves
// stay in the room's own measure, so every reader of them is as before.

const same = (a: readonly number[], b: readonly number[]) => a.every((v, k) => Math.abs(v - b[k]) <= 1e-9 * Math.max(1, Math.abs(v)));

/** The pins with everything that holds to a shape carried to where the
 * shape is now. `place` gives a shape's place (its world matrix, 16
 * numbers) or null if it is gone: what held to it then goes with it (a
 * pull with its paint and its lock, a stroke, a seam). The same pins back
 * when nothing has moved. `removed`, if given, is told the parts (2 + n)
 * of the pulls that went with their shapes, as they were numbered before:
 * the pulls after each move down one, and whoever numbers pieces by their
 * parts must number them the new way too. */
// (Pins are never changed in place: whether a set of them holds to anything is found once.)
const holding = new WeakMap<MatrixPins, boolean>();
/** Whether anything in the pins holds to a shape. */
export function holds(pins: MatrixPins): boolean {
  let any = holding.get(pins);
  if (any === undefined) {
    any = pins.pieces.some(pin => pin.hold) || !!pins.paint?.some(stroke => stroke.hold) || !!pins.seams?.some(seam => seam.hold);
    holding.set(pins, any);
  }
  return any;
}

export function carried(pins: MatrixPins, place: (id: string) => ArrayLike<number> | null, removed?: number[]): MatrixPins {
  if (!holds(pins)) return pins;
  type Move = { by: THREE.Matrix4; scale: number; hold: MatrixHold };
  // (A shape's move is worked out once for all that holds to it from one place: by its id, then its place then.)
  const moves = new Map<string, { at: number[]; move: Move | 'gone' | 'still' }[]>();
  const moveOf = (hold: MatrixHold): Move | 'gone' | 'still' => {
    let known = moves.get(hold.on);
    if (!known) moves.set(hold.on, known = []);
    for (const entry of known) if (entry.at === hold.at || entry.at.every((value, k) => value === hold.at[k])) return entry.move;
    const found = place(hold.on), now = found ? Array.from(found) : null, was = new THREE.Matrix4().fromArray(hold.at);
    let move: Move | 'gone' | 'still';
    if (!now || now.length !== 16 || !now.every(Number.isFinite) || Math.abs(was.determinant()) < 1e-30) move = 'gone';
    // (A shape squashed flat for the moment, as a scale typed through zero: what holds to it waits where it is, and
    // goes on from there when the shape has its three sizes again.)
    else if (same(now, hold.at) || Math.abs(new THREE.Matrix4().fromArray(now).determinant()) < 1e-12) move = 'still';
    else {
      const by = new THREE.Matrix4().fromArray(now).multiply(was.invert());
      move = { by, scale: Math.cbrt(Math.abs(by.determinant())), hold: { on: hold.on, at: now } };
    }
    known.push({ at: hold.at, move });
    return move;
  };
  const v = new THREE.Vector3();
  const points = (flat: readonly number[], by: THREE.Matrix4) => {
    const out = new Array<number>(flat.length);
    for (let n = 0; n < flat.length; n += 3) { v.set(flat[n], flat[n + 1], flat[n + 2]).applyMatrix4(by); out[n] = v.x; out[n + 1] = v.y; out[n + 2] = v.z; }
    return out;
  };
  let changed = false;
  /** One held thing, moved (`moved` makes the new one), gone with its shape (null), or left as it is. */
  const carry = <T extends { hold?: MatrixHold }>(item: T, moved: (move: Move) => T): T | null => {
    if (!item.hold) return item;
    const move = moveOf(item.hold);
    if (move === 'still') return item;
    changed = true;
    return move === 'gone' ? null : moved(move);
  };
  const gone: number[] = [];
  // (A pull that goes is taken out last, with its paint and its lock, the parts after it moving down: until then it
  // keeps its place, so the strokes' parts still say whose they are.)
  const pieces = pins.pieces.map((pin, n) => carry(pin, move => ({ ...pin, hold: move.hold,
    direction: v.set(...pin.direction).transformDirection(move.by).toArray() as [number, number, number], anchor: points(pin.anchor, move.by) as [number, number, number] })) ?? (gone.push(2 + n), pin));
  const kept = <T>(list: (T | null)[] | undefined) => list?.filter((item): item is T => item !== null);
  const paint = kept(pins.paint?.map(stroke => carry(stroke, move => ({ ...stroke, hold: move.hold, radius: stroke.radius * move.scale, points: points(stroke.points, move.by) }))));
  const seams = kept(pins.seams?.map(seam => carry(seam, move => ({ ...seam, hold: move.hold, points: points(seam.points, move.by) }))));
  if (!changed) return pins;
  removed?.push(...gone);
  const { paint: _paint, seams: _seams, ...rest } = pins;
  return withoutPieces({ ...rest, pieces, ...(paint?.length ? { paint } : {}), ...(seams?.length ? { seams } : {}) }, gone);
}
