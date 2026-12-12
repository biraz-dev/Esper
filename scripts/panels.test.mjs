import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

// Panels dragged by their titles (src/panels.ts, createPanels), on a stand-in
// page: the Scene list above the Inspector, docked at the right of a
// workspace 1100 by 720 pixels in a window 1200 by 800.

/** A stand-in page element, at `rect` on the screen. As in a browser, one taken out of the page (moved or removed) forgets where it was scrolled. */
function element(rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }) {
  const classes = new Set(), captured = new Set();
  const node = {
    id: '', children: [], dataset: {}, hidden: false, parentElement: null, textContent: '', title: '', className: '', scrollTop: 0, scrollLeft: 0, removals: 0,
    style: { removeProperty(name) { delete this[name]; } },
    classList: { add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name),
      toggle: (name, on) => (on ?? !classes.has(name)) ? classes.add(name) : classes.delete(name) },
    setAttribute() {}, getAttribute: () => null, querySelector: () => null,
    /** This or its nearest parent that matches one of the #ids or .classes in `selector`. */
    closest(selector) {
      const matches = item => selector.split(',').map(part => part.trim()).some(part => part.startsWith('#') ? item.id === part.slice(1)
        : part.startsWith('.') && (item.className.split(' ').includes(part.slice(1)) || item.classList.contains(part.slice(1))));
      for (let item = node; item; item = item.parentElement) if (matches(item)) return item;
      return null;
    },
    append(...nodes) { for (const child of nodes) { leave(child); child.parentElement = node; node.children.push(child); } },
    insertBefore(child) { node.append(child); }, replaceChildren() { for (const child of [...node.children]) leave(child); },
    getBoundingClientRect: () => rect,
    setPointerCapture: id => captured.add(id), hasPointerCapture: id => captured.has(id), releasePointerCapture: id => captured.delete(id),
  };
  return node;
}
/** An element taken out of the page (counted in its `removals`): it and everything in it go back to their tops. */
function leave(node) {
  const index = node.parentElement?.children.indexOf(node) ?? -1;
  if (index >= 0) { node.parentElement.children.splice(index, 1); node.removals++; }
  node.parentElement = null;
  const forget = item => { item.scrollTop = 0; item.scrollLeft = 0; item.children.forEach(forget); };
  forget(node);
}
const { createPanels } = await load('panels');
const { spendBoxPresses, showBox } = await load('box-presses');
// (The page asks its boxes themselves, not the whole page for one (src/box-presses.ts): this one, opened once, holds
// the page whenever the page made last says a box does.)
let latest = null;
showBox({ showModal() {}, isConnected: true, matches: selector => selector === 'dialog:modal' && !!latest?.holding });

/** `settings`: Settings too (floating, and hidden, as it starts). `holding` is the box that holds the page while one is
 * open (a dialog opened with showModal: Hotkeys, the cheatsheet), as the page's `dialog:modal`. `guarded`: the page's
 * first key listeners (box-presses.ts, main.ts's first import) listen before the panels'. */
