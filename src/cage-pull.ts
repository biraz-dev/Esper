import * as THREE from 'three';
import type { CageBuilt } from './cage-build';
import { movedCage, type CageGestureStart } from './cage-edit';
import { cagePartKey } from './cage-parts';
import type { CageRecord } from './cage-record';
import type { CageOpened } from './cage-tools';
import { CAGE_MM_PER_UNIT } from './grid-shape';
import { turnFollowed, type TurnMemory } from './turn-share';

// A Cage's chosen faces pulled with Shift held (the owner, 30 December: "If you select a face on a cage and hold
// Shift+drag it should do an extrude with move and rotate, if you hold Shift+drag with scale, it should do an inset
// command. Just handy for fast modeling."): the sums. The gesture is cage-handles.ts's.
//
// A move or a turn pulls new cells out of the faces. The cage helper opens them first (cage-tools.ts, `open`): the cells
// are there, with no depth yet, and from then each pose is made here, as a drag's is. A scale is an Inset, which leaves
// the form as it is: while the hand is at it only the lines where it will cut are drawn, on the form's own skin.

type Skin = NonNullable<CageBuilt['skin']>;
type Place = [number, number, number];
type Handles = CageGestureStart['handles'];
type Now = readonly { at: THREE.Vector3; linear?: THREE.Matrix3 }[];

/** The opened cage as the hand has it: `form`, its form with no depth to the new cells, each of their end points moved
 * from where the point it left stood to where that point's handle has gone, and turned and scaled about it as a drag
 * does (cage-edit.ts movedCage). `handles`: the gesture's own, by the points left; `now`: where they are. `grown`: how
 * much of its first step each end point has gone besides (pullGrown). */
export function pulledCage(mesh: THREE.Object3D, form: CageRecord, opened: readonly CageOpened[], handles: Handles, now: Now, grown = 0): CageRecord {
  const from = new Map(handles.map((handle, i) => [handle.id, i] as const)), ends = opened.flatMap(each => from.has(each.source) ? [{ ...each, i: from.get(each.source)! }] : []);
  const moved = movedCage(mesh, { record: form, handles: ends.map(({ cap, i }) => ({ ...handles[i], id: cap })) }, ends.map(({ i }) => now[i]));
  if (!grown) return moved;
  const verts = moved.verts.slice() as CageRecord['verts'];
  for (const { cap, step, i } of ends) verts[cap] = verts[cap].map((value, axis) => value + grown * handles[i].weight * step[axis]) as Place;
  return { ...moved, verts, freeform: true };
}

/** The first step of each point that new cells leave from, in the world: the mean of its end points' (two of them, where
 * two of the faces only touch there). */
export function stepsOf(mesh: THREE.Object3D, opened: readonly CageOpened[]): Map<number, THREE.Vector3> {
  const linear = new THREE.Matrix3().setFromMatrix4(mesh.matrixWorld), steps = new Map<number, { sum: THREE.Vector3; count: number }>();
  for (const { source, step } of opened) {
    const had = steps.get(source) ?? { sum: new THREE.Vector3(), count: 0 };
    had.sum.add(new THREE.Vector3(...step).multiplyScalar(CAGE_MM_PER_UNIT).applyMatrix3(linear)); had.count++;
    steps.set(source, had);
  }
  return new Map([...steps].map(([id, { sum, count }]) => [id, sum.divideScalar(count)]));
}
/** The mean first step at the points `ids` (a face's four), in the world: the way that face goes out, and how far. */
export function stepAt(steps: ReadonlyMap<number, THREE.Vector3>, ids: readonly number[]): THREE.Vector3 {
  const found = ids.flatMap(id => steps.get(id) ?? []);
  return found.reduce((sum, step) => sum.add(step), new THREE.Vector3()).divideScalar(Math.max(1, found.length));
}
/** Where the handles are once the face of the points `ids` is pulled `out` millimetres straight out of the form (below
 * zero, into it): every face chosen goes with it, each point along its own first step, so that they all go as far. */
export function pulledOut(mesh: THREE.Object3D, opened: readonly CageOpened[], handles: Handles, ids: readonly number[], out: number): { at: THREE.Vector3 }[] {
  const steps = stepsOf(mesh, opened), long = stepAt(steps, ids).length();
  return handles.map(({ id, handle, weight }) => ({ at: handle.clone().addScaledVector(steps.get(id) ?? new THREE.Vector3(), long > 0 ? out / long * weight : 0) }));
}

/** How far a cell has to be turned to have grown out by the whole of its first step. */
export const PULL_GROWN = 10 * Math.PI / 180;
/** How much of its first step a turned cell has grown out by: none where nothing is turned, and all of it from
 * PULL_GROWN on, either way round. (A turn alone would leave the new cell flat on the form, or half inside it. By the
 * angle, and not at once: so the form changes no more than the hand does, and turning back takes the cell in again.) */
