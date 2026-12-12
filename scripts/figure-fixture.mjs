// A test's figure, made here from a formula (no third-party model): a
// standing figure 200 mm tall with what a sculpt has and a grid finds hard:
// muscles, a face, an ear 1.8 mm thick, fingers 1.2 to 3 mm across, graded
// grooves, fine relief, a square plinth and a square-shouldered waist band.
// Units are millimetres, Y up, facing +Z. `figure` is its field, `meshFigure`
// its closed triangle mesh (marching cubes at a step), `FINGERS` what was
// modelled of its fingers. For the tests of how a converted mesh is shaded
// (smooth-shading.test.mjs) and of what each Detail holds of it.
import { edgeTable, triTable } from 'three/examples/jsm/objects/MarchingCubes.js';

const LIFT = 6.5;            // the body stands on a plinth 12.5 mm high
export const FINGERS = [];   // what was modelled, for the survival test: { name, a, b, ra, rb }
export const GROOVES = [];   // { y, width, depth } on the back
export const FEATURES = [];  // other thin things: { name, at, thickness }

// ---- primitives ------------------------------------------------------
function roundCone(px, py, pz, a, b, r1, r2) {
  const bax = b[0] - a[0], bay = b[1] - a[1], baz = b[2] - a[2], pax = px - a[0], pay = py - a[1], paz = pz - a[2];
  const rr = r1 - r2, baba = bax * bax + bay * bay + baz * baz, papa = pax * pax + pay * pay + paz * paz, paba = pax * bax + pay * bay + paz * baz;
  const a2 = baba - rr * rr, il2 = 1 / baba;
  const y = paba * il2, x2 = papa - paba * paba * il2, z = y - 1, y2 = y * y * baba, z2 = z * z * baba;
  const k = Math.sign(rr) * rr * rr * x2;
  if (Math.sign(z) * a2 * z2 > k) return Math.sqrt(x2 + z2) - r2;
  if (Math.sign(y) * a2 * y2 < k) return Math.sqrt(x2 + y2) - r1;
  return (Math.sqrt(x2 * a2 * il2) + y * rr) - r1;
}
function ellipsoid(px, py, pz, c, r) {
  const x = px - c[0], y = py - c[1], z = pz - c[2];
  const k0 = Math.hypot(x / r[0], y / r[1], z / r[2]), k1 = Math.hypot(x / (r[0] * r[0]), y / (r[1] * r[1]), z / (r[2] * r[2]));
  return k1 > 0 ? k0 * (k0 - 1) / k1 : -Math.min(r[0], r[1], r[2]);
}
const smin = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * .25; };
const smax = (a, b, k) => -smin(-a, -b, k);

// Gradient noise, about -1 to 1.
const hash = (x, y, z) => { let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647); h = Math.imul(h ^ (h >>> 13), 1274126177); return (h ^ (h >>> 16)) >>> 0; };
const gradient = (h, x, y, z) => { const u = (h & 8) ? y : x, w = (h & 4) ? ((h & 3) === 0 ? x : z) : y; return ((h & 1) ? -u : u) + ((h & 2) ? -w : w); };
const fade = s => s * s * s * (s * (s * 6 - 15) + 10), mix = (a, b, s) => a + (b - a) * s;
function noise(x, y, z) {
  const X = Math.floor(x), Y = Math.floor(y), Z = Math.floor(z), u = x - X, w = y - Y, q = z - Z, a = fade(u), b = fade(w), c = fade(q);
  const g = (i, j, k) => gradient(hash(X + i, Y + j, Z + k), u - i, w - j, q - k);
  return mix(mix(mix(g(0, 0, 0), g(1, 0, 0), a), mix(g(0, 1, 0), g(1, 1, 0), a), b), mix(mix(g(0, 0, 1), g(1, 0, 1), a), mix(g(0, 1, 1), g(1, 1, 1), a), b), c) * .9;
}

// ---- the figure ------------------------------------------------------
// Each part: a bound (centre, radius) for quick rejection, its distance, and the blend with what came before.
const parts = [];
const cone = (a, b, r1, r2, k) => { const c = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], reach = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / 2 + Math.max(r1, r2);
  parts.push({ c, reach, k, d: (x, y, z) => roundCone(x, y, z, a, b, r1, r2) }); };
