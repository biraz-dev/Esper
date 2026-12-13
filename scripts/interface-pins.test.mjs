import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { load } from './load-typescript.mjs';

// The pins over the view (layout-editor.ts), drawn from the interface config
// that Settings → Interface keeps, saves and loads. A shared config names each
// pin's command, and one naming what every JavaScript object already has
// ("constructor", "hasOwnProperty", "material-toString") was taken and kept,
// but its pin could not be drawn: at Load config an odd line under Interface
// ("Z.join is not a function"), and at every start after it "Unable to
// start", before Settings had its Interface section with Restore default
// interface. Such a pin is a command this version does not know, drawn and
// said as any other; a pin that still cannot be drawn is left out, and said.

// A page for the layout editor in Node: the elements it makes, nothing drawn.
// A part of an element's markup (`.floating-face`) is made as it is asked for.
function element(tag) {
  const parts = new Map(), classes = () => new Set(e.className.split(/\s+/).filter(Boolean));
  const e = {
    tagName: tag.toUpperCase(), id: '', className: '', type: '', title: '', textContent: '', hidden: false, width: 0, height: 0,
    dataset: {}, attributes: {}, children: [], parent: null, style: {}, onclick: null, drawn: [],
    classList: {
      add: name => { if (!classes().has(name)) e.className = `${e.className} ${name}`.trim(); },
      remove: name => { e.className = [...classes()].filter(other => other !== name).join(' '); },
      contains: name => classes().has(name),
      toggle: (name, on = !classes().has(name)) => { if (on) e.classList.add(name); else e.classList.remove(name); return on; },
    },
    setAttribute(name, value) { e.attributes[name] = String(value); }, getAttribute: name => e.attributes[name] ?? null,
    removeAttribute(name) { delete e.attributes[name]; },
    append(...nodes) { for (const node of nodes) { node.remove?.(); node.parent = e; e.children.push(node); } },
    replaceChildren() { for (const child of e.children) child.parent = null; e.children = []; },
    remove() { if (e.parent) e.parent.children = e.parent.children.filter(child => child !== e); e.parent = null; },
    get innerHTML() { return e.markup ?? ''; }, set innerHTML(markup) { e.markup = markup; parts.clear(); },
    querySelector(selector) {
      if (!parts.has(selector)) parts.set(selector, Object.assign(element('span'), { parent: e, className: selector.startsWith('.') ? selector.slice(1) : '' }));
      return parts.get(selector);
    },
    querySelectorAll: () => [],
    closest(selector) { for (let at = e; at; at = at.parent) if (selector.startsWith('.') && at.classList.contains(selector.slice(1))) return at; return null; },
    // A canvas's 2D context: what drawImage was given is kept, to tell the swatches apart.
    getContext: () => ({
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }), putImageData() {},
      save() {}, restore() {}, clearRect() {}, beginPath() {}, arc() {}, clip() {}, drawImage(image) { e.drawn.push(image); },
    }),
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 1200, bottom: 900, width: 1200, height: 900 }),
  };
  return e;
}
Object.assign(globalThis, {
  document: { createElement: element, body: element('body'), querySelector: () => null, querySelectorAll: () => [] },
  window: { addEventListener() {} },
  MutationObserver: class { observe() {} disconnect() {} }, ResizeObserver: class { observe() {} disconnect() {} },
});

const hotkeys = await load('hotkeys');
const { createLayoutEditor } = await load('layout-editor');
const { defaultInterfaceConfig, getInterfaceConfig, isInterfaceConfig, normalizeInterfaceConfig, restoreDefaultInterface, setInterfaceConfig } = await load('interface-config');
const { buttonCommands } = await load('commands');
const { createMaterials } = await load('materials');
const { CERAMIC_PRESETS, DEFAULT_CERAMIC, ceramicKey } = await load('ceramic');

