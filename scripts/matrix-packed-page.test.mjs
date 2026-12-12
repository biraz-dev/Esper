import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { jobs } from './matrix-identity-kit.mjs';

// The page's own keeping of packed answers (src/matrix-preview.ts `written`, src/matrix-labels.ts): the worker's
// answer carries the labelled cells once and each arrangement packed, and the page expands only the one shown into
// the display texture's own buffer, over whatever it held. Driven here through an awkward sequence of real answers
// (another arrangement, the same one again, the same answer as new objects, another form in a grid of the same
// size, another grid size, a whole answer between packed ones), comparing the texture's bytes each time with a
// fresh expansion, and watching that it is sent to the graphics card exactly when its bytes change.
test('packed answers on the page: the texture holds exactly the arrangement shown, whatever it held before, and is sent only when it changes', { timeout: 600_000 }, async () => {
  const listeners = {};
  globalThis.window = { addEventListener(type, fn) { (listeners[type] ??= []).push(fn); }, removeEventListener() {} };
  const { createMatrixPreview } = await load('matrix-preview');
  const { NO_PINS } = await load('matrix-pins');
  const { executeMatrixJob, MATRIX_RESULT } = await load('matrix-job');
  const { expandLabels, packLabels } = await load('matrix-labels');
  const bytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
  const wasm = async () => (await WebAssembly.instantiate(bytes)).instance.exports;
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const element = () => ({ dataset: {}, style: {}, hidden: false, textContent: '', value: '', parentElement: null, setAttribute() {}, addEventListener() {}, removeEventListener() {} });
  const aborted = () => Object.assign(new Error('Superseded SDF rebuild'), { name: 'AbortError' });

  function setup() {
    let pins = NO_PINS, form = 'form1';
    const calls = [];
    const canvas = { ...element(), getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }), clientWidth: 800, clientHeight: 600, setPointerCapture() {}, releasePointerCapture() {} };
    const camera = new THREE.PerspectiveCamera(40, 800 / 600, .1, 1000);
    camera.position.set(0, 0, 120); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(); camera.updateProjectionMatrix();
    const line = element(), scene = new THREE.Scene();
    const button = () => { const b = { ...element(), attributes: {}, click() { b.onClick?.(); } };
      b.setAttribute = (name, value) => { b.attributes[name] = value; }; b.addEventListener = (type, fn) => { if (type === 'click') b.onClick = fn; }; return b; };
    const chips = Array.from({ length: 12 }, button);
    const slider = element(); slider.addEventListener = (type, fn) => { if (type === 'input') slider.onInput = fn; };
    const fewestButton = button();
    const drop = () => { const last = calls.at(-1); if (last && !last.settled) { last.settled = true; last.reject(aborted()); } };
    const preview = createMatrixPreview({
      runner: { run(job) {
        const call = { pass: job.matrix.pass };
        const promise = new Promise((resolve, reject) => { call.resolve = result => { call.settled = true; resolve([{ id: MATRIX_RESULT, matrix: result }]); }; call.reject = reject; });
        drop(); calls.push(call); return promise;
      }, abandon: drop, cancel: drop, dispose() {} },
      scene, invalidate() {}, form: () => ({ objects: [{}], settings: {} }), signature: () => form, detail: () => 'normal',
      millimetre: () => 1, units: () => 'mm', nearest: () => null, button: element(), line, covers: [],
      pins: () => pins, setPins(next) { pins = next; },
      canDrag: () => true, idle: () => true, bars: [], camera: () => camera, canvas, proposeButton: button(), slider, sliderRow: element(), sliderValue: element(), fewestButton,
      chips, chipsRow: element(), lookButton: button(), lookAlong() {}, shapeAt: () => null, place: () => null,
      mergeButton: button(), lockButton: button(), bestButton: button(), seamButton: button(), straysButton: button(), paintButton: button(), brush: { ...element(), value: '4' }, brushRow: element(),
      surfaceAt: (x, y) => new THREE.Vector3((x - 400) / 10, (300 - y) / 10, 20),
    });
    const fire = (type, x, y, more = {}) => {
      const event = { type, target: canvas, button: 0, buttons: type === 'pointerup' ? 0 : 1, pointerId: 1, pointerType: 'mouse', clientX: x, clientY: y, preventDefault() {}, stopPropagation() {}, ...more };
      for (const fn of listeners[type] ?? []) fn(event);
    };
    return { preview, calls, slider, fewestButton, fire, chips, setForm: v => { form = v; }, line };
  }

  const run = async (name, packed = true) => executeMatrixJob(await wasm(), undefined, jobs[name](), () => true, packed ? { packed: true } : {});
  const one = await run('many holes, Fine');
  const oneWhole = await run('many holes, Fine', false);
  const two = await run('two holes, Normal');
  const twoWhole = await run('two holes, Normal', false);

  // The packed answers against the whole ones, straight (not through a hash).
  const fresh = (result, arrangement) => { const into = new Uint8Array(3 * result.dims[0] * result.dims[1] * result.dims[2]).fill(7); expandLabels(result.cells, arrangement.packed, into, null); return into; };
  for (const [packedAnswer, wholeAnswer, name] of [[one, oneWhole, 'one'], [two, twoWhole, 'two']]) {
    assert.equal(packedAnswer.arrangements.length, wholeAnswer.arrangements.length);
    packedAnswer.arrangements.forEach((a, n) => {
      const w = wholeAnswer.arrangements[n], cells = w.grid.length, out = fresh(packedAnswer, a);
      assert.equal(Buffer.compare(out.subarray(0, cells), w.grid), 0, `${name} ${n} labels`);
      assert.equal(Buffer.compare(out.subarray(cells), w.edge), 0, `${name} ${n} edge`);
      // every cell that carries anything is in `cells`
      const inCells = new Uint8Array(cells); for (const at of packedAnswer.cells) inCells[at] = 1;
      for (let at = 0; at < cells; at++) if (!inCells[at]) assert(w.grid[at] === 255 && w.edge[at] === 0 && w.edge[cells + at] === 255, `${name} ${n}: cell ${at} carries something outside cells`);
    });
  }

  // A variant of answer 1 with the same grid size but other cells (another form in the same box): the labels of the
  // upper half of the grid taken away.
  function variant(result, wholeAnswer) {
    const [w, h, d] = result.dims, all = w * h * d, cells = result.cells.filter(at => (at / (w * h) | 0) < d / 2);
    const arrangements = wholeAnswer.arrangements.map((a, n) => {
      const grid = a.grid.slice(), edge = a.edge.slice();
      for (let at = 0; at < all; at++) if ((at / (w * h) | 0) >= d / 2) { grid[at] = 255; edge[at] = 0; edge[all + at] = 255; }
      const { grid: _g, edge: _e, ...rest } = result.arrangements[n];
      return { ...rest, packed: packLabels(cells, grid, edge) };
    });
    return { ...result, cells, arrangements };
  }
  const oneHalf = variant(one, oneWhole);
  const clone = structuredClone(one);

  const s = setup();
  let version = -1;
  const tex = () => s.preview.shading()?.pieces?.grid;
  const budgetFor = (result, index) => result.byBudget.findIndex((n, b) => b >= 2 && n === index);
  const failures = [];
  function expect(label, result, index, uploaded) {
    const t = tex(), data = t.image.data, want = result.arrangements[index].packed ? fresh(result, result.arrangements[index]) : null;
    const same = want ? Buffer.compare(data, want) === 0 : true;
    const shownPieces = Number(s.line.dataset.pieces);
    const okPieces = shownPieces === result.arrangements[index].pieces;
    const bumped = t.version !== version;
    const okUpload = uploaded === undefined || bumped === uploaded;
    if (!same || !okPieces || !okUpload) failures.push(`${label}: buffer ${same ? 'matches' : 'differs'}, pieces shown ${shownPieces} of ${result.arrangements[index].pieces}, texture version ${version} to ${t.version}${uploaded === undefined ? '' : ` (an upload ${uploaded ? 'expected' : 'not expected'})`}`);
    version = t.version;
  }
  const slide = (result, index) => { const b = budgetFor(result, index); assert(b >= 2, `no budget shows arrangement ${index}`); s.slider.value = String(b); s.slider.onInput(); };
  const answer = async result => { s.calls.at(-1).resolve(result); await sleep(5); };

  s.preview.setEnabled(true); s.preview.observe(); await sleep(5);
  await answer(one);                                   // the rough call, answered with answer 1
  const last = one.arrangements.length - 1, third = Math.min(3, last);
  slide(one, 0); expect('answer 1, arrangement 0', one, 0);
  slide(one, third); expect(`answer 1, arrangement ${third} over 0`, one, third, true);
  slide(one, third); expect(`answer 1, arrangement ${third} again (slider)`, one, third, false);
  // the fine call answered with the very same object: nothing to copy or send
  await answer(one); expect(`answer 1 again, same object, arrangement ${third}`, one, third, false);
  // pointer moves and a Ctrl+click read labels: nothing should be written or sent
  for (let n = 0; n < 5; n++) s.fire('pointermove', 380 + n * 9, 300);
  expect('after pointer moves', one, third, false);
  // a clone (as a new answer of the same form from the worker): must be written afresh and sent
  s.setForm('form1b'); s.preview.observe(); await sleep(320); await answer(clone);
  expect(`a clone of answer 1 (new objects), arrangement ${third}`, clone, third, true);
  slide(clone, 1); expect('clone, arrangement 1', clone, 1, true);
  await answer(clone);
  // another form in the same grid (same size, other cells)
  s.setForm('form1c'); s.preview.observe(); await sleep(320); await answer(oneHalf);
  expect('same grid size, other cells, arrangement 1', oneHalf, 1, true);
  slide(oneHalf, last); expect(`same grid size, other cells, arrangement ${last}`, oneHalf, last, true);
  await answer(oneHalf);
  // back to the full one, straight from the half one
  s.setForm('form1d'); s.preview.observe(); await sleep(320); await answer(one);
  expect(`answer 1 after the half one, arrangement ${last}`, one, last, true);
  await answer(one);
  // answer 2: another form, another grid size, Normal
  s.setForm('form2'); s.preview.observe(); await sleep(320); await answer(two);
  slide(two, 1); expect('answer 2 (Normal, other form), arrangement 1', two, 1, true);
  await answer(two);
  // back to answer 1's arrangement 0
  s.setForm('form1'); s.preview.observe(); await sleep(320); await answer(one);
  slide(one, 0); expect('back to answer 1, arrangement 0', one, 0, true);
  await answer(one);
  // a whole (unpacked) answer of the same size between two packed ones
  s.setForm('form3'); s.preview.observe(); await sleep(320); await answer(oneWhole);
  { const t = tex(), a = oneWhole.arrangements[oneWhole.byBudget[budgetFor(one, 0)]], cells = a.grid.length;
    const ok = Buffer.compare(t.image.data.subarray(0, cells), a.grid) === 0 && Buffer.compare(t.image.data.subarray(cells), a.edge) === 0;
    if (!ok) failures.push('a whole answer after a packed one'); version = t.version; }
  await answer(oneWhole);
  s.setForm('form4'); s.preview.observe(); await sleep(320); await answer(one);
  expect('packed again after a whole one, arrangement 0', one, 0, true);
  slide(one, 2 <= last ? 2 : last); expect('then arrangement 2', one, 2 <= last ? 2 : last, true);
  // Fewest
  s.fewestButton.click(); expect('Fewest', one, one.byBudget[one.fewest ?? 12]);
  assert.deepEqual(failures, []);
});
