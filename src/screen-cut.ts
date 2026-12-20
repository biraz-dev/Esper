import * as THREE from 'three';
import { validateContour, type ContourPoint, type SDFPrimitiveParameters } from './sdf-primitives';
import { boxHoldsPage } from './box-presses';

export type ScreenCutBox = { position: THREE.Vector3; orientation: THREE.Quaternion; size: number; plane: THREE.Plane };

// A screen line defines a plane through the camera rays in either projection.
// Its left side (in screen pixels) is the portion removed by the negative box.
export function screenCutBox(camera: THREE.Camera, start: THREE.Vector2, end: THREE.Vector2,
  viewport: { width: number; height: number }, bounds: THREE.Box3): ScreenCutBox | null {
  if (bounds.isEmpty() || viewport.width <= 0 || viewport.height <= 0 || start.distanceTo(end) < 8) return null;
  camera.updateMatrixWorld();
  const world = (point: THREE.Vector2, depth: number) => new THREE.Vector3(point.x / viewport.width * 2 - 1,
    1 - point.y / viewport.height * 2, depth).unproject(camera);
  const a = world(start, -.5), b = world(end, -.5), c = world(start, .5);
  const normal = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
  if (!normal.toArray().every(Number.isFinite) || normal.lengthSq() < .5) return null;
  const mid = start.clone().add(end).multiplyScalar(.5);
  const left = new THREE.Vector2(end.y - start.y, start.x - end.x).normalize().multiplyScalar(16).add(mid);
  const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, a);
  if (plane.distanceToPoint(world(left, -.5)) < 0) { normal.negate(); plane.negate(); }
  const boundsCenter = bounds.getCenter(new THREE.Vector3());
  const center = plane.projectPoint(boundsCenter, new THREE.Vector3());
  // Two diagonals cover the complete model in depth and along the line.
  const diagonal = bounds.getSize(new THREE.Vector3()).length();
  const size = Math.max(diagonal * 2, plane.distanceToPoint(boundsCenter) + diagonal, .001);
  const tangent = b.clone().sub(a).normalize(), depth = normal.clone().cross(tangent).normalize();
  const orientation = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(normal, tangent, depth));
  return { position: center.addScaledVector(normal, size), orientation, size, plane };
}

const S = Math.SQRT1_2;
// The eight directions a Shift-constrained line can take, exactly.
const DIRECTIONS = [[1, 0], [S, S], [0, 1], [-S, S], [-1, 0], [-S, -S], [0, -1], [S, -S]].map(([x, y]) => new THREE.Vector2(x, y));

/** Where a line from `start` toward `pointer` ends with Shift held: on the
 * nearest multiple of 45 degrees, as far along it as the pointer reaches. */
export function snapScreenLine(start: THREE.Vector2, pointer: THREE.Vector2): THREE.Vector2 {
  const offset = pointer.clone().sub(start);
  if (offset.lengthSq() === 0) return pointer.clone();
  const step = Math.round(Math.atan2(offset.y, offset.x) / (Math.PI / 4)), direction = DIRECTIONS[(step % 8 + 8) % 8];
  return start.clone().addScaledVector(direction, Math.max(0, offset.dot(direction)));
}


/** What a cut is drawn with: a line (a box takes the side to its left), a
 * circle (a cylinder through it), or a polygon of points (a prism through it). */
export type CutShape = 'line' | 'circle' | 'polygon';
/** A cutter a circle or a polygon places: a cylinder or an extruded polygon
 * along the line of sight, where to put it, and its own dimensions (at a
 * uniform `scale`). */
export type ScreenCutSolid = { kind: 'sdf-cylinder' | 'sdf-polygon'; position: THREE.Vector3; orientation: THREE.Quaternion; scale: number; sdf: SDFPrimitiveParameters };
export type ScreenCut = ({ shape: 'line' } & ScreenCutBox) | ({ shape: 'circle' | 'polygon' } & ScreenCutSolid);

