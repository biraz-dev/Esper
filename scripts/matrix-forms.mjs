// Test forms for Matrix's release classifier (docs/matrix-design.md section
// 18), in millimetres: each a mesh (nine floats a triangle, wound outward),
// the field it stands for, and the field's Lipschitz bound.

/** A ball of `radius`: an octahedron split `levels` times, and |p| - r. */
export function sphereForm(radius = 50, levels = 6) {
  const p = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  let tris = [[0, 2, 4], [2, 1, 4], [1, 3, 4], [3, 0, 4], [2, 0, 5], [1, 2, 5], [3, 1, 5], [0, 3, 5]].map(t => t.map(i => p[i]));
  const unit = v => { const l = Math.hypot(...v); return v.map(x => x / l); };
  for (let k = 0; k < levels; k++) {
    const next = [];
    for (const [a, b, c] of tris) {
      const m = (x, y) => unit(x.map((v, i) => v + y[i]));
      const ab = m(a, b), bc = m(b, c), ca = m(c, a);
      next.push([a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]);
    }
    tris = next;
  }
  const triangles = Float32Array.from(tris.flatMap(t => t.flatMap(v => v.map(x => x * radius))));
  const field = points => Float32Array.from({ length: points.length / 3 }, (_, i) => Math.hypot(points[i * 3], points[i * 3 + 1], points[i * 3 + 2]) - radius);
  return { triangles, field, lipschitz: 1 };
}

/** The signed distance in a plane to a closed polygon (counterclockwise). */
function polygonDistance(poly, x, y) {
  let d = Infinity, inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ax, ay] = poly[j], [bx, by] = poly[i];
    const ex = bx - ax, ey = by - ay, wx = x - ax, wy = y - ay;
    const t = Math.max(0, Math.min(1, (wx * ex + wy * ey) / (ex * ex + ey * ey)));
    d = Math.min(d, Math.hypot(wx - ex * t, wy - ey * t));
    if ((ay > y) !== (by > y) && x < ax + (y - ay) / (by - ay) * (bx - ax)) inside = !inside;
  }
  return inside ? -d : d;
}

/** A solid turned about z from `profile` (counterclockwise points (radius,
 * height), starting and ending on the axis), with `segments` around. */
function lathe(profile, segments) {
  const out = [];
  const at = ([r, z], k) => { const a = 2 * Math.PI * k / segments; return [r * Math.cos(a), r * Math.sin(a), z]; };
  for (let e = 0; e + 1 < profile.length; e++) {
    const [p, q] = [profile[e], profile[e + 1]];
    // Outward in the profile's plane: the edge turned clockwise.
    const out2 = [q[1] - p[1], -(q[0] - p[0])];
    for (let k = 0; k < segments; k++) {
      const quad = [at(p, k), at(p, k + 1), at(q, k + 1), at(q, k)];
      for (const tri of [[0, 1, 2], [0, 2, 3]]) {
        const [a, b, c] = tri.map(i => quad[i]);
        const n = [(b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]),
          (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]),
          (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])];
        if (Math.hypot(...n) < 1e-12) continue;
        const mid = (2 * Math.PI * (k + .5)) / segments;
        const expected = [out2[0] * Math.cos(mid), out2[0] * Math.sin(mid), out2[1]];
        out.push(...(n[0] * expected[0] + n[1] * expected[1] + n[2] * expected[2] >= 0 ? [a, b, c] : [a, c, b]).flat());
      }
    }
  }
  return Float32Array.from(out);
}

/** A cylinder `radius` wide and `height` tall standing on z = 0, with a
 * groove `depth` deep and `width` tall round it at mid-height. */
export function grooveForm(depth, { radius = 30, height = 80, width = 6, segments = 720 } = {}) {
  const z0 = height / 2 - width / 2, z1 = height / 2 + width / 2;
  const profile = [[0, 0], [radius, 0], [radius, z0], [radius - depth, z0], [radius - depth, z1], [radius, z1], [radius, height], [0, height]];
  const triangles = lathe(profile, segments);
  const field = points => Float32Array.from({ length: points.length / 3 }, (_, i) => {
    const x = points[i * 3], y = points[i * 3 + 1], z = points[i * 3 + 2];
    return polygonDistance(profile, Math.hypot(x, y), z);
  });
  // The overlap a point of the groove has along +z or -z: the floor's is the
  // depth, a wall's the rest of the lip beyond it.
  const expected = (x, y, z) => {
    const r = Math.hypot(x, y);
    if (z < z0 - 1e-3 || z > z1 + 1e-3 || r > radius - 1e-3) return 0;
    return radius - Math.max(r, radius - depth);
  };
  return { triangles, field, lipschitz: 1, groove: { z0, z1, radius, depth }, expected };
}

