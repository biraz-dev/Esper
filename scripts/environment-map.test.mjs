import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

// Environments for the ceramic bake (src/environment-map.ts): Radiance files
// read and written, light probes unwrapped, and the prefiltered panorama a
// surface of any roughness reads its light from.
const { decodeRGBE, encodeRGBE, angularToPanorama, toPanorama, resize, meanLuminance, prefilterEnvironment, diffuseLight, reflectedLight, lobePower, findLights, lightDiffuse, ENVIRONMENT_MEAN, ENVIRONMENT_LIGHTS, ENVIRONMENT_CONES, CONE_SAMPLES } = await load('environment-map');
const { readFileSync } = await import('node:fs');

/** A panorama `width` by `height`, each texel's colour from `colour(u, v)` (texel centres, 0 to 1). */
function panorama(width, height, colour) {
  const data = new Float32Array(width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(colour((x + 0.5) / width, (y + 0.5) / height), (y * width + x) * 3);
  return { width, height, data };
}
/** A dim room with one bright window straight to the right (+x: the panorama's three quarter mark). */
const room = () => panorama(128, 64, (u, v) => Math.abs(u - 0.75) < 0.05 && Math.abs(v - 0.5) < 0.1 ? [20, 20, 20] : [0.05, 0.05, 0.05]);
const header = text => new TextEncoder().encode(text);
const join = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };

test('a Radiance file round-trips within its precision, run-length encoded or flat', () => {
  // Random light over five orders of magnitude, a black texel, and runs.
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const image = panorama(64, 32, (u, v) => u < 0.1 ? [0.5, 0.5, 0.5] : [10 ** (5 * random() - 3), 10 ** (5 * random() - 3), 10 ** (5 * random() - 3)]);
  image.data.fill(0, 3 * 40, 3 * 41);
  const file = encodeRGBE(image), back = decodeRGBE(file);
  assert.deepEqual([back.width, back.height], [64, 32]);
  for (let i = 0; i < image.data.length; i += 3) {
    // RGBE keeps 8 bits below the brightest channel's exponent.
    const peak = Math.max(image.data[i], image.data[i + 1], image.data[i + 2]);
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(back.data[i + c] - image.data[i + c]) <= peak / 128 + 1e-30, `texel ${i / 3} channel ${c}`);
  }
  assert.deepEqual([...back.data.slice(120, 123)], [0, 0, 0], 'black stays black');
  assert.ok(file.length < 64 * 32 * 4, 'the runs are run-length encoded');
  // A narrow image is written flat: four bytes a texel.
  const flat = decodeRGBE(join(header('#?RADIANCE\n# made by hand\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 2\n'), new Uint8Array([128, 64, 32, 129, 0, 0, 0, 0])));
  assert.deepEqual([...flat.data], [1, 0.5, 0.25, 0, 0, 0]);
  // Read to at most half the width: each texel the mean of a square of the file's.
  const half = decodeRGBE(file, 32);
  assert.deepEqual([half.width, half.height], [32, 16]);
  for (const [x, y] of [[0, 0], [7, 3], [31, 15]]) {
    const mean = c => [[0, 0], [1, 0], [0, 1], [1, 1]].reduce((sum, [dx, dy]) => sum + back.data[((2 * y + dy) * 64 + 2 * x + dx) * 3 + c], 0) / 4;
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(half.data[(y * 32 + x) * 3 + c] - mean(c)) <= 1e-6 * Math.max(1, mean(c)), `(${x}, ${y})`);
  }
});

test('every exponent of a Radiance file is read as the format has it: two to its power, less 136', () => {
  // A flat file with every exponent byte, 1 to 255, and none: each texel against the format's own rule.
  const width = 256, height = 2, body = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) body.set([200 - (x % 7), 3 + (x % 250), y ? 255 : 1, x], (y * width + x) * 4);
  const decoded = decodeRGBE(join(header(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`), body));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let c = 0; c < 3; c++) {
    const expected = x ? Math.fround(body[(y * width + x) * 4 + c] * 2 ** (x - 136)) : 0;
    assert.equal(decoded.data[(y * width + x) * 3 + c], expected, `exponent ${x}, channel ${c}`);
  }
  // Read smaller, each texel is the mean of its square, in the same arithmetic.
  const half = decodeRGBE(join(header(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`), body), width / 2);
  assert.equal(half.width, 128); assert.equal(half.height, 1);
  for (const x of [1, 40, 127]) {
    let sum = Math.fround(0);
    for (const [dy, dx] of [[0, 0], [0, 1], [1, 0], [1, 1]]) sum = Math.fround(sum + body[(dy * width + 2 * x + dx) * 4 + 1] * (2 ** (2 * x + dx - 136) * 0.25));
    assert.equal(half.data[x * 3 + 1], sum, `texel ${x} of the half-size reading`);
  }
});

test('anything but a whole Radiance file is refused, saying why', () => {
  const good = encodeRGBE(panorama(16, 8, () => [1, 2, 3]));
  assert.throws(() => decodeRGBE(header('P6\n16 8\n255\n')), /Not a Radiance HDR file/);
  assert.throws(() => decodeRGBE(header('#?RADIANCE\nFORMAT=32-bit_rle_xyze\n\n-Y 8 +X 16\n')), /Unsupported HDR format/);
  assert.throws(() => decodeRGBE(header('#?RADIANCE\n\n+Y 8 +X 16\n')), /orientation/);
  assert.throws(() => decodeRGBE(header('#?RADIANCE\n\n-Y 0 +X 16\n')), /size/);
  assert.throws(() => decodeRGBE(header('#?RADIANCE\n\n-Y 99999 +X 16\n')), /size/);
  assert.throws(() => decodeRGBE(good.slice(0, good.length - 5)), /ends early/);
  // A run longer than its row.
  assert.throws(() => decodeRGBE(join(header('#?RADIANCE\n\n-Y 1 +X 8\n'), new Uint8Array([2, 2, 0, 8, 128 + 9, 5]))), /damaged/);
});

