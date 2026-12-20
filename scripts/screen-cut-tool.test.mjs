import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// The cut tools as they are drawn with (src/screen-cut.ts, createScreenCut), on a stand-in canvas and window.
const listeners = { window: new Map(), canvas: new Map() };
const on = (map) => (type, listener) => { if (!map.has(type)) map.set(type, []); map.get(type).push(listener); };
const element = () => ({ attributes: {}, setAttribute(name, value) { this.attributes[name] = String(value); }, removeAttribute(name) { delete this.attributes[name]; } });
globalThis.window = { addEventListener: on(listeners.window) };
// (The box that holds the page while one is open, opened with showModal: the page's `dialog:modal`.)
let holding = null;
// (The page asks its boxes themselves, not the whole page for one (src/box-presses.ts): this one, opened once, holds
// the page whenever `holding` says so.)
// (`asked`: how often it has been asked.)
let asked = 0;
(await load('box-presses')).showBox({ showModal() {}, isConnected: true, matches: selector => { asked++; return selector === 'dialog:modal' && !!holding; } });
globalThis.document = { createElement: () => {
  // (`span`: the label in the corner, its words as the page's innerHTML gives them.)
  const parts = { line: element(), polygon: element(), circle: element(), polyline: element(), 'circle.first': element(), span: { ...element(), textContent: 'Red is removed' } };
  return { style: {}, hidden: true, set innerHTML(_) {}, querySelector: selector => parts[selector] };
}, querySelector: () => null };
const { createScreenCut } = await load('screen-cut');

/** `before`: what listens on the window before the tool does (the page's first listeners, box-presses.ts). `bounds`,
 * `canStart` and `whyEmpty`: the page's own, where a test asks for them (else a box about the middle, and always). */
function tool({ onCommit, slicing, before, bounds, canStart, whyEmpty } = {}) {
  listeners.window.clear(); listeners.canvas.clear();
  before?.();
  const captured = new Set(), committed = [], reports = [];
  // (The overlay the outline is drawn on, as the tool puts it over the canvas.)
  let overlay = null;
  const canvas = { clientWidth: 900, clientHeight: 600, style: {}, parentElement: { append: node => { overlay = node; } }, addEventListener: on(listeners.canvas),
    getBoundingClientRect: () => ({ left: 0, top: 0 }), focus() {}, hasPointerCapture: id => captured.has(id),
    setPointerCapture: id => captured.add(id), releasePointerCapture: id => captured.delete(id) };
  const buttons = { line: element(), circle: element(), polygon: element() };
  const camera = new THREE.OrthographicCamera(-3, 3, 2, -2, .1, 100);
  camera.position.set(0, 0, 10); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(); camera.updateProjectionMatrix();
  const cut = createScreenCut({ canvas, buttons, getCamera: () => camera,
    getBounds: bounds ?? (() => new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1))), canStart: canStart ?? (() => true),
    onCommit: shape => { committed.push(shape); onCommit?.(cut, shape); }, onActiveChange() {}, setNavigation() {}, report: message => reports.push(message),
    ...(slicing ? { slicing } : {}), ...(whyEmpty ? { whyEmpty } : {}) });
  // (One event for every listener: what they did with it is read back.)
  const fire = (map, type, event) => {
    const sent = { preventDefault() { sent.prevented = true; }, stopImmediatePropagation() { sent.stopped = true; }, ...event };
    for (const listener of map.get(type) ?? []) listener(sent);
    return sent;
  };
  let clock = 0;
  // (Each press 100 ms after the last, as a double click's would be, unless `wait` says otherwise.)
  const press = (x, y, shiftKey = false, wait = 100) => fire(listeners.canvas, 'pointerdown', { button: 0, pointerId: 1, clientX: x, clientY: y, shiftKey, timeStamp: clock += wait });
  // (`extra`: more of the event: where it was typed, its own preventDefault.)
  const key = (type, key, extra = {}) => fire(listeners.window, type, { key, code: key === ' ' ? 'Space' : key, ...extra });
  const move = (x, y) => fire(listeners.canvas, 'pointermove', { pointerId: 1, clientX: x, clientY: y });
  const release = (x, y) => fire(listeners.canvas, 'pointerup', { pointerId: 1, clientX: x, clientY: y });
  const dblclick = () => fire(listeners.canvas, 'dblclick', {});
  // A pointer by its id (a finger, say): pressed, moved, let go, taken away by the system, and its capture let go
  // (after a release, or a touch's own capture, which the browser holds on the canvas whether or not the tool asked).
  const down = (id, x, y) => fire(listeners.canvas, 'pointerdown', { button: 0, pointerId: id, clientX: x, clientY: y, timeStamp: clock += 100 });
  const drag = (id, x, y) => fire(listeners.canvas, 'pointermove', { pointerId: id, clientX: x, clientY: y });
  const up = (id, x, y) => fire(listeners.canvas, 'pointerup', { button: 0, pointerId: id, clientX: x, clientY: y });
  const takeAway = id => fire(listeners.canvas, 'pointercancel', { pointerId: id });
  const lose = id => { captured.delete(id); fire(listeners.canvas, 'lostpointercapture', { pointerId: id }); };
  // A key as the browser sends it to the window's listeners, in the order they were added: one that stops it is the
  // last to hear it. (`repeat`: one of a held key's repeats.)
  const sent = (type, key, extra = {}) => {
    const event = { key, code: key === ' ' ? 'Space' : key, repeat: false, ...extra,
      preventDefault() { event.prevented = true; }, stopImmediatePropagation() { event.stopped = true; } };
    for (const listener of listeners.window.get(type) ?? []) { listener(event); if (event.stopped) break; }
    return event;
  };
  return { cut, committed, reports, overlay, press, key, move, release, dblclick, down, drag, up, takeAway, lose, sent };
}

