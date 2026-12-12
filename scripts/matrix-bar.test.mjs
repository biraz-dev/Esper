import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

// Matrix's bar on the view (src/matrix-bar.ts), without a browser: a page of just the things the bar asks for.
// Here its Detail choice: shown as remembered, kept in this browser, and the check asked for again on a change.
// (The bar in the real app is in scripts/browser/matrix.spec.mjs.)
const element = tag => {
  const e = { tag, children: [], attributes: {}, dataset: {}, style: {}, hidden: false, disabled: false, textContent: '', title: '', value: '',
    append(...nodes) { e.children.push(...nodes); }, setAttribute(name, value) { e.attributes[name] = String(value); }, getAttribute: name => e.attributes[name] ?? null,
    addEventListener() {}, click() { e.onclick?.(); } };
  return e;
};
/** A page with Matrix on, and what this browser has kept (`kept`: a Map, or null for a browser that keeps nothing). */
function page(kept) {
  const toggle = element('button'); toggle.setAttribute('aria-pressed', 'true');
  const paint = element('button'), context = element('div');
  globalThis.document = { querySelector: selector => selector === '#matrix-toggle' ? toggle : selector === '#matrix-paint' ? paint : null, createElement: element };
  globalThis.MutationObserver = class { observe() {} };
  globalThis.localStorage = kept
    ? { getItem: key => kept.get(key) ?? null, setItem: (key, value) => { kept.set(key, String(value)); } }
    : { getItem() { throw new Error('no storage'); }, setItem() { throw new Error('no storage'); } };
  return context;
}
const { installMatrixBar, matrixCheck } = await load('matrix-bar');
/** The bar's Detail choice in a page: its label and the select in it. */
const detailOf = context => {
  const label = context.children[0].children.find(child => child.children?.some(node => node.id === 'matrix-detail'));
  return { label, select: label.children.find(node => node.id === 'matrix-detail') };
};

test('Detail on the Matrix bar: Normal unless this browser kept Fine; a change is kept, and the form is checked again', () => {
  const kept = new Map(), context = page(kept), asked = [];
  installMatrixBar(context, () => asked.push('focus'), () => asked.push('redraw'), () => asked.push('recheck'));
  const bar = context.children[0], { label, select } = detailOf(context);
  assert.equal(bar.id, 'matrix-bar'); assert.equal(bar.hidden, false);
  // Labelled "Detail", with Normal and Fine to choose from; Normal to start with, and nothing asked yet.
  assert.equal(label.children[0], 'Detail ');
  assert.deepEqual(select.children.map(option => [option.value, option.textContent]), [['normal', 'Normal'], ['fine', 'Fine']]);
  assert.equal(select.value, 'normal'); assert.equal(matrixCheck.detail, 'normal');
  assert.deepEqual(asked, []);
  // Fine chosen: the check is asked for again (before the view is drawn again), and the choice is kept.
  select.value = 'fine'; select.onchange();
  assert.equal(matrixCheck.detail, 'fine');
  assert.equal(kept.get('esper-matrix-detail'), 'fine');
  assert.deepEqual(asked, ['recheck', 'redraw', 'focus']);
  // The page opened again: Fine, as it was left.
  const again = page(kept);
  matrixCheck.detail = 'normal';
  installMatrixBar(again, () => {}, () => {});
  assert.equal(detailOf(again).select.value, 'fine'); assert.equal(matrixCheck.detail, 'fine');
  // Back to Normal, kept too.
  detailOf(again).select.value = 'normal'; detailOf(again).select.onchange();
  assert.equal(matrixCheck.detail, 'normal'); assert.equal(kept.get('esper-matrix-detail'), 'normal');
});

test('Detail is Normal where the browser has kept something else, or keeps nothing at all; choosing still works there', () => {
  const odd = page(new Map([['esper-matrix-detail', 'finest']]));
  matrixCheck.detail = 'fine';
  installMatrixBar(odd, () => {}, () => {});
  assert.equal(detailOf(odd).select.value, 'normal'); assert.equal(matrixCheck.detail, 'normal');
  const none = page(null);
  let asked = 0;
  installMatrixBar(none, () => {}, () => {}, () => { asked++; });
  assert.equal(detailOf(none).select.value, 'normal');
  detailOf(none).select.value = 'fine'; detailOf(none).select.onchange();
  assert.equal(matrixCheck.detail, 'fine'); assert.equal(asked, 1);
  matrixCheck.detail = 'normal';
});

