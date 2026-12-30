import { pinnedPoints } from './cage-edit';
import { cageOuterEdges, cageOuterFaces, cagePartKey, cagePartPoints, type CagePart } from './cage-parts';
import type { CageRecord } from './cage-record';
import type { CageEdited } from './cage-tools';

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
 * other's. Where more than one point does (two limbs touch, or a side has met its twin in the middle), the cage's edges say
 * which, going on from the points farthest from the plane. And a point alone proves nothing: it has a
 * twin as part of a face of the cage, inside or out, that has one whole. (Of a form that is not alike at all, a few points
 * lie near where others are mirrored.) Farther off than that, a twin is taken where the cage itself says so: next to such
 * twins, and with every face at it having its own.
 */
export function cageTwins({ cells, verts }: Cage, axis: CageAxis, at = 0): Int32Array {
  const twins = new Int32Array(verts.length).fill(-1), over = CAGE_AXES.indexOf(axis), beside = cageBeside({ cells, verts });
  const far = (a: ArrayLike<number>, b: ArrayLike<number>) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const same = SAME_PLACE * cageSize({ cells, verts });
  // (Each point's edges by their length, shortest first, those of no length left out: a cell just opened has some.)
  const edges = verts.map((place, id) => [...beside[id]].map(other => far(place, verts[other])).filter(long => long > same).sort((a, b) => a - b));
  const mirrored = verts.map(place => place.map((value, k) => k === over ? 2 * at - value : value)), aside = verts.map(place => Math.abs(place[over] - at));
  const pair = (a: number, b: number) => { twins[a] = b; twins[b] = a; }, held = (a: number, b: number) => [...beside[a]].filter(id => twins[id] >= 0 && beside[b].has(twins[id])).length;
  /** Pairs points without a twin that lie within `room` of each other (either way round the same: as far from here to there
   * mirrored as from there to here), and have `least` neighbours that are twins already. Of several, first the pair with
   * the most of those, then the nearest, then the one farthest from the plane, then two points before one with itself (in the
   * plane both lie as near), then the first. */
  const pairUp = (room: readonly number[], least: number) => {
    const could = mirrored.map((place, a) => twins[a] >= 0 ? [] : verts.flatMap((other, b) => { const apart = twins[b] >= 0 ? Infinity : far(place, other); return apart <= Math.min(room[a], room[b]) ? [{ b, apart }] : []; }));
    if (!least) could.forEach((found, a) => { if (found.length === 1 && could[found[0].b].length === 1) pair(a, found[0].b); });
    for (;;) {
      let best: { a: number; b: number; held: number; apart: number } | undefined;
      const before = (a: number, b: number, all: number, apart: number) => {
        if (!best || all !== best.held) return !best || all > best.held;
        if (Math.abs(apart - best.apart) > same) return apart < best.apart;
        return Math.abs(aside[a] - aside[best.a]) > same ? aside[a] > aside[best.a] : a !== b && best.a === best.b;
      };
      could.forEach((found, a) => { if (twins[a] < 0) for (const { b, apart } of found) {
        if (twins[b] >= 0) continue;
        const all = held(a, b);
        if (all >= least && before(a, b, all, apart)) best = { a, b, held: all, apart };
      } });
      if (!best) return;
      pair(best.a, best.b);
    }
  };
  const faces = cells.flatMap(cell => FACES.map(slots => slots.map(slot => cell[slot]))), known = new Set(faces.map(cagePartKey)), whole = (face: readonly number[]) => known.has(cagePartKey(face.map(id => twins[id])));
  /** What lies within `room` of where the other is mirrored, of a point one face that has its twin at the least (`all`: every
   * one); and then, from there along the cage, what lies as near as its longest edge allows, every face at the point having
   * its twin. */
  const take = (room: readonly number[], all: boolean) => {
    pairUp(room, 0);
    const [proved, not] = [true, false].map(has => new Set(faces.filter(face => whole(face) === has).flat())), loose = (id: number) => !proved.has(id) || all && not.has(id);
    twins.map((twin, id) => twin < 0 || loose(id) || loose(twin) ? -1 : twin).forEach((twin, id) => { twins[id] = twin; });
    const sure = twins.map(twin => twin >= 0 ? 1 : 0);
    if (!sure.some(Boolean) || sure.every(Boolean)) return;
    pairUp(edges.map(each => each.length ? TWIN_NEAR * each[each.length - 1] : 0), 1);
    const uneven = new Set(faces.filter(face => !whole(face)).flat());
    twins.map((twin, id) => twin >= 0 && !(sure[id] && sure[twin]) && (uneven.has(id) || uneven.has(twin)) ? -1 : twin).forEach((twin, id) => { twins[id] = twin; });
  };
  // (Exactly alike first, and on from there. A face nudged out by 2 mm and then pulled out by 2 more has its old corners
  // where the other side's new ones are mirrored: by nearness alone they would be taken for each other's.)
  take(edges.map(() => same), true);
  take(edges.map(each => each.length ? Math.max(same, TWIN_NEAR * each[0]) : same), false);
  return twins;
}

