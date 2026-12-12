import * as THREE from 'three';
import { primitiveParameters, validateContour, type ContourPoint } from './sdf-primitives';
import { quaternionFromNormal } from './workplane-frame';
import { applyPolygonPointUpdates, curvedPolygonPoint, polygonDisplayPoints, polygonPartPosition, polygonPoint, togglePolygonPoint, type PolygonPart } from './polygon-points';
import { boxHoldsPage } from './box-presses';

type Frame = { position: THREE.Vector3; orientation: THREE.Quaternion };
type Options = {
  canvas: HTMLCanvasElement; getCamera: () => THREE.Camera; getSelected: () => THREE.Mesh | null;
  getWorkplane: () => Frame; onCreate: (points: ContourPoint[], frame: Frame) => THREE.Mesh;
  onStart: () => void; onChange: () => void; onEnd: () => void; onSelectionChange: () => void;
  /** The pen out or put away; put away, `polygon`: whether a polygon is there to edit (the one just made, or one selected before). */
  onDrawingChange: (drawing: boolean, polygon?: boolean) => void; setNavigation: (enabled: boolean) => void;
  canEdit: () => boolean; onError?: (message: string) => void;
};
const geometry = new THREE.BufferGeometry();
geometry.boundingBox = new THREE.Box3(new THREE.Vector3(), new THREE.Vector3());
const material = new THREE.MeshBasicMaterial();
const parse = (key: string) => { const [index, part] = key.split(':'); return { index: Number(index), part: part as PolygonPart }; };
const pointsOf = (object: THREE.Mesh): ContourPoint[] => object.userData.sdf.contour ?? primitiveParameters('polygon', object.userData.sdf).contour;
const keysOf = (points: ContourPoint[]) => points.flatMap((point, index) =>
  (curvedPolygonPoint(point) ? ['position', 'in', 'out'] : ['position']).map(part => `${index}:${part}`));

