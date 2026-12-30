import { clickControl, revealControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { meshStatistics, stlTriangles } from '../volume-experiment-fixtures.mjs';

const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await use(page);
    expect(errors, 'Visibility changes should not produce browser errors').toEqual([]);
  },
});
const canvas = page => page.locator('#viewport > canvas');
const row = (page, name) => page.locator('#object-list button[data-object-id]').filter({ hasText: name });
const eye = async (page, name) => page.locator(`[data-object-visibility="${await row(page, name).getAttribute('data-object-id')}"]`);
async function idle(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function key(page, shortcut) { await closeWorkspaceSheets(page); await canvas(page).focus(); await page.keyboard.press(shortcut); await idle(page); }
async function edit(page, id, value) {
  const input = page.locator(`#${id}`); await revealControl(page, input); await input.fill(String(value)); await input.press('Enter'); await idle(page);
}
async function start(page, empty = false) {
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  if (await page.locator('#ao').getAttribute('aria-pressed') === 'true') await clickControl(page, '#ao');
  if (empty) { await key(page, 'Control+a'); await key(page, 'Delete'); }
  await closeWorkspaceSheets(page);
}
async function download(page, selector) {
  const pending = page.waitForEvent('download', { timeout: 120_000 }); await clickControl(page, selector);
  const bytes = await readFile(await (await pending).path()); await idle(page); return bytes;
}
async function project(page) { return JSON.parse((await download(page, '#save-project')).toString()); }
async function exported(page) {
  const result = meshStatistics(stlTriangles(await download(page, '#export-stl')), 0);
  expect(result.triangles).toBeGreaterThan(0); expect(result.nonManifoldEdges).toBe(0); expect(result.degenerateTriangles).toBe(0);
  expect(result.signedVolume).toBeGreaterThan(0); return result;
}
async function front(page) {
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click');
  if (await page.locator('#grid').getAttribute('aria-pressed') === 'true') await clickControl(page, '#grid');
  await key(page, 'f');
}
async function centerClick(page) {
  const bounds = await canvas(page).boundingBox(); await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await idle(page);
}

// Read the displayed image, not a DOM flag or an export that independently
// rebuilds source geometry. This catches holes in hidden SDF ownership patches
// and a visible instance retaining stale geometry from its hidden source.
async function surfacePixels(page) {
  const png = (await canvas(page).screenshot()).toString('base64');
  return page.evaluate(async data => {
    const image = new Image(); image.src = `data:image/png;base64,${data}`; await image.decode();
    const output = document.createElement('canvas'); output.width = image.width; output.height = image.height;
    const context = output.getContext('2d'); context.drawImage(image, 0, 0);
    const { width, height } = output, pixels = context.getImageData(0, 0, width, height).data;
    const color = (x, y) => Array.from(pixels.subarray((y * width + x) * 4, (y * width + x) * 4 + 3));
    const patchX = Math.round(width / 2 + height * .18), patchY = Math.round(height * .45);
    let brightness = 0;
    for (let y = patchY - 3; y <= patchY + 3; y++) for (let x = patchX - 3; x <= patchX + 3; x++) brightness += color(x, y).reduce((sum, value) => sum + value, 0) / 3;
    const y = Math.round(height * .44), bright = [];
    for (let x = Math.round(width * .15); x < width * .85; x++) {
      const rgb = color(x, y);
      if (Math.min(...rgb) > 60 && Math.max(...rgb) - Math.min(...rgb) < 50) bright.push(x);
    }
    return { brightness: brightness / 49, span: bright.length ? bright.at(-1) - bright[0] : 0 };
  }, png);
}

test('Outliner eyes and Hide Selection hide actual meshes, prevent viewport picking, and support undo and keyboard showing', async ({ page }) => {
  await start(page); await clickControl(page, '[data-add=suzanne]'); await idle(page);
  await row(page, 'Suzanne 1').click(); await front(page);
  const first = await row(page, 'Suzanne 1').getAttribute('data-object-id'), second = await row(page, 'Suzanne 2').getAttribute('data-object-id');
  await clickControl(page, '#hide-selection'); await idle(page);
  await expect(row(page, 'Suzanne 1')).toHaveAttribute('data-visible', 'false');
  await expect(row(page, 'Suzanne 2')).toHaveAttribute('data-visible', 'true');
  await expect(canvas(page)).toHaveAttribute('data-active-object', '');
  await centerClick(page); await expect(canvas(page)).toHaveAttribute('data-active-object', second);
  await key(page, 'Control+z'); await expect(row(page, 'Suzanne 1')).toHaveAttribute('data-visible', 'true');
  await key(page, 'Control+Shift+z'); await expect(row(page, 'Suzanne 1')).toHaveAttribute('data-visible', 'false');
  await (await eye(page, 'Suzanne 1')).focus(); await page.keyboard.press('Enter'); await idle(page);
  await expect(row(page, 'Suzanne 1')).toHaveAttribute('data-visible', 'true');
  await expect(page.locator('#rename-dialog')).not.toBeVisible();
  await (await eye(page, 'Suzanne 1')).click(); await (await eye(page, 'Suzanne 2')).click(); await idle(page);
  await centerClick(page); await expect(canvas(page)).toHaveAttribute('data-active-object', '');
  await row(page, 'Suzanne 1').click(); await row(page, 'Suzanne 2').click({ modifiers: ['Control'] });
  await expect(page.locator('#show-selection')).toBeEnabled(); await clickControl(page, '#show-selection'); await idle(page);
  await expect(row(page, 'Suzanne 1')).toHaveAttribute('data-visible', 'true');
  await expect(row(page, 'Suzanne 2')).toHaveAttribute('data-visible', 'true');
  await (await eye(page, 'Suzanne 2')).click(); await idle(page);
  await clickControl(page, '#show-all'); await idle(page);
  await expect(row(page, 'Suzanne 1')).toHaveAttribute('data-visible', 'true');
  await expect(row(page, 'Suzanne 2')).toHaveAttribute('data-visible', 'true');
  await centerClick(page); await expect(canvas(page)).toHaveAttribute('data-active-object', first);
  await (await eye(page, 'Suzanne 2')).click(); await idle(page);
  await clickControl(page, '[data-add-sdf=polygon]');
  for (const id of ['hide-selection', 'show-selection', 'isolate-selection', 'show-all']) await expect(page.locator(`#${id}`)).toBeDisabled();
  for (const name of ['Suzanne 1', 'Suzanne 2']) await expect(await eye(page, name)).toBeDisabled();
  await key(page, 'Escape');
  for (const id of ['hide-selection', 'isolate-selection', 'show-all']) await expect(page.locator(`#${id}`)).toBeEnabled();
  await expect(page.locator('#show-selection')).toBeDisabled(); // The remaining selected mesh is already visible.
  for (const name of ['Suzanne 1', 'Suzanne 2']) await expect(await eye(page, name)).toBeEnabled();
  await clickControl(page, '#show-all'); await idle(page);
});

test('parent visibility preserves individually hidden children and strict child isolation survives undo and project opening', async ({ page }) => {
  await start(page); await clickControl(page, '[data-add=suzanne]'); await idle(page);
  await row(page, 'Suzanne 2').click(); await row(page, 'Suzanne 1').click({ modifiers: ['Control'] }); await key(page, 'p');
  await clickControl(page, '[data-add=suzanne]'); await idle(page);
  const parentId = await row(page, 'Suzanne 1').getAttribute('data-object-id'), childId = await row(page, 'Suzanne 2').getAttribute('data-object-id');
  await (await eye(page, 'Suzanne 2')).click(); await (await eye(page, 'Suzanne 1')).click(); await idle(page);
  await expect(row(page, 'Suzanne 1')).toHaveAttribute('data-visible', 'false');
  await expect(row(page, 'Suzanne 2')).toHaveAttribute('data-visible', 'false');
  await (await eye(page, 'Suzanne 1')).click(); await idle(page);
  await expect(row(page, 'Suzanne 1')).toHaveAttribute('data-visible', 'true');
  await expect(row(page, 'Suzanne 2')).toHaveAttribute('data-visible', 'false');
  await clickControl(page, '#show-all'); await row(page, 'Suzanne 2').click(); await clickControl(page, '#isolate-selection'); await idle(page);
  for (const [name, visible] of [['Suzanne 1', 'false'], ['Suzanne 2', 'true'], ['Suzanne 3', 'false']]) await expect(row(page, name)).toHaveAttribute('data-visible', visible);
  await front(page); await centerClick(page); await expect(canvas(page)).toHaveAttribute('data-active-object', childId);
  const saved = await download(page, '#save-project'), document = JSON.parse(saved.toString());
  expect(document.scene.objects.find(object => object.id === childId).parentId).toBe(parentId);
  expect(document.scene.objects.find(object => object.id === parentId).isolatedOut).toBe(true);
  await key(page, 'Control+z');
  for (const name of ['Suzanne 1', 'Suzanne 2', 'Suzanne 3']) await expect(row(page, name)).toHaveAttribute('data-visible', 'true');
  await key(page, 'Control+Shift+z'); await expect(row(page, 'Suzanne 1')).toHaveAttribute('data-visible', 'false');
  await clickControl(page, '#show-all');
  await page.locator('#project-file').setInputFiles({ name: 'isolated-child.esper', mimeType: 'application/json', buffer: saved }); await idle(page);
  for (const [name, visible] of [['Suzanne 1', 'false'], ['Suzanne 2', 'true'], ['Suzanne 3', 'false']]) await expect(row(page, name)).toHaveAttribute('data-visible', visible);
  await clickControl(page, '#show-all');
  const shown = await project(page);
  expect(shown.scene.objects.every(object => !object.hidden && !object.isolatedOut)).toBe(true);
});

test('isolating an overlapping SDF keeps its complete displayed surface; a hidden cutter takes no part, in the view or in an export', async ({ page }) => {
  test.setTimeout(180_000);
  await start(page, true); await clickControl(page, '[data-add-sdf=sphere]'); await idle(page); await edit(page, 'sdf-blend', 0);
  await front(page); const original = await surfacePixels(page);
  expect(original.brightness).toBeGreaterThan(70);
  const whole = await exported(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page); await edit(page, 'sdf-blend', 0); await edit(page, 'channel-px', .9);
  await row(page, 'SDF Sphere 1').click(); await clickControl(page, '#isolate-selection'); await idle(page); await key(page, 'f');
  await expect(row(page, 'SDF Sphere 2')).toHaveAttribute('data-visible', 'false');
  const isolated = await surfacePixels(page);
  expect(isolated.brightness, 'The right hemisphere should remain filled after its overlapping neighbor is hidden').toBeGreaterThan(original.brightness * .75);
  await clickControl(page, '#show-all'); await row(page, 'SDF Sphere 2').click(); await key(page, 'Delete');
  await clickControl(page, '[data-add-sdf=cube]'); await idle(page); await edit(page, 'sdf-blend', 0); await edit(page, 'channel-px', .6);
  await clickControl(page, '#sdf-subtract'); await idle(page); await row(page, 'SDF Sphere 1').click();
  const cut = await exported(page); expect(cut.signedVolume).toBeLessThan(whole.signedVolume);
  // The cutter's eye closed: the sphere is whole again, selected or exported as the scene.
  await (await eye(page, 'SDF Cube 1')).click(); await idle(page);
  expect((await exported(page)).signedVolume).toBeCloseTo(whole.signedVolume, 3);
  await clickControl(page, '[data-scene-command="deselect-all"]'); await idle(page);
  await expect(canvas(page)).toHaveAttribute('data-active-object', '');
  expect((await exported(page)).signedVolume, 'the scene, less what is hidden').toBeCloseTo(whole.signedVolume, 3);
  // Shown again, it cuts again.
  await (await eye(page, 'SDF Cube 1')).click(); await idle(page);
  await row(page, 'SDF Sphere 1').click();
  expect((await exported(page)).signedVolume).toBeCloseTo(cut.signedVolume, 4);
  // A hidden solid is out of an export of the scene: with a second sphere hidden, the file holds the first alone.
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page); await edit(page, 'sdf-blend', 0); await edit(page, 'channel-px', 4);
  await clickControl(page, '#hide-selection'); await idle(page);
  await expect(canvas(page)).toHaveAttribute('data-active-object', '');
  expect((await exported(page)).signedVolume).toBeCloseTo(cut.signedVolume, 3);
});

