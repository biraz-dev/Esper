import { DataUtils } from 'three';
import { crispJoin, type GridTexture, type VolumeCPU } from './volume-kernel';
import { SMOOTH_DEGREES } from './smooth-source';
import { MAX_NATIVE_VOLUME_MB } from './volume-types';

// A converted mesh's field as the GPU display samples it (sdf-raymarch.ts).

/** The most texels its near texture holds (its grid's nodes; every second
 * of them past this, and so on): 64 MiB of half floats, more than any grid
 * the kernel makes has nodes (16 million), so each detail is drawn from
 * every node wherever its axes fit the GPU. (At 4 million, a form 160
 * voxels across or more was drawn from every second node: Extra fine
 * exactly as Balanced.) What it costs: Extra fine's texture is 16.5 MB
 * where it was 2.2, 23 MB with a deep wall's band, and twice that in memory
 * while the page keeps its copy; about 60 ms more in the worker; and one
 * frame of about 20 ms that sends it to the GPU (in software WebGL), once
 * for each grid (textures that reach farther keep it: volume-textures.ts).
 * `?near=` in the address asks for fewer, to compare on a GPU (main.ts). */
export const NEAR_TEXELS = 33_554_432;
/** The most nodes its far texture holds. */
export const FAR_TEXELS = 262_144;
/** Crisp edges (VolumeSettings.crisp): faces of the source that turn more
 * than this many degrees from one another make a crease the near texture
 * keeps crisp, as Smooth judges a hard edge. */
export const CRISP_DEGREES = SMOOTH_DEGREES;

/** `near`: its grid's stored values, exact within the band (with Crisp edges
 * two values a texel beside the source's creases, `channels` 2:
 * rust/src/volume/crisp.rs). `far`: a coarser
 * lattice, over the grid's domain grown by `cap`, of the field as the mesher
 * reads it beyond the band (the exact distance to the source triangles, at
 * most `cap`: rust/src/volume.rs sample_extended), over `cap` as half
 * floats. Both are in the mesh's local units, texel (i, j, k) at
 * origin + (i, j, k) * spacing, x fastest. */
export type VolumeTextureData = {
  /** With `reach` (volumeTextureData: widened), how far outside and inside
   * its surface it holds exact distances. */
  near: GridTexture & { reach?: [number, number] };
  far: { origin: [number, number, number]; spacing: number; counts: [number, number, number]; cap: number; texels: Uint16Array };
};

/** Raised whenever what this file makes of the same grid, triangles and
 * kernel changes (the lattices, the encoding): textures kept in the browser
 * under another number are not read (texture-store.ts). A test pins a
 * digest of the textures beside it (scripts/texture-store.test.mjs). */
export const TEXTURE_FORMAT = 2;

/** The far texture's lattice for a near texture's: the grid's domain grown
 * by `cap`, at least twice the near spacing, coarser where it would hold
 * more than `farTexels` nodes or more than `maxCount` along an axis. */
export function farLattice(near: Pick<GridTexture, 'origin' | 'spacing' | 'counts'>, cap: number, maxCount = 256, farTexels = FAR_TEXELS) {
  // The grid's domain (all texels but the one each side), grown by the cap.
  const low = near.origin.map(value => value + near.spacing - cap) as [number, number, number];
  const high = near.origin.map((value, axis) => value + (near.counts[axis] - 2) * near.spacing + cap);
  // At least twice the near spacing, coarser where the lattice would be too large.
  const extent = high.map((value, axis) => value - low[axis]);
  let spacing = Math.max(2 * near.spacing, Math.cbrt(extent[0] * extent[1] * extent[2] / farTexels), Math.max(...extent) / (maxCount - 1));
  const countsAt = (step: number) => extent.map(length => Math.ceil(length / step) + 1) as [number, number, number];
  while (countsAt(spacing).reduce((product, count) => product * count, 1) > farTexels || Math.max(...countsAt(spacing)) > maxCount) spacing *= 1.05;
  return { origin: low, spacing, counts: countsAt(spacing) };
}

/** A near texture's texels one to a node, whatever it holds: its own, or
 * with Crisp edges each node's two made one (crispJoin). For what reads
 * where the solid lies from them (volume-parts.ts). */
export function nearValues(near: Pick<GridTexture, 'texels' | 'channels'>): Uint16Array {
  if (near.channels !== 2) return near.texels;
  const values = new Uint16Array(near.texels.length / 2);
  for (let i = 0; i < values.length; i++) {
    const first = near.texels[i * 2], second = near.texels[i * 2 + 1];
    // (Nearly every texel's second value is its first: nothing to work out.)
    values[i] = second === first ? first : DataUtils.toHalfFloat(crispJoin(DataUtils.fromHalfFloat(first), DataUtils.fromHalfFloat(second)));
  }
  return values;
}

