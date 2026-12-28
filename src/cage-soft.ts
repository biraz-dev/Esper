// Soft selection on a Cage (docs/soft-selection.md, stage 1: Volume, as a transform tool). What is chosen moves
// whole; every other point within the reach moves by a weight that falls off with its distance from what is chosen,
// measured straight through space between the places the points show at. Kept apart from the editor
// (cage-handles.ts) so that it is tested alone; the page's display reads the same curve for its gradient.

/** The falloff curves, by name: how the weight goes from 1 at what is chosen to 0 at the reach. */
export const SOFT_CURVES = ['smooth', 'linear', 'sharp', 'dome'] as const;
export type SoftCurve = typeof SOFT_CURVES[number];
export const SOFT_CURVE_NAMES: Readonly<Record<SoftCurve, string>> = { smooth: 'Smooth', linear: 'Linear', sharp: 'Sharp', dome: 'Dome' };

/** A soft selection's settings: whether it is on, its reach (millimetres, in the world) and its curve. */
export type SoftSettings = { on: boolean; reach: number; curve: SoftCurve;
  /** How the distance goes: straight through space (Volume, where it is not said), or along the cage (Surface). */
  along?: boolean;
  /** What a soft move leaves: a Field that holds it (cage-fields.ts), or the points themselves moved. A Field where it is not said. */
  field?: boolean };
/** The reach a Cage's soft selection starts with: a share of its size (the longest side of the box of its points). */
export const SOFT_REACH_SHARE = .35;
export const SOFT_REACH_LEAST = .01, SOFT_REACH_MOST = 1_000_000;
/** A weight below this moves nothing worth a target. */
export const SOFT_LEAST_WEIGHT = .002;

export function softReach(value: number, fallback = 1): number {
  return Number.isFinite(value) ? Math.min(SOFT_REACH_MOST, Math.max(SOFT_REACH_LEAST, value)) : fallback;
}

/** The weight at `distance` from what is chosen: 1 at it, 0 from the reach on, by the curve between. Smooth is the
 * Field's own curve (field.ts, fieldWeight): level at both ends. Linear falls evenly, Sharp keeps close to what is
 * chosen (a peak), Dome carries nearly all of the reach along (a quarter circle). */
export function softWeight(distance: number, reach: number, curve: SoftCurve = 'smooth'): number {
  if (!Number.isFinite(distance) || !Number.isFinite(reach) || reach <= 0) return distance <= 0 ? 1 : 0;
  if (distance <= 0) return 1;
  if (distance >= reach) return 0;
  const t = distance / reach;
  return curve === 'linear' ? 1 - t : curve === 'sharp' ? (1 - t) * (1 - t) : curve === 'dome' ? Math.sqrt(1 - t * t)
    : 1 - t * t * t * (10 + t * (-15 + 6 * t));
}

type Place = readonly [number, number, number];
/** How far `p` lies from the stretch from `a` to `b` (a point, where the two are one). */
export function distanceToStretch(p: Place, a: Place, b: Place): number {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const length2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
  const along = length2 > 0 ? Math.min(1, Math.max(0, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / length2)) : 0;
  return Math.hypot(ap[0] - along * ab[0], ap[1] - along * ab[1], ap[2] - along * ab[2]);
}

/** What is chosen, for the falloff: stretches between two points each (a point alone: the same point twice), with
 * the weight it moves by (Paint's; 1 otherwise). */
export type SoftCore = { a: number; b: number; weight: number };

/** The stretches of what is chosen: points by themselves, an edge from end to end, a face's sides and its two
 * diagonals (so that a point over a face's middle is near it). `parts` are the chosen parts' points, in the order
 * the cage numbers them round a face. */
export function softCore(parts: readonly (readonly number[])[], weights?: readonly number[]): SoftCore[] {
  const core: SoftCore[] = [];
  parts.forEach((ids, i) => {
    const weight = weights?.[i] ?? 1;
    if (ids.length === 1) core.push({ a: ids[0], b: ids[0], weight });
    else for (let j = 0; j < ids.length; j++) for (let k = j + 1; k < ids.length; k++) core.push({ a: ids[j], b: ids[k], weight });
  });
  return core;
}

/**
 * The points a soft selection carries along besides those chosen, with their weights: every point of `places`
 * (where each point shows, in the world) that is none of `chosen`, is not in `still` (pinned points, which stay)
 * and lies within the reach of a stretch of the core: the most any stretch gives it (its weight times the curve at
 * the distance), or in Surface by the way along the cage (`links`; softAlong). In the order of their numbers. Nothing while soft selection is off or nothing is chosen.
 */
