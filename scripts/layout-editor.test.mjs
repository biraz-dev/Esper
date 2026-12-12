import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setInterval as nodeSetInterval, setTimeout as nodeSetTimeout } from 'node:timers';
import { load } from './load-typescript.mjs';

// Edit layout (src/layout-editor.ts) on a stand-in page: a window 1280 by 800
// pixels, the bar along the top, the tool rail down the left and the view
// beside it, as the page lays them out. Buttons are dragged from the bars to
// the view to pin them; pins are dragged about the view and off it.

const VOID = new Set(['input', 'br', 'hr', 'img', 'meta', 'link']);
const camel = name => name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
/** A stand-in page element: enough of the DOM for the layout editor to build its pins and follow a drag. */
class Element {
  constructor(tag = 'div', rect = null) {
    this.tagName = tag.toUpperCase(); this.children = []; this.parentElement = null;
    this.attributes = {}; this.dataset = {}; this.hidden = false; this.textContent = ''; this.value = ''; this.rect = rect;
    // Every write to a style is kept, so a test can tell what was drawn again.
    const writes = this.styleWrites = [];
    this.style = new Proxy({
      getPropertyValue(name) { return this[name] ?? ''; }, setProperty(name, value) { this[name] = value; },
    }, { set(style, name, value) { writes.push(name); style[name] = value; return true; } });
    const classes = new Set();
    this.classList = { add: (...names) => names.forEach(name => classes.add(name)), remove: (...names) => names.forEach(name => classes.delete(name)),
      contains: name => classes.has(name), toggle: (name, on) => (on ?? !classes.has(name)) ? (classes.add(name), true) : (classes.delete(name), false) };
    Object.defineProperty(this, 'className', { get: () => [...classes].join(' '), set: value => { classes.clear(); String(value).split(/\s+/).filter(Boolean).forEach(name => classes.add(name)); } });
  }
  get id() { return this.attributes.id ?? ''; }
  set id(value) { this.attributes.id = String(value); }
  get options() { return this.children.filter(child => child.tagName === 'OPTION'); }
  set innerHTML(markup) {
    this.replaceChildren();
    const open = [this];
    for (const [, close, tag, attributes, single] of markup.matchAll(/<(\/?)([a-zA-Z][\w-]*)([^>]*?)(\/?)>/g)) {
      if (close) { open.pop(); continue; }
      const element = new Element(tag);
      for (const [, name, value] of attributes.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) element.setAttribute(name, value ?? '');
      open.at(-1).append(element);
      if (!single && !VOID.has(tag.toLowerCase())) open.push(element);
    }
  }
  setAttribute(name, value) {
    if (name === 'class') this.className = value;
    else if (name.startsWith('data-')) this.dataset[camel(name.slice(5))] = String(value);
    else this.attributes[name] = String(value);
  }
  getAttribute(name) { return name.startsWith('data-') ? this.dataset[camel(name.slice(5))] ?? null : name === 'class' ? this.className : this.attributes[name] ?? null; }
  removeAttribute(name) { if (name.startsWith('data-')) delete this.dataset[camel(name.slice(5))]; else delete this.attributes[name]; }
  append(...nodes) { for (const node of nodes) { node.remove(); node.parentElement = this; this.children.push(node); } }
  remove() { if (this.parentElement) { this.parentElement.children.splice(this.parentElement.children.indexOf(this), 1); this.parentElement = null; } }
  replaceChildren(...nodes) { for (const child of [...this.children]) child.remove(); this.append(...nodes); }
  insert(node, offset) { const parent = this.parentElement; node.remove(); parent.children.splice(parent.children.indexOf(this) + offset, 0, node); node.parentElement = parent; }
  before(node) { this.insert(node, 0); }
  after(node) { this.insert(node, 1); }
  replaceWith(node) { this.before(node); this.remove(); }
  contains(other) { for (let node = other; node; node = node.parentElement) if (node === this) return true; return false; }
  matches(selector, scope = null) { return selector.split(',').some(one => matchesComplex(this, one.trim(), scope)); }
  closest(selector) { for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node; return null; }
  querySelectorAll(selector) {
    const found = [], walk = node => { for (const child of node.children) { if (child.matches(selector, this)) found.push(child); walk(child); } };
    walk(this); return found;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  cloneNode(deep) {
    const copy = new Element(this.tagName.toLowerCase(), this.rect);
    Object.assign(copy.attributes, this.attributes); Object.assign(copy.dataset, this.dataset); copy.className = this.className;
    for (const [name, value] of Object.entries(this.style)) if (typeof value === 'string') copy.style[name] = value;
    if (deep) copy.append(...this.children.map(child => child.cloneNode(true)));
    return copy;
  }
  getBoundingClientRect() {
    const { left = 0, top = 0, width = 0, height = 0 } = this.rect ?? {};
    return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top };
  }
}
/** One compound selector (`button`, `#id`, `.class`, `[name="value"]`, `:scope`, `*`) against an element. */
function matchesCompound(element, compound, scope) {
  const [, tag] = compound.match(/^(\*|[a-zA-Z][\w-]*)?/);
  if (tag && tag !== '*' && element.tagName !== tag.toUpperCase()) return false;
  for (const [part] of compound.slice(tag?.length ?? 0).matchAll(/#[\w-]+|\.[\w-]+|\[[^\]]+\]|:scope/g)) {
    if (part === ':scope') { if (element !== scope) return false; }
    else if (part[0] === '#') { if (element.id !== part.slice(1)) return false; }
    else if (part[0] === '.') { if (!element.classList.contains(part.slice(1))) return false; }
    else {
      const [, name, value] = part.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/);
      const actual = element.getAttribute(name);
      if (actual === null || (value !== undefined && actual !== value)) return false;
    }
  }
  return true;
}
function matchesComplex(element, selector, scope) {
  const parts = selector.replace(/\s*>\s*/g, ' > ').split(/\s+/);
  const from = (node, index) => {
    if (!matchesCompound(node, parts[index], scope)) return false;
    if (index === 0) return true;
    if (parts[index - 1] === '>') return !!node.parentElement && from(node.parentElement, index - 2);
    for (let parent = node.parentElement; parent; parent = parent.parentElement) if (from(parent, index - 1)) return true;
    return false;
  };
  return from(element, parts.length - 1);
}

