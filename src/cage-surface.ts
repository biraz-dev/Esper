// A Cage's surface as the volume kernel reads it, and what an operation says where it cannot (stage 1c's fourth round;
// the lead's pick 7). A Cage's grid comes with the surface the lab's mesher made of it (its triangles, cage-build.ts),
// and the kernel reads those as a closed surface where it needs a Cage's exact distances (rust/src/volume.rs read_mesh).
// Where it could not, an export, a bake, a Slice, Mesh Master and the Hollower stopped with the kernel's own words,
// "Volume: Mesh contains a degenerate triangle." (census pose 49 at Extra fine, where the lab's mesher made five
// triangles with no area), which say Mesh for a Cage, name no shape and give no way out. Where such a stop is a Cage's
// surface, it is said by the Cage's name, with a way out. The kernel's words name no shape, so the page reads the
// surfaces of the Cages the job sent as the kernel reads them: only after such a stop, each surface once.
import type { Mesh } from 'three';
import { cageShown } from './cage-volumes';
import { isCage } from './grid-shape';
import { cageDetailOfFactor } from './volume-quality';
import type { SDFJob } from './sdf-job';

/** The kernel's words where it cannot read triangles as a closed surface (rust/src/volume.rs read_mesh). */
const NON_FINITE = 'Mesh contains a non-finite coordinate.', DEGENERATE = 'Mesh contains a degenerate triangle.';
const OPEN = 'Mesh must be closed and consistently wound: each edge needs two opposite faces.', NO_VOLUME = 'Mesh has no reliable enclosed volume.';
const UNREADABLE = new RegExp([NON_FINITE, DEGENERATE, OPEN, NO_VOLUME].map(words => words.replace(/[.:]/g, '\\$&')).join('|'));

/** A slot of an open-addressed table of `size` (a power of two) for `key`'s hash, from three 32-bit numbers. */
const hashed = (a: number, b: number, c: number, size: number) => {
  let h = Math.imul(a, 0x9e3779b1) ^ Math.imul(b ^ 0x7f4a7c15, 0x85ebca77) ^ Math.imul(c ^ 0x2c1b3c6d, 0xc2b2ae3d);
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12;
  return h & (size - 1);
};
/** The size of an open-addressed table for at most `entries` keys: always a slot free. */
const tableSize = (entries: number) => { let size = 16; while (size <= entries) size *= 2; return size; };

/** Why the volume kernel cannot read `triangles` (nine numbers each: three corners) as a closed surface, in its own
 * words (rust/src/volume.rs read_mesh), or null where it can. The same checks in the same order, with the same sums in
 * double precision from the same single-precision corners, so that it says what the kernel says: each triangle's
 * corners finite, then its area not nothing; corners joined where their bits are the same (-0 as 0); every edge run by
 * two faces, one each way; then some volume enclosed, against the box of the corners. */
function unread(xyz: Float32Array): string | null {
  const count = Math.floor(xyz.length / 9), bits = new Uint32Array(xyz.buffer, xyz.byteOffset, count * 9);
  const size = tableSize(count * 3), keys = new Uint32Array(size * 3), slots = new Int32Array(size).fill(-1), ids = new Uint32Array(count * 3);
  let vertices = 0, minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < 3; j++) {
      const at = i * 9 + j * 3, x = xyz[at], y = xyz[at + 1], z = xyz[at + 2];
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return NON_FINITE;
      // (Bits, -0 as 0, as the kernel joins corners; its bounds are of the same values.)
      const a = x === 0 ? 0 : bits[at], b = y === 0 ? 0 : bits[at + 1], c = z === 0 ? 0 : bits[at + 2];
      let slot = hashed(a, b, c, size);
      while (slots[slot] >= 0 && !(keys[slot * 3] === a && keys[slot * 3 + 1] === b && keys[slot * 3 + 2] === c)) slot = (slot + 1) & (size - 1);
      if (slots[slot] < 0) { slots[slot] = vertices++; keys[slot * 3] = a; keys[slot * 3 + 1] = b; keys[slot * 3 + 2] = c; }
      ids[i * 3 + j] = slots[slot];
      const px = x === 0 ? 0 : x, py = y === 0 ? 0 : y, pz = z === 0 ? 0 : z;
      if (px < minX) minX = px; if (py < minY) minY = py; if (pz < minZ) minZ = pz;
      if (maxX < px) maxX = px; if (maxY < py) maxY = py; if (maxZ < pz) maxZ = pz;
    }
    const at = i * 9, ax = xyz[at], ay = xyz[at + 1], az = xyz[at + 2];
    const ux = xyz[at + 3] - ax, uy = xyz[at + 4] - ay, uz = xyz[at + 5] - az, vx = xyz[at + 6] - ax, vy = xyz[at + 7] - ay, vz = xyz[at + 8] - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (!(nx * nx + ny * ny + nz * nz > 0)) return DEGENERATE;
  }
  // Each edge by its two corners: how many faces run it, and their directions along it summed.
  const edgeSize = tableSize(count * 3), ends = new Uint32Array(edgeSize * 2), faces = new Int32Array(edgeSize), turns = new Int32Array(edgeSize);
  const used: number[] = [];
  for (let i = 0; i < count * 3; i++) {
    const a = ids[i], b = ids[i % 3 === 2 ? i - 2 : i + 1], low = Math.min(a, b), high = Math.max(a, b);
    let slot = hashed(low, high, 0, edgeSize);
    while (faces[slot] && !(ends[slot * 2] === low && ends[slot * 2 + 1] === high)) slot = (slot + 1) & (edgeSize - 1);
    if (!faces[slot]) { ends[slot * 2] = low; ends[slot * 2 + 1] = high; used.push(slot); }
    faces[slot]++; turns[slot] += a < b ? 1 : -1;
  }
  if (used.some(slot => faces[slot] !== 2 || turns[slot] !== 0)) return OPEN;
  const cx = (minX + maxX) * .5, cy = (minY + maxY) * .5, cz = (minZ + maxZ) * .5;
  let volume6 = 0;
  for (let i = 0; i < count; i++) {
    const at = i * 9;
    const ax = (xyz[at] || 0) - cx, ay = (xyz[at + 1] || 0) - cy, az = (xyz[at + 2] || 0) - cz;
    const bx = (xyz[at + 3] || 0) - cx, by = (xyz[at + 4] || 0) - cy, bz = (xyz[at + 5] || 0) - cz;
    const qx = (xyz[at + 6] || 0) - cx, qy = (xyz[at + 7] || 0) - cy, qz = (xyz[at + 8] || 0) - cz;
    volume6 += ax * (by * qz - bz * qy) + ay * (bz * qx - bx * qz) + az * (bx * qy - by * qx);
  }
  const box = (maxX - minX) * (maxY - minY) * (maxZ - minZ);
  return !(box > 0) || Math.abs(volume6) < box * 1e-12 ? NO_VOLUME : null;
}

