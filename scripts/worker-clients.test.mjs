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
async function loadClient(name, workerName) {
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
  return { module: await moduleWithImports(name, { [workerName]: StandIn }), workers };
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
const { setCageGridMaker, clearCageGrids } = await load('cage-volumes'), { cageForm } = await load('cage-forms'), { newCageMesh } = await load('cage-record');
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
    const code = await moduleWithImports(p.name, { THREE, [p.client.create]: client[p.client.create], describePrintReport, trianglesSTL, panelRefused, boxHoldsPage: () => !!page.holding, ...await p.imports() });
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
        const code = await moduleWithImports(p.name, { THREE, [p.client.create]: client[p.client.create], describePrintReport, trianglesSTL, panelRefused, boxHoldsPage: () => !!page.holding, ...await p.imports() });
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
      const code = await moduleWithImports(p.name, { THREE, [p.client.create]: client[p.client.create], describePrintReport, trianglesSTL, panelRefused, boxHoldsPage: () => !!page.holding, ...await p.imports() });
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
      const code = await moduleWithImports(p.name, { THREE, [p.client.create]: client[p.client.create], describePrintReport, trianglesSTL, panelRefused, boxHoldsPage: () => !!page.holding, ...await p.imports() });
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
      const code = await moduleWithImports(p.name, { THREE, [p.client.create]: client[p.client.create], describePrintReport, trianglesSTL, panelRefused, boxHoldsPage: () => !!page.holding, ...await p.imports() });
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
    const code = await moduleWithImports(p.name, { THREE, [p.client.create]: client[p.client.create], describePrintReport, trianglesSTL, panelRefused, boxHoldsPage: () => !!page.holding, ...await p.imports() });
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
