import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// Ceramic surfaces (src/ceramic.ts): settings, the baked lit-sphere picture
// a ceramic is shown with, and the library sharing one picture per look
// (src/ceramic-materials.ts).
const { CERAMIC_PRESETS, DEFAULT_CERAMIC, DEFAULT_STUDIO, MATCAP_STAND_INS, parseCeramic, ceramicKey, bakeCeramic, ceramicBase, shadowFloor, enlarge, roughnessOf, studioLight, warmthColor,
  shadowShares, shadowDarkening, shadowLeft, roomLights, roomCones, sharesNormal, sharesPlace, SHADOW_RATIO_MAX, ROOM_CASTERS, studioFrame, sameStudio } = await load('ceramic');
const { prefilterEnvironment, decodeRGBE } = await load('environment-map');
const { readFileSync } = await import('node:fs');
const { keyLightFrom } = await load('light');

// A 2D canvas, enough of one for the library.
function fakeCanvas(width = 256, height = width) {
  let pixels = new Uint8ClampedArray(width * height * 4);
  return {
    width, height, get pixels() { return pixels; },
    getContext: () => ({
      getImageData: (x, y, w, h) => ({ data: pixels.slice(), width: w, height: h }),
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
      putImageData: image => { pixels = image.data.slice(); },
    }),
  };
}
globalThis.document ??= { createElement: () => fakeCanvas() };
const { createCeramicLibrary, ceramicOf, CERAMIC_SIZE } = await load('ceramic-materials');

const preset = id => CERAMIC_PRESETS.find(entry => entry.id === id);
const near = (a, b, tolerance, message) => assert.ok(Math.abs(a - b) <= tolerance, `${message}: ${a} against ${b}`);
// shadowShares' ratio alone (each normal's fourth value): the rest of the light over the key's.
const shadowRatio = (studio, side) => shadowShares(studio, true, side).filter((_, i) => i % 4 === 3);
// A view normal's texel in a shares map `side` across (x, y given, z in front), and a unit normal from its x and y.
const front = ([x, y]) => [x, y, Math.sqrt(Math.max(0, 1 - x * x - y * y))];
const texel = (normal, side) => { const [u, v] = sharesPlace(normal); return Math.min(side - 1, Math.floor(v * side)) * side + Math.min(side - 1, Math.floor(u * side)); };
// Luminance (0 to 255) of each pixel inside the ball.
function lights(data, size) {
  const out = [];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const nx = 2 * (x + 0.5) / size - 1, ny = 1 - 2 * (y + 0.5) / size;
    if (nx * nx + ny * ny > 0.9) continue;
    const i = (y * size + x) * 4;
    out.push({ i, lum: 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2] });
  }
  return out;
}
const brightest = (data, size) => lights(data, size).reduce((a, b) => b.lum > a.lum ? b : a);
const median = (data, size) => { const all = lights(data, size).map(p => p.lum).sort((a, b) => a - b); return all[all.length >> 1]; };

test('settings read back are checked: amounts kept in 0 to 1 at the slider\'s step, a colour as #rrggbb', () => {
  assert.deepEqual(parseCeramic({ color: '#AABBCC', finish: 0.123456, glaze: 7, metal: -1, lustre: 0.555 }), { color: '#aabbcc', finish: 0.12, glaze: 1, metal: 0, lustre: 0.56 });
  assert.equal(parseCeramic({ color: '#aabbcc' }).lustre, 0, 'no lustre unless said');
  assert.deepEqual(parseCeramic({ color: 'red', finish: NaN }), DEFAULT_CERAMIC, 'anything else takes raw clay\'s');
  assert.equal(parseCeramic(null), null); assert.equal(parseCeramic('celadon'), null);
  assert.equal(ceramicKey(parseCeramic({ color: '#123456', finish: 0.501 })), ceramicKey(parseCeramic({ color: '#123456', finish: 0.499 })));
  assert.notEqual(ceramicKey(preset('celadon')), ceramicKey(preset('gloss')));
  for (const entry of CERAMIC_PRESETS) assert.deepEqual(parseCeramic(entry), { color: entry.color, finish: entry.finish, glaze: entry.glaze, metal: entry.metal, lustre: entry.lustre }, entry.id);
  assert.notEqual(ceramicKey(preset('gold-lustre')), ceramicKey({ ...preset('gold-lustre'), lustre: 0 }), 'the film is part of the look');
  assert.deepEqual([...new Set(CERAMIC_PRESETS.map(entry => entry.family))], ['glaze', 'clay', 'metal'], 'each family\'s starting points together');
  assert.ok(roughnessOf(0) > roughnessOf(0.5) && roughnessOf(0.5) > roughnessOf(1), 'a finer finish is smoother');
});

test('a bake is the same bytes every time, opaque, its corners the rim\'s colour', () => {
  const a = bakeCeramic(preset('celadon'), 64), b = bakeCeramic(preset('celadon'), 64);
  assert.deepEqual(a, b);
  assert.equal(a.length, 64 * 64 * 4);
  for (let i = 3; i < a.length; i += 4) assert.equal(a[i], 255);
  // The top-left corner, past the ball, has the colour of the rim toward it.
  const rim = (Math.round((1 - Math.SQRT1_2 * (1 - 1 / 64)) * 32 - 0.5) * 64 + Math.round((1 - Math.SQRT1_2 * (1 - 1 / 64)) * 32 - 0.5)) * 4;
  assert.deepEqual([...a.slice(0, 3)], [...a.slice(rim, rim + 3)]);
});

test('glaze makes a white glint on any body; raw clay has none; metal tints its own', () => {
  const size = 128;
  const gloss = bakeCeramic(preset('gloss'), size), raw = bakeCeramic(preset('raw'), size), gold = bakeCeramic(preset('gilding'), size);
  const glint = brightest(gloss, size);
  assert.ok(glint.lum > 235, `a glaze's glint is near white (${glint.lum.toFixed(0)})`);
  const [r, g, b] = gloss.slice(glint.i, glint.i + 3);
  assert.ok(Math.max(r, g, b) - Math.min(r, g, b) < 40, `and white, not blue (${r} ${g} ${b})`);
  assert.ok(median(gloss, size) < 150, 'the blue body stays dark around it');
  // Raw clay: its brightest is its broad lit side, not a glint above it.
  assert.ok(brightest(raw, size).lum - median(raw, size) < 70, 'raw clay has no glint');
  const shine = brightest(gold, size), [gr, , gb] = gold.slice(shine.i, shine.i + 3);
  assert.ok(gr - gb > 40, `a metal's highlight takes its colour (${gr} against blue ${gb})`);
  // A finer finish gathers the same light into a brighter highlight.
  const finish = value => brightest(bakeCeramic({ color: '#c2643d', finish: value, glaze: 0, metal: 0 }, size), size).lum;
  assert.ok(finish(0.9) > finish(0.3) + 10, 'burnishing brightens the highlight');
});

