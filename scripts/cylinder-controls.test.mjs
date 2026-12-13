import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';
import { installPage } from './page-stand-in.mjs';

// A mesh Cylinder's fields (src/cylinder-controls.ts: old projects still open
// with them) on a stand-in page, made expression fields as the page makes
// them (number-input.ts): what the cylinder is told as they are typed in,
// stepped with the arrow keys and left.

// Each field's min, max and step, as the page has them (index.html.in).
const FIELDS = {
  'top-radius': ['0', '100', '0.01'], 'bottom-radius': ['0', '100', '0.01'], height: ['0.01', '100', '0.01'], facets: ['3', '128', '1'],
  'top-bevel': ['0', '100', '0.01'], 'bottom-bevel': ['0', '100', '0.01'], sweep: ['1', '360', '1'],
};

/** An event at a field as the browser sends it: its capture listeners first (number-input's change), then the rest in the order they were added (the panel's own first). */
function dispatch(input, type, event = {}) {
  const sent = { type, target: input, preventDefault() {}, ...event };
  const capture = type === 'change';
  if (capture) for (const listener of input.listeners[type] ?? []) listener(sent);
  input[`on${type}`]?.(sent);
  if (!capture) for (const listener of input.listeners[type] ?? []) listener(sent);
}

async function panel(start = {}) {
  const page = installPage();
  // (The panel ends an edit when the window loses the focus.)
  window.addEventListener = () => {};
  const { createCylinderControls } = await load('cylinder-controls'), { upgradeNumberInput } = await load('number-input'), { DEFAULT_CYLINDER } = await load('cylinder');
  // (Typed in since focus or the last change: the browser sends a change as the field is left.)
  const typed = new Set();
  for (const [id, [min, max, step]] of Object.entries(FIELDS)) {
    const input = page.$(`#cylinder-${id}`);
    Object.assign(input, { id: `cylinder-${id}`, type: 'number', min, max, step, validationMessage: '' });
    input.setCustomValidity = message => { input.validationMessage = message; }; input.reportValidity = () => {};
    input.dispatchEvent = event => dispatch(input, event.type);
    input.blur = () => {
      page.document.activeElement = null;
      if (typed.delete(input)) dispatch(input, 'change');
      dispatch(input, 'blur');
    };
  }
  let params = { ...DEFAULT_CYLINDER, ...start };
  const changes = [], edits = { started: 0, ended: 0 };
  const controls = createCylinderControls({
    onStart: () => { edits.started++; },
    // (As main.ts does: the cylinder changed, and shown again by the panel.)
    onChange: patch => { changes.push(patch); params = { ...params, ...patch }; controls.sync(params); },
    onEnd: () => { edits.ended++; }, isBusy: () => false,
  });
  // (The page makes its number fields expression fields after the panels have their handlers: main.ts.)
  for (const id of Object.keys(FIELDS)) upgradeNumberInput(page.$(`#cylinder-${id}`), () => 'mm');
  controls.sync(params);
  const field = id => page.$(`#cylinder-${id}`);
  const focus = input => { page.document.activeElement = input; dispatch(input, 'focus'); };
  /** Typed a key at a time: each an input event. */
  const type = (input, text) => { for (let i = 1; i <= text.length; i++) { input.value = text.slice(0, i); typed.add(input); dispatch(input, 'input'); } };
  const key = (input, key, shiftKey = false) => dispatch(input, 'keydown', { key, shiftKey });
  return { page, field, focus, type, key, changes, edits, params: () => params };
}

test('the arrow keys in a Cylinder\'s field change the cylinder, and leaving the field keeps the number stepped to', async () => {
  const { page, field, focus, key, changes, edits, params } = await panel();
  try {
    const top = field('top-radius');
    // (In millimetres: a step of 1 mm, ten with Shift.)
    assert.equal(top.value, '20');
    focus(top); key(top, 'ArrowUp');
    assert.equal(top.value, '21');
    assert.deepEqual(changes.at(-1), { topRadius: 21 }, 'the cylinder follows the step');
    // Ten steps with Shift.
    key(top, 'ArrowDown', true);
    assert.equal(top.value, '11'); assert.equal(params().topRadius, 11);
    // Tab or Enter: the field is left.
    key(top, 'Enter');
    assert.equal(top.value, '11', 'the stepped number stays');
    assert.equal(params().topRadius, 11);
    assert.deepEqual(edits, { started: 1, ended: 1 }, 'one edit, for undo');
    // Side facets are whole.
    const facets = field('facets');
    focus(facets); key(facets, 'ArrowUp'); facets.blur();
    assert.equal(params().facets, 49); assert.equal(facets.value, '49');
  } finally { page.remove(); }
});

test('a sum or a unit typed in a Cylinder\'s field is the number the cylinder takes, not the part typed on the way', async () => {
  const { page, field, focus, type, key, params } = await panel();
  try {
    const height = field('height');
    focus(height); type(height, '0.5*2'); key(height, 'Enter');
    assert.equal(height.value, '1');
    assert.equal(params().height, 1, 'not the 0.5 typed on the way');
    const sweep = field('sweep');
    focus(sweep); type(sweep, '1/4 turn'); sweep.blur();
    assert.equal(sweep.value, '90'); assert.equal(params().sweep, 90);
  } finally { page.remove(); }
});

test('a plain number typed in a Cylinder\'s field is taken as before, and an entry the field refuses leaves the cylinder exactly as it was', async () => {
  const { page, field, focus, type, key, changes, edits, params } = await panel({ bottomRadius: 0.123456 });
  try {
    const top = field('top-radius');
    focus(top); type(top, '0.25');
    // (Each key as it is typed: "0", "0." and "0.25"; "0.2" too.)
    assert.deepEqual(changes.map(change => change.topRadius), [0, 0, 0.2, 0.25]);
    key(top, 'Enter');
    assert.equal(top.value, '0.25'); assert.equal(params().topRadius, 0.25);
    assert.deepEqual(edits, { started: 1, ended: 1 });
    // A word the field cannot read: refused, and the cylinder's own radius kept, not the rounded one the field shows.
    const bottom = field('bottom-radius');
    assert.equal(bottom.value, '0.1235');
    const before = changes.length;
    focus(bottom); type(bottom, 'abc'); bottom.blur();
    assert.equal(changes.length, before, 'nothing applied');
    assert.equal(params().bottomRadius, 0.123456);
    assert.equal(bottom.value, '0.1235');
  } finally { page.remove(); }
});
