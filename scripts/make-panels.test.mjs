import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import ts from 'typescript';
import { load } from './load-typescript.mjs';

// Make Panels as the page runs it: main-make.ts's makePanels and main-arrange.ts's Escape that stops it, cut out and run without WebGL
// (as command-readiness.test.mjs and tool-undo-steps.test.mjs run main.ts's commands), with the real searches for the
// pieces and keys (panel-cuts.ts) over the real field, and a stand-in for the worker that meshes each piece. The
// pieces' meshes are tested in panel-cuts.test.mjs; here, what the command does and says.
const panelCuts = await load('panel-cuts');
const { isPanelNull, normalizePanelSDF, sdfShells } = await load('sdf-scope');
const { isSDF, meshSDFAsync, sdfBentWhole, sdfFieldAt, sdfFieldAtAsync, sdfSeed, sdfSolidBounds } = await load('sdf');
const { bakeSDFPiece } = await load('sdf-slice');
const { executeSDFJob } = await load('sdf-job-executor');
const { needsVolumeCPU } = await load('sdf-job');
const { isObjectVisible, cagesAwaited, cagesComing, cagesLeftOut, cagesTakingPart, eyeClosed, formsAwaited } = await load('object-visibility');
const { holdCageGrids } = await load('cage-volumes');
const { parentOf, withDescendants } = await load('hierarchy');
const { normalizeField } = await load('field');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const { executeFieldJob, executeVolumeJob } = await load('volume');
const bytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
const wasm = (await WebAssembly.instantiate(bytes)).instance.exports;
const nano = createVolumeKernel(await instantiateVolumeKernel(bytes));

const arrangeSource = readFileSync(new URL('../src/main-arrange.ts', import.meta.url), 'utf8');
const makeSource = readFileSync(new URL('../src/main-make.ts', import.meta.url), 'utf8');
function makePart(from, to) {
  const start = makeSource.indexOf(from), end = makeSource.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `main-make.ts still has ${JSON.stringify(from)} before ${JSON.stringify(to)}`);
  return makeSource.slice(start, end);
}
const js = source => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
// (With what main-make.ts's factory hands main.ts for the Escape: `getStopPanels`.)
const makePanelsJS = js(`${makePart('  // Make Panels: the form cut along every Panel cut', '  // Make blocks (docs/matrix-blocks.md')}\nconst getStopPanels = () => stopPanels;`);
// The window's keydown handler, from its first line up to where it turns to the keymap: its Escape cases.
function escapeCases() {
  const opening = "  window.addEventListener('keydown', event => {\n", end = '    const target = event.target as HTMLElement;';
  const start = arrangeSource.lastIndexOf(opening, arrangeSource.indexOf('getGeometryCommand()!.abort();')), to = arrangeSource.indexOf(end, start);
  assert.ok(start >= 0 && to > start && arrangeSource.slice(start, to).includes('getStopPanels()!();'), 'main-arrange.ts still opens a keydown handler with the Escape that stops the work under way');
  return arrangeSource.slice(start + opening.length, to);
}
// (With main.ts's `geometryCommand` and `matrixPreview` as it hands them to main-arrange.ts.)
const escapeJS = js(`const getGeometryCommand = () => geometryCommand, getMatrixPreview = () => matrixPreview;\nfunction escapeKey(event) {\n${escapeCases()}}`);
/** A stand-in for the page's elements, enough for what the Escape asks of them: an element's `closest` and the
 * document's `querySelector`, for simple selectors (a tag, #id, .class, :modal) and lists of them. A box that holds
 * the page (a modal dialog: the rename box, Hotkeys) opens with `showModal`, as the page's do. */
