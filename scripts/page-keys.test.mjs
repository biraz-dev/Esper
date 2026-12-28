import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { load } from './load-typescript.mjs';

// Shortcuts while a box that holds the page is open (a dialog opened with showModal: the rename box, Hotkeys, the
// cheatsheet). When Hotkeys redraws its rows after a key is set or taken off, the focus falls from the box to the
// page, where the keys then land, though the box is still open. Each listener's own passage, cut out of its file and
// run on a stand-in page: its keys are the box's while one is open, and do what they did when none is.
const { matches } = await load('hotkeys');
const js = source => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
function passage(file, from, to) {
  const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${file} still has ${JSON.stringify(from)} before ${JSON.stringify(to)}`);
  return js(source.slice(start, end));
}
/** The page: where the keys land (the page itself, as after a redraw), whether a box is open, and the listeners a
 * passage gives the window. A key is sent to them in the order they were added: what they did with it. A passage asks
 * whether a box holds the page as the page's files do (`boxHoldsPage`, src/box-presses.ts, which asks the boxes
 * themselves); the page is never searched for one (`searched` counts any such search: none is expected). */
function page() {
  const listeners = [], boxes = { holding: null, asked: 0, searched: 0 };
  const body = { tagName: 'BODY', isContentEditable: false, closest: () => null };
  return {
    body, boxes, boxHoldsPage: () => { boxes.asked++; return !!boxes.holding; },
    window: { addEventListener: (type, listener) => { if (type === 'keydown') listeners.push(listener); } },
    document: { querySelector: selector => { if (/:modal/.test(selector)) boxes.searched++; return null; } },
    key(key, more = {}) {
      const calls = { prevented: 0, stopped: 0 };
      const event = { key, code: '', target: body, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false,
        defaultPrevented: false, preventDefault() { calls.prevented++; event.defaultPrevented = true; }, stopImmediatePropagation() { calls.stopped++; }, ...more };
      for (const listener of listeners) listener(event);
      return calls;
    },
  };
}

test('the tool keys (Q, W, E, R) on the page while a box that holds the page is open are the box\'s; with none open, they choose the tool as before', () => {
  const p = page(), chosen = [], cancels = [];
  new Function('window', 'document', 'boxHoldsPage', 'matches', 'cancelPointGesture', 'setTool',
    passage('tools.ts', "  window.addEventListener('keydown', event => {\n    const target = event.target as HTMLElement;\n    if (event.repeat", '\n  // Capture runs before OrbitControls'))(
    p.window, p.document, p.boxHoldsPage, matches, () => { cancels.push('cancel'); return true; }, tool => chosen.push(tool));
  p.boxes.holding = { open: true };
  for (const key of ['q', 'w', 'e', 'r', 'Escape']) assert.deepEqual(p.key(key), { prevented: 0, stopped: 0 }, `${key} reaches the box`);
  assert.deepEqual([chosen, cancels], [[], []], 'no tool chosen beneath the box, no gesture let go');
  p.boxes.holding = null;
  for (const key of ['w', 'e', 'r', 'q']) assert.deepEqual(p.key(key), { prevented: 1, stopped: 0 }, key);
  assert.deepEqual(chosen, ['translate', 'scale', 'rotate', 'select'], 'each chooses its tool, as before');
  // (Escape lets a point's gizmo drag go, when there is one: here, as the stand-in says, there is.)
  assert.deepEqual(p.key('Escape'), { prevented: 1, stopped: 1 });
  assert.deepEqual(cancels, ['cancel']);
});

const { keysFor } = await load('hotkeys');
// The page's own shortcuts (main-arrange.ts, the window's keydown handler): two objects selected, one copied, the mood board
// there; nothing under way. What each did is in `done`. `more`: the rest of the page, given instead.
function shortcutsPage(more = {}) {
  const p = page(), done = [], a = { name: 'A' }, b = { name: 'B' };
  const scope = {
    window: p.window, document: p.document, boxHoldsPage: p.boxHoldsPage, matches, keysFor, report: text => done.push(`said ${text}`),
    geometryCommand: null, matrixPreview: { making: false }, getStopPanels: () => null,
    work: { volumeConversionKey: null, meshOperation: null, exporting: false, slicing: false, baking: null, ioVersion: 0, cancelFileRead: null, conversionRepairing: false },
    cancelBake: () => done.push('cancelBake'), meshWorker: { cancel() {} }, sdfWorker: { cancel() {} },
    isInteracting: () => false, curveEditor: null, polygonEditor: null, finishDrawing: () => done.push('finishDrawing'),
    history: { undo: () => done.push('undo'), redo: () => done.push('redo') }, selectAll: () => done.push('selectAll'), componentTargets: () => [],
    changeParent: () => done.push('changeParent'), selected: [a, b], groupSelection: () => done.push('group'), ungroupSelection: () => done.push('ungroup'),
    renderer: { domElement: { tagName: 'CANVAS' } }, outliner: { renameSelection: () => done.push('rename') },
    toggleFormOnly: () => { done.push('formOnly'); return true; }, boards: { present: true, shown: true, toggle: () => done.push('board') },
    frameDisplayed: () => done.push('frame'), withDescendants: list => list, objects: [a, b], framedAll: () => [a, b],
    copySelection: () => done.push('copy'), clipboard: [a], pasteSelection: () => done.push('paste'), deleteSelection: () => done.push('delete'),
    markingMenu: null, ...more,
  };
  // (main.ts's own, as it hands them to main-arrange.ts.)
  const handed = `const getGeometryCommand = () => geometryCommand, getMatrixPreview = () => matrixPreview, getCurveEditor = () => curveEditor,
    getPolygonEditor = () => polygonEditor, getHistory = () => history, getSelected = () => selected, getBoards = () => boards, getMarkingMenu = () => markingMenu;`;
  new Function(...Object.keys(scope), handed + passage('main-arrange.ts', "  window.addEventListener('keydown', event => {\n    // Escape stops the work under way",
    "\n  const floorButton ="))(...Object.values(scope));
  return { ...p, done };
}
// Each shortcut, and what it does with none open.
const shortcuts = [
  ['Delete', {}, ['delete']], ['Backspace', {}, ['delete']], ['z', { ctrlKey: true }, ['undo']], ['z', { ctrlKey: true, shiftKey: true }, ['redo']],
  ['a', { ctrlKey: true }, ['selectAll']], ['g', {}, ['group']], ['g', { altKey: true, code: 'KeyG' }, ['ungroup']], ['p', {}, ['changeParent']],
  ['h', {}, ['formOnly', 'said Form only · The grid and the guides are hidden · H shows them again']], ['b', {}, ['board', 'said Mood board shown']],
  ['f', {}, ['frame']], ['c', { ctrlKey: true }, ['copy']], ['v', { ctrlKey: true }, ['paste']],
];
const named = (key, more) => [more.ctrlKey && 'Ctrl', more.altKey && 'Alt', more.shiftKey && 'Shift', key].filter(Boolean).join('+');

test('the page\'s shortcuts (Delete, Ctrl+Z, Ctrl+A, G, P, H, B, F, Ctrl+C, Ctrl+V) on the page while a box that holds the page is open are the box\'s; with none open, each does what it did', () => {
  const p = shortcutsPage();
  p.boxes.holding = { open: true };
  for (const [key, more] of shortcuts) assert.deepEqual(p.key(key, more), { prevented: 0, stopped: 0 }, `${named(key, more)} reaches the box`);
  assert.deepEqual(p.done, [], 'nothing deleted, undone, grouped or framed beneath the box');
  p.boxes.holding = null;
  for (const [key, more, does] of shortcuts) {
    p.done.length = 0;
    assert.deepEqual(p.key(key, more), { prevented: 1, stopped: 0 }, named(key, more));
    assert.deepEqual(p.done, does, named(key, more));
  }
});

test('Q (Select, and its modes in turn) on the page while a box that holds the page is open is the box\'s; with none open, it cycles the selection as before', () => {
  const p = page(), cycled = [];
  new Function('window', 'document', 'boxHoldsPage', 'matches', 'cycleSelection',
    passage('main-tools.ts', "  window.addEventListener('keydown', event => {\n    const target = event.target as HTMLElement;\n    if (!matches(event, 'tool-select')", '\n  setChannels(createChannels('))(
    p.window, p.document, p.boxHoldsPage, matches, () => cycled.push('cycle'));
  p.boxes.holding = { open: true };
  assert.deepEqual(p.key('q'), { prevented: 0, stopped: 0 }, 'Q reaches the box');
  assert.deepEqual(cycled, []);
  p.boxes.holding = null;
  assert.deepEqual(p.key('q'), { prevented: 1, stopped: 1 });
  assert.deepEqual(cycled, ['cycle']);
});

const { commandFor, HANDLED_COMMANDS, setKeymap, DEFAULT_KEYMAP } = await load('hotkeys');
test('a key bound in Hotkeys to another command (Shift+C, Add SDF Cube) on the page while a box that holds the page is open is the box\'s; with none open, it runs the command as before', () => {
  const p = page(), ran = [];
  const cube = { id: 'add-sdf-cube', label: 'Add SDF Cube', run: () => ran.push('cube') };
  new Function('window', 'document', 'boxHoldsPage', 'Element', 'commandFor', 'HANDLED_COMMANDS', 'allCommands', 'isInteracting', 'placementActive', 'report', 'syncPalette',
    passage('main-commands.ts', '  // Keys bound to other commands (Settings → Interface → Hotkeys) run them here.', "\n  document.querySelector<HTMLButtonElement>('#open-command-search')"))(
    p.window, p.document, p.boxHoldsPage, Object, commandFor, HANDLED_COMMANDS, () => [cube], () => false, () => false, text => ran.push(`said ${text}`), () => ran.push('sync'));
  // Shift+C just bound to Add SDF Cube in Hotkeys (its rows redrawn, the focus fallen to the page), and tried there.
  setKeymap({ ...DEFAULT_KEYMAP, 'add-sdf-cube': ['Shift+C'] });
  try {
    p.boxes.holding = { open: true };
    assert.deepEqual(p.key('C', { shiftKey: true }), { prevented: 0, stopped: 0 }, 'Shift+C reaches the box');
    assert.deepEqual(ran, [], 'no cube added beneath the box');
    p.boxes.holding = null;
    assert.deepEqual(p.key('C', { shiftKey: true }), { prevented: 1, stopped: 0 });
    assert.deepEqual(ran, ['cube', 'sync'], 'with none open, it adds a cube, as before');
  } finally { setKeymap(DEFAULT_KEYMAP); }
});

test('Ctrl+Shift held while a box that holds the page is open (recording Ctrl+Shift+K in Hotkeys) leaves the cut tool where it is; with none open, held a moment, it takes the tool out as before', () => {
  const p = page(), started = [];
  let later = null;
  const cutHold = { timer: null, held: false };
  const scope = {
    window: p.window, document: { ...p.document, activeElement: { tagName: 'BUTTON', isContentEditable: false } }, boxHoldsPage: p.boxHoldsPage, cutHold,
    screenCut: { active: false, momentary: false, drawing: false, shape: 'line', cancel() {} },
    setTimeout: run => { later = run; return 1; }, clearTimeout: () => { later = null; },
    isInteracting: () => false, placementActive: () => false, surfaceDraw: null, startCut: (shape, held) => started.push([shape, held]),
  };
  // (main.ts's own, as it hands them to main-tools.ts.)
  const handed = 'const getScreenCut = () => screenCut, getSurfaceDraw = () => surfaceDraw;\n';
  new Function(...Object.keys(scope), handed + passage('main-tools.ts', '  const typing = () =>', "  window.addEventListener('keyup', event => { if (event.key === 'Control'"))(...Object.values(scope));
  // + Key pressed in Hotkeys (the focus on that button, in the box), then Ctrl and Shift held a moment before the K.
  p.boxes.holding = { open: true };
  p.key('Control', { ctrlKey: true }); p.key('Shift', { ctrlKey: true, shiftKey: true });
  if (later) later();
  assert.deepEqual(started, [], 'no cut tool taken out beneath the box');
  assert.equal(cutHold.held, false);
  // None open: held a moment, the keys take the tool out, as before.
  p.boxes.holding = null; cutHold.timer = null; cutHold.held = false; later = null;
  p.key('Shift', { ctrlKey: true, shiftKey: true });
  assert.ok(later, 'a moment is waited for');
  later();
  assert.deepEqual(started, [['line', true]]);
  assert.equal(cutHold.held, true);
});

test('Ctrl+Shift held while a Cage\'s point is dragged leaves the cut tool where it is; the drag over, held a moment, it takes the tool out as before', () => {
  const p = page(), started = [];
  let later = null;
  const cutHold = { timer: null, held: false };
  // (main.ts's own check for a gesture under way, every other gesture at rest and a Cage's point dragged: cage-handles.ts.)
  const cageHandles = { interacting: true }, still = { interacting: false };
  const gestures = { matrixDragging: () => false, tools: still, cylinderHandles: null, latticeHandles: still, cageHandles, softSpot: null, curveEditor: still,
    polygonEditor: still, selectionModes: still, channels: { scrubbing: false }, surfaceDraw: null };
  const hasActiveGesture = new Function(...Object.keys(gestures), `${passage('main.ts', '  function hasActiveGesture() {', '\n')}\nreturn hasActiveGesture;`)(
    ...Object.values(gestures));
  const scope = {
    window: p.window, document: { ...p.document, activeElement: { tagName: 'BUTTON', isContentEditable: false } }, boxHoldsPage: p.boxHoldsPage, cutHold,
    screenCut: { active: false, momentary: false, drawing: false, shape: 'line', cancel() {} },
    setTimeout: run => { later = run; return 1; }, clearTimeout: () => { later = null; },
    isInteracting: () => hasActiveGesture(), placementActive: () => false, surfaceDraw: null, startCut: (shape, held) => started.push([shape, held]),
  };
  const handed = 'const getScreenCut = () => screenCut, getSurfaceDraw = () => surfaceDraw;\n';
  new Function(...Object.keys(scope), handed + passage('main-tools.ts', '  const typing = () =>', "  window.addEventListener('keyup', event => { if (event.key === 'Control'"))(...Object.values(scope));
  p.key('Control', { ctrlKey: true }); p.key('Shift', { ctrlKey: true, shiftKey: true });
  if (later) later();
  assert.deepEqual(started, [], 'the drag goes on');
  assert.equal(cutHold.held, false);
  // The drag over: held a moment, the keys take the tool out, as before.
  cageHandles.interacting = false; cutHold.timer = null; later = null;
  p.key('Shift', { ctrlKey: true, shiftKey: true });
  assert.ok(later, 'a moment is waited for');
  later();
  assert.deepEqual(started, [['line', true]]);
});

test('Rename Selection\'s key (Enter, or F2 given to it in Hotkeys) over the open marking menu opens no rename box over it; with the menu shut it renames from the view, as before', () => {
  // (In the page the open menu takes Enter itself; a key given to Rename Selection it lets by.)
  const view = { tagName: 'CANVAS', isContentEditable: false, closest: () => null }, menu = { isOpen: true };
  const p = shortcutsPage({ renderer: { domElement: view }, markingMenu: menu });
  setKeymap({ ...DEFAULT_KEYMAP, 'rename-selection': ['Enter', 'F2'] });
  try {
    for (const key of ['Enter', 'F2']) assert.deepEqual(p.key(key, { target: view, code: key }), { prevented: 1, stopped: 0 }, `${key} is still Rename's key`);
    assert.deepEqual(p.done, [], 'no rename box over the menu');
    menu.isOpen = false;
    for (const key of ['Enter', 'F2']) {
      p.done.length = 0;
      assert.deepEqual(p.key(key, { target: view, code: key }), { prevented: 1, stopped: 0 });
      assert.deepEqual(p.done, ['rename'], `${key} opens the rename box, as before`);
    }
  } finally { setKeymap(DEFAULT_KEYMAP); }
});

