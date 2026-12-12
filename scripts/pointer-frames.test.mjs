import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

// Which pointer moves ask the view for a frame (src/pointer-frames.ts). A
// pointer's bare move changes nothing drawn unless something in the view
// follows it (a placement, a drawing): drawing the scene again for each such
// move costs a frame of the graphics card's time for the same picture, and
// keeps a resting view from reusing its picture while its occlusion and
// shadows refine. (The gizmo asks for its own frame as the handle under the
// pointer changes: tools.ts.)

const { createPointerFrames } = await load('pointer-frames');
const move = (overView, buttons = 0, follows = false) => ({ overView, buttons, follows });

test('a bare pointer move asks for a frame only while something in the view follows it; a move with a button held always; the first after either once more', () => {
  const frames = createPointerFrames();
  // A page just opened: the first move is answered, wherever it is; then nothing follows a bare pointer.
  assert.equal(frames.wants(move(true)), true);
  for (let i = 0; i < 5; i++) assert.equal(frames.wants(move(true)), false, 'over the view, nothing following');
  for (let i = 0; i < 5; i++) assert.equal(frames.wants(move(false)), false, 'crossing a panel');
  // A shape being placed (a curve, a polygon, a line cut being drawn): every move over the view.
  for (let i = 0; i < 3; i++) assert.equal(frames.wants(move(true, 0, true)), true);
  // Leaving the view meanwhile: once (what followed the pointer is put away), then no more; back over it, at once.
  assert.equal(frames.wants(move(false, 0, true)), true, 'the move that leaves it');
  assert.equal(frames.wants(move(false, 0, true)), false);
  assert.equal(frames.wants(move(true, 0, true)), true);
  // Placed: the next move once more, then none.
  assert.equal(frames.wants(move(true)), true); assert.equal(frames.wants(move(true)), false);
  // A button held (a drag in the view, or carried over a panel, a slider, a panel being moved): every move.
  for (let i = 0; i < 3; i++) assert.equal(frames.wants(move(true, 1)), true);
  for (let i = 0; i < 3; i++) assert.equal(frames.wants(move(false, 1)), true);
  // Let go: the next move once more (what the drag showed is put away), then none.
  assert.equal(frames.wants(move(false)), true); assert.equal(frames.wants(move(false)), false);
  // The pointer first seen over a panel: once.
  const fresh = createPointerFrames();
  assert.equal(fresh.wants(move(false)), true); assert.equal(fresh.wants(move(false)), false);
});

// A key held down repeats its keydown some thirty times a second. Each one
// asked for a frame, and marked the scene changed with it: the whole scene
// drawn again for the same picture, and a resting view kept from reusing its
// picture while its occlusion and shadows refine. A held modifier (Ctrl+Shift
// for the cut tools, Ctrl for the gizmo's planes, Shift for snapping) changes
// nothing after its first press: no binding is a bare modifier (hotkeys.ts),
// and what follows one held (tools.ts, screen-cut.ts) takes the first press
// alone. Its repeats ask for none; every other key's keydown still does.
const { keyWantsFrame } = await load('pointer-frames');

test('a held modifier\'s repeats ask for no frames; its first press, and every other key, still do', () => {
  for (const key of ['Shift', 'Control', 'Alt', 'Meta', 'AltGraph']) {
    assert.equal(keyWantsFrame({ key, repeat: false }), true, `${key} pressed`);
    assert.equal(keyWantsFrame({ key, repeat: true }), false, `${key} held`);
  }
  // Other keys: pressed or held (a held arrow, [ or ] may step something each time), a frame each.
  for (const key of ['x', 'X', 'ArrowUp', '[', 'Escape', ' ', 'Enter', 'Delete', 'Unidentified', ''])
    for (const repeat of [false, true]) assert.equal(keyWantsFrame({ key, repeat }), true, `${JSON.stringify(key)}${repeat ? ' held' : ''}`);
});
