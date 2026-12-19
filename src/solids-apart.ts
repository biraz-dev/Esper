// Two solids written into one file stay two only while no corner of one is
// a corner of the other: a printing slicer makes one vertex of corners that
// coincide, and then cannot take the solids apart. The pieces of a Slice
// share the face they were cut along, and the mesher puts most of their
// corners there on the very same places. So the solid written later is set
// back from the one before it: each of its corners that lies on a corner of
// the other moves a hundredth of a millimetre into its own solid, square to
// the shared face (at the rim of the cut, along the form's own surface).
// Nothing else moves, but a corner beside one that moved follows it where
// its triangle would otherwise fold over.
//
// A move of a hundredth of a millimetre can still cost a solid Mesh Master's
// print check (a few triangles beside the cut come to cross, or one becomes a
// sliver), where the piece exported alone passes it. So the solids are put in
// order (solidsInOrder): where one is judged worse as written than alone, the
// solids are tried in another order, and the order that loses fewest is kept.
// So is a set-back that leaves a corner within reach of the solid before it,
// or turns triangles over, whatever Mesh Master's cleaning makes of it.

import { meshMasterPasses } from './master-verdict';

/** How near a corner of one solid may lie to a corner of another before the
 * two count as one place, and how far such a corner is set back (mm). */
export const SOLIDS_NEAR = .005, SOLIDS_BACK = .01;
/** How many of Mesh Master's verdicts the order guard asks for each solid while it looks for a better order than the
 * one given (solidsInOrder): past them it keeps the best order it has found, its lost solids named as ever, and says
 * the search was cut short (it tries some orders, not all, bound or not: each lost solid first in turn, round by round). Eight solids whose set-backs all failed asked 64 verdicts without it (each tried
 * first in turn, and every solid after it judged again): their count grew with the square of the solids'. */
export const ORDER_VERDICTS = 2;

/** What setSolidApart did: the solid's corners (each place once); how many
 * lay within `near` of a corner of the solids before it; how many moved and
 * the farthest any went; how many still lie within `near` (none, unless the
 * solid is too small for it); and the triangles that came out facing the
 * other way. */
export type SetApart = { corners: number; coincided: number; moved: number; farthest: number; near: number; turned: number };

// Triangles (nine numbers each) as a mesh: corners with exactly the same
// numbers are one vertex. `start`/`around`: the corners at each vertex.
function meshOf(triangles: Float32Array) {
  const corners = triangles.length / 3, vertexOf = new Uint32Array(corners);
  const bits = new Uint32Array(triangles.buffer, triangles.byteOffset, triangles.length);
  let size = 16; while (size < corners * 2) size *= 2;
  const table = new Int32Array(size).fill(-1), points = new Float64Array(corners * 3), key = new Uint32Array(corners * 3);
  // (Nothing and minus nothing are one place.)
  const word = (at: number) => bits[at] === 0x80000000 ? 0 : bits[at];
  let count = 0;
  for (let corner = 0; corner < corners; corner++) {
    const a = word(corner * 3), b = word(corner * 3 + 1), c = word(corner * 3 + 2);
    let slot = (Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(c, 83492791)) & (size - 1);
    for (;;) {
      const at = table[slot];
      if (at < 0) {
        table[slot] = count; key[count * 3] = a; key[count * 3 + 1] = b; key[count * 3 + 2] = c;
        for (let k = 0; k < 3; k++) points[count * 3 + k] = triangles[corner * 3 + k] + 0;
        vertexOf[corner] = count++; break;
      }
      if (key[at * 3] === a && key[at * 3 + 1] === b && key[at * 3 + 2] === c) { vertexOf[corner] = at; break; }
      slot = (slot + 1) & (size - 1);
    }
  }
  const start = new Uint32Array(count + 1);
  for (let corner = 0; corner < corners; corner++) start[vertexOf[corner] + 1]++;
  for (let v = 0; v < count; v++) start[v + 1] += start[v];
  const fill = start.slice(0, count), around = new Uint32Array(corners);
  for (let corner = 0; corner < corners; corner++) around[fill[vertexOf[corner]]++] = corner;
  return { points: points.slice(0, count * 3), vertexOf, count, faces: corners / 3, start, around };
}
type Mesh = ReturnType<typeof meshOf>;