/** The points that the cage's edges lead to from each. */
function cageBeside({ cells, verts }: Cage): Set<number>[] {
  const beside = verts.map(() => new Set<number>());
  for (const cell of cells) cell.forEach((id, slot) => { for (const bit of [1, 2, 4]) beside[id].add(cell[slot ^ bit]); });
  return beside;
}
/** The twin of each part of a kind, by number: of a point as `twins` has it, of an edge or a face the one of its points'
 * twins; itself where it lies across the plane, -1 where it has none. */
export function cageTwinParts(record: Cage, part: CagePart, twins: ArrayLike<number>): ArrayLike<number> {
  if (part === 'point') return twins;
  const all: readonly (readonly number[])[] = part === 'edge' ? cageOuterEdges(record) : cageOuterFaces(record), numbered = new Map(all.map((ids, index) => [cagePartKey(ids), index]));
  return all.map(ids => numbered.get(cagePartKey(ids.map(id => twins[id]))) ?? -1);
}
/**
 * The twins of a cage whose faces have just been opened for a pull (cage-build.ts `open`: `asked`, by their numbers in
 * `record`, twins with them), told by the twins its points had (`twins`): a new point's twin is, on the twin of its face, the
 * one that left the twin of the point it left. (Until the hand moves them the new points lie on the old ones, and in the middle
 * plane on each other's twins as well: where they lie does not say whose is whose.)
 */
export function cageOpenedTwins(record: Cage, twins: ArrayLike<number>, asked: readonly number[], { model, chosen, opened = [] }: Pick<CageEdited, 'model' | 'chosen' | 'opened'>): Int32Array {
  const next = new Int32Array(model.verts.length).fill(-1), faces = cageTwinParts(record, 'face', twins), left = new Map(opened.map(({ cap, source }) => [cap, source]));
  next.set(twins);
  chosen.forEach((ids, i) => {
    const across = chosen[asked.indexOf(faces[asked[i]])];
    for (const id of ids) { const twin = across?.find(other => left.get(other) === twins[left.get(id)!]); if (twin !== undefined) next[id] = twin; }
  });
  return next;
}
/** The symmetry of a cage across `axis`: about the middle of its own space, or, for a cage whose points have all been moved
 * aside, about the plane that gives more of them a twin: the middle of the box they fill, where it gives most of them one;
 * or the plane that most points lie on or are mirrored in exactly (which one point pulled out of place does not shift),
 * where it gives three quarters of them one. (A limb with one half pulled about is alike there about the middle of the
 * other half, which is nobody's symmetry.) */
export function cageMirror(record: Cage, axis: CageAxis): CageMirror {
  const over = CAGE_AXES.indexOf(axis), along = record.verts.map(place => place[over]), about = (at: number): CageMirror => ({ axis, at, twins: cageTwins(record, axis, at) });
  let best = about(0), most = cageTwinned(best);
  if (most === along.length) return best;
  const middle = along.length ? (Math.min(...along) + Math.max(...along)) / 2 : 0, room = SAME_PLACE * cageSize(record);
  for (const [at, least] of [[middle, Math.floor(.5 * along.length) + 1], [cageMiddle(record, over, room), Math.ceil(.75 * along.length)]]) {
    if (Math.abs(at) <= room) continue;
    const other = about(at), twinned = cageTwinned(other);
    if (twinned > most && twinned >= least) { best = other; most = twinned; }
  }
  return best;
}
/** The longest side of the box a cage's points fill. */
function cageSize({ verts }: Cage): number {
  let least = Infinity, most = -Infinity;
  for (const place of verts) for (const value of place) { least = Math.min(least, value); most = Math.max(most, value); }
  return verts.length ? most - least : 0;
}
/** Where a plane square to the axis numbered `over` has the most points on it, or each other's mirror image in it, to
 * within `room`: 0 where there is no such place. */
