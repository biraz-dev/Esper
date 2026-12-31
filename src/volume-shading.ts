import { DataUtils } from 'three';
import type { GridTexture } from './volume-kernel';
import { PREVIEW_VOLUMES_MORE, slotsGLSL } from './grid-slots';

// Smooth shading of a converted mesh (the Inspector's Smooth shading, off
// unless ticked; display only, and the normal only: the surface stays where
// it is).
//
// The display joins a near texture's values with straight lines, so the
// field's slope jumps at every face between its texels, and a normal read a
// pixel wide shows each cell as a flat facet. The crease rule
// (sdf-raymarch.ts surfaceGradient) reads it broadly instead, but goes back
// to the pixel-wide reading wherever the broad one is not straight: across a
// cutter's edge, as it was written for, and also wherever the form curves
// tighter than about seven cells, which on a sculpt is most of it.
//
// Here the slope is read from the texture itself, by a rule that follows
// the cubic through the stored values (Catmull-Rom):
//
//   - six readings half a texel either way along the texture's axes: their
//     differences are the slope of the values joined one cell at a time,
//     which turns evenly from cell to cell (no facets);
//   - eight more at the corners a whole texel away, taken off half over:
//     along each axis that is the cubic's own slope at every node and half
//     way between nodes (weights 1/8, -11/8, 11/8, -1/8), so features are
//     not rounded off as a plain smooth cubic rounds them.
//
// The cubic itself cannot be read so cheaply: its slope takes three times
// 27 filtered reads (the plain smooth cubic's, three times 8), where the
// crease rule takes 8 to 16 (four or eight readings of the whole form, each
// the far texture and the near one). This takes 15, of the near texture
// alone, once for each shaded pixel, and none in a ray's loop. (The six
// alone, 7 reads, are a little softer than the plain smooth cubic is sharp:
// the eight are what keeps a lip's crease. Leaving the eight out where the
// field is straight was tried, three ways: each put back a third or more of
// the facets, because readings joined by straight lines cannot tell a
// straight field from the middle of a cell.)
//
// A Cage needs no tick: it is lit by the rule from the start, by its six
// nearest readings alone (`nearest`; not in a group that a Field bends, nor
// under Matrix's or Analysis's colours: shadedGradientGLSL). Its grid holds
// true distances to a smooth surface, and of those the six give the truer
// slope: half a degree off the true normal on a curve of three cells' radius,
// where all fourteen are 1.4 off, and 1.8 against 3.9 at a cell and a half.
// And the eight, which keep a sculpt's lips, leave a crisp edge's flat faces
// a faint frame along the edge: a cell and a half to two cells from it, 1.2
// degrees against 3.7, and further off none against 1.6 (scripts/cage-
// lighting.test.mjs). 7 reads.
//
// It stands aside (the crease rule shades as before) where the form's value
// at the point is not the mesh's own, that is where another shape decides
// the surface: a cutter's face, a blend, a shell's inner skin. A cut's rim
// is then as crisp as the cut. Where a blend begins, the form's value leaves
// the mesh's own little by little, and there the one light passes over to
// the other by degrees, or a line would show along the blend's edge, up to
// thirteen shades of 255 from one pixel to the next (at a cut's rim the
// value leaves it at once, within a pixel). And beside a crease that Crisp
// edges keeps (the point's two values differ): a kept crease is shaded as
// it was.

/** The form's value at the point is the mesh's own within this share of a texel, and the rule alone shades it. */
export const SHADE_OWN = 0.001;
/** Off it by more than this share the crease rule alone does; between the two, both by degrees. */
export const SHADE_OTHER = 0.05;
/** A point lies beside a kept crease where its two values (Crisp edges) differ by more than this, in bands. */
export const SHADE_MARKED = 0.001;
/** Filtered reads of the near texture for a shaded pixel, and a Cage's. */
export const SHADE_READS = 15, SHADE_READS_NEAREST = 7;

const float = (value: number) => Number.isInteger(value) ? `${value}.0` : String(value);

/** The shader's rule for texture slot `slot` (`crisp`: its near texture
 * holds two values a texel, joined as volumeDistances joins them; `nearest`:
 * by the six nearest readings alone, a Cage's): its share of the light, 0
 * where it stands aside, and the slope of the mesh's distance in its own
 * space, at `q` there, where the form's value in its units is `own`.
 * `told`: the general program's (sdf-raymarch.ts), which draws any group:
 * both are told as it runs. */