/** Where a key is typed: a stand-in element (a text field, or a button), in a dialog that holds the page (opened with showModal) or not. */
const typedIn = ({ tag = 'INPUT', type = 'text', modal = false } = {}) => ({ tagName: tag, type, isContentEditable: false,
  closest: selector => modal && selector === 'dialog:modal' ? { open: true } : null });
/** An event's own preventDefault and stopImmediatePropagation, counted. */
function watched() {
  const calls = { prevented: 0, stopped: 0 };
  return { calls, preventDefault() { calls.prevented++; }, stopImmediatePropagation() { calls.stopped++; } };
}

// Where the solids' box is empty, the page may know why (main-tools.ts: only Cages whose forms are still being made, or
// could not be made, are there to cut): the tool says that in place of the general words, which said there was no solid
// (scripts/cage-release-rules.test.mjs has the page's side). Held keys still say nothing, the page not asked; a tool
// that may not start now says the general words, as before.
test('a cut tool with nothing to cut says why where the page knows, else the general words, as before', () => {
  const empty = () => new THREE.Box3();
  {
    let asked = 0;
    const { cut, reports } = tool({ bounds: empty, whyEmpty: () => { asked++; return 'Cage 1\'s form is still being made · Try again in a moment'; } });
    cut.begin('line');
    assert.equal(reports.at(-1), 'Line cut · Cage 1\'s form is still being made · Try again in a moment');
    assert.equal(cut.active, false);
    cut.begin('circle', true);
    assert.equal(reports.length, 1, 'held keys say nothing');
    assert.equal(asked, 1, 'and ask nothing');
  }
  {
    const { cut, reports } = tool({ bounds: empty, whyEmpty: () => undefined });
    cut.begin('polygon');
    assert.equal(reports.at(-1), 'Polygon cut · Add an SDF solid, or convert your mesh to an SDF volume first.');
  }
  {
    let asked = 0;
    const { cut, reports } = tool({ canStart: () => false, whyEmpty: () => { asked++; return 'Not these words'; } });
    cut.begin('line');
    assert.equal(reports.at(-1), 'Line cut · Add an SDF solid, or convert your mesh to an SDF volume first.');
    assert.equal(asked, 0);
  }
});

