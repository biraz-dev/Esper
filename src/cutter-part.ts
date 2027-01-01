import * as THREE from 'three';
import { primitiveBounds, primitiveParameters, primitiveShape, sampledContour, type PlacedParameters } from './sdf-primitives';

type Place = [number, number];

/** The box of a cutter drawn in to what its solids can feel of it (`felt`; in the cutter's own units, as all else here):
 * the ends of a prism, a cylinder or a cone, and every side of a box. Undefined where nothing of it lies beyond, or it has
 * no flat ends (a ball, a ring, one with a Bevel, which would go with the end). One that only touches what they can feel is
 * given a thousandth of its size there, where nothing feels it: of no height it is no solid, and the export stopped. */
export function drawnIn(kind: string, value: PlacedParameters, felt: THREE.Box3): THREE.Box3 | undefined {
  const shape = primitiveShape(kind), whole = primitiveBounds(kind, value), box = whole.clone().intersect(felt);
  if (shape === 'sphere' || shape === 'torus' || primitiveParameters(kind, value).bevel) return undefined;
  if (shape !== 'cube') for (const axis of ['x', 'z'] as const) { box.min[axis] = whole.min[axis]; box.max[axis] = whole.max[axis]; }
  if (box.isEmpty()) return undefined;
  const least = Math.max(...box.getSize(new THREE.Vector3()).toArray()) / 1000;
  for (const axis of ['x', 'y', 'z'] as const) {
    box.max[axis] = Math.min(whole.max[axis], Math.max(box.max[axis], box.min[axis] + least));
    box.min[axis] = Math.max(whole.min[axis], Math.min(box.min[axis], box.max[axis] - least));
  }
  return box.equals(whole) ? undefined : box;
}

/** A cutter drawn in to `box`, as a closed surface to be bent: in flat triangles no longer than `longest` where one of
 * `bends` takes hold, and as few as will do beside, which are as true as many. The plain mesher lays the same cells over the
 * whole of a shape, and the cut tools' cutters are as long as the whole scene: a face 440 mm wide came in cells of 8 mm, so
 * that a pull that carried such a cut left a saw-toothed peak in the file (31 December). Longer ones where it would otherwise
 * be more than `most` triangles. (A side that was drawn in is made of few whatever bends it: `box` holds all that ends where
 * the solids are, so none of its corners comes past there, nor anything between them.) Undefined where a bend takes hold of
 * an end of its own whose middle does not see all of its outline: it is then made whole, as any bent shape is. */
