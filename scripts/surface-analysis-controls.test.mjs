import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';
import { installPage } from './page-stand-in.mjs';

// Draft Analysis's controls (src/surface-analysis-controls.ts) on a stand-in
// page, with their number fields made expression fields as the page makes
// them (number-input.ts): what Analysis is told as the fields are typed in.

async function controls() {
  const page = installPage();
  page.document.createTextNode = text => text;
  const createElement = page.document.createElement;
  page.document.createElement = tag => Object.assign(createElement(tag), { style: {} });
  for (const id of ['mode', 'direction', 'angle', 'x', 'y', 'z']) {
    const element = page.$(`#analysis-${id}`);
    element.dispatchEvent = event => element[`on${event.type}`]?.(event);
  }
  page.$('#analysis-legend').replaceChildren = () => {};
  page.$('#analysis-mode').value = 'draft'; page.$('#analysis-direction').value = 'z';
  page.$('#analysis-x').value = '0'; page.$('#analysis-y').value = '0'; page.$('#analysis-z').value = '1';
  const told = { threshold: [], direction: [] };
  const analysis = { enabled: false, setEnabled() {}, setMode() {}, setThreshold: degrees => told.threshold.push(degrees), setDirection: direction => told.direction.push(direction.toArray()) };
  const { createSurfaceAnalysisControls } = await load('surface-analysis-controls'), { upgradeNumberInput } = await load('number-input');
  createSurfaceAnalysisControls(analysis);
  for (const id of ['angle', 'x', 'y', 'z']) {
    const input = page.$(`#analysis-${id}`);
    input.id = `analysis-${id}`; input.type = 'number'; input.validationMessage = '';
    input.setCustomValidity = message => { input.validationMessage = message; }; input.reportValidity = () => {};
    upgradeNumberInput(input, () => 'mm');
  }
  /** Typed into a field a key at a time, then left (Enter or Tab): each key an input event, then the change,
   * which reaches the expression field's own listener first (it listens in the capture phase). */
  const type = (id, text) => {
    const input = page.$(`#analysis-${id}`);
    input.send('focus');
    for (let i = 1; i <= text.length; i++) { input.value = text.slice(0, i); input.send('input'); input.oninput?.(); }
    input.send('change'); input.onchange?.();
    return input;
  };
  return { page, told, type };
}

test('an angle typed as a sum or with a unit is the draft angle Analysis takes', async () => {
  const { page, told, type } = await controls();
  try {
    // A plain number, as before.
    assert.equal(type('angle', '5').value, '5');
    assert.equal(told.threshold.at(-1), 5);
    // "90 / 4" shows 22.5 in the field: Analysis colours by 22.5 as well.
    assert.equal(type('angle', '90/4').value, '22.5');
    assert.equal(told.threshold.at(-1), 22.5);
    // One radian.
    assert.equal(type('angle', '1 rad').value, '57.29578');
    assert.ok(Math.abs(told.threshold.at(-1) - 180 / Math.PI) < 1e-4);
    assert.equal(page.$('#analysis-hint').dataset.invalid, 'false');
    // Out of range is still refused, and the last good angle shown again.
    assert.equal(type('angle', '-5').value, '57.29578');
    assert.ok(Math.abs(told.threshold.at(-1) - 180 / Math.PI) < 1e-4);
  } finally { page.remove(); }
});

test('the Up arrow steps the angle, and Analysis follows it', async () => {
  const { page, told, type } = await controls();
  try {
    // (The step sends the field a change and no input.)
    const angle = page.$('#analysis-angle');
    angle.dispatchEvent = event => { for (const listener of angle.listeners[event.type] ?? []) listener(event); angle[`on${event.type}`]?.(event); };
    type('angle', '5'); angle.send('keydown', { key: 'ArrowUp', shiftKey: false });
    assert.equal(angle.value, '6'); assert.equal(told.threshold.at(-1), 6);
  } finally { page.remove(); }
});

test('a custom direction component typed as a sum is the direction Analysis takes', async () => {
  const { page, told, type } = await controls();
  try {
    page.$('#analysis-direction').value = 'custom'; page.$('#analysis-direction').onchange();
    type('x', '1');
    // y = 1/2, shown as 0.5: the pull is (1, 0.5, 1) made unit length, not (1, 1, 1).
    assert.equal(type('y', '1/2').value, '0.5');
    const [x, y, z] = told.direction.at(-1), length = Math.hypot(1, 0.5, 1);
    assert.ok(Math.abs(x - 1 / length) < 1e-9 && Math.abs(y - 0.5 / length) < 1e-9 && Math.abs(z - 1 / length) < 1e-9, String(told.direction.at(-1)));
    assert.equal(page.$('#analysis-hint').dataset.invalid, 'false');
  } finally { page.remove(); }
});