test('Seams on the Matrix bar: unticked to begin with; a tick is kept in this browser, and the preview is told', () => {
  const seamsOf = context => { const label = context.children[0].children.find(child => child.children?.some(node => node.id === 'matrix-seams')); return { label, tick: label.children.find(node => node.id === 'matrix-seams') }; };
  const kept = new Map(), context = page(kept), asked = [];
  installMatrixBar(context, () => asked.push('focus'), () => asked.push('redraw'), () => asked.push('recheck'), () => asked.push('seams'));
  const { label, tick } = seamsOf(context);
  // A tick box labelled "Seams", after the bar's other choices; off, and nothing asked.
  assert.equal(tick.type, 'checkbox'); assert.equal(label.children[1], 'Seams');
  // (After it, the joggle's sizes: put away until the tick is on.)
  const sizes = context.children[0].children.at(-1);
  assert.equal(context.children[0].children.at(-2), label); assert.equal(sizes.id, 'matrix-joggle'); assert.equal(sizes.hidden, true);
  assert.equal(tick.checked, false); assert.equal(matrixCheck.seams, false);
  assert.deepEqual(asked, []);
  // Ticked: the preview is told (before the view is drawn again), and the choice is kept. Detail's check is not asked again.
  tick.checked = true; tick.onchange();
  assert.equal(matrixCheck.seams, true); assert.equal(kept.get('esper-matrix-seams'), '1');
  assert.deepEqual(asked, ['seams', 'redraw', 'focus']);
  assert.equal(sizes.hidden, false);
  // The page opened again: ticked, as it was left. Unticked: kept too.
  const again = page(kept);
  matrixCheck.seams = false;
  installMatrixBar(again, () => {}, () => {});
  assert.equal(seamsOf(again).tick.checked, true); assert.equal(matrixCheck.seams, true);
  seamsOf(again).tick.checked = false; seamsOf(again).tick.onchange();
  assert.equal(matrixCheck.seams, false); assert.equal(kept.get('esper-matrix-seams'), '0');
  // A browser that keeps nothing, or has kept something else: off, and ticking still works.
  const none = page(null);
  installMatrixBar(none, () => {}, () => {});
  assert.equal(seamsOf(none).tick.checked, false);
  seamsOf(none).tick.checked = true; seamsOf(none).tick.onchange();
  assert.equal(matrixCheck.seams, true);
  const odd = page(new Map([['esper-matrix-seams', 'yes']]));
  installMatrixBar(odd, () => {}, () => {});
  assert.equal(seamsOf(odd).tick.checked, false); assert.equal(matrixCheck.seams, false);
});