const verdicts = new WeakMap<Float32Array, string | null>();
/** Why the volume kernel cannot read `triangles` as a closed surface, in its own words, or null where it can (unread);
 * each array read once. */
export function surfaceUnread(triangles: Float32Array): string | null {
  let verdict = verdicts.get(triangles);
  if (verdict === undefined) verdicts.set(triangles, verdict = unread(triangles));
  return verdict;
}

/** A Cage a job sent the volume kernel: its name, the triangles sent, and the level of the grid they came with (its
 * Detail's name, where the grid says one). */
export type CageSent = { name: string; triangles: Float32Array; level?: string };

/** The Cages among `meshes` as `job` sends them (sdf.ts meshSDFAsync): each as the job describes it, by its id, the
 * job's cutter too, with the level of the grid it shows, whose surface that is (asked as the job is made: what it shows
 * then is what the job describes). None where none is a Cage. */
export function cagesSent(meshes: readonly Mesh[], job: SDFJob): CageSent[] {
  const sent: CageSent[] = [];
  for (const mesh of new Set(meshes)) {
    if (!isCage(mesh)) continue;
    const described = job.cut?.cutter.id === mesh.uuid ? job.cut.cutter : job.objects.find(object => object.id === mesh.uuid);
    const triangles = described?.volume?.source.positions, built = cageShown(mesh)?.built;
    if (!triangles?.length) continue;
    const level = built?.triangles === triangles ? cageDetailOfFactor(built.factor)?.label : undefined;
    sent.push({ name: mesh.name, triangles, ...(level ? { level } : {}) });
  }
  return sent;
}

/** Names, two at most, then how many more (as object-visibility.ts says the Cages left out). */
const namesOf = (names: readonly string[]) => names.length <= 2 ? names.join(' and ') : `${names[0]} and ${names.length - 1} more`;

/** What an operation says where the kernel could not read the surface of `cages`, those it names, with a way out: "Cage
 * 1's surface could not be made whole at Extra fine: choose another Detail for it, or move a point a little." */
export function cageSurfaceSaid(cages: readonly Pick<CageSent, 'name' | 'level'>[]): string {
  const levels = [...new Set(cages.flatMap(({ level }) => level ? [level] : []))], at = levels.length ? ` at ${levels.join(' and ')}` : '';
  return cages.length === 1 ? `${cages[0].name}'s surface could not be made whole${at}: choose another Detail for it, or move a point a little.`
    : `The surfaces of ${namesOf(cages.map(({ name }) => name))} could not be made whole${at}: choose another Detail for them, or move a point a little.`;
}

/** `error`, what a job that sent `cages` (cagesSent) failed with, in the Cages' words where it is the kernel's that it
 * could not read a surface and the surface of one at least of them is one it cannot read in those same words: those
 * are named (cageSurfaceSaid). Any other, and one no Cage's surface explains (a converted mesh's, say), is given back as
 * it is. */
export function cageSurfaceFailure(error: unknown, cages: readonly CageSent[]): unknown {
  const words = cages.length && error instanceof Error ? UNREADABLE.exec(error.message)?.[0] : undefined;
  if (!words) return error;
  const unreadable = cages.filter(({ triangles }) => surfaceUnread(triangles) === words);
  return unreadable.length ? new Error(cageSurfaceSaid(unreadable), { cause: error }) : error;
}