test('a lustre\'s film turns through colours with the angle; without it a white glaze stays white', () => {
  const size = 128;
  // Hue (degrees) and chroma (0 to 255) along the ball's lower right radius, away from the highlights.
  const along = data => Array.from({ length: 12 }, (_, k) => {
    const r = 0.1 + 0.8 * k / 11, x = Math.round((1 + r * Math.SQRT1_2) * size / 2 - 0.5), y = Math.round((1 + r * Math.SQRT1_2) * size / 2 - 0.5);
    const [red, green, blue] = data.slice((y * size + x) * 4, (y * size + x) * 4 + 3), max = Math.max(red, green, blue), min = Math.min(red, green, blue);
    const hue = max === min ? 0 : max === red ? 60 * (((green - blue) / (max - min) + 6) % 6) : max === green ? 60 * ((blue - red) / (max - min) + 2) : 60 * ((red - green) / (max - min) + 4);
    return { hue, chroma: max - min };
  });
  const dark = along(bakeCeramic({ ...preset('pearl-lustre'), color: '#202024' }, size)).filter(p => p.chroma > 12);
  assert.ok(dark.length >= 6, 'over a dark glaze the film is coloured');
  const hues = dark.map(p => p.hue).sort((a, b) => a - b);
  const widest = Math.max(...hues.map((h, i) => (hues[(i + 1) % hues.length] - h + 360) % 360 || 360));
  assert.ok(360 - widest > 120, `and its colours turn: hues over ${(360 - widest).toFixed(0)} degrees`);
  const plain = along(bakeCeramic({ ...preset('pearl-lustre'), lustre: 0 }, size));
  assert.ok(Math.max(...plain.map(p => p.chroma)) < 14, 'no film, no colour on white');
  const pearl = along(bakeCeramic(preset('pearl-lustre'), size));
  assert.ok(Math.max(...pearl.map(p => p.chroma)) > Math.max(...plain.map(p => p.chroma)) + 4, 'a pearl lustre tints the white, softly');
});

test('a ceramic\'s key light is where the White matcap\'s is, so the cast shadows agree with it', () => {
  // (The key alone: the fill brightens the ball's other side.)
  const size = 128, alone = { ...DEFAULT_STUDIO, lights: [DEFAULT_STUDIO.lights[0]] }, key = keyLightFrom(bakeCeramic(preset('raw'), size, alone), size, size);
  // materials.ts: the White matcap's light is from (-0.4, 0.6, 0.69).
  assert.ok(Math.hypot(key.x - -0.4, key.y - 0.6) < 0.15, `(${key.x.toFixed(2)}, ${key.y.toFixed(2)})`);
});

test('each of the studio\'s lights glints on a glaze where it reflects to the eye, not only the key', () => {
  const size = 128, alone = light => ({ lights: [light], environment: null, strength: 0, turn: 0 });
  // The brightest pixel on the ball, out to its rim (a rim light's glint is near it).
  const peak = data => {
    let best = { lum: -1, x: 0, y: 0 };
    for (let py = 0; py < size; py++) for (let px = 0; px < size; px++) {
      const x = 2 * (px + 0.5) / size - 1, y = 1 - 2 * (py + 0.5) / size, i = (py * size + px) * 4;
      if (x * x + y * y > 0.98) continue;
      const lum = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      if (lum > best.lum) best = { lum, x, y };
    }
    return best;
  };
  // Where a light reflects to the eye (0, 0, 1): its half vector, seen on the ball.
  const half = ([x, y, z]) => { const l = Math.hypot(x, y, z + 1); return [x / l, y / l]; };
  for (const [k, light] of DEFAULT_STUDIO.lights.entries()) {
    const glint = peak(bakeCeramic(preset('gloss'), size, alone(light))), [hx, hy] = half(light.direction);
    assert.ok(Math.hypot(glint.x - hx, glint.y - hy) < 0.06,
      `the ${['key', 'fill', 'rim'][k]}'s glint at (${glint.x.toFixed(2)}, ${glint.y.toFixed(2)}), its reflection at (${hx.toFixed(2)}, ${hy.toFixed(2)})`);
  }
  // On raw clay the fill's brightest is where the clay faces it: no glint.
  const fill = DEFAULT_STUDIO.lights[1], matte = peak(bakeCeramic(preset('raw'), size, alone(fill)));
  assert.ok(Math.hypot(matte.x - fill.direction[0], matte.y - fill.direction[1]) < 0.1, `raw clay's brightest at (${matte.x.toFixed(2)}, ${matte.y.toFixed(2)})`);
  // A larger light: a broader, softer highlight (a softbox, not a bulb).
  const sized = degrees => {
    const data = bakeCeramic(preset('gloss'), size, alone(studioLight([-0.4, 0.6, 0.69], 1, 0, degrees))), top = peak(data).lum;
    let broad = 0;
    for (let i = 0; i < data.length; i += 4) if (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2] > 0.8 * top) broad++;
    return { top, broad };
  };
  const small = sized(2), large = sized(40);
  assert.ok(large.top < small.top - 30, `dimmer at its peak (${large.top.toFixed(0)} against ${small.top.toFixed(0)})`);
  assert.ok(large.broad > 3 * small.broad, `and wider (${large.broad} pixels near its peak against ${small.broad})`);
  // Warmth tints the light, its brightness kept.
  const facing = warmth => { const data = bakeCeramic({ color: '#ffffff', finish: 0, glaze: 0, metal: 0, lustre: 0 }, size, alone(studioLight([0, 0, 1], 1, warmth, 8))), i = (64 * size + 64) * 4; return [...data.slice(i, i + 3)]; };
  const [wr, , wb] = facing(1), [cr, , cb] = facing(-1), [nr, , nb] = facing(0);
  assert.ok(wr - wb > 30 && cb - cr > 10 && Math.abs(nr - nb) <= 3, `warm ${wr}/${wb}, cool ${cr}/${cb}, daylight ${nr}/${nb} (red/blue)`);
  for (const warmth of [-1, 0, 1]) {
    const [r, g, b] = warmthColor(warmth);
    assert.ok(Math.abs(0.2126 * r + 0.7152 * g + 0.0722 * b - 1) < 1e-9, 'of luminance 1');
  }
  // No lights and no environment: dark.
  assert.ok(bakeCeramic(preset('gloss'), 32, { lights: [], environment: null, strength: 0, turn: 0 }).every((v, i) => i % 4 === 3 || v === 0));
});

test('an environment shows in a polished metal, turns with the studio, and lights clay from its side', () => {
  // A dim room with one bright window to the right (+x).
  const width = 128, height = 64, data = new Float32Array(width * height * 3).fill(0.05);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (Math.abs((x + 0.5) / width - 0.75) < 0.05 && Math.abs((y + 0.5) / height - 0.5) < 0.1) data.fill(20, (y * width + x) * 3, (y * width + x) * 3 + 3);
  }
  const environment = prefilterEnvironment({ width, height, data }), size = 64;
  const at = (picture, x, y) => picture[(Math.round((1 - y) * size / 2 - 0.5) * size + Math.round((x + 1) * size / 2 - 0.5)) * 4];
  const metal = { color: '#ffffff', finish: 1, glaze: 0, metal: 1, lustre: 0 }, clay = { color: '#ffffff', finish: 0, glaze: 0, metal: 0, lustre: 0 };
  const studio = turn => ({ lights: [], environment, strength: 1, turn });
  // The ball's point at (0.707, 0) reflects the eye's ray straight to the right.
  const facing = bakeCeramic(metal, size, studio(0));
  assert.ok(at(facing, 0.707, 0) > 200 && at(facing, -0.707, 0) < 60, `the window on the right (${at(facing, 0.707, 0)}), not the left (${at(facing, -0.707, 0)})`);
  const turned = bakeCeramic(metal, size, studio(Math.PI));
  assert.ok(at(turned, -0.707, 0) > 200 && at(turned, 0.707, 0) < 60, 'turned half round, on the left');
  const lit = bakeCeramic(clay, size, studio(0));
  assert.ok(at(lit, 0.6, 0) > at(lit, -0.6, 0) + 100, 'clay is lit from the window\'s side');
  // Its strength scales it; at none, an unlit studio is dark.
  assert.ok(at(bakeCeramic(clay, size, { ...studio(0), strength: 0.3 }), 0.6, 0) < at(lit, 0.6, 0) - 40);
  assert.ok(bakeCeramic(metal, 32, { ...studio(0), strength: 0 }).every((v, i) => i % 4 === 3 || v === 0));
});