test('a light probe unwraps with straight ahead at its middle and behind on its rim', () => {
  // Inside half the probe's radius: red on its right half, green on its top
  // half (dim on the others); outside it, blue.
  const probe = panorama(64, 64, (u, v) => {
    const x = 2 * u - 1, y = 1 - 2 * v;
    return Math.hypot(x, y) < 0.5 ? [x > 0 ? 1 : 0.2, y > 0 ? 1 : 0.2, 0] : [0, 0, 1];
  });
  const unwrapped = angularToPanorama(probe, 128);
  assert.deepEqual([unwrapped.width, unwrapped.height], [128, 64]);
  // The texel looking `longitude` to the right of ahead and `latitude` up (degrees).
  const look = (longitude, latitude) => {
    const x = Math.floor((0.5 + longitude / 360) * 128), y = Math.floor((0.5 - latitude / 180) * 64), i = (y * 128 + x) * 3;
    return [...unwrapped.data.slice(i, i + 3)].map(c => Math.round(c * 10) / 10);
  };
  assert.deepEqual(look(60, 10), [1, 1, 0], 'right and up');
  assert.deepEqual(look(-60, -10), [0.2, 0.2, 0], 'left and down');
  assert.deepEqual(look(150, 0), [0, 0, 1], 'behind and to the right: its rim');
  assert.deepEqual(look(-178, 0), [0, 0, 1], 'behind');
  // A square file is a probe; a two to one one a panorama already; anything else neither.
  assert.equal(toPanorama(probe).width, 1024);
  const wide = panorama(64, 32, () => [1, 1, 1]);
  assert.equal(toPanorama(wide), wide);
  assert.throws(() => toPanorama(panorama(96, 32, () => [1, 1, 1])), /twice as wide as high/);
});

test('a panorama made smaller averages its light, made larger keeps it', () => {
  const small = resize({ width: 4, height: 2, data: Float32Array.from([1, 2, 3, 4, 5, 6, 7, 8].flatMap(v => [v, v, v])) }, 2);
  assert.deepEqual([...small.data], [3.5, 3.5, 3.5, 5.5, 5.5, 5.5]);
  const large = resize(panorama(8, 4, () => [3, 2, 1]), 32);
  assert.deepEqual([large.width, large.height], [32, 16]);
  for (let i = 0; i < large.data.length; i += 3) assert.deepEqual([...large.data.slice(i, i + 3)], [3, 2, 1]);
  // The mean is by solid angle: a bright band at the horizon outweighs bright rows at the poles.
  const band = rows => panorama(64, 32, (u, v) => rows.includes(Math.floor(v * 32)) ? [1, 1, 1] : [0, 0, 0]);
  assert.ok(meanLuminance(band([15, 16])) > 10 * meanLuminance(band([0, 31])));
  assert.ok(Math.abs(meanLuminance(panorama(64, 32, () => [1, 1, 1])) - 1) < 1e-9);
});

test('an even light reads the same from every side and roughness, brought to the standard exposure', () => {
  const map = prefilterEnvironment(panorama(64, 32, () => [1, 0.5, 0.25]));
  const scale = ENVIRONMENT_MEAN / (0.2126 + 0.7152 * 0.5 + 0.0722 * 0.25), out = new Float64Array(3);
  assert.deepEqual(map.roughness, [0, 0.25, 0.33, 0.4, 0.5, 0.6, 0.7, 0.8, 1]);
  assert.equal(map.levels[0].width, 512);
  for (const [x, y, z] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1], [0.6, 0, 0.8]]) {
    diffuseLight(map, x, y, z, out);
    assert.ok(out.every((c, i) => Math.abs(c - [1, 0.5, 0.25][i] * scale) < 2e-3), `diffuse toward (${x}, ${y}, ${z}): ${[...out].map(c => c.toFixed(4))}`);
    for (const roughness of [0, 0.3, 0.7, 1]) {
      reflectedLight(map, x, y, z, roughness, out);
      assert.ok(out.every((c, i) => Math.abs(c - [1, 0.5, 0.25][i] * scale) < 1e-4), `reflected toward (${x}, ${y}, ${z}) at ${roughness}`);
    }
  }
  // A photograph's exposure is arbitrary: any brightness of the same room is brought to the same light.
  const dim = prefilterEnvironment(panorama(64, 32, () => [0.01, 0.005, 0.0025]));
  reflectedLight(dim, 0, 0, -1, 0, out);
  assert.ok(Math.abs(out[0] - scale) < 1e-4);
});