function cageMiddle({ verts }: Cage, over: number, room: number): number {
  const [u, v] = [0, 1, 2].filter(k => k !== over), counted = new Map<number, number>(), step = 2 * room || 1;
  let best = 0, most = 0;
  verts.forEach((a, i) => { for (let j = i; j < verts.length; j++) {
    const b = verts[j];
    if (Math.abs(a[u] - b[u]) > room || Math.abs(a[v] - b[v]) > room) continue;
    // (Each place counts for the step it lies in and the one beside it that it is nearer to, so that no edge between two
    // steps parts those of one plane.)
    const at = (a[over] + b[over]) / 2, slot = Math.round(at / step);
    for (const key of [slot, slot + (at / step > slot ? 1 : -1)]) {
      const now = (counted.get(key) ?? 0) + (i === j ? 1 : 2);
      counted.set(key, now);
      if (now > most) { most = now; best = at; }
    }
  } });
  return best;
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
 * farther along the axis; -1), or 0 where each is its own twin and lies across the plane. (One of two twins that both lie
 * in the plane, as a loop slid onto its twin leaves them, is on neither side, and the hand has it all the same: on the side
 * that it belongs to, cageAhead.) */
export function cageSide(record: Cage, part: CagePart, items: readonly number[], mirror: CageMirror): 1 | -1 | 0 {
  const twins = cageTwinParts(record, part, mirror.twins);
  let met: number | undefined;
  for (const item of [...items].reverse()) {
    if (twins[item] === item) continue;
    const off = cageOffPlane(record, part, item, mirror);
    if (off) return off > 0 ? 1 : -1;
    if (twins[item] >= 0) met ??= item;
  }
  return met === undefined ? 0 : partAhead(record, part, met, cageAhead(record, mirror)) < 0 ? -1 : 1;
}
/** How far from the plane a part lies, along the axis: the mean of its points; nothing for one that lies in it. */
function cageOffPlane(record: Cage, part: CagePart, item: number, { axis, at }: CageMirror): number {
  const over = CAGE_AXES.indexOf(axis), ids = cagePartPoints(record, part, item), off = ids.reduce((sum, id) => sum + record.verts[id][over] - at, 0) / Math.max(1, ids.length);
  return Math.abs(off) > SAME_PLACE * cageSize(record) ? off : 0;
}
/** How much farther along the axis a point lies than its twin; below zero, the twin lies farther. Two that lie in one place,
 * as a typed 0 leaves them, are told apart all the same, each by the side it belongs to: the one that the cage's edges lead
 * to from it, but not over to its twin or through a point that is its own. (By the two's own numbers one end of an edge would
 * be on one side and its other end on the other, and a move of both sides would part them.) */
export function cageAhead(record: Cage, { axis, twins }: CageMirror): (id: number) => number {
  const { verts } = record, over = CAGE_AXES.indexOf(axis), same = SAME_PLACE * cageSize(record), apart = (id: number) => verts[id][over] - verts[twins[id]][over], sides = new Map<number, { off: number; first: number }>();
  let beside: Set<number>[] | undefined;
  /** All that the edges lead to from `id`: how much farther than its twins that lies, and the first of its points. */
  const side = (id: number) => {
    if (!sides.has(id)) {
      const all = new Set([id]), lead = beside ??= cageBeside(record);
      for (const from of all) for (const to of lead[from]) if (twins[to] >= 0 && twins[to] !== to && twins[to] !== from) all.add(to);
      const told = { off: [...all].reduce((sum, one) => sum + apart(one), 0), first: Math.min(...all) };
      for (const one of all) sides.set(one, told);
    }
    return sides.get(id)!;
  };
  return id => {
    const twin = twins[id], off = apart(id);
    if (twin === id || Math.abs(off) > same) return off;
    const [a, b] = id < twin ? [id, twin] : [twin, id], far = side(a).off;
    return Math.sign(Math.abs(far) > same ? far : side(b).first - side(a).first || 1) * (id === a ? same : -same);
  };
}
/** The same of a part that has a twin: its points' together. */
const partAhead = (record: Cage, part: CagePart, item: number, ahead: (id: number) => number) => cagePartPoints(record, part, item).reduce((sum, id) => sum + ahead(id), 0);
/** Those of `items` that the hand has itself: of a part and its twin both chosen, the one on the hand's side (`side`,
 * cageSide), which the other mirrors. */
