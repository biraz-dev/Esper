// A small stand-in for the page, for tests of the modules that hold a sheet's
// controls (light-controls.ts, environments.ts): enough of the DOM, frames,
// timers and storage for them to run in Node. Elements are made as they are
// asked for; events are sent by hand (`element.send('input')`).

export function installPage({ stored = {}, quota = Infinity } = {}) {
  let frames = [], frameId = 0;
  let timerId = 0;
  const timers = new Map(), store = new Map(Object.entries(stored));
  class Element {
    constructor(tag = 'div') {
      this.tagName = tag.toUpperCase(); this.listeners = {}; this.attributes = {}; this.dataset = {}; this.children = [];
      this.value = ''; this.textContent = ''; this.checked = false; this.disabled = false; this.hidden = false; this.title = ''; this.max = ''; this.text = '';
      this.isConnected = true; this.offsetParent = {}; this.clientWidth = 160; this.files = null;
      const classes = new Set(), captured = new Set();
      this.classList = { add: name => classes.add(name), remove: name => classes.delete(name), toggle: (name, on) => (on ?? !classes.has(name)) ? classes.add(name) : classes.delete(name), contains: name => classes.has(name) };
      this.setPointerCapture = id => captured.add(id); this.hasPointerCapture = id => captured.has(id); this.releasePointerCapture = id => captured.delete(id);
      if (tag === 'canvas') {
        let width = 300, height = 150, pixels = new Uint8ClampedArray(width * height * 4);
        Object.defineProperty(this, 'width', { get: () => width, set: value => { width = value; pixels = new Uint8ClampedArray(width * height * 4); } });
        Object.defineProperty(this, 'height', { get: () => height, set: value => { height = value; pixels = new Uint8ClampedArray(width * height * 4); } });
        Object.defineProperty(this, 'pixels', { get: () => pixels });
        const nothing = () => {}, context = {
          createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
          putImageData: image => { if (image.width === width && image.height === height) pixels = image.data.slice(); },
          getImageData: (x, y, w, h) => ({ data: pixels.slice(0, w * h * 4), width: w, height: h }),
          clearRect: nothing, beginPath: nothing, arc: nothing, fill: nothing, stroke: nothing, save: nothing, restore: nothing, clip: nothing, drawImage: nothing,
          moveTo: nothing, lineTo: nothing, closePath: nothing, setLineDash: nothing, fillRect: nothing, rect: nothing, translate: nothing, rotate: nothing,
        };
        this.getContext = () => context;
      }
    }
    addEventListener(type, listener) { (this.listeners[type] ??= []).push(listener); }
    /** Sends an event to the element's listeners. */
    send(type, event = {}) { const sent = { type, target: this, preventDefault() {}, button: 0, pointerId: 1, ...event }; for (const listener of this.listeners[type] ?? []) listener(sent); }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    append(...nodes) { this.children.push(...nodes); }
    querySelector() { return null; }
    querySelectorAll() { return []; }
    closest() { return null; }
    getBoundingClientRect() { return { left: 0, top: 0, width: this.clientWidth, height: this.clientWidth }; }
    click() { this.send('click'); }
    focus() {}
  }
  const elements = new Map(), canvases = new Set(['#light-ball', '#ceramic-ball']);
  const chips = ['key', 'fill', 'rim'].map(which => { const chip = new Element('button'); chip.dataset.studioLight = which; return chip; });
  const document = {
    baseURI: 'https://example.invalid/',
    createElement: tag => new Element(tag),
    querySelector: selector => { if (!elements.has(selector)) elements.set(selector, new Element(canvases.has(selector) ? 'canvas' : 'input')); return elements.get(selector); },
    querySelectorAll: selector => selector === '[data-studio-light]' ? chips : [],
  };
  const before = {};
  const globals = {
    // (Timers are kept by their number, and one cleared is not run: the page's own `clearTimeout` is stood in for too.)
    document, window: { devicePixelRatio: 1, setTimeout: run => { timers.set(++timerId, run); return timerId; } },
    clearTimeout: id => { timers.delete(id); },
    requestAnimationFrame: run => { frames.push([++frameId, run]); return frameId; },
    cancelAnimationFrame: id => { frames = frames.filter(frame => frame[0] !== id); },
    ResizeObserver: class { observe() {} }, MutationObserver: class { observe() {} },
    Option: class extends Element { constructor(text, value) { super('option'); this.text = text; this.value = value; } },
    localStorage: {
      getItem: key => store.has(key) ? store.get(key) : null,
      setItem: (key, value) => {
        let size = 0;
        for (const [k, v] of store) if (k !== key) size += k.length + v.length;
        if (size + key.length + String(value).length > quota) throw Object.assign(new Error('The quota has been exceeded'), { name: 'QuotaExceededError' });
        store.set(key, String(value));
      },
      removeItem: key => { store.delete(key); },
    },
  };
  for (const [name, value] of Object.entries(globals)) { before[name] = Object.getOwnPropertyDescriptor(globalThis, name); Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }); }
  return {
    document, store, chips, $: selector => document.querySelector(selector),
    /** Runs the frames asked for so far (and those they ask for, `rounds` deep). */
    frame(rounds = 1) { for (let round = 0; round < rounds; round++) for (const [, run] of frames.splice(0)) run(performance.now()); },
    /** Runs the timers set so far and not cleared since; says how many. */
    timers() { const due = [...timers.values()]; timers.clear(); for (const run of due) run(); return due.length; },
    /** Puts the globals back as they were. */
    remove() { for (const [name, descriptor] of Object.entries(before)) { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name]; } },
  };
}
