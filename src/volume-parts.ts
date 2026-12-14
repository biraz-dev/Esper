import { DataUtils } from 'three';
import type { GridTexture } from './volume-kernel';

// Where a converted mesh's solid lies, more closely than its one box: a few
// boxes that together hold all of it, made from the near texture's texels in
// the worker that makes the textures (volume-texture-worker.ts). The display
// marches a ray only through the boxes it crosses (sdf-raymarch.ts, the
// culls): a form such as a head with ears fills under half of its own box as
// the eye sees it, and every ray through the empty rest was marched for nothing.
//
// What a box must hold. The display's distance is the near texture's texels,
// blended across each cell from its eight nodes (the graphics card's own
// filtering), wherever the surface is near; so it is below nought only in a
// cell with at least one node at or below nought, and all the solid, its
// surface and whatever a cutter opens inside it lie within one spacing of such
// a node along each axis. A blend reaches outside the solid, as far as the
// distances say the source's own surface is near; and a part of that surface
// too thin for the grid (a wire, a fin) has no node below nought, yet a blend
// can still swell about it. Any point of the source's surface lies within half
// a cell's diagonal of a node, where the grid holds its exact distance. So the
// nodes that count ("within") are those inside the solid or no farther than
// that outside it; each box is the box of its nodes within, grown by one
// spacing; and the sphere about that box's centre through its farthest such
// node, grown by a cell's diagonal, holds them too. The display grows both by
// the blends' reach (sdf-raymarch.ts partCulls), as it grew the one box.
//
// The boxes come from dividing: first one box about every such node, then, as
// often as there is room, the box whose division frees the most, cut across
// one axis where that frees the most, and each side shrunk to what it holds
// (the boxes' faces together are what is weighed: seen from every side alike,
// a box covers a quarter of its faces' area). Every earlier stage is kept, so
// a group with fewer boxes to spare (a mirror doubles each one) takes the
// first few divisions only.

/** Boxes a converted mesh is divided into at most. Each is a test every pixel
 * of the group's box pays, and the shader has room for eight (PREVIEW_CULLS). */
export const VOLUME_PARTS = 8;
/** Floats a box takes in `volumeParts`' list: its lowest corner (three), its
 * highest (three), its sphere's radius, and the number of the division that
 * cut it in two (0: never cut). */
export const PART_FLOATS = 8;
/** A division must free at least this share of the first box's faces: a form
 * that fills its box (a brick) keeps the one box, and costs no further tests. */
const LEAST_GAIN = 0.02;

// (`voxel`: the grid's, where known: see withinLimit.)
type Lattice = Pick<GridTexture, 'origin' | 'spacing' | 'counts' | 'band' | 'texels'> & { voxel?: number };
/** A box of nodes, by their indices: lowest x, y, z, highest x, y, z (inclusive). */
type Box = [number, number, number, number, number, number];

/** The half float texels that count as within, below nought or not: those
 * up to this one, half a cell's diagonal over the band the texels are divided
 * by (half floats above nought are in order as numbers; one more, for the
 * rounding). All of them (Infinity's, past any texel) for a near texture so
 * coarse that this is past its band less the grid's voxel (`voxel`; where it
 * is not known, a spacing): the one box about its whole lattice then. (Texels
 * from there out are those a widened near texture holds otherwise,
 * volume-texture.ts widen: widened or not, the same boxes.) */
const withinLimit = (near: Pick<Lattice, 'spacing' | 'band' | 'voxel'>) => {
  const share = Math.sqrt(3) / 2 * near.spacing / near.band;
  return share < 1 - (near.voxel ?? near.spacing) / near.band ? DataUtils.toHalfFloat(share) + 1 : 0x7c00;
};
/** What a box of nodes costs once grown by a spacing each side: its faces' area, in cells. */
const faces = (box: ArrayLike<number>, at = 0) => {
  const a = box[at + 3] - box[at] + 2, b = box[at + 4] - box[at + 1] + 2, c = box[at + 5] - box[at + 2] + 2;
  return 2 * (a * b + b * c + c * a);
};

