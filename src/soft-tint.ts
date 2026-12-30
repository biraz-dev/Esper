import type * as THREE from 'three';
import { softWeight, type SoftCurve } from './cage-soft';

// A soft selection's gradient on the clay (docs/soft-selection.md): what the display tints, told by whoever holds
// the selection (cage-handles.ts) and read by the display each frame (sdf-raymarch.ts, behind SOFT_TINT). It is a
// holder that both import, as matrixLook is, so that neither needs the other.

/** The most stretches the display measures a pixel against (each a point, or a line from end to end). */
export const SOFT_STRETCHES = 32;

/** The falloffs, by the number the display knows each as (cage-soft.ts SOFT_CURVES, in that order). */
export const SOFT_CURVE_INDEX = { smooth: 0, linear: 1, sharp: 2, dome: 3 } as const;

/** How far out the clay lies along the form, in a grid: 0 where it is chosen, 127.5 at the reach's end, 255 for twice as
 * far or more; and the three rows that take a place in the world to it as a texture (0 to 1). Beyond
 * its sides nothing moves. */
export type SoftTintGrid = { data: Uint8Array; dims: readonly [number, number, number]; rows: readonly number[] };

export type SoftTint = {
  /** The shape whose surface is tinted: the groups that hold it are, and no other. */
  object: THREE.Object3D;
  /** Or all of these: a group's shapes, a shape and those beneath it (soft-spot.ts). */
  holds?: readonly THREE.Object3D[];
  /** What is chosen, in the world: seven numbers a stretch (its two ends, then the weight it moves by), at most
   * SOFT_STRETCHES of them. */
  stretches: Float32Array;
  /** How far the selection reaches, in the world's units, and the falloff (SOFT_CURVE_INDEX). */
  reach: number; curve: number;
  /** Or, where shapes are moved whole (whole-fields.ts): how much of the move each shape takes, the whole of it tinted
   * alike. Then the stretches and the reach say nothing, and every group that holds one of these is tinted. */
  shares?: ReadonlyMap<THREE.Object3D, number>;
  /** Or, where the reach goes along the cage (Surface): how far out the clay lies, laid out about it (cage-tint.ts). */
  grid?: SoftTintGrid;
  /** How plainly it is drawn, 1 where it is not said (soft-strength.ts strengthLook). */
  look?: number;
};

export const softTint: {
  /** What to tint, or nothing. */
  tint: SoftTint | null;
  /** How the frame drawn last had it: 'off' (nothing asked, or Analysis or Matrix has the colours), 'waiting' (its
   * program is being compiled, or waits its turn; the clay is drawn plain meanwhile), 'ready' (drawn with it) or
   * 'unavailable' (no group shown can have it: bent shapes, shapes drawn as meshes, or it did not compile here). */
  shown: 'off' | 'waiting' | 'ready' | 'unavailable';
  /** Called when a frame has it another way than the frame before (whoever told the tint says so on the page, for a
   * test to wait on: a frame comes after the handles' own update, and at rest no other follows). */
  told: (() => void) | null;
} = { tint: null, shown: 'off', told: null };

/** How the frame just drawn had the tint: kept, and told where it has changed. */
export function softTintShown(shown: typeof softTint.shown) {
  if (softTint.shown === shown) return;
  softTint.shown = shown;
  softTint.told?.();
}

/** How far out a weight lies, as a share of the reach: the falloff read backwards. */
export function outAt(weight: number, curve: SoftCurve): number {
  if (weight >= 1) return 0;
  let near = 0, far = 1;
  for (let step = 0; step < 20; step++) { const middle = (near + far) / 2; if (softWeight(middle, 1, curve) > weight) near = middle; else far = middle; }
  return (near + far) / 2;
}

/** The numbers of a tint's stretches, the heaviest first where there are more than the display holds. */
export function softStretches(stretches: readonly { a: readonly number[]; b: readonly number[]; weight: number }[]): Float32Array {
  // (A stretch with a place that is no number is left out: it could be drawn nowhere, and would never compare equal.)
  const sound = stretches.filter(stretch => [...stretch.a, ...stretch.b, stretch.weight].every(Number.isFinite));
  const kept = sound.length > SOFT_STRETCHES ? [...sound].sort((one, other) => other.weight - one.weight).slice(0, SOFT_STRETCHES) : sound;
  const out = new Float32Array(7 * kept.length);
  kept.forEach((stretch, i) => out.set([stretch.a[0], stretch.a[1], stretch.a[2], stretch.b[0], stretch.b[1], stretch.b[2], stretch.weight], 7 * i));
  return out;
}