// A shape drawn on the screen is carried through the scene along the line of
// sight through its middle: `at` is where a screen point lies on the plane
// through the middle of what is cut, square to the view; `axis` the line of
// sight there, away from the eye; `x` and `z` the screen's right and up,
// square to it; `eye` how far the eye is (a perspective view: the shape
// grows with distance from it; Infinity in an orthographic one); and
// [`near`, `far`] the stretch of the axis, from that plane, that passes
// right through what is cut (two of its diagonals each way) without
// reaching back to the eye.
function sightFrame(camera: THREE.Camera, middle: THREE.Vector2, viewport: { width: number; height: number }, bounds: THREE.Box3) {
  camera.updateMatrixWorld();
  const world = (point: THREE.Vector2, depth: number) => new THREE.Vector3(point.x / viewport.width * 2 - 1, 1 - point.y / viewport.height * 2, depth).unproject(camera);
  const forward = camera.getWorldDirection(new THREE.Vector3()), centre = bounds.getCenter(new THREE.Vector3());
  const at = (point: THREE.Vector2) => {
    const from = world(point, -1), direction = world(point, 1).sub(from).normalize();
    return from.addScaledVector(direction, centre.clone().sub(from).dot(forward) / direction.dot(forward));
  };
  const origin = at(middle), start = world(middle, -1), axis = world(middle, 1).sub(start).normalize();
  const x = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0); x.addScaledVector(axis, -x.dot(axis)).normalize();
  const z = x.clone().cross(axis).normalize();
  const perspective = (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true;
  const eye = perspective ? origin.distanceTo(camera.getWorldPosition(new THREE.Vector3())) : Infinity;
  const reach = Math.max(bounds.getSize(new THREE.Vector3()).length() * 2, .001);
  const orientation = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, axis, z));
  return { at, origin, axis, x, z, eye, near: -Math.min(reach, eye * .9), far: reach, orientation };
}

/** The cylinder a circle drawn on the screen (its `centre`, and `radius` in
 * pixels) cuts with: along the line of sight through the centre, right
 * through `bounds`, as wide as the circle is where it passes the middle of
 * them. In a perspective view it widens away from the eye as the circle's
 * sight lines do (a cone's frustum), so the cut is the circle drawn at
 * every depth. Null for a circle too small to mean one, or nothing to cut. */
export function screenCutCylinder(camera: THREE.Camera, centre: THREE.Vector2, radius: number,
  viewport: { width: number; height: number }, bounds: THREE.Box3): ScreenCutSolid | null {
  if (bounds.isEmpty() || viewport.width <= 0 || viewport.height <= 0 || !(radius >= 4)) return null;
  const frame = sightFrame(camera, centre, viewport, bounds);
  const wide = (frame.at(centre.clone().add(new THREE.Vector2(radius, 0))).distanceTo(frame.origin)
    + frame.at(centre.clone().add(new THREE.Vector2(0, radius))).distanceTo(frame.origin)) / 2;
  const radiusAt = (along: number) => wide * (Number.isFinite(frame.eye) ? 1 + along / frame.eye : 1);
  // (A narrow one through a large form: the scale grows to keep its length within a primitive's thousand.)
  const bottom = radiusAt(frame.near), top = radiusAt(frame.far), scale = Math.max(bottom, top, (frame.far - frame.near) / 1000);
  if (![wide, bottom, top, scale].every(Number.isFinite) || !(scale > 0)) return null;
  return { kind: 'sdf-cylinder', position: frame.origin.clone().addScaledVector(frame.axis, (frame.near + frame.far) / 2), orientation: frame.orientation, scale,
    sdf: { bottomRadius: bottom / scale, topRadius: top / scale, height: Math.min(1000, (frame.far - frame.near) / scale) } };
}

/** The prism a polygon drawn on the screen (`points`, three to 64 of them,
 * in order) cuts with: its outline carried along the line of sight through
 * its middle, right through `bounds`, at the size it has where it passes
 * the middle of them (exactly the outline in an orthographic view; in a
 * perspective one, the outline there). Throws what is wrong with an
 * outline that cannot be one (it crosses itself, or encloses nothing);
 * null for too few points, or nothing to cut. */
