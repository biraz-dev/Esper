// How a Shell group's wall comes out in an exported file: the corners of each cavity measured to the outside surface.
// Used by the Cage tests of the Detail setting (cage-detail.test.mjs) and of the walls where a Cage's own parts cross
// (cage-wall.test.mjs).
import { shellsOf, taken, volumeOf } from './slice-export-kit.mjs';

/** The distance from each corner of `from`'s triangles (nine numbers each) to the nearest point of `to`'s, as far as
 * `reach` (further: Infinity), through a tree of boxes around `to`'s triangles. */
export function distances(to, from, reach) {
  const count = to.length / 9, order = Uint32Array.from({ length: count }, (_, i) => i), centre = new Float64Array(count * 3);
  for (let t = 0; t < count; t++) for (let a = 0; a < 3; a++) centre[t * 3 + a] = (to[t * 9 + a] + to[t * 9 + 3 + a] + to[t * 9 + 6 + a]) / 3;
  // Each node: its box (six numbers), and its two children, or its run of `order` (a leaf: first child -1).
  const boxes = [], kids = [], runs = [];
  const make = (start, end) => {
    const node = kids.length / 2, low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
    const cLow = [Infinity, Infinity, Infinity], cHigh = [-Infinity, -Infinity, -Infinity];
    for (let i = start; i < end; i++) {
      const t = order[i];
      for (let a = 0; a < 3; a++) {
        for (let corner = 0; corner < 9; corner += 3) { const v = to[t * 9 + corner + a]; if (v < low[a]) low[a] = v; if (v > high[a]) high[a] = v; }
        const c = centre[t * 3 + a]; if (c < cLow[a]) cLow[a] = c; if (c > cHigh[a]) cHigh[a] = c;
      }
    }
    boxes.push(...low, ...high); kids.push(-1, -1); runs.push(start, end);
    if (end - start <= 8) return node;
    // Split at the middle of the centres along their longest side; where all fall on one side, in two halves as they are.
    const axis = [0, 1, 2].reduce((best, a) => cHigh[a] - cLow[a] > cHigh[best] - cLow[best] ? a : best, 0), middle = (cLow[axis] + cHigh[axis]) / 2;
    let split = start;
    for (let i = start; i < end; i++) if (centre[order[i] * 3 + axis] < middle) { const t = order[i]; order[i] = order[split]; order[split++] = t; }
    if (split === start || split === end) split = (start + end) >> 1;
    const left = make(start, split), right = make(split, end);
    kids[node * 2] = left; kids[node * 2 + 1] = right;
    return node;
  };
  make(0, count);
  const box = Float64Array.from(boxes);
  const toBox = (node, x, y, z) => {
    const o = node * 6, dx = Math.max(box[o] - x, 0, x - box[o + 3]), dy = Math.max(box[o + 1] - y, 0, y - box[o + 4]), dz = Math.max(box[o + 2] - z, 0, z - box[o + 5]);
    return dx * dx + dy * dy + dz * dz;
  };
  // The squared distance from a point to a triangle (Ericson, Real-Time Collision Detection, 5.1.5).
  const toTriangle = (t, px, py, pz) => {
    const o = t * 9, ax = to[o], ay = to[o + 1], az = to[o + 2];
    const abx = to[o + 3] - ax, aby = to[o + 4] - ay, abz = to[o + 5] - az, acx = to[o + 6] - ax, acy = to[o + 7] - ay, acz = to[o + 8] - az;
    const apx = px - ax, apy = py - ay, apz = pz - az;
    const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
    let u = 0, v = 0;
    if (d1 <= 0 && d2 <= 0) { u = 0; v = 0; } else {
      const bpx = apx - abx, bpy = apy - aby, bpz = apz - abz, d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
      const cpx = apx - acx, cpy = apy - acy, cpz = apz - acz, d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
      const vc = d1 * d4 - d3 * d2, vb = d5 * d2 - d1 * d6, va = d3 * d6 - d5 * d4;
      if (d3 >= 0 && d4 <= d3) { u = 1; v = 0; }
      else if (vc <= 0 && d1 >= 0 && d3 <= 0) { u = d1 / (d1 - d3); v = 0; }
      else if (d6 >= 0 && d5 <= d6) { u = 0; v = 1; }
      else if (vb <= 0 && d2 >= 0 && d6 <= 0) { u = 0; v = d2 / (d2 - d6); }
      else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { v = (d4 - d3) / ((d4 - d3) + (d5 - d6)); u = 1 - v; }
      else { const whole = va + vb + vc; u = vb / whole; v = vc / whole; }
    }
    const qx = abx * u + acx * v - apx, qy = aby * u + acy * v - apy, qz = abz * u + acz * v - apz;
    return qx * qx + qy * qy + qz * qz;
  };
  const out = new Float64Array(from.length / 3), stack = [];
  for (let i = 0; i < out.length; i++) {
    const x = from[i * 3], y = from[i * 3 + 1], z = from[i * 3 + 2];
    let best = reach * reach;
    stack.push(0);
    while (stack.length) {
      const node = stack.pop();
      if (toBox(node, x, y, z) >= best) continue;
      const left = kids[node * 2];
      if (left < 0) {
        // (A triangle with no area may give no number: passed over.)
        for (let r = runs[node * 2]; r < runs[node * 2 + 1]; r++) { const d = toTriangle(order[r], x, y, z); if (d < best) best = d; }
        continue;
      }
      const right = kids[node * 2 + 1], near = toBox(left, x, y, z) <= toBox(right, x, y, z);
      stack.push(near ? right : left, near ? left : right);
    }
    out[i] = best < reach * reach ? Math.sqrt(best) : Infinity;
  }
  return out;
}

/** How a Shell's wall of `wall` millimetres came out in `triangles` (nine numbers each, as stlTriangles gives them):
 * its cavities (the pieces of negative volume), and how far each corner of a cavity lies from the outside, the largest
 * piece (the least and the most, as far as one and a half walls, and how many corners are more than a tenth off the
 * wall). */
export function wallOf(triangles, wall) {
  const parts = shellsOf(triangles).map(faces => taken(triangles, faces)), volumes = parts.map(volumeOf);
  const outer = parts[volumes.indexOf(Math.max(...volumes))], cavities = parts.filter((_, n) => volumes[n] < 0);
  let least = Infinity, most = 0, off = 0, corners = 0;
  for (const part of cavities) for (const d of distances(outer, part, wall * 1.5)) {
    corners++; least = Math.min(least, d); most = Math.max(most, d);
    if (!(Math.abs(d - wall) <= wall / 10)) off++;
  }
  return { cavities: cavities.length, least, most, off, corners,
    said: `${cavities.length} cavities; a cavity's corners ${least.toFixed(3)} to ${most.toFixed(3)} mm from the outside, ${off} of ${corners} more than a tenth off ${wall} mm` };
}