test('a window to the right is seen to the right, sharply by a mirror and broadly by a rough surface', () => {
  const map = prefilterEnvironment(room()), out = new Float64Array(3);
  const reflected = (x, y, z, roughness) => { reflectedLight(map, x, y, z, roughness, out); return out[0]; };
  const diffuse = (x, y, z) => { diffuseLight(map, x, y, z, out); return out[0]; };
  assert.ok(reflected(1, 0, 0, 0) > 5 && reflected(-1, 0, 0, 0) < 0.1, 'a mirror sees it to the right only');
  assert.ok(reflected(0, 0, -1, 0) < 0.1 && reflected(0, 1, 0, 0) < 0.1, 'not ahead, not above');
  // Rougher: dimmer looking straight at it, brighter looking beside it.
  const beside = [Math.cos(Math.PI / 5), 0, -Math.sin(Math.PI / 5)];
  assert.ok(reflected(1, 0, 0, 1) < reflected(1, 0, 0, 0) / 2);
  assert.ok(reflected(...beside, 0.8) > 5 * reflected(...beside, 0));
  // No seams where one level hands over to the next.
  for (const roughness of map.roughness.slice(1, -1)) {
    const below = reflected(...beside, roughness - 1e-7), above = reflected(...beside, roughness + 1e-7);
    assert.ok(Math.abs(below - above) < 1e-4 * Math.max(1, below), `at ${roughness}`);
  }
  assert.ok(diffuse(1, 0, 0) > 5 * diffuse(-1, 0, 0), 'a matte surface facing it is lit');
  // A sky: brighter above than below.
  const sky = prefilterEnvironment(panorama(64, 32, (u, v) => v < 0.5 ? [1, 1, 1] : [0.1, 0.1, 0.1]));
  diffuseLight(sky, 0, 1, 0, out); const up = out[0];
  diffuseLight(sky, 0, -1, 0, out);
  assert.ok(up > 3 * out[0]);
});

// GGX's distribution of normals at half its height: twice its half angle
// (found by halving, independently of lobePower's closed form).
function ggxHalfHeight(roughness) {
  const a2 = roughness ** 4, D = c => 1 / (c * c * (a2 - 1) + 1) ** 2;
  let low = 0, high = Math.PI / 2;
  for (let k = 0; k < 60; k++) { const mid = (low + high) / 2; if (D(Math.cos(mid)) > D(1) / 2) low = mid; else high = mid; }
  return 2 * low;
}

test('a rough surface blurs a lamp in its environment as widely as it spreads a light\'s highlight', () => {
  // The lobe's power: as wide at half its height as GGX's, and narrower as the surface is smoother.
  for (const roughness of [0.1, 0.25, 0.4, 0.6, 0.8]) {
    const power = lobePower(roughness), width = Math.acos(0.5 ** (1 / power));
    assert.ok(Math.abs(width - ggxHalfHeight(roughness)) < 1e-6, `at ${roughness}: ${width} against ${ggxHalfHeight(roughness)}`);
  }
  assert.ok(lobePower(0.25) > lobePower(0.4) && lobePower(0.4) > lobePower(0.6));
  assert.equal(lobePower(1), 0, 'the roughest: as broad as the hemisphere');
  // Measured: a lamp four degrees across, its reflection's width at half height, at roughness between the levels too.
  const map = prefilterEnvironment(panorama(512, 256, (u, v) => Math.hypot((u - 0.75) * 360, (0.5 - v) * 180) < 2 ? [50, 50, 50] : [0.02, 0.02, 0.02]));
  const out = new Float64Array(3);
  for (let roughness = 0.3; roughness < 0.81; roughness += 0.05) {
    const read = degrees => { const a = degrees * Math.PI / 180; reflectedLight(map, Math.cos(a), 0, -Math.sin(a), roughness, out); return out[0]; };
    const floor = read(170), top = read(0) - floor;
    let half = 0;
    while (half < 120 && read(half) - floor >= top / 2) half += 0.1;
    const expected = ggxHalfHeight(roughness) * 180 / Math.PI;
    assert.ok(Math.abs(half - expected) < 0.15 * expected + 0.8, `at ${roughness.toFixed(2)}: ${half.toFixed(1)} degrees against GGX's ${expected.toFixed(1)}`);
  }
});

// Looking `longitude` degrees to the right of ahead and `latitude` up: the direction (as a panorama is laid out).
test('a lamp near the zenith is blurred as one at the horizon is: across the pole too, each texel once', () => {
  // A dim room with one round lamp 14 degrees across: the same lamp, read 25 degrees from it, once over the
  // pole and once along the equator.
  const at = (latitude, longitude) => { const a = latitude * Math.PI / 180, b = longitude * Math.PI / 180; return [Math.cos(a) * Math.sin(b), Math.sin(a), -Math.cos(a) * Math.cos(b)]; };
  const lit = lamp => panorama(512, 256, (u, v) => {
    const longitude = (u - 0.5) * 2 * Math.PI, latitude = (0.5 - v) * Math.PI, c = Math.cos(latitude);
    return c * Math.sin(longitude) * lamp[0] + Math.sin(latitude) * lamp[1] - c * Math.cos(longitude) * lamp[2] > Math.cos(7 * Math.PI / 180) ? [60, 60, 60] : [0.05, 0.05, 0.05];
  });
  const high = prefilterEnvironment(lit(at(70, 180))), level = prefilterEnvironment(lit(at(0, 0))), out = new Float64Array(3);
  for (const roughness of [0.4, 0.5, 0.6, 0.7]) {
    reflectedLight(high, ...at(85, 0), roughness, out); const overPole = out[1];
    reflectedLight(level, ...at(0, 25), roughness, out); const alongEquator = out[1];
    assert.ok(Math.abs(overPole / alongEquator - 1) < 0.2, `roughness ${roughness}: ${overPole.toFixed(3)} over the pole, ${alongEquator.toFixed(3)} along the equator`);
  }
  // An even room stays even to the poles at every roughness (no row's texels counted twice).
  const even = prefilterEnvironment(panorama(256, 128, (u, v) => v < 0.5 ? [1, 1, 1] : [1, 1, 1]));
  for (const level of even.levels) for (let i = 0; i < level.data.length; i++) assert.ok(Math.abs(level.data[i] - even.levels[0].data[0]) < 1e-4);
  // A lamp straight overhead reads the same from every side at a given height.
  const overhead = prefilterEnvironment(lit(at(90, 0)));
  for (const roughness of [0.3, 0.5, 0.8]) {
    const round = [0, 77, 154, 231, 308].map(longitude => { reflectedLight(overhead, ...at(60, longitude), roughness, out); return out[1]; });
    assert.ok(Math.max(...round) / Math.min(...round) < 1.08, `roughness ${roughness}, round the lamp: ${round.map(v => v.toFixed(3))}`);
  }
});

