import { clickControl, revealControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { asFirstOpened } from '../../playwright.config.mjs';

// Esper is millimetres (docs/millimetres.md, "Decided by the owner"): a new
// scene's grid is 300 mm in 10 mm squares, a new ball is 50 mm across at
// Scale 1, any size box takes other units through its maths, and an export
// is the same size in millimetres. Every other fixed distance is 25 times
// what it was in plain units, so a new ball's first picture is framed and
// shaded as it always was.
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
async function idle(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function key(page, shortcut) { await closeWorkspaceSheets(page); await canvas(page).focus(); await page.keyboard.press(shortcut); await idle(page); }
async function start(page, { empty = true } = {}) {
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  if (empty) { await key(page, 'Control+a'); await key(page, 'Delete'); }
  await closeWorkspaceSheets(page);
}
async function type(page, id, text) {
  const field = page.locator(`#${id}`); await revealControl(page, field); await field.fill(text); await field.press('Enter'); await idle(page);
}
const value = async (page, id) => Number(await page.locator(`#${id}`).inputValue());

test('a new scene is in millimetres: a 300 mm grid in 10 mm squares, and no unit to choose', async ({ page }) => {
  await start(page, { empty: false });
  await expect(page.locator('#scene-units')).toHaveText('Units: mm');
  await clickControl(page, '#show-settings');
  await expect(page.locator('#settings-grid-extent')).toHaveValue('300');
  await expect(page.locator('#settings-grid-spacing')).toHaveValue('10');
  await expect(page.locator('#settings-camera-near')).toHaveValue('0.25');
  await expect(page.locator('#settings-camera-far')).toHaveValue('50000');
  await expect(page.locator('#settings-units')).toHaveCount(0);
  // Settings' lengths take other units through their maths too: a 12 in grid is 304.8 mm.
  await type(page, 'settings-grid-extent', '12 in');
  await expect(page.locator('#settings-grid-extent')).toHaveValue('304.8');
  // Command search offers no units to set.
  await closeWorkspaceSheets(page);
  const rect = await canvas(page).boundingBox();
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2); await canvas(page).focus(); await page.keyboard.press('Space');
  await page.locator('#command-search-input').fill('units');
  await expect(page.getByRole('option', { name: /units/i })).toHaveCount(0);
});

test('a new ball is 50 mm across at Scale 1: its Radius reads 25', async ({ page }) => {
  await start(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await expect(page.locator('#scale-value')).toHaveText('1.00×');
  expect(await value(page, 'sdf-radius')).toBe(25);
  expect(await value(page, 'sdf-blend')).toBe(6);
  // The Size channel, its extent times its scale: 50 mm.
  for (const axis of ['x', 'y', 'z']) expect(await value(page, `channel-d${axis}`)).toBeCloseTo(50, 3);
  await clickControl(page, '[data-add-sdf=cube]'); await idle(page);
  await expect(page.locator('#scale-value')).toHaveText('1.00×');
  expect(await value(page, 'sdf-width')).toBe(30);
});

test('other units are typed through the maths of a size box in a fresh scene: +10in, 100 + 10in, and arrows step 1 mm', async ({ page }) => {
  await start(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  await type(page, 'sdf-radius', '+10in'); expect(await value(page, 'sdf-radius')).toBeCloseTo(279, 6);
  await type(page, 'sdf-radius', '100 + 10in'); expect(await value(page, 'sdf-radius')).toBeCloseTo(354, 6);
  await type(page, 'sdf-radius', '1/4"'); expect(await value(page, 'sdf-radius')).toBeCloseTo(6.35, 6);
  await type(page, 'sdf-radius', '25');
  const radius = page.locator('#sdf-radius');
  await radius.focus(); await radius.press('ArrowUp'); await idle(page);
  expect(await value(page, 'sdf-radius')).toBe(26);
  await radius.press('Shift+ArrowUp'); await idle(page);
  expect(await value(page, 'sdf-radius')).toBe(36);
});

// The STL as written: its points' box, each side.
function stlExtent(data) {
  expect(data.length).toBe(84 + data.readUInt32LE(80) * 50);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let offset = 84; offset < data.length; offset += 50) for (let i = 0; i < 9; i++) {
    const v = data.readFloatLE(offset + 12 + i * 4);
    min[i % 3] = Math.min(min[i % 3], v); max[i % 3] = Math.max(max[i % 3], v);
  }
  return max.map((v, i) => v - min[i]);
}

test('Export STL of a new ball writes a ball 50 mm across, and says it is in millimetres', async ({ page }) => {
  await start(page);
  await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
  const pending = page.waitForEvent('download');
  await clickControl(page, '#export-stl');
  const data = await readFile(await (await pending).path());
  for (const side of stlExtent(data)) expect(Math.abs(side - 50), `a side of ${side} mm`).toBeLessThan(.5);
  await expect(page.locator('#status')).toHaveText(/^Exported 1 mesh object\(s\) to esper\.stl in millimetres/);
});

// The first picture: a new ball in the view as it starts, framed as a ball of
// Radius 1 always was. The camera stands 25 times as far off as it did (at 100,
// 75, 125 mm, not 4, 3, 5), so the ball fills the same part of the view: its
// outline, down the middle of the view, is where the lens puts a ball of
// Radius 25 seen from 177 mm.
test.describe('as people first open it', () => {
  test.use({ storageState: asFirstOpened, viewport: { width: 1000, height: 760 } });
  async function rested(page) {
    for (let last = null, tries = 0; tries < 60; tries++) {
      await idle(page);
      const next = await canvas(page).screenshot();
      if (last?.equals(next)) return next;
      last = next;
    }
    throw new Error('The view never came to rest: no two pictures of it in a row were alike');
  }

  test('a new ball is framed in the starting view as a ball always was, with the soft shading in creases reaching 7.5 mm', async ({ page }) => {
    await start(page);
    await expect(page.locator('#ao')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#ao-spread')).toHaveValue('7.5');
    await expect(page.locator('#ao-spread-value')).toHaveText('7.5 mm');
    await clickControl(page, '[data-add-sdf=sphere]'); await idle(page);
    // Nothing selected, so nothing but the ball is drawn over the middle of the view.
    const rect = await canvas(page).boundingBox();
    await closeWorkspaceSheets(page); await page.mouse.click(rect.x + 30, rect.y + rect.height / 2); await idle(page);
    await expect(page.locator('#object-list button[data-object-id][aria-selected="true"]')).toHaveCount(0);
    const picture = await rested(page);
    const measured = await page.evaluate(async source => {
      const image = new Image(); image.src = source; await image.decode();
      const surface = new OffscreenCanvas(image.width, image.height), context = surface.getContext('2d'); context.drawImage(image, 0, 0);
      const { data, width, height } = context.getImageData(0, 0, image.width, image.height);
      // The dark background (or the darker shadow on it); the ball, and the workplane's axes over its middle, are not.
      const background = (x, y) => { const i = (y * width + x) * 4; return Math.max(data[i], data[i + 1], data[i + 2]) < 45; };
      const column = Math.round(width / 2), row = Math.round(height / 2);
      // From the middle outward, to the last pixel before the background.
      const edge = (step, along) => { let at = 0; while (along(at + step) && !background(...along(at + step))) at += step; return at; };
      const inColumn = d => row + d >= 0 && row + d < height && [column, row + d], inRow = d => column + d >= 0 && column + d < width && [column + d, row];
      return { width, height, middle: !background(column + 10, row - 10), top: row + edge(-1, inColumn), bottom: row + edge(1, inColumn), left: column + edge(-1, inRow), right: column + edge(1, inRow) };
    }, `data:image/png;base64,${picture.toString('base64')}`);
    expect(measured.middle, 'the ball in the middle of the view').toBe(true);
    // Where the lens puts it: 35 mm on a 35 mm film gauge (view.ts), the film's
    // height its gauge in a view taller than wide, the gauge over the aspect otherwise.
    const aspect = measured.width / measured.height, half = Math.atan(.5 / Math.max(aspect, 1));
    const distance = Math.hypot(100, 75, 125), expected = Math.tan(Math.asin(25 / distance)) / Math.tan(half) * measured.height / 2;
    const vertical = (measured.bottom - measured.top + 1) / 2, horizontal = (measured.right - measured.left + 1) / 2;
    console.log(`ball: ${vertical} × ${horizontal} px across the middle, ${expected.toFixed(1)} expected`);
    for (const radius of [vertical, horizontal]) expect(Math.abs(radius - expected), `${radius} px, not ${expected}`).toBeLessThan(expected * .04 + 2);
    expect(Math.abs((measured.top + measured.bottom) / 2 - measured.height / 2)).toBeLessThan(3);
    expect(Math.abs((measured.left + measured.right) / 2 - measured.width / 2)).toBeLessThan(3);
  });
});