export function screenCutPolygon(camera: THREE.Camera, points: THREE.Vector2[],
  viewport: { width: number; height: number }, bounds: THREE.Box3): ScreenCutSolid | null {
  if (bounds.isEmpty() || viewport.width <= 0 || viewport.height <= 0 || points.length < 3 || points.length > 64) return null;
  const box = new THREE.Box2().setFromPoints(points), frame = sightFrame(camera, box.getCenter(new THREE.Vector2()), viewport, bounds);
  const local = points.map(point => { const offset = frame.at(point).sub(frame.origin); return [offset.dot(frame.x), offset.dot(frame.z)] as [number, number]; });
  const outline = Math.max(...local.flat().map(Math.abs));
  // (A small one through a large form: as a circle's, the scale keeps its length within a primitive's thousand.)
  const scale = outline > 0 ? Math.max(outline, (frame.far - frame.near) / 1000) : outline;
  if (!Number.isFinite(scale) || !(scale > 0)) return null;
  const contour: ContourPoint[] = local.map(([x, z]) => ({ position: [x / scale, z / scale], in: [0, 0], out: [0, 0] }));
  validateContour(contour);
  return { kind: 'sdf-polygon', position: frame.origin.clone().addScaledVector(frame.axis, (frame.near + frame.far) / 2), orientation: frame.orientation, scale,
    sdf: { contour, height: Math.min(1000, (frame.far - frame.near) / scale) } };
}

// `bounds` (a world box) in a cutter's own space: the box about its corners there.
function boundsIn(bounds: THREE.Box3, position: THREE.Vector3, orientation: THREE.Quaternion, scale: number) {
  const inverse = new THREE.Matrix4().compose(position, orientation, new THREE.Vector3().setScalar(scale)).invert();
  const local = new THREE.Box3();
  for (let corner = 0; corner < 8; corner++) local.expandByPoint(new THREE.Vector3(corner & 1 ? bounds.max.x : bounds.min.x,
    corner & 2 ? bounds.max.y : bounds.min.y, corner & 4 ? bounds.max.z : bounds.min.z).applyMatrix4(inverse));
  return local;
}

/** Whether a line's cutter passes through `bounds` (a world box): its box
 * (screenCutBox: two units wide at `position`, turned by `orientation`, at
 * `size` to the unit; its face on the line), not all that lies beyond the
 * line. The box's corners, in the cutter's own space, within its cube. */
export function cutBoxReaches(cut: ScreenCutBox, bounds: THREE.Box3): boolean {
  if (bounds.isEmpty()) return false;
  const local = boundsIn(bounds, cut.position, cut.orientation, cut.size);
  return local.max.x >= -1 && local.min.x <= 1 && local.max.y >= -1 && local.min.y <= 1 && local.max.z >= -1 && local.min.z <= 1;
}

/** Whether a placed cutter passes through `bounds` (a world box): the box's
 * corners, in the cutter's own space, about its axis within its width and
 * along it within its length. (A cylinder by its radius; a polygon by the
 * box about its outline.) */
export function cutSolidReaches(cut: ScreenCutSolid, bounds: THREE.Box3): boolean {
  if (bounds.isEmpty()) return false;
  const local = boundsIn(bounds, cut.position, cut.orientation, cut.scale);
  const half = (cut.sdf.height ?? 0) / 2;
  if (local.max.y < -half || local.min.y > half) return false;
  if (cut.kind === 'sdf-cylinder') {
    const radius = Math.max(cut.sdf.bottomRadius ?? 0, cut.sdf.topRadius ?? 0);
    const x = Math.max(local.min.x, Math.min(0, local.max.x)), z = Math.max(local.min.z, Math.min(0, local.max.z));
    return Math.hypot(x, z) <= radius;
  }
  const outline = new THREE.Box2().setFromPoints((cut.sdf.contour ?? []).map(point => new THREE.Vector2(...point.position)));
  return local.max.x >= outline.min.x && local.min.x <= outline.max.x && local.max.z >= outline.min.y && local.min.z <= outline.max.y;
}