const toward = (longitude, latitude) => { const a = longitude * Math.PI / 180, b = latitude * Math.PI / 180; return [Math.cos(b) * Math.sin(a), Math.sin(b), -Math.cos(b) * Math.cos(a)]; };
const apart = (a, b) => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * 180 / Math.PI;
// A room of `dim` light with lamps in it: each a disc `radius` degrees in radius, of `power` (and a tint).
const lamps = (list, dim = 0.05, width = 128) => panorama(width, width / 2, (u, v) => {
  const d = toward((u - 0.5) * 360, (0.5 - v) * 180);
  for (const lamp of list) if (apart(d, toward(lamp.longitude, lamp.latitude)) < lamp.radius) return (lamp.tint ?? [1, 1, 1]).map(c => c * lamp.power);
  return [dim, dim, dim];
});
const degrees = radians => radians * 180 / Math.PI;

test('a room\'s lights are found: where each is, how wide, and its share of the light', () => {
  // One lamp: its light over all the room's is 20 Ω / (20 Ω + 0.05 (4π - Ω)), Ω its disc's solid angle.
  const one = findLights(lamps([{ longitude: 40, latitude: 30, radius: 12, power: 20 }]));
  assert.equal(one.length, 1);
  const solid = 2 * Math.PI * (1 - Math.cos(12 * Math.PI / 180)), share = 20 * solid / (20 * solid + 0.05 * (4 * Math.PI - solid));
  assert.equal(one[0].casts, 1, 'a lamp that stands out: its shadows take all of its light');
  assert.ok(apart(one[0].direction, toward(40, 30)) < 2, `toward it: ${apart(one[0].direction, toward(40, 30)).toFixed(1)} degrees off`);
  assert.ok(Math.abs(degrees(one[0].radius) - 12) < 2.5, `as wide: ${degrees(one[0].radius).toFixed(1)} degrees`);
  assert.ok(one[0].reach >= one[0].radius - 1e-9 && degrees(one[0].reach) < 16, `none of it farther than ${degrees(one[0].reach).toFixed(1)} degrees`);
  assert.ok(Math.abs(one[0].share - share) < 0.03, `its share ${one[0].share.toFixed(3)} of ${share.toFixed(3)}`);
  // A photograph's exposure does not matter.
  const brighter = lamps([{ longitude: 40, latitude: 30, radius: 12, power: 2000 }], 5), again = findLights(brighter);
  assert.ok(Math.abs(again[0].share - one[0].share) < 1e-5 && apart(again[0].direction, one[0].direction) < 1e-3, 'the same light (to a panorama\'s single precision)');
  // A window, a warm softbox and a small lamp: the brightest first, each in its colour.
  const three = findLights(lamps([{ longitude: 70, latitude: 2, radius: 16, power: 6, tint: [0.8, 0.9, 1] }, { longitude: -120, latitude: 40, radius: 14, power: 3, tint: [1, 0.8, 0.6] }, { longitude: 150, latitude: -20, radius: 4, power: 20 }]));
  assert.equal(three.length, 3);
  assert.ok(three[0].share > three[1].share && three[1].share > three[2].share);
  assert.ok(apart(three[0].direction, toward(70, 2)) < 2 && apart(three[1].direction, toward(-120, 40)) < 2 && apart(three[2].direction, toward(150, -20)) < 2);
  assert.ok(three[0].color[2] > three[0].color[0] * 1.15 && three[1].color[0] > three[1].color[2] * 1.4, 'the window is cool, the softbox warm');
  assert.ok(degrees(three[2].radius) < 6, 'a small lamp is small');
  // Behind, across the panorama's seam, and overhead, over its pole: one light each.
  for (const [longitude, latitude] of [[180, 10], [0, 90], [30, -90]]) {
    const found = findLights(lamps([{ longitude, latitude, radius: 15, power: 10 }]));
    assert.equal(found.length, 1, `at ${longitude}, ${latitude}`);
    assert.ok(apart(found[0].direction, toward(longitude, latitude)) < 2.5 && Math.abs(degrees(found[0].radius) - 15) < 3, `at ${longitude}, ${latitude}: ${degrees(found[0].radius).toFixed(1)} degrees wide`);
  }
  // An even room has none; nor has one whose lamp holds little of its light.
  assert.deepEqual(findLights(panorama(64, 32, () => [1, 1, 1])), []);
  assert.deepEqual(findLights(lamps([{ longitude: 0, latitude: 0, radius: 3, power: 2 }], 1)), []);
  assert.deepEqual(findLights(panorama(64, 32, () => [0, 0, 0])), []);
  // A sky over a darker ground is one broad light from above. It barely stands out from the rest (1.67
  // times the mean): its shadows take a little of its light, less as the ground lightens, and none as it
  // stops being a light at all: nothing jumps there.
  const over = ground => findLights(panorama(128, 64, (u, v) => v < 0.5 ? [1, 1, 1] : [ground, ground, ground]));
  const sky = over(0.2);
  assert.equal(sky.length, 1);
  assert.ok(apart(sky[0].direction, [0, 1, 0]) < 1 && Math.abs(degrees(sky[0].radius) - 90) < 3 && Math.abs(sky[0].share - 1 / 1.2) < 0.01);
  assert.ok(Math.abs(sky[0].casts - (2 / 1.2 - 1.5) / 1.5) < 0.01, `casting ${sky[0].casts}`);
  assert.equal(sky[0].cones.length, 6, 'cast as discs side by side');
  assert.ok(Math.abs(sky[0].cones.reduce((sum, cone) => sum + cone.part, 0) - 1) < 1e-9 && sky[0].cones.every(cone => cone.direction[1] > 0.2 && degrees(cone.radius) < 50 && degrees(cone.radius) > 20));
  for (const [a, one] of sky[0].cones.entries()) for (const other of sky[0].cones.slice(a + 1)) assert.ok(apart(one.direction, other.direction) > 40, `apart: ${apart(one.direction, other.direction).toFixed(0)} degrees`);
  const whole = sky[0].cones.reduce((sum, cone) => sum.map((v, k) => v + cone.part * cone.direction[k]), [0, 0, 0]);
  assert.ok(apart(whole.map(v => v / Math.hypot(...whole)), sky[0].direction) < 5, 'about the light\'s own middle on the whole');
  // (Whatever the picture's exposure, down to nothing.)
  const faint = findLights(panorama(128, 64, (u, v) => v < 0.5 ? [1e-15, 1e-15, 1e-15] : [0.2e-15, 0.2e-15, 0.2e-15]));
  assert.ok(faint.length === 1 && faint[0].cones.length === 6 && Math.abs(faint[0].cones.reduce((sum, cone) => sum + cone.part, 0) - 1) < 1e-9);
  assert.ok(over(0.3)[0].casts < over(0.2)[0].casts && over(0.32)[0].casts < 0.02 && over(0.32)[0].share > 0.7);
  assert.deepEqual(over(0.34), []);
  assert.ok(lightDiffuse(over(0.32)[0], 0, 1, 0) < 0.06 * lightDiffuse(over(0)[0], 0, 1, 0), 'and so its part of a surface\'s light, for shadows');
  // A sun in that sky is found as itself however much of the light it holds.
  const sunny = power => findLights(panorama(128, 64, (u, v) => apart(toward((u - 0.5) * 360, (0.5 - v) * 180), toward(30, 40)) < 4 ? [power, power, power] : v < 0.5 ? [1, 1, 1] : [0.33, 0.33, 0.33]));
  for (const power of [60, 100, 400]) {
    const [sun, ...others] = sunny(power);
    assert.ok(apart(sun.direction, toward(30, 40)) < 3 && degrees(sun.radius) < 8 && others.length === 0, `a sun of ${power}: ${apart(sun.direction, toward(30, 40)).toFixed(1)} degrees off, ${degrees(sun.radius).toFixed(1)} wide`);
  }
  assert.ok(sunny(100)[0].share > sunny(60)[0].share && sunny(60)[0].casts === 1);
  // Over a darker ground the sky is itself a light: the sun is still found as itself, the sky beside it,
  // and neither takes the other's width or how much its shadows take.
  const bright = power => findLights(panorama(128, 64, (u, v) => apart(toward((u - 0.5) * 360, (0.5 - v) * 180), toward(30, 40)) < 4 ? [power, power, power] : v < 0.5 ? [1, 1, 1] : [0.1, 0.1, 0.1]));
  for (const power of [60, 100, 400]) {
    const found = bright(power), sun = found.find(light => apart(light.direction, toward(30, 40)) < 3);
    assert.ok(sun && degrees(sun.radius) < 8 && sun.casts === 1 && sun.cones.length === 1, `a sun of ${power} in a bright sky: ${found.map(light => `${(light.share * 100).toFixed(0)}% ${degrees(light.radius).toFixed(0)} wide, casting ${light.casts.toFixed(2)}`)}`);
    const rest = found.filter(light => light !== sun);
    assert.ok(rest.length <= 1 && rest.every(light => light.direction[1] > 0.9 && degrees(light.radius) > 60 && light.casts < 0.5), 'the sky, broad and pale, if it is a light at all');
  }
  // Two lamps on one pale wall: two lights, each small and casting in full, not one aimed between them.
  const pair = findLights(panorama(128, 64, (u, v) => {
    const d = toward((u - 0.5) * 360, (0.5 - v) * 180);
    return apart(d, toward(-25, 10)) < 4 || apart(d, toward(25, 10)) < 4 ? [60, 60, 60] : apart(d, toward(0, 10)) < 50 ? [1, 1, 1] : [0.05, 0.05, 0.05];
  }));
  const lampsFound = pair.filter(found => degrees(found.radius) < 8);
  assert.equal(lampsFound.length, 2, `two lamps: ${pair.map(found => `${(found.share * 100).toFixed(0)}% ${degrees(found.radius).toFixed(0)} wide`)}`);
  assert.ok(lampsFound.every(found => found.casts === 1 && Math.min(apart(found.direction, toward(-25, 10)), apart(found.direction, toward(25, 10))) < 3));
  assert.ok(apart(lampsFound[0].direction, lampsFound[1].direction) > 40);
  // A softbox is one light, however its brightness falls off towards its edge.
  const softbox = findLights(panorama(128, 64, (u, v) => { const off = apart(toward((u - 0.5) * 360, (0.5 - v) * 180), toward(-60, 20)); return off < 25 ? [12 - 0.3 * off, 12 - 0.3 * off, 12 - 0.3 * off] : [0.05, 0.05, 0.05]; }));
  assert.ok(softbox.length === 1 && Math.abs(degrees(softbox[0].radius) - 25) < 6, `a softbox: ${softbox.map(light => degrees(light.radius).toFixed(0))}`);
  // A band of light all round has no one direction, and is a light all the same: all round, as discs.
  const band = findLights(panorama(128, 64, (u, v) => Math.abs(v - 0.5) < 15 / 180 ? [5, 5, 5] : [0.05, 0.05, 0.05]));
  assert.equal(band.length, 1);
  assert.ok(band[0].share > 0.9 && degrees(band[0].radius) > 170 && band[0].direction.every(Number.isFinite) && Math.abs(Math.hypot(...band[0].direction) - 1) < 1e-6);
  assert.ok(band[0].cones.length === 6 && Math.abs(band[0].cones.reduce((sum, cone) => sum + cone.part, 0) - 1) < 1e-9 && band[0].cones.every(cone => Math.abs(cone.direction[1]) < 0.2 && Math.abs(Math.hypot(...cone.direction) - 1) < 1e-6));
  // It lights every side: a surface facing straight away from the direction it happens to be given, too.
  const [bx, by, bz] = band[0].direction, round = [[1, 0, 0], [0, 0, 1], [-0.7, 0, 0.7], [-bx, -by, -bz], [bx, by, bz], [0, 0, -1], [-1, 0, 0]].map(n => lightDiffuse(band[0], ...n));
  assert.ok(Math.min(...round) > 0.8 * Math.max(...round), `lighting every side alike: ${round.map(v => v.toFixed(3))}`);
  // (A band a little uneven, as one read from a picture whose size is no whole multiple: the same.)
  const uneven = findLights(panorama(128, 64, (u, v) => Math.abs(v - 0.5) < 15 / 180 ? [5 + 1e-6 * Math.sin(40 * u), 5, 5] : [0.05, 0.05, 0.05]))[0];
  const all = [[1, 0, 0], [0, 0, 1], [-1, 0, 0], [0, 0, -1], [0.7, 0, -0.7], [-uneven.direction[0], -uneven.direction[1], -uneven.direction[2]]].map(n => lightDiffuse(uneven, ...n));
  assert.ok(Math.min(...all) > 0.8 * Math.max(...all), `and one a little uneven: ${all.map(v => v.toFixed(3))}`);
  // A lamp's window is as it was: none of its light on a surface it lies wholly behind.
  const [small] = findLights(lamps([{ longitude: 40, latitude: 30, radius: 12, power: 20 }]));
  assert.equal(lightDiffuse(small, ...toward(-140, -30)), 0); assert.equal(lightDiffuse(small, ...toward(-60, -20)), 0);
  // The brightest few are kept, and fewer when asked.
  const five = lamps([0, 1, 2, 3, 4].map(k => ({ longitude: -150 + 70 * k, latitude: 10, radius: 10, power: 4 + k })));
  assert.equal(findLights(five).length, ENVIRONMENT_LIGHTS);
  assert.ok(apart(findLights(five)[0].direction, toward(130, 10)) < 2, 'the strongest first');
  assert.equal(findLights(five, 1).length, 1);
});

