import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import ts from 'typescript';
import { load } from './load-typescript.mjs';

// A key held down (src/box-presses.ts): once the box that holds the page is no longer the one its press began with,
// the rest of the press is spent. Its first press closed the box it began in, or opened one it did not begin in. The
// listeners it guards are tested with it where they live (worker-clients, the Hollower and Mesh Master;
// screen-cut-tool; matrix-preview; panels, floating Settings; customize, Settings' Hotkeys…, Marking menu… and
// Cheatsheet; page-keys, the rename box opened from the view and from Search).
const { spendBoxPresses } = await load('box-presses');

/** A stand-in window: its listeners in the order they were added, those at capture heard first, and a key sent as the
 * browser sends it. `listen` adds one that writes down what it hears. `boxes.open`: the boxes that hold the page open
 * now, in the page's order, as its open `dialog:modal` elements; `boxes.holding`, whether the one box of most tests is. */
function windowWith() {
  const added = [], heard = [], open = [];
  const boxes = { open, get holding() { return open.length > 0; }, set holding(on) { open.splice(0, open.length, ...(on ? ['the box'] : [])); } };
  const win = {
    addEventListener(type, listener, capture = false) { added.push({ type, listener, capture: capture === true || capture?.capture === true }); },
    removeEventListener(type, listener, capture = false) {
      const at = added.findIndex(entry => entry.type === type && entry.listener === listener && entry.capture === (capture === true || capture?.capture === true));
      if (at >= 0) added.splice(at, 1);
    },
  };
  const send = (type, key, more = {}) => {
    const event = { type, key, code: key, repeat: false, defaultPrevented: false, halted: false, ...more,
      preventDefault() { event.defaultPrevented = true; }, stopPropagation() { event.halted = true; }, stopImmediatePropagation() { event.halted = true; } };
    for (const { listener } of [...added.filter(entry => entry.type === type && entry.capture), ...added.filter(entry => entry.type === type && !entry.capture)]) {
      listener(event);
      if (event.halted) break;
    }
    return event;
  };
  return {
    win, boxes, heard, added,
    listen: (type = 'keydown', capture = false) => win.addEventListener(type, event => heard.push(`${event.type} ${event.key}${event.repeat ? ' repeat' : ''}`), capture),
    down: (key, more) => send('keydown', key, more), repeat: (key, more) => send('keydown', key, { repeat: true, ...more }),
    up: (key, more) => send('keyup', key, more), blur: () => { for (const { listener } of added.filter(entry => entry.type === 'blur')) listener({ type: 'blur' }); },
  };
}

test('a key pressed while a box that holds the page is open: its repeats are the box\'s while it stays open, and spent once it has closed, prevented and heard by no one else', () => {
  const page = windowWith();
  spendBoxPresses(page.win, () => page.boxes.open);
  page.listen('keydown'); page.listen('keyup');
  // Escape held down in the rename box: the first press is heard (the box's, and the browser closes it).
  page.boxes.holding = true;
  assert.equal(page.down('Escape').defaultPrevented, false, 'the first press is left to the box');
  // A press on a box that stays open (Hotkeys recording a key): its repeats are heard, as before.
  assert.equal(page.repeat('Escape').defaultPrevented, false);
  page.boxes.holding = false;
  for (let n = 0; n < 3; n++) {
    const spent = page.repeat('Escape');
    assert.equal(spent.defaultPrevented, true, 'a repeat once the box has closed is prevented (a repeated Enter clicks nothing)');
    assert.equal(spent.halted, true);
  }
  assert.deepEqual(page.heard, ['keydown Escape', 'keydown Escape repeat'], 'no listener after it hears those repeats');
  // Let go: the keyup passes untouched, for the listeners that follow held keys.
  const up = page.up('Escape');
  assert.equal(up.defaultPrevented, false); assert.equal(up.halted, false);
  assert.deepEqual(page.heard.slice(2), ['keyup Escape']);
  // Pressed again with no box open: the press is the page's, repeats and all.
  page.heard.length = 0;
  page.down('Escape'); page.repeat('Escape'); page.repeat('Escape');
  assert.deepEqual(page.heard, ['keydown Escape', 'keydown Escape repeat', 'keydown Escape repeat']);
  // Enter held on a box's button that closes it (Hotkeys' Close): the same.
  page.heard.length = 0;
  page.boxes.holding = true; page.down('Enter'); page.boxes.holding = false;
  assert.equal(page.repeat('Enter').defaultPrevented, true);
  assert.deepEqual(page.heard, ['keydown Enter']);
});

