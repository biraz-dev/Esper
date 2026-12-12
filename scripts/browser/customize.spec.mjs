import { clickControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await use(page);
    expect(errors, 'Customizing must not produce browser errors').toEqual([]);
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
async function openSettings(page) {
  if (!(await page.locator('#settings').isVisible())) await page.locator('#show-settings').click();
  await expect(page.locator('#settings')).toBeVisible();
}
// The middle of an element once its transitions have run. Bubbles grow
// outward after a staggered delay, and a transition starts with the next
// frame: until then a bubble sits still where it grows from, so an unchanged
// box alone does not mean it has arrived. (Bounded: a wait never hangs.)
async function middleOf(locator) {
  await locator.evaluate(element => Promise.race([
    Promise.all(element.getAnimations().map(animation => animation.finished.catch(() => {}))),
    new Promise(resolve => setTimeout(resolve, 10_000)),
  ]));
  const box = await locator.boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test('the cheatsheet lists the keys; a rebound key runs its command and shows in the sheet', async ({ page }) => {
  await start(page);
  await canvas(page).focus(); await page.keyboard.press('Shift+?');
  await expect(page.locator('#cheatsheet')).toBeVisible();
  await expect(page.locator('#cheatsheet')).toContainText('Undo');
  await page.keyboard.press('Escape'); await expect(page.locator('#cheatsheet')).toBeHidden();
  await openSettings(page);
  await page.locator('#customize-keys').click();
  await expect(page.locator('#customize')).toBeVisible();
  await page.locator('#customize [data-filter]').fill('sdf cube');
  await page.locator('#customize tr[data-command="add-sdf-cube"] [data-key]').click();
  await page.keyboard.press('Shift+C');
  await expect(page.locator('.customize-message')).toContainText('Shift+C now runs Add SDF Cube');
  // A taken key moves: W from Move to Scale.
  await page.locator('#customize [data-filter]').fill('scale tool');
  await page.locator('#customize tr[data-command="tool-scale"] [data-key]').click();
  await page.keyboard.press('w');
  await expect(page.locator('.customize-message')).toContainText('it ran Move Tool');
  await page.locator('#customize [data-close]').click();
  await canvas(page).focus(); await page.keyboard.press('Shift+C'); await idle(page);
  await expect(page.locator('#object-count')).toHaveText('2 objects');
  await page.keyboard.press('w');
  await expect(page.locator('[data-tool="scale"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-tool="scale"]')).toHaveText(/^E Scale$|^W Scale$/);
  await page.keyboard.press('Shift+?');
  await expect(page.locator('#cheatsheet')).toContainText('Add SDF Cube');
});

test('the marking menu follows its config: renamed category, new item, its own key', async ({ page }) => {
  test.setTimeout(180_000);
  await start(page);
  await openSettings(page);
  await page.locator('#customize-menu').click();
  const first = page.locator('#customize [data-category="0"]');
  await first.locator('.category-head [data-field="label"]').fill('Mine');
  await first.locator('.category-head [data-field="label"]').press('Tab');
  await expect(page.locator('#customize [data-category="0"] .category-head [data-field="label"]')).toHaveValue('Mine');
  await page.locator('#customize [data-category="0"] .menu-items [data-item="0"] [data-field="command"]').selectOption('add-null');
  await page.locator('#customize [data-key="marking-menu"]').click();
  await page.keyboard.press('v');
  await expect(page.locator('#customize [data-key="marking-menu"]')).toContainText('V');
  await page.locator('#customize [data-close]').click();
  const box = await canvas(page).boundingBox(), at = { x: box.x + box.width * .55, y: box.y + box.height * .55 };
  await page.mouse.move(at.x, at.y); await canvas(page).focus();
  await page.keyboard.down('v');
  await expect(page.locator('#marking-menu')).toBeVisible();
  await expect(page.locator('#marking-menu [data-menu-id="category-0"]')).toHaveAttribute('aria-label', 'Mine');
  await page.mouse.move(at.x, at.y - 60, { steps: 3 }); await page.mouse.move(at.x, at.y - 160, { steps: 5 });
  const item = page.locator('#marking-menu button.mm-grown[data-menu-id="add-null"]');
  const point = await middleOf(item);
  await page.mouse.move(point.x, point.y, { steps: 4 });
  await expect(item).toHaveAttribute('data-active', 'true');
  await page.keyboard.up('v'); await idle(page);
  await expect(page.locator('#object-count')).toHaveText('2 objects');
  // X no longer opens it.
  await page.keyboard.press('x');
  await expect(page.locator('#marking-menu')).toBeHidden();
});

test('materials are pins on a grid: they apply and show the active material, and pins snap into line', async ({ page }) => {
  test.setTimeout(180_000);
  await start(page);
  await clickControl(page, '[data-add-sdf=cube]'); await idle(page);
  await expect(page.locator('#viewport-appearance')).toBeHidden();
  const pins = page.locator('.floating-shortcut'), gold = page.locator('.floating-shortcut[data-command="material-gold"]');
  // Seven materials, Clay & glaze, and Light & Environment.
  await expect(pins).toHaveCount(9);
  await expect(gold.locator('canvas')).toHaveCount(1);
  // Along the bottom left, one row, 46 px apart.
  const view = await canvas(page).boundingBox(), first = await pins.nth(0).boundingBox(), second = await pins.nth(1).boundingBox();
  expect(Math.abs(first.x - (view.x + 12))).toBeLessThan(1.5); expect(Math.abs(first.y + first.height - (view.y + view.height - 12))).toBeLessThan(1.5);
  expect(second.y).toBeCloseTo(first.y, 1); expect(second.x - first.x).toBeCloseTo(46, 1);
  await gold.click(); await idle(page);
  await expect(gold).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.floating-shortcut[data-command="material-white"]')).toHaveAttribute('aria-pressed', 'false');
  // Arrange: two pins dropped near the bottom right line up on its grid.
  await openSettings(page); await page.locator('#layout-edit').check(); await page.keyboard.press('Escape').catch(() => {});
  for (const [command, dx] of [['material-gold', 60], ['material-chrome', 104]]) {
    const pin = await middleOf(page.locator(`.floating-shortcut[data-command="${command}"]`));
    await page.mouse.move(pin.x, pin.y); await page.mouse.down();
    await page.mouse.move(view.x + view.width - dx, view.y + view.height - 30, { steps: 10 }); await page.mouse.up();
  }
  const a = await gold.boundingBox(), b = await page.locator('.floating-shortcut[data-command="material-chrome"]').boundingBox();
  expect(a.y).toBeCloseTo(b.y, 1); expect(Math.abs(a.x - b.x)).toBeCloseTo(46, 1);
  expect(Math.abs((view.x + view.width - (a.x + a.width) - 12) % 46)).toBeLessThan(1.5);
  await page.locator('#layout-done').click();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('esper-interface-v1')).layout.floating.filter(pin => pin.anchor === 'br'));
  expect(saved.map(pin => pin.command).sort()).toEqual(['material-chrome', 'material-gold']);
});

