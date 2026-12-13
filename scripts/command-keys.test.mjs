import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { load } from './load-typescript.mjs';

// The key shown beside a command (in the marking menu, in Search, on the
// toolbar's buttons) is the key that runs it now: Settings → Interface →
// Hotkeys can move a key to another command, or take it away.

// A page for the marking menu and Search in Node: the elements they make, the
// listeners they give the window, nothing drawn. A part of an element's markup
// is made as it is asked for.
const made = [], listeners = {};
function element(tag) {
  const classes = new Set(), parts = new Map(), e = {
    tagName: tag.toUpperCase(), id: '', className: '', type: '', title: '', textContent: '', value: '', hidden: false, tabIndex: 0,
    dataset: {}, attributes: {}, children: [], style: { setProperty() {} }, offsetWidth: 0, isConnected: true,
    classList: { add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name),
      toggle: (name, on = !classes.has(name)) => on ? classes.add(name) : classes.delete(name) },
    setAttribute(name, value) { e.attributes[name] = String(value); }, getAttribute: name => e.attributes[name] ?? null,
    removeAttribute(name) { delete e.attributes[name]; },
    append(...nodes) { e.children.push(...nodes); }, insertBefore(node) { e.children.push(node); }, replaceChildren() { e.children = []; },
    get innerHTML() { return e.markup ?? ''; }, set innerHTML(markup) { e.markup = markup; parts.clear(); },
    querySelector(selector) { if (!parts.has(selector)) parts.set(selector, Object.assign(element('span'), { selector })); return parts.get(selector); },
    querySelectorAll: () => [], addEventListener() {},
    remove() {}, focus() {}, show() {}, showModal() { e.open = true; }, close() { e.open = false; }, scrollIntoView() {}, setSelectionRange() {}, closest: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 1200, bottom: 900, width: 1200, height: 900 }),
  };
  made.push(e);
  return e;
}
Object.assign(globalThis, {
  HTMLElement: class {}, Element: class {},
  document: { createElement: element, createElementNS: (_space, tag) => element(tag), body: element('body'), activeElement: null, querySelector: () => null },
  window: { innerWidth: 1200, innerHeight: 900, addEventListener: (type, listener) => (listeners[type] ??= []).push(listener), removeEventListener() {} },
});
const send = (type, event) => { for (const listener of listeners[type] ?? []) listener({ preventDefault() {}, stopImmediatePropagation() {}, ...event }); };

const hotkeys = await load('hotkeys');
const { createMarkingMenu } = await load('marking-menu');
const { createCommandSearch, commandKeys } = await load('command-search');
const { buildMarkingMenu } = await load('marking-menu-items');
const { childAngles, position, topAngles, RING } = await load('marking-menu-math');

const commands = [
  { id: 'tool-select', label: 'Select Tool', shortcut: 'Q', run() {} },
  { id: 'delete-selection', label: 'Delete Selection', shortcut: 'Delete', run() {} },
  { id: 'add-sdf-sphere', label: 'Add SDF Sphere', run() {} },
];
// Select moved from Q to A, Delete's keys taken away, S given to Add SDF Sphere.
const REBOUND = { 'tool-select': ['A'], 'delete-selection': [], 'add-sdf-sphere': ['S'] };
function rebound(change, body) {
  hotkeys.setKeymap({ ...hotkeys.DEFAULT_KEYMAP, ...change });
  try { body(); } finally { hotkeys.setKeymap(hotkeys.DEFAULT_KEYMAP); }
}

test('the marking menu names the key that runs each command now', () => {
  const tree = buildMarkingMenu({ categories: [{ label: 'Mine', items: commands.map(command => ({ command: command.id })) }] },
    id => commands.find(command => command.id === id)?.label);
  const menu = createMarkingMenu({ getTree: () => tree, getKey: () => hotkeys.heldKey('marking-menu'), getCommands: () => commands,
    canvas: element('canvas'), canOpen: () => true, restoreFocus() {} });
  const bubble = id => made.findLast(e => e.dataset.menuId === id), hint = made.find(e => e.selector === '.mm-hint');
  // Open about the middle of the window: each bubble's tooltip, and the hub
  // as the pointer comes to rest on it.
  const point = index => {
    const at = position(childAngles(topAngles(1)[0], commands.length)[index], RING.outer);
    send('pointermove', { clientX: 600 + at.x, clientY: 450 + at.y });
    return hint.textContent;
  };
  const shown = () => {
    menu.open(600, 450);
    try { return commands.map((command, i) => [bubble(command.id).title, point(i)]); } finally { menu.close(); }
  };
  // As shipped, as before.
  assert.deepEqual(shown(), [['Select Tool · Q', 'Q'], ['Delete Selection · Delete', 'Delete'], ['Add SDF Sphere', '']]);
  rebound(REBOUND, () => assert.deepEqual(shown(), [['Select Tool · A', 'A'], ['Delete Selection', ''], ['Add SDF Sphere · S', 'S']]));
  menu.dispose();
});