test('a cast shadow takes the key\'s share of the light: none from a key without light, less where the rest is bright', () => {
  const side = 32, read = (ratio, normal) => ratio[texel(normal.length > 2 ? normal : front(normal), side)];
  const key = DEFAULT_STUDIO.lights[0].direction, ratio = shadowRatio(DEFAULT_STUDIO, side);
  // Facing the key, the simple studio's sky and fill are a small part of the light.
  assert.ok(read(ratio, key) > 0.05 && read(ratio, key) < 0.3, `the rest over the key's, facing it: ${read(ratio, key).toFixed(3)}`);
  // Where the fill shines too, more of the light is the rest's.
  const fill = DEFAULT_STUDIO.lights[1].direction;
  assert.ok(read(ratio, fill) > read(ratio, key));
  // A brighter environment, or a dimmer key: a larger share is the rest's.
  assert.ok(read(shadowRatio({ ...DEFAULT_STUDIO, strength: 3 }, side), key) > 2 * read(ratio, key));
  const dimmer = { ...DEFAULT_STUDIO, lights: [studioLight(key, 0.25, 0, 8), ...DEFAULT_STUDIO.lights.slice(1)] };
  assert.ok(Math.abs(read(shadowRatio(dimmer, side), key) - 4 * read(ratio, key)) < 1e-6);
  // A key at nothing, or no lights: no shadow at all.
  for (const none of [{ ...DEFAULT_STUDIO, lights: [studioLight(key, 0, 0, 8)] }, { ...DEFAULT_STUDIO, lights: [] }]) {
    assert.ok(shadowRatio(none, 8).every(r => r === SHADOW_RATIO_MAX));
  }
  assert.ok(shadowDarkening(1, SHADOW_RATIO_MAX) < 1e-4);
  // The darkening: none turned from the key; rising as the key's share does; all of it with no other light.
  assert.equal(shadowDarkening(-0.3, 0.2), 0); assert.equal(shadowDarkening(0, 0.2), 0);
  assert.ok(shadowDarkening(0.1, 0.2) < shadowDarkening(0.5, 0.2) && shadowDarkening(0.5, 0.2) < shadowDarkening(1, 0.2));
  assert.equal(shadowDarkening(1, 0), 1);
  // What is left where several casters' shadows fall: each takes its share by how much of it is hidden.
  near(shadowLeft([0.5], [1]), 1 - shadowDarkening(1, 1), 1e-12, 'the key alone, hidden: as its darkening');
  near(shadowLeft([0.4, 0.3, 0.2], [1, 1, 1]), 0.1 ** (1 / 2.2), 1e-12, 'all hidden: the rest is left');
  near(shadowLeft([0.4, 0.3], [0.5, 0]), 0.8 ** (1 / 2.2), 1e-12, 'half of one hidden');
  assert.equal(shadowLeft([0.4, 0.3], [0, 0]), 1); assert.equal(shadowLeft([0.7, 0.6], [1, 1]), 0, 'never below nothing');
  for (let k = 1; k <= 10; k++) assert.ok(shadowLeft([0.6, 0.2], [k / 10, 0.3]) < shadowLeft([0.6, 0.2], [(k - 1) / 10, 0.3]), 'less left as more is hidden');
});

// An environment that stays put in the world (Studio.view: the camera's
// right, up and back there): the bake sees it from where the view stands.
test('an environment that stays put in the world is seen from where the view stands: turned as the camera turns, its sky overhead from any view', () => {
  // A dim room with one bright window to the right (+x).
  const width = 128, height = 64, data = new Float32Array(width * height * 3).fill(0.05);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (Math.abs((x + 0.5) / width - 0.75) < 0.05 && Math.abs((y + 0.5) / height - 0.5) < 0.1) data.fill(20, (y * width + x) * 3, (y * width + x) * 3 + 3);
  }
  const environment = prefilterEnvironment({ width, height, data }), size = 64;
  const metal = { color: '#ffffff', finish: 1, glaze: 0, metal: 1, lustre: 0 }, clay = { color: '#e0d8cc', finish: 0.2, glaze: 0.6, metal: 0, lustre: 0 };
  // A camera turned by `angle` about the world's up: its right, its up and its back in the world.
  const about = angle => [Math.cos(angle), 0, -Math.sin(angle), 0, 1, 0, Math.sin(angle), 0, Math.cos(angle)];
  const studio = (turn, view) => ({ lights: [DEFAULT_STUDIO.lights[0]], environment, strength: 1, turn, view });
  // The view as the world (a camera untilted, unturned): the very bytes of the environment following the view.
  for (const ceramic of [metal, clay]) assert.deepEqual(bakeCeramic(ceramic, size, studio(0.3, about(0))), bakeCeramic(ceramic, size, studio(0.3)));
  // The camera turned about the world's up: as the environment turned back by as much under a view it follows.
  for (const [turn, angle] of [[0, 0.7], [1.1, -2], [0.3, Math.PI]]) {
    const fixed = bakeCeramic(metal, size, studio(turn, about(angle))), followed = bakeCeramic(metal, size, studio(turn - angle));
    let most = 0; for (let i = 0; i < fixed.length; i++) most = Math.max(most, Math.abs(fixed[i] - followed[i]));
    assert.ok(most <= 1, `turned ${angle} with the room at ${turn}: ${most}`);
  }
  // The frame itself: a row for each of the room's axes; turn and view together.
  const frame = [...studioFrame(studio(0.4, about(0.25)))], c = Math.cos(0.15), sn = Math.sin(0.15);
  [c, 0, -sn, 0, 1, 0, sn, 0, c].forEach((v, i) => assert.ok(Math.abs(frame[i] - v) < 1e-12, `frame ${i}: ${frame[i]}`));
  // The room's lights as the view sees them: the window, to the right of a view the room follows, lies behind a camera turned
  // a quarter round to its left (the camera's back toward the world's +x), and their shadows' discs with them.
  const quarter = studio(0, about(Math.PI / 2));
  const [window] = roomLights(quarter), [seen] = roomLights(studio(0));
  assert.ok(seen.direction[0] > 0.9, 'to the right of a view it follows');
  assert.ok(window.direction[2] > 0.9 && Math.abs(window.direction[0]) < 0.2, `behind the camera turned: ${window.direction}`);
  const cone = roomCones(quarter)[0];
  assert.ok(cone.direction[2] > 0.8, 'its disc with it'); assert.ok(cone.samples[2] > 0.5, 'and the directions over its part');
  // The simple studio's sky is the world's up: to a camera looking straight down, a mirror's middle (which looks back
  // at the camera) shows the sky, and its rim the horizon all round; to a view the studio follows, the horizon lies
  // across the middle, sky above and floor below.
  const down = [1, 0, 0, 0, 0, -1, 0, 1, 0], unlit = { lights: [], environment: null, strength: 1, turn: 0 };
  const blue = (picture, x, y) => picture[(Math.round((1 - y) * size / 2 - 0.5) * size + Math.round((x + 1) * size / 2 - 0.5)) * 4 + 2];
  const fromAbove = bakeCeramic(metal, size, { ...unlit, view: down }), level = bakeCeramic(metal, size, unlit);
  assert.ok(blue(fromAbove, 0, 0) > blue(level, 0, 0) + 30, `from above the middle shows the sky (${blue(fromAbove, 0, 0)} against ${blue(level, 0, 0)})`);
  assert.ok(Math.abs(blue(fromAbove, 0, 0.6) - blue(fromAbove, 0, -0.6)) <= 2, 'the same above and below the middle');
  assert.ok(blue(level, 0, 0.6) > blue(level, 0, -0.6) + 60, 'where a view it follows has sky above, floor below');
  // And a studio seen from another place is another studio; from the same, the same.
  assert.equal(sameStudio(studio(0, about(0.5)), studio(0, about(0.5))), true);
  assert.equal(sameStudio(studio(0, about(0.5)), studio(0, about(0.6))), false);
  assert.equal(sameStudio(studio(0, about(0)), studio(0)), false, 'following the view is not staying put, even where they look alike');
});