export function partSurface(kind: string, value: PlacedParameters, box: THREE.Box3, bends: readonly THREE.Box3[], longest: number, most: number): { points: Float32Array; index: Uint32Array } | undefined {
  const p = primitiveParameters(kind, value), shape = primitiveShape(kind), whole = primitiveBounds(kind, value), { min, max } = box, tall = max.y - min.y;
  const near = bends.filter(bend => bend.intersectsBox(box)), heights = near.map(bend => [bend.min.y, bend.max.y].map(y => Math.min(1, Math.max(0, (y - min.y) / tall))) as Place);
  const held = [min.y === whole.min.y && heights.some(([from]) => from === 0), max.y === whole.max.y && heights.some(([, to]) => to === 1)];
  const drawn = shape === 'cube' ? [max.z < whole.max.z, min.x > whole.min.x, min.z > whole.min.z, max.x < whole.max.x] : [];
  const round = shape === 'cylinder' || shape === 'cone', full = p.sweep >= 360, turn = Math.min(360, p.sweep) * Math.PI / 180;
  const [lower, upper] = [min.y, max.y].map(y => p.bottomRadius + (p.topRadius - p.bottomRadius) * (y / p.height + .5));
  for (let edge = longest, tries = 0; tries < 50; edge *= 1.2, tries++) {
    // Its outline at the lower end and at the upper one, a corner of the one below each of the other. A round one has so many
    // sides that none stands off it by more than a hundredth of an edge.
    const sides = Math.max(24, Math.ceil(turn / 2 * Math.sqrt(50 * Math.max(lower, upper) / edge)));
    const rim = (radius: number): Place[] => [...full ? [] : [[0, 0] as Place], ...Array.from({ length: full ? sides : sides + 1 }, (_, i) => [Math.cos, Math.sin].map(way => radius * way((i / sides - .5) * turn)) as Place)];
    const outline: Place[] = shape === 'cube' ? [[max.x, max.z], [min.x, max.z], [min.x, min.z], [max.x, min.z]] : sampledContour(p.contour);
    const ends = round ? [rim(lower), rim(upper)] : [outline, outline.slice()], around = ends.map(doubled), wide = Math.abs(around[0]) >= Math.abs(around[1]) ? 0 : 1;
    if (!around[wide]) return undefined;
    if (around[wide] < 0) for (const end of ends) end.reverse();
    const point = around.map(area => !area), middles = ends.map(middle), count = ends[0].length, next = (k: number) => (k + 1) % count;
    // The columns: its corners, and the places between them where a bend takes hold (on a cone, as far as they lean there; of
    // an end, anywhere between its middle and them).
    const corners: number[] = [], columns: [Place, Place][] = [];
    for (let k = 0; k < count; k++) {
      const [a, b] = [k, next(k)].map(i => ends.map(end => end[i]) as [Place, Place]), long = Math.max(...a.map((place, end) => Math.hypot(b[end][0] - place[0], b[end][1] - place[1])));
      const along = held[0] || held[1] ? [[0, 1] as Place] : drawn[k] ? [] : near.map((bend, i) => within(between(...a, (heights[i][0] + heights[i][1]) / 2), between(...b, (heights[i][0] + heights[i][1]) / 2), bend, round ? Math.abs(upper - lower) * (heights[i][1] - heights[i][0]) / 2 : 0));
      corners.push(columns.length); for (const t of parted(along, edge / long).slice(0, -1)) columns.push([between(a[0], b[0], t), between(a[1], b[1], t)]);
    }
    // An end that no bend takes hold of is filled with few; one that a bend may move, ring by ring from its middle.
    const rows = parted(heights, edge / tall), inner = ends.map((end, i) => point[i] || !held[i] ? [] : parted([[0, 1]], edge / Math.max(...end.map(([x, z]) => Math.hypot(x - middles[i][0], z - middles[i][1])))).slice(0, -1));
    if (ends.some((end, i) => inner[i].length && end.some((a, k) => !(across(middles[i], a, end[next(k)]) > 1e-9 * around[wide])))) return undefined;
    if (2 * columns.length * Math.max(rows.length, rows.length + inner[0].length + inner[1].length - 2) > most) continue;
    const points: number[] = [], index: number[] = [];
    /** The columns' places at a height, or at an end, drawn in to its middle by `share`; one where they all fall together. */
    const ring = (height: number, share = 1) => {
      const one = !share || height === 0 && point[0] || height === 1 && point[1], first = points.length / 3;
      for (const [a, b] of one ? columns.slice(0, 1) : columns) { const [x, z] = share < 1 ? between(middles[height], between(a, b, height), share) : between(a, b, height); points.push(x, min.y + tall * height, z); }
      return columns.map((_, k) => one ? first : first + k);
    };
    const [bottom, top] = inner.map((shares, end) => shares.map(share => ring(end, share)));
    const side = rows.map(height => ring(height)), rings = [...bottom, ...side, ...top.reverse()];
    for (let i = 0; i + 1 < rings.length; i++) for (let k = 0; k < columns.length; k++) {
      const [a, b] = [rings[i][k], rings[i][(k + 1) % columns.length]], [d, c] = [rings[i + 1][k], rings[i + 1][(k + 1) % columns.length]];
      if (a !== b) index.push(a, c, b); if (c !== d) index.push(a, d, c);
    }
    for (const end of [0, 1]) if (!point[end] && !held[end]) {
      const own = side[end ? side.length - 1 : 0], fill = filled(ends[end], corners, columns.length); if (!fill) return undefined;
      for (const [a, b, c] of fill) index.push(own[a], own[end ? c : b], own[end ? b : c]);
    }
    if (index.length <= most * 3) return { points: Float32Array.from(points), index: Uint32Array.from(index) };
  }
  return undefined;
}