test('an isolated instance stays visible while its hidden SDF source continues updating its displayed geometry', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  await start(page, true); await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  // (In millimetres: 25 times the plain units this scene was written in.)
  await clickControl(page, '#add-instance'); await idle(page); await edit(page, 'channel-px', 75);
  await clickControl(page, '#isolate-selection'); await idle(page); await front(page);
  await expect(row(page, 'SDF Sphere 1')).toHaveAttribute('data-visible', 'false');
  await expect(row(page, 'Instance 1')).toHaveAttribute('data-visible', 'true');
  const before = await surfacePixels(page); expect(before.span).toBeGreaterThan(100);
  await row(page, 'SDF Sphere 1').click(); await edit(page, 'sdf-radius', 33.75); await row(page, 'Instance 1').click(); await idle(page);
  const after = await surfacePixels(page);
  expect(after.span, 'The visible linked mesh must grow when its hidden source changes').toBeGreaterThan(before.span * 1.2);
  await page.screenshot({ path: testInfo.outputPath('isolated-instance.png') });
  await clickControl(page, '#show-all'); await idle(page);
  await expect(row(page, 'SDF Sphere 1')).toHaveAttribute('data-visible', 'true');
});

// Exit Isolate returns to the scene as it was before isolating: what was
// hidden stays hidden, and what isolation had to show is hidden again. Show
// All reveals everything.
test('Exit Isolate returns to the scene as it was; Show All reveals what was hidden', async ({ page }) => {
  await start(page, true);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await clickControl(page, '[data-add-sdf=cube]'); await idle(page);
  const visible = (name, value) => expect(row(page, name)).toHaveAttribute('data-visible', String(value));
  await (await eye(page, 'SDF Cube 1')).click(); await idle(page);
  await row(page, 'SDF Sphere 1').click(); await clickControl(page, '#isolate-selection'); await idle(page);
  await expect(page.locator('#isolation-indicator')).toBeVisible();
  await expect(page.locator('#exit-isolation')).toHaveText('Exit Isolate');
  await page.locator('#exit-isolation').click(); await idle(page);
  await expect(page.locator('#isolation-indicator')).toBeHidden();
  await visible('SDF Sphere 1', true); await visible('SDF Cube 1', false);
  // Isolating the hidden cube shows it; exiting hides it again, and undoes as a step.
  await row(page, 'SDF Cube 1').click(); await clickControl(page, '#isolate-selection'); await idle(page);
  await visible('SDF Cube 1', true); await visible('SDF Sphere 1', false);
  await page.locator('#exit-isolation').click(); await idle(page);
  await visible('SDF Cube 1', false); await visible('SDF Sphere 1', true);
  await key(page, 'Control+z'); await visible('SDF Cube 1', true); await visible('SDF Sphere 1', false);
  await key(page, 'Control+Shift+z'); await visible('SDF Cube 1', false); await visible('SDF Sphere 1', true);
  await row(page, 'SDF Sphere 1').click(); await clickControl(page, '#show-all'); await idle(page);
  await visible('SDF Cube 1', true); await visible('SDF Sphere 1', true);
});

