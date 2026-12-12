import * as THREE from 'three';
import { DEFAULT_CURVE_COPIES, type CurveData, type CurvePoint } from './curve-geometry';
import { updateModifierDisplay } from './modifier-objects';
import { boxHoldsPage } from './box-presses';

type Part = 'position' | 'in' | 'out';
type Options = {
  canvas: HTMLCanvasElement;
  getCamera: () => THREE.Camera;
  getSelected: () => THREE.Mesh | null;
  getWorkplane: () => { position: THREE.Vector3; orientation: THREE.Quaternion };
  onCreate: (data: CurveData) => THREE.Mesh;
  onStart: () => void;
  onChange: () => void;
  onEnd: () => void;
  onSelectionChange: () => void;
  /** The pen out or put away; put away, `curve`: whether a curve is there to edit (the one just made, or one selected before). */
  onDrawingChange: (drawing: boolean, curve?: boolean) => void;
  /** Cancel's draft, to take out of the scene and its history (and then to say if no curve is left to edit). */
  onDiscard: (draft: THREE.Mesh) => void;
  setNavigation: (enabled: boolean) => void;
  canEdit: () => boolean;
};
const geometry = new THREE.BufferGeometry();
geometry.boundingBox = new THREE.Box3(new THREE.Vector3(), new THREE.Vector3());
const material = new THREE.MeshBasicMaterial();
const dataOf = (object: THREE.Mesh) => object.userData.curve as CurveData;
const clone = (data: CurveData) => structuredClone(data);
function parse(key: string) {
  const [index, part] = key.split(':');
  return { index: Number(index), part: part as Part };
}
function keysOf(data: CurveData) {
  return data.points.flatMap((_, index) => (['position', 'in', 'out'] as Part[]).map(part => `${index}:${part}`));
}