test('a room light\'s share of a surface\'s light: as its light falls on it, none from behind, never more than the room gives', () => {
  // Against the integral of the lamp's light over the surface's hemisphere.
  for (const lamp of [{ longitude: 40, latitude: 30, radius: 12, power: 20 }, { longitude: -60, latitude: 50, radius: 45, power: 3 }]) {
    const room = lamps([lamp], 0), [light] = findLights(room), solid = (Math.PI / 64) * (2 * Math.PI / 128);
    const integral = normal => {
      let sum = 0;
      for (let y = 0; y < 64; y++) for (let x = 0; x < 128; x++) {
        const d = toward(((x + 0.5) / 128 - 0.5) * 360, (0.5 - (y + 0.5) / 64) * 180);
        sum += room.data[(y * 128 + x) * 3] * Math.max(0, d[0] * normal[0] + d[1] * normal[1] + d[2] * normal[2]) * Math.cos((0.5 - (y + 0.5) / 64) * Math.PI) * solid;
      }
      return sum / Math.PI;
    };
    assert.equal(light.casts, 1);
    const facing = integral(light.direction);
    // Normals turned from the light by an angle, about an axis across it.
    const across = [light.direction[2], 0, -light.direction[0]].map((v, _, a) => v / Math.hypot(...a));
    for (const turn of [0, 30, 60, 85, 110, 140, 180]) {
      const a = turn * Math.PI / 180, normal = light.direction.map((v, i) => v * Math.cos(a) + across[i] * Math.sin(a));
      const got = lightDiffuse(light, ...normal), exact = integral(normal);
      assert.ok(Math.abs(got - exact) < 0.07 * facing, `a lamp ${lamp.radius} degrees wide, the surface turned ${turn}: ${got.toFixed(4)} against ${exact.toFixed(4)} (facing it ${facing.toFixed(4)})`);
      if (turn > 90 + degrees(light.reach) + 1) assert.equal(got, 0, 'none where the lamp is wholly behind the surface');
    }
  }
  // A bundled room: its softboxes found where they are, and together never more than the room's own light.
  const map = prefilterEnvironment(decodeRGBE(new Uint8Array(readFileSync(new URL('../src/public/environments/studio.hdr', import.meta.url)))));
  assert.equal(map.lights.length, 3);
  assert.ok(apart(map.lights[0].direction, toward(36, 24)) < 5 && map.lights[0].share > 0.2 && map.lights[0].share < 0.4, 'the large softbox, front right');
  const out = new Float64Array(3);
  for (let k = 0; k < 200; k++) {
    // (Normals over the sphere, a spiral.)
    const y = 1 - 2 * (k + 0.5) / 200, r = Math.sqrt(1 - y * y), a = k * 2.399963, normal = [r * Math.cos(a), y, r * Math.sin(a)];
    diffuseLight(map, ...normal, out);
    const all = 0.2126 * out[0] + 0.7152 * out[1] + 0.0722 * out[2], lights = map.lights.reduce((sum, light) => sum + lightDiffuse(light, ...normal), 0);
    assert.ok(lights <= all + 0.03, `facing (${normal.map(v => v.toFixed(2))}): its lights ${lights.toFixed(3)} of ${all.toFixed(3)}`);
  }
  // The simple panoramas of the other tests carry their lights too.
  assert.equal(prefilterEnvironment(lamps([{ longitude: 40, latitude: 30, radius: 12, power: 20 }])).lights.length, 1);
});

