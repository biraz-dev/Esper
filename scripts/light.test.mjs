import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// The light ball's model (src/light.ts): where a matcap's key light is, the
// light on the ball as the matcaps turn and scale, matcaps turned in place,
// and the settings as stored.
const {
  DEFAULT_LIGHT, BALL_LIMIT, MATCAP_SCALE, LIGHT_SIZE_MAX, parseLight, keyLightFrom, ballPoint, moveOnBall, ballDirection, worldLight, pinnedOnBall, transformMatcap,
} = await load('light');

// A matcap as materials.ts bakes the white one: a soft Lambert light from
// above and to the left (-0.4, 0.6, 0.69), and optionally a small glint.
function matcap(size = 128, glint = null) {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const nx = 2 * (x + 0.5) / size - 1, ny = 1 - 2 * (y + 0.5) / size, nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
    let shade = 0.28 + 0.68 * Math.max(0, -0.4 * nx + 0.6 * ny + 0.69 * nz);
    if (glint && Math.hypot(nx - glint.x, ny - glint.y) < 0.03) shade = 1;
    const i = (y * size + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = Math.round(Math.min(1, shade) * 255); data[i + 3] = 255;
  }
  return data;
}
const near = (actual, expected, tolerance, message) => assert(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} against ${expected}`);

test('a matcap\'s key light: its broad lobe\'s brightest spot, not a small glint', () => {
  const key = keyLightFrom(matcap(), 128, 128);
  near(key.x, -0.4, 0.05, 'x'); near(key.y, 0.6, 0.05, 'y');
  const glinted = keyLightFrom(matcap(128, { x: 0.5, y: -0.3 }), 128, 128);
  near(glinted.x, -0.4, 0.06, 'a glint elsewhere: x'); near(glinted.y, 0.6, 0.06, 'y');
});

test('the light on the ball: the key light turned with the matcaps, as far out as they show it or as set', () => {
  const key = { x: -0.4, y: 0.6 }, r = Math.hypot(key.x, key.y);
  const home = ballPoint(DEFAULT_LIGHT, key);
  near(home.x, key.x, 1e-9, 'unturned'); near(home.y, key.y, 1e-9, 'unturned');
  const quarter = ballPoint({ ...DEFAULT_LIGHT, rotation: Math.PI / 2 }, key);
  near(quarter.x, -key.y, 1e-9, 'a quarter turn counterclockwise'); near(quarter.y, key.x, 1e-9, 'y');
  // Scaled up, the matcap's light shows farther out (lower), within the rim.
  const scaled = ballPoint({ ...DEFAULT_LIGHT, scale: 1.25 }, key);
  near(Math.hypot(scaled.x, scaled.y), r * 1.25, 1e-9, 'scaled');
  near(Math.hypot(...Object.values(ballPoint({ ...DEFAULT_LIGHT, scale: 2 }, key))), BALL_LIMIT, 1e-9, 'kept inside the rim');
  // Moved on the ball: the matcaps turn with it, and the light stays where it was put.
  for (const [x, y] of [[0.5, 0.2], [-0.1, -0.7], [0.9, 0], [0.01, 0.02]]) {
    const moved = moveOnBall(DEFAULT_LIGHT, key, x, y), back = ballPoint(moved, key);
    near(back.x, x, 1e-9, `back to (${x}, ${y})`); near(back.y, y, 1e-9, 'y');
    assert(moved.rotation > -Math.PI - 1e-9 && moved.rotation <= Math.PI + 1e-9, 'within one turn either way');
  }
  assert.equal(moveOnBall(DEFAULT_LIGHT, key, 0.99, 0).elevation, BALL_LIMIT, 'no lower than the rim allows');
});

test('the light\'s direction: the normal facing it on the ball, turned with the view unless pinned', () => {
  const up = ballDirection({ x: 0, y: 0.6 });
  near(up.length(), 1, 1e-12, 'unit'); near(up.y, 0.6, 1e-12, 'y'); near(up.z, 0.8, 1e-12, 'toward the eye');
  const camera = new THREE.PerspectiveCamera(); camera.position.set(5, 0, 0); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const key = { x: 0, y: 0.6 };
  const follows = worldLight({ ...DEFAULT_LIGHT, elevation: 0.6 }, key, camera);
  // Seen from +x, toward the eye is +x in the world, and up is up.
  near(follows.x, 0.8, 1e-9, 'toward this eye'); near(follows.y, 0.6, 1e-9, 'up');
  const pinned = worldLight({ ...DEFAULT_LIGHT, pinned: true, world: [0, 1, 1] }, key, camera);
  near(pinned.y, Math.SQRT1_2, 1e-9, 'pinned: as stored, unit'); near(pinned.z, Math.SQRT1_2, 1e-9, 'z');
  // A pinned light shows on the ball where it is from this view, and behind it when it is.
  const shown = pinnedOnBall(new THREE.Vector3(0.8, 0.6, 0), camera);
  near(shown.y, 0.6, 1e-9, 'shown up'); assert.equal(shown.front, true);
  assert.equal(pinnedOnBall(new THREE.Vector3(-1, 0, 0), camera).front, false, 'behind the ball');
});

test('a matcap turned and scaled in place: its light moves with it', () => {
  const size = 128, source = matcap(size), out = new Uint8ClampedArray(source.length);
  transformMatcap(source, out, size, size, 0, 1);
  // (Where the shaders read: up to 0.99 of the radius; the rim's last pixel takes the colour just inside it.)
  let largest = 0;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    if (Math.hypot(2 * (x + 0.5) / size - 1, 1 - 2 * (y + 0.5) / size) > 0.98) continue;
    for (let k = 0; k < 4; k++) { const i = (y * size + x) * 4 + k; largest = Math.max(largest, Math.abs(out[i] - source[i])); }
  }
  assert(largest <= 1, `unturned and unscaled, the same picture (within rounding): ${largest}`);
  transformMatcap(source, out, size, size, Math.PI / 2, 1);
  const turned = keyLightFrom(out, size, size);
  near(turned.x, -0.6, 0.06, 'a quarter turn: x'); near(turned.y, -0.4, 0.06, 'y');
  // (Scaled up, it moves out: here still within the 0.9 of the ball the detector looks in.)
  transformMatcap(source, out, size, size, 0, 1.15);
  const scaled = keyLightFrom(out, size, size);
  near(scaled.x, -0.4 * 1.15, 0.06, 'scaled: x'); near(scaled.y, 0.6 * 1.15, 0.06, 'y');
  // Scaled down, the rim's colour fills the ball's edge (no black ring).
  transformMatcap(source, out, size, size, 0, 0.5);
  const edge = (size / 2 * size + 1) * 4; // left edge, middle row
  assert(out[edge] > 40, `the rim's colour, not black: ${out[edge]}`);
});