test('Enter held down on a box\'s button that closes it (Hotkeys\' Close; Contour\'s or Emboss\'s Create with Create kept open): its repeats click nothing, so the box does not open again from the button the focus went back to', () => {
  const page = windowWith();
  spendBoxPresses(page.win, () => page.boxes.open);
  // The browser's part: an Enter not prevented clicks the button with the focus. Close shuts Hotkeys and the focus goes
  // back to Hotkeys… in Settings, whose click opens Hotkeys again, the focus on its Close.
  let focus = 'close', opened = 1;
  const click = { close: () => { page.boxes.holding = false; focus = 'hotkeys'; }, hotkeys: () => { page.boxes.holding = true; opened++; focus = 'close'; } };
  const enter = more => { if (!page.down('Enter', more).defaultPrevented) click[focus](); };
  page.boxes.holding = true;
  enter();
  assert.deepEqual([page.boxes.holding, focus], [false, 'hotkeys'], 'the first press closes Hotkeys');
  for (let n = 0; n < 4; n++) enter({ repeat: true });
  assert.equal(opened, 1, 'it is not opened again');
  assert.equal(page.boxes.holding, false);
  // Let go and pressed again on Hotkeys…: it opens, as before.
  page.up('Enter'); enter();
  assert.deepEqual([opened, page.boxes.holding], [2, true]);
});

test('with no box open, a held Escape\'s repeats reach every listener exactly as before: nothing prevented or stopped by the guard', () => {
  const page = windowWith();
  spendBoxPresses(page.win, () => page.boxes.open);
  // Each listener of the order in turn (a tool, then a panel that closes on Escape), as the page's are: the first takes
  // the first press and stops it, the next the first repeat that reaches it.
  let tool = true, panel = true;
  page.win.addEventListener('keydown', event => { if (tool && event.key === 'Escape') { tool = false; event.preventDefault(); event.stopImmediatePropagation(); } }, true);
  page.win.addEventListener('keydown', event => { if (panel && event.key === 'Escape' && !event.defaultPrevented) panel = false; });
  page.listen('keydown');
  const first = page.down('Escape');
  assert.deepEqual([tool, panel, first.defaultPrevented], [false, true, true], 'the first press puts the tool away, and only that');
  const next = page.repeat('Escape');
  assert.deepEqual([panel, next.defaultPrevented, next.halted], [false, false, false], 'the first repeat closes the panel, as before');
  assert.equal(page.repeat('Escape').defaultPrevented, false);
  assert.deepEqual(page.heard, ['keydown Escape repeat', 'keydown Escape repeat'], 'and the repeats go on to the listeners after');
  // A press that opens no box (Enter in the view with two objects selected, which renames nothing) is the page's,
  // repeats and all. (One that opens a box: the next test.)
  page.heard.length = 0;
  page.down('Enter'); page.repeat('Enter'); page.repeat('Enter');
  assert.deepEqual(page.heard, ['keydown Enter', 'keydown Enter repeat', 'keydown Enter repeat']);
});

test('a press begun with no box open whose repeats find a box it opened (Enter in the view, the rename box): the rest of the press is spent, whether the box stays open or shuts again, until the key is let go', () => {
  const page = windowWith();
  spendBoxPresses(page.win, () => page.boxes.open);
  page.listen('keydown'); page.listen('keyup');
  // Its first press is the page's: Rename Selection, which opens the rename box, the focus in its Name field.
  assert.equal(page.down('Enter').defaultPrevented, false, 'the first press is the page\'s');
  page.boxes.holding = true;
  for (let n = 0; n < 3; n++) {
    const spent = page.repeat('Enter');
    assert.deepEqual([spent.defaultPrevented, spent.halted], [true, true], `repeat ${n + 1} is spent: it does not confirm the name at once`);
  }
  // The box shut (by the mouse, say) with the key still down: the rest of the press stays spent.
  page.boxes.holding = false;
  assert.equal(page.repeat('Enter').defaultPrevented, true, 'no box again does not give the press back');
  assert.deepEqual(page.heard, ['keydown Enter'], 'no listener after hears the repeats');
  // Let go: the keyup passes untouched. A press begun in the box is the box's, repeats and all while it stays open (a
  // Backspace held in the Name field).
  const up = page.up('Enter');
  assert.deepEqual([up.defaultPrevented, up.halted], [false, false]);
  page.boxes.holding = true; page.heard.length = 0;
  page.down('Backspace'); page.repeat('Backspace'); page.repeat('Backspace');
  assert.deepEqual(page.heard, ['keydown Backspace', 'keydown Backspace repeat', 'keydown Backspace repeat']);
});