test('a polygon whose last corner Shift snaps onto its first is closed by that click, as a click on the first corner closes it', () => {
  const { cut, committed, reports, press, key } = tool();
  cut.begin('polygon');
  press(300, 200); press(600, 200); press(600, 400); press(300, 400);
  // Shift held: from (300, 400) straight up, onto the first corner, though the pointer is 25 pixels to its right.
  key('keydown', 'Shift'); press(325, 200, true);
  assert.equal(committed.length, 1, `the outline is cut with (${reports.at(-1)})`);
  assert.equal(committed[0].sdf.contour.length, 4, 'four corners, the first not taken twice');
  assert.equal(cut.active, false);
});

test('a click near the first corner closes a polygon as before; one far from it, snapped or not, adds a corner', () => {
  const { cut, committed, press, key } = tool();
  cut.begin('polygon');
  press(300, 200); press(600, 200); press(600, 400);
  key('keydown', 'Shift'); press(400, 360, true);
  assert.equal(committed.length, 0, 'snapped along the bottom, far from the first corner: a fourth corner');
  key('keyup', 'Shift'); press(305, 206);
  assert.equal(committed.length, 1); assert.equal(committed[0].sdf.contour.length, 4);
});

test('a double click on the first corner, the tool out by held Ctrl+Shift, cuts once and starts no stray outline', () => {
  // Still held when the cut lands, the keys take the tool out again for the next one (main.ts, onCommit).
  const { cut, committed, reports, press, dblclick } = tool({ onCommit: (cut, shape) => cut.begin(shape.shape, true) });
  cut.begin('polygon', true);
  press(300, 200); press(600, 200); press(600, 400); press(300, 400);
  // The double click's first press closes the outline; its second press and the double click follow.
  const before = reports.length;
  press(300, 200); press(301, 200); dblclick();
  assert.equal(committed.length, 1, 'cut once');
  assert.equal(cut.active, true, 'out again for the next cut');
  assert.equal(cut.drawing, false, 'no corner of a new outline left under the pointer');
  assert.deepEqual(reports.slice(before).filter(line => line.includes('three corners')), [], 'nothing said about too few corners');
  // A press elsewhere starts the next outline as before.
  press(500, 300); assert.equal(cut.drawing, true);
});

test('after a cut by a double click, the next outline starts wherever it is clicked once the pointer has moved, and a double click with no outline says what it always said', () => {
  const { cut, committed, reports, press, move, dblclick } = tool({ onCommit: (cut, shape) => cut.begin(shape.shape, true) });
  cut.begin('polygon', true);
  press(300, 200); press(600, 200); press(600, 400); press(300, 400);
  press(300, 200); press(300, 200); dblclick();
  assert.equal(committed.length, 1); assert.equal(cut.drawing, false);
  move(420, 330); move(300, 200);
  press(300, 200); assert.equal(cut.drawing, true, 'a fresh click there is a first corner');
  // A double click on an empty canvas, the tool just out (no cut before it): one corner, and the hint for three, as before.
  const fresh = tool();
  fresh.cut.begin('polygon');
  fresh.press(200, 200); fresh.press(200, 200); fresh.dblclick();
  assert.equal(fresh.cut.drawing, true);
  assert.match(fresh.reports.at(-1), /at least three corners/);
  assert.equal(reports.filter(line => line.includes('three corners')).length, 0);
});

test('after a cut closed by a held-key click, a later click on the same spot, the pointer still, starts the next outline', () => {
  const { cut, committed, press } = tool({ onCommit: (cut, shape) => cut.begin(shape.shape, true) });
  cut.begin('polygon', true);
  press(300, 200); press(600, 200); press(600, 400); press(300, 400);
  press(300, 200);
  assert.equal(committed.length, 1); assert.equal(cut.drawing, false);
  // A second of rest, then a click where the pointer still is: no double click, a first corner.
  press(300, 200, false, 1000);
  assert.equal(cut.drawing, true);
});

