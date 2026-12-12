import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

// The Emboss and Contour windows (relief-dialog.ts, contour-dialog.ts): Create makes one, and nothing else does.
// A stand-in for the page's <dialog>, as the HTML rule has it: showModal() leaves `returnValue` as it was, close(value)
// sets it only when a value is given, and a close with no value (Escape, the back gesture: "close the dialog with
// null", as Firefox and Safari do it) keeps the last one. Chromium 153 happens to set '' on Escape instead.
function installDialogPage() {
  const fields = new Map(), dialogs = [];
  const field = id => {
    if (!fields.has(id)) {
      const listeners = {};
      fields.set(id, {
        id, value: '', checked: false, hidden: false, textContent: '', label: { hidden: false },
        get valueAsNumber() { return this.value.trim() === '' ? NaN : Number(this.value); },
        closest() { return this.label; },
        addEventListener(type, listener) { (listeners[type] ??= []).push(listener); },
        dispatchEvent(event) { for (const listener of listeners[event.type] ?? []) listener(event); return true; },
        click() { this.dispatchEvent({ type: 'click' }); },
      });
    }
    return fields.get(id);
  };
  const document = {
    body: { append() {} },
    createElement() {
      const listeners = {};
      const dialog = {
        id: '', open: false, returnValue: '', innerHTML: '',
        setAttribute() {},
        querySelector: selector => field(selector.replace(/^#/, '')),
        addEventListener(type, listener) { (listeners[type] ??= []).push(listener); },
        showModal() { this.open = true; },
        close(value) {
          if (!this.open) return;
          this.open = false;
          if (value !== undefined && value !== null) this.returnValue = value;
          for (const listener of listeners.close ?? []) listener({ type: 'close' });
        },
      };
      dialogs.push(dialog);
      return dialog;
    },
  };
  const before = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: document, configurable: true, writable: true });
  return {
    field, get dialog() { return dialogs.at(-1); },
    /** Create, as a press on it submits the form: its click, then the form closes with its value. */
    create(id) { field(id).click(); this.dialog.close('create'); },
    remove() { if (before) Object.defineProperty(globalThis, 'document', before); else delete globalThis.document; },
  };
}

const { createReliefDialog } = await load('relief-dialog');
const { createContourDialog } = await load('contour-dialog');

for (const [name, make, createId] of [['Emboss', createReliefDialog, 'relief-create'], ['Contour', createContourDialog, 'contour-create']]) {
  test(`${name}: Escape after an earlier Create makes nothing, and Create still makes one each time`, () => {
    const page = installDialogPage();
    try {
      const made = [];
      const window = make({ onCreate: settings => made.push(settings), isBusy: () => false });
      window.open(); page.create(createId);
      assert.equal(made.length, 1, 'Create makes one');
      // Opened again and backed out of with Escape (or the back gesture): a close with no value.
      window.open(); page.dialog.close();
      assert.equal(made.length, 1, 'Escape makes nothing, though Create was pressed the time before');
      // Cancel makes nothing either; Create, pressed again, makes one more.
      window.open(); page.dialog.close('cancel');
      assert.equal(made.length, 1, 'Cancel makes nothing');
      window.open(); page.create(createId);
      assert.equal(made.length, 2, 'Create makes one each time');
      // Escape as the first thing, before any Create, makes nothing as before.
      const fresh = [];
      const other = make({ onCreate: settings => fresh.push(settings), isBusy: () => false });
      other.open(); page.dialog.close();
      assert.equal(fresh.length, 0);
    } finally { page.remove(); }
  });
}