test('edit layout: rearrange, pin, save and load a config file, and restore the defaults', async ({ page }, testInfo) => {
  // Two full app loads and a dozen steps: CI runners have taken over 90 s.
  test.setTimeout(180_000);
  await start(page);
  await clickControl(page, '[data-add-sdf=cube]'); await idle(page);
  await openSettings(page);
  await page.locator('#layout-edit').check();
  await expect(page.locator('#layout-banner')).toBeVisible();
  const rail = () => page.evaluate(() => [...document.querySelectorAll('#tool-rail [role=group] > button')].map(b => b.dataset.tool).join(','));
  const rotate = await middleOf(page.locator('[data-tool="rotate"]'));
  const move = await page.locator('[data-tool="translate"]').boundingBox();
  await page.mouse.move(rotate.x, rotate.y); await page.mouse.down();
  await page.mouse.move(move.x + move.width / 2, move.y + 3, { steps: 8 }); await page.mouse.up();
  expect(await rail()).toBe('select,rotate,translate,scale');
  // Pin Line cut on the viewport.
  const cut = await middleOf(page.locator('#screen-cut'));
  const view = await canvas(page).boundingBox();
  await page.mouse.move(cut.x, cut.y); await page.mouse.down();
  await page.mouse.move(view.x + view.width * .7, view.y + view.height * .7, { steps: 10 }); await page.mouse.up();
  const lineCut = page.locator('.floating-shortcut[data-command="screen-cut"]');
  await expect(lineCut).toHaveCount(1);
  await expect(page.locator('.floating-shortcut')).toHaveCount(10, { timeout: 5000 });
  // While editing, clicks only arrange.
  await page.locator('[data-tool="scale"]').click();
  await expect(page.locator('[data-tool="scale"]')).toHaveAttribute('aria-pressed', 'false');
  await page.locator('#layout-done').click();
  await expect(page.locator('#layout-banner')).toBeHidden();
  await lineCut.click();
  await expect(page.locator('#screen-cut')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  // Save the config file.
  await openSettings(page);
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#save-interface').click()]);
  const saved = JSON.parse(await readFile(await download.path(), 'utf8'));
  expect(saved.format).toBe('esper-interface');
  expect(saved.layout.floating).toHaveLength(10);
  // Restore the defaults: original order, only the material pins (and Clay & glaze's, and Light's).
  await page.locator('#restore-interface').click();
  expect(await rail()).toBe('select,translate,scale,rotate');
  await expect(lineCut).toHaveCount(0); await expect(page.locator('.floating-shortcut')).toHaveCount(9);
  // Load the saved file back.
  const file = testInfo.outputPath('interface.json');
  const { writeFile } = await import('node:fs/promises'); await writeFile(file, JSON.stringify(saved));
  await page.locator('#interface-file').setInputFiles(file);
  await expect(page.locator('#interface-message')).toContainText('Loaded interface.json');
  expect(await rail()).toBe('select,rotate,translate,scale');
  await expect(lineCut).toHaveCount(1);
  // It survives a reload.
  await page.reload(); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  expect(await rail()).toBe('select,rotate,translate,scale');
  await expect(lineCut).toHaveCount(1); await expect(page.locator('.floating-shortcut')).toHaveCount(10);
  // Not a config: refused with a message.
  const junk = testInfo.outputPath('junk.json'); await writeFile(junk, '{"objects": []}');
  await openSettings(page);
  await page.locator('#interface-file').setInputFiles(junk);
  await expect(page.locator('#interface-message')).toContainText('not a Esper interface config');
});

// A shared config may pin what every JavaScript object has ("constructor",
// "hasOwnProperty", "__proto__"): such pins once could not be drawn, and from
// the next start Esper stopped ("Unable to start") before Settings had
// Restore default interface (scripts/interface-pins.test.mjs has the rest).
test('a shared config pinning what every object has: loaded, and after a reload Esper starts with Restore default interface', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  await start(page);
  await openSettings(page);
  const names = ['constructor', 'hasOwnProperty', '__proto__', 'material-constructor', 'material-toString', 'material-__proto__'];
  const file = testInfo.outputPath('shared-interface.json');
  const { writeFile } = await import('node:fs/promises');
  await writeFile(file, JSON.stringify({ format: 'esper-interface', version: 4,
    layout: { order: {}, floating: names.map((command, col) => ({ command, anchor: 'tl', col, row: 1 })) } }));
  await page.locator('#interface-file').setInputFiles(file);
  await expect(page.locator('#interface-message')).toHaveText('Loaded shared-interface.json.');
  await expect(page.locator('.floating-shortcut')).toHaveCount(names.length);
  await page.reload();
  await expect(page.locator('#restore-interface')).toHaveCount(1);
  await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  await expect(page.locator('#status')).not.toContainText('Unable to start');
  // Each a command this version does not know, as any other.
  await expect(page.locator('.floating-shortcut')).toHaveCount(names.length);
  await expect(page.locator('.floating-shortcut[data-command="constructor"]')).toHaveAttribute('title', 'constructor');
  await openSettings(page);
  await page.locator('#restore-interface').click();
  await expect(page.locator('.floating-shortcut')).toHaveCount(9);
});