/** The page as a 1280 by 800 window lays it out, with the editor built over it. */
async function page({ width = 947, height = 740 } = {}) {
  const box = (left, top, w, h) => ({ left, top, width: w, height: h });
  const root = new Element('html'), body = new Element('body');
  root.append(body);
  const bar = new Element('header', box(0, 0, 1280, 36)); bar.id = 'project-bar';
  const projectMenu = new Element('button', box(60, 4, 80, 28)); projectMenu.id = 'project-menu';
  const history = new Element('div', box(150, 4, 64, 28)); history.className = 'history-actions';
  const undo = new Element('button', box(150, 4, 30, 28)); undo.id = 'undo'; history.append(undo);
  const search = new Element('button', box(230, 4, 120, 28)); search.id = 'open-command-search';
  bar.append(projectMenu, history, search);
  const rail = new Element('nav', box(0, 36, 52, 740)); rail.id = 'tool-rail';
  const tools = new Element('div', box(4, 42, 44, 164)); tools.setAttribute('role', 'group');
  for (const [index, tool] of ['select', 'translate', 'scale', 'rotate'].entries()) {
    const button = new Element('button', box(4, 42 + index * 42, 44, 38)); button.dataset.tool = tool; tools.append(button);
  }
  const lineCut = new Element('button', box(4, 222, 44, 38)); lineCut.id = 'screen-cut';
  const circleCut = new Element('button', box(4, 264, 44, 38)); circleCut.id = 'screen-cut-circle';
  rail.append(tools, new Element('hr'), lineCut, circleCut);
  const viewport = new Element('main', box(52, 36, width, height)); viewport.id = 'viewport';
  const canvas = new Element('canvas', box(52, 36, width, height));
  // The view's own controls, as the page puts them: the view cube and the lens at the top right, the tool's target at the top left.
  const cube = new Element('div'), lens = new Element('div'), context = new Element('div'), target = new Element('div');
  cube.id = 'view-cube'; lens.id = 'viewport-view'; context.id = 'tool-context'; target.id = 'tool-target';
  context.append(target);
  viewport.append(canvas, cube, lens, context);
  const place = () => {
    const { left, top, width: w } = viewport.rect;
    cube.rect = box(left + w - 128, top + 8, 120, 144); lens.rect = box(left + w - 137, top + 154, 125, 52); target.rect = box(left + 12, top + 8, 99, 24);
  };
  place();
  body.append(bar, rail, viewport);

  const listeners = {}, observers = [];
  // The page's clock: every frame asked for and every timer set is counted, by its bare name or as the
  // window's. (No frame is drawn here. The timers are Node's own: they run as ever, and never hold the tests open.)
  const timers = { frames: 0, timeouts: 0, intervals: 0 };
  const counted = (count, set) => (...given) => { timers[count]++; const timer = set(...given); timer.unref(); return timer; };
  const clock = { requestAnimationFrame: () => { timers.frames++; return 0; },
    setTimeout: counted('timeouts', nodeSetTimeout), setInterval: counted('intervals', nodeSetInterval) };
  Object.assign(globalThis, {
    Element,
    document: { body, documentElement: root, createElement: tag => new Element(tag), createComment: () => new Element('#comment'),
      querySelector: selector => root.querySelector(selector), querySelectorAll: selector => root.querySelectorAll(selector) },
    window: { addEventListener(type, listener) { (listeners[type] ??= []).push(listener); }, ...clock },
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { constructor(callback) { this.callback = callback; this.observed = []; observers.push(this); } observe(element) { this.observed.push(element); } disconnect() {} },
    ...clock,
  });
  const commands = [
    ...['select', 'translate', 'scale', 'rotate'].map(tool => ({ id: `tool-${tool}`, label: `${tool[0].toUpperCase()}${tool.slice(1)} Tool`, selector: `[data-tool="${tool}"]`, run() {} })),
    { id: 'screen-cut', label: 'Line cut', selector: '#screen-cut', run() {} },
    { id: 'screen-cut-circle', label: 'Circle cut', selector: '#screen-cut-circle', run() {} },
    { id: 'undo', label: 'Undo', selector: '#undo', run() {} },
  ];
  const reports = [];
  const { createLayoutEditor } = await load('layout-editor');
  const editor = createLayoutEditor({ getCommands: () => commands, viewport, report: text => reports.push(text), canRun: () => true });
  /** A pointer event as the browser sends it to the window: the mouse's unless told otherwise. */
  const event = (type, { id = 1, kind = 'mouse', primary = true, x = 0, y = 0, target = canvas } = {}) => ({
    type, pointerId: id, pointerType: kind, isPrimary: primary, button: 0, clientX: x, clientY: y, target,
    defaultPrevented: false, stopped: false, preventDefault() { this.defaultPrevented = true; }, stopImmediatePropagation() { this.stopped = true; }, stopPropagation() {},
  });
  const send = (type, options) => { const sent = type === 'blur' ? { type } : event(type, options); for (const listener of listeners[type] ?? []) { listener(sent); if (sent.stopped) break; } return sent; };
  const middle = element => { const r = element.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
  return {
    editor, viewport, reports, observers, timers,
    $: selector => root.querySelector(selector), middle, send,
    /** A press, some movement and (unless `lift` is false) the lift, as one pointer: the mouse unless told otherwise. */
    drag(from, to, { lift = true, ...pointer } = {}) {
      const start = middle(from);
      send('pointerdown', { ...pointer, ...start, target: from });
      for (let step = 1; step <= 6; step++) send('pointermove', { ...pointer, x: start.x + (to.x - start.x) * step / 6, y: start.y + (to.y - start.y) * step / 6 });
      if (lift) send('pointerup', { ...pointer, ...to });
    },
    /** A tap: a press and its lift at one place, on the view unless told otherwise. */
    tap(at, pointer = {}) { send('pointerdown', { ...pointer, ...at, target: pointer.target ?? canvas }); send('pointerup', { ...pointer, ...at, target: pointer.target ?? canvas }); },
    ghosts: () => body.children.filter(child => child.classList.contains('layout-ghost')),
    markers: () => body.children.filter(child => child.classList.contains('layout-marker')),
    pins: () => root.querySelectorAll('.floating-shortcut'),
    pin: command => root.querySelector(`.floating-shortcut[data-command="${command}"]`),
    railOrder: () => tools.children.map(button => button.dataset.tool).join(','),
    /** The view takes a new size, and the page tells whoever watches it. */
    resize(w, h) { viewport.rect = { ...viewport.rect, width: w, height: h }; canvas.rect = { ...viewport.rect }; place(); for (const observer of observers) if (observer.observed.includes(viewport)) observer.callback([{ target: viewport }]); },
  };
}

const { getInterfaceConfig, setInterfaceConfig, restoreDefaultInterface, DEFAULT_LAYOUT, PIN_SIZE } = await load('interface-config');
const saved = () => JSON.stringify(getInterfaceConfig().layout);
/** A finger: its own pointer, the first on the screen unless told otherwise. */
const finger = (id, primary = true) => ({ id, kind: 'touch', primary });

test('a finger\'s drag that the browser takes for a pan leaves no ghost, and the next tap on the view pins nothing', async () => {
  restoreDefaultInterface();
  const view = await page(); view.editor.setEditing(true);
  const before = saved(), rotate = view.$('[data-tool="rotate"]');
  // Rotate dragged towards the view, then the browser takes the finger to pan (pointercancel).
  view.drag(rotate, { x: 202, y: 348 }, { ...finger(5), lift: false });
  assert.equal(view.ghosts().length, 1, 'while it is dragged, its ghost follows');
  view.send('pointercancel', { ...finger(5), x: 202, y: 348 });
  assert.equal(view.ghosts().length, 0, 'no ghost left on the page');
  assert.equal(view.markers().length, 0, 'no marker left');
  assert.equal(rotate.classList.contains('layout-dragging'), false, 'Rotate no longer shown as dragged');
  assert.equal(saved(), before, 'nothing pinned, moved or saved');
  // A tap on the view afterwards, somewhere else.
  view.tap({ x: 715, y: 560 }, finger(6));
  assert.equal(view.pin('tool-rotate'), null, 'the tap pinned nothing');
  assert.equal(saved(), before);
  assert.equal(view.railOrder(), 'select,translate,scale,rotate');
  assert.deepEqual(view.reports, [view.reports[0]], 'nothing reported after the editing line');
});

test('the window losing focus in the middle of a drag ends it with nothing changed', async () => {
  restoreDefaultInterface();
  const view = await page(); view.editor.setEditing(true);
  const before = saved(), lineCut = view.$('#screen-cut');
  view.drag(lineCut, { x: 500, y: 300 }, { lift: false });
  assert.equal(view.ghosts().length, 1);
  view.send('blur');
  assert.equal(view.ghosts().length, 0, 'no ghost left on the page');
  assert.equal(lineCut.classList.contains('layout-dragging'), false);
  // Back in the window, the mouse let go over the view: nothing is pinned.
  view.send('pointerup', { x: 500, y: 300 });
  assert.equal(view.pin('screen-cut'), null);
  assert.equal(saved(), before);
});

test('a drag whose release never came is let go at the next press: one ghost at most, and a tap pins nothing', async () => {
  restoreDefaultInterface();
  const view = await page(); view.editor.setEditing(true);
  const before = saved(), rotate = view.$('[data-tool="rotate"]'), scale = view.$('[data-tool="scale"]');
  // Rotate dragged by a finger whose release never reached the page.
  view.drag(rotate, { x: 202, y: 348 }, { ...finger(5), lift: false });
  // A new first finger on Scale: Rotate's drag is over, and only Scale's ghost shows.
  view.send('pointerdown', { ...finger(7), ...view.middle(scale), target: scale });
  assert.equal(view.ghosts().length, 1, 'one ghost: the old one went');
  assert.equal(rotate.classList.contains('layout-dragging'), false);
  view.send('pointerup', { ...finger(7), ...view.middle(scale) });
  assert.equal(view.ghosts().length, 0);
  // Again, and this time a tap on the view follows.
  view.drag(rotate, { x: 202, y: 348 }, { ...finger(8), lift: false });
  view.tap({ x: 715, y: 560 }, finger(9));
  assert.equal(view.ghosts().length, 0);
  assert.equal(view.pin('tool-rotate'), null, 'the tap pinned nothing');
  assert.equal(saved(), before, 'nothing pinned, moved or saved');
  // The mouse's own press again, after a release that never came, is a fresh start too.
  view.drag(rotate, { x: 202, y: 348 }, { lift: false });
  view.tap({ x: 715, y: 560 });
  assert.equal(view.ghosts().length, 0);
  assert.equal(saved(), before);
});

test('a second finger takes nothing over: the first finger\'s drag goes on and is dropped where that finger lifts', async () => {
  restoreDefaultInterface();
  const view = await page(); view.editor.setEditing(true);
  const rotate = view.$('[data-tool="rotate"]'), scale = view.$('[data-tool="scale"]');
  view.drag(rotate, { x: 300, y: 400 }, { ...finger(5), lift: false });
  // A second finger lands on Scale, moves and lifts elsewhere on the view.
  view.send('pointerdown', { ...finger(6, false), ...view.middle(scale), target: scale });
  assert.equal(view.ghosts().length, 1, 'no second ghost');
  assert.equal(scale.classList.contains('layout-dragging'), false);
  view.send('pointermove', { ...finger(6, false), x: 700, y: 600 }); view.send('pointerup', { ...finger(6, false), x: 700, y: 600 });
  assert.equal(view.pins().length, DEFAULT_LAYOUT.floating.length, 'its lift pinned nothing');
  assert.equal(view.ghosts().length, 1, 'the first finger\'s drag goes on');
  // The first finger lifts over the view: Rotate is pinned there.
  view.send('pointerup', { ...finger(5), x: 300, y: 400 });
  const pin = getInterfaceConfig().layout.floating.find(icon => icon.command === 'tool-rotate');
  assert.deepEqual(pin, { command: 'tool-rotate', anchor: 'tl', col: 5, row: 7 });
  assert.equal(view.ghosts().length, 0);
  assert.equal(view.railOrder(), 'select,translate,scale,rotate');
});

test('leaving Edit layout in the middle of a drag ends it with nothing changed', async () => {
  restoreDefaultInterface();
  const view = await page(); view.editor.setEditing(true);
  const before = saved();
  view.drag(view.$('[data-tool="rotate"]'), { x: 300, y: 400 }, { ...finger(5), lift: false });
  view.editor.setEditing(false);
  assert.equal(view.ghosts().length, 0);
  view.send('pointerup', { ...finger(5), x: 300, y: 400 });
  assert.equal(saved(), before, 'nothing pinned once editing is over');
});

test('while editing, the bars\' buttons and the pins are the finger\'s to drag; outside Edit layout they are as before', async () => {
  const css = await readFile(new URL('../src/layout-editor.css', import.meta.url), 'utf8');
  const style = await readFile(new URL('../src/style.css', import.meta.url), 'utf8') + await readFile(new URL('../src/workspace.css', import.meta.url), 'utf8');
  const rules = text => [...text.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selectors, body]) => ({ selectors: selectors.split(',').map(one => one.trim()), body }));
  const none = body => /(^|;)\s*touch-action\s*:\s*none\s*(;|$)/.test(body);
  const declared = rules(css).filter(rule => none(rule.body)).flatMap(rule => rule.selectors);
  for (const selector of ['body.layout-editing #project-bar > button', 'body.layout-editing #project-bar > .history-actions', 'body.layout-editing #tool-rail button', 'body.layout-editing .floating-shortcut']) {
    assert.ok(declared.includes(selector), `touch-action: none for ${selector}`);
  }
  // Only while editing: no rule for the bars' buttons or the pins says touch-action anywhere else.
  for (const rule of [...rules(css), ...rules(style)]) {
    if (!/touch-action/.test(rule.body)) continue;
    for (const selector of rule.selectors) {
      if (/#project-bar|#tool-rail|\.history-actions|\.floating-shortcut/.test(selector)) assert.match(selector, /^body\.layout-editing /, selector);
    }
  }
});