function standInPage() {
  const all = [];
  const element = (tag, parent, { id = '', classes = [], type } = {}) => {
    const made = { tagName: tag.toUpperCase(), id, classes, type, parentElement: parent, open: false, modal: false, isContentEditable: false,
      closest(selectors) { for (let at = made; at; at = at.parentElement) if (matches(at, selectors)) return at; return null; } };
    all.push(made);
    return made;
  };
  const html = element('html', null), body = element('body', html);
  const view = element('canvas', element('main', body, { id: 'viewport' }));
  const inspectorField = element('input', element('aside', body, { id: 'inspector', classes: ['dock-panel'] }), { type: 'text' });
  // Settings docked: a dialog, but not an open one (panels.ts closes it in its dock).
  const settingsField = element('input', element('dialog', body, { id: 'settings', classes: ['dock-panel'] }), { type: 'number' });
  const rename = element('dialog', body, { id: 'rename-dialog' }), renameField = element('input', rename, { id: 'object-name', type: 'text' });
  const hotkeys = element('dialog', body, { id: 'customize', classes: ['customize-dialog'] }), hotkeysButton = element('button', hotkeys);
  return {
    body, view, inspectorField, settingsField, rename, renameField, hotkeys, hotkeysButton,
    document: { body, documentElement: html, querySelector: selectors => all.find(at => matches(at, selectors)) ?? null },
    showModal(dialog) { dialog.open = dialog.modal = true; },
    // (What the page's files ask, src/box-presses.ts: whether a box holds the page, asked of the boxes themselves.)
    boxHoldsPage: () => all.some(at => matches(at, 'dialog:modal')),
    close(dialog) { dialog.open = dialog.modal = false; },
  };
}
function matches(element, selectors) {
  return selectors.split(',').some(selector => {
    const [, tag, rest] = selector.trim().match(/^([a-z]*)(.*)$/);
    const parts = rest.match(/#[\w-]+|\.[\w-]+|:modal/g) ?? [];
    assert.equal(parts.join(''), rest, `the stand-in page answers ${JSON.stringify(selector)}`);
    return (!tag || element.tagName === tag.toUpperCase()) && parts.every(part => part === ':modal' ? element.modal
      : part[0] === '#' ? element.id === part.slice(1) : element.classes.includes(part.slice(1)));
  });
}
const aborted = () => Object.assign(new Error('Superseded SDF rebuild'), { name: 'AbortError' });
const ticks = async (done, most = 200) => { for (let i = 0; i < most && !done(); i++) await new Promise(resolve => setTimeout(resolve, 0)); };

/** The page around Make Panels: `objects` the scene. The worker answers field jobs as the real one does (for converted
 * meshes and bent shapes), counted in `asked` (requests, and points in all); a piece's meshing at once, or with `hold`,
 * not until it is cancelled (or `finish`ed). Each piece is baked to a small box, or with `bakes` false for the nth piece,
 * to nothing (as one too thin to mesh); with `meshed`, meshed and baked as the worker and the page do, at `resolution`. */
function panelsPage(objects, { hold = false, holdField = false, meshed = false, resolution = 2, bakes = () => true } = {}) {
  const said = [], busy = [], hidden = [], cancelled = [], meshing = [], waiting = new Map(), finishing = new Map(), asked = { requests: 0, points: 0 }, dom = standInPage();
  let fieldGate = holdField ? new Promise(resolve => { waiting.set('field', resolve); }) : null, baked = 0;
  const sdfWorker = {
    async run(job, key) {
      if (job.field) {
        asked.requests++; asked.points += job.field.points.length / 3;
        if (fieldGate) await fieldGate;
        return executeFieldJob(wasm, nano, job);
      }
      meshing.push(key);
      if (hold) await new Promise((resolve, reject) => { waiting.set(key, () => reject(aborted())); finishing.set(key, resolve); });
      return meshed ? (needsVolumeCPU(job) ? executeVolumeJob(wasm, nano, job) : executeSDFJob(wasm, job)) : [];
    },
    cancel(key) { cancelled.push(key); waiting.get(key)?.(); waiting.delete(key); },
  };
  const dependencies = {
    THREE, objects, report: text => said.push(text), isInteracting: () => false, getSelected: () => [],
    isPanelNull, isObjectVisible, isSDF, withDescendants, parentOf, cuttingSDFs: () => new Set(), sdfBentWhole, sdfFieldAt, wasm,
    cagesAwaited, cagesComing, cagesLeftOut, cagesTakingPart, eyeClosed, formsAwaited, holdCageGrids,
    normalizePanelSDF, sdfFieldAtAsync, sdfWorker, sdf: { meshing: { resolution } }, workplane: { cancel() {} }, finishDrawing() {},
    setSceneBusy: value => busy.push(value), sdfSolidBounds, sdfShells, ...panelCuts,
    // A piece meshed as the worker meshes it (its run above), and baked to a mesh of its own.
    meshSDFAsync: meshed ? meshSDFAsync : async (parts, meshing, cut, runner, indexed, key) => { await runner.run({ objects: [] }, key); return new Map(); },
    bakeSDFPiece: meshed ? bakeSDFPiece : () => {
      if (!bakes(baked++)) return null;
      const geometry = new THREE.BoxGeometry(.2, .2, .2); geometry.computeBoundingBox(); return geometry;
    },
    setWireDisplay() {}, arrivingWire() {}, beginEdit() {}, selection: { select() {} },
    setObjectsHidden: (meshes, value) => { hidden.push(...meshes.map(mesh => [mesh.name, value])); },
    registerObject: (mesh, _, name) => { mesh.name = name; objects.push(mesh); },
    applyObjectVisibility() {}, updateObjectCount() {}, modifiers: { update() {} }, commitEdit() {},
    // The Escape's other cases, none under way.
    geometryCommand: null, matrixPreview: { making: false },
    work: { volumeConversionKey: null, meshOperation: null, exporting: false, slicing: false, baking: null, ioVersion: 0, cancelFileRead: null, conversionRepairing: false },
    cancelBake() {}, meshWorker: { cancel() {} },
    document: dom.document, boxHoldsPage: () => dom.boxHoldsPage(),
  };
  const page = new Function(...Object.keys(dependencies), `${makePanelsJS}\n${escapeJS}\nreturn { makePanels, escapeKey };`)(...Object.values(dependencies));
  return { ...page, said, busy, hidden, cancelled, meshing, asked, dom, openField() { waiting.get('field')?.(); fieldGate = null; },
    // A held piece meshed after all.
    finish(key) { const done = finishing.get(key); finishing.delete(key); waiting.delete(key); done?.(); } };
}
const escape = (target = {}) => ({ key: 'Escape', prevented: false, target, preventDefault() { this.prevented = true; } });

function object(name, kind, userData = {}, position = [0, 0, 0], scale = 1, parent = null) {
  const mesh = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial());
  mesh.name = name; mesh.userData = { kind, parentId: parent?.uuid ?? null, ...userData };
  mesh.position.fromArray(position); mesh.scale.setScalar(scale); mesh.updateMatrixWorld(true);
  return mesh;
}
/** A Panel cut, level, through `y`. */
const cut = (name, y, settings = {}) => object(name, 'null', { sdf: normalizePanelSDF({ operation: 'panel', joint: 'keys', key: .12, spacing: .6, clearance: .01, ...settings }) }, [0, y, 0]);
/** A unit ball in a Shell with a 0.2 wall, and the cuts. */
function shelledBall(...cuts) {
  const shell = object('Shell', 'null', { sdf: { blend: 0, operation: 'shell', wall: .2 } });
  return [shell, object('Ball', 'sdf-sphere', { sdf: { blend: 0, operation: 'union' } }, [0, 0, 0], 1, shell), ...cuts];
}

