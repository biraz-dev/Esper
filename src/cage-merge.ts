import type { CageLabTopology, CageModel, CageModule, CageScripts } from './cage-module';
import { CAGE_SLIDE_ACROSS, type CageRail } from './cage-tools';

// The Cage's Slide, the helper's side (docs/cage-in-esper.md, "Slide"): the rails a loop of edges slides along, which
// are the lab's own (cage/edge-slide.js and the engine's plan), and the merge of a loop into the next, which the lab
// does not have and is written here. A merge takes the loop's points out of the cage, joins the cells on either side
// of it, and keeps the form as it was: the cage's surface from before is laid over the new, simpler cage as the lab's
// own stored offsets (`detail`), the way its Loop cut keeps the form the other way round.

const edgeKey = (a: number, b: number) => a < b ? `${a}/${b}` : `${b}/${a}`;

/**
 * The loop of edges through `edge` on a cage's outside (`surface`: its faces, four points each, in order round the
 * face): from each end the loop goes on by the edge opposite, across a point where four faces meet, and stops at any
 * other point, at an edge that two faces do not share, or when it has come round. The edge alone where it goes
 * nowhere, and nothing where it is no edge of the outside.
 */
export function cageLoopThrough(surface: readonly (readonly number[])[], edge: readonly number[]): number[][] {
  const faces = new Map<string, (readonly number[])[]>(), beside = new Map<number, Set<number>>();
  for (const face of surface) face.forEach((a, side) => {
    const b = face[(side + 1) % face.length], key = edgeKey(a, b);
    faces.set(key, [...(faces.get(key) ?? []), face]);
    beside.set(a, (beside.get(a) ?? new Set()).add(b));
    beside.set(b, (beside.get(b) ?? new Set()).add(a));
  });
  const [first, second] = edge;
  if (!faces.has(edgeKey(first, second))) return [];
  const loop = new Map<string, number[]>([[edgeKey(first, second), [first, second]]]);
  /** The point the loop goes on to from `b`, having come from `a`. */
  const onward = (a: number, b: number): number | undefined => {
    const around = beside.get(b)!, shared = faces.get(edgeKey(a, b))!;
    if (shared.length !== 2) return undefined;
    const taken = new Set([a]);
    for (const face of shared) for (const id of face) if (around.has(id)) taken.add(id);
    const left = [...around].filter(id => !taken.has(id));
    return left.length === 1 ? left[0] : undefined;
  };
  for (let [a, b] of [[first, second], [second, first]]) {
    for (;;) {
      const c = onward(a, b);
      if (c === undefined || loop.has(edgeKey(b, c))) break;
      loop.set(edgeKey(b, c), [b, c]);
      [a, b] = [b, c];
    }
  }
  return [...loop.values()];
}

/**
 * What the chosen edges slide as: the loop through each (cageLoopThrough), together, and the rails the engine plans
 * for them; or, where the engine cannot slide that, the chosen edges by themselves. It throws, in the lab's words,
 * where neither can slide.
 */
export function cageSlidePlan(scripts: CageScripts, cage: CageModule, model: CageModel, chosen: readonly (readonly number[])[]): { rails: CageRail[]; edges: number[][] } {
  const surface = (scripts.Cage.topology(model) as CageLabTopology).surface.map(face => face.ids);
  const loops = new Map<string, number[]>();
  for (const edge of chosen) for (const [a, b] of cageLoopThrough(surface, edge)) loops.set(edgeKey(a, b), [a, b]);
  if (!loops.size) throw new Error('Choose edges of the cage\'s outside to slide.');
  const rails = (edges: number[][]) => cage.slide(model, edges).rails.map(([minus, id, plus]) => [minus, id, plus] as CageRail);
  const whole = [...loops.values()], asked = chosen.map(([a, b]) => [a, b]);
  try { return { rails: rails(whole), edges: whole }; } catch (error) { if (whole.length <= asked.length) throw error; }
  return { rails: rails(asked), edges: asked };
}

/**
 * What slides as the twin of the loop of `plan`, with Symmetry on (`twins`: every point's, cage-symmetry.ts): the rails of
 * its points' twins. None where part of it has no twin, where the loop is its own twin, and where the twins are no loop
 * that the engine slides by those same rails (a handle joined across below and open above: every point has its twin, and
 * yet above there is no loop round a limb).
 * It throws where the loop's two sides would go opposite ways: one that lies in the middle plane, whatever lies on either
 * side of it (each of its points is its own twin, and would leave the plane), or that crosses it.
 */