test('Enter held down on a button that opens a box whose first control shuts it (floating Settings\' Hotkeys…, Marking menu… or Cheatsheet, the focus going to the box\'s Close): the box opens once and stays open, instead of opening and shutting at the repeat rate', () => {
  const page = windowWith();
  spendBoxPresses(page.win, () => page.boxes.open);
  // The browser's part: an Enter not prevented clicks the button with the focus. Hotkeys… opens Hotkeys, the focus
  // going to its first button, Close; Close shuts it, the focus going back to Hotkeys….
  let focus = 'hotkeys', opened = 0;
  const click = { hotkeys: () => { page.boxes.holding = true; opened++; focus = 'close'; }, close: () => { page.boxes.holding = false; focus = 'hotkeys'; } };
  const enter = more => { if (!page.down('Enter', more).defaultPrevented) click[focus](); };
  enter();
  assert.deepEqual([opened, page.boxes.holding, focus], [1, true, 'close'], 'the first press opens Hotkeys');
  for (let n = 0; n < 6; n++) enter({ repeat: true });
  assert.deepEqual([opened, page.boxes.holding], [1, true], 'it opens once, and stays open');
  // Let go and pressed again on its Close: it shuts, as before.
  page.up('Enter'); enter();
  assert.deepEqual([opened, page.boxes.holding, focus], [1, false, 'hotkeys']);
});

test('boxes are told apart by which are open: a box opened over the one a press began in, or the one it began in shut with another beneath or in its place, holds the page instead, and the rest of the press is spent', () => {
  const page = windowWith();
  spendBoxPresses(page.win, () => page.boxes.open);
  const { open } = page.boxes;
  const spent = () => page.repeat('ArrowDown').defaultPrevented;
  // Begun in Hotkeys: its own while it holds the page; then the cheatsheet over it.
  open.push('hotkeys'); page.down('ArrowDown');
  assert.equal(spent(), false, 'Hotkeys\' own while it holds the page');
  open.push('cheatsheet');
  assert.equal(spent(), true, 'the cheatsheet over it: spent');
  open.pop();
  assert.equal(spent(), true, 'and the rest of the press with it, though Hotkeys holds the page again');
  page.up('ArrowDown');
  // Begun in the cheatsheet over Hotkeys: the cheatsheet shut, Hotkeys beneath holds the page, but not the press.
  open.push('cheatsheet'); page.down('ArrowDown');
  assert.equal(spent(), false);
  open.pop();
  assert.equal(spent(), true, 'the box beneath is not the one it began with');
  page.up('ArrowDown');
  // Begun in Hotkeys, and between two repeats it shut and the rename box opened: another box, spent.
  page.down('ArrowDown');
  open.splice(0, open.length, 'rename');
  assert.equal(spent(), true);
});