test('lights that all but touch are one; a clipped picture\'s light is its palest surface; the bundled rooms\' lights', () => {
  // A window with a glazing bar a texel wide down its middle: one window, wherever the bar falls on the grid.
  const window = shift => panorama(128, 64, (u, v) => {
    const d = toward((u - 0.5) * 360, (0.5 - v) * 180), longitude = (u - 0.5) * 360;
    if (apart(d, toward(60, 5)) < 16 && Math.abs(longitude - 60 - shift) > 1.5) return [8, 8, 8];
    return [0.1, 0.1, 0.1];
  });
  for (const shift of [0, 0.7, 1.4, 2.1]) {
    const found = findLights(window(shift));
    assert.equal(found.length, 1, `the bar ${shift} degrees along: ${found.map(light => (light.share * 100).toFixed(0))}`);
    assert.ok(apart(found[0].direction, toward(60, 5)) < 3);
  }
  // Two lamps well apart stay two.
  assert.equal(findLights(lamps([{ longitude: 20, latitude: 10, radius: 8, power: 20 }, { longitude: 60, latitude: 10, radius: 8, power: 20 }])).length, 2);

  // An ordinary picture of a room: its lamp clipped to white, no brighter than its pale wall. The wall is
  // then the light, for the surfaces the picture lights and so for their shadows; photographed as light
  // (the lamp far brighter than white), the lamp is.
  const room = (lamp, wall) => prefilterEnvironment(panorama(512, 256, (u, v) => {
    const d = toward((u - 0.5) * 360, (0.5 - v) * 180);
    if (apart(d, toward(-50, 35)) < 6) return [lamp, lamp, lamp];
    if (apart(d, toward(120, -10)) < 50) return [wall, wall, wall];
    return [0.12, 0.12, 0.12];
  })).lights;
  assert.ok(apart(room(1, 0.7)[0].direction, toward(120, -10)) < 4, 'clipped: the pale wall');
  assert.ok(apart(room(60, 0.7)[0].direction, toward(-50, 35)) < 4 && room(60, 0.7)[0].share > 0.4, 'as light: the lamp');

  // The bundled rooms (so a change to the finder is noticed): each light's side and share.
  const bundled = name => prefilterEnvironment(decodeRGBE(new Uint8Array(readFileSync(new URL(`../src/public/environments/${name}.hdr`, import.meta.url))))).lights;
  // (Towards longitude and latitude; its share of the light; how much of it its shadows take; its discs.)
  const expected = {
    studio: [[36, 24, 0.30, 1, 1], [146, 25, 0.10, 1, 1], [-148, 13, 0.07, 1, 1]],
    gallery: [[70, 2, 0.30, 1, 1], [-15, 46, 0.125, 0.76, 3], [34, 1, 0.06, 1, 1]],
    overcast: [[-33, 64, 0.68, 0.39, 6]],
  };
  for (const [name, lights] of Object.entries(expected)) {
    const found = bundled(name);
    assert.equal(found.length, lights.length, name);
    lights.forEach(([longitude, latitude, share, casts, cones], k) => {
      assert.ok(apart(found[k].direction, toward(longitude, latitude)) < 4 && Math.abs(found[k].share - share) < 0.03, `${name}'s light ${k}: ${(found[k].share * 100).toFixed(0)}%, ${apart(found[k].direction, toward(longitude, latitude)).toFixed(1)} degrees off`);
      assert.ok(Math.abs(found[k].casts - casts) < 0.06, `${name}'s light ${k} casts ${found[k].casts.toFixed(2)}`);
      assert.equal(found[k].cones.length, cones, `${name}'s light ${k} as discs`);
      assert.ok(Math.abs(found[k].cones.reduce((sum, cone) => sum + cone.part, 0) - 1) < 1e-9);
    });
    assert.ok(found.reduce((sum, light) => sum + light.cones.length, 0) <= ENVIRONMENT_CONES);
  }
});

