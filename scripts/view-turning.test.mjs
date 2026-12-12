import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { installPage } from './page-stand-in.mjs';
import { load } from './load-typescript.mjs';

// What a pen's drags on the canvas and on the view cube do to the view (src/view.ts, createView): turned
// (tumble.ts), or panned or zoomed by the view's own controls (three's OrbitControls), on a stand-in page.
const { createView } = await load('view');

// Listeners kept as the page keeps them: those that capture called first, then the rest.
function listening() {
  const listeners = [];
  const capturing = options => options === true || !!options?.capture;
  return {
    addEventListener(type, listener, options) { listeners.push({ type, listener, capture: capturing(options) }); },
    removeEventListener(type, listener, options) {
      const at = listeners.findIndex(kept => kept.type === type && kept.listener === listener && kept.capture === capturing(options));
      if (at >= 0) listeners.splice(at, 1);
    },
    fire(type, event) { for (const capture of [true, false]) for (const kept of listeners.filter(kept => kept.type === type && kept.capture === capture)) kept.listener(event); },
  };
}

function standIn() {
  const page = installPage();
  // (What view.ts asks of an element beyond the stand-in's: a style.)
  const make = page.document.createElement;
  page.document.createElement = tag => Object.assign(make(tag), { style: { setProperty() {} } });
  // The canvas, and the page a drag goes on to (where the controls follow it once pressed).
  const after = listening(), root = listening(), captured = new Set();
  const canvas = { ...listening(), style: {}, clientWidth: 900, clientHeight: 600, getRootNode: () => root, ownerDocument: after,
    setPointerCapture: id => captured.add(id), releasePointerCapture: id => captured.delete(id), hasPointerCapture: id => captured.has(id) };
  const viewport = page.document.createElement('main');
  const view = createView(viewport, canvas, () => {});
  const elements = [], gather = element => { elements.push(element); for (const child of element.children) gather(child); };
  gather(viewport);
  const stage = elements.find(element => element.className === 'view-cube-stage');
  // A drag with `event` (a pen with a button or keys held, say): pressed, moved across and down (or along `path`), let go.
  const drag = (fire, event, path = [[350, 330], [400, 360]]) => {
    const sent = (x, y, button = event.button ?? 0) => ({ pointerId: 7, pointerType: 'pen', isPrimary: true, buttons: 1, ctrlKey: false, metaKey: false,
      shiftKey: false, ...event, button, clientX: x, clientY: y, preventDefault() {} });
    fire('pointerdown', sent(300, 300));
    for (const [x, y] of path) fire('pointermove', sent(x, y, -1));
    fire('pointerup', sent(...path.at(-1)));
  };
  // (On the canvas, a move and a release go on to the page after the canvas.)
  const onCanvas = (event, path) => drag((type, sent) => { canvas.fire(type, sent); if (type !== 'pointerdown') after.fire(type, sent); }, event, path);
  const onCube = event => drag((type, sent) => stage.send(type, sent), event);
  // What became of the view: turned (the camera faces another way, as it does even when spun round straight
  // above the form), panned (it looks at somewhere else) or zoomed (it is nearer or further).
  const watch = () => {
    const pose = () => ({ facing: view.camera.quaternion.clone(), at: view.target.clone(), far: view.camera.position.distanceTo(view.target) });
    const before = pose();
    return () => {
      const now = pose();
      return { turned: now.facing.angleTo(before.facing) > THREE.MathUtils.degToRad(1), panned: now.at.distanceTo(before.at) > 1e-6, zoomed: Math.abs(now.far - before.far) > 1e-6 };
    };
  };
  const label = elements.find(element => element.className === 'view-label'), face = name => elements.find(element => element.textContent === name);
  return { page, onCanvas, onCube, watch, view, label, face };
}

const only = what => ({ turned: what === 'turned', panned: what === 'panned', zoomed: what === 'zoomed' });