export function cageTwinRails(scripts: CageScripts, cage: CageModule, model: CageModel, { rails, edges }: { rails: CageRail[]; edges: number[][] }, twins: readonly number[]): CageRail[] {
  const across = (rail: readonly number[]) => rail.map(id => twins[id]) as CageRail, had = new Map(rails.map(rail => [rail[1], rail])), mirrored = rails.map(across);
  if (rails.every(([, id]) => twins[id] === id) || mirrored.some(rail => had.get(rail[1])?.some((id, end) => rail[end] >= 0 && id !== rail[end]))) throw new Error(CAGE_SLIDE_ACROSS);
  if (mirrored.some(rail => !rail.every(id => id >= 0))) return [];
  const others = mirrored.filter(rail => !had.has(rail[1]));
  if (!others.length) return [];
  let own: CageRail[];
  try { own = cageSlidePlan(scripts, cage, model, edges.map(across)).rails; } catch { return []; }
  const found = new Map(own.map(rail => [rail[1], rail]));
  const same = ([minus, id, plus]: CageRail) => { const rail = found.get(id); return !!rail && (rail[0] === minus && rail[2] === plus || rail[0] === plus && rail[2] === minus); };
  return own.length === rails.length && mirrored.every(same) ? others : [];
}

/** Why a merge is refused where the edges slid are no whole loop. */
export const CAGE_MERGE_PART = 'Only a whole loop can be merged with the next · This one stops part way round the cage';

/**
 * The cage with every sliding point (`rails`) taken out, each cell that lay between it and the point it slid onto
 * (`side`: 1 the rails' far ends, -1 their near ends) gone, and the cells beyond it reaching to that point in its
 * place; points renumbered, creases and pins with them. A crease along the loop itself goes with the loop. `from` tells
 * each new point's old number, `onto` each old point's place in the old numbers. The stored surface is left out: the
 * caller lays it anew. It throws where the points are no whole layer of the cage (a wedge would be left).
 */
export function cageCollapsed(model: CageModel, rails: readonly CageRail[], side: 1 | -1): { model: CageModel; from: number[]; onto: number[] } {
  const onto = model.verts.map((_, id) => id);
  for (const [minus, id, plus] of rails) onto[id] = side > 0 ? plus : minus;
  const moving = new Set(rails.map(rail => rail[1]));
  if (rails.some(([, id]) => moving.has(onto[id]))) throw new Error(CAGE_MERGE_PART);
  const from = model.verts.map((_, id) => id).filter(id => !moving.has(id)), renumbered = new Map(from.map((id, index) => [id, index]));
  const cells: number[][] = [];
  for (const cell of model.cells) {
    const mapped = cell.map(id => onto[id]), distinct = new Set(mapped).size;
    if (distinct === 8) cells.push(mapped.map(id => renumbered.get(id)!));
    // (A cell between the loop and the next has its eight points fall on four: it is gone. Anything else is a wedge.)
    else if (distinct !== 4 || cell.filter(id => moving.has(id)).length !== 4) throw new Error(CAGE_MERGE_PART);
  }
  if (!cells.length) throw new Error(CAGE_MERGE_PART);
  const creases: Record<string, number> = {};
  for (const [key, weight] of Object.entries(model.creases)) {
    const [a, b] = key.split('/').map(Number);
    if (moving.has(a) && moving.has(b) || onto[a] === onto[b]) continue;
    const next = edgeKey(renumbered.get(onto[a])!, renumbered.get(onto[b])!);
    creases[next] = Math.max(creases[next] ?? 0, weight);
  }
  const next: CageModel = { ...model, verts: from.map(id => [...model.verts[id]]), cells, creases };
  delete next.detail; delete next.frozen; delete next.junctions;
  if (Array.isArray(model.pins)) {
    const pins = (model.pins as unknown[]).map(Number).filter(id => renumbered.has(id)).map(id => renumbered.get(id)!);
    if (pins.length) next.pins = pins; else delete next.pins;
  }
  return { model: next, from, onto };
}

/** The ends (1, -1: cageCollapsed) at which the loop of `rails`, and its twin of `others`, cannot be merged into the next, being
 * no whole layer of the cage: asked with the rails, so that the page promises nothing there. */
export function cageMergeStops(model: CageModel, rails: readonly CageRail[], others: readonly CageRail[]): (1 | -1)[] {
  const mine = new Set(rails.map(rail => rail[1]));
  return ([1, -1] as const).filter(side => {
    try {
      const { model: next, from, onto } = cageCollapsed(model, rails, side), now = new Map(from.map((id, index) => [id, index]));
      // (One that comes on its twin there becomes one with it: cageMerged, `middle`.)
      if (!others.some(rail => mine.has(rail[side > 0 ? 2 : 0]))) cageCollapsed(next, others.map(rail => rail.map(id => now.get(onto[id])!) as CageRail), side);
      return false;
    } catch { return true; }
  });
}