test('the room\'s own lights turn with it, and take their share of its light where they shine', () => {
  // A dim room with a window to the right (+x) and a smaller lamp overhead.
  const width = 128, height = 64, data = new Float32Array(width * height * 3).fill(0.05);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const u = (x + 0.5) / width, v = (y + 0.5) / height;
    if (Math.abs(u - 0.75) < 0.05 && Math.abs(v - 0.5) < 0.1) data.fill(20, (y * width + x) * 3, (y * width + x) * 3 + 3);
    else if (v < 0.06) data.fill(8, (y * width + x) * 3, (y * width + x) * 3 + 3);
  }
  const environment = prefilterEnvironment({ width, height, data }), key = DEFAULT_STUDIO.lights[0];
  const studio = (turn, strength = 1, lights = [key]) => ({ lights, environment, strength, turn });
  const found = roomLights(studio(0));
  assert.equal(found.length, 2);
  assert.ok(found[0].direction[0] > 0.98 && found[1].direction[1] > 0.98, `the window to the right, the lamp above: ${found.map(f => f.direction.map(v => v.toFixed(2)))}`);
  assert.ok(found[0].light.share > found[1].light.share && found[1].light.share > 0.06);
  // Turned with the room, as the bake turns it: half round, the window is on the left; a quarter, behind or in front.
  assert.ok(roomLights(studio(Math.PI))[0].direction[0] < -0.98);
  const quarter = roomLights(studio(Math.PI / 2))[0].direction;
  assert.ok(Math.abs(Math.abs(quarter[2]) - 1) < 0.02 && Math.abs(quarter[1]) < 0.05);
  const clay = { color: '#ffffff', finish: 0, glaze: 0, metal: 0, lustre: 0 }, size = 64;
  for (const turn of [-0.6, -1, -Math.PI / 2, -2.2, -2.6]) {
    // (Where the bake's clay is brightest is where the room's first light is.)
    const picture = bakeCeramic(clay, size, studio(turn, 1, [])), [x, y, z] = roomLights(studio(turn))[0].direction;
    assert.ok(z > 0.5, 'in front');
    let best = 0, bx = 0, by = 0;
    for (let py = 0; py < size; py++) for (let px = 0; px < size; px++) { const v = picture[(py * size + px) * 4 + 1]; if (v > best) { best = v; bx = 2 * (px + 0.5) / size - 1; by = 1 - 2 * (py + 0.5) / size; } }
    assert.ok(Math.hypot(bx - x, by - y) < 0.3, `turned ${turn}: brightest at (${bx.toFixed(2)}, ${by.toFixed(2)}), the light at (${x.toFixed(2)}, ${y.toFixed(2)})`);
  }
  // None in the simple studio, nor from a room at no strength.
  assert.deepEqual(roomLights(DEFAULT_STUDIO), []); assert.deepEqual(roomLights(studio(0, 0)), []);
  assert.equal(ROOM_CASTERS, 3);
  // The discs they cast shadows as: each light's, turned with it, their parts of a light adding up to it.
  const discs = roomCones(studio(Math.PI));
  assert.ok(discs.length >= 2 && discs.length <= 6 && discs[0].light === 0 && discs.at(-1).light === 1);
  for (const index of [0, 1]) near(discs.filter(disc => disc.light === index).reduce((sum, disc) => sum + disc.part, 0), 1, 1e-9, `light ${index}'s parts`);
  assert.ok(discs.filter(disc => disc.light === 0).every(disc => disc.direction[0] < -0.8), 'the window\'s, on the left when turned half round');
  assert.deepEqual(roomCones(DEFAULT_STUDIO), []); assert.deepEqual(roomCones(studio(0, 0)), []);
  // (At a turn that shows which way round: every disc of the window with the window itself.)
  for (const turn of [-1, 0.7, 2.4]) {
    const [wx, wy, wz] = roomLights(studio(turn))[0].direction;
    for (const disc of roomCones(studio(turn)).filter(disc => disc.light === 0)) {
      assert.ok(disc.direction[0] * wx + disc.direction[1] * wy + disc.direction[2] * wz > Math.cos(15 * Math.PI / 180), `turned ${turn}: a disc at ${disc.direction.map(v => v.toFixed(2))}, the window at ${[wx, wy, wz].map(v => v.toFixed(2))}`);
      for (let o = 0; o < 48; o += 3) assert.ok(disc.samples[o] * wx + disc.samples[o + 1] * wy + disc.samples[o + 2] * wz > Math.cos(30 * Math.PI / 180), 'and its directions, within the window');
    }
  }
  // Each disc's directions over its part of the light turn with it too.
  const plain = roomCones(studio(0))[0], half = roomCones(studio(Math.PI))[0];
  assert.equal(plain.samples.length, 48);
  for (let o = 0; o < 48; o += 3) {
    near(half.samples[o], -plain.samples[o], 1e-6, 'x turned half round'); near(half.samples[o + 1], plain.samples[o + 1], 1e-6, 'y kept'); near(half.samples[o + 2], -plain.samples[o + 2], 1e-6, 'z turned half round');
    assert.ok(plain.samples[o] > 0.8, 'toward the window');
  }
  // The map's layout: a normal's place and back, even out to the rim (a floor's normal).
  for (const normal of [[0, 0, 1], [0.6, 0, 0.8], [0, 1, 0], [-0.7, 0.7, 0.14], [0.99, 0.1, 0.1]]) {
    const unit = normal.map(v => v / Math.hypot(...normal)), back = [0, 0, 0];
    sharesNormal(...sharesPlace(unit), back);
    unit.forEach((v, i) => near(back[i], v, 1e-9, `the normal ${normal} there and back, ${i}`));
  }
  assert.ok(Math.abs(sharesPlace([0, Math.sin(80 * Math.PI / 180), Math.cos(80 * Math.PI / 180)])[1] - sharesPlace([0, 1, 0])[1]) > 0.04, 'ten degrees at the rim are several texels of 32');

  // Their shares of the light that is not the key's, by the view's normal.
  const side = 32, at = (shares, normal) => { const o = texel(normal.length > 2 ? normal : front(normal), side) * 4; return [...shares.subarray(o, o + 4)]; };
  const shares = shadowShares(studio(0, 1, []), true, side);
  const right = at(shares, [0.9, 0]), top = at(shares, [0, 0.9]), left = at(shares, [-0.9, 0]), down = at(shares, [0, -0.9]);
  assert.ok(right[0] > 0.7 && right[0] <= 1, `facing the window, most of the light is its: ${right[0].toFixed(2)}`);
  assert.ok(top[1] > 0.3 && top[1] > 3 * right[1], `facing the lamp, a good part is its: ${top[1].toFixed(2)}`);
  assert.ok(left[0] < 0.02 && down[1] < 0.02, `turned from a light, none of it: ${left[0].toFixed(3)}, ${down[1].toFixed(3)}`);
  for (let o = 0; o < shares.length; o += 4) {
    assert.ok(shares[o] >= 0 && shares[o + 1] >= 0 && shares[o + 2] === 0 && shares[o] + shares[o + 1] <= 1 + 1e-6, 'shares, together at most all of it');
    assert.equal(shares[o + 3], SHADOW_RATIO_MAX, 'no key: nothing is its');
  }
  // A key, a fill: the room's lights keep less of the rest where the fill shines, and the ratio is as before.
  const lit = shadowShares(studio(0, 1, DEFAULT_STUDIO.lights), true, side), bare = shadowShares(studio(0, 1, [key]), true, side);
  const fill = DEFAULT_STUDIO.lights[1].direction;
  assert.ok(at(lit, fill)[0] < at(bare, fill)[0] - 1e-4 || at(bare, fill)[0] === 0);
  assert.ok(at(lit, [0.9, 0])[3] < 100 && at(lit, [0.9, 0])[3] > 0);
  // A brighter room: the same shares of it. The room's lights not casting: none, the ratio the same.
  const brighter = shadowShares(studio(0, 2.5, []), true, side);
  assert.ok(brighter.every((v, i) => Math.abs(v - shares[i]) < 1e-5 * Math.max(1, v)));
  const off = shadowShares(studio(0, 1, DEFAULT_STUDIO.lights), false, side);
  assert.ok(off.every((v, i) => i % 4 === 3 ? v === lit[i] : v === 0));
  // Turned: the shares turn with the room.
  const turned = shadowShares(studio(Math.PI, 1, []), true, side);
  assert.ok(at(turned, [-0.9, 0])[0] > 0.7 && at(turned, [0.9, 0])[0] < 0.02);
  // (And at a turn that shows which way round: most of the light is the window's facing it, none turned from it.)
  const [wx, wy, wz] = roomLights(studio(-1))[0].direction, askew = shadowShares(studio(-1, 1, []), true, side);
  assert.ok(wz > 0.3 && wx > 0.5, `in front and to the right: ${[wx, wy, wz].map(v => v.toFixed(2))}`);
  assert.ok(at(askew, [wx, wy, wz])[0] > 0.7 && at(askew, [-0.999, 0, 0.05])[0] < 0.1, `turned -1: ${at(askew, [wx, wy, wz])[0].toFixed(2)} facing the window, ${at(askew, [-0.999, 0, 0.05])[0].toFixed(2)} turned from it`);
});

