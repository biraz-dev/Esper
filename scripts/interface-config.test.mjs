import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

const hotkeys = await load('hotkeys');
const { normalizeInterfaceConfig, defaultInterfaceConfig, isInterfaceConfig, setInterfaceConfig, interfaceConfigText, restoreDefaultInterface } = await load('interface-config');
const { normalizeMarkingConfig, buildMarkingMenu, DEFAULT_MARKING_CONFIG, MAX_ITEMS, MAX_CATEGORIES, shortLabel } = await load('marking-menu-items');
const { initialsIcon, ICONS, iconNameFor } = await load('menu-icons');

test('key events read as combinations; Cmd counts as Ctrl', () => {
  const key = (k, mods = {}) => hotkeys.comboOf({ key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });
  assert.equal(key('z', { ctrlKey: true }), 'Ctrl+Z');
  assert.equal(key('Z', { metaKey: true, shiftKey: true }), 'Ctrl+Shift+Z');
  assert.equal(key(' '), 'Space');
  assert.equal(key('?', { shiftKey: true }), 'Shift+?');
  assert.equal(key('Shift', { shiftKey: true }), null);
  // Option (Alt) changes the character on a Mac; the physical key still reads.
  assert.equal(key('©', { metaKey: true, altKey: true, code: 'KeyG' }), 'Ctrl+Alt+G');
  assert.equal(key('g', { ctrlKey: true, altKey: true, code: 'KeyG' }), 'Ctrl+Alt+G');
  assert.equal(key('¡', { altKey: true, code: 'Digit1' }), 'Alt+1');
  // Group is G and Ungroup Alt+G (Option+G types © on a Mac): Ctrl+G is the browser's Find next.
  assert.equal(key('©', { altKey: true, code: 'KeyG' }), 'Alt+G');
  assert.deepEqual(hotkeys.DEFAULT_KEYMAP['group-selection'], ['G']);
  assert.deepEqual(hotkeys.DEFAULT_KEYMAP['ungroup-selection'], ['Alt+G']);
  assert.equal(hotkeys.normalizeCombo('shift+ctrl+z'), 'Ctrl+Shift+Z');
  assert.equal(hotkeys.normalizeCombo('cmd+k'), 'Ctrl+K');
  assert.equal(hotkeys.normalizeCombo('banana+k'), null);
});

test('a saved keymap gains the commands added since, without taking keys the user gave away', () => {
  // Saved before Group existed: it gets G and Alt+G.
  const before = structuredClone(hotkeys.DEFAULT_KEYMAP);
  delete before['group-selection']; delete before['ungroup-selection'];
  const loaded = normalizeInterfaceConfig({ ...defaultInterfaceConfig(), hotkeys: before }).hotkeys;
  assert.deepEqual(loaded['group-selection'], ['G']);
  assert.deepEqual(loaded['ungroup-selection'], ['Alt+G']);
  // G already bound to something else stays there; an unbound command stays unbound.
  const custom = { ...before, 'add-sdf-cube': ['G'], undo: [] };
  const kept = normalizeInterfaceConfig({ ...defaultInterfaceConfig(), hotkeys: custom }).hotkeys;
  assert.deepEqual(kept['add-sdf-cube'], ['G']);
  assert.deepEqual(kept['group-selection'], []);
  assert.deepEqual(kept['ungroup-selection'], ['Alt+G']);
  assert.deepEqual(kept.undo, []);
});

test('binding a combination takes it from its previous command; held keys stay single', () => {
  const map = hotkeys.bind(structuredClone(hotkeys.DEFAULT_KEYMAP), 'add-sdf-cube', 'W');
  assert.deepEqual(map['tool-move'], []);
  assert.deepEqual(map['add-sdf-cube'], ['W']);
  const held = hotkeys.bind(map, 'marking-menu', 'C');
  assert.deepEqual(held['marking-menu'], ['C']);
  const clean = hotkeys.normalizeKeymap({ undo: ['ctrl+z', 'Ctrl+Z'], redo: ['Ctrl+Z'], 'marking-menu': ['Ctrl+X'] });
  assert.deepEqual(clean.undo, ['Ctrl+Z'], 'no duplicate');
  assert.deepEqual(clean.redo, [], 'a combination runs one command');
  assert.deepEqual(clean['marking-menu'], [], 'a held key has no modifiers');
});