// Enter held down where it opens the rename box: in the view (Rename Selection's key, the window's handler above) and
// on Rename Selection in Search (command-search.ts). Its first press opened the box, and its repeats landed in the
// box's Name field, which renamed at once: the box flashed open and shut. The page's first key listeners
// (box-presses.ts, main.ts's first import) listen before all, and the rename box is outliner.ts's own (its passage).
// A key goes where the focus is, as the browser sends it: the window's listeners at capture, the element's own, then
// the window's others, one that stops it the last to hear it.
const { spendBoxPresses, showBox, boxHoldsPage, boxesHoldingPage } = await load('box-presses');
const { createCommandSearch } = await load('command-search');
const raw = (file, from, to) => {
  const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'), start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${file} still has ${JSON.stringify(from)} before ${JSON.stringify(to)}`);
  return source.slice(start, end);
};
/** `selected`: how many objects are selected (one renames). */
function renamePage({ selected = 1 } = {}) {
  class Element {}
  class HTMLElement extends Element {}
  const listeners = [], renamed = [];
  let focused = null, shown = 0;
  // (A part of an element's markup is made as it is asked for: Search's field, its rows' list and its empty line.)
  const element = (tagName, more = {}) => {
    const parts = new Map(), closing = [];
    const e = {
      __proto__: HTMLElement.prototype, tagName, id: '', hidden: false, open: false, modal: false, value: '', textContent: '', title: '',
      isContentEditable: false, isConnected: true, dataset: {}, style: {}, children: [],
      setAttribute() {}, removeAttribute() {}, append(...nodes) { e.children.push(...nodes); }, replaceChildren() { e.children = []; }, remove() {},
      scrollIntoView() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 360, height: 200 }),
      set innerHTML(_) { parts.clear(); },
      querySelector(selector) { if (!parts.has(selector)) parts.set(selector, element(selector === '#command-search-input' ? 'INPUT' : 'DIV')); return parts.get(selector); },
      contains: node => node === e || [...parts.values()].includes(node),
      closest: selectors => selectors.split(',').some(selector => selector.trim() === tagName.toLowerCase()) ? e : null,
      // (What the page's boxes are asked, box-presses.ts: whether this one holds the page.)
      matches: selector => selector === 'dialog:modal' && tagName === 'DIALOG' && e.modal,
      addEventListener(type, listener) { if (type === 'close') closing.push(listener); },
      focus() { focused = e; }, select() {}, setCustomValidity() {}, reportValidity() {},
      show() { e.open = true; }, showModal() { e.open = e.modal = true; shown++; },
      close() { if (!e.open) return; e.open = e.modal = false; for (const listener of closing) listener(); },
      ...more,
    };
    return e;
  };
  const view = element('CANVAS'), dialog = element('DIALOG', { id: 'rename-dialog' }), name = element('INPUT', { id: 'object-name' });
  const buttons = { '#confirm-rename': element('BUTTON'), '#cancel-rename': element('BUTTON') };
  const document = {
    body: element('BODY'), createElement: tag => element(tag.toUpperCase()), get activeElement() { return focused; },
    querySelector: selector => buttons[selector] ?? null, querySelectorAll: () => [],
  };
  const window = { innerWidth: 1200, innerHeight: 900, removeEventListener() {},
    addEventListener: (type, listener, capture) => listeners.push({ type, listener, capture: capture === true || !!capture?.capture }) };
  // The page's order: the guard first, telling boxes apart by the boxes that hold the page, as on the page.
  spendBoxPresses(window, boxesHoldingPage);
  const objects = [{ name: 'Suzanne 1' }, { name: 'Sphere 1' }], chosen = objects.slice(0, selected);
  const beginRename = new Function('showBox', 'input', 'dialog', 'objects', 'rename', 'document', 'canvas',
    `let renaming = null;\n${js(raw('outliner.ts', '  function beginRename(object: Mesh) {', '\n  return {'))}\nreturn beginRename;`)(
    showBox, name, dialog, objects, (object, text) => { renamed.push(text); object.name = text; }, document, view);
  const outliner = { renameSelection() { if (chosen.length === 1) beginRename(chosen[0]); } };
  // Rename Selection as Search, the menu's items and the pins run it (its entry among main-commands.ts's scene commands).
  const entry = new Function('objectSelection', 'getSelected', 'outliner', 'getMarkingMenu',
    `return ${js(`[${raw('main-commands.ts', "    { id: 'rename-selection', label: 'Rename Selection'", '\n')}][0]`)};`)(() => true, () => chosen, outliner, () => null);
  const send = (type, key, more = {}) => {
    const target = focused ?? document.body;
    const event = { type, key, code: key, target, repeat: false, isComposing: false, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
      defaultPrevented: false, ...more,
      preventDefault() { event.defaultPrevented = true; }, stopPropagation() { event.stopped = true; }, stopImmediatePropagation() { event.halted = event.stopped = true; } };
    const heard = listeners.filter(listener => listener.type === type);
    for (const { listener } of heard.filter(listener => listener.capture)) { if (event.halted) break; listener(event); }
    if (!event.stopped && type === 'keydown') target.onkeydown?.(event);
    if (!event.stopped) for (const { listener } of heard.filter(listener => !listener.capture)) { if (event.halted) break; listener(event); }
    return event;
  };
  return { view, dialog, name, window, document, Element, HTMLElement, outliner, entry, chosen, renamed, send,
    get focused() { return focused; }, get shown() { return shown; } };
}

