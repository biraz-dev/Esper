// Shared by the Cage's tests that hold a form to what it was (cage-slide.test.mjs, cage-symmetry.test.mjs): how far one
// build of the cage helper (cage-build.ts) lies from another.

// How far a point lies from a triangle (nine numbers from `o`).
function toTriangle(p, t, o) {
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const A = [t[o], t[o + 1], t[o + 2]], B = [t[o + 3], t[o + 4], t[o + 5]], C = [t[o + 6], t[o + 7], t[o + 8]];
  const ab = sub(B, A), ac = sub(C, A), ap = sub(p, A), d1 = dot(ab, ap), d2 = dot(ac, ap);
  const at = (v, w) => [A[0] + ab[0] * v + ac[0] * w, A[1] + ab[1] * v + ac[1] * w, A[2] + ab[2] * v + ac[2] * w];
  const bp = sub(p, B), d3 = dot(ab, bp), d4 = dot(ac, bp), cp = sub(p, C), d5 = dot(ab, cp), d6 = dot(ac, cp);
  const vc = d1 * d4 - d3 * d2, vb = d5 * d2 - d1 * d6, va = d3 * d6 - d5 * d4;
  let q;
  if (d1 <= 0 && d2 <= 0) q = A;
  else if (d3 >= 0 && d4 <= d3) q = B;
  else if (vc <= 0 && d1 >= 0 && d3 <= 0) q = at(d1 / (d1 - d3), 0);
  else if (d6 >= 0 && d5 <= d6) q = C;
  else if (vb <= 0 && d2 >= 0 && d6 <= 0) q = at(0, d2 / (d2 - d6));
  else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / (d4 - d3 + d5 - d6); q = at(1 - w, w); }
  else { const den = 1 / (va + vb + vc); q = at(vb * den, vc * den); }
  return Math.hypot(...sub(p, q));
}
/** How far the surface of one build lies from another's, in grid steps: from some 150 corners of its triangles to the
 * other's nearest triangle, and the same the other way; the farthest and the mean. */
export function apart(a, b) {
  let most = 0, sum = 0, count = 0;
  for (const [from, to] of [[a, b], [b, a]]) {
    const corners = from.triangles.length / 3, stride = Math.max(1, Math.floor(corners / 150));
    for (let i = 0; i < corners; i += stride) {
      const p = [from.triangles[3 * i], from.triangles[3 * i + 1], from.triangles[3 * i + 2]];
      let best = Infinity;
      for (let o = 0; o < to.triangles.length; o += 9) {
        // (A triangle far off along x cannot be the nearest: triangles here are a few millimetres across.)
        if (Math.abs(to.triangles[o] - p[0]) > best + 40) continue;
        best = Math.min(best, toTriangle(p, to.triangles, o));
      }
      most = Math.max(most, best); sum += best; count++;
    }
  }
  return { most: most / a.voxel, mean: sum / count / a.voxel, count };
}
