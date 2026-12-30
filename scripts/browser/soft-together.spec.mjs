import { clickControl, closeWorkspaceSheets } from './workspace-actions.mjs';
import { test, expect } from '@playwright/test';

// Rows chosen together in the Scene list (Shift-click: all between; Ctrl-click: one more), and several shapes pulled
// softly at once: they go into one group, whose Field bends them all, in one step of Undo (src/outliner.ts rangeTo,
// src/soft-spot.ts getCrowd; the gestures are held by scripts/soft-spot.test.mjs). Drawn as meshes: it is about the page.
test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: .25 });
const canvas = page => page.locator('#viewport > canvas'), rows = page => page.locator('#object-list button[data-object-id]');
const idle = async page => { await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 60_000 }); await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); };
const key = async (page, shortcut) => { await closeWorkspaceSheets(page); await canvas(page).focus(); await page.keyboard.press(shortcut); await idle(page); };
const chosen = page => page.locator('#object-list button[data-object-id][aria-pressed="true"]').allTextContents().then(all => all.map(text => text.trim()));

test('Shift-click takes every row between, Ctrl-click one more; three shapes chosen are pulled as one', async ({ page }) => {
  test.setTimeout(180_000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled(); await idle(page);
  if (await page.locator('#hide-settings').isVisible()) await clickControl(page, '#hide-settings');
  await key(page, 'Control+a'); await key(page, 'Delete');
  for (let i = 0; i < 5; i++) { await clickControl(page, '[data-add-sdf="sphere"]'); await idle(page); }
  const row = n => rows(page).filter({ hasText: `Sphere ${n}` }), names = (...list) => list.map(n => `SDF Sphere ${n}`);
  await row(2).click(); await row(4).click({ modifiers: ['Shift'] }); expect(await chosen(page)).toEqual(names(2, 3, 4));
  await expect(row(4), 'the row pressed is the active one').toHaveAttribute('data-active', 'true');
  // From the same row again, the other way; then one more, and one out.
  await row(1).click({ modifiers: ['Shift'] }); expect(await chosen(page)).toEqual(names(1, 2)); await expect(row(1)).toHaveAttribute('data-active', 'true');
  await row(5).click({ modifiers: ['Control'] }); expect(await chosen(page)).toEqual(names(1, 2, 5));
  await row(1).click({ modifiers: ['Control'] }); expect(await chosen(page)).toEqual(names(2, 5));
  // Three spheres in one place, chosen and pulled: one group, one Field in it, and one Undo.
  await row(4).click(); await row(5).click({ modifiers: ['Shift'] }); await key(page, 'Delete'); await expect(rows(page)).toHaveCount(3);
  await row(1).click(); await row(3).click({ modifiers: ['Shift'] }); await key(page, 'b');
  await expect(page.locator('#spot-soft-on')).toBeChecked(); await expect(page.locator('#spot-soft-way')).toHaveValue('volume');
  const box = await canvas(page).boundingBox(), x = box.x + box.width / 2 - 10, y = box.y + box.height / 2 - 10;
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x - 30, y - 20, { steps: 3 }); await page.mouse.move(x - 50, y - 30); await page.mouse.up(); await idle(page);
  await expect(rows(page)).toHaveCount(5); expect(await chosen(page)).toEqual(['Group']);
  await expect(page.locator('.object-node', { has: page.locator('button', { hasText: 'Group' }) }).first().locator('.object-children button[data-object-id]')).toHaveCount(4);
  await expect(page.locator('#status')).toContainText('Group holds them');
  // Everything chosen, the group and all it holds with the Field of that pull: the group is pulled again, as itself.
  await key(page, 'Control+a'); await expect(page.locator('#spot-soft')).toBeVisible();
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 20, y - 20, { steps: 3 }); await page.mouse.move(x + 30, y - 30); await page.mouse.up(); await idle(page);
  await expect(rows(page)).toHaveCount(6); expect(await chosen(page)).toEqual(['Group']); await expect(page.locator('#status')).toContainText('Soft move 2 · Group holds it');
  await key(page, 'Control+z'); await expect(rows(page)).toHaveCount(5);
  await key(page, 'Control+z'); await expect(rows(page)).toHaveCount(3); expect(await chosen(page)).toEqual(names(1, 2, 3));
  // Escape in the drag: no group is left.
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x - 40, y - 20, { steps: 3 }); await expect(rows(page)).not.toHaveCount(3); await page.keyboard.press('Escape'); await page.mouse.up(); await idle(page);
  await expect(rows(page)).toHaveCount(3); expect(await chosen(page)).toEqual(names(1, 2, 3)); expect(errors).toEqual([]);
});