/** The textures from a converted mesh's grid and its source triangles. `cap`
 * is how far beyond its surface the far texture holds distances (the reach
 * of the blends it meets); `maxCount` the most texels along any axis the
 * GPU takes. `crisp`: the near texture keeps the source's creases crisp
 * (Crisp edges); without it the textures are as they always were.
 * `wide`: how far outside and inside its surface the near texture must hold
 * exact distances where a group's blends are wide (widen); none (0), as
 * it always was. `from`: a near texture widened before from the same grid
 * and triangles, whose exact distances short of its reach are kept. */
export function volumeTextureData(kernel: VolumeCPU, grid: Uint8Array, triangles: Float32Array, cap: number, maxCount = 256,
  nearTexels = NEAR_TEXELS, farTexels = FAR_TEXELS, crisp = false, wide: readonly [number, number] = [0, 0], from?: VolumeTextureData['near']): VolumeTextureData {
  if (!(cap > 0)) throw new Error('A volume texture needs a positive reach.');
  const near = crisp ? kernel.crispTexture(grid, nearTexels, maxCount, triangles, CRISP_DEGREES) : kernel.texture(grid, nearTexels, maxCount);
  const { origin: low, spacing, counts } = farLattice(near, cap, maxCount, farTexels), [nx, ny, nz] = counts, count = nx * ny * nz;
  const positions = new Float32Array(count * 3);
  for (let k = 0, i = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let h = 0; h < nx; h++, i++) {
    positions[i * 3] = low[0] + h * spacing; positions[i * 3 + 1] = low[1] + j * spacing; positions[i * 3 + 2] = low[2] + k * spacing;
  }
  // Beyond the band, the exact distance up to the cap, outside and inside.
  // (Within all the kernel has: the tree of the most triangles a mesh converts with is reckoned at a gigabyte.)
  const values = kernel.sampleExtended(grid, positions, triangles, MAX_NATIVE_VOLUME_MB, new Float32Array(count).fill(cap), cap);
  const texels = new Uint16Array(count);
  for (let i = 0; i < count; i++) texels[i] = DataUtils.toHalfFloat(Math.max(-1, Math.min(1, values[i] / cap)));
  const far = { origin: low, spacing, counts, cap, texels };
  const reach = [0, 1].map(side => wide[side] > 0 ? Math.max(near.band, wide[side] + 2 * near.spacing) : near.band) as [number, number];
  return { near: reach[0] > near.band || reach[1] > near.band ? widen(kernel, grid, triangles, near, reach, far, values, from) : near, far };
}

// The far texture's lattice gives every point a distance it cannot be under:
// its nodes' exact distances less how far the point is from each (a distance
// changes by at most one a unit).
function farFloor(far: Pick<VolumeTextureData['far'], 'origin' | 'spacing' | 'counts'>, values: Float32Array, x: number, y: number, z: number) {
  const [nx, ny, nz] = far.counts, s = far.spacing;
  const cx = (x - far.origin[0]) / s, cy = (y - far.origin[1]) / s, cz = (z - far.origin[2]) / s;
  const i = Math.min(Math.max(Math.floor(cx), 0), nx - 2), j = Math.min(Math.max(Math.floor(cy), 0), ny - 2), k = Math.min(Math.max(Math.floor(cz), 0), nz - 2);
  let floor = -Infinity;
  for (let c = 0; c < 2; c++) for (let b = 0; b < 2; b++) for (let a = 0; a < 2; a++) {
    const dx = (cx - i - a) * s, dy = (cy - j - b) * s, dz = (cz - k - c) * s;
    floor = Math.max(floor, Math.abs(values[((k + c) * ny + j + b) * nx + i + a]) - Math.sqrt(dx * dx + dy * dy + dz * dz));
  }
  return floor;
}

/** The near texture holding exact distances out to `reach` outside and
 * inside its surface (each at least its band), where its grid holds them
 * out to the band only: every texel past the band less a voxel is the exact
 * distance to the source triangles (as the mesher reads the field there:
 * rust/src/volume.rs sample_extended), at most the side's reach. Values
 * stay over the band (beyond the band a texel is over 1, which a half float
 * holds as finely for its size), so every texel short of that is the same
 * bytes. Texels the far texture's exact distances hold past the reach
 * (farFloor) are the reach without a search. With Crisp edges
 * (rust/src/volume/crisp.rs) a texel's second value keeps its meaning: a
 * plain node beside a crease holds its first value a band up or down, the
 * crease's kind, and so does its exact distance; a crease's own node holds
 * its two faces' distances, and is left as it is. */