test('a Line cut drawn with one finger: a second finger that lands and lifts mid-drag takes nothing over and cuts nothing', () => {
  const { cut, committed, down, drag, up, lose } = tool();
  cut.begin('line');
  down(1, 100, 300); drag(1, 500, 300);
  // A resting thumb, or the start of a pinch: pressed, moved down the view and lifted.
  assert.equal(down(2, 450, 100).stopped, true, 'the second press starts nothing else either');
  drag(2, 460, 500); up(2, 460, 500); lose(2);
  assert.equal(committed.length, 0, 'nothing cut along the second finger');
  assert.equal(cut.active, true); assert.equal(cut.drawing, true, 'the first finger\'s line is still being drawn');
  drag(1, 800, 300); up(1, 800, 300); lose(1);
  assert.equal(committed.length, 1, 'the first finger\'s line is cut when it lifts');
  assert.ok(Math.abs(committed[0].plane.normal.y) > .99, `across the view, as the first finger drew it (${committed[0].plane.normal.toArray()})`);
});

test('a Circle cut drawn with one finger: its release cuts the circle it drew though a second finger is still down, and the tool is not put away by the lost pointer', () => {
  const { cut, committed, down, drag, up, lose } = tool();
  cut.begin('circle');
  // From the middle of the view (the origin) out 150 pixels: a unit.
  down(1, 450, 300); drag(1, 600, 300);
  down(2, 100, 100); drag(2, 200, 120);
  up(1, 600, 300); lose(1);
  assert.equal(committed.length, 1, 'cut when the first finger lifts');
  assert.equal(committed[0].shape, 'circle');
  assert.ok(Math.hypot(committed[0].position.x, committed[0].position.y) < 1e-6, `about the first finger's middle (${committed[0].position.toArray()})`);
  assert.ok(Math.abs(committed[0].sdf.bottomRadius * committed[0].scale - 1) < 1e-6, 'as wide as it drew it');
  // The second finger, still down, starts nothing: its moves and its release cut nothing more.
  drag(2, 300, 200); up(2, 300, 200); lose(2);
  assert.equal(committed.length, 1);
});

test('a pointer the system takes away cancels a Line drag only if it is the drag\'s own: another one leaves the drag alone', () => {
  const line = tool();
  line.cut.begin('line');
  line.down(1, 100, 300); line.drag(1, 500, 300);
  line.takeAway(2);
  assert.equal(line.cut.drawing, true, 'another pointer taken away leaves the line being drawn');
  // Its own pointer taken away: as before, nothing is cut and the tool is put away.
  line.takeAway(1);
  assert.equal(line.cut.active, false); assert.equal(line.committed.length, 0);
});

test('the one pointer in use taken away by the system after placing a Poly cut\'s corners puts the tool away and clears the outline, as before', () => {
  const { cut, committed, reports, overlay, press, key, takeAway } = tool();
  cut.begin('polygon');
  press(300, 200); press(600, 200); press(600, 400);
  assert.equal(overlay.hidden, false, 'the outline is shown');
  takeAway(1);
  assert.equal(cut.active, false, 'the tool is put away');
  assert.equal(cut.drawing, false, 'its corners are gone'); assert.equal(overlay.hidden, true, 'and the outline with them');
  assert.equal(committed.length, 0, 'nothing is cut');
  // Out again, nothing of the old outline is left: a click is a first corner, and Enter asks for three.
  cut.begin('polygon'); press(450, 300); key('keydown', 'Enter');
  assert.equal(committed.length, 0); assert.match(reports.at(-1), /at least three corners/);
});

test('with nothing drawn, any pointer taken away by the system puts the tool away, as before', () => {
  for (const shape of ['line', 'circle', 'polygon']) {
    const { cut, overlay, takeAway } = tool();
    cut.begin(shape);
    takeAway(7);
    assert.equal(cut.active, false, `${shape}: put away`); assert.equal(overlay.hidden, true);
  }
  // A click with a Circle cut, too small a circle to cut with, leaves nothing drawn: the same.
  const { cut, committed, down, up, lose, takeAway } = tool();
  cut.begin('circle');
  down(1, 450, 300); up(1, 450, 300); lose(1);
  assert.equal(cut.active, true); assert.equal(cut.drawing, false); assert.equal(committed.length, 0);
  takeAway(2);
  assert.equal(cut.active, false);
});