test('Search shows no key beside a command whose keys were taken away', () => {
  const search = createCommandSearch({ getCommands: () => commands, canOpen: () => true, restoreFocus() {} });
  const shown = () => {
    search.open();
    try {
      return commands.map(command => made.findLast(e => e.dataset.commandId === command.id).children.find(child => child.tagName === 'KBD')?.textContent ?? '');
    } finally { search.close(); }
  };
  assert.deepEqual(shown(), ['Q', 'Delete · Backspace', '']);
  rebound(REBOUND, () => assert.deepEqual(shown(), ['A', '', 'S']));
  search.dispose();
});

// The toolbar's Undo and Redo, the Selection sheet's buttons and the Search
// button, as main-commands.ts keeps their tooltips (handing syncActions to main.ts, its setter stood in here).
const commandsSource = readFileSync(new URL('../src/main-commands.ts', import.meta.url), 'utf8');
const syncStart = commandsSource.indexOf('  setSyncActions(() => {'), syncEnd = commandsSource.indexOf('  for (const button of actionButtons) button.onclick = () => {', syncStart);
assert.ok(syncStart >= 0 && syncEnd > syncStart, 'main-commands.ts still keeps the buttons\' tooltips in syncActions');
const syncActionsJS = 'const setSyncActions = value => { syncActions = value; }, getPanelLayout = () => panelLayout;\n'
  + ts.transpileModule(commandsSource.slice(syncStart, syncEnd), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

test('the scene buttons and the Search button name the keys that run them now', () => {
  const undo = element('button'), copy = element('button'), searchButton = element('button');
  undo.dataset.sceneCommand = 'undo'; copy.dataset.sceneCommand = 'copy-selection';
  const scene = [{ id: 'undo', label: 'Undo', shortcut: 'Ctrl+Z', enabled: () => true, run() {} },
    { id: 'copy-selection', label: 'Copy Selection', shortcut: 'Ctrl+C', enabled: () => true, run() {} }];
  const scope = { actionButtons: [undo, copy], actions: new Map(scene.map(command => [command.id, command])),
    isInteracting: () => false, placementActive: () => false, unavailableReason: () => '', panelLayout: null,
    document: { querySelector: selector => selector === '#open-command-search' ? searchButton : null }, keysFor: hotkeys.keysFor, commandKeys };
  const syncActions = new Function(...Object.keys(scope), `let syncActions; ${syncActionsJS}; return syncActions;`)(...Object.values(scope));
  const titles = () => { syncActions(); return [undo.title, copy.title, searchButton.title]; };
  assert.deepEqual(titles(), ['Undo · Ctrl+Z', 'Copy Selection · Ctrl+C', 'Search commands · Space']);
  rebound({ undo: ['Ctrl+Y'], 'copy-selection': [], 'command-search': ['Ctrl+K'] }, () =>
    assert.deepEqual(titles(), ['Undo · Ctrl+Y', 'Copy Selection', 'Search commands · Ctrl+K']));
  rebound({ 'command-search': [] }, () => assert.equal(titles()[2], 'Search commands'));
});

test('Customize → Hotkeys finds a command by the letters of its name, accents aside, as Search does', async () => {
  const { createCustomize } = await load('customize');
  const listed = [{ id: 'add-curve', label: 'Draw Bézier Curve', run() {} }, { id: 'add-sdf-sphere', label: 'Add SDF Sphere', run() {} },
    { id: 'undo', label: 'Undo', run() {} }];
  const customize = createCustomize({ getCommands: () => listed, settingsContent: element('div'), canOpen: () => true, restoreFocus() {},
    report() {}, setLayoutEditing() {}, isLayoutEditing: () => false });
  const body = made.find(e => e.selector === '.customize-body');
  // Typed into its filter: the commands whose rows it lists.
  const rows = filter => {
    const input = body.querySelector('[data-filter]');
    input.value = filter; input.selectionStart = filter.length; input.oninput();
    return listed.map(command => command.id).filter(id => body.innerHTML.includes(`data-command="${id}"`));
  };
  customize.openCustomize('keys');
  assert.deepEqual(rows(''), ['add-curve', 'add-sdf-sphere', 'undo']);
  assert.deepEqual(rows('bezier'), ['add-curve']);
  assert.deepEqual(rows('BÉZIER curve'), ['add-curve']);
  // As before: by a word of its name, by its id, by its key.
  assert.deepEqual(rows('Sphere'), ['add-sdf-sphere']);
  assert.deepEqual(rows('add-'), ['add-curve', 'add-sdf-sphere']);
  assert.deepEqual(rows('ctrl+z'), ['undo']);
});

// A key may type a mark of its own: Hindi (InScript)'s E key types ा, Thai
// (Kedmanee)'s Y key types ั. With accents set aside such a key is nothing,
// so typing it listed every command, and Ctrl+ा every Ctrl key.
test('Customize → Hotkeys finds a key that types a mark by typing it: keys letter for letter, as before', async () => {
  const { createCustomize } = await load('customize');
  const AA = 'ा', HAN_AKAT = 'ั';
  const listed = [{ id: 'add-curve', label: 'Draw Bézier Curve', run() {} }, { id: 'add-sdf-sphere', label: 'Add SDF Sphere', run() {} },
    { id: 'add-null', label: 'Add Null', run() {} }, { id: 'undo', label: 'Undo', run() {} }, { id: 'redo', label: 'Redo', run() {} }];
  const customize = createCustomize({ getCommands: () => listed, settingsContent: element('div'), canOpen: () => true, restoreFocus() {},
    report() {}, setLayoutEditing() {}, isLayoutEditing: () => false });
  const body = made.findLast(e => e.selector === '.customize-body');
  const rows = filter => {
    const input = body.querySelector('[data-filter]');
    input.value = filter; input.selectionStart = filter.length; input.oninput();
    return listed.map(command => command.id).filter(id => body.innerHTML.includes(`data-command="${id}"`));
  };
  // Undo keeps Ctrl+Z; on a French keyboard É is a key of its own.
  rebound({ 'add-sdf-sphere': [AA], 'add-curve': [`Ctrl+${AA}`], 'add-null': [HAN_AKAT], redo: ['Ctrl+Shift+Z', 'Ctrl+É'] }, () => {
    customize.openCustomize('keys');
    assert.deepEqual(rows(AA), ['add-curve', 'add-sdf-sphere']);
    assert.deepEqual(rows(`Ctrl+${AA}`), ['add-curve']);
    assert.deepEqual(rows(HAN_AKAT), ['add-null']);
    // As on main: Ctrl+E is not Ctrl+É.
    assert.deepEqual(rows('ctrl+é'), ['redo']);
    assert.deepEqual(rows('ctrl+e'), []);
    // Names still with accents aside.
    assert.deepEqual(rows('bezier'), ['add-curve']);
    // An accented letter typed is that letter, as on main: é finds what holds é, not every e.
    assert.deepEqual(rows('é'), ['add-curve', 'redo']);
  });
});

test('Customize → Hotkeys offers no fifth key: a command keeps four, so its + Key greys at four (as + Item does at seven)', async () => {
  const { createCustomize } = await load('customize');
  const { normalizeInterfaceConfig } = await load('interface-config');
  // What a fifth key came to: B taken from Show/Hide Mood Board, then dropped
  // from Undo as the keymap was kept, so B ran nothing.
  const four = ['Ctrl+Z', 'Ctrl+Y', 'Alt+Z', 'Alt+Y'];
  const kept = normalizeInterfaceConfig({ hotkeys: hotkeys.bind({ ...hotkeys.DEFAULT_KEYMAP, undo: four }, 'undo', 'B') }).hotkeys;
  assert.deepEqual([kept.undo, kept['toggle-board']], [four, []]);
  const listed = [{ id: 'undo', label: 'Undo', run() {} }, { id: 'redo', label: 'Redo', run() {} }];
  const customize = createCustomize({ getCommands: () => listed, settingsContent: element('div'), canOpen: () => true, restoreFocus() {},
    report() {}, setLayoutEditing() {}, isLayoutEditing: () => false });
  const body = made.findLast(e => e.selector === '.customize-body');
  // Each row's key button as the editor draws it: its words, and whether it is greyed.
  const buttons = () => {
    customize.openCustomize('keys');
    return Object.fromEntries([...body.innerHTML.matchAll(/<button type="button" data-key="([^"]+)"( disabled)?>([^<]*)<\/button>/g)]
      .map(([, id, greyed, words]) => [id, `${words}${greyed ? ' (greyed)' : ''}`]));
  };
  // As shipped, as before: every command can take another key.
  assert.deepEqual(buttons(), { 'command-search': '＋ Key', 'marking-menu': 'Set key', cheatsheet: '＋ Key', undo: '＋ Key', redo: '＋ Key' });
  // Four on Undo grey its + Key; three on Redo leave it. Set key replaces the
  // held key, so it never greys.
  rebound({ undo: four, redo: ['Ctrl+Shift+Z', 'Ctrl+Shift+Y', 'Alt+Shift+Z'], 'marking-menu': ['X', 'J', 'K', 'L'] }, () =>
    assert.deepEqual(buttons(), { 'command-search': '＋ Key', 'marking-menu': 'Set key', cheatsheet: '＋ Key', undo: '＋ Key (greyed)', redo: '＋ Key' }));
  // A key taken away: + Key is offered again.
  rebound({ undo: four.slice(0, 3) }, () => assert.equal(buttons().undo, '＋ Key'));
});

test('as shipped, each command shows the key it always showed: its own shortcut is its first key', async () => {
  const { buttonCommands } = await load('commands');
  // (The scene commands, main-commands.ts.)
  const scene = [...commandsSource.matchAll(/\{ id: '([^']+)', label: '[^']*'(?:, keywords: '[^']*')?, shortcut: '([^']+)'/g)]
    .map(([, id, shortcut]) => ({ id, shortcut }));
  assert.ok(scene.length >= 14, 'the scene commands with keys are found');
  for (const command of [...buttonCommands().filter(command => command.shortcut), ...scene]) {
    assert.equal(commandKeys(command)[0], command.shortcut, command.id);
  }
});
