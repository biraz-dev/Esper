import type { CageBuilt } from './cage-build';

// What a click on a Cage's clay is on (cage-handles.ts, pickOn): the outer face whose patch of the Cage's skin lies
// nearest the place clicked, and the edge whose line on the screen the click is beside. The clay follows the skin but
// for a fillet where the form's own parts meet, and another shape's Blend: a little way off it, the nearest patch is
// still the one the clay belongs to. Pure: numbers in, a number out.

type Skin = NonNullable<CageBuilt['skin']>;

/** How near a click has to be to an edge's line, in pixels: as in the lab (cage/surface-overlay.js, pick). */
export const EDGE_NEAR = 11;
/** How far from the skin the place clicked may be, as a share of the skin's longest side. (A mirrored or a repeated
 * copy of the Cage is clay of the same Cage, and lies elsewhere.) */
export const SKIN_NEAR = .15;

/** The square of the way from `p` to the triangle a b c (three places in `at`), as Ericson's closest point has it. */
function wayToTriangle(at: ArrayLike<number>, a: number, b: number, c: number, x: number, y: number, z: number): number {
  const ax = at[a], ay = at[a + 1], az = at[a + 2], ux = at[b] - ax, uy = at[b + 1] - ay, uz = at[b + 2] - az, vx = at[c] - ax, vy = at[c + 1] - ay, vz = at[c + 2] - az;
  const px = x - ax, py = y - ay, pz = z - az, square = (s: number, t: number) => (px - s * ux - t * vx) ** 2 + (py - s * uy - t * vy) ** 2 + (pz - s * uz - t * vz) ** 2;
  const uu = ux * ux + uy * uy + uz * uz, uv = ux * vx + uy * vy + uz * vz, vv = vx * vx + vy * vy + vz * vz, up = ux * px + uy * py + uz * pz, vp = vx * px + vy * py + vz * pz;
  const det = uu * vv - uv * uv, s = (vv * up - uv * vp) / det, t = (uu * vp - uv * up) / det;
  if (det > 0 && s >= 0 && t >= 0 && s + t <= 1) return square(s, t);
  // (Off the triangle, or it has no area: the nearest of its three sides.)
  const held = (value: number) => value > 0 ? Math.min(1, value) : 0;
  const along = held(uu > 0 ? up / uu : 0), beside = held(vv > 0 ? vp / vv : 0), ww = uu - 2 * uv + vv, far = held(ww > 0 ? (uu - uv - up + vp) / ww : 0);
  return Math.min(square(along, 0), square(0, beside), square(1 - far, far));
}

/** The face (cage-parts.ts cageOuterFaces, by number) whose patch of `skin` is nearest to the place `p`, in the skin's
 * own millimetres; -1 where none is near. */
export function skinFaceAt(skin: Skin, p: readonly number[]): number {
  const { side, at, charts, corners } = skin, [x, y, z] = p, least = [Infinity, Infinity, Infinity], most = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < at.length; i++) if (at[i] === at[i]) { least[i % 3] = Math.min(least[i % 3], at[i]); most[i % 3] = Math.max(most[i % 3], at[i]); }
  const reach = SKIN_NEAR * Math.max(...most.map((value, axis) => value - least[axis]));
  let nearest = reach * reach, found = -1;
  for (let f = 0; 4 * f < corners.length; f++) {
    if (corners[4 * f] < 0) continue;
    for (let row = 0; row < side - 1; row++) for (let i = 0; i < side - 1; i++) {
      const first = side * (side * f + row) + i, a = 3 * charts[first], b = 3 * charts[first + 1], c = 3 * charts[first + side], d = 3 * charts[first + side + 1];
      // (NaN where the skin has no place: never nearer.)
      const way = Math.min(wayToTriangle(at, a, b, d, x, y, z), wayToTriangle(at, a, d, c, x, y, z));
      if (way < nearest) { nearest = way; found = f; }
    }
  }
  return found;
}

/** The line of `lines` that (x, y) is nearest to, no farther than `within`; -1 for none. Each a run of places on the
 * screen, null where it has none. */