test('keys typed in the rename box are its own while a cut tool is out: a Poly cut begun is neither cut nor shortened by them', () => {
  const { cut, committed, reports, press, key } = tool();
  cut.begin('polygon');
  press(300, 200); press(600, 200); press(600, 400);
  // A name in the Scene list double-clicked: the rename box (a dialog that holds the page) has the focus in its name field.
  const name = typedIn({ modal: true });
  for (const typed of [' ', 'Backspace', 'Enter', 'Escape']) {
    const down = watched(), up = watched();
    key('keydown', typed, { target: name, ...down }); key('keyup', typed, { target: name, ...up });
    assert.deepEqual([down.calls, up.calls], [{ prevented: 0, stopped: 0 }, { prevented: 0, stopped: 0 }], `${typed === ' ' ? 'Space' : typed} reaches the box`);
  }
  assert.equal(committed.length, 0, 'the Enter that confirms the name makes no cut');
  assert.equal(cut.active, true, 'the Escape that closes the box leaves the tool out');
  assert.equal(reports.filter(line => line.includes('cancelled')).length, 0);
  // Back on the canvas, the keys are the tool's as before: Backspace takes the third corner back, Enter is too few.
  key('keydown', 'Backspace'); key('keydown', 'Enter');
  assert.equal(committed.length, 0); assert.match(reports.at(-1), /at least three corners/);
  press(600, 400); key('keydown', 'Enter');
  assert.equal(committed.length, 1, 'cut by Enter'); assert.equal(committed[0].sdf.contour.length, 3, 'the three corners clicked, none taken by the box');
});

test('while a box that holds the page is open, its keys are its own wherever the focus is: a Poly cut begun is neither cut, shortened nor put away', () => {
  const { cut, committed, reports, press, key } = tool();
  cut.begin('polygon');
  press(300, 200); press(600, 200); press(600, 400);
  // Hotkeys open (showModal), its rows redrawn after a key was set: the focused button went with them, and the focus
  // fell to the page, where the keys now land. The box is still open, and the browser closes it on an Escape left to it.
  const page = typedIn({ tag: 'BODY', type: undefined });
  holding = { open: true };
  try {
    for (const target of [page, undefined]) for (const typed of [' ', 'Backspace', 'Enter', 'Escape']) {
      const down = watched(), up = watched();
      key('keydown', typed, { target, ...down }); key('keyup', typed, { target, ...up });
      assert.deepEqual([down.calls, up.calls], [{ prevented: 0, stopped: 0 }, { prevented: 0, stopped: 0 }],
        `${typed === ' ' ? 'Space' : typed} ${target ? 'on the page' : 'with no element'} reaches the box`);
    }
  } finally { holding = null; }
  assert.equal(committed.length, 0, 'the Enter is not a cut');
  assert.equal(cut.active, true, 'the Escape that closes the box leaves the tool out');
  assert.equal(reports.filter(line => line.includes('cancelled')).length, 0);
  // The box closed, the keys on the page are the tool's, as before: Backspace takes the third corner back, Escape puts the tool away.
  key('keydown', 'Backspace', { target: page }); key('keydown', 'Enter', { target: page });
  assert.equal(committed.length, 0); assert.match(reports.at(-1), /at least three corners/);
  const escape = watched();
  key('keydown', 'Escape', { target: page, ...escape });
  assert.deepEqual(escape.calls, { prevented: 1, stopped: 1 });
  assert.equal(cut.active, false); assert.equal(reports.at(-1), 'Polygon cut cancelled.');
});

const { spendBoxPresses } = await load('box-presses');
// The page's first key listeners (box-presses.ts, main.ts's first import), on the window before the tool's.
const guarded = () => spendBoxPresses(globalThis.window, () => holding ? [holding] : []);
const outcome = event => ({ prevented: !!event.prevented, stopped: !!event.stopped });