test('the joggle\'s sizes beside the Seams tick: the guessed sizes to begin with, in millimetres; a change is kept in this browser and the preview told; what is no size is put back', () => {
  const sizesOf = context => { const group = context.children[0].children.find(child => child.id === 'matrix-joggle'); return Object.fromEntries(['land', 'pitch', 'height', 'relief'].map(key => [key, group.children.map(child => child.children?.find(node => node.id === `matrix-joggle-${key}`)).find(Boolean)])); };
  const kept = new Map(), context = page(kept), asked = [];
  matrixCheck.joggle = { land: 4, pitch: 30, height: 3, relief: .2 };
  installMatrixBar(context, () => asked.push('focus'), () => asked.push('redraw'), () => asked.push('recheck'), () => asked.push('seams'), () => asked.push('joggle'));
  const fields = sizesOf(context);
  assert.deepEqual(Object.values(fields).map(field => [field.type, field.value]), [['number', '4'], ['number', '30'], ['number', '3'], ['number', '0.2']]);
  assert.deepEqual(matrixCheck.joggle, { land: 4, pitch: 30, height: 3, relief: .2 });
  // (Each says in its hover text what it is, in plain words.)
  const group = context.children[0].children.find(child => child.id === 'matrix-joggle');
  assert.deepEqual(group.children.slice(0, 4).map(holder => holder.children[0]), ['Land', 'Waves every', 'high', 'Relief']); assert.equal(group.children.at(-1), 'mm');
  for (const holder of group.children.slice(0, 4)) assert.match(holder.title, /millimetres/);
  // A change: taken, kept with the others, and the preview told before the view is drawn again. No check is asked.
  fields.pitch.value = '45'; fields.pitch.onchange();
  assert.deepEqual(matrixCheck.joggle, { land: 4, pitch: 45, height: 3, relief: .2 });
  assert.deepEqual(JSON.parse(kept.get('esper-matrix-joggle')), { land: 4, pitch: 45, height: 3, relief: .2 });
  assert.deepEqual(asked, ['joggle', 'redraw']);
  fields.height.value = '0'; fields.height.onchange();
  assert.equal(matrixCheck.joggle.height, 0);
  // No number, or one out of range: put back, nothing told.
  const before = asked.length;
  for (const [key, value] of [['pitch', ''], ['pitch', '5'], ['pitch', 'wide'], ['land', '-1'], ['height', '11'], ['relief', '3']]) { fields[key].value = value; fields[key].onchange(); }
  assert.equal(asked.length, before);
  assert.deepEqual(Object.values(sizesOf(context)).map(field => field.value), ['4', '45', '0', '0.2']);
  // The page opened again: as they were left. Kept sizes that are no sizes: the guesses for those.
  matrixCheck.joggle = { land: 4, pitch: 30, height: 3, relief: .2 };
  const again = page(kept);
  installMatrixBar(again, () => {}, () => {});
  assert.deepEqual(matrixCheck.joggle, { land: 4, pitch: 45, height: 0, relief: .2 });
  assert.deepEqual(Object.values(sizesOf(again)).map(field => field.value), ['4', '45', '0', '0.2']);
  matrixCheck.joggle = { land: 4, pitch: 30, height: 3, relief: .2 };
  const odd = page(new Map([['esper-matrix-joggle', '{"land":"wide","pitch":4,"height":2,"relief":null}']]));
  installMatrixBar(odd, () => {}, () => {});
  assert.deepEqual(matrixCheck.joggle, { land: 4, pitch: 30, height: 2, relief: .2 });
  matrixCheck.joggle = { land: 4, pitch: 30, height: 3, relief: .2 };
  for (const broken of [new Map([['esper-matrix-joggle', 'not json']]), new Map([['esper-matrix-joggle', 'null']]), null]) {
    installMatrixBar(page(broken), () => {}, () => {});
    assert.deepEqual(matrixCheck.joggle, { land: 4, pitch: 30, height: 3, relief: .2 });
  }
  matrixCheck.seams = false;
});

test('Explode on the Matrix bar: a slider that rests at nothing each time the page is opened, is not kept, and tells the preview when it is moved', () => {
  const kept = new Map(), context = page(kept), asked = [];
  matrixCheck.explode = .7;
  installMatrixBar(context, () => asked.push('focus'), () => asked.push('redraw'), () => asked.push('recheck'), () => asked.push('seams'), () => asked.push('joggle'), () => asked.push('explode'));
  const label = context.children[0].children.find(child => child.children?.some(node => node.id === 'matrix-explode')), slider = label.children.find(node => node.id === 'matrix-explode');
  assert.equal(label.children[0], 'Explode ');
  assert.deepEqual([slider.type, slider.min, slider.max, slider.value], ['range', '0', '100', '0']);
  assert.equal(slider.attributes['aria-label'], 'Matrix exploded view');
  // At rest whatever was there before, and nothing asked.
  assert.equal(matrixCheck.explode, 0); assert.deepEqual(asked, []);
  // Moved: the preview is told before the view is drawn again; from 0 to 1.
  slider.valueAsNumber = 40; slider.oninput();
  assert.equal(matrixCheck.explode, .4); assert.deepEqual(asked, ['explode', 'redraw']);
  slider.valueAsNumber = 100; slider.oninput();
  assert.equal(matrixCheck.explode, 1);
  // (No number: at rest.)
  slider.valueAsNumber = NaN; slider.oninput();
  assert.equal(matrixCheck.explode, 0);
  // Nothing of it is kept in this browser: the page opened again rests at nothing.
  assert.equal([...kept.keys()].some(key => /explode/.test(key)), false);
  slider.valueAsNumber = 60; slider.oninput();
  const again = page(kept);
  installMatrixBar(again, () => {}, () => {});
  assert.equal(matrixCheck.explode, 0);
  assert.equal(again.children[0].children.flatMap(child => child.children ?? []).find(node => node.id === 'matrix-explode').value, '0');
});

