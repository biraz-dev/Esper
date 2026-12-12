import { clickControl, closeWorkspaceSheets, revealControl } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

// Clay & glaze (ceramic-controls.ts): ceramic surfaces baked into matcaps,
// one per model, saved with it and undone like any edit.
const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await use(page);
    expect(errors, 'Ceramic surfaces must not produce browser errors').toEqual([]);
  },
});
const canvas = page => page.locator('#viewport > canvas');
async function idle(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function start(page) {
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await closeWorkspaceSheets(page);
}
async function key(page, shortcut) { await closeWorkspaceSheets(page); await canvas(page).focus(); await page.keyboard.press(shortcut); await idle(page); }
async function saved(page) {
  const pending = page.waitForEvent('download', { timeout: 120_000 }); await clickControl(page, '#save-project');
  const text = (await readFile(await (await pending).path())).toString(); await idle(page);
  return { text, scene: JSON.parse(text).scene };
}
async function openSheet(page) {
  const sheet = page.locator('#ceramic-sheet');
  if (!await sheet.isVisible()) await page.locator('.floating-shortcut[data-command="ceramic"]').click();
  await expect(sheet).toBeVisible();
  return sheet;
}
// The model's mean colour in the middle of the view (the model fills it), 0 to 255.
async function middleColour(page) {
  const shot = await canvas(page).screenshot();
  return page.evaluate(async source => {
    const image = new Image(); image.src = `data:image/png;base64,${source}`; await image.decode();
    const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d');
    context.drawImage(image, 0, 0);
    const size = Math.round(Math.min(image.width, image.height) * 0.08);
    const { data } = context.getImageData(Math.round(image.width / 2 - size / 2), Math.round(image.height / 2 - size / 2), size, size);
    const sum = [0, 0, 0];
    for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 3; c++) sum[c] += data[i + c];
    return sum.map(value => value / (data.length / 4));
  }, shot.toString('base64'));
}