export function lineNear(lines: readonly (readonly ([number, number] | null)[] | null)[], x: number, y: number, within = EDGE_NEAR): number {
  let nearest = within, found = -1;
  lines.forEach((line, index) => line?.forEach((to, i) => {
    const from = i ? line[i - 1] : null;
    if (!from || !to) return;
    const dx = to[0] - from[0], dy = to[1] - from[1], share = Math.max(0, Math.min(1, ((x - from[0]) * dx + (y - from[1]) * dy) / (dx * dx + dy * dy || 1)));
    const way = Math.hypot(x - from[0] - share * dx, y - from[1] - share * dy);
    if (way < nearest) { nearest = way; found = index; }
  }));
  return found;
}

/** The outline of what can be seen of `face`, on its patch of `skin`: places in the skin's own millimetres, in order round
 * it. `eye`: where the eye is, with 1 behind it, or the way to one that is far off, with 0. `out`: the way the form's
 * surface faces at the middle of the face. For a face chosen by the clay in sight whose middle looks away. The longest such
 * outline; none where all of it looks away, or the skin has no place of it. (Asked at each frame for each such face.) */
export function faceInSight(skin: Skin, face: number, [ex, ey, ez, near]: readonly [number, number, number, number], out: ArrayLike<number>): [number, number, number][] {
  const { side, at, charts, corners } = skin, steps = side - 1, first = side * side * face;
  if (!(corners[4 * face] >= 0)) return [];
  /** How a tile stands to the way (x, y, z), less `w` of its own middle: above zero where it faces that way, as its
   * corners go round (NaN where the skin has no place). */
  const facing = (slot: number, x: number, y: number, z: number, w: number) => {
    const a = 3 * charts[first + slot], b = 3 * charts[first + slot + 1], c = 3 * charts[first + slot + side + 1], d = 3 * charts[first + slot + side];
    const ax = at[a], ay = at[a + 1], az = at[a + 2], bx = at[b], by = at[b + 1], bz = at[b + 2], cx = at[c], cy = at[c + 1], cz = at[c + 2], dx = at[d], dy = at[d + 1], dz = at[d + 2];
    const ux = cx - ax, uy = cy - ay, uz = cz - az, vx = dx - bx, vy = dy - by, vz = dz - bz, q = w / 4;
    return (uy * vz - uz * vy) * (x - q * (ax + bx + cx + dx)) + (uz * vx - ux * vz) * (y - q * (ay + by + cy + dy)) + (ux * vy - uy * vx) * (z - q * (az + bz + cz + dz));
  };
  // (Of a cage dragged inside out the tiles go round the other way.)
  const middle = steps >> 1, turned = facing(side * middle + middle, out[0], out[1], out[2], 0) < 0 ? -1 : 1;
  const seen = new Uint8Array(steps * steps), next = new Int32Array(2 * side * side).fill(-1);
  let any = false;
  for (let row = 0; row < steps; row++) for (let i = 0; i < steps; i++) if (turned * facing(side * row + i, ex, ey, ez, near) > 0) { seen[steps * row + i] = 1; any = true; }
  if (!any) return [];
  // The sides of the tiles in sight that no other of them shares, each from its first corner to its second, in order
  // round the tile. (Two outlines may meet in a corner: so two ways on from each.)
  const take = (from: number, to: number) => { next[2 * from + (next[2 * from] < 0 ? 0 : 1)] = to; };
  for (let row = 0; row < steps; row++) for (let i = 0; i < steps; i++) {
    const tile = steps * row + i, a = side * row + i;
    if (!seen[tile]) continue;
    if (!row || !seen[tile - steps]) take(a, a + 1);
    if (i === steps - 1 || !seen[tile + 1]) take(a + 1, a + side + 1);
    if (row === steps - 1 || !seen[tile + steps]) take(a + side + 1, a + side);
    if (!i || !seen[tile - 1]) take(a + side, a);
  }
  let longest: number[] = [];
  for (let from = 0; from < side * side; from++) while (next[2 * from] >= 0) {
    const loop: number[] = [];
    for (let slot = from; next[2 * slot] >= 0;) {
      const way = 2 * slot + (next[2 * slot + 1] < 0 ? 0 : 1), to = next[way];
      loop.push(slot); next[way] = -1; slot = to;
    }
    if (loop.length > longest.length) longest = loop;
  }
  return longest.map(slot => { const place = 3 * charts[first + slot]; return [at[place], at[place + 1], at[place + 2]]; });
}