test('Enter held down in the view (Rename Selection\'s key): the rename box opens once and stays open, its name as it was, instead of its first repeat renaming at once; let go, Enter there renames, as before', () => {
  const page = renamePage();
  shortcutsPage({ window: page.window, document: page.document, boxHoldsPage, renderer: { domElement: page.view }, outliner: page.outliner, selected: page.chosen });
  page.view.focus();
  assert.equal(page.send('keydown', 'Enter').defaultPrevented, true, 'the press is Rename\'s');
  assert.deepEqual([page.dialog.open, page.focused === page.name], [true, true], 'it opens the box, the focus in its Name field');
  for (let n = 0; n < 4; n++) {
    const repeat = page.send('keydown', 'Enter', { repeat: true });
    assert.deepEqual([page.dialog.open, repeat.defaultPrevented, !!repeat.stopped], [true, true, true], `repeat ${n + 1}: spent, and the box stays open`);
  }
  assert.deepEqual([page.renamed, page.name.value, page.shown], [[], 'Suzanne 1', 1], 'nothing renamed; opened once');
  page.send('keyup', 'Enter');
  // A name typed, and Enter pressed again in the field: renamed, and the box shuts, as before.
  page.name.value = 'Vase';
  page.send('keydown', 'Enter'); page.send('keyup', 'Enter');
  assert.deepEqual([page.dialog.open, page.renamed, page.focused === page.view], [false, ['Vase'], true]);
});