test('Escape held down in a box that holds the page (Hotkeys, a key just taken off): once the box has closed, its repeats are spent and the Line cut stays out; let go and pressed again, Escape puts it away as before', () => {
  const { cut, reports, sent } = tool({ before: guarded });
  cut.begin('line');
  // Hotkeys open, its rows redrawn after a key was taken off: the focus on the page. The first press is the box's,
  // which the browser closes.
  const page = typedIn({ tag: 'BODY', type: undefined });
  holding = { open: true };
  try {
    assert.deepEqual(outcome(sent('keydown', 'Escape', { target: page })), { prevented: false, stopped: false }, 'the first press reaches the box');
  } finally { holding = null; }
  for (let n = 0; n < 3; n++) {
    assert.deepEqual(outcome(sent('keydown', 'Escape', { target: page, repeat: true })), { prevented: true, stopped: true }, `repeat ${n + 1} is spent`);
    assert.equal(cut.active, true, `repeat ${n + 1}: the tool stays out`);
  }
  assert.deepEqual(reports.filter(line => line.includes('cancelled')), [], 'nothing is cancelled');
  // Let go, and pressed again: the tool's, as before.
  assert.deepEqual(outcome(sent('keyup', 'Escape', { target: page })), { prevented: false, stopped: false });
  assert.deepEqual(outcome(sent('keydown', 'Escape', { target: page })), { prevented: true, stopped: true });
  assert.equal(cut.active, false); assert.equal(reports.at(-1), 'Line cut cancelled.');
});

test('Enter held down in the rename box over a Poly cut begun (its Scene list row double-clicked): once the box has closed, its repeats are spent and nothing is cut; let go and pressed again, Enter closes the outline as before', () => {
  const { cut, committed, press, sent } = tool({ before: guarded });
  cut.begin('polygon');
  press(300, 200); press(600, 200); press(600, 400);
  // The first press is the Name field's, which renames and closes the box, sending the focus to the view.
  holding = { open: true };
  try {
    assert.deepEqual(outcome(sent('keydown', 'Enter', { target: typedIn({ modal: true }) })), { prevented: false, stopped: false }, 'the first press reaches the field');
  } finally { holding = null; }
  const view = { tagName: 'CANVAS', isContentEditable: false, closest: () => null };
  for (let n = 0; n < 3; n++) {
    assert.deepEqual(outcome(sent('keydown', 'Enter', { target: view, repeat: true })), { prevented: true, stopped: true }, `repeat ${n + 1} is spent`);
    assert.equal(committed.length, 0, `repeat ${n + 1}: nothing is cut`);
  }
  assert.equal(cut.drawing, true, 'the outline is still being drawn');
  sent('keyup', 'Enter', { target: view });
  assert.deepEqual(outcome(sent('keydown', 'Enter', { target: view })), { prevented: true, stopped: true });
  assert.equal(committed.length, 1, 'pressed again from the view, Enter closes the outline and cuts, as before');
});

test('with no box open, a held Escape\'s repeats go on past the cut tool as before: its first press puts the tool away, the repeats reach the listeners after it', () => {
  const { cut, reports, sent } = tool({ before: guarded });
  cut.begin('line');
  const heard = [];
  globalThis.window.addEventListener('keydown', event => heard.push(event.repeat ? 'repeat' : 'press'));
  const view = { tagName: 'CANVAS', isContentEditable: false, closest: () => null };
  assert.deepEqual(outcome(sent('keydown', 'Escape', { target: view })), { prevented: true, stopped: true });
  assert.equal(cut.active, false); assert.equal(reports.at(-1), 'Line cut cancelled.');
  for (let n = 0; n < 2; n++) assert.deepEqual(outcome(sent('keydown', 'Escape', { target: view, repeat: true })), { prevented: false, stopped: false });
  assert.deepEqual(heard, ['repeat', 'repeat'], 'the first press was the tool\'s alone; its repeats go on to the next in the order');
});

test('in a text field outside a dialog, Space, Enter and Backspace are the field\'s; Escape there still puts the tool away', () => {
  const { cut, committed, reports, press, key } = tool();
  cut.begin('polygon');
  press(300, 200); press(600, 200); press(600, 400);
  const field = typedIn();
  for (const typed of [' ', 'Backspace', 'Enter']) {
    const down = watched();
    key('keydown', typed, { target: field, ...down });
    assert.deepEqual(down.calls, { prevented: 0, stopped: 0 }, `${typed === ' ' ? 'Space' : typed} is typed`);
  }
  assert.equal(committed.length, 0); assert.equal(cut.drawing, true);
  const escape = watched();
  key('keydown', 'Escape', { target: field, ...escape });
  assert.deepEqual(escape.calls, { prevented: 1, stopped: 1 });
  assert.equal(cut.active, false); assert.equal(reports.at(-1), 'Polygon cut cancelled.');
});