test('with the mouse, Edit layout arranges as before: along a bar, onto the view, and a pin off it', async () => {
  restoreDefaultInterface();
  const view = await page(); view.editor.setEditing(true);
  const rotate = view.$('[data-tool="rotate"]'), translate = view.$('[data-tool="translate"]');
  // Rotate dropped on the top half of Move: before it, and saved.
  view.drag(rotate, { x: 26, y: 88 });
  assert.equal(view.railOrder(), 'select,rotate,translate,scale');
  assert.deepEqual(getInterfaceConfig().layout.order['tool-rail'], ['tool:select', 'tool:rotate', 'tool:translate', 'tool:scale']);
  assert.equal(view.ghosts().length, 0); assert.equal(view.markers().length, 0);
  // Line cut dropped on the view: pinned in the cell under the pointer.
  view.drag(view.$('#screen-cut'), { x: 52 + 947 * .7, y: 36 + 740 * .7 });
  assert.deepEqual(getInterfaceConfig().layout.floating.at(-1), { command: 'screen-cut', anchor: 'br', col: 5, row: 4 });
  assert.equal(view.reports.at(-1), 'Pinned Line cut');
  const pin = view.pin('screen-cut');
  assert.deepEqual([pin.style.right, pin.style.bottom], ['242px', '196px']);
  // A press with no movement changes nothing.
  const before = saved();
  view.drag(translate, view.middle(translate));
  assert.equal(saved(), before);
  // The pin dragged off the view: removed.
  view.drag(view.pin('screen-cut'), { x: 1100, y: 400 });
  assert.equal(view.pin('screen-cut'), null);
  assert.equal(view.reports.at(-1), 'Shortcut removed');
  assert.equal(view.ghosts().length, 0);
});