test('Escape stops Make Panels while a piece is meshed, and the form is as it was', async () => {
  const objects = shelledBall(cut('Panel Cut 1', .1)), page = panelsPage(objects, { hold: true });
  const running = page.makePanels();
  await ticks(() => page.meshing.length > 0);
  assert.deepEqual(page.meshing, ['panels-0'], 'the first piece is being meshed');
  const meshingLine = page.said.at(-1), key = escape();
  page.escapeKey(key);
  assert.deepEqual(page.cancelled, ['panels-0'], 'Escape cancels the piece being meshed');
  assert.equal(key.prevented, true);
  // Its line says so, as Slice's and Bake SDF's do.
  assert.equal(meshingLine, 'Make Panels · Meshing piece 1 of 2… · Escape cancels');
  await running;
  assert.equal(page.said.at(-1), 'Make Panels cancelled · the form is as it was');
  assert.deepEqual(page.meshing, ['panels-0'], 'no further piece is meshed');
  assert.deepEqual(page.busy, [true, false], 'the view is free again');
  assert.deepEqual(page.hidden, [], 'nothing is hidden');
  assert.deepEqual(objects.map(mesh => mesh.name), ['Shell', 'Ball', 'Panel Cut 1'], 'nothing is added');
  // Done or stopped, Escape is the page's own again: it cancels nothing.
  page.escapeKey(escape());
  assert.deepEqual(page.cancelled, ['panels-0']);
});

test('Escape while Make Panels finds the pieces stops it before any piece is meshed', async () => {
  // A ball a Field bends: its field is the worker's, asked for a layer of points at a time.
  const ball = object('Ball', 'sdf-sphere', { sdf: { blend: 0, operation: 'union' } });
  const pull = object('Field 1', 'field', { field: normalizeField({ radius: .6, strength: 1, translation: [0, .8, 0] }) }, [0, 1, 0], 1, ball);
  const objects = [ball, pull, cut('Panel Cut 1', 0, { joint: 'butt' })], page = panelsPage(objects, { holdField: true });
  const running = page.makePanels();
  await ticks(() => page.said.length > 0);
  const findingLine = page.said.at(-1);
  page.escapeKey(escape());
  page.openField();
  await running;
  assert.equal(page.said.at(-1), 'Make Panels cancelled · the form is as it was');
  assert.deepEqual(page.meshing, [], 'no piece is meshed');
  assert.deepEqual(page.busy, [true, false]);
  assert.deepEqual(page.hidden, []);
  assert.equal(findingLine, 'Make Panels · Finding the pieces and their keys… · Escape cancels');
});

/** The Escape's cases alone, with the work `under` way (main.ts's own variables: `under(done)` gives those that differ
 * from none under way) on the stand-in page `dom`. What each Escape did is in `done`, in order. */