test('on a surface whose picture is known, the key\'s full shadow leaves it as bright as its picture at the key\'s terminator: no lighter arc there', () => {
  // As the shader reads a matcap: an sRGB texture, decoded to light by the read, its level 4 (16 texels a
  // side) averaged in light; the eye along +z. What the shadows keep is laid over the view encoded again.
  const toLinear = c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4, toDisplay = c => 255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
  const size = 256, side = 32, studio = DEFAULT_STUDIO, l = studio.lights[0].direction, ratio = shadowRatio(studio, side);
  const bilinear = (map, n, u, v) => {
    const fx = Math.min(n - 1, Math.max(0, u * n - 0.5)), fy = Math.min(n - 1, Math.max(0, (1 - v) * n - 0.5));
    const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(n - 1, x0 + 1), y1 = Math.min(n - 1, y0 + 1), tx = fx - x0, ty = fy - y0;
    return (map[y0 * n + x0] * (1 - tx) + map[y0 * n + x1] * tx) * (1 - ty) + (map[y1 * n + x0] * (1 - tx) + map[y1 * n + x1] * tx) * ty;
  };
  const place = n => [n[0] * 0.495 + 0.5, n[1] * 0.495 + 0.5], unit = v => v.map(c => c / Math.hypot(...v));
  for (const [id, above] of [['raw', 4], ['celadon', 12], ['terracotta', 12]]) {
    const picture = bakeCeramic(preset(id), size, studio), light = new Float64Array(size * size), blurred = new Float64Array(256);
    for (let i = 0; i < size * size; i++) light[i] = 0.2126 * toLinear(picture[i * 4] / 255) + 0.7152 * toLinear(picture[i * 4 + 1] / 255) + 0.0722 * toLinear(picture[i * 4 + 2] / 255);
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) { let sum = 0; for (let j = 0; j < 16; j++) for (let i = 0; i < 16; i++) sum += light[(y * 16 + j) * size + x * 16 + i]; blurred[y * 16 + x] = sum / 256; }
    // From the key's terminator toward the key, in the plane of the key and the eye.
    const d = l[2], away = unit([-l[0] * d, -l[1] * d, 1 - l[2] * d]), walk = [];
    for (let k = 1; k <= 9; k++) {
      const x = k / 10, n = [0, 1, 2].map(i => l[i] * x + away[i] * Math.sqrt(1 - x * x)), edge = unit(n.map((c, i) => c - x * l[i]));
      const keyShare = x / (x + ratio[texel(n, side)]), take = Math.min(keyShare, shadowFloor(bilinear(blurred, 16, ...place(n)), bilinear(blurred, 16, ...place(edge))));
      const shown = toDisplay(bilinear(light, size, ...place(n)));
      walk.push({ shadowed: shown * shadowLeft([take], [1]), terminator: toDisplay(bilinear(light, size, ...place(edge))), bare: shown * shadowLeft([keyShare], [1]) });
    }
    const said = `${id}: ${walk.map(p => `${p.shadowed.toFixed(0)} for ${p.terminator.toFixed(0)}`).join(', ')}`;
    assert.ok(walk.every(p => p.shadowed > p.terminator - 3), `no darker than at the terminator: ${said}`);
    assert.ok(walk.every(p => p.shadowed < p.terminator + above), `nor much lighter: ${said}`);
    // (Without the rule the shadow is darker than the side turned away, somewhere: a lighter arc is left between them.)
    assert.ok(walk.some(p => p.bare < p.terminator - 8), `the rule is needed: ${walk.map(p => p.bare.toFixed(0))}`);
  }
  assert.equal(shadowFloor(0.5, 0.25), 0.5); assert.equal(shadowFloor(0.5, 0.7), 0); assert.equal(shadowFloor(0, 0), 1); assert.equal(shadowFloor(1, 0), 1);
});

test('a bake that keeps what the lights do not change gives the same bytes, light after light, and starts over for another ceramic, size or environment', () => {
  const width = 64, height = 32, data = new Float32Array(width * height * 3).fill(0.1);
  for (let x = 40; x < 48; x++) for (let y = 8; y < 16; y++) data.fill(12, (y * width + x) * 3, (y * width + x) * 3 + 3);
  const room = prefilterEnvironment({ width, height, data });
  const looks = [{ color: '#b9c9b0', finish: 0.9, glaze: 1, metal: 0, lustre: 0 }, { color: '#8a5a3c', finish: 0.2, glaze: 0, metal: 0, lustre: 0 }, { color: '#d9b36a', finish: 0.8, glaze: 0.6, metal: 0.9, lustre: 0.7 }];
  const keys = [[-0.4, 0.6, 0.69], [0.5, 0.2, 0.84], [0.1, -0.7, 0.7]];
  for (const environment of [null, room]) for (const settings of looks) {
    const store = ceramicBase();
    for (const [k, direction] of keys.entries()) {
      const studio = { lights: [studioLight(direction, 1 + 0.2 * k, 0.1 * k, 8 + 10 * k), ...DEFAULT_STUDIO.lights.slice(1, 1 + k)], environment, strength: 0.8, turn: 0.4 };
      assert.deepEqual(bakeCeramic(settings, 48, studio, store), bakeCeramic(settings, 48, studio), `light ${k}`);
    }
    // (Three numbers a pixel of the ball: about pi / 4 of the picture's.)
    assert.ok(store.body.length % 3 === 0 && store.body.length > 0.75 * 48 * 48 * 3 && store.body.length < 0.9 * 48 * 48 * 3); assert.equal(!!store.glazed, settings.glaze > 0); assert.equal(!!store.lustred, settings.lustre > 0);
    // Another strength, turn, size, environment or ceramic: what was kept is another picture's, and is made again.
    const kept = store.body;
    for (const [studio, size, look] of [
      [{ lights: DEFAULT_STUDIO.lights, environment, strength: 1.3, turn: 0.4 }, 48, settings], [{ lights: DEFAULT_STUDIO.lights, environment, strength: 1.3, turn: -1 }, 48, settings],
      [{ lights: DEFAULT_STUDIO.lights, environment, strength: 1.3, turn: -1 }, 32, settings], [{ lights: [], environment: environment ? null : room, strength: 1.3, turn: -1 }, 32, settings],
      [{ lights: [], environment, strength: 1, turn: 0 }, 32, { ...settings, finish: 0.5 }],
    ]) {
      const before = store.body;
      assert.deepEqual(bakeCeramic(look, size, studio, store), bakeCeramic(look, size, studio));
      assert.notEqual(store.body, before, 'made again');
    }
    assert.notEqual(store.body, kept);
    // Another ceramic alone, the studio and the size as they were: its own picture, not the kept one's. And one a
    // few thousandths away (closer than a slider's step) is another too, glazed or lustred where the kept one was not.
    const studio = { lights: DEFAULT_STUDIO.lights, environment, strength: 1, turn: 0 };
    bakeCeramic(settings, 32, studio, store);
    for (const look of [{ ...settings, color: '#405060' }, { ...settings, finish: settings.finish + 0.004 }, { ...settings, glaze: settings.glaze ? settings.glaze - 0.004 : 0.004 }, { ...settings, lustre: settings.lustre ? settings.lustre - 0.004 : 0.004 }]) {
      bakeCeramic(settings, 32, studio, store);
      assert.deepEqual(bakeCeramic(look, 32, studio, store), bakeCeramic(look, 32, studio), JSON.stringify(look));
    }
  }
});

