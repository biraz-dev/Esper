// Environments for the ceramic bake: a panorama of the light around the
// work (a photographed studio, hall or sky, as a high dynamic range image),
// prefiltered once so that a surface of any roughness can read the light it
// reflects, and the light it scatters, in a few lookups.
//
// Directions are in the view's frame (x right, y up, z toward the eye: the
// environment follows the camera). A panorama is latitude-longitude
// (equirectangular): its middle column is straight ahead (-z), right of it
// to the right (+x), its top row straight up.

/** Linear RGB, `width` by `height`, rows from the top. */
export type Panorama = { width: number; height: number; data: Float32Array };

/** The widest and highest a file's image may say it is. */
const SIDE_LIMIT = 32768;

/**
 * A Radiance `.hdr` file (RGBE, flat or run-length encoded scanlines) as
 * linear RGB, averaged down as it is read to at most `maxWidth` wide (each
 * pixel the mean of a square of the file's: a large file needs little
 * memory). Throws on anything else, or on a file that runs short.
 */
export function decodeRGBE(bytes: Uint8Array, maxWidth = Infinity): Panorama {
  let pos = 0;
  const line = () => {
    let end = pos;
    while (end < bytes.length && bytes[end] !== 0x0a && end - pos < 4096) end++;
    if (end >= bytes.length || bytes[end] !== 0x0a) throw new Error('Not a Radiance HDR file');
    let text = '';
    for (let i = pos; i < end; i++) text += String.fromCharCode(bytes[i]);
    pos = end + 1;
    return text;
  };
  if (!line().startsWith('#?')) throw new Error('Not a Radiance HDR file');
  for (let lines = 0; ; lines++) {
    const text = line();
    if (text === '') break;
    if (text.startsWith('FORMAT=') && text !== 'FORMAT=32-bit_rle_rgbe') throw new Error(`Unsupported HDR format (${text.slice(7)})`);
    if (lines > 256) throw new Error('Not a Radiance HDR file');
  }
  const size = line().trim().split(/\s+/);
  if (size.length !== 4 || size[0] !== '-Y' || size[2] !== '+X') throw new Error('Unsupported HDR orientation');
  const height = Number(size[1]), width = Number(size[3]);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > SIDE_LIMIT || height > SIDE_LIMIT) throw new Error('Unsupported HDR size');
  const factor = Math.max(1, Math.ceil(width / maxWidth)), outWidth = Math.max(1, Math.floor(width / factor)), outHeight = Math.max(1, Math.floor(height / factor));
  const data = new Float32Array(outWidth * outHeight * 3), scan = new Uint8Array(width * 4), share = 1 / (factor * factor);
  // What each exponent byte multiplies its mantissas by (0: no light), once for the file.
  const scale = Float64Array.from({ length: 256 }, (_, e) => e ? 2 ** (e - 136) * share : 0);
  const length = bytes.length;
  const early = (): never => { throw new Error('The HDR file ends early'); }, damaged = (): never => { throw new Error('The HDR file is damaged'); };
  for (let y = 0; y < height; y++) {
    if (pos + 4 > length) early();
    if (width >= 8 && width < 32768 && bytes[pos] === 2 && bytes[pos + 1] === 2 && ((bytes[pos + 2] << 8) | bytes[pos + 3]) === width) {
      pos += 4;
      // Each channel's run-length encoded row in turn.
      for (let c = 0; c < 4; c++) {
        for (let x = 0; x < width;) {
          if (pos >= length) early();
          let count = bytes[pos++];
          if (count > 128) {
            count -= 128;
            if (x + count > width) damaged();
            if (pos >= length) early();
            const value = bytes[pos++];
            for (let to = x * 4 + c, end = to + count * 4; to < end; to += 4) scan[to] = value;
          } else {
            if (count === 0 || x + count > width) damaged();
            if (pos + count > length) early();
            for (let to = x * 4 + c, end = to + count * 4; to < end; to += 4) scan[to] = bytes[pos++];
          }
          x += count;
        }
      }
    } else {
      if (pos + width * 4 > length) early();
      scan.set(bytes.subarray(pos, pos + width * 4)); pos += width * 4;
    }
    // Each pixel into its square of the output (rows and columns past the last whole square are left out).
    const oy = Math.floor(y / factor);
    if (oy >= outHeight) continue;
    for (let ox = 0, o = oy * outWidth * 3, i = 0; ox < outWidth; ox++, o += 3) for (let k = 0; k < factor; k++, i += 4) {
      const f = scale[scan[i + 3]];
      data[o] += scan[i] * f; data[o + 1] += scan[i + 1] * f; data[o + 2] += scan[i + 2] * f;
    }
  }
  return { width: outWidth, height: outHeight, data };
}

