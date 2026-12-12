import * as THREE from 'three';
import { latticeCount, latticeData, latticePoint, updateModifierDisplay } from './modifier-objects';
import { applyLatticePointTargets, createLatticePointTargets } from './lattice-points';
import { setAttribute, setProperty } from './dom-sync';
import { boxHoldsPage } from './box-presses';

// Point targets reuse the existing object transform tools. Direct dragging in
// the camera plane remains available; Shift-click edits the component selection.
export function createLatticeHandles(
  canvas: HTMLCanvasElement, getCamera: () => THREE.Camera,
  getSelected: () => THREE.Mesh | null,
  onStart: () => void, onChange: () => void, onEnd: () => void,
  setNavigation: (enabled: boolean) => void,
  canEdit: () => boolean, isVisible: () => boolean,
  onSelectionChange: () => void,
) {
  const overlay = document.createElement('div');
  overlay.className = 'lattice-handles';
  overlay.setAttribute('role', 'group');
  overlay.setAttribute('aria-label', 'Lattice control points');
  overlay.hidden = true;
  canvas.parentElement!.append(overlay);
  let owner: THREE.Mesh | null = null;
  let points: THREE.Mesh[] = [];
  let transformStart: number[] | null = null;
  const raycaster = new THREE.Raycaster(), pointer = new THREE.Vector2();
  type Drag = {
    object: THREE.Mesh; id: number; button: HTMLButtonElement; initial: number[];
    plane: THREE.Plane; start: THREE.Vector3; positions: THREE.Vector3[];
    x: number; y: number; started: boolean;
  };
  let drag: Drag | null = null;
  // Points that land on one spot (an axis view looks along a row of them)
  // share the nearest one's handle, which selects and moves them together.
  // Keyed by that handle's point; the handle's own point comes last.
  let stacks = new Map<number, number[]>();
  // One handle a point, made as a lattice first needs it (up to 6x6x6).
  const buttons: HTMLButtonElement[] = [];
  function restoreOffsets(object: THREE.Mesh, offsets: number[]) {
    latticeData(object).offsets = [...offsets];
    object.updateWorldMatrix(true, false);
    for (const point of points) {
      point.position.copy(latticePoint(object, point.userData.latticePoint).applyMatrix4(object.matrixWorld));
    }
    updateModifierDisplay(object);
  }
  function choose(object: THREE.Mesh | null, indices: number[], notify = true, weights?: number[]) {
    owner = object;
    points = object ? createLatticePointTargets(object, indices) : [];
    points.forEach((point, i) => { point.userData.selectionWeight = weights?.[i] ?? 1; });
    transformStart = null;
    const selected = new Set(points.map(point => point.userData.latticePoint as number));
    const active = points[points.length - 1]?.userData.latticePoint;
    const weighed = new Map(points.map(point => [point.userData.latticePoint as number, point.userData.selectionWeight ?? 1]));
    buttons.forEach((button, index) => {
      setAttribute(button, 'aria-pressed', String(selected.has(index)));
      setProperty(button.dataset, 'active', String(index === active));
      button.style.setProperty('--selection-weight', String(weighed.get(index) ?? 0));
    });
    overlay.dataset.selectedPoints = String(points.length);
    if (notify) onSelectionChange();
  }
  function ray(event: PointerEvent) {
    const rect = canvas.getBoundingClientRect();
    pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2);
    const camera = getCamera(); camera.updateMatrixWorld();
    raycaster.setFromCamera(pointer, camera);
    return raycaster.ray;
  }
  function finish(cancel: boolean) {
    if (!drag) return;
    const current = drag; drag = null;
    if (cancel && current.started) restoreOffsets(current.object, current.initial);
    if (current.button.hasPointerCapture(current.id)) current.button.releasePointerCapture(current.id);
    setNavigation(true);
    if (current.started) { onChange(); onEnd(); }
  }
  function makeButton(index: number) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.latticePoint = String(index);
    button.setAttribute('aria-label', `Lattice point ${index + 1}`);
    button.setAttribute('aria-pressed', 'false');
    button.title = 'Click to select · Shift-click to toggle · W/E/R transforms selected points · Drag to move in the view plane';
    button.onpointerdown = event => {
      const object = getSelected();
      // (A finger that lands while another is down, as a pinch's second does, takes no point.)
      if (!object || drag || event.button !== 0 || !event.isPrimary || !canEdit()) return;
      object.updateWorldMatrix(true, false);
      if (Math.abs(object.matrixWorld.determinant()) < 1e-12) return;
      event.preventDefault(); event.stopPropagation();
      canvas.focus({ preventScroll: true });
      const indices = owner === object ? points.map(point => point.userData.latticePoint as number) : [];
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
      // Grabbing an already selected dot moves the whole point selection.
      if (!all) choose(object, stack);
      setNavigation(false);
      const anchor = latticePoint(object, index).applyMatrix4(object.matrixWorld);
      const normal = getCamera().getWorldDirection(new THREE.Vector3());
      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, anchor);
      const start = ray(event).intersectPlane(plane, new THREE.Vector3());
      if (!start) { setNavigation(true); return; }
      drag = { object, id: event.pointerId, button, plane, start, positions: points.map(point => point.position.clone()),
        initial: [...latticeData(object).offsets], x: event.clientX, y: event.clientY, started: false };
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
      onStart(); drag.started = true;
    }
    const hit = ray(event).intersectPlane(drag.plane, new THREE.Vector3());
    if (!hit) return;
    const delta = hit.sub(drag.start);
    points.forEach((point, i) => point.position.copy(drag!.positions[i]).addScaledVector(delta, point.userData.selectionWeight ?? 1));
    applyLatticePointTargets(drag.object, points); onChange();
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
      // (Nor while a box that holds the page is open, Hotkeys or the rename box: its Escape, though the focus has
      // fallen from it to the page, as it does when Hotkeys redraws its rows.)
      !boxHoldsPage()) {
      event.preventDefault(); event.stopImmediatePropagation(); choose(owner, []);
    }
  }, true);
  return {
    get interacting() { return !!drag; },
    get targets() { return owner === getSelected() ? points : []; },
    get selection() {
      return owner && points.length ? { id: owner.uuid, indices: points.map(point => point.userData.latticePoint as number), weights: points.map(point => point.userData.selectionWeight ?? 1) } : null;
    },
    clearSelection(notify = true) { finish(true); choose(null, [], notify); },
    selectPoints(indices: number[], weights?: number[]) { const object = getSelected(); if (object) choose(object, indices, true, weights); },
    applyTransforms() { if (owner === getSelected() && owner) applyLatticePointTargets(owner, points); },
    beginTransform() { if (owner && points.length) transformStart = [...latticeData(owner).offsets]; },
    cancelTransform() { if (owner && transformStart) restoreOffsets(owner, transformStart); },
    endTransform() { transformStart = null; },
    update() {
      const object = getSelected();
      if (drag && drag.object !== object) finish(true);
      if (owner && owner !== object) choose(null, []);
      overlay.hidden = !object || !isVisible();
      if (!object || overlay.hidden) return;
      object.updateWorldMatrix(true, false);
      const count = latticeCount(object);
      while (buttons.length < count) buttons.push(makeButton(buttons.length));
      for (let i = count; i < buttons.length; i++) setProperty(buttons[i], 'hidden', true);
      const camera = getCamera(); camera.updateMatrixWorld();
      const rect = canvas.getBoundingClientRect(), bounds = canvas.parentElement!.getBoundingClientRect();
      const projected = Array.from({ length: count }, (_, i) => {
        const world = latticePoint(object, i).applyMatrix4(object.matrixWorld);
        const depth = world.clone().applyMatrix4(camera.matrixWorldInverse).z, p = world.project(camera);
        return { depth, hidden: depth >= 0 || p.z < -1 || p.z > 1, point: new THREE.Vector2((p.x + 1) / 2 * rect.width, (1 - p.y) / 2 * rect.height) };
      });
      // Nearest first, so each spot's handle is its front point. While a
      // drag runs, its handle stays in front and moving points only share
      // handles with each other (a hidden handle would lose the drag).
      const dragged = drag ? buttons.indexOf(drag.button) : -1;
      const moving = new Set(drag ? points.map(point => point.userData.latticePoint as number) : []);
      const order = projected.map((_, i) => i).sort((a, b) => Number(b === dragged) - Number(a === dragged) || projected[b].depth - projected[a].depth);
      stacks = new Map();
      // Front handles by 6 px screen cell: a point shares the handle of the
      // nearest front point within 6 px (the first made), found in its cell
      // and the eight around it.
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
        if (button.hidden) continue;
        setProperty(button.style, 'left', `${rect.left - bounds.left + point.x}px`);
        setProperty(button.style, 'top', `${rect.top - bounds.top + point.y}px`);
        setProperty(button.dataset, 'dragging', String(drag?.button === button && drag.started));
      }
      const selected = new Set(points.map(point => point.userData.latticePoint as number));
      for (let i = 0; i < count; i++) {
        const button = buttons[i], stack = stacks.get(i);
        if (stack && stack.length > 1) {
          setProperty(button.dataset, 'stack', String(stack.length));
          setAttribute(button, 'aria-label', `Lattice points ${stack.map(index => index + 1).join(', ')}`);
          // A shared handle shows as selected when all its points are.
          setAttribute(button, 'aria-pressed', String(stack.every(index => selected.has(index))));
        } else {
          if (button.dataset.stack !== undefined) delete button.dataset.stack;
          setAttribute(button, 'aria-label', `Lattice point ${i + 1}`);
          setAttribute(button, 'aria-pressed', String(selected.has(i)));
        }
      }
    },
  };
}
