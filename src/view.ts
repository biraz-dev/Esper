import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { attachTurning, axisView, storedTumble, storeTumble, POLE } from './tumble';

/** The world box framing takes in: each extent, and each object shown with what is shown within it. */
export function framedBox(objects: (THREE.Object3D | THREE.Box3)[]): THREE.Box3 {
  const box = new THREE.Box3(), part = new THREE.Box3();
  // As Box3.expandByObject, but a hidden child (a cutter's guide while it is not selected) and what is within it take no part.
  const expand = (node: THREE.Object3D) => {
    node.updateWorldMatrix(false, false);
    const geometry = (node as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
    if (geometry === undefined) return;
    const own = node as THREE.Object3D & { boundingBox?: THREE.Box3 | null; computeBoundingBox?: () => void };
    if (own.boundingBox !== undefined) {
      if (own.boundingBox === null) own.computeBoundingBox!();
      part.copy(own.boundingBox!);
    } else {
      if (geometry.boundingBox === null) geometry.computeBoundingBox();
      part.copy(geometry.boundingBox!);
    }
    box.union(part.applyMatrix4(node.matrixWorld));
  };
  for (const object of objects) if (object instanceof THREE.Box3) box.union(object); else if (object.visible) object.traverseVisible(expand);
  // Nothing shown has a size (a cutter alone, its guide hidden with Guides off): frame what is there, as before.
  if (box.isEmpty()) for (const object of objects) if (!(object instanceof THREE.Box3) && object.visible) box.expandByObject(object);
  return box;
}

// Both projections support orbit, pan, and zoom; axis views are snap presets.
export function createView(viewport: HTMLElement, canvas: HTMLCanvasElement, onSnap: (direction: THREE.Vector3 | null) => void) {
  let invalidate = () => {};
  // (In millimetres, as Esper is: Settings' clipping is set at once, settings-math.ts.)
  const perspective = new THREE.PerspectiveCamera(45, 1, 0.25, 50000);
  perspective.setFocalLength(35);
  const orthographic = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.25, 50000);
  let camera: THREE.PerspectiveCamera | THREE.OrthographicCamera = perspective;
  let aspect = 1;
  let halfHeight = 75;
  let snappedRotation: THREE.Quaternion | null = null;
  let navigationEnabled = true;
  // How to move the view, said in the footer after a press on the cube, the lens or Reset view: not while a tool
  // is out, whose own line stays (a cut tool holds the view's navigation off; with a pen, On surface or the
  // workplane out, a press on the view is the tool's: `toolOut`, from main.ts).
  let toolOut = () => false;
  function sayNavigation(text: string) {
    if (navigationEnabled && !toolOut()) document.querySelector('#status')!.textContent = text;
  }
  // How drags turn the view (tumble.ts): as a turntable, or freely (an option, Settings); with Shift, into the axis views.
  let tumbling = storedTumble(), detachTurning = () => {};
  let clipNear = .25, clipFar = 50000;
  function minimumDistance() {
    return Math.min((clipNear + clipFar) / 2, Math.max(clipNear * 1.01, Math.min(7.5, clipFar / 10)));
  }
  const lens = document.querySelector<HTMLButtonElement>('#lens')!;
  lens.disabled = false;
  lens.onclick = () => {
    if (camera === perspective) snap(new THREE.Vector3(1, 1, 1).normalize(), 'Isometric');
    else toPerspective();
  };

  function updateLens(isometric: boolean, name = 'Isometric') {
    lens.textContent = isometric ? name : 'Perspective · 35 mm';
    lens.setAttribute('aria-pressed', String(isometric));
  }

  // A drag that ends in an axis view, in the orthographic camera, is that view: named, and told to the page.
  function turnedInto(direction: THREE.Vector3) {
    const axis = axes.find(axis => axis.direction.equals(direction));
    if (camera !== orthographic || !axis) return;
    snappedRotation = camera.quaternion.clone();
    label.textContent = `${axis.name} · Ortho`; updateLens(true, 'Orthographic');
    for (const other of axes) other.button.setAttribute('aria-pressed', String(other === axis));
    onSnap(direction.clone());
  }

  function makeControls() {
    const controls = new OrbitControls(camera, canvas);
    controls.enabled = navigationEnabled;
    // Direct control: the view moves exactly with the pointer and stops when
    // it stops, with no inertia to wait out.
    controls.enableDamping = false;
    // The controls pan and zoom; turning is tumble.ts's (with what holds the controls back holding it back alike).
    controls.enableRotate = false;
    detachTurning();
    detachTurning = attachTurning(canvas, {
      free: () => tumbling, enabled: () => navigationEnabled && controls.enabled, camera: () => camera, target: () => controls.target,
      after: () => controls.update(), holdsPan: held => { controls.enablePan = !held; },
      onSnap: turnedInto, overControls: true,
    });
    controls.minDistance = minimumDistance();
    controls.maxDistance = Math.max(controls.minDistance, clipFar * .9);
    controls.minZoom = 0.1;
    controls.maxZoom = 30;
    controls.addEventListener('change', () => {
      invalidate();
      if (camera === orthographic && snappedRotation && camera.quaternion.angleTo(snappedRotation) > 1e-5) {
        snappedRotation = null;
        label.textContent = 'Orthographic';
        updateLens(true, 'Orthographic');
        for (const axis of axes) axis.button.setAttribute('aria-pressed', 'false');
        onSnap(null);
      }
    });
    return controls;
  }
  let controls = makeControls();

  // The view cube: a small cube that turns as the view does. A face is a
  // view (the face already taken gives the one opposite); head-on, arrows
  // beside it turn to the faces round the corner; a drag on it turns the view.
  const widget = document.createElement('div');
  widget.className = 'view-gizmo';
  widget.id = 'view-cube';
  widget.setAttribute('role', 'group');
  widget.setAttribute('aria-label', 'Orthographic views');
  const stage = document.createElement('div'), cube = document.createElement('div');
  stage.className = 'view-cube-stage'; cube.className = 'view-cube-body';
  stage.append(cube); widget.append(stage);
  const label = document.createElement('span');
  label.className = 'view-label';
  label.textContent = 'Perspective';
  widget.append(label);
  viewport.append(widget);

  // (`turn`: where the face sits on the cube, in the page's axes: Y down.)
  const axes = [
    { name: 'Right', direction: new THREE.Vector3(1, 0, 0), color: '#df7474', turn: 'rotateY(90deg)' },
    { name: 'Left', direction: new THREE.Vector3(-1, 0, 0), color: '#df7474', turn: 'rotateY(-90deg)' },
    { name: 'Top', direction: new THREE.Vector3(0, 1, 0), color: '#91c878', turn: 'rotateX(90deg)' },
    { name: 'Bottom', direction: new THREE.Vector3(0, -1, 0), color: '#91c878', turn: 'rotateX(-90deg)' },
    { name: 'Front', direction: new THREE.Vector3(0, 0, 1), color: '#82aef0', turn: '' },
    { name: 'Back', direction: new THREE.Vector3(0, 0, -1), color: '#82aef0', turn: 'rotateY(180deg)' },
  ].map(axis => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = axis.name;
    button.title = `${axis.name} orthographic view`;
    button.setAttribute('aria-label', `${axis.name} view`);
    button.setAttribute('aria-pressed', 'false');
    button.style.setProperty('--axis-color', axis.color);
    button.style.transform = `${axis.turn} translateZ(var(--view-cube-half))`;
    cube.append(button);
    return { ...axis, button };
  });
  axes.forEach((axis, index) => {
    // A press on the face the view already has gives the opposite one (a
    // command or a key asking for a view, a click made by the page, never flips).
    axis.button.onclick = event => {
      const flip = event.isTrusted && axis.button.getAttribute('aria-pressed') === 'true' ? axes[index ^ 1] : axis;
      snap(flip.direction, flip.name, flip.button);
    };
  });
  // Head-on only one face shows: an arrow each side turns to the face round that corner.
  for (const [side, glyph, x, y] of [['left', '◂', -1, 0], ['right', '▸', 1, 0], ['up', '▴', 0, 1], ['down', '▾', 0, -1]] as const) {
    const button = document.createElement('button');
    button.type = 'button'; button.className = `view-cube-turn view-cube-turn-${side}`; button.textContent = glyph;
    button.setAttribute('aria-label', `Turn ${side}`); button.title = `The view round the corner, ${side}`;
    button.onclick = () => {
      const toward = (axis: typeof axes[number]) => { projected.copy(axis.direction).applyQuaternion(inverse.copy(camera.quaternion).invert()); return projected.x * x + projected.y * y; };
      const next = axes.reduce((best, axis) => toward(axis) > toward(best) ? axis : best);
      snap(next.direction, next.name, next.button);
    };
    widget.append(button);
  }
  // A drag on the cube turns the view as one on the canvas does (half the cube's stage a quarter turn).
  let cubeDragged = false;
  stage.addEventListener('pointerdown', () => { cubeDragged = false; }, true);
  stage.addEventListener('click', event => { if (cubeDragged) { cubeDragged = false; event.preventDefault(); event.stopPropagation(); } }, true);
  attachTurning(stage, {
    free: () => tumbling, enabled: () => navigationEnabled && controls.enabled, camera: () => camera, target: () => controls.target,
    after: () => controls.update(), onSnap: turnedInto, height: () => 240, slack: 4,
    onStart: event => { cubeDragged = true; stage.setPointerCapture(event.pointerId); },
  });

  function resize(nextAspect: number) {
    aspect = nextAspect;
    perspective.aspect = aspect;
    // Three.js uses a 35 mm film gauge. Recompute FOV for the viewport aspect.
    perspective.setFocalLength(35);
    orthographic.left = -halfHeight * aspect;
    orthographic.right = halfHeight * aspect;
    orthographic.top = halfHeight;
    orthographic.bottom = -halfHeight;
    orthographic.updateProjectionMatrix();
    invalidate();
  }

  function snap(direction: THREE.Vector3, name: string, button?: HTMLButtonElement) {
    snappedRotation = null;
    const target = controls.target.clone();
    const distance = camera.position.distanceTo(target);
    // Match the current apparent size instead of jumping in or out on a snap.
    halfHeight = camera === perspective
      ? distance * Math.tan(THREE.MathUtils.degToRad(perspective.fov / 2)) / perspective.zoom
      : halfHeight / orthographic.zoom;
    controls.dispose();
    camera = orthographic;
    camera.zoom = 1;
    camera.up.set(0, 1, 0);
    // Straight down or up, a turntable has no heading. The view stands a
    // hair toward the front instead (tumble.ts POLE: nothing to the eye), so
    // it has one (the back up the screen from above, the front from below),
    // and a drag from there turns about the world's upright as from anywhere
    // else. (Its upright used to become the Z axis here, and a drag after
    // the top view rolled the form onto its side.)
    const from = Math.abs(direction.y) === 1 ? new THREE.Vector3(0, direction.y * Math.cos(POLE), Math.sin(POLE)) : direction;
    camera.position.copy(target).addScaledVector(from, distance);
    camera.lookAt(target);
    controls = makeControls();
    controls.target.copy(target);
    controls.update();
    resize(aspect);
    snappedRotation = camera.quaternion.clone();
    label.textContent = `${name} · Ortho`;
    updateLens(true, name === 'Isometric' ? 'Isometric' : 'Orthographic');
    onSnap(direction);
    sayNavigation('Orthographic · Drag to orbit · Shift snaps to a view · Right-drag to pan · Scroll to zoom · Right-click or hold X for the menu');
    for (const axis of axes) axis.button.setAttribute('aria-pressed', String(axis.button === button));
  }

  function toPerspective() {
    snappedRotation = null;
    const target = controls.target.clone();
    const direction = camera.position.clone().sub(target).normalize();
    const up = camera.up.clone();
    const height = halfHeight / orthographic.zoom;
    controls.dispose();
    camera = perspective;
    camera.zoom = 1;
    const distance = height / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    camera.position.copy(target).addScaledVector(direction, distance);
    camera.up.copy(up);
    controls = makeControls();
    controls.target.copy(target);
    controls.update();
    label.textContent = 'Perspective';
    updateLens(false);
    onSnap(null);
    for (const axis of axes) axis.button.setAttribute('aria-pressed', 'false');
    sayNavigation('Drag to orbit · Shift snaps to a view · Right-drag to pan · Scroll to zoom · Right-click or hold X for the menu');
  }

  function reset() {
    snappedRotation = null;
    const wasOrthographic = camera === orthographic;
    controls.dispose();
    camera = perspective;
    // (141 mm from the middle: a new 50 mm ball fills as much of the view as it always has.)
    camera.position.set(100, 75, 125);
    camera.up.set(0, 1, 0);
    controls = makeControls();
    controls.update();
    label.textContent = 'Perspective';
    updateLens(false);
    onSnap(null);
    if (wasOrthographic) {
      sayNavigation('Drag to orbit · Shift snaps to a view · Right-drag to pan · Scroll to zoom · Right-click or hold X for the menu');
    }
    for (const axis of axes) axis.button.setAttribute('aria-pressed', 'false');
  }
  reset();

  const inverse = new THREE.Quaternion();
  const projected = new THREE.Vector3();
  const widgetRotation = new THREE.Quaternion(0, 0, 0, 0);
  const turned = new THREE.Matrix4(); let widgetFlat: boolean | null = null;
  // The camera pose at the last frame: whether it moved since is what a frame
  // needs to know (the controls apply input in their own event handlers).
  const lastPose = { camera: camera as THREE.Camera, position: camera.position.clone(), quaternion: camera.quaternion.clone(), zoom: camera.zoom };
  function update() {
    const changed = camera !== lastPose.camera || !camera.position.equals(lastPose.position) ||
      !camera.quaternion.equals(lastPose.quaternion) || camera.zoom !== lastPose.zoom;
    if (changed) {
      lastPose.camera = camera; lastPose.position.copy(camera.position);
      lastPose.quaternion.copy(camera.quaternion); lastPose.zoom = camera.zoom;
    }
    if (widgetRotation.equals(camera.quaternion) && widgetFlat === (camera === orthographic)) return changed;
    widgetRotation.copy(camera.quaternion); widgetFlat = camera === orthographic;
    // The world's axes as the view sees them, in the page's (Y down): flip Y going in and coming out.
    const e = turned.makeRotationFromQuaternion(inverse.copy(camera.quaternion).invert()).elements;
    const flip = [1, -1, 1], values: string[] = [];
    for (let column = 0; column < 4; column++) for (let row = 0; row < 4; row++)
      values.push(column < 3 && row < 3 ? (flip[row] * flip[column] * e[column * 4 + row]).toFixed(5) : column === row ? '1' : '0');
    cube.style.transform = `matrix3d(${values.join(',')})`;
    // Head-on (a face square to the eye): the arrows show. Drawn without perspective as the view is.
    widget.classList.toggle('head-on', axes.some(axis => projected.copy(axis.direction).applyQuaternion(inverse).z > .995));
    widget.classList.toggle('flat', widgetFlat);
    return changed;
  }
  function setNavigationEnabled(enabled: boolean) {
    navigationEnabled = enabled;
    controls.enabled = enabled;
  }
  /** Frames `objects`, each an object (where visible) or an extent. */
  function frameObjects(objects: (THREE.Object3D | THREE.Box3)[]) {
    const box = framedBox(objects);
    // (Nothing to frame; or a view with no width, as between two docks in a narrow window, where nothing fits:
    // the camera would be sent to infinity and stay lost once the window is widened again.)
    if (box.isEmpty() || !(aspect > 0)) return;
    const bounds = box.getBoundingSphere(new THREE.Sphere());
    const direction = camera.position.clone().sub(controls.target).normalize();
    const vertical = THREE.MathUtils.degToRad(perspective.fov / 2);
    const angle = Math.min(vertical, Math.atan(Math.tan(vertical) * aspect));
    const distance = bounds.radius / Math.sin(angle) * 1.15;
    camera.position.copy(bounds.center).addScaledVector(direction, distance);
    controls.target.copy(bounds.center);
    if (camera === orthographic) {
      halfHeight = bounds.radius * 1.15 / Math.min(aspect, 1);
      camera.zoom = 1;
    }
    controls.update();
    resize(aspect);
  }
  function setClipping(near: number, far: number) {
    if (!Number.isFinite(near) || !Number.isFinite(far) || near <= 0 || far <= near) return;
    clipNear = near; clipFar = far;
    for (const projection of [perspective, orthographic]) {
      projection.near = near; projection.far = far; projection.updateProjectionMatrix();
    }
    controls.minDistance = minimumDistance();
    controls.maxDistance = Math.max(controls.minDistance, far * .9);
    // A camera the new limits leave outside them (nearer than near, or past far: nothing showed until the next
    // scroll) is brought within them at once, as that scroll would bring it. One within them stays exactly where it is.
    const distance = camera.position.distanceTo(controls.target);
    if (distance < controls.minDistance || distance > controls.maxDistance) controls.update();
    invalidate();
  }
  /** Free tumble on or off (remembered). Off, the view stands upright again, as the turntable turns it. */
  function setTumble(on: boolean) {
    if (on === tumbling) return;
    tumbling = on; storeTumble(on);
    if (!on && (camera.up.x !== 0 || camera.up.y !== 1 || camera.up.z !== 0)) {
      camera.up.set(0, 1, 0);
      // An axis view Shift took with free tumble (on its side or upside down) stays that view, upright as the
      // turntable's Shift takes it (tumble.ts axisView: a top or bottom view a hair off its pole, headed as the
      // screen was). It used to keep its tilt, and the turntable then turned the form on its side.
      const square = snappedRotation ? axisView(camera, controls.target, false) : null;
      if (square) {
        camera.position.copy(controls.target).add(square.offset); camera.up.copy(square.up); camera.lookAt(controls.target);
        snappedRotation = camera.quaternion.clone();
      }
      controls.update();
    }
    invalidate();
  }
  return { get camera() { return camera; }, /** Where the view looks (its orbit target). */ get target() { return controls.target; },
    get tumble() { return tumbling; }, setTumble,
    resize, update, reset, setNavigationEnabled, frameObjects, setClipping,
    /** Looks at a point from a direction with no perspective, as the view cube's faces do, under a name of its
     * own (Matrix's "Look along pull": the view stands where the piece is drawn off to). */
    lookFrom(direction: THREE.Vector3, name: string, target?: THREE.Vector3) {
      if (target) controls.target.copy(target);
      const from = direction.clone().normalize();
      // (Straight up or down is the top or bottom view: snap() gives it a heading.)
      if (Math.abs(from.y) > .99999) from.set(0, Math.sign(from.y), 0);
      snap(from, name);
    },
    setInvalidate(callback: () => void) { invalidate = callback; invalidate(); },
    /** Whether a tool that is out has the footer: a press on the cube, the lens or Reset view then leaves its line. */
    setToolOut(out: () => boolean) { toolOut = out; } };
}
