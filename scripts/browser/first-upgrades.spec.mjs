import { test as base, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { binarySTL, boxTriangles, meshStatistics, stlTriangles } from '../volume-experiment-fixtures.mjs';
import { clickControl, revealControl, closeWorkspaceSheets } from './workspace-actions.mjs';

const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await use(page);
    expect(errors, 'The first-round modeling upgrades must not emit browser errors').toEqual([]);
  },
});
const canvas = page => page.locator('#viewport > canvas');
const row = (page, name) => page.locator('#object-list button[data-object-id]').filter({ hasText: name });
const object = (document, name) => document.scene.objects.find(entry => entry.name === name);
async function idle(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function key(page, shortcut) {
  await closeWorkspaceSheets(page); await canvas(page).focus(); await page.keyboard.press(shortcut); await idle(page);
}
async function start(page) {
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#ao').getAttribute('aria-pressed') === 'true') await clickControl(page, '#ao');
  await key(page, 'Control+a'); await key(page, 'Delete');
}
async function edit(page, id, value) {
  const input = await revealControl(page, `#${id}`); await input.fill(String(value)); await input.press('Enter'); await idle(page);
}
async function download(page, selector) {
  const pending = page.waitForEvent('download', { timeout: 120_000 }); await clickControl(page, selector);
  const bytes = await readFile(await (await pending).path()); await idle(page); return bytes;
}
async function project(page) { return JSON.parse((await download(page, '#save-project')).toString()); }
function closedStatistics(bytes) {
  const statistics = meshStatistics(stlTriangles(bytes), 0);
  expect(statistics.triangles).toBeGreaterThan(0);
  expect(statistics.nonManifoldEdges, 'The exported Float32 coordinates must close without reader repair').toBe(0);
  expect(statistics.degenerateTriangles).toBe(0); expect(statistics.signedVolume).toBeGreaterThan(0);
  return statistics;
}
async function topView(page) {
  await closeWorkspaceSheets(page); await page.getByRole('button', { name: 'Top view', exact: true }).dispatchEvent('click');
  if (await page.locator('#grid').getAttribute('aria-pressed') === 'true') await clickControl(page, '#grid');
  await closeWorkspaceSheets(page); await key(page, 'f');
}
async function centerBrightness(page) {
  const png = (await canvas(page).screenshot()).toString('base64');
  return page.evaluate(async data => {
    const image = new Image(); image.src = `data:image/png;base64,${data}`; await image.decode();
    const copy = document.createElement('canvas'); copy.width = image.width; copy.height = image.height;
    const context = copy.getContext('2d'); context.drawImage(image, 0, 0);
    const pixels = context.getImageData(Math.round(copy.width / 2) - 12, Math.round(copy.height / 2) - 12, 25, 25).data;
    let total = 0;
    for (let i = 0; i < pixels.length; i += 4) total += (pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3;
    return total / (pixels.length / 4);
  }, png);
}

for (const [name, button, countField] of [['Radial', '#add-radial', '#radial-count'], ['Circle', '#add-circle', '#curve-copies']]) {
  test(`default ${name} repeats the full-detail SDF sphere eight times and exports the displayed array`, async ({ page }) => {
    test.setTimeout(240_000); await start(page);
    await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
    await expect(page.locator('#sdf-resolution')).toHaveText('Medium');
    await topView(page);
    const before = closedStatistics(await download(page, '#export-stl'));
    const filledCenter = await centerBrightness(page); expect(filledCenter).toBeGreaterThan(100);
    await clickControl(page, button); await idle(page);
    await expect(page.locator(countField)).toHaveValue('8');
    await expect(page.locator('#status')).not.toContainText(/skipped|2,000,000|exceeds/i);
    await row(page, 'SDF Sphere 1').click(); await topView(page);
    // The real rendered array has an empty center, unlike its source sphere.
    expect(await centerBrightness(page)).toBeLessThan(filledCenter * .6);
    const repeated = closedStatistics(await download(page, '#export-stl'));
    expect(repeated.triangles / before.triangles).toBeCloseTo(8, 1);
    expect(repeated.signedVolume / before.signedVolume).toBeCloseTo(8, 2);
    // (In millimetres: a new ball 50 across, so 25 times the plain units these were.)
    expect(repeated.dimensions[0]).toBeGreaterThan(25 * 5.9); expect(repeated.dimensions[2]).toBeGreaterThan(25 * 5.9);
    expect(Math.abs(repeated.dimensions[1] - 50)).toBeLessThan(25 * .005);
    await expect(page.locator('#sdf-resolution')).toHaveText('Medium');
    const saved = await download(page, '#save-project'), document = JSON.parse(saved.toString());
    const source = object(document, 'SDF Sphere 1'), array = object(document, `${name} 1`);
    expect(source.kind).toBe('sdf-sphere');
    if (name === 'Radial') { expect(array.radial.count).toBe(8); expect(source.parentId).toBe(array.id); }
    else { expect(array.curve.copies).toBe(8); expect(array.parentId).toBe(source.id); }
    await page.reload(); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
    await page.locator('#project-file').setInputFiles({ name: 'Eight copies.esper', mimeType: 'application/json', buffer: saved });
    await idle(page); await expect(row(page, `${name} 1`)).toBeVisible();
    await row(page, 'SDF Sphere 1').click();
    const restored = closedStatistics(await download(page, '#export-stl'));
    expect(restored.triangles).toBe(repeated.triangles);
    expect(restored.dimensions).toEqual(repeated.dimensions);
  });
}

test('Drop to floor measures visible surfaces while carrying hidden child transforms and retaining undo', async ({ page }) => {
  test.setTimeout(120_000); await start(page);
  const box = binarySTL(boxTriangles(2, 2, 2));
  for (const [name, y] of [['Root box', 10], ['Hidden box', -100]]) {
    await page.locator('#stl-file').setInputFiles({ name: `${name}.stl`, mimeType: 'model/stl', buffer: box });
    await expect(row(page, name)).toBeVisible(); await idle(page); await edit(page, 'channel-py', y);
  }
  await row(page, 'Hidden box').click(); await row(page, 'Root box').click({ modifiers: ['Control'] }); await key(page, 'p');
  const rootId = await row(page, 'Root box').getAttribute('data-object-id');
  const childId = await row(page, 'Hidden box').getAttribute('data-object-id');
  await expect(row(page, 'Hidden box')).toHaveAttribute('data-parent-id', rootId);
  await page.locator(`[data-object-visibility="${childId}"]`).click(); await idle(page);
  await expect(row(page, 'Hidden box')).toHaveAttribute('data-visible', 'false');
  await row(page, 'Root box').click(); await clickControl(page, '#drop-to-floor'); await idle(page);
  await expect(page.locator('#channel-py')).toHaveValue('1');
  const dropped = await project(page);
  expect(object(dropped, 'Root box').position[1]).toBeCloseTo(1, 8);
  expect(object(dropped, 'Hidden box').position[1]).toBeCloseTo(-109, 8);
  expect(object(dropped, 'Hidden box').hidden).toBe(true);
  const visibleRoot = closedStatistics(await download(page, '#export-stl'));
  expect(visibleRoot.min[1]).toBeCloseTo(0, 8); expect(visibleRoot.dimensions[1]).toBeCloseTo(2, 8);
  await key(page, 'Control+z'); await expect(page.locator('#channel-py')).toHaveValue('10');
  const restored = await project(page);
  expect(object(restored, 'Hidden box').position[1]).toBeCloseTo(-100, 8);
  expect(object(restored, 'Hidden box').hidden).toBe(true);
});

test('a Field on one blended SDF operand exports a watertight solid that can convert back to SDF', async ({ page }) => {
  test.setTimeout(300_000); await start(page);
  // (In millimetres: 25 times the plain units this scene was written in.)
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page); await edit(page, 'channel-px', -8.325);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page); await edit(page, 'channel-px', 10.5);
  await key(page, 'Control+a');
  const baseline = closedStatistics(await download(page, '#export-stl'));
  const original = await project(page);
  await row(page, 'SDF Sphere 1').click(); await clickControl(page, '#add-field'); await idle(page);
  await expect(row(page, 'Field 1')).toHaveAttribute('data-parent-id', await row(page, 'SDF Sphere 1').getAttribute('data-object-id'));
  for (const axis of ['x', 'y', 'z']) await edit(page, `channel-p${axis}`, 0);
  await edit(page, 'field-radius', 250); await edit(page, 'field-ty', 12.5);
  await key(page, 'Control+a');
  const exported = await download(page, '#export-stl'), deformed = closedStatistics(exported);
  expect(deformed.max[1]).toBeGreaterThan(baseline.max[1] + 6.25);
  const current = await project(page);
  expect(current.scene.objects).toHaveLength(3);
  for (const name of ['SDF Sphere 1', 'SDF Sphere 2']) {
    expect(object(current, name).kind).toBe('sdf-sphere');
    expect(object(current, name).sdf).toEqual(object(original, name).sdf);
    expect(object(current, name).position).toEqual(object(original, name).position);
  }
  expect(object(current, 'Field 1').field.translation).toEqual([0, 12.5, 0]);
  await key(page, 'Control+a'); await key(page, 'Delete');
  await page.locator('#stl-file').setInputFiles({ name: 'Deformed union.stl', mimeType: 'model/stl', buffer: exported });
  await expect(row(page, 'Deformed union')).toBeVisible(); await idle(page);
  await clickControl(page, '#convert-volume'); await idle(page);
  await expect(page.locator('#volume-options')).toBeVisible();
  await expect(page.locator('#status')).not.toContainText(/Unable to convert|closed and consistently wound|Keeping the last successful mesh/);
  const reconverted = closedStatistics(await download(page, '#export-stl'));
  expect(reconverted.max[1]).toBeGreaterThan(baseline.max[1] + 5);
});
