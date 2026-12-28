import type { CageRecord } from './cage-record';

// A Cage's parts that can be chosen (docs/cage-in-esper.md, stage 2): its points, and the edges and faces of its
// outside, as the lab counts them (cage/cage.js topology: a face of one cell only is outside, and an edge is one of
// such a face's). Nothing inside a cage is chosen. Pure, and read by the page (cage-handles.ts) and by the cage
// helper (cage-module.ts) alike, so that both number a cage's edges and faces the same way.

export type CagePart = 'point' | 'edge' | 'face';
export const CAGE_PARTS: readonly CagePart[] = ['point', 'edge', 'face'];

// cage/cage.js: a cell's six faces by its corners (one bit per local axis).
const FACES = [[0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3], [0, 2, 3, 1], [4, 5, 7, 6]];
/** A part's key as the lab writes it (Cage.key): its point numbers, ascending, joined by "/". */
export const cagePartKey = (ids: readonly number[]) => [...ids].sort((a, b) => a - b).join('/');

type Outside = { faces: number[][]; edges: [number, number][]; sides: { edge: number; back: boolean }[][] };
// (By the cells' own array: a move of points keeps it, so a drag works this out once.)
const outsides = new WeakMap<object, Outside>();
function outside(record: Pick<CageRecord, 'cells'>): Outside {
  let found = outsides.get(record.cells);
  if (found) return found;
  const faces = new Map<string, { ids: number[]; count: number }>();
  for (const cell of record.cells) for (const slots of FACES) {
    const ids = slots.map(slot => cell[slot]), key = cagePartKey(ids), face = faces.get(key);
    if (face) face.count++; else faces.set(key, { ids, count: 1 });
  }
  const edges = new Map<string, [number, number]>(), outer: number[][] = [];
  for (const { ids, count } of faces.values()) {
    if (count !== 1) continue;
    outer.push(ids);
    ids.forEach((a, i) => {
      const b = ids[(i + 1) % 4], key = a < b ? `${a}/${b}` : `${b}/${a}`;
      if (!edges.has(key)) edges.set(key, a < b ? [a, b] : [b, a]);
    });
  }
  const numbered = new Map([...edges.keys()].map((key, index) => [key, index]));
  const sides = outer.map(ids => ids.map((a, i) => { const b = ids[(i + 1) % 4]; return { edge: numbered.get(a < b ? `${a}/${b}` : `${b}/${a}`)!, back: a > b }; }));
  found = { faces: outer, edges: [...edges.values()], sides };
  outsides.set(record.cells, found);
  return found;
}
/** The faces of a cage's outside, each as its four point numbers in order around it. */
export function cageOuterFaces(record: Pick<CageRecord, 'cells'>): number[][] { return outside(record).faces; }
/** The edges of a cage's outer faces, each as two point numbers, the lower first. */
export function cageOuterEdges(record: Pick<CageRecord, 'cells'>): [number, number][] { return outside(record).edges; }
/** Each outer face's four edges in order around it (their numbers in cageOuterEdges), and whether the face runs along
 * each from its higher point to its lower (`back`). */
export function cageFaceEdges(record: Pick<CageRecord, 'cells'>): { edge: number; back: boolean }[][] { return outside(record).sides; }
/** How many parts of a kind a cage has to choose from. */
export function cagePartCount(record: Pick<CageRecord, 'cells' | 'verts'>, part: CagePart): number {
  return part === 'point' ? record.verts.length : part === 'edge' ? outside(record).edges.length : outside(record).faces.length;
}
/** What the Inspector and the selection bar call a Cage's chosen edges or faces, read from the targets of the points
 * they move (cage-handles.ts marks each with `cageChosen`): "2 cage edges". Nothing where points themselves are chosen. */
export function cageChosenLabel(targets: readonly { userData: Record<string, unknown> }[]): string | undefined {
  const chosen = targets[0]?.userData.cageChosen as { part: CagePart; count: number } | undefined;
  return chosen ? `${chosen.count} cage ${chosen.part}${chosen.count === 1 ? '' : 's'}` : undefined;
}
/** The point numbers of one part: itself, an edge's two, a face's four. None for a number out of range. */
export function cagePartPoints(record: Pick<CageRecord, 'cells' | 'verts'>, part: CagePart, item: number): number[] {
  if (!Number.isInteger(item) || item < 0 || item >= cagePartCount(record, part)) return [];
  return part === 'point' ? [item] : part === 'edge' ? [...outside(record).edges[item]] : [...outside(record).faces[item]];
}
/** The points that parts chosen move, each once, in the order first met; with `weights` (one a part, Paint's), each
 * point's is the most any of its parts has. */
export function cagePartsPoints(record: Pick<CageRecord, 'cells' | 'verts'>, part: CagePart, items: readonly number[], weights?: readonly number[]): { ids: number[]; weights: number[] } {
  const weight = new Map<number, number>();
  items.forEach((item, i) => {
    for (const id of cagePartPoints(record, part, item)) weight.set(id, Math.max(weight.get(id) ?? 0, weights?.[i] ?? 1));
  });
  return { ids: [...weight.keys()], weights: [...weight.values()] };
}

/** Where the points `ids` of `before` are in `after`, the same cage with a loop cut in it or merged away, or a part
 * drawn out: the point that stands at the same place, or for one that is gone the nearest left of those next to it
 * along the cage. Never the nearest through space, which may be another finger's. -1 where there is none. */
export function cagePointsAfter(before: Pick<CageRecord, 'cells' | 'verts'>, after: Pick<CageRecord, 'cells' | 'verts'>, ids: readonly number[]): number[] {
  const far = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]), links = cageLinks(before);
  const kept = (id: number) => { const at = before.verts[id]; return !at ? -1 : after.verts[id] && far(after.verts[id], at) < 1e-9 ? id : after.verts.findIndex(place => far(place, at) < 1e-9); };
  const found = new Map<number, number>();
  return ids.map(id => {
    if (found.has(id)) return found.get(id)!;
    let now = kept(id), ring = [id];
    for (const seen = new Set(ring); now < 0 && ring.length;) {
      ring = [...new Set(ring.flatMap(each => links[each] ?? []))].filter(each => !seen.has(each)).sort((one, other) => far(before.verts[one], before.verts[id]) - far(before.verts[other], before.verts[id]));
      for (const each of ring) { seen.add(each); if (now < 0) now = kept(each); }
    }
    found.set(id, now);
    return now;
  });
}

const linked = new WeakMap<object, number[][]>();
/** The points next to each point along the cage: over a side of a face, or straight across one, of any of its cells. */
export function cageLinks(record: Pick<CageRecord, 'cells' | 'verts'>): number[][] {
  let links = linked.get(record.cells);
  if (links && links.length === record.verts.length) return links;
  const sets = record.verts.map(() => new Set<number>());
  for (const cell of record.cells) for (const slots of FACES) for (const a of slots) for (const b of slots) if (cell[a] !== cell[b]) sets[cell[a]]?.add(cell[b]);
  links = sets.map(set => [...set]);
  linked.set(record.cells, links);
  return links;
}