test('a picture with nothing brighter than white is known as clipped; a light probe\'s small light keeps its share wherever it falls', () => {
  const room = (lamp, wall) => prefilterEnvironment(panorama(512, 256, (u, v) => {
    const d = toward((u - 0.5) * 360, (0.5 - v) * 180);
    return apart(d, toward(-50, 35)) < 6 ? [lamp, lamp, lamp] : apart(d, toward(120, -10)) < 50 ? [wall, wall, wall] : [0.12, 0.12, 0.12];
  }));
  assert.equal(room(1, 0.7).clipped, true, 'an ordinary picture, its lamp at white');
  assert.equal(room(60, 0.7).clipped, false, 'photographed as light');
  assert.equal(room(0.6, 0.3).clipped, false, 'a dim picture, nothing at white');
  // An angular probe 1500 pixels across (as the well-known ones are) with a lamp one pixel wide: found, with
  // about the same share, wherever it falls among the panorama's texels (each the mean of nine readings: one
  // reading a texel misses such a lamp at most places).
  const probe = (cx, cy) => {
    const size = 1500, data = new Float32Array(size * size * 3).fill(0.2);
    data.fill(36000, (cy * size + cx) * 3, (cy * size + cx) * 3 + 3);
    return findLights(resize(resize(angularToPanorama({ width: size, height: size, data }), 512), 128));
  };
  const shares = [[750, 750], [751, 750], [850, 725], [851, 726], [853, 723], [900, 600], [901, 601]].map(([x, y]) => probe(x, y)[0]?.share ?? 0);
  const low = Math.min(...shares), high = Math.max(...shares);
  assert.ok(low > 0.1 && high < 0.5 && high / low < 1.5, `a small lamp's share by where it falls: ${shares.map(share => share.toFixed(2))}`);
});