function widen(kernel: VolumeCPU, grid: Uint8Array, triangles: Float32Array, near: GridTexture, reach: [number, number],
  far: Pick<VolumeTextureData['far'], 'origin' | 'spacing' | 'counts'>, values: Float32Array, from?: VolumeTextureData['near']): VolumeTextureData['near'] {
  // (A texel of one widened before, on the same lattice, short of its reach holds the exact distance: kept.)
  const before = from?.reach && from.spacing === near.spacing && from.band === near.band && (from.channels ?? 1) === (near.channels ?? 1)
    && [0, 1, 2].every(axis => from.origin[axis] === near.origin[axis] && from.counts[axis] === near.counts[axis]) ? from : undefined;
  // (Past the band less the grid's voxel, as the kernel extends its values: rust/src/volume.rs extend.)
  const channels = near.channels ?? 1, [nx, ny, nz] = near.counts, s = near.spacing, band = near.band, past = band - kernel.meta(grid)[6];
  const halves = new Float32Array(65536);
  for (let bits = 0; bits < 65536; bits++) halves[bits] = DataUtils.fromHalfFloat(bits);
  const texels = near.texels.slice(), searched: number[] = [];
  // (Each texel's value, and its second beside a crease: the first a band up or down, as crisp.rs puts it.)
  const kinds = channels === 2 ? new Int8Array(nx * ny * nz) : undefined;
  const put = (t: number, bits: number) => {
    texels[t * channels] = bits;
    if (kinds) texels[t * channels + 1] = kinds[t] ? DataUtils.toHalfFloat(halves[bits] + kinds[t]) : bits;
  };
  for (let z = 0, t = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++, t++) {
    const value = halves[texels[t * channels]] * band, side = value < 0 ? 1 : 0;
    if (Math.abs(value) < past || reach[side] <= band) continue;
    if (kinds && texels[t * 2 + 1] !== texels[t * 2]) {
      const step = halves[texels[t * 2 + 1]] - halves[texels[t * 2]];
      // (A crease's own node: its two faces' distances, left as they are.)
      if (Math.abs(Math.abs(step) - 1) >= 4e-3) continue;
      kinds[t] = Math.sign(step);
    }
    if (before && Math.sign(halves[before.texels[t * channels]]) === Math.sign(value)) {
      // (Its exact distance, or past its reach where that was as far as this one's: either way this one's at most.)
      const kept = halves[before.texels[t * channels]] * band, exact = Math.abs(kept) < before.reach![side] * (1 - 1e-3);
      if (exact || before.reach![side] >= reach[side]) {
        put(t, exact && Math.abs(kept) <= reach[side] ? before.texels[t * channels] : DataUtils.toHalfFloat((side ? -reach[1] : reach[0]) / band));
        continue;
      }
    }
    const at = [near.origin[0] + x * s, near.origin[1] + y * s, near.origin[2] + z * s];
    if (farFloor(far, values, at[0], at[1], at[2]) >= reach[side]) put(t, DataUtils.toHalfFloat((side ? -reach[1] : reach[0]) / band));
    else searched.push(t);
  }
  const points = new Float32Array(searched.length * 3);
  searched.forEach((t, n) => {
    const x = t % nx, y = Math.floor(t / nx) % ny, z = Math.floor(t / (nx * ny));
    points[n * 3] = near.origin[0] + x * s; points[n * 3 + 1] = near.origin[1] + y * s; points[n * 3 + 2] = near.origin[2] + z * s;
  });
  // (Each at most its side's reach: a search stops there. The kernel answers past the band less a voxel only.)
  const exact = searched.length ? kernel.sampleExtended(grid, points, triangles, MAX_NATIVE_VOLUME_MB, new Float32Array(searched.length).fill(reach[0]),
    reach[1] > band ? reach[1] : 0) : new Float32Array();
  searched.forEach((t, n) => {
    // (A value the kernel kept, short of that where the point is not quite on its node, stays as it was.)
    if (Math.abs(exact[n]) < past) return;
    put(t, DataUtils.toHalfFloat(Math.max(-reach[1], Math.min(reach[0], exact[n])) / band));
  });
  return { ...near, texels, reach };
}
