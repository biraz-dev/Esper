import { clickControl } from './workspace-actions.mjs';
import { test, expect } from '@playwright/test';
import { binarySTL, boxTriangles } from '../volume-experiment-fixtures.mjs';

test('standalone preview runs the actual volume CPU worker without external assets', async ({ page }) => {
  await page.addInitScript(() => {
    window.__previewVolumeMagic = [];
    const NativeWorker = Worker;
    window.Worker = class extends NativeWorker {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', event => {
          for (const buffer of event.data?.buffers ?? []) {
            const grid = buffer.volume?.source?.grid;
            if (grid) window.__previewVolumeMagic.push(
              new DataView(grid.buffer, grid.byteOffset, grid.byteLength).getBigUint64(0, true).toString(16));
          }
        });
      }
    };
  });
  const errors = [], assets = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (/^https?:/.test(request.url()) && new URL(request.url()).pathname.includes('/assets/')) assets.push(request.url());
  });
  await page.goto('./esper-preview.html');
  await expect(page.locator('#scale')).toBeEnabled();
  await page.locator('#stl-file').setInputFiles({
    name: 'Standalone box.stl', mimeType: 'model/stl', buffer: binarySTL(boxTriangles()),
  });
  await expect(page.locator('#convert-volume')).toBeEnabled();
  await clickControl(page, '#convert-volume');
  await expect(page.locator('#volume-options')).toBeVisible();
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await expect(page.locator('#volume-metrics')).toContainText('Volume data');
  expect(await page.evaluate(() => window.__previewVolumeMagic)).toContain('131474a53');
  expect(assets, 'The single-file preview must embed its WASM module and worker').toEqual([]);
  expect(errors).toEqual([]);
});
