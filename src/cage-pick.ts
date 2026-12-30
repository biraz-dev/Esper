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