/** Whether triangles (nine numbers each) are closed as a printing slicer
 * reads them: corners with exactly the same numbers are one vertex, and every
 * edge between two vertices is walked once each way. */
export function isClosed(triangles: Float32Array): boolean {
  const { vertexOf, count, faces } = meshOf(triangles);
  if (!faces) return true;
  // Each directed edge as one number (a vertex count stays far below 2^26).
  const edges = new Float64Array(faces * 3);
  for (let face = 0; face < faces; face++) for (let k = 0; k < 3; k++) {
    edges[face * 3 + k] = vertexOf[face * 3 + k] * count + vertexOf[face * 3 + (k + 1) % 3];
  }
  edges.sort();
  const times = (key: number) => {
    let low = 0, high = edges.length;
    while (low < high) { const mid = (low + high) >> 1; if (edges[mid] < key) low = mid + 1; else high = mid; }
    let n = 0; while (low + n < edges.length && edges[low + n] === key) n++;
    return n;
  };
  for (let i = 0; i < edges.length; i++) {
    if (i + 1 < edges.length && edges[i + 1] === edges[i]) return false;
    const a = Math.floor(edges[i] / count), b = edges[i] - a * count;
    if (times(b * count + a) !== 1) return false;
  }
  return true;
}

// A face's normal into `out` at `at` (unit; nothing for a face with no
// area). Returns how wide the face is for its length: twice its area over
// its longest side squared (a sliver: next to nothing).
function normalOf(points: Float64Array, vertexOf: Uint32Array, face: number, out: Float64Array, at: number): number {
  const a = vertexOf[face * 3] * 3, b = vertexOf[face * 3 + 1] * 3, c = vertexOf[face * 3 + 2] * 3;
  const ux = points[b] - points[a], uy = points[b + 1] - points[a + 1], uz = points[b + 2] - points[a + 2];
  const vx = points[c] - points[a], vy = points[c + 1] - points[a + 1], vz = points[c + 2] - points[a + 2];
  const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, length = Math.hypot(x, y, z);
  out[at] = length ? x / length : 0; out[at + 1] = length ? y / length : 0; out[at + 2] = length ? z / length : 0;
  const longest = Math.max(ux * ux + uy * uy + uz * uz, vx * vx + vy * vy + vz * vz, (ux - vx) ** 2 + (uy - vy) ** 2 + (uz - vz) ** 2);
  return longest ? length / longest : 0;
}
function normalsOf(mesh: Mesh) {
  const normals = new Float64Array(mesh.faces * 3), wide = new Float64Array(mesh.faces);
  for (let face = 0; face < mesh.faces; face++) wide[face] = normalOf(mesh.points, mesh.vertexOf, face, normals, face * 3);
  return { normals, wide };
}

// The vertices of a mesh in cells of `cell`: the nearest within `cell` of a place, or -1.
function nearestIn(mesh: Mesh, cell: number) {
  const heads = new Map<number, number>(), next = new Int32Array(mesh.count);
  const keyOf = (x: number, y: number, z: number) => (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) | 0;
  for (let v = 0; v < mesh.count; v++) {
    const key = keyOf(Math.floor(mesh.points[v * 3] / cell), Math.floor(mesh.points[v * 3 + 1] / cell), Math.floor(mesh.points[v * 3 + 2] / cell));
    next[v] = heads.get(key) ?? -1; heads.set(key, v);
  }
  return (x: number, y: number, z: number): number => {
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
    let best = -1, least = cell;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      for (let v = heads.get(keyOf(cx + dx, cy + dy, cz + dz)) ?? -1; v >= 0; v = next[v]) {
        const far = Math.hypot(mesh.points[v * 3] - x, mesh.points[v * 3 + 1] - y, mesh.points[v * 3 + 2] - z);
        if (far <= least) { least = far; best = v; }
      }
    }
    return best;
  };
}

/** A face too thin to tell which way it looks (normalOf's measure). */
const SLIVER = .02;
/** Two faces lie against each other when they look this nearly opposite ways (the cosine). */
const OPPOSED = .9;
/** A triangle would fold when less than this were left of it (leftOf): turned sixty degrees, or squeezed to half its
 * size. (Following sooner, at twenty degrees, was measured and left more triangles crossing, not fewer.) */
