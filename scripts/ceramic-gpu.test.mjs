import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// Ceramics' pictures lit on the graphics card (src/ceramic-gpu.ts): what the
// shader is told, that the card's picture is trusted only where it agrees
// with the processor's, and how the library uses it (src/ceramic-materials.ts).
// The shader itself runs in the browser tests (scripts/browser/ceramic.spec.mjs).

// A 2D canvas, enough of one for the library.
function fakeCanvas(width = 256, height = width) {
  let pixels = new Uint8ClampedArray(width * height * 4);
  return {
    width, height, get pixels() { return pixels; },
    getContext: () => ({
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
      putImageData: image => { pixels = image.data.slice(); },
    }),
  };
}
globalThis.document ??= { createElement: () => fakeCanvas() };
const { CERAMIC_FRAGMENT, PAINTER_LIGHTS, PAINT_CHECK, PAINT_CHECK_SIDE, PAINT_CHECK_MEAN, PAINT_CHECK_MOST, ceramicUniforms, paintDifference, createCheckedPainter } = await load('ceramic-gpu');
const { CERAMIC_PRESETS, DEFAULT_STUDIO, COAT_ROUGHNESS, FILM, bakeCeramic, linearColor, roughnessOf, studioLight } = await load('ceramic');
const { prefilterEnvironment, roughnessLevel, roughnessShare, diffuseTerms, diffuseLight } = await load('environment-map');
const { createCeramicLibrary, CERAMIC_SIZE } = await load('ceramic-materials');
const preset = id => CERAMIC_PRESETS.find(entry => entry.id === id);
// A small room: dim all round, a bright window to one side.
const room = (() => {
  const width = 64, height = 32, data = new Float32Array(width * height * 3).fill(0.1);
  for (let x = 40; x < 48; x++) for (let y = 8; y < 16; y++) data.fill(12, (y * width + x) * 3, (y * width + x) * 3 + 3);
  return prefilterEnvironment({ width, height, data });
})();

test('the shader is told what the bake works out before its pixels: the ceramic, each light, the environment\'s turn and the levels its roughness reads between', () => {
  const celadon = preset('celadon');
  const studio = { lights: [studioLight([-0.4, 0.6, 0.69], 1.2, 0.3, 12), studioLight([0.8, 0.05, 0.6], 0.2, -0.3, 30)], environment: room, strength: 0.8, turn: 0.4 };
  const u = ceramicUniforms(celadon, studio);
  assert.deepEqual(u.base, linearColor(celadon.color));
  assert.deepEqual([u.finish, u.glaze, u.metal, u.lustre], [celadon.finish, celadon.glaze, celadon.metal, celadon.lustre]);
  assert.equal(u.lightCount, 2); assert.equal(u.lightDirection.length, PAINTER_LIGHTS * 3); assert.equal(u.lightRadius.length, PAINTER_LIGHTS);
  assert.deepEqual(u.lightDirection.slice(0, 6), [...studio.lights[0].direction, ...studio.lights[1].direction]);
  assert.deepEqual(u.lightColor.slice(3, 6), studio.lights[1].color); assert.deepEqual(u.lightDirection.slice(6), [0, 0, 0], 'no third light');
  assert.deepEqual(u.lightRadius, [studio.lights[0].radius, studio.lights[1].radius, 0]);
  assert.equal(u.strength, 0.8); assert.equal(u.room, 1);
  // What takes a view direction into the environment's frame: its turn about its vertical, a row an axis.
  const c = Math.cos(0.4), sn = Math.sin(0.4);
  [c, 0, -sn, 0, 1, 0, sn, 0, c].forEach((v, i) => assert.ok(Math.abs(u.frame[i] - v) < 1e-15, `frame ${i}`));
  // And, where the environment stays put in the world, the view's place in it first: here a camera looking straight down
  // (its right the world's x, its up the world's -z, its back the world's up), so the view's z is the room's up.
  const down = ceramicUniforms(celadon, { ...studio, turn: 0, view: [1, 0, 0, 0, 0, -1, 0, 1, 0] });
  assert.deepEqual(down.frame.map(v => v + 0), [1, 0, 0, 0, 0, 1, 0, -1, 0]);
  assert.match(CERAMIC_FRAGMENT, /uniform mat3 frame;/); assert.match(CERAMIC_FRAGMENT, /vec3 turned\(vec3 d\) \{ return frame \* d; \}/);
  assert.match(CERAMIC_FRAGMENT, /float up = turned\(n\)\.y, toward = turned\(r\)\.y;/, 'the simple studio\'s sky is the room\'s up too');
  const roughness = roughnessOf(celadon.finish);
  assert.equal(u.bodyLevel, roughnessLevel(room, roughness)); assert.equal(u.bodyShare, roughnessShare(room, roughness, u.bodyLevel));
  assert.equal(u.coatLevel, roughnessLevel(room, COAT_ROUGHNESS)); assert.equal(u.coatShare, roughnessShare(room, COAT_ROUGHNESS, u.coatLevel));
  assert.ok(u.bodyLevel + 1 < room.levels.length && u.coatLevel + 1 < room.levels.length, 'each reads a level and the next');
  // The simple studio: no environment's pictures are read. More lights than the studio has are left out.
  const simple = ceramicUniforms(celadon, { ...DEFAULT_STUDIO, lights: [...DEFAULT_STUDIO.lights, ...DEFAULT_STUDIO.lights] });
  assert.equal(simple.room, 0); assert.equal(simple.lightCount, PAINTER_LIGHTS); assert.deepEqual(simple.frame.map(v => v + 0), [1, 0, 0, 0, 1, 0, 0, 0, 1]);
  // The environment's diffuse light as the shader sums it: the processor's own, at any direction.
  const terms = diffuseTerms(room), out = new Float64Array(3);
  for (const [x, y, z] of [[0, 1, 0], [0.6, 0, 0.8], [-0.36, 0.48, -0.8]]) {
    const basis = [0.282095, 0.488603 * y, 0.488603 * z, 0.488603 * x, 1.092548 * x * y, 1.092548 * y * z, 0.315392 * (3 * z * z - 1), 1.092548 * x * z, 0.546274 * (x * x - y * y)];
    diffuseLight(room, x, y, z, out);
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(Math.max(0, basis.reduce((sum, b, k) => sum + terms[k * 3 + c] * b, 0)) - out[c]) < 1e-6);
  }
});

