import type * as THREE from 'three';
import type { CageBuilt } from './cage-build';
import { cageLinks } from './cage-parts';
import type { CageRecord } from './cage-record';
import type { SoftCurve } from './cage-soft';
import { cageBuilt } from './cage-volumes';
import { outAt, type SoftTintGrid } from './soft-tint';

// A soft selection's gradient where the reach goes along the cage (Surface; docs/soft-selection.md). How far out each
// of the cage's points lies along the form is spread over the clay's own skin, patch by patch, and smoothed there; and
// that is laid into a small grid about it, which the display reads once a pixel, and then the falloff. So clay is tinted by
// the part of the form it belongs to, however close another part comes, and evenly. (Each pixel used to go by the
// cage's points nearest it. Those are far apart, so where two parts came close the one was tinted as the other: the
// stray patch in the owner's picture of 29 December. More such places, at the middles of edges and faces, gave fewer
// patches and a gradient broken into cells.)

/** The grid's steps along the form's longest side: at rest, and while a drag's previews come. */
const NODES = 44, NODES_MOVING = 32;
/** Steps it is then carried on outwards and inwards, for clay that lies off the skin: a fillet where the
 * form's own parts meet, or where another shape blends in; the inside that a cut lays bare. */
const CARRIED = 7;
/** Rounds of evening out: where two parts run into each other the one's edge on the other is then a line, not teeth. */
const EVENED = 2;

type Skin = NonNullable<CageBuilt['skin']>;
const besideOf = new WeakMap<object, { side: number; from: Uint32Array; to: Uint32Array }>();
/** The places next to each place of the skin (`to`, from `from[i]` to `from[i + 1]`): the same for every pose. */
function beside(skin: Skin, cells: object) {
  const had = besideOf.get(cells), count = skin.at.length / 3, { side, charts } = skin;
  if (had && had.side === side && had.from.length === count + 1) return had;
  const sets = Array.from({ length: count }, () => new Set<number>()), join = (a: number, b: number) => { if (a !== b) { sets[a].add(b); sets[b].add(a); } };
  for (let f = 0; f < charts.length; f += side * side) if (skin.corners[4 * f / (side * side)] >= 0)
    for (let i = 0; i < side * side; i++) { if (i % side < side - 1) join(charts[f + i], charts[f + i + 1]); if (i + side < side * side) join(charts[f + i], charts[f + i + side]); }
  const from = new Uint32Array(count + 1), to = new Uint32Array(sets.reduce((sum, set) => sum + set.size, 0));
  sets.forEach((set, i) => { from[i + 1] = from[i] + set.size; to.set([...set], from[i]); });
  const made = { side, from, to };
  besideOf.set(cells, made);
  return made;
}

/** How far out each place of the skin lies, as a share of the reach, 2 at the most. `points`: the cage's, by number, each where it is and what it weighs. */
export function skinWays(skin: Skin, cells: object, points: readonly { at: readonly number[]; weight: number }[], links: readonly (readonly number[])[], reach: number, curve: SoftCurve): Float32Array {
  const size = Math.max(reach, 1e-6), far = (a: number, b: number) => Math.hypot(points[a].at[0] - points[b].at[0], points[a].at[1] - points[b].at[1], points[a].at[2] - points[b].at[2]);
  // How far out each point lies, as a share of the reach. One that stays, as far as the way on from its nearest
  // neighbour that moves, never within the reach, and twice the reach at the most.
  const own = points.map(({ weight }) => weight > 0 ? outAt(weight, curve) : Infinity);
  const out = own.map((value, id) => value < Infinity ? value : Math.min(2, Math.max(1, (links[id] ?? []).reduce((least, next) => own[next] < Infinity ? Math.min(least, own[next] + far(id, next) / size) : least, 2))));
  const { side, charts, corners } = skin, count = skin.at.length / 3, n = side - 1, told = new Float32Array(count), times = new Uint8Array(count);
  for (let f = 0; 4 * f < corners.length; f++) {
    const [a, b, c, d] = [0, 1, 2, 3].map(k => out[corners[4 * f + k]] ?? 2);
    if (corners[4 * f] < 0) continue;
    for (let row = 0; row <= n; row++) for (let i = 0; i <= n; i++) {
      const place = charts[side * (side * f + row) + i], v = row / n, u = i / n;
      told[place] += (1 - v) * ((1 - u) * a + u * b) + v * ((1 - u) * c + u * d); times[place]++;
    }
  }
  for (let i = 0; i < count; i++) told[i] = times[i] ? told[i] / times[i] : 2;
  // Smoothed over the skin, by about a third of a patch: the way out turns gently at the cage's edges, as the clay does.
  const { from, to } = beside(skin, cells);
  let now = told, then = new Float32Array(count);
  for (let round = Math.round(10 * (n / 8) ** 2); round > 0; round--) {
    for (let i = 0; i < count; i++) {
      let sum = 0;
      for (let k = from[i]; k < from[i + 1]; k++) sum += now[to[k]];
      then[i] = from[i + 1] > from[i] ? .5 * now[i] + .5 * sum / (from[i + 1] - from[i]) : now[i];
    }
    [now, then] = [then, now];
  }
  return now;
}

