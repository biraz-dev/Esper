import { contentDigest } from './grid-store';
import { CRISP_DEGREES, farLattice, TEXTURE_FORMAT, type VolumeTextureData } from './volume-texture';

// Converted meshes' display textures, kept in this browser beside their
// grids (grid-store.ts: the same store, the same room and rules) by the
// worker that builds them. Building them is most of what is left of a
// reopened project's wait once its grid is read back: half a second for a
// sculpt of a third of a million triangles, a second and a half for one of
// 1.3 million, nearly all of it the far texture's exact distances to the
// triangles. They are the same texels for the same grid, triangles, reach,
// limits and kernel, so textures built once are read back instead.
//
// As with the grids, whatever goes wrong is a miss: they are built as before.

const bits = (value: number) => new Uint32Array(new Float32Array([value]).buffer)[0].toString(16);

/** What the textures are the same for: the grid's bytes and the triangles'
 * (their digests), how far the far texture reaches, the most texels along
 * an axis and in the near texture, the kernel that reads the grid and
 * measures the distances, this code's own layout number, and whether they
 * were built with Crisp edges (the angle of a crease then too; without, the
 * key is what it always was), and how far its near texture holds exact
 * distances where asked (`near`: volume-texture.ts widen; none, the key is
 * what it always was). Null where the page may not hash. */
export async function textureKey(grid: Uint8Array, triangles: Float32Array, cap: number, maxCount: number, nearTexels: number, kernel: string, crisp = false,
  near?: readonly [number, number]): Promise<string | null> {
  const [gridDigest, triangleDigest] = await Promise.all([contentDigest(grid), contentDigest(triangles)]);
  if (!gridDigest || !triangleDigest) return null;
  return `t:${gridDigest}:${triangleDigest}:${bits(cap)}:${maxCount}:${nearTexels}:${kernel}:${TEXTURE_FORMAT}${crisp ? `:crisp${CRISP_DEGREES}` : ''}${near && (near[0] || near[1]) ? `:near${bits(near[0])},${bits(near[1])}` : ''}`;
}

type Header = { near: Omit<VolumeTextureData['near'], 'texels'>; far: Omit<VolumeTextureData['far'], 'texels'> };

/** One record of both textures: the length of a header, the header (what
 * the textures say of themselves but their texels, as JSON, padded to an
 * even length), the near texels, the far texels. */
export function packTextures({ near, far }: VolumeTextureData): Uint8Array {
  const header: Header = { near: { origin: near.origin, spacing: near.spacing, counts: near.counts, band: near.band, ...(near.channels === 2 ? { channels: 2 } : {}),
    ...(near.reach ? { reach: near.reach } : {}) },
    far: { origin: far.origin, spacing: far.spacing, counts: far.counts, cap: far.cap } };
  let text = new TextEncoder().encode(JSON.stringify(header));
  if (text.length % 2) text = new TextEncoder().encode(`${JSON.stringify(header)} `);
  const packed = new Uint8Array(4 + text.length + near.texels.byteLength + far.texels.byteLength);
  new DataView(packed.buffer).setUint32(0, text.length, true);
  packed.set(text, 4);
  packed.set(new Uint8Array(near.texels.buffer, near.texels.byteOffset, near.texels.byteLength), 4 + text.length);
  packed.set(new Uint8Array(far.texels.buffer, far.texels.byteOffset, far.texels.byteLength), 4 + text.length + near.texels.byteLength);
  return packed;
}

const lattice = (value: unknown): value is { origin: number[]; spacing: number; counts: number[] } => {
  const { origin, spacing, counts } = (value ?? {}) as { origin?: unknown; spacing?: unknown; counts?: unknown };
  return Array.isArray(origin) && origin.length === 3 && origin.every(Number.isFinite) && typeof spacing === 'number' && spacing > 0 && Number.isFinite(spacing)
    && Array.isArray(counts) && counts.length === 3 && counts.every(count => Number.isInteger(count) && count >= 2);
};

/** The textures of a record, if it is whole and is what a build asked as
 * this one was (`cap`, `maxCount`, `nearTexels`, `crisp`, `wide`: textureKey's `near`) would make as far
 * as it tells: texels for every node of both lattices and no more (two a
 * node in a near texture that says so, which only a build with Crisp edges
 * makes), lattices within the limits, the reach asked, a near texture
 * widened as far as asked (volume-texture.ts widen) or, none asked, not
 * widened, and the far lattice this code lays out for that near one.
 * Nothing otherwise. */
export function unpackTextures(packed: Uint8Array, cap: number, maxCount: number, nearTexels: number, crisp = false,
  wide?: readonly [number, number]): VolumeTextureData | undefined {
  try {
    if (packed.byteLength < 4) return undefined;
    const length = new DataView(packed.buffer, packed.byteOffset, packed.byteLength).getUint32(0, true);
    if (length % 2 || 4 + length > packed.byteLength) return undefined;
    const { near, far } = JSON.parse(new TextDecoder().decode(packed.subarray(4, 4 + length))) as Header;
    if (!lattice(near) || !lattice(far) || !Number.isFinite(near.band) || far.cap !== cap) return undefined;
    // (Widened as asked, two texels past each reach at least: volumeTextureData.)
    const asked = wide && (wide[0] > 0 || wide[1] > 0) ? wide : undefined, reach = near.reach;
    if (asked ? !Array.isArray(reach) || reach.length !== 2 || !reach.every((value, side) => Number.isFinite(value) && value >= near.band && (asked[side] > 0 ? value > asked[side] : value === near.band))
      : reach !== undefined) return undefined;
    if (near.channels !== undefined && (near.channels !== 2 || !crisp)) return undefined;
    const nodes = (counts: number[]) => counts[0] * counts[1] * counts[2];
    if (Math.max(...near.counts, ...far.counts) > maxCount || nodes(near.counts) > nearTexels) return undefined;
    const nearBytes = nodes(near.counts) * 2 * (near.channels ?? 1), farBytes = nodes(far.counts) * 2, start = packed.byteOffset + 4 + length;
    if (4 + length + nearBytes + farBytes !== packed.byteLength) return undefined;
    const expected = farLattice(near, cap, maxCount);
    if (expected.spacing !== far.spacing || expected.origin.some((value, axis) => value !== far.origin[axis]) || expected.counts.some((count, axis) => count !== far.counts[axis])) return undefined;
    // (Each in a buffer of its own: they are handed on to the page.)
    return { near: { ...near, texels: new Uint16Array(packed.buffer.slice(start, start + nearBytes)) },
      far: { ...far, texels: new Uint16Array(packed.buffer.slice(start + nearBytes, start + nearBytes + farBytes)) } };
  } catch { return undefined; }
}
