import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// Matrix's preview on the page (src/matrix-preview.ts), driven here without
// a browser: a runner whose answers the test gives when it chooses, so that
// an answer can land in the middle of a press or a drag. The drag in the
// real app is in scripts/browser/matrix.spec.mjs.
const listeners = {};
globalThis.window = { addEventListener(type, fn) { (listeners[type] ??= []).push(fn); }, removeEventListener(type, fn) { listeners[type] = (listeners[type] ?? []).filter(f => f !== fn); } };
// (The box that holds the page while one is open, opened with showModal: the page's `dialog:modal`.)
let holding = null;
// (The page asks its boxes themselves, not the whole page for one (src/box-presses.ts): this one, opened once, holds
// the page whenever `holding` says so.)
(await load('box-presses')).showBox({ showModal() {}, isConnected: true, matches: selector => selector === 'dialog:modal' && !!holding });
globalThis.document = { querySelector: () => null };
const { createMatrixPreview } = await load('matrix-preview');
const { spendBoxPresses } = await load('box-presses');
const { createHistory } = await load('history');
const { NO_PINS, MOST_SEAMS, MOST_STROKES, pinsKey } = await load('matrix-pins');
const { MATRIX_RESULT } = await load('matrix-job');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const element = () => ({ dataset: {}, style: {}, hidden: false, textContent: '', value: '', parentElement: null, setAttribute() {}, addEventListener() {}, removeEventListener() {} });
const aborted = () => Object.assign(new Error('Superseded SDF rebuild'), { name: 'AbortError' });

/** `canDrag`: whether a press on an arrow, or with the brush or the pen out, may be Matrix's (main.ts gives its own).
 * `release`: how a material that may have been drawn is let go (main.ts gives its own: program-keeper.ts). */
function setup({ canDrag = () => true, release } = {}) {
  let pins = NO_PINS, form = 'form1', busy = false, detail = 'normal', seams = false, joggle, explode = 0, wall = false, buttons = { across: 20, deep: 5 }, mother = false, scale = 1;
  const calls = [];
  const history = createHistory(() => ({ pins }), state => { pins = state.pins; preview.pinsChanged(); }, state => pinsKey(state.pins), () => 0);
  const canvas = { ...element(), getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }), clientWidth: 800, clientHeight: 600, setPointerCapture() {}, releasePointerCapture() {} };
  const camera = new THREE.PerspectiveCamera(40, 800 / 600, .1, 100);
  camera.position.set(0, 0, 30); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(); camera.updateProjectionMatrix();
  const line = element(), looked = [], scene = new THREE.Scene();
  // (Buttons whose click the test can make: the chips and Look along pull.)
  const button = () => { const b = { ...element(), attributes: {}, click() { b.onClick?.(); } };
    b.setAttribute = (name, value) => { b.attributes[name] = value; }; b.addEventListener = (type, fn) => { if (type === 'click') b.onClick = fn; }; return b; };
  // (The pieces slider, whose moves the test can make.)
  const slider = { ...element(), addEventListener(type, fn) { if (type === 'input') slider.onInput = fn; } };
  const chips = Array.from({ length: 12 }, button), makeButton = button(), lookButton = button(), paintButton = button(), mergeButton = button(), lockButton = button(), bestButton = button(), seamButton = button(), straysButton = button(), proposeButton = button();
  let off = false, slowly = 0;
  // (No form to check while `formless`, as with every shape hidden; and why, as the page tells it: `unseen`.)
  let formless = false, unseen = '';
  const worked = [];
  // (The shape under the form, for what is set on it to hold to: none unless a test gives one a place.)
  let shape = null;
  // (Each key its own queue, as the worker's: Make blocks' job and the preview's checks drop only their own.)
  const drop = (key = 'matrix') => { const last = calls.findLast(call => (call.key ?? 'matrix') === key); if (last && !last.settled) { last.settled = true; last.reject(aborted()); } };
  const preview = createMatrixPreview({
    runner: {
      run(job, key, progress) {
        const call = { pass: job.matrix.pass, pins: job.matrix.pins ?? NO_PINS, detail: job.matrix.detail, seams: job.matrix.seams, joggle: job.matrix.joggle, patches: job.matrix.patches, walls: job.matrix.walls, buttons: job.matrix.buttons, mother: job.matrix.mother, motherScale: job.matrix.motherScale,
          ...(job.matrix.make ? { make: true, key, progress, lugs: job.matrix.lugs, spare: job.matrix.spare } : {}) };
        const promise = new Promise((resolve, reject) => { call.resolve = result => { call.settled = true; resolve([{ id: MATRIX_RESULT, matrix: result }]); }; call.reject = reject; });
        // (As the worker's queue: a new job of the key drops the one before it.)
        drop(key); calls.push(call);
        return promise;
      },
      abandon: drop, cancel: drop, dispose() {},
    },
    scene, invalidate() {}, form: () => formless ? null : ({ objects: [{}], settings: {} }), outOfView: () => unseen, signature: () => form, detail: () => detail, seams: () => seams, joggle: () => joggle, explode: () => explode, wall: () => wall, buttons: () => buttons, mother: () => mother, mouldScale: () => scale,
    millimetre: () => 1, units: () => 'mm', nearest: () => null, button: element(), line, covers: [],
    pins: () => pins,
    setPins(next, step) { if (step === 'begin') history.begin(); pins = next; if (step === 'commit') history.commit(); },
    canDrag, idle: () => !busy, bars: [], camera: () => camera, canvas, proposeButton, slider, sliderRow: element(), sliderValue: element(), fewestButton: element(),
    chips, chipsRow: element(), lookButton, lookAlong: (pull, centre) => { looked.push({ pull: pull.toArray(), centre: centre.toArray() }); },
    // (The form's surface: the plane z = 0, forty pixels to a unit about the middle of the view; none while `off`.)
    shapeAt: () => shape ? { on: 'ball', at: [...shape] } : null, place: id => id === 'ball' ? shape : null,
    mergeButton, lockButton, bestButton, seamButton, straysButton, paintButton, brush: { ...element(), value: '4' }, brushRow: element(), surfaceAt: (x, y) => { for (const until = performance.now() + slowly; performance.now() < until;); return off ? null : new THREE.Vector3((x - 400) / 40, (300 - y) / 40, 0); },
    worked: ms => worked.push(ms), makeButton, ...(release ? { release } : {}),
  });
  const fire = (type, x, y, more = {}) => {
    const event = { type, target: canvas, button: 0, buttons: type === 'pointerup' ? 0 : 1, pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: x, clientY: y,
      preventDefault() { event.taken = true; }, stopPropagation() {}, ...more };
    for (const fn of listeners[type] ?? []) fn(event);
    return !!event.taken;
  };
  const key = (name, target = canvas) => { const event = { key: name, target, preventDefault() { event.taken = true; }, stopPropagation() {} }; for (const fn of listeners.keydown ?? []) fn(event); return !!event.taken; };
  return { preview, scene, calls, line, history, fire, key, worked, makeButton, setSlowly: ms => { slowly = ms; }, setShape: value => { shape = value; }, setPins: value => { pins = value; }, mergeButton, lockButton, bestButton, seamButton, straysButton, proposeButton, chips, lookButton, paintButton, looked, setBusy: value => { busy = value; }, setOff: value => { off = value; }, pins: () => pins, setForm: value => { form = value; }, setDetail: value => { detail = value; }, setSeams: value => { seams = value; }, setJoggle: value => { joggle = value; }, setExplode: value => { explode = value; }, setWall: value => { wall = value; }, setButtons: value => { buttons = value; }, setMother: value => { mother = value; }, setScale: value => { scale = value; }, handles: () => JSON.parse(line.dataset.handles),
    setSlider: value => { slider.value = String(value); slider.onInput(); }, setFormless: value => { formless = value; }, setOutOfView: value => { unseen = value; },
    asked: () => calls.map(call => call.pass).join(',') };
}
/** An answer: its pieces as [role, centre, pull]. */
function answer(pass, pieces, parted = false, grid = new Uint8Array(512).fill(255)) {
  const arrangement = { pieces: pieces.length, pulls: pieces.flatMap(p => p[2]), centres: pieces.flatMap(p => p[1]), roles: pieces.map(p => p[0]),
    grid, counts: { clear: 10, lowDraft: 0, tolerated: 0, trapped: 0, unresolved: 0 }, areas: [],
    shapes: pieces.map((_, k) => ({ across: [10 + k, 20], depth: 5, draft: k === 1 ? 0 : 12, low: k === 1 ? .08 : 0, held: k === 3 ? .25 : 0 })) };
  return { pass, rough: pass === 'rough', arrangements: [arrangement], byBudget: new Array(13).fill(0), parted, fewest: pieces.length, origin: [-4, -4, -4], cell: 1, dims: [8, 8, 8],
    points: 10, tolerance: .05, spacing: 1, ms: 1, timings: {}, triangles: 1, helpers: 0 };
}
// Two blocks (up and down) and two of Matrix's own pieces, left (A) and right (B), both pulled up.
const UP = [0, 1, 0], A = [-6, 0, 0], B = [6, 0, 0];
const base = [[0, [0, 2, 0], UP], [1, [0, -6, 0], [0, -1, 0]], [-1, A, UP], [-1, B, UP]];
async function settled(s) {
  s.preview.setEnabled(true); s.preview.observe(); await sleep(5);
  s.calls.at(-1).resolve(answer('rough', base)); await sleep(5);
  s.calls.at(-1).resolve(answer('fine', base)); await sleep(5);
}
/** An edit: a rough check of the new form is in flight. */
async function edited(s) { s.setForm('form2'); s.preview.observe(); await sleep(300); assert.equal(s.calls.at(-1).pass, 'rough'); }
const summary = s => s.handles().map(h => [h.role, h.piece]);

test('the overlap the check lets pass goes on to the display with the pieces, for its own ray along a pull', async () => {
  // (sdf-raymarch.ts matrixHeld holds to the same depth as the check. An answer made before the allowance was
  // carried gives the display none, and it takes the figure it used then.)
  const s = setup(); await settled(s);
  assert.equal('allowance' in s.preview.shading().pieces, false);
  await edited(s);
  s.calls.at(-1).resolve({ ...answer('rough', base), allowance: .3 }); await sleep(5);
  assert.equal(s.preview.shading().pieces.allowance, .3);
});

test('a press without a move turns nothing, even when an answer lands under it; the fine check still follows', async () => {
  const s = setup(); await settled(s); await edited(s);
  const before = s.handles(), block = before.find(h => h.role === 0);
  s.fire('pointerdown', block.x, block.y);
  s.calls.at(-1).resolve(answer('rough', base)); await sleep(5);
  // No arrow moved onto the pressed one, none took a collar, and the fine check was asked for.
  assert.deepEqual(s.handles(), before);
  assert.equal(s.asked(), 'rough,fine,rough,fine');
  s.fire('pointerup', block.x, block.y); await sleep(5);
  assert.deepEqual(s.handles(), before);
  assert.equal(s.line.dataset.pins, '0');
  assert.equal(s.history.canUndo, false);
  assert.equal(s.preview.dragging, false);
  s.preview.dispose();
});

test('an answer that renumbers the pieces between a press and its first move: the pressed arrow is the one that turns', async () => {
  const s = setup(); await settled(s); await edited(s);
  const right = s.handles().find(h => h.role === -1 && h.piece === 3);
  s.fire('pointerdown', right.x, right.y);
  // The same pieces, the right one now numbered before the left.
  s.calls.at(-1).resolve(answer('rough', [base[0], base[1], [-1, B, UP], [-1, A, UP]])); await sleep(5);
  s.fire('pointermove', right.x + 30, right.y - 10);
  assert.deepEqual(s.pins().pieces[0].anchor, B);
  s.fire('pointerup', right.x + 30, right.y - 10); await sleep(5);
  const after = s.handles(), mine = after.find(h => h.role === 2), left = after.find(h => h.role === -1);
  assert.equal(mine.piece, 2);
  assert(mine.x > 500 && mine.pull[0] > .1 && mine.marked, JSON.stringify(mine));
  assert.deepEqual([left.piece, left.pull, left.marked], [3, UP, false]);
  s.preview.dispose();
});

test('an arrow just taken up shows once, in its piece\'s place, until an answer that knows of it comes back', async () => {
  const s = setup(); await settled(s); await edited(s);
  const right = s.handles().find(h => h.role === -1 && h.piece === 3);
  s.fire('pointerdown', right.x, right.y); s.fire('pointermove', right.x + 20, right.y - 10); s.fire('pointermove', right.x + 40, right.y - 20);
  assert.equal(s.pins().pieces.length, 1);
  s.fire('pointerup', right.x + 40, right.y - 20);
  assert.deepEqual(summary(s), [[0, 0], [1, 1], [-1, 2], [2, 3]]);
  // The check in flight was asked before the arrow was taken: its answer shows the piece as Matrix's own.
  const older = s.calls.at(-1);
  assert.equal(older.pins.pieces.length, 0);
  older.resolve(answer('rough', base)); await sleep(5);
  const shown = s.handles();
  assert.deepEqual(shown.map(h => [h.role, h.piece]), [[0, 0], [1, 1], [-1, 2], [2, 3]]);
  assert(shown[3].pull[0] > .1 && shown[3].marked, JSON.stringify(shown[3]));
  // The low-draft tint of that piece follows the turned pull too.
  assert(s.preview.shading().pieces.pulls[3].x > .1);
  // The next check knows the pull; its answer gives it the piece.
  const next = s.calls.at(-1);
  assert.equal(next.pins.pieces.length, 1);
  next.resolve(answer('rough', [base[0], base[1], base[2], [2, B, s.pins().pieces[0].direction]])); await sleep(5);
  assert.deepEqual(summary(s), [[0, 0], [1, 1], [-1, 2], [2, 3]]);
  assert.equal(s.calls.at(-1).pass, 'fine');
  s.preview.dispose();
});

test('a turned pull that takes no surface in the answer leaves Matrix\'s pieces their own arrows and tint', async () => {
  const s = setup(); await settled(s);
  const left = s.handles().find(h => h.role === -1 && h.piece === 2);
  const asked = s.calls.length;
  s.fire('pointerdown', left.x, left.y); s.fire('pointermove', left.x + 20, left.y - 10); s.fire('pointermove', left.x + 40, left.y - 20);
  // (Over a fine answer no check is asked for while the arrow is held: the display moves the borders by itself.)
  assert.equal(s.calls.length, asked);
  s.fire('pointermove', left.x + 60, left.y - 20);
  s.fire('pointerup', left.x + 60, left.y - 20); await sleep(5);
  const run = s.calls.at(-1);
  assert.equal(s.calls.length, asked + 1); assert.equal(run.pass, 'fine');
  assert.equal(run.pins.pieces.length, 1);
  // The answer knows the pull and gives it nothing: the two blocks and Matrix's other piece, now numbered 2.
  run.resolve(answer('fine', [base[0], base[1], [-1, B, UP]])); await sleep(5);
  assert.deepEqual(summary(s), [[0, 0], [1, 1], [-1, 2], [2, -1]]);
  assert.deepEqual(s.preview.shading().pieces.pulls.map(pull => pull.toArray()), [UP, [0, -1, 0], UP]);
  s.preview.dispose();
});

test('a drag is one undo step; a drag taken away leaves none and gives the pull back; over a fine answer no check follows a drag until its release, then the fine one', async () => {
  const s = setup(); await settled(s);
  const block = s.handles().find(h => h.role === 0), asked = s.calls.length;
  s.fire('pointerdown', block.x, block.y); s.fire('pointermove', block.x + 30, block.y);
  assert.equal(s.preview.dragging, true);
  assert(s.pins().parting);
  // (The display moves the borders with the arrow by itself, from the fine answer's labels: sdf-raymarch.ts matrixKeeps.)
  assert.equal(s.calls.length, asked);
  assert.deepEqual(s.preview.shading().pieces.answered.map(pull => pull.toArray()).slice(0, 2), [UP, [0, -1, 0]], 'the pulls the labels answer for go to the display');
  // Both blocks' arrows turned at once, opposite, and wear the collar.
  s.fire('pointercancel', block.x + 30, block.y); await sleep(5);
  assert.equal(s.pins().parting, undefined);
  assert.equal(s.history.canUndo, false);
  assert.deepEqual(s.handles().map(h => [h.role, h.pull, h.marked]).slice(0, 2), [[0, UP, false], [1, [0, -1, 0], false]]);
  s.fire('pointerdown', block.x, block.y); s.fire('pointermove', block.x + 30, block.y); s.fire('pointerup', block.x + 30, block.y); await sleep(5);
  assert.equal(s.history.canUndo, true);
  assert.equal(s.calls.at(-1).pass, 'fine', 'let go: the fine check, with no rough one before it');
  const parting = s.pins().parting;
  assert(parting && parting[0] > .1);
  s.history.undo();
  assert.equal(s.pins().parting, undefined);
  s.history.redo();
  assert.deepEqual(s.pins().parting, parting);
  // The check that follows the release goes on to the fine one.
  await sleep(300); s.preview.observe(); await sleep(300);
  s.calls.at(-1).resolve(answer('rough', [[0, [0, 2, 0], parting], [1, [0, -6, 0], parting.map(v => -v)], base[2], base[3]], true)); await sleep(5);
  assert.equal(s.calls.at(-1).pass, 'fine');
  const turned = s.handles();
  assert(turned[0].marked && turned[1].marked);
  assert.deepEqual(turned[0].pull.map((v, i) => Math.round((v + turned[1].pull[i]) * 1000)), [0, 0, 0]);
  s.preview.dispose();
});

test('a click on an arrow\'s head, or a chip, singles its piece out: the others fade, the line tells of it, Escape brings them back', async () => {
  const s = setup(); await settled(s);
  const solo = () => s.preview.shading().pieces.solo;
  assert.equal(solo(), -1);
  assert.equal(s.lookButton.hidden, true);
  // A click (a press and release without a move) on the left piece's arrow.
  const left = s.handles().find(h => h.role === -1 && h.piece === 2);
  s.fire('pointerdown', left.x, left.y); s.fire('pointerup', left.x, left.y);
  assert.equal(solo(), 2);
  assert.equal(s.line.dataset.solo, '2');
  assert.match(s.line.textContent, /^Piece 3 of 4 · 12 × 20 mm seen along its pull, 5 mm deep · lowest draft 12° · all of it releases$/);
  assert.deepEqual(s.chips.map(chip => chip.attributes['aria-pressed']).slice(0, 5), ['false', 'false', 'true', 'false', 'false']);
  assert.deepEqual(s.chips.map(chip => chip.hidden).slice(2, 6), [false, false, true, true]);
  assert.equal(s.lookButton.hidden, false);
  assert.equal(s.history.canUndo, false);
  assert.equal(s.pins().pieces.length, 0);
  // Another piece by its chip: one of the two blocks, and one that holds some surface back.
  s.chips[0].click();
  assert.equal(solo(), 0);
  assert.match(s.line.textContent, /^Piece 1 of 4, one of the two blocks · /);
  s.chips[3].click();
  assert.match(s.line.textContent, /25% of it does not release$/);
  // Look along pull: the view is asked to look down that piece's pull, at its middle.
  s.lookButton.click();
  assert.deepEqual(s.looked, [{ pull: UP, centre: B }]);
  // A new answer of the same pieces keeps it singled out; the same chip again brings all back.
  await edited(s);
  s.calls.at(-1).resolve(answer('rough', base)); await sleep(5);
  assert.equal(solo(), 3);
  assert.match(s.line.textContent, /^Piece 4 of 4 · .* · rough · updating…$/);
  s.chips[3].click();
  assert.equal(solo(), -1);
  assert.match(s.line.textContent, /^Two blocks: /);
  // Escape in the view does the same: taken only while a piece is out, and not while something else has a claim
  // on the key (a tool out, a job to cancel) or already took it.
  s.chips[1].click();
  assert.equal(solo(), 1);
  assert.match(s.line.textContent, /lowest draft 0°, 8% of it under 3° · all of it releases/);
  s.setBusy(true);
  assert.equal(s.key('Escape'), false);
  assert.equal(solo(), 1);
  s.setBusy(false);
  assert.equal(s.key('Escape', { tagName: 'BUTTON' }), false);
  assert.equal(solo(), 1);
  assert.equal(s.key('Escape'), true);
  assert.equal(solo(), -1);
  assert.equal(s.key('Escape'), false);
  // Matrix turned off with a piece out: nothing is left faded when it comes back.
  s.chips[2].click();
  assert.equal(solo(), 2);
  s.preview.setEnabled(false); s.preview.setEnabled(true);
  assert.equal(solo(), -1);
  assert.equal(s.line.dataset.solo, '');
  assert.equal(s.chips[2].attributes['aria-pressed'], 'false');
  // (On again, the form is checked afresh.)
  s.preview.observe(); await sleep(300);
  s.calls.at(-1).resolve(answer('rough', base)); await sleep(5);
  // An answer without the piece lets it go.
  s.chips[3].click();
  assert.equal(solo(), 3);
  s.calls.at(-1).resolve(answer('fine', base.slice(0, 3))); await sleep(5);
  assert.equal(solo(), -1);
  s.preview.dispose();
});

test('while a box that holds the page is open, Escape on the page is the box\'s: the piece stays singled out, Merge waits on, the pen stays out', async () => {
  const s = setup(); await labelled(s);
  // Hotkeys open, its rows redrawn after a key was set: the focus fell from the box to the page, where the key lands.
  const page = { tagName: 'BODY' };
  s.chips[1].click();
  assert.equal(s.line.dataset.solo, '1');
  holding = { open: true };
  try {
    assert.equal(s.key('Escape', page), false, 'nothing keeps the box open');
    assert.equal(s.line.dataset.solo, '1', 'the piece is still singled out');
    s.mergeButton.click();
    assert.equal(s.line.dataset.merge, 'on');
    assert.equal(s.key('Escape', page), false);
    assert.equal(s.line.dataset.merge, 'on', 'Merge still waits for its piece');
    s.mergeButton.click(); s.seamButton.click();
    assert.equal(s.line.dataset.seam, 'on');
    assert.equal(s.key('Escape', page), false);
    assert.equal(s.line.dataset.seam, 'on', 'the pen is still out');
  } finally { holding = null; }
  // The box closed: Escape on the page puts the pen away, then lets the piece go, as before.
  assert.equal(s.key('Escape', page), true);
  assert.equal(s.line.dataset.seam, '');
  assert.equal(s.line.dataset.solo, '1');
  assert.equal(s.key('Escape', page), true);
  assert.equal(s.line.dataset.solo, '');
  s.preview.dispose();
});

test('Escape held down in a box that holds the page: once the box has closed, its repeats leave the piece singled out; with no box open, a held Escape steps through Merge, then the piece, as before', async () => {
  // The page's first key listeners (box-presses.ts), then Matrix's: on a window with none left from other tests.
  const kept = Object.fromEntries(['keydown', 'keyup', 'blur'].map(type => [type, listeners[type] ?? []]));
  for (const type of Object.keys(kept)) listeners[type] = [];
  const spend = spendBoxPresses(globalThis.window, () => holding ? [holding] : []);
  const s = setup(); await labelled(s);
  // A key as the browser sends it: the window's listeners in the order they were added, the guard's at capture first;
  // one that stops it is the last to hear it. Whether it ended prevented.
  const page = { tagName: 'BODY' };
  const send = (key, more = {}) => {
    const event = { type: 'keydown', key, code: key, repeat: false, target: page, defaultPrevented: false, ...more,
      preventDefault() { event.defaultPrevented = true; }, stopPropagation() {}, stopImmediatePropagation() { event.halted = true; } };
    for (const fn of [...listeners[event.type] ?? []]) { fn(event); if (event.halted) break; }
    return event.defaultPrevented;
  };
  try {
    s.chips[1].click();
    assert.equal(s.line.dataset.solo, '1');
    // Hotkeys open, its rows redrawn after a key was set (the focus on the page), and Escape held down: the first press
    // is the box's, which the browser closes.
    holding = { open: true };
    assert.equal(send('Escape'), false);
    holding = null;
    for (let n = 0; n < 3; n++) {
      assert.equal(send('Escape', { repeat: true }), true, `repeat ${n + 1} is spent`);
      assert.equal(s.line.dataset.solo, '1', `repeat ${n + 1}: the piece is still singled out`);
    }
    send('Escape', { type: 'keyup' });
    // No box open, Merge waiting: a held Escape leaves Merge with its first press, and lets the piece go with its first
    // repeat, as before.
    s.mergeButton.click();
    assert.equal(s.line.dataset.merge, 'on');
    assert.equal(send('Escape'), true);
    assert.deepEqual([s.line.dataset.merge, s.line.dataset.solo], ['', '1'], 'the first press leaves Merge');
    assert.equal(send('Escape', { repeat: true }), true);
    assert.equal(s.line.dataset.solo, '', 'its first repeat lets the piece go');
    send('Escape', { type: 'keyup' });
  } finally {
    holding = null; s.preview.dispose(); spend();
    for (const [type, list] of Object.entries(kept)) listeners[type] = [...list, ...listeners[type] ?? []];
  }
});

test('a singled-out piece stays so while its arrow is taken up and turned', async () => {
  const s = setup(); await settled(s);
  s.chips[3].click();
  const right = s.handles().find(h => h.piece === 3);
  s.fire('pointerdown', right.x, right.y); s.fire('pointermove', right.x + 20, right.y - 10); s.fire('pointermove', right.x + 40, right.y - 20);
  s.fire('pointerup', right.x + 40, right.y - 20); await sleep(5);
  assert.equal(s.preview.shading().pieces.solo, 3);
  // The answer that knows the pull gives it the piece under another number: still the one singled out.
  s.calls.at(-1).resolve(answer('rough', [base[0], base[1], [2, B, s.pins().pieces[0].direction], base[2]])); await sleep(5);
  assert.equal(s.preview.shading().pieces.solo, 2);
  assert.match(s.line.textContent, /^Piece 3 of 4, your pull · /);
  s.preview.dispose();
});

test('a singled-out piece whose arrow is taken up and then given back (Escape mid-drag) is still the one singled out', async () => {
  const s = setup(); await settled(s);
  s.chips[3].click();
  const right = s.handles().find(h => h.piece === 3);
  s.fire('pointerdown', right.x, right.y); s.fire('pointermove', right.x + 20, right.y - 10);
  s.fire('pointercancel', right.x + 20, right.y - 10); await sleep(5);
  assert.equal(s.pins().pieces.length, 0);
  assert.equal(s.preview.shading().pieces.solo, 3);
  assert.equal(s.line.dataset.solo, '3');
  s.preview.dispose();
});

test('the brush: a stroke over the form paints for the singled-out piece, one undo step; one of Matrix\'s own becomes the user\'s', async () => {
  const s = setup(); await settled(s);
  // No piece out: the brush cannot be taken out, and a press on the form is the view's.
  assert.equal(s.paintButton.hidden, true);
  s.chips[3].click();
  assert.equal(s.paintButton.hidden, false);
  assert.equal(s.fire('pointerdown', 500, 300), false);
  s.fire('pointerup', 500, 300);
  assert.equal(s.pins().paint, undefined);
  // The brush out: a press on the form begins a stroke for that piece, which becomes the user's with the pull it had.
  s.paintButton.click();
  assert.equal(s.line.dataset.paint, 'on');
  assert.equal(s.fire('pointerdown', 500, 300), true);
  assert.equal(s.preview.dragging, true);
  assert.deepEqual(s.pins().pieces, [{ direction: UP, anchor: B }]);
  assert.deepEqual(s.pins().paint, [{ role: 2, radius: .32, points: [2.5, 0, 0] }]);
  // It grows as the pointer crosses the form (not for a move shorter than the brush), and rough checks are asked with it.
  // A quick move's stretch is filled in, so the stroke is one band; and a longer one (over four brushes) too, by
  // the surface found under the pointer's path on the screen (the owner's decision of 2026-11-20: a fast stroke is
  // one band over the surface it passed).
  s.fire('pointermove', 501, 300); s.fire('pointermove', 540, 300); s.fire('pointermove', 580, 260);
  {
    const points = s.pins().paint[0].points;
    assert.deepEqual(points.slice(0, 15), [2.5, 0, 0, 2.75, 0, 0, 3, 0, 0, 3.25, 0, 0, 3.5, 0, 0]);
    assert.deepEqual(points.slice(-3), [4.5, 1, 0]);
    for (let n = 3; n < points.length; n += 3) assert(Math.hypot(points[n] - points[n - 3], points[n + 1] - points[n - 2], points[n + 2] - points[n - 1]) <= .32 * .81, `no gap wider than the brush fills at point ${n / 3}`);
  }
  assert.equal(s.calls.at(-1).pass, 'rough');
  assert.equal(s.calls.at(-1).pins.paint.length, 1);
  // The paint is handed to the display at once, ahead of any answer: a band that reaches the brush.
  {
    const live = s.preview.shading().pieces.live;
    assert(live && live.points.length >= 8 && live.points.length <= 24 * 4, JSON.stringify(live));
    assert.deepEqual(live.points.slice(-4, -1), [4.5, 1, 0]);
    assert(live.points[3] < 0, 'no band runs to a stroke\'s first point');
    assert(live.points.at(-1) > 0, 'a band runs to its last');
  }
  // Off the form the stroke waits; let go, it is one undo step, and the fine check follows the rough one.
  const grown = s.pins().paint[0].points.length;
  s.setOff(true); s.fire('pointermove', 700, 100); s.setOff(false);
  assert.equal(s.pins().paint[0].points.length, grown);
  s.fire('pointerup', 700, 100); await sleep(5);
  assert.equal(s.preview.dragging, false);
  assert.equal(s.history.canUndo, true);
  assert.equal(s.line.dataset.strokes, '1');
  // (The check in flight was of the stroke's first point: its answer is followed by one of the whole stroke.)
  s.calls.at(-1).resolve(answer('rough', [base[0], base[1], base[2], [2, B, UP]])); await sleep(5);
  assert.equal(s.calls.at(-1).pass, 'rough');
  assert.equal(s.calls.at(-1).pins.paint[0].points.length, grown);
  s.calls.at(-1).resolve(answer('rough', [base[0], base[1], base[2], [2, B, UP]])); await sleep(5);
  assert.equal(s.calls.at(-1).pass, 'fine');
  assert.equal(s.preview.shading().pieces.solo, 3);
  // Undo takes the stroke and the take-up away together; the piece is still the one singled out.
  s.history.undo();
  assert.equal(s.pins().paint, undefined);
  assert.equal(s.pins().pieces.length, 0);
  s.preview.dispose();
});

