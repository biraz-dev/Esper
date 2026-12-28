import type * as THREE from 'three';
import { softWeight, type SoftCurve } from './cage-soft';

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
  /** Or, where the reach goes along the cage (Surface): the cage's points (softPointsShown), four numbers each,
   * 2 x SOFT_STRETCHES of them at most. A pixel is tinted by those nearest it. */
  points?: Float32Array;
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

const FAR = 1.25;
/** How far out a weight lies, as a share of the reach: the falloff read backwards. */
function outAt(weight: number, curve: SoftCurve): number {
  if (weight >= 1) return 0;
  let near = 0, far = 1;
  for (let step = 0; step < 20; step++) { const middle = (near + far) / 2; if (softWeight(middle, 1, curve) > weight) near = middle; else far = middle; }
  return (near + far) / 2;
}
/** A number from 0 to 2, and a direction no longer than 1, in one whole number that a float holds exactly: 10 bits for
 * the number, 2 for the length and 6 for each side of the direction, laid out on an octahedron. */
export function softSpotPacked(out: number, x: number, y: number, z: number): number {
  const length = Math.hypot(x, y, z), size = Math.round(3 * Math.min(1, length)), sum = Math.abs(x) + Math.abs(y) + Math.abs(z);
  let u = 0, v = 0;
  if (size > 0) {
    [u, v] = [x / sum, y / sum];
    if (z < 0) [u, v] = [(1 - Math.abs(v)) * (u >= 0 ? 1 : -1), (1 - Math.abs(u)) * (v >= 0 ? 1 : -1)];
  }
  const side = (value: number) => Math.round((value + 1) / 2 * 63);
  return Math.round(Math.min(2, Math.max(0, out)) / 2 * 1023) * 16384 + size * 4096 + side(u) * 64 + side(v);
}

/**
 * The numbers of a tint's points, where the reach goes along the cage: each point's place, then how far out it lies
 * along the form and which way that grows (softSpotPacked), so that a pixel between points is tinted by a distance
 * that goes on evenly past each of them. (An average of the weights alone draws a flat spot about every point.)
 * `points` are the cage's, by their numbers; `links`: the points next to each along the cage. Where there are more
 * than the display holds: the heaviest, and of those that stay the nearest to them, which say where the tint ends.
 */
export function softPointsShown(points: readonly { at: readonly number[]; weight: number }[], links: readonly (readonly number[])[], reach: number, curve: SoftCurve): Float32Array {
  const far = (a: number, b: number) => Math.hypot(points[a].at[0] - points[b].at[0], points[a].at[1] - points[b].at[1], points[a].at[2] - points[b].at[2]);
  const sound = points.map(({ at, weight }) => [...at, weight].every(Number.isFinite)), size = Math.max(reach, 1e-6);
  const out = points.map(({ weight }, id) => sound[id] && weight > 0 ? outAt(weight, curve) : 2);
  // (One that stays lies as far as the way on from its nearest neighbour that moves, and never within the reach. No
  // farther than FAR: it says where the tint ends, and is not to pull on the tint of a finger beside it.)
  const ways = points.map((_, id) => out[id] < 2 ? out[id] : Math.min(FAR, Math.max(1, (links[id] ?? []).reduce((least, next) => sound[id] && out[next] < 2 ? Math.min(least, out[next] + far(id, next) / size) : least, 2))));
  // (Whether a point is chosen and all those next to it are.)
  const midst = (id: number) => ways[id] === 0 && (links[id] ?? []).length > 0 && links[id].every(next => ways[next] === 0);
  const most = 2 * SOFT_STRETCHES;
  let kept = points.map((_, id) => id).filter(id => sound[id]);
  if (kept.length > most) {
    // (Those in the midst of what is chosen last: the ones at its edge tell of them too.)
    const moved = kept.filter(id => points[id].weight > 0).sort((one, other) => +midst(one) - +midst(other) || points[other].weight - points[one].weight).slice(0, most * 3 / 4);
    const off = (id: number) => Math.min(...moved.map(other => far(id, other)));
    kept = [...moved, ...kept.filter(id => !(points[id].weight > 0)).map(id => ({ id, off: off(id) })).sort((one, other) => one.off - other.off).map(({ id }) => id).slice(0, most - moved.length)];
  }
  const numbers = new Float32Array(4 * kept.length);
  kept.forEach((id, i) => {
    // (One chosen whose neighbours say no way, all round it alike: it grows straight out from it, which the display
    // takes a point with neither to mean. One in the midst of others chosen is told a hair out instead: nothing grows there.) Which way it grows, by the neighbours: the steps to each, against what lies between (least squares, held a little).
    // (To one past where the tint ends it grows by the way there.)
    const m = [0, 0, 0, 0, 0, 0], b = [0, 0, 0], at = points[id].at;
    if (ways[id] < FAR) for (const next of links[id] ?? []) {
      const length = far(id, next);
      if (!(length > 0)) continue;
      const x = (points[next].at[0] - at[0]) / length, y = (points[next].at[1] - at[1]) / length, z = (points[next].at[2] - at[2]) / length, rise = ways[next] < FAR ? (ways[next] - ways[id]) * size / length : 1;
      m[0] += x * x; m[1] += x * y; m[2] += x * z; m[3] += y * y; m[4] += y * z; m[5] += z * z; b[0] += x * rise; b[1] += y * rise; b[2] += z * rise;
    }
    const hold = .01 + .01 * (m[0] + m[3] + m[5]), [xx, xy, xz, yy, yz, zz] = [m[0] + hold, m[1], m[2], m[3] + hold, m[4], m[5] + hold];
    const [p, q, r] = [yy * zz - yz * yz, xz * yz - xy * zz, xy * yz - xz * yy], whole = xx * p + xy * q + xz * r;
    const way = [(p * b[0] + q * b[1] + r * b[2]) / whole, (q * b[0] + (xx * zz - xz * xz) * b[1] + (xy * xz - xx * yz) * b[2]) / whole, (r * b[0] + (xy * xz - xx * yz) * b[1] + (xx * yy - xy * xy) * b[2]) / whole];
    const steep = Math.max(1, Math.hypot(...way));
    numbers.set([at[0], at[1], at[2], softSpotPacked(midst(id) ? .002 : ways[id], way[0] / steep, way[1] / steep, way[2] / steep)], 4 * i);
  });
  return numbers;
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