test('shares are shares in any room: finite, each at most all the light, together at most all of it; none in the simple studio', () => {
  // A lone lamp in a black room (much of the sphere gets no light from it at all), and two lamps well apart.
  const dark = lit => { const width = 128, height = 64, data = new Float32Array(width * height * 3); for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { const value = lit((x + 0.5) / width, (y + 0.5) / height); data.fill(value, (y * width + x) * 3, (y * width + x) * 3 + 3); } return prefilterEnvironment({ width, height, data }); };
  const rooms = [dark((u, v) => Math.hypot((u - 0.3) * 2, v - 0.4) < 0.045 ? 50 : 0), dark((u, v) => Math.hypot((u - 0.2) * 2, v - 0.45) < 0.05 || Math.hypot((u - 0.55) * 2, v - 0.3) < 0.05 ? 30 : 0)];
  for (const environment of rooms) for (const turn of [0, 1.3, 3.1, 4.9]) for (const lights of [DEFAULT_STUDIO.lights, [studioLight(DEFAULT_STUDIO.lights[0].direction, 0, 0, 8)], []]) {
    const shares = shadowShares({ lights, environment, strength: 1, turn }, true, 32);
    for (let o = 0; o < shares.length; o += 4) {
      const [a, b, c, ratio] = shares.subarray(o, o + 4);
      assert.ok([a, b, c, ratio].every(Number.isFinite) && a >= 0 && b >= 0 && c >= 0 && a + b + c <= 1 + 1e-6 && ratio >= 0 && ratio <= SHADOW_RATIO_MAX, `at ${o / 4}, turned ${turn}: ${[a, b, c, ratio]}`);
    }
  }
  // The simple studio has no lights of its own: the same with them casting or not, and none.
  const on = shadowShares(DEFAULT_STUDIO, true, 32), off = shadowShares(DEFAULT_STUDIO, false, 32);
  assert.deepEqual(on, off);
  assert.ok(on.every((value, i) => i % 4 === 3 || value === 0));
});

test('in a hollow turning toward the key, a shadow fades in without a band, as dark at most as the side turned away', () => {
  // A glaze in the photographed hall, and in the simple studio: normals from
  // the key's terminator (n·l = 0) toward the key, its picture's brightness
  // there, shadowed at a strength. (A hollow's wall turns so, from its rim in.)
  const hall = prefilterEnvironment(decodeRGBE(new Uint8Array(readFileSync(new URL('../src/public/environments/gallery.hdr', import.meta.url)))));
  const key = [-0.44, 0.7, Math.sqrt(1 - 0.44 * 0.44 - 0.49)];
  const studios = [{ lights: [studioLight(key, 1, -0.1, 16.5)], environment: hall, strength: 0.61, turn: 1.62 }, DEFAULT_STUDIO];
  const size = 256, side = 32, smooth = x => { const t = Math.min(1, Math.max(0, x / 0.25)); return t * t * (3 - 2 * t); };
  for (const studio of studios) {
    const l = studio.lights[0].direction, picture = bakeCeramic(preset('celadon'), size, studio), ratio = shadowRatio(studio, side);
    // The terminator's point nearest the eye: at right angles to the key, in the plane of it and the eye.
    const d = l[2], away = [-l[0] * d, -l[1] * d, 1 - l[2] * d].map((v, _, a) => v / Math.hypot(...a));
    const walk = Array.from({ length: 9 }, (_, k) => {
      const x = k / 10, s = Math.sqrt(1 - x * x), n = [0, 1, 2].map(i => l[i] * x + away[i] * s);
      const i = (Math.round((1 - n[1]) * size / 2 - 0.5) * size + Math.round((n[0] + 1) * size / 2 - 0.5)) * 4;
      const shown = 0.2126 * picture[i] + 0.7152 * picture[i + 1] + 0.0722 * picture[i + 2];
      const r = ratio[texel(n, side)];
      return { x, shown, dark: shadowDarkening(x, r), before: smooth(x) };
    });
    assert.ok(walk.every(p => p.shown > 0), 'the walk stays on the ball\'s face');
    const turned = walk[0].shown;
    for (const strength of [0.35, 0.6]) {
      const shadowed = walk.map(p => p.shown * (1 - strength * p.dark));
      for (let k = 1; k < shadowed.length; k++) assert.ok(shadowed[k] >= shadowed[k - 1] - 2, `at ${strength}: no dip at n·l ${walk[k].x} (${shadowed.map(v => v.toFixed(0))})`);
    }
    const full = walk.map(p => p.shown * (1 - p.dark));
    assert.ok(full.every(v => v > 0.75 * turned && v < 1.25 * turned), `in full shadow, about as bright as the side turned away (a glaze's reflections are not the key's to take) (${turned.toFixed(0)}: ${full.map(v => v.toFixed(0))})`);
    // (The rule before, full strength past n·l 0.25, made a band: darker than its sides.)
    const before = walk.map(p => p.shown * (1 - 0.35 * p.before));
    assert.ok(before.some((v, k) => k > 0 && k < before.length - 1 && v < before[k - 1] - 2 && before.slice(k + 1).some(w => w > v + 2)));
  }
});

test('a picture enlarged keeps flat colour flat and reads between its pixels', () => {
  const flat = new Uint8ClampedArray(4 * 4 * 4).fill(100);
  assert.ok(enlarge(flat, 4, 8).every(value => value === 100));
  const two = new Uint8ClampedArray([0, 0, 0, 255, 200, 200, 200, 255, 0, 0, 0, 255, 200, 200, 200, 255]);
  const four = enlarge(two, 2, 4);
  assert.deepEqual([0, 1, 2, 3].map(x => four[x * 4]), [0, 50, 150, 200], 'each row: the left, a quarter, three quarters, the right');
  assert.deepEqual(enlarge(two, 2, 2), two);
});