// Render (render-mode.ts) hides Matrix's colours, arrows, brush and bar. With main.ts's own canDrag, Render on and
// nothing else out, every press on the view is the view's: nothing unseen is painted, drawn or turned.
test('under Render, a press on the form or on an arrow\'s head is the view\'s: Matrix\'s brush, pen and arrows are away with its colours', async () => {
  const expression = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8').match(/\n {4}canDrag: (event => [^\n]+),\n/)?.[1];
  assert.ok(expression, 'main.ts gives Matrix its canDrag');
  let rendering = true;
  const canDrag = new Function('isInteracting', 'placementActive', 'matrixRendering', 'tools', `return ${expression};`)(() => false, () => false, () => rendering, { handleUnder: () => false });
  const s = setup({ canDrag }); await settled(s);
  s.chips[3].click(); s.paintButton.click();
  assert.equal(s.line.dataset.paint, 'on');
  // The brush out for the piece singled out: a press and a drag on the form turn the view, and paint nothing.
  assert.equal(s.fire('pointerdown', 500, 300), false);
  s.fire('pointermove', 540, 300); s.fire('pointerup', 540, 300); await sleep(5);
  assert.equal(s.pins().paint, undefined); assert.equal(s.preview.dragging, false);
  // A press on the piece's arrow head (where it would be): no pull turns.
  s.paintButton.click();
  const head = s.handles().find(h => h.piece === 3);
  assert.equal(s.fire('pointerdown', head.x, head.y), false);
  s.fire('pointermove', head.x + 30, head.y - 10); s.fire('pointerup', head.x + 30, head.y - 10); await sleep(5);
  assert.deepEqual(s.pins().pieces, []);
  // The seam pen out: a drag on the form draws nothing.
  s.seamButton.click();
  assert.equal(s.line.dataset.seam, 'on');
  assert.equal(s.fire('pointerdown', 400, 300), false);
  s.fire('pointermove', 440, 300); s.fire('pointerup', 440, 300); await sleep(5);
  assert.equal(s.pins(), NO_PINS);
  assert.equal(s.history.canUndo, false, 'no edit was made');
  // Render left: the pen draws again.
  rendering = false;
  assert.equal(s.fire('pointerdown', 400, 300), true);
  s.fire('pointermove', 440, 300); s.fire('pointerup', 440, 300); await sleep(5);
  assert.equal(s.pins().seams.length, 1);
  assert.equal(s.history.canUndo, true);
  s.preview.dispose();
});

test('the brush: a stroke says how long it took to follow the pointer, look-ups of the surface and all, each time it does', async () => {
  // (Finding the surface under the brush reads the picture back from the graphics card, between frames: the page
  // counts the time as its own work, so that frames it makes late do not pass for a slow card. moving-resolution.ts.)
  const s = setup(); await settled(s);
  s.chips[3].click(); s.paintButton.click();
  s.fire('pointerdown', 500, 300);
  assert.equal(s.worked.length, 0, 'nothing followed yet');
  // Each look-up 3 ms here. A short move: one look-up.
  s.setSlowly(3);
  s.fire('pointermove', 520, 300);
  assert.equal(s.worked.length, 1);
  assert.ok(s.worked[0] >= 3 && s.worked[0] < 40, `one look-up: ${s.worked[0]} ms`);
  // A quick move: the surface is found under several places along the pointer's path, and all of it is told.
  s.fire('pointermove', 700, 300);
  assert.equal(s.worked.length, 2);
  assert.ok(s.worked[1] >= 12, `several look-ups: ${s.worked[1]} ms`);
  s.setSlowly(0);
  s.fire('pointerup', 700, 300); await sleep(5);
  s.preview.dispose();
});

test('the brush only adds: a block painted for pins the parting; Shift and a stroke begins a new pull of the user\'s; Escape gives a stroke back; off the form nothing is painted', async () => {
  const s = setup(); await settled(s);
  s.chips[0].click(); s.paintButton.click();
  // Shift and a stroke: a new pull, begun where the brush is from the pull of the piece there (a hair off it), which
  // stays put while it is painted for. It is the piece painted for from then on.
  assert.equal(s.fire('pointerdown', 400, 300, { shiftKey: true }), true);
  s.fire('pointermove', 440, 300, { shiftKey: true });
  assert.equal(s.pins().pieces.length, 1);
  assert.equal(s.pins().pieces[0].follows, undefined, 'a pull stays put while it is painted for');
  assert.equal(s.pins().pieces[0].begun, true, 'begun by the stroke: its piece will be its paint alone');
  assert.deepEqual(s.pins().pieces[0].anchor, [0, 0, 0]);
  const along = s.pins().pieces[0].direction[1];
  assert(along > .999 && along < .99995, String(along));
  assert.deepEqual(s.pins().paint.map(stroke => stroke.role), [2]);
  assert.equal(s.line.dataset.paint, 'on');
  // Escape mid-stroke: the pull and its paint are gone, the block is the piece out again, and there is no undo step.
  assert.equal(s.key('Escape'), true);
  assert.deepEqual(s.pins().pieces, []);
  assert.equal(s.pins().paint, undefined);
  assert.equal(s.line.dataset.solo, '0');
  assert.equal(s.line.dataset.paint, 'on');
  assert.equal(s.history.canUndo, false);
  // A press off the form is the view's.
  s.setOff(true);
  assert.equal(s.fire('pointerdown', 400, 300), false);
  s.fire('pointerup', 400, 300); s.setOff(false);
  // For a block: the parting is pinned as it stands, so the two blocks stay told apart.
  s.fire('pointerdown', 400, 300); s.fire('pointermove', 440, 300); s.fire('pointerup', 440, 300); await sleep(5);
  assert.deepEqual(s.pins().parting, UP);
  assert.deepEqual(s.pins().paint, [{ role: 0, radius: .32, points: [0, 0, 0, .25, 0, 0, .5, 0, 0, .75, 0, 0, 1, 0, 0] }]);
  // Shift and a stroke, kept: the new pull and its paint are one undo step; no stroke rubs paint out any more.
  s.fire('pointerdown', 440, 300, { shiftKey: true }); s.fire('pointermove', 480, 300, { shiftKey: true }); s.fire('pointerup', 480, 300, { shiftKey: true }); await sleep(5);
  assert.deepEqual(s.pins().paint.map(stroke => stroke.role), [0, 2]);
  assert.equal(s.pins().pieces.length, 1);
  assert.equal(s.line.dataset.paint, 'on');
  // A second pull begun on the same piece is a direction of its own, not the first's.
  s.fire('pointerdown', 360, 300, { shiftKey: true }); s.fire('pointermove', 340, 300, { shiftKey: true }); s.fire('pointerup', 340, 300, { shiftKey: true }); await sleep(5);
  assert.equal(s.pins().pieces.length, 2);
  assert.notDeepEqual(s.pins().pieces[0].direction, s.pins().pieces[1].direction);
  s.history.undo();
  s.history.undo();
  assert.deepEqual(s.pins().pieces, []);
  assert.deepEqual(s.pins().paint.map(stroke => stroke.role), [0]);
  // Escape mid-stroke: the paint as it was, and no undo step more.
  s.history.undo();
  assert.equal(s.history.canUndo, false);
  // (The undo took the pull that was out with it: no piece is out, and the brush is away. The block out again, and Paint on.)
  assert.equal(s.line.dataset.solo, '');
  assert.equal(s.line.dataset.paint, '');
  s.chips[0].click(); s.paintButton.click();
  assert.equal(s.line.dataset.paint, 'on');
  s.fire('pointerdown', 400, 300); s.fire('pointermove', 480, 300);
  assert.equal(s.pins().paint.length, 1);
  assert.equal(s.key('Escape'), true);
  assert.equal(s.preview.dragging, false);
  assert.equal(s.pins().paint, undefined);
  assert.equal(s.pins().parting, undefined);
  assert.equal(s.history.canUndo, false);
  // The brush put away: a press on the form is the view's again.
  s.paintButton.click();
  assert.equal(s.line.dataset.paint, '');
  assert.equal(s.fire('pointerdown', 400, 300), false);
  s.preview.dispose();
});

test('the brush: dabs made before any answer knows of the take-up are for the one pull, and are kept as one stroke', async () => {
  const s = setup(); await settled(s);
  s.chips[3].click(); s.paintButton.click();
  // Three dabs on one of Matrix's own pieces, with no answer between them.
  for (const x of [500, 520, 540]) { s.fire('pointerdown', x, 300); s.fire('pointerup', x, 300); await sleep(2); }
  assert.deepEqual(s.pins().pieces, [{ direction: UP, anchor: B }]);
  assert.deepEqual(s.pins().paint, [{ role: 2, radius: .32, points: [2.5, 0, 0, 3, 0, 0, 3.5, 0, 0] }]);
  // Each dab is still its own undo step.
  s.history.undo();
  assert.equal(s.pins().paint[0].points.length, 6);
  // The piece is still the one singled out when the answer comes, and the brush is still out.
  s.calls.at(-1).resolve(answer('rough', [base[0], base[1], base[2], [2, B, UP]])); await sleep(5);
  assert.equal(s.preview.shading().pieces.solo, 3);
  assert.equal(s.line.dataset.paint, 'on');
  // A dab for another piece, or with another brush, begins a stroke of its own.
  s.chips[0].click();
  s.fire('pointerdown', 300, 300); s.fire('pointerup', 300, 300); await sleep(2);
  assert.deepEqual(s.pins().paint.map(stroke => stroke.role), [2, 0]);
  s.preview.dispose();
});

test('the brush: Escape after an answer already knows of the take-up gives the piece back, still singled out', async () => {
  const s = setup(); await settled(s);
  s.chips[3].click(); s.paintButton.click();
  s.fire('pointerdown', 500, 300); s.fire('pointermove', 540, 300);
  // Answers come while the stroke is held, until one knows the piece as the user's.
  for (let n = 0; n < 3 && !(s.calls.at(-1).pins.pieces.length && s.calls.at(-1).settled); n++) {
    s.calls.at(-1).resolve(answer('rough', s.calls.at(-1).pins.pieces.length ? [base[0], base[1], base[2], [2, B, UP]] : base)); await sleep(5);
  }
  assert.deepEqual(summary(s).at(-1), [2, 3]);
  assert.equal(s.key('Escape'), true);
  assert.equal(s.pins().pieces.length, 0);
  assert.equal(s.pins().paint, undefined);
  // The next answer shows it as Matrix's own again: it is still the piece singled out, and the brush is still out.
  s.calls.at(-1).resolve(answer('rough', base)); await sleep(5);
  assert.equal(s.preview.shading().pieces.solo, 3);
  assert.equal(s.line.dataset.solo, '3');
  assert.equal(s.line.dataset.paint, 'on');
  assert.equal(s.paintButton.hidden, false);
  s.preview.dispose();
});

test('the brush: after an undo has taken a pull away its piece is Matrix\'s own again at once, and a dab takes it up afresh; a full set of strokes is said in the line', async () => {
  const s = setup(); await settled(s);
  s.chips[3].click(); s.paintButton.click();
  s.fire('pointerdown', 500, 300); s.fire('pointerup', 500, 300); await sleep(2);
  s.calls.at(-1).resolve(answer('rough', [base[0], base[1], base[2], [2, B, UP]])); await sleep(5);
  assert.deepEqual(summary(s).at(-1), [2, 3]);
  // Undo takes the pull away. The answer on screen showed the piece as the user's: it is read as Matrix's own now,
  // still singled out, so nothing can be painted for a pull that is not there.
  s.history.undo();
  assert.equal(s.pins().pieces.length, 0);
  assert.deepEqual(summary(s).at(-1), [-1, 3]);
  assert.equal(s.line.dataset.solo, '3');
  // A dab takes it up again, as a pull of its own, with its own undo step.
  s.fire('pointerdown', 520, 300); s.fire('pointerup', 520, 300); await sleep(2);
  assert.deepEqual(s.pins().pieces, [{ direction: UP, anchor: B }]);
  assert.deepEqual(s.pins().paint, [{ role: 2, radius: .32, points: [3, 0, 0] }]);
  s.history.undo();
  assert.equal(s.pins().pieces.length, 0);
  assert.equal(s.pins().paint, undefined);
  s.preview.dispose();

  // As many strokes as are kept: no more are begun, and the line says why.
  const t = setup(); await settled(t);
  t.chips[0].click(); t.paintButton.click();
  t.fire('pointerdown', 400, 300); t.fire('pointerup', 400, 300); await sleep(2);
  const one = t.pins();
  t.preview.dispose();
  const full = { ...one, paint: Array.from({ length: MOST_STROKES }, (_, n) => ({ role: n % 2 ? -1 : 0, radius: .32, points: [n % 7, 0, 0] })) };
  const u = setup(); await settled(u);
  u.setPins(full); u.preview.pinsChanged();
  u.chips[0].click(); u.paintButton.click();
  u.calls.at(-1).resolve(answer('rough', base, true)); await sleep(5);
  assert.equal(u.fire('pointerdown', 400, 300), false);
  assert.equal(u.pins().paint.length, MOST_STROKES);
  assert.match(u.line.textContent, /no room for more paint: Propose again clears it/);
  u.preview.dispose();
});


// Labels for the four pieces of `base`: the left half of the grid is piece 2, the right half piece 3 (clear, no border).
const halves = () => Uint8Array.from({ length: 512 }, (_, n) => (1 << 4) | (n % 8 < 4 ? 2 : 3));
async function labelled(s) {
  s.preview.setEnabled(true); s.preview.observe(); await sleep(5);
  s.calls.at(-1).resolve(answer('rough', base, false, halves())); await sleep(5);
  s.calls.at(-1).resolve(answer('fine', base, false, halves())); await sleep(5);
}

test('with the brush out, Ctrl and a click on another piece makes that the piece painted for; with Shift as well, or with the brush away, the click is not taken', async () => {
  const s = setup(); await labelled(s);
  s.chips[2].click(); s.paintButton.click();
  assert.equal(s.line.dataset.solo, '2');
  // (The left half of the form is piece 2, the right half piece 3.)
  assert.equal(s.fire('pointerdown', 480, 300, { ctrlKey: true }), true);
  s.fire('pointerup', 480, 300, { ctrlKey: true });
  assert.equal(s.line.dataset.solo, '3');
  assert.equal(s.line.dataset.paint, 'on');
  assert.equal(s.pins().paint, undefined);
  assert.equal(s.history.canUndo, false);
  // On the piece already out: taken, and nothing changes (it is not put away).
  assert.equal(s.fire('pointerdown', 480, 300, { ctrlKey: true }), true);
  s.fire('pointerup', 480, 300, { ctrlKey: true });
  assert.equal(s.line.dataset.solo, '3');
  // A stroke now paints for it: taken up as the user's.
  s.fire('pointerdown', 480, 300); s.fire('pointermove', 500, 300); s.fire('pointerup', 500, 300); await sleep(5);
  assert.deepEqual(s.pins().paint.map(stroke => stroke.role), [2]);
  assert.deepEqual(s.pins().pieces.map(pin => pin.anchor), [B]);
  // Shift and a press on another piece's arrow, with the brush out, joins nothing (Shift is the brush's there).
  const strokes = s.pins().paint.length, other = s.handles().find(h => h.piece === 2);
  s.fire('pointerdown', other.x, other.y, { shiftKey: true }); s.fire('pointerup', other.x, other.y, { shiftKey: true }); await sleep(5);
  assert.equal(s.pins().paint.length, strokes);
  // Ctrl with Shift is the cut tools' hold, and with the brush away the click is the view's.
  assert.equal(s.fire('pointerdown', 320, 300, { ctrlKey: true, shiftKey: true }), false);
  s.paintButton.click();
  assert.equal(s.fire('pointerdown', 320, 300, { ctrlKey: true }), false);
  s.preview.dispose();
});

test('Shift and a click on another piece\'s arrow joins it to the piece singled out, as Merge and a pick do; with no piece out it only singles one out', async () => {
  const s = setup(); await labelled(s);
  const head = piece => s.handles().find(h => h.piece === piece);
  // No piece out: Shift and a click singles the piece out, and joins nothing.
  s.fire('pointerdown', head(2).x, head(2).y, { shiftKey: true }); s.fire('pointerup', head(2).x, head(2).y, { shiftKey: true });
  assert.equal(s.line.dataset.solo, '2');
  assert.equal(s.pins().paint, undefined);
  // Shift and a click on the other piece's arrow: it joins the one that is out (one undo step), which stays out.
  s.fire('pointerdown', head(3).x, head(3).y, { shiftKey: true }); s.fire('pointerup', head(3).x, head(3).y, { shiftKey: true }); await sleep(5);
  assert.equal(s.pins().pieces.length, 1);
  assert(s.pins().paint.length > 0 && s.pins().paint.every(stroke => stroke.role === 2));
  s.history.undo();
  assert.equal(s.pins().paint, undefined);
  assert.equal(s.history.canUndo, false);
  s.preview.dispose();
});

test('Merge: the next piece picked joins the singled-out one, all its surface painted onto it; one undo step; Escape leaves Merge', async () => {
  const s = setup(); await labelled(s);
  // No piece out: nothing to merge into.
  assert.equal(s.mergeButton.hidden, true);
  s.chips[2].click();
  assert.equal(s.mergeButton.hidden, false);
  // Merge on: the line says what to do; Escape leaves it, the piece still singled out.
  s.mergeButton.click();
  assert.equal(s.line.dataset.merge, 'on');
  assert.match(s.line.textContent, /Merge: click the piece that is to join this one/);
  assert.equal(s.key('Escape'), true);
  assert.equal(s.line.dataset.merge, '');
  assert.equal(s.line.dataset.solo, '2');
  // A block cannot be merged away, and the line says so.
  s.mergeButton.click(); s.chips[0].click();
  assert.match(s.line.textContent, /one of the two blocks cannot be merged away/);
  assert.equal(s.pins().pieces.length, 0);
  assert.equal(s.line.dataset.solo, '2');
  // The right piece into the left: the left becomes the user's, and the right's surface is painted onto it.
  s.mergeButton.click(); s.chips[3].click();
  assert.equal(s.line.dataset.merge, '');
  assert.deepEqual(s.pins().pieces, [{ direction: UP, anchor: A }]);
  const paint = s.pins().paint;
  assert(paint.length >= 1 && paint.every(stroke => stroke.role === 2));
  // Every cell of the right half at the surface (labels on every side of it) is wholly within a stroke's reach;
  // a rough check is asked with the paint.
  const points = paint.flatMap(stroke => Array.from({ length: stroke.points.length / 3 }, (_, n) => [...stroke.points.slice(n * 3, n * 3 + 3), stroke.radius]));
  for (let z = 1; z < 7; z++) for (let y = 1; y < 7; y++) for (let x = 4; x < 7; x++) {
    const centre = [x - 3.5, y - 3.5, z - 3.5];
    assert(points.some(p => Math.hypot(p[0] - centre[0], p[1] - centre[1], p[2] - centre[2]) + .87 <= p[3] + 1e-9), `cell ${x},${y},${z}`);
  }
  assert.equal(s.calls.at(-1).pass, 'rough');
  assert.equal(s.calls.at(-1).pins.paint.length, paint.length);
  assert.equal(s.line.dataset.solo, '2');
  // One undo step takes the paint and the take-up away.
  s.history.undo();
  assert.equal(s.pins().paint, undefined);
  assert.equal(s.pins().pieces.length, 0);
  assert.equal(s.history.canUndo, false);
  s.preview.dispose();
});

/** Answers as the worker would give them, each knowing the pulls it was asked with, until the fine one has come. */
async function answered(s, pieces) {
  for (let n = 0; n < 8 && !s.calls.at(-1).settled; n++) { const call = s.calls.at(-1); call.resolve(answer(call.pass, pieces(call.pins), !!call.pins.parting, halves())); await sleep(5); }
}
// The four pieces, the further two the user's where the pins have pulls at their places.
const mineOf = pins => { const role = at => { const n = pins.pieces.findIndex(pin => pin.anchor[0] === at[0]); return n < 0 ? -1 : n + 2; }; return [base[0], base[1], [role(A), A, UP], [role(B), B, UP]]; };

test('Merge of one of the user\'s pieces into another forgets its pull: the pulls after it move down, on screen at once; Merge and Lock wait for the fine check', async () => {
  const s = setup(); await labelled(s);
  // Both further pieces made the user's, by locking each (left, then right): roles 2 and 3.
  s.chips[2].click(); s.lockButton.click();
  // Locked at once, though the answer on screen is from before: the button, the chip's mark and the line say so.
  assert.equal(s.lockButton.attributes['aria-pressed'], 'true');
  assert.equal(s.chips[2].dataset.locked, 'true');
  assert.match(s.line.textContent, /your pull, locked/);
  // While its check runs, another piece's surface cannot be read from the labels: Lock and Merge say so and change nothing.
  s.chips[3].click(); s.lockButton.click();
  assert.match(s.line.textContent, /one moment: the pieces are still being checked/);
  assert.deepEqual(s.pins().locked, [2]);
  s.mergeButton.click(); s.chips[2].click();
  assert.match(s.line.textContent, /one moment: the pieces are still being checked/);
  assert.equal(s.pins().pieces.length, 1);
  await answered(s, mineOf);
  s.lockButton.click(); await answered(s, mineOf);
  assert.deepEqual(s.pins().pieces.map(pin => pin.anchor), [A, B]);
  assert.deepEqual(s.pins().locked, [2, 3]);
  assert.deepEqual(summary(s), [[0, 0], [1, 1], [2, 2], [3, 3]]);
  // The left (role 2) merged into the right (role 3, singled out): the left's pull is gone, the right's is role 2 now.
  assert.equal(s.line.dataset.solo, '3');
  s.mergeButton.click(); s.chips[2].click();
  assert.deepEqual(s.pins().pieces.map(pin => pin.anchor), [B]);
  assert(s.pins().paint.every(stroke => stroke.role === 2));
  // (The lock went with the left piece; the right keeps its own.)
  assert.deepEqual(s.pins().locked, [2]);
  // The answer on screen is read the new way at once: the right piece is role 2, the left Matrix's own until the next answer.
  assert.deepEqual(summary(s), [[0, 0], [1, 1], [-1, 2], [2, 3]]);
  assert.equal(s.line.dataset.solo, '3');
  assert.equal(s.chips[3].dataset.locked, 'true');
  assert.equal(s.chips[2].dataset.locked, '');
  // The answer that knows: one further piece, the user's.
  await answered(s, () => [base[0], base[1], [2, B, UP]]);
  assert.deepEqual(summary(s), [[0, 0], [1, 1], [2, 2]]);
  assert.equal(s.line.dataset.solo, '2');
  // Undo brings the left piece's pull back, and the parts are as they were.
  s.history.undo();
  assert.deepEqual(s.pins().pieces.map(pin => pin.anchor), [A, B]);
  assert.deepEqual(s.pins().locked, [2, 3]);
  // (The answer on screen has no piece for the pull that came back: its arrow waits, grey, where it was set.)
  assert.deepEqual(summary(s), [[0, 0], [1, 1], [3, 2], [2, -1]]);
  // Redo: merged again, and read the merged way.
  s.history.redo();
  assert.deepEqual(s.pins().pieces.map(pin => pin.anchor), [B]);
  assert.deepEqual(summary(s), [[0, 0], [1, 1], [2, 2]]);
  s.preview.dispose();
});

test('Lock: the piece is the user\'s, its surface painted onto it short of its border; Propose again keeps locked pieces and forgets the rest; unlocking checks nothing', async () => {
  const s = setup(); await labelled(s);
  assert.equal(s.lockButton.hidden, true);
  s.chips[3].click();
  assert.equal(s.lockButton.hidden, false);
  s.lockButton.click();
  assert.deepEqual(s.pins().pieces, [{ direction: UP, anchor: B }]);
  assert.deepEqual(s.pins().locked, [2]);
  // Its paint stops short of the border: no stroke reaches into the left half.
  const paint = s.pins().paint;
  assert(paint.length >= 1 && paint.every(stroke => stroke.role === 2));
  for (const stroke of paint) for (let n = 0; n < stroke.points.length; n += 3) assert(stroke.points[n] - stroke.radius >= 0, `${stroke.points[n]} - ${stroke.radius}`);
  await answered(s, mineOf);
  assert.match(s.line.textContent, /your pull, locked/);
  assert.equal(s.chips[3].dataset.locked, 'true');
  assert.equal(s.lockButton.attributes['aria-pressed'], 'true');
  // Unlocked and locked again: no check is asked for the unlocking, the line does not wait for one, and the paint is not laid on twice.
  const asked = s.asked();
  s.lockButton.click();
  assert.equal(s.pins().locked, undefined);
  assert.equal(s.asked(), asked);
  assert.doesNotMatch(s.line.textContent, /updating/);
  s.lockButton.click();
  assert.deepEqual(s.pins().locked, [2]);
  assert.equal(s.pins().paint.length, paint.length);
  await answered(s, mineOf);
  // Another piece made the user's by painting, with its check still in flight; then Propose again: the locked piece
  // stays, with its paint; the other goes, and the answer still to come is read without it.
  s.chips[2].click(); s.paintButton.click();
  s.fire('pointerdown', 300, 300); s.fire('pointerup', 300, 300); await sleep(2);
  assert.deepEqual(s.pins().pieces.map(pin => pin.anchor), [B, A]);
  const strokes = s.pins().paint.length, flying = s.calls.at(-1);
  assert.equal(flying.settled, undefined);
  s.proposeButton.click();
  assert.deepEqual(s.pins().pieces, [{ direction: UP, anchor: B }]);
  assert.deepEqual(s.pins().locked, [2]);
  assert.equal(s.pins().paint.length, strokes - 1);
  assert.deepEqual(summary(s), [[0, 0], [1, 1], [-1, 2], [2, 3]]);
  // (The check in flight was asked with both pulls: the left as role 3. Read now, the left is Matrix's own.)
  flying.resolve(answer('rough', [base[0], base[1], [3, A, UP], [2, B, UP]], false, halves())); await sleep(5);
  assert.deepEqual(summary(s), [[0, 0], [1, 1], [-1, 2], [2, 3]]);
  await answered(s, mineOf);
  // Propose again once more changes nothing, and makes no undo step.
  const key = pinsKey(s.pins());
  s.proposeButton.click();
  assert.equal(pinsKey(s.pins()), key);
  // Undo of Propose again: the painted piece's pull is back, as role 3; the answer on screen has no piece for it yet.
  s.history.undo();
  assert.deepEqual(s.pins().pieces.map(pin => pin.anchor), [B, A]);
  assert.deepEqual(summary(s).slice(0, 4), [[0, 0], [1, 1], [-1, 2], [2, 3]]);
  s.history.redo();
  assert.deepEqual(s.pins().pieces.map(pin => pin.anchor), [B]);
  // Unlocked, Propose again forgets it all.
  s.chips[3].click(); s.lockButton.click();
  assert.equal(s.pins().locked, undefined);
  assert.equal(s.pins().pieces.length, 1);
  s.proposeButton.click();
  assert.equal(s.pins(), NO_PINS);
  s.preview.dispose();
});