test('what is remembered goes with the key\'s keyup, the window\'s blur and the key\'s next first press; each key is its own', () => {
  const page = windowWith();
  spendBoxPresses(page.win, () => page.boxes.open);
  page.listen('keydown');
  const spent = key => page.repeat(key).defaultPrevented;
  // Begun in the box: spent until let go.
  page.boxes.holding = true; page.down('Escape'); page.boxes.holding = false;
  assert.equal(spent('Escape'), true);
  page.up('Escape');
  assert.equal(spent('Escape'), false, 'let go: a repeat (as one heard after a missed press) is the page\'s');
  // The window loses the focus with the key down (its keyup goes to another window).
  page.boxes.holding = true; page.down('Escape'); page.boxes.holding = false;
  page.blur();
  assert.equal(spent('Escape'), false, 'forgotten on blur');
  // A fresh press with no box open forgets the last.
  page.boxes.holding = true; page.down('Escape'); page.boxes.holding = false;
  page.down('Escape');
  assert.equal(spent('Escape'), false, 'a press begun with no box open is the page\'s');
  // Each key by where it sits on the keyboard, or by its name where the browser gives no place.
  page.boxes.holding = true; page.down('Enter', { code: 'NumpadEnter' }); page.boxes.holding = false;
  assert.equal(spent('Enter'), false, 'the other Enter key, begun with no box, is its own');
  assert.equal(page.repeat('Enter', { code: 'NumpadEnter' }).defaultPrevented, true);
  page.boxes.holding = true; page.down('Unidentified', { code: '' }); page.boxes.holding = false;
  assert.equal(page.repeat('Unidentified', { code: '' }).defaultPrevented, true);
  // Once spent, the rest of the press is: a box opened again while the key is still held does not take it back (as a
  // held Enter would click Hotkeys… once more, were Hotkeys shut by the mouse).
  page.boxes.holding = true; page.down('ArrowDown'); page.boxes.holding = false;
  assert.equal(spent('ArrowDown'), true);
  page.boxes.holding = true;
  assert.equal(spent('ArrowDown'), true, 'a box open again: still spent');
  page.up('ArrowDown'); page.down('ArrowDown');
  assert.equal(spent('ArrowDown'), false, 'let go and pressed again in it: the box\'s own');
  // Taken off, it hears nothing more.
  const off = windowWith();
  const remove = spendBoxPresses(off.win, () => off.boxes.open);
  assert.equal(off.added.length, 3);
  remove();
  assert.equal(off.added.length, 0);
});