const FOLDED = .5;

/**
 * Sets `triangles` (one closed solid, nine numbers a triangle, changed in
 * place) back from `earlier` (the solids written before it): each of its
 * corners within `near` of a corner of theirs moves `back` into its own
 * solid, square to the faces it has against the other solid (at an edge
 * between two such faces, far enough that both stand `back` off, up to
 * twice `back`). A corner beside one that moved follows it where its
 * triangle would fold over or be squeezed thin. Should a corner still lie within `near` it is
 * moved again by half as much, up to three times. Corners that share a
 * place share it after, so the solid stays closed.
 */
export function setSolidApart(earlier: readonly Float32Array[], triangles: Float32Array, near = SOLIDS_NEAR, back = SOLIDS_BACK): SetApart {
  const own = meshOf(triangles), said: SetApart = { corners: own.count, coincided: 0, moved: 0, farthest: 0, near: 0, turned: 0 };
  const length = earlier.reduce((sum, solid) => sum + solid.length, 0);
  if (!own.count || !length) return said;
  const all = new Float32Array(length);
  earlier.reduce((at, solid) => { all.set(solid, at); return at + solid.length; }, 0);
  const others = meshOf(all), facing = normalsOf(others), nearest = nearestIn(others, near);
  const original = normalsOf(own), points = own.points, first = points.slice();
  // Each corner's way back, once found (a unit way, and how many times `back` it goes).
  const way = new Float64Array(own.count * 3), times = new Float64Array(own.count), mate = new Int32Array(own.count);
  const faceOf = (at: number) => Math.floor(own.around[at] / 3);
  const angleAt = (face: number, v: number) => {
    const k = own.vertexOf[face * 3] === v ? 0 : own.vertexOf[face * 3 + 1] === v ? 1 : 2;
    const a = v * 3, b = own.vertexOf[face * 3 + (k + 1) % 3] * 3, c = own.vertexOf[face * 3 + (k + 2) % 3] * 3;
    const ux = points[b] - points[a], uy = points[b + 1] - points[a + 1], uz = points[b + 2] - points[a + 2];
    const vx = points[c] - points[a], vy = points[c + 1] - points[a + 1], vz = points[c + 2] - points[a + 2];
    const lu = Math.hypot(ux, uy, uz), lv = Math.hypot(vx, vy, vz);
    return lu && lv ? Math.acos(Math.max(-1, Math.min(1, (ux * vx + uy * vy + uz * vz) / (lu * lv)))) : 0;
  };
  const normal = new Float64Array(3), shift = new Float64Array(own.count * 3), shifted = new Uint8Array(own.count);
  // What is left of a face once its corners have made their moves so far: its area as seen from where it looked
  // (`normals`), over its area before. One: unchanged or only carried along. A half: turned sixty degrees, or squeezed
  // to half its size. Under nothing: turned over.
  const leftOf = (face: number, normals: Float64Array) => {
    const a = own.vertexOf[face * 3] * 3, b = own.vertexOf[face * 3 + 1] * 3, c = own.vertexOf[face * 3 + 2] * 3;
    const px = points[b] - points[a], py = points[b + 1] - points[a + 1], pz = points[b + 2] - points[a + 2];
    const qx = points[c] - points[a], qy = points[c + 1] - points[a + 1], qz = points[c + 2] - points[a + 2];
    const before = Math.hypot(py * qz - pz * qy, pz * qx - px * qz, px * qy - py * qx);
    if (!before) return 0;
    const ux = px + shift[b] - shift[a], uy = py + shift[b + 1] - shift[a + 1], uz = pz + shift[b + 2] - shift[a + 2];
    const vx = qx + shift[c] - shift[a], vy = qy + shift[c + 1] - shift[a + 1], vz = qz + shift[c + 2] - shift[a + 2];
    return ((uy * vz - uz * vy) * normals[face * 3] + (uz * vx - ux * vz) * normals[face * 3 + 1] + (ux * vy - uy * vx) * normals[face * 3 + 2]) / before;
  };
  for (let pass = 0; pass < 4; pass++) {
    let seeds = 0;
    for (let v = 0; v < own.count; v++) { mate[v] = nearest(points[v * 3], points[v * 3 + 1], points[v * 3 + 2]); if (mate[v] >= 0) seeds++; }
    if (!pass) said.coincided = seeds;
    if (!seeds) break;
    const { normals, wide } = pass ? normalsOf(own) : original;
    // The way back of each corner that has faces against the other solid: off those faces.
    const waiting: number[] = [];
    for (let v = 0; v < own.count; v++) {
      if (mate[v] < 0 || times[v]) continue;
      // Off each face it has against the other solid by the same amount, and along each other face it has (at the rim
      // of the cut, along the form's own surface: square to the cut it would leave the solid where the piece is thin):
      // the shortest way m with m · n = 1 for each face against, and m · g = 0 for each other face.
      const against: number[] = [], rest: number[] = [];
      for (let at = own.start[v]; at < own.start[v + 1]; at++) {
        const face = faceOf(at);
        if (wide[face] < SLIVER) continue;
        const nx = normals[face * 3], ny = normals[face * 3 + 1], nz = normals[face * 3 + 2];
        // (Against the other solid: its three corners lie on corners of that one, and one of its faces at this corner looks the opposite way.)
        let opposed = mate[own.vertexOf[face * 3]] >= 0 && mate[own.vertexOf[face * 3 + 1]] >= 0 && mate[own.vertexOf[face * 3 + 2]] >= 0;
        if (opposed) {
          opposed = false;
          for (let other = others.start[mate[v]]; other < others.start[mate[v] + 1] && !opposed; other++) {
            const face = Math.floor(others.around[other] / 3);
            opposed = facing.wide[face] >= SLIVER && nx * facing.normals[face * 3] + ny * facing.normals[face * 3 + 1] + nz * facing.normals[face * 3 + 2] < -OPPOSED;
          }
        }
        (opposed ? against : rest).push(face);
      }
      if (!against.length) { waiting.push(v); continue; }
      let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0, x = 0, y = 0, z = 0, weight = 0;
      const add = (face: number, held: boolean) => {
        const nx = normals[face * 3], ny = normals[face * 3 + 1], nz = normals[face * 3 + 2], angle = angleAt(face, v);
        xx += nx * nx * angle; xy += nx * ny * angle; xz += nx * nz * angle; yy += ny * ny * angle; yz += ny * nz * angle; zz += nz * nz * angle; weight += angle;
        if (held) { x += nx * angle; y += ny * angle; z += nz * angle; }
      };
      for (const face of against) add(face, true);
      // (A face that lies in the cut with those, though not all its corners lie on the other solid's, holds nothing still.)
      for (const face of rest) if (!against.some(other => normals[face * 3] * normals[other * 3] + normals[face * 3 + 1] * normals[other * 3 + 1] + normals[face * 3 + 2] * normals[other * 3 + 2] > OPPOSED)) add(face, false);
      // (A little of the unit matrix keeps it solvable where the faces lie in one plane or two, and gives the shortest way.)
      const little = weight * 1e-4; xx += little; yy += little; zz += little;
      const cx = yy * zz - yz * yz, cy = xz * yz - xy * zz, cz = xy * yz - xz * yy, det = xx * cx + xy * cy + xz * cz;
      const mx = (x * cx + y * cy + z * cz) / det, my = (x * cy + y * (xx * zz - xz * xz) + z * (xy * xz - xx * yz)) / det,
        mz = (x * cz + y * (xy * xz - xx * yz) + z * (xx * yy - xy * xy)) / det, size = Math.hypot(mx, my, mz);
      if (!(size > 0) || !Number.isFinite(size)) { waiting.push(v); continue; }
      way[v * 3] = -mx / size; way[v * 3 + 1] = -my / size; way[v * 3 + 2] = -mz / size; times[v] = Math.min(2, Math.max(1, size));
    }
    // One with none goes the way of the corners beside it that have one; with none beside it, into its own solid.
    for (let round = 0; round < 8 && waiting.length; round++) {
      const found: number[][] = [];
      for (const v of waiting) {
        let x = 0, y = 0, z = 0, count = 0;
        for (let at = own.start[v]; at < own.start[v + 1]; at++) {
          const face = faceOf(at);
          for (let k = 0; k < 3; k++) {
            const u = own.vertexOf[face * 3 + k];
            if (u !== v && mate[u] >= 0 && times[u]) { x += way[u * 3] * times[u]; y += way[u * 3 + 1] * times[u]; z += way[u * 3 + 2] * times[u]; count++; }
          }
        }
        const size = Math.hypot(x, y, z);
        if (count && size) found.push([v, x / size, y / size, z / size, size / count]);
      }
      if (!found.length) break;
      for (const [v, x, y, z, far] of found) { way[v * 3] = x; way[v * 3 + 1] = y; way[v * 3 + 2] = z; times[v] = Math.max(1, Math.min(2, far)); waiting.splice(waiting.indexOf(v), 1); }
    }
    for (const v of waiting) {
      let x = 0, y = 0, z = 0;
      for (const slivers of [false, true]) {
        for (let at = own.start[v]; at < own.start[v + 1] && !(slivers && (x || y || z)); at++) {
          const face = faceOf(at);
          if (!slivers && wide[face] < SLIVER) continue;
          const angle = angleAt(face, v);
          x += normals[face * 3] * angle; y += normals[face * 3 + 1] * angle; z += normals[face * 3 + 2] * angle;
        }
      }
      const size = Math.hypot(x, y, z);
      if (size) { way[v * 3] = -x / size; way[v * 3 + 1] = -y / size; way[v * 3 + 2] = -z / size; times[v] = 1; }
    }
    // The move, and the corners that follow so that no triangle folds.
    const step = pass ? back / 2 : back;
    shift.fill(0); shifted.fill(0);
    const touched = new Set<number>();
    for (let v = 0; v < own.count; v++) {
      if (mate[v] < 0 || !times[v]) continue;
      for (let k = 0; k < 3; k++) shift[v * 3 + k] = way[v * 3 + k] * times[v] * step;
      shifted[v] = 1;
      for (let at = own.start[v]; at < own.start[v + 1]; at++) touched.add(faceOf(at));
    }
    const far = (v: number) => Math.hypot(shift[v * 3], shift[v * 3 + 1], shift[v * 3 + 2]);
    for (let round = 0; round < 12; round++) {
      // In a triangle that would fold, the corner that moves farthest leads and the others go with it.
      const pull = new Map<number, number[]>();
      for (const face of touched) {
        const a = own.vertexOf[face * 3], b = own.vertexOf[face * 3 + 1], c = own.vertexOf[face * 3 + 2];
        if (!(shifted[a] + shifted[b] + shifted[c]) || leftOf(face, normals) >= FOLDED) continue;
        const lead = far(a) >= far(b) ? (far(a) >= far(c) ? a : c) : far(b) >= far(c) ? b : c, most = far(lead);
        for (const v of [a, b, c]) {
          if (v === lead || Math.hypot(shift[v * 3] - shift[lead * 3], shift[v * 3 + 1] - shift[lead * 3 + 1], shift[v * 3 + 2] - shift[lead * 3 + 2]) < most * 1e-3) continue;
          const sum = pull.get(v) ?? pull.set(v, [0, 0, 0, 0]).get(v)!;
          sum[0] += shift[lead * 3]; sum[1] += shift[lead * 3 + 1]; sum[2] += shift[lead * 3 + 2]; sum[3]++;
        }
      }
      if (!pull.size) break;
      for (const [v, sum] of pull) {
        for (let k = 0; k < 3; k++) shift[v * 3 + k] = sum[k] / sum[3];
        shifted[v] = 1;
        for (let at = own.start[v]; at < own.start[v + 1]; at++) touched.add(faceOf(at));
      }
    }
    // As the file holds them: single precision.
    for (let v = 0; v < own.count; v++) if (shifted[v]) for (let k = 0; k < 3; k++) points[v * 3 + k] = Math.fround(points[v * 3 + k] + shift[v * 3 + k]);
  }
  for (let v = 0; v < own.count; v++) {
    const far = Math.hypot(points[v * 3] - first[v * 3], points[v * 3 + 1] - first[v * 3 + 1], points[v * 3 + 2] - first[v * 3 + 2]);
    if (far > 0) { said.moved++; said.farthest = Math.max(said.farthest, far); }
    if (nearest(points[v * 3], points[v * 3 + 1], points[v * 3 + 2]) >= 0) said.near++;
  }
  if (!said.moved) return said;
  for (let face = 0; face < own.faces; face++) {
    if (original.wide[face] <= 0) continue;
    normalOf(points, own.vertexOf, face, normal, 0);
    if (normal[0] * original.normals[face * 3] + normal[1] * original.normals[face * 3 + 1] + normal[2] * original.normals[face * 3 + 2] <= 0) said.turned++;
  }
  for (let corner = 0; corner < own.vertexOf.length; corner++) for (let k = 0; k < 3; k++) triangles[corner * 3 + k] = points[own.vertexOf[corner] * 3 + k];
  return said;
}