const blob = (c, r, k) => parts.push({ c, reach: Math.max(...r), k, d: (x, y, z) => ellipsoid(x, y, z, c, r) });

// Torso.
blob([0, 143, 0], [17, 15, 10.5], 0); blob([0, 120, .5], [13.5, 16, 9], 8); blob([0, 103, 0], [15.5, 10, 10], 8);
for (const s of [-1, 1]) {
  blob([s * 7.5, 148, 7.9], [7, 5.5, 3.6], 3);                                  // chest
  for (const y of [132, 125, 118]) blob([s * 3.7, y, 8.4], [3.2, 3, 2.1], 1.2); // stomach, in six
  blob([s * 19.5, 156.5, 0], [6.4, 6.4, 6.4], 5);                                   // shoulder
  blob([s * 7, 100, -8], [7.5, 8, 6], 3);                                       // seat
  blob([s * 8, 146, -9], [6, 8, 3], 3);                                         // shoulder blade
  blob([s * 11, 126, -5], [4, 12, 4], 3);                                       // flank
}
// Neck and head.
cone([0, 158, 0], [0, 173, 1], 6, 5.3, 4);
blob([0, 182, 2], [8.5, 11.5, 10], 3);
blob([0, 171.5, 8.2], [3.4, 3, 3], 2.5);                                         // chin
cone([-5.2, 186, 9.6], [5.2, 186, 9.6], 1.7, 1.7, 2);                            // brow
cone([0, 184, 11.4], [0, 178.6, 13.6], 1.1, 1.7, 1.4);                           // nose
for (const s of [-1, 1]) {
  cone([s * 3.2, 175.4, 10.6], [0, 175.6, 11.6], .7, .85, .35);                  // upper lip
  cone([s * 3.0, 173.9, 10.4], [0, 173.8, 11.3], .7, .9, .35);                   // lower lip
  blob([s * 8.9, 182, 1], [.9, 3.2, 2.2], .6);                                   // ear, 1.8 mm thick
  FEATURES.push({ name: `ear ${s < 0 ? 'left' : 'right'}`, at: [s * 9.4, 182 + LIFT, 1], thickness: 1.8 });
}
// Arms: the right one held out to the side, the left one hanging.
cone([20, 156, 0], [47, 152.5, 1], 5.2, 4.2, 3); blob([33, 156, 1.5], [7, 3.6, 3.6], 2); cone([47, 152.5, 1], [74, 150, 6], 4.3, 2.7, 2.5);
cone([-20, 156, 0], [-24, 129, -2], 5.2, 4.2, 3); blob([-23, 143, 1.5], [3.6, 7, 3.8], 2); cone([-24, 129, -2], [-25, 104, 4], 4.2, 2.7, 2.5);
// Legs, mid stride: right forward, left back.
cone([9, 100, 1], [10, 57, 9], 9.5, 6, 6); cone([10, 57, 9], [11, 14, 5], 5.8, 3.3, 3); blob([11, 42, 2.5], [4.4, 9, 4.4], 3); cone([11, 10, 5], [11.5, 8.6, 19], 3.6, 2.7, 2.5);
cone([-9, 100, -1], [-10, 56, -1], 9.5, 6, 6); cone([-10, 56, -1], [-11, 15, -13], 5.8, 3.3, 3); blob([-11, 42, -10.5], [4.4, 9, 4.4], 3); cone([-11, 11, -13], [-11.5, 8.6, 1], 3.6, 2.7, 2.5);
const bodyParts = parts.length;
// Hands. The right hand's fingers are graded: 3.0, 2.4, 2.0, 1.6 and 1.2 mm across at the middle.
blob([79, 150, 6.5], [5.2, 1.9, 4.2], 2);
const right = [['thumb', [78, 150.2, 10], [84.5, 150.8, 16], 1.6, 1.4], ['index', [83, 150, 9], [93, 150.3, 12.5], 1.3, 1.1],
  ['middle', [83.6, 150, 7], [94.5, 150.1, 8.2], 1.1, .9], ['ring', [83.4, 150, 5], [93.5, 149.8, 4.2], .9, .7], ['little', [82.6, 150, 3.2], [90.5, 149.6, .2], .7, .5]];