test('on the canvas, a pen\'s eraser and its tip with Ctrl and Shift turn the view as before, and nothing else moves it', () => {
  const { page, onCanvas, watch } = standIn();
  try {
    // (Its eraser comes as button 5; Shift held with the tip keeps the controls from panning by Ctrl.)
    for (const event of [{ button: 5, buttons: 32 }, { button: 5, buttons: 32, ctrlKey: true }, { button: 0, ctrlKey: true, shiftKey: true }, { button: 0, metaKey: true, shiftKey: true }]) {
      const moved = watch(); onCanvas(event);
      assert.deepEqual(moved(), only('turned'), JSON.stringify(event));
    }
  } finally { page.remove(); }
});

test('on the canvas, a pen\'s side or middle button, or its tip with Ctrl or Meta, is the controls\' alone: they pan or zoom, and the view does not turn as well', () => {
  const { page, onCanvas, watch } = standIn();
  try {
    // (Its side button comes as the right one, as Windows gives it; a second side button as the middle one.)
    for (const [event, what] of [[{ button: 2, buttons: 2 }, 'panned'], [{ button: 0, ctrlKey: true }, 'panned'], [{ button: 0, metaKey: true }, 'panned'], [{ button: 1, buttons: 4 }, 'zoomed']]) {
      const moved = watch(); onCanvas(event);
      assert.deepEqual(moved(), only(what), JSON.stringify(event));
    }
    // Where the controls take nothing (their turning is off), the side button with Shift, Ctrl or Meta turns the view as before.
    for (const event of [{ button: 2, buttons: 2, shiftKey: true }, { button: 2, buttons: 2, ctrlKey: true }, { button: 2, buttons: 2, metaKey: true }]) {
      const moved = watch(); onCanvas(event);
      assert.deepEqual(moved(), only('turned'), JSON.stringify(event));
    }
    // Its tip, a finger and the mouse, as before.
    for (const [event, what] of [[{}, 'turned'], [{ pointerType: 'touch' }, 'turned'], [{ pointerType: 'mouse' }, 'turned'], [{ pointerType: 'mouse', button: 2, buttons: 2 }, 'panned'],
      [{ pointerType: 'mouse', ctrlKey: true }, 'panned'], [{ pointerType: 'mouse', ctrlKey: true, shiftKey: true }, 'panned'], [{ pointerType: 'mouse', button: 1, buttons: 4 }, 'zoomed']]) {
      const moved = watch(); onCanvas(event);
      assert.deepEqual(moved(), only(what), JSON.stringify(event));
    }
  } finally { page.remove(); }
});

// Free tumble turned off (Settings) where Shift took an axis view with it: the view stands upright, as the option says.
const Y = new THREE.Vector3(0, 1, 0);
const down = pixels => Array.from({ length: 10 }, (_, k) => [300, 300 + pixels * (k + 1) / 10]);
const screenUp = view => { view.camera.updateMatrixWorld(); return new THREE.Vector3().setFromMatrixColumn(view.camera.matrixWorld, 1); };
const away = view => view.camera.position.clone().sub(view.target).normalize();

test('Free tumble turned off stands an axis view taken with Shift upright: still that view, and the turntable then turns it upright', () => {
  const { page, onCanvas, view, label, face } = standIn();
  try {
    face('Front').onclick({ isTrusted: true });
    view.setTumble(true);
    // Shift held, down half the view's height (half a turn): over the top into the back view, upside down.
    onCanvas({ shiftKey: true }, down(300));
    assert.equal(label.textContent, 'Back · Ortho');
    assert.deepEqual(view.camera.up.toArray(), [0, -1, 0], 'upside down, as free tumble left it');
    view.setTumble(false);
    assert.deepEqual(view.camera.up.toArray(), [0, 1, 0], 'upright');
    assert.ok(screenUp(view).distanceTo(Y) < 1e-9, `the screen's upright the world's: ${screenUp(view).toArray()}`);
    assert.ok(away(view).distanceTo(new THREE.Vector3(0, 0, -1)) < 1e-9, 'still looking from the back');
    assert.equal(label.textContent, 'Back · Ortho', 'still the back view');
    assert.equal(face('Back').getAttribute('aria-pressed'), 'true');
    // A sideways drag on the turntable turns it about the world's upright, and it stays upright.
    onCanvas({}, [[350, 300], [400, 300]]);
    assert.ok(screenUp(view).distanceTo(Y) < 1e-9, `upright after a turn: ${screenUp(view).toArray()}`);
    assert.ok(Math.abs(away(view).y) < 1e-9, 'level, as it was');
  } finally { page.remove(); }
});