/** The skin's ways out (`told`: skinWays) in a grid about it, 255 for 2 and for wherever nothing is told. (The ways and
 * not the weights: where two parts touch, the mean of one that is chosen and one far out of reach is the reach's end,
 * and not half the tint.) `rows`: from a place in the skin's own millimetres to the grid's texture. */
export function skinGrid(skin: Skin, told: ArrayLike<number>, nodes = NODES): { data: Uint8Array; dims: [number, number, number]; origin: [number, number, number]; step: number } | null {
  const { at, side, charts, corners } = skin, least = [Infinity, Infinity, Infinity], most = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < at.length; i++) if (at[i] === at[i]) { least[i % 3] = Math.min(least[i % 3], at[i]); most[i % 3] = Math.max(most[i % 3], at[i]); }
  const long = Math.max(...most.map((value, k) => value - least[k]));
  if (!(long > 0) || !Number.isFinite(long)) return null;
  // (Room about it for what is carried outwards; the nodes at the sides are told nothing, which is read beyond them.)
  const room = CARRIED + 2, step = long / nodes, origin = least.map(value => value - room * step) as [number, number, number];
  const dims = most.map((value, k) => Math.ceil((value - least[k]) / step) + 2 * room + 1) as [number, number, number], [w, h] = dims, all = w * h * dims[2];
  const sum = new Float32Array(all), pull = new Float32Array(all), corner = new Float64Array(16);
  // The nodes told, in the order they were: the skin's own, then each step's after it.
  const laid = new Uint32Array(all);
  let count = 0;
  // (Each place tells the eight nodes about it, by how near they are.)
  const lay = (x: number, y: number, z: number, value: number) => {
    const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z), u = x - i, v = y - j, t = z - k, first = i + w * (j + h * k);
    for (let corner = 0; corner < 8; corner++) {
      const near = (corner & 1 ? u : 1 - u) * (corner & 2 ? v : 1 - v) * (corner & 4 ? t : 1 - t), node = first + (corner & 1) + (corner & 2 ? w : 0) + (corner & 4 ? w * h : 0);
      if (near < 1e-4) continue;
      if (pull[node] === 0) laid[count++] = node;
      sum[node] += near * value; pull[node] += near;
    }
  };
  for (let f = 0; 4 * f < corners.length; f++) for (let row = 0; row < side - 1 && corners[4 * f] >= 0; row++) for (let i = 0; i < side - 1; i++) {
    const first = side * (side * f + row) + i, ids = [charts[first], charts[first + 1], charts[first + side], charts[first + side + 1]];
    if (ids.some(id => at[3 * id] !== at[3 * id])) continue;
    ids.forEach((id, k) => { for (let axis = 0; axis < 3; axis++) corner[4 * k + axis] = (at[3 * id + axis] - origin[axis]) / step; corner[4 * k + 3] = told[id]; });
    const wide = Math.max(Math.hypot(corner[12] - corner[0], corner[13] - corner[1], corner[14] - corner[2]), Math.hypot(corner[8] - corner[4], corner[9] - corner[5], corner[10] - corner[6]));
    const parts = Math.min(24, Math.max(1, Math.ceil(wide)));
    for (let a = 0; a < parts; a++) for (let b = 0; b < parts; b++) {
      const v = (a + .5) / parts, u = (b + .5) / parts, k0 = (1 - v) * (1 - u), k1 = (1 - v) * u, k2 = v * (1 - u), k3 = v * u;
      lay(k0 * corner[0] + k1 * corner[4] + k2 * corner[8] + k3 * corner[12], k0 * corner[1] + k1 * corner[5] + k2 * corner[9] + k3 * corner[13],
        k0 * corner[2] + k1 * corner[6] + k2 * corner[10] + k3 * corner[14], k0 * corner[3] + k1 * corner[7] + k2 * corner[11] + k3 * corner[15]);
    }
  }
  for (let n = 0; n < count; n++) { sum[laid[n]] /= pull[laid[n]]; pull[laid[n]] = -1; }
  // Carried on, step by step: each node reached takes the mean of those next to it that were told before (`pull` counts
  // them meanwhile; below nothing, a node is told). Evened out after the first step, about the skin itself.
  const ways = [1, -1, w, -w, w * h, -w * h];
  for (let round = 0, first = 0; round < CARRIED; round++) {
    const end = count;
    for (let n = first; n < end; n++) for (let k = 0; k < 6; k++) {
      const next = laid[n] + ways[k];
      if (!(pull[next] >= 0)) continue;
      if (pull[next] === 0) laid[count++] = next;
      sum[next] += sum[laid[n]]; pull[next]++;
    }
    for (let n = end; n < count; n++) { sum[laid[n]] /= pull[laid[n]]; pull[laid[n]] = -1; }
    first = end;
    if (round === 0) for (let turn = 0; turn < EVENED; turn++) {
      const even = new Float32Array(count);
      for (let n = 0; n < count; n++) {
        let total = 0, told = 0;
        for (let k = 0; k < 6; k++) { const next = laid[n] + ways[k]; if (pull[next] < 0) { total += sum[next]; told++; } }
        even[n] = told ? .5 * sum[laid[n]] + .5 * total / told : sum[laid[n]];
      }
      for (let n = 0; n < count; n++) sum[laid[n]] = even[n];
    }
  }
  const data = new Uint8Array(all).fill(255);
  for (let i = 0; i < all; i++) if (pull[i] < 0) data[i] = Math.round(127.5 * Math.min(2, Math.max(0, sum[i])));
  return { data, dims, origin, step };
}