for (const [name, a, b, r1, r2] of right) { cone(a, b, r1, r2, .5); FINGERS.push({ name: `right ${name}`, a: [a[0], a[1] + LIFT, a[2]], b: [b[0], b[1] + LIFT, b[2]], ra: r1, rb: r2 }); }
// The left hand's are all alike, 2.2 mm across at the middle.
blob([-25.3, 99, 4.6], [1.9, 5.2, 4.2], 2);
const left = [['thumb', [-25, 100, 8], [-24.4, 93.5, 13.5], 1.3, 1.1], ['index', [-25.3, 95, 7], [-25, 85.5, 9.6], 1.2, 1.0],
  ['middle', [-25.4, 94.4, 5], [-25.4, 84, 5.6], 1.2, 1.0], ['ring', [-25.4, 94.6, 3], [-25.8, 85, 1.4], 1.2, 1.0], ['little', [-25.3, 95.4, 1.2], [-26.2, 87.5, -2.6], 1.2, 1.0]];
for (const [name, a, b, r1, r2] of left) { cone(a, b, r1, r2, .5); FINGERS.push({ name: `left ${name}`, a: [a[0], a[1] + LIFT, a[2]], b: [b[0], b[1] + LIFT, b[2]], ra: r1, rb: r2 }); }

// V-cut grooves across the back, graded: width (and half that deep).
[[152, 4], [146, 3], [140.5, 2], [136, 1.5], [132, 1], [128.5, .75]].forEach(([y, width]) => GROOVES.push({ y: y + LIFT, width, depth: width / 2 }));

const BOUND = { low: [-34, 0, -30], high: [98, 200, 30] };
/** The figure's field at a point (negative inside). Close to a true distance near the surface. */
export function figure(x, y0, z) {
  const y = y0 - LIFT;
  let d = 1e9;
  for (let i = 0; i < parts.length; i++) {
    if (i === bodyParts && d < 3) {
      // Fine surface relief on the body (not the hands): fibres along the limbs at two scales.
      d -= .35 * (1 - Math.abs(noise(x * .22, y * .09 + 3, z * .22))) ** 3 + .12 * (1 - Math.abs(noise(x * .7 + 5, y * .25, z * .7))) ** 2;
      // The graded grooves across the back.
      if (z < -2 && Math.abs(x) < 15) for (const g of GROOVES) { const off = Math.abs(y0 - g.y); if (off < g.width / 2) d += g.depth * (1 - off / (g.width / 2)) * Math.min(1, (15 - Math.abs(x)) / 3, (-2 - z) / 2); }
      // A band round the waist, 1.2 mm proud, with crisp square shoulders.
      d = Math.min(d, Math.max(d - 1.2, Math.abs(y - 109) - 3));
    }
    const part = parts[i], reach = Math.hypot(x - part.c[0], y - part.c[1], z - part.c[2]) - part.reach;
    if (reach > d + part.k) continue;
    const own = part.d(x, y, z);
    d = part.k > 0 && d < 1e8 ? smin(d, own, part.k) : Math.min(d, own);
  }
  // Eye sockets, cut in softly, with the eyes in them.
  for (const s of [-1, 1]) {
    const socket = Math.hypot(x - s * 3.7, y - 183.2, z - 11.9) - 2.1;
    if (socket < 3) { d = smax(d, -socket, .8); d = Math.min(d, Math.hypot(x - s * 3.7, y - 183.2, z - 10.3) - 1.35); }
  }
  // The plinth: a square slab with crisp edges, joined without any blend.
  const qx = Math.abs(x - 0) - 30, qy = Math.abs(y0 - 6.25) - 6.25, qz = Math.abs(z - 2) - 27;
  const box = Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0);
  return Math.min(d, box);
}