test('Lock on a block pins the parting and keeps it through Propose again; a merge begun while an arrow is held ends the drag first', async () => {
  const s = setup(); await labelled(s);
  s.chips[0].click(); s.lockButton.click();
  assert.deepEqual(s.pins().parting, UP);
  assert.deepEqual(s.pins().locked, [0]);
  assert.equal(s.chips[0].dataset.locked, 'true');
  assert.match(s.line.textContent, /one of the two blocks, locked/);
  await answered(s, mineOf);
  // A pull turned by its arrow (the right piece), then Propose again: the pull goes, the block's parting stays.
  const right = s.handles().find(h => h.piece === 3);
  s.fire('pointerdown', right.x, right.y); s.fire('pointermove', right.x + 30, right.y - 10); s.fire('pointerup', right.x + 30, right.y - 10); await sleep(2);
  assert.equal(s.pins().pieces.length, 1);
  s.proposeButton.click();
  assert.deepEqual(s.pins().parting, UP);
  assert.equal(s.pins().pieces.length, 0);
  assert.deepEqual(s.pins().locked, [0]);
  await answered(s, mineOf);
  // Merge on, an arrow held by one pointer, a chip pressed meanwhile: the drag is finished as its own undo step, then the merge is its own.
  s.chips[2].click(); s.mergeButton.click();
  const left = s.handles().find(h => h.piece === 2);
  s.fire('pointerdown', left.x, left.y); s.fire('pointermove', left.x + 30, left.y - 10);
  assert.equal(s.preview.dragging, true);
  s.chips[3].click();
  assert.equal(s.preview.dragging, false);
  // (The drag changed the pins, so the labels on screen are of older pins: the merge waits, and says so.)
  assert.match(s.line.textContent, /one moment: the pieces are still being checked/);
  assert.equal(s.pins().pieces.length, 1);
  assert.equal(s.pins().paint, undefined);
  s.preview.dispose();
});

test('Seam: a drag over the form draws a seam, one undo step; a click draws none; Shift and a drag over a seam removes it; Escape gives one up, then puts the pen away; Propose again forgets seams', async () => {
  const s = setup(); await settled(s);
  assert.equal(s.seamButton.hidden, false);
  // The pen away: a press on the form is the view's.
  assert.equal(s.fire('pointerdown', 400, 300), false); s.fire('pointerup', 400, 300);
  s.seamButton.click();
  assert.equal(s.line.dataset.seam, 'on');
  assert.match(s.line.textContent, /Seam: drag over the form to draw one/);
  // A click draws nothing: a seam is two points at least. No undo step, and no check asked for.
  const asked = s.asked();
  assert.equal(s.fire('pointerdown', 400, 300), true); s.fire('pointerup', 400, 300); await sleep(2);
  assert.equal(s.pins(), NO_PINS);
  assert.equal(s.history.canUndo, false);
  assert.equal(s.asked(), asked);
  // A drag: the seam grows with the pointer, rough checks are asked with it, and let go it is one undo step.
  s.fire('pointerdown', 400, 300); s.fire('pointermove', 401, 300); s.fire('pointermove', 440, 300);
  assert.equal(s.preview.dragging, true);
  assert.deepEqual(s.pins().seams, [{ points: [0, 0, 0, 1, 0, 0] }]);
  assert.equal(s.calls.at(-1).pass, 'rough');
  assert.equal(s.calls.at(-1).pins.seams.length, 1);
  s.fire('pointermove', 480, 300); s.fire('pointerup', 480, 300); await sleep(2);
  assert.deepEqual(s.pins().seams, [{ points: [0, 0, 0, 1, 0, 0, 2, 0, 0] }]);
  assert.equal(s.line.dataset.seams, '1');
  assert.equal(s.history.canUndo, true);
  // The answer says how the seam was taken: that is what is drawn on the form.
  s.calls.at(-1).resolve({ ...answer('rough', base), seams: [[0, 0, .1, 1, 0, .1, 2, 0, .1]] }); await sleep(5);
  assert.equal(s.line.dataset.seamlines, '1');
  // A second seam, given up with Escape: the first stays, and no undo step is made.
  s.fire('pointerdown', 400, 340); s.fire('pointermove', 440, 340);
  assert.equal(s.pins().seams.length, 2);
  assert.equal(s.key('Escape'), true);
  assert.equal(s.preview.dragging, false);
  assert.equal(s.pins().seams.length, 1);
  // Shift and a drag that passes over the seam removes it (one undo step); away from any seam it removes nothing.
  s.fire('pointerdown', 400, 380, { shiftKey: true }); s.fire('pointermove', 440, 380, { shiftKey: true });
  assert.equal(s.pins().seams.length, 1);
  s.fire('pointermove', 440, 302, { shiftKey: true });
  assert.equal(s.pins(), NO_PINS);
  s.fire('pointerup', 440, 302, { shiftKey: true }); await sleep(2);
  s.history.undo();
  assert.equal(s.pins().seams.length, 1);
  s.history.undo();
  assert.equal(s.pins(), NO_PINS);
  s.history.redo();
  assert.equal(s.pins().seams.length, 1);
  // With nothing drawn, Shift has nothing to remove and the press is the view's.
  s.history.undo();
  assert.equal(s.fire('pointerdown', 400, 300, { shiftKey: true }), false); s.fire('pointerup', 400, 300);
  s.history.redo();
  // Propose again forgets the seam (one undo step).
  s.proposeButton.click();
  assert.equal(s.pins(), NO_PINS);
  s.history.undo();
  assert.equal(s.pins().seams.length, 1);
  // Paint and Seam are not out together; Escape puts the pen away.
  assert.equal(s.line.dataset.seam, 'on');
  assert.equal(s.key('Escape'), true);
  assert.equal(s.line.dataset.seam, '');
  assert.equal(s.fire('pointerdown', 400, 300), false); s.fire('pointerup', 400, 300);
  s.seamButton.click(); s.chips[0].click(); s.paintButton.click();
  assert.equal(s.line.dataset.seam, '');
  assert.equal(s.line.dataset.paint, 'on');
  s.preview.dispose();
});

test('Seam: as many seams as are kept, and the line says there is no room for more', async () => {
  const s = setup(); await settled(s);
  s.setPins({ pieces: [], seams: Array.from({ length: MOST_SEAMS }, (_, n) => ({ points: [n, 9, 0, n + .5, 9, 0] })) }); s.preview.pinsChanged();
  s.seamButton.click();
  assert.equal(s.fire('pointerdown', 400, 300), false); s.fire('pointerup', 400, 300);
  assert.equal(s.pins().seams.length, MOST_SEAMS);
  assert.match(s.line.textContent, /no room for more seams: Shift and drag over one removes it/);
  // Removing still works.
  assert.equal(s.fire('pointerdown', 400, -60, { shiftKey: true }), true); s.fire('pointerup', 400, -60, { shiftKey: true });
  assert.equal(s.pins().seams.length, MOST_SEAMS - 1);
  s.preview.dispose();
});

test('Seam: Shift removes a seam the pointer\'s path crosses anywhere along its line; the cords are kept from one answer to the next; the pen is put away with Matrix', async () => {
  const s = setup(); await settled(s);
  s.seamButton.click();
  // A seam drawn in one quick move: two points, far apart.
  s.fire('pointerdown', 300, 300); s.fire('pointermove', 500, 300); s.fire('pointerup', 500, 300); await sleep(2);
  assert.deepEqual(s.pins().seams, [{ points: [-2.5, 0, 0, 2.5, 0, 0] }]);
  // Shift and a quick swipe across its middle, pressed and let go well clear of it on either side.
  s.fire('pointerdown', 400, 260, { shiftKey: true });
  assert.equal(s.pins().seams.length, 1);
  s.fire('pointermove', 400, 340, { shiftKey: true });
  assert.equal(s.pins(), NO_PINS);
  s.fire('pointerup', 400, 340, { shiftKey: true }); await sleep(2);
  s.history.undo();
  assert.equal(s.pins().seams.length, 1);
  // Two answers that take the seam the same way: its cord is the same one, not made again. Taken otherwise, it is made anew.
  const cordsOf = () => s.scene.children.find(child => child.name === 'Matrix seams').children;
  const taken = [[-2.5, 0, .1, 0, 0, .1, 2.5, 0, .1]];
  s.calls.at(-1).resolve({ ...answer('rough', base), seams: taken }); await sleep(5);
  const first = cordsOf()[0];
  assert.equal(cordsOf().length, 1);
  s.calls.at(-1).resolve({ ...answer('fine', base), seams: taken.map(line => [...line]) }); await sleep(5);
  assert.equal(cordsOf()[0], first);
  s.setForm('form2'); s.preview.observe(); await sleep(300);
  s.calls.at(-1).resolve({ ...answer('rough', base), seams: [[-2.5, 0, .2, 0, 0, .2, 2.5, 0, .2]] }); await sleep(5);
  assert.equal(cordsOf().length, 1);
  assert.notEqual(cordsOf()[0], first);
  // Matrix off: the pen is put away; on again, a press on the form is the view's.
  assert.equal(s.line.dataset.seam, 'on');
  s.preview.setEnabled(false); s.preview.setEnabled(true);
  assert.equal(s.line.dataset.seam, '');
  s.preview.dispose();
});

test('paint and seams that no longer lie on the form go by themselves once a fine answer says so: no dots, no words, no button, and no undo step of their own', async () => {
  const s = setup(); await settled(s);
  assert.equal(s.straysButton.hidden, true);
  // A dab for the first block, and a seam.
  s.chips[0].click(); s.paintButton.click();
  s.fire('pointerdown', 400, 300); s.fire('pointerup', 400, 300); await sleep(2);
  s.seamButton.click();
  s.fire('pointerdown', 300, 340); s.fire('pointermove', 340, 340); s.fire('pointerup', 340, 340); await sleep(2);
  s.key('Escape');
  assert.deepEqual([s.pins().paint.length, s.pins().seams.length], [1, 1]);
  // A quick (rough) answer that finds the dab adrift changes nothing: the form may still be moving.
  const adrift = { paint: [0], seams: [], of: [1, 1] };
  const rough = s.calls.at(-1);
  assert.equal(rough.pass, 'rough');
  rough.resolve({ ...answer('rough', base, true), adrift }); await sleep(5);
  assert.equal(s.pins().paint.length, 1);
  // The fine answer says the same: the dab goes; the seam and the parting stay. Nothing is shown or said of it,
  // and it is no undo step of its own.
  for (let n = 0; n < 6 && s.pins().paint; n++) {
    const call = s.calls.at(-1);
    if (!call.settled) call.resolve({ ...answer(call.pass, base, true), adrift });
    await sleep(5); s.preview.observe(); await sleep(320);
  }
  assert.equal(s.pins().paint, undefined);
  assert.equal(s.pins().seams.length, 1);
  assert.deepEqual(s.pins().parting, UP);
  assert.equal(s.straysButton.hidden, true);
  assert.doesNotMatch(s.line.textContent, /no longer|stray|orange/);
  const dots = s.scene.children.find(child => child.name === 'Matrix stray marks');
  assert.equal(!!dots?.visible, false);
  // No undo step of its own: one Undo takes back the seam (the last thing done), and the pins are as they were
  // before it, the dab with them.
  s.history.undo();
  assert.equal(s.pins().seams, undefined);
  assert.equal(s.pins().paint.length, 1);
  s.preview.dispose();
});

test('what is set on a shape holds to it: the shape moved, its pull, its paint and its seam go with it at the next frame, with no undo step of their own; the shape gone, they go with it', async () => {
  const s = setup(); await settled(s);
  const identity = new THREE.Matrix4().toArray();
  s.setShape(identity);
  // A dab on one of Matrix's own pieces (so a pull of the user's too), and a seam.
  s.chips[3].click(); s.paintButton.click();
  s.fire('pointerdown', 500, 300); s.fire('pointerup', 500, 300); await sleep(2);
  s.seamButton.click();
  s.fire('pointerdown', 300, 340); s.fire('pointermove', 340, 340); s.fire('pointerup', 340, 340); await sleep(2);
  s.key('Escape');
  const hold = { on: 'ball', at: identity };
  assert.deepEqual(s.pins().pieces, [{ direction: UP, anchor: B, hold }]);
  assert.deepEqual(s.pins().paint, [{ role: 2, radius: .32, points: [2.5, 0, 0], hold }]);
  assert.deepEqual(s.pins().seams, [{ points: [-2.5, -1, 0, -1.5, -1, 0], hold }]);
  for (let n = 0; n < 6 && !s.calls.at(-1).settled; n++) { const call = s.calls.at(-1); call.resolve(answer(call.pass, [base[0], base[1], base[2], [2, B, UP]])); await sleep(5); }
  // The shape moved 10 up (as by the gizmo: the scene changes, the next frame looks).
  const asked = s.calls.length, moved = new THREE.Matrix4().makeTranslation(0, 10, 0).toArray();
  s.setShape(moved); s.setForm('form2'); s.preview.observe();
  assert.deepEqual(s.pins().pieces[0].anchor, [6, 10, 0]);
  assert.deepEqual(s.pins().pieces[0].direction, UP);
  assert.deepEqual(s.pins().paint[0].points, [2.5, 10, 0]);
  assert.deepEqual(s.pins().seams[0].points, [-2.5, 9, 0, -1.5, 9, 0]);
  assert.deepEqual(s.pins().paint[0].hold, { on: 'ball', at: moved });
  // A check of the form where it is now is asked for, with the paint where it is now.
  await sleep(320);
  assert(s.calls.length > asked);
  assert.deepEqual(s.calls.at(-1).pins.paint[0].points, [2.5, 10, 0]);
  // Undo takes back the seam (the last thing done), not the carrying: that was no step of its own.
  s.history.undo();
  assert.equal(s.pins().seams, undefined);
  s.history.redo();
  // The shape turned a quarter turn about z where it stands: the pull turns with it.
  const turned = new THREE.Matrix4().makeTranslation(0, 10, 0).multiply(new THREE.Matrix4().makeRotationZ(Math.PI / 2)).toArray();
  s.setShape(turned); s.setForm('form3'); s.preview.observe();
  const direction = s.pins().pieces[0].direction;
  assert(Math.abs(direction[0] + 1) < 1e-9 && Math.abs(direction[1]) < 1e-9, String(direction));
  // The shape deleted: what was set on it goes with it, and nothing is left adrift.
  s.setShape(null); s.setForm('form4'); s.preview.observe();
  assert.deepEqual(s.pins().pieces, []);
  assert.equal(s.pins().paint, undefined);
  assert.equal(s.pins().seams, undefined);
  s.preview.dispose();
});

test('a locked piece\'s paint holds to the piece\'s shape; an undo of the shape\'s move brings the pull back where it stood, and the piece is still the one singled out', async () => {
  const s = setup(); await labelled(s);
  const identity = new THREE.Matrix4().toArray();
  s.setShape(identity);
  s.chips[3].click(); s.lockButton.click();
  // The pull and every stroke of the lock's paint hold to the shape.
  assert.deepEqual(s.pins().pieces[0].hold, { on: 'ball', at: identity });
  assert(s.pins().paint.length >= 1 && s.pins().paint.every(stroke => stroke.hold?.on === 'ball'));
  await answered(s, mineOf);
  assert.deepEqual(summary(s).at(-1), [2, 3]);
  assert.equal(s.line.dataset.solo, '3');
  // The shape moved: the pull and the paint go with it.
  const before = s.pins(), moved = new THREE.Matrix4().makeTranslation(0, 0, 7).toArray();
  s.setShape(moved); s.setForm('form2'); s.preview.observe();
  assert.deepEqual(s.pins().pieces[0].anchor, [6, 0, 7]);
  assert.deepEqual(s.pins().paint[0].points.slice(0, 3), [before.paint[0].points[0], before.paint[0].points[1], before.paint[0].points[2] + 7]);
  assert.deepEqual(s.pins().locked, [2]);
  // Undo of the move (the scene and the pins go back together): the pull is the same pull, so its piece is still
  // the user's on screen and still singled out.
  s.setShape(identity); s.setPins(before); s.preview.pinsChanged();
  assert.deepEqual(summary(s).at(-1), [2, 3]);
  assert.equal(s.line.dataset.solo, '3');
  // Redo of the move: the pins of before the carrying come back with the moved shape, and are carried again at the next frame.
  s.setShape(moved); s.setPins(before); s.preview.pinsChanged(); s.preview.observe();
  assert.deepEqual(s.pins().pieces[0].anchor, [6, 0, 7]);
  assert.deepEqual(summary(s).at(-1), [2, 3]);
  assert.equal(s.line.dataset.solo, '3');
  // While something else is being done (a tool out, a drag), nothing is carried; let go, it is.
  const further = new THREE.Matrix4().makeTranslation(0, 0, 9).toArray();
  s.setBusy(true); s.setShape(further); s.setForm('form3'); s.preview.observe();
  assert.deepEqual(s.pins().pieces[0].anchor, [6, 0, 7]);
  s.setBusy(false); s.preview.observe();
  assert.deepEqual(s.pins().pieces[0].anchor, [6, 0, 9]);
  s.preview.dispose();
});

// Answers as a worker that would choose the pull to the side for the user's first piece, and says so until the pins hold it.
const side = [1, 0, 0];
const chosenFor = s => async () => { for (let n = 0; n < 8 && !s.calls.at(-1).settled; n++) { const call = s.calls.at(-1);
  call.resolve({ ...answer(call.pass, [base[0], base[1], base[2], [2, B, side]], false, halves()), pulled: call.pins.pieces[0]?.direction[0] === 1 ? [] : [{ pin: 0, direction: side }] }); await sleep(5); } };

test('a pull from an older project that follows its paint still does: the answer\'s choice of pull is kept by the pins with no undo step and no new check; turned by hand, or locked, it stays where it is put', async () => {
  const s = setup(); await labelled(s);
  s.chips[3].click(); s.paintButton.click();
  s.fire('pointerdown', 500, 300); s.fire('pointerup', 500, 300); await sleep(2);
  assert.equal(s.pins().pieces[0].follows, undefined, 'a pull stays put while it is painted for');
  assert.deepEqual(s.pins().pieces[0].direction, UP);
  const chosen = chosenFor(s);
  // Painting never turns a pull by itself: whatever an answer says of another pull, the pins keep theirs.
  await chosen();
  assert.deepEqual(s.pins().pieces[0], { direction: UP, anchor: B });
  assert.match(s.line.textContent, /your pull ·/);
  // The pull as a project saved before 20 November 2026 holds it, following its paint.
  s.setPins({ ...s.pins(), pieces: [{ ...s.pins().pieces[0], follows: true }] }); s.preview.pinsChanged();
  s.preview.observe(); await sleep(320);
  // The check has chosen another pull for the piece (the paint asked for it), and says so.
  const steps = s.history.mark();
  await chosen();
  // The pins hold the chosen pull now, still following; the arrow and the tint show it; no undo step was made for it.
  assert.deepEqual(s.pins().pieces[0], { direction: side, anchor: B, follows: true });
  assert.equal(s.history.mark(), steps);
  const arrow = s.handles().find(h => h.role === 2);
  assert.deepEqual([arrow.piece, arrow.pull, arrow.marked], [3, side, true]);
  assert.deepEqual(s.preview.shading().pieces.pulls[3].toArray(), side);
  assert.match(s.line.textContent, /your piece, its pull following your paint/);
  // The answer was of the pins as they now are: the line does not wait for another, and the next frame asks for none.
  assert.doesNotMatch(s.line.textContent, /updating/);
  const asked = s.calls.length;
  s.preview.observe(); await sleep(320);
  assert.equal(s.calls.length, asked);
  // Its arrow dragged: the pull is the user's to keep, from where the arrow stood, and follows no more.
  s.fire('pointerdown', arrow.x, arrow.y); s.fire('pointermove', arrow.x + 4, arrow.y - 30); s.fire('pointerup', arrow.x + 4, arrow.y - 30); await sleep(2);
  const turned = s.pins().pieces[0];
  assert.equal(turned.follows, undefined);
  assert.notDeepEqual(turned.direction, side);
  await answered(s, pins => [base[0], base[1], base[2], [2, B, pins.pieces[0].direction]]);
  assert.match(s.line.textContent, /your pull ·/);
  // Undo: it follows its paint again, with the pull the check had chosen.
  s.history.undo();
  assert.deepEqual(s.pins().pieces[0], { direction: side, anchor: B, follows: true });
  s.preview.observe(); await sleep(320);
  await chosen();
  // Locked while following: the pull is kept as it is shown.
  s.paintButton.click(); s.lockButton.click();
  assert.equal(s.pins().pieces[0].follows, undefined);
  assert.deepEqual(s.pins().pieces[0].direction, side);
  assert.deepEqual(s.pins().locked, [2]);
  s.preview.dispose();
});

test('Best pull: the pull is aimed once for what its piece holds and then stays put; one undo step gives the old pull back, and a Redo asks again', async () => {
  const s = setup(); await labelled(s);
  s.chips[3].click(); s.paintButton.click();
  s.fire('pointerdown', 500, 300); s.fire('pointerup', 500, 300); await sleep(2);
  await answered(s, pins => [base[0], base[1], base[2], [2, B, pins.pieces[0].direction]]);
  // Painted for, the pull is where it was, and does not follow its paint.
  assert.deepEqual(s.pins().pieces[0], { direction: UP, anchor: B });
  assert.match(s.line.textContent, /your pull ·/);
  assert.equal(s.bestButton.hidden, false);
  // The press: one undo step, and a check is asked with the pull following its paint for the round.
  const steps = s.history.mark(), chosen = chosenFor(s);
  s.paintButton.click(); s.bestButton.click(); await sleep(2);
  assert.equal(s.history.mark(), steps + 1);
  assert.deepEqual(s.pins().pieces[0], { direction: UP, anchor: B, follows: true });
  assert.match(s.line.textContent, /your piece, its pull following your paint/);
  assert.equal(s.calls.at(-1).pass, 'rough');
  assert.equal(s.calls.at(-1).pins.pieces[0].follows, true);
  // The rough answer's choice turns the arrow at once; the round lasts until the fine one has answered.
  { const call = s.calls.at(-1); call.resolve({ ...answer('rough', [base[0], base[1], base[2], [2, B, side]], false, halves()), pulled: [{ pin: 0, direction: side }] }); await sleep(5); }
  assert.deepEqual(s.pins().pieces[0], { direction: side, anchor: B, follows: true });
  await chosen();
  // The pull the checks chose is the pins' now, and it follows no more: no undo step of its own, and the paint is as it was.
  assert.deepEqual(s.pins().pieces[0], { direction: side, anchor: B });
  assert.equal(s.history.mark(), steps + 1);
  assert.equal(s.pins().paint.length, 1);
  assert.equal(s.calls.at(-1).pass, 'fine');
  assert.match(s.line.textContent, /your pull ·/);
  assert.doesNotMatch(s.line.textContent, /updating|no better pull/);
  const arrow = s.handles().find(h => h.role === 2);
  assert.deepEqual([arrow.piece, arrow.pull], [3, side]);
  // Nothing more is asked; and another stroke leaves the pull where it is, whatever an answer says.
  const asked = s.calls.length;
  s.preview.observe(); await sleep(320);
  assert.equal(s.calls.length, asked);
  s.setPins({ ...s.pins(), pieces: [{ ...s.pins().pieces[0], direction: [0, 0, 1] }] }); s.preview.pinsChanged();
  s.preview.observe(); await sleep(320); await chosen();
  assert.deepEqual(s.pins().pieces[0], { direction: [0, 0, 1], anchor: B });
  s.setPins({ ...s.pins(), pieces: [{ ...s.pins().pieces[0], direction: side }] }); s.preview.pinsChanged();
  s.preview.observe(); await sleep(320); await chosen();
  // One Undo: the old pull, as it was before the press.
  s.history.undo();
  assert.deepEqual(s.pins().pieces[0], { direction: UP, anchor: B });
  assert.equal(s.pins().paint.length, 1);
  s.preview.observe(); await sleep(320);
  await answered(s, pins => [base[0], base[1], base[2], [2, B, pins.pieces[0].direction]]);
  assert.deepEqual(s.pins().pieces[0], { direction: UP, anchor: B });
  // Redo: the press again, and its round ends as the first did.
  s.history.redo();
  assert.deepEqual(s.pins().pieces[0], { direction: UP, anchor: B, follows: true });
  s.preview.observe(); await sleep(320);
  await chosen();
  assert.deepEqual(s.pins().pieces[0], { direction: side, anchor: B });
  s.preview.dispose();
});

test('Best pull: with no better pull to be found the pull stays, the line says so and nothing is checked again; one of Matrix\'s own pieces is taken up by the press; turned by hand meanwhile, the pull is the hand\'s', async () => {
  const s = setup(); await labelled(s);
  // One of Matrix's own: the press makes it the user's, with the pull it had, as one undo step.
  s.chips[3].click();
  const steps = s.history.mark(), from = s.calls.length;
  s.bestButton.click(); await sleep(2);
  assert.deepEqual(s.pins().pieces, [{ direction: UP, anchor: B, follows: true }]);
  assert.equal(s.history.mark(), steps + 1);
  assert.equal(s.line.dataset.solo, '3');
  // The checks choose no other pull: after the fine one the pull follows no more, and no further check is asked
  // (one rough and one fine in all: the fine answer is that of the pull as it stays, too).
  await answered(s, mineOf);
  assert.equal(s.calls.slice(from).map(call => call.pass).join(','), 'rough,fine');
  assert.deepEqual(s.pins().pieces, [{ direction: UP, anchor: B }]);
  assert.equal(s.history.mark(), steps + 1);
  assert.equal(s.calls.at(-1).pass, 'fine');
  assert.match(s.line.textContent, /your pull · .*no better pull found for this piece/);
  assert.doesNotMatch(s.line.textContent, /updating/);
  const asked = s.calls.length;
  s.preview.observe(); await sleep(320);
  assert.equal(s.calls.length, asked);
  // Undo: the piece is Matrix's own again.
  s.history.undo();
  assert.deepEqual(s.pins().pieces, []);
  s.preview.observe(); await sleep(320); await answered(s, mineOf);
  // Pressed again, and the arrow turned by hand before the fine answer: the pull is where the hand put it.
  s.bestButton.click(); await sleep(2);
  assert.equal(s.pins().pieces[0].follows, true);
  s.calls.at(-1).resolve(answer('rough', mineOf(s.calls.at(-1).pins), false, halves())); await sleep(5);
  const arrow = s.handles().find(h => h.role === 2);
  s.fire('pointerdown', arrow.x, arrow.y); s.fire('pointermove', arrow.x + 30, arrow.y - 4); s.fire('pointerup', arrow.x + 30, arrow.y - 4); await sleep(2);
  const turned = s.pins().pieces[0];
  assert.equal(turned.follows, undefined);
  assert.notDeepEqual(turned.direction, UP);
  for (let n = 0; n < 8 && !s.calls.at(-1).settled; n++) { const call = s.calls.at(-1);
    call.resolve({ ...answer(call.pass, [base[0], base[1], base[2], [2, B, call.pins.pieces[0].direction]], false, halves()), pulled: [{ pin: 0, direction: side }] }); await sleep(5); }
  assert.deepEqual(s.pins().pieces[0], turned);
  s.preview.dispose();
});

test('Best pull is offered for a piece singled out, but not for one of the two blocks, nor for a locked piece', async () => {
  const s = setup(); await labelled(s);
  assert.equal(s.bestButton.hidden, true);
  // A block: its pull is the parting's, and a press (as from a key) changes nothing.
  s.chips[0].click();
  assert.equal(s.bestButton.hidden, true);
  s.bestButton.click();
  assert.deepEqual(s.pins(), NO_PINS);
  s.chips[1].click();
  assert.equal(s.bestButton.hidden, true);
  // One of Matrix's own pieces: offered. Locked, it keeps its pull: not offered, and a press changes nothing.
  s.chips[3].click();
  assert.equal(s.bestButton.hidden, false);
  s.lockButton.click(); await answered(s, mineOf);
  assert.deepEqual(s.pins().locked, [2]);
  assert.equal(s.bestButton.hidden, true);
  const before = s.pins(), asked = s.calls.length;
  s.bestButton.click();
  assert.equal(s.pins(), before);
  assert.equal(s.calls.length, asked);
  // Unlocked: offered again. No piece out: not offered.
  s.lockButton.click();
  assert.equal(s.bestButton.hidden, false);
  s.chips[3].click();
  assert.equal(s.bestButton.hidden, true);
  s.preview.dispose();
});

// Stats → Performance's Matrix check line says "checking…" only while a check
// is under way or due: not while the GPU display is off (no check is made
// then), nor after a check failed with nothing timed before it.
test('Stats says a Matrix check is under way only while one is, not with the GPU display off or after one failed', async () => {
  const s = setup();
  s.preview.setAvailable(false); s.preview.setEnabled(true); s.preview.observe(); await sleep(5);
  assert.equal(s.calls.length, 0, 'nothing is checked with the display off');
  assert.equal(s.preview.readout(), null, 'nor said to be');
  s.preview.setAvailable(true); s.preview.observe();
  assert.equal(s.preview.readout(), 'checking…', 'a check due');
  await sleep(5);
  assert.equal(s.calls.length, 1); assert.equal(s.preview.readout(), 'checking…', 'and under way');
  s.calls.at(-1).reject(new Error('Matrix: the worker stopped')); await sleep(5);
  assert.equal(s.preview.readout(), null, 'failed, with nothing timed: no check under way');
  await edited(s);
  assert.equal(s.preview.readout(), 'checking…');
  s.calls.at(-1).resolve(answer('rough', base)); await sleep(5);
  assert.match(s.preview.readout(), /^rough [\d.]+ s \(10 points\)$/, 'what the last check took, as before');
});

