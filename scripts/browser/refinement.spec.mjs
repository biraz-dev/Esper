import { clickControl, revealControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const row = (page, name) => page.locator('#object-list button[data-object-id]').filter({ hasText: name });
const canvas = page => page.locator('#viewport > canvas');
// (Two minutes, as the other files wait, not the thirty seconds an expectation has by default.)
async function idle(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function key(page, shortcut) { await closeWorkspaceSheets(page); await canvas(page).focus(); await page.keyboard.press(shortcut); await idle(page); }
async function edit(page, id, value) { const field = page.locator(`#${id}`); await revealControl(page, field); await field.fill(String(value)); await field.press('Enter'); await idle(page); }
async function start(page) {
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  if (await page.locator('#ao').getAttribute('aria-pressed') === 'true') await clickControl(page, '#ao');
  await closeWorkspaceSheets(page);
}
async function project(page) {
  const pending = page.waitForEvent('download'); await clickControl(page, '#save-project');
  return readFile(await (await pending).path());
}

test('Escape cancels Slice, ignores its late result, and preserves source objects and undo', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.__sliceProbe = { hold: false, held: [], terminations: 0 };
    const OriginalWorker = Worker;
    window.Worker = class extends OriginalWorker {
      _listener = null; _sliceIds = new Set();
      constructor(...args) {
        super(...args);
        super.addEventListener('message', event => {
          if (window.__sliceProbe.hold && this._sliceIds.has(event.data?.id)) {
            window.__sliceProbe.held.push(() => this._listener?.(event)); return;
          }
          this._listener?.(event);
        });
      }
      set onmessage(listener) { this._listener = listener; }
      get onmessage() { return this._listener; }
      postMessage(message, transfer) {
        if (message?.job?.cut) this._sliceIds.add(message.id);
        return super.postMessage(message, transfer);
      }
      terminate() { window.__sliceProbe.terminations++; return super.terminate(); }
    };
  });
  await start(page); await key(page, 'Control+a'); await key(page, 'Delete');
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await clickControl(page, '[data-add-sdf=cube]'); await idle(page); await edit(page, 'channel-pz', .6);
  await row(page, 'SDF Sphere 1').click(); await row(page, 'SDF Cube 1').click({ modifiers: ['Control'] });
  const before = JSON.parse((await project(page)).toString());
  await page.evaluate(() => window.__sliceProbe.hold = true);
  await clickControl(page, '#sdf-slice');
  await expect.poll(() => page.evaluate(() => window.__sliceProbe.held.length)).toBeGreaterThan(0);
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'true');
  await page.keyboard.press('Escape'); await idle(page);
  await expect(page.locator('#status')).toContainText('Slice cancelled');
  expect(await page.evaluate(() => window.__sliceProbe.terminations)).toBeGreaterThan(0);
  await page.evaluate(() => {
    window.__sliceProbe.hold = false;
    for (const deliver of window.__sliceProbe.held.splice(0)) deliver();
  });
  await idle(page);
  const after = JSON.parse((await project(page)).toString());
  expect(after.scene).toEqual(before.scene); expect(after.geometries).toEqual(before.geometries);
  await key(page, 'Control+z'); await row(page, 'SDF Cube 1').click();
  await expect(page.locator('#channel-pz')).toHaveValue('0'); // Cancellation did not consume an undo entry.
  await edit(page, 'channel-pz', .6);
  await row(page, 'SDF Sphere 1').click(); await row(page, 'SDF Cube 1').click({ modifiers: ['Control'] });
  await clickControl(page, '#sdf-slice'); await idle(page);
  await expect(row(page, 'SDF Sphere 1 · outside')).toBeVisible();
  await expect(row(page, 'SDF Sphere 1 · inside')).toBeVisible();
  expect(errors).toEqual([]);
});

test('a rejected project open leaves the previous browser recovery available after reload', async ({ page }) => {
  await start(page); await edit(page, 'channel-px', 4);
  await revealControl(page, '#restore-project-recovery'); await expect(page.locator('#restore-project-recovery')).toBeVisible();
  await expect(page.locator('#restore-project-recovery')).toHaveAttribute('aria-busy', 'false');
  await start(page); await expect(page.locator('#channel-px')).toHaveValue('0');
  await page.locator('#project-file').setInputFiles({ name: 'invalid.esper', mimeType: 'application/json', buffer: Buffer.from('{bad JSON') });
  await expect(page.locator('#status')).toContainText('Unable to open project'); await idle(page);
  // Recovery writes are debounced by 600 ms. Give an erroneous write time to
  // complete before verifying the actual stored project, rather than just UI.
  await page.waitForTimeout(900);
  await start(page); await clickControl(page, '#restore-project-recovery'); await idle(page);
  await expect(page.locator('#channel-px')).toHaveValue('4');
});

test('project reading locks edits before the file promise resolves', async ({ page }) => {
  await page.addInitScript(() => {
    // (The file is read as its bytes: project-session.ts.)
    const original = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function() {
      if (this.name !== 'delayed.esper') return original.call(this);
      return new Promise((resolve, reject) => window.__releaseProjectRead = () => original.call(this).then(resolve, reject));
    };
  });
  await start(page); await edit(page, 'channel-px', 3);
  const saved = await project(page);
  await page.locator('#project-file').setInputFiles({ name: 'delayed.esper', mimeType: 'application/json', buffer: saved });
  await expect.poll(() => page.evaluate(() => typeof window.__releaseProjectRead)).toBe('function');
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'true');
  await expect(page.locator('[data-add=suzanne]')).toBeDisabled();
  await expect(page.locator('#save-project')).toBeDisabled();
  await page.evaluate(() => window.__releaseProjectRead()); await idle(page);
  await expect(page.locator('#status')).toContainText('Opened delayed.esper');
  await expect(page.locator('#channel-px')).toHaveValue('3');
  await expect(page.locator('[data-add=suzanne]')).toBeEnabled();
});