type Options = {
  canvas: HTMLCanvasElement; buttons: Record<CutShape, HTMLButtonElement>; getCamera: () => THREE.Camera;
  getBounds: () => THREE.Box3; canStart: () => boolean; onCommit: (cut: ScreenCut) => void;
  onActiveChange: (active: boolean) => void; setNavigation: (enabled: boolean) => void;
  report: (message: string) => void;
  /** Whether a press just made belongs to something else (a gizmo handle under it): out by the held keys, the tool then gives way. */
  yields?: () => boolean;
  /** Whether Slice is on (main.ts): a cut then separates, and what is red becomes the new piece rather than going. */
  slicing?: () => boolean;
  /** Why there is nothing to cut, where the page knows better than that there is no solid (main-tools.ts: only Cages
   * whose forms are still being made, or could not be made): said in place of those words. Undefined: those words. */
  whyEmpty?: () => string | undefined;
};

const NAMES: Record<CutShape, string> = { line: 'Line cut', circle: 'Circle cut', polygon: 'Polygon cut' };
const HINTS: Record<CutShape, string> = {
  line: 'Line cut · Drag across the solid · Shift snaps to 45° · Hold Space to move the line · Red side is removed · Reverse the drag to cut the other side · Escape cancels',
  circle: 'Circle cut · Drag from the middle of the hole outward · Hold Space to move it · A cylinder cuts along the line of sight · Escape cancels',
  polygon: 'Polygon cut · Click its corners · Click the first one again, or press Enter, to cut · Shift snaps to 45° · Backspace takes the last corner back · Escape cancels',
};
// With Slice on, nothing is removed: the red side becomes the new piece.
const SLICE_HINTS: Record<CutShape, string> = { ...HINTS,
  line: 'Line cut · Drag across the solid · Shift snaps to 45° · Hold Space to move the line · Red side becomes the new piece · Reverse the drag for the other side · Escape cancels',
};
const LABELS = { cut: 'Red is removed', slice: 'Red becomes the new piece' };
/** How near the first corner (pixels) a click closes a polygon. */
const CLOSE = 12;
// The longest a double click takes (the usual system setting).
const DOUBLE_CLICK = 500;
// The inputs that take typed text.
const TEXT_FIELDS = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number']);
/** Where a key was typed when it is not the tool's: in a dialog that holds
 * the page (the rename box, Hotkeys), which has every key, or in a text field
 * (a name being typed), which has its Space, Enter and Backspace: Escape
 * typed there still puts the tool away. A box that holds the page has every
 * key while it is open, wherever the focus is: when Hotkeys redraws its rows
 * (a key set or taken off), the focus falls from the box to the page, and the
 * browser still closes the box on an Escape left to it. */
function typedIn(event: KeyboardEvent): 'dialog' | 'field' | null {
  const target = event.target as HTMLElement | null;
  if (target?.closest?.('dialog:modal') || boxHoldsPage()) return 'dialog';
  if (!target?.closest) return null;
  return target.isContentEditable || target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' && TEXT_FIELDS.has((target as HTMLInputElement).type) ? 'field' : null;
}