test('Form only hides the grid and the guides and brings back what it hid; each Scene list row says what kind of object it is', async ({ page }) => {
  test.setTimeout(120_000);
  await start(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await clickControl(page, '[data-add-sdf=cylinder]'); await idle(page);
  await clickControl(page, '#sdf-subtract'); await idle(page);
  await clickControl(page, '[data-add=null]'); await idle(page);
  await closeWorkspaceSheets(page);
  // A mesh, an SDF primitive, a cutter and a null, by their icons.
  await expect(row(page, 'Suzanne 1')).toHaveAttribute('data-kind', 'mesh');
  await expect(row(page, 'SDF Sphere 1')).toHaveAttribute('data-kind', 'primitive');
  await expect(row(page, 'SDF Cylinder 1').locator('.object-kind')).toHaveAttribute('data-operation', 'subtract');
  await expect(row(page, 'Null 1')).toHaveAttribute('data-kind', 'group');
  await expect(row(page, 'SDF Sphere 1').locator('.object-kind svg')).toBeVisible();
  // (The icon adds nothing to the row's text.)
  await expect(row(page, 'SDF Sphere 1')).toHaveText('SDF Sphere 1');
  const viewport = page.locator('#viewport');
  await page.locator('#show-grid').click();
  await expect(viewport).toHaveAttribute('data-grid-visible', 'true');
  await expect(page.locator('#show-guides')).toHaveAttribute('aria-pressed', 'true');
  // H: the form alone. H again: as it was.
  await key(page, 'h');
  await expect(viewport).toHaveAttribute('data-grid-visible', 'false'); await expect(viewport).toHaveAttribute('data-guides-visible', 'false');
  await expect(page.locator('#status')).toContainText('Form only');
  await key(page, 'h');
  await expect(viewport).toHaveAttribute('data-grid-visible', 'true'); await expect(viewport).toHaveAttribute('data-guides-visible', 'true');
  // The chip alone hides the guides; Form only then hides the grid too, and brings back only the grid.
  await page.locator('#show-guides').click();
  await expect(viewport).toHaveAttribute('data-guides-visible', 'false'); await expect(viewport).toHaveAttribute('data-grid-visible', 'true');
  await expect(page.locator('#guides')).toHaveAttribute('aria-pressed', 'false');
  await key(page, 'h');
  await expect(viewport).toHaveAttribute('data-grid-visible', 'false');
  await key(page, 'h');
  await expect(viewport).toHaveAttribute('data-grid-visible', 'true'); await expect(viewport).toHaveAttribute('data-guides-visible', 'false');
  // Hidden guides are not picked: a click on the null, alone at its place, selects nothing; shown, it selects it.
  await row(page, 'Null 1').click(); await edit(page, 'channel-px', 30);
  await key(page, 'f');
  await clickControl(page, '[data-scene-command="deselect-all"]'); await idle(page);
  await expect(canvas(page)).toHaveAttribute('data-active-object', '');
  await centerClick(page);
  await expect(canvas(page)).toHaveAttribute('data-active-object', '');
  await page.locator('#show-guides').click();
  await expect(viewport).toHaveAttribute('data-guides-visible', 'true');
  await centerClick(page);
  await expect(canvas(page)).toHaveAttribute('data-active-object', await row(page, 'Null 1').getAttribute('data-object-id'));
});