export const volumeShadeGLSL = (slot: number, crisp: boolean, nearest = false, told = false) => {
  const fewest = `slope = (high - low) * volumeRange${slot}.x / near.w;`, at = (c: string) => `volumeNearAt${slot}(${c}${told ? ', crisp' : ''})`;
  const all = `vec3 wide = vec3(0.0);
    for (int k = 0; k < 8; k++) {
      vec3 e = vec3(k < 4 ? -1.0 : 1.0, k == 2 || k == 3 || k > 5 ? 1.0 : -1.0, k == 1 || k == 3 || k == 5 || k == 7 ? 1.0 : -1.0);
      wide += e * ${at('c + e * texel')};
    }
    slope = (1.5 * (high - low) - 0.0625 * wide) * volumeRange${slot}.x / near.w;`;
  return /* glsl */ `
  // Smooth shading (volume-shading.ts): slot ${slot}'s near texture at a texture coordinate, in bands.
  float volumeNearAt${slot}(vec3 c${told ? ', bool crisp' : ''}) {${crisp || told ? `
    vec2 faces = textureLod(volumeNear${slot}, c, 0.0).rg;${told ? `
    if (!crisp) return faces.x;` : ''}
    return min(max(faces.x, faces.y - 1.0), faces.y + 1.0);` : `
    return textureLod(volumeNear${slot}, c, 0.0).r;`}
  }
  float volumeShade${slot}(vec3 q, float own, ${told ? 'bool crisp, bool nearest, ' : ''}out vec3 slope) {
    slope = vec3(0.0);
    vec4 near = volumeNearFrame${slot};
    vec3 texel = 1.0 / volumeNearCounts${slot}.xyz, c = ((q - near.xyz) / near.w + 0.5) * texel;${crisp || told ? `
    vec2 both = textureLod(volumeNear${slot}, c, 0.0).rg;
    if (${told ? 'crisp && ' : ''}abs(both.x - both.y) > ${float(SHADE_MARKED)}) return 0.0;
    float at = both.x;` : `
    float at = ${at('c')};`}
    float off = abs(volumeRange${slot}.x * at - own) / near.w;
    if (off > ${float(SHADE_OTHER)}) return 0.0;
    vec3 low = vec3(0.0), high = vec3(0.0);
    for (int a = 0; a < 3; a++) {
      vec3 e = (a == 0 ? vec3(0.5, 0.0, 0.0) : a == 1 ? vec3(0.0, 0.5, 0.0) : vec3(0.0, 0.0, 0.5)) * texel;
      low[a] = ${at('c - e')}; high[a] = ${at('c + e')};
    }
    ${told ? `if (nearest) ${fewest}
    else {
    ${all}
    }` : nearest ? fewest : all}
    return 1.0 - smoothstep(${float(SHADE_OWN)}, ${float(SHADE_OTHER)}, off);
  }`;
};

/** The rule's share of the light at a point `p` of the surface where the
 * form's value and owner are `value`, and its slope there in the world: none
 * where the owner is no converted mesh with the tick and no Cage (its second
 * size, sdf-raymarch.ts previewGroup), or where the rule stands aside. Not
 * under a mirror or a bend, whose folds the slope would have to follow back:
 * the crease rule there (a bent group's shader holds none of this:
 * sdf-raymarch.ts chosenMaterial). Nor while draft Analysis or Matrix
 * colours the form: they judge by the normal they always had.
 * `slots`: the slots shaded smooth, a bit each, and PREVIEW_VOLUMES_MORE
 * bits further up those shaded by the nearest readings alone, a Cage's;
 * `crisp`: those read with Crisp edges. Or 'told', the general program's:
 * every slot it holds, how told as it runs. */
export function litSlopeGLSL(slots: number | 'told', crisp: number): string {
  const told = slots === 'told', cages = told ? 0 : slots >> PREVIEW_VOLUMES_MORE;
  const each = (text: (slot: number) => string) => told ? slotsGLSL(text)
    : Array.from({ length: PREVIEW_VOLUMES_MORE }, (_, slot) => slot).filter(slot => (slots | cages) >> slot & 1).map(text).join('\n');
  return `
${each(slot => volumeShadeGLSL(slot, (crisp >> slot & 1) === 1, (cages >> slot & 1) === 1, told).replace(/^\n/, ''))}
  float litSlope(vec3 p, vec2 value, out vec3 lit) {
    int i = int(value.y + 0.5);
    lit = vec3(0.0);
    if (analysis != 0 || mirrorCount != 0 || head[i].x < 5.5 || sizes[i].y < 0.5) return 0.0;
    float stretch, took = 0.0;
    vec3 slope = vec3(0.0), q = shapePoint(i, p, stretch);
${each(slot => `    if (abs(sizes[i].x - ${slot}.0) < 0.5) took = volumeShade${slot}(q, value.x / head[i].w, ${told ? 'sizes[i].z > 0.5, sizes[i].y > 1.5, ' : ''}slope);`)}
    // (Its own space's slope, in the world's: by its inverse's rows, and its scale.)
    lit = (inverseRows[3 * i].xyz * slope.x + inverseRows[3 * i + 1].xyz * slope.y + inverseRows[3 * i + 2].xyz * slope.z) * head[i].w;
    return took;
  }`;
}