const between = (a: Place, b: Place, share: number): Place => share === 1 ? b : [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share];
/** Twice the area of the triangle a, b, c, and of an outline: above 0 where it turns from x to z. */
const across = (a: Place, b: Place, c: Place) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
const doubled = (outline: Place[]) => outline.reduce((sum, a, i) => sum + across(outline[0], a, outline[(i + 1) % outline.length]), 0);
/** The middle of an outline's area. */
function middle(outline: Place[]): Place {
  const all = doubled(outline), [o] = outline; if (!all) return o;
  return [0, 1].map(axis => outline.reduce((sum, a, i) => { const b = outline[(i + 1) % outline.length]; return sum + across(o, a, b) * (o[axis] + a[axis] + b[axis]) / 3; }, 0) / all) as Place;
}
/** From where to where, as shares of the way from a to b, that lies within a box grown by `slack`; from 1 to 0 where none does. */
function within(a: Place, b: Place, { min, max }: THREE.Box3, slack: number): Place {
  let from = 0, to = 1;
  for (const [axis, low, high] of [[0, min.x - slack, max.x + slack], [1, min.z - slack, max.z + slack]]) {
    const way = b[axis] - a[axis];
    if (!way) { if (a[axis] < low || a[axis] > high) return [1, 0]; continue; }
    const [s, t] = [(low - a[axis]) / way, (high - a[axis]) / way]; from = Math.max(from, Math.min(s, t)); to = Math.min(to, Math.max(s, t));
  }
  return [from, to];
}
/** The places from 0 to 1 that part each of `stretches` evenly, none farther from the next than `step`, and nothing between them. */
function parted(stretches: Place[], step: number): number[] {
  const places = [0], sorted = stretches.map(([from, to]) => [Math.max(0, from), Math.min(1, to)]).filter(([from, to]) => to > from).sort((a, b) => a[0] - b[0]);
  while (sorted.length) {
    let [from, to] = sorted.shift()!; while (sorted.length && sorted[0][0] <= to + step / 2) to = Math.max(to, sorted.shift()![1]);
    // (No sliver is left beside it.)
    const last = places.at(-1)!; if (from < last + step / 2) from = last; if (to > 1 - step / 2) to = 1;
    if (from > last) places.push(from);
    const count = Math.ceil((to - from) / step - 1e-9); for (let k = 1; k <= count; k++) places.push(k === count ? to : from + (to - from) * k / count);
  }
  if (places.at(-1)! < 1) places.push(1);
  return places;
}
/** An end in as few triangles as fill its outline, by the numbers of `count` places around it, of which `corners` are the
 * outline's own. One whose side has places on it is parted there, so that the end meets the side at every one of them.
 * Undefined where they do not fill it. */
function filled(outline: Place[], corners: number[], count: number): number[][] | undefined {
  // (Triangulated as it is, corners that lie in one line with others are left out, and the end does not meet its side there. So
  // where any are, each is moved by a hair, and no three lie in one line.)
  const many = outline.length, hair = 1e-7 * Math.max(...outline.flat().map(Math.abs));
  const triangles = [0, hair].map(by => THREE.ShapeUtils.triangulateShape(outline.map(([x, z], i) => new THREE.Vector2(x + by * Math.sin(13 * i), z + by * Math.sin(29 * i + 1))), [])).find(found => found.length === many - 2);
  if (!triangles) return undefined;
  // (They come turned alike, whichever way the outline runs. Of one with hardly any area, its own says nothing.)
  const ways = new Set(triangles.flatMap(([a, b, c]) => [a * many + b, b * many + c, c * many + a]));
  // (Only a side within the end is run both ways.)
  const along = (a: number, b: number) => { const places = [corners[a]]; if (ways.has(b * many + a)) places.push(corners[b]); else while (places.at(-1) !== corners[b]) places.push((places.at(-1)! + 1) % count); return places; };
  const fanned = (sides: number[][]): number[][] => {
    const long = sides.findIndex(side => side.length > 2); if (long < 0) return [sides.map(side => side[0])];
    const [side, then, back] = [0, 1, 2].map(i => sides[(long + i) % 3]), far = back[0];
    return side.slice(1).flatMap((to, i) => fanned([[side[i], to], i === side.length - 2 ? then : [to, far], i ? [far, side[i]] : back]));
  };
  return triangles.flatMap(([a, b, c]) => fanned([along(a, b), along(b, c), along(c, a)]));
}