test.describe('on a touchscreen', () => {
  test.use({ hasTouch: true });
  test('edit layout by finger: a button dragged from the tool rail onto the view is pinned where the finger lifts', async ({ page }) => {
    await start(page);
    await openSettings(page); await page.locator('#layout-edit').check();
    await expect(page.locator('#layout-banner')).toBeVisible();
    // A finger, as the touchscreen sends it: the browser may take it to pan the page unless the button says otherwise.
    const client = await page.context().newCDPSession(page);
    const touch = (type, x, y) => client.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] });
    const from = await middleOf(page.locator('[data-tool="rotate"]')), view = await canvas(page).boundingBox();
    const to = { x: view.x + 150, y: from.y + 120 };
    await touch('touchStart', from.x, from.y);
    for (let step = 1; step <= 12; step++) await touch('touchMove', from.x + (to.x - from.x) * step / 12, from.y + (to.y - from.y) * step / 12);
    await touch('touchEnd');
    const pin = page.locator('.floating-shortcut[data-command="tool-rotate"]');
    await expect(pin).toHaveCount(1);
    await expect(page.locator('.layout-ghost')).toHaveCount(0);
    const box = await pin.boundingBox();
    expect(Math.hypot(box.x + box.width / 2 - to.x, box.y + box.height / 2 - to.y)).toBeLessThan(46);
  });
});

test('a pin placed in a large window is drawn inside the view in a smaller one, and goes back to its place in a larger one', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1200 });
  await start(page);
  await openSettings(page); await page.locator('#layout-edit').check();
  const view = await canvas(page).boundingBox(), cut = await middleOf(page.locator('#screen-cut'));
  await page.mouse.move(cut.x, cut.y); await page.mouse.down();
  await page.mouse.move(view.x + view.width * .45, view.y + view.height * .35, { steps: 10 }); await page.mouse.up();
  await page.locator('#layout-done').click();
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  const pin = page.locator('.floating-shortcut[data-command="screen-cut"]');
  const where = async () => { const box = await pin.boundingBox(); return [box.x, box.y].map(Math.round); };
  const large = await where();
  // A 1024 by 768 window: the view ends left of where the pin was placed.
  await page.setViewportSize({ width: 1024, height: 768 });
  const small = await page.locator('#viewport').boundingBox();
  expect(large[0] + 40).toBeGreaterThan(small.x + small.width);
  await expect.poll(async () => (await where())[0] + 40 <= small.x + small.width, 'the pin is inside the view').toBe(true);
  const box = await pin.boundingBox();
  expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('.floating-shortcut')?.dataset.command, [box.x + box.width / 2, box.y + box.height / 2]),
    'a press at its middle reaches it').toBe('screen-cut');
  await page.setViewportSize({ width: 1920, height: 1200 });
  await expect.poll(where).toEqual(large);
});
