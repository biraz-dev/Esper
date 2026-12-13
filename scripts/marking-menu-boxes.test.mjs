import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { load } from './load-typescript.mjs';

// A box that holds the page, opened while the marking menu was open (a right-click on the view leaves it open), lay
// over the menu, and the first Escape closed the menu beneath it: the box stayed, and a second Escape was needed. So
// while the menu is open the keys that open such a box wait, as the cheatsheet's now does: Shift+? (the cheatsheet),
// Space (Search, from which Contour, Emboss or Rename would open), and a key given in Hotkeys to Contour, Emboss or
// Rename Selection (main.ts; Rename's own key in page-keys.test.mjs). With the menu shut each opens its box as before.
// The real menu and boxes on a stand-in page, each wired as main.ts wires it (its passage cut from main.ts).

class Element {}
class HTMLElement extends Element {}
const made = [], listeners = [];
/** A stand-in element: a part of its markup is made as it is asked for. */
function element(tag) {
  const classes = new Set(), parts = new Map();
  const e = {
    __proto__: HTMLElement.prototype, tagName: tag.toUpperCase(), id: '', className: '', type: '', title: '', textContent: '', value: '', hidden: false, tabIndex: 0,
    dataset: {}, attributes: {}, children: [], style: { setProperty() {} }, offsetWidth: 0, isConnected: true, open: false,
    classList: { add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name),
      toggle: (name, on = !classes.has(name)) => on ? classes.add(name) : classes.delete(name) },
    setAttribute(name, value) { e.attributes[name] = String(value); }, getAttribute: name => e.attributes[name] ?? null,
    removeAttribute(name) { delete e.attributes[name]; },
    append(...nodes) { e.children.push(...nodes); }, insertBefore(node) { e.children.push(node); }, replaceChildren() { e.children = []; },
    get innerHTML() { return e.markup ?? ''; }, set innerHTML(markup) { e.markup = markup; parts.clear(); },
    querySelector(selector) { if (!parts.has(selector)) parts.set(selector, Object.assign(element('span'), { selector })); return parts.get(selector); },
    querySelectorAll: () => [], addEventListener() {}, contains: node => node === e || [...parts.values()].includes(node),
    remove() {}, focus() {}, show() { e.open = true; }, showModal() { e.open = true; }, close() { e.open = false; }, scrollIntoView() {}, setSelectionRange() {},
    // (A field's label, as Emboss hides some by their labels; nothing else holds an element.)
    closest: selector => selector === 'label' ? (e.label ??= element('label')) : null,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 1200, bottom: 900, width: 1200, height: 900 }),
  };
  made.push(e);
  return e;
}
// (Settings' content, where customize puts its Interface section; nothing else of the page is asked for.)
const settingsContent = element('div');
const document = { createElement: element, createElementNS: (_space, tag) => element(tag), body: element('body'), activeElement: null,
  querySelector: selector => selector === '#settings-content' ? settingsContent : null };
Object.assign(globalThis, {
  Element, HTMLElement, document,
  window: { innerWidth: 1200, innerHeight: 900, addEventListener: (type, listener, capture) => listeners.push({ type, listener, capture: capture === true || !!capture?.capture }),
    removeEventListener() {} },
});
/** A key on the view, as the browser sends it to the window's listeners: those at capture first, in the order added. */
const canvas = element('canvas');
function key(name, more = {}) {
  const event = { type: 'keydown', key: name, code: '', repeat: false, isComposing: false, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
    target: canvas, defaultPrevented: false, ...more,
    preventDefault() { event.defaultPrevented = true; }, stopPropagation() { event.stopped = true; }, stopImmediatePropagation() { event.halted = true; } };
  const heard = listeners.filter(entry => entry.type === event.type);
  for (const entry of heard.filter(e => e.capture)) { if (event.halted) return event; entry.listener(event); }
  // (Stopped at capture, it goes no further: the window's own listeners after it, those added without capture, too.)
  if (event.stopped) return event;
  for (const entry of heard.filter(e => !e.capture)) { if (event.halted) return event; entry.listener(event); }
  return event;
}
const shiftQuestion = () => key('?', { code: 'Slash', shiftKey: true }), space = () => key(' ', { code: 'Space' }), escape = () => key('Escape', { code: 'Escape' });

const { createMarkingMenu } = await load('marking-menu');
const { createCustomize } = await load('customize');
const { createCommandSearch } = await load('command-search');
const { createContourDialog } = await load('contour-dialog');
const { createReliefDialog } = await load('relief-dialog');

