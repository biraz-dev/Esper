import type * as THREE from 'three';

// A soft selection's gradient on the clay (docs/soft-selection.md): what the display tints, told by whoever holds
// the selection (cage-handles.ts) and read by the display each frame (sdf-raymarch.ts, behind SOFT_TINT). It is a
// holder that both import, as matrixLook is, so that neither needs the other.

/** The most stretches the display measures a pixel against (each a point, or a line from end to end). */
export const SOFT_STRETCHES = 32;

/** The falloffs, by the number the display knows each as (cage-soft.ts SOFT_CURVES, in that order). */
export const SOFT_CURVE_INDEX = { smooth: 0, linear: 1, sharp: 2, dome: 3 } as const;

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

/** The numbers of a tint's stretches, the heaviest first where there are more than the display holds. */
export function softStretches(stretches: readonly { a: readonly number[]; b: readonly number[]; weight: number }[]): Float32Array {
  // (A stretch with a place that is no number is left out: it could be drawn nowhere, and would never compare equal.)
  const sound = stretches.filter(stretch => [...stretch.a, ...stretch.b, stretch.weight].every(Number.isFinite));
  const kept = sound.length > SOFT_STRETCHES ? [...sound].sort((one, other) => other.weight - one.weight).slice(0, SOFT_STRETCHES) : sound;
  const out = new Float32Array(7 * kept.length);
  kept.forEach((stretch, i) => out.set([stretch.a[0], stretch.a[1], stretch.a[2], stretch.b[0], stretch.b[1], stretch.b[2], stretch.weight], 7 * i));
  return out;
}
