import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { load } from './load-typescript.mjs';

// Whether a hand is on the page (src/pointer-held.ts): the display's programs, each a moment's standstill, are built only
// while none is. (Wrong versions seen to fail here: one that counts presses and lets go of the last of two fingers with the
// first; one that hears nothing of a press that something on the page stops; one that holds for ever a press whose end the
// page was never told of; one that takes any pointer's move with no button for the end of every press, as the mouse resting
// beside a finger would be; one that lets go on a move with the button still down; one that takes a button's or a box's
// losing the keys for the window's being left, which a press on the view brings about by itself, so that a long still
// hold was built into 1.8 s after it began.)
const { createPointerHeld } = await load('pointer-held');

function page() {
  const heard = [], view = { addEventListener: (type, run, how) => heard.push({ type, run, how }) }, held = createPointerHeld(view);
  return { heard, held, view, send: (type, pointerId = 1, buttons = 0, target = {}) => { for (const each of heard) if (each.type === type) each.run({ pointerId, buttons, target }); } };
}

test('a hand is on the page from a press to its end, held still or moved, each finger for itself', () => {
  const { held, send } = page();
  assert.equal(held(), false); send('pointermove'); assert.equal(held(), false, 'a pointer that only passes');
  send('pointerdown', 1, 1); assert.equal(held(), true); send('pointermove', 1, 1); assert.equal(held(), true); send('pointerup'); assert.equal(held(), false);
  send('pointerdown', 7, 1); send('pointerdown', 8, 1); send('pointerup', 7); assert.equal(held(), true, 'the second finger'); send('pointermove', 1, 0); assert.equal(held(), true, 'the mouse beside it');
  send('pointercancel', 8); assert.equal(held(), false);
});

test('a press whose end the page is never told of is over by the next move with nothing held, or once the window is left', () => {
  const { held, send, view } = page();
  send('pointerdown', 1, 1); send('pointermove', 1, 0); assert.equal(held(), false);
  send('pointerdown', 1, 1); send('pointerdown', 7, 1); send('blur', undefined, undefined, view); assert.equal(held(), false);
  // (Every element's blur goes by the window on its way down: the box that was typed in last, as the view is pressed.)
  send('pointerdown', 1, 1); send('blur', undefined, undefined, { tagName: 'INPUT' }); assert.equal(held(), true, 'a box that lost the keys');
});

test('it hears every press, also one that is stopped on its way, and holds none up; the page asks it before building a program', () => {
  const { heard } = page();
  assert.ok(heard.length > 0 && heard.every(({ how }) => how.capture === true && how.passive === true));
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  assert.match(main, /const pointerHeld = createPointerHeld\(window\);/); assert.match(main, /quiet: \(\) => !pointerHeld\(\) && /);
});