test('Wall on the Matrix bar: a tick beside Explode that starts off each time the page is opened, is not kept, and tells the preview when it is changed', () => {
  const kept = new Map(), context = page(kept), asked = [];
  matrixCheck.wall = true;
  installMatrixBar(context, () => asked.push('focus'), () => asked.push('redraw'), () => {}, () => {}, () => {}, () => {}, () => asked.push('wall'));
  const children = context.children[0].children, label = children.find(child => child.children?.some(node => node.id === 'matrix-wall')), tick = label.children.find(node => node.id === 'matrix-wall');
  assert.equal(label.children[1], 'Wall');
  // (Just after the Explode slider.)
  assert.equal(children.indexOf(label) - 1, children.findIndex(child => child.children?.some(node => node.id === 'matrix-explode')));
  assert.equal(tick.type, 'checkbox'); assert.equal(tick.checked, false); assert.equal(matrixCheck.wall, false); assert.deepEqual(asked, []);
  tick.checked = true; tick.onchange();
  assert.equal(matrixCheck.wall, true); assert.deepEqual(asked, ['wall', 'redraw', 'focus']);
  assert.equal([...kept.keys()].some(key => /wall/.test(key)), false);
  installMatrixBar(page(kept), () => {}, () => {});
  assert.equal(matrixCheck.wall, false);
});

test('the buttons\' sizes beside the Wall tick: put away until it is ticked; 20 across and 5 deep to begin with, in millimetres; a change is kept in this browser and the preview told; what is no size is put back', () => {
  const kept = new Map(), context = page(kept), asked = [];
  matrixCheck.wall = false; matrixCheck.buttons = { across: 20, deep: 5 };
  installMatrixBar(context, () => asked.push('focus'), () => asked.push('redraw'), () => {}, () => {}, () => {}, () => {}, () => asked.push('wall'), () => asked.push('buttons'));
  const children = context.children[0].children, sizes = children.find(child => child.id === 'matrix-buttons'), wall = children.find(child => child.children?.some(node => node.id === 'matrix-wall'));
  // (Just after the Wall tick, and hidden while it is off.)
  assert.equal(children.indexOf(sizes) - 1, children.indexOf(wall)); assert.equal(sizes.hidden, true);
  const input = key => sizes.children.map(child => child.children?.find(node => node.id === `matrix-button-${key}`)).find(Boolean);
  assert.equal(input('across').value, '20'); assert.equal(input('deep').value, '5'); assert.equal(sizes.children.at(-1), 'mm');
  const tick = wall.children.find(node => node.id === 'matrix-wall');
  tick.checked = true; tick.onchange();
  assert.equal(sizes.hidden, false);
  asked.length = 0;
  input('across').value = '30'; input('across').onchange();
  assert.deepEqual(matrixCheck.buttons, { across: 30, deep: 5 }); assert.deepEqual(JSON.parse(kept.get('esper-matrix-buttons')), { across: 30, deep: 5 });
  assert.deepEqual(asked, ['buttons', 'redraw']);
  // No size, or out of range: put back, nothing asked.
  input('deep').value = '40'; input('deep').onchange();
  assert.equal(input('deep').value, '5'); assert.equal(matrixCheck.buttons.deep, 5); assert.deepEqual(asked, ['buttons', 'redraw']);
  // The page opened again: as kept; a browser that kept something that is no size, the size to begin with there.
  matrixCheck.buttons = { across: 20, deep: 5 };
  installMatrixBar(page(kept), () => {}, () => {});
  assert.deepEqual(matrixCheck.buttons, { across: 30, deep: 5 });
  matrixCheck.buttons = { across: 20, deep: 5 };
  installMatrixBar(page(new Map([['esper-matrix-buttons', '{"across":"wide","deep":2}']])), () => {}, () => {});
  assert.deepEqual(matrixCheck.buttons, { across: 20, deep: 2 });
  // The depth shown is the depth made: never over a quarter of the width.
  matrixCheck.buttons = { across: 20, deep: 5 };
  const narrow = page(new Map());
  installMatrixBar(narrow, () => {}, () => {});
  const boxes = narrow.children[0].children.find(child => child.id === 'matrix-buttons'), box = key => boxes.children.map(child => child.children?.find(node => node.id === `matrix-button-${key}`)).find(Boolean);
  box('across').value = '12'; box('across').onchange();
  assert.deepEqual(matrixCheck.buttons, { across: 12, deep: 3 }); assert.equal(box('deep').value, '3');
  box('deep').value = '8'; box('deep').onchange();
  assert.deepEqual(matrixCheck.buttons, { across: 12, deep: 3 }); assert.equal(box('deep').value, '3');
  matrixCheck.buttons = { across: 20, deep: 5 }; matrixCheck.wall = false;
});

