import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { load } from './load-typescript.mjs';
import { sphere } from './slice-kit.mjs';
import { enlarged } from './slice-export-kit.mjs';
import { bakery } from './bake-kit.mjs';

// The Hollower's and Mesh Master's clients (src/hollower-client.ts,
// src/mesh-master-client.ts), and their panels. Vite's ?worker import needs
// its bundler, so only that import is replaced: by a stand-in worker that is
// ready, answers and fails when the test says, as the real one does when it
// has loaded.
let moduleSerial = 0;
// A module of src with its imports replaced by `imports`.
async function moduleWithImports(name, imports) {
  const key = `esper-worker-clients-test-${++moduleSerial}`;
  globalThis[key] = imports;
  const source = readFileSync(new URL(`../src/${name}.ts`, import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    .replace(/^import .*?;\n/gm, '');
  const prefix = `const { ${Object.keys(imports).join(', ')} } = globalThis[${JSON.stringify(key)}];\n`;
  try { return await import(`data:text/javascript;base64,${Buffer.from(prefix + code).toString('base64')}`); }
  finally { delete globalThis[key]; }
}
// How a panel's worker says it stopped, and how the panel tells it (src/worker-stop.ts; none before it was written).
const stops = await load('worker-stop').catch(() => ({}));
async function loadClient(name, workerName, Worker) {
  const workers = [];
  class StandIn {
    constructor() { this.sent = []; this.terminated = false; workers.push(this); }
    // As a real worker's: a message to one that has been let go goes nowhere.
    postMessage(message, transfer = []) { if (!this.terminated) this.sent.push({ message, transfer }); }
    terminate() { this.terminated = true; }
    // The worker's side.
    post(data) { if (!this.terminated) this.onmessage({ data }); }
    fail(message) { if (!this.terminated) this.onerror({ message, preventDefault() {} }); }
    get types() { return this.sent.map(({ message }) => message.type); }
  }
  return { module: await moduleWithImports(name, { [workerName]: Worker ?? StandIn, workerFailure: stops.workerFailure }), workers };
}

// What became of a request once everything under way has run: answered,
// refused, or still waiting.
async function outcome(promise) {
  let result = { state: 'waiting' };
  promise.then(value => { result = { state: 'answered', value }; }, error => { result = { state: 'refused', error }; });
  await new Promise(resolve => setTimeout(resolve, 10));
  return result;
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

const module = { wasm: 'module' };
const clients = [
  {
    name: 'hollower-client', worker: 'HollowWorker', create: 'createHollower', cancelled: 'The Hollower cancelled',
    // The panel's first request (it starts the worker), and what the worker says to it.
    first: (client, positions = new Float32Array(9)) => client.prepare(positions, 1000), firstType: 'prepare',
    firstAnswer: id => ({ id, type: 'refused', reason: 'not closed' }),
    // A later request, and its answer.
    later: client => client.inner(5, 0, false), laterType: 'inner',
    laterAnswer: id => ({ id, type: 'inner', thickness: 5, radius: 0, coarse: false, ms: 1, cavities: 1 }),
  },
  {
    name: 'mesh-master-client', worker: 'MasterWorker', create: 'createMeshMaster', cancelled: 'Mesh Master cancelled',
    first: (client, positions = new Float32Array(9)) => client.prepare(positions), firstType: 'prepare',
    firstAnswer: id => ({ id, type: 'refused', input: { passes: false }, reason: 'not closed' }),
    later: client => client.mesh(3), laterType: 'mesh',
    laterAnswer: id => ({ id, type: 'mesh', step: 3, positions: new Float32Array(9), index: new Uint32Array(3) }),
  },
];

for (const c of clients) {
  // A client whose worker is started and ready, its first request answered.
  async function readyClient() {
    const { module: code, workers } = await loadClient(c.name, c.worker);
    const client = code[c.create](module);
    const first = c.first(client);
    workers[0].post({ type: 'ready' });
    await settle();
    workers[0].post(c.firstAnswer(workers[0].sent[1].message.id));
    await first;
    return { client, workers };
  }
  const assertCancelled = result => {
    assert.equal(result.state, 'refused', `the request is ${result.state}`);
    assert.equal(result.error.name, 'AbortError', `refused with ${result.error}`);
    assert.equal(result.error.message, c.cancelled);
  };

  test(`${c.name}: closing while its worker is still starting refuses the request as cancelled`, async () => {
    const { module: code, workers } = await loadClient(c.name, c.worker);
    const client = code[c.create](module);
    const asked = c.first(client);
    assert.equal(workers.length, 1);
    client.cancel();
    assert.equal(workers[0].terminated, true);
    assertCancelled(await outcome(asked));
    // Nothing was asked of the worker let go.
    assert.deepEqual(workers[0].sent, []);
    // The next opening starts a fresh worker, and it works.
    const again = c.first(client);
    assert.equal(workers.length, 2);
    workers[1].post({ type: 'ready' });
    await settle();
    assert.deepEqual(workers[1].types, ['init', c.firstType]);
    workers[1].post(c.firstAnswer(workers[1].sent[1].message.id));
    assert.equal((await again).type, 'refused');
  });

  test(`${c.name}: a request made at the very moment of closing is refused as cancelled`, async () => {
    const { client, workers } = await readyClient();
    const asked = c.later(client);
    client.cancel();
    assertCancelled(await outcome(asked));
    assert.deepEqual(workers[0].types, ['init', c.firstType]);
  });

  test(`${c.name}: a request made at the moment of closing goes to no worker, not even the next opening's`, async () => {
    const { client, workers } = await readyClient();
    const asked = c.later(client);
    client.cancel();
    const again = c.first(client);
    assertCancelled(await outcome(asked));
    // The fresh worker is asked nothing before it is ready and set up.
    assert.equal(workers.length, 2);
    assert.deepEqual(workers[1].sent, []);
    workers[1].post({ type: 'ready' });
    await settle();
    assert.deepEqual(workers[1].types, ['init', c.firstType]);
    workers[1].post(c.firstAnswer(workers[1].sent[1].message.id));
    assert.equal((await again).type, 'refused');
  });

  // What was right before stays as it was.
  test(`${c.name}: requests wait for the worker to be ready and set up, then go in turn, each answered`, async () => {
    const { module: code, workers } = await loadClient(c.name, c.worker);
    const client = code[c.create](module);
    const positions = new Float32Array(9), first = c.first(client, positions);
    await settle();
    assert.deepEqual(workers[0].sent, [], 'nothing is sent before the worker is ready');
    workers[0].post({ type: 'ready' });
    await settle();
    assert.deepEqual(workers[0].types, ['init', 'prepare']);
    assert.equal(workers[0].sent[0].message.module, module);
    const prepare = workers[0].sent[1];
    assert.equal(prepare.message.id, 1);
    assert.equal(prepare.message.positions, positions);
    assert.deepEqual(prepare.transfer, [positions.buffer], 'the triangles are handed over');
    workers[0].post(c.firstAnswer(1));
    assert.equal((await first).type, 'refused');
    // The same worker takes the next; an answer for no request is passed over.
    const later = c.later(client);
    await settle();
    assert.equal(workers.length, 1);
    assert.deepEqual(workers[0].types, ['init', 'prepare', c.laterType]);
    assert.equal(workers[0].sent[2].message.id, 2);
    workers[0].post(c.laterAnswer(99));
    workers[0].post(c.laterAnswer(2));
    assert.equal((await later).type, c.laterType);
    // The worker's own refusal is the request's.
    const failing = c.later(client);
    await settle();
    workers[0].post({ id: 3, type: 'error', error: 'holds no mesh' });
    await assert.rejects(failing, error => error.name === 'Error' && error.message === 'holds no mesh');
    // Cancelling refuses what was sent; the next request starts afresh.
    const sent = c.later(client);
    await settle();
    client.cancel();
    assertCancelled(await outcome(sent));
    assert.equal(workers[0].terminated, true);
    const fresh = c.later(client);
    assert.equal(workers.length, 2);
    workers[1].post({ type: 'ready' });
    await settle();
    assert.deepEqual(workers[1].types, ['init', c.laterType]);
    workers[1].post(c.laterAnswer(workers[1].sent[1].message.id));
    assert.equal((await fresh).type, c.laterType);
  });

  // A stop of the worker's module (src/worker-stop.ts): the worker goes on with a fresh one, holding nothing, and the
  // panel needs to know.
  test(`${c.name}: a stop of its worker's module is told apart from the worker's other failures, in the worker's words`, async () => {
    const { client, workers } = await readyClient();
    const stopped = c.later(client), failing = c.later(client);
    await settle();
    workers[0].post({ id: workers[0].sent[2].message.id, type: 'error', error: 'Not enough memory for mesh processing. Lower output detail.', stopped: true });
    workers[0].post({ id: workers[0].sent[3].message.id, type: 'error', error: 'holds no mesh' });
    const told = (await Promise.all([outcome(stopped), outcome(failing)])).map(({ state, error }) => `${state}: ${error?.name}: ${error?.message}`);
    assert.deepEqual(told, ['refused: ModuleStopped: Not enough memory for mesh processing. Lower output detail.', 'refused: Error: holds no mesh']);
  });

  test(`${c.name}: a worker that fails refuses what waits on it with its own words, and the next request starts afresh`, async () => {
    const { module: code, workers } = await loadClient(c.name, c.worker);
    const client = code[c.create](module);
    // While it starts.
    const starting = c.first(client);
    workers[0].fail('could not load');
    await assert.rejects(starting, error => error.message === 'could not load');
    assert.equal(workers[0].terminated, true);
    // Once it is working.
    const working = c.first(client);
    assert.equal(workers.length, 2);
    workers[1].post({ type: 'ready' });
    await settle();
    workers[1].fail('');
    await assert.rejects(working, error => /worker failed/.test(error.message));
    assert.equal(workers[1].terminated, true);
    const fresh = c.later(client);
    assert.equal(workers.length, 3);
    workers[2].post({ type: 'ready' });
    await settle();
    workers[2].post(c.laterAnswer(workers[2].sent[1].message.id));
    assert.equal((await fresh).type, c.laterType);
  });
}

test('mesh-master-client: release asks nothing of a worker that was never started, and waits for one that was', async () => {
  const { module: code, workers } = await loadClient('mesh-master-client', 'MasterWorker');
  const client = code.createMeshMaster(module);
  await client.release();
  assert.equal(workers.length, 0);
  const first = client.prepare(new Float32Array(9));
  workers[0].post({ type: 'ready' });
  await settle();
  workers[0].post({ id: 1, type: 'refused', input: { passes: false }, reason: 'not closed' });
  await first;
  const released = client.release();
  await settle();
  assert.deepEqual(workers[0].types, ['init', 'prepare', 'release']);
  workers[0].post({ id: 2, type: 'released' });
  assert.equal(await released, undefined);
});

// The panels (src/hollower-panel.ts, src/mesh-master-panel.ts) on just
// enough of a page: a dialog whose fields are made as they are asked for.
// The window's listeners and the dialog's are kept, for keys sent to them;
// `holding` is the box that holds the page while one is open (a dialog opened
// with showModal: the rename box, Hotkeys), which the panels ask for as the
// page's files do (`boxHoldsPage`, src/box-presses.ts).
const { spendBoxPresses } = await load('box-presses');
function installPanelPage() {
  class Element {
    constructor(tag) {
      this.tagName = tag.toUpperCase(); this.dataset = {}; this.style = {}; this.attributes = {}; this.children = []; this.fields = new Map();
      this.text = ''; this.value = ''; this.min = ''; this.max = ''; this.hidden = false; this.disabled = false; this.checked = false; this.open = false;
      this.listeners = {};
    }
    get textContent() { return this.text + this.children.map(child => child.textContent).join(''); }
    set textContent(value) { this.text = String(value); this.children = []; }
    get valueAsNumber() { return this.value === '' ? NaN : Number(this.value); }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    append(...nodes) { this.children.push(...nodes); }
    addEventListener(type, listener) { (this.listeners[type] ??= []).push(listener); }
    querySelector(selector) { if (!this.fields.has(selector)) this.fields.set(selector, new Element('input')); return this.fields.get(selector); }
    contains(node) { return node === this || [...this.fields.values()].includes(node); }
    show() { this.open = true; }
    close() { this.open = false; }
  }
  const dialogs = [], windowListeners = {}, atCapture = new Set(), before = { document: globalThis.document, window: globalThis.window };
  const page = {
    dialogs, holding: null,
    /** An element of the page outside the panel (the rename box's Name field, the page itself, the view). */
    element: tag => new Element(tag),
    /** A key as the browser sends it: to the window's listeners at capture, then to the panel's dialog when it is typed
     * there, then on to the window's others, unless stopped. `repeat`: one of a held key's repeats; `type`: 'keyup' for
     * its letting go. Whether it ended prevented. */
    key(key, target, { prevented = false, repeat = false, type = 'keydown' } = {}) {
      let stopped = false, halted = false;
      const event = { type, key, code: key, repeat, target, defaultPrevented: prevented, preventDefault() { event.defaultPrevented = true; },
        stopPropagation() { stopped = true; }, stopImmediatePropagation() { stopped = halted = true; } };
      const heard = listeners => { for (const listener of listeners) { if (halted) return; listener(event); } };
      const all = windowListeners[type] ?? [];
      heard(all.filter(listener => atCapture.has(listener)));
      if (!stopped) for (const dialog of dialogs) if (dialog.contains(target)) heard(dialog.listeners[type] ?? []);
      if (!stopped) heard(all.filter(listener => !atCapture.has(listener)));
      return event.defaultPrevented;
    },
    restore() { for (const [name, value] of Object.entries(before)) { if (value === undefined) delete globalThis[name]; else globalThis[name] = value; } },
  };
  globalThis.document = {
    createElement: tag => { const made = new Element(tag); if (tag === 'dialog') dialogs.push(made); return made; },
    body: { append() {} }, querySelector: () => null,
  };
  globalThis.window = { innerWidth: 1280, addEventListener(type, listener, capture) {
    (windowListeners[type] ??= []).push(listener); if (capture === true || capture?.capture) atCapture.add(listener);
  } };
  return page;
}
const { describePrintReport } = await load('print-check'), { trianglesSTL } = await load('stl'), { panelRefused, panelRefusal } = await load('panel-refusal');
const { setCageGridMaker, clearCageGrids, cagesSettled } = await load('cage-volumes'), { cageForm } = await load('cage-forms'), { newCageMesh } = await load('cage-record');
const { applyObjectVisibility } = await load('object-visibility');
const panels = [
  {
    name: 'hollower-panel', create: 'createHollowerPanel', client: clients[0], report: '#hw-report', refused: 'The Hollower cannot take this: not closed',
    async imports() {
      const { formatLength, positionOfThickness, RANGE, simplicityRadius, thicknessAt, thicknessRange, wallColour } = await load('hollower');
      return { formatLength, positionOfThickness, RANGE, simplicityRadius, thicknessAt, thicknessRange, wallColour };
    },
  },
  {
    name: 'mesh-master-panel', create: 'createMeshMasterPanel', client: clients[1], report: '#mm-report', refused: 'Mesh Master cannot take this: not closed',
    async imports() {
      const { countAt, positionOf, RANGE, stepFor } = await load('mesh-master');
      return { countAt, positionOf, RANGE, stepFor };
    },
  },
];
// What the selection meshes to: the panels only count it and show it.
const selection = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0]);

for (const p of panels) {
  // The panel opened, its worker asked to measure the selection, and closed:
  // while the worker is still starting, or (a cancel as it was) once it works.
  async function closedWhile(page, working) {
    const { module: client, workers } = await loadClient(p.client.name, p.client.worker);
    const code = await moduleWithImports(p.name, { THREE, [p.client.create]: client[p.client.create], describePrintReport, trianglesSTL, panelRefused, boxHoldsPage: () => !!page.holding, ...stops, ...await p.imports() });
    const said = { released: 0, reports: [] };
    const panel = code[p.create]({
      module, collect: async () => ({ positions: selection.slice(), label: 'Box' }), hold: () => true, release: () => { said.released++; },
      bake() {}, bakeSDF: async () => ({}), cancelBake() {}, download() {}, matcap: () => null, background: () => null,
      units: () => 'mm', report: text => said.reports.push(text), clipping() {}, invalidate() {},
    });
    const opening = panel.open();
    await settle();
    assert.equal(workers.length, 1);
    if (working) { workers[0].post({ type: 'ready' }); await settle(); assert.deepEqual(workers[0].types, ['init', 'prepare']); }
    else assert.deepEqual(workers[0].sent, []);
    panel.close();
    const ended = await outcome(opening);
    const report = page.dialogs.at(-1).querySelector(p.report);
    return { panel, workers, ended, report, shown: { state: report.dataset.state, text: report.textContent, ...said } };
  }

  // Sliced pieces handed over together are refused before anything is meshed (main-bake.ts collectExport): the panel
  // shows the refusal as worded, with what to do beneath it; anything else that goes wrong is still a stop.
  test(`${p.name}: a refusal worded for the panel is shown as worded, and anything else thrown is still a stop`, async () => {
    const page = installPanelPage();
    try {
      const shown = [];
      for (const failure of [panelRefusal('Taken one piece at a time.', 'Select one piece.'), new Error('broken')]) {
        const { module: client } = await loadClient(p.client.name, p.client.worker);
        const code = await moduleWithImports(p.name, { THREE, [p.client.create]: client[p.client.create], describePrintReport, trianglesSTL, panelRefused, boxHoldsPage: () => !!page.holding, ...stops, ...await p.imports() });
        const panel = code[p.create]({
          module, collect: async () => { throw failure; }, hold: () => true, release() {},
          bake() {}, bakeSDF: async () => ({}), cancelBake() {}, download() {}, matcap: () => null, background: () => null,
          units: () => 'mm', report() {}, clipping() {}, invalidate() {},
        });
        await outcome(panel.open());
        const report = page.dialogs.at(-1).querySelector(p.report);
        shown.push(`${report.dataset.state}: ${report.textContent}`);
        panel.close();
      }
      assert.deepEqual(shown, ['fail: Taken one piece at a time.Select one piece.', `fail: ${p.refused.replace(' cannot take this: not closed', ' stopped: broken')}`]);
    } finally { page.restore(); }
  });

  test(`${p.name}: closed while its worker is still starting, it says no more than a cancel did, and opens again`, async () => {
    const page = installPanelPage();
    try {
      const cancel = await closedWhile(page, true);
      assert.equal(cancel.ended.state, 'answered');
      assert.equal(cancel.shown.state, 'busy');
      assert.equal(cancel.shown.released, 1);
      const starting = await closedWhile(page, false);
      assert.equal(starting.ended.state, 'answered', `the opening is ${starting.ended.state}`);
      assert.deepEqual(starting.shown, cancel.shown);
      // It opens again, on a fresh worker, and goes on.
      const again = starting.panel.open();
      await settle();
      assert.equal(starting.workers.length, 2);
      starting.workers[1].post({ type: 'ready' });
      await settle();
      starting.workers[1].post(p.client.firstAnswer(starting.workers[1].sent[1].message.id));
      await again;
      assert.equal(starting.report.dataset.state, 'fail');
      assert(starting.report.textContent.startsWith(p.refused), starting.report.textContent);
    } finally { page.restore(); }
  });

  test(`${p.name}: an Escape that closes a box holding the page (the rename box, Hotkeys) leaves the panel open; from the view, or in the panel, it closes it as before`, async () => {
    const page = installPanelPage();
    try {
      const { module: client } = await loadClient(p.client.name, p.client.worker);
      const code = await moduleWithImports(p.name, { THREE, [p.client.create]: client[p.client.create], describePrintReport, trianglesSTL, panelRefused, boxHoldsPage: () => !!page.holding, ...stops, ...await p.imports() });
      // (The selection still being meshed: the panel is open, its form to come.)
      const panel = code[p.create]({
        module, collect: () => new Promise(() => {}), hold: () => true, release() {},
        bake() {}, bakeSDF: async () => ({}), cancelBake() {}, download() {}, matcap: () => null, background: () => null,
        units: () => 'mm', report() {}, clipping() {}, invalidate() {},
      });
      const dialog = page.dialogs.at(-1);
      void panel.open();
      assert.equal(panel.active, true); assert.equal(dialog.open, true);
      // A box that holds the page, opened over the panel (a double-click on a Scene list row, or Hotkeys): Escape from its
      // Name field, from the box itself (a press on its padding focuses it), and from the page (Hotkeys' rows redrawn under
      // the focus). Each is the box's, which the browser closes: the panel stays, with what it shows.
      const rename = page.element('dialog');
      page.holding = rename;
      for (const [where, target] of [["the rename box's Name field", page.element('input')], ['the rename box itself', rename], ['the page', page.element('body')]]) {
        assert.equal(page.key('Escape', target), false, `Escape from ${where}: nothing keeps the box open`);
        assert.equal(panel.active, true, `Escape from ${where}: the panel stays open`);
        assert.equal(dialog.open, true, `Escape from ${where}`);
      }
      // No box open: Escape from the view closes the panel, as before.
      page.holding = null;
      const view = page.element('canvas');
      assert.equal(page.key('Escape', view), false);
      assert.equal(panel.active, false, 'Escape from the view closes it'); assert.equal(dialog.open, false);
      // Open again: an Escape something else took leaves it open, as before; one typed in the panel is its own, and closes it.
      void panel.open();
      assert.equal(page.key('Escape', view, { prevented: true }), true);
      assert.equal(panel.active, true, 'an Escape taken by something else leaves it open');
      assert.equal(page.key('Escape', dialog.querySelector(p.report)), true, 'its own Escape is taken');
      assert.equal(panel.active, false, 'and closes it'); assert.equal(dialog.open, false);
    } finally { page.restore(); }
  });

  test(`${p.name}: Escape held down in a box that holds the page (the rename box): once the box has closed, the key's repeats leave the panel open; with no box open, a held Escape's repeats reach it as before`, async () => {
    const page = installPanelPage();
    try {
      // The page's first key listeners (box-presses.ts, main.ts's first import), then a tool's (a Line cut out, at
      // capture, as the cut tools listen: it takes an Escape while it is out), then the panel's.
      spendBoxPresses(globalThis.window, () => page.holding ? [page.holding] : []);
      let toolOut = false;
      globalThis.window.addEventListener('keydown', event => {
        if (toolOut && event.key === 'Escape' && !page.holding) { toolOut = false; event.preventDefault(); event.stopImmediatePropagation(); }
      }, true);
      const { module: client } = await loadClient(p.client.name, p.client.worker);
      const code = await moduleWithImports(p.name, { THREE, [p.client.create]: client[p.client.create], describePrintReport, trianglesSTL, panelRefused, boxHoldsPage: () => !!page.holding, ...stops, ...await p.imports() });
      const panel = code[p.create]({
        module, collect: () => new Promise(() => {}), hold: () => true, release() {},
        bake() {}, bakeSDF: async () => ({}), cancelBake() {}, download() {}, matcap: () => null, background: () => null,
        units: () => 'mm', report() {}, clipping() {}, invalidate() {},
      });
      const dialog = page.dialogs.at(-1), view = page.element('canvas');
      void panel.open();
      // Its Scene list row double-clicked: the rename box over the panel, and Escape held down in its Name field. The
      // first press is the box's, which the browser closes, sending the focus to the view, where the repeats land.
      page.holding = page.element('dialog');
      assert.equal(page.key('Escape', page.element('input')), false);
      page.holding = null;
      for (let n = 0; n < 3; n++) {
        const prevented = page.key('Escape', view, { repeat: true });
        assert.equal(panel.active, true, `repeat ${n + 1}: the panel stays open, with what it shows`); assert.equal(dialog.open, true);
        assert.equal(prevented, true, `repeat ${n + 1}: spent (prevented, and heard by nothing else)`);
      }
      // Let go, and pressed again from the view: it closes, as before.
      assert.equal(page.key('Escape', view, { type: 'keyup' }), false);
      assert.equal(page.key('Escape', view), false);
      assert.equal(panel.active, false, 'a fresh Escape from the view closes it'); assert.equal(dialog.open, false);
      // No box open, the tool out: a held Escape's first press puts the tool away, and its first repeat closes the panel,
      // as before (Escape's order).
      void panel.open(); toolOut = true;
      assert.equal(page.key('Escape', view), true);
      assert.deepEqual([toolOut, panel.active], [false, true], 'the first press is the tool\'s alone');
      assert.equal(page.key('Escape', view, { repeat: true }), false);
      assert.equal(panel.active, false, 'its first repeat closes the panel'); assert.equal(dialog.open, false);
      page.key('Escape', view, { type: 'keyup' });
    } finally { page.restore(); }
  });

  // Mesh Master and the Hollower wait for the Cages' forms before they mesh the selection (main-bake.ts collectExport).
  // Escape closed the panel, but the wait went on, the scene held until the forms came (the cage helper sets no limit
  // to a build), and then the selection was meshed for nothing (a review found the scene let go 2.3 s after Escape,
  // once the form had come and 88,360 triangles had been meshed). Now the wait is a job of the panel's, which the
  // page's Escape leaves to the panel (main-arrange.ts) and the panel's close stops (its host's cancelBake): the scene
  // is let go at once, and nothing is meshed. Run as the page runs it: the panel's host is main-bake.ts's own
  // (bake-kit.mjs), opened on Ball and a Cage beside it, both selected, whose form never comes (since stage 1c a panel
  // waits only for the Cages that go into what it meshes), and an Escape from the view goes to the page's own listener
  // first (main.ts makes main-arrange.ts's before the panels), then to the panel's.
  // Wrong cures this catches: Mesh Master's close stopping nothing (its host with no cancelBake); a job the page's
  // Escape takes (the wait stopped, but the panel stays open, its Escape taken, and holds the scene); the wait stopped,
  // but the selection meshed all the same.
  test(`${p.name}: Escape while it waits for a Cage's form closes it and stops the wait: the scene is let go at once, and nothing is meshed`, async () => {
    const page = installPanelPage();
    clearCageGrids(); setCageGridMaker({ build: () => new Promise(() => {}) });
    try {
      const ball = sphere(0, 'Ball', 1.25), objects = [ball];
      enlarged(objects, 40);
      const cage = newCageMesh(cageForm('box'), new THREE.MeshMatcapMaterial(), 'white');
      cage.userData.parentId = null; cage.name = 'Cage 1'; cage.position.x = 150; cage.updateMatrixWorld();
      objects.push(cage); applyObjectVisibility(objects);
      const bakes = bakery(objects), host = bakes.panels([ball, cage])[p.name === 'hollower-panel' ? 'hollower' : 'meshMaster'];
      let meshed = 0;
      // (The page's Escape that stops the work under way, made before the panel's.)
      globalThis.window.addEventListener('keydown', event => bakes.escape(event));
      const { module: client } = await loadClient(p.client.name, p.client.worker);
      const code = await moduleWithImports(p.name, { THREE, [p.client.create]: client[p.client.create], describePrintReport, trianglesSTL, panelRefused, boxHoldsPage: () => !!page.holding, ...stops, ...await p.imports() });
      const panel = code[p.create]({ ...host, collect: () => host.collect().then(done => { meshed++; return done; }) });
      const dialog = page.dialogs.at(-1), opening = panel.open();
      await new Promise(resolve => setTimeout(resolve, 20));
      const waiting = `${panel.active ? 'open' : 'closed'}, ${bakes.work.baking ? 'a job' : 'no job'}, held ${bakes.busy.join(' ')}`;
      page.key('Escape', page.element('canvas'));
      const ended = await Promise.race([opening.then(() => 'ended'), new Promise(resolve => setTimeout(() => resolve('still waiting'), 1000))]);
      assert.equal(`${waiting} · then ${ended}, ${panel.active ? 'open' : 'closed'}, ${dialog.open ? 'shown' : 'not shown'}, held ${bakes.busy.join(' ')}, ${meshed} meshed, ${
        bakes.work.baking ? 'a job' : 'no job'}`, 'open, a job, held true · then ended, closed, not shown, held true false, 0 meshed, no job');
    } finally { setCageGridMaker(undefined); clearCageGrids(); page.restore(); }
  });
}

// The Hollower also waits, once it has meshed its form, for a Cage still being made that a cutter its bakes would hide
// may cut (main-bake.ts collectForm: the review of item E, 20 December). That wait is the panel's job too: Escape
// closes the panel and stops it, and the scene is let go at once, with nothing more done. Run as the test above runs
// it: Ball selected; Dent, a ball 24 mm across set to Subtract at the scene's root, biting Ball's side (at x 52); Cage 1,
// the Rounded box, at x 72 across Dent, whose form never comes. (Wrong cure this catches: the wait not a job of the
// panel's, as `await cagesSettled(...)` alone would be: the panel closed, but the wait went on and held the scene.)
test('hollower-panel: Escape while it waits for a Cage that a cutter it would hide may cut closes it and stops the wait: the scene is let go at once', async () => {
  const p = panels.find(panel => panel.name === 'hollower-panel'), page = installPanelPage();
  clearCageGrids(); setCageGridMaker({ build: () => new Promise(() => {}) });
  try {
    const ball = sphere(0, 'Ball', 1.25), dent = sphere(1.3, 'Dent', .3), objects = [ball, dent];
    enlarged(objects, 40);
    ball.userData.sdf.blend = 0; dent.userData.sdf = { ...dent.userData.sdf, blend: 0, operation: 'subtract' };
    const cage = newCageMesh(cageForm('box'), new THREE.MeshMatcapMaterial(), 'white');
    cage.userData.parentId = null; cage.name = 'Cage 1'; cage.position.x = 72; cage.updateMatrixWorld();
    objects.push(cage); applyObjectVisibility(objects);
    const bakes = bakery(objects), host = bakes.panels([ball]).hollower;
    let collected = 0;
    // (The page's Escape that stops the work under way, made before the panel's.)
    globalThis.window.addEventListener('keydown', event => bakes.escape(event));
    const { module: client } = await loadClient(p.client.name, p.client.worker);
    const code = await moduleWithImports(p.name, { THREE, [p.client.create]: client[p.client.create], describePrintReport, trianglesSTL, panelRefused, boxHoldsPage: () => !!page.holding, ...stops, ...await p.imports() });
    const panel = code[p.create]({ ...host, collect: () => host.collect().then(done => { collected++; return done; }) });
    const dialog = page.dialogs.at(-1), opening = panel.open();
    // (Ball is meshed first, then the wait begins: up to five seconds for it.)
    for (let ms = 0; !bakes.work.baking && ms < 5000; ms += 20) await new Promise(resolve => setTimeout(resolve, 20));
    const waiting = `${panel.active ? 'open' : 'closed'}, ${bakes.work.baking ? 'a job' : 'no job'}, held ${bakes.busy.join(' ')}`;
    page.key('Escape', page.element('canvas'));
    const ended = await Promise.race([opening.then(() => 'ended'), new Promise(resolve => setTimeout(() => resolve('still waiting'), 1000))]);
    assert.equal(`${waiting} · then ${ended}, ${panel.active ? 'open' : 'closed'}, ${dialog.open ? 'shown' : 'not shown'}, held ${bakes.busy.join(' ')}, ${collected} collected, ${
      bakes.work.baking ? 'a job' : 'no job'}`, 'open, a job, held true · then ended, closed, not shown, held true false, 0 collected, no job');
  } finally { setCageGridMaker(undefined); clearCageGrids(); page.restore(); }
});

// Out of memory, and stops of the worker's module (src/worker-stop.ts), in the panels. When Mesh Master's module ran out
// of memory as it prepared (where the browser gives it less than the 2 GiB it may have: memory-kit.mjs), it said "Mesh
// Master cannot take this: unreachable" above advice that does not fit (Repair Mesh, Convert to SDF). The owner's answer
// of 14 December: the page's own sentence. Each panel says it alone wherever it runs out (a worker without room to
// start, at the end of this file; preparing; a count or a wall; its check; the work ahead; what it copies or hands out
// on the page), but for one small line beneath it in the Hollower, where a wall did not fit and is still there to
// move (THICKER, below). A stop of the worker's module ends the opening, since what the worker held is gone with it
// (in plain words when it is not for want of memory, its cause kept: "Mesh Master stopped unexpectedly (unreachable) ·
// Close it and open it again"); a buffer the worker could not make leaves the opening going. The Hollower checks and
// cleans as Mesh Master does, so it says the same; after a stop its Bake SDF still bakes, as it needs nothing of the
// worker.
// (Wrong cures run against these as first written, each in a scratch copy: the panels saying the sentence after their
// old words ("Mesh Master stopped: Not enough memory…"), which fails all but the stops not for want of memory and the
// file Mesh Master makes; going on asking a worker whose module stopped, which fails the stops; and ending the opening
// after any memory failure, which fails the buffers that could not be made. Since review: Bake SDF off after a stop, as
// before, which fails its test, and all three of the Hollower's buttons as before a stop, which fails it and the stops
// in the work ahead and at Export STL; Mesh Master's buttons following the count shown and its check alone, which fails
// the stop after a count passed; the browser's own lack of room told as before, which fails the openings without room
// and the Hollower's file; a stop not for want of memory in plain words but its cause dropped, which fails those five;
// the Hollower's words taken for out of memory, which fails its mesher's largest size; and the Hollower's own reckoning
// told as out of memory only when it stopped, or its preparation refusing after an allocation was refused, which fail
// the last test. Before the cure, the owner's case shows "Mesh Master cannot take this: unreachable", the old advice
// beneath; and the last test "The Hollower cannot take this: Not enough memory to hollow at this detail." above the
// advice to repair, then "The Hollower stopped: The cavity is too large to mesh at this detail." Since the second
// review, whose wrong cure passed every test here: Mesh Master's hand-out saying the sentence whatever went wrong; and
// beside it the Hollower's saying it for anything that is neither a stop nor a cancel. Each fails the slip making the
// file.)
const SAID = 'Not enough memory for mesh processing. Lower output detail.', LARGEST = 'The cavity is too large to mesh at this detail.';
// What the Hollower says beneath the sentence where a wall did not fit and its wall and simplicity are still there to
// move: the sentence's own advice, less output detail, helps a wall less often than a thicker wall does (measured: the
// tests of a wall on its real worker, further down).
const THICKER = 'A thicker wall needs less memory.';
// What the browser says of a module it has no room for (the tests at the end of this file).
const NO_ROOM_FOR_A_MODULE = 'WebAssembly.Instance(): Out of memory: Cannot allocate Wasm memory for new instance';
const { ball, moduleWithCeiling, workerOnThisThread } = await import('./memory-kit.mjs');
const passing = triangles => ({ triangles, shells: 1, minAngle: 30, volume: 1, counts: { sliver: 0, intersecting: 0 }, passes: true });
const twoTriangles = () => ({ positions: selection.slice(), index: Uint32Array.of(0, 1, 2, 3, 4, 5) });
const stopsIn = {
  'mesh-master-panel': {
    controls: '#mm-target', buttons: { bake: '#mm-bake', export: '#mm-export' }, slider: '#mm-slider', said: 'Mesh Master stopped',
    // What its worker answers, as the real one does; and once its module has stopped, as the fresh one does.
    answers: {
      prepare: () => ({ type: 'prepared', input: passing(2), counts: Uint32Array.of(8, 6, 4), errors: Float32Array.of(0, .1, .2), base: 0, unfixed: 0, tangled: 0, tolerance: 0 }),
      mesh: ({ step }) => ({ type: 'mesh', step, ...twoTriangles() }),
      check: ({ step }) => ({ type: 'check', step, report: passing(2) }),
    },
    fresh: () => ({ type: 'error', error: 'Mesh Master holds no mesh.' }),
  },
  'hollower-panel': {
    controls: '#hw-controls', buttons: { bake: '#hw-bake', bakeSDF: '#hw-bake-sdf', export: '#hw-export' }, slider: '#hw-thickness-slider', said: 'The Hollower stopped',
    answers: {
      prepare: () => ({ type: 'prepared', ms: 1, info: { dims: [10, 10, 10], step: 1, deepest: 10, min: [0, 0, 0], max: [20, 20, 20], coarse: false, bytes: 0, cleaned: false, triangles: 2, outerPasses: true, buried: false } }),
      inner: ({ thickness, radius, coarse }) => ({ type: 'inner', thickness, radius, coarse, ms: 1, ...twoTriangles(), normals: new Float32Array(18), walls: new Float32Array(6).fill(2), thinnest: 2, cavities: 1, pockets: 0 }),
      warm: () => ({ type: 'warmed', count: 0 }),
      finish: ({ thickness, radius }) => ({ type: 'finished', thickness, radius, ms: 1, mesh: { ...twoTriangles(), inner: 1, cleaned: false, unfixed: 0, tangled: 0, tolerance: 0, thinnest: 2 }, report: passing(2) }),
    },
    fresh: ({ type }) => type === 'warm' ? { type: 'warmed', count: 0 } : { type: 'error', error: 'The Hollower holds no mesh.' },
  },
};
const stop = error => ({ type: 'error', error, stopped: true }), noBuffer = { type: 'error', error: SAID };
const idle = async () => { for (let n = 0; n < 40; n++) await settle(); };
const fileTooLarge = () => { throw new RangeError('Array buffer allocation failed'); };

// The panel on the selection, its worker a stand-in that answers as the real one does, except as `instead` says: for
// each type of request named there, the answer to the first one, or a list of answers in turn (none in a place: as the
// real one; `lost`: no answer, but the browser's line of a failure that came out of the worker uncaught). `host`: the
// page, where it differs (`stl`: how Export STL's file is made; `worker`: the real worker of that name on this thread,
// in place of the stand-in). `look`: what the panel shows, its line, whether its controls show, and which of its
// buttons can be pressed; `asked`: how many requests its stand-in workers had; `press(name, value, type)`: one of its
// fields given a value, and the event sent.
async function panelOn(p, page, instead, { stl = trianglesSTL, worker, ...host } = {}) {
  const own = stopsIn[p.name], workers = [];
  const planned = Object.fromEntries(Object.entries(instead).map(([type, answers]) => [type, [answers].flat()]));
  class Answering {
    constructor() { this.sent = []; this.terminated = false; this.stopped = false; workers.push(this); setTimeout(() => this.onmessage({ data: { type: 'ready' } })); }
    postMessage(message) {
      if (this.terminated) return;
      this.sent.push(message);
      if (message.type === 'init') return;
      const reply = planned[message.type]?.shift() ?? (this.stopped ? own.fresh(message) : own.answers[message.type](message));
      if (reply.stopped) this.stopped = true;
      setTimeout(() => {
        if (this.terminated) return;
        if (reply.lost) this.onerror({ message: reply.lost, preventDefault() {} }); else this.onmessage({ data: { id: message.id, ...reply } });
      });
    }
    terminate() { this.terminated = true; }
  }
  const { module: client } = await loadClient(p.client.name, p.client.worker, worker ? onThisThread(worker) : Answering);
  const code = await moduleWithImports(p.name, { THREE, [p.client.create]: client[p.client.create], describePrintReport, trianglesSTL: stl, panelRefused, boxHoldsPage: () => !!page.holding, ...stops, ...await p.imports() });
  const panel = code[p.create]({
    module, collect: async () => ({ positions: selection.slice(), label: 'Box' }), hold: () => true, release() {},
    bake() {}, bakeSDF: async () => ({}), cancelBake() {}, download() {}, matcap: () => null, background: () => null,
    units: () => 'mm', report() {}, clipping() {}, invalidate() {}, ...host,
  });
  const dialog = page.dialogs.at(-1), report = dialog.querySelector(p.report), controls = dialog.querySelector(own.controls);
  const look = () => ({ line: `${report.dataset.state}: ${report.textContent}`, controls: !controls.hidden,
    ...Object.fromEntries(Object.entries(own.buttons).map(([name, id]) => [name, !dialog.querySelector(id).disabled])) });
  const asked = () => workers.reduce((sum, worker) => sum + worker.sent.length, 0);
  const press = (name, value, type) => { const field = dialog.querySelector(name); field.value = value; for (const listener of field.listeners[type] ?? []) listener(); };
  return { panel, dialog, look, asked, press, button: name => dialog.querySelector(own.buttons[name]) };
}
// The panel opened as `panelOn` makes it; `exporting`: then its Export STL pressed. What it shows: its line, whether
// its controls show and its Export STL can be pressed; and whether its slider, let go elsewhere after, asks the worker
// anything more (the opening going on).
async function stoppedPanel(p, page, instead, { exporting = false, stl = trianglesSTL } = {}) {
  const { panel, look, asked, press, button } = await panelOn(p, page, instead, { stl });
  void panel.open();
  await idle();
  if (exporting) {
    try { await button('export').onclick(); } catch { /* (Thrown out of the click: nothing said.) */ }
    await idle();
  }
  const { line, controls, export: exports } = look(), before = asked();
  press(stopsIn[p.name].slider, '100', 'change');
  await idle();
  panel.close();
  return { line, controls, exports, more: asked() > before };
}

for (const p of panels) {
  const { said } = stopsIn[p.name], master = p.name === 'mesh-master-panel';
  const ended = { line: `fail: ${SAID}`, controls: false, exports: false, more: false };
  // (A stop not for want of memory, in plain words: what stopped, its cause kept for diagnosis, and what to do.)
  const unexpected = what => ({ ...ended, line: `fail: ${what} unexpectedly (unreachable) · Close it and open it again` });
  const cases = [
    ['out of memory as it prepares', { prepare: stop(SAID) }, {}, ended],
    [`out of memory making ${master ? 'a count' : 'a wall'}`, { [master ? 'mesh' : 'inner']: stop(SAID) }, {}, ended],
    master
      ? ['out of memory checking a count for printing', { check: stop(SAID) }, {}, ended]
      : ['out of memory making the hollow form and checking it for printing, for Export STL', { finish: stop(SAID) }, { exporting: true }, ended],
    ...master ? [] : [['out of memory working ahead (nearby walls made ready while nothing is asked)', { warm: stop(SAID) }, {}, ended]],
    // (The real worker's check makes the count first: without a buffer for it, both say so. The Hollower says what
    // helps a wall beneath the sentence: only here, where memory ran out at a wall and its controls are still there.)
    [`without room for a buffer for ${master ? 'a count: the sentence' : 'a wall: the sentence, with what helps beneath it'}, and the opening goes on`,
      master ? { mesh: noBuffer, check: noBuffer } : { inner: noBuffer }, {}, { line: `fail: ${SAID}${master ? '' : THICKER}`, controls: true, exports: false, more: true }],
    // (The worker itself gone for want of room in the browser, its failure out of it uncaught: the sentence alone, in
    // the Hollower too, since the wall went with the worker. The tests at the end of this file have how it was seen.)
    [`its worker gone for want of room in the browser, making ${master ? 'a count' : 'a wall'}: the sentence alone`,
      { [master ? 'mesh' : 'inner']: { lost: `Uncaught RangeError: ${NO_ROOM_FOR_A_MODULE}` } }, {}, { line: `fail: ${SAID}`, controls: true, exports: false, more: true }],
    // (A limit of the module's own asks for nothing. At its mesher's largest size the Hollower says the words it also
    // says when a reservation is refused: its worker tells which, by the sentence; the panel shows what it is told.)
    ...master ? [] : [['at its mesher\'s largest size: its own words, and the opening goes on', { inner: { type: 'error', error: LARGEST, stopped: false } }, {},
      { line: `fail: ${said}: ${LARGEST}`, controls: true, exports: false, more: true }]],
    ['stopped as it prepares, not for want of memory: in plain words, the cause kept, and the opening ends', { prepare: stop('unreachable') }, {}, unexpected(said)],
    [`stopped making ${master ? 'a count' : 'a wall'}, not for want of memory: in plain words, the cause kept, and the opening ends`,
      { [master ? 'mesh' : 'inner']: stop('unreachable') }, {}, unexpected(said)],
    ...master ? [['the check stopped, not for want of memory: in plain words, the cause kept, and the opening ends', { check: stop('unreachable') }, {}, unexpected('The check stopped')]] : [],
    ['without room in the page for the file Export STL makes: the sentence, and the opening goes on', {}, { exporting: true, stl: fileTooLarge },
      { line: `fail: ${SAID}`, controls: true, exports: true, more: true }],
  ];
  for (const [name, instead, how, expected] of cases) test(`${p.name}: ${name}`, async () => {
    const page = installPanelPage(), warn = console.warn;
    console.warn = () => {};
    try { assert.deepEqual(await stoppedPanel(p, page, instead, how), expected); }
    finally { console.warn = warn; page.restore(); }
  });

  // What goes wrong making the file is out of memory only when the browser says it had no room. Anything else is told
  // as before: Mesh Master's goes out of the click and its line stays as it was, the Hollower says that it stopped, in
  // the failure's own words; and either opening goes on as one that exported nothing does.
  test(`${p.name}: a slip making the file Export STL makes, not for want of memory, is not told as out of memory, and the opening goes on`, async () => {
    const page = installPanelPage(), warn = console.warn;
    console.warn = () => {};
    try {
      const slip = () => { throw new TypeError('a slip in the writer'); };
      const opened = await stoppedPanel(p, page, {}), exported = await stoppedPanel(p, page, {}, { exporting: true, stl: slip });
      assert.match(opened.line, /^pass: /);
      assert.deepEqual(exported, master ? opened : { ...opened, line: `fail: ${said}: a slip in the writer` });
    } finally { console.warn = warn; page.restore(); }
  });

  // The browser with no room on the page as the panel opens: for the selection's triangles (export's file read into
  // them), or for the Hollower's preview of them.
  test(`${p.name}: no room in the page as it opens, for the selection's triangles${master ? '' : ' or the preview of them'}: the sentence`, async () => {
    const page = installPanelPage(), seen = [];
    try {
      const hosts = [{ collect: async () => fileTooLarge() }];
      if (!master) hosts.push({ collect: async () => { const positions = selection.slice(); positions.slice = fileTooLarge; return { positions, label: 'Box' }; } });
      for (const host of hosts) {
        const { panel, look } = await panelOn(p, page, {}, host);
        void panel.open();
        await idle();
        seen.push(look());
        panel.close();
      }
      const none = Object.fromEntries(Object.keys(stopsIn[p.name].buttons).map(name => [name, false]));
      assert.deepEqual(seen, hosts.map(() => ({ line: `fail: ${SAID}`, controls: false, ...none })));
    } finally { page.restore(); }
  });

  // The same as it opens through the page's own host (main-bake.ts collectExport, as bake-kit.mjs runs it), with a
  // Cage left out. Since stage 1c the host says the Cages left out after whatever stopped the meshing ("Mesh Master
  // stopped: There are no objects to export. · Cage 1 was left out: its form could not be made (…)"), in a failure of
  // its own made around the first. One for want of memory went the same way, and the panel no longer knew it: it said
  // "Mesh Master stopped: Array buffer allocation failed · Cage 1 was left out: …", and the page's sentence after its
  // old words again, "Mesh Master stopped: Not enough memory for mesh processing. Lower output detail. · Cage 1 was
  // left out: …". Now the host hands a failure for want of memory on as it is, and the panel says the sentence alone
  // (the Cage left out is said beside what is meshed, once the selection fits); any other stop still names it.
  // The scene: Ball, and beside it Cage 1, whose form could not be made, both selected. The meshing fails as the
  // browser does with no room for the file, as the page's own code does out of memory, and as the page's mesh helper
  // does where the browser has no room for its module (the tests at the end of this file); and with Cage 1 alone
  // selected there is nothing to mesh.
  // (Wrong cures run against this, each in a scratch copy, and each failing it for both panels: the host handing on
  // only a failure that says the sentence, which leaves the browser's own lack of room said as before; only the
  // browser's own, which leaves the sentence after the old words; every stop as it is, which loses the Cage after
  // any other stop, and fails scripts/cage-drawn-words.test.mjs too; and the host as it was, the panel taking a
  // failure that begins with the sentence for out of memory, which leaves the browser's own said as before.)
  test(`${p.name}: out of memory as it opens with a Cage left out: the sentence alone; any other stop still names the Cage`, async () => {
    const page = installPanelPage(), seen = {};
    clearCageGrids(); setCageGridMaker({ build: () => Promise.reject(new Error('This cell would fold over.')) });
    try {
      const ball = sphere(0, 'Ball', 1.25), objects = [ball];
      enlarged(objects, 40);
      const cage = newCageMesh(cageForm('box'), new THREE.MeshMatcapMaterial(), 'white');
      cage.userData.parentId = null; cage.name = 'Cage 1'; cage.position.x = 150; cage.updateMatrixWorld();
      objects.push(cage); applyObjectVisibility(objects);
      await cagesSettled([cage]);
      const openings = [
        ['no room in the browser', [ball, cage], fileTooLarge],
        ['out of memory on the page', [ball, cage], () => { throw new Error(SAID); }],
        ['no room for the mesh helper\'s module', [ball, cage], () => { throw new Error(`Uncaught RangeError: ${NO_ROOM_FOR_A_MODULE}`); }],
        // (Export STL's helpers, the page's mesh helper and the mesher's worker, out of memory in their modules: they
        // answer in their own words, as To SDF and Bake SDF show them, and say beside them that memory ran out. It was
        // "Mesh Master stopped: unreachable · Cage 1 was left out: …". The same words without that are a stop as before.)
        ['a helper out of memory, in its own words', [ball, cage], () => { throw stops.workerFailure({ error: 'unreachable', memory: true }); }],
        ['a helper stopped, not for want of memory', [ball, cage], () => { throw stops.workerFailure({ error: 'unreachable' }); }],
        ['nothing to mesh', [cage]],
      ];
      for (const [name, chosen, meshed] of openings) {
        const host = bakery(objects, meshed && { selectionSTL: async () => meshed() }).panels(chosen)[master ? 'meshMaster' : 'hollower'];
        const { panel, look } = await panelOn(p, page, {}, host);
        // (The opening ends once its meshing has failed: ten seconds for it at the most.)
        let timer;
        await Promise.race([panel.open(), new Promise(resolve => { timer = setTimeout(resolve, 10_000); })]);
        clearTimeout(timer);
        seen[name] = look().line;
        panel.close();
      }
      const leftOut = 'Cage 1 was left out: its form could not be made (This cell would fold over.)';
      assert.deepEqual(seen, { 'no room in the browser': `fail: ${SAID}`, 'out of memory on the page': `fail: ${SAID}`, 'no room for the mesh helper\'s module': `fail: ${SAID}`,
        'a helper out of memory, in its own words': `fail: ${SAID}`, 'a helper stopped, not for want of memory': `fail: ${said}: unreachable · ${leftOut}`,
        'nothing to mesh': `fail: ${said}: There are no objects to export. · ${leftOut}` });
    } finally { setCageGridMaker(undefined); clearCageGrids(); page.restore(); }
  });
}

// After a stop of the Hollower's module, with a wall shown (while it worked ahead; as Export STL made the hollow form),
// Bake SDF still can: it asks nothing of the worker (the form itself becomes an SDF, on the page) and needs the least
// memory of the three. Bake mesh and Export STL need the worker's hollow form, which went with the module.
test('hollower-panel: after a stop of its worker\'s module, Bake SDF still bakes; Bake mesh and Export STL stay off', async () => {
  const p = panels[0], seen = [];
  for (const [at, exporting] of [['warm', false], ['finish', true]]) {
    const page = installPanelPage(), warn = console.warn, baked = [];
    console.warn = () => {};
    try {
      const bakeSDF = async (positions, wall) => { baked.push({ triangles: positions.length / 9, wall }); return { name: 'Box · SDF', said: 'Baked' }; };
      const { panel, look, button } = await panelOn(p, page, { [at]: stop(SAID) }, { bakeSDF });
      void panel.open();
      await idle();
      if (exporting) { try { await button('export').onclick(); } catch { /* (Thrown out of the click: nothing said.) */ } await idle(); }
      const shown = look();
      await button('bakeSDF').onclick();
      await idle();
      seen.push({ at, ...shown, baked });
      panel.close();
    } finally { console.warn = warn; page.restore(); }
  }
  assert.deepEqual(seen, ['warm', 'finish'].map(at => ({ at, line: `fail: ${SAID}`, controls: false, bake: false, bakeSDF: true, export: false, baked: [{ triangles: 2, wall: 1.5 }] })));
});

// The Hollower's Bake SDF button is not among what says the page's sentence (the owner's word of 23 December: Export
// STL and a panel as it opens; Import and Repair in words of their own): it says "No SDF: " and the failure's words,
// as it did, also where the mesher's worker says beside its words that memory ran out.
// (A wrong cure run against this in a scratch copy, which fails it: the button asking the page's rule, and saying the
// sentence.)
test('hollower-panel: Bake SDF that fails for want of memory in the mesher\'s worker says what it said, "No SDF: " and the worker\'s own words', async () => {
  const p = panels[0], page = installPanelPage(), seen = [];
  try {
    for (const failure of [stops.workerFailure({ error: 'unreachable', memory: true }), stops.workerFailure({ error: 'unreachable' }), new Error(SAID)]) {
      const { panel, look, button } = await panelOn(p, page, {}, { bakeSDF: async () => { throw failure; } });
      void panel.open();
      await idle();
      await button('bakeSDF').onclick();
      await idle();
      seen.push(look().line);
      panel.close();
    }
    assert.deepEqual(seen, ['fail: No SDF: unreachable', 'fail: No SDF: unreachable', `fail: No SDF: ${SAID}`]);
  } finally { page.restore(); }
});

// Mesh Master stopped while the count shown has passed its check (its buttons on): the count asked for again, whose
// check stops the module; or the slider moved away and back before the other count came, whose making stops it. What
// passed went with the module, and the opening has ended: Bake mesh and Export STL stay off. (A wrong cure, the buttons
// following the count shown and its check alone, fails both.)
test('mesh-master-panel: a stop of its worker\'s module after the count shown passed its check: Bake mesh and Export STL stay off', async () => {
  const p = panels[1], seen = [];
  for (const scene of ['the same count again', 'away and back']) {
    const page = installPanelPage(), warn = console.warn;
    console.warn = () => {};
    try {
      const again = scene === 'the same count again';
      const { panel, look, press } = await panelOn(p, page, again ? { check: [undefined, stop(SAID)] } : { mesh: [undefined, stop(SAID)] });
      void panel.open();
      await idle();
      const opened = look();
      if (again) press('#mm-count', '8', 'change');
      else { press('#mm-slider', '1000', 'input'); press('#mm-slider', '0', 'input'); }
      await idle();
      seen.push({ scene, before: [opened.bake, opened.export], ...look() });
      panel.close();
    } finally { console.warn = warn; page.restore(); }
  }
  assert.deepEqual(seen, ['the same count again', 'away and back'].map(scene => ({ scene, before: [true, true], line: `fail: ${SAID}`, controls: false, bake: false, export: false })));
});

// The real worker of src/<name>.ts, on this thread, as a panel's client starts it (a fresh copy each time). A failure
// that comes out of it uncaught reaches the client as the browser sends it: an error on the worker, its message the
// failure's kind and words after "Uncaught ".
const onThisThread = name => class {
  constructor() {
    this.terminated = false;
    this.scope = workerOnThisThread(name, data => setTimeout(() => { if (!this.terminated) this.onmessage({ data }); }));
  }
  postMessage(data) {
    void this.scope.then(scope => setTimeout(() => {
      if (this.terminated) return;
      try { scope.onmessage({ data }); } catch (error) { this.onerror?.({ message: `Uncaught ${error.name}: ${error.message}`, preventDefault() {} }); }
    }));
  }
  terminate() { this.terminated = true; }
};

// The owner's case on the real worker (src/mesh-master-worker.ts on this thread, through the client and the panel):
// its module given 32 MiB, less than its mesh needs, as a browser short of memory gives the page's less than its 2 GiB.
// Fewer triangles then open as before, on a fresh worker.
test('mesh-master-panel: a mesh too large for the memory its module may have: the page\'s sentence alone; fewer triangles open as before', async () => {
  const page = installPanelPage(), { getGeometryCore, setGeometryCore } = await load('geometry-core'), kept = getGeometryCore();
  try {
    const { module: client } = await loadClient('mesh-master-client', 'MasterWorker', onThisThread('mesh-master-worker'));
    const p = panels[1], code = await moduleWithImports(p.name, { THREE, [p.client.create]: client[p.client.create], describePrintReport, trianglesSTL, panelRefused, boxHoldsPage: () => !!page.holding, ...stops, ...await p.imports() });
    // 74,420 triangles: prepared, 70 MiB at the most; then 19,220.
    let positions = ball(60);
    const panel = code[p.create]({
      module: moduleWithCeiling(32), collect: async () => ({ positions: positions.slice(), label: 'Ball' }), hold: () => true, release() {},
      bake() {}, bakeSDF: async () => ({}), cancelBake() {}, download() {}, matcap: () => null, background: () => null,
      units: () => 'mm', report() {}, clipping() {}, invalidate() {},
    });
    const dialog = page.dialogs.at(-1), report = dialog.querySelector(p.report), target = dialog.querySelector('#mm-target');
    const settled = async () => { for (let n = 0; n < 400 && report.dataset.state === 'busy'; n++) await settle(); };
    const shown = () => ({ line: `${report.dataset.state}: ${report.textContent}`, count: !target.hidden });
    await panel.open(); await settled();
    const tooLarge = shown();
    panel.close();
    positions = ball(30);
    await panel.open(); await settled();
    const fewer = shown();
    panel.close();
    assert.deepEqual({ tooLarge, fewer: { ready: fewer.line.startsWith('pass: Print ready · '), count: fewer.count } },
      { tooLarge: { line: `fail: ${SAID}`, count: false }, fewer: { ready: true, count: true } }, fewer.line);
  } finally { setGeometryCore(kept); page.restore(); }
});

// The Hollower's own code ready for a refused allocation (its 3 million points measured; a wall's cavity meshed), on
// its real worker, client and panel, with less room: it said "The Hollower cannot take this: Not enough memory to
// hollow at this detail." above the advice to repair the mesh, and "The Hollower stopped: The cavity is too large to
// mesh at this detail." Now the page's sentence: alone as it prepares; at a wall the module is whole, so the wall's
// controls stay, and what helps is said beneath it.
test('hollower-panel: out of memory by the Hollower\'s own reckoning, on its real worker: the page\'s sentence, alone as it prepares, and at its first wall with what helps beneath it', async () => {
  const page = installPanelPage(), { getGeometryCore, setGeometryCore } = await load('geometry-core'), kept = getGeometryCore(), seen = {};
  try {
    const p = panels[0], { module: client } = await loadClient(p.client.name, p.client.worker, onThisThread('hollower-worker'));
    const code = await moduleWithImports(p.name, { THREE, [p.client.create]: client[p.client.create], describePrintReport, trianglesSTL, panelRefused, boxHoldsPage: () => !!page.holding, ...stops, ...await p.imports() });
    // 2,420 triangles on 24 MiB: its distances do not fit; 8,820 on 48 MiB: they do, and its first wall's cavity not.
    for (const [when, mebibytes, positions] of [['as it prepares', 24, ball(10, 25)], ['at its first wall', 48, ball(20, 25)]]) {
      const panel = code[p.create]({
        module: moduleWithCeiling(mebibytes), collect: async () => ({ positions: positions.slice(), label: 'Ball' }), hold: () => true, release() {},
        bake() {}, bakeSDF: async () => ({}), cancelBake() {}, download() {}, matcap: () => null, background: () => null,
        units: () => 'mm', report() {}, clipping() {}, invalidate() {},
      });
      const dialog = page.dialogs.at(-1), report = dialog.querySelector(p.report), controls = dialog.querySelector('#hw-controls');
      await panel.open();
      for (let n = 0; n < 400 && report.dataset.state === 'busy'; n++) await settle();
      seen[when] = { line: `${report.dataset.state}: ${report.textContent}`, controls: !controls.hidden };
      panel.close();
    }
    assert.deepEqual(seen, { 'as it prepares': { line: `fail: ${SAID}`, controls: false }, 'at its first wall': { line: `fail: ${SAID}${THICKER}`, controls: true } });
  } finally { setGeometryCore(kept); page.restore(); }
});

// A wall refused for want of memory, the module whole and the wall still there to move. The sentence says to lower the
// output detail, and that helps here less often than a thicker wall does: what did not fit is mostly the cavity's
// mesh, made on the panel's own 3 million points whatever the form's triangles, and a thicker wall leaves a smaller
// cavity. So the panel says that in a small line of its own beneath the sentence, as "No cavity" has one; the sentence
// stays as it is, and comes first. Here on the real worker with 128 MiB: a ball of 8,820 triangles, whose first wall
// (2.5 mm) does not fit; 16 mm typed then does.
// (Measured on 23 December, the real worker on balls of 2,420, 8,820, 74,420 and 204,020 triangles, each with 64, 128,
// 160, 192 and 224 MiB and six walls from 2.5 to 20 mm, 120 walls asked: the first wall was refused in 15 of the 20. A
// thicker wall was then made in 10 of the 15: in none of the 4 with 64 MiB, nor with 128 MiB at 204,020 triangles.
// Fewer triangles made the first wall fit in 3 of the 15, those with 192 and 224 MiB, and in none with less, 84 times
// fewer triangles included. All 62 walls refused left the module whole.)
// (Wrong cures run against these, each in a scratch copy: the line said after a stop of the module too, where the wall
// is gone, which fails the stop making a wall; said for whatever stops a wall, which fails the mesher's largest size;
// said wherever the panel runs out of memory, which fails the real worker as it prepares, the page without room as it
// opens, and the file Export STL makes; said for that file too, which fails it; said as the panel opens too, where no
// wall is there to move, which fails the openings without room and the real worker as it prepares; said in Mesh
// Master too, which fails its count without a buffer and its openings without room; what helps said first, with the
// sentence beneath it, which fails all three tests of the line; and the words run into the sentence's own text, which
// fails this test alone.)
test('hollower-panel: a wall refused for want of memory, on its real worker: what helps is said beneath the sentence, and a thicker wall is then made', async () => {
  const page = installPanelPage(), { getGeometryCore, setGeometryCore } = await load('geometry-core'), kept = getGeometryCore();
  try {
    const p = panels[0], { module: client } = await loadClient(p.client.name, p.client.worker, onThisThread('hollower-worker'));
    const code = await moduleWithImports(p.name, { THREE, [p.client.create]: client[p.client.create], describePrintReport, trianglesSTL, panelRefused, boxHoldsPage: () => !!page.holding, ...stops, ...await p.imports() });
    const panel = code[p.create]({
      module: moduleWithCeiling(128), collect: async () => ({ positions: ball(20, 25), label: 'Ball' }), hold: () => true, release() {},
      bake() {}, bakeSDF: async () => ({}), cancelBake() {}, download() {}, matcap: () => null, background: () => null,
      units: () => 'mm', report() {}, clipping() {}, invalidate() {},
    });
    const dialog = page.dialogs.at(-1), report = dialog.querySelector(p.report), controls = dialog.querySelector('#hw-controls');
    // (`beneath`: the report's small lines, each a line of its own under what it says.)
    const shown = async () => {
      for (let n = 0; n < 400 && report.dataset.state === 'busy'; n++) await settle();
      return { line: `${report.dataset.state}: ${report.textContent}`, beneath: report.children.map(child => `${child.tagName}: ${child.textContent}`), controls: !controls.hidden };
    };
    await panel.open();
    const first = await shown(), thickness = dialog.querySelector('#hw-thickness');
    thickness.value = '16';
    for (const listener of thickness.listeners.change) listener();
    const thicker = await shown();
    panel.close();
    assert.deepEqual({ first, thicker: { made: thicker.line.startsWith('pass: Wall at least 16 mm, '), controls: thicker.controls } },
      { first: { line: `fail: ${SAID}${THICKER}`, beneath: [`SMALL: ${THICKER}`], controls: true }, thicker: { made: true, controls: true } }, thicker.line);
  } finally { setGeometryCore(kept); page.restore(); }
});

// The browser without room for a worker's module itself, as the worker starts. Seen in the test browser on 23 December
// (the second review, and again for this cure): with 115 to 117 memories made on the page first, each with a ceiling
// of 2 GiB, the browser refuses the next worker its module. Opened then, Mesh Master read "Mesh Master stopped:
// Uncaught RangeError: WebAssembly.Instance(): Out of memory: Cannot allocate Wasm memory for new instance", and the
// Hollower the same after "The Hollower stopped: ". A worker makes its module as it is set up, before anything is
// asked of it, so the browser's refusal comes out of the worker uncaught, and of that the browser gives the page one
// line, which the worker's client hands on as the failure of whatever waited. The panels now know the browser's lack
// of room by that line too (worker-stop.ts noRoomInWorker), and say the page's sentence alone.
// In the browser, on a page just opened, the worker without room was not the panel's own: it was the page's mesh
// helper (src/mesh-worker.ts), which writes the file a panel's form is read from and is started for it the first time,
// and the panel's own worker was never started. Where the helper is running already (a panel opened once before), the
// panel's own worker is the one without room, and the panel read the same. Each is here on this thread, through its
// real client, with the refusal a stand-in in the browser's words (in Node the engine was not brought to refuse: 6,000
// such memories were made, and the module after them).
// What else stops a worker's start is told as before, in the browser's words for it: a module that is not one (the
// engine's own TypeError), a RangeError that is not for want of memory, and another kind of failure though its words
// speak of memory. So is a helper's own answer that speaks of memory, as the page's volume helpers word theirs.
// (Wrong cures run against these four tests, the two openings with a Cage left out and the two workers gone at a count
// or a wall, further up, each in a scratch copy. A panel that takes whatever comes out of a worker uncaught for out of
// memory fails the four, on the module that is not one; one that takes any uncaught RangeError fails the four, on the
// one not for want of memory; one that takes any failure whose words speak of memory, or any uncaught one, whatever
// its kind, fails the helper's two; and one that needs the word "Uncaught" fails those two as well. The rule in Mesh
// Master's panel alone, or in the Hollower's alone, fails the other panel's four. The Hollower's small line said with
// its worker gone too fails the wall whose worker is gone. And the cure tried first, each panel's own worker keeping
// the browser's refusal and answering what is asked next with the sentence, fails the helper's two, the two with a
// Cage left out and the two workers gone: it changed nothing where the review saw the fault.)
const TOO_DEEP = 'Maximum call stack size exceeded', VOLUME_HELPERS = 'Volume memory allocation failed. Lower detail or use a smaller mesh.';
// While `run` runs, making an instance of any module throws what `stopped.failure` makes, if it is set.
async function startsStopped(run) {
  const Instance = WebAssembly.Instance, stopped = { failure: null };
  WebAssembly.Instance = function (...given) { if (stopped.failure) throw stopped.failure(); return new Instance(...given); };
  // (What the engine says of a module that is not one, as it reaches the page.)
  let notOne;
  try { new Instance({}); } catch (error) { notOne = `Uncaught ${error.name}: ${error.message}`; }
  try { assert.match(String(notOne), /^Uncaught TypeError: /); await run(stopped, notOne); } finally { WebAssembly.Instance = Instance; }
}
// `panel` opened and closed: what it showed once its opening had ended (ten seconds for that at the most).
async function openedOnce(panel, look) {
  let timer;
  await Promise.race([panel.open(), new Promise(resolve => { timer = setTimeout(resolve, 10_000); })]);
  clearTimeout(timer);
  for (let n = 0; n < 400 && look().line.startsWith('busy: '); n++) await settle();
  const shown = look();
  panel.close();
  return shown;
}
for (const p of panels) {
  const { said, buttons } = stopsIn[p.name], master = p.name === 'mesh-master-panel';
  const none = Object.fromEntries(Object.keys(buttons).map(name => [name, false]));
  const ended = line => ({ line: `fail: ${line}`, controls: false, ...none });

  test(`${p.name}: the browser without room for its worker's module as it starts: the sentence alone, and with room again the next opening prepares; what else stops its start is told as before`, () => startsStopped(async (stopped, notOne) => {
    const page = installPanelPage(), { getGeometryCore, setGeometryCore } = await load('geometry-core'), kept = getGeometryCore(), seen = {};
    try {
      const module = moduleWithCeiling(64);
      for (const [when, failure, given = module] of [['no room for its module', () => new RangeError(NO_ROOM_FOR_A_MODULE)], ['not a module', null, {}],
        ['a RangeError that is not for want of memory', () => new RangeError(TOO_DEEP)]]) {
        const { panel, look } = await panelOn(p, page, {}, { worker: master ? 'mesh-master-worker' : 'hollower-worker', module: given, collect: async () => ({ positions: ball(10, 25), label: 'Ball' }) });
        // (No module registered, as in a worker that has just started: on this thread the worker shares the test's.)
        setGeometryCore(undefined);
        stopped.failure = failure;
        seen[when] = await openedOnce(panel, look);
        stopped.failure = null;
        // (Prepared: its count, or its wall, is there to move.)
        if (when === 'no room for its module') seen['with room again'] = { prepared: (await openedOnce(panel, look)).controls };
      }
      assert.deepEqual(seen, { 'no room for its module': ended(SAID), 'with room again': { prepared: true }, 'not a module': ended(`${said}: ${notOne}`),
        'a RangeError that is not for want of memory': ended(`${said}: Uncaught RangeError: ${TOO_DEEP}`) });
    } finally { setGeometryCore(kept); page.restore(); }
  }));

  test(`${p.name}: the browser without room for the module of the page's mesh helper, as the panel's form is made: the sentence alone; what else stops the helper is told as before`, () => startsStopped(async (stopped, notOne) => {
    const page = installPanelPage(), { getGeometryCore, setGeometryCore } = await load('geometry-core'), kept = getGeometryCore(), seen = {};
    try {
      const { executeMeshTask } = await load('mesh-job');
      const { createMeshWorker } = await moduleWithImports('mesh-worker-client', { MeshWorker: onThisThread('mesh-worker'), executeMeshTask, workerFailure: stops.workerFailure });
      const module = moduleWithCeiling(64), triangle = () => ({ positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0), index: null, matrix: new THREE.Matrix4().toArray(), generated: false });
      // A panel's form as the page makes it: its file written by the mesh helper, started for it, then read.
      const formWith = (given, surface = triangle()) => async () => {
        const helper = createMeshWorker(() => {}, given);
        try { await helper.stl([surface], 256); } finally { helper.dispose(); }
        return { positions: ball(10, 25), label: 'Ball' };
      };
      // (The helper's own module out of memory as it writes the form's file: an SDF's surface of 74,420 triangles, which
      // the writer cleans in its module, given 16 MiB. The module stops, the helper answers "unreachable" and says that
      // memory ran out: it was "Mesh Master stopped: unreachable". With fewer triangles the form is made as before.)
      const solid = detail => ({ ...triangle(), positions: ball(detail, 25), generated: true }), little = moduleWithCeiling(16);
      for (const [when, failure, collect = formWith(module)] of [['no room for its module', () => new RangeError(NO_ROOM_FOR_A_MODULE)], ['not a module', null, formWith({})],
        ['a RangeError that is not for want of memory', () => new RangeError(TOO_DEEP)], ['another kind of failure that speaks of memory', () => new Error(VOLUME_HELPERS)],
        ['an answer of its own that speaks of memory', null, async () => { throw new Error(VOLUME_HELPERS); }],
        // (The browser's line as one that does not put "Uncaught" before it would give it: none was tried.)
        ['no room for its module, the line without "Uncaught"', null, async () => { throw new Error(`RangeError: ${NO_ROOM_FOR_A_MODULE}`); }],
        ['its own module out of memory, writing the form', null, formWith(little, solid(60))], ['fewer triangles then', null, formWith(little, solid(20))]]) {
        const { panel, look } = await panelOn(p, page, {}, { collect });
        setGeometryCore(undefined);
        stopped.failure = failure;
        seen[when] = await openedOnce(panel, look);
        stopped.failure = null;
      }
      // (With fewer triangles the form is made and the panel prepares it: its count, or its wall, is there to move.)
      seen['fewer triangles then'] = { prepared: seen['fewer triangles then'].controls };
      assert.deepEqual(seen, { 'no room for its module': ended(SAID), 'not a module': ended(`${said}: ${notOne}`),
        'a RangeError that is not for want of memory': ended(`${said}: Uncaught RangeError: ${TOO_DEEP}`),
        'another kind of failure that speaks of memory': ended(`${said}: Uncaught Error: ${VOLUME_HELPERS}`), 'an answer of its own that speaks of memory': ended(`${said}: ${VOLUME_HELPERS}`),
        'no room for its module, the line without "Uncaught"': ended(SAID),
        'its own module out of memory, writing the form': ended(SAID), 'fewer triangles then': { prepared: true } });
    } finally { setGeometryCore(kept); page.restore(); }
  }));
}
