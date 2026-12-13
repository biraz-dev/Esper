import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

const { measureMeshes, describe, firedGrams, STANDARD_104, createHUD } = await load('hud');

test('the display measures placed geometry: a scaled, mirrored box and an indexed one', () => {
  const box = new THREE.Mesh(new THREE.BoxGeometry(2, 3, 4)); // indexed, separate attributes
  box.scale.set(-1, 1, 2); box.position.set(5, 0, 0); box.updateMatrixWorld(true);
  const soup = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1).toNonIndexed());
  const result = measureMeshes([box, soup]);
  assert.equal(result.objects, 2);
  assert(Math.abs(result.volume - (2 * 3 * 8 + 1)) < 1e-6, String(result.volume));
  assert(Math.abs(result.area - (2 * (2 * 3 + 2 * 8 + 3 * 8) + 6)) < 1e-6, String(result.area));
  assert.deepEqual(result.min.map(v => +v.toFixed(6)), [-.5, -1.5, -4]);
  assert.deepEqual(result.max.map(v => +v.toFixed(6)), [6, 1.5, 4]);
});

test('fired weight follows clay density and wet-size shrinkage, from millimetres', () => {
  // 1000 cm³ of the fired piece at 2.0 g/cm³.
  assert.equal(firedGrams(1000, STANDARD_104, 'fired'), 2000);
  // Modelled at wet size: 7% linear shrinkage.
  assert(Math.abs(firedGrams(1000, STANDARD_104, 'wet') - 1000 * .93 ** 3 * 2) < 1e-9);
  const measure = { objects: 1, volume: 1000, area: 600, min: [0, 0, 0], max: [10, 10, 10] };
  const lines = Object.fromEntries(describe(measure, STANDARD_104, 'fired'));
  // 1000 mm³ = 1 cm³ = 2 g.
  assert.equal(lines.Size, '10 × 10 × 10 mm');
  assert.match(lines.Volume, /1 cm³/); assert.equal(lines['Fired weight'], '2 g if solid');
  // 1,000,000 mm³ = 1000 cm³ = 2 kg.
  assert.match(Object.fromEntries(describe({ ...measure, volume: 1e6 }, STANDARD_104, 'fired'))['Fired weight'], /^2 kg/);
});

test('figures that round to nothing read 0, never "-0", and a weight that rounds up to the next unit is said in it', () => {
  const lines = measure => Object.fromEntries(describe({ objects: 1, area: 6, min: [0, 0, 0], max: [1, 1, 1], ...measure }, STANDARD_104, 'fired'));
  // An open surface through the origin sums to a hair under nothing.
  const flat = lines({ volume: -1e-17 });
  assert.equal(flat.Volume, '0 mm³ · 0 cm³'); assert.equal(flat['Fired weight'], '0 g if solid');
  // 499.98 cm³ (499,980 mm³) at 2.0 g/cm³ is 999.96 g: the figure reads 1,000, so it is 1 kg.
  assert.equal(lines({ volume: 499980 })['Fired weight'], '1 kg if solid');
  // Away from that edge, as before.
  assert.equal(lines({ volume: 499000 })['Fired weight'], '998 g if solid');
});

// A stand-in for the few parts of a page the readout uses.
function element(tag) {
  return { tagName: tag, children: [], attributes: {}, hidden: false, textContent: '',
    setAttribute(name, value) { this.attributes[name] = String(value); },
    append(...nodes) { this.children.push(...nodes); }, replaceChildren(...nodes) { this.children = nodes; }, remove() {} };
}
const wait = ms => new Promise(done => setTimeout(done, ms));

// Each frame asks the readout first (main.ts), before it does what changes
// what Stats says (the groups drawn, Matrix's look at each pixel): a reading
// taken then must not be the last one when no frame follows, as at rest.
test('Stats → Performance is read after the frame that changed it, at most every half second, though no frame follows', async () => {
  const previous = { document: globalThis.document, Option: globalThis.Option };
  globalThis.document = { createElement: element };
  globalThis.Option = class { constructor(text, value) { this.text = text; this.value = value; } };
  const viewport = element('div'), button = element('button');
  let display = 'waiting';
  const hud = createHUD({ viewport, button, models: () => [], timings: () => [['Display', display]] });
  try {
    const said = () => viewport.children[0].children.find(child => child.id === 'hud-performance').children.map(item => item.textContent);
    if (!hud.visible) button.onclick();
    assert.deepEqual(said(), ['Display', 'waiting'], 'read as it is shown');
    await wait(600);
    // A frame at rest, its half second up: it asks, then changes the line; nothing is drawn after it.
    hud.update(); display = 'ready';
    await wait(1000);
    assert.deepEqual(said(), ['Display', 'ready'], 'the frame\'s own change, read after it');
    // Frames close together: read again only when the half second is up, after the last of them.
    hud.update(); display = 'again';
    await wait(50);
    assert.deepEqual(said(), ['Display', 'again']);
    hud.update(); display = 'soon';
    await wait(50);
    assert.deepEqual(said(), ['Display', 'again'], 'not read again within the half second');
    await wait(600);
    assert.deepEqual(said(), ['Display', 'soon'], 'read when it is up');
  } finally {
    hud.dispose();
    Object.assign(globalThis, previous);
  }
});