// The pins' boxes as drawn, in the view's own pixels.
function drawn(view) {
  const { width, height } = view.viewport.getBoundingClientRect();
  return view.pins().map(pin => {
    const left = pin.style.left ? parseFloat(pin.style.left) : width - parseFloat(pin.style.right) - PIN_SIZE;
    const top = pin.style.top ? parseFloat(pin.style.top) : height - parseFloat(pin.style.bottom) - PIN_SIZE;
    return { command: pin.dataset.command, left, top, right: left + PIN_SIZE, bottom: top + PIN_SIZE };
  });
}
const overlap = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const placement = view => view.pins().map(pin => `${pin.dataset.command} ${['left', 'right', 'top', 'bottom'].filter(side => pin.style[side]).map(side => `${side} ${pin.style[side]}`).join(' ')}`);
/** Every pin inside the view, clear of the other pins and of the view's own controls. */
function reachable(view, label) {
  const origin = view.viewport.getBoundingClientRect(), boxes = drawn(view);
  const controls = ['#view-cube', '#viewport-view', '#tool-target'].map(selector => {
    const r = view.$(selector).getBoundingClientRect(); return { selector, left: r.left - origin.left, top: r.top - origin.top, right: r.right - origin.left, bottom: r.bottom - origin.top };
  });
  for (const box of boxes) {
    assert.ok(box.left >= 0 && box.top >= 0 && box.right <= origin.width && box.bottom <= origin.height, `${label}: ${box.command} inside the view (${JSON.stringify(box)})`);
    for (const other of boxes) if (other !== box) assert.ok(!overlap(box, other), `${label}: ${box.command} clear of ${other.command}`);
  }
  // (A pin that fits is drawn where it was placed, wherever that is; in these views the shipped pins along the bottom are clear of the controls at the top.)
  for (const box of boxes) for (const control of controls) assert.ok(!overlap(box, control), `${label}: ${box.command} clear of ${control.selector}`);
}

