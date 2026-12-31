import { matches } from './hotkeys';
import * as THREE from 'three';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { captureTransform, captureScaleGroup, applyScaleGroup } from './group-transform';
import { withDescendants } from './hierarchy';
import { isLocator, getLocatorDisplayScale } from './locator';
import { shareOfChange, shareOfMove } from './soft-strength';
import { applyWeightedTransform, dragScaleFactor, isComponent, scaleOutward } from './transform-math';
import { createRotationDial } from './rotation-dial';
import { worldPivotPosition, worldPivotQuaternion } from './pivot';
import { stableSurfaceAlignment } from './snap-math';
import { boxHoldsPage } from './box-presses';

export type Tool = 'select' | 'translate' | 'scale' | 'rotate';
// Opaque to the tool: whatever the duplicate callback returns is handed back.
type Duplicate = object;

export function createTools(
  scene: THREE.Scene, canvas: HTMLCanvasElement,
  getCamera: () => THREE.Camera, setNavigation: (enabled: boolean) => void,
  onScaleChange: () => void,
  onEditStart: () => void,
  onEditEnd: () => void,
  objects: THREE.Mesh[],
  getOrientation: () => THREE.Quaternion,
  onChooseTool: () => void,
  onEditCancel: () => void = () => {},
  options: {
    /** How much of the change under way what is dragged takes: all of it, but in a soft selection (soft-strength.ts). */
    softShare?: () => number;
    beforeTranslate?: (position: THREE.Vector3, pointer: { x: number; y: number }) => { position: THREE.Vector3; normal?: THREE.Vector3 };
    // Shift+drag on a handle duplicates the selection in place (selecting the
    // copies) before the drag; Alt+Shift+drag makes instances of it instead.
    // Either combines with Ctrl's two-axis drag. A duplicate that never moves
    // is abandoned.
    duplicate?: (instance: boolean) => Duplicate | null;
    abandonDuplicate?: (duplicate: Duplicate) => void;
    /** A handle is pressed on what a shape is made of (a Cage's faces, say): with Shift held, how, for its editor to make
     * more of it than a move (cage-handles.ts holdPull); without, nothing. `far`: how many pixels the pointer has gone
     * from the press; `factor`: how far it has scaled. True where its editor does. */
    pull?: (pull: { way: Exclude<Tool, 'select'>; far: () => number; factor: () => number } | null) => boolean | undefined;
    /** The handle under the pointer changed (one lit, or put out): the gizmo is to be drawn again. */
    onHover?: () => void;
    /** A press now is another tool's (a cut being drawn, say), whatever lies under it. */
    blocked?: () => boolean;
  } = {},
) {
  const controls = new TransformControls(getCamera(), canvas);
  // (The gizmo says when its lit handle changes; a bare pointer move asks for no frame otherwise: pointer-frames.ts.)
  controls.addEventListener('axis-changed', () => options.onHover?.());
  const dial = createRotationDial(canvas, getCamera);
  controls.enabled = false;
  controls.setSize(0.85);
  controls.setSpace('local');
  let suspended = false;
  scene.add(controls.getHelper());
  // Hidden (nothing attached), the gizmo draws nothing and needs none of the
  // updating three.js gives its handles each frame (a good part of a frame's
  // scene update). Attached again, it is updated in full before it is drawn.
  const helper = controls.getHelper(), updateHelper = helper.updateMatrixWorld.bind(helper);
  helper.updateMatrixWorld = (force?: boolean) => { if (helper.visible || controls.object) updateHelper(force); };
  let meshes: THREE.Mesh[] = [];
  type Space = 'world' | 'object' | 'workplane';
  let space: Space = 'workplane';
  const spaceLabel = document.createElement('label');
  spaceLabel.id = 'transform-orientation';
  spaceLabel.textContent = 'Axes ';
  const spaceSelect = document.createElement('select');
  spaceSelect.id = 'transform-space';
  spaceSelect.setAttribute('aria-label', 'Transform orientation');
  for (const [value, text] of [['world', 'World'], ['object', 'Object'], ['workplane', 'Workplane']]) {
    const option = document.createElement('option'); option.value = value; option.textContent = text; spaceSelect.append(option);
  }
  spaceSelect.value = space; spaceLabel.append(spaceSelect);
  const context = document.querySelector('#tool-context');
  if (context) context.append(spaceLabel);
  else document.querySelector('[aria-label="Transform tools"]')?.after(spaceLabel);
  const pivot = new THREE.Object3D();
  scene.add(pivot);
  const startMatrixInverse = new THREE.Matrix4();
  const startPivotOrientation = new THREE.Quaternion();
  const startActiveOrientation = new THREE.Quaternion();
  let starts: ReturnType<typeof captureTransform>[] = [];
  let scaleStarts: ReturnType<typeof captureScaleGroup> = { transforms: [], displays: [] };
  let pointer = new THREE.Vector2();
  let duplicate: Duplicate | null = null;
  const duplicateStart = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), scale: new THREE.Vector3() };
  // A scale handle's drag: where it started, which way is outward, and the handle's axes.
  let scaleGesture: { start: THREE.Vector2; outward: { x: number; y: number }; axis: string } | null = null;

  function orientation() {
    if (space === 'world') return new THREE.Quaternion();
    const active = meshes[meshes.length - 1];
    // (A soft spot's gizmo stands on the surface: its green arrow pulls straight out, soft-spot.ts.)
    if ((space === 'object' || active?.userData.softSpot) && active) {
      if (active.userData.pivotOwner !== undefined) return active.getWorldQuaternion(new THREE.Quaternion()).normalize();
      if (active.userData.componentOrientation) return new THREE.Quaternion().fromArray(active.userData.componentOrientation).normalize();
      if (!isComponent(active)) return worldPivotQuaternion(active);
    }
    return getOrientation().clone();
  }


  function center() {
    const result = new THREE.Vector3();
    let total = 0;
    for (const mesh of meshes) {
      // (A point that a soft selection only carries along has no say in where the gizmo stands: cage-soft.ts.)
      if (mesh.userData.selectionSoft === true) continue;
      const weight = isComponent(mesh) ? THREE.MathUtils.clamp(mesh.userData.selectionWeight ?? 1, 0, 1) : 1;
      result.addScaledVector(isComponent(mesh) ? mesh.position : worldPivotPosition(mesh), weight); total += weight;
    }
    return total ? result.divideScalar(total) : result;
  }
  function resetPivot() {
    pivot.position.copy(center());
    pivot.quaternion.copy(orientation());
    pivot.scale.setScalar(1);
    pivot.updateMatrixWorld(true);
  }
  let softened = { share: 1 };
  function captureGroup() {
    onEditStart();
    pivot.updateMatrix();
    startMatrixInverse.copy(pivot.matrix).invert();
    startPivotOrientation.copy(pivot.quaternion);
    startActiveOrientation.copy(worldPivotQuaternion(meshes[meshes.length - 1]));
    starts = withDescendants(meshes, objects).map(captureTransform);
    if (tool === 'scale') scaleStarts = captureScaleGroup(meshes, objects);
    // (What a soft selection takes of the hand's change: soft-strength.ts.)
    softened = { share: options.softShare?.() ?? 1 };
    scaleGesture = null;
    if (tool === 'scale' && controls.axis) {
      const camera = getCamera(); camera.updateMatrixWorld();
      const rect = canvas.getBoundingClientRect(), projected = pivot.position.clone().project(camera);
      const centre = { x: rect.left + (projected.x + 1) / 2 * rect.width, y: rect.top + (1 - projected.y) / 2 * rect.height };
      scaleGesture = { start: pointer.clone(), outward: scaleOutward(centre, pointer, controls.axis), axis: controls.axis };
    }
    if (tool === 'rotate' && controls.axis) {
      dial.begin(pivot.position, pivot.quaternion, controls.axis, controls.size);
      controls.setRotationSnap(dial.pointer(new PointerEvent('pointermove', { clientX: pointer.x, clientY: pointer.y })));
    }
  }
  function applyGroup() {
    if (tool === 'translate' && options.beforeTranslate) {
      const snapped = options.beforeTranslate(pivot.position.clone(), pointer);
      pivot.position.copy(snapped.position);
      pivot.quaternion.copy(startPivotOrientation);
      if (snapped.normal && meshes.every(mesh => !isComponent(mesh) || mesh.userData.pivotOwner !== undefined)) {
        pivot.quaternion.copy(stableSurfaceAlignment(startActiveOrientation, snapped.normal))
          .multiply(startActiveOrientation.clone().invert()).multiply(startPivotOrientation).normalize();
      }
    }
    // Scale by the pointer's travel outward, calmer than the gizmo's own
    // ratio of distances from its centre (see dragScaleFactor).
    if (tool === 'scale' && scaleGesture) {
      const factor = dragScaleFactor(scaleGesture.start, pointer, scaleGesture.outward);
      for (const axis of ['X', 'Y', 'Z'] as const) pivot.scale[axis.toLowerCase() as 'x' | 'y' | 'z'] = scaleGesture.axis.includes(axis) ? factor : 1;
    }
    pivot.scale.clampScalar(0.01, 100);
    pivot.updateMatrix();
    const delta = tool === 'translate' ? shareOfMove(startMatrixInverse.clone().invert(), pivot.matrix, softened.share)
      : shareOfChange(pivot.matrix.clone().multiply(startMatrixInverse), softened.share, softened);
    if (tool === 'scale') {
      applyScaleGroup(scaleStarts, delta, softened.share === 1 ? pivot.scale : new THREE.Vector3(1, 1, 1).lerp(pivot.scale, softened.share));
      for (const start of scaleStarts.transforms) if (isComponent(start.mesh)) applyWeightedTransform(start, delta);
    } else for (const start of starts) applyWeightedTransform(start, delta);
  }
  let tool: Tool = 'select';
  let handleGesture = false, pulls = false;
  // Ctrl (or Cmd) on a move or scale axis handle works along the other two
  // axes, as the plane handle between them does, and the gizmo lights those
  // two while the key is held. The handle is chosen on hover and again as the
  // drag starts (both through pointerHover); the drag's plane must turn with
  // it before the gizmo measures where the drag began.
  const otherAxes: Record<string, 'YZ' | 'XZ' | 'XY'> = { X: 'YZ', Y: 'XZ', Z: 'XY' };
  let planar = false;
  const dragPlane = controls.getHelper().children.find(child => 'isTransformControlsPlane' in child);
  const hoverHandle = controls.pointerHover.bind(controls);
  controls.pointerHover = hovered => {
    hoverHandle(hovered);
    const other = planar && !controls.dragging && (tool === 'translate' || tool === 'scale') && controls.axis ? otherAxes[controls.axis] : undefined;
    if (other) { controls.axis = other; dragPlane?.updateMatrixWorld(true); }
  };
  function hoverAt(client: { x: number; y: number }) {
    const rect = canvas.getBoundingClientRect();
    // This API reads normalized x/y (PointerEvent aliases clientX/clientY).
    controls.pointerHover(new PointerEvent('pointermove', {
      clientX: (client.x - rect.left) / rect.width * 2 - 1,
      clientY: 1 - (client.y - rect.top) / rect.height * 2,
    }));
  }
  const holdPlanar = (event: KeyboardEvent) => {
    if (event.key !== 'Control' && event.key !== 'Meta') return;
    const held = event.ctrlKey || event.metaKey;
    if (held === planar) return;
    planar = held;
    if (controls.enabled && !controls.dragging && !suspended) hoverAt(pointer);
  };
  window.addEventListener('keydown', holdPlanar);
  window.addEventListener('keyup', holdPlanar);
  window.addEventListener('blur', () => { planar = false; });
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-tool]'));
  const info = document.querySelector<HTMLOutputElement>('#transform-info')!;

  function describe() {
    if (!meshes.length) { info.value = 'Q Select · W Move · E Scale · R Rotate'; return; }
    const mesh = meshes.length === 1 ? meshes[0] : pivot;
    // (Of several, what they have done, not the hand: a soft drag takes a share of it.)
    const share = softened.share;
    const rotation = meshes.length === 1 ? mesh.rotation
      : new THREE.Euler().setFromQuaternion(new THREE.Quaternion().slerp(orientation().invert().multiply(pivot.quaternion), share));
    const locator = meshes.length === 1 && isLocator(mesh);
    const displayScale = locator ? getLocatorDisplayScale(meshes[0]) : meshes.length === 1 ? mesh.scale : new THREE.Vector3(1, 1, 1).lerp(mesh.scale, share);
    const numbers = tool === 'scale' ? displayScale.toArray()
      : tool === 'rotate' ? [rotation.x, rotation.y, rotation.z].map(THREE.MathUtils.radToDeg)
      : (meshes.length === 1 && !isComponent(mesh) ? worldPivotPosition(mesh) : meshes.length > 1 && share < 1 ? center() : mesh.position).toArray();
    const label = tool === 'scale' ? locator ? 'Display size' : 'Scale' : tool === 'rotate' ? 'Rotation °' : 'Position';
    const points = isComponent(meshes[0]);
    const chosen = meshes.filter(each => each.userData.selectionSoft !== true).length, carried = meshes.length - chosen;
    const name = meshes.length === 1 ? mesh.name : `${chosen} ${points ? `point${chosen === 1 ? '' : 's'} selected` : 'selected'}${carried ? ` (${carried} more carried along)` : ''} · Pivot`;
    info.value = `${name} · ${label}: ${numbers.map(number => number.toFixed(2)).join(', ')}`;
  }
  function attach() {
    const editingPivot = meshes.some(mesh => mesh.userData.pivotOwner !== undefined);
    if (editingPivot && tool === 'scale') tool = 'translate';
    for (const button of buttons) {
      button.disabled = editingPivot && button.dataset.tool === 'scale';
      if (button.dataset.tool === 'scale') {
        button.title = editingPivot ? 'Pivot editing supports move and rotate. Finish pivot editing to scale the object.' : 'Scale · E';
        button.setAttribute('aria-description', button.title);
      }
      button.setAttribute('aria-pressed', String(button.dataset.tool === tool));
    }
    controls.detach();
    resetPivot();
    controls.enabled = !suspended && meshes.length > 0 && tool !== 'select';
    if (controls.enabled && tool !== 'select') {
      controls.setMode(tool);
      controls.attach(pivot);
    }
    describe();
  }
  function setTool(next: Tool) {
    if (controls.dragging) return;
    if (next === 'scale' && meshes.some(mesh => mesh.userData.pivotOwner !== undefined)) return;
    onChooseTool();
    tool = next;
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.tool === tool));
    attach();
  }
  spaceSelect.onchange = () => {
    if (controls.dragging) { spaceSelect.value = space; return; }
    space = spaceSelect.value as Space; attach(); onScaleChange();
  };
  for (const button of buttons) {
    button.disabled = false;
    button.onclick = () => setTool(button.dataset.tool as Tool);
  }
  // (Keys typed in a field or a box are theirs, and every key while a box that holds the page is open, Hotkeys or the
  // rename box, though the focus has fallen from it to the page, as it does when Hotkeys redraws its rows.)
  window.addEventListener('keydown', event => {
    const target = event.target as HTMLElement;
    if (event.repeat || target.isContentEditable || target.closest('input, select, textarea, dialog')) return;
    const escape = event.key === 'Escape' && !event.ctrlKey && !event.metaKey && !event.altKey;
    // Keys from the keymap (Settings → Hotkeys).
    const shortcuts: [string, Tool][] = [['tool-select', 'select'], ['tool-move', 'translate'], ['tool-scale', 'scale'], ['tool-rotate', 'rotate']];
    const next = shortcuts.find(([id]) => matches(event, id))?.[1];
    // (The page is asked for a box only by a key that would be a tool's: every other key passes without.)
    if (!escape && !next || boxHoldsPage()) return;
    if (escape && cancelPointGesture()) {
      event.preventDefault(); event.stopImmediatePropagation(); return;
    }
    if (next) { event.preventDefault(); setTool(next); }
  });

  // Capture runs before OrbitControls, including on touch (which has no hover).
  canvas.addEventListener('pointerdown', event => {
    pointer.set(event.clientX, event.clientY);
    if (suspended || !meshes.length || tool === 'select' || event.button !== 0 || options.blocked?.()) return;
    controls.camera = getCamera();
    scene.updateMatrixWorld(true);
    planar = event.ctrlKey || event.metaKey;
    hoverAt(pointer);
    handleGesture = controls.axis !== null;
    if (handleGesture) setNavigation(false);
    // Copies sit exactly on their originals, so the gizmo, and the handle the
    // drag re-detects, stay where they were.
    duplicate = null;
    if (handleGesture && event.shiftKey && !meshes.some(mesh => isComponent(mesh) || mesh.userData.pivotOwner !== undefined))
      duplicate = options.duplicate?.(event.altKey) ?? null;
    const { clientX, clientY } = event;
    pulls = !!options.pull?.(handleGesture && event.shiftKey && isComponent(meshes[0]) ? { way: tool, far: () => Math.hypot(pointer.x - clientX, pointer.y - clientY),
      factor: () => scaleGesture ? dragScaleFactor(scaleGesture.start, pointer, scaleGesture.outward) : 1 } : null);
  }, true);
  canvas.addEventListener('pointermove', event => {
    pointer.set(event.clientX, event.clientY);
    if (!controls.dragging) planar = event.ctrlKey || event.metaKey;
    if (controls.dragging && tool === 'rotate') controls.setRotationSnap(dial.pointer(event));
  }, true);
  controls.addEventListener('mouseDown', captureGroup);
  controls.addEventListener('mouseDown', () => {
    duplicateStart.position.copy(pivot.position); duplicateStart.quaternion.copy(pivot.quaternion); duplicateStart.scale.copy(pivot.scale);
  });
  controls.addEventListener('mouseUp', () => {
    dial.end(); controls.setRotationSnap(null); scaleGesture = null;
    // The gizmo reports changes even for zero-distance moves; compare its pose.
    if (duplicate && pivot.position.equals(duplicateStart.position) && pivot.quaternion.equals(duplicateStart.quaternion) &&
      pivot.scale.equals(duplicateStart.scale)) options.abandonDuplicate?.(duplicate);
    duplicate = null;
    onEditEnd();
    // (A pull, with Shift held, turns and scales nothing: what the hand did to the gizmo is not what the points tell of.)
    if (pulls) resetPivot();
    describe();
    softened = { share: 1 };
    resetPivot();
  });
  controls.addEventListener('dragging-changed', event => setNavigation(!event.value));
  const finish = () => {
    const usedHandle = handleGesture || controls.dragging;
    if (controls.dragging) controls.pointerUp(null);
    setNavigation(true);
    // Selection sees the entire handle gesture as consumed, including its release.
    queueMicrotask(() => {
      handleGesture = false;
      // Refresh parameter fields after the whole gesture stops being busy.
      if (usedHandle) onScaleChange();
    });
  };
  function cancelPointGesture() {
    if (!controls.dragging || !meshes[0] || !isComponent(meshes[0])) return false;
    controls.reset();
    onEditCancel();
    onScaleChange();
    controls.pointerUp(null);
    setNavigation(true);
    queueMicrotask(() => { handleGesture = false; });
    return true;
  }
  canvas.addEventListener('pointerup', finish);
  canvas.addEventListener('pointercancel', () => { if (!cancelPointGesture()) finish(); });
  window.addEventListener('blur', cancelPointGesture);
  controls.addEventListener('objectChange', () => {
    if (!meshes.length) return;
    applyGroup();
    onScaleChange();
    describe();
  });
  return {
    get tool() { return tool; },
    setTool,
    get targets() { return meshes; },
    get orientation() { return orientation(); },
    get orientationSpace() { return space; },
    get interacting() { return handleGesture || controls.dragging; },
    /** Whether the drag under way moves copies it has just made (Shift). */
    get duplicating() { return duplicate !== null; },
    /** Whether a press here would take one of the gizmo's handles: asked before the gizmo's own listener hears
     * the press (a touch has no hover, and a release forgets the handle until the pointer next moves). */
    handleUnder(event: PointerEvent): boolean {
      if (suspended || !meshes.length || tool === 'select' || options.blocked?.()) return false;
      controls.camera = getCamera();
      scene.updateMatrixWorld(true);
      hoverAt({ x: event.clientX, y: event.clientY });
      return controls.axis !== null;
    },
    /** The gizmo, with the helpers it shows only while dragging (for shader warm-up). */
    get gizmo() { return controls.getHelper(); },
    setSelected(value: THREE.Mesh[]) { meshes = value; attach(); },
    scaleSelection(factor: number) {
      if (meshes.some(mesh => mesh.userData.pivotOwner !== undefined)) return;
      const origin = center();
      const delta = new THREE.Matrix4().makeTranslation(origin.x, origin.y, origin.z)
        .multiply(new THREE.Matrix4().makeScale(factor, factor, factor))
        .multiply(new THREE.Matrix4().makeTranslation(-origin.x, -origin.y, -origin.z));
      const group = captureScaleGroup(meshes, objects);
      applyScaleGroup(group, delta, new THREE.Vector3().setScalar(factor));
      for (const start of group.transforms) if (isComponent(start.mesh)) applyWeightedTransform(start, delta);
    },
    sync() { if (!controls.dragging) resetPivot(); describe(); },
    setSuspended(value: boolean) { suspended = value; attach(); },
    update() { controls.camera = getCamera(); dial.update(); },
  };
}