test('keys on a button outside a dialog that holds the page are the tool\'s, as before', () => {
  const { cut, committed, press, key } = tool();
  cut.begin('polygon');
  press(300, 200); press(600, 200); press(600, 400); press(300, 400);
  // (The Poly cut button itself, say, still focused: Space, Backspace and Enter are taken.)
  const button = typedIn({ tag: 'BUTTON', type: 'button' }), checkbox = typedIn({ type: 'checkbox' });
  for (const [typed, target] of [[' ', button], [' ', checkbox], ['Backspace', button]]) {
    const down = watched();
    key('keydown', typed, { target, ...down });
    assert.deepEqual(down.calls, { prevented: 1, stopped: 1 }, `${typed === ' ' ? 'Space' : typed} on a ${target.type}`);
  }
  key('keydown', 'Enter', { target: button });
  assert.equal(committed.length, 1); assert.equal(committed[0].sdf.contour.length, 3, 'Backspace took the fourth corner back');
});

test('with the cut tool out by held Ctrl+Shift, Space pressed in Hotkeys to record Ctrl+Shift+Space reaches the recorder', () => {
  const { cut, key } = tool();
  cut.begin('line', true);
  // '＋ Key' pressed: the focus on that button, in the Customize dialog (opened with showModal).
  const down = watched(), up = watched(), recording = typedIn({ tag: 'BUTTON', type: 'button', modal: true });
  key('keydown', ' ', { target: recording, ctrlKey: true, shiftKey: true, ...down });
  key('keyup', ' ', { target: recording, ctrlKey: true, shiftKey: true, ...up });
  assert.deepEqual([down.calls, up.calls], [{ prevented: 0, stopped: 0 }, { prevented: 0, stopped: 0 }]);
  // On the canvas, Space is still the tool's.
  const canvas = watched();
  key('keydown', ' ', canvas);
  assert.deepEqual(canvas.calls, { prevented: 1, stopped: 1 });
});

test('a cut made with the tool out by held Ctrl+Shift keeps its own message as the tool comes out again for the next', () => {
  const missed = 'Line cut · The line missed the solids to cut';
  // (As main.ts does: the cut says what became of it, then, the keys still held, the tool is out again.)
  const held = tool({ onCommit: (cut, shape) => { held.reports.push(shape.shape === 'line' ? missed : 'Polygon cut · Cutter added beneath Suzanne'); cut.begin(shape.shape, true); } });
  held.cut.begin('line', true);
  assert.match(held.reports.at(-1), /^Line cut · Drag across the solid/, 'the instructions as it first comes out');
  held.press(100, 300); held.move(800, 300); held.release(800, 300);
  assert.equal(held.committed.length, 1); assert.equal(held.cut.active, true, 'out again');
  assert.equal(held.reports.at(-1), missed);
  // A polygon closed on its first corner, the same.
  held.cut.begin('polygon', true);
  assert.match(held.reports.at(-1), /^Polygon cut · Click its corners/);
  held.press(300, 200); held.press(600, 200); held.press(600, 400); held.press(300, 200);
  assert.equal(held.committed.length, 2); assert.equal(held.cut.active, true);
  assert.equal(held.reports.at(-1), 'Polygon cut · Cutter added beneath Suzanne');
  // Out again later, by the keys or a button, its instructions as before.
  held.cut.cancel(); held.cut.begin('line', true);
  assert.match(held.reports.at(-1), /^Line cut · Drag across the solid/);
  held.cut.cancel(); held.cut.begin('circle');
  assert.match(held.reports.at(-1), /^Circle cut · Drag from the middle/);
});