function escapePage(under, dom = standInPage()) {
  const done = [];
  // (The work under way is main.ts's one record, `work`: the work's own of what `under` gives go into it.)
  const given = under(done), worked = ['volumeConversionKey', 'meshOperation', 'exporting', 'slicing', 'conversionRepairing', 'baking', 'ioVersion', 'cancelFileRead'];
  const work = { volumeConversionKey: null, meshOperation: null, exporting: false, slicing: false, conversionRepairing: false, baking: null, ioVersion: 0,
    cancelFileRead: () => done.push('cancelFileRead'), ...Object.fromEntries(Object.entries(given).filter(([name]) => worked.includes(name))) };
  const dependencies = {
    geometryCommand: null, matrixPreview: { making: false }, getStopPanels: () => null, work,
    cancelBake: () => done.push('cancelBake'),
    meshWorker: { cancel: () => done.push('meshWorker.cancel') }, sdfWorker: { cancel: key => done.push(`sdfWorker.cancel ${key}`) },
    report: text => done.push(`said ${text}`), document: dom.document, boxHoldsPage: () => dom.boxHoldsPage(),
    ...Object.fromEntries(Object.entries(given).filter(([name]) => !worked.includes(name))),
  };
  const page = new Function(...Object.keys(dependencies), `${escapeJS}\nreturn { escapeKey, ioVersion: () => work.ioVersion };`)(...Object.values(dependencies));
  return { done, ioVersion: page.ioVersion, press(target, { repeat = false } = {}) { const key = { ...escape(target), repeat }; page.escapeKey(key); return key.prevented; } };
}
// The work Escape stops, each as the page has it under way, and what Escape does to it (`stops`, and `io`: ioVersion
// moved on, so that a file still being read is dropped). Each says so in its own words: Make blocks here, the others
// where the work ends.
const jobs = [
  { name: 'a command waiting for current geometry', under: done => ({ geometryCommand: { abort: () => done.push('abort') } }), stops: ['abort'] },
  { name: 'Make blocks', under: done => ({ matrixPreview: { making: true, cancelMake: () => done.push('cancelMake') } }),
    stops: ['cancelMake', 'said Make blocks cancelled · nothing was added'] },
  { name: 'Make Panels', under: done => ({ getStopPanels: () => () => done.push('stopPanels') }), stops: ['stopPanels'] },
  { name: 'Bake SDF meshing the form', under: () => ({ baking: { cancelled: false, panel: false }, exporting: true }),
    stops: ['cancelBake', 'sdfWorker.cancel export', 'meshWorker.cancel'] },
  { name: 'Bake SDF converting it', under: () => ({ baking: { cancelled: false, panel: false }, volumeConversionKey: 'convert:baked' }),
    stops: ['cancelBake', 'sdfWorker.cancel convert:baked'] },
  { name: 'To SDF', under: () => ({ volumeConversionKey: 'convert:suzanne' }), stops: ['cancelBake', 'sdfWorker.cancel convert:suzanne'] },
  { name: 'To SDF repairing a copy first', under: () => ({ volumeConversionKey: 'convert:suzanne', conversionRepairing: true }),
    stops: ['cancelBake', 'sdfWorker.cancel convert:suzanne', 'meshWorker.cancel'], io: 1 },
  // (Export STL's file is written in the mesh worker, which can take seconds: Escape stops it there too.)
  { name: 'Export STL', under: () => ({ exporting: true }), stops: ['cancelBake', 'sdfWorker.cancel export', 'meshWorker.cancel'] },
  { name: 'Slice', under: () => ({ slicing: true }), stops: ['cancelBake', 'sdfWorker.cancel slice'] },
  { name: 'Import STL', under: () => ({ meshOperation: 'import' }), stops: ['cancelBake', 'cancelFileRead', 'meshWorker.cancel'], io: 1 },
];
// Where an Escape comes from while a box that holds the page is open: the box's own Escape, which closes it.
const inBox = [
  ["the rename box's Name field", dom => { dom.showModal(dom.rename); return dom.renameField; }],
  ['the rename box itself (a press on its padding focuses it)', dom => { dom.showModal(dom.rename); return dom.rename; }],
  ['a Hotkeys button', dom => { dom.showModal(dom.hotkeys); return dom.hotkeysButton; }],
  // Hotkeys redraws its rows when a key is set or taken off, and the focus falls from the box to the page; the
  // browser still closes the box on Escape.
  ['the page, Hotkeys open and its rows redrawn under the focus', dom => { dom.showModal(dom.hotkeys); return dom.body; }],
];
// And where it comes from with none open: the work's.
const outsideBoxes = [
  ['the view', dom => dom.view],
  ['an Inspector field', dom => dom.inspectorField],
  ['a docked Settings field', dom => dom.settingsField],
  ['the page, nothing focused', dom => dom.body],
  ['no element at all', () => ({})],
];

test('an Escape from a box that holds the page (the rename box, Hotkeys) is the box\'s: the work under way goes on', () => {
  for (const job of jobs) for (const [where, from] of inBox) {
    const dom = standInPage(), page = escapePage(job.under, dom);
    assert.equal(page.press(from(dom)), false, `${job.name}, Escape from ${where}: nothing keeps the box open`);
    assert.deepEqual(page.done, [], `${job.name}, Escape from ${where}: nothing is stopped`);
    assert.equal(page.ioVersion(), 0, `${job.name}, Escape from ${where}`);
  }
});