// The GPU display can stand down for the session (the card could not compile
// its shader, or reset while drawing it: main.ts standDown), with Draw
// meshes already off: the bar says so, and what brings it back.
test('with the GPU display off for the session, the Matrix bar says so, not to turn Draw meshes off', () => {
  const s = setup();
  s.preview.setEnabled(true);
  s.preview.setAvailable(false);
  assert.equal(s.line.textContent, 'Matrix colours the form on the GPU display: turn Draw meshes off in Settings', 'Draw meshes on: as before');
  s.preview.setAvailable(false, 'the graphics card reset while drawing the shapes');
  assert.equal(s.line.textContent, 'Matrix colours the form on the GPU display, off for this session (the graphics card reset while drawing the shapes): reload the page to try it again');
  s.preview.setAvailable(true);
  assert.notEqual(s.line.textContent, 'Matrix colours the form on the GPU display: turn Draw meshes off in Settings');
});

// What main.ts tells the bar (its call, cut out and run): why the display is
// off for the session only while Draw meshes is off, as Stats → Display says
// it. With Draw meshes on as well, a reload alone brings nothing back.
test('main.ts tells the Matrix bar the display is off for the session only while Draw meshes is off, as Stats says', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  const call = /matrixPreview\.setAvailable\([^;]*\);/.exec(source)?.[0];
  assert.ok(call, 'main.ts tells Matrix whether the display draws');
  const told = (pureSDF, sdfDisplayProblem) => {
    let given;
    new Function('matrixPreview', 'pure', 'pureSDF', 'sdfDisplayProblem', call)({ setAvailable: (...args) => { given = args; } },
      pureSDF && !sdfDisplayProblem, pureSDF, sdfDisplayProblem);
    return given;
  };
  const reset = 'the graphics card reset while drawing the shapes';
  assert.deepEqual(told(true, null), [true, undefined], 'drawn');
  assert.deepEqual(told(false, null), [false, undefined], 'Draw meshes on');
  assert.deepEqual(told(true, reset), [false, reset], 'stood down: a reload tries it again');
  assert.deepEqual(told(false, reset), [false, undefined], 'stood down, with Draw meshes on: turning it off comes first');
});

test('Detail: Fine is asked of the fine check alone; a change of Detail has the form checked again, the fine check at once', async () => {
  const s = setup(); await settled(s);
  // Normal: no check carries a Detail.
  assert.deepEqual(s.calls.map(call => call.detail), [undefined, undefined]);
  const before = s.calls.length;
  s.setDetail('fine'); s.preview.detailChanged(); await sleep(5);
  // One check more: a fine one at Fine, with no rough one before it. The picture on show stays, marked as being updated.
  assert.equal(s.calls.length, before + 1);
  assert.deepEqual([s.calls.at(-1).pass, s.calls.at(-1).detail], ['fine', 'fine']);
  assert.equal(s.preview.shading().pieces.stale, true);
  s.calls.at(-1).resolve({ ...answer('fine', base), detail: 'fine' }); await sleep(5);
  assert.equal(s.preview.shading().pieces.stale, false);
  // (Stats says which Detail the fine check was done at, beside its points.)
  assert.match(s.preview.readout(), /fine [\d.]+ s \(10 points, Detail: Fine\)$/);
  // Nothing more is asked while nothing changes, however often the view is drawn or the bar says the same again.
  s.preview.detailChanged(); s.preview.observe(); await sleep(300);
  assert.equal(s.calls.length, before + 1);
  // An edit: its rough check goes without a Detail, the fine one after it with it.
  await edited(s);
  assert.equal(s.calls.at(-1).detail, undefined);
  s.calls.at(-1).resolve(answer('rough', base)); await sleep(5);
  assert.deepEqual([s.calls.at(-1).pass, s.calls.at(-1).detail], ['fine', 'fine']);
  s.calls.at(-1).resolve({ ...answer('fine', base), detail: 'fine' }); await sleep(5);
  // Back to Normal: checked again, and the job says nothing of Detail, as before there was a choice.
  s.setDetail('normal'); s.preview.detailChanged(); await sleep(5);
  assert.deepEqual([s.calls.at(-1).pass, s.calls.at(-1).detail], ['fine', undefined]);
  s.calls.at(-1).resolve(answer('fine', base)); await sleep(5);
  assert.match(s.preview.readout(), /fine [\d.]+ s \(10 points\)$/);
  // Changed while an edit's own checks are still to come: no check of its own; theirs ask for the new Detail.
  s.setForm('form3'); s.preview.observe(); await sleep(300);
  const waiting = s.calls.length;
  s.setDetail('fine'); s.preview.detailChanged(); await sleep(5);
  assert.equal(s.calls.length, waiting);
  s.preview.observe(); await sleep(300);
  assert.equal(s.calls.at(-1).pass, 'rough');
  s.calls.at(-1).resolve(answer('rough', base)); await sleep(5);
  assert.deepEqual([s.calls.at(-1).pass, s.calls.at(-1).detail], ['fine', 'fine']);
  s.calls.at(-1).resolve({ ...answer('fine', base), detail: 'fine' }); await sleep(5);
  assert.equal(s.preview.shading().pieces.stale, false);
  // With Matrix off, a change asks for nothing.
  s.preview.setEnabled(false);
  const off = s.calls.length;
  s.setDetail('normal'); s.preview.detailChanged(); await sleep(5);
  assert.equal(s.calls.length, off);
  s.preview.dispose();
});

// The Seams tick (docs/matrix-seams.md, step 1): the ribbons on the page. The seams themselves are worked out by
// the check (matrix-seams.test.mjs, matrix-job.test.mjs); here an answer carries some, made by hand.
test('Seams: asked of the fine check only while ticked; the ribbons are one mesh, built when an answer or the piece that is out changes, put away while a pull is turned and when unticked', async () => {
  const s = setup(); await settled(s);
  const ribbons = s.scene.children.find(child => child.name === 'Matrix seam ribbons');
  assert.ok(ribbons && ribbons.isMesh && !ribbons.visible);
  // (See-through, seen from both sides, hidden by the form in front of it and hiding nothing itself.)
  assert.deepEqual([ribbons.material.transparent, ribbons.material.opacity, ribbons.material.side, ribbons.material.depthWrite, ribbons.material.depthTest, ribbons.material.vertexColors], [true, .35, THREE.DoubleSide, false, true, true]);
  // Unticked: no check says anything of seams, the line does not count them, nothing is shown.
  assert.deepEqual(s.calls.map(call => call.seams), [undefined, undefined]);
  assert.doesNotMatch(s.line.textContent, /seam/);
  assert.equal(s.line.dataset.ribbons, '');
  // Seams between the four pieces: blocks 0 and 1 (four fins in a row, sound), pieces 2 and 3 (three fins, the last two flagged: one stretch).
  const fin = (x, y, margin) => [x, y, 0, 1, 0, 0, 0, 0, 1, margin];
  const seams = () => ({ fins: Float32Array.from([fin(0, 0, .9), fin(1, 0, .9), fin(2, 0, .9), fin(3, 0, .9), fin(0, 3, .5), fin(1, 3, -.1), fin(2, 3, -.1)].flat()),
    of: Uint8Array.of(0, 1, 0, 1, 0, 1, 0, 1, 2, 3, 2, 3, 2, 3), next: Int32Array.of(1, 2, 3, -1, 5, 6, -1), pairs: [[0, 1, 4, 0], [2, 3, 3, 1]] });
  const withSeams = pass => { const found = answer(pass, base); if (pass === 'fine') { found.arrangements[0].seams = seams(); found.seamWall = 25; } return found; };
  // Ticked: the answer on show has no seams, so the fine check is asked once more, for them, and the line says they are to come.
  const before = s.calls.length;
  s.setSeams(true); s.preview.seamsChanged(); await sleep(5);
  assert.equal(s.calls.length, before + 1);
  assert.deepEqual([s.calls.at(-1).pass, s.calls.at(-1).seams], ['fine', true]);
  assert.match(s.line.textContent, / · seams not yet worked out · updating…$/);
  assert.equal(ribbons.visible, false);
  s.calls.at(-1).resolve(withSeams('fine')); await sleep(5);
  // The ribbons: from each fin to its next, five times, each cut across at the land's edge: ten faces in all; the
  // line counts the seams and the stretches. (These seams came with nothing to lay a joggle by: none is said.)
  assert.equal(ribbons.visible, true);
  assert.equal(s.line.dataset.ribbons, '10'); assert.equal(s.line.dataset.waved, '0');
  assert.equal(ribbons.geometry.getAttribute('position').count, 60); assert.equal(ribbons.geometry.getAttribute('color').count, 60);
  // (Out to the wall the answer gives: 25.)
  assert.equal(Math.max(...ribbons.geometry.getAttribute('position').array.filter((_, n) => n % 3 === 2)), 25);
  assert.match(s.line.textContent, / · 2 seams, 1 stretch without draft$/);
  // Nothing more is asked or built while nothing changes.
  const geometry = ribbons.geometry, asked = s.calls.length;
  s.preview.seamsChanged(); s.preview.observe(); await sleep(5);
  assert.equal(s.calls.length, asked); assert.equal(ribbons.geometry, geometry);
  // A piece out: only its own seams (piece 2's: the flagged one, two faces), and the line says so of the piece.
  s.chips[2].click();
  assert.equal(s.line.dataset.ribbons, '4');
  assert.notEqual(ribbons.geometry, geometry);
  assert.match(s.line.textContent, / · 1 seam round it, 1 stretch without draft$/);
  s.chips[0].click();
  assert.equal(s.line.dataset.ribbons, '6');
  assert.match(s.line.textContent, / · 1 seam round it, all with draft$/);
  s.key('Escape');
  assert.equal(s.line.dataset.ribbons, '10');
  // A pull turned by its arrow: the border on show moves with it, the ribbons would stand on the old one, so they
  // are put away; given back (the drag cancelled) they return, the same mesh as before with nothing asked.
  const block = s.handles().find(h => h.role === 0), held = ribbons.geometry;
  s.fire('pointerdown', block.x, block.y); s.fire('pointermove', block.x + 30, block.y);
  assert.equal(ribbons.visible, false); assert.equal(s.line.dataset.ribbons, '');
  s.fire('pointercancel', block.x + 30, block.y); await sleep(5);
  assert.equal(ribbons.visible, true); assert.equal(ribbons.geometry, held);
  // Turned and let go: hidden until the fine answer of the new pulls lands, which is asked with the seams.
  s.fire('pointerdown', block.x, block.y); s.fire('pointermove', block.x + 30, block.y); s.fire('pointerup', block.x + 30, block.y); await sleep(5);
  assert.equal(ribbons.visible, false);
  assert.deepEqual([s.calls.at(-1).pass, s.calls.at(-1).seams], ['fine', true]);
  const parting = s.pins().parting, turned = pass => { const found = withSeams(pass); found.arrangements[0].pulls.splice(0, 6, ...parting, ...parting.map(v => -v)); found.parted = true; return found; };
  s.calls.at(-1).resolve(turned('fine')); await sleep(5);
  assert.equal(ribbons.visible, true); assert.notEqual(ribbons.geometry, held);
  // An edit: hidden through the rough answer (which has no seams, and is never asked for them), back with the fine one.
  await edited(s);
  assert.equal(ribbons.visible, false);
  assert.equal(s.calls.at(-1).seams, undefined);
  s.calls.at(-1).resolve(turned('rough')); await sleep(5);
  assert.equal(ribbons.visible, false);
  assert.match(s.line.textContent, / · seams not yet worked out · updating…$/);
  assert.deepEqual([s.calls.at(-1).pass, s.calls.at(-1).seams], ['fine', true]);
  s.calls.at(-1).resolve(turned('fine')); await sleep(5);
  assert.equal(ribbons.visible, true);
  // Unticked: the ribbons go and the line is as it was, with no check; ticked again, they are back at once, the answer still having them.
  const calls = s.calls.length;
  s.setSeams(false); s.preview.seamsChanged(); await sleep(5);
  assert.equal(ribbons.visible, false); assert.equal(s.line.dataset.ribbons, '');
  assert.doesNotMatch(s.line.textContent, /seam/);
  s.setSeams(true); s.preview.seamsChanged(); await sleep(5);
  assert.equal(ribbons.visible, true); assert.equal(s.calls.length, calls);
  // Matrix off: put away; the mesh leaves the scene with the preview.
  s.preview.setEnabled(false);
  assert.equal(ribbons.visible, false);
  s.preview.dispose();
  assert.equal(s.scene.children.includes(ribbons), false);
});

test('the joggle: the check is asked with the sizes; a size changed is laid and drawn again from the answer on show, with no new check, and the line says how the seams register', async () => {
  const s = setup(); await settled(s);
  const ribbons = s.scene.children.find(child => child.name === 'Matrix seam ribbons');
  s.setSeams(true); s.preview.seamsChanged(); await sleep(5);
  // Asked with the sizes guessed until the test kit is cast.
  assert.deepEqual(s.calls.at(-1).joggle, { land: 4, pitch: 30, height: 3, relief: .2 });
  // One seam between the two blocks, 39 long, a place every 3, sound, with draft well to spare all the way out.
  const count = 14, found = answer('fine', base);
  found.arrangements[0].seams = { fins: Float32Array.from(Array.from({ length: count }, (_, n) => [3 * n, 0, 0, 1, 0, 0, 0, 0, 1, .9]).flat()), of: Uint8Array.from({ length: count * 2 }, (_, n) => n % 2),
    why: new Uint8Array(count), next: Int32Array.from({ length: count }, (_, n) => n + 1 < count ? n + 1 : -1), spare: Float32Array.from({ length: count * 2 }, (_, n) => n % 2 ? 1 : .9), pairs: [[0, 1, count, 0, 0]], short: [] };
  found.seamWall = 25; found.seamUnit = 1;
  s.calls.at(-1).resolve(found); await sleep(5);
  // Room for one wave of 30 in 39: every face from place to place is waved (five faces each: the land, three as the waves run in, and the rest).
  assert.equal(ribbons.visible, true);
  assert.match(s.line.textContent, / · 1 seam with a joggle, all with draft$/);
  assert.equal(s.line.dataset.ribbons, String(13 * 5)); assert.equal(s.line.dataset.waved, '12');
  const tall = Math.max(...ribbons.geometry.getAttribute('position').array.filter((_, n) => n % 3 === 1).map(Math.abs));
  assert.ok(Math.abs(tall - 1.5) < .1, `the waves stand ${tall} to either side of the plain face`);
  // No height: plain, at once and with nothing asked; the land's band stays.
  const calls = s.calls.length, waved = ribbons.geometry;
  s.setJoggle({ land: 4, pitch: 30, height: 0, relief: .2 }); s.preview.joggleChanged();
  assert.equal(s.calls.length, calls); assert.notEqual(ribbons.geometry, waved);
  assert.match(s.line.textContent, / · 1 seam, plain, all with draft$/);
  assert.equal(s.line.dataset.ribbons, String(13 * 2)); assert.equal(s.line.dataset.waved, '0');
  assert.equal(Math.max(...ribbons.geometry.getAttribute('position').array.filter((_, n) => n % 3 === 1).map(Math.abs)), 0);
  // Waves too far apart for the seam's length: plain. Closer: three of them. No land: one face fewer each.
  s.setJoggle({ land: 4, pitch: 50, height: 3, relief: .2 }); s.preview.joggleChanged();
  assert.match(s.line.textContent, / · 1 seam, plain, all with draft$/);
  s.setJoggle({ land: 0, pitch: 13, height: 1, relief: .2 }); s.preview.joggleChanged();
  assert.match(s.line.textContent, / · 1 seam with a joggle, all with draft$/);
  assert.equal(s.line.dataset.ribbons, String(13 * 4));
  // Nothing more is built while nothing changes; and the next check is asked with the sizes as they are.
  const held = ribbons.geometry;
  s.preview.joggleChanged(); s.preview.observe();
  assert.equal(ribbons.geometry, held); assert.equal(s.calls.length, calls);
  await edited(s);
  s.calls.at(-1).resolve(answer('rough', base)); await sleep(5);
  assert.deepEqual(s.calls.at(-1).joggle, { land: 0, pitch: 13, height: 1, relief: .2 });
  s.preview.dispose();
});

test('Seams: a check asked for the seams that fails is not the last word: after the next answer without them they are asked for again', async () => {
  const s = setup(); await settled(s);
  s.setSeams(true); s.preview.seamsChanged(); await sleep(5);
  assert.deepEqual([s.calls.at(-1).pass, s.calls.at(-1).seams], ['fine', true]);
  // The check fails (not superseded: an error of its own).
  const failed = s.calls.at(-1); failed.settled = true; failed.reject(new Error('Matrix: the worker stopped')); await sleep(5);
  assert.match(s.line.textContent, /the worker stopped/);
  // Unticked and ticked again over the same answer: asked once more.
  const before = s.calls.length;
  s.setSeams(false); s.preview.seamsChanged(); s.setSeams(true); s.preview.seamsChanged(); await sleep(5);
  assert.equal(s.calls.length, before + 1);
  assert.deepEqual([s.calls.at(-1).pass, s.calls.at(-1).seams], ['fine', true]);
  s.preview.dispose();
});

// The exploded view (docs/matrix-blocks.md, step 1): the Explode slider on the page. Which piece slides when, and
// the tiles themselves, are in matrix-explode.test.mjs.
/** An edit to a form by another name: a rough check of it is in flight. */
async function editedTo(s, name) { s.setForm(name); s.preview.observe(); await sleep(300); assert.equal(s.calls.at(-1).pass, 'rough'); }
test('Explode: at rest nothing is asked, drawn or kept; moved, the patches are asked for once and each piece slides along its pull in the check\'s order; stuck pieces stay and the line says so', async () => {
  const s = setup(); await settled(s);
  const group = s.scene.children.find(child => child.name === 'Matrix exploded pieces');
  assert.ok(group && !group.visible); assert.equal(group.children.length, 0);
  // At rest: no check asks for patches, and the line says nothing of an exploded view.
  assert.deepEqual(s.calls.map(call => call.patches), [undefined, undefined]);
  assert.doesNotMatch(s.line.textContent, /Exploded/);
  const words = s.line.textContent;
  // An answer with the pieces checked as solids, and (where asked) the patches: eight points, two for each piece.
  const removal = more => ({ blocks: [], unresolved: [], order: [0, 1, 2, 3], stuck: [], behind: [], anyOrder: false, sure: true, coarse: false, trapped: 0, reasons: [],
    wall: 25, cell: 1, spacing: 1, samples: 10, lifted: 5, timings: {}, ...more });
  const points = () => Float32Array.from([0, 1, 2, 3, 4, 5, 6, 7].flatMap(i => [i, 0, 0, 0, 0, 1]));
  const found = (solid, patched = true) => { const next = answer('fine', base); next.points = 8; next.extent = 20; next.arrangements[0].removal = solid;
    if (patched) { next.patches = points(); next.arrangements[0].body = Uint8Array.from([0, 0, 1, 1, 2, 2, 3, 3]); } return next; };
  // The slider moved: the answer on show has no patches, so the fine check is asked once more, for them; the line
  // says what the view waits for, and nothing is drawn yet.
  s.setExplode(.5); s.preview.explodeChanged(); await sleep(5);
  assert.equal(s.asked(), 'rough,fine,fine'); assert.equal(s.calls.at(-1).patches, true);
  assert.equal(group.visible, false);
  assert.match(s.line.textContent, / · Exploded view: waits for the check of the solid pieces$/);
  // Moved again while it runs: not asked twice.
  s.setExplode(.6); s.preview.explodeChanged(); await sleep(5);
  assert.equal(s.asked(), 'rough,fine,fine');
  // The answer: piece 3 first, then 1, 2 and 4 (piece 1 waits on 3). Depth 5 and 35% of the form's 20: 12 at the full.
  s.setExplode(.5);
  s.calls.at(-1).resolve(found(removal({ blocks: [[0, 2, .3]], order: [2, 0, 1, 3] }))); await sleep(5);
  assert.equal(group.visible, true);
  assert.equal(s.line.dataset.explodeOrder, '2,0,1,3'); assert.equal(s.line.dataset.explodeTiles, '8');
  // Half way along: the first two in the order are fully off, the others have not begun.
  assert.equal(s.line.dataset.explodeOffsets, '12,0,12,0'); assert.equal(s.line.dataset.exploded, '2');
  assert.match(s.line.textContent, / · Exploded view: one piece at a time, in the order 3, 1, 2, 4$/);
  const tiles = k => group.children.find(child => child.name === `Matrix piece ${k + 1}, exploded`);
  for (const k of [0, 1, 2, 3]) { assert.ok(tiles(k).isMesh); assert.equal(tiles(k).geometry.getAttribute('position').count, 12); assert.equal(tiles(k).geometry.getAttribute('color').normalized, true); }
  // Each moved along its own pull (pieces 1, 3 and 4 pull up; piece 2 down), and those still on the form are not drawn over it.
  assert.deepEqual(tiles(0).position.toArray(), [0, 12, 0]); assert.deepEqual(tiles(2).position.toArray(), [0, 12, 0]);
  assert.deepEqual(tiles(1).position.toArray().map(value => value + 0), [0, 0, 0]); assert.equal(tiles(1).visible, false); assert.equal(tiles(3).visible, false);
  assert.equal(tiles(0).visible, true); assert.equal(tiles(2).visible, true);
  // A move of the slider only sets where the meshes stand: nothing is built again and nothing asked.
  const geometry = tiles(1).geometry, asked = s.calls.length;
  s.setExplode(.625); s.preview.explodeChanged(); await sleep(5);
  assert.equal(s.line.dataset.explodeOffsets, '12,6,12,0'); assert.deepEqual(tiles(1).position.toArray(), [0, -6, 0]); assert.equal(tiles(1).visible, true);
  s.setExplode(1); s.preview.explodeChanged(); await sleep(5);
  assert.equal(s.line.dataset.explodeOffsets, '12,12,12,12'); assert.equal(s.line.dataset.exploded, '4');
  assert.equal(tiles(1).geometry, geometry); assert.equal(s.calls.length, asked);
  // An edit: the pieces on show are no longer the form's, so they are put away until the fine answer lands; the
  // checks that follow ask for the patches while the slider is off its rest.
  await editedTo(s, 'form-e1');
  assert.equal(group.visible, false); assert.equal(s.line.dataset.exploded, '');
  assert.match(s.line.textContent, / · Exploded view: waits for the fine check$/);
  assert.equal(s.calls.at(-1).patches, undefined);
  s.calls.at(-1).resolve(answer('rough', base)); await sleep(5);
  assert.equal(s.calls.at(-1).pass, 'fine'); assert.equal(s.calls.at(-1).patches, true);
  // No order: pieces 1 and 2 block each other and stay, drawn striped where they are; 3 and 4 slide; the line names them.
  s.calls.at(-1).resolve(found(removal({ blocks: [[0, 1, .3], [1, 0, .3]], order: null, stuck: [0, 1], sure: false }))); await sleep(5);
  assert.equal(group.visible, true);
  assert.equal(s.line.dataset.explodeOrder, '2,3'); assert.equal(s.line.dataset.explodeOffsets, '0,0,12,12'); assert.equal(s.line.dataset.explodeStates, '2,2,0,0');
  assert.deepEqual(tiles(0).position.toArray().map(value => value + 0), [0, 0, 0]); assert.equal(tiles(0).visible, true); assert.equal(tiles(1).visible, true);
  assert.match(s.line.textContent, /Solid pieces: no order found: pieces 1 and 2 block each other/);
  assert.match(s.line.textContent, / · Exploded view: no order found: only pieces 3 and 4 slide off, not certain; pieces 1 and 2 stay on the form, striped red$/);
  // An order that is not certain: said after the order, as the Matrix line says it.
  await editedTo(s, 'form-e2');
  s.calls.at(-1).resolve(answer('rough', base)); await sleep(5);
  s.calls.at(-1).resolve(found(removal({ unresolved: [[0, 1, .01, 0]], sure: false }))); await sleep(5);
  assert.match(s.line.textContent, /Solid pieces: .*not certain/);
  assert.match(s.line.textContent, / · Exploded view: one piece at a time, in the order 1, 2, 3, 4, not certain \(pieces 1 and 2 are in doubt, striped pale\)$/);
  assert.equal(s.line.dataset.explodeStates, '1,1,0,0');
  // Back at rest: the meshes are given up, the line is the plain one, and the checks no longer ask for patches.
  s.setExplode(0); s.preview.explodeChanged(); await sleep(5);
  assert.equal(group.visible, false); assert.equal(group.children.length, 0);
  assert.equal(s.line.dataset.exploded, ''); assert.equal(s.line.dataset.explodeOrder, '');
  assert.doesNotMatch(s.line.textContent, /Exploded/);
  // Nor are the points and pieces kept on the answer: moved again, the fine check is asked for them afresh, and
  // nothing is drawn until they are back.
  const rested = s.calls.length;
  s.setExplode(.5); s.preview.explodeChanged(); await sleep(5);
  assert.equal(s.calls.length, rested + 1); assert.equal(s.calls.at(-1).pass, 'fine'); assert.equal(s.calls.at(-1).patches, true);
  assert.equal(group.visible, false); assert.match(s.line.textContent, / · Exploded view: fetching the pieces…$/);
  // (An answer that comes back after the slider is at rest again is not kept either.)
  s.setExplode(0); s.preview.explodeChanged(); await sleep(5);
  s.calls.at(-1).resolve(found(removal({}))); await sleep(5);
  assert.equal(group.visible, false); assert.equal(group.children.length, 0);
  s.setExplode(.5); s.preview.explodeChanged(); await sleep(5);
  assert.equal(s.calls.length, rested + 2); assert.equal(s.calls.at(-1).patches, true);
  s.calls.at(-1).resolve(found(removal({}))); await sleep(5);
  assert.equal(group.visible, true); assert.equal(group.children.length, 4);
  s.setExplode(0); s.preview.explodeChanged(); await sleep(5);
  assert.equal(group.children.length, 0);
  await editedTo(s, 'form-e3');
  s.calls.at(-1).resolve(answer('rough', base)); await sleep(5);
  assert.equal(s.calls.at(-1).pass, 'fine'); assert.equal(s.calls.at(-1).patches, undefined);
  s.calls.at(-1).resolve(answer('fine', base)); await sleep(5);
  assert.equal(s.line.textContent, words);
  s.preview.dispose();
  assert.equal(s.scene.children.includes(group), false);
});

test('Explode with Seams ticked: each piece\'s own ribbons go with it, and the one mesh of ribbons at rest is put away meanwhile; an answer without the check of the solid pieces slides nothing', async () => {
  const s = setup(); await settled(s);
  const group = s.scene.children.find(child => child.name === 'Matrix exploded pieces'), ribbons = s.scene.children.find(child => child.name === 'Matrix seam ribbons');
  const fin = (x, next, draft) => [x, 0, 0, 1, 0, 0, 0, 0, 1, draft];
  const seams = () => ({ fins: Float32Array.from([fin(0, 0, .9), fin(1, 0, .9), fin(2, 0, .9)].flat()), of: Uint8Array.from([0, 1, 0, 1, 0, 1]), next: Int32Array.from([1, 2, -1]),
    pairs: [[0, 1, 3]], stretches: 0 });
  const removal = { blocks: [], unresolved: [], order: [0, 1, 2, 3], stuck: [], behind: [], anyOrder: true, sure: true, coarse: false, trapped: 0, reasons: [], wall: 25, cell: 1, spacing: 1, samples: 10, lifted: 5, timings: {} };
  const found = solid => { const next = answer('fine', base); next.points = 4; next.extent = 20; next.seamWall = 25; next.arrangements[0].seams = seams();
    if (solid) next.arrangements[0].removal = removal;
    next.patches = Float32Array.from([0, 1, 2, 3].flatMap(i => [i, 0, 0, 0, 0, 1])); next.arrangements[0].body = Uint8Array.from([0, 1, 2, 3]); return next; };
  s.setSeams(true); s.setExplode(1); s.preview.seamsChanged(); s.preview.explodeChanged(); await sleep(5);
  // Not checked as solids: nothing slides, the ribbons stand as at rest, and the line says what is waited for.
  s.calls.at(-1).resolve(found(false)); await sleep(5);
  assert.equal(group.visible, false); assert.equal(ribbons.visible, true);
  assert.match(s.line.textContent, / · Exploded view: waits for the check of the solid pieces$/);
  assert.equal(s.line.dataset.explodeStates, '4,4,4,4');
  // Checked, any order: all four slide together; pieces 1 and 2 each carry the seam between them, and the one
  // mesh of ribbons is put away.
  await editedTo(s, 'form-e4');
  s.calls.at(-1).resolve(answer('rough', base)); await sleep(5);
  s.calls.at(-1).resolve(found(true)); await sleep(5);
  assert.equal(group.visible, true); assert.equal(ribbons.visible, false); assert.equal(s.line.dataset.ribbons, '');
  assert.match(s.line.textContent, / · Exploded view: the pieces slide off together, each along its pull \(any order\)$/);
  const own = k => group.children.find(child => child.name === `Matrix piece ${k + 1}'s seams, exploded`);
  assert.ok(own(0) && own(1)); assert.equal(own(2), undefined); assert.equal(own(3), undefined);
  assert.equal(own(0).material, ribbons.material);
  assert.deepEqual(own(0).position.toArray(), [0, 12, 0]); assert.deepEqual(own(1).position.toArray(), [0, -12, 0]);
  // Unticked: the pieces' ribbons go, the patches stay. At rest again with the tick on: the one mesh of ribbons is back.
  s.setSeams(false); s.preview.seamsChanged(); await sleep(5);
  assert.equal(own(0), undefined); assert.equal(group.visible, true);
  s.setSeams(true); s.setExplode(0); s.preview.seamsChanged(); s.preview.explodeChanged(); await sleep(5);
  assert.equal(group.visible, false); assert.equal(ribbons.visible, true);
});

