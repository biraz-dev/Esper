import { pinnedPoints } from './cage-edit';
import { cageOuterEdges, cageOuterFaces, cagePartKey, cagePartPoints, type CagePart } from './cage-parts';
import type { CageRecord } from './cage-record';

// Symmetry on a Cage (the owner, 30 December: "Selecting a polygon on side and doing a transform as well as extrusion
// command should let you do two extrudes. Maybe there will be some visual feedback indicator, like when you select the
// face on one side, the other side highlights when symmetry is enabled."): which part of a cage is the other's twin
// across one of its own three middle planes, and a move of one side carried out on the other. Pure; the gestures and
// what is lit are cage-handles.ts's.

export type CageAxis = 'x' | 'y' | 'z';
export const CAGE_AXES: readonly CageAxis[] = ['x', 'y', 'z'];
type Cage = Pick<CageRecord, 'cells' | 'verts'>;
/** A cage's symmetry: the plane square to `axis`, `at` along it in the cage's own space, and each point's twin across it
 * (cageTwins). */
export type CageMirror = { axis: CageAxis; at: number; twins: ArrayLike<number> };

/** How near its mirrored place a point's twin has to be, as a share of the shortest edge at either of them: past that the
 * two sides are not alike there. (A loop that one side has and the other lacks is never this near a point of the other's,
 * wherever along the limb it lies.) And what counts as one and the same place, as a share of the cage's longest side. */
const TWIN_NEAR = .25, SAME_PLACE = 1e-6;
// cage/cage.js: a cell's six faces by its corners, whose numbers differ by one bit along each of the cell's own axes.
const FACES = [[0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3], [0, 2, 3, 1], [4, 5, 7, 6]];

/**
 * Each point's twin across the plane square to `axis`, `at` along it (the middle of the cage's own space): another
 * point, or itself where it lies on the plane, or -1 where it has none.
 *
 * A twin is what lies where the point is mirrored, or near it (TWIN_NEAR), so that a side nudged a little is still the
 * other's. Where more than one point does, the cage's edges say which: cells just opened for a pull have no depth yet, so
 * each of their new points lies on the one it left, and two limbs may touch. And a point alone proves nothing: it has a
 * twin as part of a face of the cage, inside or out, that has one whole. (Of a form that is not alike at all, a few points
 * lie near where others are mirrored.)
 */
export function cageTwins({ cells, verts }: Cage, axis: CageAxis, at = 0): Int32Array {
  const twins = new Int32Array(verts.length).fill(-1), over = CAGE_AXES.indexOf(axis), beside = verts.map(() => new Set<number>());
  for (const cell of cells) cell.forEach((id, slot) => { for (const bit of [1, 2, 4]) beside[id].add(cell[slot ^ bit]); });
  const far = (a: ArrayLike<number>, b: ArrayLike<number>) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  let least = Infinity, most = -Infinity;
  for (const place of verts) for (const value of place) { least = Math.min(least, value); most = Math.max(most, value); }
  const same = verts.length ? SAME_PLACE * (most - least) : 0;
  const room = verts.map((place, id) => { const edges = [...beside[id]].map(other => far(place, verts[other])).filter(long => long > same); return edges.length ? Math.max(same, TWIN_NEAR * Math.min(...edges)) : same; });
  const mirrored = verts.map(place => place.map((value, k) => k === over ? 2 * at - value : value));
  // (Either way round the same: as far from here to there mirrored as from there to here.)
  const could = mirrored.map((place, a) => verts.flatMap((other, b) => { const apart = far(place, other); return apart <= Math.min(room[a], room[b]) ? [{ b, apart }] : []; }));
  const pair = (a: number, b: number) => { twins[a] = b; twins[b] = a; };
  could.forEach((found, a) => { if (found.length === 1 && could[found[0].b].length === 1) pair(a, found[0].b); });
  // Of several, first the pair with the most neighbours that are twins already, then the nearest, then the first.
  for (;;) {
    let best: { a: number; b: number; held: number; apart: number } | undefined;
    could.forEach((found, a) => { if (twins[a] < 0) for (const { b, apart } of found) {
      if (twins[b] >= 0) continue;
      const held = [...beside[a]].filter(id => twins[id] >= 0 && beside[b].has(twins[id])).length;
      if (!best || held > best.held || held === best.held && apart < best.apart - same) best = { a, b, held, apart };
    } });
    if (!best) break;
    pair(best.a, best.b);
  }
  const faces = cells.flatMap(cell => FACES.map(slots => slots.map(slot => cell[slot]))), known = new Set(faces.map(cagePartKey)), proved = new Set<number>();
  for (const face of faces) { const across = face.map(id => twins[id]); if (known.has(cagePartKey(across))) for (const id of face) proved.add(id); }
  return twins.map((twin, id) => proved.has(id) ? twin : -1);
}

/** The twin of each part of a kind, by number: of a point as `twins` has it, of an edge or a face the one of its points'
 * twins; itself where it lies across the plane, -1 where it has none. */