export function cageLedParts(record: Cage, part: CagePart, items: readonly number[], mirror: CageMirror, side = cageSide(record, part, items, mirror)): number[] {
  const twins = cageTwinParts(record, part, mirror.twins), had = new Set(items), ahead = cageAhead(record, mirror);
  return items.filter(item => twins[item] === item || !had.has(twins[item]) || (side * partAhead(record, part, item, ahead) || twins[item] - item) > 0);
}
/** The parts `items` as they are chosen with Symmetry: on one side, that of the part chosen last (cageSide). One on the
 * other side goes over to its twin, unless that is chosen too, or it has none. Two parts chosen side by side across from
 * each other, each to be led from its own side, would tear the corners they share between them. */
export function cageOneSided(record: Cage, part: CagePart, items: readonly number[], mirror: CageMirror): number[] {
  const twins = cageTwinParts(record, part, mirror.twins), side = cageSide(record, part, items, mirror), had = new Set(items), ahead = cageAhead(record, mirror);
  return items.map(item => side && twins[item] >= 0 && !had.has(twins[item]) && side * (cageOffPlane(record, part, item, mirror) || partAhead(record, part, item, ahead)) < 0 ? twins[item] : item);
}

/** Those of `items` that have no twin and lie on the other side from the hand (`side`). Where one of the others has a twin,
 * their neighbours there are twins of what the hand has, and go as its mirror image: so must they, or the corners they share
 * with those are torn. */
export function cageStrays(record: Cage, part: CagePart, items: readonly number[], mirror: CageMirror, side: 1 | -1 | 0): number[] {
  const twins = cageTwinParts(record, part, mirror.twins);
  return items.filter(item => twins[item] < 0 && side * cageOffPlane(record, part, item, mirror) < 0);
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
 * dragging the left one out takes the right one out too. Where all that is chosen lies across the plane there is no
 * leading side (0): each pair does the mean of its two moves, so that a nose moved sideways, which stays, does not draw the
 * cheeks together. So does a pair of `level` points, those of a part across the plane that is chosen beside an ear.
 *
 * A point on the plane stays on it. One a little beside it, its own twin all the same, can be brought onto it, and goes no
 * farther to either side.
 *
 * A pinned point stays. Its twin goes with the hand where the hand has it, and stays as well where the pinned one leads.
 */
export function cageMirrored(before: CageRecord, after: CageRecord, mirror: CageMirror, share: (id: number) => number, side: 1 | -1 | 0, level?: ReadonlySet<number>): CageRecord {
  if (after === before) return after;
  const { axis, at, twins } = mirror, over = CAGE_AXES.indexOf(axis), ahead = cageAhead(before, mirror), pinned = pinnedPoints(before), verts = after.verts.slice() as CageRecord['verts'];
  const gone = (id: number) => after.verts[id].map((value, k) => value - before.verts[id][k]), mirrored = (way: number[]) => way.map((value, k) => k === over ? -value : value);
  /** Whether `id` leads its twin (above zero), follows it (below), or neither. */
  const leads = (id: number, twin: number) => {
    const own = share(id), other = share(twin);
    if (id === twin || !side || level?.has(id) && level.has(twin)) return 0;
    if (Math.abs(own - other) > AS_MUCH * Math.max(own, other)) return own - other;
    return side * ahead(id);
  };
  before.verts.forEach((place, id) => {
    const twin = twins[id];
    if (!(twin >= 0) || pinned.has(id) || share(id) < 0 || share(twin) < 0 || after.verts[id] === place && after.verts[twin] === before.verts[twin]) return;
    if (id === twin) {
      const off = place[over] - at, now = after.verts[id][over] - at, stays = off > 0 ? Math.min(off, Math.max(0, now)) : Math.max(off, Math.min(0, now));
      verts[id] = after.verts[id].map((value, k) => k === over ? stays === off ? place[k] : at + stays : value) as CageRecord['verts'][number];
      return;
    }
    const lead = leads(id, twin);
    if (lead > 0 || !lead && pinned.has(twin)) return;
    const across = mirrored(gone(twin)), way = lead < 0 ? across : gone(id).map((value, k) => (value + across[k]) / 2);
    verts[id] = place.map((value, k) => value + way[k]) as CageRecord['verts'][number];
  });
  return { ...after, verts };
}