test('an Escape from the view, an Inspector field or a docked Settings field still stops the work under way, as before', () => {
  for (const job of jobs) for (const [where, from] of outsideBoxes) {
    const dom = standInPage(), page = escapePage(job.under, dom);
    assert.equal(page.press(from(dom)), true, `${job.name}, Escape from ${where}`);
    assert.deepEqual(page.done, job.stops, `${job.name}, Escape from ${where}`);
    assert.equal(page.ioVersion(), job.io ?? 0, `${job.name}, Escape from ${where}`);
  }
  // The Hollower's bake is stopped by the Hollower's closing (hollower-panel.ts): these Escapes leave it alone, wherever
  // they come from.
  for (const [where, from] of [...inBox, ...outsideBoxes]) {
    const dom = standInPage(), page = escapePage(() => ({ baking: { cancelled: false, panel: true }, volumeConversionKey: 'convert:hollowed' }), dom);
    assert.equal(page.press(from(dom)), false, `the Hollower's bake, Escape from ${where}`);
    assert.deepEqual(page.done, [], `the Hollower's bake, Escape from ${where}`);
  }
});

test('a held Escape in a box closes the box, and its repeats, once the box is gone, leave the work alone', () => {
  // The first press closes the box (nothing keeps it open); the key held on, the browser sends repeats, which find no box
  // open. They are the same press: the work goes on.
  for (const job of jobs) for (const [where, from] of inBox) {
    const dom = standInPage(), page = escapePage(job.under, dom), target = from(dom);
    assert.equal(page.press(target), false, `${job.name}, Escape held in ${where}`);
    dom.close(dom.rename); dom.close(dom.hotkeys);
    for (const after of [target, dom.body]) assert.equal(page.press(after, { repeat: true }), false, `${job.name}, Escape held in ${where}: a repeat`);
    assert.deepEqual(page.done, [], `${job.name}, Escape held in ${where}: nothing is stopped`);
    assert.equal(page.ioVersion(), 0, `${job.name}, Escape held in ${where}`);
  }
  // Held from the view, the first press stops the work, as before.
  for (const job of jobs) {
    const dom = standInPage(), page = escapePage(job.under, dom);
    assert.equal(page.press(dom.view), true, `${job.name}, Escape held in the view`);
    assert.deepEqual(page.done, job.stops, `${job.name}, Escape held in the view`);
  }
});

test('Escape in the rename box while Make Panels meshes a piece closes the box, and Make Panels goes on to the end', async () => {
  const objects = shelledBall(cut('Panel Cut 1', .1)), page = panelsPage(objects, { hold: true });
  const running = page.makePanels();
  await ticks(() => page.meshing.length > 0);
  // A double-click on a Scene list row opens the rename box while it works (outliner.ts); Escape there.
  page.dom.showModal(page.dom.rename);
  const key = escape(page.dom.renameField);
  page.escapeKey(key);
  assert.equal(key.prevented, false, 'nothing keeps the box open');
  assert.deepEqual(page.cancelled, [], 'Make Panels goes on');
  page.dom.close(page.dom.rename);
  page.finish('panels-0');
  await ticks(() => page.meshing.length > 1);
  page.finish('panels-1');
  await running;
  assert.deepEqual(page.meshing, ['panels-0', 'panels-1'], 'both pieces are meshed');
  assert.match(page.said.at(-1), /^Make Panels · 2 panels, \d+ keys?, spread a little apart/);
  assert.deepEqual(page.busy, [true, false]);
  assert.deepEqual(objects.map(mesh => mesh.name), ['Shell', 'Ball', 'Panel Cut 1', 'Shell · Panel 1', 'Shell · Panel 2'], 'the two panels are added');
});

