import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

// Layout edit mode (src/layout-editor.ts, createLayoutEditor) on a stand-in page: the elements it makes, the listeners
// it gives the window, nothing drawn. A part of an element's markup is made as it is asked for. `holding` is the box
// that holds the page while one is open (a dialog opened with showModal: the cheatsheet, Hotkeys), as the page's
// `dialog:modal`.
const listeners = {};
let holding = null;
// (The page asks its boxes themselves, not the whole page for one (src/box-presses.ts): this one, opened once, holds
// the page whenever `holding` says so.)
(await load('box-presses')).showBox({ showModal() {}, isConnected: true, matches: selector => selector === 'dialog:modal' && !!holding });
function element(tag) {
  const classes = new Set(), parts = new Map(), e = {
    tagName: tag.toUpperCase(), id: '', className: '', textContent: '', hidden: false, dataset: {}, style: {}, children: [],
    classList: { add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name),
      toggle: (name, on = !classes.has(name)) => on ? classes.add(name) : classes.delete(name) },
    setAttribute() {}, getAttribute: () => null, removeAttribute() {}, addEventListener() {},
    append(...nodes) { e.children.push(...nodes); }, replaceChildren() { e.children = []; }, contains: node => node === e,
    set innerHTML(_) { parts.clear(); },
    querySelector(selector) { if (!parts.has(selector)) parts.set(selector, element('span')); return parts.get(selector); },
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 900, bottom: 700, width: 900, height: 700 }),
  };
  return e;
}
const body = element('body');
Object.assign(globalThis, {
  Element: class {}, MutationObserver: class { observe() {} disconnect() {} }, ResizeObserver: class { observe() {} disconnect() {} },
  document: { body, createElement: element, querySelector: () => null, querySelectorAll: () => [] },
  window: { addEventListener: (type, listener) => (listeners[type] ??= []).push(listener) },
});
const { createLayoutEditor } = await load('layout-editor');
const said = [];
const layout = createLayoutEditor({ getCommands: () => [], viewport: element('main'), report: text => said.push(text), canRun: () => true });
/** A key as the window's listeners hear it, and whether one prevented it. */
function key(name, target = body) {
  let prevented = false;
  const event = { key: name, target, preventDefault() { prevented = true; }, stopImmediatePropagation() {} };
  for (const listener of listeners.keydown ?? []) listener(event);
  return prevented;
}

test('Escape while a box that holds the page is open (the cheatsheet, Hotkeys) is the box\'s: layout editing goes on; with none open, Escape finishes it as before', () => {
  layout.setEditing(true);
  assert.equal(layout.editing, true);
  assert.equal(body.classList.contains('layout-editing'), true);
  // The cheatsheet opened over it (its key, or Settings → Interface → Cheatsheet): Escape in it, on it, or on the page
  // (Hotkeys' rows redrawn under the focus) closes the box, which the browser does when nothing prevents the key.
  holding = { open: true };
  try {
    for (const target of [{ tagName: 'BUTTON' }, { tagName: 'DIALOG' }, body]) {
      assert.equal(key('Escape', target), false, 'nothing keeps the box open');
      assert.equal(layout.editing, true, 'layout editing goes on');
    }
  } finally { holding = null; }
  assert.equal(said.at(-1), 'Editing layout · drag buttons to rearrange, or onto the viewport to pin them on its grid · drag a pin off to remove · Escape or Done finishes');
  // The box closed: Escape finishes editing, as before, in its own words.
  assert.equal(key('Escape'), true);
  assert.equal(layout.editing, false);
  assert.equal(body.classList.contains('layout-editing'), false);
  assert.equal(said.at(-1), 'Layout saved');
  // Not editing, Escape is none of its business.
  assert.equal(key('Escape'), false);
});