test('Enter held down in the view with two objects selected opens no box, and its repeats are the page\'s, as before', () => {
  const page = renamePage({ selected: 2 });
  shortcutsPage({ window: page.window, document: page.document, boxHoldsPage, renderer: { domElement: page.view }, outliner: page.outliner, selected: page.chosen });
  page.view.focus();
  page.send('keydown', 'Enter');
  for (let n = 0; n < 3; n++) {
    const repeat = page.send('keydown', 'Enter', { repeat: true });
    assert.deepEqual([repeat.defaultPrevented, !!repeat.stopped], [false, false], `repeat ${n + 1} is untouched`);
  }
  assert.deepEqual([page.dialog.open, page.shown, page.renamed], [false, 0, []]);
});

test('Enter held down on Rename Selection in Search: the rename box opens once and stays open, its name as it was, instead of its first repeat renaming at once; let go, Enter there renames, as before', () => {
  const page = renamePage();
  const before = { document: globalThis.document, window: globalThis.window, Element: globalThis.Element, HTMLElement: globalThis.HTMLElement };
  Object.assign(globalThis, { document: page.document, window: page.window, Element: page.Element, HTMLElement: page.HTMLElement });
  try {
    const frame = { id: 'frame-selection', label: 'Frame Selection', run() {} };
    const search = createCommandSearch({ getCommands: () => [page.entry, frame], canOpen: () => true, restoreFocus: () => page.view.focus() });
    // Search open (as Space opens it from the view), its field with the focus, Rename Selection typed.
    page.view.focus(); search.open();
    const field = page.focused;
    field.value = 'rename selection'; field.oninput();
    assert.equal(page.send('keydown', 'Enter').defaultPrevented, true, 'the press is Search\'s');
    assert.deepEqual([search.isOpen, page.dialog.open, page.focused === page.name], [false, true, true], 'it runs Rename Selection: the box opens, the focus in its Name field');
    for (let n = 0; n < 4; n++) {
      page.send('keydown', 'Enter', { repeat: true });
      assert.equal(page.dialog.open, true, `repeat ${n + 1}: the box stays open`);
    }
    assert.deepEqual([page.renamed, page.name.value, page.shown], [[], 'Suzanne 1', 1], 'nothing renamed; opened once');
    page.send('keyup', 'Enter');
    page.name.value = 'Vase';
    page.send('keydown', 'Enter'); page.send('keyup', 'Enter');
    assert.deepEqual([page.dialog.open, page.renamed], [false, ['Vase']], 'pressed again in the field, it renames, as before');
    search.dispose();
  } finally {
    for (const [key, value] of Object.entries(before)) { if (value === undefined) delete globalThis[key]; else globalThis[key] = value; }
  }
});

