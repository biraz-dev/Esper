import { readFile, stat } from 'node:fs/promises';
import { test as base, expect } from '@playwright/test';
import { asFirstOpened, keepMeshes } from '../../playwright.config.mjs';
import { clickControl, closeWorkspaceSheets } from './workspace-actions.mjs';

// The Cage's code (the cage helper: src/cage-client.ts, with its worker and where the engine's builds are) is fetched
// when a Cage first asks for its grid, not as the page opens (docs/cage-in-esper.md, stage 1c; the rule itself is held
// in Node by scripts/cage-lazy.test.mjs). Here, in the page as built: nothing of it fetched at start; a Cage added,
// opened with a project or imported from the cage lab fetches it then, once, and is drawn; an export asked for while
// it is still coming waits for it; pasted, sliced, deleted and brought back by Undo and Redo, a Cage is drawn with the
// code already there; a fetch that fails says so and tries again, or, where the page on the server names another
// script (Esper updated since the page opened), asks for a reload, and either is taken back once the code comes, but
// never by a Cage deleted while it waited for it; and Esper as one file carries Cages, with the SIMD build of the engine
// alone. Drawn on the GPU, as the page is first opened (the tests otherwise draw meshes), on a small view
// (cage-display.spec.mjs).
const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await use(page);
    expect(errors, 'no errors in the page').toEqual([]);
  },
});
test.use({ storageState: asFirstOpened, viewport: { width: 1024, height: 768 }, deviceScaleFactor: .25 });

