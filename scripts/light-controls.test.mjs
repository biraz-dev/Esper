import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { installPage } from './page-stand-in.mjs';

// The Light & environment sheet's controls (src/light-controls.ts) on a
// stand-in page: what the page is told to draw again as the controls move.
// A studio that lights nothing differently bakes nothing again; a light that
// moves is drawn quickly, then in full; the key put back takes its pinned
// direction with it; an environment that failed is tried again when chosen.

const { transformMatcap } = await load('light');

/** The sheet on a stand-in page, with a White and a Clay matcap and a camera looking from the front right. */
async function sheet({ stored = {}, fetch: fetched } = {}) {
  const page = installPage({ stored });
  const fetchBefore = globalThis.fetch;
  globalThis.fetch = fetched ?? (() => Promise.reject(new Error('Failed to fetch')));
  const { createLightControls } = await load('light-controls'), { createMatcapTransform } = await load('light'), { createEnvironments } = await load('environments');
  const size = 32, picture = new Uint8ClampedArray(size * size * 4);
  // (A soft light from the upper left on a ball.)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const nx = 2 * (x + 0.5) / size - 1, ny = 1 - 2 * (y + 0.5) / size, nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
    const lit = Math.max(0, -0.4 * nx + 0.6 * ny + 0.69 * nz) * 255;
    picture.set([lit, lit, lit, 255], (y * size + x) * 4);
  }
  const canvas = () => { const made = page.document.createElement('canvas'); made.width = size; made.height = size; made.getContext('2d').putImageData({ data: picture, width: size, height: size }); return made; };
  const white = new THREE.CanvasTexture(canvas()), clay = new THREE.CanvasTexture(canvas());
  const transform = createMatcapTransform([white, clay]);
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(3, 2, 5); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(true);
  const told = [], shown = new Set([white]);
  let controls = null, changes = 0;
  const environments = createEnvironments(id => controls?.environmentReady(id));
  controls = createLightControls({
    transform, greyball: white, camera: () => camera, environments,
    preview: (studio, pixels) => new Uint8ClampedArray(pixels * pixels * 4),
    onStudio: (studio, quick, matcaps) => told.push({ studio, quick, matcaps }),
    shown: () => shown,
    onChange: () => { changes++; },
  });
  page.frame(2);
  return { page, controls, environments, transform, white, clay, picture, size, camera, told, shown, $: page.$, changes: () => changes, close() { page.remove(); globalThis.fetch = fetchBefore; } };
}
const slide = (input, value) => { input.value = String(value); input.send('input'); };

test('the studio is baked again when its light changes, not when a control leaves every light as it was', async () => {
  const s = await sheet();
  try {
    assert.equal(s.told.length, 1, 'told of the studio once, at the start');
    assert.equal(s.told[0].quick, false);
    // The shadows' strength, the Shadows switch, Pin to world and the room's shadows change no light.
    for (const value of [90, 80, 70, 60]) { slide(s.$('#shadow-strength'), value); s.page.frame(); }
    s.$('#shadow-toggle').click(); s.page.frame();
    s.$('#light-pin').checked = true; s.$('#light-pin').send('change'); s.page.frame();
    s.$('#room-shadows').checked = false; s.$('#room-shadows').send('change'); s.page.frame();
    assert.equal(s.told.length, 1, 'nothing baked again');
    assert.equal(s.controls.settings.strength, 0.6); assert.equal(s.controls.settings.pinned, true);
    // The key's brightness, dragged: a quick picture each frame, then in full when let go.
    const before = s.controls.studio;
    slide(s.$('#light-intensity'), 120); s.page.frame();
    slide(s.$('#light-intensity'), 140); s.page.frame();
    assert.deepEqual(s.told.slice(1).map(call => call.quick), [true, true]);
    assert.notEqual(s.controls.studio, before);
    s.$('#light-intensity').send('change'); s.page.frame();
    assert.deepEqual(s.told.slice(1).map(call => call.quick), [true, true, false], 'settled in full');
    // Let go again with nothing changed: nothing more.
    s.$('#light-intensity').send('change'); s.page.frame();
    assert.equal(s.told.length, 4);
    // A press on the ball that moves nothing still settles what it drew quickly.
    const count = s.told.length;
    s.$('#light-ball').send('pointerdown', { clientX: 60, clientY: 50 }); s.page.frame();
    s.$('#light-ball').send('pointerup', {}); s.page.frame();
    assert.deepEqual(s.told.slice(count).map(call => call.quick), [true, false]);
  } finally { s.close(); }
});