test('Mother on the Matrix bar: a tick after the buttons\' sizes, shown only while Wall is ticked, off each time the page is opened and not kept; a change tells the preview as Wall\'s does', () => {
  const kept = new Map(), context = page(kept), asked = [];
  matrixCheck.wall = false; matrixCheck.mother = true;
  installMatrixBar(context, () => asked.push('focus'), () => asked.push('redraw'), () => {}, () => {}, () => {}, () => {}, () => asked.push('wall'), () => asked.push('buttons'));
  const children = context.children[0].children, label = children.find(child => child.children?.some(node => node.id === 'matrix-mother'));
  const tick = label.children.find(node => node.id === 'matrix-mother'), wall = children.find(child => child.children?.some(node => node.id === 'matrix-wall')).children.find(node => node.id === 'matrix-wall');
  assert.equal(label.children[1], 'Mother');
  // (Just after the buttons' sizes, which are just after the Wall tick.)
  assert.equal(children.indexOf(label) - 1, children.findIndex(child => child.id === 'matrix-buttons'));
  assert.equal(tick.type, 'checkbox'); assert.equal(tick.checked, false); assert.equal(matrixCheck.mother, false);
  assert.equal(label.hidden, true);
  wall.checked = true; wall.onchange();
  assert.equal(label.hidden, false);
  asked.length = 0;
  tick.checked = true; tick.onchange();
  assert.equal(matrixCheck.mother, true); assert.deepEqual(asked, ['wall', 'redraw', 'focus']);
  // Wall unticked: Mother is put away and unticked with it, so it asks for nothing while Wall is off.
  wall.checked = false; wall.onchange();
  assert.equal(label.hidden, true); assert.equal(tick.checked, false); assert.equal(matrixCheck.mother, false);
  assert.equal([...kept.keys()].some(key => /mother/.test(key)), false);
  installMatrixBar(page(kept), () => {}, () => {});
  assert.equal(matrixCheck.mother, false);
  matrixCheck.wall = false;
});

test('a greyed tool on the Matrix bar says why it is greyed: "single out a piece first" only where no piece is out', () => {
  // A page with the View panel's Seam, Paint, Merge, Lock and Best pull, whose states the bar mirrors (it is told of each change).
  const toggle = element('button'); toggle.setAttribute('aria-pressed', 'true');
  const real = Object.fromEntries(['seam', 'paint', 'merge', 'lock', 'best'].map(name => [`#matrix-${name}`, element('button')]));
  let changed = () => {};
  globalThis.document = { querySelector: selector => selector === '#matrix-toggle' ? toggle : real[selector] ?? null, createElement: element };
  globalThis.MutationObserver = class { constructor(fn) { changed = fn; } observe() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const context = element('div');
  installMatrixBar(context, () => {}, () => {});
  const title = name => context.children[0].children.find(child => child.dataset?.matrixTool === `matrix-${name}`).title;
  const set = (states, locked = false) => { for (const [name, shown] of Object.entries(states)) real[`#matrix-${name}`].hidden = !shown; real['#matrix-lock'].setAttribute('aria-pressed', String(locked)); changed(); };
  // Matrix still working out the pieces: nothing is offered, and Seam waits for the pieces, not for a piece out.
  set({ seam: false, paint: false, merge: false, lock: false, best: false });
  assert.doesNotMatch(title('seam'), /single out a piece first/);
  assert.equal(title('seam'), 'Seam: once the pieces are shown');
  // The pieces shown, none out: every tool but Seam asks for one (as before).
  set({ seam: true, paint: false, merge: false, lock: false, best: false });
  assert.deepEqual(['paint', 'merge', 'lock', 'best'].map(title), ['Paint piece', 'Merge', 'Lock', 'Best pull'].map(label => `${label}: single out a piece first (click its arrow)`));
  // One of the two blocks out, on a form of two pieces: Merge and Best pull are greyed for other reasons.
  set({ seam: true, paint: true, merge: false, lock: true, best: false });
  assert.doesNotMatch(title('merge'), /single out a piece first/);
  assert.doesNotMatch(title('best'), /single out a piece first/);
  assert.equal(title('merge'), 'Merge: there are only the two blocks, which cannot be merged');
  assert.equal(title('best'), 'Best pull: not for one of the two blocks');
  // A locked piece out: the same for Best pull.
  set({ seam: true, paint: true, merge: true, lock: true, best: false }, true);
  assert.doesNotMatch(title('best'), /single out a piece first/);
  assert.equal(title('best'), 'Best pull: not for a locked piece, which keeps its pull');
});
