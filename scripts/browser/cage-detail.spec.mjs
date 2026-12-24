import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { clickControl, revealControl, closeWorkspaceSheets } from './workspace-actions.mjs';

// A Cage's Detail in the Inspector on the page (options.ts, cage-detail.ts), its grids made by the cage helper: the
// list waits for a new Cage's form, then shows Balanced; Fine on the Rounded box gives its grid step and the Shell walls
// that hold there; and on the Needle (a lab file), Extra fine is said beforehand to show more on screen than it exports,
// and said again once chosen. Drawn small: nothing here needs a large view.
test.use({ viewport: { width: 1024, height: 768 }, deviceScaleFactor: .25 });
const canvas = page => page.locator('#viewport > canvas');
async function idle(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 60_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function key(page, shortcut) { await closeWorkspaceSheets(page); await canvas(page).focus(); await page.keyboard.press(shortcut); await idle(page); }

test('a Cage\'s Detail: Fine on the Rounded box gives its hint, and Extra fine on the Needle says what it exports', async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await key(page, 'Control+a'); await key(page, 'Delete');
  const detail = page.locator('#cage-detail'), hint = page.locator('#cage-detail-hint'), note = page.locator('#cage-detail-note');
  const rows = page.locator('#object-list button[data-object-id]');
  await clickControl(page, '[data-add-cage="box"]');
  await expect(rows.filter({ hasText: 'Rounded box' })).toHaveCount(1);
  await rows.filter({ hasText: 'Rounded box' }).click();
  await revealControl(page, detail);
  await expect(detail).toBeEnabled({ timeout: 60_000 });
  await expect(detail).toHaveValue('balanced');
  await expect(hint).toHaveText('Grid step 0.40 mm · Shell walls from about 1.0 mm hold');
  await detail.selectOption('fine');
  await expect(detail).toBeEnabled({ timeout: 60_000 });
  await expect(hint).toHaveText('Grid step 0.30 mm · Shell walls from about 0.7 mm hold');
  await expect(note).toBeHidden();
  // The Needle in its place, from the cage lab's file.
  await key(page, 'Control+a'); await key(page, 'Delete');
  const needle = readFileSync(new URL('../../cage/examples/needle.esper', import.meta.url));
  await page.locator('#stl-file').setInputFiles({ name: 'needle.esper', mimeType: 'application/json', buffer: needle });
  await expect(rows).toHaveCount(1, { timeout: 30_000 });
  await rows.first().click();
  await revealControl(page, detail);
  await expect(detail).toBeEnabled({ timeout: 60_000 });
  await expect(note).toHaveText(/^Extra fine would show more on screen than it exports: this Cage is too bulky for the mesher \(8 million cells\)/);
  await detail.selectOption('extra-fine');
  await expect(detail).toBeEnabled({ timeout: 90_000 });
  await expect(note).toHaveText(/^Extra fine shows more on screen than it exports: .* no finer than Fine's \d+\. For the finest export choose Fine\.$/);
});

// A level the cage helper cannot make, in the page. A stand-in in front of the helper answers for Extra fine as the
// helper does when its engine stops part way (cage-build.ts): asked for exactly, as a level chosen in the Inspector is,
// it is refused; asked for as any other settle, it is built at Fine with a note. Each settle asked for is recorded.
const WHY = 'the cage engine stopped part way, perhaps for want of memory';
const STEP = 'Grid step 0.40 mm · Shell walls from about 1.0 mm hold';
const helperWithoutExtraFine = page => page.addInitScript(why => {
  const Made = window.Worker;
  window.esperCageSettles = [];
  window.Worker = class extends Made {
    constructor(url, options) {
      super(url, options);
      let heard = null;
      const lowered = new Set(), send = message => super.postMessage(message);
      Object.defineProperty(this, 'onmessage', { configurable: true, get: () => heard, set: value => { heard = value; } });
      this.addEventListener('message', event => {
        if (event.data?.type === 'built' && lowered.delete(event.data.id)) event.data.built.short = `Extra fine could not be made (${why})`;
        heard?.call(this, event);
      });
      this.postMessage = (message, ...rest) => {
        if (message?.type !== 'build' || !message.model || message.pixel) return super.postMessage(message, ...rest);
        window.esperCageSettles.push(`${message.factor === 2 ? 'Extra fine' : message.factor ? 'Fine' : 'Balanced'}${message.exact ? ', exactly' : ''}`);
        if (message.factor !== 2) return send(message);
        if (message.exact) { setTimeout(() => heard?.call(this, { data: { type: 'error', id: message.id, error: why } }), 30); return undefined; }
        lowered.add(message.id);
        return send({ ...message, factor: 4 / 3 });
      };
    }
  };
}, WHY);
const settles = page => page.evaluate(() => window.esperCageSettles);
/** The page opened, its starting scene cleared. */
async function emptied(page) {
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await key(page, 'Control+a'); await key(page, 'Delete');
}

// Chosen in the Inspector, a level that cannot be made is put back and said, and asked for once, exactly. At a quiet
// moment the page's meshing is the first to look at the scene after the choice, at its own copy of the Cage: before, it
// found no choice there and asked as for any settle, so the Cage was built at Fine, with "Built at Fine: …" under the
// list, which stayed at Extra fine. Chosen as soon as the list allows, the page's meshing still at work on the form just
// made, the Inspector looks first, at the Cage itself: before, the level was put back, after being asked for twice.
// (Both are held in Node by scripts/cage-detail-inspector.test.mjs and scripts/cage-levels.test.mjs.)
for (const [when, quiet] of [['at a quiet moment', true], ['as soon as the list allows', false]]) {
  test(`a level the helper cannot make, chosen in the Inspector ${when}, is put back and said, and asked for once`, async ({ page }) => {
    test.setTimeout(150_000);
    await helperWithoutExtraFine(page);
    await emptied(page);
    const detail = page.locator('#cage-detail'), hint = page.locator('#cage-detail-hint'), note = page.locator('#cage-detail-note');
    const box = page.locator('#object-list button[data-object-id]').filter({ hasText: 'Rounded box' });
    await clickControl(page, '[data-add-cage="box"]');
    await expect(box).toHaveCount(1);
    await box.click();
    await revealControl(page, detail);
    await expect(detail).toBeEnabled({ timeout: 60_000 });
    await expect(detail).toHaveValue('balanced');
    if (quiet) await idle(page);
    await detail.selectOption('extra-fine');
    await expect(note).toHaveText(`Extra fine could not be made: ${WHY}. The Cage stays at Balanced.`, { timeout: 60_000 });
    await expect(detail).toBeEnabled();
    await expect(detail).toHaveValue('balanced');
    await expect(hint).toHaveText(STEP);
    await idle(page);
    expect(await settles(page)).toEqual(['Balanced', 'Extra fine, exactly']);
  });
}

// Chosen for two Cages together, both go back, and the words speak of both (before, where the put back came, "The Cage
// stays at Balanced.").
test('a level the helper cannot make, chosen for two Cages, is put back for both, and the words speak of both', async ({ page }) => {
  test.setTimeout(150_000);
  await helperWithoutExtraFine(page);
  await emptied(page);
  const detail = page.locator('#cage-detail'), note = page.locator('#cage-detail-note'), rows = page.locator('#object-list button[data-object-id]');
  await clickControl(page, '[data-add-cage="box"]');
  await expect(rows).toHaveCount(1);
  await clickControl(page, '[data-add-cage="handle"]');
  await expect(rows).toHaveCount(2);
  await idle(page);
  await key(page, 'Control+a');
  await revealControl(page, detail);
  await expect(detail).toBeEnabled({ timeout: 60_000 });
  await expect(detail).toHaveValue('balanced');
  await detail.selectOption('extra-fine');
  await expect(note).toHaveText(`Extra fine could not be made: ${WHY}. The Cages stay at Balanced.`, { timeout: 60_000 });
  await expect(detail).toBeEnabled();
  await expect(detail).toHaveValue('balanced');
  await idle(page);
  expect((await settles(page)).filter(asked => asked.startsWith('Extra fine')), 'Extra fine asked for once for each Cage, exactly').toEqual(['Extra fine, exactly', 'Extra fine, exactly']);
});

// A hidden Cage is said to take no part for as long as it is hidden, its grid's step beside the words (before, the step
// alone once its grid was made, which the scene's own form has made at once).
test('a hidden Cage\'s hint stays while it is hidden, its grid\'s step beside it', async ({ page }) => {
  test.setTimeout(150_000);
  await emptied(page);
  const detail = page.locator('#cage-detail'), hint = page.locator('#cage-detail-hint');
  const box = page.locator('#object-list button[data-object-id]').filter({ hasText: 'Rounded box' });
  await clickControl(page, '[data-add-cage="box"]');
  await expect(box).toHaveCount(1);
  await box.click();
  await revealControl(page, detail);
  await expect(detail).toBeEnabled({ timeout: 60_000 });
  await expect(hint).toHaveText(STEP);
  const eye = `[data-object-visibility="${await box.getAttribute('data-object-id')}"]`;
  await clickControl(page, eye); await idle(page);
  await box.click();
  await revealControl(page, detail);
  await expect(hint).toHaveText(`Hidden: it takes no part until it is shown · ${STEP}`);
  // Shown again: the step alone.
  await clickControl(page, eye); await idle(page);
  await box.click();
  await expect(hint).toHaveText(STEP);
});