/** The solids of a file put in order (solidsInOrder): `order`, their numbers
 * (places in the list given) in the order they are written; `placed`, each
 * one's triangles as written (the first exactly as given, each later one set
 * back from those before it); `moved`, whether each was moved at all; `lost`,
 * the solids Mesh Master passes alone and fails as written, or whose set-back
 * turned triangles over; `near`, those that keep a corner within SOLIDS_NEAR
 * of a solid before them (a slicer may join them there); in the order kept;
 * `stopped`, that the verdicts ran out (ORDER_VERDICTS) before the search
 * for an order with fewer lost solids was done. */
export type SolidsInOrder = { order: number[]; placed: Float32Array[]; moved: boolean[]; lost: number[]; near: number[]; stopped?: boolean };

// The bits of a list of numbers, folded: placements of one solid told apart without keeping each.
function fold(triangles: Float32Array) {
  const bits = new Uint32Array(triangles.buffer, triangles.byteOffset, triangles.length);
  let a = 2166136261, b = 0x9e3779b9;
  for (let i = 0; i < bits.length; i++) { a = Math.imul(a ^ bits[i], 16777619); b = Math.imul(b ^ bits[i], 2246822519) + i | 0; }
  return `${a >>> 0}:${b >>> 0}:${bits.length}`;
}

