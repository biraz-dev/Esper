import * as THREE from 'three';

// How a drag turns the view (view.ts). Two ways, and a snap on top of both:
//
// The turntable (the default) turns about the view's upright and stops at
// its poles, as three.js OrbitControls does: this is its arithmetic, done
// here so that a drag can also snap (below), and so that Shift can be the
// snap's key (OrbitControls pans on Shift).
//
// Free tumble (an option) turns about the screen's own axes, wherever the
// view looks, as a sculpt is turned in the hand. It has no poles; the
// camera's up vector goes round with it, so the horizon tilts: a view
// button (Front, Top, …) or Reset sets it upright again.
//
// With Shift held while it turns, the view takes the nearest of the six
// axis views (front, back, sides, top, bottom) once it is close to one
// (SNAP_DEGREES), squarely: its upright along an axis too. The drag goes on
// from where it would have been without the snap, so a view is left as
// easily as it was taken.

const KEY = 'esper-orbit-v1';
export function storedTumble(): boolean { try { return localStorage.getItem(KEY) === 'tumble'; } catch { return false; } }
export function storeTumble(on: boolean) { try { if (on) localStorage.setItem(KEY, 'tumble'); else localStorage.removeItem(KEY); } catch { /* The choice holds for this visit. */ } }

/** How near an axis view (the angle between the lines of sight) Shift takes it. */
export const SNAP_DEGREES = 18;
/** How far off its pole a snapped top or bottom view of the turntable stands: nothing to the eye, and enough to keep its heading. */
export const POLE = 1e-4;
const EPS = 1e-6;
const SNAP_TRAVEL = 6;
const AXES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].map(([x, y, z]) => new THREE.Vector3(x, y, z));

const right = new THREE.Vector3(), up = new THREE.Vector3(), offset = new THREE.Vector3(), turn = new THREE.Quaternion(), step = new THREE.Quaternion();
const upright = new THREE.Quaternion(), spherical = new THREE.Spherical(), Y = new THREE.Vector3(0, 1, 0);

/** Turns `camera` about `target` by a drag of (dx, dy) pixels in a view
 * `height` pixels tall: sideways about the screen's upright, up and down
 * about its horizontal, a view's height a whole turn (the turntable's
 * speed). The camera keeps its distance and looks at the target; its up
 * vector is the screen's upright after the turn. */
