import * as THREE from 'three';
import { frameFromIntersection } from './workplane-frame';
import { gridGeometry } from './grid';
import { boxHoldsPage } from './box-presses';

// Temporary world-space state. No references to models or their hierarchy.
export function createWorkplane(
  scene: THREE.Scene,
  canvas: HTMLCanvasElement,
  onChange: () => void,
  onPlacementChange: (placing: boolean) => void,
  canEdit: () => boolean,
) {
  const position = new THREE.Vector3();
  const orientation = new THREE.Quaternion();
  let placing = false;
  const visual = new THREE.Group();
  visual.name = 'Workplane';
  const grid = new THREE.GridHelper(8, 16, 0x8ca7be, 0x68849c);
  grid.visible = false;
  grid.position.y = 0.025; // Workplane is local XZ, with positive Y as its normal (a fortieth of a millimetre over it).
  grid.material.transparent = true;
  grid.material.opacity = 0.18;
  grid.material.depthWrite = false;
  const axes = new THREE.AxesHelper(15);
  for (const material of Array.isArray(axes.material) ? axes.material : [axes.material]) {
    material.transparent = true;
    material.opacity = 0.65;
    material.depthWrite = false;
    material.depthTest = false;
  }
  axes.renderOrder = 3;
  visual.add(grid, axes);
  scene.add(visual);
  const preview = new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), new THREE.Vector3(), 0.8, 0xffc66b);
  preview.name = 'Workplane normal preview';
  preview.visible = false;
  for (const part of [preview.line, preview.cone]) {
    part.renderOrder = 4;
    const material = part.material as THREE.Material;
    material.transparent = true;
    material.opacity = 0.9;
    material.depthTest = false;
    material.depthWrite = false;
  }
  scene.add(preview);
  const previewDirection = new THREE.Vector3();
  const cameraPoint = new THREE.Vector3();
  const set = document.querySelector<HTMLButtonElement>('#set-workplane')!;
  const reset = document.querySelector<HTMLButtonElement>('#reset-workplane')!;
  const status = document.querySelector<HTMLElement>('#status')!;
  set.disabled = reset.disabled = false;

  function setPlacing(value: boolean) {
    placing = value;
    preview.visible = false;
    set.setAttribute('aria-pressed', String(value));
    canvas.classList.toggle('placing-workplane', value);
    onPlacementChange(value);
  }
  function cancel() {
    if (!placing) return;
    setPlacing(false);
    status.textContent = 'Workplane placement canceled';
  }
  set.onclick = () => {
    if (!canEdit()) return;
    if (placing) { cancel(); return; }
    setPlacing(true);
    canvas.focus({ preventScroll: true });
    status.textContent = 'Hover to preview the surface normal · Click to set workplane · Escape cancels';
  };
  reset.onclick = () => {
    if (!canEdit()) return;
    setPlacing(false);
    position.set(0, 0, 0);
    orientation.identity();
    visual.position.copy(position);
    visual.quaternion.copy(orientation);
    onChange();
    status.textContent = 'Workplane reset to world XZ at the origin';
  };
  // (Not an Escape while a box that holds the page is open, Hotkeys or the rename box: that one is the box's, which
  // closes it, though the focus has fallen from it to the page, as it does when Hotkeys redraws its rows.)
  window.addEventListener('keydown', event => {
    const target = event.target as HTMLElement;
    if (event.key === 'Escape' && placing && !target.closest('input, textarea, dialog') && !boxHoldsPage()) {
      event.preventDefault();
      cancel();
    }
  });
  return {
    position, orientation,
    setGridVisible(visible: boolean) { grid.visible = visible; },
    setGrid(size: number, spacing: number) { grid.geometry.dispose(); grid.geometry = gridGeometry(size, spacing, 0x8ca7be, 0x68849c); },
    get placing() { return placing; },
    cancel,
    restore(nextPosition: number[], nextOrientation: number[]) {
      setPlacing(false); position.fromArray(nextPosition); orientation.fromArray(nextOrientation).normalize();
      visual.position.copy(position); visual.quaternion.copy(orientation); onChange();
    },
    hover(hit: THREE.Intersection | undefined) {
      const frame = placing && hit && frameFromIntersection(hit);
      preview.visible = !!frame;
      if (!frame) return;
      preview.position.copy(frame.position);
      previewDirection.set(0, 1, 0).applyQuaternion(frame.orientation);
      preview.setDirection(previewDirection);
    },
    update(camera: THREE.PerspectiveCamera | THREE.OrthographicCamera) {
      if (!preview.visible) return;
      // A consistent screen size keeps the preview useful on small/large models.
      cameraPoint.copy(preview.position).applyMatrix4(camera.matrixWorldInverse);
      const height = camera instanceof THREE.PerspectiveCamera
        ? 2 * Math.abs(cameraPoint.z) * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / camera.zoom
        : (camera.top - camera.bottom) / camera.zoom;
      const length = Math.max(0.001, height * 70 / Math.max(canvas.clientHeight, 1));
      preview.setLength(length, length * 0.25, length * 0.13);
    },
    pick(hit: THREE.Intersection | undefined): boolean {
      if (!placing) return false;
      const frame = hit && frameFromIntersection(hit);
      if (!frame) return true; // Empty clicks retain placement mode and selection.
      position.copy(frame.position);
      orientation.copy(frame.orientation);
      visual.position.copy(position);
      visual.quaternion.copy(orientation);
      setPlacing(false);
      onChange();
      status.textContent = 'Workplane set · New objects and gizmos use its axes';
      return true; // Surface placement consumes the click, preserving selection.
    },
  };
}
