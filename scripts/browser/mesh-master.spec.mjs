import { clickControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

// Mesh Master in the app: what Export STL would write, cleaned and decimated
// in its worker, shown in the viewport, checked for printing at the count
// chosen, then exported or baked. The decimation itself is tested in Node
// (mesh-master.test.mjs) and Rust (meshmaster.rs).
const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await use(page);
    expect(errors, 'Mesh Master should not emit browser errors').toEqual([]);
  },
});
const row = (page, name) => page.locator('#object-list button[data-object-id]').filter({ hasText: name });
// (Two minutes, as the other files wait: a slow CI machine has taken four times what one here takes.)
async function settled(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
}
async function start(page) {
  await page.goto('./');
  await expect(page.locator('#scale')).toBeEnabled();
  await settled(page);
  await closeWorkspaceSheets(page);
}
const report = page => page.locator('#mm-report');
async function checked(page) {
  await expect(report(page)).not.toHaveAttribute('data-state', 'busy', { timeout: 60_000 });
  await expect(report(page)).toHaveAttribute('data-state', 'pass');
}
async function slide(page, at) {
  await page.locator('#mm-slider').evaluate((slider, value) => {
    slider.value = String(value);
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    slider.dispatchEvent(new Event('change', { bubbles: true }));
  }, at);
}

test('Mesh Master decimates an SDF shape to a print-ready mesh at any count, then exports and bakes it', async ({ page }) => {
  test.setTimeout(240_000);
  await start(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await settled(page);
  await clickControl(page, '#mesh-master');
  const panel = page.locator('#mesh-master-panel');
  await expect(panel).toBeVisible();
  await expect(page.locator('#mm-target')).toBeVisible({ timeout: 120_000 });
  await checked(page);
  await expect(page.locator('#mm-source')).toContainText('SDF Sphere 1');
  await expect(page.locator('#mm-cleaned')).toContainText('Cleaned to');
  // The viewport shows Mesh Master's mesh, not the scene.
  await expect(page.locator('#viewport')).toHaveAttribute('data-mesh-master', '1');
  const most = Number(await page.locator('#mm-count').inputValue());
  expect(most).toBeGreaterThan(10_000);
  // A tenth, typed: the step with at least that many triangles.
  await page.locator('#mm-count').fill(String(Math.round(most / 10)));
  await page.locator('#mm-count').press('Enter');
  await checked(page);
  const chosen = Number(await page.locator('#mm-count').inputValue());
  expect(chosen).toBeGreaterThanOrEqual(Math.round(most / 10));
  expect(chosen).toBeLessThan(most / 5);
  await expect(report(page)).toContainText(`Print ready · ${chosen.toLocaleString()} triangles`);
  // The slider's far end: the fewest, still print ready.
  await slide(page, 1000);
  await checked(page);
  expect(Number(await page.locator('#mm-count').inputValue())).toBeLessThan(50);
  await slide(page, 500);
  await checked(page);
  const halfway = Number(await page.locator('#mm-count').inputValue());
  expect(halfway).toBeGreaterThan(50); expect(halfway).toBeLessThan(most);
  // Export STL writes exactly those triangles.
  const pending = page.waitForEvent('download', { timeout: 60_000 });
  await page.locator('#mm-export').click();
  const bytes = await readFile(await (await pending).path());
  expect(bytes.readUInt32LE(80)).toBe(halfway);
  expect(bytes.length).toBe(84 + 50 * halfway);
  // Bake: a new mesh object; Escape closes and the scene shows again.
  await page.locator('#mm-bake').click();
  await expect(report(page)).toContainText('Baked');
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(page.locator('#viewport')).toHaveAttribute('data-mesh-master', '0');
  await expect(row(page, `SDF Sphere 1 · ${halfway.toLocaleString()} triangles`)).toHaveCount(1);
  await expect(page.locator('#mesh-master')).toBeEnabled();
});

test('closing Mesh Master while it prepares stops it and leaves the scene as it was', async ({ page }) => {
  test.setTimeout(180_000);
  await start(page);
  await clickControl(page, '[data-add-sdf=torus]'); await settled(page);
  const rows = await page.locator('#object-list button[data-object-id]').count();
  await clickControl(page, '#mesh-master');
  await expect(report(page)).toHaveAttribute('data-state', 'busy');
  await page.locator('#mm-close').click();
  await expect(page.locator('#mesh-master-panel')).toBeHidden();
  await expect(page.locator('#mesh-master')).toBeEnabled({ timeout: 60_000 });
  // It opens again and finishes.
  await clickControl(page, '#mesh-master');
  await expect(page.locator('#mm-target')).toBeVisible({ timeout: 120_000 });
  await checked(page);
  await page.locator('#mm-close').click();
  await expect(page.locator('#object-list button[data-object-id]')).toHaveCount(rows);
});