test('Free tumble turned off in a top view taken with Shift keeps that view and its heading, and the turntable then spins it about the upright, not over onto its side', () => {
  const { page, onCanvas, view, label, face } = standIn();
  try {
    face('Front').onclick({ isTrusted: true });
    view.setTumble(true);
    // Down a quarter of the view's height: over to the top view, the back up the screen.
    onCanvas({ shiftKey: true }, down(150));
    assert.equal(label.textContent, 'Top · Ortho');
    const heading = screenUp(view);
    // (A hair off level: the controls keep their camera a millionth of a turn off the pole.)
    assert.ok(Math.abs(heading.y) < 1e-5, `headed level: ${heading.toArray()}`);
    view.setTumble(false);
    assert.deepEqual(view.camera.up.toArray(), [0, 1, 0], 'the turntable\'s upright');
    assert.equal(label.textContent, 'Top · Ortho', 'still the top view');
    assert.ok(away(view).angleTo(Y) < 2e-4, `from above, a hair off the pole as the cube's top view stands: ${away(view).angleTo(Y)}`);
    assert.ok(screenUp(view).angleTo(heading) < 2e-4, 'headed as it was: nothing turns on the screen');
    // Sideways, the turntable spins the view about the upright: it stays looking down.
    onCanvas({}, [[350, 300], [400, 300]]);
    assert.ok(away(view).angleTo(Y) < 2e-4, `still from above after a turn: ${away(view).angleTo(Y)}`);
  } finally { page.remove(); }
});

test('Free tumble turned off leaves a view cube face exactly as it was, and stands a tumbled view upright as before', () => {
  const { page, onCanvas, view, label, face } = standIn();
  try {
    const pose = () => [...view.camera.position.toArray(), ...view.camera.quaternion.toArray(), ...view.camera.up.toArray()];
    for (const name of ['Front', 'Top', 'Bottom', 'Left']) {
      face(name).onclick({ isTrusted: true }); view.setTumble(true);
      const before = pose();
      view.setTumble(false);
      assert.deepEqual(pose(), before, name); assert.equal(label.textContent, `${name} · Ortho`);
    }
    // A view tumbled over the top (no axis view taken): stood upright, as before.
    view.reset(); view.setTumble(true);
    onCanvas({}, down(250));
    assert.ok(screenUp(view).y < 0, 'over the top: upside down');
    view.setTumble(false);
    assert.deepEqual(view.camera.up.toArray(), [0, 1, 0]);
    assert.ok(screenUp(view).y > 0, `upright: ${screenUp(view).toArray()}`);
  } finally { page.remove(); }
});

test('on the view cube, which has no controls under it, a pen turns the view with its side, middle and eraser buttons, and its tip with Ctrl or Meta, as before', () => {
  const { page, onCube, watch } = standIn();
  try {
    for (const event of [{ button: 2, buttons: 2 }, { button: 1, buttons: 4 }, { button: 5, buttons: 32 }, { button: 0, ctrlKey: true }, { button: 0, metaKey: true }, {}]) {
      const moved = watch(); onCube(event);
      assert.deepEqual(moved(), only('turned'), JSON.stringify(event));
    }
    // The mouse's other buttons and Ctrl on it, as before: nothing.
    for (const event of [{ pointerType: 'mouse', button: 2, buttons: 2 }, { pointerType: 'mouse', ctrlKey: true }]) {
      const moved = watch(); onCube(event);
      assert.deepEqual(moved(), { turned: false, panned: false, zoomed: false }, JSON.stringify(event));
    }
  } finally { page.remove(); }
});