/**
 * The order to write `alone` in (each a closed solid, nine numbers a
 * triangle, as it is written by itself; left as they are), each later one
 * set back from those before it (setSolidApart). In the order given unless a
 * solid that `passes` alone fails as written: then each such solid is tried
 * first, the others following in the order they had, and the order with
 * fewest such solids is kept (the earlier on a tie), again until none is lost
 * or no move loses fewer. A solid whose set-back turned triangles over is
 * lost whatever the verdict, and one left with a corner near a solid before
 * it counts as one lost too (`near`). `passes`: Mesh Master's verdict
 * (master-verdict.ts), asked only of a solid that moved and is otherwise
 * whole, and of a solid alone only where it fails as written. `setApart`:
 * the set-back (setSolidApart; a test's stand-in).
 *
 * Nothing is asked that cannot change the order kept or the solids told: a
 * solid known to fail alone is never lost, so it is not judged as written
 * again; an order tried is given up as soon as it loses as many as the best
 * so far (only one that loses fewer is taken); and a solid is set back only
 * from the solids before it whose boxes come within reach of its own (no
 * corner of another can lie within SOLIDS_NEAR of one of it, however far
 * the set-back moves it: setSolidApart would move nothing for them).
 *
 * And the search is bounded: the order given is judged in full, and the
 * search for a better one asks ORDER_VERDICTS verdicts a solid at most, in
 * all. Where they run out, the order being tried is given up (incomplete, it
 * is never kept), the best found so far is kept, and `stopped` says so.
 */