let last: { built: CageBuilt; cells: object; told: Float64Array; pose: number[]; grid: SoftTintGrid | null } | null = null;
/** The gradient's grid on the Cage as it is drawn now, or nothing while it has no skin of its present cells. The same
 * one while nothing of it changes: it is asked for at every frame. */
export function cageTintGrid(mesh: THREE.Mesh, points: readonly { at: readonly number[]; weight: number }[], reach: number, curve: SoftCurve): SoftTintGrid | null {
  const record = mesh.userData.cage as CageRecord, built = cageBuilt(mesh), skin = built?.skin;
  if (!built || !skin || points.length !== record.verts.length || skin.corners.some(id => id >= points.length) || built.points.length !== 3 * points.length) return null;
  const told = Float64Array.from([reach, ['smooth', 'linear', 'sharp', 'dome'].indexOf(curve), ...points.flatMap(({ at, weight }) => [at[0], at[1], at[2], weight])]), pose = mesh.matrixWorld.elements;
  if (last && last.built === built && last.cells === record.cells && last.told.length === told.length && told.every((value, i) => Object.is(value, last!.told[i])) && pose.every((value, i) => value === last!.pose[i])) return last.grid;
  const laid = skinGrid(skin, skinWays(skin, record.cells, points, cageLinks(record), reach, curve), built.preview ? NODES_MOVING : NODES);
  let grid: SoftTintGrid | null = null;
  if (laid) {
    // (From the world to the Cage's own millimetres, then to the texture, whose first node's middle is half a texel in.)
    const back = mesh.matrixWorld.clone().invert().elements;
    grid = { data: laid.data, dims: laid.dims, rows: [0, 1, 2].flatMap(axis => {
      const k = 1 / (laid.step * laid.dims[axis]);
      return [back[axis] * k, back[4 + axis] * k, back[8 + axis] * k, (back[12 + axis] - laid.origin[axis]) * k + .5 / laid.dims[axis]];
    }) };
  }
  last = { built, cells: record.cells, told, pose: [...pose], grid };
  return grid;
}