// The pins' faces as the page draws them: main-commands.ts's decorate, and the material
// swatches it draws with (main-look.ts's drawSwatch and swatch), over Esper's own materials.
// (`file`: main.ts, or one of the pieces cut out of it, docs/main-ts-split.md.)
function cut(from, to, file = 'main.ts') {
  const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${file} still has ${from.trim()}`);
  return source.slice(start, end);
}
const js = source => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const swatchJS = js(cut('  const matcapSwatches = new Map<HTMLCanvasElement, Matcap>();', '  /** The matcaps\' little spheres drawn again', 'main-look.ts'));
const decorateJS = js(`const decorate = ${cut('    decorate: (command, face) => {', '    } });\n', 'main-commands.ts').trim().slice('decorate: '.length)}};`);
const materials = createMaterials();
function mainDecorate() {
  const scope = { document, materials, CERAMIC_PRESETS, ceramicKey, activeCeramic: { ...DEFAULT_CERAMIC },
    lightPins: new Set(), ceramicPins: new Set(), drawCeramicSwatch() {} };
  // (main.ts's own, as it hands them to main-commands.ts.)
  const handed = 'const getActiveCeramic = () => activeCeramic, setPinsShow = value => { pinsShow = value; };';
  return new Function(...Object.keys(scope), `${swatchJS}; let pinsShow = ''; ${handed} ${decorateJS}; return decorate;`)(...Object.values(scope));
}

// Esper's commands as the pins are given them (main.ts shortcutCommands): two of the scene's own, then the buttons'.
const commands = () => [
  { id: 'command-search', label: 'Search commands', run() {} }, { id: 'cheatsheet', label: 'Hotkey cheatsheet', run() {} },
  { id: 'undo', label: 'Undo', shortcut: 'Ctrl+Z', run() {} }, { id: 'delete-selection', label: 'Delete Selection', shortcut: 'Delete', run() {} },
  ...buttonCommands()];
// A layout editor as main.ts makes one at start, with the config as it is now.
function start({ decorate = mainDecorate(), said = [] } = {}) {
  const viewport = element('div');
  const editor = createLayoutEditor({ getCommands: commands, viewport, report: text => said.push(text), canRun: () => true, decorate });
  return { editor, layer: viewport.children[0], said };
}
// Each pin as it shows: its command and place in the config, tooltip, name, face and short label.
const shown = layer => layer.children.map(button => [button.dataset.command, button.dataset.index, button.title, button.attributes['aria-label'],
  button.classList.contains('floating-swatch') ? 'swatch' : /<svg/.test(button.querySelector('.floating-face').innerHTML) ? 'icon' : 'blank',
  button.querySelector('.floating-label').textContent]);

// What every JavaScript object has, by name.
const INHERITED = ['constructor', 'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable', 'toString', 'toLocaleString', 'valueOf',
  '__proto__', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__'];
const MATERIALS = ['white', 'chrome', 'gold', 'redClay', 'greenClay', 'normals', 'silhouette'];

test('the pins of the configs Esper makes: places, tooltips with their keys, names and swatches, as before', () => {
  restoreDefaultInterface();
  try {
    const { layer } = start();
    // As shipped: the seven materials, Clay & glaze and Light & environment, each its own picture.
    assert.deepEqual(shown(layer), [
      ['material-white', '0', 'Material: White', 'Material: White', 'swatch', 'White'],
      ['material-chrome', '1', 'Material: Studio Silver', 'Material: Studio Silver', 'swatch', 'Studio Silver'],
      ['material-gold', '2', 'Material: Satin Gold', 'Material: Satin Gold', 'swatch', 'Satin Gold'],
      ['material-redClay', '3', 'Material: Red Clay', 'Material: Red Clay', 'swatch', 'Red Clay'],
      ['material-greenClay', '4', 'Material: Green Clay', 'Material: Green Clay', 'swatch', 'Green Clay'],
      ['material-normals', '5', 'Material: Normals', 'Material: Normals', 'swatch', 'Normals'],
      ['material-silhouette', '6', 'Material: Silhouette', 'Material: Silhouette', 'swatch', 'Silhouette'],
      ['ceramic', '7', 'Clay & Glaze', 'Clay & Glaze', 'swatch', 'Clay & Glaze'],
      ['light', '8', 'Light & Environment', 'Light & Environment', 'swatch', 'Light & Environment'],
    ]);
    // Each material's swatch is its own matcap's picture (the very one).
    for (const [i, material] of MATERIALS.entries()) assert.equal(layer.children[i].querySelector('.floating-face').children[0].drawn[0], materials[material].matcap.image, material);
    assert.deepEqual(layer.children.slice(7).map(button => button.attributes['data-opens-sheet']), ['ceramic-sheet', 'light-sheet']);
    assert.deepEqual(layer.children[2].style, { left: '104px', bottom: '12px' });
    // Pinned in Edit layout (a tool, Undo, a starting glaze, a command of a later version), keys rebound, saved, loaded.
    const config = defaultInterfaceConfig();
    config.layout.floating.push({ command: 'tool-select', anchor: 'tl', col: 0, row: 2 }, { command: 'undo', anchor: 'tr', col: 2, row: 1 },
      { command: 'delete-selection', anchor: 'tr', col: 3, row: 1 }, { command: 'ceramic-celadon', anchor: 'br', col: 0, row: 0 },
      { command: 'grow-a-handle', anchor: 'br', col: 1, row: 0 });
    config.hotkeys = hotkeys.bind(config.hotkeys, 'undo', 'Ctrl+Y');
    setInterfaceConfig(normalizeInterfaceConfig(JSON.parse(JSON.stringify(config))));
    assert.deepEqual(shown(layer).slice(9), [
      ['tool-select', '9', 'Select Tool · Q', 'Select Tool', 'icon', 'Select Tool'],
      ['undo', '10', 'Undo · Ctrl+Z / Ctrl+Y', 'Undo', 'icon', 'Undo'],
      ['delete-selection', '11', 'Delete Selection · Delete / Backspace', 'Delete Selection', 'icon', 'Delete Selection'],
      ['ceramic-celadon', '12', 'Ceramic: Celadon', 'Ceramic: Celadon', 'swatch', 'Ceramic: Celadon'],
      ['grow-a-handle', '13', 'grow-a-handle', 'grow-a-handle', 'icon', 'grow-a-handle'],
    ]);
    assert.equal(layer.children[12].attributes['data-opens-sheet'], undefined, 'a starting glaze opens no sheet');
  } finally { restoreDefaultInterface(); }
});

test('a shared config pinning what every object has: loaded, drawn as commands this version does not know, and Esper starts again', () => {
  restoreDefaultInterface();
  try {
    // At start, as shipped.
    const { layer, said } = start();
    assert.equal(layer.children.length, 9);
    // Settings → Interface → Load config…, as customize.ts reads the file.
    const names = [...INHERITED, ...INHERITED.map(name => `material-${name}`)];
    const file = JSON.stringify({ format: 'esper-interface', version: 4,
      layout: { order: {}, floating: [...names, 'material-gold'].map((command, i) => ({ command, anchor: 'tl', col: i % 12, row: Math.floor(i / 12) })) } });
    const parsed = JSON.parse(file);
    assert.ok(isInterfaceConfig(parsed));
    setInterfaceConfig(normalizeInterfaceConfig(parsed));
    assert.deepEqual(getInterfaceConfig().layout.floating.map(icon => icon.command), [...names, 'material-gold'], 'every pin is kept, as before');
    const unknown = names.map((command, i) => [command, String(i), command, command, 'icon', command]);
    assert.deepEqual(shown(layer), [...unknown, ['material-gold', String(names.length), 'Material: Satin Gold', 'Material: Satin Gold', 'swatch', 'Satin Gold']]);
    // Pressed: what any pin of a command this version does not have says.
    for (const button of layer.children.slice(0, 2)) button.onclick({ preventDefault() {} });
    assert.deepEqual(said, ['constructor: not available in this version', 'hasOwnProperty: not available in this version']);
    // The next start: the same pins.
    const again = start();
    assert.deepEqual(shown(again.layer), shown(layer));
    assert.deepEqual(again.said, [], 'nothing to say');
  } finally { restoreDefaultInterface(); }
});

test('a pin that cannot be drawn is left out, and said: the others are drawn, each in its own place', () => {
  restoreDefaultInterface();
  const logged = [], error = console.error;
  console.error = (...args) => logged.push(args);
  // A face that cannot be drawn (none of Esper's own is known to fail: as if Light & environment's picture did).
  const real = mainDecorate();
  let failing = true;
  try {
    const { layer, said } = start({ decorate: (command, face) => {
      if (failing && command === 'light') throw new Error('the studio is not ready');
      return real(command, face);
    } });
    assert.deepEqual(shown(layer).map(([command, index]) => [command, index]),
      [...MATERIALS.map((material, i) => [`material-${material}`, String(i)]), ['ceramic', '7']]);
    assert.deepEqual(said, ['Light & Environment: its pin could not be drawn, so it is left out']);
    assert.equal(logged.length, 1); assert.match(String(logged[0][0]), /the studio is not ready/);
    // Still in the config, in its place (a config saved now keeps it), and drawn again once it can be.
    assert.equal(getInterfaceConfig().layout.floating[8].command, 'light');
    failing = false; restoreDefaultInterface();
    assert.deepEqual(shown(layer).map(([command, index]) => [command, index]).slice(7), [['ceramic', '7'], ['light', '8']]);
  } finally { failing = false; restoreDefaultInterface(); console.error = error; }
});

test('main.ts: a material pin\'s face is the swatch of one of Esper\'s own materials, and of nothing else', () => {
  const decorate = mainDecorate();
  for (const material of MATERIALS) {
    const face = element('span');
    assert.equal(decorate(`material-${material}`, face), true, material);
    assert.equal(face.children.length, 1, material); assert.equal(face.children[0].drawn.length, 1, material);
    assert.equal(face.children[0].drawn[0], materials[material].matcap.image, `${material}: its own matcap`);
  }
  // What every object has, and a material this version does not have: its icon, as before for the second.
  for (const name of [...INHERITED, 'mystery', '']) {
    const face = element('span');
    assert.equal(decorate(`material-${name}`, face), false, name);
    assert.deepEqual(face.children, [], name);
  }
  // As before: Clay & glaze, its starting glazes, and Light & environment draw their own; other commands keep their icons.
  for (const [command, own] of [['ceramic', true], ['ceramic-celadon', true], ['light', true], ['undo', false], ['constructor', false]]) {
    assert.equal(decorate(command, element('span')), own, command);
  }
});
