// A coarse mesh, rounded before it is converted to an SDF.
//
// The GPU display draws a converted mesh from its distances alone, and a
// distance to flat triangles shows them: a low-poly model (Suzanne: 3,936
// triangles) came out faceted, its creases stepped by the grid, where its
// meshes had borrowed the original's smooth normals. Here the surface itself
// is made smooth, so the display, a bake, a cut and an export all hold the
// same form. A choice of the converted object's (VolumeSettings.smooth: the
// Inspector's Smooth), on at first for a mesh that was shaded smooth
// (shadedSmooth) and off for one that was not: a mesh decimated for flat
// faces is converted as modelled, not dulled.
//
// Each triangle becomes a curved patch (a point-normal triangle: Vlachos,
// Peters, Boyd and Mitchell, "Curved PN Triangles", 2001) through its own
// three vertices, bent to the smooth normals at its corners, and is split
// into smaller flat triangles. What stays as modelled:
// - a hard edge: neighbours that turn more than SMOOTH_DEGREES from a face
//   take no part in its normals, so a box keeps its faces and its edges;
// - a large flat face beside small ones (a bevel): normals are weighted by
//   area as well as by angle, so the large face keeps its own;
// - a dense mesh: one whose triangles are already about the size of a
//   converter's cells is returned as it is, untouched; and so is one with
//   nothing to round (a box).
// Closed stays closed: the points along an edge are worked out once for the
// edge, from its ends alone, and both its faces take the same ones.

/** Faces that turn less than this from one another at a vertex share its normal. */
export const SMOOTH_DEGREES = 60;
/** A mesh's longest side over this many is about a converter's cell at its usual details. */
const CELLS = 96;
/** A face's say in a vertex's normal goes by its angle there and by its area
 * to this power. A patch bulges by its side's length times its corners'
 * tilt, so the tilt belongs to the small faces: with plain area a bevelled
 * slab's large top still domed by 2% of its width; squared, by a tenth of that. */
const AREA_POWER = 2;
/** Two normals closer than this are one: the edge between such faces is smooth. */
const ALIKE = Math.cos(10 * Math.PI / 180);
/** The most pieces a side is split into, and the most triangles made. */
const MOST_PIECES = 4, MOST_TRIANGLES = 600_000;

/** Whether a mesh was shaded smooth: its normals (`normals`, one per corner
 * as its positions are) are not its faces' own. A model made to look smooth
 * by its normals has them between its faces' (Suzanne); a mesh with none of
 * its own, an STL, or one decimated for flat faces has each face's. By the
 * corners more than 5 degrees off their face: a fifth of them or more. */
export function shadedSmooth(positions: ArrayLike<number>, normals: ArrayLike<number> | undefined): boolean {
  const triangles = Math.floor(positions.length / 9);
  if (!normals || normals.length < triangles * 9 || !triangles) return false;
  const limit = Math.cos(5 * Math.PI / 180); let off = 0, corners = 0;
  for (let t = 0; t < triangles; t++) {
    const o = t * 9;
    const ux = positions[o + 3] - positions[o], uy = positions[o + 4] - positions[o + 1], uz = positions[o + 5] - positions[o + 2];
    const vx = positions[o + 6] - positions[o], vy = positions[o + 7] - positions[o + 1], vz = positions[o + 8] - positions[o + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, length = Math.hypot(nx, ny, nz);
    if (!(length > 0)) continue;
    for (let c = 0; c < 3; c++) {
      const x = normals[o + c * 3], y = normals[o + c * 3 + 1], z = normals[o + c * 3 + 2], size = Math.hypot(x, y, z);
      if (!(size > 0)) continue;
      corners++;
      if ((x * nx + y * ny + z * nz) / (size * length) < limit) off++;
    }
  }
  return corners > 0 && off >= corners / 5;
}

/** The pieces each side of each triangle is split into: 1 leaves the mesh as
 * it is. By the longer triangles' sides (nine in ten are no longer) against
 * a cell of a grid CELLS across the mesh. */
export function smoothPieces(positions: Float32Array): number {
  const triangles = Math.floor(positions.length / 9);
  if (!triangles) return 1;
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < triangles * 9; i++) { const v = positions[i], k = i % 3; if (v < low[k]) low[k] = v; if (v > high[k]) high[k] = v; }
  const extent = Math.max(high[0] - low[0], high[1] - low[1], high[2] - low[2]);
  if (!(extent > 0) || !Number.isFinite(extent)) return 1;
  const longest = new Float32Array(triangles);
  for (let t = 0; t < triangles; t++) {
    const o = t * 9; let most = 0;
    for (let c = 0; c < 3; c++) {
      const a = o + c * 3, b = o + (c + 1) % 3 * 3;
      most = Math.max(most, Math.hypot(positions[a] - positions[b], positions[a + 1] - positions[b + 1], positions[a + 2] - positions[b + 2]));
    }
    longest[t] = most;
  }
  longest.sort();
  const typical = longest[Math.min(triangles - 1, Math.floor(triangles * .9))];
  let pieces = Math.min(MOST_PIECES, Math.ceil(typical / (extent / CELLS) - 1e-9));
  while (pieces > 1 && triangles * pieces * pieces > MOST_TRIANGLES) pieces--;
  return Math.max(1, pieces);
}