test('the library makes one picture per look, lit by the studio, and lets unused ones go', () => {
  const library = createCeramicLibrary();
  const celadon = library.texture(preset('celadon'));
  assert.equal(library.texture({ ...preset('celadon') }), celadon, 'the same look, the same picture');
  const gloss = library.texture(preset('gloss'));
  assert.notEqual(gloss, celadon);
  assert.equal(library.studio, DEFAULT_STUDIO);
  assert.deepEqual(celadon.image.pixels, bakeCeramic(preset('celadon'), CERAMIC_SIZE), 'drawn as baked, in the simple studio');
  // Another studio: the pictures shown are baked again at once, the others when next asked for.
  const dim = { ...DEFAULT_STUDIO, lights: DEFAULT_STUDIO.lights.slice(0, 1), strength: 0.5 }, glossBefore = gloss.image.pixels;
  assert.equal(library.setStudio(dim, new Set([celadon, null]), false), true, 'a picture shown changed');
  assert.equal(library.studio, dim);
  assert.deepEqual(celadon.image.pixels, bakeCeramic(preset('celadon'), CERAMIC_SIZE, dim));
  assert.equal(gloss.image.pixels, glossBefore, 'one not shown waits');
  assert.equal(library.texture(preset('gloss')), gloss);
  assert.deepEqual(gloss.image.pixels, bakeCeramic(preset('gloss'), CERAMIC_SIZE, dim), 'until it is asked for');
  assert.equal(library.setStudio(DEFAULT_STUDIO, new Set(), false), false, 'nothing shown, nothing changed');
  // While a light moves: quick pictures, settled by the next studio that is not quick.
  const moving = { ...dim, strength: 0.8 };
  library.setStudio(moving, new Set([celadon]), true);
  assert.deepEqual(celadon.image.pixels, enlarge(bakeCeramic(preset('celadon'), 128, moving), 128, CERAMIC_SIZE), 'a quick picture, drawn up');
  library.setStudio(moving, new Set([celadon]), false);
  assert.deepEqual(celadon.image.pixels, bakeCeramic(preset('celadon'), CERAMIC_SIZE, moving), 'and settled in full');
  // While a light moves, only the few most recently used are baked again each frame; the rest when it settles.
  const many = Array.from({ length: 5 }, (_, i) => library.texture({ color: '#a0a0a0', finish: 0.5, glaze: i / 10, metal: 0, lustre: 0 }));
  const earlier = many.map(texture => texture.image.pixels), moved = { ...moving, strength: 0.6 };
  library.setStudio(moved, new Set(many), true);
  assert.deepEqual(many.map((texture, i) => texture.image.pixels !== earlier[i]), [false, false, true, true, true], 'the three used last');
  library.setStudio(moved, new Set(many), false);
  for (const [i, texture] of many.entries()) assert.deepEqual(texture.image.pixels, bakeCeramic({ color: '#a0a0a0', finish: 0.5, glaze: i / 10, metal: 0, lustre: 0 }, CERAMIC_SIZE, moved));
  // A quick picture let go of mid-move is baked in full when next asked for.
  library.setStudio(dim, new Set([celadon]), true);
  library.texture(preset('celadon'));
  assert.deepEqual(celadon.image.pixels, bakeCeramic(preset('celadon'), CERAMIC_SIZE, dim));
  // The light sheet's ball: a picture of any size in the studio.
  assert.deepEqual(library.preview(preset('copper'), 32), bakeCeramic(preset('copper'), 32, dim));
  // A material keeps its settings, which its clones keep.
  const material = library.material(preset('iron-oxide'));
  assert.equal(material.matcap, library.texture(preset('iron-oxide')));
  assert.deepEqual(ceramicOf(material.clone()), parseCeramic(preset('iron-oxide')));
  assert.equal(ceramicOf(new THREE.MeshMatcapMaterial()), null);
  // A moving slider's pictures: one texture, drawn again each time.
  const live = library.live(preset('gloss'));
  assert.equal(library.live(preset('copper')), live);
  assert.deepEqual(live.image.pixels, enlarge(bakeCeramic(preset('copper'), 128, dim), 128, CERAMIC_SIZE));
  // Unused pictures go, but for the most recent few; shown ones stay.
  for (let i = 0; i < 24; i++) library.texture({ color: '#808080', finish: i / 100, glaze: 0, metal: 0, lustre: 0 });
  const before = library.size;
  library.prune(new Set([celadon]));
  assert.equal(library.size, 17, `16 spare and the one shown (of ${before})`);
  assert.equal(library.texture(preset('celadon')), celadon);
});

// In an environment the five lit matcaps are baked from stand-in surfaces
// (MATCAP_STAND_INS), into their own textures: White the grey ball beside a
// light probe, Studio Silver its mirror ball.
test('the matcaps\' stand-ins are their drawn pictures\' brightness in the simple studio, and the room\'s in a room', () => {
  const size = 128, mean = data => { let sum = 0, n = 0; for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { const nx = 2 * (x + 0.5) / size - 1, ny = 1 - 2 * (y + 0.5) / size; if (nx * nx + ny * ny > 1) continue; const i = (y * size + x) * 4; sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]; n++; } return sum / n; };
  assert.deepEqual(Object.keys(MATCAP_STAND_INS).sort(), ['chrome', 'gold', 'greenClay', 'redClay', 'white']);
  for (const settings of Object.values(MATCAP_STAND_INS)) assert.deepEqual(parseCeramic(settings), settings, 'each a ceramic\'s settings');
  // (The drawn pictures' means, materials.ts: White 157, Red Clay 62, Green Clay 77.)
  for (const [name, drawn] of [['white', 157], ['redClay', 62], ['greenClay', 77]]) {
    const baked = mean(bakeCeramic(MATCAP_STAND_INS[name], size));
    assert.ok(Math.abs(baked - drawn) < 10, `${name} in the simple studio: ${baked.toFixed(0)} against its drawn ${drawn}`);
  }
  // In a room with a window to the right, White is lit from the right; Studio Silver shows the window itself.
  const width = 128, height = 64, data = new Float32Array(width * height * 3).fill(0.05);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (Math.abs((x + 0.5) / width - 0.75) < 0.05 && Math.abs((y + 0.5) / height - 0.5) < 0.1) data.fill(20, (y * width + x) * 3, (y * width + x) * 3 + 3);
  const room = { lights: [], environment: prefilterEnvironment({ width, height, data }), strength: 1, turn: 0 };
  const at = (picture, x, y) => picture[(Math.round((1 - y) * size / 2 - 0.5) * size + Math.round((x + 1) * size / 2 - 0.5)) * 4];
  const grey = bakeCeramic(MATCAP_STAND_INS.white, size, room), mirror = bakeCeramic(MATCAP_STAND_INS.chrome, size, room);
  assert.ok(at(grey, 0.6, 0) > at(grey, -0.6, 0) + 60, 'the grey ball: lit from the window\'s side');
  assert.ok(at(mirror, 0.707, 0) > 200 && at(mirror, -0.707, 0) < 60 && at(mirror, 0, 0.6) < 60, 'the mirror ball: the window where it reflects, the dim room elsewhere');
  assert.ok(Math.abs(at(grey, 0.6, 0) - at(grey, 0.6, 0.1)) < 30, 'the grey ball is soft: no glint');
});