export function softPoints(places: readonly (Place | undefined)[], core: readonly SoftCore[], chosen: ReadonlySet<number>, settings: SoftSettings,
  still: ReadonlySet<number> = new Set(), links?: readonly (readonly number[])[]): { ids: number[]; weights: number[] } {
  const ids: number[] = [], weights: number[] = [];
  if (!settings.on || !core.length) return { ids, weights };
  const reach = softReach(settings.reach);
  if (settings.along && links && places.every((place): place is Place => !!place)) {
    softAlong(places, links, core.map(({ a, b, weight }) => ({ a: places[a], b: places[b], weight, ends: [a, b] as const })), reach, settings.curve).forEach((weight, id) => {
      if (weight >= SOFT_LEAST_WEIGHT && !chosen.has(id) && !still.has(id)) { ids.push(id); weights.push(weight); }
    });
    return { ids, weights };
  }
  places.forEach((place, id) => {
    if (!place || chosen.has(id) || still.has(id)) return;
    let most = 0;
    for (const { a, b, weight } of core) {
      const from = places[a], to = places[b];
      if (!from || !to || weight <= most) continue;
      most = Math.max(most, weight * softWeight(distanceToStretch(place, from, to), reach, settings.curve));
    }
    if (most >= SOFT_LEAST_WEIGHT) { ids.push(id); weights.push(most); }
  });
  return { ids, weights };
}

/** The number of the place nearest `at`, the first of several; -1 where there is none. */
export function nearestPlace(places: readonly Place[], at: Place): number {
  let nearest = -1, least = Infinity;
  places.forEach((place, id) => { const off = Math.hypot(place[0] - at[0], place[1] - at[1], place[2] - at[2]); if (off < least) { least = off; nearest = id; } });
  return nearest;
}

/**
 * Surface: every point's weight by its distance along the cage from what is chosen, so that one finger moves and not
 * the one beside it. The walk goes from point to point over the cage's faces (`links`: cageLinks), each step as long
 * as it is between the places. It begins at the points each stretch ends on (`ends`; the nearest to it where they are
 * not told) and those next to them, each as far out as it now lies from that end, for the cage may have been pulled
 * about since; and at the points between that lie on the stretch. A point that is merely near a stretch, on another
 * finger, begins nothing. 0 for a point out of reach. As many weights as places.
 */
export function softAlong(places: readonly Place[], links: readonly (readonly number[])[], stretches: readonly { a: Place; b: Place; weight: number; ends?: readonly [number, number] }[], reach: number, curve: SoftCurve): number[] {
  const most = places.map(() => 0), far = (a: Place, b: Place) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  for (const weight of new Set(stretches.map(stretch => stretch.weight))) {
    if (!(weight > 0)) continue;
    const from = places.map(() => Infinity);
    for (const { a, b, ends } of stretches.filter(stretch => stretch.weight === weight)) {
      const held = new Set<number>();
      [a, b].forEach((end, k) => {
        const id = ends && places[ends[k]] ? ends[k] : nearestPlace(places, end);
        if (id < 0) return;
        held.add(id);
        for (const near of [id, ...(links[id] ?? [])]) from[near] = Math.min(from[near], far(places[near], end));
      });
      for (const id of held) for (const next of links[id] ?? []) if (!held.has(next) && distanceToStretch(places[next], a, b) <= 1e-6 * reach) { held.add(next); from[next] = 0; }
    }
    // (The nearest not yet settled goes first, as far as the reach. A cage has points by the dozen, so a queue of
    // those begun is enough.)
    const waiting = new Set<number>();
    from.forEach((off, id) => { if (off < reach) waiting.add(id); });
    while (waiting.size) {
      let id = -1;
      for (const each of waiting) if (id < 0 || from[each] < from[id]) id = each;
      waiting.delete(id);
      for (const next of links[id] ?? []) {
        const off = from[id] + far(places[id], places[next]);
        if (off < from[next] && off < reach) { from[next] = off; waiting.add(next); }
      }
    }
    from.forEach((off, id) => { most[id] = Math.max(most[id], weight * softWeight(off, reach, curve)); });
  }
  return most;
}

/** The reach after the pointer has gone `pixels` to the right with B held, each pixel `perPixel` millimetres at the
 * selection's depth: it grows and shrinks by what the hand travels, as Maya's does, and never below a hair. */
export function softReachDragged(start: number, pixels: number, perPixel: number): number {
  return softReach(start + pixels * (Number.isFinite(perPixel) && perPixel > 0 ? perPixel : 0), start);
}
