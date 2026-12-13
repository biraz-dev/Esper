import * as THREE from 'three';

// Nulls have an empty mesh so they reuse selection, history, and hierarchy code.
// The plus is a display helper; its size never enters the object's transform.
const displayGeometry = new THREE.BufferGeometry().setFromPoints([
  new THREE.Vector3(-0.5, 0, 0), new THREE.Vector3(0.5, 0, 0),
  new THREE.Vector3(0, -0.5, 0), new THREE.Vector3(0, 0.5, 0),
  new THREE.Vector3(0, 0, -0.5), new THREE.Vector3(0, 0, 0.5),
]);
// A Panel cut (sdf-scope.ts): its plane, the local XZ square, with the plus
// and a tick toward the side above (+Y), where the sockets go.
const panelGeometry = new THREE.BufferGeometry().setFromPoints([
  ...[[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]].flatMap(([x, z], i, corners) => {
    const [nx, nz] = corners[(i + 1) % 4];
    return [new THREE.Vector3(x, 0, z), new THREE.Vector3(nx, 0, nz)];
  }),
  new THREE.Vector3(-0.15, 0, 0), new THREE.Vector3(0.15, 0, 0),
  new THREE.Vector3(0, 0, -0.15), new THREE.Vector3(0, 0, 0.15),
  new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0.12, 0),
]);
// Plain, selected, active, then a null set to Subtract or Intersect (an
// assembly, see sdf-scope.ts), in its cutters' guide colors, then a Panel cut.
const displayMaterials = [0xb9c4d4, 0xf0783e, 0xffc675, 0xd58b83, 0x82abc9, 0xd9a35f].map(color => new THREE.LineBasicMaterial({
  color, depthTest: false, depthWrite: false, toneMapped: false,
}));

export function isLocator(object: THREE.Object3D): boolean { return object.userData.kind === 'null'; }

export function createLocatorGeometry(): THREE.BufferGeometry {
  return new THREE.BufferGeometry()
    .setAttribute('position', new THREE.Float32BufferAttribute([], 3))
    .setAttribute('normal', new THREE.Float32BufferAttribute([], 3));
}

function displayOf(object: THREE.Mesh): THREE.LineSegments | undefined {
  return object.children.find(child => child.userData.locatorDisplay) as THREE.LineSegments | undefined;
}

export function getLocatorDisplayScale(object: THREE.Mesh): THREE.Vector3 {
  return new THREE.Vector3().fromArray(object.userData.displayScale ?? [1, 1, 1]);
}

export function setLocatorDisplayScale(object: THREE.Mesh, scale: THREE.Vector3): void {
  // (In millimetres: a null's cross from a quarter of a millimetre to 2.5 m, a mood board's frame with it.)
  const value = scale.clone().clampScalar(0.25, 2500);
  object.userData.displayScale = value.toArray();
  displayOf(object)?.scale.copy(value);
}

export function colorLocator(object: THREE.Mesh, selected: boolean, active = false): void {
  const display = displayOf(object);
  const operation = object.userData.sdf?.operation;
  if (!display) return;
  display.geometry = operation === 'panel' ? panelGeometry : displayGeometry;
  display.material = displayMaterials[active ? 2 : selected ? 1 : operation === 'subtract' ? 3 : operation === 'intersect' ? 4 : operation === 'panel' ? 5 : 0];
  // A mood board's frame (image-boards.ts), lit as its null's cross would be.
  const frame = object.getObjectByName('Board frame') as THREE.LineLoop | undefined;
  if (frame) frame.material = displayMaterials[active ? 2 : selected ? 1 : 0];
}

export function setupLocator(object: THREE.Mesh, canvas?: HTMLCanvasElement): void {
  if (!isLocator(object) || displayOf(object)) return;
  const display = new THREE.LineSegments(displayGeometry, displayMaterials[0]);
  display.name = 'Null display';
  display.userData.locatorDisplay = true;
  display.renderOrder = 3;
  object.add(display);
  setLocatorDisplayScale(object, getLocatorDisplayScale(object));
  colorLocator(object, false);

  const a = new THREE.Vector3(), b = new THREE.Vector3();
  const onRay = new THREE.Vector3(), onLine = new THREE.Vector3();
  const cameraPoint = new THREE.Vector3();
  // Pick the visible strokes with a seven-pixel tolerance, even when zoomed.
  object.raycast = (raycaster, intersections) => {
    display.updateWorldMatrix(true, false);
    const camera = raycaster.camera;
    if (!camera) return;
    cameraPoint.setFromMatrixPosition(object.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
    if (cameraPoint.z >= 0) return;
    const height = 2 / camera.projectionMatrix.elements[5] *
      (camera instanceof THREE.PerspectiveCamera ? Math.abs(cameraPoint.z) : 1);
    const tolerance = height * 7 / Math.max(canvas?.clientHeight ?? 800, 1);
    const positions = display.geometry.getAttribute('position');
    for (let i = 0; i < positions.count; i += 2) {
      a.fromBufferAttribute(positions, i).applyMatrix4(display.matrixWorld);
      b.fromBufferAttribute(positions, i + 1).applyMatrix4(display.matrixWorld);
      if (raycaster.ray.distanceSqToSegment(a, b, onRay, onLine) > tolerance * tolerance) continue;
      const distance = raycaster.ray.origin.distanceTo(onRay);
      if (distance >= raycaster.near && distance <= raycaster.far) {
        intersections.push({ distance, point: onLine.clone(), object });
      }
    }
  };
}
