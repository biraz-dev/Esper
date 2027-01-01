import * as THREE from 'three';
import { DEFAULT_LATTICE_DIVISIONS, latticeAxisSize, latticeRestPoint, type LatticeDivisions } from './modifier-math';
import { refitLattice } from './geometry-core';
import { sampleCurve, type CurveData } from './curve-geometry';
import { DEFAULT_RADIAL } from './radial';
import { parentOf, withDescendants } from './hierarchy';

/** A lattice's control point displacements (three a point, z fastest, then
 * y, then x), what it bends (null: its siblings) and its points along x, y
 * and z (absent: 3x3x3). `resized`: the bend last made by hand, which a new
 * size is fitted from while `fitted` still holds (no point moved since). */
export type LatticeData = { offsets: number[]; targets: string[] | null; divisions?: LatticeDivisions;
  resized?: { divisions: LatticeDivisions; offsets: number[]; fitted: number[] } };
export function isModifier(object: THREE.Object3D) {
  return object.userData.kind === 'lattice' || object.userData.kind === 'symmetry' || object.userData.kind === 'radial' || object.userData.kind === 'field' || object.userData.kind === 'scatter' || isCurve(object);
}
export function isCurve(object: THREE.Object3D) { return object.userData.kind === 'curve' || object.userData.kind === 'circle'; }
export function latticeData(object: THREE.Object3D): LatticeData {
  return object.userData.lattice as LatticeData;
}
export function latticeDivisions(object: THREE.Object3D): Readonly<LatticeDivisions> {
  return latticeData(object).divisions ?? DEFAULT_LATTICE_DIVISIONS;
}
/** How many control points a lattice has. */
export function latticeCount(object: THREE.Object3D) {
  const [x, y, z] = latticeDivisions(object);
  return x * y * z;
}
const sameNumbers = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((value, i) => value === b[i]);
/**
 * Gives a lattice `to` points along x, y and z (each as typed: whole, 1 to 6,
 * 0 counting as 1) and keeps its bend: exactly when the new points can hold
 * it (from 1, 2 or 3 to any number, 4 to 6: the new pieces split the old),
 * else as closely as they can (least squares, rust/src/deform.rs
 * lattice_refit). Every size is fitted
 * from the bend last made by hand, so trying sizes (5, then 3, then 5) loses
 * nothing until a point moves. Returns whether the size changed.
 */
export function resizeLattice(object: THREE.Object3D, to: readonly number[]) {
  const data = latticeData(object), from = latticeDivisions(object);
  const size = to.map(latticeAxisSize) as LatticeDivisions;
  if (sameNumbers(from, size)) return false;
  const kept = data.resized && sameNumbers(data.resized.fitted, data.offsets) ? data.resized : null;
  const source = kept ? { divisions: kept.divisions, offsets: kept.offsets } : { divisions: [...from] as LatticeDivisions, offsets: [...data.offsets] };
  const offsets = sameNumbers(source.divisions, size) ? [...source.offsets]
    : source.offsets.some(value => value !== 0) ? refitLattice(source.divisions, source.offsets, size)
    : Array(size[0] * size[1] * size[2] * 3).fill(0);
  data.offsets = offsets;
  if (sameNumbers(size, DEFAULT_LATTICE_DIVISIONS)) delete data.divisions; else data.divisions = size;
  // Back at the hand-made size, the bend is its own source again.
  if (sameNumbers(source.divisions, size)) delete data.resized;
  else data.resized = { ...source, fitted: [...offsets] };
  return true;
}
export function latticePoint(object: THREE.Object3D, index: number) {
  return latticeRestPoint(index, latticeDivisions(object)).add(new THREE.Vector3().fromArray(latticeData(object).offsets, index * 3));
}

/** What a lattice or a Field is set to bend, each with all beneath it: its parent, or those it names among its
 * parent and its siblings. */
export function bendTargets(modifier: THREE.Mesh, objects: THREE.Mesh[]): THREE.Mesh[] {
  const bindings: string[] | null = modifier.userData.kind === 'lattice'
    ? latticeData(modifier).targets : modifier.userData.fieldTargets ?? null;
  const parent = parentOf(modifier, objects);
  return bindings === null ? parent ? [parent] : [] : objects.filter(object => bindings.includes(object.uuid)
    && (parent === object || parentOf(object, objects) === parent));
}