// How often a key asks the page whether a box holds it. A listener asks only once the key would otherwise be its own
// to act on: every other key, and above all a held key's repeats (Shift held through a drag, about thirty a second),
// passes without the question. `asks` sends a key: how often the page was asked, then what was done with the key.
function counted(p = page()) {
  return Object.assign(p, { asks(key, more) {
    p.boxes.asked = 0;
    const calls = p.key(key, more);
    assert.equal(p.boxes.searched, 0, 'the page itself is never searched for a box');
    return [p.boxes.asked, calls.prevented, calls.stopped];
  } });
}
const penPassages = {
  'curve-editor.ts': ['  // (Keys typed in a field or a box are theirs, and every key while a box that holds the page is open', '\n  return {'],
  'polygon-editor.ts': ['  // (Keys typed in a field or a box are theirs, and every key while a box that holds the page is open', '\n  function update() {'],
};
/** A pen's key listener (the curve's or the polygon's) with `state` out: drawing, a point dragged, points chosen. */
function pen(file, state = {}) {
  const p = counted(), done = [];
  const scope = { window: p.window, document: p.document, boxHoldsPage: p.boxHoldsPage, drawing: false, drag: null, targets: [], owner: 'owner',
    options: { canEdit: () => { done.push('canEdit'); return true; } }, finish: cancel => done.push(`finish ${cancel}`), finishDrag: cancel => done.push(`finish ${cancel}`),
    finishDrawing: () => done.push('finishDrawing'), stopDrawing: () => done.push('stopDrawing'), complete: () => done.push('complete'),
    choose: (_, keys) => done.push(`choose ${keys.length}`), ...state };
  new Function(...Object.keys(scope), passage(file, ...penPassages[file]))(...Object.values(scope));
  return Object.assign(p, { done });
}
for (const file of Object.keys(penPassages)) {
  test(`${file}: with nothing of the pen's out, no key asks the page for a box, a held key's repeats least of all; with something out, only the keys the pen would take`, () => {
    let p = pen(file);
    for (const [key, more] of [['Shift', {}], ['Shift', { repeat: true }], ['ArrowDown', { repeat: true }], ['Escape', {}], ['Enter', {}], ['f', {}]]) {
      assert.deepEqual(p.asks(key, more), [0, 0, 0], `${key}${more.repeat ? ' held' : ''}, nothing out`);
    }
    assert.deepEqual(p.done, [], 'and nothing is asked of the shape either');
    // Drawing: Enter and Escape are the pen's, so they ask; the rest still pass without.
    p = pen(file, { drawing: true });
    assert.deepEqual(p.asks('Shift', { repeat: true }), [0, 0, 0]);
    assert.deepEqual(p.asks('Enter'), [1, 1, 1]);
    assert.deepEqual(p.asks('Escape'), [1, 1, 1]);
    p.boxes.holding = { open: true };
    assert.deepEqual([p.asks('Enter'), p.asks('Escape')], [[1, 0, 0], [1, 0, 0]], 'a box open: asked, and left to the box');
    // A point held: every key is the drag's.
    p = pen(file, { drag: { id: 1 } });
    assert.deepEqual([p.asks('Shift', { repeat: true }), p.asks('f')], [[1, 1, 1], [1, 1, 1]]);
    assert.deepEqual(p.done, []);
    assert.deepEqual(p.asks('Escape'), [1, 1, 1]);
    assert.deepEqual(p.done, ['finish true']);
    p.boxes.holding = { open: true };
    assert.deepEqual(p.asks('Escape'), [1, 0, 0]);
    // Points chosen: Escape lets them go; no other key asks.
    p = pen(file, { targets: ['a point'] });
    assert.deepEqual([p.asks('Shift', { repeat: true }), p.asks('Enter')], [[0, 0, 0], [0, 0, 0]]);
    assert.deepEqual(p.done, []);
    assert.deepEqual(p.asks('Escape'), [1, 1, 1]);
    assert.deepEqual(p.done, ['canEdit', 'choose 0']);
    // (The box is asked before the shape is, as it was: an Escape that is the box's asks nothing of the shape.)
    p.done.length = 0; p.boxes.holding = { open: true };
    assert.deepEqual(p.asks('Escape'), [1, 0, 0]);
    assert.deepEqual(p.done, []);
    // (Typed in a field: the field's, and the page is not asked, as before.)
    p.boxes.holding = null;
    assert.deepEqual(p.asks('Escape', { target: { closest: () => ({}) } }), [0, 0, 0]);
  });
}

