import { clickControl, revealControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test as base, expect } from '@playwright/test';

const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await use(page);
    expect(errors, 'Command search must not produce browser errors').toEqual([]);
  },
});
const canvas = page => page.locator('#viewport > canvas');
const search = page => page.locator('#command-search');
const input = page => page.locator('#command-search-input');
const options = page => page.locator('#command-search-results [role=option]');
const option = (page, label) => page.getByRole('option', { name: label, exact: true });
const row = (page, name) => page.locator('#object-list button[data-object-id]').filter({ hasText: name });

async function idle(page) {
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 120_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function start(page, empty = false) {
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  if (await page.locator('#ao').getAttribute('aria-pressed') === 'true') await clickControl(page, '#ao');
  if (empty) {
    await canvas(page).focus(); await page.keyboard.press('Control+a'); await page.keyboard.press('Delete'); await idle(page);
  }
  await closeWorkspaceSheets(page);
}
async function open(page, point = { x: 430, y: 450 }) {
  await page.mouse.move(point.x, point.y); await canvas(page).focus(); await page.keyboard.press('Space');
  await expect(search(page)).toBeVisible(); await expect(input(page)).toBeFocused();
}
async function run(page, label, click = false) {
  await open(page); await input(page).fill(label);
  await expect(option(page, label)).toHaveAttribute('aria-disabled', 'false');
  if (click) await option(page, label).click(); else await input(page).press('Enter');
  await expect(search(page)).toBeHidden(); await idle(page);
}

test('Space opens at the cursor, filters and navigates results, and runs real editing commands', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  await start(page, true); await open(page);
  const bounds = await search(page).boundingBox();
  expect(bounds.x).toBeGreaterThanOrEqual(430); expect(bounds.x).toBeLessThan(455);
  expect(bounds.y).toBeGreaterThanOrEqual(450); expect(bounds.y).toBeLessThan(475);
  await input(page).fill('add sdf');
  const first = await input(page).getAttribute('aria-activedescendant');
  expect(first).toBeTruthy(); await input(page).press('ArrowDown');
  expect(await input(page).getAttribute('aria-activedescendant')).not.toBe(first);
  await input(page).press('ArrowUp'); await expect(input(page)).toHaveAttribute('aria-activedescendant', first);
  await input(page).fill('sPhErE'); await expect(option(page, 'Add SDF Sphere')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('command-search.png') });
  await input(page).press('Enter'); await expect(search(page)).toBeHidden(); await idle(page);
  await expect(row(page, 'SDF Sphere 1')).toBeVisible(); await expect(canvas(page)).toBeFocused();
  await run(page, 'Undo'); await expect(page.locator('#object-count')).toHaveText('0 objects');
  await run(page, 'Redo'); await expect(row(page, 'SDF Sphere 1')).toBeVisible();
  await run(page, 'Copy Selection'); await run(page, 'Paste', true);
  await expect(page.locator('#object-count')).toHaveText('2 objects');
  await run(page, 'Delete Selection'); await expect(page.locator('#object-count')).toHaveText('1 object');
  await run(page, 'Undo'); await expect(page.locator('#object-count')).toHaveText('2 objects');

  const viewport = page.viewportSize(); await open(page, { x: viewport.width - 2, y: viewport.height - 2 });
  const edge = await search(page).boundingBox();
  expect(edge.x).toBeGreaterThanOrEqual(0); expect(edge.y).toBeGreaterThanOrEqual(0);
  expect(edge.x + edge.width).toBeLessThanOrEqual(viewport.width);
  expect(edge.y + edge.height).toBeLessThanOrEqual(viewport.height);
  await input(page).press('Escape'); await expect(canvas(page)).toBeFocused();
});