/** All that a lattice or a Field bends: what it is set to bend, each with all beneath it, but for what was drawn on that
 * form since. A cut drawn on the screen lies where it is drawn, and a shape drawn on the surface stands there
 * (main-tools.ts, both), on the form as it is bent by then. So what bends the form already does not bend them, nor what
 * stands beneath them (`unbentBy`: the ids of those that do not). A Field or lattice that comes later bends all of it. */
export function bentBy(modifier: THREE.Mesh, objects: THREE.Mesh[]): Set<THREE.Mesh> {
  const bent = new Set(withDescendants(bendTargets(modifier, objects), objects));
  const cut = objects.filter(object => bent.has(object) && (object.userData.unbentBy as string[] | undefined)?.includes(modifier.uuid));
  if (cut.length) for (const object of withDescendants(cut, objects)) bent.delete(object);
  return bent;
}

const colors = [0x829aaa, 0xf0783e, 0xffc675].map(color => new THREE.LineBasicMaterial({
  color, transparent: true, opacity: .8, depthTest: false, depthWrite: false, toneMapped: false,
}));
function displayOf(object: THREE.Object3D) {
  return object.children.find(child => child.userData.modifierDisplay) as THREE.LineSegments | undefined;
}
export function colorModifier(object: THREE.Object3D, selected: boolean, active = false) {
  const display = displayOf(object);
  if (display) display.material = colors[active ? 2 : selected ? 1 : 0];
}
export function updateModifierDisplay(object: THREE.Mesh) {
  const display = displayOf(object);
  if (!display) return;
  if (object.userData.kind === 'field') {
    const radius = object.userData.field?.radius ?? 1.25, vertices: number[] = [];
    for (let axis = 0; axis < 3; axis++) for (let i = 0; i < 64; i++) for (const a of [i * Math.PI / 32, (i + 1) * Math.PI / 32]) {
      const point = new THREE.Vector3(); point.setComponent((axis + 1) % 3, Math.cos(a) * radius); point.setComponent((axis + 2) % 3, Math.sin(a) * radius);
      vertices.push(...point.toArray());
    }
    for (let axis = 0; axis < 3; axis++) for (const value of [-3.75, 3.75]) { const point = new THREE.Vector3(); point.setComponent(axis, value); vertices.push(...point.toArray()); }
    display.geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3)); display.geometry.computeBoundingSphere(); return;
  }
  if (object.userData.kind === 'scatter') {
    // Its up arrow and, when it limits the area covered, that radius.
    // (In millimetres: 15 mm tall.)
    const r = object.userData.scatter?.radius ?? 0, vertices: number[] = [0, 0, 0, 0, 15, 0, 0, 15, 0, 2.5, 11.25, 0, 0, 15, 0, -2.5, 11.25, 0,
      -6.25, 0, 0, 6.25, 0, 0, 0, 0, -6.25, 0, 0, 6.25];
    if (r > 0) for (let i = 0; i < 64; i++) for (const angle of [i * Math.PI / 32, (i + 1) * Math.PI / 32]) vertices.push(Math.cos(angle) * r, 0, Math.sin(angle) * r);
    display.geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
    display.geometry.computeBoundingSphere(); return;
  }
  if (object.userData.kind === 'radial') {
    const r = object.userData.radial?.radius ?? DEFAULT_RADIAL.radius;
    const vertices: number[] = [];
    for (let i = 0; i < 64; i++) for (const angle of [i * Math.PI / 32, (i + 1) * Math.PI / 32]) vertices.push(Math.cos(angle) * r, 0, Math.sin(angle) * r);
    vertices.push(0, -12.5, 0, 0, 12.5, 0);
    display.geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
    display.geometry.computeBoundingSphere(); return;
  }
  if (isCurve(object)) {
    const samples = sampleCurve(object.userData.curve as CurveData, 97);
    const vertices = samples.flatMap((sample, i) => i ? [...samples[i - 1].position.toArray(), ...sample.position.toArray()] : []);
    if ((object.userData.curve as CurveData).closed && samples.length) vertices.push(...samples[samples.length - 1].position.toArray(), ...samples[0].position.toArray());
    display.geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
    display.geometry.computeBoundingSphere();
    return;
  }
  if (object.userData.kind !== 'lattice') return;
  // The control net: each point joined to its neighbours along x, y and z.
  // A lone point (1x1x1) shows as a small cross, so it can still be seen and picked.
  const [nx, ny, nz] = latticeDivisions(object), count = nx * ny * nz, strides = [ny * nz, nz, 1], sizes = [nx, ny, nz];
  const segments = sizes.reduce((sum, size, axis) => sum + (size - 1) * count / size, 0) || 3;
  let positions = display.geometry.getAttribute('position') as THREE.BufferAttribute;
  if (positions.count !== segments * 2) {
    display.geometry.setAttribute('position', positions = new THREE.Float32BufferAttribute(new Float32Array(segments * 6), 3));
  }
  let vertex = 0;
  if (count === 1) {
    const point = latticePoint(object, 0);
    for (let axis = 0; axis < 3; axis++) for (const side of [-.08, .08]) {
      const end = point.clone(); end.setComponent(axis, end.getComponent(axis) + side);
      positions.setXYZ(vertex++, end.x, end.y, end.z);
    }
  } else for (let axis = 0; axis < 3; axis++) for (let i = 0; i < count; i++) {
    const stride = strides[axis];
    if (Math.floor(i / stride) % sizes[axis] === sizes[axis] - 1) continue;
    for (const index of [i, i + stride]) {
      const point = latticePoint(object, index);
      positions.setXYZ(vertex++, point.x, point.y, point.z);
    }
  }
  positions.needsUpdate = true;
  display.geometry.computeBoundingSphere();
}
export function setupModifier(object: THREE.Mesh, canvas?: HTMLCanvasElement) {
  if (!isModifier(object) || displayOf(object)) return;
  const geometry = new THREE.BufferGeometry();
  if (isCurve(object) || object.userData.kind === 'radial' || object.userData.kind === 'field' || object.userData.kind === 'scatter') geometry.setAttribute('position', new THREE.Float32BufferAttribute([], 3));
  else if (object.userData.kind === 'lattice') geometry.setAttribute('position', new THREE.Float32BufferAttribute([], 3));
  else {
    const s = object.userData.symmetrySize ?? 1;
    geometry.setFromPoints([
      new THREE.Vector3(0, -s, -s), new THREE.Vector3(0, s, -s),
      new THREE.Vector3(0, s, -s), new THREE.Vector3(0, s, s),
      new THREE.Vector3(0, s, s), new THREE.Vector3(0, -s, s),
      new THREE.Vector3(0, -s, s), new THREE.Vector3(0, -s, -s),
      new THREE.Vector3(0, -s, 0), new THREE.Vector3(0, s, 0),
      new THREE.Vector3(0, 0, -s), new THREE.Vector3(0, 0, s),
      new THREE.Vector3(-s * .25, 0, 0), new THREE.Vector3(s * .25, 0, 0),
    ]);
  }
  const display = new THREE.LineSegments(geometry, colors[0]);
  display.userData.modifierDisplay = true;
  display.renderOrder = 3;
  object.add(display);
  updateModifierDisplay(object);
  // Pick only lattice/plane strokes, with the same screen tolerance as nulls.
  const a = new THREE.Vector3(), b = new THREE.Vector3(), onRay = new THREE.Vector3(), onLine = new THREE.Vector3();
  object.raycast = (raycaster, hits) => {
    const camera = raycaster.camera;
    if (!camera) return;
    display.updateWorldMatrix(true, false);
    const z = new THREE.Vector3().setFromMatrixPosition(object.matrixWorld).applyMatrix4(camera.matrixWorldInverse).z;
    if (z >= 0) return;
    const height = 2 / camera.projectionMatrix.elements[5] * (camera instanceof THREE.PerspectiveCamera ? -z : 1);
    const tolerance = height * 7 / Math.max(canvas?.clientHeight ?? 800, 1);
    const positions = geometry.getAttribute('position');
    for (let i = 0; i < positions.count; i += 2) {
      a.fromBufferAttribute(positions, i).applyMatrix4(display.matrixWorld);
      b.fromBufferAttribute(positions, i + 1).applyMatrix4(display.matrixWorld);
      if (raycaster.ray.distanceSqToSegment(a, b, onRay, onLine) > tolerance ** 2) continue;
      const distance = raycaster.ray.origin.distanceTo(onRay);
      if (distance >= raycaster.near && distance <= raycaster.far) hits.push({ distance, point: onLine.clone(), object });
    }
  };
}

export function disposeModifierDisplay(object: THREE.Object3D) { displayOf(object)?.geometry.dispose(); }
