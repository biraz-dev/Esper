import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

// The Emboss and Contour dialogs (relief-dialog.ts, contour-dialog.ts) on a
// stand-in page: their fields upgraded as the page upgrades every number
// field (upgradeNumberInput, which makes them text fields, so a browser no
// longer holds them to their min), and a press on a button as a browser
// takes it: the click, then, unless the click was called off, the form's
// submission, which closes the dialog with the button's value unless a field
// says why it is invalid.

const { upgradeNumberInput } = await load('number-input');
const { createReliefDialog } = await load('relief-dialog');
const { createContourDialog } = await load('contour-dialog');
const { DEFAULT_RELIEF } = await load('relief');
const { DEFAULT_CONTOUR } = await load('contour');

class Element {
  constructor(tag) {
    this.tagName = tag.toUpperCase(); this.attributes = {}; this.listeners = {}; this.dataset = {};
    this.id = ''; this.value = ''; this.textContent = ''; this.title = ''; this.hidden = false; this.checked = false;
    this.placeholder = ''; this.validationMessage = ''; this.children = new Map(); this.label = null;
    this.classList = { add() {} };
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  addEventListener(type, listener) { (this.listeners[type] ??= []).push(listener); }
  dispatchEvent(event) { for (const listener of this.listeners[event.type] ?? []) listener(event); return !event.defaultPrevented; }
  setCustomValidity(message) { this.validationMessage = message; }
  reportValidity() { return !this.validationMessage; }
  closest() { return this.label ??= new Element('label'); }
  // The markup's elements with an id, made as the dialog's own.
  set innerHTML(html) {
    for (const [, tag, attributes] of html.matchAll(/<(\w+)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*>/g)) {
      const found = Object.fromEntries([...attributes.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([, name, value]) => [name, value ?? '']));
      if (!found.id) continue;
      const element = new Element(tag);
      for (const [name, value] of Object.entries(found)) element.setAttribute(name, value);
      Object.assign(element, { id: found.id, hidden: 'hidden' in found, type: found.type ?? '', min: found.min ?? '', max: found.max ?? '', step: found.step ?? '', value: found.value ?? '' });
      for (const [name, value] of Object.entries(found)) if (name.startsWith('data-')) element.dataset[name.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = value;
      this.children.set(`#${found.id}`, element);
    }
  }
  querySelector(selector) { return this.children.get(selector) ?? null; }
  showModal() { this.open = true; }
}

/** A dialog made by `create` on the stand-in page. */
function page(create) {
  const before = { document: globalThis.document, setTimeout: globalThis.setTimeout };
  const dialogs = [];
  globalThis.document = { createElement: tag => { const element = new Element(tag); if (tag === 'dialog') dialogs.push(element); return element; }, body: { append() {} } };
  // (A refused expression's message clears itself after a while: not run here.)
  globalThis.setTimeout = () => 0;
  const created = [];
  try {
    const made = create({ onCreate: settings => created.push(settings), isBusy: () => false });
    const dialog = dialogs[0], $ = id => dialog.querySelector(`#${id}`);
    const fields = [...dialog.children.values()].filter(element => element.tagName === 'INPUT' && element.type === 'number');
    for (const input of fields) upgradeNumberInput(input, () => 'mm');
    return {
      dialog, created, $, open: () => made.open(),
      /** Types `text` into the field `id`, as a person does: focus, the text, then the change as it is left. */
      type(id, text) { const input = $(id); input.dispatchEvent({ type: 'focus' }); input.value = text; input.dispatchEvent({ type: 'input' }); input.dispatchEvent({ type: 'change' }); },
      key(id, key) { $(id).dispatchEvent({ type: 'keydown', key, preventDefault() {} }); },
      choose(id, value) { $(id).value = value; $(id).onchange?.(); },
      /** A press on the button `id`. */
      press(id) {
        const button = $(id), click = { type: 'click', defaultPrevented: false, preventDefault() { click.defaultPrevented = true; } };
        button.dispatchEvent(click);
        if (click.defaultPrevented || fields.some(input => input.validationMessage)) return;
        dialog.returnValue = button.value; dialog.open = false;
        dialog.dispatchEvent({ type: 'close' });
      },
      /** What the dialog says: its status lines, and any field's own message. */
      said: () => [...dialog.children.values()].filter(element => (element.getAttribute('role') === 'status' && !element.hidden && element.textContent) || element.validationMessage)
        .map(element => element.validationMessage || element.textContent).join(' · '),
      close() { Object.assign(globalThis, before); },
    };
  } catch (error) { Object.assign(globalThis, before); throw error; }
}

test('Emboss stays open and says why when a size cannot be made', () => {
  const emboss = page(createReliefDialog);
  try {
    emboss.open();
    emboss.type('relief-base', '0');
    emboss.press('relief-create');
    assert.equal(emboss.dialog.open, true, 'still open, the value as typed');
    assert.match(emboss.said(), /Plate thickness/, 'the reason, naming the field');
    assert.deepEqual(emboss.created, [], 'nothing made');
    assert.equal(emboss.$('relief-base').value, '0');
    // Put right, it is made at once.
    emboss.type('relief-base', '0.3');
    emboss.press('relief-create');
    assert.equal(emboss.dialog.open, false);
    assert.deepEqual(emboss.created, [{ ...DEFAULT_RELIEF, base: 0.3 }]);
    // A step down from 0 goes below it: said too. (A size box steps 1 mm.)
    emboss.open();
    assert.equal(emboss.said(), '', 'nothing said on opening again');
    emboss.type('relief-depth', '0');
    emboss.key('relief-depth', 'ArrowDown');
    assert.equal(emboss.$('relief-depth').value, '-1');
    emboss.press('relief-create');
    assert.equal(emboss.dialog.open, true);
    assert.match(emboss.said(), /Relief depth/);
    emboss.type('relief-depth', '0.2'); emboss.type('relief-margin', '');
    emboss.press('relief-create');
    assert.match(emboss.said(), /Margin/, 'an empty box is no size');
    assert.equal(emboss.created.length, 1);
  } finally { emboss.close(); }
});

test('Emboss with sizes it takes is made exactly as before', () => {
  const emboss = page(createReliefDialog);
  try {
    emboss.open();
    emboss.press('relief-create');
    assert.deepEqual(emboss.created, [{ ...DEFAULT_RELIEF }]);
    emboss.open();
    emboss.choose('relief-method', 'heightmap');
    emboss.type('relief-depth', '0'); emboss.type('relief-margin', '0'); emboss.type('relief-base', '2 * 0.25');
    emboss.press('relief-create');
    assert.deepEqual(emboss.created[1], { ...DEFAULT_RELIEF, method: 'heightmap', depth: 0, margin: 0, base: 0.5 });
    assert.equal(emboss.said(), '');
  } finally { emboss.close(); }
});

test('Contour stays open and says why when a size cannot be made', () => {
  const contour = page(createContourDialog);
  try {
    contour.open();
    contour.type('contour-height', '0');
    contour.press('contour-create');
    assert.equal(contour.dialog.open, true);
    assert.match(contour.said(), /Height/);
    assert.deepEqual(contour.created, []);
    // (Back to the height it starts with: 25 mm.)
    contour.type('contour-height', '25');
    contour.choose('contour-mode', 'cutter');
    contour.type('contour-wall', '0');
    contour.press('contour-create');
    assert.equal(contour.dialog.open, true);
    assert.match(contour.said(), /Wall/);
    assert.deepEqual(contour.created, []);
    contour.type('contour-wall', '2 * 0.05');
    contour.press('contour-create');
    assert.equal(contour.dialog.open, false);
    assert.deepEqual(contour.created, [{ ...DEFAULT_CONTOUR, mode: 'cutter', wall: 0.1 }]);
    contour.open();
    assert.equal(contour.said(), '', 'nothing said on opening again');
  } finally { contour.close(); }
});

test('a solid Contour is not held up by the hidden Wall box', () => {
  const contour = page(createContourDialog);
  try {
    contour.open();
    contour.choose('contour-mode', 'cutter');
    contour.type('contour-wall', '0');
    contour.choose('contour-mode', 'extrusion');
    assert.equal(contour.$('contour-wall-label').hidden, true, 'the Wall box is hidden');
    contour.press('contour-create');
    assert.equal(contour.dialog.open, false);
    assert.deepEqual(contour.created, [{ ...DEFAULT_CONTOUR }], 'made, with the wall as it was');
    contour.open();
    assert.equal(contour.$('contour-wall').value, String(DEFAULT_CONTOUR.wall));
  } finally { contour.close(); }
});

test('Contour with sizes it takes is made exactly as before', () => {
  const contour = page(createContourDialog);
  try {
    contour.open();
    contour.press('contour-create');
    assert.deepEqual(contour.created, [{ ...DEFAULT_CONTOUR }]);
    contour.open();
    contour.type('contour-offset', '-0.5'); contour.type('contour-height', '3');
    contour.press('contour-create');
    assert.deepEqual(contour.created[1], { ...DEFAULT_CONTOUR, offset: -0.5, height: 3 });
    // Cancel closes, making nothing.
    contour.open();
    contour.type('contour-height', '0');
    contour.press('contour-cancel');
    assert.equal(contour.dialog.open, false);
    assert.equal(contour.created.length, 2);
  } finally { contour.close(); }
});