// main.ts's own wiring, cut from it: each passage runs with `scope` and gives back what it made (`result`). `wrap`
// makes a passage that is not a statement of its own into one.
const mainSource = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
// (`file`: main.ts, or one of the pieces cut out of it, docs/main-ts-split.md.)
function mainPart(from, to, scope, result, wrap = source => source, file = 'main.ts') {
  const source = file === 'main.ts' ? mainSource : readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
  const start = source.indexOf(from), end = source.indexOf(to, start + from.length);
  assert.ok(start >= 0 && end > start, `${file} still has ${JSON.stringify(from)} before ${JSON.stringify(to)}`);
  const js = ts.transpileModule(wrap(source.slice(start, end)), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function(...Object.keys(scope), `${js}\nreturn ${result};`)(...Object.values(scope));
}
const idle = { isInteracting: () => false, placementActive: () => false, document, renderer: { domElement: canvas } };

// The menu as a right-click leaves it: open, until a click, Escape or a choice.
const menu = createMarkingMenu({ getTree: () => [], getKey: () => 'X', canvas, getCommands: () => [], canOpen: () => true, restoreFocus() {} });
// (Search and Customise, main-commands.ts's, given main.ts's state as main.ts hands it over.)
const search = mainPart('  const commandSearch = createCommandSearch({', '\n  // Right-click the viewport', {
  ...idle, createCommandSearch, sceneCommands: [], buttonCommands: () => [], getWorkspaceUI: () => null, getPanelLayout: () => null, getMarkingMenu: () => menu },
  'commandSearch', undefined, 'main-commands.ts');
const customize = mainPart('  const customize = createCustomize({', '\n  layoutEditor.onEditingChange(', {
  ...idle, createCustomize, allCommands: () => [], report() {}, layoutEditor: { setEditing() {}, editing: false }, getMarkingMenu: () => menu },
  'customize', undefined, 'main-commands.ts');
const sheet = made.find(e => e.id === 'cheatsheet');

test('the cheatsheet\'s key (Shift+?) over the open marking menu opens nothing, and Escape closes the menu; with the menu shut it opens the sheet, as before', () => {
  menu.open(600, 450);
  assert.equal(menu.isOpen, true);
  shiftQuestion();
  assert.equal(sheet.open, false, 'no cheatsheet over the menu');
  escape();
  assert.equal(menu.isOpen, false, 'the first Escape closes the menu, with nothing left over it');
  shiftQuestion();
  assert.equal(sheet.open, true, 'with the menu shut, the cheatsheet opens');
  shiftQuestion();
  assert.equal(sheet.open, false, 'and its key closes it again');
});

test('Search\'s key (Space) over the open marking menu opens nothing, so no box can open from it over the menu; with the menu shut it opens Search, as before', () => {
  menu.open(600, 450);
  space();
  assert.equal(search.isOpen, false, 'no Search over the menu');
  escape();
  assert.equal(menu.isOpen, false);
  const opened = space();
  assert.equal(search.isOpen, true, 'with the menu shut, Space opens Search');
  assert.equal(opened.defaultPrevented, true);
  search.close();
});

for (const [name, factory, create, onCreate, variable, id] of [
  ['Contour', 'createContourDialog', createContourDialog, 'createContour', 'contourDialog', 'contour-dialog'],
  ['Emboss', 'createReliefDialog', createReliefDialog, 'createRelief', 'reliefDialog', 'relief-dialog'],
]) {
  test(`${name}, run over the open marking menu (by a key given to it in Hotkeys), opens nothing; with the menu shut its box opens, as before`, () => {
    const box = mainPart(`  const ${variable} = ${factory}(`, '\n', { ...idle, [factory]: create, [onCreate]() {}, getMarkingMenu: () => menu }, variable, undefined, 'main-create.ts');
    const dialog = made.findLast(e => e.id === id);
    menu.open(600, 450);
    // (What the key runs: the command's run, as main.ts's keys bound to other commands do.)
    box.open();
    assert.equal(dialog.open, false, `no ${name} box over the menu`);
    escape();
    assert.equal(menu.isOpen, false);
    box.open();
    assert.equal(dialog.open, true, `with the menu shut, ${name} opens`);
    dialog.close();
  });
}

test('Rename Selection run over the open marking menu (its pin, reached by Tab and pressed with Space) opens nothing; with the menu shut it renames, as before', () => {
  const renamed = [];
  // (Its entry among the scene's commands, which Search, the menu's items and the pins run.)
  const entry = mainPart("    { id: 'rename-selection', label: 'Rename Selection'", '\n', {
    objectSelection: () => true, getSelected: () => [{ name: 'Sphere' }], outliner: { renameSelection: () => renamed.push('rename') }, getMarkingMenu: () => menu,
  }, 'entry', line => `const entry = [${line}][0];`, 'main-commands.ts');
  menu.open(600, 450);
  entry.run();
  assert.deepEqual(renamed, [], 'no rename box over the menu');
  escape();
  // (Chosen from the menu itself, it runs once the menu has closed: as here.)
  entry.run();
  assert.deepEqual(renamed, ['rename'], 'with the menu shut, it opens the rename box');
});

// Those three wait while the menu is open (the tests above), so they still work from the menu only because it shuts
// before it runs the item chosen (marking-menu.ts, run). Each chosen from the real menu, as main.ts wires it: Contour
// by a click on it, Emboss by Enter, Rename Selection by its key held and let go, the menu's own three ways.
const { childAngles, position, topAngles, RING } = await load('marking-menu-math');
test('the marking menu shuts before it runs the item chosen: Contour, Emboss and Rename Selection, which open nothing over the open menu, open their boxes from it (a click, Enter, or its key let go)', () => {
  const commands = [], renamed = [];
  const tree = [{ id: 'category-0', label: 'Make', icon: '', children: ['contour', 'emboss', 'rename-selection'].map(id => ({ id, command: id, label: id, icon: '' })) }];
  // (Its own key, M: the first menu above has X.)
  const chooser = createMarkingMenu({ getTree: () => tree, getKey: () => 'M', canvas, getCommands: () => commands, canOpen: () => true, restoreFocus() {} });
  const selection = { objectSelection: () => true, getSelected: () => [{ name: 'Sphere' }] };
  const contourDialog = mainPart('  const contourDialog = createContourDialog(', '\n', { ...idle, createContourDialog, createContour() {}, getMarkingMenu: () => chooser }, 'contourDialog', undefined, 'main-create.ts');
  const reliefDialog = mainPart('  const reliefDialog = createReliefDialog(', '\n', { ...idle, createReliefDialog, createRelief() {}, getMarkingMenu: () => chooser }, 'reliefDialog', undefined, 'main-create.ts');
  const contourBox = made.findLast(e => e.id === 'contour-dialog'), reliefBox = made.findLast(e => e.id === 'relief-dialog');
  // (Their entries among the scene's commands, which the menu's items run.)
  const entry = text => `const entry = [${text}][0];`;
  commands.push(
    mainPart("    { id: 'contour', label:", "\n    { id: 'parent-selection'", { ...selection, contourDialog }, 'entry', entry, 'main-commands.ts'),
    mainPart("    { id: 'emboss', label:", "\n    { id: 'form-only'", { ...selection, reliefDialog }, 'entry', entry, 'main-commands.ts'),
    mainPart("    { id: 'rename-selection', label: 'Rename Selection'", '\n', { ...selection, outliner: { renameSelection: () => renamed.push('rename') }, getMarkingMenu: () => chooser }, 'entry', entry, 'main-commands.ts'));
  // The pointer over an item: its place on the arc, out from the middle of the menu (it opens about the window's).
  const pointer = (type, x, y) => {
    const event = { type, clientX: x, clientY: y, button: 0, buttons: type === 'pointerdown' ? 1 : 0, pointerId: 1, target: canvas,
      shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, preventDefault() {}, stopImmediatePropagation() { event.halted = true; } };
    for (const entry of listeners.filter(e => e.type === type)) { if (event.halted) break; entry.listener(event); }
  };
  const over = index => {
    const at = position(childAngles(topAngles(1)[0], 3)[index], RING.outer);
    pointer('pointermove', 600 + at.x, 450 + at.y);
    return [600 + at.x, 450 + at.y];
  };
  // Contour, by a click on it in the open menu.
  chooser.open(600, 450);
  const [x, y] = over(0);
  pointer('pointerdown', x, y); pointer('pointerup', x, y);
  assert.deepEqual([chooser.isOpen, contourBox.open], [false, true], 'the menu shut, and Contour opened its box');
  contourBox.close();
  // Emboss, by Enter in the open menu.
  chooser.open(600, 450); over(1);
  key('Enter', { code: 'Enter' });
  assert.deepEqual([chooser.isOpen, reliefBox.open], [false, true], 'the menu shut, and Emboss opened its box');
  reliefBox.close();
  // Rename Selection, by the menu's key held down, a flick to it, and let go.
  pointer('pointermove', 600, 450);
  key('m', { code: 'KeyM' });
  assert.equal(chooser.isOpen, true);
  over(2);
  key('m', { code: 'KeyM', type: 'keyup' });
  assert.deepEqual([chooser.isOpen, renamed], [false, ['rename']], 'the menu shut, and Rename Selection opened the rename box');
  chooser.dispose();
});