test('stored settings are read back checked, each in range', () => {
  assert.deepEqual(parseLight(null), DEFAULT_LIGHT);
  assert.deepEqual(parseLight('not json'), DEFAULT_LIGHT);
  const odd = parseLight(JSON.stringify({ rotation: 'x', scale: 9, elevation: 3, shadow: 'yes', size: -4, strength: 2, pinned: true, world: [0, 0, 0] }));
  assert.equal(odd.rotation, DEFAULT_LIGHT.rotation); assert.equal(odd.scale, MATCAP_SCALE[1]); assert.equal(odd.elevation, BALL_LIMIT);
  assert.equal(odd.shadow, DEFAULT_LIGHT.shadow); assert.equal(odd.size, 0); assert.equal(odd.strength, 1);
  assert.equal(odd.pinned, false, 'pinned with no direction: not pinned'); assert.equal(odd.world, null);
  const kept = parseLight(JSON.stringify({ ...DEFAULT_LIGHT, on: false, rotation: 1, scale: 0.75, elevation: 0.3, shadow: false, size: LIGHT_SIZE_MAX, strength: 0.25, pinned: true, world: [1, 2, 3] }));
  const unit = [1, 2, 3].map(v => v / Math.hypot(1, 2, 3));
  assert.deepEqual({ ...kept, world: null }, { ...DEFAULT_LIGHT, on: false, rotation: 1, scale: 0.75, elevation: 0.3, shadow: false, size: LIGHT_SIZE_MAX, strength: 0.25, pinned: true, world: null });
  kept.world.forEach((v, k) => assert.ok(Math.abs(v - unit[k]) < 1e-12, 'a pinned direction is kept as a unit vector'));
  // (However long it was stored as: neither overflowing nor coming to nothing.)
  for (const [stored, expected] of [[[1e200, 0, 0], [1, 0, 0]], [[0, -3e-5, 0], [0, -1, 0]], [[1e160, 1e160, 0], [Math.SQRT1_2, Math.SQRT1_2, 0]]]) {
    const read = parseLight(JSON.stringify({ pinned: true, world: stored }));
    assert.equal(read.pinned, true);
    read.world.forEach((v, k) => assert.ok(Math.abs(v - expected[k]) < 1e-12, `${stored} read as ${read.world}`));
    assert.ok(Math.abs(worldLight(read, { x: 0, y: 0 }, new THREE.PerspectiveCamera()).length() - 1) < 1e-9);
  }
  // The light is on unless a setting says off (settings stored before it could be turned off: on).
  assert.equal(DEFAULT_LIGHT.on, true);
  assert.equal(parseLight(JSON.stringify({ shadow: false })).on, true);
  assert.equal(parseLight(JSON.stringify({ on: 'no' })).on, true);
});

