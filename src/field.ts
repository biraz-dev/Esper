import * as THREE from 'three';
import { deformField } from './geometry-core';
import { attributeXYZ } from './attribute-data';
import { SOFT_CURVES, type SoftCurve } from './cage-soft';

/** What makes a Field a soft one (docs/soft-selection.md): the stretches of what was chosen when it was left, seven
 * numbers each (from, to, both in the Field's own frame, and the stretch's weight), and the falloff from them. Its
 * radius is then the reach, measured from those stretches. A soft Field moves the points of the Cage it stands
 * under (cage-fields.ts) and bends no clay. */
export type FieldSoft = { core: number[]; curve: SoftCurve;
  /** There where the reach goes along the cage (Surface), not straight through space. */
  along?: FieldAlong };
/** What a Field whose reach goes along the cage was left on: the cage's points at the two ends of each stretch, and
 * how the Field stood on the cage then (cage-fields.ts frameOf, sixteen numbers). While it stands so, its reach goes
 * out from those points, however they are moved beneath it, and never from a finger that has come nearer; a Field
 * moved elsewhere takes hold of the points nearest it. */
export type FieldAlong = { ends: number[]; frame: number[] };
export const FIELD_SOFT_STRETCHES = 256;
/** A shape that a Field moves whole, and the share of the Field's move it takes (whole-fields.ts). */
export type WholeMember = { id: string; share: number;
  /** Chosen inside another group than the Field's: moved by itself there, and never with what cuts it in that group. */
  deep?: true };
export type FieldData = {
  radius: number; strength: number;
  translation: number[]; rotation: number[]; scale: number[];
  soft?: FieldSoft;
  /** Whether a long move is carried out in short steps (fieldSteps): what a soft move of a shape leaves (soft-spot.ts). */
  flow?: boolean;
  /** Moves shapes whole, each by its share, and bends nothing: those it moves (whole-fields.ts). With `soft`, always. */
  whole?: WholeMember[];
};
export const DEFAULT_FIELD: Readonly<FieldData> = {
  radius: 1.25, strength: 1,
  translation: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1],
};

