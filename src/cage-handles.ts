import * as THREE from 'three';
import { setAttribute, setProperty } from './dom-sync';
import { boxHoldsPage } from './box-presses';
import { cageBuilt, endCageDrag, startCageDrag } from './cage-volumes';
import { cagePointWorld, movedCage, pinnedPoints, type CageGestureStart } from './cage-edit';
import type { CageRecord } from './cage-record';
import { CAGE_MM_PER_UNIT } from './grid-shape';

// A Cage's points (docs/cage-in-esper.md, section 4), edited as Esper edits a Lattice's (lattice-handles.ts): select
// the Cage and its points show, on its surface where the cage helper found their places (cage-build.ts, with every
// grid), or, with Points on surface off, where the control points themselves are, the control cage drawn between
// them. Click and Shift-click pick them; Box, Lasso and Paint pick them too (main-tools.ts), Paint's weights giving
// a soft selection; W, E and R move, scale and turn them with the gizmo, through invisible targets (`cagePoint`), and
// a point can be dragged in the view's plane. While they move, the Cage is drawn by the drag chain of
// cage-volumes.ts; Escape cancels the gesture, then returns to the whole cage.

export type CageHandlesOptions = {
  canvas: HTMLCanvasElement;
  getCamera: () => THREE.Camera;
  /** The Cage whose points show: the one selected, shown, or none. */
  getSelected: () => THREE.Mesh | null;
  onStart: () => void; onChange: () => void; onEnd: () => void;
  setNavigation: (enabled: boolean) => void;
  canEdit: () => boolean; isVisible: () => boolean;
  onSelectionChange: () => void;
  /** The selected points' targets were put where the points now are (the Cage's new form came, the switch was
   * turned): the gizmo goes with them. */
  onMoved: () => void;
};

const geometry = new THREE.BufferGeometry();
geometry.boundingBox = new THREE.Box3(new THREE.Vector3(), new THREE.Vector3());
const material = new THREE.MeshBasicMaterial();
// cage/cage.js: a cell's six faces by its corners (one bit per local axis).
const FACES = [[0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3], [0, 2, 3, 1], [4, 5, 7, 6]];
const faceKey = (ids: number[]) => [...ids].sort((a, b) => a - b).join('/');

/** The edges of a record's outer faces (those of one cell only), each as two point ids: the control cage drawn. */
const outerEdges = new WeakMap<CageRecord, [number, number][]>();
export function cageOuterEdges(record: CageRecord): [number, number][] {
  let edges = outerEdges.get(record);
  if (edges) return edges;
  const faces = new Map<string, { ids: number[]; count: number }>();
  for (const cell of record.cells) for (const slots of FACES) {
    const ids = slots.map(slot => cell[slot]), key = faceKey(ids), face = faces.get(key);
    if (face) face.count++; else faces.set(key, { ids, count: 1 });
  }
  const seen = new Map<string, [number, number]>();
  for (const { ids, count } of faces.values()) {
    if (count !== 1) continue;
    ids.forEach((a, i) => {
      const b = ids[(i + 1) % 4], key = a < b ? `${a}/${b}` : `${b}/${a}`;
      if (!seen.has(key)) seen.set(key, a < b ? [a, b] : [b, a]);
    });
  }
  edges = [...seen.values()];
  outerEdges.set(record, edges);
  return edges;
}

/** How large a pixel at the Cage's middle is in its own units, as the lab asks its preview for one while a point is
 * dragged (cage/editor.js: the view's height at the form over its editing rows, 340 at most along its longer side). */
