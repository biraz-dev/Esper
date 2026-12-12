import { clickControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { binarySTL, boxTriangles, meshStatistics } from '../volume-experiment-fixtures.mjs';

const canvas = page => page.locator('#viewport > canvas');
const row = (page, name) => page.locator('#object-list button[data-object-id]').filter({ hasText: name });
async function idle(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function start(page, positions, name) {
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#ao').getAttribute('aria-pressed') === 'true') await clickControl(page, '#ao');
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await canvas(page).focus(); await page.keyboard.press('Control+a'); await page.keyboard.press('Delete'); await idle(page);
  await page.locator('#stl-file').setInputFiles({ name: `${name}.stl`, mimeType: 'model/stl', buffer: binarySTL(positions) });
  await expect(row(page, name)).toBeVisible(); await idle(page);
  await closeWorkspaceSheets(page);
}
async function project(page) {
  const pending = page.waitForEvent('download'); await clickControl(page, '#save-project');
  return JSON.parse((await readFile(await (await pending).path())).toString());
}
function geometry(document, index) {
  const bytes = Buffer.from(document.geometries[index].positions, 'base64');
  return Float32Array.from({ length: bytes.length / 4 }, (_, i) => bytes.readFloatLE(i * 4));
}
function openCylinder(sides) {
  const lower = [], upper = [], positions = [];
  for (let i = 0; i < sides; i++) {
    const angle = i * Math.PI * 2 / sides, x = Math.cos(angle), z = Math.sin(angle);
    lower.push([x, -1, z]); upper.push([x, 1, z]);
  }
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    for (const point of [lower[i], upper[i], upper[next], lower[i], upper[next], lower[next], [0, -1, 0], lower[i], lower[next]]) positions.push(...point);
  }
  return new Float32Array(positions);
}

test('a simple 430-edge opening repairs, preserves the source, and converts to NanoVDB', async ({ page }) => {
  test.setTimeout(180_000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const original = openCylinder(430), name = '430-edge opening';
  await start(page, original, name);
  await clickControl(page, '#repair-mesh'); await idle(page);
  await expect(page.locator('#status')).toContainText('Mesh repaired');
  const document = await project(page), object = document.scene.objects.find(object => object.name === name);
  expect(object.repair.report.closed).toBe(true); expect(object.repair.report.filledHoles).toBe(1);
  expect(object.repair.report.boundaryEdges).toBe(0);
  expect(Array.from(geometry(document, object.repair.originalGeometry))).toEqual(Array.from(original));
  const statistics = meshStatistics(geometry(document, object.geometry), 0);
  expect(statistics.nonManifoldEdges).toBe(0); expect(statistics.degenerateTriangles).toBe(0);
  expect(Math.abs(statistics.signedVolume - 2 * Math.PI)).toBeLessThan(.001);
  await clickControl(page, '#convert-volume'); await idle(page);
  await expect(page.locator('#volume-options')).toBeVisible();
  await expect(page.locator('#volume-metrics')).toContainText('Volume data');
  await expect(page.locator('#status')).not.toContainText(/Unable|Keeping the last successful mesh/);
  expect(errors).toEqual([]);
});

test('an oversized opening reports its cap limit and preserves the source', async ({ page }) => {
  test.setTimeout(120_000);
  const original = openCylinder(1025), name = 'Oversized opening';
  await start(page, original, name);
  await clickControl(page, '#repair-mesh'); await idle(page);
  await expect(page.locator('#status')).toContainText('Repair incomplete');
  await expect(page.locator('#status')).toContainText(/1025 edges.*1024|1,025 edges.*1,024/);
  await expect(page.locator('#status')).toContainText(/cap limit|limit/);
  const document = await project(page), object = document.scene.objects.find(object => object.name === name);
  expect(object.repair).toBeUndefined();
  expect(Array.from(geometry(document, object.geometry))).toEqual(Array.from(original));
});

test('a nonplanar opening reports why it was skipped instead of only an edge count', async ({ page }) => {
  test.setTimeout(120_000);
  const cube = boxTriangles(2, 2, 2), original = new Float32Array(cube.length - 36);
  original.set(cube.subarray(18, 36)); original.set(cube.subarray(54), 18);
  const name = 'Nonplanar opening'; await start(page, original, name);
  await clickControl(page, '#repair-mesh'); await idle(page);
  await expect(page.locator('#status')).toContainText('Repair incomplete');
  await expect(page.locator('#status')).toContainText(/too nonplanar|too non-planar/i);
  await expect(page.locator('#status')).toContainText(/Original mesh preserved/);
  const document = await project(page), object = document.scene.objects.find(object => object.name === name);
  expect(object.repair).toBeUndefined();
  expect(Array.from(geometry(document, object.geometry))).toEqual(Array.from(original));
});