export function pullGrown(linear: THREE.Matrix3, memory: TurnMemory): number {
  const share = Math.min(1, Math.abs(turnFollowed(linear, memory)?.angle ?? 0) / PULL_GROWN);
  return share * share * (3 - 2 * share);
}

/** The narrowest border an Inset takes from the hand, and the widest, as shares of the face. */
export const INSET_LEAST = .02, INSET_MOST = .95;
/** An Inset's border from how far the hand has scaled the faces: scaled to three quarters, they have a border of one
 * quarter. None while they are scaled up, or hardly down. */
export const insetPulled = (factor: number): number => factor <= 1 - INSET_LEAST ? Math.min(INSET_MOST, 1 - factor) : 0;

/** Where an Inset by `amount` will cut the faces `chosen` (by their numbers, cage-parts.ts cageOuterFaces): lines on the
 * Cage's skin, each a run of places in its own millimetres with the face it lies on, broken where the skin has no place.
 * The border is half of `amount` wide along every side that none of the other faces shares, as the engine lays it
 * (cage/region_inset.rs): a side between two of them has none, and round an inner corner of the faces the two lines
 * beside it meet in the third face. */
export function insetLines({ side, at, charts, corners }: Skin, chosen: readonly number[], amount: number): { face: number; places: Place[] }[] {
  const steps = side - 1, wide = amount / 2, lines: { face: number; places: Place[] }[] = [];
  // Each face's corners in order round it, and where they are on its chart (whose rows run from its first two corners
  // to its last two).
  const rings = new Map(chosen.filter(f => corners[4 * f] >= 0).map(f => [f, [0, 1, 3, 2].map(k => corners[4 * f + k])]));
  const round = [[0, 0], [1, 0], [1, 1], [0, 1]], sideKey = (ring: number[], k: number) => cagePartKey([ring[k % 4], ring[(k + 1) % 4]]);
  const sharing = new Map<string, number[]>();
  for (const [f, ring] of rings) for (let k = 0; k < 4; k++) sharing.set(sideKey(ring, k), [...(sharing.get(sideKey(ring, k)) ?? []), f]);
  /** The other chosen face over the side `k` of `f`, from its corner `k` to the next. */
  const over = (f: number, k: number) => sharing.get(sideKey(rings.get(f)!, k))!.find(other => other !== f);
  /** Whether `f` has a side of the border at the point `id`. */
  const bare = (f: number, id: number) => rings.get(f)!.some((corner, k) => over(f, k) === undefined && (corner === id || rings.get(f)![(k + 1) % 4] === id));
  const place = (f: number, u: number, v: number): Place | null => {
    const i = Math.min(steps - 1, Math.floor(u * steps)), row = Math.min(steps - 1, Math.floor(v * steps)), s = u * steps - i, t = v * steps - row, first = side * (side * f + row) + i;
    const [a, b, c, d] = [charts[first], charts[first + 1], charts[first + side], charts[first + side + 1]];
    const found = [0, 1, 2].map(axis => (1 - t) * ((1 - s) * at[3 * a + axis] + s * at[3 * b + axis]) + t * ((1 - s) * at[3 * c + axis] + s * at[3 * d + axis]));
    return found.every(Number.isFinite) ? found as Place : null;
  };
  const draw = (face: number, run: (Place | null)[]) => {
    let places: Place[] = [];
    for (const found of [...run, null]) {
      if (found) { places.push(found); continue; }
      if (places.length > 1) lines.push({ face, places });
      places = [];
    }
  };
  for (const [f, ring] of rings) for (let k = 0; k < 4; k++) {
    // From the corner `k`: the way along its side, and the way in from it (towards the corner before).
    const [corner, next, before] = [round[k], round[(k + 1) % 4], round[(k + 3) % 4]], here = over(f, k), last = over(f, k + 3);
    const on = (along: number, inward: number) => place(f, corner[0] + along * (next[0] - corner[0]) + inward * (before[0] - corner[0]), corner[1] + along * (next[1] - corner[1]) + inward * (before[1] - corner[1]));
    if (here === undefined) {
      const from = last === undefined ? wide : 0, to = over(f, k + 1) === undefined ? 1 - wide : 1;
      draw(f, Array.from({ length: side }, (_, i) => on(from + (to - from) * i / steps, wide)));
    } else if (last !== undefined && last !== here && bare(here, ring[k]) && bare(last, ring[k])) {
      draw(f, [...Array.from({ length: side }, (_, i) => on(wide * i / steps, wide)), ...Array.from({ length: steps }, (_, i) => on(wide, wide * (1 - (i + 1) / steps)))]);
    }
  }
  return lines;
}