export function cagePreviewPixel(mesh: THREE.Mesh, camera: THREE.Camera, width: number, height: number): number {
  mesh.updateWorldMatrix(true, false); camera.updateMatrixWorld();
  const bounds = cageBuilt(mesh)?.bounds, middle = bounds
    ? new THREE.Vector3((bounds[0] + bounds[3]) / 2, (bounds[1] + bounds[4]) / 2, (bounds[2] + bounds[5]) / 2).applyMatrix4(mesh.matrixWorld)
    : new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld);
  let across: number;
  if ((camera as THREE.PerspectiveCamera).isPerspectiveCamera) {
    const view = camera as THREE.PerspectiveCamera, depth = Math.max(1e-6, -middle.applyMatrix4(view.matrixWorldInverse).z);
    across = 2 * depth * Math.tan(THREE.MathUtils.degToRad(view.fov) / 2) / view.zoom;
  } else {
    const view = camera as THREE.OrthographicCamera;
    across = (view.top - view.bottom) / view.zoom;
  }
  const rows = Math.max(1, Math.floor(height * Math.min(1, 340 / Math.max(width, height, 1))));
  const scale = mesh.matrixWorld.getMaxScaleOnAxis() * CAGE_MM_PER_UNIT;
  const pixel = across / rows / scale;
  return Number.isFinite(pixel) && pixel > 0 ? pixel : 0.01;
}