export function solidsInOrder(alone: readonly Float32Array[], passes: (triangles: Float32Array) => boolean = meshMasterPasses,
  setApart: (earlier: readonly Float32Array[], triangles: Float32Array) => SetApart = setSolidApart): SolidsInOrder {
  const aloneVerdict: (boolean | undefined)[] = [], written = alone.map(() => new Map<string, boolean>()), boxes = alone.map(boxOf);
  // (The verdicts asked, and how many may be: as many as the order given asks, then ORDER_VERDICTS a solid more.)
  let asked = 0, limit = Infinity;
  const verdict = (triangles: Float32Array) => { asked++; return passes(triangles); };
  // (Within reach: boxes within SOLIDS_NEAR, and room for the farthest a set-back moves a corner, ten times SOLIDS_BACK.)
  const margin = SOLIDS_NEAR + 10 * SOLIDS_BACK;
  const reach = (a: number, b: number) => [0, 1, 2].every(axis => boxes[a][axis] <= boxes[b][axis + 3] + margin && boxes[b][axis] <= boxes[a][axis + 3] + margin);
  // (`bound`: give up once this many are lost; the placing is then incomplete, and never kept. None where the
  // verdicts ran out before it was placed.)
  const place = (order: number[], bound = Infinity): SolidsInOrder | null => {
    const placed: Float32Array[] = [], moved: boolean[] = [], before: number[] = [], lost: number[] = [], near: number[] = [];
    for (const k of order) {
      if (lost.length + near.filter(j => !lost.includes(j)).length >= bound) break;
      let triangles = alone[k], wasMoved = false, turned = false;
      const within = before.filter(j => reach(j, k));
      if (within.length) {
        const copy = alone[k].slice(), said = setApart(within.map(j => placed[j]), copy);
        if (said.moved) { triangles = copy; wasMoved = true; }
        if (said.near) near.push(k);
        turned = said.turned > 0;
      }
      before.push(k); placed[k] = triangles; moved[k] = wasMoved;
      if (turned) { lost.push(k); continue; }
      // (Lost only if it passes alone: one known to fail alone needs no verdict as written.)
      if (!wasMoved || aloneVerdict[k] === false) continue;
      // (A solid set back the same way twice is judged once.)
      const key = fold(triangles);
      let now = written[k].get(key);
      if (now === undefined) {
        if (asked >= limit) return null;
        written[k].set(key, now = verdict(triangles));
      }
      if (now) continue;
      if (aloneVerdict[k] === undefined) {
        if (asked >= limit) return null;
        aloneVerdict[k] = verdict(alone[k]);
      }
      if (aloneVerdict[k]) lost.push(k);
    }
    return { order, placed, moved, lost, near };
  };
  const losses = (placing: SolidsInOrder) => placing.lost.length + placing.near.filter(k => !placing.lost.includes(k)).length;
  let kept = place(alone.map((_, k) => k))!, stopped = false;
  limit = asked + ORDER_VERDICTS * alone.length;
  search: while (losses(kept)) {
    let better: SolidsInOrder | null = null;
    for (const k of [...new Set([...kept.lost, ...kept.near])]) {
      const tried = place([k, ...kept.order.filter(j => j !== k)], losses(better ?? kept));
      // (The verdicts ran out: the best placing found so far is kept.)
      if (!tried) { stopped = true; if (better) kept = better; break search; }
      if (losses(tried) < losses(better ?? kept)) better = tried;
    }
    if (!better) break;
    kept = better;
  }
  return stopped ? { ...kept, stopped } : kept;
}