test('the keymap answers matches and lookups', () => {
  hotkeys.setKeymap({ ...hotkeys.DEFAULT_KEYMAP, 'add-sdf-cube': ['Shift+C'] });
  const event = { key: 'C', ctrlKey: false, metaKey: false, altKey: false, shiftKey: true };
  assert.equal(hotkeys.commandFor(event), 'add-sdf-cube');
  assert.ok(hotkeys.matches({ key: 'w', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }, 'tool-move'));
  assert.equal(hotkeys.heldKey('marking-menu'), 'X');
  assert.equal(hotkeys.keyName(' '), 'Space');
  hotkeys.setKeymap(hotkeys.DEFAULT_KEYMAP);
});

// A shared interface config names commands, and what every JavaScript object
// already has ("constructor", "hasOwnProperty", "toString", "__proto__") is
// no command of Esper's: keysFor once gave Object itself for "constructor",
// and a pin for it could not be drawn (interface-pins.test.mjs).
const INHERITED = ['constructor', 'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable', 'toString', 'toLocaleString', 'valueOf',
  '__proto__', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__'];

test('what every object has is no command: no keys, no match, no held key; the keymap\'s own entries as before', () => {
  const q = { key: 'q', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };
  for (const id of INHERITED) {
    assert.deepEqual(hotkeys.keysFor(id), [], id);
    assert.equal(hotkeys.matches(q, id), false, id);
    assert.equal(hotkeys.heldKey(id), '', id);
  }
  // As before.
  assert.deepEqual(hotkeys.keysFor('delete-selection'), ['Delete', 'Backspace']);
  assert.deepEqual(hotkeys.keysFor('add-sdf-cube'), []);
  assert.ok(hotkeys.matches(q, 'tool-select'));
  assert.equal(hotkeys.heldKey('marking-menu'), 'X');
  // A config's own entry of such a name is kept, as any command this version does not know.
  hotkeys.setKeymap({ ...hotkeys.DEFAULT_KEYMAP, constructor: ['Ctrl+K'] });
  try {
    assert.deepEqual(hotkeys.keysFor('constructor'), ['Ctrl+K']);
    assert.ok(hotkeys.matches({ ...q, key: 'k', ctrlKey: true }, 'constructor'));
    assert.deepEqual(hotkeys.keysFor('hasOwnProperty'), []);
  } finally { hotkeys.setKeymap(hotkeys.DEFAULT_KEYMAP); }
});

test('a hand-written "__proto__" in a keymap is no command: not the keymap\'s prototype, and it takes no key', () => {
  // As JSON.parse reads a file: "__proto__" is a name of its own there.
  const written = JSON.parse('{ "__proto__": ["Q"], "tool-select": ["Q"], "undo": ["Ctrl+Z"] }');
  const map = hotkeys.normalizeKeymap(written);
  assert.equal(Object.getPrototypeOf(map), Object.prototype, 'a plain keymap, not one made from a list');
  assert.equal(map.map, undefined);
  assert.deepEqual(Object.keys(map), ['tool-select', 'undo']);
  assert.deepEqual(map['tool-select'], ['Q'], 'Select keeps Q');
  // Loaded as a config.
  const loaded = normalizeInterfaceConfig({ format: 'esper-interface', version: 4, hotkeys: written }).hotkeys;
  assert.deepEqual(loaded['tool-select'], ['Q']);
  assert.equal(Object.hasOwn(loaded, '__proto__'), false);
});

test('the plus key survives being bound and saved', () => {
  // Pressed in Hotkeys: numpad + (or + on a layout without Shift), Shift++ on a US keyboard, Ctrl++.
  const key = (k, mods = {}) => hotkeys.comboOf({ key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });
  for (const combo of [key('+'), key('+', { shiftKey: true }), key('+', { ctrlKey: true })]) {
    assert.equal(hotkeys.normalizeCombo(combo), combo);
    const saved = normalizeInterfaceConfig({ ...defaultInterfaceConfig(), hotkeys: hotkeys.bind(structuredClone(hotkeys.DEFAULT_KEYMAP), 'add-sdf-cube', combo) });
    assert.deepEqual(saved.hotkeys['add-sdf-cube'], [combo]);
  }
  // Written by hand too; a stray trailing + is still no key.
  assert.equal(hotkeys.normalizeCombo('ctrl + +'), 'Ctrl++');
  assert.equal(hotkeys.normalizeCombo('Shift+'), null);
});

test('a key with a long name survives being bound and saved', () => {
  const event = (key, mods = {}) => ({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });
  // A media key, two launch keys and a TV key, by their names in the UI
  // Events list of keys; the TV key's 25 letters are among the longest there.
  for (const name of ['MediaTrackPrevious', 'LaunchApplication1', 'LaunchMediaPlayer', 'TVAudioDescriptionMixDown']) {
    for (const pressed of [event(name), event(name, { ctrlKey: true, shiftKey: true })]) {
      const combo = hotkeys.comboOf(pressed);
      assert.equal(hotkeys.normalizeCombo(combo), combo);
      // Recorded in Hotkeys as customize.ts records it ("… now runs Add SDF Cube."):
      // it runs the command, and nothing else in the keymap changes.
      try {
        setInterfaceConfig({ hotkeys: hotkeys.bind(hotkeys.getKeymap(), 'add-sdf-cube', combo) });
        assert.deepEqual(hotkeys.getKeymap(), { ...hotkeys.DEFAULT_KEYMAP, 'add-sdf-cube': [combo] });
        assert.equal(hotkeys.commandFor(pressed), 'add-sdf-cube');
        // Saved to a file (Save config) and loaded again.
        assert.deepEqual(normalizeInterfaceConfig(JSON.parse(interfaceConfigText())).hotkeys['add-sdf-cube'], [combo]);
      } finally { restoreDefaultInterface(); }
    }
  }
  // Written by hand too, up to 32 letters; a longer name is still no key.
  const long = 'K'.repeat(32);
  assert.equal(hotkeys.normalizeCombo(`ctrl+${long}`), `Ctrl+${long}`);
  assert.equal(hotkeys.normalizeCombo(`${long}K`), null);
});

test('marking configs keep their limits and drop the unknown', () => {
  const big = { categories: Array.from({ length: 12 }, (_, i) => ({ label: `  C${i}  `, icon: 'cube',
    items: Array.from({ length: 10 }, (_, j) => ({ command: `cmd-${j}`, label: j ? undefined : 'First', junk: 1 })) })) };
  const config = normalizeMarkingConfig(big);
  assert.equal(config.categories.length, MAX_CATEGORIES);
  assert.equal(config.categories[0].items.length, MAX_ITEMS);
  assert.equal(config.categories[0].label, 'C0');
  assert.deepEqual(config.categories[0].items[0], { command: 'cmd-0', label: 'First' });
  assert.deepEqual(normalizeMarkingConfig('nonsense'), structuredClone(DEFAULT_MARKING_CONFIG));
  const menu = buildMarkingMenu({ categories: [{ label: 'Mine', items: [{ command: 'add-sdf-cube' }, { command: 'mystery' }] }] },
    id => id === 'add-sdf-cube' ? 'Add SDF Cube' : undefined);
  assert.equal(menu[0].children[0].label, 'Cube');
  assert.equal(menu[0].children[0].icon, ICONS[iconNameFor('add-sdf-cube')], 'a known command draws its own glyph');
  assert.match(menu[0].children[1].icon, /<text/, 'a command without an icon takes initials');
  assert.equal(shortLabel('Toggle Wireframe'), 'Wireframe');
  assert.ok(!initialsIcon('<script>').includes('<script>'), 'labels are escaped');
});

test('a version 1 config keeps its pins on the grid and gains the material pins its tray held', () => {
  const old = { format: 'esper-interface', version: 1, layout: { order: { shading: ['shading:gold'], 'tool-rail': ['tool:scale'] },
    floating: [{ command: 'screen-cut', x: .9, y: .1 }, { command: 'material-gold', x: .02, y: .98 }] } };
  const upgraded = normalizeInterfaceConfig(old);
  assert.equal(upgraded.version, 4);
  assert.deepEqual(upgraded.layout.floating[0], { command: 'screen-cut', anchor: 'tr', col: 2, row: 1 });
  assert.equal(upgraded.layout.floating.filter(pin => pin.command === 'material-gold').length, 1, 'a pinned material is not added twice');
  assert.deepEqual(upgraded.layout.floating.map(pin => pin.command).sort(),
    ['ceramic', 'light', 'material-chrome', 'material-gold', 'material-greenClay', 'material-normals', 'material-redClay', 'material-silhouette', 'material-white', 'screen-cut']);
  assert.equal(new Set(upgraded.layout.floating.map(pin => `${pin.anchor} ${pin.col} ${pin.row}`)).size, 10, 'no two pins share a cell');
  assert.equal(upgraded.layout.order.shading, undefined, 'the tray order is gone');
  // A version 2 config without materials keeps them removed, and gains the
  // Clay & glaze pin (version 3's) and the Light pin (version 4's), once:
  // removed after, they stay removed.
  assert.deepEqual(normalizeInterfaceConfig({ ...upgraded, version: 2, layout: { ...upgraded.layout, floating: [] } }).layout.floating,
    [{ command: 'ceramic', anchor: 'bl', col: 7, row: 0 }, { command: 'light', anchor: 'bl', col: 8, row: 0 }]);
  assert.deepEqual(normalizeInterfaceConfig({ ...upgraded, version: 3, layout: { ...upgraded.layout, floating: [] } }).layout.floating,
    [{ command: 'light', anchor: 'bl', col: 8, row: 0 }], 'a version 3 layout already had its Clay pin');
  assert.deepEqual(normalizeInterfaceConfig({ ...upgraded, layout: { ...upgraded.layout, floating: [] } }).layout.floating, []);
  // Where its cell is taken, it moves along the row.
  const taken = normalizeInterfaceConfig({ ...upgraded, version: 2, layout: { ...upgraded.layout, floating: [{ command: 'undo', anchor: 'bl', col: 7, row: 0 }] } });
  assert.deepEqual(taken.layout.floating.slice(1), [{ command: 'ceramic', anchor: 'bl', col: 8, row: 0 }, { command: 'light', anchor: 'bl', col: 9, row: 0 }]);
});

test('interface configs round-trip, and anything else becomes the defaults', () => {
  const config = defaultInterfaceConfig();
  assert.equal(config.version, 4);
  assert.deepEqual(config.layout.floating.map(pin => [pin.command, pin.anchor, pin.col, pin.row]).slice(0, 2),
    [['material-white', 'bl', 0, 0], ['material-chrome', 'bl', 1, 0]], 'the materials are pins along the bottom left');
  assert.deepEqual(config.layout.floating.slice(-2), [{ command: 'ceramic', anchor: 'bl', col: 7, row: 0 }, { command: 'light', anchor: 'bl', col: 8, row: 0 }],
    'Clay & glaze, then Light & Environment, end their row');
  assert.equal(config.layout.floating.length, 9);
  config.layout.floating.push({ command: 'screen-cut', anchor: 'tr', col: 2, row: 1 });
  config.layout.floating.push({ command: 'undo', anchor: 'tr', col: 2, row: 1 });
  config.layout.order['tool-rail'] = ['tool:rotate', 'tool:select'];
  config.markingMenu.rightClick = false;
  const again = normalizeInterfaceConfig(JSON.parse(JSON.stringify(config)));
  assert.deepEqual(again.layout.floating[9], { command: 'screen-cut', anchor: 'tr', col: 2, row: 1 });
  assert.deepEqual(again.layout.floating[10], { command: 'undo', anchor: 'tr', col: 3, row: 1 }, 'two pins in one cell: the later moves along');
  assert.deepEqual(again.layout.order['tool-rail'], ['tool:rotate', 'tool:select']);
  assert.equal(again.markingMenu.rightClick, false);
  assert.ok(isInterfaceConfig(again));
  assert.ok(!isInterfaceConfig({ objects: [] }));
  const fallback = normalizeInterfaceConfig(42);
  assert.deepEqual(fallback.hotkeys, defaultInterfaceConfig().hotkeys);
  assert.equal(fallback.markingMenu.categories.length, 8);
});
