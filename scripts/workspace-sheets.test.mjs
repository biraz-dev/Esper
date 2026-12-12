import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

// The workspace's panels that drop from the bars (src/workspace.ts, createWorkspace: Create, View, Project and the
// rest) on a stand-in page: the Create panel and its button, the listeners the panels give the window. `holding` is
// the box that holds the page while one is open (a dialog opened with showModal: Contour or Emboss, opened from the
// Create panel kept open), as the page's `dialog:modal`.
const listeners = {};
let holding = null;
// (The page asks its boxes themselves, not the whole page for one (src/box-presses.ts): this one, opened once, holds
// the page whenever `holding` says so.)
(await load('box-presses')).showBox({ showModal() {}, isConnected: true, matches: selector => selector === 'dialog:modal' && !!holding });
const rect = () => ({ left: 0, top: 0, right: 300, bottom: 400, width: 300, height: 400 });
class Element {
  constructor(tag) { this.tagName = tag; }
  // (Itself, if a selector of the list names its tag: no parents to look in.)
  closest(selectors) { return selectors.split(',').some(selector => selector.trim().toUpperCase() === this.tagName) ? this : null; }
}
class Dialog extends Element {
  constructor(id) { super('DIALOG'); this.id = id; this.hidden = true; this.open = false; this.style = {}; this.inside = new Set(); }
  show() { this.open = true; }
  close() { this.open = false; }
  contains(node) { return node === this || this.inside.has(node); }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  getBoundingClientRect() { return rect(); }
  focus() {}
}
const create = new Dialog('create-sheet');
const trigger = { id: 'create-menu', dataset: { sheet: 'create-sheet' }, disabled: false, setAttribute() {}, removeAttribute() {}, closest: () => null, getBoundingClientRect: rect };
Object.assign(globalThis, {
  Element, HTMLDialogElement: Dialog, innerWidth: 1200, innerHeight: 800,
  document: {
    getElementById: id => id === 'create-sheet' ? create : null,
    querySelector: selector => selector === '[data-sheet="create-sheet"]' ? trigger : null,
    querySelectorAll: selector => selector === 'dialog.workspace-sheet' ? [create] : selector === '[data-sheet]' ? [trigger] : [],
  },
  window: { innerWidth: 1200, innerHeight: 800, addEventListener: (type, listener) => (listeners[type] ??= []).push(listener) },
});
const { createWorkspace } = await load('workspace');
const workspace = createWorkspace({ canvas: { focus() {}, getBoundingClientRect: rect }, canOpen: () => true });
/** A key as the window's listeners hear it, and what they did with it. */
function key(name, target) {
  const calls = { prevented: 0, stopped: 0 };
  const event = { key: name, code: name === ' ' ? 'Space' : name, target, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false,
    preventDefault() { calls.prevented++; }, stopImmediatePropagation() { calls.stopped++; } };
  for (const listener of listeners.keydown ?? []) listener(event);
  return calls;
}

test('keys while a box that holds the page is open over a panel kept open (Contour or Emboss from Create) are the box\'s: the panel stays; with none open, Escape closes the panel as before', () => {
  workspace.open('create-sheet');
  assert.equal(workspace.isOpen, true); assert.equal(create.open, true);
  // Keep open ticked, Contour pressed: its box opens over the Create panel. Escape in its fields, on the box, or on the
  // page closes the box (the browser does, when nothing prevents the key); Space there is the box's too.
  holding = Object.assign(new Dialog('contour-dialog'), { open: true });
  try {
    for (const target of [new Element('INPUT'), holding, new Element('BODY')]) for (const typed of ['Escape', ' ']) {
      assert.deepEqual(key(typed, target), { prevented: 0, stopped: 0 }, `${typed === ' ' ? 'Space' : typed} on ${target.tagName}: the box's`);
      assert.equal(workspace.isOpen, true, 'the Create panel stays');
    }
  } finally { holding = null; }
  // The box closed: Escape closes the panel, as before, and is the panel's alone.
  assert.deepEqual(key('Escape', new Element('BODY')), { prevented: 1, stopped: 1 });
  assert.equal(workspace.isOpen, false); assert.equal(create.open, false);
});
