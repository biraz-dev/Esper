/** A closed mesh's triangles (nine numbers each) without those that have no area, which the converter does not take
 * (rust/src/volume.rs read_mesh); the same array where there is none. Bending a mesh rounds its corners anew, and a sliver's
 * now and then fall together or into one line. Where two fall together the triangle goes, and its neighbours meet there.
 * Where the three lie in a line, it and its neighbour along the longest side are parted the other way, from the corner
 * between: left out, it would leave that side open. The surface lies where it lay. */
export function withoutFlatTriangles(given: Float32Array): Float32Array {
  let triangles = given;
  const corner = (at: number, k: number) => at + k % 3 * 3;
  const same = (p: number, q: number) => triangles[p] === triangles[q] && triangles[p + 1] === triangles[q + 1] && triangles[p + 2] === triangles[q + 2];
  const flat = (at: number) => {
    const t = triangles, ux = t[at + 3] - t[at], uy = t[at + 4] - t[at + 1], uz = t[at + 5] - t[at + 2], vx = t[at + 6] - t[at], vy = t[at + 7] - t[at + 1], vz = t[at + 8] - t[at + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    return !(x * x + y * y + z * z > 0);
  };
  const flats = () => { const found: number[] = []; for (let at = 0; at < triangles.length; at += 9) if (flat(at)) found.push(at); return found; };
  const length = (at: number, k: number) => { const p = corner(at, k), q = corner(at, k + 1); return Math.hypot(triangles[p] - triangles[q], triangles[p + 1] - triangles[q + 1], triangles[p + 2] - triangles[q + 2]); };
  const longest = (at: number) => [1, 2].reduce((most, k) => length(at, k) > length(at, most) ? k : most, 0);
  // A number for a place, to find who else has a corner there.
  const named = (p: number) => triangles[p] * 73 + triangles[p + 1] * 5171 + triangles[p + 2] * 90001;
  for (let round = 0, found = flats(); found.length && round < 30; round++, found = flats()) {
    const fallen = new Set(found.filter(at => [0, 1, 2].some(k => same(corner(at, k), corner(at, k + 1)))));
    if (fallen.size) {
      const kept = new Float32Array(triangles.length - fallen.size * 9);
      for (let at = 0, to = 0; at < triangles.length; at += 9) if (!fallen.has(at)) { kept.set(triangles.subarray(at, at + 9), to); to += 9; }
      triangles = kept; continue;
    }
    if (triangles === given) triangles = given.slice();
    const wanted = new Map<number, number[]>(), done = new Set<number>();
    for (const at of found) { const end = named(corner(at, longest(at) + 1)), there = wanted.get(end); if (there) there.push(at); else wanted.set(end, [at]); }
    for (let other = 0; other < triangles.length; other += 9) for (let j = 0; j < 3; j++) {
      const at = wanted.get(named(corner(other, j)))?.find(at => at !== other && !done.has(at) && same(corner(other, j), corner(at, longest(at) + 1)) && same(corner(other, j + 1), corner(at, longest(at))));
      // (One that lies in the same line goes first, along its own longest side, unless that is this one.)
      if (at === undefined || flat(other) && longest(other) !== j) continue;
      const k = longest(at), [a, b, between, far] = [corner(at, k), corner(at, k + 1), corner(at, k + 2), corner(other, j + 2)].map(place => triangles.slice(place, place + 3));
      triangles.set([...between, ...a, ...far], at); triangles.set([...b, ...between, ...far], other); done.add(at).add(other); break;
    }
    if (!done.size) break;
  }
  return triangles;
}