/** Marching cubes over the figure's box at `step`: welded vertices and triangles facing outward. */
export function meshFigure(step = .3) {
  const pad = 2 * step, low = BOUND.low.map(v => v - pad), n = BOUND.high.map((v, k) => Math.ceil((v + pad - low[k]) / step) + 1), [nx, ny, nz] = n;
  const values = new Float32Array(nx * ny * nz).fill(NaN), B = 8;
  const at = (i, j, k) => (k * ny + j) * nx + i;
  // Blocks near the surface get their nodes; the rest are left out.
  const active = [];
  for (let bk = 0; bk < nz - 1; bk += B) for (let bj = 0; bj < ny - 1; bj += B) for (let bi = 0; bi < nx - 1; bi += B) {
    const c = figure(low[0] + (bi + B / 2) * step, low[1] + (bj + B / 2) * step, low[2] + (bk + B / 2) * step);
    if (Math.abs(c) > B * step * 1.8 + 1) continue;
    active.push(bi, bj, bk);
    for (let k = bk; k <= Math.min(bk + B, nz - 1); k++) for (let j = bj; j <= Math.min(bj + B, ny - 1); j++) for (let i = bi; i <= Math.min(bi + B, nx - 1); i++) {
      const q = at(i, j, k); if (values[q] !== values[q]) { const f = figure(low[0] + i * step, low[1] + j * step, low[2] + k * step); values[q] = Math.abs(f) < .01 * step ? (f < 0 ? -.01 : .01) * step : f; } // (never a surface through a node: no triangle without area)
    }
  }
  const vertices = [], index = [], welded = new Map();
  const corner = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
  const ends = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
  const edgeVertex = (i, j, k, e) => {
    const [ca, cb] = ends[e], A = corner[ca], Bc = corner[cb];
    const ia = i + A[0], ja = j + A[1], ka = k + A[2], ib = i + Bc[0], jb = j + Bc[1], kb = k + Bc[2];
    const qa = at(ia, ja, ka), qb = at(ib, jb, kb), lowQ = Math.min(qa, qb), axis = ia !== ib ? 0 : ja !== jb ? 1 : 2, key = lowQ * 3 + axis;
    let v = welded.get(key);
    if (v === undefined) {
      const fa = values[qa], fb = values[qb], t = fa / (fa - fb);
      v = vertices.length / 3; welded.set(key, v);
      vertices.push(low[0] + (ia + (ib - ia) * t) * step, low[1] + (ja + (jb - ja) * t) * step, low[2] + (ka + (kb - ka) * t) * step);
    }
    return v;
  };
  for (let b = 0; b < active.length; b += 3) {
    const bi = active[b], bj = active[b + 1], bk = active[b + 2];
    for (let k = bk; k < Math.min(bk + B, nz - 1); k++) for (let j = bj; j < Math.min(bj + B, ny - 1); j++) for (let i = bi; i < Math.min(bi + B, nx - 1); i++) {
      let cube = 0;
      for (let c = 0; c < 8; c++) { const f = values[at(i + corner[c][0], j + corner[c][1], k + corner[c][2])]; if (f < 0) cube |= 1 << c; }
      if (!edgeTable[cube]) continue;
      for (let t = cube * 16; triTable[t] !== -1; t += 3) {
        const a = edgeVertex(i, j, k, triTable[t]), bb = edgeVertex(i, j, k, triTable[t + 1]), c = edgeVertex(i, j, k, triTable[t + 2]);
        if (a !== bb && bb !== c && a !== c) index.push(a, bb, c);
      }
    }
  }
  const V = Float32Array.from(vertices), I = Uint32Array.from(index);
  // Facing outward: a positive volume.
  let volume = 0;
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    volume += V[a] * (V[b + 1] * V[c + 2] - V[b + 2] * V[c + 1]) + V[a + 1] * (V[b + 2] * V[c] - V[b] * V[c + 2]) + V[a + 2] * (V[b] * V[c + 1] - V[b + 1] * V[c]);
  }
  if (volume < 0) for (let t = 0; t < I.length; t += 3) { const s = I[t + 1]; I[t + 1] = I[t + 2]; I[t + 2] = s; }
  return { vertices: V, index: I, volume: Math.abs(volume) / 6 };
}