// (Found in review: a drag given up while the extra fine check ran left the line saying "fetching the pieces…" for
// good, and the Seams tick "seams not yet worked out"; and it built every tile again for nothing.)
test('a drag given up while the fine check fetches the patches or the seams: the check it stopped is asked for again; the tiles built are kept through a drag that changes nothing', async () => {
  const removal = { blocks: [], unresolved: [], order: [0, 1, 2, 3], stuck: [], behind: [], anyOrder: false, sure: true, coarse: false, trapped: 0, reasons: [], wall: 25, cell: 1, spacing: 1, samples: 10, lifted: 5, timings: {} };
  const found = patched => { const next = answer('fine', base); next.points = 8; next.extent = 20; next.arrangements[0].removal = removal;
    if (patched) { next.patches = Float32Array.from([0, 1, 2, 3, 4, 5, 6, 7].flatMap(i => [i, 0, 0, 0, 0, 1])); next.arrangements[0].body = Uint8Array.from([0, 0, 1, 1, 2, 2, 3, 3]); } return next; };
  /** A fine answer on show whose solid pieces are checked, and nothing running. */
  const checked = async () => { const s = setup(); s.preview.setEnabled(true); s.preview.observe(); await sleep(5);
    s.calls.at(-1).resolve(answer('rough', base)); await sleep(5); s.calls.at(-1).resolve(found(false)); await sleep(5); return s; };
  /** An arrow's head dragged and the drag given up (the pointer taken away). */
  const dragGivenUp = async s => { const block = s.handles().find(h => h.role === 0);
    s.fire('pointerdown', block.x, block.y); s.fire('pointermove', block.x + 30, block.y); await sleep(5); s.fire('pointercancel', block.x + 30, block.y); await sleep(5); };
  // The patches: the slider moved, the fine check fetching them, a drag given up meanwhile.
  const s = await checked(), group = s.scene.children.find(child => child.name === 'Matrix exploded pieces');
  s.setExplode(.5); s.preview.explodeChanged(); await sleep(5);
  assert.equal(s.asked(), 'rough,fine,fine'); assert.equal(s.calls.at(-1).patches, true);
  await dragGivenUp(s);
  // The drag stopped that check; with the pull back where it was, it is asked for again, and the pieces come.
  assert.equal(s.asked(), 'rough,fine,fine,fine'); assert.equal(s.calls.at(-1).patches, true); assert.equal(s.calls.at(-1).settled, undefined);
  assert.equal(s.history.canUndo, false);
  s.calls.at(-1).resolve(found(true)); await sleep(5);
  assert.equal(group.visible, true);
  assert.match(s.line.textContent, / · Exploded view: one piece at a time, in the order 1, 2, 3, 4$/);
  // With the pieces on show, another drag given up: put away while it lasts, back after it, and no tile built again.
  const built = s.line.dataset.explodeBuilt, geometry = group.children[0].geometry, asked = s.calls.length;
  assert.equal(built, '1');
  const block = s.handles().find(h => h.role === 0);
  s.fire('pointerdown', block.x, block.y); s.fire('pointermove', block.x + 30, block.y); await sleep(5);
  assert.equal(group.visible, false);
  s.fire('pointercancel', block.x + 30, block.y); await sleep(5);
  assert.equal(group.visible, true); assert.equal(s.line.dataset.explodeBuilt, built); assert.equal(group.children[0].geometry, geometry);
  assert.equal(s.calls.length, asked);
  // An answer of the same pieces that carries the same points over builds nothing again either.
  s.setSeams(true); s.preview.seamsChanged(); await sleep(5);
  s.calls.at(-1).resolve(found(true)); await sleep(5);
  assert.equal(group.visible, true);
  s.preview.dispose();
  // The seams: the tick put on, the fine check fetching them, a drag given up meanwhile.
  const t = await checked();
  t.setSeams(true); t.preview.seamsChanged(); await sleep(5);
  assert.equal(t.asked(), 'rough,fine,fine'); assert.equal(t.calls.at(-1).seams, true);
  assert.match(t.line.textContent, /seams not yet worked out/);
  await dragGivenUp(t);
  assert.equal(t.asked(), 'rough,fine,fine,fine'); assert.equal(t.calls.at(-1).seams, true); assert.equal(t.calls.at(-1).settled, undefined);
  t.preview.dispose();
});

// The wall (docs/matrix-blocks.md, step 2): the Wall tick on the page. The shells themselves are in matrix-wall.test.mjs.
test('Wall: off, nothing of it is asked or drawn; ticked with the pieces apart, the shells are asked for once, placed with their pieces, said in the line and given up when unticked or at rest', async () => {
  const s = setup(); await settled(s);
  const group = s.scene.children.find(child => child.name === 'Matrix exploded pieces');
  const removal = { blocks: [], unresolved: [], order: [0, 1, 2, 3], stuck: [], behind: [], anyOrder: false, sure: true, coarse: false, trapped: 0, reasons: [],
    wall: 25, cell: 1, spacing: 1, samples: 10, lifted: 5, timings: {} };
  const shell = () => ({ positions: new Float32Array(18), colours: new Uint8Array(18), triangles: 2 });
  const walls = () => ({ wall: 25, least: 15, unit: 1, pairs: [[1, 2, 3.4, 5, 0, 0, 0]], cores: [0, 0, 0, 0], why: Uint8Array.of(0, 4, 4, 0), shells: [shell(), shell(), shell(), shell()], timings: { measure: 1, shells: 1 } });
  const found = (walled) => { const next = answer('fine', base); next.points = 8; next.extent = 20; next.arrangements[0].removal = removal;
    next.patches = Float32Array.from([0, 1, 2, 3, 4, 5, 6, 7].flatMap(i => [i, 0, 0, 0, 0, 1])); next.arrangements[0].body = Uint8Array.from([0, 0, 1, 1, 2, 2, 3, 3]);
    if (walled) next.arrangements[0].walls = walls(); return next; };
  // Ticked at rest: nothing is asked, and the line says nothing of a wall.
  const quiet = s.calls.length, words = s.line.textContent;
  s.setWall(true); s.preview.wallChanged(); await sleep(5);
  assert.equal(s.calls.length, quiet); assert.equal(s.line.textContent, words);
  // Unticked, the slider moved: the patches are asked for, not the wall.
  s.setWall(false); s.preview.wallChanged();
  s.setExplode(.5); s.preview.explodeChanged(); await sleep(5);
  assert.deepEqual([s.calls.at(-1).patches, s.calls.at(-1).walls], [true, undefined]);
  s.calls.at(-1).resolve(found(false)); await sleep(5);
  assert.doesNotMatch(s.line.textContent, /Wall/); assert.equal(s.line.dataset.wallTriangles, '');
  assert.ok(!group.children.some(child => /wall/.test(child.name)));
  // Ticked: asked once more, for the wall; meanwhile the line says it is on its way.
  s.setWall(true); s.preview.wallChanged(); await sleep(5);
  assert.deepEqual([s.calls.at(-1).pass, s.calls.at(-1).patches, s.calls.at(-1).walls], ['fine', true, true]);
  // (The pieces are skins meanwhile: their tiles stay on show.)
  assert.match(s.line.textContent, / · Exploded view: one piece at a time, in the order 1, 2, 3, 4 · Wall: fetching…$/);
  assert.equal(group.visible, true); assert.equal(s.line.dataset.explodeTiles, '8');
  const asked = s.calls.length;
  s.preview.wallChanged(); await sleep(5);
  assert.equal(s.calls.length, asked);
  s.calls.at(-1).resolve(found(true)); await sleep(5);
  // The shells: one mesh a piece, placed with its tiles, shown once the piece has left the form.
  const wallOf = k => group.children.find(child => child.name === `Matrix piece ${k + 1}'s wall, exploded`);
  const tilesOf = k => group.children.find(child => child.name === `Matrix piece ${k + 1}, exploded`);
  for (const k of [0, 1, 2, 3]) assert.ok(wallOf(k).isMesh);
  assert.equal(s.line.dataset.wallTriangles, '8'); assert.equal(s.line.dataset.wallWhy, '0,4,4,0');
  assert.equal(s.line.dataset.explodeOffsets, '12,12,0,0');
  for (const k of [0, 1, 2, 3]) { assert.deepEqual(wallOf(k).position.toArray(), tilesOf(k).position.toArray()); assert.equal(wallOf(k).visible, k < 2); }
  assert.match(s.line.textContent, / · Wall: under 15 mm between pieces 2 and 3 \(3 mm at the least\), marked red; pieces 2 and 3 striped pale \(thin wall\)$/);
  // Moving the slider builds nothing and asks nothing.
  const geometry = wallOf(2).geometry;
  s.setExplode(1); s.preview.explodeChanged(); await sleep(5);
  assert.equal(wallOf(2).geometry, geometry); assert.equal(wallOf(2).visible, true); assert.equal(s.calls.length, asked);
  // Unticked: the shells go, nothing is asked, the line is the exploded view's alone.
  s.setWall(false); s.preview.wallChanged(); await sleep(5);
  assert.ok(!group.children.some(child => /wall/.test(child.name))); assert.equal(s.calls.length, asked);
  assert.doesNotMatch(s.line.textContent, /Wall/);
  // Ticked again over the same answer: given up, so asked for afresh.
  s.setWall(true); s.preview.wallChanged(); await sleep(5);
  assert.equal(s.calls.length, asked + 1); assert.equal(s.calls.at(-1).walls, true);
  s.calls.at(-1).resolve(found(true)); await sleep(5);
  assert.equal(s.line.dataset.wallTriangles, '8');
  // At rest: everything of it given up, and the line is as it was.
  s.setExplode(0); s.preview.explodeChanged(); await sleep(5);
  assert.equal(group.children.length, 0); assert.equal(s.line.dataset.wallTriangles, '');
  assert.doesNotMatch(s.line.textContent, /Exploded|Wall/);
  s.preview.dispose();
});

// The blocks (docs/matrix-blocks.md, step 3): two pieces drawn as chamfered blocks, whose check on their outsides goes
// with the wall. The blocks themselves are in matrix-blocks.test.mjs.
test('Wall, as blocks: the exploded view and the solid pieces\' words follow the blocks\' own answer while they are shown, the line says what they are and what their outsides met; unticked, the answer as it was, with no new check', async () => {
  const s = setup(); await settled(s);
  const removal = { blocks: [], unresolved: [], order: [0, 1, 2, 3], stuck: [], behind: [], anyOrder: false, sure: true, coarse: false, trapped: 0, reasons: [],
    wall: 25, cell: 1, spacing: 1, samples: 10, lifted: 5, timings: {} };
  // (By their outsides pieces 1 and 2 are each in the other's way.)
  const outsides = { stopped: [5, 4], touched: [0, 0], held: [0, 0], open: [0, 0], places: [100, 100], unplaced: 0, timings: {} };
  const asBlocks = { ...removal, blocks: [[0, 1, .05], [1, 0, .04]], order: null, stuck: [0, 1], outsides };
  const shell = () => ({ positions: new Float32Array(18), colours: new Uint8Array(18), triangles: 2 });
  const found = () => { const next = answer('fine', base); next.points = 8; next.extent = 20; next.arrangements[0].removal = removal;
    next.patches = Float32Array.from([0, 1, 2, 3, 4, 5, 6, 7].flatMap(i => [i, 0, 0, 0, 0, 1])); next.arrangements[0].body = Uint8Array.from([0, 0, 1, 1, 2, 2, 3, 3]);
    next.arrangements[0].walls = { wall: 25, least: 15, unit: 1, pairs: [], cores: [0, 0, 0, 0], why: Uint8Array.of(0, 0, 0, 0), shells: [null, null, shell(), shell()], timings: {},
      blocks: { made: true, across: [90.4, 80.2], tall: [40, 45.3] }, removal: asBlocks };
    return next; };
  s.setExplode(1); s.preview.explodeChanged(); await sleep(5);
  s.setWall(true); s.preview.wallChanged(); await sleep(5);
  s.calls.at(-1).resolve(found()); await sleep(5);
  const asked = s.calls.length;
  // The blocks' own answer: pieces 1 and 2 stay on the form; 3 and 4 come off. The line says so, and why.
  assert.equal(s.line.dataset.explodeStates, '2,2,0,0'); assert.equal(s.line.dataset.explodeOrder, '2,3'); assert.equal(s.line.dataset.wallBlocks, 'made');
  assert.match(s.line.textContent, / · Exploded view: no order found: only pieces 3 and 4 slide off, not certain; pieces 1 and 2 stay on the form, striped red · Wall: two chamfered blocks, 90 × 80 mm across, 40 and 45 mm tall; piece 1's block meets piece 2's as it comes off; piece 2's block meets piece 1's as it comes off; 25 mm all round; no wall for pieces 1 and 2 \(they stay on the form\)$/);
  // (The words on the solid pieces are the blocks' answer too, and say so: the line never contradicts itself.)
  assert.match(s.line.textContent, / · Solid pieces as chamfered blocks: no order found: pieces 1 and 2 block each other · /);
  // Unticked: the answer as it was, every piece sliding; nothing asked.
  s.setWall(false); s.preview.wallChanged(); await sleep(5);
  assert.equal(s.line.dataset.explodeStates, '0,0,0,0'); assert.equal(s.line.dataset.wallBlocks, ''); assert.equal(s.calls.length, asked);
  assert.doesNotMatch(s.line.textContent, /Wall|stay on the form|chamfered/);
  assert.match(s.line.textContent, / · Solid pieces: nothing found in the way/);
  s.preview.dispose();
});

// The backs (docs/matrix-blocks.md, step 4): three pieces or more drawn with their backs and buttons, whose check on the
// real pieces goes with the wall. The backs themselves are in matrix-backs.test.mjs.
test('Wall, as backs: the line says the mother mould\'s lift and the buttons, and the solid pieces\' words follow the backs\' answer and say so; the buttons\' sizes are asked with the wall, and a new size asks for the backs again', async () => {
  const s = setup(); await settled(s);
  const removal = { blocks: [], unresolved: [], order: [0, 1, 2, 3], stuck: [], behind: [], anyOrder: false, sure: true, coarse: false, trapped: 0, reasons: [],
    wall: 25, cell: 1, spacing: 1, samples: 10, lifted: 5, timings: {} };
  // (With their backs, piece 4 passes into piece 3 as it comes off: a certain block, so piece 3 comes off first.)
  const backs = { pieces: 4, stopped: Array(16).fill(0), touched: Array(16).fill(0), held: [0, 0, 0, 0], open: [0, 0, 0, 0], places: [100, 100, 100, 100], unplaced: 0, timings: {} };
  backs.stopped[3 * 4 + 2] = 6;
  const withBacks = { ...removal, blocks: [[3, 2, .06]], order: [0, 1, 2, 3], backs };
  const shell = () => ({ positions: new Float32Array(18), colours: new Uint8Array(18), triangles: 2 });
  const found = across => { const next = answer('fine', base); next.points = 8; next.extent = 20; next.arrangements[0].removal = removal;
    next.patches = Float32Array.from([0, 1, 2, 3, 4, 5, 6, 7].flatMap(i => [i, 0, 0, 0, 0, 1])); next.arrangements[0].body = Uint8Array.from([0, 0, 1, 1, 2, 2, 3, 3]);
    next.arrangements[0].walls = { wall: 25, least: 15, unit: 1, pairs: [], cores: [0, 0, 0, 0], why: Uint8Array.of(0, 0, 0, 0), shells: [shell(), shell(), shell(), shell()], timings: {},
      backs: { made: true, lift: 1, buttons: [2, 2, 1, 0], across, deep: 5, wedges: 0 }, removal: withBacks };
    return next; };
  s.setWall(true); s.preview.wallChanged(); await sleep(5);
  s.setExplode(1); s.preview.explodeChanged(); await sleep(5);
  // (The buttons' sizes go with the wall's request.)
  assert.deepEqual(s.calls.at(-1).buttons, { across: 20, deep: 5 });
  s.calls.at(-1).resolve(found(20)); await sleep(5);
  const asked = s.calls.length;
  assert.equal(s.line.dataset.wallBacks, '1:2,2,1,0'); assert.equal(s.line.dataset.wallBlocks, '');
  assert.equal(s.line.dataset.explodeOrder, '0,1,2,3'); assert.equal(s.line.dataset.explodeStates, '0,0,0,0');
  assert.match(s.line.textContent, / · Wall: backs for a mother mould in two parts lifting off up and down; buttons 20 mm across and 5 mm deep: two on pieces 1 and 2, one on piece 3, none on piece 4 \(no room on its back facing the lift\); piece 4, with its back, meets piece 3 as it comes off; 25 mm all round$/);
  assert.match(s.line.textContent, / · Solid pieces with their backs: they come off in the order 1, 2, 3, 4; piece 4, with its back, meets piece 3 as it comes off, and the order holds either way · /);
  // A size changed: the backs are given up and asked for again, at the new size.
  s.setButtons({ across: 30, deep: 5 }); s.preview.buttonsChanged(); await sleep(5);
  assert.equal(s.calls.length, asked + 1); assert.deepEqual(s.calls.at(-1).buttons, { across: 30, deep: 5 }); assert.equal(s.calls.at(-1).walls, true);
  s.calls.at(-1).resolve(found(30)); await sleep(5);
  assert.match(s.line.textContent, /buttons 30 mm across/);
  // Unticked: the answer as it was, nothing asked; and a size changed then asks nothing either.
  s.setWall(false); s.preview.wallChanged(); await sleep(5);
  assert.equal(s.line.dataset.wallBacks, ''); assert.doesNotMatch(s.line.textContent, /Wall|with their backs/);
  s.setButtons({ across: 25, deep: 5 }); s.preview.buttonsChanged(); await sleep(5);
  assert.equal(s.calls.length, asked + 1);
  // (Found in review: a size changed while the check fetching the backs was under way was lost.) Ticked again, and
  // the size changed while that check runs: when its answer, made at the old size, lands, the backs are asked once
  // more at the new one; and once they come at it, nothing more is asked.
  s.setWall(true); s.preview.wallChanged(); await sleep(5);
  assert.equal(s.calls.length, asked + 2); assert.deepEqual(s.calls.at(-1).buttons, { across: 25, deep: 5 });
  s.setButtons({ across: 36, deep: 6 }); s.preview.buttonsChanged(); await sleep(5);
  assert.equal(s.calls.length, asked + 2);
  s.calls.at(-1).resolve(found(25)); await sleep(5);
  assert.equal(s.calls.length, asked + 3); assert.deepEqual(s.calls.at(-1).buttons, { across: 36, deep: 6 });
  const late = found(36); late.arrangements[0].walls.backs.deep = 6;
  s.calls.at(-1).resolve(late); await sleep(5);
  assert.equal(s.calls.length, asked + 3); assert.match(s.line.textContent, /buttons 36 mm across and 6 mm deep/);
  // A depth over a quarter of the width is asked as the quarter it is made.
  s.setButtons({ across: 16, deep: 9 }); s.preview.buttonsChanged(); await sleep(5);
  assert.deepEqual(s.calls.at(-1).buttons, { across: 16, deep: 4 });
  s.preview.dispose();
});

// (Found in review: with the Wall tick on, a fine check fetching the shells that was given up (a drag cancelled) or
// failed was never asked for again, and the line said "fetching" for good with every piece gone.)
test('Wall: a check fetching the shells that is given up or fails is asked for again, and the skins stay on show meanwhile', async () => {
  const removal = { blocks: [], unresolved: [], order: [0, 1, 2, 3], stuck: [], behind: [], anyOrder: false, sure: true, coarse: false, trapped: 0, reasons: [],
    wall: 25, cell: 1, spacing: 1, samples: 10, lifted: 5, timings: {} };
  const shell = () => ({ positions: new Float32Array(18), colours: new Uint8Array(18), triangles: 2 });
  const found = walled => { const next = answer('fine', base); next.points = 8; next.extent = 20; next.arrangements[0].removal = removal;
    next.patches = Float32Array.from([0, 1, 2, 3, 4, 5, 6, 7].flatMap(i => [i, 0, 0, 0, 0, 1])); next.arrangements[0].body = Uint8Array.from([0, 0, 1, 1, 2, 2, 3, 3]);
    if (walled) next.arrangements[0].walls = { wall: 25, least: 15, unit: 1, pairs: [], cores: [0, 0, 0, 0], why: Uint8Array.of(0, 0, 0, 0), shells: [shell(), shell(), shell(), shell()], timings: {} };
    return next; };
  const dragGivenUp = async s => { const block = s.handles().find(h => h.role === 0);
    s.fire('pointerdown', block.x, block.y); s.fire('pointermove', block.x + 30, block.y); await sleep(5); s.fire('pointercancel', block.x + 30, block.y); await sleep(5); };
  const s = setup(); await settled(s);
  const group = s.scene.children.find(child => child.name === 'Matrix exploded pieces');
  s.setExplode(.5); s.preview.explodeChanged(); await sleep(5);
  s.calls.at(-1).resolve(found(false)); await sleep(5);
  s.setWall(true); s.preview.wallChanged(); await sleep(5);
  assert.equal(s.calls.at(-1).walls, true);
  const asked = s.calls.length;
  // Given up by a drag: asked again once the drag ends, and the skins stay on show.
  await dragGivenUp(s);
  assert.equal(s.calls.length, asked + 1); assert.equal(s.calls.at(-1).walls, true); assert.equal(s.calls.at(-1).settled, undefined);
  assert.equal(group.visible, true); assert.match(s.line.textContent, /Exploded view: one piece at a time.* · Wall: fetching…$/);
  // That one fails: the line says so; the next use (the slider moved) asks again, and the shells come.
  const failed = s.calls.at(-1); failed.settled = true; failed.reject(new Error('Matrix: the worker stopped')); await sleep(5);
  assert.match(s.line.textContent, /the worker stopped/);
  s.setExplode(.6); s.preview.explodeChanged(); await sleep(5);
  assert.equal(s.calls.length, asked + 2); assert.equal(s.calls.at(-1).walls, true);
  s.calls.at(-1).resolve(found(true)); await sleep(5);
  assert.equal(s.line.dataset.wallTriangles, '8'); assert.doesNotMatch(s.line.textContent, /fetching/);
  s.preview.dispose();
});

// Make blocks (docs/matrix-blocks.md, step 5): the button beside the Wall tick, offered only while the blocks or backs
// on show can be made; a press asks Matrix's worker for the solids under a key of its own, says how far it has gone,
// and can be stopped. What is then added to the scene: matrix-make.test.mjs; on the page: scripts/browser/matrix.spec.mjs.
test('Make blocks: hidden without Wall, offered once the backs on show are made and every piece slides off; a press asks for the solids, says how far it has gone, and can be stopped; an edit meanwhile throws them away', async () => {
  const s = setup(); await settled(s);
  const removal = { blocks: [], unresolved: [], order: [0, 1, 2, 3], stuck: [], behind: [], anyOrder: true, sure: true, coarse: false, trapped: 0, reasons: [],
    wall: 25, cell: 1, spacing: 1, samples: 10, lifted: 5, timings: {} };
  const shell = () => ({ positions: new Float32Array(18), colours: new Uint8Array(18), triangles: 2 });
  const found = ({ why = [0, 0, 0, 0], shells = [shell(), shell(), shell(), shell()], made } = {}) => { const next = answer('fine', base); next.points = 8; next.extent = 20; next.arrangements[0].removal = removal;
    next.patches = Float32Array.from([0, 1, 2, 3, 4, 5, 6, 7].flatMap(i => [i, 0, 0, 0, 0, 1])); next.arrangements[0].body = Uint8Array.from([0, 0, 1, 1, 2, 2, 3, 3]);
    next.arrangements[0].walls = { wall: 25, least: 15, unit: 1, pairs: [], cores: [0, 0, 0, 0], why: Uint8Array.from(why), shells, timings: {},
      backs: { made: true, lift: 1, buttons: [2, 2, 1, 0], across: 20, deep: 5, wedges: 0 }, removal };
    if (made) next.made = made;
    return next; };
  const solids = { kind: 'backs', solids: [], step: 1, detail: 'normal', timings: {} };
  // Without Wall: hidden, and not offered.
  assert.equal(s.makeButton.hidden, true); assert.equal(s.makeButton.disabled, true);
  assert.deepEqual(s.preview.makeState(), { ready: false, why: 'tick Wall and move Explode to the right first, to see what will be made' });
  // Wall ticked, at rest: shown, not offered, and its title says why.
  s.setWall(true); s.preview.wallChanged(); await sleep(5);
  assert.equal(s.makeButton.hidden, false); assert.equal(s.makeButton.disabled, true);
  assert.match(s.makeButton.attributes.title ?? s.makeButton.title, /^Make blocks: tick Wall and move Explode/);
  s.setExplode(1); s.preview.explodeChanged(); await sleep(5);
  assert.equal(s.makeButton.disabled, true, 'not while the wall is being fetched');
  // A piece that stays on the form: not offered.
  s.calls.at(-1).resolve(found({ shells: [shell(), null, shell(), shell()] })); await sleep(5);
  assert.deepEqual(s.preview.makeState(), { ready: false, why: 'piece 2 stays on the form' }); assert.equal(s.makeButton.disabled, true);
  // Every piece slides off, two in doubt: offered, with the doubt.
  s.setForm('form3'); s.preview.observe(); await sleep(300);
  s.calls.at(-1).resolve(answer('rough', base)); await sleep(5);
  s.calls.at(-1).resolve(found({ why: [0, 4, 1, 0] })); await sleep(5);
  const state = s.preview.makeState();
  assert.equal(state.ready, true); assert.equal(state.kind, 'backs'); assert.equal(state.pieces, 4);
  assert.deepEqual(state.doubt, [{ piece: 1, words: 'thin wall' }, { piece: 2, words: 'not certain' }]);
  assert.equal(s.makeButton.disabled, false); assert.equal(s.makeButton.textContent, 'Make blocks'); assert.equal(s.line.dataset.make, 'ready');
  // Pressed: the same fine check with Make blocks, under its own key; how far it has gone shows on the button and line.
  const asked = s.calls.length, results = s.line.dataset.results, told = [];
  const making = s.preview.make((done, total) => told.push(`${done}/${total}`)); await sleep(5);
  assert.equal(s.calls.length, asked + 1);
  const call = s.calls.at(-1);
  assert.deepEqual([call.pass, call.make, call.key, call.patches, call.walls, call.lugs], ['fine', true, 'matrix-make', true, true, undefined]);
  assert.equal(s.preview.making, true); assert.equal(s.makeButton.textContent, 'Cancel'); assert.equal(s.makeButton.disabled, false);
  assert.equal(s.line.dataset.make, 'making:0/4');
  call.progress(1, 4); assert.equal(s.line.dataset.make, 'making:1/4'); assert.deepEqual(told, ['1/4']);
  assert.deepEqual(s.preview.makeState(), { ready: false, why: 'the blocks are being made' });
  call.resolve(found({ made: solids })); const done = await making;
  assert.deepEqual(done.made, solids); assert.equal(done.pieces, 4);
  // (Its answer is not taken as the one on show: nothing on the page changes but the button.)
  assert.equal(s.line.dataset.results, results); assert.equal(s.preview.making, false); assert.equal(s.makeButton.textContent, 'Make blocks');
  // Stopped: the job is given up, and the press ends as cancelled.
  const stopped = s.preview.make(); await sleep(5);
  s.preview.cancelMake();
  await assert.rejects(stopped, error => error.name === 'AbortError');
  assert.equal(s.preview.making, false); assert.equal(s.makeButton.textContent, 'Make blocks');
  // The form edited while they are made: thrown away, as cancelled (they would not be the blocks on show).
  const edited = s.preview.make(); await sleep(5);
  const pending = s.calls.at(-1);
  s.setForm('form4');
  pending.resolve(found({ made: solids }));
  await assert.rejects(edited, error => error.name === 'AbortError' && /changed/.test(error.message));
  // (Found in review.) An edit seen by the preview while they are made: the worker is told to drop them at once (the
  // check of the edit does not wait behind them), and the press ends saying why.
  s.setForm('form3'); s.preview.observe(); await sleep(300);
  s.calls.at(-1).resolve(answer('rough', base)); await sleep(5);
  s.calls.at(-1).resolve(found()); await sleep(5);
  assert.equal(s.preview.makeState().ready, true);
  const dropped = s.preview.make(); await sleep(5);
  const job = s.calls.at(-1);
  s.setForm('form5'); s.preview.observe();
  assert.equal(job.settled, true, 'the job was dropped'); assert.equal(s.preview.making, false);
  await assert.rejects(dropped, error => error.name === 'AbortError' && /changed/.test(error.message));
  // (Found in review.) A word from a press already stopped reaches no one: not the line, not the page.
  await sleep(300); s.calls.at(-1).resolve(answer('rough', base)); await sleep(5); s.calls.at(-1).resolve(found()); await sleep(5);
  const heard = [];
  const first = s.preview.make((done, total) => heard.push(`first ${done}/${total}`)); await sleep(5);
  const firstJob = s.calls.at(-1);
  s.preview.cancelMake(); await assert.rejects(first, error => error.name === 'AbortError');
  const second = s.preview.make((done, total) => heard.push(`second ${done}/${total}`)); await sleep(5);
  firstJob.progress(3, 4);
  assert.deepEqual(heard, []); assert.equal(s.line.dataset.make, 'making:0/4');
  s.calls.at(-1).progress(1, 4);
  assert.deepEqual(heard, ['second 1/4']); assert.equal(s.line.dataset.make, 'making:1/4');
  s.calls.at(-1).resolve(found({ made: solids })); await second;
  assert.equal(s.preview.making, false);
  s.preview.dispose();
});

