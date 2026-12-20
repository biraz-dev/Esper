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
