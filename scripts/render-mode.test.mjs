import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// The render (src/render-mode.ts) and its export (src/render-export.ts) with
// a renderer that draws nothing: when the picture starts over, what a capture
// waits for, and that the passes of one export are of one picture.

const { createRenderMode, createRenderBar, BACKDROPS } = await load('render-mode');
const { exportRender } = await load('render-export');
const { RENDER_PASSES } = await load('render-passes');
const { setWireDisplay } = await load('wire-display');

/** A render over a scene that is only a count (`bump` changes it), its occlusion settings in `settings`; `surfaces`, the
 * surfaces drawn (none unless given), and `still(look)` hears each of the display's frames as it is drawn. */
function stand({ surfaces = [], still = () => {} } = {}) {
  let revision = 1;
  const listeners = {}, settings = [true, .5, .3, 0];
  const renderer = {
    autoClear: true, outputColorSpace: THREE.SRGBColorSpace, target: null, targets: [],
    domElement: { addEventListener(type, listener) { (listeners[type] ??= []).push(listener); } },
    getDrawingBufferSize(v) { return v.set(32, 24); }, getRenderTarget() { return this.target; }, setRenderTarget(target) { this.target = target; this.targets.push(target); },
    render() {}, clear() {}, getClearColor(c) { return c; }, getClearAlpha() { return 1; }, setClearColor() {},
    // (A capture reads back the scene's count it was rendered from.)
    readRenderTargetPixels(_target, _x, _y, width, height, out) { if (this.unreadable) throw new Error(this.unreadable); for (let i = 0; i < width * height * 4; i += 4) { out[i] = revision / 10; out[i + 3] = 1; } },
  };
  const camera = new THREE.PerspectiveCamera(45, 4 / 3, .1, 100);
  camera.position.set(0, 0, 5); camera.updateMatrixWorld();
  // (What each of the display's frames stood before: the scene's background as it was drawn.)
  const scene = new THREE.Scene(), behind = [];
  scene.background = new THREE.Color('#191a1b');
  const stood = look => behind.push(`${look} #${scene.background.getHexString()}`);
  const mode = createRenderMode({
    renderer, scene, surfaces, models: () => [],
    raymarch: { boxes: [], shapes: [], drawData() {}, withLook(_material, _camera, draw) { draw(); } },
    ambientOcclusion: { renderStill(_camera, look) { stood(look); still(look); }, refined: { frames: 12, done: true }, get settings() { return settings; } },
    greyball: () => ({ matcap: null, color: new THREE.Color() }), refine() {}, key: out => out.push(revision), onChange() {},
  });
  return {
    mode, renderer, settings, camera, scene, behind, bump: () => ++revision,
    frame: (still = true) => mode.frame(camera, { still, worldSpace: false, moving() { stood('moving'); } }),
    send: type => { for (const listener of listeners[type] ?? []) listener({}); },
  };
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
/** An export of the stand's render (as a ZIP: the page has no folders), frames drawn until it settles; `during(progress)` after each. */
async function exported(s, during = () => {}) {
  const before = { window: globalThis.window, document: globalThis.document };
  globalThis.window = {}; globalThis.document = { createElement: () => ({ click() {}, remove() {} }), body: { append() {} } };
  try {
    const progress = [], captured = [];
    let settled = null;
    exportRender({
      capture: async id => { const result = await s.mode.capture(id); captured.push(Math.round(result.capture.data[0] * 10)); return result; },
      info: {}, progress: text => progress.push(text),
    }).then(where => { settled = { where }; }, error => { settled = { error: error.message }; });
    for (let frames = 0; frames < 3000 && !settled; frames++) { s.frame(); await tick(); during(progress); }
    return { settled, progress, captured };
  } finally { globalThis.window = before.window; globalThis.document = before.document; }
}

test('an export left alone writes every pass, all of one picture', async () => {
  const s = stand(); s.mode.setActive(true);
  const { settled, progress, captured } = await exported(s);
  assert.match(settled?.where ?? JSON.stringify(settled), /^Esper render .*\.zip$/);
  assert.equal(progress.length, RENDER_PASSES.length); assert.equal(captured.length, RENDER_PASSES.length);
  assert.ok(captured.every(revision => revision === 1));
  s.mode.setActive(false);
});

test('another pass chosen while an export waits stops it, saying so, rather than leave it waiting for good', async () => {
  const s = stand(); s.mode.setActive(true);
  const { settled, progress } = await exported(s, heard => { if (heard.length === 3 && s.mode.pass !== 'alpha') s.mode.setPass('alpha'); });
  assert.deepEqual(settled, { error: 'Another pass was chosen' });
  assert.equal(progress.length, 3);
  // The render goes on: the pass chosen is drawn to its end.
  for (let i = 0; i < 40; i++) s.frame();
  assert.equal(s.mode.pass, 'alpha'); assert.equal(s.mode.phase, 'done');
  s.mode.setActive(false);
});

test('the view, the scene or a setting changed during an export stops it: its passes would be of two pictures', async () => {
  for (const change of [s => s.bump(), s => { s.camera.position.x = 1; s.camera.updateMatrixWorld(); }, s => { s.settings[1] = .8; }, s => s.frame(false)]) {
    const s = stand(); s.mode.setActive(true);
    let changed = false;
    const { settled, captured } = await exported(s, heard => { if (!changed && heard.length === 6) { change(s); changed = true; } });
    assert.deepEqual(settled, { error: 'The view or the scene changed during the export' });
    assert.ok(captured.length < RENDER_PASSES.length, 'stopped at the first pass of the other picture');
    s.mode.setActive(false);
  }
});

test('the render starts over when the occlusion\'s bounce changes, as for its strength and spread', () => {
  const s = stand(); s.mode.setActive(true);
  const done = () => { for (let i = 0; i < 60 && s.mode.phase !== 'done'; i++) s.frame(); assert.equal(s.mode.phase, 'done'); return s.mode.samples; };
  const full = done();
  s.frame(); assert.equal(s.mode.samples, full, 'nothing changed: kept');
  for (const [index, value] of [[1, .8], [2, .6], [3, .6], [3, 0]]) {
    s.settings[index] = value; s.frame();
    assert.ok(s.mode.samples < full || s.mode.phase !== 'done', `setting ${index} to ${value}: started over`);
    done();
  }
  s.mode.setActive(false);
});

test('a captured pass leaves the renderer drawing where it was; a restored context starts the picture over', async () => {
  const s = stand(); s.mode.setActive(true);
  const asked = s.mode.capture('beauty');
  // (Looked at straight after the frame that hands the capture over: a frame more would put the screen back itself.)
  for (let i = 0; i < 60 && s.mode.phase !== 'done'; i++) s.frame();
  assert.equal(s.renderer.target, null, 'drawing to the screen again, not into the capture\'s buffer');
  assert.ok(s.renderer.targets.some(target => target && target === s.renderer.targets.at(-2)), 'the capture\'s own buffer was drawn into before');
  const { capture } = await asked;
  assert.equal(capture.width, 32);
  // Every buffer is empty after the graphics card's context comes back: nothing shown from them.
  const full = s.mode.samples;
  s.send('webglcontextrestored'); s.frame();
  assert.ok(s.mode.samples < full || s.mode.phase !== 'done', 'started over');
  s.mode.setActive(false);
});

test('a pass that cannot be read back, or whose buffers the graphics card emptied, is refused: an export is not left waiting', async () => {
  const s = stand(); s.mode.setActive(true);
  // (Frames until the picture is done: one at least, since a pass just asked for starts over at its next frame.)
  const finish = () => { s.frame(); for (let i = 0; i < 60 && s.mode.phase !== 'done'; i++) s.frame(); };
  // The read-back throws (an array too large to hold): whoever asked is told, and the next pass can be asked for.
  s.renderer.unreadable = 'Array buffer allocation failed';
  const asked = s.mode.capture('beauty'), failed = assert.rejects(asked, /Array buffer allocation failed/);
  finish();
  await failed;
  assert.equal(s.renderer.target, null);
  s.renderer.unreadable = '';
  const again = s.mode.capture('beauty'); finish();
  assert.equal((await again).capture.width, 32, 'and read once it can be');
  // The context lost while a pass waits: refused then, not handed over empty; passes on either side are of two pictures.
  const first = s.mode.capture('normals'); finish();
  const before = (await first).epoch;
  const waiting = s.mode.capture('height'), lost = assert.rejects(waiting, /graphics card/);
  s.send('webglcontextlost');
  await lost;
  const after = s.mode.capture('height'); finish();
  assert.notEqual((await after).epoch, before);
  s.mode.setActive(false);
});

// The backdrop (render bar → Backdrop): what the render's colour looks stand
// before, the view's own background or a colour of the render's own.
test('a backdrop stands behind the beauty and the grey ball, still or moving; the occlusion, the shadows and the data passes keep their own; another backdrop is another picture', async () => {
  const s = stand(), { mode, behind, scene } = s;
  const own = '#191a1b', last = () => behind.at(-1);
  mode.setActive(true);
  assert.equal(mode.backdrop, null); assert.deepEqual(BACKDROPS[0], { label: 'View', color: null });
  s.frame(); assert.equal(last(), `combined ${own}`, 'the view\'s own background, unless another is chosen');
  // A colour: behind every frame of the beauty, and the scene's own background put back after each.
  const before = (await captured(s)).epoch;
  mode.setBackdrop('#FFFFFF');
  assert.equal(mode.backdrop, '#ffffff');
  s.frame(); assert.equal(last(), 'combined #ffffff'); assert.equal(scene.background.getHexString(), '191a1b');
  assert.ok(mode.samples < 2 && mode.phase !== 'done', 'the picture starts over with the next frame');
  assert.ok((await captured(s)).epoch > before, 'another picture: an export under way would stop');
  s.frame(false); assert.equal(last(), 'moving #ffffff', 'while the view moves too');
  // The grey ball stands before it too; the occlusion and the shadows are what they take away, on white.
  mode.setPass('greyball'); s.frame(); assert.equal(last(), 'plain #ffffff');
  mode.setPass('occlusion'); s.frame(); assert.equal(last(), `occlusion ${own}`);
  mode.setPass('shadow'); s.frame(); assert.equal(last(), `shadow ${own}`);
  s.frame(false); assert.equal(last(), `moving ${own}`);
  // Only a colour is a backdrop; anything else is the view's own again.
  mode.setPass('beauty');
  for (const odd of ['white', '#fff', '', null]) { mode.setBackdrop('#102030'); mode.setBackdrop(odd); assert.equal(mode.backdrop, null, String(odd)); }
  s.frame(); assert.equal(last(), `combined ${own}`);
});
/** The beauty rendered to the end and handed over. */
async function captured(s) {
  const asked = s.mode.capture('beauty');
  for (let frames = 0; frames < 200; frames++) { s.frame(); await tick(); }
  return asked;
}

// The render bar (createRenderBar), without a browser: a page of just what it asks for, its controls by id, the
// passes' buttons and the window's keys. `state.dialogs`: the dialogs open; `state.kept`: View → Keep open while working;
// `state.modal`: the box that holds the page while one is open (a dialog opened with showModal), as `dialog:modal`.
// (The page asks its boxes themselves, not the whole page for one (src/box-presses.ts): this one, opened once, holds
// the page whenever the page made last says a box does.)
let latest = null;
(await load('box-presses')).showBox({ showModal() {}, isConnected: true, matches: selector => selector === 'dialog:modal' && !!latest?.modal });
function barPage({ dialogs = [], kept = false } = {}) {
  const control = (tagName, more = {}) => {
    const made = { tagName, isContentEditable: false, attributes: {}, dataset: {}, hidden: false, disabled: false, textContent: '', title: '', value: '',
      setAttribute(name, value) { made.attributes[name] = String(value); }, ...more };
    return made;
  };
  const passes = RENDER_PASSES.map(entry => control('BUTTON', { dataset: { renderPass: entry.id } })), ids = {};
  for (const [id, tagName] of [['render-status', 'SPAN'], ['render-aa', 'BUTTON'], ['render-line-detail-label', 'LABEL'], ['render-line-detail', 'SELECT'],
    ['render-backdrop-label', 'LABEL'], ['render-backdrop', 'SELECT'], ['render-backdrop-color', 'INPUT'], ['render-export', 'BUTTON'], ['render-close', 'BUTTON']]) ids[id] = control(tagName, { id });
  const inside = new Set([...passes, ...Object.values(ids)]);
  const bar = control('DIV', {
    querySelector: selector => ids[selector.replace(/^#/, '')] ?? null,
    querySelectorAll: selector => selector === '[data-render-pass]' ? passes : [],
    contains: node => node === bar || inside.has(node),
  });
  const state = latest = { dialogs, kept, modal: null }, keys = [], before = { window: globalThis.window, document: globalThis.document };
  globalThis.window = { addEventListener(type, listener) { if (type === 'keydown') keys.push(listener); } };
  globalThis.document = {
    createElement: tag => tag === 'div' ? bar : { click() {}, remove() {} }, body: { append() {} },
    querySelector: selector => selector === 'dialog[open]' ? state.dialogs[0] ?? null : selector === '#view-keep-open' ? { checked: state.kept } : null,
    querySelectorAll: selector => selector === 'dialog[open]' ? state.dialogs : [],
  };
  const canvas = control('CANVAS');
  return {
    state, ids, canvas, host: { append() {} }, pass: id => passes.find(button => button.dataset.renderPass === id),
    /** A key pressed with `target` focused: whether the render took it. */
    key(key, target = canvas) {
      const event = { key, target, ctrlKey: false, metaKey: false, altKey: false, preventDefault() { event.taken = true; }, stopPropagation() {} };
      for (const listener of keys) listener(event);
      return !!event.taken;
    },
    restore() { globalThis.window = before.window; globalThis.document = before.document; },
  };
}

test('a pass chosen on the bar, or with [ and ], while an export waits stays shown: the export stops, saying so, and the pass shown before does not come back over it', async () => {
  const s = stand(), page = barPage();
  try {
    createRenderBar(page.host, s.mode, null);
    s.mode.setActive(true);
    const button = page.ids['render-export'], status = page.ids['render-status'];
    /** Export pressed, and frames drawn until it is done with; `at(status)` after each. */
    const run = async (at = () => {}) => {
      const pressed = button.onclick();
      for (let frames = 0; frames < 3000 && button.disabled; frames++) { s.frame(); await tick(); at(status.textContent); }
      await pressed;
    };
    // Alpha chosen on the bar while the AO waits to be handed over.
    let chosen = false;
    await run(text => { if (!chosen && text.startsWith('Exporting 3/')) { chosen = true; page.pass('alpha').onclick(); } });
    assert.ok(chosen);
    assert.equal(status.textContent, 'Export stopped: Another pass was chosen');
    assert.equal(s.mode.pass, 'alpha', 'the pass chosen, not the one shown before the export');
    assert.equal(page.pass('alpha').attributes['aria-pressed'], 'true'); assert.equal(page.pass('beauty').attributes['aria-pressed'], 'false');
    for (let i = 0; i < 40; i++) s.frame();
    assert.equal(s.mode.pass, 'alpha'); assert.equal(s.mode.phase, 'done', 'and drawn to its end');
    // ] pressed while the AO waits: the pass after it.
    chosen = false;
    await run(text => { if (!chosen && text.startsWith('Exporting 3/')) { chosen = true; page.key(']'); } });
    assert.ok(chosen);
    assert.equal(status.textContent, 'Export stopped: Another pass was chosen');
    assert.equal(s.mode.pass, 'shadow');
    // Left alone, an export puts back the pass shown before it, as ever.
    await run();
    assert.match(status.textContent, /^Exported to Esper render .*\.zip$/);
    assert.equal(s.mode.pass, 'shadow');
    s.mode.setActive(false);
  } finally { page.restore(); }
});

test('Escape leaves the render from the view while the View panel is kept open; a panel that closes on it takes it first', () => {
  const button = { tagName: 'BUTTON', isContentEditable: false }, view = { id: 'view-sheet', contains: node => node === button };
  const s = stand(), page = barPage({ dialogs: [view], kept: true });
  try {
    createRenderBar(page.host, s.mode, null);
    s.mode.setActive(true);
    // Kept open, the View panel takes Escape only from inside it (workspace.ts): from the view, it is the render's.
    assert.equal(page.key('Escape'), true); assert.equal(s.mode.active, false);
    // From inside the panel it is the panel's (it closes): the render stays.
    s.mode.setActive(true);
    assert.equal(page.key('Escape', button), false); assert.equal(s.mode.active, true);
    // Not kept, the panel closes on Escape from anywhere: it takes it first.
    page.state.kept = false;
    assert.equal(page.key('Escape'), false); assert.equal(s.mode.active, true);
    // Another dialog open as well (the rename box, Search): its Escape.
    page.state.kept = true; page.state.dialogs = [view, { id: 'rename-dialog', contains: () => false }];
    assert.equal(page.key('Escape'), false); assert.equal(s.mode.active, true);
    // None open: the render's, as ever.
    page.state.dialogs = [];
    assert.equal(page.key('Escape'), true); assert.equal(s.mode.active, false);
  } finally { page.restore(); }
});

test('Escape, [ and ] pressed in the render bar\'s own lists (Backdrop, Detail, the colour) are the render\'s; typed in a field elsewhere, the field\'s', () => {
  const s = stand(), page = barPage();
  try {
    createRenderBar(page.host, s.mode, null);
    s.mode.setActive(true);
    const backdrop = page.ids['render-backdrop'], detail = page.ids['render-line-detail'], colour = page.ids['render-backdrop-color'];
    assert.equal(page.key(']', backdrop), true); assert.equal(s.mode.pass, 'greyball');
    assert.equal(page.key('[', detail), true); assert.equal(s.mode.pass, 'beauty');
    assert.equal(page.key(']', colour), true); assert.equal(s.mode.pass, 'greyball');
    assert.equal(page.key('Escape', backdrop), true); assert.equal(s.mode.active, false);
    // A field or a list elsewhere (a name being typed, a setting): the keys are its own.
    s.mode.setActive(true);
    for (const target of [{ tagName: 'INPUT', isContentEditable: false }, { tagName: 'SELECT', isContentEditable: false }, { tagName: 'DIV', isContentEditable: true }]) {
      assert.equal(page.key(']', target), false); assert.equal(page.key('Escape', target), false);
    }
    assert.equal(s.mode.pass, 'greyball'); assert.equal(s.mode.active, true);
    s.mode.setActive(false);
  } finally { page.restore(); }
});

test('[ and ] while a box that holds the page is open (Hotkeys recording a key, the cheatsheet) are the box\'s: the pass shown stays; with none open, they step through the passes as before', () => {
  const recording = { tagName: 'BUTTON', isContentEditable: false }, hotkeys = { id: 'customize', contains: node => node === recording };
  const s = stand(), page = barPage();
  try {
    createRenderBar(page.host, s.mode, null);
    s.mode.setActive(true);
    // Settings → Interface → Hotkeys…, + Key pressed: the focus on that button, in the box; or on the page, the box's
    // rows redrawn under it. [ is to be recorded, not stepped to.
    page.state.dialogs = [hotkeys]; page.state.modal = hotkeys;
    for (const target of [recording, { tagName: 'BODY', isContentEditable: false }]) for (const key of ['[', ']']) {
      assert.equal(page.key(key, target), false, `${key} on the ${target.tagName.toLowerCase()} is the box's`);
    }
    assert.equal(s.mode.pass, 'beauty', 'the pass shown stays');
    // Its Escape, as before: an open box takes it.
    assert.equal(page.key('Escape', recording), false); assert.equal(s.mode.active, true);
    // None open: [ and ] step through the passes, as before.
    page.state.dialogs = []; page.state.modal = null;
    assert.equal(page.key(']'), true); assert.equal(s.mode.pass, 'greyball');
    assert.equal(page.key('['), true); assert.equal(s.mode.pass, 'beauty');
    s.mode.setActive(false);
  } finally { page.restore(); }
});

test('the grey ball leaves out a mesh shown as its edges alone (Wireframe: only), as the beauty and every other pass do; every other surface is drawn in it', () => {
  const edgesOnly = new THREE.MeshMatcapMaterial(), own = new THREE.MeshMatcapMaterial();
  setWireDisplay(edgesOnly, 'wire');
  const edges = new THREE.Mesh(new THREE.BoxGeometry(), edgesOnly), solid = new THREE.Mesh(new THREE.BoxGeometry(), own);
  const drawn = [];
  const s = stand({ surfaces: [edges, solid], still: look => { if (look === 'plain') drawn.push({ edges: edges.material.visible, solid: solid.material.visible, grey: solid.material !== own }); } });
  s.mode.setActive(true); s.mode.setPass('greyball');
  for (let i = 0; i < 60 && s.mode.phase !== 'done'; i++) s.frame();
  assert.equal(s.mode.phase, 'done');
  assert.equal(drawn.length, s.mode.target);
  for (const frame of drawn) assert.deepEqual(frame, { edges: false, solid: true, grey: true });
  assert.equal(edges.material, edgesOnly); assert.equal(solid.material, own, 'each surface\'s own material back after');
  s.mode.setActive(false);
});