export function createCageHandles(options: CageHandlesOptions) {
  const { canvas, getCamera, getSelected, onStart, onChange, onEnd, setNavigation, canEdit, isVisible, onSelectionChange, onMoved } = options;
  const overlay = document.createElement('div');
  overlay.className = 'cage-handles';
  overlay.setAttribute('role', 'group');
  overlay.setAttribute('aria-label', 'Cage points');
  overlay.hidden = true;
  const wires = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  wires.setAttribute('class', 'cage-wires');
  wires.setAttribute('aria-hidden', 'true');
  overlay.append(wires);
  canvas.parentElement!.append(overlay);
  let owner: THREE.Mesh | null = null, points: THREE.Mesh[] = [];
  // Points on surface (the Inspector's switch): the points where the surface has them, else the control cage.
  let onSurface = true;
  // A gesture under way on the points (the gizmo's, or a point dragged): where it began.
  let gesture: (CageGestureStart & { owner: THREE.Mesh }) | null = null;
  const raycaster = new THREE.Raycaster(), pointer = new THREE.Vector2();
  type Drag = { object: THREE.Mesh; id: number; button: HTMLButtonElement; plane: THREE.Plane; start: THREE.Vector3; positions: THREE.Vector3[];
    x: number; y: number; started: boolean };
  let drag: Drag | null = null;
  // Points on one spot share the nearest one's handle (as a Lattice's do): keyed by that handle's point.
  let stacks = new Map<number, number[]>();
  const buttons: HTMLButtonElement[] = [];
  const lines: SVGLineElement[] = [];

  /** Where each of the Cage's points shows, in the world, as the grid it shows has them; and whether it faces the
   * view there (a point on the far side of the form is not offered). Null for a point with no place on the surface. */
  function places(object: THREE.Mesh): { at: THREE.Vector3 | null; facing: boolean }[] {
    object.updateWorldMatrix(true, false);
    const record = object.userData.cage as CageRecord, count = record.verts.length, built = onSurface ? cageBuilt(object) : undefined;
    const controls = () => record.verts.map((_, id) => ({ at: cagePointWorld(object, record, id), facing: true }));
    if (!built || built.points.length !== 3 * count) return controls();
    const { points: surface, normals } = built;
    // (A cage folded flat has no surface: its control points stay editable, as the lab keeps them.)
    if (!surface.some(Number.isFinite)) return controls();
    const camera = getCamera(); camera.updateMatrixWorld();
    const eye = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld), look = camera.getWorldDirection(new THREE.Vector3());
    const perspective = (camera as THREE.PerspectiveCamera).isPerspectiveCamera;
    const turn = new THREE.Matrix3().getNormalMatrix(object.matrixWorld);
    return record.verts.map((_, id) => {
      if (!Number.isFinite(surface[3 * id])) return { at: null, facing: false };
      const at = new THREE.Vector3(surface[3 * id], surface[3 * id + 1], surface[3 * id + 2]).applyMatrix4(object.matrixWorld);
      const way = new THREE.Vector3(normals[3 * id], normals[3 * id + 1], normals[3 * id + 2]).applyMatrix3(turn);
      const toward = perspective ? eye.clone().sub(at) : look.clone().negate();
      return { at, facing: !(way.lengthSq() > 0) || way.dot(toward) > 0 };
    });
  }
  /** Where a selected point's target goes: its place on the surface, or else its control point. */
  function targetPlace(object: THREE.Mesh, id: number, shown = places(object)) {
    return shown[id]?.at ?? cagePointWorld(object, object.userData.cage as CageRecord, id);
  }
  function choose(object: THREE.Mesh | null, indices: number[], notify = true, weights?: number[]) {
    owner = object;
    const count = object ? (object.userData.cage as CageRecord).verts.length : 0;
    const ids = [...new Set(indices)].filter(i => Number.isInteger(i) && i >= 0 && i < count);
    const shown = object ? places(object) : [];
    const orientation = object ? object.getWorldQuaternion(new THREE.Quaternion()).toArray() : [0, 0, 0, 1];
    points = object ? ids.map(id => {
      const point = new THREE.Mesh(geometry, material);
      point.name = `Cage point ${id + 1}`;
      point.userData.cagePoint = id;
      point.userData.componentOrientation = orientation;
      point.userData.selectionWeight = weights?.[indices.indexOf(id)] ?? 1;
      point.position.copy(targetPlace(object, id, shown));
      return point;
    }) : [];
    const selected = new Set(ids), active = ids[ids.length - 1];
    const weighed = new Map(points.map(point => [point.userData.cagePoint as number, point.userData.selectionWeight ?? 1]));
    buttons.forEach((button, index) => {
      setAttribute(button, 'aria-pressed', String(selected.has(index)));
      setProperty(button.dataset, 'active', String(index === active));
      button.style.setProperty('--selection-weight', String(weighed.get(index) ?? 0));
    });
    overlay.dataset.selectedPoints = String(points.length);
    if (notify) onSelectionChange();
  }
  /** Puts the targets where their points now show, when no gesture holds them: true if any moved. */
  function reseat(object: THREE.Mesh): boolean {
    if (gesture || drag || !points.length) return false;
    const shown = places(object);
    let moved = false;
    for (const point of points) {
      const at = targetPlace(object, point.userData.cagePoint as number, shown);
      if (point.position.distanceToSquared(at) > 1e-18 || !point.matrixAutoUpdate || point.scale.x !== 1 || point.scale.y !== 1 || point.scale.z !== 1
        || point.quaternion.w !== 1) {
        point.position.copy(at); point.quaternion.identity(); point.scale.setScalar(1); point.matrixAutoUpdate = true; point.updateMatrix();
        moved = true;
      }
    }
    return moved;
  }
  function ray(event: PointerEvent) {
    const rect = canvas.getBoundingClientRect();
    pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2);
    const camera = getCamera(); camera.updateMatrixWorld();
    raycaster.setFromCamera(pointer, camera);
    return raycaster.ray;
  }
  function begin() {
    const object = owner;
    if (!object || gesture || !points.length || object !== getSelected()) return;
    object.updateWorldMatrix(true, false);
    const record = object.userData.cage as CageRecord;
    // (The gizmo's turn and scale are read from the targets: each starts unturned, at scale 1.)
    for (const point of points) { point.quaternion.identity(); point.scale.setScalar(1); point.matrixAutoUpdate = true; point.updateMatrix(); }
    gesture = { owner: object, record, handles: points.map(point => {
      const id = point.userData.cagePoint as number;
      return { id, handle: point.position.clone(), point: cagePointWorld(object, record, id), weight: THREE.MathUtils.clamp(point.userData.selectionWeight ?? 1, 0, 1) };
    }) };
    const rect = canvas.getBoundingClientRect();
    startCageDrag(object, cagePreviewPixel(object, getCamera(), rect.width, rect.height));
  }
  function apply() {
    if (!gesture || gesture.owner !== owner || !owner) return;
    const linear = (point: THREE.Mesh) => { if (point.matrixAutoUpdate) point.updateMatrix(); return new THREE.Matrix3().setFromMatrix4(point.matrix); };
    const next = movedCage(owner, gesture, points.map(point => ({ at: point.position, linear: linear(point) })));
    if (next !== owner.userData.cage) owner.userData.cage = next;
  }
  function cancel() {
    if (!gesture || !owner || gesture.owner !== owner) return;
    owner.userData.cage = gesture.record;
    gesture.handles.forEach(({ handle }, i) => {
      const point = points[i];
      if (!point) return;
      point.position.copy(handle); point.quaternion.identity(); point.scale.setScalar(1); point.matrixAutoUpdate = true; point.updateMatrix();
    });
  }
  function end() {
    if (!gesture) return;
    const ended = gesture.owner;
    gesture = null;
    endCageDrag(ended);
  }
  function finish(cancelled: boolean) {
    if (!drag) return;
    const current = drag; drag = null;
    if (cancelled && current.started) cancel();
    if (current.button.hasPointerCapture(current.id)) current.button.releasePointerCapture(current.id);
    setNavigation(true);
    if (current.started) { onChange(); onEnd(); }
  }
  function makeButton(index: number) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.cagePoint = String(index);
    button.setAttribute('aria-label', `Cage point ${index + 1}`);
    button.setAttribute('aria-pressed', 'false');
    button.title = 'Click to select · Shift-click to toggle · W/E/R moves, scales and turns selected points · Drag to move in the view plane';
    button.onpointerdown = event => {
      const object = getSelected();
      // (A finger that lands while another is down, as a pinch's second does, takes no point.)
      if (!object || drag || event.button !== 0 || !event.isPrimary || !canEdit()) return;
      object.updateWorldMatrix(true, false);
      if (Math.abs(object.matrixWorld.determinant()) < 1e-12) return;
      event.preventDefault(); event.stopPropagation();
      canvas.focus({ preventScroll: true });
      const indices = owner === object ? points.map(point => point.userData.cagePoint as number) : [];
      const weights = owner === object ? points.map(point => point.userData.selectionWeight ?? 1) : [];
      const stack = stacks.get(index) ?? [index], all = stack.every(i => indices.includes(i));
      if (event.shiftKey) {
        for (const i of stack) {
          const previous = indices.indexOf(i);
          if (all) { indices.splice(previous, 1); weights.splice(previous, 1); }
          else if (previous < 0) { indices.push(i); weights.push(1); }
        }
        choose(object, indices, true, weights);
        return;
      }
      // Grabbing an already selected point moves the whole point selection.
      if (!all) choose(object, stack);
      setNavigation(false);
      const anchor = targetPlace(object, index);
      const normal = getCamera().getWorldDirection(new THREE.Vector3());
      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, anchor);
      const start = ray(event).intersectPlane(plane, new THREE.Vector3());
      if (!start) { setNavigation(true); return; }
      drag = { object, id: event.pointerId, button, plane, start, positions: points.map(point => point.position.clone()),
        x: event.clientX, y: event.clientY, started: false };
      button.setPointerCapture(event.pointerId);
    };
    button.onlostpointercapture = () => { if (drag?.button === button) finish(true); };
    overlay.append(button);
    return button;
  }
  window.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.id) return;
    event.preventDefault(); event.stopPropagation();
    if (!drag.started) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) <= 4) return;
      // (The page's beginTransform: the Undo step, and this editor's own begin.)
      onStart(); drag.started = true;
      begin();
    }
    const hit = ray(event).intersectPlane(drag.plane, new THREE.Vector3());
    if (!hit) return;
    const delta = hit.sub(drag.start);
    points.forEach((point, i) => { point.position.copy(drag!.positions[i]).addScaledVector(delta, point.userData.selectionWeight ?? 1); point.updateMatrix(); });
    apply(); onChange();
  }, { capture: true, passive: false });
  window.addEventListener('pointerup', event => {
    if (event.pointerId !== drag?.id) return;
    event.preventDefault(); event.stopPropagation(); finish(false);
  }, true);
  window.addEventListener('pointercancel', event => { if (event.pointerId === drag?.id) finish(true); }, true);
  window.addEventListener('blur', () => finish(true));
  window.addEventListener('keydown', event => {
    if (drag) {
      event.preventDefault(); event.stopImmediatePropagation();
      if (event.key === 'Escape') finish(true);
    } else if (event.key === 'Escape' && points.length && canEdit() &&
      !(event.target as HTMLElement).closest('input, select, textarea, dialog, [contenteditable="true"]') &&
      // (Nor while a box that holds the page is open: its Escape, though the focus has fallen from it to the page.)
      !boxHoldsPage()) {
      event.preventDefault(); event.stopImmediatePropagation(); choose(owner, []);
    }
  }, true);
  return {
    get interacting() { return !!drag; },
    get targets() { return owner === getSelected() ? points : []; },
    get selection() {
      return owner && points.length ? { id: owner.uuid, indices: points.map(point => point.userData.cagePoint as number), weights: points.map(point => point.userData.selectionWeight ?? 1) } : null;
    },
    /** Points on surface: whether the points show on the surface (the default) or as the control cage. */
    get onSurface() { return onSurface; },
    setOnSurface(on: boolean) {
      if (onSurface === on) return;
      onSurface = on;
      if (owner && reseat(owner)) onMoved();
    },
    clearSelection(notify = true) { finish(true); choose(null, [], notify); },
    selectPoints(indices: number[], weights?: number[]) { const object = getSelected(); if (object) choose(object, indices, true, weights); },
    /** The points Box, Lasso and Paint choose from: those shown (selection-modes.ts). */
    candidates() {
      const object = getSelected();
      if (!object) return [];
      return places(object).flatMap(({ at, facing }, id) => at && facing ? [{ id: String(id), position: at }] : []);
    },
    applyTransforms: apply,
    beginTransform: begin,
    cancelTransform: cancel,
    endTransform: end,
    /** What the palette says of the points chosen: how many, and how many of those are pinned, which stay put. */
    get summary() {
      const object = getSelected(), chosen = owner && owner === object ? points : [];
      if (!chosen.length) return 'Whole cage';
      const pins = pinnedPoints(owner!.userData.cage as CageRecord), held = chosen.filter(point => pins.has(point.userData.cagePoint as number)).length;
      return `${chosen.length} point${chosen.length === 1 ? '' : 's'} selected${held ? ` (${held} pinned, which stay${held === 1 ? 's' : ''} put)` : ''}`;
    },
    update() {
      const object = getSelected();
      if (drag && drag.object !== object) finish(true);
      if (owner && owner !== object) choose(null, []);
      overlay.hidden = !object || !isVisible();
      if (!object || overlay.hidden) return;
      object.updateWorldMatrix(true, false);
      const record = object.userData.cage as CageRecord, count = record.verts.length;
      if (owner === object && reseat(object)) onMoved();
      while (buttons.length < count) buttons.push(makeButton(buttons.length));
      for (let i = count; i < buttons.length; i++) setProperty(buttons[i], 'hidden', true);
      const camera = getCamera(); camera.updateMatrixWorld();
      const rect = canvas.getBoundingClientRect(), bounds = canvas.parentElement!.getBoundingClientRect();
      const shown = places(object), pinned = pinnedPoints(record);
      const projected = shown.map(({ at, facing }) => {
        if (!at) return { depth: 0, hidden: true, point: new THREE.Vector2() };
        const depth = at.clone().applyMatrix4(camera.matrixWorldInverse).z, p = at.clone().project(camera);
        return { depth, hidden: !facing || depth >= 0 || p.z < -1 || p.z > 1, point: new THREE.Vector2((p.x + 1) / 2 * rect.width, (1 - p.y) / 2 * rect.height) };
      });
      // The control cage, drawn between its points, with Points on surface off.
      const edges = onSurface && cageBuilt(object)?.points.some(Number.isFinite) ? [] : cageOuterEdges(record);
      while (lines.length < edges.length) {
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        wires.append(line); lines.push(line);
      }
      const controls = edges.length ? record.verts.map((_, id) => {
        const at = cagePointWorld(object, record, id), depth = at.clone().applyMatrix4(camera.matrixWorldInverse).z, p = at.project(camera);
        return { behind: depth >= 0, x: rect.left - bounds.left + (p.x + 1) / 2 * rect.width, y: rect.top - bounds.top + (1 - p.y) / 2 * rect.height };
      }) : [];
      lines.forEach((line, i) => {
        const edge = edges[i], a = edge && controls[edge[0]], b = edge && controls[edge[1]];
        const hidden = !a || !b || a.behind || b.behind;
        setAttribute(line, 'visibility', hidden ? 'hidden' : 'visible');
        if (hidden) return;
        setAttribute(line, 'x1', a.x.toFixed(1)); setAttribute(line, 'y1', a.y.toFixed(1));
        setAttribute(line, 'x2', b.x.toFixed(1)); setAttribute(line, 'y2', b.y.toFixed(1));
      });
      // Nearest first, so each spot's handle is its front point (as a Lattice's).
      const dragged = drag ? buttons.indexOf(drag.button) : -1;
      const moving = new Set(drag ? points.map(point => point.userData.cagePoint as number) : []);
      const order = projected.map((_, i) => i).sort((a, b) => Number(b === dragged) - Number(a === dragged) || projected[b].depth - projected[a].depth);
      stacks = new Map();
      const cells = new Map<string, number[]>(), cell = (x: number, y: number) => `${x},${y}`, rank = new Map<number, number>();
      const near = (i: number) => {
        const { point } = projected[i], cx = Math.floor(point.x / 6), cy = Math.floor(point.y / 6);
        let found: number | undefined;
        for (let y = cy - 1; y <= cy + 1; y++) for (let x = cx - 1; x <= cx + 1; x++) for (const f of cells.get(cell(x, y)) ?? []) {
          if (moving.has(f) === moving.has(i) && projected[f].point.distanceTo(point) < 6 && (found === undefined || rank.get(f)! < rank.get(found)!)) found = f;
        }
        return found;
      };
      for (const i of order) {
        const button = buttons[i], { hidden, point } = projected[i];
        const front = hidden || i === dragged ? undefined : near(i);
        if (front !== undefined) stacks.get(front)!.unshift(i);
        else if (!hidden) {
          stacks.set(i, [i]); rank.set(i, rank.size);
          const key = cell(Math.floor(point.x / 6), Math.floor(point.y / 6));
          const list = cells.get(key); if (list) list.push(i); else cells.set(key, [i]);
        }
        setProperty(button, 'hidden', hidden || front !== undefined);
        setProperty(button, 'disabled', drag ? drag.button !== button : !canEdit());
        setProperty(button.dataset, 'pinned', String(pinned.has(i)));
        if (button.hidden) continue;
        setProperty(button.style, 'left', `${rect.left - bounds.left + point.x}px`);
        setProperty(button.style, 'top', `${rect.top - bounds.top + point.y}px`);
        setProperty(button.dataset, 'dragging', String(drag?.button === button && drag.started));
      }
      const selected = new Set(points.map(point => point.userData.cagePoint as number));
      for (let i = 0; i < count; i++) {
        const button = buttons[i], stack = stacks.get(i);
        if (stack && stack.length > 1) {
          setProperty(button.dataset, 'stack', String(stack.length));
          setAttribute(button, 'aria-label', `Cage points ${stack.map(index => index + 1).join(', ')}`);
          setAttribute(button, 'aria-pressed', String(stack.every(index => selected.has(index))));
        } else {
          if (button.dataset.stack !== undefined) delete button.dataset.stack;
          setAttribute(button, 'aria-label', `Cage point ${i + 1}`);
          setAttribute(button, 'aria-pressed', String(selected.has(i)));
        }
      }
    },
  };
}
