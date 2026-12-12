import { clickControl, selectControl, revealControl } from './workspace-actions.mjs';
import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { meshStatistics, stlTriangles } from '../volume-experiment-fixtures.mjs';

async function idle(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function download(page, id) {
  const pending = page.waitForEvent('download', { timeout: 120_000 }); await clickControl(page, `#${id}`);
  return readFile(await (await pending).path());
}
const count = async page => Number((await page.locator('#sdf-mesh-count').innerText()).replace(/[^0-9]/g, ''));

test('Suzanne gains eye detail, preserves the larger allowance, and exports an importable Extra fine volume', async ({ page }, testInfo) => {
  test.setTimeout(300_000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => { window.__qualityTicks = 0; setInterval(() => window.__qualityTicks++, 10); });
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await clickControl(page, '#ao');
  await clickControl(page, '#repair-mesh'); await idle(page);
  await clickControl(page, '#convert-volume'); await idle(page);
  await expect(page.locator('#volume-detail')).toHaveValue('balanced');
  // Shown and exported at the stored detail by default.
  await expect(page.locator('#volume-preview-quality')).toHaveValue('1');
  await expect(page.locator('#volume-export-quality')).toHaveValue('1');
  await expect(page.locator('#volume-memory-limit-mb')).toHaveValue('1024');
  await expect(page.locator('#volume-advanced')).not.toHaveAttribute('open', '');
  const balanced = await count(page); expect(balanced).toBeGreaterThan(100_000);
  await page.screenshot({ path: testInfo.outputPath('suzanne-balanced.png') });
  await selectControl(page, '#volume-detail', 'fast'); await idle(page);
  expect(await count(page)).toBeLessThan(balanced);
  const ticks = await page.evaluate(() => window.__qualityTicks);
  await selectControl(page, '#volume-detail', 'fine'); await idle(page);
  await expect(page.locator('#volume-memory-limit-mb')).toHaveValue('2048');
  await expect(page.locator('#volume-preview-quality')).toHaveValue('1');
  const fine = await count(page); expect(fine).toBeGreaterThan(balanced * 1.5);
  expect(await page.evaluate(() => window.__qualityTicks)).toBeGreaterThan(ticks);
  await selectControl(page, '#volume-preview-quality', '3'); await idle(page);
  expect(await count(page)).toBeLessThan(fine);
  await selectControl(page, '#volume-preview-quality', '1'); await idle(page);
  await selectControl(page, '#volume-detail', 'extra-fine'); await idle(page);
  await expect(page.locator('#volume-memory-limit-mb')).toHaveValue('4096');
  expect(await count(page)).toBeGreaterThan(fine * 1.7);
  await selectControl(page, '#volume-preview-quality', '3'); await idle(page);
  await selectControl(page, '#volume-preview-quality', '1'); await idle(page);
  await expect(page.locator('#volume-memory-limit-mb')).toHaveValue('4096');
  await selectControl(page, '#volume-export-quality', '2'); await idle(page);
  await selectControl(page, '#volume-export-quality', '1'); await idle(page);
  await expect(page.locator('#volume-memory-limit-mb')).toHaveValue('4096');
  const saved = await download(page, 'save-project');
  const document = JSON.parse(saved.toString()), object = document.scene.objects[0];
  expect(object.volume.memoryLimitMB).toBe(4096);
  await page.locator('#project-file').setInputFiles({ name: 'fine-suzanne.esper', mimeType: 'application/json', buffer: saved }); await idle(page);
  await expect(page.locator('#volume-detail')).toHaveValue('extra-fine');
  await expect(page.locator('#volume-memory-limit-mb')).toHaveValue('4096');
  const stl = await download(page, 'export-stl'), exported = meshStatistics(stlTriangles(stl), 0);
  expect(exported.triangles).toBeGreaterThan(400_000); expect(exported.nonManifoldEdges).toBe(0);
  expect(exported.degenerateTriangles).toBe(0); expect(exported.signedVolume).toBeGreaterThan(0);
  await page.screenshot({ path: testInfo.outputPath('suzanne-extra-fine.png') });
  await canvasFocus(page); await page.keyboard.press('Control+a'); await page.keyboard.press('Delete'); await idle(page);
  await page.locator('#stl-file').setInputFiles({ name: 'Extra fine Suzanne.stl', mimeType: 'model/stl', buffer: stl }); await idle(page);
  await expect(page.locator('#object-list')).toContainText('Extra fine Suzanne');
  await clickControl(page, '#convert-volume'); await idle(page);
  await expect(page.locator('#volume-options')).toBeVisible();
  await expect(page.locator('#status')).not.toContainText(/Unable|Keeping the last successful mesh/);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await page.locator('#scale').evaluate(slider => {
    slider.value = '.25'; slider.dispatchEvent(new Event('input', { bubbles: true }));
    slider.dispatchEvent(new Event('change', { bubbles: true }));
  }); await idle(page);
  for (const [axis, value] of [['x', .25], ['y', .25], ['z', .5]]) {
    const input = page.locator(`#channel-p${axis}`); await revealControl(page, input); await input.fill(String(value)); await input.press('Enter'); await idle(page);
  }
  await clickControl(page, '#sdf-subtract'); await idle(page);
  await expect(page.locator('#status')).not.toContainText(/Unable|Keeping the last successful mesh/);
  await canvasFocus(page); await page.keyboard.press('Control+a');
  const cut = meshStatistics(stlTriangles(await download(page, 'export-stl')), 0);
  expect(cut.nonManifoldEdges).toBe(0); expect(cut.degenerateTriangles).toBe(0);
  expect(cut.signedVolume).toBeGreaterThan(0); expect(cut.signedVolume).toBeLessThan(exported.signedVolume);
  expect(errors).toEqual([]);
});

async function canvasFocus(page) { await page.locator('#viewport > canvas').focus(); }