/** A cage with a loop merged away, the edges of the loop it went into, and each point's number `now` (of one that went,
 * the number of the point it went onto). */
export type CageMergedLoop = { model: CageModel; edges: number[][]; now: number[] };
type Patches = { vertices: number[][]; grids: ArrayLike<number>[]; n: number };
type Face = { ids: number[]; grid: ArrayLike<number> };

/**
 * The cage with the loop that slides along `rails` merged into the next loop on `side` (cageCollapsed), its form as it
 * was. The form is kept as the lab keeps one through its own edits, in `detail`: for every place of the new cage's
 * own surface (its charts: cage/subdivision.js patches), how far the surface from before lies from it. A face that
 * now reaches across where the loop was takes its surface from the two faces it replaces, shared out by the lengths
 * of the cage's edges there. Where the new cage's surface is the old one already (a loop that a Loop cut made and nothing moved),
 * nothing is stored. Local junction widths are carried by the engine, as through the lab's edits.
 *
 * `middle`: the two loops meet half way and become one there (a loop and its twin, with Symmetry on). The faces on either
 * side then reach over half of the layer that is gone.
 */
export function cageMerged(scripts: CageScripts, model: CageModel, rails: readonly CageRail[], side: 1 | -1, middle = false): CageMergedLoop {
  const { Cage, Subdivision } = scripts;
  const base = Cage.checkpoint(model);
  delete base.frozen;
  const { model: next, from, onto } = cageCollapsed(base, rails, side), renumbered = new Map(from.map((id, index) => [id, index]));
  const moving = new Set(rails.map(rail => rail[1]));
  // (Each point of the layer that goes, and the one across it that it comes to; with `middle` those come as well.)
  const across = new Map(rails.map(([, id]) => [id, onto[id]] as const)), part = middle ? .5 : 1;
  if (middle) for (const [id, to] of [...across]) {
    across.set(to, id);
    next.verts[renumbered.get(to)!] = [0, 1, 2].map(axis => (base.verts[id][axis] + base.verts[to][axis]) / 2) as CageModel['verts'][number];
  }
  const before = Cage.topology(base) as CageLabTopology, after = Cage.topology(next) as CageLabTopology;
  if (base.junctions) Cage.transferJunctions(base, next);
  const old = Subdivision.patches(Cage.pack(base, before)) as Patches;
  const oldFaces = new Map<string, Face>(), mapped = new Map<string, Face[]>();
  before.surface.forEach((face, index) => {
    const entry = { ids: face.ids, grid: old.grids[index] }, to = face.ids.map(id => onto[id]);
    oldFaces.set(Cage.key(face.ids), entry);
    if (new Set(to).size === 4) mapped.set(Cage.key(to), [...(mapped.get(Cage.key(to)) ?? []), entry]);
  });
  // (The surface before, at a place of one of its faces given by the weights of the face's corners.)
  const stride = old.n + 1;
  const sampled = (face: Face, weights: Map<number, number>): number[] => {
    const w = face.ids.map(id => weights.get(id) ?? 0);
    const u = Math.min(1, Math.max(0, w[1] + w[2])) * old.n, v = Math.min(1, Math.max(0, w[2] + w[3])) * old.n;
    const i = Math.min(old.n - 1, Math.floor(u)), j = Math.min(old.n - 1, Math.floor(v)), fu = u - i, fv = v - j;
    const at = (di: number, dj: number) => old.vertices[face.grid[(j + dj) * stride + i + di]];
    const a = at(0, 0), b = at(1, 0), c = at(0, 1), d = at(1, 1);
    return [0, 1, 2].map(axis => (a[axis] * (1 - fu) + b[axis] * fu) * (1 - fv) + (c[axis] * (1 - fu) + d[axis] * fu) * fv);
  };
  const length = (a: number, b: number) => Math.hypot(...base.verts[a].map((x, axis) => x - base.verts[b][axis]));
  const plain = Subdivision.patches(Cage.pack(next, after)) as Patches;
  const detail: Record<string, number[]> = {};
  let most = 0, size = 0;
  for (const point of base.verts) size = Math.max(size, ...point.map(Math.abs));
  after.surface.forEach((face, index) => {
    // The face's corners by their old numbers; the old face it stands for, corner for corner (`was`).
    const corners = face.ids.map(id => from[id]), sources = mapped.get(Cage.key(corners)) ?? [];
    if (sources.length !== 1) throw new Error('The form here cannot be carried across the merge.');
    const source = sources[0], was = corners.map(corner => source.ids.find(id => onto[id] === corner)!);
    // The side across which it now reaches over a face that is gone: that face (`sliver`), and the share of the way
    // that is the old face's, at each end of the side.
    let reach: { k: number; sliver: Face; far: number[]; share: number[] } | undefined;
    // (The side whose two ends slid, where the face had the loop for one edge. A face that only touches the loop at a
    // corner, beside a branch, has no such side. And no layer that slides is an end of the cage: the engine plans no
    // rails for one, so no face has all four corners slid.)
    for (let k = 0; k < 4 && !reach; k++) {
      const ends = [was[k], was[(k + 1) % 4]];
      if (!ends.every(id => across.has(id)) || was.filter(id => across.has(id)).length !== 2) continue;
      const far = ends.map(id => across.get(id)!), sliver = oldFaces.get(Cage.key([...ends, ...far]));
      if (!sliver) continue;
      const behind = [was[(k + 3) % 4], was[(k + 2) % 4]];
      reach = { k, sliver, far, share: ends.map((id, end) => {
        const own = length(behind[end], id), gone = part * length(id, far[end]);
        return own + gone > 0 ? own / (own + gone) : 1;
      }) };
    }
    const grid = plain.grids[index], offsets = new Array<number>(3 * grid.length);
    for (let j = 0; j < grid.length; j++) {
      const u = (j % (plain.n + 1)) / plain.n, v = Math.floor(j / (plain.n + 1)) / plain.n;
      const w = [(1 - u) * (1 - v), u * (1 - v), u * v, (1 - u) * v];
      let point: number[];
      // (A face that only touches the loop at a corner, beside a branch, keeps its old surface whole. Leaning it after
      // the corner, to where the next loop's point sat, was tried and is worse: the faces beside it reach that point
      // along the old edge and back, so there is nothing for it to cover there.)
      if (!reach) point = sampled(source, new Map(was.map((id, k) => [id, w[k]])));
      else {
        const { k, sliver, far, share } = reach, k1 = (k + 1) % 4, k2 = (k + 2) % 4, k3 = (k + 3) % 4;
        // (Along the side, and from the side opposite towards it.)
        const r = w[k1] + w[k2], s = w[k] + w[k1], t = share[0] * (1 - r) + share[1] * r;
        if (s <= t || t >= 1) {
          const q = t > 0 ? Math.min(1, s / t) : 1;
          point = sampled(source, new Map([[was[k], (1 - r) * q], [was[k1], r * q], [was[k2], r * (1 - q)], [was[k3], (1 - r) * (1 - q)]]));
        } else {
          const q = part * (s - t) / (1 - t);
          point = sampled(sliver, new Map([[far[0], (1 - r) * q], [far[1], r * q], [was[k1], r * (1 - q)], [was[k], (1 - r) * (1 - q)]]));
        }
      }
      const natural = plain.vertices[grid[j]];
      for (let axis = 0; axis < 3; axis++) {
        const offset = point[axis] - natural[axis];
        offsets[3 * j + axis] = offset;
        most = Math.max(most, Math.abs(offset));
      }
    }
    detail[Cage.key(face.ids)] = offsets;
  });
  if (most > 1e-6 * (size || 1)) next.detail = detail;
  // The loop it was merged into, to be chosen: the edges the slid loop's own edges fell on.
  const edges = new Map<string, number[]>();
  for (const { ids } of before.edges) {
    if (!ids.every(id => moving.has(id))) continue;
    const [a, b] = ids.map(id => renumbered.get(onto[id])!);
    if (a !== b) edges.set(edgeKey(a, b), [a, b]);
  }
  return { model: next, edges: [...edges.values()], now: onto.map(id => renumbered.get(id)!) };
}

/**
 * The loop of `rails` merged into the next, and its twin of `others` (Symmetry, cage-symmetry.ts) into the next there:
 * one after the other, so that each is a merge that could be made by itself. (Taken out together, two chains that both
 * stop part way can make a whole layer between them, the end of a handle, say: it would go, and its form with it.) The
 * first loop's edges are given back.
 */
export function cageMergedBoth(scripts: CageScripts, model: CageModel, rails: readonly CageRail[], others: readonly CageRail[], side: 1 | -1): CageMergedLoop {
  const first = cageMerged(scripts, model, rails, side), second = cageMerged(scripts, first.model, others.map(rail => rail.map(id => first.now[id]) as CageRail), side);
  return { model: second.model, edges: first.edges.map(ids => ids.map(id => second.now[id])), now: first.now.map(id => second.now[id]) };
}