test('the shader carries the bake\'s own numbers: the glaze\'s roughness, the lustre\'s film, the curve to the screen', () => {
  assert.ok(CERAMIC_FRAGMENT.includes(`const float COAT = ${COAT_ROUGHNESS.toFixed(4)};`));
  assert.ok(CERAMIC_FRAGMENT.includes(`FILM_THICKNESS = ${FILM.thickness.toFixed(1)}`) && CERAMIC_FRAGMENT.includes(`FILM_F0 = ${FILM.f0.toFixed(4)}`) && CERAMIC_FRAGMENT.includes(`FILM_COLOUR = ${FILM.colour.toFixed(4)}`));
  assert.ok(CERAMIC_FRAGMENT.includes(`const vec3 WAVELENGTHS = vec3(${FILM.wavelengths.map(w => w.toFixed(1)).join(', ')});`));
  assert.match(CERAMIC_FRAGMENT, /0\.95 \+ \(0\.12 - 0\.95\) \* clamp\(finish, 0\.0, 1\.0\)/, 'roughnessOf');
  assert.match(CERAMIC_FRAGMENT, /x \* \(2\.51 \* x \+ 0\.03\) \/ \(x \* \(2\.43 \* x \+ 0\.59\) \+ 0\.14\)/, 'the filmic curve');
  assert.match(CERAMIC_FRAGMENT, /color \* 0\.85/);
  assert.ok(CERAMIC_FRAGMENT.includes(`uniform vec3 lightDirection[${PAINTER_LIGHTS}];`));
  // (Read between texels by hand, as the processor does: no filtering is asked of the card for these textures.)
  assert.equal((CERAMIC_FRAGMENT.match(/texelFetch\(/g) ?? []).length, 4); assert.doesNotMatch(CERAMIC_FRAGMENT, /texture2D\(|texture\(/);
});

test('two pictures are compared within the ball\'s rim: by how far they differ on average and at most', () => {
  const side = 16, a = new Uint8Array(side * side * 4).fill(100), b = a.slice();
  assert.deepEqual(paintDifference(a, b, side), { mean: 0, most: 0 });
  // A pixel in the middle 9 off in one colour.
  b[(8 * side + 8) * 4 + 1] = 109;
  const one = paintDifference(a, b, side);
  assert.equal(one.most, 9); assert.ok(one.mean > 0 && one.mean < 0.1);
  // The corners, outside the ball, do not count; nor does alpha.
  const c = a.slice(); c.fill(0, 0, 4); c[(8 * side + 8) * 4 + 3] = 0;
  assert.deepEqual(paintDifference(a, c, side), { mean: 0, most: 0 });
});

test('the card\'s pictures are shown only where one checked against the processor\'s agrees: once an environment, and never where it cannot be read', () => {
  const texture = {}, painted = [], said = [];
  let reads = 0, off = 0, unreadable = false;
  const painter = {
    read(settings, studio, side) {
      reads++;
      if (unreadable) return null;
      assert.deepEqual(settings, PAINT_CHECK); assert.equal(side, PAINT_CHECK_SIDE);
      return bakeCeramic(settings, side, studio).map(value => Math.min(255, value + off));
    },
    paint(target, settings, studio) { painted.push([target, settings, studio]); return true; },
  };
  const checked = createCheckedPainter(painter, state => said.push(state));
  const celadon = preset('celadon'), dim = { ...DEFAULT_STUDIO, strength: 0.5 };
  // The simple studio: checked on the first picture, painted from then on, whatever its lights.
  assert.equal(checked.paint(texture, celadon, DEFAULT_STUDIO), true); assert.equal(checked.paint(texture, celadon, dim), true);
  assert.equal(reads, 1); assert.equal(painted.length, 2); assert.deepEqual(painted[1], [texture, celadon, dim]);
  assert.deepEqual(said, [{ agrees: true, mean: 0, most: 0 }]);
  // An environment the card paints differently (every value 40 too bright): never painted there; the simple studio still is.
  off = 40;
  const lit = { ...DEFAULT_STUDIO, environment: room };
  assert.equal(checked.paint(texture, celadon, lit), false); assert.equal(checked.paint(texture, celadon, { ...lit, turn: 1 }), false);
  assert.equal(reads, 2, 'checked once'); assert.equal(painted.length, 2);
  assert.equal(said[1].agrees, false); assert.ok(said[1].mean > PAINT_CHECK_MEAN && said[1].most > PAINT_CHECK_MOST);
  assert.equal(checked.paint(texture, celadon, DEFAULT_STUDIO), true);
  // Within a level or so of rounding, it agrees.
  off = 1;
  assert.equal(checked.paint(texture, celadon, { ...DEFAULT_STUDIO, environment: prefilterEnvironment({ width: 8, height: 4, data: new Float32Array(96).fill(0.5) }) }), true);
  // A card that cannot be read back is not trusted.
  unreadable = true;
  assert.equal(checked.paint(texture, celadon, { ...DEFAULT_STUDIO, environment: prefilterEnvironment({ width: 8, height: 4, data: new Float32Array(96).fill(0.2) }) }), false);
  assert.deepEqual(said.at(-1), { agrees: false, mean: Infinity, most: Infinity });
});

test('with the card painting, every picture shown follows a light in each frame, at once when it settles; the canvases follow after, one at a time', async () => {
  let later = 0, can = true;
  const painted = [];
  const library = createCeramicLibrary({ onLater: () => later++, paint: (texture, settings, studio) => { if (!can) return false; painted.push([texture, settings, studio]); return true; } });
  const told = async count => { for (let waited = 0; later < count && waited < 5000; waited += 5) await new Promise(resolve => setTimeout(resolve, 5)); await new Promise(resolve => setTimeout(resolve, 20)); };
  // Five ceramics shown (more than the processor bakes in a frame) and one that is not.
  const looks = ['celadon', 'gloss', 'tenmoku', 'terracotta', 'porcelain'].map(id => preset(id) ?? CERAMIC_PRESETS[0]).filter((look, i, all) => all.indexOf(look) === i);
  const shownLooks = looks.length >= 4 ? looks : CERAMIC_PRESETS.slice(0, 5), hiddenLook = CERAMIC_PRESETS.find(look => !shownLooks.includes(look));
  const textures = shownLooks.map(look => library.texture(look)), hidden = library.texture(hiddenLook), shown = new Set(textures);
  const first = textures.map(texture => texture.image.pixels), hiddenFirst = hidden.image.pixels, versions = textures.map(texture => texture.version);
  // A light moving: each frame paints every picture shown with the studio as it then is; no canvas is drawn.
  for (const strength of [0.9, 0.8, 0.7]) {
    const studio = { ...DEFAULT_STUDIO, strength };
    painted.length = 0;
    assert.equal(library.setStudio(studio, shown, true), true);
    assert.deepEqual(painted.map(([texture]) => texture).sort((a, b) => a.id - b.id), [...textures].sort((a, b) => a.id - b.id), 'all of them, each once');
    assert.ok(painted.every(([texture, settings, lit]) => lit === studio && settings.color === shownLooks[textures.indexOf(texture)].color));
  }
  textures.forEach((texture, i) => { assert.equal(texture.image.pixels, first[i], 'canvas left'); assert.equal(texture.version, versions[i], 'and nothing sent to the card from it'); });
  // Settled: painted once more at once, then each canvas baked in full in its turn (and the page told of each).
  const settled = { ...DEFAULT_STUDIO, strength: 0.6 };
  painted.length = 0;
  assert.equal(library.setStudio(settled, shown, false), true);
  assert.equal(painted.length, textures.length); assert.equal(later, 0);
  textures.forEach((texture, i) => assert.equal(texture.image.pixels, first[i], 'no canvas baked in the settling call itself'));
  await told(textures.length);
  assert.equal(later, textures.length);
  textures.forEach((texture, i) => assert.deepEqual(texture.image.pixels, bakeCeramic(shownLooks[i], CERAMIC_SIZE, settled), 'its canvas is the settled studio\'s, in full'));
  assert.equal(hidden.image.pixels, hiddenFirst, 'one nothing shows waits until it is asked for');
  assert.deepEqual(library.texture(hiddenLook).image.pixels, bakeCeramic(hiddenLook, CERAMIC_SIZE, settled));
  // A picture asked for before its turn is baked then.
  library.setStudio({ ...DEFAULT_STUDIO, strength: 0.4 }, shown, false);
  assert.deepEqual(library.texture(shownLooks[0]).image.pixels, bakeCeramic(shownLooks[0], CERAMIC_SIZE, { ...DEFAULT_STUDIO, strength: 0.4 }));
  await told(later + textures.length - 1);
  // Where the card cannot paint, the processor does as before: a few small pictures a frame, all in full when settled.
  can = false; painted.length = 0;
  const before = textures.map(texture => texture.image.pixels);
  library.setStudio({ ...DEFAULT_STUDIO, strength: 0.3 }, shown, true);
  assert.equal(painted.length, 0);
  assert.equal(textures.filter((texture, i) => texture.image.pixels !== before[i]).length, 3, 'three quick pictures');
  library.setStudio({ ...DEFAULT_STUDIO, strength: 0.3 }, shown, false);
  textures.forEach((texture, i) => assert.deepEqual(texture.image.pixels, bakeCeramic(shownLooks[i], CERAMIC_SIZE, { ...DEFAULT_STUDIO, strength: 0.3 })));
  // The view turning in an environment that stays put (a studio a frame, the card's alone to paint): where the card
  // cannot, nothing is baked for the frames of the turn; the next call without it bakes them all, in full.
  const turning = { ...DEFAULT_STUDIO, strength: 0.25, view: [1, 0, 0, 0, 0, -1, 0, 1, 0] }, held = textures.map(texture => texture.image.pixels);
  assert.equal(library.setStudio(turning, shown, true, true), false);
  textures.forEach((texture, i) => assert.equal(texture.image.pixels, held[i], 'left as it was'));
  library.setStudio(turning, shown, false);
  textures.forEach((texture, i) => assert.deepEqual(texture.image.pixels, bakeCeramic(shownLooks[i], CERAMIC_SIZE, turning)));
  // Where it can, every picture shown is painted in each such frame.
  can = true; painted.length = 0;
  assert.equal(library.setStudio({ ...turning, strength: 0.2 }, shown, true, true), true); assert.equal(painted.length, textures.length);
});