test('while the key moves only the matcaps something shows are turned; the rest when it settles', async () => {
  const s = await sheet();
  try {
    const turned = () => { const out = new Uint8ClampedArray(s.picture.length); transformMatcap(s.picture, out, s.size, s.size, s.controls.settings.rotation, s.controls.settings.scale); return out; };
    s.$('#light-ball').send('pointerdown', { clientX: 110, clientY: 60 }); s.page.frame();
    assert.notEqual(s.controls.settings.rotation, 0);
    assert.deepEqual(s.white.image.pixels, turned(), 'the one shown, turned');
    assert.deepEqual(s.clay.image.pixels, s.picture, 'the one nothing shows, left for now');
    s.$('#light-ball').send('pointermove', { clientX: 100, clientY: 40 }); s.page.frame();
    assert.deepEqual(s.clay.image.pixels, s.picture);
    s.$('#light-ball').send('pointerup', {}); s.page.frame();
    assert.deepEqual(s.clay.image.pixels, turned(), 'settled: every matcap as turned');
    assert.deepEqual(s.white.image.pixels, turned());
  } finally { s.close(); }
});

test('a light dragged on the ball follows its own pointer only: another (a pen hovering, a second finger) neither steers it nor ends the drag', async () => {
  const s = await sheet();
  try {
    const ball = s.$('#light-ball'), now = () => JSON.stringify(s.controls.settings);
    ball.send('pointerdown', { clientX: 110, clientY: 60, pointerId: 1 }); s.page.frame();
    const held = now();
    ball.send('pointermove', { clientX: 40, clientY: 140, pointerId: 2, pointerType: 'pen', buttons: 0 }); s.page.frame();
    assert.equal(now(), held, 'the light does not jump to the pen');
    ball.send('pointerdown', { clientX: 40, clientY: 140, pointerId: 3, pointerType: 'touch' }); s.page.frame();
    ball.send('pointermove', { clientX: 50, clientY: 130, pointerId: 3, pointerType: 'touch' }); s.page.frame();
    ball.send('pointerup', { pointerId: 3, pointerType: 'touch' }); s.page.frame();
    assert.equal(now(), held, 'nor to a second finger');
    assert.equal(ball.classList.contains('dragging'), true, 'and the drag goes on');
    // Its own pointer still steers it, and its release ends the drag.
    ball.send('pointermove', { clientX: 100, clientY: 40, pointerId: 1 }); s.page.frame();
    assert.notEqual(now(), held);
    ball.send('pointerup', { pointerId: 1 }); s.page.frame();
    assert.equal(ball.classList.contains('dragging'), false);
  } finally { s.close(); }
});

test('the wheel and the arrow keys over the ball draw quickly, and in full a moment after the last', async () => {
  const s = await sheet();
  try {
    const count = s.told.length;
    for (const deltaY of [-60, -60, -60]) { s.$('#light-ball').send('wheel', { deltaY }); s.page.frame(); }
    // (A quick picture each turn that moves the key; none where it is already as far out as it shows.)
    const turns = s.told.slice(count).map(call => call.quick);
    assert.ok(turns.length >= 2 && turns.every(quick => quick), `quick pictures as the wheel turns: ${turns}`);
    assert.ok(s.controls.settings.scale > 1.15);
    s.page.timers(); s.page.frame();
    assert.deepEqual(s.told.slice(count).map(call => call.quick), [...turns, false], 'then in full');
    // A press on the ball before that moment takes the settling over: nothing is left to run later.
    s.$('#light-ball').send('wheel', { deltaY: 60 }); s.page.frame();
    s.$('#light-ball').send('pointerdown', { clientX: 110, clientY: 60 }); s.page.frame();
    s.$('#light-ball').send('pointerup', {}); s.page.frame();
    assert.equal(s.told.at(-1).quick, false, 'settled by the press let go');
    const pressed = s.told.length;
    s.page.timers(); s.page.frame();
    assert.equal(s.told.length, pressed, 'the wheel\'s own settling was called off');
    // A held arrow key repeats: the same.
    const before = s.told.length, angle = s.$('#light-ball').getAttribute('aria-valuetext');
    for (let i = 0; i < 4; i++) { s.$('#light-ball').send('keydown', { key: 'ArrowLeft' }); s.page.frame(); }
    assert.notEqual(s.$('#light-ball').getAttribute('aria-valuetext'), angle, 'said at once');
    assert.deepEqual(s.told.slice(before).map(call => call.quick), [true, true, true, true]);
    s.page.timers(); s.page.frame();
    assert.equal(s.told.at(-1).quick, false);
    // A key at the scale's limit changes nothing, and nothing is drawn for it.
    for (let i = 0; i < 40; i++) s.$('#light-ball').send('keydown', { key: '+' });
    s.page.frame(); s.page.timers(); s.page.frame();
    const settled = s.told.length;
    s.$('#light-ball').send('keydown', { key: '+' }); s.page.frame(); s.page.timers(); s.page.frame();
    assert.equal(s.told.length, settled);
  } finally { s.close(); }
});