export function tumble(camera: THREE.Camera, target: THREE.Vector3, dx: number, dy: number, height: number) {
  if (!(height > 0) || !Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return;
  camera.updateMatrixWorld();
  right.setFromMatrixColumn(camera.matrixWorld, 0).normalize(); up.setFromMatrixColumn(camera.matrixWorld, 1).normalize();
  const scale = -2 * Math.PI / height;
  turn.setFromAxisAngle(up, dx * scale).multiply(step.setFromAxisAngle(right, dy * scale));
  offset.copy(camera.position).sub(target).applyQuaternion(turn);
  camera.position.copy(target).add(offset);
  // Square to the line of sight again (a long drag's rounding would lean it).
  up.applyQuaternion(turn); offset.normalize();
  camera.up.copy(up.addScaledVector(offset, -up.dot(offset)).normalize());
  camera.lookAt(target);
}

/** The turntable's turn, as OrbitControls makes it: about the camera's up
 * vector (the view's upright, which stays as it is) by the drag's width,
 * toward or away from it by its height, a view's height a whole turn; never
 * onto the upright itself (within EPS of it, as OrbitControls keeps it). */
export function turntable(camera: THREE.Camera, target: THREE.Vector3, dx: number, dy: number, height: number) {
  if (!(height > 0) || !Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return;
  upright.setFromUnitVectors(up.copy(camera.up).normalize(), Y);
  offset.copy(camera.position).sub(target).applyQuaternion(upright);
  spherical.setFromVector3(offset);
  const scale = 2 * Math.PI / height;
  spherical.theta -= dx * scale;
  spherical.phi = Math.max(EPS, Math.min(Math.PI - EPS, spherical.phi - dy * scale));
  offset.setFromSpherical(spherical).applyQuaternion(upright.invert());
  camera.position.copy(target).add(offset);
  camera.lookAt(target);
}

const nearest = (direction: THREE.Vector3, among: THREE.Vector3[]) => among.reduce((best, axis) => axis.dot(direction) > best.dot(direction) ? axis : best);

/** The axis view a view at `camera`'s pose is close enough to for Shift to
 * take it (within `degrees` between the lines of sight), or null: where the
 * camera then stands (`offset` from the target, at the distance it was),
 * its `up` vector, and the axis it looks along from (`direction`, as the
 * view cube names it: +Z is the front).
 *
 * Free (`free`), the view is square whichever way up it is: its upright the
 * axis nearest the screen's. On the turntable the upright stays the
 * turntable's: a side view stands on it, and a top or bottom view (which
 * the turntable cannot hold exactly: it has no heading there) stands POLE
 * off it, headed along the axis nearest the screen's upright. */
export function axisView(camera: THREE.Camera, target: THREE.Vector3, free: boolean, degrees = SNAP_DEGREES):
  { offset: THREE.Vector3; up: THREE.Vector3; direction: THREE.Vector3 } | null {
  const away = camera.position.clone().sub(target), distance = away.length();
  if (!(distance > 0)) return null;
  away.divideScalar(distance);
  const direction = nearest(away, AXES);
  if (direction.dot(away) < Math.cos(THREE.MathUtils.degToRad(degrees))) return null;
  camera.updateMatrixWorld();
  const screenUp = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1).normalize();
  const square = nearest(screenUp, AXES.filter(axis => axis.dot(direction) === 0));
  if (free) return { offset: direction.clone().multiplyScalar(distance), up: square.clone(), direction };
  const pole = camera.up.clone().normalize(), along = direction.dot(pole);
  if (Math.abs(along) < .5) return { offset: direction.clone().multiplyScalar(distance), up: pole, direction };
  // Above (or below) the turntable: a hair toward the side the screen's upright points away from (toward, from below).
  const lean = direction.clone().multiplyScalar(Math.cos(POLE)).addScaledVector(square, -Math.sign(along) * Math.sin(POLE));
  return { offset: lean.multiplyScalar(distance), up: pole, direction };
}

/** Whether the view's OrbitControls (with the buttons three gives them and their own turning off, view.ts)
 * act on a pen's press, which they take as the mouse's: they zoom by its middle button, and pan by its side
 * button (the right one; with Ctrl, Meta or Shift they would turn by it instead, which is off) or by its tip
 * with Ctrl or Meta (with Shift too, the press is attachTurning's, which holds their pan off). Its eraser
 * (button 5) is nothing to them. */
function controlsTake(event: PointerEvent) {
  const ctrl = event.ctrlKey || event.metaKey;
  if (event.button === 1) return true;
  if (event.button === 2) return !ctrl && !event.shiftKey;
  return event.button === 0 && ctrl && !event.shiftKey;
}

/** Turning by drags on `element`, for a view whose OrbitControls does the
 * rest (pan, zoom, pinch) with its own turning off: a drag with the main
 * button (plain, or with Shift: the snap), or with one finger or a pen,
 * turns the view, as a turntable or freely (`free`); over the controls
 * (`overControls`), a pen press the controls take as well (its middle or
 * side button, its tip with Ctrl or Meta) is left to them. `after` runs after
 * each turn (the controls' update, which tells the page the view changed);
 * `onSnap` when a drag ends in an axis view (the axis it looks along from).
 * `holdsPan` is told while a Shift-drag is this module's, so that the
 * controls do not pan by it. Shift takes a view only once the drag has
 * gone SNAP_TRAVEL pixels: a Shift-click that slips a pixel is no drag.
 * Returns what removes it. */
export function attachTurning(element: HTMLElement, options: {
  free: () => boolean; enabled: () => boolean; camera: () => THREE.Camera; target: () => THREE.Vector3; after: () => void;
  onSnap?: (direction: THREE.Vector3) => void; holdsPan?: (held: boolean) => void;
  /** Pixels a whole turn takes (the element's height unless given). */
  height?: () => number;
  /** Pixels a press may wander and still be a click; `onStart` as a drag passes them. */
  slack?: number; onStart?: (event: PointerEvent) => void;
  /** On the controls' own element (the canvas): a pen leaves them the presses they pan or zoom by
   * (`controlsTake`). Elsewhere (the view cube) nothing else takes a pen's press, and any turns the view. */
  overControls?: boolean;
}) {
  const down = new Set<number>();
  // The pose the drag turns (`pose`: what it would be with no snap), and whether the one shown is a snapped one.
  let turning: { id: number; x: number; y: number; travel: number; offset: THREE.Vector3; up: THREE.Vector3; snapped: THREE.Vector3 | null } | null = null;
  let held = false;
  const release = () => { if (held) { held = false; options.holdsPan?.(false); } };
  const end = () => {
    if (turning?.snapped) options.onSnap?.(turning.snapped);
    turning = null; release();
  };
  const onDown = (event: PointerEvent) => {
    // (A first finger or the mouse: whatever is still listed ended where no pointerup reached this element.)
    if (event.isPrimary) down.clear();
    down.add(event.pointerId);
    // A second finger makes it the controls' pinch.
    if (down.size > 1) { turning = null; release(); return; }
    if (!options.enabled()) return;
    if (event.pointerType === 'mouse' && (event.button !== 0 || event.ctrlKey || event.metaKey)) return;
    if (options.overControls && event.pointerType === 'pen' && controlsTake(event)) return;
    // (Before the controls see it: with Shift they would pan.)
    if (event.shiftKey && !held) { held = true; options.holdsPan?.(true); }
    const camera = options.camera();
    turning = { id: event.pointerId, x: event.clientX, y: event.clientY, travel: 0, offset: camera.position.clone().sub(options.target()), up: camera.up.clone(), snapped: null };
  };
  const onMove = (event: PointerEvent) => {
    if (!turning || event.pointerId !== turning.id) return;
    if (!options.enabled()) { turning = null; release(); return; }
    const dx = event.clientX - turning.x, dy = event.clientY - turning.y;
    if (!turning.travel) { if (Math.hypot(dx, dy) < (options.slack ?? 0)) return; options.onStart?.(event); }
    turning.x = event.clientX; turning.y = event.clientY; turning.travel += Math.hypot(dx, dy);
    const camera = options.camera(), target = options.target(), free = options.free();
    // From where the drag itself has brought the view (not from a snapped pose shown meanwhile).
    camera.position.copy(target).add(turning.offset); camera.up.copy(turning.up); camera.lookAt(target);
    (free ? tumble : turntable)(camera, target, dx, dy, options.height?.() ?? element.clientHeight);
    turning.offset.copy(camera.position).sub(target); turning.up.copy(camera.up);
    const snap = event.shiftKey && turning.travel >= SNAP_TRAVEL ? axisView(camera, target, free) : null;
    if (snap) { camera.position.copy(target).add(snap.offset); camera.up.copy(snap.up); camera.lookAt(target); }
    turning.snapped = snap ? snap.direction : null;
    options.after();
  };
  const onUp = (event: PointerEvent) => { down.delete(event.pointerId); if (turning?.id === event.pointerId) end(); };
  // (Capture: before the controls' own listener on the same element.)
  element.addEventListener('pointerdown', onDown, true); element.addEventListener('pointermove', onMove);
  element.addEventListener('pointerup', onUp); element.addEventListener('pointercancel', onUp);
  return () => {
    release();
    element.removeEventListener('pointerdown', onDown, true); element.removeEventListener('pointermove', onMove);
    element.removeEventListener('pointerup', onUp); element.removeEventListener('pointercancel', onUp);
  };
}
