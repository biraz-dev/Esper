import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

// Customize (src/customize.ts) as keys are held down on it, on a stand-in page: Settings' Interface buttons (Hotkeys…,
// Marking menu…, Cheatsheet), the boxes they open, and the recorder that takes a new key in Hotkeys and in the Marking
// menu editor. The page's first key listeners (box-presses.ts, main.ts's first import) listen before customize's. The
// browser's part is stood in: a key goes to the window's listeners (those at capture first, one that stops it the last
// to hear it), an Enter left to it clicks the button with the focus, and a box opened with showModal takes the focus to
// its first control, its Close.

class Element {}
class HTMLElement extends Element {}
const made = [], listeners = [], shown = [];
let focused = null;
/** A stand-in element: a part of its markup is made as it is asked for (a button, as the parts asked for here are). */
function element(tag, more = {}) {
  const parts = new Map(), closing = [];
  const e = {
    __proto__: HTMLElement.prototype, tagName: tag.toUpperCase(), id: '', className: '', textContent: '', value: '', hidden: false,
    dataset: {}, attributes: {}, style: {}, isConnected: true, open: false, checked: false,
    classList: { add() {}, remove() {}, contains: () => false, toggle() {} },
    setAttribute(name, value) { e.attributes[name] = String(value); }, getAttribute: name => e.attributes[name] ?? null, removeAttribute(name) { delete e.attributes[name]; },
    append() {}, remove() {}, setSelectionRange() {}, closest: () => null, querySelectorAll: () => [],
    get innerHTML() { return e.markup ?? ''; }, set innerHTML(markup) { e.markup = markup; parts.clear(); },
    querySelector(selector) { if (!parts.has(selector)) parts.set(selector, element('button', { selector })); return parts.get(selector); },
    addEventListener(type, listener) { if (type === 'close') closing.push(listener); },
    focus() { focused = e; },
    showModal() { e.open = true; shown.push(e.id); e.querySelector('[data-close]').focus(); },
    // (What the page's boxes are asked, box-presses.ts: whether this one holds the page, and which of two comes first
    // in the page: 4, the other follows this one.)
    matches: selector => selector === 'dialog:modal' && e.tagName === 'DIALOG' && e.open,
    compareDocumentPosition: other => made.indexOf(other) > made.indexOf(e) ? 4 : 2,
    close() { if (!e.open) return; e.open = false; for (const listener of closing) listener({ type: 'close' }); },
    ...more,
  };
  made.push(e);
  return e;
}
const body = element('body'), view = element('canvas');
const document = {
  createElement: tag => element(tag), body, get activeElement() { return focused; },
  querySelector: () => null, querySelectorAll: () => [],
};
const window = { innerWidth: 1200, innerHeight: 900, removeEventListener() {},
  addEventListener: (type, listener, capture) => listeners.push({ type, listener, capture: capture === true || !!capture?.capture }) };
Object.assign(globalThis, { Element, HTMLElement, document, window });

/** A key where the focus is, as the browser sends it, and its own part: an Enter left to it clicks the focused button. */
function key(name, more = {}) {
  const target = focused ?? body;
  const event = { type: 'keydown', key: name, code: name, repeat: false, isComposing: false, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
    target, defaultPrevented: false, ...more,
    preventDefault() { event.defaultPrevented = true; }, stopPropagation() { event.stopped = true; }, stopImmediatePropagation() { event.halted = event.stopped = true; } };
  const heard = listeners.filter(entry => entry.type === event.type);
  for (const entry of heard.filter(e => e.capture)) { if (event.halted) break; entry.listener(event); }
  if (!event.stopped) for (const entry of heard.filter(e => !e.capture)) { if (event.halted) break; entry.listener(event); }
  if (event.type === 'keydown' && name === 'Enter' && !event.defaultPrevented) target.onclick?.({ currentTarget: target, target });
  return event;
}
const up = (name, more = {}) => key(name, { type: 'keyup', ...more });

// The page's order: the guard first, telling boxes apart by the boxes that hold the page (those Customize opens, asked
// themselves), as box-presses.ts does on the page; then customize, as main.ts makes it.
const { spendBoxPresses, boxesHoldingPage } = await load('box-presses');
spendBoxPresses(window, boxesHoldingPage);
const { createCustomize } = await load('customize');
const { keysFor } = await load('hotkeys');
const { restoreDefaultInterface } = await load('interface-config');
const commands = [{ id: 'rename-selection', label: 'Rename Selection', run() {} }, { id: 'frame-selection', label: 'Frame Selection', run() {} }];
const customize = createCustomize({ getCommands: () => commands, settingsContent: element('div'), canOpen: () => true,
  restoreFocus: () => view.focus(), report() {}, setLayoutEditing() {}, isLayoutEditing: () => false });
const section = made.find(e => e.tagName === 'SECTION');
const box = id => made.findLast(e => e.tagName === 'DIALOG' && e.id === id);
const message = box('customize').querySelector('.customize-message');
// Hotkeys' rows as it draws them, each with its ＋ Key (made afresh with each drawing, as the markup is).
const rowsBody = made.find(e => e.selector === '.customize-body'), rows = new Map();
rowsBody.querySelectorAll = selector => selector !== '[data-command]' ? [] : [...rowsBody.innerHTML.matchAll(/<tr data-command="([^"]+)"/g)].map(([, id]) => {
  const row = element('tr'); row.dataset.command = id; rows.set(id, row); return row;
});