test('with the light ball focused, Ctrl with minus or equals zooms the page as ever: the matcaps keep their size', async () => {
  const s = await sheet();
  try {
    const ball = s.$('#light-ball'), scale = s.controls.settings.scale, drawn = s.told.length;
    // Page zoom out and in (Ctrl+Shift+= types +), and Cmd on a Mac.
    for (const chord of [{ key: '-', ctrlKey: true }, { key: '=', ctrlKey: true }, { key: '+', ctrlKey: true, shiftKey: true }, { key: '-', metaKey: true }]) {
      let prevented = false;
      ball.send('keydown', { ...chord, preventDefault() { prevented = true; } });
      s.page.frame(); s.page.timers(); s.page.frame();
      assert.equal(s.controls.settings.scale, scale, `${JSON.stringify(chord)}: the matcaps as they were`);
      assert.equal(prevented, false, `${JSON.stringify(chord)}: left to the browser, which zooms the page`);
    }
    assert.equal(s.told.length, drawn, 'nothing drawn again');
    // The keys alone scale the matcaps as before, and so does AltGr typing one (Ctrl and Alt, on Windows).
    ball.send('keydown', { key: '+' });
    const larger = s.controls.settings.scale;
    assert.ok(larger > scale);
    ball.send('keydown', { key: '-', ctrlKey: true, altKey: true });
    assert.ok(s.controls.settings.scale < larger);
  } finally { s.close(); }
});

test('the key put back by a double click takes its pinned direction with it', async () => {
  const s = await sheet();
  try {
    const { worldLight } = await load('light');
    const home = worldLight(s.controls.settings, s.controls.key, s.camera).toArray();
    s.$('#light-pin').checked = true; s.$('#light-pin').send('change'); s.page.frame();
    // (A double click is two presses where it lands, then the event.)
    for (let press = 0; press < 2; press++) { s.$('#light-ball').send('pointerdown', { clientX: 120, clientY: 110 }); s.$('#light-ball').send('pointerup', {}); }
    assert.ok(Math.hypot(...s.controls.settings.world.map((v, k) => v - home[k])) > 0.3, 'moved by the presses');
    s.$('#light-ball').send('dblclick'); s.page.frame();
    assert.equal(s.controls.settings.rotation, 0); assert.equal(s.controls.settings.pinned, true);
    const shadows = s.controls.shadow(s.camera, true).cones[0].direction.toArray();
    home.forEach((v, k) => assert.ok(Math.abs(shadows[k] - v) < 1e-6, `the shadows' light back where the key is: ${shadows.map(c => c.toFixed(3))} for ${home.map(c => c.toFixed(3))}`));
  } finally { s.close(); }
});