test('typing and dismissing search preserves shortcuts, native Space activation and rename fields', async ({ page }) => {
  await start(page); await open(page);
  const select = page.locator('[data-tool=select]');
  await input(page).pressSequentially('qwer'); await input(page).press('Space');
  await expect(input(page)).toHaveValue('qwer '); await expect(select).toHaveAttribute('aria-pressed', 'true');
  await input(page).press('Backspace'); await input(page).press('Delete');
  await expect(page.locator('#object-count')).toHaveText('1 object');
  await expect(page.locator('#command-search-empty')).toBeVisible();
  await input(page).press('Enter'); await expect(search(page)).toBeVisible();
  await input(page).press('Escape'); await expect(search(page)).toBeHidden(); await expect(canvas(page)).toBeFocused();
  await open(page); await clickControl(page, 'h1');
  await expect(search(page)).toBeHidden(); await expect(canvas(page)).toBeFocused();
  await open(page); await clickControl(page, '#channel-px');
  await expect(search(page)).toBeHidden(); await expect(page.locator('#channel-px')).toBeFocused();

  const grid = page.locator('#grid'), gridBefore = await grid.getAttribute('aria-pressed');
  await revealControl(page, grid); await grid.focus(); await page.keyboard.press('Space');
  await expect(search(page)).toBeHidden(); await expect(grid).toHaveAttribute('aria-pressed', String(gridBefore !== 'true'));
  await page.locator('#channel-px').focus(); await page.keyboard.press('Space'); await expect(search(page)).toBeHidden();
  await canvas(page).focus(); await page.keyboard.press('Control+Space'); await expect(search(page)).toBeHidden();

  await run(page, 'Rename Selection'); await expect(page.locator('#rename-dialog')).toBeVisible();
  await page.locator('#object-name').fill('Suzanne'); await page.locator('#object-name').press('End');
  await page.keyboard.press('Space'); await page.keyboard.type('Study');
  await expect(page.locator('#object-name')).toHaveValue('Suzanne Study'); await expect(search(page)).toBeHidden();
  await page.locator('#object-name').press('Enter'); await expect(row(page, 'Suzanne Study')).toBeVisible();
});

test('search respects selection availability and dispatches visibility, materials and panel commands', async ({ page }) => {
  await start(page); await run(page, 'Deselect All'); await open(page);
  await input(page).fill('Delete Selection'); await expect(option(page, 'Delete Selection')).toHaveAttribute('aria-disabled', 'true');
  await input(page).press('Enter'); await expect(search(page)).toBeVisible();
  await expect(page.locator('#object-count')).toHaveText('1 object'); await input(page).press('Escape');
  await row(page, 'Suzanne 1').click(); await run(page, 'Hide Selection', true);
  await expect(row(page, 'Suzanne 1')).toHaveAttribute('data-visible', 'false');
  await run(page, 'Show All'); await expect(row(page, 'Suzanne 1')).toHaveAttribute('data-visible', 'true');
  await row(page, 'Suzanne 1').click();
  await open(page); await input(page).fill('red clay'); await option(page, 'Material: Red Clay').click();
  await expect(search(page)).toBeHidden(); await expect(page.locator('[data-shading=redClay]')).toHaveAttribute('aria-pressed', 'true');
  await run(page, 'Hide Outliner'); await expect(page.locator('#outliner')).toBeHidden();
  await run(page, 'Show Outliner'); await expect(page.locator('#outliner')).toBeVisible();
  const choosing = page.waitForEvent('filechooser');
  await run(page, 'Import STL, OBJ or 3MF'); await (await choosing).setFiles([]);
  await expect(page.locator('#object-count')).toHaveText('1 object');
});

test('search launches placement tools without intercepting their gestures or cancellation', async ({ page }) => {
  test.setTimeout(150_000);
  await start(page, true); await run(page, 'Add SDF Sphere');
  await page.getByRole('button', { name: 'Front view', exact: true }).dispatchEvent('click');
  await run(page, 'Set Workplane'); await expect(page.locator('#set-workplane')).toHaveAttribute('aria-pressed', 'true');
  await canvas(page).focus(); await page.keyboard.press('Space'); await expect(search(page)).toBeHidden();
  await page.keyboard.press('Escape'); await expect(page.locator('#set-workplane')).toHaveAttribute('aria-pressed', 'false');
  await run(page, 'Set Workplane');
  const rect = await canvas(page).boundingBox();
  await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await expect(page.locator('#set-workplane')).toHaveAttribute('aria-pressed', 'false');
  await run(page, 'Reset Workplane'); await run(page, 'Line Cut');
  await expect(page.locator('#screen-cut')).toHaveAttribute('aria-pressed', 'true');
  await canvas(page).focus(); await page.keyboard.press('Space'); await expect(search(page)).toBeHidden();
  await page.keyboard.press('Escape'); await expect(page.locator('#screen-cut')).toHaveAttribute('aria-pressed', 'false');
  await page.mouse.move(rect.x + 35, rect.y + rect.height * .75); await page.mouse.down();
  await page.mouse.move(rect.x + 70, rect.y + rect.height * .75 + 15); await page.keyboard.press('Space');
  await expect(search(page)).toBeHidden(); await page.mouse.up();
  await run(page, 'Frame All'); await expect(canvas(page)).toBeFocused();
});