export function createScreenCut(options: Options) {
  const { canvas, buttons } = options;
  const overlay = document.createElement('div'); overlay.className = 'screen-cut-overlay'; overlay.hidden = true;
  overlay.style.cssText = 'position:absolute;inset:0;z-index:6;pointer-events:none;overflow:hidden';
  overlay.innerHTML = '<svg width="100%" height="100%"><polygon fill="#cd796f" fill-opacity=".13"/><circle fill="#cd796f" fill-opacity=".13" stroke="#efaaa0" stroke-width="2" stroke-dasharray="6 4"/><polyline fill="none" stroke="#efaaa0" stroke-width="2" stroke-dasharray="6 4"/><line stroke="#efaaa0" stroke-width="2" stroke-dasharray="6 4"/><circle class="first" r="5" fill="none" stroke="#efaaa0" stroke-width="2"/></svg><span style="position:absolute;left:12px;bottom:12px;color:#efaaa0;background:#12151ad9;border:1px solid #cd796f66;border-radius:6px;padding:6px 8px;font-size:12px">Red is removed</span>';
  canvas.parentElement!.append(overlay);
  const line = overlay.querySelector('line')!, fill = overlay.querySelector('polygon')!, round = overlay.querySelector('circle')!;
  const path = overlay.querySelector('polyline')!, first = overlay.querySelector<SVGCircleElement>('circle.first')!;
  const label = overlay.querySelector('span');
  // What is being drawn. A line or a circle: a press (`start`, where it
  // began; `end`, where it ends: the pointer, snapped with Shift), the whole
  // of it moved by the pointer while Space is held. A polygon: its corners
  // so far (`corners`) and where the next would go (`end`).
  let active = false, shape: CutShape = 'line';
  let press: { id: number; start: THREE.Vector2; pointer: THREE.Vector2; end: THREE.Vector2 } | null = null;
  let corners: THREE.Vector2[] = [], next: THREE.Vector2 | null = null;
  let shift = false, space = false;
  // Out by the held keys (Ctrl+Shift), Shift is down for the hold itself: it
  // snaps only once it has been let go and pressed again.
  let momentary = false, shiftArmed = true;
  // Where a click closed a polygon when the tool came straight out again
  // (the keys still held): the rest of a double click there, the pointer
  // not moved, starts no new outline.
  let closedAt: THREE.Vector2 | null = null, closedTime = 0;
  // While a cut is handed over (onCommit): the tool out again from within it,
  // the keys still held, leaves what the cut said on show.
  let committing = false;
  function commit(cut: ScreenCut) { committing = true; try { options.onCommit(cut); } finally { committing = false; } }
  const snapping = (held: boolean) => held && shiftArmed;
  function clear() {
    for (const element of [line, path]) for (const name of ['x1', 'y1', 'x2', 'y2', 'points']) element.removeAttribute(name);
    fill.setAttribute('points', ''); round.setAttribute('r', '0'); first.setAttribute('visibility', 'hidden');
  }
  // (`yielding`: to a gesture that has the view's navigation in hand itself.)
  function cancel(yielding = false) {
    const pointer = press?.id; press = null; corners = []; next = null; closedAt = null; active = false; space = false; momentary = false; shiftArmed = true;
    overlay.hidden = true; canvas.style.cursor = '';
    if (pointer !== undefined && canvas.hasPointerCapture(pointer)) canvas.releasePointerCapture(pointer);
    if (!yielding) options.setNavigation(true);
    for (const button of Object.values(buttons)) button.setAttribute('aria-pressed', 'false'); options.onActiveChange(false);
  }
  function local(event: { clientX: number; clientY: number }) {
    const rect = canvas.getBoundingClientRect(); return new THREE.Vector2(event.clientX - rect.left, event.clientY - rect.top);
  }
  // The pointer moved to `to` (or Shift changed): move the shape, or its end.
  function follow(to: THREE.Vector2) {
    if (press) {
      if (space) press.start.add(to.clone().sub(press.pointer));
      press.pointer = to;
      press.end = shape === 'line' && shift ? snapScreenLine(press.start, to) : to.clone();
    } else if (shape === 'polygon') {
      next = corners.length && shift ? snapScreenLine(corners[corners.length - 1], to) : to.clone();
    }
    preview();
  }
  // The label says what becomes of what is red: as Slice is now (it may be
  // switched while the tool is out, and the switch asks for this again).
  function relabel() {
    const words = options.slicing?.() === true ? LABELS.slice : LABELS.cut;
    if (label && label.textContent !== words) label.textContent = words;
  }
  function preview() {
    relabel();
    if (shape === 'polygon') {
      const shown = next ? [...corners, next] : corners;
      path.setAttribute('points', shown.map(p => `${p.x},${p.y}`).join(' '));
      fill.setAttribute('points', shown.length >= 3 ? shown.map(p => `${p.x},${p.y}`).join(' ') : '');
      if (corners.length) { first.setAttribute('cx', String(corners[0].x)); first.setAttribute('cy', String(corners[0].y)); first.setAttribute('visibility', corners.length >= 3 ? 'visible' : 'hidden'); }
      return;
    }
    if (!press) return;
    const { start: a, end: b } = press;
    if (shape === 'circle') {
      round.setAttribute('cx', String(a.x)); round.setAttribute('cy', String(a.y)); round.setAttribute('r', String(a.distanceTo(b)));
      return;
    }
    line.setAttribute('x1', String(a.x)); line.setAttribute('y1', String(a.y));
    line.setAttribute('x2', String(b.x)); line.setAttribute('y2', String(b.y));
    const tangent = b.clone().sub(a).normalize(), left = new THREE.Vector2(tangent.y, -tangent.x);
    const reach = Math.hypot(canvas.clientWidth, canvas.clientHeight) * 3;
    const start = a.clone().addScaledVector(tangent, -reach), end = b.clone().addScaledVector(tangent, reach);
    fill.setAttribute('points', [start, end, end.clone().addScaledVector(left, reach), start.clone().addScaledVector(left, reach)].map(p => `${p.x},${p.y}`).join(' '));
  }
  const size = () => ({ width: canvas.clientWidth, height: canvas.clientHeight });
  // The polygon drawn so far, closed: cut with it, or say why it cannot be one (and keep it, to mend).
  function closePolygon(at?: THREE.Vector2, time = 0) {
    if (corners.length < 3) { options.report('Polygon cut · Click at least three corners'); return; }
    let cut: ScreenCutSolid | null;
    try { cut = screenCutPolygon(options.getCamera(), corners, size(), options.getBounds()); }
    catch (error) { options.report(`Polygon cut · ${error instanceof Error ? error.message : String(error)} · Backspace takes the last corner back`); return; }
    if (!cut) { options.report('Polygon cut · That outline encloses nothing to cut with'); return; }
    cancel(); commit({ shape: 'polygon', ...cut });
    if (at && active && shape === 'polygon' && !corners.length) { closedAt = at.clone(); closedTime = time; }
  }
  canvas.addEventListener('pointerdown', event => {
    if (!active || event.button !== 0) return;
    // (While a line or a circle is drawn, another pointer's press is no one's: a second finger takes nothing over.)
    if (press && press.id !== event.pointerId) { event.preventDefault(); event.stopImmediatePropagation(); return; }
    // Out by the held keys, a press on a gizmo handle is the gizmo's (Ctrl+Shift there copies and moves): the tool is away.
    if (momentary && !press && !corners.length && options.yields?.()) { cancel(true); return; }
    event.preventDefault(); event.stopImmediatePropagation(); canvas.focus({ preventScroll: true });
    const at = local(event); shift = snapping(event.shiftKey);
    if (shape === 'polygon') {
      // (The second press of a double click that closed the last outline.)
      if (closedAt && !corners.length && at.distanceTo(closedAt) <= 2 && event.timeStamp - closedTime <= DOUBLE_CLICK) return;
      closedAt = null;
      follow(at);
      const corner = next ?? at;
      // (The pointer near the first corner closes it, or the corner Shift snaps it to: onto the first is no new corner.)
      if (corners.length >= 3 && Math.min(at.distanceTo(corners[0]), corner.distanceTo(corners[0])) <= CLOSE) { closePolygon(at, event.timeStamp); return; }
      if (corners.length >= 64) { options.report('Polygon cut · 64 corners are the most an outline takes · Press Enter to cut'); return; }
      // (A second press on the last corner, a double click, adds nothing.)
      if (!corners.length || corner.distanceTo(corners[corners.length - 1]) > 2) corners.push(corner.clone());
      preview(); return;
    }
    press = { id: event.pointerId, start: at, pointer: at.clone(), end: at.clone() }; canvas.setPointerCapture(event.pointerId); preview();
  }, true);
  canvas.addEventListener('pointermove', event => {
    if (!active || press && press.id !== event.pointerId || !press && shape !== 'polygon') return;
    if (press) { event.preventDefault(); event.stopImmediatePropagation(); }
    const to = local(event);
    if (closedAt && to.distanceTo(closedAt) > 2) closedAt = null;
    shift = snapping(event.shiftKey); follow(to);
  }, true);
  canvas.addEventListener('pointerup', event => {
    if (!active || !press || press.id !== event.pointerId) return;
    event.preventDefault(); event.stopImmediatePropagation(); shift = snapping(event.shiftKey); follow(local(event));
    const cut: ScreenCut | null = shape === 'circle'
      ? (found => found && { shape: 'circle' as const, ...found })(screenCutCylinder(options.getCamera(), press.start, press.start.distanceTo(press.end), size(), options.getBounds()))
      : (found => found && { shape: 'line' as const, ...found })(screenCutBox(options.getCamera(), press.start, press.end, size(), options.getBounds()));
    if (!cut) { const id = press.id; press = null; if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id); clear(); return; }
    cancel(); commit(cut);
  }, true);
  canvas.addEventListener('dblclick', event => {
    if (!active || shape !== 'polygon') return;
    event.preventDefault(); event.stopImmediatePropagation();
    // (The double click whose first press closed the last outline: done.)
    if (closedAt && !corners.length) { closedAt = null; return; }
    closePolygon();
  }, true);
  // (A Line or Circle drag is put away only by its own pointer taken away: another one's, a second finger or a
  // palm the system rejects, leaves the drag alone. Anything else taken away puts the tool away, as it always did.)
  canvas.addEventListener('pointercancel', event => {
    if (active && (!press || press.id === event.pointerId)) cancel();
  }, true);
  canvas.addEventListener('lostpointercapture', event => { if (press?.id === event.pointerId) cancel(); });
  window.addEventListener('keydown', event => {
    if (!active) return;
    // (Where a key was typed is asked only of a key that would be the tool's: Shift, which repeats while it is held
    // through a drag, and every other key pass without.)
    if (event.key === 'Escape') {
      if (typedIn(event) !== 'dialog') { event.preventDefault(); event.stopImmediatePropagation(); cancel(); options.report(`${NAMES[shape]} cancelled.`); }
      return;
    }
    // While the tool is out, Space moves the shape (not command search); held
    // as the drag starts, it places the start. Shift snaps a line.
    if ((event.code === 'Space' || event.key === ' ') && !typedIn(event)) { event.preventDefault(); event.stopImmediatePropagation(); space = true; return; }
    if (shape === 'polygon' && (event.key === 'Enter' || event.key === 'Backspace') && corners.length && !typedIn(event)) {
      event.preventDefault(); event.stopImmediatePropagation();
      if (event.key === 'Enter') closePolygon(); else { corners.pop(); preview(); }
      return;
    }
    if (event.key === 'Shift' && shiftArmed && !shift && (press || corners.length)) { shift = true; follow(press ? press.pointer : next ?? corners[corners.length - 1]); }
  }, true);
  window.addEventListener('keyup', event => {
    if (!active) return;
    if (event.code === 'Space' || event.key === ' ') {
      space = false;
      if (!typedIn(event)) { event.preventDefault(); event.stopImmediatePropagation(); }
      return;
    }
    if (event.key === 'Shift') {
      shiftArmed = true;
      if (shift && (press || corners.length)) { shift = false; follow(press ? press.pointer : next ?? corners[corners.length - 1]); }
    }
  }, true);
  window.addEventListener('blur', () => { space = false; });
  return {
    get active() { return active; },
    /** The shape the tool is out with, or was last. */
    get shape() { return shape; },
    /** Whether a cut is being drawn (a drag begun, or a polygon's corners placed). */
    get drawing() { return !!press || corners.length > 0; },
    /** Whether it is out by the held keys (ends when they are let go, unless a cut is being drawn). */
    get momentary() { return active && momentary; },
    /** Takes the tool out with `with` (the same shape again puts it away); `held`: by the held keys. */
    begin(using: CutShape = shape, held = false) {
      if (active) { const same = using === shape; cancel(); if (same) return; }
      // (Held keys with nothing to cut say nothing: they may be on their way to a chord.)
      if (!options.canStart() || options.getBounds().isEmpty()) {
        if (!held) options.report(`${NAMES[using]} · ${(options.canStart() && options.whyEmpty?.()) || 'Add an SDF solid, or convert your mesh to an SDF volume first.'}`);
        return;
      }
      shape = using; active = true; momentary = held; shiftArmed = !held; shift = false; overlay.hidden = false; clear();
      relabel();
      canvas.style.cursor = 'crosshair'; buttons[shape].setAttribute('aria-pressed', 'true'); options.setNavigation(false); options.onActiveChange(true);
      // (Out again from within a cut, the keys still held: the cut's own message stays.)
      if (!committing) options.report((options.slicing?.() === true ? SLICE_HINTS : HINTS)[shape]);
    },
    cancel: () => cancel(),
    /** Says again on the view what becomes of what is red: Slice was switched (main.ts). */
    relabel: () => relabel(),
  };
}