test('matcaps of one size turned together are each as turned alone', async () => {
  const { transformMatcaps } = await load('light');
  const size = 64, first = matcap(size), second = matcap(size, { x: 0.4, y: 0.3 }).map((v, i) => i % 4 === 1 ? 255 - v : v);
  for (const [rotation, scale] of [[0.7, 1], [-2.1, 0.6], [3, 2], [0, 1.4], [1e-3, 0.999]]) {
    const alone = [first, second].map(source => { const out = new Uint8ClampedArray(source.length); transformMatcap(source, out, size, size, rotation, scale); return out; });
    const together = [new Uint8ClampedArray(first.length), new Uint8ClampedArray(second.length)];
    transformMatcaps([first, second], together, size, size, rotation, scale);
    assert.deepEqual(together, alone, `turned ${rotation}, scaled ${scale}`);
    assert.notDeepEqual(together[0], together[1]);
  }
});

test('matcaps made later join the turn: drawn turned at once, turned with the rest, and let go', async () => {
  const { createMatcapTransform } = await load('light');
  const size = 32, picture = matcap(size);
  const canvas = data => {
    let pixels = data.slice();
    return { width: size, height: size, get pixels() { return pixels; }, getContext: () => ({
      getImageData: () => ({ data: pixels.slice() }), createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: image => { pixels = image.data.slice(); } }) };
  };
  const turned = (rotation, scale) => { const out = new Uint8ClampedArray(picture.length); transformMatcap(picture, out, size, size, rotation, scale); return out; };
  const first = new THREE.CanvasTexture(canvas(picture)), transform = createMatcapTransform([first]);
  transform.set(0.5, 1.5);
  assert.deepEqual(first.image.pixels, turned(0.5, 1.5));
  // Its canvas as drawn now is its picture; drawn turned at once.
  const later = new THREE.CanvasTexture(canvas(picture));
  transform.add(later);
  assert.deepEqual(later.image.pixels, turned(0.5, 1.5));
  // Or a picture given (a ceramic's bake), the canvas's own ignored.
  const given = new THREE.CanvasTexture(canvas(new Uint8ClampedArray(picture.length)));
  transform.add(given, picture.slice());
  assert.deepEqual(given.image.pixels, turned(0.5, 1.5));
  assert.throws(() => transform.add(given, new Uint8ClampedArray(4)), /fill its canvas/);
  transform.set(-0.2, 1);
  for (const texture of [first, later, given]) assert.deepEqual(texture.image.pixels, turned(-0.2, 1));
  // Let go, it keeps its canvas as drawn; a key light read is not taken in.
  transform.remove(later); transform.set(0, 1);
  assert.deepEqual(later.image.pixels, turned(-0.2, 1));
  assert.deepEqual(first.image.pixels, picture);
  const other = new THREE.CanvasTexture(canvas(picture));
  transform.keyLight(other);
  assert.ok(!transform.has(other) && !transform.has(later) && transform.has(given));
});

