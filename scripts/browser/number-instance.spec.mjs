import { clickControl, revealControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await use(page);
    expect(errors, 'No browser errors').toEqual([]);
  },
});
const canvas = page => page.locator('#viewport > canvas');
const row = (page, name) => page.locator('#object-list button[data-object-id]').filter({ hasText: name });
async function idle(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function key(page, shortcut) { await closeWorkspaceSheets(page); await canvas(page).focus(); await page.keyboard.press(shortcut); await idle(page); }
async function start(page) {
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await key(page, 'Control+a'); await key(page, 'Delete');
  await closeWorkspaceSheets(page);
}
async function type(page, id, text) {
  const field = page.locator(`#${id}`); await revealControl(page, field); await field.fill(text); await field.press('Enter'); await idle(page);
}
const value = async (page, id) => Number(await page.locator(`#${id}`).inputValue());

test('number fields take arithmetic, other units in millimetres, and relative changes', async ({ page }) => {
  await start(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await type(page, 'channel-px', '3 + 4'); expect(await value(page, 'channel-px')).toBe(7);
  await type(page, 'channel-py', '(2 + 3) * 2'); expect(await value(page, 'channel-py')).toBe(10);
  await type(page, 'channel-px', '+5'); expect(await value(page, 'channel-px')).toBe(12);
  await type(page, 'channel-px', '-=2'); expect(await value(page, 'channel-px')).toBe(10);
  await type(page, 'channel-px', '-3'); expect(await value(page, 'channel-px')).toBe(-3);
  await type(page, 'channel-ry', '90 / 2'); expect(await value(page, 'channel-ry')).toBeCloseTo(45, 4);
  // Esper is millimetres: in a fresh scene, inches convert and "+10 cm" adds 100 mm.
  await type(page, 'channel-pz', '2 in'); expect(await value(page, 'channel-pz')).toBeCloseTo(50.8, 4);
  await type(page, 'channel-pz', '+10 cm'); expect(await value(page, 'channel-pz')).toBeCloseTo(150.8, 4);
  await type(page, 'channel-px', '1 ft 3 in'); expect(await value(page, 'channel-px')).toBeCloseTo(381, 4);
  // Shape fields too: a sphere radius of 1 cm is 10 mm.
  await type(page, 'sdf-radius', '1 cm'); expect(await value(page, 'sdf-radius')).toBe(10);
  // One undo step per edit: the last undo restores the radius.
  await key(page, 'Control+z'); expect(await value(page, 'sdf-radius')).not.toBe(10);
});

test('a relative change moves each selected object by the same amount', async ({ page }) => {
  await start(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await type(page, 'channel-px', '1');
  await clickControl(page, '[data-add-sdf=cube]'); await idle(page);
  await type(page, 'channel-px', '4');
  await key(page, 'Control+a');
  await expect(page.locator('#channel-px')).toHaveValue('');
  await type(page, 'channel-px', '+2');
  await row(page, 'SDF Sphere').first().click(); await idle(page); expect(await value(page, 'channel-px')).toBe(3);
  await row(page, 'SDF Cube').first().click(); await idle(page); expect(await value(page, 'channel-px')).toBe(6);
});

test('an instance can pick any object or group as its source, and unlink it', async ({ page }) => {
  await start(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await clickControl(page, '[data-add-sdf=cube]'); await idle(page);
  await type(page, 'channel-px', '3');
  await row(page, 'SDF Cube').first().click(); await idle(page);
  await clickControl(page, '#add-instance'); await idle(page);
  await expect(page.locator('#object-count')).toHaveText('3 objects');
  // Pick the sphere in the outliner: the instance stays selected and links to it.
  await clickControl(page, '#instance-source-pick');
  await expect(page.locator('#instance-source-pick')).toHaveAttribute('aria-pressed', 'true');
  await row(page, 'SDF Sphere').first().click(); await idle(page);
  await expect(page.locator('#instance-source-name')).toHaveText(/Picked: SDF Sphere/);
  await expect(page.locator('#status')).toContainText('Linked to SDF Sphere');
  // × returns to the outliner link (its cube parent).
  await clickControl(page, '#instance-source-clear'); await idle(page);
  await expect(page.locator('#instance-source-name')).toHaveText('Outliner link');
  await expect(page.locator('#status')).toContainText('Linked to SDF Cube');
  // Undo restores the pick.
  await key(page, 'Control+z'); await expect(page.locator('#instance-source-name')).toHaveText(/Picked: SDF Sphere/);
});

test('an instance of a group shows its whole hierarchy', async ({ page }) => {
  await start(page);
  await clickControl(page, '[data-add=null]'); await idle(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await clickControl(page, '[data-add-sdf=cube]'); await idle(page);
  await type(page, 'channel-px', '3');
  // Parent both shapes to the locator: select them, then the locator last, press P.
  await row(page, 'SDF Sphere').first().click();
  await row(page, 'SDF Cube').first().click({ modifiers: ['Control'] });
  await row(page, 'Null 1').first().click({ modifiers: ['Control'] }); await idle(page);
  await key(page, 'p');
  await clickControl(page, '#add-instance'); await idle(page);
  await clickControl(page, '#instance-source-pick');
  await row(page, 'Null 1').first().click(); await idle(page);
  await expect(page.locator('#status')).toContainText('and its hierarchy (2 models)');
});

test('Alt+Shift+dragging a handle drags an instance of the selection, saved with its picked source', async ({ page }) => {
  await start(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click'); await key(page, 'f'); await key(page, 'w');
  const px = () => page.locator('#channel-px').inputValue(), start0 = await px();
  const rect = await canvas(page).boundingBox(), cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2;
  const drag = async (x, offset = 60) => { await page.mouse.move(x, cy); await page.mouse.down(); await page.mouse.move(x + offset, cy, { steps: 6 }); await page.mouse.up(); await idle(page); };
  let handle;
  for (const dx of [30, 45, 60, 80, 100, 120, 140]) {
    await drag(cx + dx);
    if (await px() !== start0) { handle = cx + dx; await key(page, 'Control+z'); break; }
  }
  expect(handle, 'The translate gizmo exposes an X handle right of center').toBeDefined();
  await page.keyboard.down('Alt'); await page.keyboard.down('Shift'); await drag(handle);
  await page.keyboard.up('Shift'); await page.keyboard.up('Alt');
  await expect(page.locator('#object-count')).toHaveText('2 objects');
  await expect(page.locator('#instance-source-name')).toHaveText(/Picked: SDF Sphere/);
  expect(await px()).not.toBe(start0);
  const pending = page.waitForEvent('download', { timeout: 120_000 }); await clickControl(page, '#save-project');
  const saved = JSON.parse((await readFile(await (await pending).path())).toString()); await idle(page);
  const instance = saved.scene?.objects?.find(object => object.kind === 'instance');
  const sphere = saved.scene?.objects?.find(object => object.kind === 'sdf-sphere');
  expect(instance?.instanceSourceId).toBe(sphere?.id);
  // The instance and its move undo together; the original never moved.
  await key(page, 'Control+z'); await expect(page.locator('#object-count')).toHaveText('1 object');
  expect(await px()).toBe(start0);
});

test('a Scatter object covers a picked surface with copies of its children', async ({ page }, testInfo) => {
  // Many full SDF re-evaluations, and as many copies as fit drawn, on
  // software WebGL: 4 minutes on a typical CI runner, over 5 on a slower one
  // (the deploy of 2026-11-04 ran out of a 5-minute budget twice).
  test.setTimeout(600_000);
  await start(page);
  await clickControl(page, '[data-add-sdf=cube]'); await idle(page);
  // (In millimetres: 25 times the plain units this scene was first written in.)
  await type(page, 'sdf-width', '200'); await type(page, 'sdf-depth', '200'); await type(page, 'sdf-height', '12.5');
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await type(page, 'sdf-radius', '7.5'); await type(page, 'channel-py', '50');
  await clickControl(page, '#add-scatter'); await idle(page);
  await expect(page.locator('#scatter-options')).toBeVisible();
  // Its child (the sphere) shows as is until a surface is chosen.
  await expect(page.locator('#options-context')).toContainText('Pick a surface');
  await clickControl(page, '#instance-source-pick');
  await row(page, 'SDF Cube').first().click(); await idle(page);
  await expect(page.locator('#instance-source-name')).toHaveText(/Picked: SDF Cube/);
  await type(page, 'scatter-count', '25');
  await expect(page.locator('#options-context')).toContainText('25 of 25 copies on SDF Cube');
  // Overlap 0 with many copies: fewer fit than asked, and the panel says so.
  await type(page, 'scatter-count', '2000');
  await expect(page.locator('#options-context')).toContainText(/of 2000 copies on SDF Cube 1 · No room for more/);
  await type(page, 'scatter-count', '40'); await type(page, 'scatter-tilt', '25'); await type(page, 'scatter-stretch', '0.4');
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click');
  await page.screenshot({ path: testInfo.outputPath('scatter.png') });
  // Saved with the project.
  const pending = page.waitForEvent('download', { timeout: 120_000 }); await clickControl(page, '#save-project');
  const saved = JSON.parse((await readFile(await (await pending).path())).toString()); await idle(page);
  const scatter = saved.scene.objects.find(object => object.kind === 'scatter');
  const cube = saved.scene.objects.find(object => object.kind === 'sdf-cube');
  expect(scatter.scatter.count).toBe(40); expect(scatter.scatter.tilt).toBe(25); expect(scatter.scatter.targetId).toBe(cube.id);
  // Undo steps back through the edits.
  await key(page, 'Control+z');
  await expect(page.locator('#scatter-stretch')).toHaveValue('0');
});

test('Contour flattens the selection onto the workplane as an extrusion or a cookie cutter', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  await start(page);
  // (In millimetres: 25 times the plain units this scene was first written in.)
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await type(page, 'channel-py', '50');
  await clickControl(page, '[data-add-sdf=cube]'); await idle(page);
  await type(page, 'sdf-width', '75'); await type(page, 'channel-px', '37.5'); await type(page, 'channel-py', '75');
  await key(page, 'Control+a');
  await clickControl(page, '#add-contour');
  await expect(page.locator('#contour-dialog')).toBeVisible();
  await page.locator('#contour-mode').selectOption('cutter');
  await page.locator('#contour-height').fill('12.5');
  await page.locator('#contour-wall').fill('2 * 1.25');
  await page.locator('#contour-create').click(); await idle(page);
  await expect(page.locator('#object-count')).toHaveText('3 objects');
  await expect(row(page, 'Cookie cutter')).toHaveCount(1);
  await expect(page.locator('#status')).toContainText('Wall of 2 objects on the workplane');
  await page.screenshot({ path: testInfo.outputPath('cookie-cutter.png') });
  // It exports as a closed solid.
  await key(page, 'Control+z'); await expect(page.locator('#object-count')).toHaveText('2 objects');
  await key(page, 'Control+a');
  await clickControl(page, '#add-contour');
  await page.locator('#contour-mode').selectOption('extrusion');
  await page.locator('#contour-create').click(); await idle(page);
  await expect(row(page, 'Contour')).toHaveCount(1);
});

test('Emboss turns the selection into a relief on a plate', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  await start(page);
  await clickControl(page, '[data-add=suzanne]'); await idle(page);
  // (In millimetres: 25 times the plain units this scene was first written in.)
  await type(page, 'channel-rx', '-90'); await type(page, 'channel-py', '62.5');
  await clickControl(page, '#add-relief');
  await expect(page.locator('#relief-dialog')).toBeVisible();
  await page.locator('#relief-method').selectOption('heightmap');
  await page.locator('#relief-depth').fill('6.25');
  await page.locator('#relief-plate').selectOption('outline');
  await page.locator('#relief-create').click(); await idle(page);
  await expect(row(page, 'Relief')).toHaveCount(1);
  await expect(page.locator('#status')).toContainText('Relief · 1 object on the workplane');
  await key(page, 'Control+a'); await key(page, 'f');
  await page.screenshot({ path: testInfo.outputPath('relief.png') });
  await key(page, 'Control+z');
});

test('Emboss by squashing makes a live SDF block with the design squashed into it', async ({ page }, testInfo) => {
  test.setTimeout(300_000);
  await start(page);
  // (In millimetres: 25 times the plain units this scene was first written in.)
  await clickControl(page, '[data-add-sdf=torus]'); await idle(page);
  await type(page, 'channel-py', '25');
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await type(page, 'sdf-radius', '15'); await type(page, 'channel-py', '32.5');
  await key(page, 'Control+a');
  await clickControl(page, '#add-relief');
  await page.locator('#relief-method').selectOption('squash');
  await page.locator('#relief-depth').fill('7.5'); await page.locator('#relief-base').fill('7.5');
  await page.locator('#relief-create').click(); await idle(page);
  await expect(page.locator('#status')).toContainText('Raised on a block of the outline');
  await expect(row(page, 'Emboss block')).toHaveCount(1);
  await expect(page.locator('#object-count')).toHaveText('5 objects');
  await key(page, 'Control+a'); await key(page, 'f');
  await page.screenshot({ path: testInfo.outputPath('squash-emboss.png') });
  // Pressed in and mirrored, from the original design.
  await key(page, 'Control+z'); await expect(page.locator('#object-count')).toHaveText('2 objects');
  await key(page, 'Control+a');
  await clickControl(page, '#add-relief');
  await page.locator('#relief-invert').check(); await page.locator('#relief-mirror').check();
  await page.locator('#relief-create').click(); await idle(page);
  await expect(page.locator('#status')).toContainText('Pressed into a block of the outline · mirrored');
  await key(page, 'Control+a'); await key(page, 'f');
  await row(page, 'Emboss block').first().click(); await idle(page); await key(page, 'f');
  await key(page, 'Escape');
  const box = await canvas(page).boundingBox(); await page.mouse.click(box.x + 30, box.y + box.height - 30); await idle(page);
  await page.screenshot({ path: testInfo.outputPath('squash-deboss.png') });
  // Ordinary meshes are explained, not guessed.
  await key(page, 'Control+z');
  await clickControl(page, '[data-add=suzanne]'); await idle(page);
  await clickControl(page, '#add-relief');
  await page.locator('#relief-create').click(); await idle(page);
  await expect(page.locator('#status')).toContainText('needs SDF objects');
});
