import * as THREE from 'three';
import { applyTransform, captureTransform } from './group-transform';
import { turnMemory, turnShareAbout } from './turn-share';

export function rotationSnapForRatio(ratio: number): number | null {
  return Number.isFinite(ratio) && ratio <= 1 ? Math.PI / 180
    : Number.isFinite(ratio) && ratio <= 1.65 ? Math.PI / 12 : null;
}

/** Pointer travel, in CSS pixels, that doubles a size (or halves it the other way). */
export const SCALE_DOUBLING_PX = 200;

/**
 * Which way pulls a scale handle outward on screen (a unit vector, y down):
 * from the gizmo's centre through the point grabbed, or up and to the right
 * for the centre (uniform) handle and for a grab too near the centre to tell.
 */
export function scaleOutward(centre: { x: number; y: number }, grab: { x: number; y: number }, axis: string): { x: number; y: number } {
  const dx = grab.x - centre.x, dy = grab.y - centre.y, length = Math.hypot(dx, dy);
  return axis === 'XYZ' || !(length >= 8) ? { x: Math.SQRT1_2, y: -Math.SQRT1_2 } : { x: dx / length, y: dy / length };
}

/**
 * A scale handle's factor: the pointer's travel along `outward` doubles the
 * size every SCALE_DOUBLING_PX, the same however close to the gizmo's centre
 * the handle was grabbed (measuring from the centre made the handles there
 * jump), and never turns negative, so dragging through the centre does not
 * mirror the shape. Clamped to 0.01-100.
 */
export function dragScaleFactor(start: { x: number; y: number }, current: { x: number; y: number }, outward: { x: number; y: number }): number {
  const travel = (current.x - start.x) * outward.x + (current.y - start.y) * outward.y;
  return Number.isFinite(travel) ? THREE.MathUtils.clamp(2 ** (travel / SCALE_DOUBLING_PX), .01, 100) : 1;
}

export function isComponent(object: THREE.Object3D): boolean {
  return object.userData.latticePoint !== undefined || object.userData.cagePoint !== undefined || object.userData.curvePoint !== undefined
    || object.userData.softSpot !== undefined || object.userData.pivotOwner !== undefined;
}

export function applyWeightedTransform(start: ReturnType<typeof captureTransform>, delta: THREE.Matrix4) {
  applyTransform(start, delta);
  if (!isComponent(start.mesh)) return;
  const weight = THREE.MathUtils.clamp(start.mesh.userData.selectionWeight ?? 1, 0, 1);
  if (weight === 1) return;
  const original = new THREE.Vector3().setFromMatrixPosition(start.matrix);
  // (A point that a soft selection carries along goes its share of a turn's angle round the same centre, and so keeps
  // its distance from the axis: turn-share.ts. Paint's weights go the straight way, as they always have. `start`,
  // which lasts the gesture, keeps the angle the hand has come to, past a half turn and past whole ones.)
  const share = start.mesh.userData.selectionSoft === true ? turnShareAbout(delta, weight, turnMemory(start)) : null;
  if (share) start.mesh.position.copy(original).applyMatrix4(share);
  else start.mesh.position.lerpVectors(original, original.clone().applyMatrix4(delta), weight);
  if (start.mesh.matrixAutoUpdate) start.mesh.updateMatrix();
  else start.mesh.matrix.setPosition(start.mesh.position);
  start.mesh.matrixWorldNeedsUpdate = true;
}