test('its listeners are the first of the page\'s: main.ts imports it before anything else, it imports nothing, and on the page it listens as soon as it runs', async () => {
  const file = name => readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8');
  // The page runs one module, main.ts, and its own small script listens to no key.
  const html = file('index.html.in');
  const modules = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
  assert.deepEqual(modules.filter(([, attributes]) => /type="module"/.test(attributes)).map(([, , body]) => (body.match(/import\('([^']+)'\)/) ?? [])[1]), ['/main.ts']);
  for (const [, , body] of modules) assert.doesNotMatch(body, /key(down|up|press)/i);
  // main.ts's first statement is this module's import, for its listeners alone (ES modules run in the order imported,
  // each before the module that imports it).
  const main = ts.createSourceFile('main.ts', file('main.ts'), ts.ScriptTarget.Latest);
  const first = main.statements[0];
  assert.ok(ts.isImportDeclaration(first) && !first.importClause && first.moduleSpecifier.text === './box-presses',
    `main.ts begins with import './box-presses' (it begins: ${first.getText(main).slice(0, 80)})`);
  // It imports nothing, so nothing runs before it.
  const own = ts.createSourceFile('box-presses.ts', file('box-presses.ts'), ts.ScriptTarget.Latest);
  assert.deepEqual(own.statements.filter(statement => (ts.isImportDeclaration(statement) && !statement.importClause?.isTypeOnly) ||
    (ts.isExportDeclaration(statement) && statement.moduleSpecifier)).map(statement => statement.getText(own)), []);
  // Run as the page runs it (its window the page's own global): it listens at once, at capture, on the window. The
  // boxes it tells apart are those opened through its `showBox`, asked themselves whether they hold the page: the page
  // is never searched for one, at any key.
  const code = ts.transpileModule(file('box-presses.ts'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  const added = [], asked = [];
  const before = { window: globalThis.window, document: globalThis.document, addEventListener: globalThis.addEventListener };
  Object.assign(globalThis, { window: globalThis,
    document: { querySelector: selector => { asked.push(selector); return null; }, querySelectorAll: selector => { asked.push(selector); return []; } },
    addEventListener: (type, listener, capture) => added.push([type, capture === true, listener]) });
  const rename = { id: 'rename-dialog', isConnected: true, modal: false, showModal() { this.modal = true; }, matches(selector) { return selector === 'dialog:modal' && this.modal; } };
  const keyEvent = (repeat, code = 'Enter') => ({ key: code, code, repeat, defaultPrevented: false, halted: false,
    preventDefault() { this.defaultPrevented = true; }, stopImmediatePropagation() { this.halted = true; } });
  const outcomes = [];
  try {
    const page = await import(`data:text/javascript;base64,${Buffer.from(`${code}\n// page`).toString('base64')}`);
    const [[, , keydown]] = added;
    // Enter in the view: the rename box opens, and the repeat is spent.
    keydown(keyEvent(false)); page.showBox(rename);
    const repeat = keyEvent(true); keydown(repeat); outcomes.push([repeat.defaultPrevented, repeat.halted]);
    // Backspace begun in that box, while it stays open: its own.
    keydown(keyEvent(false, 'Backspace'));
    const own = keyEvent(true, 'Backspace'); keydown(own); outcomes.push([own.defaultPrevented, own.halted]);
  } finally {
    for (const [name, value] of Object.entries(before)) { if (value === undefined) delete globalThis[name]; else globalThis[name] = value; }
  }
  assert.deepEqual(added.map(([type, capture]) => [type, capture]), [['keydown', true], ['keyup', true], ['blur', false]]);
  assert.deepEqual(outcomes, [[true, true], [false, false]]);
  assert.deepEqual(asked, [], 'the page is searched for nothing');
  // On a test's stand-in window (not the page's own global), it waits to be asked.
  const stand = [];
  Object.assign(globalThis, { window: { addEventListener: type => stand.push(type) } });
  try {
    await import(`data:text/javascript;base64,${Buffer.from(`${code}\n// stand-in`).toString('base64')}`);
  } finally { delete globalThis.window; }
  assert.deepEqual(stand, []);
});

// Whether a box holds the page (boxHoldsPage, boxesHoldingPage): asked by every key listener, a held key's repeats
// included, so the boxes themselves are asked and the page is never searched. Each test has the module afresh, with
// no box yet opened, on a stand-in page that counts its searches and keeps its dialogs in the page's order.
let afresh = 0;
const file = name => readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8');
async function boxesPage() {
  const code = ts.transpileModule(file('box-presses.ts'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = await import(`data:text/javascript;base64,${Buffer.from(`${code}\n// boxes ${++afresh}`).toString('base64')}`);
  const inPage = [], counts = { searched: 0, asked: 0 };
  /** A dialog in the page, after those made before it. */
  const dialog = id => {
    const made = { id, tagName: 'DIALOG', open: false, modal: false,
      get isConnected() { return inPage.includes(made); },
      show() { made.open = true; },
      showModal() { if (made.open || !made.isConnected) throw new Error('InvalidStateError'); made.open = made.modal = true; },
      close() { made.open = made.modal = false; },
      // (Taken out of the page, a box holds it no longer, as the browser has it.)
      remove() { const at = inPage.indexOf(made); if (at >= 0) inPage.splice(at, 1); made.open = made.modal = false; },
      matches(selector) { counts.asked++; assert.equal(selector, 'dialog:modal'); return made.modal; },
      compareDocumentPosition: other => inPage.indexOf(other) > inPage.indexOf(made) ? 4 : 2,
    };
    inPage.push(made);
    return made;
  };
  /** What the page's own search would answer: its open `dialog:modal` elements, in its order. */
  const searched = () => inPage.filter(made => made.modal);
  return { ...module, dialog, inPage, counts, searched };
}

test('before any box has been opened, whether one holds the page costs nothing: no box is asked and the page is not searched', async () => {
  const page = await boxesPage();
  const settings = page.dialog('settings'); settings.show();
  for (let n = 0; n < 5; n++) assert.deepEqual([page.boxHoldsPage(), page.boxesHoldingPage()], [false, []]);
  assert.deepEqual(page.counts, { searched: 0, asked: 0 });
  // (A dialog that is open but does not hold the page, as Settings is, is no box.)
  assert.equal(page.boxHoldsPage(), false);
});

test('a box opened through showBox holds the page until it closes, at that very moment: one closed by an earlier listener of a key reads as closed to the later ones', async () => {
  const page = await boxesPage();
  const rename = page.dialog('rename-dialog');
  page.showBox(rename);
  assert.deepEqual([rename.open, rename.modal], [true, true], 'it is opened as showModal opens it');
  assert.deepEqual([page.boxHoldsPage(), page.boxesHoldingPage()], [true, [rename]]);
  // One key's listeners in turn: the first closes the box (Enter in its Name field), the next already finds none.
  const heard = [];
  const listeners = [() => heard.push(page.boxHoldsPage()), () => rename.close(), () => heard.push(page.boxHoldsPage()), () => heard.push(page.boxesHoldingPage().length)];
  for (const listener of listeners) listener();
  assert.deepEqual(heard, [true, false, 0]);
  // And the other way: opened by an earlier listener (Enter in the view), it holds the page for the later ones.
  heard.length = 0;
  for (const listener of [() => heard.push(page.boxHoldsPage()), () => page.showBox(rename), () => heard.push(page.boxHoldsPage())]) listener();
  assert.deepEqual(heard, [false, true]);
  rename.close();
  assert.equal(page.boxHoldsPage(), false);
});

test('two boxes open at once (the cheatsheet over Hotkeys) are told in the page\'s order, whichever opened first; a box taken out of the page, or one that would not open, holds nothing', async () => {
  const page = await boxesPage();
  const sheet = page.dialog('cheatsheet'), hotkeys = page.dialog('customize'), contour = page.dialog('contour-dialog');
  page.showBox(hotkeys); page.showBox(sheet);
  assert.deepEqual(page.boxesHoldingPage().map(box => box.id), ['cheatsheet', 'customize'], 'the page\'s order, not the order they opened in');
  assert.deepEqual(page.boxesHoldingPage(), page.searched());
  sheet.close();
  assert.deepEqual(page.boxesHoldingPage(), [hotkeys]);
  hotkeys.remove();
  assert.deepEqual([page.boxHoldsPage(), page.boxesHoldingPage()], [false, []], 'out of the page, it holds nothing');
  // (One already open another way: showModal refuses, as the browser does, and nothing holds the page.)
  contour.show();
  assert.throws(() => page.showBox(contour));
  assert.equal(page.boxHoldsPage(), false);
  assert.equal(page.counts.searched, 0);
});

test('through any run of boxes opening, closing, leaving the page and coming back, the answer is the one a search of the page would give, at every step', async () => {
  const page = await boxesPage();
  let seed = 20261206;
  const random = most => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed % most; };
  const boxes = ['rename-dialog', 'contour-dialog', 'relief-dialog', 'cheatsheet', 'customize'].map(page.dialog);
  for (let step = 0; step < 20000; step++) {
    const box = boxes[random(boxes.length)];
    switch (random(6)) {
      case 0: case 1: try { page.showBox(box); } catch { /* already open, or out of the page: refused */ } break;
      case 2: case 3: box.close(); break;
      case 4: box.remove(); break;
      // (Back in the page, at a place of its own: closed, until it is opened again.)
      default: if (!box.isConnected) page.inPage.splice(random(page.inPage.length + 1), 0, box);
    }
    const expected = page.searched();
    assert.deepEqual(page.boxesHoldingPage(), expected, `step ${step}`);
    assert.equal(page.boxHoldsPage(), expected.length > 0, `step ${step}`);
  }
});

test('every box that holds the page is opened through showBox, and no file searches the page for one: the boxes\' answer is the whole answer', () => {
  const names = readdirSync(new URL('../src/', import.meta.url)).filter(name => name.endsWith('.ts') && name !== 'box-presses.ts');
  assert.ok(names.length > 100, 'the page\'s files are read');
  // (Comments aside: they may name showModal and dialog:modal.)
  const code = name => ts.transpileModule(file(name), { compilerOptions: { target: ts.ScriptTarget.ES2022, removeComments: true } }).outputText;
  const opens = [], searches = [], shows = [];
  for (const name of names) {
    const text = code(name);
    if (/\.showModal\s*\(|\bshowModal\b/.test(text)) opens.push(name);
    if (/querySelector(All)?\s*(<[^>]*>)?\s*\(\s*[`'"][^`'"]*:modal/.test(text)) searches.push(name);
    if (/\bshowBox\(/.test(text)) shows.push(name);
  }
  assert.deepEqual(opens, [], 'no file opens a box by its own showModal');
  assert.deepEqual(searches, [], 'no file searches the page for dialog:modal');
  // The page's boxes: the rename box; Contour; Emboss; the cheatsheet and Customize (Hotkeys and the Marking menu editor).
  assert.deepEqual(shows.sort(), ['contour-dialog.ts', 'customize.ts', 'outliner.ts', 'relief-dialog.ts']);
  // (Nor does the page's markup open one.)
  assert.doesNotMatch(readFileSync(new URL('../src/index.html.in', import.meta.url), 'utf8'), /showModal/);
});
