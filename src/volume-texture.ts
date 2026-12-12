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
  near: GridTexture;
  far: { origin: [number, number, number]; spacing: number; counts: [number, number, number]; cap: number; texels: Uint16Array };
};

/** Raised whenever what this file makes of the same grid, triangles and
 * kernel changes (the lattices, the encoding): textures kept in the browser
 * under another number are not read (texture-store.ts). A test pins a
 * digest of the textures beside it (scripts/texture-store.test.mjs). */
export const TEXTURE_FORMAT = 1;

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
 * (Crisp edges); without it the textures are as they always were. */
export function volumeTextureData(kernel: VolumeCPU, grid: Uint8Array, triangles: Float32Array, cap: number, maxCount = 256,
  nearTexels = NEAR_TEXELS, farTexels = FAR_TEXELS, crisp = false): VolumeTextureData {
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
  return { near, far: { origin: low, spacing, counts, cap, texels } };
}
