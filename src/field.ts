import * as THREE from 'three';
import { deformField } from './geometry-core';
import { attributeXYZ } from './attribute-data';

export type FieldData = {
  radius: number; strength: number;
  translation: number[]; rotation: number[]; scale: number[];
};
export const DEFAULT_FIELD: Readonly<FieldData> = {
  radius: 1.25, strength: 1,
  translation: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1],
};

export function normalizeField(input: Partial<FieldData> = {}): FieldData {
  const vector = (value: number[] | undefined, fallback: number[], limit: number) =>
    fallback.map((initial, i) => Number.isFinite(value?.[i]) ? THREE.MathUtils.clamp(value![i], -limit, limit) : initial);
  return {
    radius: Number.isFinite(input.radius) ? THREE.MathUtils.clamp(input.radius!, .001, 1_000_000) : DEFAULT_FIELD.radius,
    strength: Number.isFinite(input.strength) ? THREE.MathUtils.clamp(input.strength!, 0, 1) : DEFAULT_FIELD.strength,
    translation: vector(input.translation, DEFAULT_FIELD.translation, 100_000),
    rotation: vector(input.rotation, DEFAULT_FIELD.rotation, 36_000),
    scale: vector(input.scale, DEFAULT_FIELD.scale, 1_000),
  };
}

export function patchField(data: FieldData, patch: Record<string, number>): FieldData {
  const result = normalizeField(data);
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'radius' || key === 'strength') result[key] = value;
    else {
      const group = ({ t: 'translation', r: 'rotation', s: 'scale' } as const)[key[0] as 't' | 'r' | 's'];
      const axis = ['x', 'y', 'z'].indexOf(key[1]);
      if (group && axis >= 0 && key.length === 2) result[group][axis] = value;
    }
  }
  return normalizeField(result);
}

// Quintic smoothstep gives unit influence at the center and zero influence,
// slope, and curvature at the radius. The transform is evaluated about the
// field's origin in its own frame, independently of the field object's pose.
export function fieldWeight(distance: number, radius: number) {
  if (!Number.isFinite(distance) || !Number.isFinite(radius) || radius <= 0 || distance >= radius) return 0;
  const t = Math.max(0, distance / radius);
  return 1 - t * t * t * (10 + t * (-15 + 6 * t));
}

export function fieldGeometry(source: THREE.BufferGeometry, frame: THREE.Matrix4, input: FieldData): THREE.BufferGeometry {
  const data = normalizeField(input), positions = source.getAttribute('position'), normals = source.getAttribute('normal');
  if (!positions?.count || !frame.elements.every(Number.isFinite) || Math.abs(frame.determinant()) < 1e-12 || !data.strength ||
    data.translation.every(v => v === 0) && data.rotation.every(v => v === 0) && data.scale.every(v => v === 1)) return source;
  // The deformation itself runs in Rust (rust/src/deform.rs), with identical results.
  const deformed = deformField(attributeXYZ(positions), normals ? attributeXYZ(normals) : null, frame.elements,
    [data.radius, data.strength, ...data.translation, ...data.rotation, ...data.scale]);
  if (!deformed) return source;
  const output = deformed.positions, shading = normals ? deformed.normals : null;
  const result = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(output, 3));
  result.setIndex(source.index?.clone() ?? null);
  if (shading) result.setAttribute('normal', new THREE.BufferAttribute(shading, 3));
  else result.computeVertexNormals();
  result.computeBoundingSphere();
  return result;
}