function page({ settings = false, guarded = false } = {}) {
  const listeners = new Map();
  const box = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
  const workspace = element(box(0, 40, 1100, 720)), viewport = element(box(0, 40, 900, 720)), body = element();
  const panel = (rect, heading) => Object.assign(element(rect), { querySelector: () => heading });
  const headings = { outliner: element(box(900, 40, 200, 30)), inspector: element(box(900, 300, 200, 30)), settings: element(box(884, 48, 300, 30)) };
  const panels = { outliner: panel(box(900, 40, 200, 260), headings.outliner), inspector: panel(box(900, 300, 200, 460), headings.inspector),
    ...settings ? { settings: panel(box(884, 48, 300, 560), headings.settings) } : {} };
  // Each panel's scrolling list, as on the page: the Scene list, the Inspector's and Settings'.
  const areas = { 'object-list': element(), 'inspector-scroll': element(), 'settings-content': element() };
  for (const [id, area] of [['outliner', 'object-list'], ['inspector', 'inspector-scroll'], ['settings', 'settings-content']]) {
    areas[area].id = area;
    if (panels[id]) { panels[id].id = id; workspace.append(panels[id]); panels[id].append(areas[area]); }
  }
  const view = latest = { holding: null };
  Object.assign(globalThis, {
    document: { body, createElement: () => element(), getElementById: id => panels[id] ?? areas[id] ?? null,
      querySelector: selector => ({ '.workspace': workspace, '#viewport': viewport })[selector] ?? null, querySelectorAll: () => [] },
    window: { addEventListener(type, listener) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(listener); } },
    innerWidth: 1200, innerHeight: 800, MutationObserver: class { observe() {} }, HTMLDialogElement: class {}, HTMLInputElement: class {},
  });
  if (guarded) spendBoxPresses(globalThis.window, () => view.holding ? [view.holding] : []);
  const layout = createPanels();
  const send = (type, event) => { for (const listener of listeners.get(type) ?? []) listener({ preventDefault() {}, ...event }); };
  return Object.assign(view, {
    layout, panels, areas, send, workspace,
    /** A key as the window's listeners hear it (in the order they were added, the panels' first, then `after`: those
     * added later, as Hotkeys' recorder is), and what they did with it. `more`: the rest of the event (`repeat`, one of a
     * held key's repeats; `type`, 'keyup' for its letting go). */
    key(key, target = body, after = [], more = {}) {
      const calls = { prevented: 0, stopped: 0 };
      let stopped = false;
      const event = { key, code: key, repeat: false, target, ...more, preventDefault() { calls.prevented++; }, stopPropagation() { calls.stopped++; },
        stopImmediatePropagation() { calls.stopped++; stopped = true; } };
      for (const listener of [...listeners.get(more.type ?? 'keydown') ?? [], ...after]) { if (stopped) break; listener(event); }
      return calls;
    },
    /** A pointer pressed on a panel's title. */
    down: (id, pointerId, x, y) => headings[id].onpointerdown({ button: 0, pointerId, clientX: x, clientY: y, target: headings[id], preventDefault() {} }),
    move: (pointerId, x, y) => send('pointermove', { pointerId, clientX: x, clientY: y }),
    /** The title's capture of the pointer goes (the browser lets it go after a release, a touch's own as much as one asked for). */
    lose: (id, pointerId) => { headings[id].releasePointerCapture(pointerId); headings[id].onlostpointercapture({ pointerId, target: headings[id] }); },
    /** Let go: the release, then the capture goes. */
    up(id, pointerId, x, y) { send('pointerup', { pointerId, clientX: x, clientY: y }); this.lose(id, pointerId); },
  });
}

test('a panel dragged by its title with one finger is the one that moves, whichever finger lifts first when a second touches another title', () => {
  // The second finger lifts first.
  let view = page();
  view.down('outliner', 1, 1000, 50); view.move(1, 980, 60); view.move(1, 500, 400);
  view.down('inspector', 2, 1000, 310); view.move(2, 990, 320);
  view.up('inspector', 2, 990, 320);
  assert.equal(view.layout.isFloating('inspector'), false, 'the Inspector stays where it was');
  view.up('outliner', 1, 500, 400);
  assert.equal(view.layout.isFloating('outliner'), true, 'the Scene list floats where it was dropped');
  // The first finger lifts first.
  view = page();
  view.down('outliner', 1, 1000, 50); view.move(1, 980, 60); view.move(1, 500, 400);
  view.down('inspector', 2, 1000, 310);
  view.up('outliner', 1, 500, 400);
  assert.equal(view.layout.isFloating('outliner'), true, 'the Scene list floats where it was dropped');
  view.move(2, 600, 500); view.up('inspector', 2, 600, 500);
  assert.equal(view.layout.isFloating('inspector'), false, 'the second finger moved nothing');
});

test('one pointer\'s drag of a panel goes as before: dropped where it is let go; its capture lost with no release leaves it where it was', () => {
  let view = page();
  view.down('inspector', 1, 1000, 310); view.move(1, 500, 400); view.up('inspector', 1, 500, 400);
  assert.equal(view.layout.isFloating('inspector'), true);
  view = page();
  view.down('inspector', 1, 1000, 310); view.move(1, 500, 400);
  view.lose('inspector', 1);
  view.up('inspector', 1, 500, 400);
  assert.equal(view.layout.isFloating('inspector'), false);
});