test('an environment that could not be read is tried again when chosen again', async () => {
  const { readFileSync } = await import('node:fs');
  const file = readFileSync(new URL('../src/public/environments/studio.hdr', import.meta.url));
  let online = false, fetches = 0;
  const fetched = () => { fetches++; return online ? Promise.resolve({ ok: true, arrayBuffer: async () => file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) }) : Promise.reject(new Error('Failed to fetch')); };
  const s = await sheet({ fetch: fetched });
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0)); s.page.frame(2); };
  try {
    const choose = async id => { s.$('#environment').value = id; s.$('#environment').send('change'); s.page.frame(); await settle(); };
    await choose('studio');
    assert.equal(fetches, 1); assert.equal(s.$('#environment-status').textContent, 'Failed to fetch');
    assert.equal(s.controls.studio.environment, null);
    online = true;
    await choose('simple'); await choose('studio');
    assert.equal(fetches, 2, 'asked for again');
    assert.equal(s.$('#environment-status').textContent, '');
    assert.ok(s.controls.studio.environment, 'and lit by it');
    assert.equal(s.told.at(-1).studio.environment, s.controls.studio.environment);
    // In an environment the page is told to light the matcaps by it too, until that is unticked; never with the Light off.
    assert.equal(s.told.at(-1).matcaps, true);
    for (const ticked of [false, true]) {
      const count = s.told.length;
      s.$('#matcaps-in-room').checked = ticked; s.$('#matcaps-in-room').send('change'); s.page.frame();
      assert.equal(s.told.length, count + 1, 'told of it, the studio the same'); assert.equal(s.told.at(-1).matcaps, ticked);
    }
    s.$('#light-toggle').click(); s.page.frame();
    assert.equal(s.told.at(-1).matcaps, false, 'the Light off: the matcaps as they were drawn');
    s.$('#light-toggle').click(); s.page.frame();
    assert.equal(s.told.at(-1).matcaps, true);
    // Its lights' discs carry the directions a still view refines them over.
    for (const disc of s.controls.shadow(s.camera, true).cones.slice(1)) assert.equal(disc.samples.length, 16 * 3);
    // While a slider moves the shadows are drawn lightly; in full once it is let go.
    // (The sheet says so too: a render in progress starts over when the light is let go, its samples in full.)
    slide(s.$('#environment-turn'), 40); s.page.frame();
    assert.equal(s.controls.shadow(s.camera, true).quick, true); assert.equal(s.controls.moving, true);
    s.$('#environment-turn').send('change'); s.page.frame();
    assert.equal(s.controls.shadow(s.camera, true).quick, false); assert.equal(s.controls.moving, false);
    // One press of an arrow key over the ball: moving until a moment after it.
    s.$('#light-ball').send('keydown', { key: 'ArrowLeft' }); s.page.frame();
    assert.equal(s.controls.moving, true);
    s.page.timers(); s.page.frame();
    assert.equal(s.controls.moving, false);
    // What casts shadows changed after the frame that the choice asked for: a frame is asked for again,
    // when it is read and when its lights are set not to cast (or to cast again).
    const cones = () => s.controls.shadow(s.camera, true).cones.length;
    assert.ok(cones() > 1, 'its own lights cast');
    for (const ticked of [false, true]) {
      const version = s.controls.shadowVersion;
      s.$('#room-shadows').checked = ticked; s.$('#room-shadows').send('change');
      const asked = s.changes();
      s.page.frame();
      assert.ok(s.changes() > asked, `a frame asked for once the casters changed (${ticked ? 'ticked' : 'unticked'})`);
      assert.notEqual(s.controls.shadowVersion, version);
      assert.equal(cones() > 1, ticked);
    }
  } finally { s.close(); }
});

test('two studios are the same only when every light, the environment, its strength and its turn are', async () => {
  const { sameStudio, DEFAULT_STUDIO } = await load('ceramic');
  const light = { direction: [0.3, 0.6, 0.74], color: [1, 0.9, 0.8], radius: 0.07 }, room = { levels: [] }, other = { levels: [] };
  const studio = { lights: [light, { ...light, direction: [-0.5, 0.2, 0.84] }], environment: room, strength: 0.8, turn: 0.4 };
  const copy = () => ({ ...studio, lights: studio.lights.map(l => ({ ...l, direction: [...l.direction], color: [...l.color] })) });
  assert.ok(sameStudio(studio, copy()), 'a copy is the same');
  assert.ok(sameStudio(DEFAULT_STUDIO, DEFAULT_STUDIO));
  const changes = {
    'a light fewer': c => { c.lights.pop(); },
    'a light\'s direction': c => { c.lights[1].direction[0] += 0.01; },
    'a light\'s colour': c => { c.lights[0].color[2] -= 0.01; },
    'a light\'s size': c => { c.lights[1].radius += 0.01; },
    'the environment': c => { c.environment = other; },
    'no environment': c => { c.environment = null; },
    'its strength': c => { c.strength += 0.01; },
    'its turn': c => { c.turn += 0.01; },
  };
  for (const [what, change] of Object.entries(changes)) { const changed = copy(); change(changed); assert.ok(!sameStudio(studio, changed), what); assert.ok(!sameStudio(changed, studio), `${what}, the other way round`); }
});