/** `positions` (triangles, three corners each) rounded as above: the same
 * array when the mesh is dense enough already, else a new one of smaller
 * triangles on the curved surface, wound as they were. */
export function smoothSource(positions: Float32Array, pieces = smoothPieces(positions)): Float32Array {
  const triangles = Math.floor(positions.length / 9);
  if (pieces <= 1 || !triangles) return positions;
  // Corners that coincide are one vertex (-0 and 0 are one place): found by
  // their bits in an open table, numbered as they first come.
  const bits = new Uint32Array(positions.buffer, positions.byteOffset, triangles * 9);
  const place = (word: number) => word === 0x80000000 ? 0 : word;
  const vertex = new Int32Array(triangles * 3), first = new Int32Array(triangles * 3);
  let slots = 16; while (slots < triangles * 6) slots *= 2;
  const table = new Int32Array(slots).fill(-1);
  let count = 0;
  for (let i = 0; i < triangles * 3; i++) {
    const x = place(bits[i * 3]), y = place(bits[i * 3 + 1]), z = place(bits[i * 3 + 2]);
    let slot = ((Math.imul(x, 0x9E3779B1) ^ Math.imul(y, 0x85EBCA77) ^ Math.imul(z, 0xC2B2AE3D)) >>> 0) & (slots - 1), id = table[slot];
    while (id >= 0) {
      const o = first[id] * 3;
      if (place(bits[o]) === x && place(bits[o + 1]) === y && place(bits[o + 2]) === z) break;
      slot = (slot + 1) & (slots - 1); id = table[slot];
    }
    if (id < 0) { id = count++; table[slot] = id; first[id] = i; }
    vertex[i] = id;
  }
  const points = new Float64Array(count * 3);
  for (let v = 0; v < count; v++) for (let k = 0; k < 3; k++) points[v * 3 + k] = positions[first[v] * 3 + k];
  // Each face's unit normal and area (none for a face with no area), and its angle at each corner.
  const normal = new Float64Array(triangles * 3), area = new Float64Array(triangles), angle = new Float64Array(triangles * 3);
  for (let t = 0; t < triangles; t++) {
    const a = vertex[t * 3] * 3, b = vertex[t * 3 + 1] * 3, c = vertex[t * 3 + 2] * 3;
    const ux = points[b] - points[a], uy = points[b + 1] - points[a + 1], uz = points[b + 2] - points[a + 2];
    const vx = points[c] - points[a], vy = points[c + 1] - points[a + 1], vz = points[c + 2] - points[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, length = Math.hypot(nx, ny, nz);
    if (!(length > 0) || !Number.isFinite(length)) continue;
    normal[t * 3] = nx / length; normal[t * 3 + 1] = ny / length; normal[t * 3 + 2] = nz / length; area[t] = length / 2;
    for (let k = 0; k < 3; k++) {
      const p = vertex[t * 3 + k] * 3, q = vertex[t * 3 + (k + 1) % 3] * 3, r = vertex[t * 3 + (k + 2) % 3] * 3;
      const ax = points[q] - points[p], ay = points[q + 1] - points[p + 1], az = points[q + 2] - points[p + 2];
      const bx = points[r] - points[p], by = points[r + 1] - points[p + 1], bz = points[r + 2] - points[p + 2];
      const la = Math.hypot(ax, ay, az), lb = Math.hypot(bx, by, bz);
      angle[t * 3 + k] = la > 0 && lb > 0 ? Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by + az * bz) / (la * lb)))) : 0;
    }
  }
  // The corners around each vertex.
  const start = new Int32Array(count + 1);
  for (let i = 0; i < triangles * 3; i++) start[vertex[i] + 1]++;
  for (let v = 0; v < count; v++) start[v + 1] += start[v];
  const around = new Int32Array(triangles * 3), fill = start.slice(0, count);
  for (let i = 0; i < triangles * 3; i++) around[fill[vertex[i]]++] = i;
  // Each corner's smooth normal: the faces around its vertex that turn less
  // than SMOOTH_DEGREES from its own, by their area and their angle there.
  // (NaN where its face has no area: equal to nothing, so its edges stay straight.)
  const limit = Math.cos(SMOOTH_DEGREES * Math.PI / 180), corner = new Float64Array(triangles * 9).fill(NaN);
  for (let i = 0; i < triangles * 3; i++) {
    const t = Math.floor(i / 3);
    if (!(area[t] > 0)) continue;
    const v = vertex[i]; let x = 0, y = 0, z = 0;
    for (let n = start[v]; n < start[v + 1]; n++) {
      const other = around[n], g = Math.floor(other / 3);
      if (!(area[g] > 0) || normal[t * 3] * normal[g * 3] + normal[t * 3 + 1] * normal[g * 3 + 1] + normal[t * 3 + 2] * normal[g * 3 + 2] < limit) continue;
      const weight = area[g] ** AREA_POWER * angle[other];
      x += normal[g * 3] * weight; y += normal[g * 3 + 1] * weight; z += normal[g * 3 + 2] * weight;
    }
    const length = Math.hypot(x, y, z);
    if (length > 0 && Number.isFinite(length)) { corner[i * 3] = x / length; corner[i * 3 + 1] = y / length; corner[i * 3 + 2] = z / length; }
    else { corner[i * 3] = normal[t * 3]; corner[i * 3 + 1] = normal[t * 3 + 1]; corner[i * 3 + 2] = normal[t * 3 + 2]; }
  }
  // The points along each edge, from its lower vertex to its higher. Where
  // exactly two faces meet in it, it leaves each end within both faces'
  // tangent planes there: within the one plane where their normals are alike
  // (a smooth edge bends over the surface), along the line the two planes
  // share where they differ (a crease bends along itself: a cylinder's rim
  // is round, a box's edge straight). An open edge, or one of three faces,
  // is straight.
  // (Each edge by number, as first met; `side`: the edge of each face's side, none where its two ends are one vertex.)
  const numbers = new Map<number, number>(), side = new Int32Array(triangles * 3).fill(-1);
  // Its lower and higher vertex; the faces it has (three stands for more); and the first two faces' corners at its lower end and its higher.
  const ends: number[] = [], faces: number[] = [], corners: number[] = [];
  for (let t = 0; t < triangles; t++) for (let k = 0; k < 3; k++) {
    const a = vertex[t * 3 + k], b = vertex[t * 3 + (k + 1) % 3];
    if (a === b) continue;
    const low = Math.min(a, b), high = Math.max(a, b), key = low * count + high; let edge = numbers.get(key);
    if (edge === undefined) { numbers.set(key, edge = faces.length); ends.push(low, high); faces.push(0); corners.push(-1, -1, -1, -1); }
    side[t * 3 + k] = edge;
    // (The face's corner at the edge's lower vertex, then at its higher.)
    if (faces[edge] < 2) { corners[edge * 4 + faces[edge] * 2] = a < b ? t * 3 + k : t * 3 + (k + 1) % 3; corners[edge * 4 + faces[edge] * 2 + 1] = a < b ? t * 3 + (k + 1) % 3 : t * 3 + k; }
    if (faces[edge] < 3) faces[edge]++;
  }
  // Each edge's two control points (a third of the way from each end), then the points between its ends.
  const stride = 6 + (pieces - 1) * 3, along = new Float64Array(faces.length * stride);
  for (let edge = 0; edge < faces.length; edge++) {
    const low = ends[edge * 2] * 3, high = ends[edge * 2 + 1] * 3, out = edge * stride;
    for (let k = 0; k < 3; k++) { along[out + k] = (2 * points[low + k] + points[high + k]) / 3; along[out + 3 + k] = (2 * points[high + k] + points[low + k]) / 3; }
    if (faces[edge] === 2) for (let end = 0; end < 2; end++) {
      // This end's two normals (one from each face), and the third of the edge that leaves it.
      const n = corners[edge * 4 + end] * 3, m = corners[edge * 4 + 2 + end] * 3, from = end ? high : low, to = end ? low : high, o = out + end * 3;
      const tx = (points[to] - points[from]) / 3, ty = (points[to + 1] - points[from + 1]) / 3, tz = (points[to + 2] - points[from + 2]) / 3;
      const alike = corner[n] * corner[m] + corner[n + 1] * corner[m + 1] + corner[n + 2] * corner[m + 2];
      if (!(alike === alike)) continue;
      if (alike >= ALIKE) {
        // Within their plane (the mean of the two, where they are not the same).
        let x = corner[n] + corner[m], y = corner[n + 1] + corner[m + 1], z = corner[n + 2] + corner[m + 2];
        const length = Math.hypot(x, y, z); x /= length; y /= length; z /= length;
        const off = tx * x + ty * y + tz * z;
        along[o] = points[from] + tx - off * x; along[o + 1] = points[from + 1] + ty - off * y; along[o + 2] = points[from + 2] + tz - off * z;
      } else {
        // Along the line the two planes share.
        let x = corner[n + 1] * corner[m + 2] - corner[n + 2] * corner[m + 1], y = corner[n + 2] * corner[m] - corner[n] * corner[m + 2], z = corner[n] * corner[m + 1] - corner[n + 1] * corner[m];
        const length = Math.hypot(x, y, z); x /= length; y /= length; z /= length;
        const on = tx * x + ty * y + tz * z;
        along[o] = points[from] + on * x; along[o + 1] = points[from + 1] + on * y; along[o + 2] = points[from + 2] + on * z;
      }
    }
    for (let step = 1; step < pieces; step++) {
      const s = step / pieces, r = 1 - s;
      for (let k = 0; k < 3; k++)
        along[out + 6 + (step - 1) * 3 + k] = r * r * r * points[low + k] + 3 * r * r * s * along[out + k] + 3 * r * s * s * along[out + 3 + k] + s * s * s * points[high + k];
    }
  }
  // A mesh with nothing to round (a box: every edge hard or flat) is left as it is too.
  let extent = 0, bent = 0;
  for (let i = 0; i < points.length; i++) extent = Math.max(extent, Math.abs(points[i]));
  for (let edge = 0; edge < faces.length; edge++) {
    const a = ends[edge * 2] * 3, b = ends[edge * 2 + 1] * 3, out = edge * stride;
    for (let k = 0; k < 3; k++) bent = Math.max(bent, Math.abs(along[out + k] - (2 * points[a + k] + points[b + k]) / 3), Math.abs(along[out + 3 + k] - (2 * points[b + k] + points[a + k]) / 3));
  }
  if (!(bent > extent * 1e-7)) return positions;
  const out = new Float32Array(triangles * pieces * pieces * 9);
  let written = 0;
  const lattice = new Float64Array((pieces + 1) * (pieces + 2) / 2 * 3), at = (i: number, j: number) => (i * (2 * pieces + 3 - i) / 2 + j) * 3;
  // Of the face's three sides (each from one of its vertices to the next): where its
  // edge's points start, whether it runs the edge's own way, and its control point near its start and near its end.
  const base = [0, 0, 0], forward = [false, false, false], near = [0, 0, 0], far = [0, 0, 0], middle = [0, 0, 0];
  for (let t = 0; t < triangles; t++) {
    const v0 = vertex[t * 3], v1 = vertex[t * 3 + 1], v2 = vertex[t * 3 + 2];
    // A face of two vertices only is no face: its two sides are one edge, there and back.
    if (v0 === v1 || v1 === v2 || v2 === v0) continue;
    for (let n = 0; n < 3; n++) {
      base[n] = side[t * 3 + n] * stride; forward[n] = vertex[t * 3 + n] < vertex[t * 3 + (n + 1) % 3];
      near[n] = base[n] + (forward[n] ? 0 : 3); far[n] = base[n] + (forward[n] ? 3 : 0);
    }
    const p0 = v0 * 3, p1 = v1 * 3, p2 = v2 * 3;
    // (b210, b120 on side 0; b021, b012 on side 1; b102, b201 on side 2.)
    for (let k = 0; k < 3; k++) {
      const e = (along[near[0] + k] + along[far[0] + k] + along[near[1] + k] + along[far[1] + k] + along[near[2] + k] + along[far[2] + k]) / 6;
      const mean = (points[p0 + k] + points[p1 + k] + points[p2 + k]) / 3;
      middle[k] = e + (e - mean) / 2;
    }
    // Its lattice: i pieces toward the second vertex, j toward the third.
    for (let i = 0; i <= pieces; i++) for (let j = 0; i + j <= pieces; j++) {
      const o = at(i, j), h = pieces - i - j;
      // On a side: the point so many pieces along it from its start (the edge's own points run from its lower vertex).
      const on = i === 0 && j === 0 ? p0 : i === pieces ? p1 : j === pieces ? p2
        : j === 0 ? base[0] + 6 + ((forward[0] ? i : pieces - i) - 1) * 3
        : h === 0 ? base[1] + 6 + ((forward[1] ? j : pieces - j) - 1) * 3
        : i === 0 ? base[2] + 6 + ((forward[2] ? pieces - j : j) - 1) * 3 : -1;
      if (on >= 0) {
        const from = (i === 0 && j === 0) || i === pieces || j === pieces ? points : along;
        lattice[o] = from[on]; lattice[o + 1] = from[on + 1]; lattice[o + 2] = from[on + 2];
        continue;
      }
      const a = h / pieces, b = i / pieces, c = j / pieces;
      for (let k = 0; k < 3; k++)
        lattice[o + k] = a * a * a * points[p0 + k] + b * b * b * points[p1 + k] + c * c * c * points[p2 + k]
          + 3 * a * a * b * along[near[0] + k] + 3 * a * b * b * along[far[0] + k]
          + 3 * b * b * c * along[near[1] + k] + 3 * b * c * c * along[far[1] + k]
          + 3 * c * c * a * along[near[2] + k] + 3 * c * a * a * along[far[2] + k]
          + 6 * a * b * c * middle[k];
    }
    for (let i = 0; i < pieces; i++) for (let j = 0; i + j < pieces; j++) {
      for (let n = 0; n < (i + j < pieces - 1 ? 6 : 3); n++) {
        // (One triangle, and where there is room the one that completes its quad.)
        const o = n === 0 ? at(i, j) : n === 1 || n === 3 ? at(i + 1, j) : n === 2 || n === 5 ? at(i, j + 1) : at(i + 1, j + 1);
        out[written++] = lattice[o]; out[written++] = lattice[o + 1]; out[written++] = lattice[o + 2];
      }
    }
  }
  return written === out.length ? out : out.slice(0, written);
}
