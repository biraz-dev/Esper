import { cpus, platform, arch, release, totalmem } from 'node:os';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

// Keep the numerical specimen independent of rendering and primitive creation.
// These closed triangle soups also exercise the real STL import path.
export function boxTriangles(width = 10, height = 8, depth = 6) {
  const vertices = [
    [-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1],
    [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1],
  ].map(p => p.map((v, axis) => v * [width, height, depth][axis] / 2));
  const faces = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [3, 7, 6, 2], [0, 4, 7, 3], [1, 2, 6, 5]];
  return new Float32Array(faces.flatMap(([a, b, c, d]) => [a, b, c, a, c, d].flatMap(i => vertices[i])));
}

export function torusTriangles(major = 10, minor = 2, around = 64, tube = 24) {
  const points = Array.from({ length: around * tube }, (_, index) => {
    const u = Math.floor(index / tube) / around * Math.PI * 2, v = index % tube / tube * Math.PI * 2;
    return [(major + minor * Math.cos(v)) * Math.cos(u), minor * Math.sin(v), (major + minor * Math.cos(v)) * Math.sin(u)];
  });
  const result = [];
  for (let u = 0; u < around; u++) for (let v = 0; v < tube; v++) {
    const a = u * tube + v, b = ((u + 1) % around) * tube + v;
    const c = ((u + 1) % around) * tube + (v + 1) % tube, d = u * tube + (v + 1) % tube;
    for (const i of [a, c, b, a, d, c]) result.push(...points[i]);
  }
  return new Float32Array(result);
}

// An icosahedron's faces split `subdivisions` times, every corner pushed out
// to the sphere: triangles of nearly one size all over (no crowded poles).
export function icosphereTriangles(radius = 1, subdivisions = 4) {
  const t = (1 + Math.sqrt(5)) / 2;
  const corners = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]];
  const out = point => { const length = Math.hypot(...point); return point.map(v => v / length * radius); };
  let faces = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]].map(face => face.map(i => out(corners[i])));
  const middle = (a, b) => out(a.map((v, axis) => (v + b[axis]) / 2));
  for (let level = 0; level < subdivisions; level++) {
    faces = faces.flatMap(([a, b, c]) => { const ab = middle(a, b), bc = middle(b, c), ca = middle(c, a); return [[a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]]; });
  }
  return new Float32Array(faces.flat(2));
}

export function binarySTL(positions) {
  if (positions.length % 9) throw new Error('STL requires complete triangles.');
  const bytes = Buffer.alloc(84 + positions.length / 9 * 50);
  bytes.write('Esper closed CPU-volume experiment fixture'); bytes.writeUInt32LE(positions.length / 9, 80);
  for (let triangle = 0; triangle < positions.length / 9; triangle++) {
    const p = positions.subarray(triangle * 9, triangle * 9 + 9), offset = 84 + triangle * 50;
    const ab = [p[3] - p[0], p[4] - p[1], p[5] - p[2]], ac = [p[6] - p[0], p[7] - p[1], p[8] - p[2]];
    const normal = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
    const length = Math.hypot(...normal) || 1;
    normal.forEach((v, axis) => bytes.writeFloatLE(v / length, offset + axis * 4));
    p.forEach((v, index) => bytes.writeFloatLE(v, offset + 12 + index * 4));
  }
  return bytes;
}

export function stlTriangles(input) {
  const bytes = Buffer.from(input), count = bytes.readUInt32LE(80);
  if (bytes.length !== 84 + count * 50) throw new Error('Invalid binary STL length.');
  return Float32Array.from({ length: count * 9 }, (_, index) => bytes.readFloatLE(84 + Math.floor(index / 9) * 50 + 12 + index % 9 * 4));
}

export function meshStatistics(positions, weld = 1e-6) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity], edges = new Map();
  let signedVolume = 0, degenerateTriangles = 0, nearDegenerateTriangles = 0, cutArea = 0;
  const key = point => weld > 0 ? point.map(v => Math.round(v / weld)).join(',') : point.join(',');
  for (let i = 0; i < positions.length; i += 9) {
    const a = Array.from(positions.subarray(i, i + 3)), b = Array.from(positions.subarray(i + 3, i + 6)), c = Array.from(positions.subarray(i + 6, i + 9));
    for (const point of [a, b, c]) point.forEach((value, axis) => {
      if (!Number.isFinite(value)) throw new Error('Mesh contains a nonfinite position.');
      min[axis] = Math.min(min[axis], value); max[axis] = Math.max(max[axis], value);
    });
    const cross = [(b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]),
      (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]),
      (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])];
    const twiceArea = Math.hypot(...cross);
    if (twiceArea === 0) { degenerateTriangles++; continue; }
    if (twiceArea <= weld * weld) nearDegenerateTriangles++;
    signedVolume += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    if ([a, b, c].every(p => Math.abs(p[0] - 1.5) < Math.max(weld, 1e-6))) cutArea += twiceArea / 2;
    for (const [p, q] of [[a, b], [b, c], [c, a]]) {
      const pair = [key(p), key(q)].sort().join('|'); edges.set(pair, (edges.get(pair) ?? 0) + 1);
    }
  }
  const nonManifoldEdges = [...edges.values()].filter(count => count !== 2).length;
  return { triangles: positions.length / 9, min, max, dimensions: max.map((value, axis) => value - min[axis]), signedVolume, cutArea, degenerateTriangles, nearDegenerateTriangles, nonManifoldEdges };
}

export function hardwareDescription() {
  const optional = filename => { try { return readFileSync(filename, 'utf8').trim(); } catch { return null; } };
  let chromium = null;
  try { chromium = execFileSync(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || '/usr/bin/chromium', ['--version'], { encoding: 'utf8' }).trim(); } catch { /* Browser tests may use Playwright's bundled browser. */ }
  return {
    platform: platform(), architecture: arch(), kernel: release(), node: process.version,
    cpu: cpus()[0]?.model ?? 'unknown', logicalCPUs: cpus().length, hostMemoryBytes: totalmem(),
    cgroupCPU: optional('/sys/fs/cgroup/cpu.max'), cgroupMemoryBytes: optional('/sys/fs/cgroup/memory.max'), chromium,
    limitation: 'Container measurements only; no physical mobile or integrated-GPU device was tested.',
  };
}