/** A shape's corners as meshed (three numbers a corner, in its own frame) and the matrix that places them in the world
 * (sixteen numbers, as three.js keeps a matrix). */
export type ShapeCorners = { positions: Float32Array | Float64Array; matrix: ArrayLike<number> };

/**
 * Whether the pieces of a form written whole (`pieces`: each piece's shapes' corners) lie apart in the file all the
 * same: no corner of one piece lies within `near` of a corner of another's, each corner as the file holds it (its
 * matrix on it, as three.js places a point, then single precision), where a slicer would join them. Export STL asks it
 * of the mesh worker, off the page (export-selection.ts meshExportSDFs): judged there on the page, every corner of both
 * pieces of a ball sliced at Detail 4 took the page 7.6 seconds.
 *
 * Judged by boxes first: pieces whose boxes lie more than `near` apart along some axis have no such corners. Otherwise
 * only the corners within `near` of another piece's box are looked at, each against the corners of other pieces in
 * the 27 cells of `near` about it (a corner its piece already holds at the very same place is looked at once).
 */
export function piecesApart(pieces: readonly (readonly ShapeCorners[])[], near = SOLIDS_NEAR): boolean {
  const world = pieces.map(shapes => {
    const out = new Float32Array(shapes.reduce((sum, shape) => sum + Math.floor(shape.positions.length / 3) * 3, 0));
    let at = 0;
    for (const { positions, matrix: e } of shapes) {
      for (let i = 0; i + 2 < positions.length; i += 3, at += 3) {
        // (three.js's Vector3.applyMatrix4, to the last bit; the file's single precision is the array's own.)
        const x = positions[i], y = positions[i + 1], z = positions[i + 2], w = 1 / (e[3] * x + e[7] * y + e[11] * z + e[15]);
        out[at] = (e[0] * x + e[4] * y + e[8] * z + e[12]) * w;
        out[at + 1] = (e[1] * x + e[5] * y + e[9] * z + e[13]) * w;
        out[at + 2] = (e[2] * x + e[6] * y + e[10] * z + e[14]) * w;
      }
    }
    return out;
  });
  const boxes = world.map(boxOf);
  // (More than `near` apart along some axis, worked out as the distance between two corners is: no corner of the one
  // within `near` of the other's.)
  const beyond = (box: number[], x: number, y: number, z: number) =>
    box[0] - x > near || x - box[3] > near || box[1] - y > near || y - box[4] > near || box[2] - z > near || z - box[5] > near;
  const reach = boxes.map((box, a) => boxes.flatMap((other, b) => b !== a && ![0, 1, 2].some(axis =>
    other[axis] - box[axis + 3] > near || box[axis] - other[axis + 3] > near) ? [b] : []));
  if (reach.every(within => !within.length)) return true;
  // The corners that may lie near another piece's: within `near` of the box of one whose box comes within reach.
  const candidates = world.map((corners, a) => {
    const kept: number[] = [];
    if (reach[a].length) for (let at = 0; at < corners.length; at += 3) {
      if (reach[a].some(b => !beyond(boxes[b], corners[at], corners[at + 1], corners[at + 2]))) kept.push(at);
    }
    return kept;
  });
  // Cells `near` wide, each corner looked for in the 27 about its own (as Map keyed by cell, in arrays: a corner's
  // `cells`, its place, its piece, and the next corner in its slot of the table).
  const count = candidates.reduce((sum, kept) => sum + kept.length, 0);
  let size = 16; while (size < count * 2) size *= 2;
  const heads = new Int32Array(size).fill(-1), next = new Int32Array(count), owner = new Int32Array(count);
  const points = new Float64Array(count * 3), cells = new Float64Array(count * 3);
  const slot = (cx: number, cy: number, cz: number) => (Math.imul(cx, 73856093) ^ Math.imul(cy, 19349663) ^ Math.imul(cz, 83492791)) & (size - 1);
  const inCell = (e: number, cx: number, cy: number, cz: number) => cells[e * 3] === cx && cells[e * 3 + 1] === cy && cells[e * 3 + 2] === cz;
  let entries = 0;
  for (const [k, kept] of candidates.entries()) {
    const corners = world[k];
    for (const at of kept) {
      const x = corners[at], y = corners[at + 1], z = corners[at + 2];
      const cx = Math.floor(x / near), cy = Math.floor(y / near), cz = Math.floor(z / near), h = slot(cx, cy, cz);
      // (A corner its piece already holds at the very same place: the other pieces' corners it finds, that one found.)
      let again = false;
      for (let e = heads[h]; e >= 0 && !again; e = next[e]) again = owner[e] === k && points[e * 3] === x && points[e * 3 + 1] === y && points[e * 3 + 2] === z;
      if (again) continue;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        for (let e = heads[slot(cx + dx, cy + dy, cz + dz)]; e >= 0; e = next[e]) {
          if (owner[e] !== k && inCell(e, cx + dx, cy + dy, cz + dz) && Math.hypot(points[e * 3] - x, points[e * 3 + 1] - y, points[e * 3 + 2] - z) <= near) return false;
        }
      }
      owner[entries] = k; next[entries] = heads[h]; heads[h] = entries;
      points[entries * 3] = x; points[entries * 3 + 1] = y; points[entries * 3 + 2] = z;
      cells[entries * 3] = cx; cells[entries * 3 + 1] = cy; cells[entries * 3 + 2] = cz;
      entries++;
    }
  }
  return true;
}

// A solid's box: least x, y, z, then most.
function boxOf(triangles: Float32Array): number[] {
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let at = 0; at < triangles.length; at += 3) for (let axis = 0; axis < 3; axis++) {
    const value = triangles[at + axis];
    if (value < box[axis]) box[axis] = value;
    if (value > box[axis + 3]) box[axis + 3] = value;
  }
  return box;
}