test('the tool keys: a key that is no tool\'s (Shift, an arrow, F13) asks the page for no box; Q, W, E, R and Escape ask once', () => {
  const p = counted(), chosen = [];
  let gesture = false;
  new Function('window', 'document', 'boxHoldsPage', 'matches', 'cancelPointGesture', 'setTool',
    passage('tools.ts', "  window.addEventListener('keydown', event => {\n    const target = event.target as HTMLElement;\n    if (event.repeat", '\n  // Capture runs before OrbitControls'))(
    p.window, p.document, p.boxHoldsPage, matches, () => gesture, tool => chosen.push(tool));
  for (const key of ['Shift', 'Control', 'ArrowDown', 'F13', 'x']) assert.deepEqual(p.asks(key), [0, 0, 0], key);
  for (const key of ['w', 'Escape']) assert.deepEqual(p.asks(key, { repeat: true }), [0, 0, 0], `${key} held`);
  assert.deepEqual(p.asks('w'), [1, 1, 0]);
  // (Escape with no gesture to let go: asked, then left alone, as before.)
  assert.deepEqual(p.asks('Escape'), [1, 0, 0]);
  gesture = true;
  assert.deepEqual(p.asks('Escape'), [1, 1, 1]);
  assert.deepEqual(p.asks('Escape', { ctrlKey: true }), [0, 0, 0], 'Ctrl+Escape is nobody\'s here');
  p.boxes.holding = { open: true };
  assert.deepEqual([p.asks('w'), p.asks('Escape')], [[1, 0, 0], [1, 0, 0]]);
  assert.deepEqual(chosen, ['translate']);
});

