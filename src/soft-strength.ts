import * as THREE from 'three';
import { setValue } from './dom-sync';
import { turnMemory, turnShareAbout } from './turn-share';

// Soft selection's Strength (docs/soft-selection.md): how much of what the hand does with the gizmo, or with a handle
// dragged in the view, a soft move takes, as a brush's opacity does: at 10% a pull of 20 mm moves what is chosen 2 mm,
// and what goes along its share of that. It is taken off the hand's own change, before anything is made of it, so the
// handles stay on the clay, nudges made at any strength join in one Field, and the Field holds what was really done
// (its own Strength begins at 1, to be turned down later). A number typed in the Inspector is exact, and not softened.
// One setting for every soft selection: on a Cage, at a spot, and of whole shapes. Kept while the page is open.

export const SOFT_STRENGTH_LEAST = .01;
/** Pixels that a drag up or down with B held goes from nothing to the whole. */
export const SOFT_STRENGTH_TRAVEL = 200;
/** Pixels before a drag with B held says whether it sets the reach (sideways) or the strength (up and down). */
const WAY_TRAVEL = 4;

let strength = 1;
export const softStrength = () => strength;
const inPercent = (value: number) => Math.round(Math.min(1, Math.max(SOFT_STRENGTH_LEAST, value)) * 100) / 100;
/** Sets it, a whole number of percent from 1 to 100; whether that changed it. */
export function setSoftStrength(value: number): boolean {
  const next = Number.isFinite(value) ? inPercent(value) : strength, changed = next !== strength;
  strength = next;
  return changed;
}
export const softStrengthDragged = (start: number, up: number) => inPercent(start + up / SOFT_STRENGTH_TRAVEL);
/** What a drag with B held sets, by where it has gone from its press; nothing yet while it has hardly moved. */
export const softDragWay = (dx: number, dy: number): 'reach' | 'strength' | null =>
  Math.max(Math.abs(dx), Math.abs(dy)) < WAY_TRAVEL ? null : Math.abs(dx) >= Math.abs(dy) ? 'reach' : 'strength';
/** For the footer, after the reach: nothing at the whole strength. */
export const strengthSaid = () => strength < 1 ? ` · Strength ${Math.round(strength * 100)}%` : '';
export const strengthWords = () => `Soft selection · Strength ${Math.round(strength * 100)}% · ${strength < 1 ? 'What you move goes that much of the way your hand goes' : 'What you move goes as far as your hand'}`;
/** How plainly the gradient is drawn: it fades with the strength, and can still be read at the least. */
export const strengthLook = () => .3 + .7 * strength;

/** `share` of the gizmo's change `delta`: of a move its share, of a turn its share of the angle about the same line,
 * of a scale its share about the same point. `gesture` lasts the gesture (a turn is followed past half a turn). */
export function shareOfChange(delta: THREE.Matrix4, share: number, gesture: object): THREE.Matrix4 {
  if (share === 1) return delta;
  const turned = turnShareAbout(delta, share, turnMemory(gesture));
  if (turned) return turned;
  const still = new THREE.Matrix4().elements;
  return new THREE.Matrix4().fromArray(delta.elements.map((value, i) => still[i] + share * (value - still[i])));
}

/** `share` of a move that may turn as it goes (Surface snap with Align normal turns what it puts down): that much of
 * the way, straight, and that much of the turn about itself. Read as one turn, the two would swing it round an arc. */
export function shareOfMove(from: THREE.Matrix4, to: THREE.Matrix4, share: number): THREE.Matrix4 {
  const undo = from.clone().invert();
  if (share === 1) return to.clone().multiply(undo);
  const at = new THREE.Vector3(), turn = new THREE.Quaternion(), size = new THREE.Vector3(), end = new THREE.Vector3(), turned = new THREE.Quaternion();
  from.decompose(at, turn, size); to.decompose(end, turned, size);
  return new THREE.Matrix4().compose(at.lerp(end, share), turn.slerp(turned, share), size).multiply(undo);
}

/** The Strength box of an Inspector's Soft row. Returns what shows it as it now is. */
export function createStrengthBox(root: ParentNode, id: string, set: (strength: number) => void, done: () => void): () => void {
  const box = root.querySelector<HTMLInputElement>(id);
  if (!box) return () => {};
  // (As the reach's: Enter sets it, as the focus goes back to the view.)
  box.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); done(); } };
  box.onchange = () => { const value = Number(box.value); if (box.value !== '' && Number.isFinite(value) && value > 0) set(value / 100); };
  const show = () => setValue(box, String(Math.round(strength * 100)));
  // (Left empty, or past its ends: it says again what the strength is.)
  box.onblur = show;
  return () => { if ((root as Document).activeElement !== box) show(); };
}