for (const [name, button, id] of [['Hotkeys…', '#customize-keys', 'customize'], ['Marking menu…', '#customize-menu', 'customize'], ['Cheatsheet', '#open-cheatsheet', 'cheatsheet']]) {
  test(`Enter held down on Settings' ${name}: its box opens once and stays open, the focus on its Close, instead of opening and shutting at the repeat rate; a fresh Enter there shuts it, as before`, () => {
    const opener = section.querySelector(button);
    opener.focus(); shown.length = 0;
    key('Enter');
    assert.deepEqual([shown, box(id).open], [[id], true], 'the press opens it');
    for (let n = 0; n < 6; n++) {
      const repeat = key('Enter', { repeat: true });
      assert.equal(repeat.defaultPrevented, true, `repeat ${n + 1} clicks nothing`);
    }
    assert.deepEqual([shown, box(id).open], [[id], true], 'it opened once, and is open');
    assert.equal(focused, box(id).querySelector('[data-close]'), 'the focus on its Close, where the box put it');
    up('Enter');
    // Let go, and pressed again on its Close: it shuts, the focus back on the button, as before.
    key('Enter'); up('Enter');
    assert.deepEqual([box(id).open, focused, shown], [false, opener, [id]]);
  });
}

test('Hotkeys\' recorder: Enter held down on ＋ Key begins recording with its press, and its repeats are not taken as the new key; a fresh Enter is, as before', () => {
  try {
    section.querySelector('#customize-keys').focus();
    key('Enter'); up('Enter');
    assert.equal(box('customize').open, true);
    const plus = rows.get('frame-selection').querySelector('[data-key]');
    plus.focus();
    // Its press is the button's: recording begins.
    key('Enter');
    const waiting = 'Press the key or combination for Frame Selection · Escape cancels';
    assert.equal(message.textContent, waiting);
    for (let n = 0; n < 3; n++) {
      const repeat = key('Enter', { repeat: true });
      assert.equal(message.textContent, waiting, `repeat ${n + 1} is not recorded`);
      assert.equal(repeat.defaultPrevented, true, `repeat ${n + 1} is still the recorder's: it clicks nothing`);
    }
    assert.deepEqual([keysFor('rename-selection'), keysFor('frame-selection')], [['Enter'], ['F']], 'Enter still renames');
    up('Enter');
    // Pressed again while it records: Enter is recorded, as before.
    key('Enter'); up('Enter');
    assert.equal(message.textContent, 'Enter now runs Frame Selection (it ran Rename Selection).');
    assert.deepEqual([keysFor('rename-selection'), keysFor('frame-selection')], [[], ['F', 'Enter']]);
    // Escape while it records: its press leaves the keys as they are, and its repeats are the box's, as before (the
    // browser shuts the box on an Escape left to it).
    const again = rows.get('frame-selection').querySelector('[data-key]');
    again.onclick({ currentTarget: again });
    assert.equal(key('Escape').defaultPrevented, true);
    assert.equal(message.textContent, 'Unchanged.');
    const repeat = key('Escape', { repeat: true });
    assert.deepEqual([repeat.defaultPrevented, !!repeat.stopped], [false, false], 'the repeat reaches the box');
    up('Escape');
  } finally { box('customize').close(); restoreDefaultInterface(); }
});

test('the Marking menu editor\'s Hold key: Enter held down on it begins recording with its press, and its repeats are not taken as the held key; a fresh key is, as before', () => {
  try {
    section.querySelector('#customize-menu').focus();
    key('Enter'); up('Enter');
    assert.equal(box('customize').open, true);
    rowsBody.querySelector('[data-key="marking-menu"]').focus();
    key('Enter');
    const waiting = 'Press the key (one key, no Ctrl, Alt or Shift) for Marking menu (hold, flick, let go) · Escape cancels';
    assert.equal(message.textContent, waiting);
    for (let n = 0; n < 3; n++) {
      const repeat = key('Enter', { repeat: true });
      assert.equal(message.textContent, waiting, `repeat ${n + 1} is not recorded`);
      assert.equal(repeat.defaultPrevented, true, `repeat ${n + 1} clicks nothing`);
    }
    assert.deepEqual([keysFor('marking-menu'), keysFor('rename-selection')], [['X'], ['Enter']], 'the menu keeps X, and Enter still renames');
    up('Enter');
    key('v', { code: 'KeyV' }); up('v', { code: 'KeyV' });
    assert.equal(message.textContent, 'V now runs Marking menu (hold, flick, let go).');
    assert.deepEqual(keysFor('marking-menu'), ['V']);
  } finally { box('customize').close(); restoreDefaultInterface(); }
});

test('a key held down from before recording began, then recording begun by the mouse: its repeats are not the new key; one pressed with a key already held (Shift, then K) is, as before', () => {
  try {
    customize.openCustomize('keys');
    // K held down, then ＋ Key clicked: the repeats of the K already down are not recorded.
    key('k', { code: 'KeyK' });
    rows.get('frame-selection').querySelector('[data-key]').onclick({ currentTarget: rows.get('frame-selection').querySelector('[data-key]') });
    key('k', { code: 'KeyK', repeat: true });
    assert.equal(message.textContent, 'Press the key or combination for Frame Selection · Escape cancels');
    up('k', { code: 'KeyK' });
    // Shift held from before (a modifier alone waits for the key), then K pressed: Shift+K, as before.
    key('Shift', { code: 'ShiftLeft', shiftKey: true }); key('Shift', { code: 'ShiftLeft', shiftKey: true, repeat: true });
    key('K', { code: 'KeyK', shiftKey: true });
    assert.equal(message.textContent, 'Shift+K now runs Frame Selection.');
    up('K', { code: 'KeyK', shiftKey: true }); up('Shift', { code: 'ShiftLeft' });
  } finally { box('customize').close(); restoreDefaultInterface(); }
});