test('keys bound to other commands: a key bound to none, or to one the page handles itself, asks the page for no box; one bound to another command asks once', () => {
  const p = counted(), ran = [];
  const cube = { id: 'add-sdf-cube', label: 'Add SDF Cube', run: () => ran.push('cube') };
  new Function('window', 'document', 'boxHoldsPage', 'Element', 'commandFor', 'HANDLED_COMMANDS', 'allCommands', 'isInteracting', 'placementActive', 'report', 'syncPalette',
    passage('main-commands.ts', '  // Keys bound to other commands (Settings → Interface → Hotkeys) run them here.', "\n  document.querySelector<HTMLButtonElement>('#open-command-search')"))(
    p.window, p.document, p.boxHoldsPage, Object, commandFor, HANDLED_COMMANDS, () => { ran.push('listed'); return [cube]; }, () => false, () => false, text => ran.push(`said ${text}`), () => ran.push('sync'));
  setKeymap({ ...DEFAULT_KEYMAP, 'add-sdf-cube': ['Shift+C'] });
  try {
    for (const [key, more] of [['Shift', { shiftKey: true }], ['ArrowDown', {}], ['F13', {}], ['g', {}], ['z', { ctrlKey: true }]]) {
      assert.deepEqual(p.asks(key, more), [0, 0, 0], named(key, more));
    }
    assert.deepEqual(ran, []);
    assert.deepEqual(p.asks('C', { shiftKey: true }), [1, 1, 0]);
    assert.deepEqual(ran, ['listed', 'cube', 'sync']);
    // (A box open: asked, and the commands are not even listed, as before.)
    ran.length = 0; p.boxes.holding = { open: true };
    assert.deepEqual(p.asks('C', { shiftKey: true }), [1, 0, 0]);
    assert.deepEqual(ran, []);
  } finally { setKeymap(DEFAULT_KEYMAP); }
});