test('Escape while a box that holds the page is open over floating Settings (Hotkeys or the cheatsheet, opened from it) is the box\'s: Settings stays, and the key goes on to Hotkeys\' recorder', () => {
  const view = page({ settings: true });
  view.layout.show('settings');
  assert.equal(view.panels.settings.hidden, false, 'Settings floats, shown');
  // Reached by keyboard alone (Tab to Hotkeys…, Enter), no press outside Settings has hidden it. With the box open, an
  // Escape from a button in it (+ Key, recording a key), and from the page (Hotkeys' rows redrawn under the focus).
  view.holding = { open: true };
  let recorded = 0;
  const recorder = event => { if (event.key === 'Escape') recorded++; };
  for (const target of [{ tagName: 'BUTTON' }, globalThis.document.body]) {
    assert.deepEqual(view.key('Escape', target, [recorder]), { prevented: 0, stopped: 0 }, 'nothing keeps the box open');
    assert.equal(view.panels.settings.hidden, false, 'Settings stays');
  }
  assert.equal(recorded, 2, 'Hotkeys\' recorder hears each Escape');
  // The box closed: Escape hides floating Settings, as before, and is Settings' alone.
  view.holding = null;
  assert.deepEqual(view.key('Escape', globalThis.document.body, [recorder]), { prevented: 1, stopped: 1 });
  assert.equal(view.panels.settings.hidden, true);
  assert.equal(recorded, 2);
});

test('Escape held down in Hotkeys or the cheatsheet, opened from floating Settings: once the box has closed, its repeats are spent and Settings stays; pressed again, Escape hides it as before', () => {
  const view = page({ settings: true, guarded: true });
  view.layout.show('settings');
  // Hotkeys opened from Settings by keyboard (Tab to Hotkeys…, Enter), and Escape held down on a button in it. The first
  // press is the box's, which the browser closes, the focus going back to Hotkeys… in Settings.
  view.holding = { open: true };
  let recorded = 0;
  const recorder = event => { if (event.key === 'Escape') recorded++; };
  assert.deepEqual(view.key('Escape', { tagName: 'BUTTON' }, [recorder]), { prevented: 0, stopped: 0 }, 'the first press is the box\'s');
  view.holding = null;
  for (let n = 0; n < 3; n++) {
    assert.deepEqual(view.key('Escape', { tagName: 'BUTTON' }, [recorder], { repeat: true }), { prevented: 1, stopped: 1 }, `repeat ${n + 1} is spent`);
    assert.equal(view.panels.settings.hidden, false, 'Settings stays');
  }
  assert.equal(recorded, 1, 'nothing after hears the repeats');
  view.key('Escape', { tagName: 'BUTTON' }, [], { type: 'keyup' });
  // Pressed again: Escape hides floating Settings, as before, and is Settings' alone.
  assert.deepEqual(view.key('Escape', globalThis.document.body, [recorder]), { prevented: 1, stopped: 1 });
  assert.equal(view.panels.settings.hidden, true);
  assert.equal(recorded, 1);
  // With no box open, a held Escape's repeats reach Settings as before: shown again, the first repeat hides it.
  view.layout.show('settings');
  assert.equal(view.panels.settings.hidden, false);
  assert.deepEqual(view.key('Escape', globalThis.document.body, [recorder], { repeat: true }), { prevented: 1, stopped: 1 });
  assert.equal(view.panels.settings.hidden, true, 'a repeat of a press begun with no box open is Settings\', as before');
});

// A panel taken out of the page goes back to the top of its list, and a press
// under way on it brings no click. Each render took every docked panel out and
// put it back: with Settings moved aside, a press on the Scene list closes it,
// so the row pressed was never selected.
test('opening or closing Settings, the window resized while it is open and a press that closes it take no docked panel out of the page and leave the lists where they were scrolled', () => {
  const view = page({ settings: true }), list = view.areas['object-list'], inspector = view.areas['inspector-scroll'];
  const docked = [view.panels.outliner, view.panels.inspector], removals = docked.map(panel => panel.removals);
  const scrolled = () => [list.scrollTop, inspector.scrollTop];
  list.scrollTop = 200; inspector.scrollTop = 150;
  view.layout.show('settings');
  assert.equal(view.panels.settings.hidden, false, 'Settings opened');
  assert.deepEqual(scrolled(), [200, 150], 'opening Settings');
  view.send('resize', {});
  assert.deepEqual(scrolled(), [200, 150], 'the window resized with Settings open');
  // A press inside Settings leaves it open, as before; one on the Scene list closes it.
  view.send('pointerdown', { target: view.areas['settings-content'] });
  assert.equal(view.panels.settings.hidden, false, 'a press inside Settings leaves it open');
  view.send('pointerdown', { target: list });
  assert.equal(view.panels.settings.hidden, true, 'a press on the Scene list closes Settings');
  assert.deepEqual(scrolled(), [200, 150], 'a press on the Scene list that closes Settings');
  view.layout.toggle('settings'); view.layout.toggle('settings');
  assert.deepEqual(scrolled(), [200, 150], 'Settings opened and closed again');
  assert.deepEqual(docked.map(panel => panel.removals), removals, 'no docked panel was taken out of the page');
});