/** Turns each triangle to face out of the solid where `distance` is negative. */
function orient(triangles, distance) {
  for (let t = 0; t < triangles.length; t += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = triangles.slice(t, t + 9);
    const n = [(by - ay) * (cz - az) - (bz - az) * (cy - ay), (bz - az) * (cx - ax) - (bx - ax) * (cz - az), (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)];
    const l = Math.hypot(...n), m = [(ax + bx + cx) / 3, (ay + by + cy) / 3, (az + bz + cz) / 3], e = .01 / l;
    if (distance(m[0] + n[0] * e, m[1] + n[1] * e, m[2] + n[2] * e) < distance(m[0] - n[0] * e, m[1] - n[1] * e, m[2] - n[2] * e)) {
      for (let k = 0; k < 3; k++) { const v = triangles[t + 3 + k]; triangles[t + 3 + k] = triangles[t + 6 + k]; triangles[t + 6 + k] = v; }
    }
  }
}

const boxDistance = (lo, hi) => (x, y, z) => {
  const q = [x, y, z].map((v, i) => Math.abs(v - (lo[i] + hi[i]) / 2) - (hi[i] - lo[i]) / 2);
  return Math.hypot(...q.map(v => Math.max(v, 0))) + Math.min(Math.max(...q), 0);
};

/** A ledge under a thin fin: a block with a post at one end, a plate 0.8 mm
 * thick reaching from the post over the ledge, and a second plate 0.8 mm
 * thick standing upright on the ledge, along any upward pull. The mesh is
 * the block and post only, as a coarse mesher might leave it: both plates
 * are in the field alone. */
export function finForm({ thickness = .8 } = {}) {
  // The block and post as one L-shaped prism.
  const profile = [[-20, 0], [20, 0], [20, 20], [-10, 20], [-10, 40], [-20, 40]];
  const triangles = [];
  const y0 = -20, y1 = 20;
  for (let i = 0; i < profile.length; i++) {
    const [ax, az] = profile[i], [bx, bz] = profile[(i + 1) % profile.length];
    // Sides: profile counterclockwise in x-z; outward faces.
    triangles.push(ax, y0, az, bx, y0, bz, bx, y1, bz, ax, y0, az, bx, y1, bz, ax, y1, az);
  }
  // End caps (y = y0 facing -y, y = y1 facing +y), fanned from convex pieces:
  // the block and the post.
  for (const [lo, hi] of [[[-20, 0], [20, 20]], [[-20, 20], [-10, 40]]]) {
    const q = [[lo[0], lo[1]], [hi[0], lo[1]], [hi[0], hi[1]], [lo[0], hi[1]]];
    triangles.push(q[0][0], y0, q[0][1], q[2][0], y0, q[2][1], q[1][0], y0, q[1][1], q[0][0], y0, q[0][1], q[3][0], y0, q[3][1], q[2][0], y0, q[2][1]);
    triangles.push(q[0][0], y1, q[0][1], q[1][0], y1, q[1][1], q[2][0], y1, q[2][1], q[0][0], y1, q[0][1], q[2][0], y1, q[2][1], q[3][0], y1, q[3][1]);
  }
  // The caps' halves meet along z = 20 inside the end faces, so the mesh
  // stays closed except along that seam, where the two caps' edges lie on
  // the same line: the crossings there still balance.
  const block = boxDistance([-20, -20, 0], [20, 20, 20]), post = boxDistance([-20, -20, 20], [-10, 20, 40]);
  orient(triangles, (x, y, z) => Math.min(block(x, y, z), post(x, y, z)));
  const over = boxDistance([-10, -5, 35], [15, 5, 35 + thickness]);
  const upright = boxDistance([5, 10, 20], [15, 10 + thickness, 30]);
  const field = points => Float32Array.from({ length: points.length / 3 }, (_, i) => {
    const x = points[i * 3], y = points[i * 3 + 1], z = points[i * 3 + 2];
    return Math.min(block(x, y, z), post(x, y, z), over(x, y, z), upright(x, y, z));
  });
  return { triangles: Float32Array.from(triangles), field, lipschitz: 1 };
}