test('Render on: only its own keys ([, ] and Escape, not typed in a field) ask the page for a box', () => {
  const p = counted(), done = [];
  const scope = { window: p.window, document: { querySelector: selector => p.document.querySelector(selector), querySelectorAll: () => [] }, boxHoldsPage: p.boxHoldsPage,
    bar: { contains: () => false }, takesEscape: () => false,
    mode: { active: true, step: by => done.push(`step ${by}`), setActive: on => done.push(`active ${on}`) } };
  new Function(...Object.keys(scope), passage('render-mode.ts', "  window.addEventListener('keydown', event => {\n    // (A box that holds the page, open over the render", '\n  const api = {'))(...Object.values(scope));
  const key = (name, more = {}) => p.asks(name, { stopPropagation() {}, ...more });
  for (const [name, more] of [['Shift', {}], ['Shift', { repeat: true }], ['ArrowDown', { repeat: true }], ['f', {}], [']', { ctrlKey: true }]]) assert.deepEqual(key(name, more), [0, 0, 0], name);
  assert.deepEqual(key(']', { target: { tagName: 'INPUT', isContentEditable: false } }), [0, 0, 0], 'typed in a field: the field\'s, unasked');
  assert.deepEqual([key(']'), key('['), key('Escape')], [[1, 1, 0], [1, 1, 0], [1, 1, 0]]);
  assert.deepEqual(done, ['step 1', 'step -1', 'active false']);
  p.boxes.holding = { open: true };
  assert.deepEqual([key(']'), key('Escape')], [[1, 0, 0], [1, 0, 0]], 'a box open: asked, and left to the box');
  assert.equal(done.length, 3);
  scope.mode.active = false; p.boxes.holding = null;
  assert.deepEqual(key(']'), [0, 0, 0], 'Render off: nothing asked');
});

test('a menu panel open: only the keys that would close it (Escape, and Search\'s key from the view) ask the page for a box', () => {
  const p = counted(), done = [];
  let kept = false;
  const inside = { closest: () => null }, current = { contains: node => node === inside };
  const scope = { document: p.document, boxHoldsPage: p.boxHoldsPage, Element: Object, matches, current, kept: () => kept, close: restore => done.push(`close ${restore}`) };
  const keydown = new Function(...Object.keys(scope), `${passage('workspace.ts', '  function keydown(event: KeyboardEvent) {', '\n  const blur = ')}\nreturn keydown;`)(...Object.values(scope));
  p.window.addEventListener('keydown', keydown);
  for (const [name, more] of [['Shift', {}], ['Shift', { repeat: true }], ['ArrowDown', { repeat: true }], ['f', {}], [' ', { code: 'Space', repeat: true }], ['Escape', { isComposing: true }]]) {
    assert.deepEqual(p.asks(name, more), [0, 0, 0], name);
  }
  assert.deepEqual(p.asks(' ', { code: 'Space', target: { closest: () => ({}) } }), [0, 0, 0], 'Space typed in a field: the field\'s, unasked');
  assert.deepEqual(p.asks('Escape'), [1, 1, 1]);
  assert.deepEqual(p.asks(' ', { code: 'Space' }), [1, 0, 0]);
  assert.deepEqual(done, ['close undefined', 'close false']);
  // (Kept open, the panel takes Escape only from inside it: from the view it is not the panel's, and nothing is asked.)
  kept = true; done.length = 0;
  assert.deepEqual(p.asks('Escape'), [0, 0, 0]);
  assert.deepEqual(p.asks('Escape', { target: inside }), [1, 1, 1]);
  p.boxes.holding = { open: true };
  assert.deepEqual([p.asks('Escape', { target: inside }), p.asks(' ', { code: 'Space' })], [[1, 0, 0], [1, 0, 0]], 'a box open: asked, and left to the box');
  assert.deepEqual(done, ['close undefined']);
});
