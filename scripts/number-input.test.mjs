import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

const { parseExpression, isPlainNumber, upgradeNumberInput, typedText } = await load('number-input');
const value = (text, quantity = 'length', current = 0) => {
  const parsed = parseExpression(text, quantity);
  assert.ok(parsed.ok, `${text}: ${parsed.error}`);
  return parsed.apply(current);
};
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≠ ${expected}`);

test('arithmetic follows the usual precedence', () => {
  close(value('3 + 4'), 7);
  close(value('2 + 3 * 4'), 14);
  close(value('(2 + 3) * 4'), 20);
  close(value('10 / 4'), 2.5);
  close(value('2^3'), 8);
  close(value('-5'), -5);
  close(value('-(2 + 3)'), -5);
  close(value('3 × 4 ÷ 2'), 6);
  close(value('pi', 'plain'), Math.PI);
});

test('lengths convert to millimetres', () => {
  close(value('2 in'), 50.8);
  close(value('2in'), 50.8);
  close(value('2"'), 50.8);
  close(value('1 ft'), 304.8);
  close(value('2 ft'), 609.6);
  close(value('1 ft 3 in'), 381);
  close(value("5' 3\""), 1600.2);
  close(value('10 cm'), 100);
  close(value('1 m'), 1000);
  close(value('25.4 mm'), 25.4);
  close(value('2 in + 5 mm'), 55.8);
  close(value('3 in * 2'), 152.4);
  close(value('7'), 7);
});

// Esper is millimetres (docs/millimetres.md): a length box always takes other units through its maths, with no
// scene unit to choose first.
test('other units are typed through maths in a millimetre box: 100 + 10in, +10in, 1/4", 2 ft', () => {
  close(value('100 + 10in'), 354);
  close(value('100 + 10 in'), 354);
  close(value('+10in', 'length', 100), 354);
  close(value('+10 in', 'length', 0), 254);
  close(value('1/4"'), 6.35);
  close(value('2 ft'), 609.6);
  assert.equal(parseExpression('+10in', 'length').relative, true);
});

test('a fraction before a unit is that much of the unit: half an inch, a quarter turn', () => {
  close(value('1/2 in'), 12.7);
  close(value('3/4"'), 19.05);
  close(value('1 ft 1/2 in'), 317.5);
  close(value('-1/2 in'), -12.7);
  close(value('2 * 1/2 in'), 25.4);
  close(value('-=1/2 in', 'length', 100), 87.3);
  close(value('1/4 turn', 'angle'), 90);
  close(value('pi/2 rad', 'angle'), 90);
  close(value('1/2 turn + 1/4 turn', 'angle'), 270);
  // In the field's own units the two readings agree, and a length divided stays as it was.
  close(value('1/2 mm'), .5);
  close(value('90/2 deg', 'angle'), 45);
  close(value('3 in / 2'), 38.1);
  assert.equal(parseExpression('1/2 in', 'plain').ok, false, 'a plain value still takes no units');
});

test('a leading plus or an assignment operator changes the current value', () => {
  close(value('+10 cm', 'length', 50), 150);
  close(value('+5', 'length', 50), 55);
  close(value('-=1 in', 'length', 100), 74.6);
  close(value('*=2', 'plain', 1.5), 3);
  close(value('/=4', 'plain', 10), 2.5);
  assert.equal(parseExpression('+3', 'length').relative, true);
  assert.equal(parseExpression('-3', 'length').relative, false);
});

test('angles take degrees, radians and turns', () => {
  close(value('90 / 2', 'angle'), 45);
  close(value('1 rad', 'angle'), 180 / Math.PI);
  close(value('0.25 turn', 'angle'), 90);
  close(value('30°', 'angle'), 30);
  close(value('+15', 'angle', 30), 45);
});

test('bad input is refused with a reason, never guessed', () => {
  for (const [text, quantity] of [['2 in', 'plain'], ['3 +', 'length'], ['(1 + 2', 'length'],
    ['2 parsecs', 'length'], ['1 / 0', 'length'], ['abc', 'length'], ['in', 'length'], ['2 3', 'length'], ['2 in', 'angle']]) {
    const parsed = parseExpression(text, quantity);
    assert.equal(parsed.ok, false, text);
    assert.ok(parsed.error.length > 3, text);
  }
});

test('plain numbers are recognised and left as typed', () => {
  for (const text of ['3', '-3', '0.5', '.5', '1e3', ' 42 ']) assert.equal(isPlainNumber(text), true, text);
  for (const text of ['3+4', '2in', '+3', '']) assert.equal(isPlainNumber(text), false, text);
});

// A field as the page upgrades it (upgradeNumberInput), with a stand-in for
// the input element: its listeners, its text and its validity message. The
// page's own change handler (the channel box's) comes after the field's and
// takes what typedText gives it.
// (By default the channel box: it applies relative changes itself. Other
// boxes, such as the Wall box, leave them to the field.)
function field(shown, id = 'channel-px', { handlesRelative = true, placeholder = '', quantity, step = 'any', dataStep } = {}) {
  const listeners = {}, taken = [], timers = [];
  const input = { id, value: shown, placeholder, step, title: '', min: '', max: '', type: 'number', dataset: { ...(quantity ? { quantity } : {}), ...(dataStep ? { step: dataStep } : {}) }, classList: { add() {} }, validationMessage: '',
    addEventListener(type, listener) { (listeners[type] ??= []).push(listener); },
    dispatchEvent(event) { for (const listener of listeners[event.type] ?? []) listener(event); return true; },
    setCustomValidity(message) { input.validationMessage = message; }, reportValidity() { return !input.validationMessage; } };
  const send = (type, event = {}) => input.dispatchEvent({ type, preventDefault() {}, ...event });
  // (The refusal's message clears itself after a while: its timer is kept here, to run by hand.)
  const timer = globalThis.setTimeout;
  globalThis.setTimeout = run => { timers.push(run); return 0; };
  upgradeNumberInput(input, { handlesRelative });
  input.addEventListener('change', () => taken.push(typedText(input)));
  return { input, taken, timers,
    type(text) { send('focus'); input.value = text; send('input'); send('change'); },
    key(key, shiftKey = false) { send('keydown', { key, shiftKey }); },
    done() { globalThis.setTimeout = timer; } };
}

test('a refused entry is put back as the field showed it, and is not taken as typed', () => {
  // The field shows four decimals of 0.123456789: taken as typed, the put-back text would round the value.
  const px = field('0.1235');
  try {
    px.type('abc');
    assert.equal(px.input.value, '0.1235', 'put back');
    assert.ok(px.input.validationMessage.length > 3, 'saying why');
    assert.deepEqual(px.taken, [null], 'no entry: nothing to apply');
    px.type('1 / 0');
    assert.ok(px.input.validationMessage.length > 3, 'refused again');
    assert.deepEqual(px.taken, [null, null]);
    // Typing again is an entry again, the refusal's message still up or not.
    px.type('3 + 4');
    assert.deepEqual(px.taken, [null, null, '7']);
    px.type('2 in');
    assert.equal(px.input.validationMessage, '', 'a length with a unit, in a fresh scene');
    assert.deepEqual(px.taken.at(-1), '50.8');
    px.type('0.5');
    assert.deepEqual(px.taken.at(-1), '0.5');
    px.type('+10');
    assert.deepEqual(px.taken.at(-1), '+10', 'a relative change is the page\'s to apply');
    px.type(' ');
    assert.deepEqual(px.taken.at(-1), null, 'an empty field: nothing');
  } finally { px.done(); }
});

test('an arrow-key step just after a refused entry is taken', () => {
  const px = field('2');
  try {
    px.type('abc');
    assert.deepEqual(px.taken, [null]);
    px.key('ArrowUp');
    assert.equal(px.input.value, '3');
    assert.deepEqual(px.taken, [null, '3'], 'the step, though the refusal was a moment ago');
    assert.equal(px.input.validationMessage, '');
    for (const run of px.timers) run();
    assert.equal(px.input.validationMessage, '');
  } finally { px.done(); }
});

test('a relative change typed into an empty box says why, and blames differing objects only where they differ', () => {
  // One solid shape selected: its Wall box is empty ("Solid"), since it has no wall yet. Nothing differs.
  const wall = field('', 'sdf-shell-wall', { handlesRelative: false, placeholder: 'Solid', quantity: 'length' });
  try {
    wall.type('+2 mm');
    assert.equal(wall.input.value, '', 'put back');
    assert.doesNotMatch(wall.input.validationMessage, /differ/, 'one shape: nothing differs');
    assert.equal(wall.input.validationMessage, 'No value here to change; type one instead of a relative change');
    assert.deepEqual(wall.taken, [null], 'no entry: nothing to apply');
    wall.type('*= 2');
    assert.equal(wall.input.validationMessage, 'No value here to change; type one instead of a relative change');
    wall.type('2 mm');
    assert.deepEqual(wall.taken.at(-1), '2', 'a value is taken as before');
  } finally { wall.done(); }
  // Shapes with different blends leave the Blend box empty ("Mixed"): that is said as before.
  const blend = field('', 'sdf-blend', { handlesRelative: false, placeholder: 'Mixed' });
  try {
    blend.type('+0.1');
    assert.equal(blend.input.value, '');
    assert.equal(blend.input.validationMessage, 'Objects differ here; set one value instead of a relative change');
    assert.deepEqual(blend.taken, [null]);
  } finally { blend.done(); }
  // A box with a value changes it, as before.
  const key = field('3', 'panel-key', { handlesRelative: false, quantity: 'length' });
  try {
    key.type('+2 mm');
    assert.equal(key.input.value, '5');
    assert.equal(key.input.validationMessage, '');
    assert.deepEqual(key.taken, ['5']);
  } finally { key.done(); }
});

// Esper is millimetres: an arrow key steps a length box 1 mm, 10 mm with Shift, whatever its own step; a box
// with a finer step of its own (data-step: a wall's half millimetre) keeps it; other boxes step by their step.
test('arrow keys step a length 1 mm, 10 mm with Shift', () => {
  const radius = field('25', 'sdf-radius', { handlesRelative: false, step: '0.1' });
  try {
    radius.key('ArrowUp'); assert.equal(radius.input.value, '26');
    radius.key('ArrowUp', true); assert.equal(radius.input.value, '36');
    radius.key('ArrowDown'); assert.equal(radius.input.value, '35');
    radius.key('ArrowDown', true); assert.equal(radius.input.value, '25');
  } finally { radius.done(); }
  const wall = field('2', 'hw-thickness', { handlesRelative: false, quantity: 'length', step: '0.5', dataStep: '0.5' });
  try {
    wall.key('ArrowUp'); assert.equal(wall.input.value, '2.5');
    wall.key('ArrowUp', true); assert.equal(wall.input.value, '7.5');
  } finally { wall.done(); }
  const copies = field('8', 'radial-count', { handlesRelative: false, step: '1' });
  try {
    copies.key('ArrowUp'); assert.equal(copies.input.value, '9');
  } finally { copies.done(); }
  const stretch = field('0.5', 'scatter-stretch', { handlesRelative: false, step: '0.05' });
  try {
    stretch.key('ArrowUp'); assert.equal(stretch.input.value, '0.55', 'a plain value keeps its own step');
  } finally { stretch.done(); }
});