test('a pin placed in a larger view is held inside a smaller one, and goes back to its place when the view is larger again', async () => {
  restoreDefaultInterface();
  // A 1920 by 1200 window: Line cut pinned a little left of the view's middle, in its upper half.
  const view = await page({ width: 1587, height: 1140 });
  setInterfaceConfig({ layout: { order: {}, floating: [...DEFAULT_LAYOUT.floating, { command: 'screen-cut', anchor: 'tl', col: 15, row: 8 }] } });
  const large = placement(view), before = saved();
  assert.ok(large.includes('screen-cut left 702px top 380px'), large.join(' · '));
  // A 1024 by 768 window: the view is 701 pixels wide, and the pin is drawn inside it.
  view.resize(701, 708);
  reachable(view, '701 by 708');
  const small = placement(view);
  assert.deepEqual(small.filter(line => !line.startsWith('screen-cut')), large.filter(line => !line.startsWith('screen-cut')), 'the pins that fit are where they were, pixel for pixel');
  assert.ok(small.includes('screen-cut left 610px top 380px'), `as near its place as fits: ${small.at(-1)}`);
  assert.equal(saved(), before, 'its place is kept');
  // A pin dropped where it is drawn lands beside it, not on it.
  view.editor.setEditing(true);
  view.drag(view.$('#screen-cut-circle'), { x: 52 + 630, y: 36 + 400 });
  assert.equal(getInterfaceConfig().layout.floating.at(-1).command, 'screen-cut-circle');
  reachable(view, 'with Circle cut dropped on it');
  assert.ok(placement(view).includes('screen-cut left 610px top 380px'), 'the pin held inside stays put');
  view.drag(view.pin('screen-cut-circle'), { x: 1100, y: 400 });
  view.editor.setEditing(false);
  assert.equal(saved(), before);
  // Larger again: every pin is back where it was placed.
  view.resize(1587, 1140);
  assert.deepEqual(placement(view), large);
});

