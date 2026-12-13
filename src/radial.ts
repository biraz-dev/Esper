import * as THREE from 'three';
import { arrayCost, arrayGeometry, ARRAY_VERTEX_LIMIT } from './array-geometry';

export type RadialData = { count: number; radius: number };
export const DEFAULT_RADIAL: Readonly<RadialData> = { count: 8, radius: 50 };
export const RADIAL_VERTEX_LIMIT = ARRAY_VERTEX_LIMIT;

export function normalizeRadial(data: Partial<RadialData> = {}): RadialData {
  return {
    count: Number.isFinite(data.count) ? Math.max(2, Math.min(64, Math.round(data.count!))) : DEFAULT_RADIAL.count,
    radius: Number.isFinite(data.radius) ? Math.max(0, Math.min(10_000, data.radius!)) : DEFAULT_RADIAL.radius,
  };
}

export function radialVertexBudgetExceeded(source: THREE.BufferGeometry, data: RadialData): boolean {
  return radialArrayCost(source, data).exceeded;
}
export const radialArrayCost = (source: THREE.BufferGeometry, data: RadialData) => arrayCost(source, normalizeRadial(data).count);

// A radial parent repeats each descendant around its local Y axis. Radius adds
// an offset along local +X before rotating; the child's existing relative pose
// remains intact. Radius zero therefore rotates the child around the pivot
// without adding an offset. Copies are merged for the existing pick/export path.
export function radialGeometry(
  source: THREE.BufferGeometry, modelWorld: THREE.Matrix4, radialWorld: THREE.Matrix4, data: RadialData,
): THREE.BufferGeometry {
  const valid = (matrix: THREE.Matrix4) => matrix.elements.every(Number.isFinite) && Math.abs(matrix.determinant()) >= 1e-12;
  if (!valid(modelWorld) || !valid(radialWorld) || radialVertexBudgetExceeded(source, data)) return source;
  const { count, radius } = normalizeRadial(data);
  const radialToModel = modelWorld.clone().invert().multiply(radialWorld);
  const modelToRadial = radialWorld.clone().invert().multiply(modelWorld);
  const offset = new THREE.Matrix4().makeTranslation(radius, 0, 0);
  const rotation = new THREE.Matrix4();
  return arrayGeometry(source, count, (copy, transform) => {
    rotation.makeRotationY(copy * Math.PI * 2 / count);
    transform.copy(radialToModel).multiply(rotation).multiply(offset).multiply(modelToRadial);
  });
}