test('each disc of a light has directions over its part of it, by its light: what a still view\'s shadows are refined over', () => {
  assert.equal(CONE_SAMPLES, 16);
  const unit = (samples, k) => [samples[k * 3], samples[k * 3 + 1], samples[k * 3 + 2]];
  // A lamp: sixteen unit directions within it, spread across it (not all at its middle), their mean its middle.
  const [lamp] = findLights(lamps([{ longitude: 40, latitude: 30, radius: 14, power: 20 }]));
  assert.equal(lamp.cones.length, 1);
  const { samples } = lamp.cones[0];
  assert.equal(samples.length, CONE_SAMPLES * 3);
  const mean = [0, 0, 0], off = [];
  for (let k = 0; k < CONE_SAMPLES; k++) {
    const d = unit(samples, k);
    assert.ok(Math.abs(Math.hypot(...d) - 1) < 1e-6);
    off.push(apart(d, toward(40, 30))); d.forEach((v, a) => { mean[a] += v / CONE_SAMPLES; });
  }
  assert.ok(Math.max(...off) < 16 && Math.max(...off) > 7, `across the lamp: ${off.map(v => v.toFixed(0))}`);
  assert.ok(apart(mean.map(v => v / Math.hypot(...mean)), toward(40, 30)) < 4, 'about its middle on the whole');
  assert.ok(new Set(Array.from({ length: CONE_SAMPLES }, (_, k) => unit(samples, k).map(v => v.toFixed(3)).join())).size >= 12, 'different directions');
  // The first few already stand for the whole: their mean is near the middle too.
  const early = [0, 0, 0];
  for (let k = 0; k < 4; k++) unit(samples, k).forEach((v, a) => { early[a] += v; });
  assert.ok(apart(early.map(v => v / Math.hypot(...early)), toward(40, 30)) < 8, `the first four: ${apart(early.map(v => v / Math.hypot(...early)), toward(40, 30)).toFixed(1)} degrees off`);
  // A lamp brighter on one side: more of its directions there.
  const [lopsided] = findLights(panorama(128, 64, (u, v) => { const d = toward((u - 0.5) * 360, (0.5 - v) * 180); return apart(d, toward(0, 20)) < 16 ? (u > 0.5 ? [40, 40, 40] : [8, 8, 8]) : [0.05, 0.05, 0.05]; }));
  let right = 0;
  for (let k = 0; k < CONE_SAMPLES; k++) if (unit(lopsided.cones[0].samples, k)[0] > 0) right++;
  assert.ok(right >= 11 && right <= 15, `${right} of 16 on its brighter side`);
  // A sky as several discs: each disc's directions lie in its own part: in the sky, and about as near its
  // middle as any other disc's (its part is the texels nearest it).
  const [sky] = findLights(panorama(128, 64, (u, v) => v < 0.5 ? [1, 1, 1] : [0.05, 0.05, 0.05]));
  assert.equal(sky.cones.length, 6);
  for (const [c, cone] of sky.cones.entries()) for (let k = 0; k < CONE_SAMPLES; k++) {
    const d = unit(cone.samples, k), own = apart(d, cone.direction);
    assert.ok(d[1] > -0.05 && sky.cones.every(other => apart(d, other.direction) >= own - 8), `disc ${c}, direction ${k}: ${own.toFixed(0)} degrees from its own middle`);
  }
  // The same each time (the shadows must not shimmer from load to load).
  assert.deepEqual(findLights(lamps([{ longitude: 40, latitude: 30, radius: 14, power: 20 }]))[0].cones[0].samples, samples);
});