/** A slice's box (six of `list` from `s`) grown to hold a row of nodes: x from `low` to `high`, at y `j` and z `k`. */
function takeRow(list: Int32Array, s: number, low: number, high: number, j: number, k: number) {
  if (low < list[s]) list[s] = low; if (high > list[s + 3]) list[s + 3] = high;
  if (j < list[s + 1]) list[s + 1] = j; if (j > list[s + 4]) list[s + 4] = j;
  if (k < list[s + 2]) list[s + 2] = k; if (k > list[s + 5]) list[s + 5] = k;
}

/** The boxes of a converted mesh's solid, from its near texture (in its local
 * units): PART_FLOATS floats each, in the order they were made. The first is
 * the one box about all of it; division n (from 1) cut an earlier box in the
 * two at 2n - 1 and 2n. `partsFor` picks those of a stage. Empty where no node
 * is within (nothing to draw). The same texels give the same list. */
export function volumeParts(near: Lattice, most = VOLUME_PARTS): Float32Array {
  const [nx, ny, nz] = near.counts, texels = near.texels, limit = withinLimit(near);
  // (Below nought, a half float has its sign bit set.)
  const within = (texel: number) => texel >= 0x8000 || texel <= limit;
  // The one box about every node within.
  const whole: Box = [nx, ny, nz, -1, -1, -1];
  for (let k = 0, i = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let h = 0; h < nx; h++, i++) {
    if (!within(texels[i])) continue;
    if (h < whole[0]) whole[0] = h; if (h > whole[3]) whole[3] = h;
    if (j < whole[1]) whole[1] = j; if (j > whole[4]) whole[4] = j;
    if (k < whole[2]) whole[2] = k; if (k > whole[5]) whole[5] = k;
  }
  if (whole[3] < 0) return new Float32Array(0);
  // A box read once: how far its farthest node lies from its centre, and the
  // best place to cut it. For each axis, each slice across it has the box of
  // its own nodes; the boxes of all slices before a cut and of all after it
  // are the two sides' (one pass forward, one back).
  type Leaf = { index: number; box: Box; radius: number; gain: number; sides?: [Box, Box] };
  const read = (index: number, box: Box): Leaf => {
    const [x0, y0, z0, x1, y1, z1] = box, lengths = [x1 - x0 + 1, y1 - y0 + 1, z1 - z0 + 1];
    const slices = lengths.map(length => { const list = new Int32Array(length * 6); for (let s = 0; s < length; s++) list.set([nx, ny, nz, -1, -1, -1], s * 6); return list; });
    const [acrossX, acrossY, acrossZ] = slices, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, cz = (z0 + z1) / 2;
    let farthest = 0;
    // Row by row along x: a slice across x takes each node's y and z; the
    // slices across y and z take the row's first and last node, which are
    // also its farthest from the centre.
    for (let k = z0; k <= z1; k++) for (let j = y0; j <= y1; j++) {
      let i = (k * ny + j) * nx + x0, low = nx, high = -1;
      for (let h = x0; h <= x1; h++, i++) {
        if (!within(texels[i])) continue;
        if (high < 0) low = h;
        high = h;
        const s = (h - x0) * 6;
        if (j < acrossX[s + 1]) acrossX[s + 1] = j; if (j > acrossX[s + 4]) acrossX[s + 4] = j;
        if (k < acrossX[s + 2]) acrossX[s + 2] = k; if (k > acrossX[s + 5]) acrossX[s + 5] = k;
      }
      if (high < 0) continue;
      const side = (j - cy) * (j - cy) + (k - cz) * (k - cz);
      farthest = Math.max(farthest, (low - cx) * (low - cx) + side, (high - cx) * (high - cx) + side);
      takeRow(acrossY, (j - y0) * 6, low, high, j, k); takeRow(acrossZ, (k - z0) * 6, low, high, j, k);
    }
    // (A slice across x is that x alone.)
    for (let s = 0; s < lengths[0]; s++) if (acrossX[s * 6 + 4] >= 0) acrossX[s * 6] = acrossX[s * 6 + 3] = x0 + s;
    const leaf: Leaf = { index, box, radius: Math.sqrt(farthest), gain: 0 };
    const cost = faces(box);
    for (let axis = 0; axis < 3; axis++) {
      const list = slices[axis], length = lengths[axis];
      // after[s]: the box of the slices from s on.
      const after = new Int32Array(length * 6);
      for (let s = length - 1; s >= 0; s--) for (let c = 0; c < 6; c++) {
        const own = list[s * 6 + c], rest = s + 1 < length ? after[(s + 1) * 6 + c] : c < 3 ? Infinity : -1;
        after[s * 6 + c] = c < 3 ? Math.min(own, rest) : Math.max(own, rest);
      }
      const before = [nx, ny, nz, -1, -1, -1];
      for (let s = 1; s < length; s++) {
        for (let c = 0; c < 6; c++) before[c] = c < 3 ? Math.min(before[c], list[(s - 1) * 6 + c]) : Math.max(before[c], list[(s - 1) * 6 + c]);
        // (A box's first and last slices each hold a node, so both sides do.)
        const gain = cost - faces(before) - faces(after, s * 6);
        if (gain > leaf.gain) { leaf.gain = gain; leaf.sides = [before.slice() as Box, Array.from(after.subarray(s * 6, s * 6 + 6)) as Box]; }
      }
    }
    return leaf;
  };
  const room = Math.max(1, Math.floor(most)), made: { box: Box; radius: number; cut: number }[] = [];
  const first = read(0, whole), least = LEAST_GAIN * faces(whole);
  made.push({ box: whole, radius: first.radius, cut: 0 });
  const leaves = [first];
  for (let division = 1; division < room; division++) {
    // (The earliest of equals: the same list every time.)
    let best = -1;
    leaves.forEach((leaf, n) => { if (leaf.sides && leaf.gain >= least && (best < 0 || leaf.gain > leaves[best].gain)) best = n; });
    if (best < 0) break;
    const [cut] = leaves.splice(best, 1);
    made[cut.index].cut = division;
    for (const side of cut.sides!) {
      const leaf = read(made.length, side);
      made.push({ box: side, radius: leaf.radius, cut: 0 });
      leaves.push(leaf);
    }
  }
  const parts = new Float32Array(made.length * PART_FLOATS), spacing = near.spacing, diagonal = Math.sqrt(3);
  made.forEach(({ box, radius, cut }, n) => {
    for (let axis = 0; axis < 3; axis++) {
      parts[n * PART_FLOATS + axis] = near.origin[axis] + (box[axis] - 1) * spacing;
      parts[n * PART_FLOATS + 3 + axis] = near.origin[axis] + (box[axis + 3] + 1) * spacing;
    }
    parts[n * PART_FLOATS + 6] = (radius + diagonal) * spacing;
    parts[n * PART_FLOATS + 7] = cut;
  });
  return parts;
}

/** Where in `parts` the boxes of the stage with at most `room` of them start:
 * those made by the first room - 1 divisions and not cut by one of them. */
export function partsFor(parts: Float32Array, room: number): number[] {
  const count = parts.length / PART_FLOATS, divisions = Math.min(Math.max(1, Math.floor(room)), (count + 1) / 2) - 1, chosen: number[] = [];
  for (let n = 0; n < count; n++) {
    const made = Math.ceil(n / 2), cut = parts[n * PART_FLOATS + 7];
    if (made <= divisions && (cut === 0 || cut > divisions)) chosen.push(n * PART_FLOATS);
  }
  return chosen;
}