// The pen drafts a planar contour outside the scene. Only a valid closed shape
// creates an object, making cancellation a true no-op and creation one undo.
export function createPolygonEditor(options: Options) {
  const { canvas } = options, viewport = canvas.parentElement!;
  const overlay = document.createElement('div');
  overlay.className = 'polygon-handles'; overlay.hidden = true;
  overlay.setAttribute('role', 'group'); overlay.setAttribute('aria-label', 'Polygon contour points and handles');
  overlay.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:4';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;overflow:visible;pointer-events:none';
  const outline = document.createElementNS(svg.namespaceURI, 'path');
  outline.setAttribute('fill', 'none'); outline.setAttribute('stroke', '#a8c4e5'); outline.setAttribute('stroke-width', '1.5');
  svg.append(outline); overlay.append(svg); viewport.append(overlay);
  const buttons = new Map<string, HTMLButtonElement>(), leaders = new Map<string, HTMLDivElement>();
  const raycaster = new THREE.Raycaster();
  let owner: THREE.Mesh | null = null, targets: THREE.Mesh[] = [], transformStart: ContourPoint[] | null = null;
  let editError = '';
  let drawing = false, draft: ContourPoint[] = [], frame: Frame | null = null, hover: THREE.Vector3 | null = null;
  type Drag = { object: THREE.Mesh; button: HTMLButtonElement; id: number; initial: ContourPoint[];
    plane: THREE.Plane; start: THREE.Vector3; positions: THREE.Vector3[]; x: number; y: number; started: boolean;
    /** The corner this press holds, unmoved, for the right-click a finger or the pen's tip sends while still down. */
    held: number | null };
  let drag: Drag | null = null;
  function report(error: unknown) { options.onError?.(error instanceof Error ? error.message : String(error)); }
  function ray(event: PointerEvent) {
    const rect = canvas.getBoundingClientRect(), camera = options.getCamera(); camera.updateMatrixWorld();
    raycaster.setFromCamera(new THREE.Vector2((event.clientX - rect.left) / rect.width * 2 - 1,
      1 - (event.clientY - rect.top) / rect.height * 2), camera);
    return raycaster.ray;
  }
  function world(object: THREE.Mesh, key: string) {
    object.updateWorldMatrix(true, false);
    const { index, part } = parse(key), [x, z] = polygonPartPosition(pointsOf(object)[index], part);
    return new THREE.Vector3(x, 0, z).applyMatrix4(object.matrixWorld);
  }
  function styleSelection() {
    const selected = new Set(targets.map(target => target.userData.polygonPoint));
    for (const [key, button] of buttons) {
      const active = targets.at(-1)?.userData.polygonPoint === key;
      button.setAttribute('aria-pressed', String(selected.has(key))); button.dataset.active = String(active);
      button.style.setProperty('--point-color', active ? '#ffc675' : selected.has(key) ? '#f0783e' : parse(key).part === 'position' ? '#becbdc' : '#bda5e0');
    }
    overlay.dataset.selectedPoints = String(targets.length);
  }
  function choose(object: THREE.Mesh | null, keys: string[], weights?: number[], notify = true) {
    owner = object; transformStart = null; editError = '';
    const valid = new Set(object ? keysOf(pointsOf(object)) : []), seen = new Set<string>();
    targets = object ? keys.flatMap((key, index) => {
      const weight = THREE.MathUtils.clamp(weights?.[index] ?? 1, 0, 1);
      if (!valid.has(key) || seen.has(key) || !Number.isFinite(weight) || weight <= .001) return [];
      seen.add(key);
      const target = new THREE.Mesh(geometry, material), { part, index: point } = parse(key);
      target.name = `Polygon ${part === 'position' ? 'point' : `${part} handle`} ${point + 1}`;
      // curvePoint reuses the existing gizmo's component/weighted-transform path.
      target.userData = { polygonPoint: key, curvePoint: key, selectionWeight: weight,
        componentOrientation: object.getWorldQuaternion(new THREE.Quaternion()).toArray() };
      target.position.copy(world(object, key)); return [target];
    }) : [];
    styleSelection(); if (notify) options.onSelectionChange();
  }
  function restore(object: THREE.Mesh, points: ContourPoint[]) {
    object.userData.sdf.contour = structuredClone(points);
    for (const target of targets) target.position.copy(world(object, target.userData.polygonPoint));
  }
  function applyTransforms() {
    if (!owner || owner !== options.getSelected() || !targets.length) return;
    owner.updateWorldMatrix(true, false);
    if (Math.abs(owner.matrixWorld.determinant()) < 1e-12) return;
    const inverse = owner.matrixWorld.clone().invert();
    const next = applyPolygonPointUpdates(pointsOf(owner), targets.map(target => {
      const point = target.position.clone().applyMatrix4(inverse), { index, part } = parse(target.userData.polygonPoint);
      return { index, part, position: [point.x, point.z] };
    }));
    try { validateContour(next); }
    catch (error) {
      // Reject a temporary crossing before synchronous SDF bounds evaluation.
      // The latest valid contour and every other scene object remain usable.
      const message = error instanceof Error ? error.message : String(error);
      if (message !== editError) report(error);
      editError = message;
      for (const target of targets) target.position.copy(world(owner, target.userData.polygonPoint));
      return;
    }
    editError = ''; owner.userData.sdf.contour = next;
  }
  function finishDrag(cancel: boolean) {
    if (!drag) return;
    const current = drag; drag = null;
    if (current.started) {
      try { if (!cancel) validateContour(pointsOf(current.object)); }
      catch (error) { cancel = true; report(error); }
      if (cancel) restore(current.object, current.initial);
    }
    if (current.button.hasPointerCapture(current.id)) current.button.releasePointerCapture(current.id);
    options.setNavigation(true);
    if (current.started) { options.onChange(); options.onEnd(); }
  }
  /** The pen put away; whether a polygon is there to edit (the one just made, or one selected before). */
  function stopDrawing(made = false): boolean {
    drawing = false; draft = []; frame = null; hover = null; canvas.style.cursor = '';
    const polygon = made || !!options.getSelected();
    options.onDrawingChange(false, polygon); update(); return polygon;
  }
  function complete(): boolean {
    if (!options.canEdit()) return false;
    try { validateContour(draft); } catch (error) { report(error); return false; }
    const points = structuredClone(draft), pose = frame!;
    stopDrawing(true); options.onStart();
    const object = options.onCreate(points, pose);
    options.onChange(); options.onEnd(); choose(object, []); return true;
  }
  function finishDrawing() {
    finishDrag(false);
    if (!drawing || complete()) return;
    // (Put away with an outline that cannot be made: it goes. With no polygon to edit, why is the last word;
    // with one, its line is, as before.)
    const outline = draft;
    if (!stopDrawing() && outline.length) try { validateContour(outline); } catch (error) { report(error); }
  }
  function beginEdit(event: PointerEvent, key: string, button: HTMLButtonElement) {
    const object = options.getSelected();
    // (A finger that lands while another is down, as a pinch's second does, takes no point.)
    if (!object || drawing || drag || event.button !== 0 || !event.isPrimary || !options.canEdit()) return;
    object.updateWorldMatrix(true, false); if (Math.abs(object.matrixWorld.determinant()) < 1e-12) return;
    event.preventDefault(); event.stopPropagation(); canvas.focus({ preventScroll: true });
    const keys = owner === object ? targets.map(target => target.userData.polygonPoint as string) : [];
    const weights = owner === object ? targets.map(target => target.userData.selectionWeight as number) : [];
    if (event.shiftKey) {
      const index = keys.indexOf(key);
      if (index >= 0) { keys.splice(index, 1); weights.splice(index, 1); } else { keys.push(key); weights.push(1); }
      choose(object, keys, weights); return;
    }
    if (!keys.includes(key)) choose(object, [key]);
    const normal = new THREE.Vector3(0, 1, 0).applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(object.matrixWorld));
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, world(object, key));
    const start = ray(event).intersectPlane(plane, new THREE.Vector3()); if (!start) return;
    options.setNavigation(false);
    drag = { object, button, id: event.pointerId, initial: structuredClone(pointsOf(object)), plane, start,
      positions: targets.map(target => target.position.clone()), x: event.clientX, y: event.clientY, started: false, held: null };
    button.setPointerCapture(event.pointerId);
  }
  /** A corner switched between straight and Bézier: a right-click on it, or a press held on it and lifted unmoved. */
  function toggleCorner(index: number) {
    const object = options.getSelected();
    if (drawing || drag || !object || !options.canEdit()) return;
    const next = togglePolygonPoint(pointsOf(object), index);
    try { validateContour(next); } catch (error) { report(error); return; }
    options.onStart(); object.userData.sdf.contour = next;
    choose(object, [`${index}:position`]); options.onChange(); options.onEnd(); update();
  }
  function ensureButtons(points: ContourPoint[]) {
    const keys = new Set(keysOf(points));
    for (const [key, button] of buttons) if (!keys.has(key)) {
      button.remove(); leaders.get(key)?.remove(); buttons.delete(key); leaders.delete(key);
    }
    for (const key of keys) if (!buttons.has(key)) {
      const { index, part } = parse(key), anchor = part === 'position';
      const button = document.createElement('button'); button.type = 'button'; button.dataset.polygonPoint = key;
      button.setAttribute('aria-label', `Polygon ${anchor ? 'point' : `${part} handle`} ${index + 1}`);
      button.title = anchor ? 'Click to select · Shift-click toggles · Right-click: linear / Bézier · W/E/R transforms'
        : 'Click to select · Shift-click toggles · Drag or W/E/R to move the handle';
      button.style.cssText = 'position:absolute;width:24px;height:24px;padding:0;border:0;background:transparent;pointer-events:auto;transform:translate(-50%,-50%);display:grid;place-items:center;cursor:grab;touch-action:none';
      const dot = document.createElement('span');
      dot.style.cssText = `width:${anchor ? 9 : 7}px;height:${anchor ? 9 : 7}px;background:var(--point-color);border:1px solid #181a1e;border-radius:${anchor ? '1px' : '50%'};box-shadow:0 0 0 1px #ffffff40;pointer-events:none`;
      button.append(dot); button.onpointerdown = event => beginEdit(event, key, button);
      button.onlostpointercapture = () => { if (drag?.button === button) finishDrag(true); };
      button.oncontextmenu = event => {
        event.preventDefault(); event.stopPropagation();
        if (!anchor) return;
        // (Press and hold, with a finger or the pen's tip, is a right-click sent while that press is still down and
        // not yet moved: the corner switches when the press lifts unmoved, and a press that moves on drags it, as
        // before. Windows sends it after the lift, where it switches at once, as the mouse's right-click does.)
        if (drag?.button === button && !drag.started) drag.held = index; else toggleCorner(index);
      };
      const leader = document.createElement('div');
      leader.style.cssText = 'position:absolute;height:1px;transform-origin:0 50%;background:#a18cbe;opacity:.65;pointer-events:none';
      overlay.append(leader, button); buttons.set(key, button); leaders.set(key, leader);
    }
    styleSelection();
  }
  function draftHit(event: PointerEvent): THREE.Vector3 | null {
    const cast = ray(event);
    if (!frame) {
      const workplane = options.getWorkplane();
      frame = { position: workplane.position.clone(), orientation: workplane.orientation.clone() };
      const normal = new THREE.Vector3(0, 1, 0).applyQuaternion(frame.orientation);
      if (Math.abs(cast.direction.dot(normal)) < 1e-4) frame.orientation.copy(quaternionFromNormal(options.getCamera().getWorldDirection(normal)));
    }
    return cast.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(0, 1, 0).applyQuaternion(frame.orientation), frame.position), new THREE.Vector3());
  }
  viewport.addEventListener('pointerdown', event => {
    if (!drawing || !options.canEdit() || event.button !== 0 || event.altKey || !event.isPrimary ||
      !(event.target === canvas || event.target instanceof Element && event.target.closest('.polygon-handles'))) return;
    const hit = draftHit(event); if (!hit) return;
    event.preventDefault(); event.stopImmediatePropagation(); canvas.focus({ preventScroll: true });
    if (event.target instanceof Element && event.target.closest('[data-polygon-point="0:position"]') && draft.length >= 3) { complete(); return; }
    if (draft.length >= 64) { report('A contour can contain up to 64 points. Close it with Enter.'); return; }
    const local = hit.clone().sub(frame!.position).applyQuaternion(frame!.orientation.clone().invert());
    if (draft.some(point => Math.hypot(point.position[0] - local.x, point.position[1] - local.z) < 1e-8)) return;
    draft.push(polygonPoint([local.x, local.z])); hover = null; update();
  }, true);
  window.addEventListener('pointermove', event => {
    if (drawing && (event.target === canvas || event.target instanceof Element && event.target.closest('.polygon-handles'))) { hover = draftHit(event); update(); }
    if (!drag || drag.id !== event.pointerId) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (!drag.started) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) <= 4) return;
      options.onStart(); drag.started = true; drag.held = null;
    }
    const hit = ray(event).intersectPlane(drag.plane, new THREE.Vector3()); if (!hit) return;
    const delta = hit.sub(drag.start);
    targets.forEach((target, i) => target.position.copy(drag!.positions[i]).addScaledVector(delta, target.userData.selectionWeight ?? 1));
    applyTransforms(); options.onChange(); update();
  }, { capture: true, passive: false });
  window.addEventListener('pointerup', event => {
    if (drag?.id !== event.pointerId) return;
    event.preventDefault(); event.stopImmediatePropagation();
    const { held, object } = drag; finishDrag(false);
    if (held !== null && object === options.getSelected()) toggleCorner(held);
  }, true);
  window.addEventListener('pointercancel', event => { if (drag?.id === event.pointerId) finishDrag(true); }, true);
  window.addEventListener('blur', () => finishDrag(true));
  // (Keys typed in a field or a box are theirs, and every key while a box that holds the page is open, Hotkeys or the
  // rename box, though the focus has fallen from it to the page, as it does when Hotkeys redraws its rows.)
  // (A key the pen has nothing out for passes at once, before anything is asked of the page: a held key's repeats
  // come about thirty a second.)
  window.addEventListener('keydown', event => {
    if (!(drawing && (event.key === 'Enter' || event.key === 'Escape')) && !drag && !(event.key === 'Escape' && targets.length)) return;
    if ((event.target as HTMLElement).closest('input, select, textarea, dialog, [contenteditable="true"]') || boxHoldsPage()) return;
    if (drawing && (event.key === 'Enter' || event.key === 'Escape')) {
      event.preventDefault(); event.stopImmediatePropagation(); if (event.key === 'Escape') stopDrawing(); else complete();
    } else if (drag) {
      event.preventDefault(); event.stopImmediatePropagation(); if (event.key === 'Escape') finishDrag(true);
    } else if (event.key === 'Escape' && targets.length && options.canEdit()) {
      event.preventDefault(); event.stopImmediatePropagation(); choose(owner, []);
    }
  }, true);
  function update() {
    const object = drawing ? null : options.getSelected();
    if (drag && drag.object !== object) finishDrag(true);
    if (owner && owner !== object) choose(null, []);
    const points = drawing ? draft : object ? pointsOf(object) : [];
    overlay.hidden = !drawing && !object; if (overlay.hidden) return;
    ensureButtons(points);
    const camera = options.getCamera(); camera.updateMatrixWorld();
    const rect = canvas.getBoundingClientRect(), bounds = viewport.getBoundingClientRect();
    const project = (position: THREE.Vector3) => {
      const view = position.clone().applyMatrix4(camera.matrixWorldInverse), p = position.project(camera);
      return { point: new THREE.Vector2(rect.left - bounds.left + (p.x + 1) / 2 * rect.width, rect.top - bounds.top + (1 - p.y) / 2 * rect.height),
        visible: view.z < 0 && p.z >= -1 && p.z <= 1 };
    };
    const pointWorld = (position: [number, number]) => object ? new THREE.Vector3(position[0], 0, position[1]).applyMatrix4(object.matrixWorld)
      : new THREE.Vector3(position[0], 0, position[1]).applyQuaternion(frame!.orientation).add(frame!.position);
    object?.updateWorldMatrix(true, false);
    const line = polygonDisplayPoints(points, !drawing).map(point => project(pointWorld(point)));
    if (drawing && hover && line.length) line.push(project(hover.clone()));
    outline.setAttribute('d', line.every(point => point.visible) ? line.map(({ point }, index) => `${index ? 'L' : 'M'}${point.x},${point.y}`).join(' ') : '');
    for (const [key, button] of buttons) {
      const { index, part } = parse(key), anchor = project(pointWorld(points[index].position));
      const projected = project(pointWorld(polygonPartPosition(points[index], part))), point = projected.point;
      if (part !== 'position' && point.distanceTo(anchor.point) < 16) point.x += part === 'in' ? -20 : 20;
      button.hidden = !projected.visible; button.disabled = drawing ? !(index === 0 && draft.length >= 3) : drag ? drag.button !== button : !options.canEdit();
      button.style.left = `${point.x}px`; button.style.top = `${point.y}px`;
      const leader = leaders.get(key)!; leader.hidden = button.hidden || part === 'position';
      leader.style.left = `${anchor.point.x}px`; leader.style.top = `${anchor.point.y}px`; leader.style.width = `${point.distanceTo(anchor.point)}px`;
      leader.style.transform = `rotate(${Math.atan2(point.y - anchor.point.y, point.x - anchor.point.x)}rad)`;
    }
  }
  return {
    beginDrawing() {
      if (drawing) { finishDrawing(); return; }
      if (!options.canEdit()) return;
      finishDrag(true); choose(null, []); draft = []; frame = null; hover = null; drawing = true; canvas.style.cursor = 'crosshair';
      options.onDrawingChange(true); update();
    },
    finishDrawing,
    completeDrawing: complete,
    cancelDrawing() { finishDrag(true); if (drawing) stopDrawing(); },
    get drawing() { return drawing; }, get interacting() { return !!drag; },
    get targets() { return owner === options.getSelected() ? targets : []; },
    get selection() { return owner && owner === options.getSelected() && targets.length ? { id: owner.uuid,
      keys: targets.map(target => target.userData.polygonPoint as string), weights: targets.map(target => target.userData.selectionWeight as number) } : null; },
    selectPoints(keys: string[], weights?: number[]) { const object = options.getSelected(); if (object) choose(object, keys, weights); },
    clearSelection(notify = true) { finishDrag(true); choose(null, [], undefined, notify); },
    applyTransforms,
    beginTransform() { if (owner && targets.length) transformStart = structuredClone(pointsOf(owner)); },
    cancelTransform() { if (owner && transformStart) restore(owner, transformStart); },
    endTransform() {
      if (owner && transformStart) {
        try { validateContour(pointsOf(owner)); } catch (error) { restore(owner, transformStart); report(error); options.onChange(); }
        // Contours remain planar even when a global-axis gizmo projects a
        // component off its local XZ plane. Reattach to the evaluated point.
        for (const target of targets) target.position.copy(world(owner, target.userData.polygonPoint));
      }
      transformStart = null;
    },
    candidates() { const object = options.getSelected(); return object ? keysOf(pointsOf(object)).map(key => ({ id: key, position: world(object, key) })) : []; },
    update,
  };
}