export function cageTwinParts(record: Cage, part: CagePart, twins: ArrayLike<number>): ArrayLike<number> {
  if (part === 'point') return twins;
  const all: readonly (readonly number[])[] = part === 'edge' ? cageOuterEdges(record) : cageOuterFaces(record), numbered = new Map(all.map((ids, index) => [cagePartKey(ids), index]));
  return all.map(ids => numbered.get(cagePartKey(ids.map(id => twins[id]))) ?? -1);
}
/** The symmetry of a cage across `axis`: about the middle of its own space, or about the middle of the box its points fill
 * where that gives more of them a twin, and most of them one (a cage whose points have all been moved aside). */
export function cageMirror(record: Cage, axis: CageAxis): CageMirror {
  const along = record.verts.map(place => place[CAGE_AXES.indexOf(axis)]), middle = along.length ? (Math.min(...along) + Math.max(...along)) / 2 : 0;
  const [own, about] = [0, middle].map(at => ({ axis, at, twins: cageTwins(record, axis, at) }));
  return cageTwinned(about) > Math.max(cageTwinned(own), record.verts.length / 2) ? about : own;
}
/** How many have a twin, of points (cageTwins) or of any one kind of parts (cageTwinParts). */
export const cageTwinned = ({ twins }: Pick<CageMirror, 'twins'>): number => Array.from(twins).filter(twin => twin >= 0).length;
/** The axis that gives the most points and faces of the cage a twin: `now`, where no other gives more, or else the
 * first. (Of the points alone too many are alike: a handle joined across below and open above has all of its paired.) */
export function cageAxisOf(record: Cage, now: CageAxis = 'x'): CageAxis {
  const counted = new Map(CAGE_AXES.map(axis => { const { twins } = cageMirror(record, axis); return [axis, cageTwinned({ twins }) + cageTwinned({ twins: cageTwinParts(record, 'face', twins) })]; })), most = Math.max(...counted.values());
  return counted.get(now) === most ? now : CAGE_AXES.find(axis => counted.get(axis) === most)!;
}
/** On which side of the plane the hand is, by the parts `items` it has: that of the last one that lies on a side (1:
 * farther along the axis; -1), or 0 where each is its own twin and lies across the plane. */
export function cageSide(record: Cage, part: CagePart, items: readonly number[], mirror: CageMirror): 1 | -1 | 0 {
  const over = CAGE_AXES.indexOf(mirror.axis), twins = cageTwinParts(record, part, mirror.twins);
  for (const item of [...items].reverse()) {
    const ids = cagePartPoints(record, part, item), off = ids.reduce((sum, id) => sum + record.verts[id][over] - mirror.at, 0);
    if (twins[item] !== item && off) return off > 0 ? 1 : -1;
  }
  return 0;
}

/** How near each other the shares of a point and its twin in the hand's move are (as a part of the larger) to be one and
 * the same: both chosen, or both as far from what is chosen, but for how finely the surface is measured. */
const AS_MUCH = .05;
/**
 * `after`, which is `before` with some of its points moved, with the move carried out on the other side as well.
 *
 * `share`: how much of the hand's move each point was to take (none, for one it does not hold; below zero, for one that
 * moves alone, as if it had no twin). Of a point and its twin the one with the larger share leads, and the other does the
 * same in the mirror. Where both have as much, the one on the hand's side leads (`side`, cageSide): with both ears chosen,
 * dragging the left one out takes the right one out too. A point on the plane stays on it. Where all that is chosen lies
 * across the plane there is no leading side (0): each pair does the mean of its two moves, so that a nose moved sideways,
 * which stays, does not draw the cheeks together.
 *
 * A pinned point stays. Its twin goes with the hand where the hand has it, and stays as well where the pinned one leads.
 */
export function cageMirrored(before: CageRecord, after: CageRecord, { axis, twins }: CageMirror, share: (id: number) => number, side: 1 | -1 | 0): CageRecord {
  if (after === before) return after;
  const over = CAGE_AXES.indexOf(axis), pinned = pinnedPoints(before), verts = after.verts.slice() as CageRecord['verts'];
  const gone = (id: number) => after.verts[id].map((value, k) => value - before.verts[id][k]), mirrored = (way: number[]) => way.map((value, k) => k === over ? -value : value);
  /** Whether `id` leads its twin (above zero), follows it (below), or neither. */
  const leads = (id: number, twin: number) => {
    const own = share(id), other = share(twin);
    if (id === twin || !side) return 0;
    if (Math.abs(own - other) > AS_MUCH * Math.max(own, other)) return own - other;
    return side * (before.verts[id][over] - before.verts[twin][over]) || twin - id;
  };
  before.verts.forEach((place, id) => {
    const twin = twins[id];
    if (!(twin >= 0) || pinned.has(id) || share(id) < 0 || share(twin) < 0 || after.verts[id] === place && after.verts[twin] === before.verts[twin]) return;
    const lead = leads(id, twin);
    if (lead > 0 || !lead && pinned.has(twin)) return;
    const across = mirrored(gone(twin)), way = lead < 0 ? across : gone(id).map((value, k) => (value + across[k]) / 2);
    verts[id] = place.map((value, k) => value + way[k]) as CageRecord['verts'][number];
  });
  return { ...after, verts };
}