const canvas = page => page.locator('#viewport > canvas');
const drawn = page => page.locator('#viewport').getAttribute('data-gpu-preview');
// (Rows of Cages, by the kind their icon names: a copy is named afresh.)
const cages = page => page.locator('#object-list button[data-object-id]').filter({ has: page.locator('.object-kind[title^="Cage"]') });
async function idle(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function key(page, shortcut) { await closeWorkspaceSheets(page); await canvas(page).focus(); await page.keyboard.press(shortcut); await idle(page); }
async function start(page, url = './') {
  await page.goto(url); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await closeWorkspaceSheets(page);
  // (Anything fetched a moment after the page has settled counts as fetched at start.)
  await page.waitForTimeout(500);
}
/** The Cage's files the page asks for, by name without their content's mark: the helper's script, the engine's builds. */
function fetched(page) {
  const seen = [];
  page.on('request', request => {
    const name = new URL(request.url()).pathname.split('/').pop();
    if (/^cage-/.test(name)) seen.push(name.replace(/-[A-Za-z0-9_-]{8}\.(js|wasm)$/, '.$1'));
  });
  return seen;
}
/** Every line the page says, from now on. */
async function lines(page) {
  await page.evaluate(() => {
    window.esperLines = [];
    new MutationObserver(() => window.esperLines.push(document.querySelector('#status').textContent))
      .observe(document.querySelector('#status'), { childList: true, characterData: true, subtree: true });
  });
  return () => page.evaluate(() => window.esperLines);
}
const ADDED = ['cage-client.js', 'cage.wasm'];

test('a Cage added after start-up fetches the Cage\'s code then, once, and an export asked for meanwhile waits for it; pasted, sliced, deleted and brought back, it is drawn with that code', async ({ page }) => {
  test.setTimeout(240_000);
  const seen = fetched(page);
  // (The helper's script held back a moment, as on a slow connection.)
  await page.route('**/assets/cage-client-*.js', async route => { await new Promise(resolve => setTimeout(resolve, 1500)); await route.continue(); });
  await start(page);
  expect(seen, 'fetched as the page opened').toEqual([]);
  await key(page, 'Control+a'); await key(page, 'Delete');
  await clickControl(page, '[data-add-cage="box"]');
  // Export STL at once, the Cage's code still coming: the export waits for it and for the form, and writes the Cage.
  const saving = page.waitForEvent('download'); await clickControl(page, '#export-stl');
  const stl = await readFile(await (await saving).path());
  expect(stl.readUInt32LE(80), 'triangles written: the Cage, not left out').toBeGreaterThan(1000);
  await expect.poll(() => drawn(page), { timeout: 120_000, message: 'the Cage drawn' }).toBe('1');
  expect(seen).toEqual(ADDED);
  // Copied and pasted: two Cages, drawn.
  await key(page, 'Control+c'); await key(page, 'Control+v');
  await expect(cages(page)).toHaveCount(2);
  await expect.poll(() => drawn(page), { timeout: 120_000 }).not.toBe('0');
  await key(page, 'Control+z');
  await expect(cages(page)).toHaveCount(1);
  // Sliced by a line down its middle: two pieces, drawn.
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await key(page, 'f');
  const rect = await canvas(page).boundingBox(), x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
  await clickControl(page, '#screen-cut-slice'); await expect(page.locator('#screen-cut-slice')).toHaveAttribute('aria-pressed', 'true');
  await clickControl(page, '#screen-cut');
  await page.mouse.move(x + 5, y - 300); await page.mouse.down(); await page.mouse.move(x + 5, y + 300, { steps: 6 }); await page.mouse.up(); await idle(page);
  await expect(page.locator('#status')).toContainText('is two pieces now');
  await expect(cages(page)).toHaveCount(2);
  await expect.poll(() => drawn(page), { timeout: 120_000 }).not.toBe('0');
  // Everything deleted, then brought back by Undo; gone again by Redo, back by Undo.
  await key(page, 'Escape'); await key(page, 'Control+a'); await key(page, 'Delete');
  await expect.poll(() => drawn(page)).toBe('0');
  await key(page, 'Control+z');
  await expect(cages(page)).toHaveCount(2);
  await expect.poll(() => drawn(page), { timeout: 120_000 }).not.toBe('0');
  await key(page, 'Control+Shift+z');
  await expect.poll(() => drawn(page)).toBe('0');
  await key(page, 'Control+z');
  await expect.poll(() => drawn(page), { timeout: 120_000 }).not.toBe('0');
  expect(seen, 'fetched again').toEqual(ADDED);
});

test('a Cage opened with a project, or imported from the cage lab, fetches the Cage\'s code then, once', async ({ page, context }) => {
  test.setTimeout(240_000);
  // A project with a Cage, saved by the page.
  await start(page);
  await key(page, 'Control+a'); await key(page, 'Delete');
  await clickControl(page, '[data-add-cage="box"]');
  await expect.poll(() => drawn(page), { timeout: 120_000 }).toBe('1');
  const saving = page.waitForEvent('download'); await clickControl(page, '#save-project');
  const saved = await readFile(await (await saving).path());
  await page.close();
  // Opened in a page of its own.
  const errors = [], watched = made => { made.on('pageerror', error => errors.push(error.message)); return made; };
  const opening = watched(await context.newPage()), seen = fetched(opening);
  await start(opening);
  expect(seen, 'fetched as the page opened').toEqual([]);
  await opening.locator('#project-file').setInputFiles({ name: 'with a cage.esper', mimeType: 'application/json', buffer: saved });
  await expect(opening.locator('#status')).toContainText('Opened with a cage.esper', { timeout: 120_000 });
  await expect(cages(opening)).toHaveCount(1);
  await expect.poll(() => drawn(opening), { timeout: 120_000, message: 'the Cage drawn' }).toBe('1');
  expect(seen).toEqual(ADDED);
  await opening.close();
  // A cage from the cage lab, imported in a page of its own.
  const importing = watched(await context.newPage()), imported = fetched(importing);
  await start(importing);
  await key(importing, 'Control+a'); await key(importing, 'Delete');
  expect(imported, 'fetched as the page opened').toEqual([]);
  const lab = await readFile(new URL('../../cage/examples/twin-horns.esper', import.meta.url));
  await importing.locator('#stl-file').setInputFiles({ name: 'twin-horns.esper', mimeType: 'application/json', buffer: lab });
  await expect.poll(() => drawn(importing), { timeout: 120_000, message: 'the imported Cage drawn' }).toBe('1');
  expect(imported).toEqual(ADDED);
  expect(errors, 'no errors in the pages').toEqual([]);
});

// Online, the page read afresh from the server tells an update of Esper from a fetch that failed just now (cage-fetch.ts
// cageCodeFailed; the review of track P, finding 7, 21 December: every such failure was said as an update). Where the
// words promise a try again, it comes by itself at the end of the wait, nothing pressed; words that ask for a reload
// promise none, and none comes by itself (the final review of 22 December, walk finding 2: the Cage waited for a touch
// of the page).
test('where the Cage\'s code could not be fetched, the page says so and tries again, or, Esper updated since the page opened, asks for a reload; either is taken back once the code comes', async ({ page }) => {
  test.setTimeout(180_000);
  const seen = fetched(page);
  let asked = 0, read = 0;
  await page.route('**/assets/cage-client-*.js', route => asked++ < 2 ? route.fulfill({ status: 404, body: '' }) : route.continue());
  await start(page);
  // The page itself, read afresh as the code fails: first as it is, then as an update leaves it, its script renamed.
  await page.route(page.url().replace(/#.*$/, ''), async route => {
    if (route.request().resourceType() !== 'fetch') return route.continue();
    const response = await route.fetch(), text = await response.text();
    await route.fulfill({ response, body: ++read === 1 ? text : text.replace(/index-[A-Za-z0-9_-]{8}\.js/g, 'index-Updated1.js') });
  });
  await key(page, 'Control+a'); await key(page, 'Delete');
  const said = await lines(page);
  await clickControl(page, '[data-add-cage="box"]');
  await expect(page.locator('#status')).toHaveText('Cage · The Cage\'s code could not be fetched just now, so it takes no part until it tries again.');
  expect(await drawn(page)).toBe('0');
  // Tried again by itself once the helper's first wait (a second) has passed, nothing pressed: fetched again, failing
  // again, the page now another's.
  await expect(page.locator('#status')).toHaveText('Cage · Esper was updated since this page opened: reload the page to make Cages.', { timeout: 15_000 });
  expect(await drawn(page)).toBe('0');
  // Those words promise no try again, and none comes by itself: past the second wait (two seconds), nothing fetched.
  await page.waitForTimeout(2_500);
  expect(seen, 'fetched again by itself after words that ask for a reload').toEqual(['cage-client.js', 'cage-client.js']);
  // Looked at again: fetched again, and come.
  await key(page, 'f');
  await expect.poll(() => drawn(page), { timeout: 120_000, message: 'the Cage drawn' }).toBe('1');
  await expect(page.locator('#status')).toHaveText('Cage · The cage helper made its form after all, and it takes part.');
  expect(seen).toEqual(['cage-client.js', 'cage-client.js', 'cage-client.js', 'cage.wasm']);
  expect(read, 'the page read afresh as each fetch failed').toBe(2);
  // (Never said as a page that could not start: src/index.html.in hears a file that could not load as the page opens.)
  expect((await said()).filter(line => /Unable to start|Something went wrong/.test(line))).toEqual([]);
});

// A click in the view while a Cage has no form yet, its code held back (a slow connection), with meshes drawn (Settings,
// Troubleshooting; the Cage then keeps its frame, empty, as it does with Stats open, whose panel covers the middle of
// this small view): each click said "Something went wrong" and picked nothing, on empty space or on the Ball beside it
// (the final review of 22 December, finding walk 0; held in Node by scripts/sdf-guide.test.mjs).
test.describe('with meshes drawn', () => {
  test.use({ storageState: keepMeshes });
  test('a click in the view while a Cage has no form yet picks as ever: empty space clears the selection, the Ball is picked, and nothing goes wrong', async ({ page }) => {
    test.setTimeout(180_000);
    let held = true;
    await page.route('**/assets/cage-client-*.js', async route => { while (held) await new Promise(resolve => setTimeout(resolve, 100)); await route.continue(); });
    await start(page);
    await key(page, 'Control+a'); await key(page, 'Delete');
    const rows = page.locator('#object-list button[data-object-id]'), selected = page.locator('#object-list button[data-object-id][aria-pressed="true"]');
    await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
    const ball = (await rows.allTextContents()).at(-1);
    await key(page, 'f');
    const said = await lines(page);
    // (No wait for the page to settle from here: it may wait for the Cage.)
    await clickControl(page, '[data-add-cage="box"]');
    await expect(cages(page)).toHaveCount(1); await expect(selected).toHaveCount(1);
    const rect = await canvas(page).boundingBox();
    await page.mouse.click(rect.x + rect.width * .1, rect.y + rect.height * .2);
    await expect(selected, 'a click on empty space: nothing selected').toHaveCount(0);
    await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
    await expect(selected, 'a click on the Ball: the Ball selected').toHaveText([ball]);
    held = false;
    await idle(page);
    expect((await said()).filter(line => /Something went wrong/.test(line))).toEqual([]);
  });
});

// Offline, the Cage's code cannot be fetched: said so, and tried again by itself at the end of each wait (1 s, 2 s, 4 s:
// one redraw each), failing while the computer stays offline. When the network comes back the Cage tries again at once,
// not at the end of the wait under way (8 s, from about 7 s after it was added), and is drawn (the final review of 22
// December, walk finding 2).
test('offline, a Cage says so and tries again, and when the network comes back it tries again at once and is drawn', async ({ page, context }) => {
  test.setTimeout(180_000);
  await start(page);
  await key(page, 'Control+a'); await key(page, 'Delete');
  await context.setOffline(true);
  const added = Date.now();
  await clickControl(page, '[data-add-cage="box"]');
  await expect(page.locator('#status')).toContainText('could not be fetched: this computer is offline');
  // Through the waits of 1, 2 and 4 seconds, into the 8 seconds' wait.
  await page.waitForTimeout(Math.max(0, added + 8_500 - Date.now()));
  expect(await drawn(page)).toBe('0');
  await context.setOffline(false);
  const back = Date.now();
  await expect.poll(() => drawn(page), { timeout: 120_000, message: 'the Cage drawn' }).toBe('1');
  expect(Date.now() - back, 'drawn only at the end of the wait under way, not at once').toBeLessThan(5_000);
  await expect(page.locator('#status')).toHaveText('Cage · The cage helper made its form after all, and it takes part.');
});

// A Cage in the helper's trouble deleted, or its addition undone, leaves its wait behind it: at the wait's end, or as the
// network comes back, the page is drawn once, and the footer said "The cage helper made its form after all, and it takes
// part." with no Cage on the page (the helper verifier of 22 December). It is never said to have come; and its trouble
// line, which stayed in the footer until the page's next message, now goes with it, and comes back with it where an
// Undo brings it back still in that trouble (held in Node by scripts/cage-trouble.test.mjs). (This test held the line
// staying after the deletion, three times: those now hold the empty footer.)
test('a Cage in the helper\'s trouble deleted, or its addition undone, is never said to have come, and its trouble line goes with it', async ({ page }) => {
  test.setTimeout(120_000);
  let asked = 0;
  await page.route('**/assets/cage-client-*.js', route => { asked++; return route.abort('connectionrefused'); });
  await start(page);
  await key(page, 'Control+a'); await key(page, 'Delete');
  const said = await lines(page), trouble = 'Cage · The Cage\'s code could not be fetched just now, so it takes no part until it tries again.';
  const added = Date.now();
  await clickControl(page, '[data-add-cage="box"]');
  await expect(page.locator('#status')).toHaveText(trouble);
  await key(page, 'Delete');
  await expect(cages(page)).toHaveCount(0);
  await expect(page.locator('#status'), 'its trouble line gone with it').toHaveText('');
  // Past the end of the wait under way as it was deleted (a second, or two once it had tried again). (Any word said later
  // is still read below, with every other line said.)
  await page.waitForTimeout(Math.max(0, added + 4_500 - Date.now()));
  await expect(page.locator('#status')).toHaveText('');
  // Brought back by Undo, it tries again at once, and is in trouble again; its addition then undone, the network comes
  // back during its next wait.
  const before = { asked, lines: (await said()).length };
  await page.keyboard.press('Control+z');
  await expect.poll(async () => asked > before.asked && (await said()).slice(before.lines).includes(trouble), { message: 'tried again once brought back' }).toBe(true);
  await page.keyboard.press('Control+z');
  await expect(cages(page)).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForTimeout(1_000);
  await expect(page.locator('#status')).toHaveText('');
  expect((await said()).filter(line => /made its form after all/.test(line)), 'said to have come').toEqual([]);
});

// The same Cage deleted while its retry is on its way: the Cage's code, refused once, is asked for again at the end of
// the first wait and held back here until the Cage has been deleted. The request of a deleted Cage is not called off, so
// its form is made all the same once the code comes, and the footer said "The cage helper made its form after all, and
// it takes part." with no such Cage in the scene (the helper's second verifier, 22 December). Now nothing is said: the
// trouble line has gone with the Cage, and the form that comes is no Cage's of the scene. (Each grid the cage helper
// sends the page is counted, so that the test knows when that form has come.)
test('a Cage in the helper\'s trouble deleted while its retry is on its way is not said to have come as that form arrives', async ({ page }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    const Made = window.Worker;
    window.esperCageGrids = 0;
    window.Worker = class extends Made {
      constructor(url, options) {
        super(url, options);
        this.addEventListener('message', ({ data }) => { if (data?.type === 'built' && data.built?.grid) window.esperCageGrids++; });
      }
    };
  });
  let asked = 0, release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route('**/assets/cage-client-*.js', async route => { if (asked++ === 0) return route.abort('connectionrefused'); await held; return route.continue(); });
  await start(page);
  await key(page, 'Control+a'); await key(page, 'Delete');
  const said = await lines(page), trouble = 'Cage · The Cage\'s code could not be fetched just now, so it takes no part until it tries again.';
  await clickControl(page, '[data-add-cage="box"]');
  await expect(page.locator('#status')).toHaveText(trouble);
  await expect.poll(() => asked, { timeout: 15_000, message: 'its retry on its way' }).toBe(2);
  await key(page, 'Delete');
  await expect(cages(page)).toHaveCount(0);
  await expect.soft(page.locator('#status'), 'its trouble line gone with it').toHaveText('');
  release();
  await expect.poll(() => page.evaluate(() => window.esperCageGrids), { timeout: 120_000, message: 'the deleted Cage\'s form made' }).toBe(1);
  await idle(page);
  expect((await said()).filter(line => /made its form after all/.test(line)), 'said to have come').toEqual([]);
  await expect(page.locator('#status')).toHaveText('');
});

test('Esper as one file carries Cages, with the SIMD build of the engine alone, and fetches nothing for them', async ({ page }) => {
  test.setTimeout(180_000);
  const assets = [];
  page.on('request', request => { if (/^https?:/.test(request.url()) && new URL(request.url()).pathname.includes('/assets/')) assets.push(request.url()); });
  // (About 8.4 MB, the owner's answer of 20 December; with the plain build too it was 10.7. About 5.4 since 31 December,
  // its two engines packed. Read from the file the server sends: the browser does not keep a body that large for a test
  // to read.)
  expect((await stat(new URL('../../dist/esper-preview.html', import.meta.url))).size).toBeLessThan(6_000_000);
  await page.goto('./esper-preview.html');
  await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await key(page, 'Control+a'); await key(page, 'Delete');
  await clickControl(page, '[data-add-cage="box"]');
  await expect.poll(() => drawn(page), { timeout: 120_000, message: 'the Cage drawn' }).toBe('1');
  expect(assets, 'fetched from the site\'s files').toEqual([]);
});
