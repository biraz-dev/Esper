// A sculpt-like test form: a sphere moved along its radius by sharp-crested
// ridges, V-cut grooves, close chisel marks and a few flat chops. Closed and
// manifold by construction (an icosphere whose corners only move radially),
// about 2.2 units across. `levels` of subdivision: 5 gives 20,480 triangles,
// 6 gives 81,920, 7 gives 327,680, 8 gives 1,310,720.

const unit = p => { const l = Math.hypot(p[0], p[1], p[2]); return [p[0] / l, p[1] / l, p[2] / l]; };
// Gradient noise on a lattice of hashed gradients, about -1 to 1.
const hash = (x, y, z) => { let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647); h = Math.imul(h ^ (h >>> 13), 1274126177); return (h ^ (h >>> 16)) >>> 0; };
const gradient = (h, x, y, z) => { const u = (h & 8) ? y : x, w = (h & 4) ? ((h & 3) === 0 ? x : z) : y; return ((h & 1) ? -u : u) + ((h & 2) ? -w : w); };
const fade = s => s * s * s * (s * (s * 6 - 15) + 10), mix = (a, b, s) => a + (b - a) * s;
function noise(x, y, z) {
  const X = Math.floor(x), Y = Math.floor(y), Z = Math.floor(z), u = x - X, w = y - Y, q = z - Z, a = fade(u), b = fade(w), c = fade(q);
  const g = (i, j, k) => gradient(hash(X + i, Y + j, Z + k), u - i, w - j, q - k);
  return mix(mix(mix(g(0, 0, 0), g(1, 0, 0), a), mix(g(0, 1, 0), g(1, 1, 0), a), b), mix(mix(g(0, 0, 1), g(1, 0, 1), a), mix(g(0, 1, 1), g(1, 1, 1), a), b), c) * .9;
}
const chops = [[unit([.3, .9, .2]), .93], [unit([-.8, -.2, .5]), .95], [unit([.1, -.5, -.85]), .9]];
/** The form's radius along the unit direction `d`. */
export function sculptRadius(d) {
  const [x, y, z] = d;
  // A broad swell.
  let r = 1 + .12 * noise(x * 1.3 + 7, y * 1.3, z * 1.3);
  // Sharp-crested ridges at two scales.
  r += .09 * (1 - Math.abs(noise(x * 2.6, y * 2.6 + 3, z * 2.6))) ** 2 + .03 * (1 - Math.abs(noise(x * 7, y * 7, z * 7 + 11))) ** 3;
  // V-cut grooves winding round the form: a sharp floor and sharp shoulders.
  const band = (Math.atan2(z, x) * 5 + y * 9) / Math.PI, phase = band - Math.round(band);
  r -= .035 * Math.max(0, 1 - Math.abs(phase) / .16);
  // Chisel marks: narrow, shallow, close together.
  const mark = y * 46 + noise(x * 3, y * 3, z * 3) * 2, m = mark - Math.round(mark);
  r -= .006 * Math.max(0, 1 - Math.abs(m) / .25);
  // Flat chops: the surface never passes these planes.
  for (const [n, h] of chops) { const along = n[0] * x + n[1] * y + n[2] * z; if (along > 0) r = Math.min(r, h / along); }
  return r;
}
/** The form as a triangle soup: nine floats a triangle, facing outward. */
export function sculptTriangles(levels = 6) {
  const t = (1 + Math.sqrt(5)) / 2;
  let v = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map(unit);
  let f = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  for (let level = 0; level < levels; level++) {
    const middles = new Map(), next = [];
    const middle = (a, b) => { const key = a < b ? a * 4294967296 + b : b * 4294967296 + a; let m = middles.get(key);
      if (m === undefined) { m = v.length; middles.set(key, m); v.push(unit([v[a][0] + v[b][0], v[a][1] + v[b][1], v[a][2] + v[b][2]])); } return m; };
    for (const [a, b, c] of f) { const ab = middle(a, b), bc = middle(b, c), ca = middle(c, a); next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]); }
    f = next;
  }
  const p = v.map(d => { const r = sculptRadius(d); return [d[0] * r, d[1] * r, d[2] * r]; });
  const soup = new Float32Array(f.length * 9);
  f.forEach(([a, b, c], i) => { soup.set(p[a], i * 9); soup.set(p[b], i * 9 + 3); soup.set(p[c], i * 9 + 6); });
  return soup;
}
/** The form as a binary STL file's bytes. */
export function sculptSTL(levels = 6) {
  const soup = sculptTriangles(levels), count = soup.length / 9, bytes = new Uint8Array(84 + count * 50), view = new DataView(bytes.buffer);
  view.setUint32(80, count, true);
  for (let i = 0; i < count; i++) {
    const at = 84 + i * 50, a = soup.subarray(i * 9, i * 9 + 9);
    const ux = a[3] - a[0], uy = a[4] - a[1], uz = a[5] - a[2], wx = a[6] - a[0], wy = a[7] - a[1], wz = a[8] - a[2];
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx, l = Math.hypot(nx, ny, nz) || 1;
    view.setFloat32(at, nx / l, true); view.setFloat32(at + 4, ny / l, true); view.setFloat32(at + 8, nz / l, true);
    for (let k = 0; k < 9; k++) view.setFloat32(at + 12 + k * 4, a[k], true);
  }
  return bytes;
}