test('two Panel cuts on one plane are said to lie on each other, not to want smaller keys', async () => {
  // Create, Panel cut pressed twice: the second lands on the first. Each keeps its keys clear of the other, so
  // neither has any, whatever their size.
  const page = panelsPage(shelledBall(cut('Panel Cut 1', .1), cut('Panel Cut 2', .1)));
  await page.makePanels();
  const line = page.said.at(-1);
  assert.match(line, /^Make Panels · 2 panels, 0 keys, spread a little apart/);
  assert.doesNotMatch(line, /No room for keys|smaller keys/, line);
  assert.match(line, / · Panel Cut 2 lies on Panel Cut 1: move or turn it$/, line);
  // Turned over, it lies on it still.
  const flipped = cut('Panel Cut 2', .1); flipped.rotation.x = Math.PI; flipped.updateMatrixWorld(true);
  const over = panelsPage(shelledBall(cut('Panel Cut 1', .1), flipped));
  await over.makePanels();
  assert.match(over.said.at(-1), / · Panel Cut 2 lies on Panel Cut 1: move or turn it$/);
  // A butt cut on a keyed one keeps the keys off it too.
  const butt = panelsPage(shelledBall(cut('Panel Cut 1', .1), cut('Panel Cut 2', .1, { joint: 'butt' })));
  await butt.makePanels();
  assert.match(butt.said.at(-1), / · Panel Cut 2 lies on Panel Cut 1: move or turn it$/);
  // Moved off it, each has its keys, and the line is as before.
  const apart = panelsPage(shelledBall(cut('Panel Cut 1', .1), cut('Panel Cut 2', -.5)));
  await apart.makePanels();
  assert.match(apart.said.at(-1), /^Make Panels · 3 panels, \d\d+ keys, spread a little apart · the form and its cuts are hidden; Undo brings them back · Mesh Master each panel before printing$/);
  // Two butt cuts on one plane cost nothing: no word of it.
  const plain = panelsPage(shelledBall(cut('Panel Cut 1', .1, { joint: 'butt' }), cut('Panel Cut 2', .1, { joint: 'butt' })));
  await plain.makePanels();
  assert.equal(plain.said.at(-1), 'Make Panels · 2 panels, spread a little apart · the form and its cuts are hidden; Undo brings them back · Mesh Master each panel before printing');
  // A cut with no room for its keys is told so, as before.
  const thin = panelsPage(shelledBall(cut('Panel Cut 1', .1, { key: .3 })));
  await thin.makePanels();
  assert.match(thin.said.at(-1), / · No room for keys at Panel Cut 1: smaller keys fit a thinner wall$/);
});

test('one key is "1 key"', async () => {
  // Spaced wider than the wall's ring is round: one key.
  const page = panelsPage(shelledBall(cut('Panel Cut 1', .1, { spacing: 10 })));
  await page.makePanels();
  assert.match(page.said.at(-1), /^Make Panels · 2 panels, 1 key, spread a little apart/);
});

test('a cut through the part a Field pulls out past its shape\'s box cuts it off as a piece', async () => {
  // A unit ball with a Field at its top pulling 0.8 up: the surface reaches about 1.8, past the ball's own box
  // (to 1). A cut at 1.3 crosses the pulled part.
  const ball = object('Ball', 'sdf-sphere', { sdf: { blend: 0, operation: 'union' } });
  const pull = object('Field 1', 'field', { field: normalizeField({ radius: .6, strength: 1, translation: [0, .8, 0] }) }, [0, 1, 0], 1, ball);
  const objects = [ball, pull, cut('Panel Cut 1', 0, { joint: 'butt' }), cut('Panel Cut 2', 1.3, { joint: 'butt' })];
  const field = sdfFieldAtAsync([ball], objects, { run: async job => executeFieldJob(wasm, nano, job) });
  assert((await field(Float32Array.from([0, 1.5, 0])))[0] < 0, 'the pulled part reaches through the cut');
  const page = panelsPage(objects);
  await page.makePanels();
  const line = page.said.at(-1);
  assert.doesNotMatch(line, /misses the form/, line);
  assert.match(line, /^Make Panels · 3 panels, spread a little apart/, line);
  assert.deepEqual(page.meshing, ['panels-0', 'panels-1', 'panels-2']);
  // Past the box only the piece not found yet is looked for (and the places near the cuts): fewer points than the
  // whole grown box's lattice holds (125 a side).
  assert(page.asked.points < 125 ** 3, `${page.asked.points} points`);
});

/** A unit ball, and a Field over it. */
function bentBall(field) {
  const ball = object('Ball', 'sdf-sphere', { sdf: { blend: 0, operation: 'union' } });
  return [ball, object('Field 1', 'field', { field: normalizeField(field) }, [0, 1, 0], 1, ball)];
}

test('a form a Field bends within its shapes\' box is looked for in that box alone, as before', async () => {
  // A unit ball turned 30 degrees about its upright axis by a Field over all of it: it stays within its own box. Cut
  // twice across, it has three pieces; the fourth cell of the cuts (below the first and above the second) holds nothing.
  const page = panelsPage([...bentBall({ radius: 1.5, strength: 1, rotation: [0, 30, 0] }),
    cut('Panel Cut 1', 0, { joint: 'butt' }), cut('Panel Cut 2', .5, { joint: 'butt' })]);
  await page.makePanels();
  assert.equal(page.said.at(-1), 'Make Panels · 3 panels, spread a little apart · the form and its cuts are hidden; Undo brings them back · Mesh Master each panel before printing');
  // The ball's box padded by a 64th of it, as with no Field: 67 points a side, in two requests of the worker.
  assert.deepEqual(page.asked, { requests: 2, points: 67 ** 3 });
});