test('in a window snapped to half the screen, every pin is inside the view, clear of the others and of the view\'s own controls', async () => {
  restoreDefaultInterface();
  const view = await page();
  setInterfaceConfig({ layout: { order: {}, floating: [...DEFAULT_LAYOUT.floating, { command: 'screen-cut', anchor: 'tl', col: 15, row: 2 }] } });
  const before = saved(), large = placement(view);
  // Half of a 1366-wide screen: the view is 364 pixels wide. Clay & glaze and Light were past its right edge.
  view.resize(364, 708);
  reachable(view, '364 by 708');
  assert.deepEqual(placement(view).slice(0, 7), large.slice(0, 7), 'the seven materials, which fit, are where they were');
  // Smaller still, then back.
  view.resize(287, 440);
  reachable(view, '287 by 440');
  assert.deepEqual(placement(view).slice(0, 6), large.slice(0, 6), 'the six materials that still fit are where they were');
  view.resize(947, 740);
  assert.deepEqual(placement(view), large);
  assert.equal(saved(), before, 'the saved config is untouched');
});

test('the pins are placed again only when the view changes size: nothing is written while it keeps it, and nothing polls', async () => {
  restoreDefaultInterface();
  const view = await page();
  assert.deepEqual(placement(view), DEFAULT_LAYOUT.floating.map(pin => `${pin.command} left ${12 + pin.col * 46}px bottom 12px`), 'the shipped pins along the bottom left, as before');
  assert.ok(view.observers.some(observer => observer.observed.includes(view.viewport)), 'the view\'s size is watched');
  for (const pin of view.pins()) pin.styleWrites.length = 0;
  view.resize(947, 740);
  view.resize(800, 600);
  assert.deepEqual(view.pins().flatMap(pin => pin.styleWrites), [], 'pins that fit are not written again');
  // (Counted on the page since it was built, the pins drawn and the view's size told twice. A timer the editor
  // may one day set for something else, in a part not run here, is no business of this test.)
  assert.deepEqual(view.timers, { frames: 0, timeouts: 0, intervals: 0 }, 'no frame asked for and no timer set: only the view\'s own size changes place the pins again');
});
