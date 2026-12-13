import * as THREE from 'three';
import { arrayCost, arrayGeometry, ARRAY_VERTEX_LIMIT } from './array-geometry';

export type CurvePoint = { position: number[]; in: number[]; out: number[] };
export type CurveData = {
  points: CurvePoint[];
  closed: boolean;
  copies: number;
  // Keep untouched circles analytic. Editing a knot/handle removes this field.
  circle?: number;
};
export type CurveFrame = { position: THREE.Vector3; tangent: THREE.Vector3; quaternion: THREE.Quaternion };
export const DEFAULT_CURVE_COPIES = 8;
// Bound derived CPU/GPU buffers, including stacked child-curve duplicators.
// An operation above the budget leaves its input intact rather than crashing
// the render loop or silently changing the requested number of copies.
export const CURVE_VERTEX_LIMIT = ARRAY_VERTEX_LIMIT;

function copyCount(data: CurveData) {
  return Number.isFinite(data.copies) ? Math.max(1, Math.min(64, Math.round(data.copies))) : DEFAULT_CURVE_COPIES;
}

export function curveVertexBudgetExceeded(source: THREE.BufferGeometry, data: CurveData): boolean {
  return curveArrayCost(source, data).exceeded;
}
export const curveArrayCost = (source: THREE.BufferGeometry, data: CurveData) => arrayCost(source, copyCount(data));

/** A circle path, 100 mm across unless asked (Esper is millimetres). */
export function circleData(radius = 50, copies = DEFAULT_CURVE_COPIES): CurveData {
  const r = Number.isFinite(radius) && radius > 0 ? radius : 50;
  const handle = r * 4 * (Math.sqrt(2) - 1) / 3;
  const points = Array.from({ length: 4 }, (_, index) => {
    const angle = index * Math.PI / 2;
    const position = new THREE.Vector3(Math.cos(angle) * r, 0, Math.sin(angle) * r);
    const tangent = new THREE.Vector3(-Math.sin(angle), 0, Math.cos(angle)).multiplyScalar(handle);
    return { position: position.toArray(), in: position.clone().sub(tangent).toArray(), out: position.clone().add(tangent).toArray() };
  });
  return { points, closed: true, copies, circle: r };
}

function bezierPath(data: CurveData) {
  const path = new THREE.CurvePath<THREE.Vector3>();
  const finite = (values: number[]) => values.length === 3 && values.every(Number.isFinite);
  if (data.points.length < 2 || data.points.some(point => !finite(point.position) || !finite(point.in) || !finite(point.out))) return path;
  const segments = data.closed ? data.points.length : data.points.length - 1;
  for (let i = 0; i < segments; i++) {
    const a = data.points[i], b = data.points[(i + 1) % data.points.length];
    path.add(new THREE.CubicBezierCurve3(
      new THREE.Vector3().fromArray(a.position), new THREE.Vector3().fromArray(a.out),
      new THREE.Vector3().fromArray(b.in), new THREE.Vector3().fromArray(b.position),
    ));
  }
  return path;
}

// CurvePath.getPoint is already measured in accumulated segment arc length.
// Open curves include both endpoints; closed curves never repeat the seam.
export function sampleCurve(data: CurveData, count = data.copies): CurveFrame[] {
  const amount = Number.isFinite(count) ? Math.max(1, Math.min(4096, Math.round(count))) : DEFAULT_CURVE_COPIES;
  const circle = data.circle !== undefined;
  const path = circle ? null : bezierPath(data);
  if (circle ? !Number.isFinite(data.circle) || data.circle! <= 0 : !path!.curves.length || path!.getLength() < 1e-8) return [];
  const frames: CurveFrame[] = [];
  const up = new THREE.Vector3(0, 1, 0), previous = new THREE.Vector3();
  const transport = new THREE.Quaternion(), basis = new THREE.Matrix4();
  for (let i = 0; i < amount; i++) {
    const t = data.closed || circle ? i / amount : amount > 1 ? i / (amount - 1) : 0;
    const angle = t * Math.PI * 2;
    const position = circle ? new THREE.Vector3(Math.cos(angle) * data.circle!, 0, Math.sin(angle) * data.circle!)
      : path!.getPoint(t)!.clone();
    const tangent = circle ? new THREE.Vector3(-Math.sin(angle), 0, Math.cos(angle)) : path!.getTangent(t).normalize();
    if (tangent.lengthSq() < 1e-12) tangent.copy(i ? previous : new THREE.Vector3(1, 0, 0));
    if (i) up.applyQuaternion(transport.setFromUnitVectors(previous, tangent));
    up.addScaledVector(tangent, -up.dot(tangent));
    if (up.lengthSq() < 1e-10) {
      up.set(Math.abs(tangent.x) < .9 ? 1 : 0, Math.abs(tangent.x) < .9 ? 0 : 1, 0);
      up.addScaledVector(tangent, -up.dot(tangent));
    }
    up.normalize();
    const side = tangent.clone().cross(up).normalize();
    up.copy(side).cross(tangent).normalize();
    basis.makeBasis(tangent, up, side);
    frames.push({ position, tangent, quaternion: new THREE.Quaternion().setFromRotationMatrix(basis).normalize() });
    previous.copy(tangent);
  }
  return frames;
}

// The curve replaces its parent mesh with a merged array of copies. All output
// remains in that mesh's local coordinates, preserving existing picking/export.
// The parent linear transform is relative to the curve, preventing double
// rotation/scale when a common ancestor carries the parent and child curve.
export function curveGeometry(
  source: THREE.BufferGeometry, modelWorld: THREE.Matrix4, curveWorld: THREE.Matrix4, data: CurveData,
): THREE.BufferGeometry {
  if (Math.abs(modelWorld.determinant()) < 1e-12 || Math.abs(curveWorld.determinant()) < 1e-12) return source;
  if (curveVertexBudgetExceeded(source, data)) return source;
  const frames = sampleCurve(data, copyCount(data));
  if (!frames.length) return source;
  const modelInverse = modelWorld.clone().invert();
  const curveToModel = modelInverse.multiply(curveWorld);
  const relative = curveWorld.clone().invert().multiply(modelWorld).setPosition(0, 0, 0);
  const frameMatrix = new THREE.Matrix4(), scale = new THREE.Vector3(1, 1, 1);
  return arrayGeometry(source, frames.length, (copy, transform) => {
    const frame = frames[copy];
    frameMatrix.compose(frame.position, frame.quaternion, scale);
    transform.copy(curveToModel).multiply(frameMatrix).multiply(relative);
  });
}