const isMember = (member: WholeMember) => typeof member?.id === 'string' && Number.isFinite(member.share) && member.share > 0 && member.share <= 1;
export function normalizeField(input: Partial<FieldData> = {}): FieldData {
  const vector = (value: number[] | undefined, fallback: number[], limit: number) =>
    fallback.map((initial, i) => Number.isFinite(value?.[i]) ? THREE.MathUtils.clamp(value![i], -limit, limit) : initial);
  const core = input.soft?.core;
  // (The stretches are kept as the list they are, not copied: cage-fields.ts tells one list from another by it.)
  const soft: FieldSoft | undefined = Array.isArray(core) && core.length > 0 && core.length % 7 === 0 && core.length <= 7 * FIELD_SOFT_STRETCHES
    && core.every(value => Number.isFinite(value) && Math.abs(value) <= 10_000_000)
    ? { core, curve: SOFT_CURVES.includes(input.soft!.curve) ? input.soft!.curve : 'smooth' } : undefined;
  const along = input.soft?.along;
  if (soft && Array.isArray(along?.ends) && Array.isArray(along!.frame) && along!.ends.length === core!.length / 7 * 2 && along!.ends.every(id => Number.isInteger(id) && id >= 0 && id <= 1_000_000)
    && along!.frame.length === 16 && along!.frame.every(Number.isFinite)) soft.along = along;
  const whole = soft && Array.isArray(input.whole) ? input.whole.every(isMember) ? input.whole : input.whole.filter(isMember) : undefined;
  return {
    ...(soft ? { soft } : {}),
    ...(whole ? { whole } : {}),
    ...(input.flow === true ? { flow: true } : {}),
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

/** At most this many steps to a Field that flows (a pull of eight times its radius); past it each is longer, and one
 * of seventeen times folds as a plain Field's does. */
export const FIELD_STEPS = 32;
// The longest a step is: a move by a quarter of the radius, a turn by 12 degrees (each draws a point at half
// weight in by half a hundredth of its distance: a turn of 170 degrees by 7%, where a plain Field's draws it in by nine
// tenths), a scale by a quarter.
const STEP_MOVE = .25, STEP_TURN = 12, STEP_SCALE = Math.log(1.25);
/** How a Field's change is carried out. A plain Field's is one step. A plain Field folds space over itself once it
 * moves its middle by more than 8/15 of its radius (its falloff's steepest slope is 15/8): the form tears there. One
 * that flows takes a longer move in `count` steps, one after another, each of `step` (a share of the whole, the same
 * for each) but the last, of `last`, and each about where the one before has brought the Field's middle; so nothing
 * folds, however far the pull. The last step makes up what is left over, so the form changes smoothly as the move
 * grows, and a move no longer than one step is the plain Field's own. */
export function fieldSteps(data: FieldData): { count: number; step: number; last: number } {
  const { radius, translation, rotation, scale } = data;
  if (!data.flow || scale.some(value => !(value > 0))) return { count: 1, step: 1, last: 1 };
  const length = Math.max(Math.hypot(...translation) / (STEP_MOVE * radius), Math.max(...rotation.map(Math.abs)) / STEP_TURN, ...scale.map(value => Math.abs(Math.log(value)) / STEP_SCALE));
  if (!(length > 1)) return { count: 1, step: 1, last: 1 };
  if (length >= FIELD_STEPS) return { count: FIELD_STEPS, step: 1 / FIELD_STEPS, last: 1 / FIELD_STEPS };
  // (A whole number of steps, but for the sums' last bits, has no sliver of a step after it.)
  const count = Math.max(2, Math.ceil(length - 1e-9)), step = 1 / length;
  return { count, step, last: 1 - (count - 1) * step };
}
/** `share` of a Field's change: that much of its move and its turn, and its scale to that power. */
export function fieldShare(data: FieldData, share: number): Pick<FieldData, 'translation' | 'rotation' | 'scale'> {
  if (share === 1) return data;
  return { translation: data.translation.map(value => value * share), rotation: data.rotation.map(value => value * share), scale: data.scale.map(value => value ** share) };
}

export function fieldGeometry(source: THREE.BufferGeometry, frame: THREE.Matrix4, input: FieldData): THREE.BufferGeometry {
  const data = normalizeField(input), positions = source.getAttribute('position'), normals = source.getAttribute('normal');
  if (!positions?.count || !frame.elements.every(Number.isFinite) || Math.abs(frame.determinant()) < 1e-12 || !data.strength ||
    data.translation.every(v => v === 0) && data.rotation.every(v => v === 0) && data.scale.every(v => v === 1)) return source;
  // The deformation itself runs in Rust (rust/src/deform.rs), with identical results.
  let output: Float32Array | null = null, shading: Float32Array | null = null;
  const { count, step, last } = fieldSteps(data);
  for (let i = 0; i < count; i++) {
    const part = fieldShare(data, i === count - 1 ? last : step), gone = data.translation.map(value => value * step * i * data.strength);
    const at = i ? new THREE.Matrix4().makeTranslation(-gone[0], -gone[1], -gone[2]).multiply(frame) : frame;
    const deformed = deformField(output ?? attributeXYZ(positions), output ? shading : normals ? attributeXYZ(normals) : null, at.elements,
      [data.radius, data.strength, ...part.translation, ...part.rotation, ...part.scale]);
    // (A step that reaches no point leaves them as the one before it did.)
    if (deformed) { output = deformed.positions; if (normals) shading = deformed.normals ?? null; }
  }
  if (!output) return source;
  const result = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(output, 3));
  result.setIndex(source.index?.clone() ?? null);
  if (shading) result.setAttribute('normal', new THREE.BufferAttribute(shading, 3));
  else result.computeVertexNormals();
  result.computeBoundingSphere();
  return result;
}