// A small workplane pen and component editor. All anchors and handles remain
// ordinary local-coordinate data; invisible world targets reuse the scene gizmo.
export function createCurveEditor(options: Options) {
  const { canvas } = options, viewport = canvas.parentElement!;
  const overlay = document.createElement('div');
  overlay.className = 'curve-handles'; overlay.hidden = true;
  overlay.setAttribute('role', 'group'); overlay.setAttribute('aria-label', 'Bezier curve anchors and handles');
  overlay.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:4';
  viewport.append(overlay);
  const buttons = new Map<string, HTMLButtonElement>(), leaders = new Map<string, HTMLDivElement>();
  const raycaster = new THREE.Raycaster(), pointer = new THREE.Vector2();
  let owner: THREE.Mesh | null = null, targets: THREE.Mesh[] = [];
  let drawing = false, draft: THREE.Mesh | null = null;
  let drawingPlane: THREE.Plane | null = null;
  let transformStart: CurveData | null = null;
  type Drag = {
    object: THREE.Mesh; id: number; drawing: boolean; index: number; button?: HTMLButtonElement;
    initial: CurveData; plane: THREE.Plane; start: THREE.Vector3;
    positions: THREE.Vector3[]; x: number; y: number; started: boolean;
  };
  let drag: Drag | null = null;
  function world(object: THREE.Mesh, key: string) {
    const { index, part } = parse(key);
    object.updateWorldMatrix(true, false);
    return new THREE.Vector3().fromArray(dataOf(object).points[index][part]).applyMatrix4(object.matrixWorld);
  }
  function ray(event: PointerEvent) {
    const rect = canvas.getBoundingClientRect(), camera = options.getCamera(); camera.updateMatrixWorld();
    pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2);
    raycaster.setFromCamera(pointer, camera); return raycaster.ray;
  }
  function choose(object: THREE.Mesh | null, keys: string[], weights?: number[], notify = true) {
    owner = object; transformStart = null;
    const valid = object ? new Set(keysOf(dataOf(object))) : new Set<string>();
    const seen = new Set<string>();
    targets = object ? keys.flatMap((key, index) => {
      const weight = Math.max(0, Math.min(1, weights?.[index] ?? 1));
      if (!valid.has(key) || seen.has(key) || !Number.isFinite(weight) || weight <= .001) return [];
      seen.add(key);
      const target = new THREE.Mesh(geometry, material);
      target.name = `Curve ${parse(key).part === 'position' ? 'anchor' : `${parse(key).part} handle`} ${parse(key).index + 1}`;
      target.userData = { curvePoint: key, selectionWeight: weight, componentOrientation: object.getWorldQuaternion(new THREE.Quaternion()).toArray() };
      target.position.copy(world(object, key)); return [target];
    }) : [];
    styleSelection();
    if (notify) options.onSelectionChange();
  }
  function styleSelection() {
    const chosen = new Map(targets.map(target => [target.userData.curvePoint as string, target.userData.selectionWeight as number]));
    for (const [key, button] of buttons) {
      const selected = chosen.has(key), active = targets[targets.length - 1]?.userData.curvePoint === key;
      button.setAttribute('aria-pressed', String(selected));
      button.dataset.active = String(active);
      button.style.setProperty('--point-color', active ? '#ffc675' : selected ? '#f0783e' : parse(key).part === 'position' ? '#becbdc' : '#bda5e0');
      button.style.opacity = String(selected ? .4 + .6 * (chosen.get(key) ?? 1) : .85);
    }
    overlay.dataset.selectedPoints = String(targets.length);
  }
  function restore(object: THREE.Mesh, data: CurveData) {
    object.userData.curve = clone(data);
    for (const target of targets) target.position.copy(world(object, target.userData.curvePoint));
    updateModifierDisplay(object);
  }
  function applyTransforms() {
    if (!owner || owner !== options.getSelected() || !targets.length) return;
    owner.updateWorldMatrix(true, false);
    if (Math.abs(owner.matrixWorld.determinant()) < 1e-12) return;
    const inverse = owner.matrixWorld.clone().invert(), data = dataOf(owner);
    const selected = new Set(targets.map(target => target.userData.curvePoint as string));
    let changed = false;
    // Move anchors first, carrying only handles not independently selected.
    for (const target of [...targets].sort((a, b) => Number(parse(b.userData.curvePoint).part === 'position') - Number(parse(a.userData.curvePoint).part === 'position'))) {
      const { index, part } = parse(target.userData.curvePoint), point = data.points[index];
      const previous = new THREE.Vector3().fromArray(point[part]), next = target.position.clone().applyMatrix4(inverse);
      if (previous.distanceToSquared(next) < 1e-20) continue;
      if (part === 'position') {
        const delta = next.clone().sub(previous);
        for (const handle of ['in', 'out'] as Part[]) if (!selected.has(`${index}:${handle}`)) {
          new THREE.Vector3().fromArray(point[handle]).add(delta).toArray(point[handle]);
        }
      }
      next.toArray(point[part]); changed = true;
    }
    if (changed) { delete data.circle; updateModifierDisplay(owner); }
  }
  function finish(cancel: boolean) {
    if (!drag) return;
    const current = drag; drag = null;
    // For a new anchor, cancel only the handle pull; retain the clicked anchor.
    if (cancel && current.started) restore(current.object, current.initial);
    const element = current.button ?? canvas;
    if (element.hasPointerCapture(current.id)) element.releasePointerCapture(current.id);
    options.setNavigation(true);
    if (current.started) { options.onChange(); options.onEnd(); }
  }
  function finishDrawing() {
    finish(false);
    if (!drawing) return;
    const made = !!draft;
    drawing = false; draft = null; drawingPlane = null; canvas.style.cursor = '';
    options.onDrawingChange(false, made || !!options.getSelected()); options.onSelectionChange();
  }
  // Cancel: the pen ends and its draft goes, as if it had not been used.
  // Finish (and Enter, and Escape, which ends the pen) keeps it.
  function cancelDrawing() {
    finish(true);
    if (!drawing) return;
    const made = draft;
    drawing = false; draft = null; drawingPlane = null; canvas.style.cursor = '';
    // (A draft is there to edit until onDiscard takes it out, which then says if no curve is left.)
    options.onDrawingChange(false, !!made || !!options.getSelected());
    if (made) options.onDiscard(made);
    options.onSelectionChange();
  }
  function beginEdit(event: PointerEvent, key: string, button: HTMLButtonElement) {
    const object = options.getSelected();
    // (A finger that lands while another is down, as a pinch's second does, takes no point.)
    if (!object || drawing || drag || event.button !== 0 || !event.isPrimary || !options.canEdit()) return;
    object.updateWorldMatrix(true, false);
    if (Math.abs(object.matrixWorld.determinant()) < 1e-12) return;
    event.preventDefault(); event.stopPropagation(); canvas.focus({ preventScroll: true });
    const keys = owner === object ? targets.map(target => target.userData.curvePoint as string) : [];
    const weights = owner === object ? targets.map(target => target.userData.selectionWeight as number) : [];
    if (event.shiftKey) {
      if (keys.includes(key)) { const i = keys.indexOf(key); keys.splice(i, 1); weights.splice(i, 1); }
      else { keys.push(key); weights.push(1); }
      choose(object, keys, weights); return;
    }
    if (!keys.includes(key)) choose(object, [key]);
    options.setNavigation(false);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(options.getCamera().getWorldDirection(new THREE.Vector3()), world(object, key));
    const start = ray(event).intersectPlane(plane, new THREE.Vector3());
    if (!start) { options.setNavigation(true); return; }
    drag = { object, id: event.pointerId, button, drawing: false, index: parse(key).index, initial: clone(dataOf(object)), plane, start,
      positions: targets.map(target => target.position.clone()), x: event.clientX, y: event.clientY, started: false };
    button.setPointerCapture(event.pointerId);
  }
  function ensureButtons(object: THREE.Mesh) {
    const keys = new Set(keysOf(dataOf(object)));
    for (const [key, button] of buttons) if (!keys.has(key)) {
      button.remove(); leaders.get(key)?.remove(); buttons.delete(key); leaders.delete(key);
    }
    for (const key of keys) if (!buttons.has(key)) {
      const anchor = parse(key).part === 'position';
      const button = document.createElement('button'); button.type = 'button'; button.dataset.curvePoint = key;
      button.setAttribute('aria-label', `Curve ${anchor ? 'anchor' : `${parse(key).part} handle`} ${parse(key).index + 1}`);
      button.title = 'Click to select · Shift-click to toggle · W/E/R transforms selection · Drag to move in the view plane';
      button.style.cssText = 'position:absolute;width:22px;height:22px;padding:0;border:0;background:transparent;pointer-events:auto;transform:translate(-50%,-50%);display:grid;place-items:center;cursor:grab;touch-action:none';
      const dot = document.createElement('span');
      dot.style.cssText = `width:${anchor ? 9 : 7}px;height:${anchor ? 9 : 7}px;background:var(--point-color);border:1px solid #181a1e;border-radius:${anchor ? '1px' : '50%'};box-shadow:0 0 0 1px #ffffff40;pointer-events:none`;
      button.append(dot); button.onpointerdown = event => beginEdit(event, key, button);
      button.onlostpointercapture = () => { if (drag?.button === button) finish(true); };
      const leader = document.createElement('div');
      leader.style.cssText = 'position:absolute;height:1px;transform-origin:0 50%;background:#a18cbe;opacity:.55;pointer-events:none';
      overlay.append(leader, button); buttons.set(key, button); leaders.set(key, leader);
    }
    styleSelection();
  }
  viewport.addEventListener('pointerdown', event => {
    if (!drawing || drag || event.button !== 0 || event.altKey || !event.isPrimary ||
      !(event.target === canvas || event.target instanceof Element && event.target.closest('.curve-handles'))) return;
    const cast = ray(event);
    if (!drawingPlane) {
      const workplane = options.getWorkplane();
      const normal = new THREE.Vector3(0, 1, 0).applyQuaternion(workplane.orientation);
      // An edge-on workplane has no useful ray intersection in an axis view.
      // Pick a facing plane once, then keep every knot on that same plane even
      // if the camera or workplane changes while the pen is active.
      if (Math.abs(cast.direction.dot(normal)) < 1e-4) options.getCamera().getWorldDirection(normal);
      drawingPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, workplane.position);
    }
    const plane = drawingPlane;
    const hit = cast.intersectPlane(plane, new THREE.Vector3());
    if (!hit) return;
    event.preventDefault(); event.stopImmediatePropagation(); canvas.focus({ preventScroll: true });
    options.onStart();
    if (!draft) draft = options.onCreate({ points: [], closed: false, copies: DEFAULT_CURVE_COPIES });
    const object = draft; object.updateWorldMatrix(true, false);
    if (Math.abs(object.matrixWorld.determinant()) < 1e-12) { options.onEnd(); return; }
    const local = hit.clone().applyMatrix4(object.matrixWorld.clone().invert()).toArray();
    const point: CurvePoint = { position: [...local], in: [...local], out: [...local] };
    const data = dataOf(object); data.points.push(point); delete data.circle;
    options.setNavigation(false); updateModifierDisplay(object); options.onChange();
    drag = { object, id: event.pointerId, drawing: true, index: data.points.length - 1, initial: clone(data), plane, start: hit,
      positions: [], x: event.clientX, y: event.clientY, started: true };
    canvas.setPointerCapture(event.pointerId);
  }, true);
  window.addEventListener('pointermove', event => {
    if (!drag || drag.id !== event.pointerId) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (!drag.started) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) <= 4) return;
      options.onStart(); drag.started = true;
    }
    const hit = ray(event).intersectPlane(drag.plane, new THREE.Vector3());
    if (!hit) return;
    if (drag.drawing) {
      const object = drag.object; object.updateWorldMatrix(true, false);
      const position = hit.applyMatrix4(object.matrixWorld.clone().invert());
      const point = dataOf(object).points[drag.index];
      point.out = position.toArray(); point.in = new THREE.Vector3().fromArray(point.position).multiplyScalar(2).sub(position).toArray();
      updateModifierDisplay(object);
    } else {
      const current = drag, delta = hit.sub(current.start);
      targets.forEach((target, i) => target.position.copy(current.positions[i]).addScaledVector(delta, target.userData.selectionWeight ?? 1));
      applyTransforms();
    }
    options.onChange();
  }, { capture: true, passive: false });
  window.addEventListener('pointerup', event => {
    if (drag?.id !== event.pointerId) return;
    event.preventDefault(); event.stopImmediatePropagation(); finish(false);
  }, true);
  window.addEventListener('pointercancel', event => { if (drag?.id === event.pointerId) finish(true); }, true);
  window.addEventListener('blur', () => finish(true));
  // (Keys typed in a field or a box are theirs, and every key while a box that holds the page is open, Hotkeys or the
  // rename box, though the focus has fallen from it to the page, as it does when Hotkeys redraws its rows.)
  // (A key the pen has nothing out for passes at once, before anything is asked of the page: a held key's repeats
  // come about thirty a second.)
  window.addEventListener('keydown', event => {
    if (!(drawing && (event.key === 'Enter' || event.key === 'Escape')) && !drag && !(event.key === 'Escape' && targets.length)) return;
    if ((event.target as HTMLElement).closest('input, select, textarea, dialog, [contenteditable="true"]') || boxHoldsPage()) return;
    if (drawing && (event.key === 'Enter' || event.key === 'Escape')) {
      event.preventDefault(); event.stopImmediatePropagation(); if (drag) finish(event.key === 'Escape'); finishDrawing();
    } else if (drag) {
      event.preventDefault(); event.stopImmediatePropagation(); if (event.key === 'Escape') finish(true);
    } else if (event.key === 'Escape' && targets.length && options.canEdit()) {
      event.preventDefault(); event.stopImmediatePropagation(); choose(owner, []);
    }
  }, true);
  return {
    beginDrawing() {
      if (drawing) { finishDrawing(); return; }
      finish(true); choose(null, []); draft = null; drawingPlane = null; drawing = true; canvas.style.cursor = 'crosshair'; options.onDrawingChange(true);
    },
    finishDrawing,
    cancelDrawing,
    get drawing() { return drawing; },
    get interacting() { return !!drag; },
    get targets() { return owner === options.getSelected() ? targets : []; },
    get selection() {
      return owner && owner === options.getSelected() && targets.length ? { id: owner.uuid,
        keys: targets.map(target => target.userData.curvePoint as string), weights: targets.map(target => target.userData.selectionWeight as number) } : null;
    },
    selectPoints(keys: string[], weights?: number[]) { const object = options.getSelected(); if (object) choose(object, keys, weights); },
    clearSelection(notify = true) { finish(true); choose(null, [], undefined, notify); },
    applyTransforms,
    beginTransform() { if (owner && targets.length) transformStart = clone(dataOf(owner)); },
    cancelTransform() { if (owner && transformStart) restore(owner, transformStart); },
    endTransform() { transformStart = null; },
    candidates() {
      const object = options.getSelected();
      return object ? keysOf(dataOf(object)).map(key => ({ id: key, position: world(object, key) })) : [];
    },
    update() {
      const object = drawing ? draft : options.getSelected();
      if (drag && drag.object !== object) finish(true);
      if (owner && owner !== object) choose(null, []);
      overlay.hidden = !object;
      if (!object) return;
      ensureButtons(object);
      const camera = options.getCamera(); camera.updateMatrixWorld();
      const rect = canvas.getBoundingClientRect(), bounds = viewport.getBoundingClientRect();
      const project = (key: string) => {
        const position = world(object, key), view = position.clone().applyMatrix4(camera.matrixWorldInverse), p = position.project(camera);
        return { point: new THREE.Vector2(rect.left - bounds.left + (p.x + 1) / 2 * rect.width, rect.top - bounds.top + (1 - p.y) / 2 * rect.height), visible: view.z < 0 && p.z >= -1 && p.z <= 1 };
      };
      for (const [key, button] of buttons) {
        const { index, part } = parse(key), anchor = project(`${index}:position`), projected = project(key), point = projected.point;
        // Tucked handles stay reachable without changing their stored positions.
        if (part !== 'position' && point.distanceTo(anchor.point) < 16) point.x += part === 'in' ? -20 : 20;
        button.hidden = !projected.visible;
        button.disabled = drawing || (drag ? drag.button !== button : !options.canEdit());
        button.style.left = `${point.x}px`; button.style.top = `${point.y}px`;
        const leader = leaders.get(key)!;
        leader.hidden = button.hidden || part === 'position';
        leader.style.left = `${anchor.point.x}px`; leader.style.top = `${anchor.point.y}px`;
        leader.style.width = `${point.distanceTo(anchor.point)}px`;
        leader.style.transform = `rotate(${Math.atan2(point.y - anchor.point.y, point.x - anchor.point.x)}rad)`;
      }
    },
  };
}