/** A panorama as a Radiance `.hdr` file (run-length encoded): for the bundled environments, and an image of your own as kept. */
export function encodeRGBE(panorama: Panorama): Uint8Array {
  const { width, height, data } = panorama;
  const head = new TextEncoder().encode(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`);
  // (Room for every row at its longest: a channel's bytes as they are, and a count for every 128 of them.)
  const out = new Uint8Array(head.length + height * (4 + 4 * (width + Math.ceil(width / 128) + 2))), channel = new Uint8Array(width), rgbe = new Uint8Array(width * 4);
  out.set(head);
  let at = head.length;
  for (let y = 0; y < height; y++) {
    rgbe.fill(0);
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 3, peak = Math.max(data[o], data[o + 1], data[o + 2]);
      if (!(peak > 1e-32)) continue;
      const e = Math.ceil(Math.log2(peak) + 1e-9), scale = 256 / 2 ** e;
      rgbe[x * 4] = Math.min(255, Math.floor(data[o] * scale)); rgbe[x * 4 + 1] = Math.min(255, Math.floor(data[o + 1] * scale));
      rgbe[x * 4 + 2] = Math.min(255, Math.floor(data[o + 2] * scale)); rgbe[x * 4 + 3] = e + 128;
    }
    out[at++] = 2; out[at++] = 2; out[at++] = width >> 8; out[at++] = width & 255;
    for (let c = 0; c < 4; c++) {
      for (let x = 0; x < width; x++) channel[x] = rgbe[x * 4 + c];
      // Runs of 4 or more of a value, else literal stretches (at most 127 / 128).
      for (let x = 0; x < width;) {
        let run = 1;
        while (x + run < width && run < 127 && channel[x + run] === channel[x]) run++;
        if (run >= 4) { out[at++] = 128 + run; out[at++] = channel[x]; x += run; continue; }
        let literal = 0;
        while (x + literal < width && literal < 128) {
          let ahead = 1;
          while (x + literal + ahead < width && ahead < 4 && channel[x + literal + ahead] === channel[x + literal]) ahead++;
          if (ahead >= 4) break;
          literal++;
        }
        out[at++] = literal;
        for (let k = 0; k < literal; k++) out[at++] = channel[x + k];
        x += literal;
      }
    }
  }
  return out.slice(0, at);
}

/** The direction (into `out`) a panorama's texel centre `(u, v)` (0 to 1) looks along. */
function direction(u: number, v: number, out: Float64Array) {
  const longitude = (u - 0.5) * 2 * Math.PI, latitude = (0.5 - v) * Math.PI, c = Math.cos(latitude);
  out[0] = c * Math.sin(longitude); out[1] = Math.sin(latitude); out[2] = -c * Math.cos(longitude);
}

/**
 * A light probe in the angular map format (Debevec's light probe gallery: a
 * square image, straight ahead at its middle, straight behind on its rim) as
 * a latitude-longitude panorama `width` wide.
 */
export function angularToPanorama(probe: Panorama, width = 1024): Panorama {
  const height = width / 2, data = new Float32Array(width * height * 3), size = probe.width, source = probe.data;
  // (Each texel the mean of nine readings across it: one alone misses about
  // half of a large probe's pixels, and a sun-sized light could count for
  // much more or much less than it is.)
  const SIDE = 3, across = width * SIDE, down = height * SIDE;
  // A reading's direction (as direction() has it) is its column's sine and
  // cosine by its row's: worked out once a column and once a row, not once a
  // reading (there are millions).
  const sinLongitude = new Float64Array(across), cosLongitude = new Float64Array(across), sinLatitude = new Float64Array(down), cosLatitude = new Float64Array(down);
  for (let j = 0; j < across; j++) {
    const longitude = ((Math.floor(j / SIDE) + (j % SIDE + 0.5) / SIDE) / width - 0.5) * 2 * Math.PI;
    sinLongitude[j] = Math.sin(longitude); cosLongitude[j] = Math.cos(longitude);
  }
  for (let m = 0; m < down; m++) {
    const latitude = (0.5 - (Math.floor(m / SIDE) + (m % SIDE + 0.5) / SIDE) / height) * Math.PI;
    sinLatitude[m] = Math.sin(latitude); cosLatitude[m] = Math.cos(latitude);
  }
  // One row of readings at a time: where in the probe each reads from. The
  // left half mirrors the right (the same row of the probe, the other side),
  // so its place comes with its twin's.
  const from = new Int32Array(across), sums = new Float64Array(width * 3), mirrored = across % 2 === 0, start = mirrored ? across / 2 : 0;
  const column = (u: number) => Math.min(size - 1, Math.max(0, Math.floor((u + 1) / 2 * size)));
  for (let y = 0; y < height; y++) {
    sums.fill(0);
    for (let sy = 0; sy < SIDE; sy++) {
      const c = cosLatitude[y * SIDE + sy], dy = sinLatitude[y * SIDE + sy];
      for (let j = start; j < across; j++) {
        // The probe's frame looks along +z: ahead (-z in a panorama's) at its middle.
        const dx = c * sinLongitude[j], dz = c * cosLongitude[j], side = Math.sqrt(dx * dx + dy * dy);
        const r = side > 1e-9 ? Math.acos(Math.max(-1, Math.min(1, dz))) / (Math.PI * side) : 0;
        const u = dx * r, v = dy * r, row = Math.min(size - 1, Math.max(0, Math.floor((1 - v) / 2 * size))) * size;
        from[j] = (row + column(u)) * 3;
        if (mirrored) from[across - 1 - j] = (row + column(-u)) * 3;
      }
      for (let x = 0; x < width; x++) for (let sx = 0; sx < SIDE; sx++) {
        const o = from[x * SIDE + sx];
        sums[x * 3] += source[o]; sums[x * 3 + 1] += source[o + 1]; sums[x * 3 + 2] += source[o + 2];
      }
    }
    for (let x = 0; x < width; x++) {
      const to = (y * width + x) * 3;
      data[to] = sums[x * 3] / (SIDE * SIDE); data[to + 1] = sums[x * 3 + 1] / (SIDE * SIDE); data[to + 2] = sums[x * 3 + 2] / (SIDE * SIDE);
    }
  }
  return { width, height, data };
}

/** A panorama read from a file of any proportion: an angular map if square,
 * else a latitude-longitude one (two to one). */
export function toPanorama(image: Panorama): Panorama {
  if (image.width === image.height) return angularToPanorama(image);
  if (Math.abs(image.width / image.height - 2) > 0.02) throw new Error('An environment must be a panorama (twice as wide as high) or a light probe (square)');
  return image;
}

/** A panorama averaged down (or read up, bilinearly) to `width` by `width / 2`. */
export function resize(source: Panorama, width: number): Panorama {
  // (Already that size: a copy, as its callers may change what they are given.)
  if (source.width === width && source.height === width / 2) return { width, height: width / 2, data: source.data.slice() };
  const height = width / 2, data = new Float32Array(width * height * 3);
  if (source.width >= width) {
    // Each texel the mean of the source texels it covers.
    const sx = source.width / width, sy = source.height / height;
    for (let y = 0; y < height; y++) {
      const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
      for (let x = 0; x < width; x++) {
        const x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
        let r = 0, g = 0, b = 0, n = 0;
        for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) {
          const o = (yy * source.width + xx) * 3; r += source.data[o]; g += source.data[o + 1]; b += source.data[o + 2]; n++;
        }
        const o = (y * width + x) * 3; data[o] = r / n; data[o + 1] = g / n; data[o + 2] = b / n;
      }
    }
  } else {
    const out = new Float64Array(3);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      read(source, (x + 0.5) / width, (y + 0.5) / height, out);
      const o = (y * width + x) * 3; data[o] = out[0]; data[o + 1] = out[1]; data[o + 2] = out[2];
    }
  }
  return { width, height, data };
}

/** A panorama read bilinearly at `(u, v)` (0 to 1; across the seam it wraps). */
function read(p: Panorama, u: number, v: number, out: Float64Array) {
  const fx = u * p.width - 0.5, fy = Math.min(p.height - 1, Math.max(0, v * p.height - 0.5));
  const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0, y1 = Math.min(p.height - 1, y0 + 1);
  const xa = ((x0 % p.width) + p.width) % p.width, xb = (xa + 1) % p.width, d = p.data;
  const a = (y0 * p.width + xa) * 3, b = (y0 * p.width + xb) * 3, c = (y1 * p.width + xa) * 3, e = (y1 * p.width + xb) * 3;
  for (let i = 0; i < 3; i++) out[i] = (d[a + i] * (1 - tx) + d[b + i] * tx) * (1 - ty) + (d[c + i] * (1 - tx) + d[e + i] * tx) * ty;
}

/**
 * The power of a cosine lobe about a reflected ray as wide, at half its
 * height, as the GGX highlight of a surface of `roughness` (as wide as the
 * lights' highlights in the bake: ceramic.ts). GGX's distribution of normals
 * falls to half at a half angle whose cosine squared is
 * (1 - √2 α²) / (1 - α²), and a reflected ray turns twice as far as the
 * normal does. Past α of about 0.84 it never falls to half: 0, the whole
 * hemisphere evenly.
 */
export function lobePower(roughness: number): number {
  const a2 = Math.max(roughness * roughness, 1e-3) ** 2, c2 = (1 - Math.SQRT2 * a2) / (1 - a2);
  if (!(a2 < 1) || !(c2 > 0)) return 0;
  const cos = Math.cos(2 * Math.acos(Math.min(1, Math.sqrt(c2))));
  return cos > 0 ? Math.log(0.5) / Math.log(cos) : 0;
}

/**
 * A panorama blurred as a surface of `roughness` reflects it: each texel the
 * mean of the light about its direction, weighted by a lobe as wide as a
 * GGX highlight of that roughness (a power of the cosine: lobePower), into
 * `width`.
 */
function blur(source: Panorama, width: number, roughness: number): Panorama {
  const height = width / 2, data = new Float32Array(width * height * 3);
  // (At least the cosine's own power: the roughest lobes fall smoothly to
  // nothing at the hemisphere's edge rather than stop there.)
  const power = Math.max(1, lobePower(roughness));
  // How far the lobe reaches (where its weight falls below e^-4.5), and its
  // weight by the cosine from its axis, read from a table (quicker than a power).
  const reach = Math.min(Math.PI, 3 / Math.sqrt(power + 2)), least = Math.cos(reach), STEPS = 1024;
  const lobe = Float64Array.from({ length: STEPS + 2 }, (_, i) => Math.min(1, least + (1 - least) * i / STEPS) ** power);
  const step = STEPS / Math.max(1e-9, 1 - least);
  const sw = source.width, sh = source.height, dirs = new Float64Array(sw * sh * 3), weight = new Float64Array(sh);
  const d = new Float64Array(3);
  for (let y = 0; y < sh; y++) {
    weight[y] = Math.cos((0.5 - (y + 0.5) / sh) * Math.PI);
    for (let x = 0; x < sw; x++) { direction((x + 0.5) / sw, (y + 0.5) / sh, d); dirs.set(d, (y * sw + x) * 3); }
  }
  // How many texels to each side of a direction's own longitude are within
  // reach in each source row: none (-1), or all of them (the row's width).
  const halves = new Int32Array(sh), cut = Math.max(least, 0);
  for (let y = 0; y < height; y++) {
    const latitude = (0.5 - (y + 0.5) / height) * Math.PI, sine = Math.sin(latitude), cosine = Math.cos(latitude);
    const top = Math.max(0, Math.floor((0.5 - (latitude + reach) / Math.PI) * sh)), bottom = Math.min(sh - 1, Math.ceil((0.5 - (latitude - reach) / Math.PI) * sh));
    for (let yy = top; yy <= bottom; yy++) {
      // On the sphere: a row's longitudes within the lobe's reach of this
      // latitude (near a pole, those across it too: all of the row).
      const rowLatitude = (0.5 - (yy + 0.5) / sh) * Math.PI;
      const k = (cut - sine * Math.sin(rowLatitude)) / Math.max(1e-12, cosine * Math.cos(rowLatitude));
      halves[yy] = k >= 1 ? -1 : k <= -1 ? sw : Math.ceil(Math.acos(k) / (2 * Math.PI) * sw) + 1;
    }
    for (let x = 0; x < width; x++) {
      direction((x + 0.5) / width, (y + 0.5) / height, d);
      let r = 0, g = 0, b = 0, total = 0;
      const centre = (x + 0.5) / width * sw - 0.5;
      for (let yy = top; yy <= bottom; yy++) {
        const half = halves[yy];
        if (half < 0) continue;
        // (Each texel once: a span that would wrap onto itself is the whole row.)
        const all = 2 * half + 2 >= sw, from = all ? 0 : Math.floor(centre - half), to = all ? sw - 1 : Math.ceil(centre + half);
        const row = yy * sw, rowWeight = weight[yy];
        for (let xx = from; xx <= to; xx++) {
          const wx = xx < 0 ? xx + sw : xx >= sw ? xx - sw : xx, i = (row + wx) * 3;
          const cos = d[0] * dirs[i] + d[1] * dirs[i + 1] + d[2] * dirs[i + 2];
          if (cos <= least || cos <= 0) continue;
          const f = (cos - least) * step, k = f | 0, w = (lobe[k] + (lobe[k + 1] - lobe[k]) * (f - k)) * rowWeight;
          r += source.data[i] * w; g += source.data[i + 1] * w; b += source.data[i + 2] * w; total += w;
        }
      }
      const o = (y * width + x) * 3;
      if (total > 0) { data[o] = r / total; data[o + 1] = g / total; data[o + 2] = b / total; }
    }
  }
  return { width, height, data };
}

/**
 * A light found in an environment (findLights): a region of it brighter than
 * the rest (a window, a softbox, a strip of sky), as a studio light that
 * could stand for it.
 */
export type EnvironmentLight = {
  /** Toward the middle of its light (the environment's frame, a unit vector). */
  direction: [number, number, number];
  /** Its angular radius (radians): that of a disc spreading its light as widely. */
  radius: number;
  /** The farthest any of it lies from its direction (radians). */
  reach: number;
  /** Its share of all the environment's light, 0 to 1. */
  share: number;
  /** Its mean colour (linear RGB, at the environment's exposure). */
  color: [number, number, number];
  /** How much of its light its shadows take away, 0 to 1: all of a light
   * that stands out from the rest, less of a broad one barely brighter than
   * it (a pale sky), down to none: such a light fades out of the shadows as
   * it fades into the rest, and does not switch off. */
  casts: number;
  /** The nine spherical harmonic coefficients of the light its shadows take
   * away (its luminance, by `casts`). */
  sh: Float64Array;
  /** Its light as discs that cast shadows: one for a compact light, several
   * side by side for a broad one (a sky, a wide window), whose shadow is the
   * sum of theirs. Each toward its own middle, with its angular radius and
   * its part of the light (the parts add up to 1). */
  cones: EnvironmentCone[];
};
/** One of the discs a light casts shadows as (EnvironmentLight.cones). */
export type EnvironmentCone = {
  direction: [number, number, number]; radius: number; part: number;
  /** CONE_SAMPLES directions (unit vectors, three numbers each) spread over
   * its part of the light by that light: a still view's shadows are refined
   * by casting toward each in turn, in place of the disc's middle. */
  samples: Float32Array;
};
/** The directions a disc's part of a light is refined over (EnvironmentCone.samples). */
export const CONE_SAMPLES = 16;

/** A prefiltered environment: its panorama at rising roughness, the light it
 * scatters onto a matte surface (spherical harmonics), and the lights found
 * in it, the brightest first. */
export type EnvironmentMap = {
  levels: Panorama[]; roughness: number[]; sh: Float64Array; lights: EnvironmentLight[];
  /** Its picture's brightest parts are at white and nothing is brighter (an
   * ordinary 8-bit picture): a lamp or the sun in it has lost its strength. */
  clipped: boolean;
};

/** The mean light of a panorama (its luminance, by solid angle). */
export function meanLuminance(p: Panorama): number {
  let sum = 0, total = 0;
  for (let y = 0; y < p.height; y++) {
    const w = Math.cos((0.5 - (y + 0.5) / p.height) * Math.PI);
    for (let x = 0; x < p.width; x++) {
      const o = (y * p.width + x) * 3;
      sum += w * (0.2126 * p.data[o] + 0.7152 * p.data[o + 1] + 0.0722 * p.data[o + 2]); total += w;
    }
  }
  return total > 0 ? sum / total : 0;
}

/** The mean light every environment is brought to (a photograph's exposure is
 * arbitrary): low enough that the studio's lights still model a form, bright
 * enough that a lustre or a polished metal mirrors the room. */
export const ENVIRONMENT_MEAN = 0.25;
/** The roughness of each prefiltered level. */
const ROUGHNESS_LEVELS = [0, 0.25, 0.33, 0.4, 0.5, 0.6, 0.7, 0.8, 1];

/**
 * An environment prefiltered from a panorama: sharp (512 wide), and blurred
 * for rougher surfaces (each level from a smaller copy, so it is quick), with
 * its exposure brought to ENVIRONMENT_MEAN.
 */
export function prefilterEnvironment(source: Panorama): EnvironmentMap {
  const sharp = resize(source, 512), mean = meanLuminance(sharp), scale = mean > 0 ? ENVIRONMENT_MEAN / mean : 1;
  let peak = 0;
  for (let i = 0; i < sharp.data.length; i++) { if (sharp.data[i] > peak) peak = sharp.data[i]; sharp.data[i] *= scale; }
  const half = resize(sharp, 256), quarter = resize(half, 128), eighth = resize(quarter, 64), sixteenth = resize(eighth, 32);
  // (Close enough that a roughness between two reads about as wide a blur as
  // its own: the widths at half height rise by at most about 1.6 times a step.)
  const levels = [sharp, blur(quarter, 128, 0.25), blur(quarter, 64, 0.33), blur(eighth, 64, 0.4), blur(eighth, 32, 0.5), blur(sixteenth, 32, 0.6),
    blur(sixteenth, 16, 0.7), blur(sixteenth, 16, 0.8), blur(sixteenth, 16, 1)];
  return { levels, roughness: [...ROUGHNESS_LEVELS], sh: harmonics(eighth), lights: findLights(quarter), clipped: peak >= 0.98 && peak <= 1.0001 };
}

/** The nine spherical harmonic coefficients (per colour) of a panorama's light. */
function harmonics(p: Panorama): Float64Array {
  const sh = new Float64Array(27), d = new Float64Array(3), basis = new Float64Array(9);
  let total = 0;
  for (let y = 0; y < p.height; y++) {
    const w = Math.cos((0.5 - (y + 0.5) / p.height) * Math.PI) * (Math.PI / p.height) * (2 * Math.PI / p.width);
    for (let x = 0; x < p.width; x++) {
      direction((x + 0.5) / p.width, (y + 0.5) / p.height, d);
      shBasis(d[0], d[1], d[2], basis);
      const o = (y * p.width + x) * 3;
      for (let k = 0; k < 9; k++) for (let c = 0; c < 3; c++) sh[k * 3 + c] += basis[k] * p.data[o + c] * w;
      total += w;
    }
  }
  // (The grid's solid angles add up to 4π but for rounding: make them exact.)
  for (let i = 0; i < 27; i++) sh[i] *= 4 * Math.PI / total;
  return sh;
}
function shBasis(x: number, y: number, z: number, out: Float64Array) {
  out[0] = 0.282095;
  out[1] = 0.488603 * y; out[2] = 0.488603 * z; out[3] = 0.488603 * x;
  out[4] = 1.092548 * x * y; out[5] = 1.092548 * y * z; out[6] = 0.315392 * (3 * z * z - 1);
  out[7] = 1.092548 * x * z; out[8] = 0.546274 * (x * x - y * y);
}
const SH_BAND = [Math.PI, 2 * Math.PI / 3, 2 * Math.PI / 3, 2 * Math.PI / 3, Math.PI / 4, Math.PI / 4, Math.PI / 4, Math.PI / 4, Math.PI / 4];
// (Scratch for the lookups below, made once: a bake makes hundreds of thousands.)
const basisScratch = new Float64Array(9), lowScratch = new Float64Array(3), highScratch = new Float64Array(3);

/** A texel is part of a light where it is this many times the environment's mean. */
const LIGHT_THRESHOLD = 1.5;
/** A light holds at least this share of the environment's light: less is left to the rest. */
const LIGHT_SHARE = 0.05;
/** A light's shadows take all of its light where it is this many times as
 * bright, on the whole, as the environment's mean (LIGHT_THRESHOLD and this
 * more), and less below, down to none at the threshold itself. */
const LIGHT_STANDS_OUT = 1.5;
/** The lights found in an environment, at most. */
export const ENVIRONMENT_LIGHTS = 3;
/** The discs an environment's lights cast shadows as, at most, all told. */
export const ENVIRONMENT_CONES = 6;
/** A light is divided among more discs while there are discs to spare and
 * each would stand for more than this radius of it (radians, about 18°): one
 * disc tells only how much of a light shows past what its middle clears, and
 * a broad light half hidden would cast as one wholly hidden. */
const CONE_RADIUS = 0.31;
/** A region's brightest texels are a light of their own where they are, on
 * the whole, this many times as bright as the rest of the region. (At 4 a
 * small lamp's own soft edge would be split from it; no factor splits a softbox.) */
const LIGHT_CORE = 8;
/** Two bright regions this near (radians between their edges, about a texel
 * and a half at 128 across) are one light: a window's glazing bar a texel
 * wide does not make two windows of it. */
const LIGHT_JOIN = 0.07;

/**
 * The lights in a panorama: its regions brighter than LIGHT_THRESHOLD times
 * its mean (texels that touch, across the seam and over a pole; regions that
 * all but touch are one), each with the direction its light comes from on
 * the whole, how widely it is spread about that, and its share of all the
 * light. A broad region barely over the threshold (a pale sky) is a light
 * whose shadows take little (`casts`): it does not switch from most of the
 * light to none as it crosses the threshold. The `most` brightest holding
 * LIGHT_SHARE or more, the brightest first: an even sky has none, a room
 * with two windows two. (A photograph's exposure does not matter: all
 * is judged against the mean. An ordinary 8-bit picture's lamps are clipped
 * to white, no brighter than a pale wall: its lights are then its pale
 * surfaces, as they are for the surfaces it lights.)
 */
export function findLights(p: Panorama, most = ENVIRONMENT_LIGHTS, cones = ENVIRONMENT_CONES): EnvironmentLight[] {
  const { width, height, data } = p, count = width * height;
  const light = new Float64Array(count), solid = new Float64Array(height), dirs = new Float64Array(count * 3), d = new Float64Array(3);
  let total = 0, sphere = 0;
  for (let y = 0; y < height; y++) {
    solid[y] = Math.cos((0.5 - (y + 0.5) / height) * Math.PI) * (Math.PI / height) * (2 * Math.PI / width);
    for (let x = 0; x < width; x++) {
      const i = y * width + x, o = i * 3;
      light[i] = 0.2126 * data[o] + 0.7152 * data[o + 1] + 0.0722 * data[o + 2];
      direction((x + 0.5) / width, (y + 0.5) / height, d); dirs.set(d, o);
      total += light[i] * solid[y]; sphere += solid[y];
    }
  }
  if (!(total > 0)) return [];
  const threshold = LIGHT_THRESHOLD * total / sphere, bright = (i: number) => light[i] > threshold;
  const taken = new Uint8Array(count), hot = new Uint8Array(count), stack = new Int32Array(count), members = new Int32Array(count), basis = new Float64Array(9);
  type Region = { core?: number; rest?: number; members: Int32Array; energy: number; area: number; sum: [number, number, number]; toward: [number, number, number]; disc: number };
  const measure = (own: Int32Array): Region => {
    let energy = 0, area = 0, sx = 0, sy = 0, sz = 0;
    for (let m = 0; m < own.length; m++) {
      const i = own[m], o = i * 3, w = solid[(i - i % width) / width], e = light[i] * w;
      energy += e; area += w; sx += e * dirs[o]; sy += e * dirs[o + 1]; sz += e * dirs[o + 2];
    }
    // (A band of light all round has no direction on the whole: any of its texels' stands for it. It is
    // worded as from all round, marked nowhere, and cast as discs of its own, each with a direction.)
    const length = Math.hypot(sx, sy, sz), first = own[0] * 3, lost = !(length > 1e-9 * energy);
    return {
      members: own, energy, area, sum: [sx, sy, sz], disc: Math.acos(Math.max(-1, 1 - area / (2 * Math.PI))),
      toward: lost ? [dirs[first], dirs[first + 1], dirs[first + 2]] : [sx / length, sy / length, sz / length],
    };
  };
  let regions: Region[] = [];
  for (let seed = 0; seed < count; seed++) {
    if (taken[seed] || !bright(seed)) continue;
    // The region about this texel: every bright texel reached through bright neighbours.
    let top = 0, size = 0;
    const take = (i: number) => { if (!taken[i] && bright(i)) { taken[i] = 1; stack[top++] = i; } };
    take(seed);
    while (top > 0) {
      const i = stack[--top], x = i % width, y = (i - x) / width;
      members[size++] = i;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) continue;
        for (let dx = -1; dx <= 1; dx++) take(yy * width + (x + dx + width) % width);
      }
      // (A pole's row is one place: all of it touches.)
      if (y === 0 || y === height - 1) for (let xx = 0; xx < width; xx++) take(y * width + xx);
    }
    const region = measure(members.slice(0, size));
    // (Specks are left out of the joining: they are no light, and there can be many.)
    if (!(region.energy >= 0.005 * total)) continue;
    // A core far brighter than the rest of its region (a sun in a pale sky,
    // a lamp in its glow, two lamps on one pale wall) is a light of its own:
    // found as itself, small and casting in full, whatever the sky about it
    // does. Its texels are those over the threshold of the region's own
    // mean; each piece of them that touches is a light if it holds a light's
    // share and is on the whole LIGHT_CORE times as bright as the rest.
    const level = LIGHT_THRESHOLD * region.energy / region.area, pieces: Region[] = [];
    for (let m = 0; m < size; m++) if (light[region.members[m]] > level) hot[region.members[m]] = 1;
    for (let m = 0; m < size; m++) {
      const start = region.members[m];
      if (hot[start] !== 1) continue;
      let count = 0;
      const reach = (i: number) => { if (hot[i] === 1) { hot[i] = 3; stack[top++] = i; } };
      reach(start);
      while (top > 0) {
        const i = stack[--top], x = i % width, y = (i - x) / width;
        members[count++] = i;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= height) continue;
          for (let dx = -1; dx <= 1; dx++) reach(yy * width + (x + dx + width) % width);
        }
        if (y === 0 || y === height - 1) for (let xx = 0; xx < width; xx++) reach(y * width + xx);
      }
      const piece = measure(members.slice(0, count)), holds = piece.energy >= LIGHT_SHARE * total;
      for (let k = 0; k < count; k++) hot[members[k]] = holds ? 2 : 0;
      if (holds) pieces.push(piece);
    }
    const without = () => measure(region.members.filter(i => hot[i] !== 2));
    let rest = pieces.length ? without() : region;
    const own = pieces.filter(piece => piece.energy / piece.area >= LIGHT_CORE * rest.energy / Math.max(rest.area, 1e-12));
    if (own.length < pieces.length) {
      // (A piece not bright enough against the rest stays part of it.)
      for (const piece of pieces) if (!own.includes(piece)) for (let k = 0; k < piece.members.length; k++) hot[piece.members[k]] = 0;
      rest = own.length ? without() : region;
    }
    for (let m = 0; m < size; m++) hot[region.members[m]] = 0;
    // (A core is never joined back to what it was taken from: each marked by the region they were.)
    for (const piece of own) { piece.core = seed; regions.push(piece); }
    if (own.length) { rest.rest = seed; if (rest.energy >= 0.005 * total) regions.push(rest); } else regions.push(region);
  }
  // Regions that all but touch are one light (the larger takes the other in), until none do.
  regions.sort((a, b) => b.energy - a.energy);
  for (let joined = true; joined;) {
    joined = false;
    for (let a = 0; a < regions.length && !joined; a++) for (let b = a + 1; b < regions.length; b++) {
      const one = regions[a], other = regions[b], apart = Math.acos(Math.max(-1, Math.min(1, one.toward[0] * other.toward[0] + one.toward[1] * other.toward[1] + one.toward[2] * other.toward[2])));
      if (apart >= one.disc + other.disc + LIGHT_JOIN || (one.core !== undefined && one.core === other.rest) || (one.rest !== undefined && one.rest === other.core)) continue;
      const both = new Int32Array(one.members.length + other.members.length);
      both.set(one.members); both.set(other.members, one.members.length);
      regions[a] = measure(both); regions[a].core = one.core ?? other.core; regions[a].rest = one.rest ?? other.rest; regions.splice(b, 1); joined = true;
      break;
    }
  }
  const kept = regions.filter(region => region.energy >= LIGHT_SHARE * total)
    .sort((a, b) => b.energy - a.energy).slice(0, Math.max(0, most));
  // The discs to spare go to the broadest lights: one more for the light
  // whose discs each stand for the widest part of it, while that is wide.
  const lights = kept.map(({ members: own, energy, area, sum, toward, disc }): EnvironmentLight => {
    let reach = 0, r = 0, g = 0, b = 0;
    const sh = new Float64Array(9);
    for (let m = 0; m < own.length; m++) {
      const i = own[m], o = i * 3, w = solid[(i - i % width) / width], e = light[i] * w;
      reach = Math.max(reach, Math.acos(Math.max(-1, Math.min(1, toward[0] * dirs[o] + toward[1] * dirs[o + 1] + toward[2] * dirs[o + 2]))));
      r += data[o] * w; g += data[o + 1] * w; b += data[o + 2] * w;
      shBasis(dirs[o], dirs[o + 1], dirs[o + 2], basis);
      for (let k = 0; k < 9; k++) sh[k] += e * basis[k];
    }
    // How far its mean brightness stands above the threshold: what its shadows take.
    const casts = Math.min(1, Math.max(0, ((energy / total) / (area / sphere) - LIGHT_THRESHOLD) / LIGHT_STANDS_OUT));
    // (The grid's solid angles add up to 4π but for rounding, as in harmonics.)
    for (let k = 0; k < 9; k++) sh[k] *= casts * 4 * Math.PI / sphere;
    // As wide as a disc whose light is as spread (its mean direction as long:
    // (1 + cos radius) / 2), no narrower than a disc of its own area, and no
    // wider than it reaches (a ring's light is spread wider than the ring).
    reach = Math.max(reach, disc);
    const spread = Math.acos(Math.max(-1, Math.min(1, 2 * Math.hypot(...sum) / energy - 1))), radius = Math.min(Math.max(spread, disc), reach);
    return { direction: toward, radius, reach, share: energy / total, casts, color: [r / area, g / area, b / area], sh, cones: [{ direction: toward, radius, part: 1, samples: coneSamples(own, toward, width, dirs, light, solid) }] };
  });
  const parts = lights.map(() => 1), each = (k: number) => lights[k].radius / Math.sqrt(parts[k]);
  for (let spare = cones - lights.length; spare > 0; spare--) {
    let widest = -1;
    for (let k = 0; k < lights.length; k++) if (each(k) > CONE_RADIUS && (widest < 0 || each(k) > each(widest))) widest = k;
    if (widest < 0) break;
    parts[widest]++;
  }
  lights.forEach((found, k) => { if (parts[k] > 1) found.cones = divideLight(kept[k].members, parts[k], found.direction, width, dirs, light, solid); });
  return lights;
}

/**
 * A light's texels (`members` of a panorama `width` across: each toward
 * `dirs`, of luminance `light`, of its row's solid angle `solid`) divided
 * into `count` parts that each keep together (k-means on the sphere, from
 * the texels farthest apart: the same every time), as discs: each toward
 * its part's middle, as wide as a disc spreading that part's light as
 * widely, with the part's share of the light.
 */
function divideLight(members: Int32Array, count: number, toward: [number, number, number], width: number, dirs: Float64Array, light: Float64Array, solid: Float64Array): EnvironmentCone[] {
  const size = members.length, k = Math.min(count, size), centres = new Float64Array(k * 3), of = new Int32Array(size), nearest = new Float64Array(size).fill(-2);
  const row = (m: number) => (members[m] - members[m] % width) / width, weights = Float64Array.from({ length: size }, (_, m) => light[members[m]] * solid[row(m)]);
  // (As parts of the whole, so a photograph's exposure does not matter here either.)
  let whole = 0;
  for (let m = 0; m < size; m++) whole += weights[m];
  if (whole > 0) for (let m = 0; m < size; m++) weights[m] /= whole;
  const dot = (m: number, x: number, y: number, z: number) => { const o = members[m] * 3; return dirs[o] * x + dirs[o + 1] * y + dirs[o + 2] * z; };
  // The first middle: the lit texel farthest from the light's own; each next, the one farthest from those so far.
  for (let c = 0; c < k; c++) {
    let far = 0, least = Infinity;
    for (let m = 0; m < size; m++) {
      if (!(weights[m] > 0)) continue;
      const near = c ? nearest[m] : dot(m, toward[0], toward[1], toward[2]);
      if (near < least) { least = near; far = m; }
    }
    centres.set(dirs.subarray(members[far] * 3, members[far] * 3 + 3), c * 3);
    for (let m = 0; m < size; m++) nearest[m] = Math.max(nearest[m], dot(m, centres[c * 3], centres[c * 3 + 1], centres[c * 3 + 2]));
  }
  const sums = new Float64Array(k * 3);
  for (let round = 0; round < 12; round++) {
    sums.fill(0);
    for (let m = 0; m < size; m++) {
      let best = 0, most = -2;
      for (let c = 0; c < k; c++) { const near = dot(m, centres[c * 3], centres[c * 3 + 1], centres[c * 3 + 2]); if (near > most) { most = near; best = c; } }
      of[m] = best;
      const o = members[m] * 3, w = weights[m];
      sums[best * 3] += w * dirs[o]; sums[best * 3 + 1] += w * dirs[o + 1]; sums[best * 3 + 2] += w * dirs[o + 2];
    }
    for (let c = 0; c < k; c++) {
      const length = Math.hypot(sums[c * 3], sums[c * 3 + 1], sums[c * 3 + 2]);
      if (length > 1e-12) for (let a = 0; a < 3; a++) centres[c * 3 + a] = sums[c * 3 + a] / length;
    }
  }
  // Each part as a disc (as findLights measures a whole light).
  const energy = new Float64Array(k), area = new Float64Array(k);
  let total = 0;
  sums.fill(0);
  for (let m = 0; m < size; m++) {
    const c = of[m], o = members[m] * 3, w = weights[m];
    energy[c] += w; total += w; area[c] += solid[row(m)];
    sums[c * 3] += w * dirs[o]; sums[c * 3 + 1] += w * dirs[o + 1]; sums[c * 3 + 2] += w * dirs[o + 2];
  }
  const out: EnvironmentCone[] = [];
  for (let c = 0; c < k; c++) {
    const length = Math.hypot(sums[c * 3], sums[c * 3 + 1], sums[c * 3 + 2]);
    if (!(energy[c] > 0) || !(length > 1e-12)) continue;
    const spread = Math.acos(Math.max(-1, Math.min(1, 2 * length / energy[c] - 1))), disc = Math.acos(Math.max(-1, 1 - area[c] / (2 * Math.PI)));
    const direction: [number, number, number] = [sums[c * 3] / length, sums[c * 3 + 1] / length, sums[c * 3 + 2] / length];
    out.push({ direction, radius: Math.max(spread, disc), part: energy[c] / total, samples: coneSamples(members.filter((_, m) => of[m] === c), direction, width, dirs, light, solid) });
  }
  return out.sort((a, b) => b.part - a.part);
}

/**
 * CONE_SAMPLES directions spread over a light's texels (`members`, toward
 * `dirs`, of luminance `light` and their rows' solid angles `solid`) by their
 * light: the texels taken round the light's middle `toward`, their light
 * divided into as many equal shares, and the texel at the middle of each
 * share. In an order that spreads from the start (a stride through them), so
 * the first few already stand for the whole.
 */
function coneSamples(members: Int32Array, toward: [number, number, number], width: number, dirs: Float64Array, light: Float64Array, solid: Float64Array): Float32Array {
  const out = new Float32Array(CONE_SAMPLES * 3);
  // Two directions across the light, to take its texels round it by.
  const [tx, ty, tz] = toward, side = Math.abs(ty) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  let ux = side[1] * tz - side[2] * ty, uy = side[2] * tx - side[0] * tz, uz = side[0] * ty - side[1] * tx;
  const ul = Math.hypot(ux, uy, uz) || 1;
  ux /= ul; uy /= ul; uz /= ul;
  const vx = ty * uz - tz * uy, vy = tz * ux - tx * uz, vz = tx * uy - ty * ux;
  const lit: { index: number; angle: number; weight: number }[] = [];
  let total = 0;
  for (let m = 0; m < members.length; m++) {
    const i = members[m], o = i * 3, weight = light[i] * solid[(i - i % width) / width];
    if (!(weight > 0)) continue;
    lit.push({ index: i, angle: Math.atan2(dirs[o] * vx + dirs[o + 1] * vy + dirs[o + 2] * vz, dirs[o] * ux + dirs[o + 1] * uy + dirs[o + 2] * uz), weight });
    total += weight;
  }
  if (!lit.length) { for (let k = 0; k < CONE_SAMPLES; k++) out.set(toward, k * 3); return out; }
  lit.sort((a, b) => a.angle - b.angle || a.index - b.index);
  const stride = Math.round(CONE_SAMPLES * 0.618) | 1;
  let at = 0, before = 0;
  for (let k = 0; k < CONE_SAMPLES; k++) {
    const goal = (k + 0.5) / CONE_SAMPLES * total;
    while (at < lit.length - 1 && before + lit[at].weight < goal) before += lit[at++].weight;
    const o = lit[at].index * 3, slot = (k * stride) % CONE_SAMPLES * 3;
    out[slot] = dirs[o]; out[slot + 1] = dirs[o + 1]; out[slot + 2] = dirs[o + 2];
  }
  return out;
}

/**
 * The light a matte surface facing `(x, y, z)` (the environment's frame)
 * takes from one of its lights alone, per unit albedo, as far as its
 * shadows take it away (all of a light that stands out, less of a pale
 * broad one: EnvironmentLight.casts): its luminance, as diffuseLight's for
 * the whole environment (the same harmonics, so the two agree). None where
 * the light lies wholly behind the surface (harmonics of a small light ring
 * a little there).
 */
export function lightDiffuse(light: EnvironmentLight, x: number, y: number, z: number): number {
  // (A light that reaches past a right angle from its middle is never wholly
  // behind a surface: the window opens as it does, without a step.)
  const facing = x * light.direction[0] + y * light.direction[1] + z * light.direction[2];
  const limit = -Math.sin(Math.min(Math.PI / 2, light.reach)) - 0.15 * Math.min(1, Math.max(0, (light.reach - Math.PI / 2) / 0.3));
  if (facing <= limit) return 0;
  const basis = basisScratch;
  shBasis(x, y, z, basis);
  let e = 0;
  for (let k = 0; k < 9; k++) e += SH_BAND[k] * light.sh[k] * basis[k];
  return Math.max(0, e / Math.PI) * Math.min(1, (facing - limit) / 0.15);
}

/**
 * The light a matte surface facing `(x, y, z)` scatters, per unit albedo
 * (irradiance over π), into `out`.
 */
export function diffuseLight(map: EnvironmentMap, x: number, y: number, z: number, out: Float64Array) {
  const basis = basisScratch;
  shBasis(x, y, z, basis);
  for (let c = 0; c < 3; c++) {
    let e = 0;
    for (let k = 0; k < 9; k++) e += SH_BAND[k] * map.sh[k * 3 + c] * basis[k];
    out[c] = Math.max(0, e / Math.PI);
  }
}

/** diffuseLight's nine terms by colour (27 numbers, a term's red, green and
 * blue together): its light is their sum over the direction's basis, kept
 * from below nought. For the bake's mirror on the graphics card (ceramic-gpu.ts). */
export function diffuseTerms(map: EnvironmentMap): Float32Array {
  return Float32Array.from({ length: 27 }, (_, i) => SH_BAND[Math.floor(i / 3)] * map.sh[i] / Math.PI);
}

/** Where a direction `(x, y, z)` reads a panorama: `out[0]` across and `out[1]` down, each 0 to 1 (reflectedLight's place). */
export function panoramaPlace(x: number, y: number, z: number, out: Float64Array) {
  out[0] = 0.5 + Math.atan2(x, -z) / (2 * Math.PI); out[1] = 0.5 - Math.asin(Math.max(-1, Math.min(1, y))) / Math.PI;
}
/** The first of the two levels a surface of `roughness` reads between (reflectedLight's). */
export function roughnessLevel(map: EnvironmentMap, roughness: number): number {
  const r = Math.min(1, Math.max(0, roughness)), levels = map.roughness;
  let i = 0;
  while (i < levels.length - 2 && r > levels[i + 1]) i++;
  return i;
}
/** How far from level `i` toward the next a surface of `roughness` reads, 0 to 1 (reflectedLight's). */
export function roughnessShare(map: EnvironmentMap, roughness: number, i: number): number {
  const r = Math.min(1, Math.max(0, roughness)), levels = map.roughness;
  return Math.min(1, Math.max(0, (r - levels[i]) / (levels[i + 1] - levels[i])));
}
/** reflectedLight at a place worked out before (panoramaPlace), between levels worked out before (roughnessLevel, roughnessShare). */
export function reflectedAt(map: EnvironmentMap, u: number, v: number, i: number, t: number, out: Float64Array) {
  const a = lowScratch, b = highScratch;
  read(map.levels[i], u, v, a);
  read(map.levels[i + 1], u, v, b);
  for (let c = 0; c < 3; c++) out[c] = a[c] + (b[c] - a[c]) * t;
}
const placeScratch = new Float64Array(2);

/** The light a surface of `roughness` reflects from direction `(x, y, z)`, into `out`. */
export function reflectedLight(map: EnvironmentMap, x: number, y: number, z: number, roughness: number, out: Float64Array) {
  panoramaPlace(x, y, z, placeScratch);
  const i = roughnessLevel(map, roughness);
  reflectedAt(map, placeScratch[0], placeScratch[1], i, roughnessShare(map, roughness, i), out);
}