/** The gradient a surface is shaded by where some slots are shaded smooth
 * (litSlopeGLSL's): the rule's where the rule takes the point, else the
 * crease rule's, and both by the rule's share between. (The crease rule is
 * asked in one place: each more would be one more copy of the field in the
 * shader.) */
export const shadedGradientGLSL = (slots: number, crisp: number): string => `${litSlopeGLSL(slots, crisp)}
  vec3 shadedGradient(vec3 p, float fine, float h, vec2 value) {
    vec3 lit;
    float took = litSlope(p, value, lit);
    if (took > 0.9999) return lit;
    return mix(surfaceGradient(p, fine, h, value.x), lit, took);
  }`;

/** A near texture as the rule reads it here: its values in bands, one a node or two (Crisp edges). */
export type ShadingTexture = { origin: readonly number[]; spacing: number; counts: readonly number[]; band: number; values: Float32Array; channels: 1 | 2 };
export function shadingTexture(near: GridTexture): ShadingTexture {
  const values = new Float32Array(near.texels.length);
  for (let i = 0; i < values.length; i++) values[i] = DataUtils.fromHalfFloat(near.texels[i]);
  return { origin: near.origin, spacing: near.spacing, counts: near.counts, band: near.band, values, channels: near.channels === 2 ? 2 : 1 };
}

/** The shader's rule (volumeShadeGLSL), step for step, for tests and
 * measures: the slope of the mesh's distance at `q` in its own space, where
 * the form's value is `own`, its share of the light there, and the filtered
 * reads it took (`nearest`: a Cage's); null where it stands aside. */
export function shadedSlope(near: ShadingTexture, q: readonly number[], own: number, nearest = false): { slope: [number, number, number]; share: number; reads: number } | null {
  const [nx, ny, nz] = near.counts, { values, channels } = near;
  // The GPU's filter at a point in nodes, clamped to the texture's edge: one channel's.
  const filtered = (x: number, y: number, z: number, channel: number) => {
    x = Math.min(Math.max(x, 0), nx - 1); y = Math.min(Math.max(y, 0), ny - 1); z = Math.min(Math.max(z, 0), nz - 1);
    const i = Math.min(Math.floor(x), nx - 2), j = Math.min(Math.floor(y), ny - 2), k = Math.min(Math.floor(z), nz - 2), u = x - i, v = y - j, w = z - k;
    const at = (a: number, b: number, c: number) => values[(((k + c) * ny + j + b) * nx + i + a) * channels + channel];
    const row = (b: number, c: number) => at(0, b, c) * (1 - u) + at(1, b, c) * u;
    return (row(0, 0) * (1 - v) + row(1, 0) * v) * (1 - w) + (row(0, 1) * (1 - v) + row(1, 1) * v) * w;
  };
  const read = (x: number, y: number, z: number) => {
    const first = filtered(x, y, z, 0);
    if (channels === 1) return first;
    const second = filtered(x, y, z, 1);
    return Math.min(Math.max(first, second - 1), second + 1);
  };
  const c = [0, 1, 2].map(axis => (q[axis] - near.origin[axis]) / near.spacing);
  if (channels === 2 && Math.abs(filtered(c[0], c[1], c[2], 0) - filtered(c[0], c[1], c[2], 1)) > SHADE_MARKED) return null;
  const off = Math.abs(near.band * filtered(c[0], c[1], c[2], 0) - own) / near.spacing;
  if (off > SHADE_OTHER) return null;
  const t = Math.max(0, (off - SHADE_OWN) / (SHADE_OTHER - SHADE_OWN)), share = 1 - t * t * (3 - 2 * t);
  const low = [0, 0, 0], high = [0, 0, 0];
  for (let a = 0; a < 3; a++) {
    const e = [0, 0, 0]; e[a] = .5;
    low[a] = read(c[0] - e[0], c[1] - e[1], c[2] - e[2]); high[a] = read(c[0] + e[0], c[1] + e[1], c[2] + e[2]);
  }
  const scale = near.band / near.spacing;
  if (nearest) return { slope: [(high[0] - low[0]) * scale, (high[1] - low[1]) * scale, (high[2] - low[2]) * scale], share, reads: SHADE_READS_NEAREST };
  const wide = [0, 0, 0];
  for (let k = 0; k < 8; k++) {
    const e = [k < 4 ? -1 : 1, k === 2 || k === 3 || k > 5 ? 1 : -1, k % 2 ? 1 : -1], value = read(c[0] + e[0], c[1] + e[1], c[2] + e[2]);
    for (let axis = 0; axis < 3; axis++) wide[axis] += e[axis] * value;
  }
  const slope = [0, 1, 2].map(axis => (1.5 * (high[axis] - low[axis]) - .0625 * wide[axis]) * scale);
  return { slope: [slope[0], slope[1], slope[2]], share, reads: SHADE_READS };
}