test('the library bakes an adopted matcap with the studio: shown ones at once and in their turn while a light moves, the others after it settles', async () => {
  let later = 0;
  const library = createCeramicLibrary({ onLater: () => later++ });
  // (The pictures left for later come one at a time when the page is idle: waited for, however busy the machine.)
  const told = async count => { for (let waited = 0; later < count && waited < 5000; waited += 5) await new Promise(resolve => setTimeout(resolve, 5)); await new Promise(resolve => setTimeout(resolve, 20)); };
  const mine = () => { const texture = new THREE.CanvasTexture(fakeCanvas(CERAMIC_SIZE)); return texture; };
  const white = mine(), gold = mine(), clay = mine();
  const drawn = white.image.pixels;
  // Adopted: nothing drawn until the studio is set (its owner's picture stays).
  library.adopt(white, MATCAP_STAND_INS.white); library.adopt(gold, MATCAP_STAND_INS.gold); library.adopt(clay, MATCAP_STAND_INS.redClay);
  library.adopt(white, MATCAP_STAND_INS.gold);
  assert.equal(white.image.pixels, drawn); assert.ok(library.adopts(white) && !library.adopts(null) && !library.adopts(mine()));
  assert.equal(library.size, 0, 'not among the ceramics');
  // The studio set: the one a model shows is baked at once, the others one at a time after.
  const dim = { ...DEFAULT_STUDIO, strength: 0.5 };
  assert.equal(library.setStudio(dim, new Set([white]), false), true);
  assert.deepEqual(white.image.pixels, bakeCeramic(MATCAP_STAND_INS.white, CERAMIC_SIZE, dim), 'as its stand-in (the first adoption\'s), in the studio');
  const goldBefore = gold.image.pixels, clayBefore = clay.image.pixels;
  assert.equal(later, 0);
  await told(2);
  assert.equal(later, 2, 'each told of');
  assert.deepEqual(gold.image.pixels, bakeCeramic(MATCAP_STAND_INS.gold, CERAMIC_SIZE, dim));
  assert.deepEqual(clay.image.pixels, bakeCeramic(MATCAP_STAND_INS.redClay, CERAMIC_SIZE, dim));
  assert.notEqual(gold.image.pixels, goldBefore); assert.notEqual(clay.image.pixels, clayBefore);
  // While a light moves: quick pictures of those shown, each in its turn among the ceramics shown (three a frame),
  // none of those not shown; nothing follows until it settles.
  const ceramics = Array.from({ length: 3 }, (_, i) => library.texture({ color: '#a0a0a0', finish: 0.5, glaze: i / 10, metal: 0, lustre: 0 }));
  const shown = new Set([white, gold, ...ceramics]), all = [white, gold, ...ceramics];
  library.setStudio(dim, shown, false);
  const turns = all.map(() => 0);
  for (let frame = 0; frame < 5; frame++) {
    const before = all.map(texture => texture.image.pixels), clayNow = clay.image.pixels;
    library.setStudio({ ...dim, strength: 0.5 + 0.01 * (frame + 1) }, shown, true);
    const changed = all.map((texture, i) => texture.image.pixels !== before[i]);
    assert.equal(changed.filter(Boolean).length, 3, `frame ${frame}: three pictures`);
    changed.forEach((did, i) => { if (did) turns[i]++; });
    assert.equal(clay.image.pixels, clayNow, 'one not shown waits');
  }
  assert.deepEqual(turns, [3, 3, 3, 3, 3], 'each of the five shown in its turn: three frames of five');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(later, 2, 'nothing follows while it moves');
  const settled = { ...dim, strength: 0.7 };
  library.setStudio(settled, shown, false);
  for (const [i, texture] of [white, gold].entries()) assert.deepEqual(texture.image.pixels, bakeCeramic([MATCAP_STAND_INS.white, MATCAP_STAND_INS.gold][i], CERAMIC_SIZE, settled));
  await told(3);
  assert.equal(later, 3); assert.deepEqual(clay.image.pixels, bakeCeramic(MATCAP_STAND_INS.redClay, CERAMIC_SIZE, settled));
  // Released: no longer baked (its owner draws it again); those kept are, and pruning never takes them.
  library.release(clay);
  const left = clay.image.pixels;
  library.setStudio(dim, new Set([clay, white]), false);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(clay.image.pixels, left); assert.ok(!library.adopts(clay));
  library.prune(new Set());
  assert.ok(library.adopts(white) && library.adopts(gold));
  // Released while its turn was still to come: left alone.
  library.setStudio(settled, new Set(), false); library.release(gold); library.release(white);
  const kept = gold.image.pixels, whiteKept = white.image.pixels;
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(gold.image.pixels, kept); assert.equal(white.image.pixels, whiteKept);
});

// Paste (src/main.ts placeCopies and src/main-arrange.ts pasteSelection, the actual ones run without WebGL, as relief.test.mjs runs
// Emboss): the clipboard keeps copies of the materials it was given, so by the time they are pasted a ceramic's
// picture may have been lit by an earlier studio while nothing showed it, or let go to make room.
const { default: ts } = await import('typescript');
const mainSource = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
const arrangeSource = readFileSync(new URL('../src/main-arrange.ts', import.meta.url), 'utf8');
const pasteJS = ts.transpileModule(mainSource.slice(mainSource.indexOf('  function placeCopies('), mainSource.indexOf('  function removeObjects('))
  + arrangeSource.slice(arrangeSource.indexOf('  function pasteSelection() {'), arrangeSource.indexOf('  // Shift+drag on a transform handle')),
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const { relinkCopies, leaveIsolationBehind } = await load('object-copies');
// (Compared without a diff: one of two pictures' bytes is long to write out.)
const samePixels = (a, b) => a.length === b.length && a.every((value, i) => value === b[i]);
/** A scene with a pot glazed celadon, its clipboard (as copySelection fills it), and Paste. */
function pasting(library) {
  const pot = new THREE.Mesh(new THREE.BufferGeometry(), library.material(preset('celadon')));
  pot.userData = { kind: 'stl', shading: 'ceramic', parentId: null };
  const objects = [pot], entry = pot.clone(false);
  entry.material = pot.material.clone(); entry.userData.sourceId = pot.uuid; entry.userData.clipboardSelected = true;
  const paste = () => {
    const before = objects.length;
    const dependencies = { clipboard: [entry], objects, ceramics: library, ceramicOf, relinkCopies, leaveIsolationBehind, history: null, beginEdit() {}, registerObject: mesh => objects.push(mesh),
      modifiers: { update() {} }, selection: { select() {} }, updateObjectCount() {}, commitEdit() {} };
    new Function(...Object.keys(dependencies), `${pasteJS}; return pasteSelection;`)(...Object.values(dependencies))();
    return objects.slice(before);
  };
  return { pot, objects, paste, shown: () => new Set(objects.map(mesh => mesh.material.matcap)) };
}

test('a glaze pasted after the light changed is lit as the scene is now, not as it was when copied', () => {
  const library = createCeramicLibrary(), { pot, paste, shown } = pasting(library);
  // Copied, then the pot takes another glaze and the light changes: nothing shows the celadon picture, so it waits.
  pot.material = library.material(preset('copper'));
  const dim = { ...DEFAULT_STUDIO, lights: DEFAULT_STUDIO.lights.slice(0, 1), strength: 0.5 };
  library.setStudio(dim, shown(), false);
  const [copy] = paste();
  assert.deepEqual(ceramicOf(copy.material), parseCeramic(preset('celadon')), 'the copy keeps its glaze');
  assert.ok(samePixels(copy.material.matcap.image.pixels, bakeCeramic(preset('celadon'), CERAMIC_SIZE, dim)), 'lit by the light as it is now');
});

test('a glaze pasted after its picture was let go follows the light again', () => {
  const library = createCeramicLibrary(), { pot, paste, shown } = pasting(library);
  // Copied, then other glazes tried on the pot: the celadon picture, shown by nothing, is let go among the oldest.
  for (let i = 0; i < 20; i++) pot.material = library.material({ color: '#808080', finish: i / 100, glaze: 0, metal: 0, lustre: 0 });
  library.prune(shown());
  const [copy] = paste();
  const warm = { ...DEFAULT_STUDIO, strength: 0.8 };
  library.setStudio(warm, shown(), false);
  assert.ok(samePixels(copy.material.matcap.image.pixels, bakeCeramic(preset('celadon'), CERAMIC_SIZE, warm)), 'a light change reaches it');
  assert.equal(copy.material.matcap, library.texture(preset('celadon')), 'it shows the library\'s picture of its glaze');
});

test('a glaze pasted while its picture is up to date shares that picture, and nothing is drawn again', () => {
  const library = createCeramicLibrary(), { pot, paste } = pasting(library);
  const picture = pot.material.matcap, drawn = picture.image.pixels;
  const [copy] = paste();
  assert.equal(copy.material.matcap, picture, 'the original\'s own picture');
  assert.equal(picture.image.pixels, drawn, 'not drawn again');
});