// The mother mould (docs/matrix-mother.md, step 1): with the Mother tick on beside Wall, its two halves over the
// backs come off first in the exploded view, and the line says their size. The halves themselves are in
// matrix-mother.test.mjs.
test('Mother: asked for with the wall only while ticked; its halves come off first, along the lift and against it, with the backs assembled under them; the line says its size at the mould\'s size; unticked, it goes with nothing asked', async () => {
  const s = setup(); await settled(s);
  const removal = { blocks: [], unresolved: [], order: [0, 1, 2, 3], stuck: [], behind: [], anyOrder: false, sure: true, coarse: false, trapped: 0, reasons: [],
    wall: 25, cell: 1, spacing: 1, samples: 10, lifted: 5, timings: {} };
  const shell = () => ({ positions: new Float32Array(18), colours: new Uint8Array(18), triangles: 2 });
  const half = (tall, buttons) => ({ positions: new Float32Array(27), colours: new Uint8Array(27), kinds: Uint8Array.of(0, 1, 2), triangles: 3, across: [150, 140], turn: 0, tall, depth: 10, buttons });
  // (Step 3: a wall asked with the Mother tick brings the pour opening's spare with the blocks or the backs.)
  const spare = pieces => ({ at: [0, 20, 0], sag: 0, across: 25, tall: 30, widest: 45, collar: 0, hole: 55, carved: true, pieces: [0, 1], shells: Array.from({ length: pieces }, () => null), cut: new Array(pieces).fill(0),
    pockets: new Float32Array(0), apart: 0, unit: 1 });
  const found = (mother, pieces = 4, poured = !!mother) => { const next = answer('fine', base); next.points = 8; next.extent = 20; next.arrangements[0].removal = removal;
    next.patches = Float32Array.from([0, 1, 2, 3, 4, 5, 6, 7].flatMap(i => [i, 0, 0, 0, 0, 1])); next.arrangements[0].body = Uint8Array.from([0, 0, 1, 1, 2, 2, 3, 3]);
    next.arrangements[0].walls = { wall: 25, least: 15, unit: 1, pairs: [], cores: [0, 0, 0, 0], why: Uint8Array.of(0, 0, 0, 0), shells: pieces > 2 ? [shell(), shell(), shell(), shell()] : [shell(), shell()], timings: {},
      ...(pieces > 2 ? { backs: { made: true, lift: 1, buttons: [2, 2, 1, 0], across: 20, deep: 5, wedges: 0 } }
        : { blocks: { made: true, across: [90, 90], tall: [45, 45] }, lugs: { shells: [shell(), shell()], placed: 4, wanted: 4, steep: 0 } }), ...(mother ? { mother } : {}), ...(poured ? { spare: spare(pieces) } : {}) };
    return next; };
  // (Step 2: three keys and eight clamp lugs.)
  const made = { made: true, lift: 1, skin: 5, flange: 20, thick: 10, unit: 1, halves: [half(80, 3), half(70, 2)], doubt: false, timings: {},
    keys: new Float32Array(9), keysWanted: 3, lugs: new Float32Array(64), lugsWanted: 8, lugsSteep: 0, rim: 900 };
  const named = name => s.scene.getObjectByName(name);
  s.setWall(true); s.preview.wallChanged(); await sleep(5);
  s.setExplode(1); s.preview.explodeChanged(); await sleep(5);
  // Unticked: not asked for, and nothing said or drawn of it.
  assert.equal(s.calls.at(-1).mother, undefined);
  s.calls.at(-1).resolve(found(null)); await sleep(5);
  const asked = s.calls.length;
  assert.equal(s.line.dataset.mother, ''); assert.doesNotMatch(s.line.textContent, /Mother/);
  // Ticked: asked for once more, with the wall.
  s.setMother(true); s.preview.wallChanged(); await sleep(5);
  assert.equal(s.calls.length, asked + 1); assert.equal(s.calls.at(-1).mother, true); assert.equal(s.calls.at(-1).walls, true);
  assert.match(s.line.textContent, /Wall: fetching…$/);
  s.calls.at(-1).resolve(found(made)); await sleep(5);
  assert.equal(s.calls.length, asked + 1);
  assert.equal(s.line.dataset.mother, '3,3'); assert.equal(s.line.dataset.motherOffset, '1.000'); assert.equal(s.line.dataset.motherLugs, '3:8');
  assert.match(s.line.textContent, / · Mother: two printed halves lifting off up and down, 5 mm skin, parting flange 20 mm wide; 5 raised buttons into the pieces' hollows; 3 keys between the halves, 8 clamp lugs in opposite pairs; at the model's size \(it is the wet size\) the upper half is 150 × 140 × 80 mm and the lower 150 × 140 × 70 mm: each fits the printer's 300 × 300 × 350 mm · Pour: opening 25 mm across at the top, [^·]*$/);
  // Fully exploded: the upper half up the lift (the scene's y here), the lower down it, each by its depth and a share of the form.
  const clear = 20 * .35;
  assert.ok(Math.abs(named('Matrix mother mould, upper half, exploded').position.y - (10 + clear)) < 1e-6);
  assert.ok(Math.abs(named('Matrix mother mould, lower half, exploded').position.y + (10 + clear)) < 1e-6);
  // Early in the slider: the mother mould has the first of five turns, and every piece is still in place, its back shown under it.
  s.setExplode(.1); s.preview.explodeChanged(); await sleep(5);
  assert.equal(s.line.dataset.motherOffset, '0.500'); assert.equal(s.line.dataset.exploded, '0');
  assert.ok(Math.abs(named('Matrix mother mould, upper half, exploded').position.y - (10 + clear) / 2) < 1e-6);
  assert.equal(named('Matrix piece 1\'s wall, exploded').visible, true);
  assert.equal(s.calls.length, asked + 1);
  // At the mould's size (a fired-size model, 7 percent): larger, and said so.
  s.setScale(1 / .93); s.preview.sizeChanged(); await sleep(5);
  assert.match(s.line.textContent, /at the mould's size \(× 1\.075 for the clay's shrinkage\) the upper half is 161 × 151 × 86 mm/);
  // Unticked: the halves are put away; the backs, laid out with the pour opening's spare (their buttons kept clear of
  // it), are not the wall's alone (pick 30): given up and asked for once more without it. Ticked again, asked with it.
  s.setMother(false); s.preview.wallChanged(); await sleep(5);
  assert.equal(s.line.dataset.mother, ''); assert.equal(named('Matrix mother mould, upper half, exploded'), undefined);
  assert.equal(s.calls.length, asked + 2); assert.equal(s.calls.at(-1).mother, undefined); assert.equal(s.calls.at(-1).walls, true);
  assert.doesNotMatch(s.line.textContent, /Mother/); assert.match(s.line.textContent, /Wall: fetching…$/);
  s.calls.at(-1).resolve(found(null)); await sleep(5);
  assert.equal(s.calls.length, asked + 2); assert.match(s.line.textContent, /Wall: backs for a mother mould/);
  s.setMother(true); s.preview.wallChanged(); await sleep(5);
  assert.equal(s.calls.length, asked + 3); assert.equal(s.calls.at(-1).mother, true);
  s.calls.at(-1).resolve(found(made)); await sleep(5);
  assert.equal(s.line.dataset.mother, '3,3'); assert.ok(named('Matrix mother mould, upper half, exploded'));
  assert.equal(s.calls.length, asked + 3);
  // Backs refused: said at once, with nothing asked, whether the tick comes after the wall or the wall lands after the
  // tick. Two pieces (step 3, pick 29): asked once more, for the pour opening's spare and its check; their mother mould
  // is said to be none with nothing more asked.
  const fresh = async walls => {
    s.setMother(false); s.setWall(false); s.preview.wallChanged(); s.setWall(true); s.preview.wallChanged(); await sleep(5);
    const at = s.calls.length;
    assert.equal(s.calls.at(-1).mother, undefined);
    s.calls.at(-1).resolve(walls); await sleep(5);
    return at;
  };
  let at = await fresh(found(null, 2));
  // (Two blocks' clamp lugs come with the wall, but are drawn only with the Mother tick on: step 2, picks 19 and 20.)
  assert.equal(named('Matrix piece 1\'s clamp lugs, exploded'), undefined); assert.equal(s.line.dataset.motherLugs, '');
  s.setMother(true); s.preview.wallChanged(); await sleep(5);
  assert.equal(s.calls.length, at + 1); assert.equal(s.calls.at(-1).mother, true);
  s.calls.at(-1).resolve(found(null, 2, true)); await sleep(5);
  at = s.calls.length;
  assert.equal(s.line.dataset.mother, 'two'); assert.match(s.line.textContent, / · Mother: none for two pieces \(the blocks clamp on their own; on their parting faces 4 clamp lugs in opposite pairs\) · Pour: opening 25 mm/);
  assert.equal(s.calls.length, at); assert.equal(s.line.dataset.motherLugs, ':4');
  for (const k of [1, 2]) {
    const lugs = named(`Matrix piece ${k}'s clamp lugs, exploded`), wall = named(`Matrix piece ${k}'s wall, exploded`);
    assert.ok(lugs, `no lugs for piece ${k}`); assert.equal(lugs.visible, wall.visible, `${s.line.dataset.explodeOffsets}`); assert.deepEqual(lugs.position.toArray(), wall.position.toArray());
  }
  // Make blocks with the Mother tick on asks for the blocks with their lugs.
  const making = s.preview.make(); await sleep(5);
  assert.equal(s.calls.at(-1).make, true); assert.equal(s.calls.at(-1).lugs, true); assert.equal(s.calls.at(-1).spare, true);
  // (Two blocks have no mother mould: no halves asked for with them, step 5.)
  assert.equal(s.calls.at(-1).mother, undefined); assert.equal(s.calls.at(-1).motherScale, undefined);
  s.preview.cancelMake(); await assert.rejects(making, error => error.name === 'AbortError');
  // (After review.) Whether they are made with their lugs is fixed at the press: unticked meanwhile, what lands is not
  // the blocks on show, and is refused, saying why.
  const changing = s.preview.make(); await sleep(5);
  const pressed = s.calls.at(-1), landed = found(null, 2, true);
  assert.equal(pressed.lugs, true);
  s.setMother(false); s.preview.wallChanged(); await sleep(5);
  assert.equal(s.calls.at(-1), pressed, 'nothing new asked');
  landed.made = { kind: 'blocks', solids: [], step: 1, detail: 'normal', timings: {} };
  pressed.resolve(landed);
  await assert.rejects(changing, error => /the Mother tick changed while the blocks were made, so they are with their clamp lugs and the pour opening's spare, unlike the blocks on show/.test(error.message));
  s.setMother(true); s.preview.wallChanged(); await sleep(5);
  // Unticked: the lugs are put away, nothing asked.
  s.setMother(false); s.preview.wallChanged(); await sleep(5);
  assert.equal(named('Matrix piece 1\'s clamp lugs, exploded'), undefined); assert.equal(s.line.dataset.motherLugs, '');
  s.setMother(true); s.preview.wallChanged(); await sleep(5);
  at = s.calls.length;
  const refused = found(null); refused.arrangements[0].walls.backs = { made: false, why: 1, across: 900 };
  at = await fresh(refused);
  s.setMother(true); s.preview.wallChanged(); await sleep(5);
  assert.equal(s.line.dataset.mother, 'backs'); assert.match(s.line.textContent, / · Mother: none without backs$/); assert.equal(s.calls.length, at);
  // Ticked while a check runs that was asked without it: when that lands, asked once more, with it; for two pieces too,
  // for the spare (step 3).
  s.setMother(false); s.setWall(false); s.preview.wallChanged(); s.setWall(true); s.preview.wallChanged(); await sleep(5);
  at = s.calls.length;
  s.setMother(true); s.preview.wallChanged(); await sleep(5);
  assert.equal(s.calls.length, at);
  s.calls.at(-1).resolve(found(null)); await sleep(5);
  assert.equal(s.calls.length, at + 1); assert.equal(s.calls.at(-1).mother, true);
  s.calls.at(-1).resolve(found(made)); await sleep(5);
  assert.equal(s.line.dataset.mother, '3,3');
  s.setMother(false); s.setWall(false); s.preview.wallChanged(); s.setWall(true); s.preview.wallChanged(); await sleep(5);
  at = s.calls.length;
  s.setMother(true); s.preview.wallChanged(); await sleep(5);
  s.calls.at(-1).resolve(found(null, 2)); await sleep(5);
  assert.equal(s.calls.length, at + 1); assert.equal(s.calls.at(-1).mother, true);
  s.calls.at(-1).resolve(found(null, 2, true)); await sleep(5);
  assert.equal(s.calls.length, at + 1); assert.equal(s.line.dataset.mother, 'two'); assert.match(s.line.textContent, / · Pour: /);
  s.preview.dispose();
});

// The mother mould as it will print (docs/matrix-mother.md, step 4): a half too large for the printer is split into
// sections on the worker at the mould's size it was asked at (pick 17), so a change of Stats' size basis asks for it
// again at the new size. The halves themselves are in matrix-mother.test.mjs.
test('Mother, step 4: asked at the mould\'s size Stats gives; the line says how each half prints; a change of size basis asks for the halves again at the new size, and a change back to the size they were made at asks nothing', async () => {
  const s = setup(); await settled(s);
  const removal = { blocks: [], unresolved: [], order: [0, 1, 2, 3], stuck: [], behind: [], anyOrder: false, sure: true, coarse: false, trapped: 0, reasons: [],
    wall: 25, cell: 1, spacing: 1, samples: 10, lifted: 5, timings: {} };
  const shell = () => ({ positions: new Float32Array(18), colours: new Uint8Array(18), triangles: 2 });
  const turns = (L, W) => { const out = new Float32Array(60); for (let q = 0; q < 30; q++) { const r = q * 3 * Math.PI / 180, a = L * Math.cos(r) + W * Math.sin(r), b = L * Math.sin(r) + W * Math.cos(r); out[q * 2] = Math.max(a, b); out[q * 2 + 1] = Math.min(a, b); } return out; };
  const half = (sections, buttons) => ({ positions: new Float32Array(27), colours: new Uint8Array(27), kinds: Uint8Array.of(0, 1, 10), triangles: 3, across: [310, 290], turn: 0, turns: turns(310, 290), tall: 80, depth: 10, buttons,
    print: { sections: sections.map(([L, W]) => ({ turns: turns(L, W), across: [L, W], tall: 80, triangles: 3 / sections.length })), cuts: sections.length - 1, clamps: 2 * (sections.length - 1), split: true,
      faults: [0, 1, 2, 3].map(() => ({ kind: 'overhang', reach: 25, tab: true })), openings: 12, open: .3, foot: 900 } });
  const mother = scale => ({ made: true, lift: 1, skin: 5, flange: 20, thick: 10, unit: 1, scale, halves: [half([[160, 290], [160, 290]], 3), half([[160, 290], [160, 290]], 2)], doubt: false, timings: {},
    keys: new Float32Array(9), keysWanted: 3, lugs: new Float32Array(32), lugsWanted: 4, lugsSteep: 0, rim: 900, hole: null });
  const found = made => { const next = answer('fine', base); next.points = 8; next.extent = 20; next.arrangements[0].removal = removal;
    next.patches = Float32Array.from([0, 1, 2, 3, 4, 5, 6, 7].flatMap(i => [i, 0, 0, 0, 0, 1])); next.arrangements[0].body = Uint8Array.from([0, 0, 1, 1, 2, 2, 3, 3]);
    next.arrangements[0].walls = { wall: 25, least: 15, unit: 1, pairs: [], cores: [0, 0, 0, 0], why: Uint8Array.of(0, 0, 0, 0), shells: [shell(), shell(), shell(), shell()], timings: {},
      backs: { made: true, lift: 1, buttons: [2, 2, 1, 0], across: 20, deep: 5, wedges: 0 }, ...(made ? { mother: made } : {}),
      spare: { at: [0, 20, 0], sag: 0, across: 25, tall: 30, widest: 45, collar: 0, hole: 55, carved: true, pieces: [0, 1], shells: [null, null, null, null], cut: [0, 0, 0, 0], pockets: new Float32Array(0), apart: 0, unit: 1 } };
    return next; };
  s.setWall(true); s.preview.wallChanged(); await sleep(5);
  s.setExplode(1); s.preview.explodeChanged(); await sleep(5);
  s.calls.at(-1).resolve(found(null)); await sleep(5);
  // Ticked, with the model sized wet: asked at its own size.
  s.setMother(true); s.preview.wallChanged(); await sleep(5);
  assert.equal(s.calls.at(-1).mother, true); assert.equal(s.calls.at(-1).motherScale, 1);
  s.calls.at(-1).resolve(found(mother(1))); await sleep(5);
  const asked = s.calls.length;
  assert.equal(s.line.dataset.mother, '3,3');
  assert.match(s.line.textContent, / · Mother: two printed halves lifting off up and down, an open grid of ribs 6 mm wide and 12 mm deep with 24 openings \(a solid 5 mm skin round the flange and the buttons\), parting flange 20 mm wide, chamfered under; 5 raised buttons into the pieces' hollows; 3 keys between the halves, 4 clamp lugs in opposite pairs; printed cavity up on a flat foot, at the model's size \(it is the wet size\) the upper half is 310 × 290 × 80 mm \(in 2 sections cut along the lift, the largest 290 × 160 × 80 mm, clamped along the cut at 2 places\) and the lower 310 × 290 × 80 mm \(in 2 sections cut along the lift, the largest 290 × 160 × 80 mm, clamped along the cut at 2 places\): each section fits the printer's 300 × 300 × 350 mm; each prints without support but for its clamp lugs' tabs \(4 on each half: a little support under each\)/);
  // Sized as fired: the halves were split for another size, so asked for again, at the mould's size.
  s.setScale(1 / .93); s.preview.sizeChanged(); await sleep(5);
  assert.equal(s.calls.length, asked + 1); assert.equal(s.calls.at(-1).mother, true); assert.ok(Math.abs(s.calls.at(-1).motherScale - 1 / .93) < 1e-12);
  s.calls.at(-1).resolve(found(mother(1 / .93))); await sleep(5);
  assert.match(s.line.textContent, /at the mould's size \(× 1\.075 for the clay's shrinkage\) the upper half is 333 × 312 × 86 mm \(in 2 sections/);
  // The same size again asks nothing.
  s.preview.sizeChanged(); await sleep(5);
  assert.equal(s.calls.length, asked + 1);
  // (After review.) A check asked at one size that lands after the size basis changed is asked for once more, at the
  // new size, and only once.
  s.setScale(1); s.preview.sizeChanged(); await sleep(5);
  assert.equal(s.calls.length, asked + 2); assert.equal(s.calls.at(-1).motherScale, 1);
  const running = s.calls.at(-1);
  s.setScale(1 / .93); s.preview.sizeChanged(); await sleep(5);
  assert.equal(s.calls.length, asked + 2, 'nothing more asked while it runs');
  running.resolve(found(mother(1))); await sleep(5);
  assert.equal(s.calls.length, asked + 3); assert.ok(Math.abs(s.calls.at(-1).motherScale - 1 / .93) < 1e-12);
  s.calls.at(-1).resolve(found(mother(1 / .93))); await sleep(5);
  assert.equal(s.calls.length, asked + 3);
  // A mother mould in one piece a half that lies on the bed at either size is not asked for again.
  s.setMother(false); s.preview.wallChanged(); s.setWall(false); s.preview.wallChanged(); s.setWall(true); s.preview.wallChanged(); await sleep(5);
  s.calls.at(-1).resolve(found(null)); await sleep(5);
  s.setMother(true); s.preview.wallChanged(); await sleep(5);
  const whole = { ...mother(1 / .93), halves: [half([[200, 150]], 3), half([[200, 150]], 2)] };
  s.calls.at(-1).resolve(found(whole)); await sleep(5);
  const at = s.calls.length;
  s.setScale(1); s.preview.sizeChanged(); await sleep(5);
  assert.equal(s.calls.length, at, 'nothing asked for halves that fit either way');
  // With the Mother tick off, a change of size asks nothing.
  s.setMother(false); s.preview.wallChanged(); await sleep(5);
  const off = s.calls.length;
  s.setScale(1 / .93); s.preview.sizeChanged(); await sleep(5);
  assert.equal(s.calls.length, off);
  s.preview.dispose();
});

// The pour opening's spare (docs/matrix-mother.md, step 3, pick 29): asked with the Mother tick, carved into the
// blocks or the backs; kept with the wall when the tick goes, drawn and said only while it is on; without it the shells
// are drawn whole, as before. The spare itself is in matrix-spare.test.mjs.
test('Pour: a wall that has the spare draws it with its pieces and says it only with the Mother tick on; the shells drawn carved then, whole without it; nothing asked either way', async () => {
  const s = setup(); await settled(s);
  const removal = { blocks: [], unresolved: [], order: [0, 1], stuck: [], behind: [], anyOrder: true, sure: true, coarse: false, trapped: 0, reasons: [],
    wall: 25, cell: 1, spacing: 1, samples: 10, lifted: 5, timings: {} };
  const shell = triangles => ({ positions: new Float32Array(triangles * 9), colours: new Uint8Array(triangles * 9), triangles });
  const spare = { at: [0, 20, 0], sag: 4, across: 25, tall: 30, widest: 45, collar: 3, hole: 55, carved: true, pieces: [0, 1], shells: [shell(5), shell(7)], cut: [3, 1],
    pockets: Float32Array.of(1, 2, 3, 7), apart: 0, unit: 1 };
  const found = () => { const next = answer('fine', base); next.points = 8; next.extent = 20; next.arrangements[0].removal = removal;
    next.patches = Float32Array.from([0, 1, 2, 3, 4, 5, 6, 7].flatMap(i => [i, 0, 0, 0, 0, 1])); next.arrangements[0].body = Uint8Array.from([0, 0, 0, 0, 1, 1, 1, 1]);
    next.arrangements[0].walls = { wall: 25, least: 15, unit: 1, pairs: [], cores: [0, 0], why: Uint8Array.of(0, 0), shells: [shell(10), shell(10)], timings: {},
      blocks: { made: true, across: [90, 90], tall: [45, 45] }, lugs: { shells: [shell(2), shell(2)], placed: 4, wanted: 4, steep: 0 }, spare };
    return next; };
  const named = name => s.scene.getObjectByName(name);
  s.setWall(true); s.preview.wallChanged(); await sleep(5);
  s.setExplode(1); s.preview.explodeChanged(); await sleep(5);
  s.calls.at(-1).resolve(found()); await sleep(5);
  const asked = s.calls.length;
  // Without the tick: no share drawn, the shells whole, and nothing said of it.
  for (const k of [1, 2]) {
    assert.equal(named(`Matrix piece ${k}'s share of the spare, exploded`), undefined);
    assert.equal(named(`Matrix piece ${k}'s wall, exploded`).geometry.drawRange.count, 30);
  }
  assert.equal(s.line.dataset.spare, ''); assert.doesNotMatch(s.line.textContent, /Pour/);
  // Ticked: each piece's share drawn with its shell, moving with it; the shells drawn carved; the words; nothing asked.
  s.setMother(true); s.preview.wallChanged(); await sleep(5);
  assert.equal(s.calls.length, asked);
  [[1, 7], [2, 9]].forEach(([k, kept]) => {
    const share = named(`Matrix piece ${k}'s share of the spare, exploded`), wall = named(`Matrix piece ${k}'s wall, exploded`);
    assert.ok(share, `no share for piece ${k}`); assert.equal(share.visible, wall.visible); assert.deepEqual(share.position.toArray(), wall.position.toArray());
    assert.equal(wall.geometry.drawRange.count, kept * 3);
  });
  assert.equal(s.line.dataset.spare, '1,2:12:1');
  assert.match(s.line.textContent, / · Mother: none for two pieces \(the blocks clamp on their own; on their parting faces 4 clamp lugs in opposite pairs\) · Pour: opening 25 mm across at the top, spare 30 mm tall widening to 45 mm, carved into pieces 1 and 2; the form's top is narrower than the opening: the cast loses 4 mm of it to the spare; air would be caught at a high point \((near .+, )?7 mm deep\), and slip held there when it drains$/);
  // Unticked: the shares go, the shells are whole again, nothing asked.
  s.setMother(false); s.preview.wallChanged(); await sleep(5);
  assert.equal(named('Matrix piece 1\'s share of the spare, exploded'), undefined); assert.equal(named('Matrix piece 1\'s wall, exploded').geometry.drawRange.count, 30);
  assert.equal(s.line.dataset.spare, ''); assert.doesNotMatch(s.line.textContent, /Pour/);
  assert.equal(s.calls.length, asked);
  s.preview.dispose();
});

// (Step 3, after review.) Make blocks on backs with the Mother tick carves the pour opening's spare in as well (the
// lugs stay the two blocks' own), and a tick changed while they are made is caught for backs too.
test('Make blocks on backs with the Mother tick: asks for the spare (not the lugs); unticked meanwhile, what lands is refused and says why', async () => {
  const s = setup(); await settled(s);
  const removal = { blocks: [], unresolved: [], order: [0, 1, 2, 3], stuck: [], behind: [], anyOrder: true, sure: true, coarse: false, trapped: 0, reasons: [],
    wall: 25, cell: 1, spacing: 1, samples: 10, lifted: 5, timings: {} };
  const shell = () => ({ positions: new Float32Array(18), colours: new Uint8Array(18), triangles: 2 });
  const half = () => ({ positions: new Float32Array(27), colours: new Uint8Array(27), kinds: Uint8Array.of(0, 1, 2), triangles: 3, across: [150, 140], turn: 0, tall: 50, depth: 10, buttons: 2 });
  const mother = { made: true, lift: 1, skin: 5, flange: 20, thick: 10, unit: 1, halves: [half(), half()], doubt: false, timings: {}, keys: new Float32Array(9), keysWanted: 3, lugs: new Float32Array(32), lugsWanted: 4, lugsSteep: 0, lugsGap: 0, rim: 400,
    hole: { across: 55, split: false }, bare: [3] };
  const found = made => { const next = answer('fine', base); next.points = 8; next.extent = 20; next.arrangements[0].removal = removal;
    next.patches = Float32Array.from([0, 1, 2, 3, 4, 5, 6, 7].flatMap(i => [i, 0, 0, 0, 0, 1])); next.arrangements[0].body = Uint8Array.from([0, 0, 1, 1, 2, 2, 3, 3]);
    next.arrangements[0].walls = { wall: 25, least: 15, unit: 1, pairs: [], cores: [0, 0, 0, 0], why: Uint8Array.of(0, 0, 0, 0), shells: [shell(), shell(), shell(), shell()], timings: {},
      backs: { made: true, lift: 1, buttons: [2, 2, 1, 0], across: 20, deep: 5, wedges: 0 }, removal, mother,
      spare: { at: [0, 20, 0], sag: 0, across: 25, tall: 30, widest: 45, collar: 0, hole: 55, carved: true, pieces: [0, 1], shells: [null, null, null, null], cut: [0, 0, 0, 0], pockets: new Float32Array(0), apart: 0, unit: 1 } };
    if (made) next.made = made;
    return next; };
  // (The wall as asked without the Mother tick: neither the spare nor the halves.)
  const plain = () => { const next = found(), { mother: _mother, spare: _spare, ...walls } = next.arrangements[0].walls; next.arrangements[0].walls = walls; return next; };
  s.setWall(true); s.setMother(true); s.preview.wallChanged(); await sleep(5);
  s.setExplode(1); s.preview.explodeChanged(); await sleep(5);
  assert.equal(s.calls.at(-1).mother, true);
  s.calls.at(-1).resolve(found()); await sleep(5);
  // (A piece with no button: the Mother part says the halves still close round its back.)
  assert.match(s.line.textContent, /; no button on piece 4 \(the halves still close round its back and hold it, but nothing keeps it from shifting along it\); /);
  assert.equal(s.preview.makeState().kind, 'backs');
  assert.match(s.makeButton.attributes.title ?? s.makeButton.title, /piece with its back \(and its share of the pour opening's spare, as Mother shows it\)/);
  const making = s.preview.make(); await sleep(5);
  const pressed = s.calls.at(-1);
  assert.equal(pressed.make, true); assert.equal(pressed.spare, true); assert.equal(pressed.lugs, undefined);
  // (Step 5: the mother mould's halves asked for with them, cut for the printer at the mould's size Stats gives now.)
  assert.equal(pressed.mother, true); assert.equal(pressed.motherScale, 1);
  // (Unticked, the backs on show are asked for once more without it, as the wall's alone: the press goes on meanwhile.)
  s.setMother(false); s.preview.wallChanged(); await sleep(5);
  assert.notEqual(s.calls.at(-1), pressed); assert.equal(s.calls.at(-1).mother, undefined); assert.equal(pressed.settled, undefined, 'the press goes on');
  const unticked = s.calls.at(-1);
  pressed.resolve(found({ kind: 'backs', solids: [], step: 1, detail: 'normal', timings: {} }));
  await assert.rejects(making, error => /the Mother tick changed while the blocks were made, so they are with the pour opening's spare and the mother mould's halves, unlike the pieces on show: press again/.test(error.message));
  unticked.resolve(plain()); await sleep(5);
  // (Step 5.) Stats' size basis changed while they were made: the halves were cut for the printer at the other size,
  // so what lands is refused; at the same size, it is taken, with the size it was asked at.
  s.setMother(true); s.preview.wallChanged(); await sleep(5);
  assert.equal(s.calls.at(-1).mother, true);
  s.calls.at(-1).resolve(found()); await sleep(5);
  assert.equal(s.preview.makeState().ready, true);
  assert.match(s.makeButton.attributes.title ?? s.makeButton.title, /piece with its back \(and its share of the pour opening's spare, as Mother shows it\), and each half of the mother mould \(each section of it\), a solid of its own in the Scene list/);
  // (After review: refused only where the halves would be cut otherwise at the new size, in sections or off the bed;
  // a half in one section that still fits, or no halves at all, is taken, at the press's size: pick 51.)
  const kept5 = { sections: [], doubt: false, unit: 1, scale: 1, lift: 1, timings: {} };
  const cutInto = (count, made) => { const next = found(made), sections = Array.from({ length: count }, () => ({ turns: Float32Array.of(150, 140), across: [150, 140], tall: 50, triangles: 1 }));
    next.arrangements[0].walls.mother = { ...mother, scale: 1, halves: [{ ...half(), print: { sections, cuts: count - 1, clamps: 0, split: true, faults: [], openings: 0, open: 0, foot: 0 } }, half()] };
    return next; };
  const resized = s.preview.make(); await sleep(5);
  const sized = s.calls.at(-1);
  assert.equal(sized.mother, true); assert.equal(sized.motherScale, 1);
  s.setScale(1 / .93);
  sized.resolve(cutInto(2, { kind: 'backs', solids: [], step: 1, detail: 'normal', timings: {}, mother: kept5 }));
  await assert.rejects(resized, error => /Stats' size basis changed while the blocks were made, so the mother mould's halves were cut for the printer at the other size: press again/.test(error.message));
  await sleep(5);
  // In one section that still lies on the bed at the new size: taken, at the press's size, with what it was cut from.
  s.setScale(1);
  const whole = s.preview.make(); await sleep(5);
  assert.equal(s.calls.at(-1).motherScale, 1);
  s.setScale(1 / .93);
  s.calls.at(-1).resolve(cutInto(1, { kind: 'backs', solids: [], step: 1, detail: 'normal', timings: {}, mother: kept5 }));
  const taken = await whole;
  assert.equal(taken.scale, 1); assert.ok(taken.cut?.made);
  // While it waits to be added: the size basis as it is now cuts nothing otherwise; unticking Mother, or halves in
  // sections at another size, is said in words. A set without halves (no cut) never is.
  assert.equal(s.preview.halvesStale(taken.cut, 1), '');
  assert.equal(s.preview.halvesStale(cutInto(2).arrangements[0].walls.mother, 1), 'Stats\' size basis changed');
  assert.equal(s.preview.halvesStale(null, 1), '');
  // No halves made (none): taken, nothing to cut.
  const kept = s.preview.make(); await sleep(5);
  assert.equal(s.calls.at(-1).motherScale, 1 / .93);
  s.setScale(1);
  s.calls.at(-1).resolve(found({ kind: 'backs', solids: [], step: 1, detail: 'normal', timings: {}, mother: { none: 'there are no backs for it' } }));
  const landed = await kept;
  assert.equal(landed.scale, 1 / .93); assert.deepEqual(landed.made.mother, { none: 'there are no backs for it' }); assert.equal(landed.cut, null);
  s.setMother(false);
  assert.equal(s.preview.halvesStale(taken.cut, 1), 'the Mother tick was unticked');
  s.setMother(true);
  // Unticked from the start: no spare asked, and no halves. (The backs laid out for the tick are asked for again
  // without it first, and Make blocks waits for them.)
  s.setMother(false); s.preview.wallChanged(); await sleep(5);
  assert.deepEqual(s.preview.makeState(), { ready: false, why: 'it waits for the fine check' });
  s.calls.at(-1).resolve(plain()); await sleep(5);
  const bare = s.preview.make(); await sleep(5);
  assert.equal(s.calls.at(-1).spare, undefined); assert.equal(s.calls.at(-1).mother, undefined); assert.equal(s.calls.at(-1).motherScale, undefined);
  s.preview.cancelMake(); await assert.rejects(bare, error => error.name === 'AbortError');
  s.preview.dispose();
});

// (Found in review.) A shape deleted that held a pull of the user's takes the pull with it, and the pulls after it move
// down one: the answers, the piece singled out and the arrows are numbered the new way, as after a merge.
test('a shape deleted that holds a pull: the pulls after it move down, and the piece singled out stays the one it was; so through an undo and a redo of the deletion', async () => {
  const s = setup();
  const identity = new THREE.Matrix4().toArray(), C = [0, 6, 0], SIDE = [1, 0, 0], FRONT = [0, 0, 1];
  s.setShape(identity);
  // Three pulls of the user's, the first held to the shape.
  const three = { pieces: [{ direction: UP, anchor: A, hold: { on: 'ball', at: identity } }, { direction: SIDE, anchor: B }, { direction: FRONT, anchor: C }] };
  s.setPins(three); s.preview.pinsChanged(true);
  const all = [base[0], base[1], [2, A, UP], [3, B, SIDE], [4, C, FRONT]], after = [base[0], base[1], [-1, A, UP], [2, B, SIDE], [3, C, FRONT]];
  const answers = async pieces => { for (let n = 0; n < 6 && !s.calls.at(-1).settled; n++) { const call = s.calls.at(-1); call.resolve(answer(call.pass, pieces)); await sleep(5); } };
  s.preview.setEnabled(true); s.preview.observe(); await sleep(5);
  await answers(all);
  // The second of them singled out.
  s.chips[3].click();
  assert.equal(s.line.dataset.solo, '3');
  // The shape deleted: its pull goes, the others are 2 and 3 now; on screen at once, the left piece Matrix's own.
  s.setShape(null); s.setForm('form2'); s.preview.observe();
  assert.deepEqual(s.pins().pieces.map(pin => pin.anchor), [B, C]);
  assert.deepEqual(summary(s), [[0, 0], [1, 1], [-1, 2], [2, 3], [3, 4]]);
  assert.equal(s.line.dataset.solo, '3');
  // The answer that knows: the same piece singled out, not the one after it.
  await sleep(300); await answers(after);
  assert.equal(s.line.dataset.solo, '3');
  assert.deepEqual(summary(s), [[0, 0], [1, 1], [-1, 2], [2, 3], [3, 4]]);
  // Undo of the deletion (the shape and the pins back together): the pull is back, and the piece is still the one.
  s.setShape(identity); s.setPins(three); s.preview.pinsChanged();
  assert.equal(s.line.dataset.solo, '3');
  s.setForm('form1'); s.preview.observe(); await sleep(300); await answers(all);
  assert.equal(s.line.dataset.solo, '3');
  // Redo (the pins of before the deletion come back with the shape gone, and are carried at the next frame): the same.
  s.setShape(null); s.setPins(three); s.preview.pinsChanged(); s.setForm('form2'); s.preview.observe();
  assert.deepEqual(s.pins().pieces.map(pin => pin.anchor), [B, C]);
  await sleep(300); await answers(after);
  assert.equal(s.line.dataset.solo, '3');
  s.preview.dispose();
});

// The wall's fixtures for the tests below: four pieces with their backs (`buttons`, each piece's), or two blocks; with
// the pour opening's spare where asked with the Mother tick.
const wallRemoval = { blocks: [], unresolved: [], order: [0, 1, 2, 3], stuck: [], behind: [], anyOrder: true, sure: true, coarse: false, trapped: 0, reasons: [],
  wall: 25, cell: 1, spacing: 1, samples: 10, lifted: 5, timings: {} };
const wallShell = () => ({ positions: new Float32Array(18), colours: new Uint8Array(18), triangles: 2 });
const wallSpare = pieces => ({ at: [0, 20, 0], sag: 0, across: 25, tall: 30, widest: 45, collar: 0, hole: 55, carved: true, pieces: [0, 1], shells: new Array(pieces).fill(null), cut: new Array(pieces).fill(0),
  pockets: new Float32Array(0), apart: 0, unit: 1 });
function walled({ pieces = 4, spare = false, buttons = [2, 2, 1, 0], made } = {}) {
  const next = answer('fine', base); next.points = 8; next.extent = 20; next.arrangements[0].removal = wallRemoval;
  next.patches = Float32Array.from([0, 1, 2, 3, 4, 5, 6, 7].flatMap(i => [i, 0, 0, 0, 0, 1])); next.arrangements[0].body = Uint8Array.from(pieces > 2 ? [0, 0, 1, 1, 2, 2, 3, 3] : [0, 0, 0, 0, 1, 1, 1, 1]);
  next.arrangements[0].walls = { wall: 25, least: 15, unit: 1, pairs: [], cores: new Array(pieces).fill(0), why: new Uint8Array(pieces), shells: Array.from({ length: pieces }, wallShell), timings: {},
    ...(pieces > 2 ? { backs: { made: true, lift: 1, buttons, across: 20, deep: 5, wedges: 0 } }
      : { blocks: { made: true, across: [90, 90], tall: [45, 45] }, lugs: { shells: [wallShell(), wallShell()], placed: 4, wanted: 4, steep: 0 } }),
    ...(spare ? { spare: wallSpare(pieces) } : {}) };
  if (made) next.made = made;
  return next;
}

// (Found in review.) With the Mother tick the backs' buttons keep clear of the pour opening (none near it); unticked,
// the buttons are the wall's alone (pick 30 of docs/matrix-mother.md), and Make blocks makes them so: the backs laid out
// for the tick are not left on show.
test('Mother unticked: backs laid out with the pour opening are asked for again as the wall\'s alone, and Make blocks waits for them; one landing after the tick went is asked again; two blocks are kept as they are', async () => {
  const s = setup(); await settled(s);
  s.setWall(true); s.setMother(true); s.preview.wallChanged(); await sleep(5);
  s.setExplode(1); s.preview.explodeChanged(); await sleep(5);
  assert.equal(s.calls.at(-1).mother, true);
  // (With the tick, piece 1's buttons kept clear of the opening: none on it.)
  s.calls.at(-1).resolve(walled({ spare: true, buttons: [0, 2, 1, 1] })); await sleep(5);
  assert.equal(s.line.dataset.wallBacks, '1:0,2,1,1'); assert.equal(s.preview.makeState().ready, true);
  const asked = s.calls.length;
  // Unticked: those backs go, the wall is fetched once more without the tick, and Make blocks waits for it.
  s.setMother(false); s.preview.wallChanged(); await sleep(5);
  assert.equal(s.calls.length, asked + 1); assert.deepEqual([s.calls.at(-1).walls, s.calls.at(-1).mother], [true, undefined]);
  assert.equal(s.line.dataset.wallBacks, ''); assert.match(s.line.textContent, /Wall: fetching…$/);
  assert.equal(s.preview.makeState().ready, false);
  s.calls.at(-1).resolve(walled({ buttons: [2, 2, 1, 1] })); await sleep(5);
  assert.equal(s.line.dataset.wallBacks, '1:2,2,1,1'); assert.match(s.line.textContent, /two on pieces 1 and 2/);
  assert.equal(s.preview.makeState().ready, true); assert.equal(s.calls.length, asked + 1);
  // Unticked while a check asked with the tick runs: what it brings is asked for once more without it, and only once.
  s.setMother(true); s.preview.wallChanged(); await sleep(5);
  assert.equal(s.calls.length, asked + 2); assert.equal(s.calls.at(-1).mother, true);
  s.setMother(false); s.preview.wallChanged(); await sleep(5);
  assert.equal(s.calls.length, asked + 2);
  s.calls.at(-1).resolve(walled({ spare: true, buttons: [0, 2, 1, 1] })); await sleep(5);
  assert.equal(s.calls.length, asked + 3); assert.equal(s.calls.at(-1).mother, undefined);
  assert.equal(s.preview.makeState().ready, false);
  s.calls.at(-1).resolve(walled({ buttons: [2, 2, 1, 1] })); await sleep(5);
  assert.equal(s.calls.length, asked + 3); assert.equal(s.line.dataset.wallBacks, '1:2,2,1,1');
  // Two blocks: the same blocks either way (their lugs and spare only drawn with the tick), so nothing is asked.
  s.setMother(true); s.preview.wallChanged(); await sleep(5);
  s.setForm('form3'); s.preview.observe(); await sleep(300);
  s.calls.at(-1).resolve(answer('rough', base)); await sleep(5);
  assert.equal(s.calls.at(-1).mother, true);
  s.calls.at(-1).resolve(walled({ pieces: 2, spare: true })); await sleep(5);
  assert.equal(s.line.dataset.wallBlocks, 'made'); assert.equal(s.line.dataset.motherLugs, ':4');
  const blocks = s.calls.length;
  s.setMother(false); s.preview.wallChanged(); await sleep(5);
  assert.equal(s.calls.length, blocks); assert.equal(s.line.dataset.wallBlocks, 'made'); assert.equal(s.line.dataset.motherLugs, '');
  assert.equal(s.preview.makeState().ready, true);
  s.preview.dispose();
});

// (Found in review.) Make blocks makes the set on show at the press; what lands, or waits to be added, after the pieces
// slider, the buttons' or the joggle's sizes, or the Wall or Mother tick changed is not that set, and is refused with why.
test('Make blocks: a set made before the pieces, the buttons\' or joggle\'s sizes, or the Wall or Mother tick changed is refused, saying why; Cancel stays while Wall is unticked', async () => {
  const s = setup(); await settled(s);
  s.setWall(true); s.preview.wallChanged(); await sleep(5);
  s.setExplode(1); s.preview.explodeChanged(); await sleep(5);
  // (Up to 3 pieces shows another arrangement, of three pieces; up to 5 the same one as now.)
  const twoWays = opts => { const next = walled(opts), one = next.arrangements[0];
    next.arrangements.push({ ...one, pieces: 3, pulls: one.pulls.slice(0, 9), roles: one.roles.slice(0, 3), centres: one.centres.slice(0, 9), walls: undefined, removal: undefined, body: undefined });
    next.byBudget[2] = next.byBudget[3] = 1; return next; };
  s.calls.at(-1).resolve(twoWays()); await sleep(5);
  const solids = { kind: 'backs', solids: [], step: 1, detail: 'normal', timings: {} };
  const ready = async () => { if (!s.preview.makeState().ready) { s.calls.at(-1).resolve(twoWays()); await sleep(5); } assert.equal(s.preview.makeState().ready, true, JSON.stringify(s.preview.makeState())); };
  const press = async () => { await ready(); const making = s.preview.make(); await sleep(5); return { making, job: s.calls.at(-1) }; };
  // Nothing changed: taken, with what it was made as; and while nothing changes, nothing is said against it.
  let { making, job } = await press();
  assert.equal(job.make, true);
  job.resolve(twoWays({ made: solids }));
  const kept = await making;
  assert.equal(s.preview.madeUnlike(kept.as), '');
  // A move of the slider that shows the same pieces is no change; one that shows others is.
  s.setSlider(5); await sleep(5);
  assert.equal(s.preview.madeUnlike(kept.as), '');
  ({ making, job } = await press());
  s.setSlider(3); await sleep(5);
  job.resolve(twoWays({ made: solids }));
  await assert.rejects(making, error => error.name === 'AbortError' && error.message === 'the pieces changed while the blocks were made');
  s.setSlider(5); await sleep(800);
  // The buttons' sizes changed meanwhile (the backs on show are fetched again at the new size).
  ({ making, job } = await press());
  s.setButtons({ across: 30, deep: 5 }); s.preview.buttonsChanged(); await sleep(5);
  assert.equal(job.settled, undefined, 'the press goes on');
  job.resolve(twoWays({ made: solids }));
  await assert.rejects(making, error => error.name === 'AbortError' && error.message === 'the buttons\' sizes changed while the blocks were made');
  // The joggle's sizes changed meanwhile.
  ({ making, job } = await press());
  s.setJoggle({ land: 4, pitch: 30, height: 2, relief: .2 }); s.preview.joggleChanged(); await sleep(5);
  job.resolve(twoWays({ made: solids }));
  await assert.rejects(making, error => error.name === 'AbortError' && error.message === 'the joggle\'s sizes changed while the blocks were made');
  // The Wall tick unticked meanwhile: the button stays, reading Cancel, until the press ends; what lands is refused.
  ({ making, job } = await press());
  s.setWall(false); s.preview.wallChanged(); await sleep(5);
  assert.equal(s.makeButton.hidden, false); assert.equal(s.makeButton.textContent, 'Cancel'); assert.equal(s.makeButton.disabled, false);
  job.resolve(twoWays({ made: solids }));
  await assert.rejects(making, error => error.name === 'AbortError' && error.message === 'the Wall tick changed while the blocks were made');
  assert.equal(s.makeButton.hidden, true);
  // And unticked, then Cancel pressed: stopped, and the button goes.
  s.setWall(true); s.preview.wallChanged(); await sleep(5);
  ({ making, job } = await press());
  s.setWall(false); s.preview.wallChanged(); await sleep(5);
  assert.equal(s.makeButton.textContent, 'Cancel'); s.preview.cancelMake();
  await assert.rejects(making, error => error.name === 'AbortError');
  assert.equal(s.makeButton.hidden, true);
  // While a set made waits to be added: each change said in words.
  s.setWall(true); s.preview.wallChanged(); await sleep(5);
  ({ making, job } = await press());
  job.resolve(twoWays({ made: solids }));
  const waiting = await making;
  s.setSlider(3); assert.equal(s.preview.madeUnlike(waiting.as), 'the pieces changed'); s.setSlider(5);
  s.setButtons({ across: 20, deep: 5 }); assert.equal(s.preview.madeUnlike(waiting.as), 'the buttons\' sizes changed'); s.setButtons({ across: 30, deep: 5 });
  s.setJoggle({ land: 4, pitch: 30, height: 3, relief: .2 }); assert.equal(s.preview.madeUnlike(waiting.as), 'the joggle\'s sizes changed'); s.setJoggle({ land: 4, pitch: 30, height: 2, relief: .2 });
  s.setMother(true); assert.equal(s.preview.madeUnlike(waiting.as), 'the Mother tick changed'); s.setMother(false);
  s.setWall(false); assert.equal(s.preview.madeUnlike(waiting.as), 'the Wall tick changed'); s.setWall(true);
  assert.equal(s.preview.madeUnlike(waiting.as), '');
  s.preview.dispose();
});

// (Found in review.) The shells are built on the worker with the joggle's sizes (its land and waves on their seam sides,
// a block's back set off by them): a size changed is a wall built otherwise.
test('the joggle with the Wall tick on: a size changed gives up the walls on show and asks for them again at the new sizes, once; with Wall off, nothing more than the ribbons', async () => {
  const s = setup(); await settled(s);
  s.setExplode(1); s.preview.explodeChanged(); await sleep(5);
  s.calls.at(-1).resolve(walled()); await sleep(5);
  // Wall off: a size changed asks nothing.
  let asked = s.calls.length;
  s.setJoggle({ land: 4, pitch: 30, height: 2, relief: .2 }); s.preview.joggleChanged(); await sleep(5);
  assert.equal(s.calls.length, asked);
  s.setWall(true); s.preview.wallChanged(); await sleep(5);
  assert.deepEqual(s.calls.at(-1).joggle, { land: 4, pitch: 30, height: 2, relief: .2 });
  s.calls.at(-1).resolve(walled()); await sleep(5);
  assert.equal(s.line.dataset.wallTriangles, '8');
  asked = s.calls.length;
  // Wall on: the walls on show go, and are asked for again at the new sizes; meanwhile Make blocks waits.
  s.setJoggle({ land: 4, pitch: 30, height: 3, relief: .2 }); s.preview.joggleChanged(); await sleep(5);
  assert.equal(s.calls.length, asked + 1); assert.equal(s.calls.at(-1).walls, true); assert.deepEqual(s.calls.at(-1).joggle, { land: 4, pitch: 30, height: 3, relief: .2 });
  assert.equal(s.line.dataset.wallTriangles, ''); assert.match(s.line.textContent, /Wall: fetching…$/);
  assert.equal(s.preview.makeState().ready, false);
  // Changed again while that runs: when it lands, asked once more at the newest sizes, and then no more.
  s.setJoggle({ land: 5, pitch: 30, height: 3, relief: .2 }); s.preview.joggleChanged(); await sleep(5);
  assert.equal(s.calls.length, asked + 1);
  s.calls.at(-1).resolve(walled()); await sleep(5);
  assert.equal(s.calls.length, asked + 2); assert.deepEqual(s.calls.at(-1).joggle, { land: 5, pitch: 30, height: 3, relief: .2 });
  assert.equal(s.preview.makeState().ready, false);
  s.calls.at(-1).resolve(walled()); await sleep(5);
  assert.equal(s.calls.length, asked + 2); assert.equal(s.line.dataset.wallTriangles, '8'); assert.equal(s.preview.makeState().ready, true);
  // The same sizes again asks nothing.
  s.preview.joggleChanged(); await sleep(5);
  assert.equal(s.calls.length, asked + 2); assert.equal(s.line.dataset.wallTriangles, '8');
  s.preview.dispose();
});

test('a second finger that lands on an arrow or the form while the first turns the view (a pinch begun beside the form) is the view\'s: no arrow turns, nothing is painted', async () => {
  const s = setup(); await settled(s);
  const second = { pointerId: 2, isPrimary: false, pointerType: 'touch' };
  const head = s.handles().find(h => h.role === -1 && h.piece === 3);
  assert.equal(s.fire('pointerdown', head.x, head.y, second), false, 'left to the view, for its pinch');
  s.fire('pointermove', head.x + 30, head.y - 10, second); s.fire('pointerup', head.x + 30, head.y - 10, second); await sleep(5);
  assert.equal(s.preview.dragging, false); assert.equal(s.pins().pieces.length, 0, 'the arrow is Matrix\'s still'); assert.equal(s.history.canUndo, false);
  // The brush out: nor does it paint.
  s.chips[3].click(); s.paintButton.click();
  assert.equal(s.fire('pointerdown', 500, 300, second), false);
  s.fire('pointermove', 540, 300, second); s.fire('pointerup', 540, 300, second); await sleep(5);
  assert.equal(s.pins().paint, undefined); assert.equal(s.history.canUndo, false);
  // A first finger paints, as the mouse does.
  const first = { pointerId: 3, isPrimary: true, pointerType: 'touch' };
  assert.equal(s.fire('pointerdown', 500, 300, first), true);
  s.fire('pointerup', 500, 300, first); await sleep(5);
  assert.equal(s.pins().paint.length, 1); assert.equal(s.history.canUndo, true);
  s.preview.dispose();
});

test('Lock, Merge or Best pull pressed while the pieces are being checked: the line asks for a moment only until that check is in', async () => {
  // (The press did nothing. Once the check it waited for has answered, the words go, and a press then goes through.)
  const s = setup(); await labelled(s);
  // Lock, while an edit's check runs.
  await edited(s);
  s.chips[3].click(); s.lockButton.click();
  assert.match(s.line.textContent, /one moment: the pieces are still being checked/);
  assert.equal(s.pins().locked, undefined);
  await answered(s, mineOf);
  assert.equal(s.calls.at(-1).pass, 'fine');
  assert.doesNotMatch(s.line.textContent, /one moment|updating/);
  s.lockButton.click();
  assert.deepEqual(s.pins().locked, [2]);
  await answered(s, mineOf);
  // Merge, while another edit's check runs: the same.
  s.setForm('form3'); s.preview.observe(); await sleep(300);
  s.chips[2].click(); s.mergeButton.click(); s.chips[3].click();
  assert.match(s.line.textContent, /one moment: the pieces are still being checked/);
  await answered(s, mineOf);
  assert.doesNotMatch(s.line.textContent, /one moment|updating/);
  s.preview.dispose();
  // Best pull, for a piece the answer on show (from before another project was opened) still calls a pull of yours.
  const t = setup(); await labelled(t);
  t.chips[3].click(); t.lockButton.click(); await answered(t, mineOf);
  t.setPins(NO_PINS); t.preview.pinsChanged(true);
  t.chips[3].click(); t.bestButton.click();
  assert.match(t.line.textContent, /one moment: the pieces are still being checked/);
  assert.deepEqual(t.pins(), NO_PINS);
  t.preview.observe(); await sleep(320); await answered(t, mineOf);
  assert.equal(t.calls.at(-1).pass, 'fine');
  assert.doesNotMatch(t.line.textContent, /one moment|updating/);
  t.preview.dispose();
});

/** Answers as a worker that would choose the pull to the side for every pull of the user's that follows its paint. */
const sideways = async s => { for (let n = 0; n < 8 && !s.calls.at(-1).settled; n++) { const call = s.calls.at(-1);
  call.resolve({ ...answer(call.pass, mineOf(call.pins), false, halves()), pulled: call.pins.pieces.map((_, pin) => ({ pin, direction: side })) }); await sleep(5); } };

test('Best pull pressed for a second piece before the first piece\'s round is over: both pulls are aimed by the round, and both then stay put', async () => {
  const s = setup(); await labelled(s);
  // Piece 4, then piece 3 (both Matrix's own), before any answer: two pulls of yours, each following its paint for the round.
  s.chips[3].click(); s.bestButton.click(); await sleep(2);
  s.chips[2].click(); s.bestButton.click(); await sleep(2);
  assert.deepEqual(s.pins().pieces.map(pin => [pin.anchor, pin.follows]), [[B, true], [A, true]]);
  await answered(s, mineOf);
  assert.equal(s.calls.at(-1).pass, 'fine');
  // The round is over for both: neither follows its paint now.
  assert.deepEqual(s.pins().pieces.map(pin => pin.follows), [undefined, undefined]);
  // So a later check that would choose other pulls turns neither.
  s.setForm('form2'); s.preview.observe(); await sleep(320); await sideways(s);
  assert.deepEqual(s.pins().pieces.map(pin => pin.direction), [UP, UP]);
  s.preview.dispose();
});

test('Best pull: an Undo during its round leaves the round on, and a Redo of a press that took up one of Matrix\'s own pieces asks again; either way the pull then stays put', async () => {
  // An Undo of a stroke made while the round was on, after a rough answer had turned the pull.
  const s = setup(); await labelled(s);
  s.chips[3].click(); s.bestButton.click(); await sleep(2);
  { const call = s.calls.at(-1); call.resolve({ ...answer('rough', [base[0], base[1], base[2], [2, B, side]], false, halves()), pulled: [{ pin: 0, direction: side }] }); await sleep(5); }
  assert.deepEqual(s.pins().pieces[0], { direction: side, anchor: B, follows: true });
  s.paintButton.click();
  s.fire('pointerdown', 500, 300); s.fire('pointerup', 500, 300); await sleep(2);
  s.history.undo();
  assert.deepEqual(s.pins().pieces[0], { direction: side, anchor: B, follows: true });
  s.preview.observe(); await sleep(320);
  await answered(s, pins => [base[0], base[1], base[2], [2, B, pins.pieces[0].direction]]);
  assert.equal(s.calls.at(-1).pass, 'fine');
  assert.deepEqual(s.pins().pieces[0], { direction: side, anchor: B });
  s.preview.dispose();
  // Undo and Redo of a press that took one of Matrix's own pieces up.
  const t = setup(); await labelled(t);
  t.chips[3].click(); t.bestButton.click(); await sleep(2);
  await answered(t, mineOf);
  assert.deepEqual(t.pins().pieces, [{ direction: UP, anchor: B }]);
  t.history.undo();
  assert.deepEqual(t.pins().pieces, []);
  t.preview.observe(); await sleep(320); await answered(t, mineOf);
  t.history.redo();
  assert.deepEqual(t.pins().pieces, [{ direction: UP, anchor: B, follows: true }]);
  t.preview.observe(); await sleep(320); await answered(t, mineOf);
  assert.equal(t.calls.at(-1).pass, 'fine');
  assert.deepEqual(t.pins().pieces, [{ direction: UP, anchor: B }]);
  t.setForm('form2'); t.preview.observe(); await sleep(320); await sideways(t);
  assert.deepEqual(t.pins().pieces, [{ direction: UP, anchor: B }]);
  t.preview.dispose();
});

test('Best pull: a moment with nothing to check during its round (every shape hidden) does not end the round half-done; it ends with the fine answer', async () => {
  const s = setup(); await labelled(s);
  s.chips[3].click(); s.bestButton.click(); await sleep(2);
  s.setFormless(true); s.setForm('hidden'); s.preview.observe(); await sleep(320);
  assert.match(s.line.textContent, /nothing to check/);
  s.setFormless(false); s.setForm('form1'); s.preview.observe(); await sleep(320);
  await answered(s, mineOf);
  assert.equal(s.calls.at(-1).pass, 'fine');
  assert.deepEqual(s.pins().pieces, [{ direction: UP, anchor: B }]);
  s.preview.dispose();
});

test('Best pull for a pull that followed its paint already (a project saved before 20 November): an Undo past the press leaves it following, as the project had it; its round comes back only with the pins the press left', async () => {
  const s = setup(); await labelled(s);
  // The project opened: the right piece's pull follows its paint, and there is nothing to undo.
  s.setPins({ pieces: [{ direction: UP, anchor: B, follows: true }] }); s.history.clear(); s.preview.pinsChanged(true);
  s.preview.observe(); await sleep(320); await answered(s, mineOf);
  // A stroke on that piece, one undo step; then Best pull, which makes none (the pull follows already).
  s.chips[3].click(); s.paintButton.click();
  s.fire('pointerdown', 500, 300); s.fire('pointerup', 500, 300); await sleep(2);
  await answered(s, mineOf);
  const steps = s.history.mark();
  s.paintButton.click(); s.bestButton.click(); await sleep(2);
  assert.equal(s.history.mark(), steps);
  await answered(s, mineOf);
  // The round is over: the pull stays put, and no better one was found.
  assert.deepEqual(s.pins().pieces, [{ direction: UP, anchor: B }]);
  assert.match(s.line.textContent, /no better pull found for this piece/);
  // Undo takes the stroke away, and the pull follows its paint again as it did before the press: no round is on.
  s.history.undo();
  assert.equal(s.pins().paint, undefined);
  assert.deepEqual(s.pins().pieces, [{ direction: UP, anchor: B, follows: true }]);
  s.preview.observe(); await sleep(320); await answered(s, mineOf);
  assert.deepEqual(s.pins().pieces, [{ direction: UP, anchor: B, follows: true }]);
  assert.match(s.line.textContent, /your piece, its pull following your paint/);
  assert.doesNotMatch(s.line.textContent, /no better pull/);
  // So a later check that chooses another pull turns it, as ever for a pull from an older project.
  s.setForm('form2'); s.preview.observe(); await sleep(320); await sideways(s);
  assert.deepEqual(s.pins().pieces, [{ direction: side, anchor: B, follows: true }]);
  // Redo: the pins are those the press left, so its round is on again, and it ends as it did.
  s.history.redo();
  assert.deepEqual(s.pins().pieces, [{ direction: UP, anchor: B, follows: true }]);
  s.preview.observe(); await sleep(320); await answered(s, mineOf);
  assert.deepEqual(s.pins().pieces, [{ direction: UP, anchor: B }]);
  assert.match(s.line.textContent, /no better pull found for this piece/);
  s.preview.dispose();
});

/** The rough answer a worker gives that turns the user's first pull to the side, saying so. */
const turnedAside = async s => { const call = s.calls.at(-1); call.resolve({ ...answer('rough', [base[0], base[1], base[2], [2, B, side]], false, halves()), pulled: [{ pin: 0, direction: side }] }); await sleep(5); };

test('Best pull pressed twice for one piece while its round is on (a double click): the second press changes nothing, and an Undo during the round, or an Undo and Redo of an edit made in it, still leave no pull following its paint', async () => {
  // A pull of yours (painted for), the button clicked twice: one undo step, the first click's.
  const s = setup(); await labelled(s);
  s.chips[3].click(); s.paintButton.click();
  s.fire('pointerdown', 500, 300); s.fire('pointerup', 500, 300); await sleep(2);
  await answered(s, pins => [base[0], base[1], base[2], [2, B, pins.pieces[0].direction]]);
  assert.deepEqual(s.pins().pieces[0], { direction: UP, anchor: B });
  s.paintButton.click();
  const steps = s.history.mark();
  s.bestButton.click(); s.bestButton.click(); await sleep(2);
  assert.equal(s.history.mark(), steps + 1);
  // The rough answer turns the pull; a stroke on its piece and its Undo come before the fine answer.
  await turnedAside(s);
  assert.deepEqual(s.pins().pieces[0], { direction: side, anchor: B, follows: true });
  s.paintButton.click();
  s.fire('pointerdown', 500, 300); s.fire('pointerup', 500, 300); await sleep(2);
  s.history.undo();
  assert.deepEqual(s.pins().pieces[0], { direction: side, anchor: B, follows: true });
  s.preview.observe(); await sleep(320);
  await answered(s, pins => [base[0], base[1], base[2], [2, B, pins.pieces[0].direction]]);
  assert.equal(s.calls.at(-1).pass, 'fine');
  // The round has ended: the pull stays where the checks left it.
  assert.deepEqual(s.pins().pieces[0], { direction: side, anchor: B });
  assert.match(s.line.textContent, /your pull ·/);
  s.preview.dispose();
  // One of Matrix's own pieces, clicked twice; a stroke on the other piece during the round (its own undo step), and
  // the round over. An Undo and a Redo of that stroke bring back pins of the round: it is on again, and ends again.
  const t = setup(); await labelled(t);
  t.chips[3].click();
  t.bestButton.click(); t.bestButton.click(); await sleep(2);
  assert.deepEqual(t.pins().pieces, [{ direction: UP, anchor: B, follows: true }]);
  t.chips[2].click(); t.paintButton.click();
  t.fire('pointerdown', 300, 300); t.fire('pointerup', 300, 300); await sleep(2);
  t.paintButton.click();
  await answered(t, mineOf);
  assert.equal(t.calls.at(-1).pass, 'fine');
  assert.deepEqual(t.pins().pieces, [{ direction: UP, anchor: B }, { direction: UP, anchor: A }]);
  t.history.undo(); t.preview.observe(); await sleep(320); await answered(t, mineOf);
  assert.deepEqual(t.pins().pieces, [{ direction: UP, anchor: B }]);
  t.history.redo();
  assert.deepEqual(t.pins().pieces, [{ direction: UP, anchor: B, follows: true }, { direction: UP, anchor: A }]);
  t.preview.observe(); await sleep(320); await answered(t, mineOf);
  assert.equal(t.calls.at(-1).pass, 'fine');
  assert.deepEqual(t.pins().pieces, [{ direction: UP, anchor: B }, { direction: UP, anchor: A }], 'no pull left following its paint');
  t.preview.dispose();
});

test('Best pull for a pull that followed its paint already (a project saved before 20 November): an Undo of something done during its round leaves the round on, as for any other pull, and it ends with the fine answer', async () => {
  const s = setup(); await labelled(s);
  s.setPins({ pieces: [{ direction: UP, anchor: B, follows: true }] }); s.history.clear(); s.preview.pinsChanged(true);
  s.preview.observe(); await sleep(320); await answered(s, mineOf);
  s.chips[3].click();
  const steps = s.history.mark();
  s.bestButton.click(); await sleep(2);
  assert.equal(s.history.mark(), steps);
  // The rough answer turns the pull; a stroke on its piece, and its Undo, before the fine answer.
  await turnedAside(s);
  assert.deepEqual(s.pins().pieces[0], { direction: side, anchor: B, follows: true });
  s.paintButton.click();
  s.fire('pointerdown', 500, 300); s.fire('pointerup', 500, 300); await sleep(2);
  s.history.undo();
  assert.deepEqual(s.pins().pieces[0], { direction: side, anchor: B, follows: true });
  s.preview.observe(); await sleep(320);
  await answered(s, pins => [base[0], base[1], base[2], [2, B, pins.pieces[0].direction]]);
  assert.equal(s.calls.at(-1).pass, 'fine');
  assert.deepEqual(s.pins().pieces[0], { direction: side, anchor: B });
  assert.match(s.line.textContent, /your pull ·/);
  s.preview.dispose();
});

test('Best pull for a pull that followed its paint already, pressed again once its round was over: an Undo past both presses leaves it following its paint, as the project had it', async () => {
  const s = setup(); await labelled(s);
  s.setPins({ pieces: [{ direction: UP, anchor: B, follows: true }] }); s.history.clear(); s.preview.pinsChanged(true);
  s.preview.observe(); await sleep(320); await answered(s, mineOf);
  // A stroke on that piece (one undo step); the first press makes none, and its round ends.
  s.chips[3].click(); s.paintButton.click();
  s.fire('pointerdown', 500, 300); s.fire('pointerup', 500, 300); await sleep(2);
  await answered(s, mineOf);
  s.paintButton.click();
  const steps = s.history.mark();
  s.bestButton.click(); await sleep(2);
  assert.equal(s.history.mark(), steps);
  await answered(s, mineOf);
  assert.deepEqual(s.pins().pieces, [{ direction: UP, anchor: B }]);
  // The second press sets the pull following its paint again (one undo step), and its round ends too.
  s.bestButton.click(); await sleep(2);
  assert.equal(s.history.mark(), steps + 1);
  await answered(s, mineOf);
  assert.deepEqual(s.pins().pieces, [{ direction: UP, anchor: B }]);
  // Undo the second press, then the stroke: the pull follows its paint as it did before either press, and no round
  // comes back on to end that.
  s.history.undo();
  assert.deepEqual(s.pins().pieces, [{ direction: UP, anchor: B }]);
  s.preview.observe(); await sleep(320); await answered(s, mineOf);
  s.history.undo();
  assert.equal(s.pins().paint, undefined);
  assert.deepEqual(s.pins().pieces, [{ direction: UP, anchor: B, follows: true }]);
  s.preview.observe(); await sleep(320); await answered(s, mineOf);
  assert.deepEqual(s.pins().pieces, [{ direction: UP, anchor: B, follows: true }]);
  assert.match(s.line.textContent, /your piece, its pull following your paint/);
  assert.doesNotMatch(s.line.textContent, /no better pull/);
  s.preview.dispose();
});

test('Best pull: pins a round was on with, brought back after its pull went (a Redo of the first of two presses, or an Undo of Propose again), turn the round on again, so the pull still stays put in the end', async () => {
  // One of Matrix's own pieces; a second press after the rough answer turned its pull; the round ends. Undo the
  // first press (the piece is Matrix's own again), then Redo it.
  const s = setup(); await labelled(s);
  s.chips[3].click(); s.bestButton.click(); await sleep(2);
  assert.deepEqual(s.pins().pieces, [{ direction: UP, anchor: B, follows: true }]);
  await turnedAside(s);
  assert.deepEqual(s.pins().pieces, [{ direction: side, anchor: B, follows: true }]);
  s.bestButton.click(); await sleep(2);
  await answered(s, pins => [base[0], base[1], base[2], [2, B, pins.pieces[0].direction]]);
  assert.deepEqual(s.pins().pieces, [{ direction: side, anchor: B }]);
  s.history.undo();
  assert.deepEqual(s.pins().pieces, []);
  s.preview.observe(); await sleep(320); await answered(s, mineOf);
  s.history.redo();
  assert.deepEqual(s.pins().pieces, [{ direction: UP, anchor: B, follows: true }]);
  s.preview.observe(); await sleep(320); await answered(s, mineOf);
  assert.equal(s.calls.at(-1).pass, 'fine');
  assert.deepEqual(s.pins().pieces, [{ direction: UP, anchor: B }]);
  s.preview.dispose();
  // Propose again during the round forgets the pull; its Undo brings back the pins of the round.
  const t = setup(); await labelled(t);
  t.chips[3].click(); t.bestButton.click(); await sleep(2);
  await turnedAside(t);
  assert.deepEqual(t.pins().pieces, [{ direction: side, anchor: B, follows: true }]);
  t.proposeButton.click(); await sleep(2);
  assert.deepEqual(t.pins().pieces, []);
  t.history.undo();
  assert.deepEqual(t.pins().pieces, [{ direction: side, anchor: B, follows: true }]);
  t.preview.observe(); await sleep(320);
  await answered(t, pins => [base[0], base[1], base[2], [pins.pieces.length ? 2 : -1, B, pins.pieces[0]?.direction ?? UP]]);
  assert.equal(t.calls.at(-1).pass, 'fine');
  assert.deepEqual(t.pins().pieces, [{ direction: side, anchor: B }]);
  t.preview.dispose();
});

test('Best pull: a pull before the one pressed for goes with its shape during the round; the round ends, and an Undo back to the pins just after that still turns it on, its pull now the first', async () => {
  const s = setup();
  const identity = new THREE.Matrix4().toArray();
  s.setShape(identity);
  // Two pulls of yours: on the left piece, held to the shape; on the right, held to nothing, and pressed for.
  s.setPins({ pieces: [{ direction: UP, anchor: A, hold: { on: 'ball', at: identity } }, { direction: UP, anchor: B }] }); s.preview.pinsChanged(true);
  s.preview.setEnabled(true); s.preview.observe(); await sleep(5); await answered(s, mineOf);
  s.chips[3].click(); s.bestButton.click(); await sleep(2);
  assert.deepEqual(s.pins().pieces.map(pin => [pin.anchor, pin.follows]), [[A, undefined], [B, true]]);
  // The shape deleted: the first pull goes with it, at the next frame; the one pressed for is the first now.
  s.setShape(null); s.setForm('form2'); s.preview.observe();
  const then = s.pins();
  assert.deepEqual(then.pieces, [{ direction: UP, anchor: B, follows: true }]);
  await sleep(320); await answered(s, mineOf);
  assert.equal(s.calls.at(-1).pass, 'fine');
  assert.deepEqual(s.pins().pieces, [{ direction: UP, anchor: B }]);
  // An Undo of an edit made after that (another shape moved, say) brings those pins back: the round is on again.
  s.setPins(then); s.preview.pinsChanged();
  s.preview.observe(); await sleep(320); await answered(s, mineOf);
  assert.equal(s.calls.at(-1).pass, 'fine');
  assert.deepEqual(s.pins().pieces, [{ direction: UP, anchor: B }], 'no pull left following its paint');
  s.preview.dispose();
});

test('the brush: a stroke kept as part of the one before it is still drawn ahead of the check, and so are dabs laid one after another', async () => {
  // A second stroke on the same piece, after the first's fine answer: kept as part of it, and drawn at once to its last point.
  const s = setup(); await labelled(s);
  s.chips[3].click(); s.paintButton.click();
  s.fire('pointerdown', 500, 300); s.fire('pointermove', 520, 300); s.fire('pointerup', 520, 300); await sleep(2);
  await answered(s, mineOf);
  assert.equal(s.calls.at(-1).pass, 'fine');
  s.fire('pointerdown', 540, 300); s.fire('pointermove', 560, 300); s.fire('pointerup', 560, 300); await sleep(2);
  assert.equal(s.pins().paint.length, 1, 'kept as part of the first');
  const call = s.calls.at(-1);
  assert.equal(call.pass, 'rough');
  call.resolve(answer('rough', mineOf(call.pins), false, halves())); await sleep(5);
  const live = s.preview.shading().pieces.live;
  assert(live, 'drawn ahead of the check');
  assert.deepEqual(live.points.slice(-4, -1), [4, 0, 0]);
  s.preview.dispose();
  // Three dabs with no answer between: while the third is laid, the first two are drawn with it.
  const t = setup(); await labelled(t);
  t.chips[3].click(); t.paintButton.click();
  for (const x of [500, 520]) { t.fire('pointerdown', x, 300); t.fire('pointerup', x, 300); await sleep(2); }
  t.fire('pointerdown', 540, 300);
  const dabs = t.preview.shading().pieces.live.points;
  assert.deepEqual([0, 4, 8].map(n => dabs.slice(n, n + 3)), [[2.5, 0, 0], [3, 0, 0], [3.5, 0, 0]]);
  t.fire('pointerup', 540, 300); await sleep(2);
  t.preview.dispose();
  // A short stroke kept as part of a long one already checked: drawn as it was laid, every point of it, and not the
  // long one again with it (thinned to the points the display takes, the short one would be drawn coarser).
  const u = setup(); await labelled(u);
  u.chips[3].click(); u.paintButton.click();
  u.fire('pointerdown', 500, 300);
  for (let x = 510; x <= 900; x += 10) u.fire('pointermove', x, 300);
  u.fire('pointerup', 900, 300); await sleep(2);
  await answered(u, mineOf);
  assert.equal(u.calls.at(-1).pass, 'fine');
  u.fire('pointerdown', 500, 340); u.fire('pointermove', 520, 340); u.fire('pointerup', 520, 340); await sleep(2);
  assert.equal(u.pins().paint.length, 1, 'kept as part of the first');
  const laid = u.preview.shading().pieces.live.points.slice();
  assert.deepEqual([0, 4, 8].map(n => laid.slice(n, n + 3)), [[2.5, -1, 0], [2.75, -1, 0], [3, -1, 0]]);
  assert.equal(laid.length, 12);
  const next = u.calls.at(-1);
  next.resolve(answer('rough', mineOf(next.pins), false, halves())); await sleep(5);
  assert.deepEqual(u.preview.shading().pieces.live.points, laid);
  u.preview.dispose();
  // Two strokes with no answer between, the second kept as part of the first, then Undo: the first is drawn still.
  const v = setup(); await labelled(v);
  v.chips[3].click(); v.paintButton.click();
  v.fire('pointerdown', 500, 300); v.fire('pointermove', 520, 300); v.fire('pointerup', 520, 300); await sleep(2);
  v.fire('pointerdown', 540, 300); v.fire('pointermove', 560, 300); v.fire('pointerup', 560, 300); await sleep(2);
  assert.equal(v.pins().paint.length, 1, 'kept as part of the first');
  v.history.undo();
  assert.equal(v.pins().paint[0].points.length, 9);
  const first = v.preview.shading().pieces.live.points;
  assert.deepEqual([0, 4, 8].map(n => first.slice(n, n + 3)), [[2.5, 0, 0], [2.75, 0, 0], [3, 0, 0]]);
  assert.equal(first.length, 12);
  v.preview.dispose();
});

test('with ten pulls of your own, a drag on one of Matrix\'s own arrows or a stroke on its piece says there is no room for another', async () => {
  const s = setup(); await settled(s);
  // Ten pulls of yours, none of them taking any surface here: Matrix's two further pieces are its own still.
  s.setPins({ pieces: Array.from({ length: 10 }, (_, n) => ({ direction: UP, anchor: [100 + n, 100, 100] })) }); s.preview.pinsChanged();
  s.preview.observe(); await sleep(320);
  for (let n = 0; n < 8 && !s.calls.at(-1).settled; n++) { const call = s.calls.at(-1); call.resolve(answer(call.pass, base)); await sleep(5); }
  // A drag on the right piece's arrow: the arrow stays put (the press ends as a click), and the line says why.
  const right = s.handles().find(h => h.role === -1 && h.piece === 3);
  s.fire('pointerdown', right.x, right.y); s.fire('pointermove', right.x + 30, right.y - 10);
  assert.equal(s.pins().pieces.length, 10);
  assert.match(s.line.textContent, /no room for another pull of your own/);
  s.fire('pointerup', right.x + 30, right.y - 10); await sleep(2);
  assert.equal(s.pins().pieces.length, 10);
  assert.equal(s.history.canUndo, false);
  assert.match(s.line.textContent, /no room for another pull of your own/);
  // The brush out on that piece: nothing is painted (the press is the view's), and the line says why.
  s.paintButton.click();
  assert.doesNotMatch(s.line.textContent, /no room/);
  assert.equal(s.fire('pointerdown', 500, 300), false);
  s.fire('pointerup', 500, 300); await sleep(2);
  assert.equal(s.pins().paint, undefined);
  assert.match(s.line.textContent, /no room for another pull of your own/);
  s.preview.dispose();
});

test('with ten pulls of your own and Merge on, a press on one of Matrix\'s own arrows that wanders is still Merge\'s click: the line says what Merge says, not that there is no room', async () => {
  // (A touchpad click that drifts a few pixels, or a tap that wanders: the press ends as a click, and Merge has it.)
  const ten = { pieces: Array.from({ length: 10 }, (_, n) => ({ direction: UP, anchor: [100 + n, 100, 100] })) };
  async function full() {
    const s = setup(); await labelled(s);
    s.setPins(ten); s.preview.pinsChanged(); s.preview.observe(); await sleep(320);
    await answered(s, () => base);
    return s;
  }
  /** A press on a piece's arrow that wanders thirty pixels, the line while it lasts, and the line once let go. */
  async function wander(s, piece) {
    const head = s.handles().find(h => h.role === -1 && h.piece === piece);
    s.fire('pointerdown', head.x, head.y); s.fire('pointermove', head.x + 30, head.y - 10);
    const during = s.line.textContent;
    s.fire('pointerup', head.x + 30, head.y - 10); await sleep(2);
    return { during, after: s.line.textContent };
  }
  // A block singled out and Merge on: the right piece joins it, one undo step, and the line never says there is no room.
  const s = await full();
  s.chips[0].click(); s.mergeButton.click();
  const merged = await wander(s, 3);
  assert.match(merged.during, /Merge: click the piece that is to join this one/);
  assert.doesNotMatch(merged.during, /no room/);
  assert(s.pins().paint?.length > 0 && s.pins().paint.every(stroke => stroke.role === 0), JSON.stringify(s.pins().paint?.map(stroke => stroke.role)));
  assert.equal(s.history.canUndo, true);
  assert.doesNotMatch(merged.after, /no room/);
  await answered(s, () => base);
  assert.doesNotMatch(s.line.textContent, /no room/);
  s.preview.dispose();
  // While an edit's check runs: the merge waits, and the line says so (and no more once the check is in).
  const t = await full();
  t.chips[0].click(); t.mergeButton.click();
  await edited(t);
  const waited = await wander(t, 3);
  assert.doesNotMatch(waited.during, /no room/);
  assert.match(waited.after, /one moment: the pieces are still being checked/);
  assert.doesNotMatch(waited.after, /no room/);
  assert.equal(t.pins().paint, undefined);
  assert.equal(t.history.canUndo, false);
  await answered(t, () => base);
  assert.doesNotMatch(t.line.textContent, /no room|one moment/);
  t.preview.dispose();
  // On the arrow of the piece that is out, which Merge does not take: the click leaves Merge and lets the piece go,
  // and the line then says why the arrow did not turn.
  const u = await full();
  u.chips[3].click(); u.mergeButton.click();
  const left = await wander(u, 3);
  assert.match(left.during, /Merge: click the piece that is to join this one/);
  assert.equal(u.line.dataset.merge, '');
  assert.match(left.after, /no room for another pull of your own/);
  assert.equal(u.history.canUndo, false);
  u.preview.dispose();
});

test('Matrix with nothing to check says why: the form\'s shapes hidden, or isolated out of view; "add a shape" only where there are none', async () => {
  // Every shape that makes the form hidden: said so, and not "add a shape".
  const s = setup(); s.setFormless(true); s.setOutOfView('hidden');
  s.preview.setEnabled(true); s.preview.observe(); await sleep(5);
  assert.equal(s.calls.length, 0, 'nothing is asked of the worker');
  assert.doesNotMatch(s.line.textContent, /add a shape/);
  assert.equal(s.line.textContent, 'Matrix · nothing to check: the shapes that make the form are hidden (show them)');
  // One of them shown while it is isolated out of view: the form is the same (none), so no check is asked, but the
  // line follows at the next frame.
  s.setOutOfView('isolated'); s.preview.observe();
  assert.equal(s.line.textContent, 'Matrix · nothing to check: the shapes that make the form are isolated out of view (Exit Isolate shows them)');
  // Deleted: none left to show, and the words are as they always were.
  s.setOutOfView(''); s.preview.observe();
  assert.equal(s.line.textContent, 'Matrix · nothing to check: add a shape');
  assert.equal(s.calls.length, 0);
  // Back on view: the form is checked, as ever.
  s.setFormless(false); s.setForm('form2'); s.preview.observe(); await sleep(5);
  assert.equal(s.calls.at(-1).pass, 'rough');
  assert.match(s.line.textContent, /working out the pieces/);
  s.preview.dispose();
  // A page that does not tell why: "add a shape", as before.
  const t = setup(); t.setFormless(true); t.setOutOfView(undefined);
  t.preview.setEnabled(true); t.preview.observe(); await sleep(5);
  assert.equal(t.line.textContent, 'Matrix · nothing to check: add a shape');
  t.preview.dispose();
});

// The arrows are made anew with every answer, and their materials with them. three.js deletes a shader program when
// the last material holding it is let go, so arrows let go all at once, before the new ones were drawn, had their
// two programs compiled again with every answer: twice or more at each edit with Matrix on, and three times at each
// undo and each redo. Let go the page's way (program-keeper.ts), the last holder of each program stays as its
// holder. Drawn here by three.js's own renderer on a stand-in for the graphics card (card-stand-in.mjs), so what is
// compiled is three.js's own doing.
test('the arrows, made again with every answer, compile their shader programs once', async () => {
  const { standInCard } = await import('./card-stand-in.mjs'), { createProgramKeeper } = await load('program-keeper');
  const card = standInCard(), renderer = new THREE.WebGLRenderer({ canvas: card.canvas, context: card.gl });
  const camera = new THREE.PerspectiveCamera(40, 800 / 600, .1, 100);
  camera.position.set(0, 0, 30); camera.updateMatrixWorld();
  const disposed = new Set(), dispose = THREE.Material.prototype.dispose;
  THREE.Material.prototype.dispose = function () { disposed.add(this); return dispose.call(this); };
  const s = setup({ release: createProgramKeeper(renderer) });
  try {
    const pulls = () => s.scene.getObjectByName('Matrix pulls').children, arrows = () => pulls().filter(child => child instanceof THREE.ArrowHelper);
    // (Each arrow's shaft and head, and the collars of the arrows that have one.)
    const materials = () => pulls().flatMap(child => child instanceof THREE.ArrowHelper ? [child.line.material, child.cone.material] : [child.material]);
    await settled(s);
    renderer.render(s.scene, camera);
    assert.deepEqual(card.linkedKinds.splice(0).sort(), ['LineBasicMaterial', 'MeshBasicMaterial'], 'first drawn: the shafts\' program and the heads\', once each');
    assert.deepEqual([arrows().length, pulls().length], [4, 4]);
    const programs = renderer.info.programs.length;
    // The same pieces with the two blocks last, their parting set by the user: each block's arrow has a collar, and
    // the last of them is the last thing let go when the arrows are placed anew.
    const collared = [base[2], base[3], base[0], base[1]];
    const replaced = [];
    for (let round = 1; round <= 4; round++) {
      // An edit: a rough answer, then a fine one, the arrows placed anew with each and drawn.
      const before = materials(), pieces = round % 2 ? collared : base;
      s.setForm(`edited ${round}`); s.preview.observe(); await sleep(300);
      for (const pass of ['rough', 'fine']) {
        replaced.push(...materials());
        s.calls.at(-1).resolve(answer(pass, pieces, round % 2 === 1)); await sleep(5);
        renderer.render(s.scene, camera);
      }
      assert.deepEqual([arrows().length, pulls().length], [4, round % 2 ? 6 : 4], `edit ${round}: four arrows${round % 2 ? ', two of them collared' : ''}`);
      assert.ok(materials().every(material => !before.includes(material)), `edit ${round}: every arrow is made anew`);
      assert.deepEqual(card.linkedKinds.splice(0), [], `edit ${round}: no shader program compiled`);
      assert.equal(renderer.info.programs.length, programs, `edit ${round}: as many programs as before`);
    }
    // Every replaced arrow's materials are let go, but the last holder of each of the two programs.
    assert.equal(new Set(replaced).size, 8 * 8 + 4 * 2, 'eight answers\' arrows replaced, a shaft and a head each, and the collars of four of them');
    assert.equal([...new Set(replaced)].filter(material => !disposed.has(material)).length, 2, 'let go, but one for each program');
    assert.ok(materials().every(material => !disposed.has(material)), 'the arrows shown keep theirs');
    // Matrix turned off (its arrows hidden) and on again: drawn with the programs they had.
    s.preview.setEnabled(false); renderer.render(s.scene, camera);
    assert.equal(s.scene.getObjectByName('Matrix pulls').visible, false);
    await settled(s); renderer.render(s.scene, camera);
    assert.deepEqual([s.scene.getObjectByName('Matrix pulls').visible, arrows().length], [true, 4]);
    assert.deepEqual(card.linkedKinds.splice(0), [], 'turned off and on again: no shader program compiled');
  } finally { THREE.Material.prototype.dispose = dispose; s.preview.dispose(); renderer.dispose(); }
});

test('without the page\'s way of letting go, the arrows\' materials are let go at once, as before', async () => {
  const disposed = new Set(), dispose = THREE.Material.prototype.dispose;
  THREE.Material.prototype.dispose = function () { disposed.add(this); return dispose.call(this); };
  const s = setup();
  try {
    await settled(s);
    const before = s.scene.getObjectByName('Matrix pulls').children.filter(child => child instanceof THREE.ArrowHelper).flatMap(arrow => [arrow.line.material, arrow.cone.material]);
    assert.equal(before.length, 8);
    await edited(s); s.calls.at(-1).resolve(answer('rough', base)); await sleep(5);
    assert.ok(before.every(material => disposed.has(material)));
  } finally { THREE.Material.prototype.dispose = dispose; s.preview.dispose(); }
});
