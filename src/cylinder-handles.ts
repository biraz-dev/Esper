import * as THREE from 'three';
import type { CylinderParameters } from './cylinder';

type Handle = 'topRadius' | 'bottomRadius' | 'height' | 'topBevel' | 'bottomBevel' | 'sweep' | 'facets';
const definitions: [Handle, string, string][] = [
  ['topRadius', 'top radius', '#83b9f0'],
  ['bottomRadius', 'bottom radius', '#74d0d7'],
  ['height', 'height', '#9cc67e'],
  ['topBevel', 'top bevel', '#efb17b'],
  ['bottomBevel', 'bottom bevel', '#de9478'],
  ['sweep', 'sweep', '#dfcb7b'],
  ['facets', 'side facets', '#bfa7e6'],
];

function capDirections(p: CylinderParameters, radial: THREE.Vector3) {
  const full = Math.PI * 2, sweep = THREE.MathUtils.degToRad(p.sweep);
  let angle = (Math.atan2(radial.z, radial.x) + full) % full;
  if (angle > sweep && p.sweep < 360) angle = Math.min(angle, full - angle) < angle - sweep ? 0 : sweep;
  const bevel = p.sweep >= 360 ? angle + Math.PI : angle < sweep / 2 ? sweep : 0;
  return {
    radius: new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle)),
    bevel: new THREE.Vector3(Math.cos(bevel), 0, Math.sin(bevel)),
  };
}

// Radial controls stay on opposite sides of the cap, rather than overlapping
// when a bevel is zero. Camera-right placement keeps them usable in axis views.
export function getCylinderHandlePositions(p: CylinderParameters, radial = new THREE.Vector3(1, 0, 0)) {
  const half = p.height / 2;
  const gap = Math.max(.15, Math.max(p.topRadius, p.bottomRadius) * .2);
  const sweep = THREE.MathUtils.degToRad(p.sweep);
  const directions = capDirections(p, radial);
  return {
    topRadius: directions.radius.clone().multiplyScalar(p.topRadius - p.topBevel).setY(half),
    bottomRadius: directions.radius.clone().multiplyScalar(p.bottomRadius - p.bottomBevel).setY(-half),
    height: new THREE.Vector3(0, half + gap, 0),
    facets: new THREE.Vector3(0, -half - gap, 0),
    topBevel: directions.bevel.clone().multiplyScalar(p.topRadius - p.topBevel).setY(half),
    bottomBevel: directions.bevel.clone().multiplyScalar(p.bottomRadius - p.bottomBevel).setY(-half),
    sweep: new THREE.Vector3(Math.cos(sweep), 0, Math.sin(sweep))
      .multiplyScalar(Math.max(p.topRadius, p.bottomRadius) + gap),
  };
}

