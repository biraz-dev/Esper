import { clickControl, revealControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { meshStatistics, stlTriangles } from '../volume-experiment-fixtures.mjs';

const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await use(page);
    expect(errors, 'SDF quality changes must not produce browser errors').toEqual([]);
  },
});
const canvas = page => page.locator('#viewport > canvas');
const triangleCount = async page => Number((await page.locator('#sdf-mesh-count').innerText()).replace(/[^0-9]/g, ''));
async function idle(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function key(page, shortcut) { await closeWorkspaceSheets(page); await canvas(page).focus(); await page.keyboard.press(shortcut); await idle(page); }
async function start(page) {
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  if (await page.locator('#ao').getAttribute('aria-pressed') === 'true') await clickControl(page, '#ao');
  await key(page, 'Control+a'); await key(page, 'Delete');
  await closeWorkspaceSheets(page);
}
async function resolution(page, direction) { await clickControl(page, `#sdf-resolution-${direction}`); await idle(page); }
async function exportClosed(page) {
  const pending = page.waitForEvent('download', { timeout: 120_000 }); await clickControl(page, '#export-stl');
  const bytes = await readFile(await (await pending).path()); await idle(page);
  const stats = meshStatistics(stlTriangles(bytes), 0);
  expect(stats.triangles).toBeGreaterThan(0); expect(stats.nonManifoldEdges).toBe(0);
  expect(stats.degenerateTriangles).toBe(0); expect(stats.signedVolume).toBeGreaterThan(0);
  return stats;
}

test('SDF primitives start with finer detail, resolution controls change real geometry, and exports stay closed', async ({ page }) => {
  test.setTimeout(240_000);
  await start(page); await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await expect(page.locator('#sdf-resolution')).toHaveText('Medium');
  // (In millimetres: a new ball 50 across with a 6 mm blend; lengths 25 times what they were in plain units, its volume 25³ times.)
  await expect(page.locator('#sdf-blend')).toHaveValue('6');
  const medium = await triangleCount(page); expect(medium).toBeGreaterThan(80_000);
  const sphere = await exportClosed(page);
  expect(Math.abs(sphere.signedVolume - 4 * Math.PI / 3 * 25 ** 3)).toBeLessThan(.005 * 25 ** 3);
  expect(Math.abs(sphere.dimensions[0] - 50)).toBeLessThan(.005 * 25);
  await resolution(page, 'up'); const high = await triangleCount(page);
  expect(high).toBeGreaterThan(medium * 1.7);
  await resolution(page, 'up'); await expect(page.locator('#sdf-resolution')).toHaveText('Very high');
  expect(await triangleCount(page)).toBeGreaterThan(high * 1.7);
  await expect(page.locator('#sdf-resolution-up')).toBeDisabled();
  await expect(page.locator('#sdf-mesh-limit')).toBeHidden();
  await resolution(page, 'down'); await resolution(page, 'down'); await resolution(page, 'down');
  await expect(page.locator('#sdf-resolution')).toHaveText('Low');
  expect(await triangleCount(page)).toBeLessThan(medium * .6);
  await expect(page.locator('#sdf-resolution-down')).toBeDisabled();

  // The finer default must retain ordinary closed, printable cube surfaces too.
  await resolution(page, 'up'); await key(page, 'Delete');
  await clickControl(page, '[data-add-sdf=cube]'); await idle(page);
  await expect(page.locator('#sdf-resolution')).toHaveText('Medium');
  const cube = await exportClosed(page);
  // (A new box is 30 mm a side: held as closely, for its size, as the box of 2/√3 it was.)
  const side = 2 / Math.sqrt(3), larger = 30 / side;
  expect(Math.abs(cube.dimensions[0] - 30)).toBeLessThan(.005 * larger);
  expect(Math.abs(cube.signedVolume - 30 ** 3)).toBeLessThan(.005 * larger ** 3);
  await resolution(page, 'up');
  await page.reload(); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await expect(page.locator('#sdf-resolution')).toHaveText('High');
});

test('high-detail Rust worker rebuilds leave the interface and navigation responsive', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    window.__sdfQualityProbe = { frames: 0, jobs: [] };
    const frame = () => { window.__sdfQualityProbe.frames++; requestAnimationFrame(frame); };
    requestAnimationFrame(frame);
    const Original = Worker;
    window.Worker = class extends Original {
      _requests = new Map();
      constructor(...args) {
        super(...args);
        this.addEventListener('message', event => {
          const start = this._requests.get(event.data?.id);
          if (!start) return;
          this._requests.delete(event.data.id);
          window.__sdfQualityProbe.jobs.push({
            resolution: start.resolution, frames: window.__sdfQualityProbe.frames - start.frames,
            elapsedMs: performance.now() - start.time, result: event.data.type,
          });
        });
      }
      postMessage(message, transfer) {
        if (message.type === 'mesh') this._requests.set(message.id, {
          resolution: message.job.settings.resolution, frames: window.__sdfQualityProbe.frames, time: performance.now(),
        });
        return super.postMessage(message, transfer);
      }
    };
  });
  await start(page); await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await resolution(page, 'up');
  const rect = await canvas(page).boundingBox();
  await clickControl(page, '#sdf-resolution-up');
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.mouse.wheel(0, -90);
  await canvas(page).focus(); await page.keyboard.press('w');
  await expect(page.locator('[data-tool=translate]')).toHaveAttribute('aria-pressed', 'true');
  await idle(page);
  const jobs = await page.evaluate(() => window.__sdfQualityProbe.jobs);
  const completed = jobs.filter(job => job.resolution === 4 && job.result === 'result');
  expect(completed.length, 'The actual high-detail geometry worker must complete').toBeGreaterThan(0);
  expect(completed.some(job => job.frames > 0), 'Animation frames must continue during CPU meshing').toBe(true);
  await testInfo.attach('worker-quality-timings', { body: JSON.stringify(jobs, null, 2), contentType: 'application/json' });
  await writeFile(testInfo.outputPath('worker-quality-timings.json'), JSON.stringify(jobs, null, 2));

  // Selection and ordinary transforms still operate on the completed surface.
  await key(page, 'q'); await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click');
  const current = await canvas(page).boundingBox();
  // Material swatches now occupy the lower-left corner. Verify a blank canvas
  // target before testing deselection, so this remains a viewport interaction.
  const blank = { x: current.x + current.width - 32, y: current.y + current.height - 32 };
  expect(await page.evaluate(point => document.elementFromPoint(point.x, point.y) === document.querySelector('#viewport > canvas'), blank)).toBe(true);
  await page.mouse.click(blank.x, blank.y);
  await expect(canvas(page)).toHaveAttribute('data-active-object', '');
  await page.mouse.click(current.x + current.width / 2, current.y + current.height / 2);
  await expect(canvas(page)).toHaveAttribute('data-active-object', /.+/);
  const input = page.locator('#channel-px'); await revealControl(page, input); await input.fill('.3'); await input.press('Enter'); await idle(page);
  await expect(input).toHaveValue('0.3');
  await expect(page.locator('#sdf-resolution')).toHaveText('Very high');
  await expect(page.locator('#status')).not.toContainText(/Unable|Keeping the last successful mesh/);
  await page.screenshot({ path: testInfo.outputPath('sdf-very-high.png') });
});