test('a form a Field pulls out past its box is looked for no further once every cell of its cuts is found', async () => {
  // The ball's top pulled 0.8 up, and one cut through its middle, nowhere near the pull: both pieces lie in the box.
  const page = panelsPage([...bentBall({ radius: .6, strength: 1, translation: [0, .8, 0] }), cut('Panel Cut 1', 0, { joint: 'butt' })]);
  await page.makePanels();
  assert.match(page.said.at(-1), /^Make Panels · 2 panels, spread a little apart · the form and its cuts are hidden; Undo brings them back · Mesh Master each panel before printing$/);
  assert.deepEqual(page.asked, { requests: 2, points: 67 ** 3 });
});

test('a bent form cut into bands that all lie in its box is looked for there alone: no cell the cuts cannot make is looked for', async () => {
  // A square form a Field turns 30 degrees about its upright axis, over all of it: its corners leave its box. Cut at
  // -0.3 and 0.3, it has three bands; nothing lies below the lower cut and above the higher at once.
  const cube = object('Cube', 'sdf-cube', { sdf: { blend: 0, operation: 'union' } });
  const twist = object('Field 1', 'field', { field: normalizeField({ radius: 1.8, strength: 1, rotation: [0, 30, 0] }) }, [0, 0, 0], 1, cube);
  const twisted = panelsPage([cube, twist, cut('Panel Cut 1', -.3, { joint: 'butt' }), cut('Panel Cut 2', .3, { joint: 'butt' })]);
  await twisted.makePanels();
  assert.equal(twisted.said.at(-1), madeLine.replace('2 panels', '3 panels'));
  // Its box padded by a 64th of it, as with no Field: 67 points a side, in two requests of the worker.
  assert.deepEqual(twisted.asked, { requests: 2, points: 67 ** 3 });
  // The ball whose top a Field pulls 0.8 up, past its box, cut into bands below the pull: two cuts, and six.
  for (const heights of [[0, .5], [-.75, -.45, -.15, .15, .45, .75]]) {
    const page = panelsPage([...bentBall({ radius: .6, strength: 1, translation: [0, .8, 0] }), ...heights.map((y, i) => cut(`Panel Cut ${i + 1}`, y, { joint: 'butt' }))]);
    await page.makePanels();
    assert.equal(page.said.at(-1), madeLine.replace('2 panels', `${heights.length + 1} panels`));
    assert.deepEqual(page.asked, { requests: 2, points: 67 ** 3 }, `${heights.length} cuts`);
  }
});

/** A ball 200 across. */
const bigBall = () => object('Ball', 'sdf-sphere', { sdf: { blend: 0, operation: 'union' } }, [0, 0, 0], 100);
const madeLine = 'Make Panels · 2 panels, spread a little apart · the form and its cuts are hidden; Undo brings them back · Mesh Master each panel before printing';

test('a cut whose piece meshes to nothing at this detail is told so: it is not said to miss, nor to want smaller keys', async () => {
  // A ball 200 across, cut through its middle and 0.3 below its top. The cap the second cut takes off is a piece the
  // search finds, but it is thinner than the mesher's cells at Medium (about 3.6 across): it meshes to nothing, and is
  // lost. Each piece meshed as the worker meshes it.
  const page = panelsPage([bigBall(), cut('Panel Cut 1', 0, { joint: 'butt' }), cut('Panel Cut 2', 99.7, { joint: 'butt' })], { meshed: true });
  await page.makePanels();
  assert.equal(page.said.at(-1), `${madeLine} · Panel Cut 2 cuts off a piece too thin to make at this Primitive mesh detail (View): a higher one may keep it, or move the cut`);
  // With the keys a new cut takes on that ball: the first cut has its keys, and the second is not told to try smaller ones.
  const keyed = bigBall(), sizes = panelCuts.panelDefaults([keyed], [keyed]);
  const keys = panelsPage([keyed, cut('Panel Cut 1', 0, sizes), cut('Panel Cut 2', 99.7, sizes)], { meshed: true });
  await keys.makePanels();
  const line = keys.said.at(-1);
  assert.match(line, /^Make Panels · 2 panels, \d+ keys, spread a little apart/, line);
  assert.doesNotMatch(line, /No room for keys|smaller keys|misses the form/, line);
  assert.match(line, / · Panel Cut 2 cuts off a piece too thin to make at this Primitive mesh detail \(View\): a higher one may keep it, or move the cut$/, line);
  // That cut alone makes no panels: it is told why.
  const alone = panelsPage([bigBall(), cut('Panel Cut 1', 99.7, { joint: 'butt' })], { meshed: true });
  await alone.makePanels();
  assert.equal(alone.said.at(-1), 'Make Panels · Panel Cut 1 cuts off a piece too thin to make at this Primitive mesh detail (View): a higher one may keep it, or move the cut');
  // At High the cap is made, a panel of its own.
  const finer = panelsPage([bigBall(), cut('Panel Cut 1', 0, { joint: 'butt' }), cut('Panel Cut 2', 99.7, { joint: 'butt' })], { meshed: true, resolution: 3 });
  await finer.makePanels();
  assert.equal(finer.said.at(-1), madeLine.replace('2 panels', '3 panels'));
});