test('the fill, the rim and the environment are read back checked; settings kept before them take the defaults', async () => {
  const { parseLight, DEFAULT_LIGHT, DEFAULT_FILL, DEFAULT_RIM, BACK_LIMIT, STUDIO_SIZE_MAX } = await load('light');
  const before = parseLight(JSON.stringify({ on: true, rotation: 0.5, scale: 1, elevation: null, shadow: true, size: 8, strength: 0.5, pinned: false, world: null }));
  assert.deepEqual(before.fill, DEFAULT_FILL); assert.deepEqual(before.rim, DEFAULT_RIM);
  assert.equal(before.environment, 'simple'); assert.equal(before.keyIntensity, 1);
  const odd = parseLight(JSON.stringify({ ...DEFAULT_LIGHT, keyIntensity: 9, keyWarmth: -5, environment: '../etc', environmentStrength: -1, environmentTurn: -30,
    fill: { on: 'yes', x: 4, y: 3, intensity: 3, warmth: 2, size: 500 }, rim: 'gone' }));
  assert.equal(odd.keyIntensity, 2); assert.equal(odd.keyWarmth, -1);
  assert.equal(odd.environment, 'simple', 'only a plain id'); assert.equal(odd.environmentStrength, 0); assert.equal(odd.environmentTurn, 330);
  assert.equal(odd.fill.on, DEFAULT_FILL.on); assert.equal(odd.fill.intensity, 2); assert.equal(odd.fill.warmth, 1); assert.equal(odd.fill.size, STUDIO_SIZE_MAX);
  assert.ok(Math.abs(Math.hypot(odd.fill.x, odd.fill.y) - BACK_LIMIT) < 1e-12, 'kept within the ring');
  assert.deepEqual(odd.rim, DEFAULT_RIM);
});

test('a light on the ball faces the eye; on the ring around it, it is behind, round to straight behind at its edge', async () => {
  const { ballToDirection, directionToBall, BACK_LIMIT } = await load('light');
  const close = (a, b, message) => a.forEach((v, i) => near(v, b[i], 1e-9, `${message} ${i}`));
  close(ballToDirection(0, 0), [0, 0, 1], 'the middle: toward the eye');
  close(ballToDirection(0.6, 0), [0.6, 0, 0.8], 'within the ball: its normal');
  close(ballToDirection(1, 0), [1, 0, 0], 'the edge: beside');
  close(ballToDirection(0, BACK_LIMIT), [0, 0, -1], 'the ring\'s edge: behind');
  const [x, y, z] = ballToDirection(1 + (BACK_LIMIT - 1) / 2, 0);
  near(Math.atan2(x, z) * 180 / Math.PI, 135, 1e-9, 'half way round the ring: 135° from the eye');
  near(y, 0, 1e-12, 'in its plane');
  for (const [px, py] of [[0.3, -0.2], [0.9, 0.1], [1.1, 0.3], [-0.2, -1.3], [0.99, 0.85]]) {
    const back = directionToBall(ballToDirection(px, py));
    near(back.x, px, 1e-9, 'round trip x'); near(back.y, py, 1e-9, 'round trip y');
  }
});

test('the studio lights ceramics from the key the shadows come from, the fill and the rim where they are', async () => {
  const { DEFAULT_LIGHT, studioOf, ballPoint, ballDirection, ballToDirection } = await load('light');
  const { DEFAULT_STUDIO } = await load('ceramic');
  const key = { x: -0.4, y: 0.6 }, settings = { ...DEFAULT_LIGHT, rotation: 0.7, elevation: 0.5 };
  const studio = studioOf(settings, key, null);
  const shadow = ballDirection(ballPoint(settings, key));
  [shadow.x, shadow.y, shadow.z].forEach((v, i) => near(studio.lights[0].direction[i], v, 1e-9, `the key is the shadows' light ${i}`));
  near(studio.lights[0].radius, settings.size * Math.PI / 360, 1e-12, 'its size the shadows\' size');
  ballToDirection(settings.fill.x, settings.fill.y).forEach((v, i) => near(studio.lights[1].direction[i], v / Math.hypot(...ballToDirection(settings.fill.x, settings.fill.y)), 1e-9, `fill ${i}`));
  assert.equal(studio.lights.length, 3);
  assert.equal(studioOf({ ...settings, fill: { ...settings.fill, on: false } }, key, null).lights.length, 2, 'a light off is left out');
  assert.equal(studioOf({ ...settings, on: false }, key, null), DEFAULT_STUDIO, 'the light off: the simple studio');
  const room = { levels: [] };
  near(studioOf({ ...settings, environmentTurn: 90 }, key, room).turn, Math.PI / 2, 1e-12, 'the turn in radians');
  // (Without an environment there is nothing to turn: a turn kept from another studio makes no other studio of the simple one.)
  assert.equal(studioOf({ ...settings, environmentTurn: 90 }, key, null).turn, 0);
  // An environment that stays put in the world: the studio says where the view stands in it, the camera's right, up and
  // back in the world; one that follows the view says nothing of it, nor does one with no camera to ask.
  const camera = new THREE.PerspectiveCamera(); camera.position.set(3, 2, 1); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const e = camera.matrixWorld.elements;
  assert.equal(DEFAULT_LIGHT.environmentFixed, false);
  assert.equal(studioOf(settings, key, room, camera).view, undefined);
  assert.deepEqual(studioOf({ ...settings, environmentFixed: true }, key, room, camera).view, [e[0], e[1], e[2], e[4], e[5], e[6], e[8], e[9], e[10]]);
  assert.deepEqual(studioOf({ ...settings, environmentFixed: true }, key, null, camera).view, [e[0], e[1], e[2], e[4], e[5], e[6], e[8], e[9], e[10]], 'the simple studio\'s sky too');
  assert.equal(studioOf({ ...settings, environmentFixed: true }, key, room).view, undefined);
  // (Kept with the other settings, as a yes or a no.)
  assert.equal(parseLight(JSON.stringify({ environmentFixed: true })).environmentFixed, true);
  assert.equal(parseLight(JSON.stringify({ environmentFixed: 'yes' })).environmentFixed, false);
});