test('a docked Settings opened and closed, or the Inspector hidden and shown, leaves the Scene list where it was; a panel shown again starts at its top, as before', () => {
  const view = page({ settings: true }), list = view.areas['object-list'], inspector = view.areas['inspector-scroll'];
  // Settings docked at the left edge (dragged there by its title).
  view.layout.show('settings'); view.down('settings', 1, 900, 60); view.move(1, 30, 400); view.up('settings', 1, 30, 400);
  assert.equal(view.layout.isFloating('settings'), false, 'Settings docked');
  list.scrollTop = 200; inspector.scrollTop = 150;
  view.layout.toggle('settings');
  assert.deepEqual([list.scrollTop, inspector.scrollTop], [200, 150], 'the docked Settings closed');
  view.layout.toggle('settings');
  assert.deepEqual([list.scrollTop, inspector.scrollTop], [200, 150], 'the docked Settings opened');
  view.layout.hide('inspector');
  assert.equal(list.scrollTop, 200, 'the Inspector hidden');
  view.layout.show('inspector');
  assert.deepEqual([list.scrollTop, inspector.scrollTop], [200, 0], 'the Inspector shown again');
});

/** Each dock as laid out: its columns' panels, then its hidden panels; and whether it shows. */
const docks = view => Object.fromEntries(view.workspace.children.filter(child => child.className === 'panel-dock').map(dock => [dock.dataset.side,
  `${dock.hidden ? 'hidden' : 'shown'}: ${dock.children.map(child => child.className === 'panel-column'
    ? `[${child.dataset.column}: ${child.children.map(panel => panel.id).join(', ')}]` : `${child.id} (hidden)`).join(' ') || 'empty'}`]));

test('docking, stacking, side by side, floating, hiding and Reset lay the docks out as before', () => {
  const view = page({ settings: true }), seen = [];
  const drag = (id, [x, y], [toX, toY]) => { view.down(id, 1, x, y); view.move(1, toX, toY); view.up(id, 1, toX, toY); };
  const note = step => seen.push({ step, ...docks(view) });
  note('as first laid out');
  view.layout.hide('inspector'); note('the Inspector hidden');
  view.layout.show('inspector'); note('shown again');
  drag('inspector', [1000, 310], [450, 400]); note('floated over the view');
  drag('inspector', [1000, 310], [30, 400]); note('docked at the left edge');
  drag('inspector', [1000, 310], [910, 100]); note('beside the Scene list');
  drag('inspector', [1000, 310], [1000, 250]); note('stacked below it');
  view.layout.show('settings'); note('Settings opened'); view.layout.hide('settings'); note('closed');
  view.layout.reset(); note('Reset');
  assert.deepEqual(seen, [
    { step: 'as first laid out', left: 'hidden: empty', right: 'shown: [0: outliner, inspector]' },
    { step: 'the Inspector hidden', left: 'hidden: empty', right: 'shown: [0: outliner] inspector (hidden)' },
    { step: 'shown again', left: 'hidden: empty', right: 'shown: [0: outliner, inspector]' },
    { step: 'floated over the view', left: 'hidden: empty', right: 'shown: [0: outliner]' },
    { step: 'docked at the left edge', left: 'shown: [0: inspector]', right: 'shown: [0: outliner]' },
    { step: 'beside the Scene list', left: 'hidden: empty', right: 'shown: [0: inspector] [1: outliner]' },
    { step: 'stacked below it', left: 'hidden: empty', right: 'shown: [1: outliner, inspector]' },
    { step: 'Settings opened', left: 'hidden: empty', right: 'shown: [1: outliner, inspector]' },
    { step: 'closed', left: 'hidden: empty', right: 'shown: [1: outliner, inspector]' },
    { step: 'Reset', left: 'hidden: empty', right: 'shown: [0: outliner, inspector]' },
  ]);
  assert.equal(view.panels.inspector.parentElement.className, 'panel-column', 'the Inspector back in its dock');
});