test('Clay & glaze: a starting point and the sliders give the selection its surface, one undo step each; it is saved and opened', async ({ page }) => {
  await start(page);
  const pin = page.locator('.floating-shortcut[data-command="ceramic"]');
  await expect(pin, 'the Clay pin ends the materials\' row').toBeVisible();
  await expect(pin).toHaveAttribute('aria-pressed', 'false');
  await clickControl(page, '[data-add="suzanne"]'); await idle(page);
  const white = await middleColour(page);

  // The sheet opens above its pin, low in the view, beside the view's middle (where the work is), its ball drawn.
  const sheet = await openSheet(page);
  const [sheetBox, pinBox, view] = [await sheet.boundingBox(), await pin.boundingBox(), await canvas(page).boundingBox()];
  expect(sheetBox.y + sheetBox.height, 'above the pin').toBeLessThanOrEqual(pinBox.y);
  expect(sheetBox.x + sheetBox.width, 'the middle of the view left clear').toBeLessThan(view.x + view.width / 2);
  await expect(page.locator('#ceramic-target')).toHaveText(/selected model/);
  const ballDrawn = await page.locator('#ceramic-ball').evaluate(ball => {
    const { data } = ball.getContext('2d').getImageData(ball.width / 2 - 2, ball.height / 2 - 2, 4, 4);
    return data[3] > 0 && data[0] + data[1] + data[2] > 0;
  });
  expect(ballDrawn, 'the ball shows the surface').toBe(true);

  // Celadon: the model turns green-grey, glossy; the pin shows it pressed.
  await page.locator('[data-ceramic-preset="celadon"]').click(); await idle(page);
  await expect(page.locator('[data-ceramic-preset="celadon"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(pin).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#ceramic-glaze-value')).toHaveText('100%');
  const celadon = await middleColour(page);
  expect(celadon[1] - celadon[0], 'celadon is greener than it is red').toBeGreaterThan(8);
  expect(Math.abs(white[1] - white[0]), 'white was neither').toBeLessThan(8);

  // Metal all the way by keyboard: one edit, the glaze and colour kept.
  await page.locator('#ceramic-metal').focus(); await page.keyboard.press('End'); await idle(page);
  await expect(page.locator('#ceramic-metal-value')).toHaveText('100%');
  // (The scene starts with a Suzanne of its own: the one added is the last.)
  let { scene } = await saved(page);
  expect(scene.objects.at(-1)).toMatchObject({ shading: 'ceramic', ceramic: { color: '#9cc2ae', finish: 0.85, glaze: 1, metal: 1, lustre: 0 } });
  expect(scene.objects[0], 'the model not selected keeps its look').toMatchObject({ shading: 'white' });
  expect('ceramic' in scene.objects[0]).toBe(false);
  expect(scene.defaults.activeShading, 'new models take it').toBe('ceramic');

  // A slider dragged is one step of undo, however far it moved.
  await openSheet(page);
  const finish = page.locator('#ceramic-finish'), box = await finish.boundingBox();
  await page.mouse.move(box.x + box.width * 0.85, box.y + box.height / 2); await page.mouse.down();
  for (const at of [0.7, 0.5, 0.3, 0.1]) { await page.mouse.move(box.x + box.width * at, box.y + box.height / 2); await page.evaluate(() => new Promise(requestAnimationFrame)); }
  await page.mouse.up(); await idle(page);
  await expect(page.locator('#ceramic-finish-value')).toHaveText(/raw|matte/);
  ({ scene } = await saved(page));
  expect(scene.objects.at(-1).ceramic.finish, 'the finish dragged down').toBeLessThan(0.3);
  await key(page, 'Control+z');
  ({ scene } = await saved(page));
  expect(scene.objects.at(-1).ceramic, 'one undo: the whole drag').toEqual({ color: '#9cc2ae', finish: 0.85, glaze: 1, metal: 1, lustre: 0 });
  await key(page, 'Control+z'); await key(page, 'Control+z');
  ({ scene } = await saved(page));
  expect(scene.objects.at(-1).shading, 'undone to white').toBe('white');
  expect('ceramic' in scene.objects.at(-1)).toBe(false);
  await expect(pin).toHaveAttribute('aria-pressed', 'false');
  await key(page, 'Control+Shift+z'); await key(page, 'Control+Shift+z');
  const redone = await saved(page);
  expect(redone.scene.objects.at(-1).ceramic, 'redone').toEqual({ color: '#9cc2ae', finish: 0.85, glaze: 1, metal: 1, lustre: 0 });

  // A new model takes the surface; a project opens with it.
  await clickControl(page, '[data-add="suzanne"]'); await idle(page);
  ({ scene } = await saved(page));
  expect(scene.objects).toHaveLength(redone.scene.objects.length + 1);
  expect(scene.objects.at(-1)).toMatchObject({ shading: 'ceramic', ceramic: { color: '#9cc2ae', metal: 1 } });
  await page.locator('#project-file').setInputFiles({ name: 'clay.esper', mimeType: 'application/json', buffer: Buffer.from(redone.text) }); await idle(page);
  ({ scene } = await saved(page));
  expect(scene.objects).toHaveLength(redone.scene.objects.length);
  expect(scene.objects.at(-1)).toMatchObject({ shading: 'ceramic', ceramic: { color: '#9cc2ae', finish: 0.85, glaze: 1, metal: 1, lustre: 0 } });
  const opened = await middleColour(page);
  expect(opened[1] - opened[0], 'opened, it shows its surface').toBeGreaterThan(4);
});

test('a ceramic is lit by the studio, its key moved on the light ball, and a matcap button gives the model its matcap back', async ({ page }) => {
  await start(page);
  await clickControl(page, '[data-add="suzanne"]'); await idle(page);
  await openSheet(page);
  // Lustres, among the metals: a pearl lustre's film, saved with it.
  await expect(page.locator('[aria-labelledby="ceramic-family-metal"] [data-ceramic-preset]')).toHaveCount(6);
  await page.locator('[data-ceramic-preset="pearl-lustre"]').click(); await idle(page);
  await expect(page.locator('#ceramic-lustre-value')).toHaveText('100%');
  expect((await saved(page)).scene.objects.at(-1).ceramic).toMatchObject({ glaze: 1, metal: 0, lustre: 1 });
  await openSheet(page);
  await page.locator('[data-ceramic-preset="iron-oxide"]').click(); await idle(page);
  const before = await canvas(page).screenshot();
  // The key moved on the light ball: the ceramic is baked again in the new light.
  const ball = await revealControl(page, '#light-ball'), box = await ball.boundingBox();
  await page.mouse.move(box.x + box.width * 0.62, box.y + box.height * 0.38); await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.66, box.y + box.height * 0.6, { steps: 4 }); await page.mouse.up(); await idle(page);
  await closeWorkspaceSheets(page);
  const turned = await canvas(page).screenshot();
  expect(turned.equals(before), 'the new light shows on the ceramic').toBe(false);
  // White again from its pin.
  await page.locator('.floating-shortcut[data-command="material-white"]').click(); await idle(page);
  const { scene } = await saved(page);
  expect(scene.objects.at(-1).shading).toBe('white');
  expect('ceramic' in scene.objects.at(-1)).toBe(false);
});