test('cuts whose pieces mesh to nothing are named together; at the highest detail, or of a converted mesh, told so', async () => {
  // A unit ball cut at 0, 0.5 and 0.6: the pieces in order below the first, between the first two, between the last
  // two and above the last. The last two stand for pieces too thin to mesh.
  const scene = () => [object('Ball', 'sdf-sphere', { sdf: { blend: 0, operation: 'union' } }),
    cut('Panel Cut 1', 0, { joint: 'butt' }), cut('Panel Cut 2', .5, { joint: 'butt' }), cut('Panel Cut 3', .6, { joint: 'butt' })];
  const page = panelsPage(scene(), { bakes: n => n < 2 });
  await page.makePanels();
  assert.equal(page.said.at(-1), `${madeLine} · Panel Cut 2, Panel Cut 3 cut off pieces too thin to make at this Primitive mesh detail (View): a higher one may keep them, or move the cuts`);
  const highest = panelsPage(scene(), { bakes: n => n < 2, resolution: 4 });
  await highest.makePanels();
  assert.equal(highest.said.at(-1), `${madeLine} · Panel Cut 2, Panel Cut 3 cut off pieces too thin to make even at the highest Primitive mesh detail (View): move the cuts`);
  // A converted mesh is meshed at its own Detail. (A box 1 across, its field the worker's.)
  const box = object('Box', 'sdf-volume', { sdf: { blend: 0, operation: 'union' }, volume: { voxelSize: .05, bandVoxels: 4 } });
  box.geometry = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
  const converted = panelsPage([box, cut('Panel Cut 1', 0, { joint: 'butt' }), cut('Panel Cut 2', .2, { joint: 'butt' })], { bakes: n => n < 2 });
  await converted.makePanels();
  assert.equal(converted.said.at(-1), `${madeLine} · Panel Cut 2 cuts off a piece too thin to make at this detail: a finer Detail on the converted mesh (Inspector) may keep it, or move the cut`);
  // Where every piece meshes, the line is as it was.
  const whole = panelsPage(scene());
  await whole.makePanels();
  assert.equal(whole.said.at(-1), madeLine.replace('2 panels', '4 panels'));
});

test('a cap too thin to make at any detail is not promised to a higher one: the cut is to be moved', async () => {
  // The ball 200 across cut 0.1 below its top: the cap meshes to nothing at Medium, at High and at Very high alike
  // (the mesher's grid is set against the form, not the cut).
  const scene = () => [bigBall(), cut('Panel Cut 1', 0, { joint: 'butt' }), cut('Panel Cut 2', 99.9, { joint: 'butt' })];
  for (const resolution of [2, 3]) {
    const page = panelsPage(scene(), { meshed: true, resolution });
    await page.makePanels();
    assert.equal(page.said.at(-1), `${madeLine} · Panel Cut 2 cuts off a piece too thin to make at this Primitive mesh detail (View): a higher one may keep it, or move the cut`, `at ${resolution}`);
  }
  const highest = panelsPage(scene(), { meshed: true, resolution: 4 });
  await highest.makePanels();
  assert.equal(highest.said.at(-1), `${madeLine} · Panel Cut 2 cuts off a piece too thin to make even at the highest Primitive mesh detail (View): move the cut`);
});

test('a slab too thin to make between two cuts close together is told of: both cuts are named', async () => {
  // The ball 200 across cut at 0 and 0.3 above it: the search finds the slab between, which meshes to nothing at Medium.
  const page = panelsPage([bigBall(), cut('Panel Cut 1', 0, { joint: 'butt' }), cut('Panel Cut 2', .3, { joint: 'butt' })], { meshed: true });
  await page.makePanels();
  assert.deepEqual(page.meshing, ['panels-0', 'panels-1', 'panels-2']);
  assert.equal(page.said.at(-1), `${madeLine} · Panel Cut 1, Panel Cut 2 cut off a piece too thin to make at this Primitive mesh detail (View): a higher one may keep it, or move the cuts`);
  // Two cuts on one plane 0.3 below the top: the one cap they cut off is a piece, not pieces.
  const stacked = panelsPage([bigBall(), cut('Panel Cut 1', 0, { joint: 'butt' }), cut('Panel Cut 2', 99.7, { joint: 'butt' }), cut('Panel Cut 3', 99.7, { joint: 'butt' })], { meshed: true });
  await stacked.makePanels();
  assert.equal(stacked.said.at(-1), `${madeLine} · Panel Cut 2, Panel Cut 3 cut off a piece too thin to make at this Primitive mesh detail (View): a higher one may keep it, or move the cuts`);
});