test('a room\'s lights in words: how broad, where in the view, how much of the room\'s light', async () => {
  const { whereabouts, describeRoomLights, parseLight, DEFAULT_LIGHT } = await load('light');
  const unit = v => { const l = Math.hypot(...v); return v.map(c => c / l); };
  assert.equal(whereabouts([0, 1, 0]), 'above'); assert.equal(whereabouts([0, -1, 0]), 'below');
  assert.equal(whereabouts(unit([0, 0.6, 0.8])), 'above'); assert.equal(whereabouts([0, 0, 1]), 'in front');
  assert.equal(whereabouts(unit([-0.7, 0.1, 0.7])), 'the left'); assert.equal(whereabouts(unit([0.6, 0.6, 0.5])), 'the upper right');
  assert.equal(whereabouts(unit([0.7, -0.6, 0.3])), 'the lower right');
  assert.equal(whereabouts([0, 0, -1]), 'behind'); assert.equal(whereabouts(unit([-0.6, 0.5, -0.6])), 'behind, upper left');
  const light = (direction, degrees, share) => ({ direction: unit(direction), light: { radius: degrees * Math.PI / 180, share } });
  assert.equal(describeRoomLights([light([0, 1, 0.03], 46, 0.68)]), 'Its own light: a broad light from above (68% of its light). The rest comes from all round.');
  assert.equal(describeRoomLights([light([0.6, 0.55, 0.6], 13, 0.28), light([-0.6, 0.55, -0.6], 13, 0.07), light([0.1, 0.2, -0.97], 3, 0.06)]),
    'Its own lights: a light from the upper right (28% of its light), a light from behind, upper left (7%) and a small light from behind (6%). The rest comes from all round.');
  // Lights that read alike are said together.
  assert.equal(describeRoomLights([light([-0.8, 0.1, 0.6], 15, 0.3), light([0, 0.9, 0.4], 25, 0.13), light([-0.9, 0, 0.4], 11, 0.06)]),
    'Its own lights: two lights from the left (30% and 6% of its light) and a light from above (13%). The rest comes from all round.');
  // A light most of a hemisphere wide has a side, not a place; wider still it comes from all round.
  assert.match(describeRoomLights([light([0.5, 0.8, 0.3], 68, 0.68)]), /^Its own light: a very broad light from above \(68% of its light\)\./);
  assert.match(describeRoomLights([light([-0.9, 0.3, 0.3], 70, 0.5)]), /a very broad light from the left/);
  assert.match(describeRoomLights([light([0.3, 0.2, -0.9], 90, 0.72)]), /a very broad light from all round \(72% of its light\)/);
  // An ordinary picture's lamps are clipped to white: said.
  assert.match(describeRoomLights([light([0, 1, 0], 30, 0.4)], 1, true), /The rest comes from all round\. This picture's brightest parts are clipped to white/);
  assert.match(describeRoomLights([], 1, true), /shadows of its own\. This picture's brightest parts are clipped/);
  assert.doesNotMatch(describeRoomLights([light([0, 1, 0], 30, 0.4)]), /clipped/);
  assert.match(describeRoomLights([]), /from all round: nothing in it is bright enough/);
  // Turned down to nothing, it gives no light (its lights are still there).
  assert.equal(describeRoomLights([light([0, 1, 0], 46, 0.68)], 0), 'At 0% it gives no light.');
  // Whether the room's lights cast shadows: kept, on unless set off, on in settings kept before it.
  assert.equal(DEFAULT_LIGHT.roomShadows, true);
  assert.equal(parseLight(JSON.stringify({ ...DEFAULT_LIGHT, roomShadows: false })).roomShadows, false);
  assert.equal(parseLight(JSON.stringify({ ...DEFAULT_LIGHT, roomShadows: 'no' })).roomShadows, true);
  const { roomShadows: _, ...before } = DEFAULT_LIGHT;
  assert.equal(parseLight(JSON.stringify(before)).roomShadows, true);
});

test('a matcap an environment lights is held: not turned while another draws it, its own picture kept for the key and for its return', async () => {
  const { createMatcapTransform, parseLight, DEFAULT_LIGHT } = await load('light');
  const size = 32, picture = matcap(size);
  const canvas = data => {
    let pixels = data.slice();
    return { width: size, height: size, get pixels() { return pixels; }, set pixels(value) { pixels = value; }, getContext: () => ({
      getImageData: () => ({ data: pixels.slice() }), createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: image => { pixels = image.data.slice(); } }) };
  };
  const turned = (rotation, scale) => { const out = new Uint8ClampedArray(picture.length); transformMatcap(picture, out, size, size, rotation, scale); return out; };
  const white = new THREE.CanvasTexture(canvas(picture)), clay = new THREE.CanvasTexture(canvas(picture)), transform = createMatcapTransform([white, clay]);
  const home = transform.keyLight(white);
  // Held, and drawn by another (a bake in the room's light): a turn of the key leaves it alone, the others turn.
  transform.hold(white);
  const bake = new Uint8ClampedArray(picture.length).fill(77);
  white.image.pixels = bake.slice();
  assert.equal(transform.set(0.5, 1.5), true);
  assert.deepEqual(white.image.pixels, bake, 'the bake left as it is');
  assert.deepEqual(clay.image.pixels, turned(0.5, 1.5));
  // The key's place is still read from its own picture, not the bake.
  assert.deepEqual(transform.keyLight(white), home);
  assert.ok(transform.has(white));
  // Released: its own picture again, turned and scaled as the others are now.
  transform.release(white);
  assert.deepEqual(white.image.pixels, turned(0.5, 1.5));
  transform.set(0, 1);
  assert.deepEqual(white.image.pixels, picture);
  // Released twice, or one never held, or one it does not know: nothing.
  const before = clay.image.pixels;
  transform.release(white); transform.release(clay);
  assert.equal(clay.image.pixels, before);
  const stranger = new THREE.CanvasTexture(canvas(picture));
  transform.hold(stranger); transform.release(stranger);
  assert.ok(!transform.has(stranger));
  // Whether an environment lights the matcaps: kept, on unless set off, on in settings kept before it.
  assert.equal(DEFAULT_LIGHT.matcapsInRoom, true);
  assert.equal(parseLight(JSON.stringify({ ...DEFAULT_LIGHT, matcapsInRoom: false })).matcapsInRoom, false);
  assert.equal(parseLight(JSON.stringify({ ...DEFAULT_LIGHT, matcapsInRoom: 0 })).matcapsInRoom, true);
  const { matcapsInRoom: _, ...earlier } = DEFAULT_LIGHT;
  assert.equal(parseLight(JSON.stringify(earlier)).matcapsInRoom, true);
});

test('a view that has only just stopped turning has not rested: an environment that stays put settles a moment later', async () => {
  const { VIEW_REST_MS, viewRestLeft } = await load('light');
  assert.ok(VIEW_REST_MS >= 200 && VIEW_REST_MS <= 500, 'longer than the pause between strokes, shorter than a wait one notices');
  assert.equal(viewRestLeft(1000, 1000), VIEW_REST_MS, 'stopped this instant: all of it to wait');
  assert.equal(viewRestLeft(1000 + VIEW_REST_MS / 2, 1000), VIEW_REST_MS / 2);
  assert.equal(viewRestLeft(1000 + VIEW_REST_MS, 1000), 0, 'rested');
  assert.equal(viewRestLeft(5000, 1000), 0);
  assert.equal(viewRestLeft(1100, 1000, 50), 0, 'a rest of its own');
});