test('with Slice on, the cut tools do not say that the red side is removed: it becomes the new piece', () => {
  const line = 'Line cut · Drag across the solid · Shift snaps to 45° · Hold Space to move the line · Red side is removed · Reverse the drag to cut the other side · Escape cancels';
  let slicing = true;
  const { cut, reports, overlay, press, move } = tool({ slicing: () => slicing });
  const label = () => overlay.querySelector('span').textContent;
  for (const shape of ['line', 'circle', 'polygon']) {
    cut.begin(shape);
    assert.doesNotMatch(reports.at(-1), /removed/, `${shape}: ${reports.at(-1)}`);
    assert.doesNotMatch(label(), /removed/, `${shape}: the label says ${label()}`);
    cut.cancel();
  }
  cut.begin('line');
  assert.match(reports.at(-1), /^Line cut · Drag across the solid · Shift snaps to 45° · Hold Space to move the line · Red side becomes the new piece · /);
  assert.equal(label(), 'Red becomes the new piece');
  cut.cancel();
  // Slice off again: the words as they always were.
  slicing = false;
  cut.begin('line');
  assert.equal(reports.at(-1), line);
  assert.equal(label(), 'Red is removed');
  // Switched on while the tool is out: the label says so once red is drawn.
  slicing = true;
  press(100, 300); move(400, 300);
  assert.equal(label(), 'Red becomes the new piece');
});

test('Slice switched while a cut tool is out: asked again (main.ts does, at the switch), its label says at once what becomes of what is red, either way', () => {
  let slicing = false;
  const { cut, overlay, move } = tool({ slicing: () => slicing });
  const label = () => overlay.querySelector('span').textContent;
  for (const shape of ['line', 'circle', 'polygon']) {
    cut.begin(shape);
    assert.equal(label(), 'Red is removed', shape);
    slicing = true; cut.relabel();
    assert.equal(label(), 'Red becomes the new piece', `${shape}: switched on, before any press`);
    // (A Line or Circle cut with no press takes no notice of the pointer moving: the label stays as it was told.)
    move(300, 300);
    assert.equal(label(), 'Red becomes the new piece', `${shape}: as the pointer moves`);
    slicing = false; cut.relabel();
    assert.equal(label(), 'Red is removed', `${shape}: and off again`);
    cut.cancel();
  }
});

test('with a cut tool out, only the keys that would be the tool\'s (Escape, Space, and Enter or Backspace while a polygon has corners) ask the page for a box; Shift held through a drag, repeat after repeat, asks nothing', () => {
  const { cut, press, key } = tool();
  const asks = (type, name, extra) => { asked = 0; const sent = key(type, name, extra); return [asked, !!sent.prevented]; };
  try {
    cut.begin('line');
    press(300, 200);
    for (const [name, extra] of [['Shift', {}], ['Shift', { repeat: true }], ['Shift', { repeat: true }], ['Control', {}], ['ArrowDown', { repeat: true }], ['f', {}], ['Enter', {}], ['Backspace', {}]]) {
      assert.deepEqual(asks('keydown', name, extra), [0, false], `${name}${extra.repeat ? ' held' : ''}`);
    }
    assert.deepEqual(asks('keyup', 'Shift'), [0, false]);
    assert.deepEqual(asks('keydown', ' '), [1, true], 'Space moves the line: asked once');
    assert.deepEqual(asks('keyup', ' '), [1, true]);
    assert.deepEqual(asks('keydown', 'Escape'), [1, true], 'Escape puts the tool away: asked once');
    assert.equal(cut.active, false);
    assert.deepEqual(asks('keydown', 'Escape'), [0, false], 'the tool away: nothing asked');
    // A polygon: Enter and Backspace are the tool's once it has a corner.
    cut.begin('polygon');
    assert.deepEqual([asks('keydown', 'Enter'), asks('keydown', 'Backspace')], [[0, false], [0, false]], 'no corner yet');
    press(300, 200);
    assert.deepEqual(asks('keydown', 'Backspace'), [1, true]);
    press(300, 200); press(400, 300); press(300, 400);
    holding = { open: true };
    assert.deepEqual([asks('keydown', 'Enter'), asks('keydown', ' '), asks('keydown', 'Escape')], [[1, false], [1, false], [1, false]], 'a box open: asked, and left to the box');
    assert.equal(cut.active, true);
    holding = null;
    assert.deepEqual(asks('keydown', 'Enter'), [1, true]);
  } finally { holding = null; }
});
