import { clickControl, revealControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { importNativePrimitive } from './native-primitive.mjs';
import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { binarySTL, boxTriangles, meshStatistics, stlTriangles } from '../volume-experiment-fixtures.mjs';

const canvas = page => page.locator('#viewport > canvas');
const rows = page => page.locator('#object-list button[data-object-id]');
const row = (page, name) => rows(page).filter({ hasText: name });
async function idle(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function start(page) {
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  if (await page.locator('#ao').getAttribute('aria-pressed') === 'true') await clickControl(page, '#ao');
  await canvas(page).focus(); await page.keyboard.press('Control+a'); await page.keyboard.press('Delete'); await idle(page);
  await closeWorkspaceSheets(page);
}
async function edit(page, id, value) {
  if (id.startsWith('volume-') && id !== 'volume-memory-limit-mb') await page.locator('#volume-advanced').evaluate(element => element.open = true);
  const input = page.locator(`#${id}`); await revealControl(page, input); await input.fill(String(value)); await input.press('Enter'); await idle(page);
}
async function download(page, id) {
  const received = page.waitForEvent('download', { timeout: 120_000 }); await clickControl(page, `#${id}`);
  const bytes = await readFile(await (await received).path()); await idle(page); return bytes;
}
async function failedVolume(page, name = 'Cube 1') {
  await importNativePrimitive(page, 'cube', name); await clickControl(page, '#convert-volume'); await idle(page);
  await expect(page.locator('#volume-options')).toBeVisible();
  await edit(page, 'volume-voxel-size', .00001);
  await expect(page.locator('#status')).toContainText(/limit|budget|larger voxels/i);
}

// Hold real worker requests at their dispatch boundary. This makes locking
// assertions deterministic without adding debug controls to the application.
async function installWorkerHold(page) {
  await page.addInitScript(() => {
    window.__heldMeshRequests = [];
    window.__holdMeshRequests = false;
    const Original = Worker;
    window.Worker = class extends Original {
      postMessage(...args) {
        const message = args[0];
        if (window.__holdMeshRequests && (message.type === 'mesh' || message.task?.kind === 'repair')) {
          window.__heldMeshRequests.push(() => super.postMessage(...args)); return;
        }
        return super.postMessage(...args);
      }
    };
    window.__releaseMeshRequests = () => {
      window.__holdMeshRequests = false;
      const pending = window.__heldMeshRequests.splice(0);
      for (const send of pending) send();
    };
  });
}
async function hold(page) { await page.evaluate(() => { window.__holdMeshRequests = true; }); }
async function release(page) { await page.evaluate(() => window.__releaseMeshRequests()); await idle(page); }
async function assertImportLocked(page, count) {
  await expect.poll(() => page.evaluate(() => window.__heldMeshRequests.length)).toBeGreaterThan(0);
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'true');
  for (const id of ['import-stl', 'export-stl', 'convert-volume', 'repair-mesh']) await expect(page.locator(`#${id}`)).toBeDisabled();
  await page.locator('#stl-file').setInputFiles({ name: 'Unexpected import.stl', mimeType: 'model/stl', buffer: binarySTL(boxTriangles()) });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  await expect(rows(page)).toHaveCount(count);
  await expect(row(page, 'Unexpected import')).toHaveCount(0);
  await expect(page.locator('#stl-file')).toHaveValue('');
}

test('failed unrelated volumes do not block ordinary or selected analytic STL export', async ({ page }) => {
  test.setTimeout(180_000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await start(page); await failedVolume(page);
  await importNativePrimitive(page, 'cube', 'Cube 2'); await idle(page);
  await expect(canvas(page)).toHaveAttribute('aria-label', /Cube 2/);
  const ordinary = meshStatistics(stlTriangles(await download(page, 'export-stl')), 0);
  expect(ordinary.triangles).toBe(12); expect(ordinary.nonManifoldEdges).toBe(0);
  expect(ordinary.dimensions[0]).toBeCloseTo(2 / Math.sqrt(3), 5);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  // (In millimetres: a new ball 50 across, so lengths 25 times the plain units these were, its volume 25³ times.)
  await edit(page, 'channel-px', 100);
  const analytic = meshStatistics(stlTriangles(await download(page, 'export-stl')), 0);
  expect(analytic.nonManifoldEdges).toBe(0); expect(analytic.degenerateTriangles).toBe(0);
  expect(analytic.signedVolume).toBeGreaterThan(4 * 25 ** 3); expect(analytic.signedVolume).toBeLessThan(4.25 * 25 ** 3);
  expect(Math.abs(analytic.min[0] - 75)).toBeLessThan(25 * .005); expect(Math.abs(analytic.max[0] - 125)).toBeLessThan(25 * .005);
  await expect(page.locator('#status')).toContainText('Exported'); expect(errors).toEqual([]);
});

test('project opening preserves generation warnings and new objects receive unique names', async ({ page }) => {
  test.setTimeout(180_000);
  await start(page); await failedVolume(page, 'SDF Cube 1');
  const project = await download(page, 'save-project');
  // A fresh session resets name counters; loaded names still have to reserve
  // their labels even when the object is now a volume or was renamed earlier.
  await page.reload(); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  await page.locator('#project-file').setInputFiles({ name: 'failed-volume.esper', mimeType: 'application/json', buffer: project });
  await expect(page.locator('#status')).toContainText('Opened failed-volume.esper');
  await expect(page.locator('#status')).toContainText('needs attention'); await idle(page);
  await expect(page.locator('#open-project')).toBeEnabled();
  await clickControl(page, '[data-add-sdf=cube]'); await idle(page);
  await expect(rows(page)).toHaveCount(2); await expect(row(page, 'SDF Cube 1')).toHaveCount(1); await expect(row(page, 'SDF Cube 2')).toHaveCount(1);
});

test('repair, conversion and export lock STL imports until the operation completes', async ({ page }) => {
  test.setTimeout(180_000);
  await installWorkerHold(page); await start(page); await importNativePrimitive(page, 'cube');
  await hold(page); await clickControl(page, '#repair-mesh'); await assertImportLocked(page, 1); await release(page);
  await expect(page.locator('#status')).toContainText(/already closed|no repair needed/i);
  await hold(page); await clickControl(page, '#convert-volume'); await assertImportLocked(page, 1); await release(page);
  await expect(page.locator('#volume-options')).toBeVisible();
  const exported = page.waitForEvent('download', { timeout: 120_000 });
  await hold(page); await clickControl(page, '#export-stl'); await assertImportLocked(page, 1); await release(page); await exported;
  await expect(rows(page)).toHaveCount(1); await expect(page.locator('#import-stl')).toBeEnabled();
});