export function createCylinderHandles(
  canvas: HTMLCanvasElement,
  getCamera: () => THREE.Camera,
  getSelected: () => THREE.Mesh | null,
  getParams: (mesh: THREE.Mesh) => CylinderParameters | null,
  onStart: () => void,
  onChange: (mesh: THREE.Mesh, patch: Partial<CylinderParameters>) => void,
  onEnd: () => void,
  setNavigation: (enabled: boolean) => void,
  canEdit: () => boolean,
  isVisible: () => boolean = () => true,
) {
  const viewport = canvas.parentElement!;
  const overlay = document.createElement('div');
  overlay.setAttribute('role', 'group');
  overlay.setAttribute('aria-label', 'Cylinder parameter handles');
  overlay.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:4';
  overlay.hidden = true;
  viewport.append(overlay);
  const buttons = new Map<Handle, HTMLButtonElement>();
  const leaders = new Map<Handle, HTMLDivElement>();
  const radial = new THREE.Vector3(1, 0, 0);
  const inverse = new THREE.Matrix4();
  const worldPoint = new THREE.Vector3(), cameraPoint = new THREE.Vector3();
  const raycaster = new THREE.Raycaster();
  const localRay = new THREE.Ray();
  const pointer = new THREE.Vector2();
  const point = new THREE.Vector3();
  type Drag = {
    id: number; button: HTMLButtonElement; mesh: THREE.Mesh; handle: Handle;
    initial: CylinderParameters; inverse: THREE.Matrix4; axis: THREE.Vector3; radial: THREE.Vector3;
    plane: THREE.Plane; startPoint: THREE.Vector3 | null;
    startX: number; startY: number; unitsPerPixel: number;
    offsetX: number; offsetY: number; buttonOffset: THREE.Vector2;
    lastAngle: number; sweepValue: number;
  };
  let drag: Drag | null = null;

  function cast(event: PointerEvent, matrix: THREE.Matrix4, offsetX = 0, offsetY = 0) {
    const rect = canvas.getBoundingClientRect();
    pointer.set((event.clientX - offsetX - rect.left) / rect.width * 2 - 1,
      1 - (event.clientY - offsetY - rect.top) / rect.height * 2);
    const camera = getCamera();
    camera.updateMatrixWorld();
    raycaster.setFromCamera(pointer, camera);
    return localRay.copy(raycaster.ray).applyMatrix4(matrix);
  }
  function finish(cancel: boolean) {
    const current = drag;
    if (!current) return;
    drag = null;
    if (current.button.hasPointerCapture(current.id)) current.button.releasePointerCapture(current.id);
    if (cancel) onChange(current.mesh, current.initial);
    setNavigation(true);
    onEnd();
  }
  function begin(event: PointerEvent, handle: Handle, button: HTMLButtonElement) {
    const mesh = getSelected();
    const p = mesh && getParams(mesh);
    // (A finger that lands while another is down, as a pinch's second does, takes no handle.)
    if (!mesh || !p || !canEdit() || drag || event.button !== 0 || !event.isPrimary) return;
    mesh.updateWorldMatrix(true, false);
    if (Math.abs(mesh.matrixWorld.determinant()) < 1e-12) return;
    event.preventDefault();
    event.stopPropagation();
    canvas.focus({ preventScroll: true });
    onStart();
    // Settle camera damping before measuring the drag plane and grab offset.
    setNavigation(false);
    const matrix = mesh.matrixWorld.clone().invert();
    const directions = capDirections(p, radial);
    const axis = handle === 'height' ? new THREE.Vector3(0, 1, 0)
      : handle.includes('Bevel') ? directions.bevel.negate() : directions.radius;
    const anchor = getCylinderHandlePositions(p, radial)[handle];
    const camera = getCamera();
    worldPoint.copy(anchor).applyMatrix4(mesh.matrixWorld).project(camera);
    const rect = canvas.getBoundingClientRect(), buttonRect = button.getBoundingClientRect();
    const screenX = rect.left + (worldPoint.x + 1) / 2 * rect.width;
    const screenY = rect.top + (1 - worldPoint.y) / 2 * rect.height;
    const offsetX = event.clientX - screenX, offsetY = event.clientY - screenY;
    const ray = cast(event, matrix, offsetX, offsetY);
    const normal = handle === 'sweep' ? new THREE.Vector3(0, 1, 0)
      : ray.direction.clone().addScaledVector(axis, -ray.direction.dot(axis));
    if (normal.lengthSq() < 1e-10) normal.set(0, 0, 1);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal.normalize(), anchor);
    const startPoint = ray.intersectPlane(plane, new THREE.Vector3());
    cameraPoint.copy(anchor).applyMatrix4(mesh.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
    const height = 2 / camera.projectionMatrix.elements[5] *
      (camera instanceof THREE.PerspectiveCamera ? Math.abs(cameraPoint.z) : 1);
    const worldAxisLength = axis.clone().applyMatrix3(new THREE.Matrix3().setFromMatrix4(mesh.matrixWorld)).length();
    drag = {
      id: event.pointerId, button, mesh, handle, initial: { ...p }, inverse: matrix, axis, radial: radial.clone(), plane,
      startPoint, startX: event.clientX, startY: event.clientY,
      offsetX, offsetY, buttonOffset: new THREE.Vector2(buttonRect.left + buttonRect.width / 2 - screenX,
        buttonRect.top + buttonRect.height / 2 - screenY),
      unitsPerPixel: height / Math.max(canvas.clientHeight * worldAxisLength, 1e-8),
      lastAngle: startPoint ? Math.atan2(startPoint.z, startPoint.x) : 0, sweepValue: p.sweep,
    };
    button.setPointerCapture(event.pointerId);
  }
  for (const [key, label, color] of definitions) {
    const leader = document.createElement('div');
    leader.style.cssText = `position:absolute;height:1px;background:${color};opacity:.5;transform-origin:0 50%;pointer-events:none`;
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.cylinderHandle = key;
    button.setAttribute('aria-label', `Cylinder ${label} handle`);
    button.title = `Drag to adjust ${label}${key.includes('Bevel') ? ' · Drag inward to increase'
      : key === 'facets' ? ' · Left/right, one facet per 8 pixels' : ''}`;
    button.style.cssText = 'position:absolute;width:26px;height:26px;padding:0;border:0;border-radius:50%;background:transparent;pointer-events:auto;transform:translate(-50%,-50%);display:grid;place-items:center;cursor:grab;touch-action:none';
    const dot = document.createElement('span');
    dot.style.cssText = `width:10px;height:10px;border:1px solid #181a1e;border-radius:50%;background:${color};box-shadow:0 0 0 1px #ffffff30;pointer-events:none`;
    button.append(dot);
    button.onpointerdown = event => begin(event, key, button);
    button.onlostpointercapture = () => { if (drag?.button === button) finish(true); };
    overlay.append(leader, button);
    buttons.set(key, button);
    leaders.set(key, leader);
  }
  window.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.id) return;
    event.preventDefault();
    event.stopPropagation();
    const current = drag;
    const hit = cast(event, current.inverse, current.offsetX, current.offsetY).intersectPlane(current.plane, point);
    let value: number;
    if (current.handle === 'facets') {
      value = current.initial.facets + Math.round((event.clientX - current.startX) / 8);
    } else if (current.handle === 'sweep') {
      if (hit && current.startPoint) {
        const angle = Math.atan2(hit.z, hit.x);
        current.sweepValue += THREE.MathUtils.radToDeg(Math.atan2(Math.sin(angle - current.lastAngle), Math.cos(angle - current.lastAngle)));
        current.lastAngle = angle;
        current.sweepValue = THREE.MathUtils.clamp(current.sweepValue, 1, 360);
        value = current.sweepValue;
      } else value = current.initial.sweep + (event.clientX - current.startX) * .75;
    } else {
      const delta = hit && current.startPoint ? point.clone().sub(current.startPoint).dot(current.axis)
        : (current.handle === 'height' ? current.startY - event.clientY : event.clientX - current.startX) * current.unitsPerPixel;
      value = current.initial[current.handle] + delta * (current.handle === 'height' ? 2 : 1);
    }
    onChange(current.mesh, { [current.handle]: value });
  }, { capture: true, passive: false });
  window.addEventListener('pointerup', event => {
    if (event.pointerId !== drag?.id) return;
    event.preventDefault(); event.stopPropagation(); finish(false);
  }, true);
  window.addEventListener('pointercancel', event => { if (event.pointerId === drag?.id) finish(true); }, true);
  window.addEventListener('blur', () => finish(true));
  window.addEventListener('keydown', event => {
    if (!drag) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (event.key === 'Escape') finish(true);
  }, true);
  return {
    get interacting() { return drag !== null; },
    cancel() { finish(true); },
    update() {
      const mesh = getSelected();
      if (drag && mesh !== drag.mesh) finish(true);
      const p = mesh && getParams(mesh);
      overlay.hidden = !mesh || !p || !isVisible();
      if (!mesh || !p || overlay.hidden) return;
      mesh.updateWorldMatrix(true, false);
      const camera = getCamera();
      camera.updateMatrixWorld();
      inverse.copy(mesh.matrixWorld).invert();
      // Project camera right into the local cap plane. Use camera up only if
      // that right axis points along the cylinder's height.
      radial.setFromMatrixColumn(camera.matrixWorld, 0).transformDirection(inverse).setY(0);
      if (radial.lengthSq() < 1e-8) radial.setFromMatrixColumn(camera.matrixWorld, 1).transformDirection(inverse).setY(0);
      radial.normalize();
      const positions = getCylinderHandlePositions(p, drag?.mesh === mesh ? drag.radial : radial);
      const canvasRect = canvas.getBoundingClientRect(), viewportRect = viewport.getBoundingClientRect();
      const placed: THREE.Vector2[] = [];
      for (const [key, button] of buttons) {
        worldPoint.copy(positions[key]).applyMatrix4(mesh.matrixWorld);
        cameraPoint.copy(worldPoint).applyMatrix4(camera.matrixWorldInverse);
        worldPoint.project(camera);
        button.hidden = (!drag || drag.button !== button) && (cameraPoint.z >= 0 || worldPoint.z < -1 || worldPoint.z > 1 ||
          (key === 'topBevel' && p.topRadius <= 0) || (key === 'bottomBevel' && p.bottomRadius <= 0));
        button.disabled = drag ? drag.button !== button : !canEdit();
        const anchor = new THREE.Vector2(
          canvasRect.left - viewportRect.left + (worldPoint.x + 1) / 2 * canvasRect.width,
          canvasRect.top - viewportRect.top + (1 - worldPoint.y) / 2 * canvasRect.height,
        );
        const screen = anchor.clone();
        // Narrow sweeps and end-on views can project distinct anchors to the
        // same pixel. A short leader preserves the anchor and a usable hit area.
        if (drag?.button === button) screen.add(drag.buttonOffset);
        else if (!button.hidden) {
          for (let attempt = 0; attempt < 12 && placed.some(other => other.distanceTo(screen) < 28); attempt++) screen.x -= 28;
        }
        if (!button.hidden) placed.push(screen);
        button.style.left = `${screen.x}px`;
        button.style.top = `${screen.y}px`;
        const leader = leaders.get(key)!;
        leader.hidden = button.hidden || screen.distanceTo(anchor) < 1;
        leader.style.left = `${anchor.x}px`;
        leader.style.top = `${anchor.y}px`;
        leader.style.width = `${screen.distanceTo(anchor)}px`;
        leader.style.transform = `rotate(${Math.atan2(screen.y - anchor.y, screen.x - anchor.x)}rad)`;
      }
    },
  };
}
